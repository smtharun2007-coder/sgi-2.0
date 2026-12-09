/**
 * SGI 2.0 — Shared Public Endpoint Security Utilities
 *
 * Reusable Fail-Closed Origin/CORS, Bounded JSON Parsing, Cloudflare Turnstile,
 * Validated `cf-connecting-ip`, and HMAC-SHA256 Bucket Key helpers shared by
 * `auth-login`, `student-register`, and `student-registration-status`.
 */

const MIN_SALT_LENGTH = 32;
const MIN_TURNSTILE_SECRET_LENGTH = 10;
const TURNSTILE_VERIFY_TIMEOUT_MS = 5000;
const MAX_IDENTIFIER_LENGTH = 254;

const ASCII_IDENTIFIER_RE = /^[!-~]{1,254}$/;
const IPV4_SEGMENT_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export interface PublicEndpointEnv {
  allowedOrigins?: string;
  rateLimitSalt?: string;
  turnstileSecretKey?: string;
  /** Defaults to required (true) unless explicitly "false" / false for non-staging dev. */
  requireTurnstile?: boolean | string;
}

export interface TurnstileVerifyResult {
  success: boolean;
  infraError?: boolean;
}

export interface RateLimitRpcClient {
  rpc: (
    fn: string,
    params?: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;
}

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const part of raw.split(",")) {
    const cleaned = part.trim().replace(/\/+$/, "");
    if (!cleaned || cleaned === "*") continue;
    try {
      const url = new URL(cleaned);
      if (url.protocol === "https:" || url.protocol === "http:") {
        result.add(url.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return result;
}

export function isValidRateLimitSalt(salt: string | undefined): salt is string {
  return typeof salt === "string" && salt.length >= MIN_SALT_LENGTH && !/[\s\r\n\0]/.test(salt);
}

export function isValidTurnstileSecret(secret: string | undefined): secret is string {
  return (
    typeof secret === "string" &&
    secret.length >= MIN_TURNSTILE_SECRET_LENGTH &&
    !/[\s\r\n\0]/.test(secret)
  );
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

export function validatePublicEndpointEnv(env: PublicEndpointEnv): {
  valid: boolean;
  allowedOrigins: Set<string>;
  turnstileRequired: boolean;
  turnstileSecret: string;
} {
  const allowedOrigins = parseAllowedOrigins(env.allowedOrigins);
  const turnstileFlag = resolveRequireTurnstileFlag(env.requireTurnstile);
  const hasTurnstileSecretRaw =
    typeof env.turnstileSecretKey === "string" && env.turnstileSecretKey.length > 0;
  const turnstileConfigInvalid =
    !turnstileFlag.valid ||
    (turnstileFlag.required && !isValidTurnstileSecret(env.turnstileSecretKey)) ||
    (hasTurnstileSecretRaw && !isValidTurnstileSecret(env.turnstileSecretKey));

  return {
    valid:
      allowedOrigins.size > 0 &&
      isValidRateLimitSalt(env.rateLimitSalt) &&
      !turnstileConfigInvalid,
    allowedOrigins,
    turnstileRequired: turnstileFlag.required,
    turnstileSecret: env.turnstileSecretKey?.trim() ?? "",
  };
}

export function normalizeLoginIdentifier(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.normalize("NFC").trim();
  if (!cleaned || cleaned.length > MAX_IDENTIFIER_LENGTH) return null;
  if (!ASCII_IDENTIFIER_RE.test(cleaned)) return null;
  if (cleaned.includes("%")) return null;
  return cleaned.toLowerCase();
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

export function normalizeClientIp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 64) return null;
  if (isValidIpv4(cleaned)) return cleaned;
  if (isValidIpv6(cleaned)) return cleaned;
  return null;
}

export function extractVerifiedClientIp(
  req: Request,
  options?: { allowUnverifiedIpForTest?: boolean; testClientIp?: string }
): string | null {
  const cfIp = normalizeClientIp(req.headers.get("cf-connecting-ip"));
  const testIp =
    options?.allowUnverifiedIpForTest === true ? normalizeClientIp(options?.testClientIp) : null;
  return cfIp ?? testIp;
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

export function buildPublicCorsHeaders(allowedOrigin: string | null): Record<string, string> {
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

export function publicJson(
  payload: Record<string, unknown>,
  status: number,
  allowedOrigin: string | null,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...buildPublicCorsHeaders(allowedOrigin),
      ...(extraHeaders ?? {}),
    },
  });
}

export function missingConfigPublicCorsResponse(
  req: Request,
  allowedOriginsRaw: string | undefined,
  message = "Missing Supabase server configuration."
): Response {
  const allowedOrigins = parseAllowedOrigins(allowedOriginsRaw);
  const rawOrigin = req.headers.get("origin")?.trim().replace(/\/+$/, "") ?? "";
  if (allowedOrigins.size === 0) {
    return publicJson({ error: message, code: "SERVER_CONFIG_ERROR" }, 500, null);
  }
  if (!rawOrigin || !allowedOrigins.has(rawOrigin)) {
    return publicJson({ error: "Origin not permitted.", code: "FORBIDDEN_ORIGIN" }, 403, null);
  }
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildPublicCorsHeaders(rawOrigin),
    });
  }
  return publicJson({ error: message, code: "SERVER_CONFIG_ERROR" }, 500, rawOrigin);
}

export async function parseBoundedJsonBody(
  req: Request,
  allowedOrigin: string,
  maxBytes: number
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return {
      ok: false,
      response: publicJson(
        { error: "Content-Type must be application/json.", code: "UNSUPPORTED_MEDIA_TYPE" },
        415,
        allowedOrigin
      ),
    };
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        response: publicJson(
          { error: "Request body exceeds maximum size.", code: "PAYLOAD_TOO_LARGE" },
          413,
          allowedOrigin
        ),
      };
    }
  }

  let rawBody = "";
  try {
    rawBody = await req.text();
  } catch {
    return {
      ok: false,
      response: publicJson(
        { error: "Invalid JSON request body.", code: "INVALID_REQUEST" },
        400,
        allowedOrigin
      ),
    };
  }

  if (new TextEncoder().encode(rawBody).length > maxBytes) {
    return {
      ok: false,
      response: publicJson(
        { error: "Request body exceeds maximum size.", code: "PAYLOAD_TOO_LARGE" },
        413,
        allowedOrigin
      ),
    };
  }

  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body must be a JSON object");
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: publicJson(
        { error: "Invalid JSON request body.", code: "INVALID_REQUEST" },
        400,
        allowedOrigin
      ),
    };
  }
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

export async function safeCompleteRateLimitReservation(
  client: RateLimitRpcClient,
  requestId: string,
  outcome: "SUCCEEDED" | "FAILED" | "CANCELLED"
): Promise<void> {
  try {
    await client.rpc("complete_auth_login_reservations", {
      p_request_id: requestId,
      p_outcome: outcome,
    });
  } catch {
    // Stale PENDING reservations are swept by cleanup_expired_auth_rate_limits
  }
}

export async function verifyPublicTurnstileChallenge(params: {
  requireTurnstile: boolean;
  turnstileSecret: string;
  token: string;
  clientIp: string;
  allowedOrigin: string;
  adminClient: RateLimitRpcClient;
  requestId: string;
  verifyFn?: (args: {
    secret: string;
    token: string;
    remoteIp: string;
  }) => Promise<TurnstileVerifyResult>;
}): Promise<{ ok: true } | { ok: false; response: Response }> {
  if (!params.requireTurnstile || !params.turnstileSecret) {
    return { ok: true };
  }

  if (!params.token) {
    await safeCompleteRateLimitReservation(params.adminClient, params.requestId, "CANCELLED");
    return {
      ok: false,
      response: publicJson(
        {
          error: "Security verification required before submitting request.",
          code: "CHALLENGE_REQUIRED",
          challengeRequired: true,
        },
        403,
        params.allowedOrigin
      ),
    };
  }

  const verifyFn = params.verifyFn ?? defaultVerifyTurnstile;
  const result = await verifyFn({
    secret: params.turnstileSecret,
    token: params.token,
    remoteIp: params.clientIp,
  });

  if (result.infraError) {
    await safeCompleteRateLimitReservation(params.adminClient, params.requestId, "CANCELLED");
    return {
      ok: false,
      response: publicJson(
        { error: "Verification service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
        503,
        params.allowedOrigin
      ),
    };
  }

  if (!result.success) {
    await safeCompleteRateLimitReservation(params.adminClient, params.requestId, "FAILED");
    return {
      ok: false,
      response: publicJson(
        {
          error: "Security verification failed. Please try again.",
          code: "CHALLENGE_FAILED",
          challengeRequired: true,
        },
        403,
        params.allowedOrigin
      ),
    };
  }

  return { ok: true };
}
