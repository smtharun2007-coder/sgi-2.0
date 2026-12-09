import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SupabaseAdminLike } from "../../supabase/functions/_shared/security";
import {
  MAX_PUSH_PLAINTEXT_BYTES,
  base64UrlDecode,
  base64UrlEncode,
  buildSanitizedPushPayloadBytes,
  computeRetryBackoffSeconds,
  encryptWebPushPayload,
  isAllowedWebPushHostname,
  isBlockedInternalHostname,
  loadValidatedVapidConfig,
  sendEncryptedWebPush,
  validatePushEndpointUrl,
  validatePushTargetPath,
  validateSubscriberKeyMaterialAsync,
  validateVapidSubject,
  verifyPushEndpointNetworkSafety,
} from "../../supabase/functions/_shared/webPush";
import { handlePushSubscriptions } from "../../supabase/functions/push-subscriptions/handler";
import {
  createRowFinalizationGuard,
  handleScheduledWebPushDispatch,
} from "../../supabase/functions/scheduled-web-push-dispatch/handler";

const ROOT_DIR = path.resolve(__dirname, "../..");
const CRON_SECRET = "sgi-stage3-test-cron-secret-0123456789abcdef";

async function createEphemeralTestVapidEnv(): Promise<{
  publicKey: string;
  privateKey: string;
  subject: string;
  verifyPublicKey: CryptoKey;
}> {
  const kp = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const jwkPriv = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return {
    publicKey: base64UrlEncode(rawPub),
    privateKey: String(jwkPriv.d),
    subject: "mailto:notifications@sgi.example.edu",
    verifyPublicKey: kp.publicKey,
  };
}

async function createEphemeralSubscriberKeys() {
  const kp = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  return {
    keyPair: kp,
    p256dh: base64UrlEncode(rawPub),
    auth: base64UrlEncode(auth),
    rawPub,
    rawAuth: auth,
  };
}

/**
 * Verifies RFC 8291 + RFC 8188 (`aes128gcm`) ciphertext can actually be decrypted
 * using subscriber ECDH private key and auth secret.
 */
async function decryptAes128GcmPayload(params: {
  encryptedBody: Uint8Array;
  uaPrivateKey: CryptoKey;
  uaPublicBytes: Uint8Array<ArrayBuffer>;
  authBytes: Uint8Array<ArrayBuffer>;
}): Promise<string> {
  const body = params.encryptedBody;
  const salt = body.slice(0, 16);
  const idLen = body[20];
  const asPublicBytes = body.slice(21, 21 + idLen);
  const ciphertext = body.slice(21 + idLen);

  const asPublicKey = await crypto.subtle.importKey(
    "raw",
    asPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asPublicKey },
      params.uaPrivateKey,
      256
    )
  );

  const enc = new TextEncoder();
  const infoPrefix = enc.encode("WebPush: info\u0000");
  const webPushInfo = new Uint8Array(
    infoPrefix.length + params.uaPublicBytes.length + asPublicBytes.length
  );
  webPushInfo.set(infoPrefix, 0);
  webPushInfo.set(params.uaPublicBytes, infoPrefix.length);
  webPushInfo.set(asPublicBytes, infoPrefix.length + params.uaPublicBytes.length);

  const hkdf1 = await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, ["deriveBits"]);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: params.authBytes, info: webPushInfo },
      hkdf1,
      256
    )
  );

  const hkdf2 = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: enc.encode("Content-Encoding: aes128gcm\u0000"),
      },
      hkdf2,
      128
    )
  );
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: enc.encode("Content-Encoding: nonce\u0000"),
      },
      hkdf2,
      96
    )
  );

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext)
  );
  // Strip trailing 0x02 delimiter
  expect(padded[padded.length - 1]).toBe(0x02);
  return new TextDecoder().decode(padded.slice(0, padded.length - 1));
}

interface SimSubRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string | null;
  platform: string | null;
  user_agent: string | null;
  is_active: boolean;
  failed_count: number;
  expires_at: string | null;
  last_delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

interface SimDeliveryRow {
  id: string;
  notification_id: string;
  subscription_id: string;
  status: "PENDING" | "PROCESSING" | "SENT" | "FAILED" | "EXPIRED_ENDPOINT";
  attempt_count: number;
  next_attempt_at: string;
  locked_at: string | null;
  sent_at: string | null;
  last_http_status: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * In-memory PostgreSQL/Supabase simulator matching Migration 0010/0011 constraints and RPCs
 * (mocked boundary; live SQL requires PostgreSQL runtime verification).
 */
function createStage3MockAdmin(options?: {
  nowMs?: number;
  profiles?: Array<Record<string, unknown>>;
  notifications?: Array<Record<string, unknown>>;
  preferences?: Array<Record<string, unknown>>;
  subscriptions?: SimSubRow[];
  deliveries?: SimDeliveryRow[];
}) {
  let nowMs = options?.nowMs ?? Date.parse("2026-12-08T14:00:00.000Z");
  const profiles = [...(options?.profiles ?? [
    { id: "stu-1", role: "student", identifier: "22CSE048", name: "Aarav", email: "a@kongu.edu", account_status: "Active" },
    { id: "stu-2", role: "student", identifier: "22CSE019", name: "Priya", email: "p@kongu.edu", account_status: "Active" },
    { id: "stu-pending", role: "student", identifier: "22CSE099", name: "Pend", email: "x@kongu.edu", account_status: "Pending" },
  ])];
  const notifications = [...(options?.notifications ?? [])];
  const preferences = [...(options?.preferences ?? [])];
  const subscriptions: SimSubRow[] = [...(options?.subscriptions ?? [])];
  const deliveries: SimDeliveryRow[] = [...(options?.deliveries ?? [])];
  const scheduledJobRuns: Array<Record<string, unknown>> = [];
  let idSeq = 1;

  const tokenToUser: Record<string, { id: string; email: string }> = {
    "jwt-stu-1": { id: "stu-1", email: "a@kongu.edu" },
    "jwt-stu-2": { id: "stu-2", email: "p@kongu.edu" },
    "jwt-pending": { id: "stu-pending", email: "x@kongu.edu" },
  };

  const client: SupabaseAdminLike = {
    auth: {
      getUser: async (token: string) => {
        const u = tokenToUser[token];
        if (!u) return { data: { user: null }, error: { message: "Invalid JWT" } };
        return { data: { user: u }, error: null };
      },
    },
    from: (table: string) => {
      const filters: Array<{ col: string; val: unknown }> = [];
      let op: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;
      let orderCol: string | null = null;

      const exec = async (mode: "many" | "single" | "maybeSingle") => {
        if (table === "profiles") {
          const rows = profiles.filter((p) => filters.every((f) => p[f.col] === f.val));
          return mode === "many"
            ? { data: rows, error: null }
            : { data: rows[0] ?? null, error: rows[0] ? null : { message: "Not found" } };
        }

        if (table === "scheduled_job_runs" && op === "insert" && payload) {
          const rec = { id: `job-${idSeq++}`, executed_at: new Date(nowMs).toISOString(), ...payload };
          scheduledJobRuns.push(rec);
          return { data: rec, error: null };
        }

        if (table === "push_subscriptions") {
          if (op === "select") {
            let rows = subscriptions.filter((s) =>
              filters.every((f) => (s as unknown as Record<string, unknown>)[f.col] === f.val)
            );
            if (orderCol) {
              rows = [...rows].sort((a, b) =>
                String((b as unknown as Record<string, unknown>)[orderCol!] ?? "").localeCompare(
                  String((a as unknown as Record<string, unknown>)[orderCol!] ?? "")
                )
              );
            }
            if (mode === "maybeSingle") return { data: rows[0] ?? null, error: null };
            if (mode === "single") {
              return rows[0]
                ? { data: rows[0], error: null }
                : { data: null, error: { message: "Not found" } };
            }
            return { data: rows, error: null };
          }

          if (op === "insert" && payload) {
            if (subscriptions.some((s) => s.endpoint === payload!.endpoint)) {
              return {
                data: null,
                error: { code: "23505", message: 'duplicate key value violates unique constraint "push_subscriptions_endpoint_key"' },
              };
            }
            const createdAt = new Date(nowMs).toISOString();
            const row: SimSubRow = {
              id: `sub-${idSeq++}`,
              user_id: String(payload.user_id),
              endpoint: String(payload.endpoint),
              p256dh: String(payload.p256dh),
              auth: String(payload.auth),
              device_label: (payload.device_label as string | null) ?? null,
              platform: (payload.platform as string | null) ?? null,
              user_agent: (payload.user_agent as string | null) ?? null,
              is_active: Boolean(payload.is_active ?? true),
              failed_count: Number(payload.failed_count ?? 0),
              expires_at: (payload.expires_at as string | null) ?? null,
              last_delivered_at: null,
              created_at: createdAt,
              updated_at: String(payload.updated_at ?? createdAt),
            };
            subscriptions.push(row);
            return { data: row, error: null };
          }

          if (op === "update" && payload) {
            const matches = subscriptions.filter((s) =>
              filters.every((f) => (s as unknown as Record<string, unknown>)[f.col] === f.val)
            );
            if (matches.length === 0) {
              return { data: mode === "many" ? [] : null, error: mode === "single" ? { message: "Not found" } : null };
            }
            const updatedRows = matches.map((m) => Object.assign(m, payload));
            return { data: mode === "many" ? updatedRows : updatedRows[0], error: null };
          }
        }

        return { data: null, error: { message: `Unhandled query ${table}/${op}` } };
      };

      const qb: any = {
        select: () => qb,
        insert: (p: Record<string, unknown>) => {
          op = "insert";
          payload = p;
          return qb;
        },
        update: (p: Record<string, unknown>) => {
          op = "update";
          payload = p;
          return qb;
        },
        eq: (col: string, val: unknown) => {
          filters.push({ col, val });
          return qb;
        },
        order: (col: string) => {
          orderCol = col;
          return qb;
        },
        maybeSingle: () => exec("maybeSingle"),
        single: () => exec("single"),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          exec("many").then(res, rej),
      };
      return qb;
    },
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === "claim_due_push_deliveries") {
        const limit = Number(params?.p_batch_limit ?? 50);
        const staleMins = Number(params?.p_stale_lock_minutes ?? 10);
        const maxAttempts = Number(params?.p_max_attempts ?? 5);
        const staleCutoffMs = nowMs - staleMins * 60_000;
        const nowIso = new Date(nowMs).toISOString();

        // Close abandoned PROCESSING rows >= maxAttempts
        for (const d of deliveries) {
          const lockMs = d.locked_at ? Date.parse(d.locked_at) : Date.parse(d.updated_at);
          if (d.status === "PROCESSING" && lockMs <= staleCutoffMs && d.attempt_count >= maxAttempts) {
            d.status = "FAILED";
            d.locked_at = null;
            d.next_attempt_at = "infinity";
            d.updated_at = nowIso;
          }
        }

        const due = deliveries
          .filter((d) => {
            if (d.attempt_count >= maxAttempts) return false;
            if ((d.status === "PENDING" || d.status === "FAILED") && d.next_attempt_at !== "infinity") {
              return Date.parse(d.next_attempt_at) <= nowMs;
            }
            if (d.status === "PROCESSING" && d.locked_at) {
              return Date.parse(d.locked_at) <= staleCutoffMs;
            }
            return false;
          })
          .sort((a, b) => a.next_attempt_at.localeCompare(b.next_attempt_at))
          .slice(0, limit);

        const claimed: any[] = [];
        for (const d of due) {
          const wasProcessing = d.status === "PROCESSING";
          d.status = "PROCESSING";
          d.locked_at = nowIso;
          if (wasProcessing) d.attempt_count += 1;
          d.updated_at = nowIso;

          const sub = subscriptions.find((s) => s.id === d.subscription_id);
          const notif = notifications.find((n) => n.id === d.notification_id);
          if (!sub || !notif) continue;
          const pref = preferences.find((p) => p.user_id === sub.user_id);

          claimed.push({
            delivery_id: d.id,
            notification_id: d.notification_id,
            subscription_id: d.subscription_id,
            attempt_count: d.attempt_count,
            locked_at: d.locked_at,
            sub_user_id: sub.user_id,
            endpoint: sub.endpoint,
            p256dh: sub.p256dh,
            auth: sub.auth,
            sub_is_active: sub.is_active,
            sub_expires_at: sub.expires_at,
            recipient_id: notif.recipient_id,
            recipient_role: notif.recipient_role,
            title: notif.title,
            message_plain: notif.message_plain,
            category: notif.category,
            notification_type: notif.notification_type,
            target_path: notif.target_path,
            related_record_id: notif.related_record_id ?? null,
            notification_created_at: notif.created_at,
            push_enabled: pref ? pref.push_enabled !== false : true,
            push_categories: pref ? (pref.push_categories as Record<string, unknown>) : {},
          });
        }
        return { data: claimed, error: null };
      }

      if (fn === "finalize_push_delivery_attempt") {
        const deliveryId = String(params?.p_delivery_id ?? "");
        const expectedLock = String(params?.p_expected_locked_at ?? "");
        const outcome = String(params?.p_outcome ?? "");
        const maxAttempts = Number(params?.p_max_attempts ?? 5);
        const nowIso = new Date(nowMs).toISOString();

        const d = deliveries.find((row) => row.id === deliveryId);
        if (!d || d.status !== "PROCESSING" || d.locked_at !== expectedLock) {
          return { data: { updated: false, reason: "STALE_LOCK_OR_ALREADY_FINALIZED" }, error: null };
        }

        const sub = subscriptions.find((s) => s.id === d.subscription_id);
        const nextAttempt = d.attempt_count + 1;

        if (outcome === "SENT") {
          d.status = "SENT";
          d.attempt_count = nextAttempt;
          d.sent_at = nowIso;
          d.locked_at = null;
          d.last_http_status = (params?.p_http_status as number | null) ?? 201;
          d.last_error = null;
          d.updated_at = nowIso;
          if (sub) {
            sub.failed_count = 0;
            sub.last_delivered_at = nowIso;
          }
          return { data: { updated: true, status: "SENT", attempt_count: nextAttempt }, error: null };
        }

        if (outcome === "EXPIRED_ENDPOINT") {
          d.status = "EXPIRED_ENDPOINT";
          d.attempt_count = nextAttempt;
          d.locked_at = null;
          d.last_http_status = (params?.p_http_status as number | null) ?? 410;
          d.last_error = (params?.p_error as string | null) ?? "410 Gone";
          d.updated_at = nowIso;
          if (sub) {
            sub.is_active = false;
            sub.failed_count += 1;
          }
          for (const sib of deliveries) {
            if (
              sib.subscription_id === d.subscription_id &&
              sib.id !== d.id &&
              (sib.status === "PENDING" || sib.status === "FAILED") &&
              sib.next_attempt_at !== "infinity"
            ) {
              sib.status = "EXPIRED_ENDPOINT";
              sib.locked_at = null;
              sib.last_http_status = d.last_http_status;
              sib.updated_at = nowIso;
            }
          }
          return { data: { updated: true, status: "EXPIRED_ENDPOINT" }, error: null };
        }

        if (outcome === "SUPPRESSED") {
          d.status = "FAILED";
          d.locked_at = null;
          d.next_attempt_at = "infinity";
          d.last_error = (params?.p_error as string | null) ?? "Suppressed";
          d.updated_at = nowIso;
          return { data: { updated: true, status: "SUPPRESSED" }, error: null };
        }

        if (outcome === "DEFERRED") {
          d.status = "PENDING";
          d.locked_at = null;
          const requestedAt = params?.p_next_attempt_at ? String(params.p_next_attempt_at) : null;
          const cooldownIso = new Date(nowMs + 5_000).toISOString();
          const candidateIso = requestedAt ?? cooldownIso;
          d.next_attempt_at =
            Date.parse(candidateIso) > Date.parse(d.next_attempt_at)
              ? candidateIso
              : d.next_attempt_at;
          d.last_error = (params?.p_error as string | null) ?? d.last_error;
          d.updated_at = nowIso;
          return {
            data: { updated: true, status: "DEFERRED", attempt_count: d.attempt_count },
            error: null,
          };
        }

        const isTerminal = outcome === "TERMINAL_FAILED" || nextAttempt >= maxAttempts;
        d.status = "FAILED";
        d.attempt_count = nextAttempt;
        d.locked_at = null;
        d.next_attempt_at = isTerminal
          ? "infinity"
          : String(params?.p_next_attempt_at ?? new Date(nowMs + 60_000).toISOString());
        d.last_http_status = (params?.p_http_status as number | null) ?? null;
        d.last_error = (params?.p_error as string | null) ?? "Delivery failed";
        d.updated_at = nowIso;
        if (sub) sub.failed_count += 1;

        return { data: { updated: true, status: "FAILED", terminal: isTerminal }, error: null };
      }

      return { data: null, error: { message: `Unknown RPC: ${fn}` } };
    },
  };

  return {
    client,
    subscriptions,
    deliveries,
    scheduledJobRuns,
    setNowMs: (next: number) => {
      nowMs = next;
    },
  };
}

describe("Stage 3 — Web Push Backend, VAPID Signing, Subscription Ownership & Outbox Worker (Mocked Boundary)", () => {
  it("authenticates subscription endpoints, rejects bad payloads/ownership takeovers, and supports multiple devices safely", async () => {
    const admin = createStage3MockAdmin();
    const stu1KeysA = await createEphemeralSubscriberKeys();
    const stu1KeysB = await createEphemeralSubscriberKeys();
    const stu1RefreshKeys = await createEphemeralSubscriberKeys();

    // 1. Missing/invalid/pending auth rejected
    const noAuth = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", { method: "GET" }),
      { adminClient: admin.client }
    );
    expect(noAuth.status).toBe(401);

    const pendingAuth = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "GET",
        headers: { Authorization: "Bearer jwt-pending" },
      }),
      { adminClient: admin.client }
    );
    expect(pendingAuth.status).toBe(403);

    // Spoofed user_id in body rejected
    const spoofed = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          user_id: "stu-2",
          endpoint: "https://fcm.googleapis.com/fcm/send/dev-1-1234567890",
          p256dh: stu1KeysA.p256dh,
          auth: stu1KeysA.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(spoofed.status).toBe(403);

    // 2. Invalid payloads (non-HTTPS, localhost SSRF, invalid key sizes)
    for (const badBody of [
      { endpoint: "http://push.example.com/123456789012", p256dh: stu1KeysA.p256dh, auth: stu1KeysA.auth },
      { endpoint: "https://localhost/push/123456789012", p256dh: stu1KeysA.p256dh, auth: stu1KeysA.auth },
      { endpoint: "https://127.0.0.1/push/123456789012", p256dh: stu1KeysA.p256dh, auth: stu1KeysA.auth },
      { endpoint: "https://fcm.googleapis.com/fcm/send/ok-123456", p256dh: base64UrlEncode(new Uint8Array(16)), auth: stu1KeysA.auth },
      { endpoint: "https://fcm.googleapis.com/fcm/send/ok-123456", p256dh: stu1KeysA.p256dh, auth: base64UrlEncode(new Uint8Array(4)) },
    ]) {
      const badResp = await handlePushSubscriptions(
        new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
          method: "POST",
          headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "REGISTER", ...badBody }),
        }),
        { adminClient: admin.client }
      );
      expect(badResp.status).toBe(400);
    }

    // 3. Multi-device registration + idempotent duplicate endpoint update for same user
    const dev1Url = "https://fcm.googleapis.com/fcm/send/stu1-phone-token-001";
    const dev2Url = "https://updates.push.services.mozilla.com/wpush/v2/stu1-laptop-002";

    const reg1 = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          endpoint: dev1Url,
          p256dh: stu1KeysA.p256dh,
          auth: stu1KeysA.auth,
          deviceLabel: "Android Pixel",
          platform: "android",
        }),
      }),
      { adminClient: admin.client }
    );
    expect(reg1.status).toBe(201);

    // Register second device for same user
    const reg2 = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          subscription: { endpoint: dev2Url, keys: { p256dh: stu1KeysB.p256dh, auth: stu1KeysB.auth } },
          deviceLabel: "Windows Edge",
          platform: "windows",
        }),
      }),
      { adminClient: admin.client }
    );
    expect(reg2.status).toBe(201);
    expect(admin.subscriptions).toHaveLength(2);

    // Duplicate same-user REGISTER updates idempotently cleanly without duplicate rows
    const reg1Dup = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          endpoint: dev1Url,
          p256dh: stu1RefreshKeys.p256dh,
          auth: stu1RefreshKeys.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(reg1Dup.status).toBe(200);
    expect(admin.subscriptions).toHaveLength(2);
    expect(admin.subscriptions[0].p256dh).toBe(stu1RefreshKeys.p256dh);

    // 4. Unauthorized ownership takeover blocked (User 2 cannot REGISTER, REFRESH, or DEACTIVATE User 1's endpoint)
    for (const takeoverOp of [
      { operation: "REGISTER", endpoint: dev1Url, p256dh: stu1KeysB.p256dh, auth: stu1KeysB.auth },
      { operation: "REFRESH", endpoint: dev1Url, p256dh: stu1KeysB.p256dh, auth: stu1KeysB.auth },
      { operation: "DEACTIVATE", endpoint: dev1Url },
    ]) {
      const resp = await handlePushSubscriptions(
        new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
          method: "POST",
          headers: { Authorization: "Bearer jwt-stu-2", "Content-Type": "application/json" },
          body: JSON.stringify(takeoverOp),
        }),
        { adminClient: admin.client }
      );
      expect(resp.status).toBe(403);
    }
    expect(admin.subscriptions[0].user_id).toBe("stu-1");
    expect(admin.subscriptions[0].is_active).toBe(true);

    // 5. LIST hides p256dh, auth, and full endpoint URL
    const listResp = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "GET",
        headers: { Authorization: "Bearer jwt-stu-1" },
      }),
      { adminClient: admin.client }
    );
    expect(listResp.status).toBe(200);
    const listJson = await listResp.json();
    expect(listJson.subscriptions).toHaveLength(2);
    expect(JSON.stringify(listJson)).not.toContain(stu1RefreshKeys.p256dh);
    expect(JSON.stringify(listJson)).not.toContain(stu1RefreshKeys.auth);
    expect(JSON.stringify(listJson)).not.toContain(dev1Url);
    expect(listJson.subscriptions[0].endpoint_host).toBeDefined();

    // 6. Owner REFRESH + DEACTIVATE succeed cleanly
    const refreshOk = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REFRESH",
          endpoint: dev2Url,
          p256dh: stu1KeysA.p256dh,
          auth: stu1KeysA.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(refreshOk.status).toBe(200);

    const deactOk = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "DEACTIVATE", endpoint: dev2Url }),
      }),
      { adminClient: admin.client }
    );
    expect(deactOk.status).toBe(200);
    expect(admin.subscriptions.find((s) => s.endpoint === dev2Url)?.is_active).toBe(false);
  });

  it("produces standards-compliant RFC 8291 aes128gcm encrypted payload, valid ES256 VAPID JWT, bounded sizes, and sanitized target_path", async () => {
    const vapid = await createEphemeralTestVapidEnv();
    const subKeys = await createEphemeralSubscriberKeys();

    // Target path sanitization
    expect(validatePushTargetPath("https://evil.example/steal")).toBe("/notifications");
    expect(validatePushTargetPath("//evil.example")).toBe("/notifications");
    expect(validatePushTargetPath("javascript:alert(1)")).toBe("/notifications");
    expect(validatePushTargetPath("/academics/semester/5")).toBe("/academics/semester/5");

    // Large message bounded safely inside MAX_PUSH_PLAINTEXT_BYTES
    const huge = buildSanitizedPushPayloadBytes({
      notificationId: "notif-1",
      title: "T".repeat(400),
      messagePlain: "M".repeat(8000),
      category: "ACADEMIC_APPROVAL",
      targetPath: "https://phish.example",
    });
    expect(huge.bytes.length).toBeLessThanOrEqual(MAX_PUSH_PLAINTEXT_BYTES);
    expect(huge.payload.targetPath).toBe("/notifications");

    await expect(
      encryptWebPushPayload({
        plaintext: new Uint8Array(new ArrayBuffer(MAX_PUSH_PLAINTEXT_BYTES + 1)),
        p256dh: subKeys.p256dh,
        auth: subKeys.auth,
      })
    ).rejects.toThrow(/exceeds/i);

    // End-to-end Worker dispatch with crypto verification
    const admin = createStage3MockAdmin({
      subscriptions: [
        {
          id: "sub-crypto",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/crypto-test-001",
          p256dh: subKeys.p256dh,
          auth: subKeys.auth,
          device_label: "Chrome",
          platform: "windows",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T13:00:00.000Z",
          updated_at: "2026-12-08T13:00:00.000Z",
        },
      ],
      notifications: [
        {
          id: "notif-crypto",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Semester 5 Approved",
          message_plain: "Your Mentor approved Verification.",
          category: "ACADEMIC_APPROVAL",
          notification_type: "ACADEMIC_APPROVAL",
          target_path: "/academics/semester/5",
          related_record_id: "req-55",
          created_at: "2026-12-08T13:55:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "del-crypto",
          notification_id: "notif-crypto",
          subscription_id: "sub-crypto",
          status: "PENDING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T13:55:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:55:00.000Z",
          updated_at: "2026-12-08T13:55:00.000Z",
        },
      ],
    });

    let capturedAuth = "";
    let capturedEncoding = "";
    let capturedBody: Uint8Array | null = null;
    const logs: Array<Record<string, unknown>> = [];

    const resp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      {
        adminClient: admin.client,
        cronSecret: CRON_SECRET,
        envGet: (k) =>
          ({
            VAPID_PUBLIC_KEY: vapid.publicKey,
            VAPID_PRIVATE_KEY: vapid.privateKey,
            VAPID_SUBJECT: vapid.subject,
          })[k],
        logger: (e) => logs.push(e),
        fetchImpl: async (_url, init) => {
          const headers = new Headers(init?.headers);
          capturedAuth = headers.get("Authorization") ?? "";
          capturedEncoding = headers.get("Content-Encoding") ?? "";
          capturedBody = new Uint8Array(init?.body as ArrayBuffer);
          return new Response("", { status: 201 });
        },
      }
    );

    expect(resp.status).toBe(200);
    expect(capturedEncoding).toBe("aes128gcm");
    expect(capturedAuth.startsWith("vapid t=")).toBe(true);

    // Verify ES256 VAPID signature using VAPID public key
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(capturedAuth)!;
    const [hdrB64, payB64, sigB64] = match[1].split(".");
    const sigVerified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.verifyPublicKey,
      base64UrlDecode(sigB64),
      new TextEncoder().encode(`${hdrB64}.${payB64}`)
    );
    expect(sigVerified).toBe(true);
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payB64)));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe("mailto:notifications@sgi.example.edu");

    // Cryptographically decrypt the captured wire payload back to plaintext JSON
    const decryptedText = await decryptAes128GcmPayload({
      encryptedBody: capturedBody!,
      uaPrivateKey: subKeys.keyPair.privateKey,
      uaPublicBytes: subKeys.rawPub,
      authBytes: subKeys.rawAuth,
    });
    const parsedPayload = JSON.parse(decryptedText);
    expect(parsedPayload.title).toBe("Semester 5 Approved");
    expect(parsedPayload.targetPath).toBe("/academics/semester/5");

    // Ensure logs contain zero keys, endpoints, or secrets
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(vapid.privateKey);
    expect(serializedLogs).not.toContain(subKeys.p256dh);
    expect(serializedLogs).not.toContain(subKeys.auth);
    expect(serializedLogs).not.toContain("crypto-test-001");
  });

  it("handles retries with bounded backoff, 404/410 endpoint deactivation, max-attempt termination, concurrency, missing VAPID, and preference suppression", async () => {
    const vapid = await createEphemeralTestVapidEnv();
    const k1 = await createEphemeralSubscriberKeys();
    const k2 = await createEphemeralSubscriberKeys();
    const k3 = await createEphemeralSubscriberKeys();

    expect(computeRetryBackoffSeconds(1)).toBe(60);
    expect(computeRetryBackoffSeconds(2)).toBe(120);
    expect(computeRetryBackoffSeconds(3)).toBe(240);
    expect(computeRetryBackoffSeconds(20)).toBe(3600);

    // 1. Missing VAPID config aborts cleanly BEFORE claiming rows
    const t0 = Date.parse("2026-12-08T14:00:00.000Z");
    const admin = createStage3MockAdmin({
      nowMs: t0,
      subscriptions: [
        {
          id: "sub-retry",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/retry-endpoint-001",
          p256dh: k1.p256dh,
          auth: k1.auth,
          device_label: "Device 1",
          platform: "android",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T13:00:00.000Z",
          updated_at: "2026-12-08T13:00:00.000Z",
        },
        {
          id: "sub-gone",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/gone-endpoint-410",
          p256dh: k2.p256dh,
          auth: k2.auth,
          device_label: "Old Phone",
          platform: "android",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T13:00:00.000Z",
          updated_at: "2026-12-08T13:00:00.000Z",
        },
        {
          id: "sub-suppressed",
          user_id: "stu-2",
          endpoint: "https://fcm.googleapis.com/fcm/send/suppressed-endpoint-001",
          p256dh: k3.p256dh,
          auth: k3.auth,
          device_label: "Laptop",
          platform: "windows",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T13:00:00.000Z",
          updated_at: "2026-12-08T13:00:00.000Z",
        },
      ],
      preferences: [{ user_id: "stu-2", push_enabled: false, push_categories: {} }],
      notifications: [
        {
          id: "n-1",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Test 1",
          message_plain: "Body 1",
          category: "REGISTRATION",
          notification_type: "REGISTRATION",
          target_path: "/dashboard",
          created_at: "2026-12-08T13:55:00.000Z",
        },
        {
          id: "n-2",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Test 2",
          message_plain: "Body 2",
          category: "REGISTRATION",
          notification_type: "REGISTRATION",
          target_path: "/dashboard",
          created_at: "2026-12-08T13:56:00.000Z",
        },
        {
          id: "n-3",
          recipient_id: "stu-2",
          recipient_role: "student",
          title: "Test 3",
          message_plain: "Body 3",
          category: "REGISTRATION",
          notification_type: "REGISTRATION",
          target_path: "/dashboard",
          created_at: "2026-12-08T13:57:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "d-retry",
          notification_id: "n-1",
          subscription_id: "sub-retry",
          status: "PENDING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T13:55:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:55:00.000Z",
          updated_at: "2026-12-08T13:55:00.000Z",
        },
        {
          id: "d-gone",
          notification_id: "n-1",
          subscription_id: "sub-gone",
          status: "PENDING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T13:55:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:55:00.000Z",
          updated_at: "2026-12-08T13:55:00.000Z",
        },
        {
          id: "d-gone-sibling",
          notification_id: "n-2",
          subscription_id: "sub-gone",
          status: "PENDING",
          // Scheduled slightly in the future so it wasn't claimed directly; should still expire with 410!
          attempt_count: 0,
          next_attempt_at: "2026-12-08T14:30:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:56:00.000Z",
          updated_at: "2026-12-08T13:56:00.000Z",
        },
        {
          id: "d-suppressed",
          notification_id: "n-3",
          subscription_id: "sub-suppressed",
          status: "PENDING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T13:57:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:57:00.000Z",
          updated_at: "2026-12-08T13:57:00.000Z",
        },
      ],
    });

    const missingVapidResp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { adminClient: admin.client, cronSecret: CRON_SECRET, envGet: () => "" }
    );
    expect(missingVapidResp.status).toBe(500);
    expect(admin.deliveries.every((d) => d.status === "PENDING")).toBe(true);

    // Bad cron secret / JWT rejection
    const badCron = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, Authorization: "Bearer user-jwt" },
      }),
      { adminClient: admin.client, cronSecret: CRON_SECRET }
    );
    expect(badCron.status).toBe(403);

    // 2. Concurrent worker dispatch: worker1 & worker2 run simultaneously; each row delivered at most once
    // Use an explicit barrier while worker1 holds rows mid-fetch so concurrency is exercised deterministically
    // and both workers route via identical per-endpoint provider responses.
    const providerCalls: string[] = [];
    const envMap: Record<string, string> = {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: vapid.subject,
    };

    const routeMockProviderFetch = async (url: RequestInfo | URL): Promise<Response> => {
      const s = String(url);
      providerCalls.push(s);
      if (s.includes("gone-endpoint-410")) return new Response("", { status: 410 });
      if (s.includes("retry-endpoint-001")) return new Response("", { status: 503 });
      return new Response("", { status: 201 });
    };

    let markW1Claimed!: () => void;
    let releaseW1Fetch!: () => void;
    const w1ClaimedPromise = new Promise<void>((res) => {
      markW1Claimed = res;
    });
    const w1HoldPromise = new Promise<void>((res) => {
      releaseW1Fetch = res;
    });
    let w1Entered = false;

    const w1Promise = handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ maxAttempts: 2 }),
      }),
      {
        adminClient: admin.client,
        cronSecret: CRON_SECRET,
        nowMs: t0,
        envGet: (k) => envMap[k],
        fetchImpl: async (url) => {
          if (!w1Entered) {
            w1Entered = true;
            markW1Claimed();
          }
          await w1HoldPromise;
          return routeMockProviderFetch(url);
        },
      }
    );

    const w2Promise = (async () => {
      await w1ClaimedPromise;
      try {
        return await handleScheduledWebPushDispatch(
          new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
            method: "POST",
            headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
            body: JSON.stringify({ maxAttempts: 2 }),
          }),
          {
            adminClient: admin.client,
            cronSecret: CRON_SECRET,
            nowMs: t0,
            envGet: (k) => envMap[k],
            fetchImpl: routeMockProviderFetch,
          }
        );
      } finally {
        releaseW1Fetch();
      }
    })();

    let w1!: Response;
    let w2!: Response;
    try {
      [w1, w2] = await Promise.all([w1Promise, w2Promise]);
    } finally {
      markW1Claimed();
      releaseW1Fetch();
    }

    // Total provider calls: only retry-endpoint-001 (once) + gone-endpoint-410 (once) = 2! Suppressed skipped HTTP completely!
    expect(providerCalls).toHaveLength(2);
    expect([w1.status, w2.status]).toContain(200);
    expect((await w2.json()).claimedCount).toBe(0);

    // 410 endpoint deactivated + sibling pending delivery expired
    expect(admin.subscriptions.find((s) => s.id === "sub-gone")?.is_active).toBe(false);
    expect(admin.deliveries.find((d) => d.id === "d-gone")?.status).toBe("EXPIRED_ENDPOINT");
    expect(admin.deliveries.find((d) => d.id === "d-gone-sibling")?.status).toBe("EXPIRED_ENDPOINT");

    // Suppressed delivery retired with zero HTTP calls
    expect(admin.deliveries.find((d) => d.id === "d-suppressed")?.next_attempt_at).toBe("infinity");

    // 503 retry scheduled 60s ahead (attempt 1 of max 2)
    const dRetry = admin.deliveries.find((d) => d.id === "d-retry")!;
    expect(dRetry.status).toBe("FAILED");
    expect(dRetry.attempt_count).toBe(1);
    expect(dRetry.next_attempt_at).toBe(new Date(t0 + 60_000).toISOString());

    // 3. Advance clock by 65s -> second failure hits maxAttempts=2 and terminates permanently (`infinity`)
    admin.setNowMs(t0 + 65_000);
    const attempt2Resp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ maxAttempts: 2 }),
      }),
      {
        adminClient: admin.client,
        cronSecret: CRON_SECRET,
        nowMs: t0 + 65_000,
        envGet: (k) => envMap[k],
        fetchImpl: async () => new Response("", { status: 500 }),
      }
    );
    expect(attempt2Resp.status).toBe(500); // all claimed attempts failed terminally
    expect(dRetry.attempt_count).toBe(2);
    expect(dRetry.next_attempt_at).toBe("infinity");

    // 4. Subsequent run does NOT reclaim terminal row
    let fourthCallCount = 0;
    admin.setNowMs(t0 + 600_000);
    const idleRun = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ maxAttempts: 2 }),
      }),
      {
        adminClient: admin.client,
        cronSecret: CRON_SECRET,
        nowMs: t0 + 600_000,
        envGet: (k) => envMap[k],
        fetchImpl: async () => {
          fourthCallCount += 1;
          return new Response("", { status: 201 });
        },
      }
    );
    expect(idleRun.status).toBe(200);
    expect(fourthCallCount).toBe(0);

    // 5. Stale lock recovery + fencing check
    const staleLockAdmin = createStage3MockAdmin({
      nowMs: t0,
      subscriptions: [
        {
          id: "sub-stale",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/stale-endpoint-001",
          p256dh: k1.p256dh,
          auth: k1.auth,
          device_label: "Chrome",
          platform: "windows",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T13:00:00.000Z",
          updated_at: "2026-12-08T13:00:00.000Z",
        },
      ],
      notifications: [
        {
          id: "n-stale",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Stale Lock Recovery",
          message_plain: "Recovered cleanly",
          category: "REGISTRATION",
          notification_type: "REGISTRATION",
          target_path: "/dashboard",
          created_at: "2026-12-08T13:55:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "d-stale",
          notification_id: "n-stale",
          subscription_id: "sub-stale",
          status: "PROCESSING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T13:30:00.000Z",
          // Locked 20 minutes ago -> eligible for stale recovery
          locked_at: new Date(t0 - 20 * 60_000).toISOString(),
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T13:30:00.000Z",
          updated_at: new Date(t0 - 20 * 60_000).toISOString(),
        },
      ],
    });

    // Old worker tries stale finalize using expired lock timestamp -> safely rejected by fence
    const staleFenceRes = await staleLockAdmin.client.rpc("finalize_push_delivery_attempt", {
      p_delivery_id: "d-stale",
      p_expected_locked_at: new Date(t0 - 25 * 60_000).toISOString(),
      p_outcome: "SENT",
      p_http_status: 201,
    });
    expect(staleFenceRes.data.updated).toBe(false);
    expect(staleFenceRes.data.reason).toBe("STALE_LOCK_OR_ALREADY_FINALIZED");

    // Recovery worker claims stale row cleanly and delivers
    const recResp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ staleLockMinutes: 10 }),
      }),
      {
        adminClient: staleLockAdmin.client,
        cronSecret: CRON_SECRET,
        nowMs: t0,
        envGet: (k) => envMap[k],
        fetchImpl: async () => new Response("", { status: 201 }),
      }
    );
    expect(recResp.status).toBe(200);
    expect(staleLockAdmin.deliveries[0].status).toBe("SENT");
    // 1 burned on stale lock recovery + 1 on successful delivery = 2
    expect(staleLockAdmin.deliveries[0].attempt_count).toBe(2);
  });

  it("verifies Migration 0011 SECURITY DEFINER JWT-claim authorization, RPC grants, config.toml settings, and zero modifications to 0001-0010", () => {
    const m0011 = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/202612060011_web_push_delivery_worker.sql"),
      "utf8"
    );
    expect(m0011).not.toContain("current_user NOT IN ('service_role'");
    expect(m0011).not.toContain("current_user IN ('service_role'");
    expect(m0011).toContain("current_setting('request.jwt.claims', true)");
    expect(m0011).toContain("current_setting('request.jwt.claim.role', true)");
    expect(m0011).toContain("v_effective_jwt_role = 'service_role'");
    expect(m0011).toContain("session_user IN ('postgres', 'supabase_admin')");
    expect(m0011).toContain("__invalid_claims__");
    expect(m0011).toContain("__role_mismatch__");
    expect(m0011).toContain("SET search_path = pg_catalog, public");
    expect(m0011).not.toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(m0011).toContain("IF v_outcome = 'DEFERRED' THEN");
    expect(m0011).toContain("SET status = 'PENDING'");
    expect(m0011).toContain("FOR UPDATE OF d SKIP LOCKED");
    expect(m0011).toContain("GRANT EXECUTE ON FUNCTION public.claim_due_push_deliveries(integer, integer, integer) TO service_role;");
    expect(m0011).toContain("GRANT EXECUTE ON FUNCTION public.finalize_push_delivery_attempt(uuid, timestamptz, text, integer, text, timestamptz, integer) TO service_role;");
    expect(m0011).not.toContain("TO authenticated");
    expect(m0011).not.toContain("TO anon");

    const configToml = fs.readFileSync(path.join(ROOT_DIR, "supabase/config.toml"), "utf8");
    expect(configToml).toMatch(/\[functions\.push-subscriptions\][\s\S]*verify_jwt = true/);
    expect(configToml).toMatch(/\[functions\.scheduled-web-push-dispatch\][\s\S]*verify_jwt = false/);
  });

  it("enforces SSRF hardening: blocks IPv4-mapped IPv6, multicast/reserved IPs, DNS rebinding, redirects, and arbitrary hosts while permitting trusted push providers", async () => {
    // 1. IPv4-mapped IPv6 (dotted & hex), loopback, link-local, ULA, multicast, reserved
    for (const badHost of [
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::ffff:c0a8:0101",
      "fe80::1",
      "fd12:3456:789a::1",
      "ff02::1",
      "127.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "localhost",
      "metadata.google.internal",
      "postgres",
    ]) {
      expect(isBlockedInternalHostname(badHost)).toBe(true);
    }

    // 2. Endpoint URL SSRF & provider allowlist checks
    for (const badEndpoint of [
      "https://[::ffff:127.0.0.1]/push/test-12345",
      "https://[::ffff:7f00:1]/push/test-12345",
      "https://[::ffff:a9fe:a9fe]/latest/meta-data",
      "https://[::1]/push/test-1234567890",
      "https://169.254.169.254/latest/meta-data",
      "https://evil.example/push/steal-secret-01",
      "https://fcm.googleapis.com:8443/fcm/send/bad-port",
      "https://user:pass@fcm.googleapis.com/fcm/send/creds",
    ]) {
      expect(validatePushEndpointUrl(badEndpoint).valid).toBe(false);
    }

    // Supported browser vendor push providers succeed
    for (const goodEndpoint of [
      "https://fcm.googleapis.com/fcm/send/abc-123456",
      "https://updates.googleapis.com/push/v1/abc-123456",
      "https://updates.push.services.mozilla.com/wpush/v2/abc-123456",
      "https://web.push.apple.com/QAbc1234567890",
      "https://wns2-bn2p.notify.windows.com/w/?token=abc123456",
    ]) {
      expect(validatePushEndpointUrl(goodEndpoint).valid).toBe(true);
    }

    // Multi-label public-suffix and domain wildcards are rejected in WEB_PUSH_ALLOWED_ENDPOINT_HOSTS and programmatically
    expect(
      isAllowedWebPushHostname("evil.co.uk", {
        envGet: () => "*, *.com, *.net, *.co.uk, *.github.io, *.googleapis.com",
      })
    ).toBe(false);
    expect(
      isAllowedWebPushHostname("attacker.github.io", {
        envGet: () => "*.github.io",
      })
    ).toBe(false);
    expect(
      isAllowedWebPushHostname("attacker.github.io", {
        allowedHostPatterns: ["*.co.uk", "*.github.io"],
      })
    ).toBe(false);

    // Explicit multi-label custom host in WEB_PUSH_ALLOWED_ENDPOINT_HOSTS works cleanly
    expect(
      isAllowedWebPushHostname("relay.push.custom-edu.org", {
        envGet: () => "relay.push.custom-edu.org",
      })
    ).toBe(true);

    // DNS rebinding guard rejects private/IPv4-mapped A/AAAA answers even on an allowlisted hostname
    const dnsRebindAttack = await verifyPushEndpointNetworkSafety("fcm.googleapis.com", {
      resolveDns: async (_host, recordType) =>
        recordType === "A" ? ["142.250.190.14"] : ["::ffff:7f00:1"],
    });
    expect(dnsRebindAttack.safe).toBe(false);

    const dnsPublic = await verifyPushEndpointNetworkSafety("fcm.googleapis.com", {
      resolveDns: async (_host, recordType) => (recordType === "A" ? ["142.250.190.14"] : []),
    });
    expect(dnsPublic.safe).toBe(true);

    // sendEncryptedWebPush enforces redirect: "error", rejects simulated 302 redirect, and converts timeouts to RETRY
    const vapid = await createEphemeralTestVapidEnv();
    const vapidCfg = await loadValidatedVapidConfig((k) => {
      if (k === "VAPID_PUBLIC_KEY") return vapid.publicKey;
      if (k === "VAPID_PRIVATE_KEY") return vapid.privateKey;
      if (k === "VAPID_SUBJECT") return vapid.subject;
      return undefined;
    });
    const subKeys = await createEphemeralSubscriberKeys();
    const { bytes: payloadBytes } = buildSanitizedPushPayloadBytes({
      notificationId: "n-ssrf-check",
      title: "Redirect & Timeout Check",
      messagePlain: "Body",
      category: "SYSTEM",
      targetPath: "/notifications",
      createdAt: "2026-12-08T14:00:00.000Z",
    });

    let seenRedirectMode: RequestRedirect | undefined;
    let seenSignalAbortedAtFetch: boolean | undefined;
    const redirectRes = await sendEncryptedWebPush({
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/redirect-target-01",
        p256dh: subKeys.p256dh,
        auth: subKeys.auth,
      },
      plaintextBytes: payloadBytes,
      vapid: vapidCfg,
      fetchImpl: async (_input, init) => {
        seenRedirectMode = init?.redirect;
        seenSignalAbortedAtFetch = init?.signal?.aborted;
        return new Response("", { status: 302, headers: { Location: "http://127.0.0.1/" } });
      },
    });
    expect(seenRedirectMode).toBe("error");
    expect(seenSignalAbortedAtFetch).toBe(false);
    expect(redirectRes.outcome).toBe("TERMINAL_FAILED");
    expect(redirectRes.httpStatus).toBe(302);

    // Hanging request hits per-request timeoutMs and classifies cleanly as RETRY
    const timeoutRes = await sendEncryptedWebPush({
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/slow-target-01",
        p256dh: subKeys.p256dh,
        auth: subKeys.auth,
      },
      plaintextBytes: payloadBytes,
      vapid: vapidCfg,
      timeoutMs: 250,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
          });
        }),
    });
    expect(timeoutRes.outcome).toBe("RETRY");
    expect(timeoutRes.httpStatus).toBeNull();
    expect(timeoutRes.error).toContain("timed out");
  });

  it("rejects off-curve p256dh points, mismatched VAPID keys, invalid VAPID_SUBJECT, canonicalizes DEACTIVATE endpoints, and enforces bounded worker concurrency & time budget", async () => {
    const admin = createStage3MockAdmin({ nowMs: Date.parse("2026-12-08T15:00:00.000Z") });
    const validKeys = await createEphemeralSubscriberKeys();

    // Off-curve forged 65-byte point (0x04 || all 0xff -> cannot satisfy y^2 = x^3 - 3x + b)
    const offCurveBytes = new Uint8Array(65);
    offCurveBytes[0] = 0x04;
    offCurveBytes.fill(0xff, 1);
    const offCurveB64 = base64UrlEncode(offCurveBytes);

    const curveCheck = await validateSubscriberKeyMaterialAsync(offCurveB64, validKeys.auth);
    expect(curveCheck.valid).toBe(false);

    const regOffCurve = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          endpoint: "https://fcm.googleapis.com/fcm/send/off-curve-test-01",
          p256dh: offCurveB64,
          auth: validKeys.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(regOffCurve.status).toBe(400);

    // Register with canonical endpoint, then DEACTIVATE using non-canonical port/case variant
    const regGood = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REGISTER",
          endpoint: "https://fcm.googleapis.com/fcm/send/stu1-canon-001",
          p256dh: validKeys.p256dh,
          auth: validKeys.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(regGood.status).toBe(201);

    const refOffCurve = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REFRESH",
          endpoint: "https://fcm.googleapis.com/fcm/send/stu1-canon-001",
          p256dh: offCurveB64,
          auth: validKeys.auth,
        }),
      }),
      { adminClient: admin.client }
    );
    expect(refOffCurve.status).toBe(400);

    const deactVariant = await handlePushSubscriptions(
      new Request("https://sgi.example.edu/functions/v1/push-subscriptions", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1", "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "DEACTIVATE",
          endpoint: "HTTPS://FCM.GOOGLEAPIS.COM:443/fcm/send/stu1-canon-001",
        }),
      }),
      { adminClient: admin.client }
    );
    expect(deactVariant.status).toBe(200);
    expect((await deactVariant.json()).subscription.is_active).toBe(false);

    // VAPID_SUBJECT strict validation & mismatched keypair rejection
    expect(() => validateVapidSubject("mailto:not-an-email")).toThrow();
    expect(() => validateVapidSubject("mailto:admin@localhost")).toThrow();
    expect(() => validateVapidSubject("https://127.0.0.1/vapid")).toThrow();
    expect(() => validateVapidSubject("mailto:push@sgi.example.edu")).not.toThrow();

    const vapidA = await createEphemeralTestVapidEnv();
    const vapidB = await createEphemeralTestVapidEnv();
    await expect(
      loadValidatedVapidConfig((k) => {
        if (k === "VAPID_PUBLIC_KEY") return vapidA.publicKey;
        if (k === "VAPID_PRIVATE_KEY") return vapidB.privateKey;
        if (k === "VAPID_SUBJECT") return vapidA.subject;
        return undefined;
      })
    ).rejects.toThrow(/matching P-256/i);

    // Dispatch worker bounded concurrency & soft time budget safety (no stranded PROCESSING rows)
    const workerSubs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => createEphemeralSubscriberKeys()));
    const tWorker = Date.parse("2026-12-08T16:00:00.000Z");
    const concurrentAdmin = createStage3MockAdmin({
      nowMs: tWorker,
      subscriptions: workerSubs.map((sk, idx) => ({
        id: `sub-c-${idx}`,
        user_id: "stu-1",
        endpoint: `https://fcm.googleapis.com/fcm/send/concurrent-${idx}-000001`,
        p256dh: sk.p256dh,
        auth: sk.auth,
        device_label: `Dev-${idx}`,
        platform: "android",
        user_agent: null,
        is_active: true,
        failed_count: 0,
        expires_at: null,
        last_delivered_at: null,
        created_at: "2026-12-08T15:00:00.000Z",
        updated_at: "2026-12-08T15:00:00.000Z",
      })),
      notifications: [
        {
          id: "n-conc",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Bounded Concurrency",
          message_plain: "Runs with bounded worker pool",
          category: "REGISTRATION",
          notification_type: "REGISTRATION",
          target_path: "/notifications",
          created_at: "2026-12-08T15:55:00.000Z",
        },
      ],
      deliveries: workerSubs.map((_sk, idx) => ({
        id: `d-c-${idx}`,
        notification_id: "n-conc",
        subscription_id: `sub-c-${idx}`,
        status: "PENDING",
        attempt_count: 0,
        next_attempt_at: "2026-12-08T15:56:00.000Z",
        locked_at: null,
        sent_at: null,
        last_http_status: null,
        last_error: null,
        created_at: "2026-12-08T15:56:00.000Z",
        updated_at: "2026-12-08T15:56:00.000Z",
      })),
    });

    let activeFetchCount = 0;
    let maxConcurrentSeen = 0;
    const envForWorker: Record<string, string> = {
      VAPID_PUBLIC_KEY: vapidA.publicKey,
      VAPID_PRIVATE_KEY: vapidA.privateKey,
      VAPID_SUBJECT: vapidA.subject,
    };

    const concRes = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: 3 }),
      }),
      {
        adminClient: concurrentAdmin.client,
        cronSecret: CRON_SECRET,
        nowMs: tWorker,
        envGet: (k) => envForWorker[k],
        fetchImpl: async () => {
          activeFetchCount += 1;
          maxConcurrentSeen = Math.max(maxConcurrentSeen, activeFetchCount);
          await new Promise((r) => setTimeout(r, 25));
          activeFetchCount -= 1;
          return new Response("", { status: 201 });
        },
      }
    );
    expect(concRes.status).toBe(200);
    expect(maxConcurrentSeen).toBeGreaterThan(1);
    expect(maxConcurrentSeen).toBeLessThanOrEqual(3);
    expect(concurrentAdmin.deliveries.every((d) => d.status === "SENT")).toBe(true);

    // Time budget cutoff cleanly unlocks remaining claimed rows via DEFERRED (never consuming attempt_count/failed_count)
    let simulatedClock = tWorker;
    const budgetAdmin = createStage3MockAdmin({
      nowMs: tWorker,
      subscriptions: [
        {
          id: "sub-b-1",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/budget-1-000001",
          p256dh: workerSubs[0].p256dh,
          auth: workerSubs[0].auth,
          device_label: "B1",
          platform: "web",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T15:00:00.000Z",
          updated_at: "2026-12-08T15:00:00.000Z",
        },
        {
          id: "sub-b-2",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/budget-2-000002",
          p256dh: workerSubs[1].p256dh,
          auth: workerSubs[1].auth,
          device_label: "B2",
          platform: "web",
          user_agent: null,
          is_active: true,
          failed_count: 0,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T15:00:00.000Z",
          updated_at: "2026-12-08T15:00:00.000Z",
        },
      ],
      notifications: [
        {
          id: "n-budget",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Budget Check",
          message_plain: "Reschedules cleanly when budget exceeded",
          category: "SYSTEM",
          notification_type: "SYSTEM",
          target_path: "/notifications",
          created_at: "2026-12-08T15:55:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "d-b-1",
          notification_id: "n-budget",
          subscription_id: "sub-b-1",
          status: "PENDING",
          attempt_count: 0,
          next_attempt_at: "2026-12-08T15:56:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T15:56:00.000Z",
          updated_at: "2026-12-08T15:56:00.000Z",
        },
        {
          id: "d-b-2",
          notification_id: "n-budget",
          subscription_id: "sub-b-2",
          status: "PENDING",
          // Already at maxAttempts - 1: deadline DEFERRED must NOT mark terminal or increment attempt_count!
          attempt_count: 4,
          next_attempt_at: "2026-12-08T15:56:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T15:56:00.000Z",
          updated_at: "2026-12-08T15:56:00.000Z",
        },
      ],
    });

    const budgetResp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: 1, maxDurationMs: 500, maxAttempts: 5 }),
      }),
      {
        adminClient: budgetAdmin.client,
        cronSecret: CRON_SECRET,
        nowMs: () => simulatedClock,
        envGet: (k) => envForWorker[k],
        fetchImpl: async () => {
          simulatedClock += 1000;
          return new Response("", { status: 201 });
        },
      }
    );
    const budgetJson = await budgetResp.json();
    expect(budgetResp.status).toBe(200);
    expect(budgetJson.deferredCount).toBe(1);

    expect(budgetAdmin.deliveries.every((d) => d.status !== "PROCESSING" && d.locked_at === null)).toBe(true);
    expect(budgetAdmin.deliveries[0].status).toBe("SENT");
    expect(budgetAdmin.deliveries[1].status).toBe("PENDING");
    expect(budgetAdmin.deliveries[1].attempt_count).toBe(4);
    expect(budgetAdmin.subscriptions[1].failed_count).toBe(0);
    expect(budgetAdmin.deliveries[1].last_error).toContain("soft deadline");
  });

  it("handles DEFERRED state transitions, pre-request vs post-request exceptions, duplicate-finalization prevention, RPC failures, and repeated concurrent runs deterministically", async () => {
    const vapid = await createEphemeralTestVapidEnv();
    const envForWorker: Record<string, string> = {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: vapid.subject,
    };
    const subKeys = await createEphemeralSubscriberKeys();
    const t0 = Date.parse("2026-12-08T17:00:00.000Z");

    // 1. Direct DEFERRED RPC verification: releases PROCESSING row cleanly without burning attempt_count or failed_count even at maxAttempts - 1
    const deferredAdmin = createStage3MockAdmin({
      nowMs: t0,
      subscriptions: [
        {
          id: "sub-def",
          user_id: "stu-1",
          endpoint: "https://fcm.googleapis.com/fcm/send/deferred-test-01",
          p256dh: subKeys.p256dh,
          auth: subKeys.auth,
          device_label: "D",
          platform: "web",
          user_agent: null,
          is_active: true,
          failed_count: 2,
          expires_at: null,
          last_delivered_at: null,
          created_at: "2026-12-08T16:00:00.000Z",
          updated_at: "2026-12-08T16:00:00.000Z",
        },
      ],
      notifications: [
        {
          id: "n-def",
          recipient_id: "stu-1",
          recipient_role: "student",
          title: "Def",
          message_plain: "Body",
          category: "SYSTEM",
          notification_type: "SYSTEM",
          target_path: "/notifications",
          created_at: "2026-12-08T16:55:00.000Z",
        },
      ],
      deliveries: [
        {
          id: "d-def",
          notification_id: "n-def",
          subscription_id: "sub-def",
          status: "PENDING",
          attempt_count: 4,
          next_attempt_at: "2026-12-08T16:56:00.000Z",
          locked_at: null,
          sent_at: null,
          last_http_status: null,
          last_error: null,
          created_at: "2026-12-08T16:56:00.000Z",
          updated_at: "2026-12-08T16:56:00.000Z",
        },
      ],
    });
    const claimed = await deferredAdmin.client.rpc("claim_due_push_deliveries", {
      p_batch_limit: 5,
      p_stale_lock_minutes: 10,
      p_max_attempts: 5,
    });
    const claimedRow = claimed.data[0];
    expect(deferredAdmin.deliveries[0].status).toBe("PROCESSING");
    const defRes = await deferredAdmin.client.rpc("finalize_push_delivery_attempt", {
      p_delivery_id: claimedRow.delivery_id,
      p_expected_locked_at: claimedRow.locked_at,
      p_outcome: "DEFERRED",
      p_error: "Released before HTTP start",
      p_max_attempts: 5,
    });
    expect(defRes.data.updated).toBe(true);
    expect(defRes.data.status).toBe("DEFERRED");
    expect(deferredAdmin.deliveries[0].status).toBe("PENDING");
    expect(deferredAdmin.deliveries[0].locked_at).toBeNull();
    expect(deferredAdmin.deliveries[0].attempt_count).toBe(4);
    expect(deferredAdmin.subscriptions[0].failed_count).toBe(2);

    // 2. Competing paths cannot finalize the same row twice (createRowFinalizationGuard)
    let rpcCalls = 0;
    let dupEvents = 0;
    const guardAdmin: SupabaseAdminLike = {
      ...deferredAdmin.client,
      rpc: async () => {
        rpcCalls += 1;
        return { data: { updated: true, status: "SENT" }, error: null };
      },
    };
    const guard = createRowFinalizationGuard({
      adminClient: guardAdmin,
      deliveryId: "d-guard",
      expectedLockedAt: new Date(t0).toISOString(),
      maxAttempts: 5,
      onDuplicateAttempt: () => {
        dupEvents += 1;
      },
    });
    const [r1, r2] = await Promise.all([
      guard.finalizeOnce({ outcome: "SENT", httpStatus: 201, error: null, nextAttemptAt: null }),
      guard.finalizeOnce({ outcome: "RETRY", httpStatus: null, error: "Race", nextAttemptAt: null }),
    ]);
    expect(rpcCalls).toBe(1);
    expect(dupEvents).toBe(1);
    expect(r1.attempted).toBe(true);
    expect(r2.duplicateBlocked).toBe(true);

    // 3. Pre-request exception uses DEFERRED without consuming retry attempt;
    //    Post-request exception uses RETRY safely; zero stranded PROCESSING locks.
    const makeSingleDeliveryAdmin = (subId: string, delId: string, endpoint: string) =>
      createStage3MockAdmin({
        nowMs: t0,
        subscriptions: [
          {
            id: subId,
            user_id: "stu-1",
            endpoint,
            p256dh: subKeys.p256dh,
            auth: subKeys.auth,
            device_label: "Ex",
            platform: "web",
            user_agent: null,
            is_active: true,
            failed_count: 0,
            expires_at: null,
            last_delivered_at: null,
            created_at: "2026-12-08T16:00:00.000Z",
            updated_at: "2026-12-08T16:00:00.000Z",
          },
        ],
        notifications: [
          {
            id: `n-${delId}`,
            recipient_id: "stu-1",
            recipient_role: "student",
            title: "Exception Handling",
            message_plain: "Body",
            category: "SYSTEM",
            notification_type: "SYSTEM",
            target_path: "/notifications",
            created_at: "2026-12-08T16:55:00.000Z",
          },
        ],
        deliveries: [
          {
            id: delId,
            notification_id: `n-${delId}`,
            subscription_id: subId,
            status: "PENDING",
            attempt_count: 0,
            next_attempt_at: "2026-12-08T16:56:00.000Z",
            locked_at: null,
            sent_at: null,
            last_http_status: null,
            last_error: null,
            created_at: "2026-12-08T16:56:00.000Z",
            updated_at: "2026-12-08T16:56:00.000Z",
          },
        ],
      });

    const preExAdmin = makeSingleDeliveryAdmin(
      "sub-pre-ex",
      "d-pre-ex",
      "https://fcm.googleapis.com/fcm/send/pre-ex-01"
    );
    let preClockCalls = 0;
    const preExRes = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: 1 }),
      }),
      {
        adminClient: preExAdmin.client,
        cronSecret: CRON_SECRET,
        envGet: (k) => envForWorker[k],
        nowMs: () => {
          preClockCalls += 1;
          // 1st call: startedAtMs; 2nd call: currentNowMs (OK); 3rd call (before HTTP send): throws!
          if (preClockCalls === 3) {
            throw new Error("Simulated pre-request clock/prep failure");
          }
          return t0;
        },
        fetchImpl: async () => {
          throw new Error("HTTP fetch must not run when pre-request prep fails");
        },
      }
    );
    expect(preExRes.status).toBe(200);
    expect((await preExRes.json()).deferredCount).toBe(1);
    expect(preExAdmin.deliveries[0].status).toBe("PENDING");
    expect(preExAdmin.deliveries[0].locked_at).toBeNull();
    expect(preExAdmin.deliveries[0].attempt_count).toBe(0);
    expect(preExAdmin.subscriptions[0].failed_count).toBe(0);

    const postExAdmin = makeSingleDeliveryAdmin(
      "sub-post-ex",
      "d-post-ex",
      "https://fcm.googleapis.com/fcm/send/post-ex-01"
    );
    let postClockCalls = 0;
    const postExRes = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: 1, maxAttempts: 5 }),
      }),
      {
        adminClient: postExAdmin.client,
        cronSecret: CRON_SECRET,
        envGet: (k) => envForWorker[k],
        nowMs: () => {
          postClockCalls += 1;
          // 1: startedAtMs, 2: currentNowMs, 3: nowSeconds before fetch, 4: afterSendMs -> throw after HTTP succeeded!
          if (postClockCalls === 4) {
            throw new Error("Simulated post-request runtime error");
          }
          return t0;
        },
        fetchImpl: async () => new Response("", { status: 201 }),
      }
    );
    const postExJson = await postExRes.json();
    expect(postExJson.retriedCount).toBe(1);
    expect(postExAdmin.deliveries[0].status).toBe("FAILED");
    expect(postExAdmin.deliveries[0].locked_at).toBeNull();
    expect(postExAdmin.deliveries[0].attempt_count).toBe(1);
    expect(postExAdmin.deliveries[0].last_error).toContain("Post-request worker error");

    // 4. Finalization RPC failure is reported honestly (does not pretend release, does not retry unsafe finalization)
    const finFailBase = makeSingleDeliveryAdmin(
      "sub-fin-fail",
      "d-fin-fail",
      "https://fcm.googleapis.com/fcm/send/fin-fail-01"
    );
    let finAttempts = 0;
    const finFailLogs: Array<Record<string, unknown>> = [];
    const finFailClient: SupabaseAdminLike = {
      ...finFailBase.client,
      rpc: async (fn, params) => {
        if (fn === "finalize_push_delivery_attempt") {
          finAttempts += 1;
          return { data: null, error: { message: "Database connection lost during finalize" } };
        }
        return finFailBase.client.rpc(fn, params);
      },
    };
    const finFailResp = await handleScheduledWebPushDispatch(
      new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
        method: "POST",
        headers: { "x-sgi-cron-secret": CRON_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: 1 }),
      }),
      {
        adminClient: finFailClient,
        cronSecret: CRON_SECRET,
        nowMs: t0,
        envGet: (k) => envForWorker[k],
        logger: (e) => finFailLogs.push(e),
        fetchImpl: async () => new Response("", { status: 201 }),
      }
    );
    const finFailJson = await finFailResp.json();
    expect(finFailResp.status).toBe(500);
    expect(finFailJson.ok).toBe(false);
    expect(finFailJson.finalizationFailedCount).toBe(1);
    expect(finFailJson.deferredCount).toBe(0);
    expect(finAttempts).toBe(1);
    expect(finFailLogs.some((l) => l.event === "web_push_delivery_finalization_failed")).toBe(true);
    // Remains PROCESSING in DB for stale-lock recovery (never lied about release)
    expect(finFailBase.deliveries[0].status).toBe("PROCESSING");

    // 5. Repeated deterministic execution check (5 iterations of synchronized concurrent claims)
    for (let iter = 0; iter < 5; iter++) {
      const iterAdmin = makeSingleDeliveryAdmin(
        `sub-rep-${iter}`,
        `d-rep-${iter}`,
        `https://fcm.googleapis.com/fcm/send/rep-${iter}-0001`
      );
      let markClaimed!: () => void;
      let releaseFetch!: () => void;
      const claimedSignal = new Promise<void>((r) => {
        markClaimed = r;
      });
      const holdFetch = new Promise<void>((r) => {
        releaseFetch = r;
      });
      let fetchCalls = 0;
      const p1 = handleScheduledWebPushDispatch(
        new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
          method: "POST",
          headers: { "x-sgi-cron-secret": CRON_SECRET },
        }),
        {
          adminClient: iterAdmin.client,
          cronSecret: CRON_SECRET,
          nowMs: t0,
          envGet: (k) => envForWorker[k],
          fetchImpl: async () => {
            fetchCalls += 1;
            markClaimed();
            await holdFetch;
            return new Response("", { status: 201 });
          },
        }
      );
      const p2 = (async () => {
        await claimedSignal;
        try {
          return await handleScheduledWebPushDispatch(
            new Request("https://sgi.example.edu/functions/v1/scheduled-web-push-dispatch", {
              method: "POST",
              headers: { "x-sgi-cron-secret": CRON_SECRET },
            }),
            {
              adminClient: iterAdmin.client,
              cronSecret: CRON_SECRET,
              nowMs: t0,
              envGet: (k) => envForWorker[k],
              fetchImpl: async () => {
                fetchCalls += 1;
                return new Response("", { status: 201 });
              },
            }
          );
        } finally {
          releaseFetch();
        }
      })();
      let resA!: Response;
      let resB!: Response;
      try {
        [resA, resB] = await Promise.all([p1, p2]);
      } finally {
        markClaimed();
        releaseFetch();
      }
      expect(fetchCalls).toBe(1);
      expect((await resA.json()).sentCount).toBe(1);
      expect((await resB.json()).claimedCount).toBe(0);
    }
  });
});
