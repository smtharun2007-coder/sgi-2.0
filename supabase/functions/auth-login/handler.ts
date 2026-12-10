/**
 * SGI 2.0 — Authentication Login Broker Handler
 * Runs inside Supabase Edge Runtime (Deno) and imports cleanly in Vitest.
 *
 * Security controls enforced:
 * - Exact Origin allowlist (`SGI_ALLOWED_ORIGINS`, never wildcard `*`, with `Vary: Origin`).
 * - `Content-Type: application/json` and bounded 4096-byte UTF-8 body validation.
 * - Fail-closed validation of `AUTH_RATE_LIMIT_SALT` (>= 32 chars, no whitespace).
 * - Mandatory `cf-connecting-ip` IPv4/IPv6 check in production (never trusts XFF/X-Real-IP).
 * - Canonical printable ASCII identifier normalization & Web Crypto HMAC-SHA256 bucket keys.
 * - Atomic 3-bucket rate-limit reservation (`reserve_auth_login_buckets`), single-use
 *   completion (`complete_auth_login_reservations`), and local-scope TOCTOU revocation.
 */

const MAX_BODY_BYTES = 4096;
const MIN_SALT_LENGTH = 32;
const MIN_TURNSTILE_SECRET_LENGTH = 10;
const TURNSTILE_VERIFY_TIMEOUT_MS = 5000;
const MAX_IDENTIFIER_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 256;

const ALLOWED_ROLES = new Set(["student", "mentor", "admin"]);
const ASCII_IDENTIFIER_RE = /^[!-~]{1,254}$/;
const IPV4_SEGMENT_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export interface AuthBrokerEnv {
  allowedOrigins?: string;
  rateLimitSalt?: string;
  turnstileSecretKey?: string;
  /** Defaults to required (true) unless explicitly "false" / false for non-staging dev. */
  requireTurnstile?: boolean | string;
}

export interface BrokerProfileRecord {
  id: string;
  role: string;
  identifier: string;
  roll_no?: string | null;
  reg_no?: string | null;
  mentor_code?: string | null;
  name: string;
  email?: string;
  phone?: string | null;
  department: string;
  year_label?: string | null;
  section?: string | null;
  batch_no?: string | null;
  current_semester?: number | null;
  assigned_mentor_id?: string | null;
  assigned_mentor_code?: string | null;
  account_status: string;
  avatar_url?: string | null;
  profile_completed?: boolean | null;
  registration_status?: string | null;
  registration_activation_state?: string | null;
}

export interface AuthBrokerAdminClient {
  rpc: (
    fn: string,
    params?: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;
  auth: {
    admin: {
      signOut: (
        jwt: string,
        scope?: "global" | "local" | "others"
      ) => Promise<{ data: unknown; error: { message?: string; status?: number } | null }>;
    };
  };
}

export interface AuthSignInClient {
  auth: {
    signInWithPassword: (credentials: {
      email: string;
      password: string;
    }) => Promise<{
      data: {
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
      error: { message?: string; status?: number; name?: string } | null;
    }>;
  };
}

export interface TurnstileVerifyResult {
  success: boolean;
  infraError?: boolean;
}

export interface HandleAuthLoginDeps {
  adminClient: AuthBrokerAdminClient;
  createAuthClient: () => AuthSignInClient;
  env: AuthBrokerEnv;
  /** Strictly for automated unit tests without Cloudflare edge headers; never set in production index.ts. */
  allowUnverifiedIpForTest?: boolean;
  testClientIp?: string;
  generateRequestId?: () => string;
  verifyTurnstile?: (params: {
    secret: string;
    token: string;
    remoteIp: string;
  }) => Promise<TurnstileVerifyResult>;
  onChallengeUnconfigured?: () => void;
  applyTimingJitter?: () => Promise<void>;
}

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const part of raw.split(",")) {
    const cleaned = part.trim().replace(/\/+$/, "");
    if (!cleaned || cleaned === "*") continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        result.add(parsed.origin);
      }
    } catch {
      // Ignore invalid origin entries
    }
  }
  return result;
}

export function isValidRateLimitSalt(salt: string | undefined): salt is string {
  if (typeof salt !== "string") return false;
  if (salt.length < MIN_SALT_LENGTH) return false;
  return !/\s/.test(salt);
}

export function isValidTurnstileSecret(secret: string | undefined): secret is string {
  if (typeof secret !== "string") return false;
  if (secret.length < MIN_TURNSTILE_SECRET_LENGTH) return false;
  return !/\s/.test(secret);
}

export function resolveRequireTurnstileFlag(
  raw: boolean | string | undefined
): { valid: boolean; required: boolean } {
  if (raw === undefined) return { valid: true, required: true };
  if (typeof raw === "boolean") return { valid: true, required: raw };
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "" || cleaned === "true") return { valid: true, required: true };
  if (cleaned === "false") return { valid: true, required: false };
  return { valid: false, required: true };
}

export function normalizeLoginIdentifier(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.normalize("NFC").trim();
  if (!cleaned || cleaned.length > MAX_IDENTIFIER_LENGTH) return null;
  if (!ASCII_IDENTIFIER_RE.test(cleaned)) return null;
  if (cleaned.includes("%")) return null;
  return cleaned.toLowerCase();
}

export function normalizeClientIp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 64) return null;

  if (isValidIpv4(cleaned)) return cleaned;
  if (isValidIpv6(cleaned)) return cleaned;
  return null;
}

function isValidIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((seg) => IPV4_SEGMENT_RE.test(seg));
}

function isValidIpv6(value: string): boolean {
  if (!value.includes(":") || value.includes(":::")) return false;
  const doubleColonParts = value.split("::");
  if (doubleColonParts.length > 2) return false;

  const checkGroup = (hexGroup: string, allowIpv4Tail: boolean, isLast: boolean): boolean => {
    if (!hexGroup) return false;
    if (allowIpv4Tail && isLast && hexGroup.includes(".")) {
      return isValidIpv4(hexGroup);
    }
    return /^[0-9a-f]{1,4}$/.test(hexGroup);
  };

  const countHextets = (side: string, allowIpv4Tail: boolean): number | null => {
    if (!side) return 0;
    const segments = side.split(":");
    let count = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      if (!checkGroup(seg, allowIpv4Tail, isLast)) return null;
      count += allowIpv4Tail && isLast && seg.includes(".") ? 2 : 1;
    }
    return count;
  };

  if (doubleColonParts.length === 1) {
    return countHextets(doubleColonParts[0], true) === 8;
  }

  const left = countHextets(doubleColonParts[0], false);
  const right = countHextets(doubleColonParts[1], true);
  if (left === null || right === null) return false;
  return left + right < 8;
}

export async function hmacSha256Hex(
  salt: string,
  domain: "ip" | "pair" | "id",
  value: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`v1\0${domain}\0${value}`)
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildCorsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return headers;
}

function brokerJson(
  payload: Record<string, unknown>,
  status: number,
  allowedOrigin: string | null,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...buildCorsHeaders(allowedOrigin),
      ...(extraHeaders ?? {}),
    },
  });
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isOptionalNullableNumber(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || (typeof value === "number" && Number.isFinite(value));
}

function isOptionalNullableBoolean(value: unknown): value is boolean | null | undefined {
  return value === undefined || value === null || typeof value === "boolean";
}

/**
 * Runtime type guard for `BrokerProfileRecord` payloads returned by
 * `resolve_login_profile_for_broker`. Fails closed on missing/invalid fields.
 */
export function isBrokerProfileRecord(value: unknown): value is BrokerProfileRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    rec.id.length > 0 &&
    typeof rec.role === "string" &&
    typeof rec.identifier === "string" &&
    typeof rec.name === "string" &&
    typeof rec.department === "string" &&
    typeof rec.account_status === "string" &&
    isOptionalNullableString(rec.roll_no) &&
    isOptionalNullableString(rec.reg_no) &&
    isOptionalNullableString(rec.mentor_code) &&
    isOptionalNullableString(rec.email) &&
    isOptionalNullableString(rec.phone) &&
    isOptionalNullableString(rec.year_label) &&
    isOptionalNullableString(rec.section) &&
    isOptionalNullableString(rec.batch_no) &&
    isOptionalNullableNumber(rec.current_semester) &&
    isOptionalNullableString(rec.assigned_mentor_id) &&
    isOptionalNullableString(rec.assigned_mentor_code) &&
    isOptionalNullableString(rec.avatar_url) &&
    isOptionalNullableBoolean(rec.profile_completed) &&
    isOptionalNullableString(rec.registration_status) &&
    isOptionalNullableString(rec.registration_activation_state)
  );
}

function parseBrokerLookupResult(
  data: unknown
): { valid: true; profile: BrokerProfileRecord | null } | { valid: false } {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { valid: false };
  }
  const rec = data as Record<string, unknown>;
  if (
    typeof rec.match_count !== "number" ||
    !Number.isInteger(rec.match_count) ||
    rec.match_count < 0
  ) {
    return { valid: false };
  }
  if (rec.match_count !== 1) {
    return { valid: true, profile: null };
  }
  if (!isBrokerProfileRecord(rec.profile)) {
    return { valid: false };
  }
  return { valid: true, profile: rec.profile };
}

function isRegistrationActivationCleared(profile: {
  role?: string | null;
  registration_status?: string | null;
  registration_activation_state?: string | null;
} | null): boolean {
  if (!profile) return false;
  // Mentor and Admin accounts are strictly Admin-provisioned and never gated by
  // student self-registration approval workflows.
  if (profile.role && profile.role !== "student") {
    return true;
  }
  if (profile.registration_status != null && profile.registration_status !== "APPROVED") {
    return false;
  }
  const state = profile.registration_activation_state;
  return state == null || state === "UNBANNED";
}

function sanitizeBrokerProfile(
  profile: BrokerProfileRecord
): Omit<
  BrokerProfileRecord,
  "email" | "registration_status" | "registration_activation_state"
> {
  const {
    email: _omittedEmail,
    registration_status: _omittedRegStatus,
    registration_activation_state: _omittedRegState,
    ...safeProfile
  } = profile;
  void _omittedEmail;
  void _omittedRegStatus;
  void _omittedRegState;
  return safeProfile;
}

export async function defaultVerifyTurnstile(params: {
  secret: string;
  token: string;
  remoteIp: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<TurnstileVerifyResult> {
  const timeoutMs = params.timeoutMs ?? TURNSTILE_VERIFY_TIMEOUT_MS;
  const fetchImpl = params.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const form = new URLSearchParams({
      secret: params.secret,
      response: params.token,
      remoteip: params.remoteIp,
    });
    const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { success: false, infraError: true };
    }
    const body = (await res.json()) as { success?: boolean };
    if (!body || typeof body !== "object") {
      return { success: false, infraError: true };
    }
    return { success: body.success === true };
  } catch {
    return { success: false, infraError: true };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function defaultTimingJitter(): Promise<void> {
  const delayMs = 25 + Math.floor(Math.random() * 25);
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function isGoTrueInfraError(error: { message?: string; status?: number; name?: string } | null): boolean {
  if (!error) return false;
  if (typeof error.status === "number" && (error.status >= 500 || error.status === 0)) {
    return true;
  }
  const msg = (error.message ?? "").toLowerCase();
  return (
    error.name === "AuthRetryableFetchError" ||
    msg.includes("failed to fetch") ||
    msg.includes("timeout") ||
    msg.includes("bad gateway") ||
    msg.includes("service unavailable")
  );
}

async function safeRevokeLoginSession(
  adminClient: AuthBrokerAdminClient,
  accessToken: string
): Promise<void> {
  try {
    const authAdmin = adminClient.auth?.admin;
    if (authAdmin && typeof authAdmin.signOut === "function") {
      await authAdmin.signOut(accessToken, "local");
    }
  } catch {
    // Best-effort revocation; failed TOCTOU checks still reject login cleanly.
  }
}

async function safeCompleteReservation(
  adminClient: AuthBrokerAdminClient,
  requestId: string,
  outcome: "SUCCEEDED" | "FAILED" | "CANCELLED"
): Promise<void> {
  try {
    await adminClient.rpc("complete_auth_login_reservations", {
      p_request_id: requestId,
      p_outcome: outcome,
    });
  } catch {
    // Stale PENDING reservations are safely swept by cleanup_expired_auth_rate_limits
  }
}

export async function handleAuthLogin(
  req: Request,
  deps: HandleAuthLoginDeps
): Promise<Response> {
  const allowedOrigins = parseAllowedOrigins(deps.env.allowedOrigins);
  const turnstileFlag = resolveRequireTurnstileFlag(deps.env.requireTurnstile);
  const hasTurnstileSecretRaw =
    typeof deps.env.turnstileSecretKey === "string" && deps.env.turnstileSecretKey.length > 0;
  const turnstileConfigInvalid =
    !turnstileFlag.valid ||
    (turnstileFlag.required && !isValidTurnstileSecret(deps.env.turnstileSecretKey)) ||
    (hasTurnstileSecretRaw && !isValidTurnstileSecret(deps.env.turnstileSecretKey));

  if (
    allowedOrigins.size === 0 ||
    !isValidRateLimitSalt(deps.env.rateLimitSalt) ||
    turnstileConfigInvalid
  ) {
    return brokerJson(
      { error: "Authentication service configuration error.", code: "SERVER_CONFIG_ERROR" },
      500,
      null
    );
  }

  const rawOrigin = req.headers.get("origin")?.trim().replace(/\/+$/, "") ?? "";
  if (!rawOrigin || !allowedOrigins.has(rawOrigin)) {
    return brokerJson(
      { error: "Origin not permitted.", code: "FORBIDDEN_ORIGIN" },
      403,
      null
    );
  }

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildCorsHeaders(rawOrigin),
    });
  }

  if (req.method !== "POST") {
    return brokerJson(
      { error: "Method not allowed.", code: "METHOD_NOT_ALLOWED" },
      405,
      rawOrigin
    );
  }

  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return brokerJson(
      { error: "Content-Type must be application/json.", code: "UNSUPPORTED_MEDIA_TYPE" },
      415,
      rawOrigin
    );
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return brokerJson(
        { error: "Request body exceeds maximum size.", code: "PAYLOAD_TOO_LARGE" },
        413,
        rawOrigin
      );
    }
  }

  let rawBody = "";
  try {
    rawBody = await req.text();
  } catch {
    return brokerJson(
      { error: "Invalid JSON request body.", code: "INVALID_REQUEST" },
      400,
      rawOrigin
    );
  }

  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return brokerJson(
      { error: "Request body exceeds maximum size.", code: "PAYLOAD_TOO_LARGE" },
      413,
      rawOrigin
    );
  }

  let parsedBody: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body must be a JSON object");
    }
    parsedBody = parsed as Record<string, unknown>;
  } catch {
    return brokerJson(
      { error: "Invalid JSON request body.", code: "INVALID_REQUEST" },
      400,
      rawOrigin
    );
  }

  const cfIp = normalizeClientIp(req.headers.get("cf-connecting-ip"));
  const testIp =
    deps.allowUnverifiedIpForTest === true ? normalizeClientIp(deps.testClientIp) : null;
  const clientIp = cfIp ?? testIp;
  if (!clientIp) {
    return brokerJson(
      { error: "Unable to verify client network origin.", code: "MISSING_CLIENT_IP" },
      403,
      rawOrigin
    );
  }

  const rawIdentifier = typeof parsedBody.identifier === "string" ? parsedBody.identifier : "";
  const password = typeof parsedBody.password === "string" ? parsedBody.password : "";
  const requestedRole = typeof parsedBody.requestedRole === "string" ? parsedBody.requestedRole.trim() : "";
  const turnstileToken =
    typeof parsedBody.turnstileToken === "string" ? parsedBody.turnstileToken.trim() : "";

  if (!ALLOWED_ROLES.has(requestedRole) || !password || password.length > MAX_PASSWORD_LENGTH) {
    return brokerJson(
      { error: "Invalid authentication request parameters.", code: "INVALID_REQUEST" },
      400,
      rawOrigin
    );
  }

  const jitter = deps.applyTimingJitter ?? defaultTimingJitter;
  const normIdentifier = normalizeLoginIdentifier(rawIdentifier);
  if (!normIdentifier) {
    await jitter();
    return brokerJson(
      { error: "Invalid credentials or account unavailable.", code: "INVALID_CREDENTIALS" },
      401,
      rawOrigin
    );
  }

  const salt = deps.env.rateLimitSalt;
  const [ipKey, pairKey, idKey] = await Promise.all([
    hmacSha256Hex(salt, "ip", clientIp),
    hmacSha256Hex(salt, "pair", `${clientIp}\0${normIdentifier}`),
    hmacSha256Hex(salt, "id", normIdentifier),
  ]);

  const requestId = deps.generateRequestId ? deps.generateRequestId() : crypto.randomUUID();
  const reserveRes = await deps.adminClient.rpc("reserve_auth_login_buckets", {
    p_request_id: requestId,
    p_ip_key: ipKey,
    p_pair_key: pairKey,
    p_id_key: idKey,
  });

  if (reserveRes.error || !reserveRes.data || typeof reserveRes.data !== "object") {
    return brokerJson(
      { error: "Authentication service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const reserve = reserveRes.data as {
    allowed?: boolean;
    id_challenge_required?: boolean;
    retry_after_seconds?: number;
  };

  if (reserve.allowed !== true) {
    const retryAfter = Math.max(1, Number(reserve.retry_after_seconds ?? 60) || 60);
    return brokerJson(
      {
        error: "Too many sign-in attempts. Please wait and try again.",
        code: "RATE_LIMITED",
        retryAfterSeconds: retryAfter,
      },
      429,
      rawOrigin,
      { "Retry-After": String(retryAfter) }
    );
  }

  let challengeHeaders: Record<string, string> | undefined;
  try {
  if (reserve.id_challenge_required === true) {
    const turnstileSecret = deps.env.turnstileSecretKey?.trim() ?? "";
    if (!turnstileSecret) {
      // Do not silently claim CAPTCHA protection verified when TURNSTILE_SECRET_KEY is absent.
      // Staging/production MUST configure TURNSTILE_SECRET_KEY (+ VITE_TURNSTILE_SITE_KEY) to
      // enforce Cloudflare Turnstile; without it we emit explicit telemetry & escalate backoff.
      deps.onChallengeUnconfigured?.();
      console.warn(
        "auth-login: id_challenge_required triggered without TURNSTILE_SECRET_KEY configured; CAPTCHA challenge enforcement is inactive."
      );
      challengeHeaders = { "X-SGI-Challenge-Mode": "unconfigured" };
      await jitter();
    } else {
      if (!turnstileToken) {
        await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
        return brokerJson(
          {
            error: "Additional verification required before trying again.",
            code: "CHALLENGE_REQUIRED",
            challengeRequired: true,
          },
          403,
          rawOrigin
        );
      }

      const verifyFn = deps.verifyTurnstile ?? defaultVerifyTurnstile;
      const verifyResult = await verifyFn({
        secret: turnstileSecret,
        token: turnstileToken,
        remoteIp: clientIp,
      });

      if (verifyResult.infraError) {
        await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
        return brokerJson(
          { error: "Verification service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
          503,
          rawOrigin
        );
      }

      if (!verifyResult.success) {
        await safeCompleteReservation(deps.adminClient, requestId, "FAILED");
        return brokerJson(
          {
            error: "Security verification failed. Please try again.",
            code: "CHALLENGE_FAILED",
            challengeRequired: true,
          },
          403,
          rawOrigin
        );
      }
      challengeHeaders = { "X-SGI-Challenge-Mode": "verified" };
    }
  }

  const lookupRes = await deps.adminClient.rpc("resolve_login_profile_for_broker", {
    p_identifier: normIdentifier,
  });

  const parsedPreLookup = !lookupRes.error ? parseBrokerLookupResult(lookupRes.data) : { valid: false as const };
  if (lookupRes.error || !parsedPreLookup.valid) {
    await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
    return brokerJson(
      { error: "Authentication service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const preProfile = parsedPreLookup.profile;
  const preEmail = preProfile?.email?.trim() ?? "";
  const preAuthorized =
    Boolean(preProfile) &&
    Boolean(preEmail) &&
    preProfile?.account_status === "Active" &&
    preProfile?.role === requestedRole &&
    isRegistrationActivationCleared(preProfile);

  if (!preAuthorized || !preProfile) {
    await jitter();
    await safeCompleteReservation(deps.adminClient, requestId, "FAILED");
    return brokerJson(
      { error: "Invalid credentials or account unavailable.", code: "INVALID_CREDENTIALS" },
      401,
      rawOrigin
    );
  }

  const authClient = deps.createAuthClient();
  let signInResult: Awaited<ReturnType<AuthSignInClient["auth"]["signInWithPassword"]>>;
  try {
    signInResult = await authClient.auth.signInWithPassword({
      email: preEmail,
      password,
    });
  } catch {
    await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
    return brokerJson(
      { error: "Authentication service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  if (signInResult.error) {
    if (isGoTrueInfraError(signInResult.error)) {
      await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
      return brokerJson(
        { error: "Authentication service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
        503,
        rawOrigin
      );
    }

    await safeCompleteReservation(deps.adminClient, requestId, "FAILED");
    return brokerJson(
      { error: "Invalid credentials or account unavailable.", code: "INVALID_CREDENTIALS" },
      401,
      rawOrigin
    );
  }

  const session = signInResult.data?.session ?? null;
  const authUserId = signInResult.data?.user?.id ?? session?.user?.id ?? null;

  if (!session?.access_token || !session?.refresh_token || !authUserId) {
    await safeCompleteReservation(deps.adminClient, requestId, "FAILED");
    return brokerJson(
      { error: "Invalid credentials or account unavailable.", code: "INVALID_CREDENTIALS" },
      401,
      rawOrigin
    );
  }

  // Post-auth TOCTOU check: re-verify live profile state AND registration activation state
  const freshBrokerRes = await deps.adminClient.rpc("resolve_login_profile_for_broker", {
    p_identifier: normIdentifier,
  });

  const parsedFreshLookup = !freshBrokerRes.error
    ? parseBrokerLookupResult(freshBrokerRes.data)
    : { valid: false as const };

  if (freshBrokerRes.error || !parsedFreshLookup.valid) {
    await safeRevokeLoginSession(deps.adminClient, session.access_token);
    await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
    return brokerJson(
      { error: "Authentication service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const freshBrokerProfile = parsedFreshLookup.profile;

  if (
    !freshBrokerProfile ||
    freshBrokerProfile.id !== preProfile.id ||
    freshBrokerProfile.id !== authUserId ||
    freshBrokerProfile.account_status !== "Active" ||
    freshBrokerProfile.role !== requestedRole ||
    !isRegistrationActivationCleared(freshBrokerProfile)
  ) {
    await safeRevokeLoginSession(deps.adminClient, session.access_token);
    await safeCompleteReservation(deps.adminClient, requestId, "FAILED");
    return brokerJson(
      { error: "Invalid credentials or account unavailable.", code: "INVALID_CREDENTIALS" },
      401,
      rawOrigin
    );
  }

  await safeCompleteReservation(deps.adminClient, requestId, "SUCCEEDED");

  return brokerJson(
    {
      session: {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in ?? null,
        expires_at: session.expires_at ?? null,
        token_type: session.token_type ?? "bearer",
      },
      profile: sanitizeBrokerProfile(freshBrokerProfile),
    },
    200,
    rawOrigin,
    challengeHeaders
  );
  } catch {
    await safeCompleteReservation(deps.adminClient, requestId, "CANCELLED");
    return brokerJson(
      { error: "Authentication service encountered an unexpected error.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }
}
