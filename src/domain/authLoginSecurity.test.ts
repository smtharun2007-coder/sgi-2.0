import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  INITIAL_LOGIN_CHALLENGE_STATE,
  TurnstileChallengeWidget,
  reduceLoginChallengeState,
} from "@/components/auth/TurnstileChallengeWidget";
import {
  AuthBrokerError,
  authenticateWithSupabaseCredentials,
} from "@/context/MockAuthContext";
import { checkSupabaseConnectivity } from "@/lib/supabase";
import {
  defaultVerifyTurnstile,
  handleAuthLogin,
  hmacSha256Hex,
  isValidRateLimitSalt,
  isValidTurnstileSecret,
  normalizeClientIp,
  normalizeLoginIdentifier,
  parseAllowedOrigins,
  resolveRequireTurnstileFlag,
  type AuthBrokerAdminClient,
  type AuthBrokerEnv,
  type AuthSignInClient,
  type BrokerProfileRecord,
} from "../../supabase/functions/auth-login/handler";

const VALID_SALT = "sgi-2026-prod-rate-limit-secret-salt-32ch!";
const ALLOWED_ORIGIN = "https://sgi.example.edu";

/**
 * In-memory deterministic transactional model matching SQL Migration 0008's
 * `auth_rate_limits`, `auth_login_requests`, `auth_rate_limit_reservations`,
 * and `reserve_auth_login_buckets` / `complete_auth_login_reservations` /
 * `cleanup_expired_auth_rate_limits` semantics.
 */
class InMemoryRateLimitLedger {
  nowMs = Date.parse("2026-12-06T00:00:00.000Z");
  buckets = new Map<
    string,
    {
      bucket_key: string;
      bucket_type: "ip" | "pair" | "id";
      attempt_count: number;
      window_started_at: number;
      locked_until: number | null;
      challenge_until: number | null;
      expires_at: number;
    }
  >();
  requests = new Map<
    string,
    {
      request_id: string;
      ip_key: string;
      pair_key: string;
      id_key: string;
      status: "PENDING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
      created_at: number;
      expires_at: number;
    }
  >();
  reservations = new Map<
    string,
    {
      request_id: string;
      bucket_key: string;
      bucket_type: "ip" | "pair" | "id";
      window_started_at: number;
      counted: boolean;
      state: "RESERVED" | "COMMITTED" | "RELEASED" | "CANCELLED";
    }
  >();

  advanceSeconds(sec: number) {
    this.nowMs += sec * 1000;
  }

  reserve(params: {
    p_request_id: string;
    p_ip_key: string;
    p_pair_key: string;
    p_id_key: string;
    p_ip_window_seconds?: number;
    p_ip_max_attempts?: number;
    p_pair_window_seconds?: number;
    p_pair_max_attempts?: number;
    p_id_window_seconds?: number;
    p_id_challenge_threshold?: number;
    p_ttl_seconds?: number;
  }) {
    const ipWin = params.p_ip_window_seconds ?? 900;
    const ipMax = params.p_ip_max_attempts ?? 40;
    const pairWin = params.p_pair_window_seconds ?? 900;
    const pairMax = params.p_pair_max_attempts ?? 10;
    const idWin = params.p_id_window_seconds ?? 900;
    const idThresh = params.p_id_challenge_threshold ?? 5;
    const ttl = params.p_ttl_seconds ?? 1800;

    const existing = this.requests.get(params.p_request_id);
    if (existing) {
      if (
        existing.ip_key !== params.p_ip_key ||
        existing.pair_key !== params.p_pair_key ||
        existing.id_key !== params.p_id_key
      ) {
        throw new Error("Duplicate request_id cannot be reused with different bucket keys.");
      }

      if (existing.status !== "PENDING" || existing.expires_at <= this.nowMs) {
        return {
          allowed: false,
          idempotent_replay: true,
          status: existing.status,
          expired: existing.expires_at <= this.nowMs,
          ip_allowed: false,
          pair_allowed: false,
          id_challenge_required: false,
          retry_after_seconds: 1,
          request_id: params.p_request_id,
        };
      }

      const activeReservations = Array.from(this.reservations.values())
        .filter((r) => r.request_id === params.p_request_id && r.state === "RESERVED")
        .sort((a, b) => (a.bucket_key < b.bucket_key ? -1 : a.bucket_key > b.bucket_key ? 1 : 0));

      if (activeReservations.length !== 3) {
        return {
          allowed: false,
          idempotent_replay: true,
          status: "INCONSISTENT",
          ip_allowed: false,
          pair_allowed: false,
          id_challenge_required: false,
          retry_after_seconds: 1,
          request_id: params.p_request_id,
        };
      }

      const idBucket = this.buckets.get(params.p_id_key);
      const existingChallenge = Boolean(
        idBucket &&
          ((idBucket.challenge_until !== null && this.nowMs < idBucket.challenge_until) ||
            idBucket.attempt_count > idThresh)
      );

      return {
        allowed: true,
        idempotent_replay: true,
        status: existing.status,
        ip_allowed: true,
        pair_allowed: true,
        id_challenge_required: existingChallenge,
        retry_after_seconds: 0,
        request_id: params.p_request_id,
        reservations: activeReservations,
      };
    }

    this.requests.set(params.p_request_id, {
      request_id: params.p_request_id,
      ip_key: params.p_ip_key,
      pair_key: params.p_pair_key,
      id_key: params.p_id_key,
      status: "PENDING",
      created_at: this.nowMs,
      expires_at: this.nowMs + ttl * 1000,
    });

    const ensureBucket = (key: string, type: "ip" | "pair" | "id", winSec: number) => {
      if (!this.buckets.has(key)) {
        this.buckets.set(key, {
          bucket_key: key,
          bucket_type: type,
          attempt_count: 0,
          window_started_at: this.nowMs,
          locked_until: null,
          challenge_until: null,
          expires_at: this.nowMs + Math.max(winSec, ttl) * 1000,
        });
      }
      return this.buckets.get(key)!;
    };

    const specs = (
      [
        { key: params.p_ip_key, type: "ip", winSec: ipWin },
        { key: params.p_pair_key, type: "pair", winSec: pairWin },
        { key: params.p_id_key, type: "id", winSec: idWin },
      ] as Array<{ key: string; type: "ip" | "pair" | "id"; winSec: number }>
    ).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    for (const s of specs) {
      ensureBucket(s.key, s.type, s.winSec);
    }

    const ipRow = this.buckets.get(params.p_ip_key)!;
    const pairRow = this.buckets.get(params.p_pair_key)!;
    const idRow = this.buckets.get(params.p_id_key)!;

    if (
      this.nowMs >= ipRow.window_started_at + ipWin * 1000 &&
      (!ipRow.locked_until || this.nowMs >= ipRow.locked_until)
    ) {
      ipRow.attempt_count = 0;
      ipRow.window_started_at = this.nowMs;
      ipRow.locked_until = null;
    }

    if (
      this.nowMs >= pairRow.window_started_at + pairWin * 1000 &&
      (!pairRow.locked_until || this.nowMs >= pairRow.locked_until)
    ) {
      pairRow.attempt_count = 0;
      pairRow.window_started_at = this.nowMs;
      pairRow.locked_until = null;
    }

    if (this.nowMs >= idRow.window_started_at + idWin * 1000) {
      idRow.attempt_count = 0;
      idRow.window_started_at = this.nowMs;
      idRow.challenge_until = null;
    }

    let ipAllowed = true;
    let pairAllowed = true;
    let retryAfter = 0;

    if ((ipRow.locked_until && this.nowMs < ipRow.locked_until) || ipRow.attempt_count >= ipMax) {
      ipAllowed = false;
      ipRow.locked_until = Math.max(
        ipRow.locked_until ?? this.nowMs,
        ipRow.window_started_at + ipWin * 1000
      );
      retryAfter = Math.max(retryAfter, Math.ceil((ipRow.locked_until - this.nowMs) / 1000));
    }

    if (
      (pairRow.locked_until && this.nowMs < pairRow.locked_until) ||
      pairRow.attempt_count >= pairMax
    ) {
      pairAllowed = false;
      pairRow.locked_until = Math.max(
        pairRow.locked_until ?? this.nowMs,
        pairRow.window_started_at + pairWin * 1000
      );
      retryAfter = Math.max(retryAfter, Math.ceil((pairRow.locked_until - this.nowMs) / 1000));
    }

    let idChallenge =
      (idRow.challenge_until !== null && this.nowMs < idRow.challenge_until) ||
      idRow.attempt_count >= idThresh;

    if (!ipAllowed || !pairAllowed) {
      this.requests.get(params.p_request_id)!.status = "CANCELLED";
      return {
        allowed: false,
        idempotent_replay: false,
        ip_allowed: ipAllowed,
        pair_allowed: pairAllowed,
        id_challenge_required: idChallenge,
        retry_after_seconds: Math.max(retryAfter, 1),
        request_id: params.p_request_id,
      };
    }

    ipRow.attempt_count += 1;
    pairRow.attempt_count += 1;
    idRow.attempt_count += 1;

    if (idRow.attempt_count > idThresh) {
      idChallenge = true;
    }
    if (idChallenge) {
      idRow.challenge_until = Math.max(
        idRow.challenge_until ?? this.nowMs,
        idRow.window_started_at + idWin * 1000
      );
    }

    ipRow.expires_at = Math.max(ipRow.expires_at, this.nowMs + Math.max(ipWin, ttl) * 1000);
    pairRow.expires_at = Math.max(pairRow.expires_at, this.nowMs + Math.max(pairWin, ttl) * 1000);
    idRow.expires_at = Math.max(idRow.expires_at, this.nowMs + Math.max(idWin, ttl) * 1000);

    for (const [type, row] of [
      ["ip", ipRow],
      ["pair", pairRow],
      ["id", idRow],
    ] as const) {
      this.reservations.set(`${params.p_request_id}:${row.bucket_key}`, {
        request_id: params.p_request_id,
        bucket_key: row.bucket_key,
        bucket_type: type,
        window_started_at: row.window_started_at,
        counted: true,
        state: "RESERVED",
      });
    }

    const createdReservations = [
      this.reservations.get(`${params.p_request_id}:${ipRow.bucket_key}`)!,
      this.reservations.get(`${params.p_request_id}:${pairRow.bucket_key}`)!,
      this.reservations.get(`${params.p_request_id}:${idRow.bucket_key}`)!,
    ].sort((a, b) => (a.bucket_key < b.bucket_key ? -1 : a.bucket_key > b.bucket_key ? 1 : 0));

    return {
      allowed: true,
      idempotent_replay: false,
      ip_allowed: true,
      pair_allowed: true,
      id_challenge_required: idChallenge,
      retry_after_seconds: 0,
      request_id: params.p_request_id,
      reservations: createdReservations,
    };
  }

  complete(requestId: string, outcome: "SUCCEEDED" | "FAILED" | "CANCELLED") {
    const req = this.requests.get(requestId);
    if (!req) return { found: false, applied: false };
    if (req.status !== "PENDING") {
      return { found: true, applied: false, status: req.status };
    }

    const matchingReservations = Array.from(this.reservations.values()).filter(
      (r) => r.request_id === requestId
    );
    const reservedRows = matchingReservations.filter((r) => r.state === "RESERVED");
    const ipCount = matchingReservations.filter(
      (r) => r.bucket_key === req.ip_key && r.bucket_type === "ip"
    ).length;
    const pairCount = matchingReservations.filter(
      (r) => r.bucket_key === req.pair_key && r.bucket_type === "pair"
    ).length;
    const idCount = matchingReservations.filter(
      (r) => r.bucket_key === req.id_key && r.bucket_type === "id"
    ).length;

    if (
      matchingReservations.length !== 3 ||
      reservedRows.length !== 3 ||
      ipCount !== 1 ||
      pairCount !== 1 ||
      idCount !== 1
    ) {
      throw new Error(`Incomplete or inconsistent reservation set for request ${requestId}.`);
    }

    let releasedCount = 0;
    const targetState =
      outcome === "SUCCEEDED" ? "RELEASED" : outcome === "CANCELLED" ? "CANCELLED" : "COMMITTED";

    for (const res of reservedRows) {
      if ((outcome === "SUCCEEDED" || outcome === "CANCELLED") && res.counted) {
        const bucket = this.buckets.get(res.bucket_key);
        if (bucket && bucket.window_started_at === res.window_started_at) {
          bucket.attempt_count = Math.max(bucket.attempt_count - 1, 0);
          releasedCount += 1;
        }
      }
      res.state = targetState;
    }

    req.status = outcome;
    return { found: true, applied: true, status: outcome, released_count: releasedCount };
  }

  cleanup(stalePendingSeconds = 300) {
    let staleCancelled = 0;
    for (const req of this.requests.values()) {
      if (req.status === "PENDING" && req.created_at < this.nowMs - stalePendingSeconds * 1000) {
        this.complete(req.request_id, "CANCELLED");
        staleCancelled += 1;
      }
    }

    let requestsDeleted = 0;
    for (const [id, req] of this.requests.entries()) {
      if (req.status !== "PENDING" && req.expires_at < this.nowMs - 5 * 60 * 1000) {
        this.requests.delete(id);
        for (const resKey of this.reservations.keys()) {
          if (resKey.startsWith(`${id}:`)) this.reservations.delete(resKey);
        }
        requestsDeleted += 1;
      }
    }

    let bucketsDeleted = 0;
    for (const [key, bucket] of this.buckets.entries()) {
      const hasPending = Array.from(this.reservations.values()).some(
        (r) => r.bucket_key === key && r.state === "RESERVED"
      );
      if (bucket.expires_at < this.nowMs && !hasPending) {
        this.buckets.delete(key);
        bucketsDeleted += 1;
      }
    }

    return { stale_cancelled: staleCancelled, requests_deleted: requestsDeleted, buckets_deleted: bucketsDeleted };
  }
}

function makeBrokerHarness(options?: {
  ledger?: InMemoryRateLimitLedger;
  profiles?: BrokerProfileRecord[];
  env?: Partial<AuthBrokerEnv>;
  signInResponse?: {
    data?: {
      session: {
        access_token: string;
        refresh_token: string;
        expires_in?: number;
        expires_at?: number;
        token_type?: string;
        user?: { id: string } | null;
      } | null;
      user: { id: string } | null;
    };
    error?: { message?: string; status?: number; name?: string } | null;
  };
  throwOnSignIn?: boolean;
  onBeforeFreshProfileLookup?: () => void;
  overrideFreshLookupResponse?: (callNo: number) => {
    data: unknown;
    error: { message?: string; code?: string } | null;
  } | null;
  verifyTurnstile?: (p: { secret: string; token: string; remoteIp: string }) => Promise<{ success: boolean; infraError?: boolean }>;
  onChallengeUnconfigured?: () => void;
  allowUnverifiedIpForTest?: boolean;
  testClientIp?: string;
}) {
  const ledger = options?.ledger ?? new InMemoryRateLimitLedger();
  const profiles: BrokerProfileRecord[] = options?.profiles ?? [
    {
      id: "u-stu-1",
      role: "student",
      identifier: "22CSE048",
      roll_no: "22CSR048",
      mentor_code: null,
      name: "Aarav Karthik",
      email: "22cse048@kongu.edu",
      phone: "9876543210",
      department: "CSE",
      year_label: "III Year",
      section: "A",
      batch_no: "11TCS20",
      current_semester: 5,
      assigned_mentor_id: "u-mtr-1",
      assigned_mentor_code: "MTR-CSE-014",
      account_status: "Active",
      avatar_url: null,
      profile_completed: true,
    },
  ];

  const signOutAdminMock = vi.fn(async () => ({ data: {}, error: null }));
  let brokerLookupCount = 0;
  const rpcSpy = vi.fn(async (fn: string, params?: Record<string, unknown>) => {
    if (fn === "reserve_auth_login_buckets") {
      return { data: ledger.reserve(params as any), error: null };
    }
    if (fn === "complete_auth_login_reservations") {
      return {
        data: ledger.complete(String(params?.p_request_id ?? ""), params?.p_outcome as any),
        error: null,
      };
    }
    if (fn === "resolve_login_profile_for_broker") {
      brokerLookupCount += 1;
      if (brokerLookupCount === 2) {
        options?.onBeforeFreshProfileLookup?.();
      }
      const overridden = options?.overrideFreshLookupResponse?.(brokerLookupCount);
      if (overridden) {
        return overridden;
      }
      const q = String(params?.p_identifier ?? "").toLowerCase();
      const matched = profiles.filter(
        (p) =>
          p.identifier.toLowerCase() === q ||
          (p.roll_no ?? "").toLowerCase() === q ||
          (p.mentor_code ?? "").toLowerCase() === q ||
          (p.email ?? "").toLowerCase() === q
      );
      if (matched.length === 1) {
        return { data: { match_count: 1, profile: { ...matched[0] } }, error: null };
      }
      return { data: { match_count: matched.length > 1 ? 2 : 0, profile: null }, error: null };
    }
    return { data: null, error: { message: `Unknown RPC ${fn}` } };
  });

  const adminClient: AuthBrokerAdminClient = {
    rpc: rpcSpy,
    auth: {
      admin: {
        signOut: signOutAdminMock,
      },
    },
  };

  const signInWithPasswordMock = vi.fn(
    async ({ email }: { email: string; password: string }) => {
      if (options?.throwOnSignIn) {
        throw new Error("Network timeout");
      }
      if (options?.signInResponse) {
        return {
          data: options.signInResponse.data ?? { session: null, user: null },
          error: options.signInResponse.error ?? null,
        };
      }
      const matchedUser =
        profiles.find((p) => p.email?.toLowerCase() === email.toLowerCase()) ?? profiles[0];
      return {
        data: {
          session: {
            access_token: "jwt-access-1",
            refresh_token: "jwt-refresh-1",
            expires_in: 3600,
            expires_at: 1800000000,
            token_type: "bearer",
            user: { id: matchedUser.id },
          },
          user: { id: matchedUser.id },
        },
        error: null,
      };
    }
  );

  const createAuthClient = (): AuthSignInClient => ({
    auth: {
      signInWithPassword: signInWithPasswordMock,
    },
  });

  const env: AuthBrokerEnv = {
    allowedOrigins: ALLOWED_ORIGIN,
    rateLimitSalt: VALID_SALT,
    ...(options?.env?.turnstileSecretKey === undefined &&
    options?.env?.requireTurnstile === undefined
      ? { requireTurnstile: false }
      : {}),
    ...options?.env,
  };

  return {
    ledger,
    profiles,
    rpcSpy,
    signOutAdminMock,
    signInWithPasswordMock,
    invoke: (req: Request) =>
      handleAuthLogin(req, {
        adminClient,
        createAuthClient,
        env,
        verifyTurnstile: options?.verifyTurnstile,
        onChallengeUnconfigured: options?.onChallengeUnconfigured,
        allowUnverifiedIpForTest: options?.allowUnverifiedIpForTest,
        testClientIp: options?.testClientIp,
        applyTimingJitter: async () => undefined,
      }),
  };
}

function makeBrokerRequest(
  body: unknown,
  overrides?: {
    method?: string;
    origin?: string | null;
    contentType?: string | null;
    cfIp?: string | null;
    extraHeaders?: Record<string, string>;
    rawText?: string;
  }
) {
  const headers = new Headers();
  if (overrides?.origin !== null) {
    headers.set("origin", overrides?.origin ?? ALLOWED_ORIGIN);
  }
  if (overrides?.contentType !== null) {
    headers.set("content-type", overrides?.contentType ?? "application/json");
  }
  if (overrides?.cfIp !== null) {
    headers.set("cf-connecting-ip", overrides?.cfIp ?? "203.0.113.10");
  }
  for (const [k, v] of Object.entries(overrides?.extraHeaders ?? {})) {
    headers.set(k, v);
  }

  const method = overrides?.method ?? "POST";
  return new Request("https://project.supabase.co/functions/v1/auth-login", {
    method,
    headers,
    body:
      method === "OPTIONS" || method === "GET"
        ? undefined
        : (overrides?.rawText ?? JSON.stringify(body)),
  });
}

describe("SGI 2.0 auth-login broker, rate-limiter, and Migration 0008 security", () => {
  it("validates CORS allowlist strictly, enforces no-store headers, and blocks untrusted or missing origins", async () => {
    const origins = parseAllowedOrigins(" https://app.sgi.edu/ , * , http://localhost:5173 ");
    expect(origins.has("https://app.sgi.edu")).toBe(true);
    expect(origins.has("http://localhost:5173")).toBe(true);
    expect(origins.size).toBe(2);

    const h = makeBrokerHarness();

    const okPreflight = await h.invoke(
      makeBrokerRequest(null, { method: "OPTIONS", origin: ALLOWED_ORIGIN })
    );
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);
    expect(okPreflight.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    expect(okPreflight.headers.get("Vary")).toBe("Origin");

    const evilOrigin = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "pw", requestedRole: "student" }, { origin: "https://evil.example" })
    );
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const prefixTrick = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "pw", requestedRole: "student" }, { origin: `${ALLOWED_ORIGIN}.evil.com` })
    );
    expect(prefixTrick.status).toBe(403);

    const missingOrigin = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "pw", requestedRole: "student" }, { origin: null })
    );
    expect(missingOrigin.status).toBe(403);

    const emptyAllowlist = makeBrokerHarness({ env: { allowedOrigins: "" } });
    const cfgFail = await emptyAllowlist.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "pw", requestedRole: "student" })
    );
    expect(cfgFail.status).toBe(500);
  });

  it("fails closed when AUTH_RATE_LIMIT_SALT is missing, short, or contains whitespace", async () => {
    expect(isValidRateLimitSalt(undefined)).toBe(false);
    expect(isValidRateLimitSalt("short")).toBe(false);
    expect(isValidRateLimitSalt("salt with spaces that is over 32 characters long")).toBe(false);
    expect(isValidRateLimitSalt(VALID_SALT)).toBe(true);

    for (const badSalt of ["", "too-short-salt", "a".repeat(31), `${"a".repeat(30)} b`]) {
      const h = makeBrokerHarness({ env: { rateLimitSalt: badSalt } });
      const res = await h.invoke(
        makeBrokerRequest({ identifier: "22CSE048", password: "ValidPassword1!", requestedRole: "student" })
      );
      expect(res.status).toBe(500);
      expect(h.rpcSpy).not.toHaveBeenCalled();
    }
  });

  it("requires valid cf-connecting-ip in production and ignores X-Forwarded-For / X-Real-IP", async () => {
    expect(normalizeClientIp("203.0.113.4")).toBe("203.0.113.4");
    expect(normalizeClientIp("999.0.0.1")).toBeNull();
    expect(normalizeClientIp("2001:DB8::1")).toBe("2001:db8::1");
    expect(normalizeClientIp("2001:db8:::1")).toBeNull();

    const h = makeBrokerHarness();

    const spoofedOnly = await h.invoke(
      makeBrokerRequest(
        { identifier: "22CSE048", password: "ValidPassword1!", requestedRole: "student" },
        { cfIp: null, extraHeaders: { "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.1" } }
      )
    );
    expect(spoofedOnly.status).toBe(403);
    expect(h.rpcSpy).not.toHaveBeenCalled();

    const invalidCfIp = await h.invoke(
      makeBrokerRequest(
        { identifier: "22CSE048", password: "ValidPassword1!", requestedRole: "student" },
        { cfIp: "not-an-ip" }
      )
    );
    expect(invalidCfIp.status).toBe(403);

    const ipv6Valid = await h.invoke(
      makeBrokerRequest(
        { identifier: "22CSE048", password: "ValidPassword1!", requestedRole: "student" },
        { cfIp: "2001:db8::42" }
      )
    );
    expect(ipv6Valid.status).toBe(200);

    const explicitTestMode = makeBrokerHarness({
      allowUnverifiedIpForTest: true,
      testClientIp: "198.51.100.55",
    });
    const testIpRes = await explicitTestMode.invoke(
      makeBrokerRequest(
        { identifier: "22CSE048", password: "ValidPassword1!", requestedRole: "student" },
        { cfIp: null }
      )
    );
    expect(testIpRes.status).toBe(200);
  });

  it("enforces method, Content-Type, body size <= 4096 bytes, and printable ASCII identifier normalization", async () => {
    expect(normalizeLoginIdentifier("  22CSE048 ")).toBe("22cse048");
    expect(normalizeLoginIdentifier("user%wild")).toBeNull();
    expect(normalizeLoginIdentifier("user with space")).toBeNull();
    expect(normalizeLoginIdentifier("a".repeat(255))).toBeNull();
    expect(normalizeLoginIdentifier("üser")).toBeNull();

    const h = makeBrokerHarness();

    const badMethod = await h.invoke(makeBrokerRequest(null, { method: "GET" }));
    expect(badMethod.status).toBe(405);

    const badCt = await h.invoke(
      makeBrokerRequest(
        { identifier: "22CSE048", password: "pw", requestedRole: "student" },
        { contentType: "text/plain" }
      )
    );
    expect(badCt.status).toBe(415);

    const oversized = await h.invoke(
      makeBrokerRequest(null, { rawText: JSON.stringify({ identifier: "a".repeat(4100), password: "pw", requestedRole: "student" }) })
    );
    expect(oversized.status).toBe(413);

    const nonAsciiId = await h.invoke(
      makeBrokerRequest({ identifier: "22cse%048", password: "pw", requestedRole: "student" })
    );
    expect(nonAsciiId.status).toBe(401);
  });

  it("uses domain-separated HMAC-SHA256 keys across ip, pair, and id buckets", async () => {
    const kIp = await hmacSha256Hex(VALID_SALT, "ip", "203.0.113.10");
    const kPair = await hmacSha256Hex(VALID_SALT, "pair", "203.0.113.10\0" + "22cse048");
    const kId = await hmacSha256Hex(VALID_SALT, "id", "203.0.113.10");
    expect(kIp).toHaveLength(64);
    expect(kIp).not.toBe(kId);
    expect(kPair).not.toBe(kIp);
    expect(kPair).not.toBe(kId);
  });

  it("returns 200 session without leaking account email and supports student ID, roll no, mentor code, and email", async () => {
    const h = makeBrokerHarness({
      profiles: [
        {
          id: "u-stu-1",
          role: "student",
          identifier: "22CSE048",
          roll_no: "22CSR048",
          mentor_code: null,
          name: "Aarav Karthik",
          email: "22cse048@kongu.edu",
          department: "CSE",
          account_status: "Active",
        },
        {
          id: "u-mtr-1",
          role: "mentor",
          identifier: "MTR-ID-1",
          roll_no: null,
          mentor_code: "MTR-CSE-014",
          name: "Dr. Meenakshi",
          email: "meenakshi@kongu.edu",
          department: "CSE",
          account_status: "Active",
        },
      ],
    });

    for (const [identifier, requestedRole] of [
      ["22CSE048", "student"],
      ["22CSR048", "student"],
      ["22cse048@kongu.edu", "student"],
      ["MTR-CSE-014", "mentor"],
    ] as const) {
      const res = await h.invoke(makeBrokerRequest({ identifier, password: "Password123!", requestedRole }));
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const json = await res.json();
      expect(json.session?.access_token).toBe("jwt-access-1");
      expect(json.profile?.email).toBeUndefined();
      expect(JSON.stringify(json)).not.toContain("@kongu.edu");
    }
  });

  it("fails closed with generic 401 on ambiguous lookup (>1 match), inactive status, or role mismatch", async () => {
    const ambiguous = makeBrokerHarness({
      profiles: [
        {
          id: "u-1",
          role: "student",
          identifier: "DUP01",
          name: "One",
          email: "one@kongu.edu",
          department: "CSE",
          account_status: "Active",
        },
        {
          id: "u-2",
          role: "student",
          identifier: "OTHER",
          roll_no: "DUP01",
          name: "Two",
          email: "two@kongu.edu",
          department: "CSE",
          account_status: "Active",
        },
      ],
    });
    const ambRes = await ambiguous.invoke(
      makeBrokerRequest({ identifier: "DUP01", password: "Password123!", requestedRole: "student" })
    );
    expect(ambRes.status).toBe(401);
    expect(ambiguous.signInWithPasswordMock).not.toHaveBeenCalled();

    const inactive = makeBrokerHarness({
      profiles: [
        {
          id: "u-stu-1",
          role: "student",
          identifier: "22CSE048",
          name: "Aarav",
          email: "22cse048@kongu.edu",
          department: "CSE",
          account_status: "Suspended",
        },
      ],
    });
    const inactRes = await inactive.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(inactRes.status).toBe(401);
    const inactBody = await inactRes.json();
    expect(JSON.stringify(inactBody)).not.toMatch(/suspended|inactive|@kongu/i);
  });

  it("handles TOCTOU post-auth suspension by revoking ONLY the new session with local scope", async () => {
    let flipOnCheck = true;
    const h = makeBrokerHarness({
      onBeforeFreshProfileLookup: () => {
        if (flipOnCheck) {
          flipOnCheck = false;
          h.profiles[0].account_status = "Suspended";
        }
      },
    });

    const res = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(res.status).toBe(401);
    expect(h.signOutAdminMock).toHaveBeenCalledWith("jwt-access-1", "local");
  });

  it("fails closed with 503 and local signOut when post-auth RPC fails or returns malformed profile", async () => {
    const ledgerErr = new InMemoryRateLimitLedger();
    const rpcErrHarness = makeBrokerHarness({
      ledger: ledgerErr,
      overrideFreshLookupResponse: (callNo) =>
        callNo === 2 ? { data: null, error: { message: "db transient error", code: "57014" } } : null,
    });
    const resErr = await rpcErrHarness.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(resErr.status).toBe(503);
    const bodyErr = await resErr.json();
    expect(bodyErr.code).toBe("AUTH_UNAVAILABLE");
    expect(rpcErrHarness.signOutAdminMock).toHaveBeenCalledWith("jwt-access-1", "local");
    expect(Array.from(ledgerErr.requests.values())[0].status).toBe("CANCELLED");

    const ledgerMalformed = new InMemoryRateLimitLedger();
    const malformedHarness = makeBrokerHarness({
      ledger: ledgerMalformed,
      overrideFreshLookupResponse: (callNo) =>
        callNo === 2
          ? {
              data: {
                match_count: 1,
                profile: {
                  id: "u-stu-1",
                  role: "student",
                  identifier: "22CSE048",
                  name: 12345,
                  department: "CSE",
                  account_status: "Active",
                },
              },
              error: null,
            }
          : null,
    });
    const resMalformed = await malformedHarness.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(resMalformed.status).toBe(503);
    const bodyMalformed = await resMalformed.json();
    expect(bodyMalformed.code).toBe("AUTH_UNAVAILABLE");
    expect(bodyMalformed.profile).toBeUndefined();
    expect(malformedHarness.signOutAdminMock).toHaveBeenCalledWith("jwt-access-1", "local");
    expect(Array.from(ledgerMalformed.requests.values())[0].status).toBe("CANCELLED");
  });

  it("cancels rate-limit reservation cleanly on GoTrue 5xx without burning attempt quota", async () => {
    const ledger = new InMemoryRateLimitLedger();
    const h = makeBrokerHarness({ ledger, throwOnSignIn: true });

    const res = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(res.status).toBe(503);

    const ipKey = await hmacSha256Hex(VALID_SALT, "ip", "203.0.113.10");
    expect(ledger.buckets.get(ipKey)?.attempt_count).toBe(0);
    const reqState = Array.from(ledger.requests.values())[0];
    expect(reqState.status).toBe("CANCELLED");
  });

  it("enforces idempotent reservation completion, cross-window isolation, concurrent failed-attempt preservation, and cleanup", async () => {
    const ledger = new InMemoryRateLimitLedger();
    const ipKey = await hmacSha256Hex(VALID_SALT, "ip", "203.0.113.10");
    const pairKey = await hmacSha256Hex(VALID_SALT, "pair", "203.0.113.10\0" + "22cse048");
    const idKey = await hmacSha256Hex(VALID_SALT, "id", "22cse048");

    // 2 failed attempts + 1 in-flight concurrent request + 1 successful login
    ledger.reserve({ p_request_id: "req-fail-1", p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
    ledger.complete("req-fail-1", "FAILED");
    ledger.reserve({ p_request_id: "req-fail-2", p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
    ledger.complete("req-fail-2", "FAILED");
    ledger.reserve({ p_request_id: "req-ok-1", p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });

    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(3);

    // Duplicate identical active PENDING retry returns original 3 RESERVED records without double-incrementing
    const firstReservations = ledger.reserve({
      p_request_id: "req-dup-ok",
      p_ip_key: ipKey,
      p_pair_key: pairKey,
      p_id_key: idKey,
    });
    expect(firstReservations.allowed).toBe(true);
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(4);

    const replaySamePending = ledger.reserve({
      p_request_id: "req-dup-ok",
      p_ip_key: ipKey,
      p_pair_key: pairKey,
      p_id_key: idKey,
    });
    expect(replaySamePending.idempotent_replay).toBe(true);
    expect(replaySamePending.allowed).toBe(true);
    expect(replaySamePending.reservations).toEqual(firstReservations.reservations);
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(4);

    // Same request_id reused with different bucket keys must throw/reject
    expect(() =>
      ledger.reserve({
        p_request_id: "req-dup-ok",
        p_ip_key: ipKey,
        p_pair_key: pairKey,
        p_id_key: `${idKey}-other`,
      })
    ).toThrow(/different bucket keys/i);

    // Release req-dup-ok and verify resolved/expired duplicate retries are rejected cleanly
    ledger.complete("req-dup-ok", "SUCCEEDED");
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(3);

    const replayAfterComplete = ledger.reserve({
      p_request_id: "req-dup-ok",
      p_ip_key: ipKey,
      p_pair_key: pairKey,
      p_id_key: idKey,
    });
    expect(replayAfterComplete.idempotent_replay).toBe(true);
    expect(replayAfterComplete.allowed).toBe(false);

    // Incomplete reservation set rejects with zero partial bucket or request mutation
    ledger.reserve({
      p_request_id: "req-partial",
      p_ip_key: ipKey,
      p_pair_key: pairKey,
      p_id_key: idKey,
    });
    const beforePartialCount = ledger.buckets.get(pairKey)!.attempt_count;
    ledger.reservations.delete(`req-partial:${idKey}`);
    expect(() => ledger.complete("req-partial", "SUCCEEDED")).toThrow(
      /Incomplete or inconsistent reservation set/i
    );
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(beforePartialCount);
    expect(ledger.requests.get("req-partial")?.status).toBe("PENDING");
    // Restore reservation before concluding failure/success checks cleanly
    ledger.reservations.set(`req-partial:${idKey}`, {
      request_id: "req-partial",
      bucket_key: idKey,
      bucket_type: "id",
      window_started_at: ledger.buckets.get(idKey)!.window_started_at,
      counted: true,
      state: "RESERVED",
    });
    ledger.complete("req-partial", "CANCELLED");

    // Completing SUCCEEDED releases ONLY req-ok-1's increment (leaves 2 failures intact!)
    const done1 = ledger.complete("req-ok-1", "SUCCEEDED");
    expect(done1.applied).toBe(true);
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(2);

    // Second completion call is a strict no-op (never double-decrements!)
    const done2 = ledger.complete("req-ok-1", "SUCCEEDED");
    expect(done2.applied).toBe(false);
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(2);

    // Cross-window safety: old window completion CANNOT decrement new window counter
    ledger.reserve({ p_request_id: "req-old-win", p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
    ledger.advanceSeconds(950);
    ledger.reserve({ p_request_id: "req-new-win", p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
    ledger.complete("req-new-win", "FAILED");
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(1);

    const lateComplete = ledger.complete("req-old-win", "SUCCEEDED");
    expect(lateComplete.released_count).toBe(0);
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(1);

    // Stale pending request cleanup + expired row deletion
    ledger.advanceSeconds(2500);
    const cleaned = ledger.cleanup(300);
    expect(cleaned.requests_deleted).toBeGreaterThanOrEqual(1);
    expect(cleaned.buckets_deleted).toBeGreaterThanOrEqual(3);
  });

  it("enforces Turnstile challenge after id threshold without hard-locking unknown account", async () => {
    const ledger = new InMemoryRateLimitLedger();
    const ipKey = await hmacSha256Hex(VALID_SALT, "ip", "203.0.113.10");
    const pairKey = await hmacSha256Hex(VALID_SALT, "pair", "203.0.113.10\0" + "22cse048");
    const idKey = await hmacSha256Hex(VALID_SALT, "id", "22cse048");

    for (let i = 1; i <= 5; i++) {
      ledger.reserve({ p_request_id: `pre-${i}`, p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
      ledger.complete(`pre-${i}`, "FAILED");
    }

    const h = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "turnstile-secret" },
      verifyTurnstile: async ({ token }) => ({ success: token === "good-token" }),
    });

    const promptRes = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(promptRes.status).toBe(403);
    const promptBody = await promptRes.json();
    expect(promptBody.code).toBe("CHALLENGE_REQUIRED");

    const passRes = await h.invoke(
      makeBrokerRequest({
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
        turnstileToken: "good-token",
      })
    );
    expect(passRes.status).toBe(200);
    expect(passRes.headers.get("X-SGI-Challenge-Mode")).toBe("verified");

    // When TURNSTILE_SECRET_KEY is absent AND explicit opt-out is set, challenge must NOT silently claim verification passed
    const warnSpy = vi.fn();
    const hNoSecret = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "", requireTurnstile: "false" },
      onChallengeUnconfigured: warnSpy,
    });
    const noSecretRes = await hNoSecret.invoke(
      makeBrokerRequest({
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
      })
    );
    expect(noSecretRes.status).toBe(200);
    expect(noSecretRes.headers.get("X-SGI-Challenge-Mode")).toBe("unconfigured");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces approved 40 / 10 / 5 rate-limit thresholds without locking accounts on the identifier bucket", async () => {
    const ledger = new InMemoryRateLimitLedger();
    const h = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "turnstile-secret-123" },
      signInResponse: {
        data: { session: null, user: null },
        error: { message: "Invalid login credentials", status: 400 },
      },
      verifyTurnstile: async ({ token }) => ({ success: token === "good-tok" }),
    });

    // Attempts 1..5 fail with 401 without Turnstile challenge; 6th (after 5 prior failures) triggers Turnstile 403
    for (let i = 1; i <= 5; i++) {
      const res = await h.invoke(
        makeBrokerRequest({ identifier: "22CSE048", password: "wrong", requestedRole: "student" })
      );
      expect(res.status).toBe(401);
    }

    const sixthPrompt = await h.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "wrong", requestedRole: "student" })
    );
    expect(sixthPrompt.status).toBe(403);

    // Attempts 6..10 with valid Turnstile fail with 401; 11th hits pair threshold (10) -> 429 RATE_LIMITED
    for (let i = 6; i <= 10; i++) {
      const res = await h.invoke(
        makeBrokerRequest({
          identifier: "22CSE048",
          password: "wrong",
          requestedRole: "student",
          turnstileToken: "good-tok",
        })
      );
      expect(res.status).toBe(401);
    }

    const eleventhPairLocked = await h.invoke(
      makeBrokerRequest({
        identifier: "22CSE048",
        password: "wrong",
        requestedRole: "student",
        turnstileToken: "good-tok",
      })
    );
    expect(eleventhPairLocked.status).toBe(429);
    expect(Number(eleventhPairLocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // Same identifier from a second IP is NOT locked out (only requires Turnstile verification)
    const secondIpHarness = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "turnstile-secret-123" },
      verifyTurnstile: async ({ token }) => ({ success: token === "good-tok" }),
    });
    const secondIpOk = await secondIpHarness.invoke(
      makeBrokerRequest(
        {
          identifier: "22CSE048",
          password: "Password123!",
          requestedRole: "student",
          turnstileToken: "good-tok",
        },
        { cfIp: "198.51.100.22" }
      )
    );
    expect(secondIpOk.status).toBe(200);

    // IP threshold: 40 attempts across distinct identifiers allowed on fresh IP; 41st rejected with 429
    const ipLedger = new InMemoryRateLimitLedger();
    const ipH = makeBrokerHarness({
      ledger: ipLedger,
      env: { turnstileSecretKey: "turnstile-secret-123" },
      signInResponse: {
        data: { session: null, user: null },
        error: { message: "Invalid login credentials", status: 400 },
      },
    });
    for (let i = 1; i <= 40; i++) {
      const res = await ipH.invoke(
        makeBrokerRequest(
          { identifier: `22CSE${String(i).padStart(3, "0")}`, password: "wrong", requestedRole: "student" },
          { cfIp: "198.51.100.77" }
        )
      );
      expect(res.status).toBe(401);
    }
    const fortyFirstIpLocked = await ipH.invoke(
      makeBrokerRequest(
        { identifier: "22CSE999", password: "wrong", requestedRole: "student" },
        { cfIp: "198.51.100.77" }
      )
    );
    expect(fortyFirstIpLocked.status).toBe(429);
  });

  it("handles Turnstile siteverify valid, invalid, expired, replayed, HTTP error, network error, and 5s timeout safely", async () => {
    // 1. Direct defaultVerifyTurnstile coverage across outcomes
    const okRes = await defaultVerifyTurnstile({
      secret: "secret-12345",
      token: "valid-tok",
      remoteIp: "203.0.113.10",
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as any,
    });
    expect(okRes).toEqual({ success: true });

    for (const reason of ["invalid-input-response", "timeout-or-duplicate"]) {
      const rejectRes = await defaultVerifyTurnstile({
        secret: "secret-12345",
        token: reason,
        remoteIp: "203.0.113.10",
        fetchFn: vi.fn(
          async () => new Response(JSON.stringify({ success: false, "error-codes": [reason] }), { status: 200 })
        ) as any,
      });
      expect(rejectRes).toEqual({ success: false });
    }

    const httpFailRes = await defaultVerifyTurnstile({
      secret: "secret-12345",
      token: "tok",
      remoteIp: "203.0.113.10",
      fetchFn: vi.fn(async () => new Response("Bad Gateway", { status: 502 })) as any,
    });
    expect(httpFailRes).toEqual({ success: false, infraError: true });

    const netFailRes = await defaultVerifyTurnstile({
      secret: "secret-12345",
      token: "tok",
      remoteIp: "203.0.113.10",
      fetchFn: vi.fn(async () => {
        throw new Error("ECONNRESET");
      }) as any,
    });
    expect(netFailRes).toEqual({ success: false, infraError: true });

    // 5-second timeout aborts hung fetch and returns infraError: true
    vi.useFakeTimers();
    try {
      const hungFetch = vi.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted", "AbortError"));
            });
          })
      );
      const timeoutPromise = defaultVerifyTurnstile({
        secret: "secret-12345",
        token: "tok",
        remoteIp: "203.0.113.10",
        fetchFn: hungFetch as any,
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await timeoutPromise).toEqual({ success: false, infraError: true });
    } finally {
      vi.useRealTimers();
    }

    // 2. Broker reservation cancellation vs commitment across Turnstile errors
    const ledger = new InMemoryRateLimitLedger();
    const ipKey = await hmacSha256Hex(VALID_SALT, "ip", "203.0.113.10");
    const pairKey = await hmacSha256Hex(VALID_SALT, "pair", "203.0.113.10\0" + "22cse048");
    const idKey = await hmacSha256Hex(VALID_SALT, "id", "22cse048");
    for (let i = 1; i <= 5; i++) {
      ledger.reserve({ p_request_id: `ts-${i}`, p_ip_key: ipKey, p_pair_key: pairKey, p_id_key: idKey });
      ledger.complete(`ts-${i}`, "FAILED");
    }

    const infraH = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "turnstile-secret-123" },
      verifyTurnstile: async () => ({ success: false, infraError: true }),
    });
    const infraRes = await infraH.invoke(
      makeBrokerRequest({
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
        turnstileToken: "tok-timeout",
      })
    );
    expect(infraRes.status).toBe(503);
    const infraJson = await infraRes.json();
    expect(infraJson.code).toBe("AUTH_UNAVAILABLE");
    // Cancellation leaves prior attempt_count untouched (5, not 6)
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(5);

    const invalidTokH = makeBrokerHarness({
      ledger,
      env: { turnstileSecretKey: "turnstile-secret-123" },
      verifyTurnstile: async () => ({ success: false }),
    });
    const invalidTokRes = await invalidTokH.invoke(
      makeBrokerRequest({
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
        turnstileToken: "replayed-or-expired-token",
      })
    );
    expect(invalidTokRes.status).toBe(403);
    expect((await invalidTokRes.json()).code).toBe("CHALLENGE_FAILED");
    expect(ledger.buckets.get(pairKey)?.attempt_count).toBe(6);
  });

  it("enforces fail-closed staging Turnstile configuration checks and UI error visibility", async () => {
    expect(isValidTurnstileSecret(undefined)).toBe(false);
    expect(isValidTurnstileSecret("short")).toBe(false);
    expect(isValidTurnstileSecret("secret with whitespace")).toBe(false);
    expect(isValidTurnstileSecret("valid-turnstile-secret")).toBe(true);
    expect(resolveRequireTurnstileFlag(undefined)).toEqual({ valid: true, required: true });
    expect(resolveRequireTurnstileFlag("true")).toEqual({ valid: true, required: true });
    expect(resolveRequireTurnstileFlag("false")).toEqual({ valid: true, required: false });
    expect(resolveRequireTurnstileFlag("maybe").valid).toBe(false);

    // Default staging config with missing TURNSTILE_SECRET_KEY fails closed with 500 before any RPC
    const missingSecret = makeBrokerHarness({
      env: { turnstileSecretKey: "" },
    });
    const missingRes = await missingSecret.invoke(
      makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
    );
    expect(missingRes.status).toBe(500);
    expect(missingSecret.rpcSpy).not.toHaveBeenCalled();

    // Invalid AUTH_REQUIRE_TURNSTILE or whitespace secret fails closed with 500
    for (const badEnv of [
      { requireTurnstile: "invalid-flag", turnstileSecretKey: "turnstile-secret-123" },
      { requireTurnstile: "false", turnstileSecretKey: "bad secret spaces" },
    ]) {
      const badCfg = makeBrokerHarness({ env: badEnv });
      const res = await badCfg.invoke(
        makeBrokerRequest({ identifier: "22CSE048", password: "Password123!", requestedRole: "student" })
      );
      expect(res.status).toBe(500);
      expect(badCfg.rpcSpy).not.toHaveBeenCalled();
    }

    // Frontend TurnstileChallengeWidget renders clear configuration error when VITE_TURNSTILE_SITE_KEY is absent
    const missingKeyHtml = renderToStaticMarkup(
      React.createElement(TurnstileChallengeWidget, {
        onTokenChange: () => undefined,
        siteKeyOverride: "",
      })
    );
    expect(missingKeyHtml).toContain("VITE_TURNSTILE_SITE_KEY");
    expect(missingKeyHtml).not.toContain("turnstile-secret");

    const configuredHtml = renderToStaticMarkup(
      React.createElement(TurnstileChallengeWidget, {
        onTokenChange: () => undefined,
        siteKeyOverride: "cf-site-public-123",
      })
    );
    expect(configuredHtml).toContain('data-testid="turnstile-challenge-panel"');
    expect(configuredHtml).not.toContain("VITE_TURNSTILE_SITE_KEY");
  });

  it("resets spent, expired, and context-changed Turnstile tokens deterministically in login state lifecycle", () => {
    // 1. Server requests challenge -> widget required & nonce incremented
    let state = reduceLoginChallengeState(INITIAL_LOGIN_CHALLENGE_STATE, {
      type: "LOGIN_FAILED",
      serverRequestedChallenge: true,
      hadSubmittedToken: false,
    });
    expect(state.challengeRequired).toBe(true);
    expect(state.turnstileToken).toBe("");
    expect(state.turnstileResetNonce).toBe(1);

    // 2. User solves CAPTCHA then submits wrong password (401, serverRequestedChallenge: false) -> token cleared & resetNonce incremented!
    state = reduceLoginChallengeState(state, { type: "TOKEN_UPDATED", token: "cf-single-use-1" });
    expect(state.turnstileToken).toBe("cf-single-use-1");
    state = reduceLoginChallengeState(state, {
      type: "LOGIN_FAILED",
      serverRequestedChallenge: false,
      hadSubmittedToken: true,
    });
    expect(state.challengeRequired).toBe(true);
    expect(state.turnstileToken).toBe("");
    expect(state.turnstileResetNonce).toBe(2);

    // 3. Challenge failure (403 CHALLENGE_FAILED) clears token and increments resetNonce
    state = reduceLoginChallengeState(state, { type: "TOKEN_UPDATED", token: "cf-bad-2" });
    state = reduceLoginChallengeState(state, {
      type: "LOGIN_FAILED",
      serverRequestedChallenge: true,
      hadSubmittedToken: true,
    });
    expect(state.turnstileToken).toBe("");
    expect(state.turnstileResetNonce).toBe(3);

    // 4. Token expiry clears stale token
    state = reduceLoginChallengeState(state, { type: "TOKEN_UPDATED", token: "cf-expiring-3" });
    state = reduceLoginChallengeState(state, { type: "TOKEN_EXPIRED" });
    expect(state.turnstileToken).toBe("");

    // 5. Identifier change & role change clear challenge state & token
    state = reduceLoginChallengeState(state, { type: "TOKEN_UPDATED", token: "cf-temp-4" });
    const afterIdChange = reduceLoginChallengeState(state, { type: "IDENTIFIER_CHANGED" });
    expect(afterIdChange.challengeRequired).toBe(false);
    expect(afterIdChange.turnstileToken).toBe("");

    const afterRoleChange = reduceLoginChallengeState(state, { type: "ROLE_CHANGED" });
    expect(afterRoleChange.challengeRequired).toBe(false);
    expect(afterRoleChange.turnstileToken).toBe("");

    // 6. Successful login clears challenge state
    const afterSuccess = reduceLoginChallengeState(state, { type: "LOGIN_SUCCEEDED" });
    expect(afterSuccess.challengeRequired).toBe(false);
    expect(afterSuccess.turnstileToken).toBe("");
  });

  it("enforces owner, assigned-mentor, and admin private attachment authorization while denying unrelated users", () => {
    const profiles = [
      { id: "stu-1", role: "student", account_status: "Active", assigned_mentor_id: "mtr-1" },
      { id: "stu-2", role: "student", account_status: "Active", assigned_mentor_id: "mtr-2" },
      { id: "mtr-1", role: "mentor", account_status: "Active", assigned_mentor_id: null },
      { id: "mtr-2", role: "mentor", account_status: "Active", assigned_mentor_id: null },
      { id: "adm-1", role: "admin", account_status: "Active", assigned_mentor_id: null },
      { id: "mtr-susp", role: "mentor", account_status: "Suspended", assigned_mentor_id: null },
    ];

    const canSelectSgiAttachment = (actorId: string, objectPath: string): boolean => {
      const actor = profiles.find((p) => p.id === actorId && p.account_status === "Active");
      if (!actor) return false;
      if (actor.role === "admin") return true;
      const topFolder = objectPath.split("/")[0] ?? "";
      if (topFolder === actor.id) return true;
      if (actor.role === "mentor") {
        return profiles.some((s) => s.id === topFolder && s.assigned_mentor_id === actor.id);
      }
      return false;
    };

    const stuDoc = "stu-1/1700000_od_proof.pdf";
    expect(canSelectSgiAttachment("stu-1", stuDoc)).toBe(true); // Owner
    expect(canSelectSgiAttachment("mtr-1", stuDoc)).toBe(true); // Assigned mentor
    expect(canSelectSgiAttachment("adm-1", stuDoc)).toBe(true); // Admin
    expect(canSelectSgiAttachment("stu-2", stuDoc)).toBe(false); // Unrelated student denied
    expect(canSelectSgiAttachment("mtr-2", stuDoc)).toBe(false); // Unassigned mentor denied
    expect(canSelectSgiAttachment("mtr-susp", "stu-1/file.pdf")).toBe(false); // Suspended denied
    expect(canSelectSgiAttachment("mtr-1", "non-uuid-folder/doc.pdf")).toBe(false);
  });

  it("surfaces 429 retryAfter, 403 challenge, and 401 errors cleanly in frontend auth helpers without anonymous connectivity probes", async () => {
    const rateLimitedClient = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        setSession: vi.fn(),
        signOut: vi.fn(async () => ({ error: null })),
      },
      functions: {
        invoke: vi.fn(async () => ({
          data: null,
          error: {
            message: "Edge Function returned non-2xx",
            context: {
              status: 429,
              json: async () => ({
                error: "Too many sign-in attempts.",
                code: "RATE_LIMITED",
                retryAfterSeconds: 45,
              }),
            },
          },
        })),
      },
      rpc: vi.fn(),
    } as unknown as SupabaseClient;

    await expect(
      authenticateWithSupabaseCredentials({
        client: rateLimitedClient,
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/45s/);

    // 403 CHALLENGE_REQUIRED surfaces typed AuthBrokerError with challengeRequired = true
    const challengeInvokeMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: {
          message: "Edge Function returned non-2xx",
          context: {
            status: 403,
            json: async () => ({
              error: "Additional verification required before trying again.",
              code: "CHALLENGE_REQUIRED",
              challengeRequired: true,
            }),
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          session: { access_token: "tk-1", refresh_token: "rk-1" },
        },
        error: null,
      });

    const challengeClient = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        setSession: vi.fn(async () => ({
          data: { user: { id: "u-stu-1", email: "22cse048@kongu.edu" } },
          error: null,
        })),
        signOut: vi.fn(async () => ({ error: null })),
      },
      functions: { invoke: challengeInvokeMock },
      from: vi.fn(() => {
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: {
              id: "u-stu-1",
              role: "student",
              identifier: "22CSE048",
              name: "Aarav Karthik",
              department: "CSE",
              account_status: "Active",
            },
            error: null,
          }),
        };
        return q;
      }),
      rpc: vi.fn(),
    } as unknown as SupabaseClient;

    let caughtChallenge: unknown = null;
    try {
      await authenticateWithSupabaseCredentials({
        client: challengeClient,
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
      });
    } catch (err) {
      caughtChallenge = err;
    }
    expect(caughtChallenge).toBeInstanceOf(AuthBrokerError);
    expect((caughtChallenge as AuthBrokerError).challengeRequired).toBe(true);

    const solvedSession = await authenticateWithSupabaseCredentials({
      client: challengeClient,
      identifier: "22CSE048",
      password: "Password123!",
      requestedRole: "student",
      turnstileToken: "cf-solved-token",
    });
    expect(solvedSession.identifier).toBe("22CSE048");
    expect(challengeInvokeMock).toHaveBeenLastCalledWith("auth-login", {
      body: {
        identifier: "22CSE048",
        password: "Password123!",
        requestedRole: "student",
        turnstileToken: "cf-solved-token",
      },
    });

    const loggedOutReport = await checkSupabaseConnectivity(rateLimitedClient);
    expect(loggedOutReport.schemaReady).toBe(false);
    expect((rateLimitedClient.rpc as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("verifies Migration 0008 SQL, config.toml, and post_deploy_schedules.sql enforce all security boundaries locally", () => {
    const m008 = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/202612060008_authentication_security_hardening.sql"),
      "utf8"
    );
    const configToml = fs.readFileSync(path.resolve(process.cwd(), "supabase/config.toml"), "utf8");
    const cronSql = fs.readFileSync(path.resolve(process.cwd(), "supabase/post_deploy_schedules.sql"), "utf8");

    // 1. Every SECURITY DEFINER function in 0008 sets search_path = pg_catalog, public, pg_temp
    const definerBlocks = m008.split(/CREATE OR REPLACE FUNCTION\s+/i).slice(1);
    for (const block of definerBlocks) {
      if (/SECURITY DEFINER/i.test(block.split(/AS\s+\$\$/i)[0])) {
        expect(block.split(/AS\s+\$\$/i)[0]).toMatch(/SET search_path\s*=\s*pg_catalog,\s*public,\s*pg_temp/i);
      }
    }

    // 2. Private rate-limit tables & RPCs revoke PUBLIC, anon, authenticated and grant service_role only
    expect(m008).toMatch(/REVOKE ALL ON TABLE[\s\S]*auth_rate_limits[\s\S]*FROM PUBLIC, anon, authenticated;/i);
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.reserve_auth_login_buckets[\s\S]*TO service_role;/i);
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.complete_auth_login_reservations[\s\S]*TO service_role;/i);
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.cleanup_expired_auth_rate_limits[\s\S]*TO service_role;/i);
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.resolve_login_profile_for_broker\(text\) TO service_role;/i);

    // 3. Health/time RPCs revoke anon/PUBLIC & grant only authenticated, service_role
    expect(m008).toMatch(/CREATE OR REPLACE FUNCTION public\.get_server_time\(\)[\s\S]*SECURITY INVOKER/i);
    expect(m008).toMatch(/REVOKE ALL ON FUNCTION public\.check_sgi_schema_health\(\) FROM PUBLIC, anon, authenticated, service_role;/i);
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.check_sgi_schema_health\(\) TO authenticated, service_role;/i);

    // 4. Legacy resolve_login_email retains temporary anon grant in 0008 (until 0009) and handles ambiguity
    expect(m008).toMatch(/GRANT EXECUTE ON FUNCTION public\.resolve_login_email\(text\) TO anon, authenticated, service_role;/i);
    expect(m008).toMatch(/LIMIT 2[\s\S]*IF v_count <> 1 THEN[\s\S]*RETURN NULL;/i);

    // 5. Active-account enforcement in current_sgi_role + broad RLS + storage folder/mentor ownership + NULL-safe LEAP RPCs
    expect(m008).toMatch(/CREATE OR REPLACE FUNCTION public\.current_sgi_role\(\)[\s\S]*account_status = 'Active'/i);
    expect(m008).toMatch(/DROP POLICY IF EXISTS profiles_self_update_policy ON public\.profiles;/i);
    expect(m008).toMatch(/DROP POLICY IF EXISTS leap_windows_read_authenticated ON public\.leap_registration_windows;/i);
    expect(m008).toMatch(/CREATE POLICY sgi_avatars_owner_write ON storage\.objects[\s\S]*\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/i);
    expect(m008).toMatch(/CREATE POLICY sgi_attachments_auth_write ON storage\.objects[\s\S]*\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/i);
    expect(m008).toMatch(/CREATE POLICY sgi_attachments_read ON storage\.objects[\s\S]*p\.id::text = \(storage\.foldername\(name\)\)\[1\][\s\S]*p\.assigned_mentor_id = auth\.uid\(\)/i);
    expect(m008).not.toMatch(/CREATE POLICY sgi_attachments_read ON storage\.objects\s*FOR SELECT TO authenticated\s*USING \(bucket_id = 'sgi-attachments' AND public\.current_sgi_role\(\) IS NOT NULL\);/i);
    expect(m008).toMatch(/REVOKE ALL ON FUNCTION public\.submit_leap_application[\s\S]*FROM PUBLIC, anon/i);
    expect(m008).toMatch(/IS DISTINCT FROM/);

    // 6. Approved rate-limit defaults (40 / 10 / 5, 900s, 1800s TTL), reservation guard, duplicate request_id, & rollover
    expect(m008).toMatch(/p_ip_max_attempts integer DEFAULT 40/i);
    expect(m008).toMatch(/p_pair_max_attempts integer DEFAULT 10/i);
    expect(m008).toMatch(/p_id_challenge_threshold integer DEFAULT 5/i);
    expect(m008).toMatch(/p_ttl_seconds integer DEFAULT 1800/i);
    expect(m008).toMatch(/Duplicate request_id cannot be reused with different bucket keys/i);
    expect(m008).toMatch(/v_total_res <> 3[\s\S]*Incomplete or inconsistent reservation set/i);
    expect(m008).toMatch(/IF NOT \(v_ip_allowed AND v_pair_allowed\)[\s\S]*challenge_until = CASE/i);

    // 7. Edge gateway config & daily cleanup schedule
    expect(configToml).toMatch(/\[functions\.auth-login\]\r?\nverify_jwt\s*=\s*false/);
    expect(cronSql).toMatch(/sgi-daily-auth-rate-limit-cleanup/);
    expect(cronSql).toMatch(/30 21 \* \* \*/);
  });

  it("verifies forward-only Migration 0020 fixes CHR(0) while preserving security, grants, and returned broker fields", () => {
    const migrationFiles = fs
      .readdirSync(path.resolve(process.cwd(), "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const idx0019 = migrationFiles.indexOf("202612060019_stage51k_audit_remediation.sql");
    const idx0020 = migrationFiles.indexOf("202612060020_fix_resolve_login_profile_null_char.sql");
    expect(idx0019).toBeGreaterThanOrEqual(0);
    expect(idx0020).toBe(idx0019 + 1);

    const m020 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/202612060020_fix_resolve_login_profile_null_char.sql"
      ),
      "utf8"
    );
    const fnSection = m020.slice(m020.indexOf("CREATE OR REPLACE FUNCTION"));

    expect(fnSection).toContain("CREATE OR REPLACE FUNCTION public.resolve_login_profile_for_broker(p_identifier text)");
    expect(fnSection).toContain("RETURNS jsonb");
    expect(fnSection).toContain("SECURITY DEFINER");
    expect(fnSection).toMatch(/SET search_path TO 'pg_catalog',\s*'public',\s*'pg_temp'/i);
    expect(fnSection).toContain("LOWER(TRIM(COALESCE(p_identifier, '')))");
    expect(fnSection).toContain("IF POSITION('%' IN v_clean) > 0 THEN");
    expect(fnSection).not.toMatch(/CHR\s*\(\s*0\s*\)/i);
    expect(fnSection).toMatch(
      /REVOKE ALL ON FUNCTION public\.resolve_login_profile_for_broker\(text\)\s+FROM PUBLIC, anon, authenticated, service_role;/i
    );
    expect(fnSection).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.resolve_login_profile_for_broker\(text\)\s+TO service_role;/i
    );

    for (const field of [
      "id",
      "role",
      "identifier",
      "roll_no",
      "reg_no",
      "mentor_code",
      "name",
      "email",
      "phone",
      "department",
      "year_label",
      "section",
      "batch_no",
      "current_semester",
      "assigned_mentor_id",
      "assigned_mentor_code",
      "account_status",
      "avatar_url",
      "profile_completed",
      "registration_status",
      "registration_activation_state",
    ]) {
      expect(fnSection).toContain(`'${field}'`);
    }
  });

  it("authenticates Admin-provisioned Mentors without student registration rows and fails closed on role mismatch or banned/unconfirmed Auth state", async () => {
    const h = makeBrokerHarness({
      profiles: [
        {
          id: "u-mtr-admin-created",
          role: "mentor",
          identifier: "MTG000",
          roll_no: null,
          reg_no: null,
          mentor_code: "MTG000",
          name: "Dr. Karthik",
          email: "karthik.mentor@kongu.edu",
          department: "CSE",
          account_status: "Active",
          registration_status: null,
          registration_activation_state: null,
        },
        {
          id: "u-mtr-stale-reg-row",
          role: "mentor",
          identifier: "MTG001",
          roll_no: null,
          reg_no: null,
          mentor_code: "MTG001",
          name: "Dr. Priya",
          email: "priya.mentor@kongu.edu",
          department: "ECE",
          account_status: "Active",
          registration_status: "PENDING",
          registration_activation_state: "PENDING_UNBAN",
        },
      ],
    });

    // Authenticates by mentor_code/identifier and email with requestedRole = "mentor"
    for (const idInput of ["MTG000", "mtg000", "karthik.mentor@kongu.edu"]) {
      const okRes = await h.invoke(
        makeBrokerRequest({ identifier: idInput, password: "MentorPassword!1", requestedRole: "mentor" })
      );
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson.profile?.role).toBe("mentor");
      expect(okJson.profile?.identifier).toBe("MTG000");
      expect(okJson.profile?.mentor_code).toBe("MTG000");
    }

    // Mentor/Admin logins are never blocked by student self-registration activation checks
    const nonStudentBypassRes = await h.invoke(
      makeBrokerRequest({ identifier: "MTG001", password: "MentorPassword!1", requestedRole: "mentor" })
    );
    expect(nonStudentBypassRes.status).toBe(200);

    // Role mismatch (attempting Student or Admin login with Mentor account) fails closed 401
    for (const wrongRole of ["student", "admin"] as const) {
      const wrongRoleRes = await h.invoke(
        makeBrokerRequest({ identifier: "MTG000", password: "MentorPassword!1", requestedRole: wrongRole })
      );
      expect(wrongRoleRes.status).toBe(401);
      expect((await wrongRoleRes.json()).code).toBe("INVALID_CREDENTIALS");
    }

    // GoTrue unconfirmed / banned errors map cleanly to 401 INVALID_CREDENTIALS
    for (const authErrMsg of ["Email not confirmed", "User is banned", "Invalid login credentials"]) {
      const hErr = makeBrokerHarness({
        profiles: [
          {
            id: "u-mtr-admin-created",
            role: "mentor",
            identifier: "MTG000",
            roll_no: null,
            mentor_code: "MTG000",
            name: "Dr. Karthik",
            email: "karthik.mentor@kongu.edu",
            department: "CSE",
            account_status: "Active",
          },
        ],
        signInResponse: {
          data: { session: null, user: null },
          error: { message: authErrMsg, status: 400 },
        },
      });
      const errRes = await hErr.invoke(
        makeBrokerRequest({ identifier: "MTG000", password: "MentorPassword!1", requestedRole: "mentor" })
      );
      expect(errRes.status).toBe(401);
      expect((await errRes.json()).code).toBe("INVALID_CREDENTIALS");
    }
  });
});
