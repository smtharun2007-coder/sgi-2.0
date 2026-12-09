/**
 * SGI 2.0 — Edge Function Handler: Restricted Student Registration Status Lookup
 *
 * Security controls enforced:
 * - Strict Origin allowlist, POST-only, bounded 4096-byte JSON body.
 * - Validated `cf-connecting-ip`, atomic 3-bucket HMAC rate-limit reservation,
 *   and Turnstile verification.
 * - Requires exact Roll No + Email + DOB match checked unambiguously against a single
 *   distinct student profile (`get_student_registration_status_summary`).
 * - Exposes zero mentor/reviewer PII or internal UUIDs.
 */

import { cleanHeaderText } from "../_shared/security.ts";
import {
  extractVerifiedClientIp,
  hmacSha256Hex,
  normalizeLoginIdentifier,
  parseBoundedJsonBody,
  publicJson,
  safeCompleteRateLimitReservation,
  validatePublicEndpointEnv,
  verifyPublicTurnstileChallenge,
  type PublicEndpointEnv,
  type RateLimitRpcClient,
  type TurnstileVerifyResult,
} from "../_shared/publicEndpoint.ts";

const MAX_BODY_BYTES = 4096;
const CODE_RE = /^[A-Z0-9_-]{2,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DOB_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface HandleStudentRegistrationStatusDeps {
  adminClient: RateLimitRpcClient;
  env: PublicEndpointEnv;
  allowUnverifiedIpForTest?: boolean;
  testClientIp?: string;
  generateRequestId?: () => string;
  verifyTurnstile?: (params: {
    secret: string;
    token: string;
    remoteIp: string;
  }) => Promise<TurnstileVerifyResult>;
}

export async function handleStudentRegistrationStatus(
  req: Request,
  deps: HandleStudentRegistrationStatusDeps
): Promise<Response> {
  const envCheck = validatePublicEndpointEnv(deps.env);
  if (!envCheck.valid) {
    return publicJson(
      { error: "Registration status service configuration error.", code: "SERVER_CONFIG_ERROR" },
      500,
      null
    );
  }

  const rawOrigin = req.headers.get("origin")?.trim().replace(/\/+$/, "") ?? "";
  if (!rawOrigin || !envCheck.allowedOrigins.has(rawOrigin)) {
    return publicJson(
      { error: "Origin not permitted.", code: "FORBIDDEN_ORIGIN" },
      403,
      null
    );
  }

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": rawOrigin,
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Cache-Control": "no-store",
        Vary: "Origin",
      },
    });
  }

  if (req.method !== "POST") {
    return publicJson(
      { error: "Method not allowed.", code: "METHOD_NOT_ALLOWED" },
      405,
      rawOrigin
    );
  }

  const parsed = await parseBoundedJsonBody(req, rawOrigin, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const clientIp = extractVerifiedClientIp(req, {
    allowUnverifiedIpForTest: deps.allowUnverifiedIpForTest,
    testClientIp: deps.testClientIp,
  });
  if (!clientIp) {
    return publicJson(
      { error: "Unable to verify client network origin.", code: "MISSING_CLIENT_IP" },
      403,
      rawOrigin
    );
  }

  const rollNo = cleanHeaderText(body.rollNo ?? body.roll_no).toUpperCase();
  const email = cleanHeaderText(body.email).toLowerCase();
  const dob = cleanHeaderText(body.dob);
  const turnstileToken =
    typeof body.turnstileToken === "string" ? body.turnstileToken.trim() : "";

  if (!CODE_RE.test(rollNo) || !EMAIL_RE.test(email) || !DOB_RE.test(dob)) {
    return publicJson(
      {
        error: "Roll number, email address, and date of birth are required.",
        code: "INVALID_REQUEST",
      },
      400,
      rawOrigin
    );
  }

  const normKey = normalizeLoginIdentifier(`${rollNo}|${email}`) ?? `${rollNo.toLowerCase()}|${email}`;
  const salt = deps.env.rateLimitSalt as string;
  const [ipKey, pairKey, idKey] = await Promise.all([
    hmacSha256Hex(salt, "ip", `regstatus:${clientIp}`),
    hmacSha256Hex(salt, "pair", `regstatus:${clientIp}\0${normKey}`),
    hmacSha256Hex(salt, "id", `regstatus:${normKey}`),
  ]);

  const requestId = deps.generateRequestId ? deps.generateRequestId() : crypto.randomUUID();
  const reserveRes = await deps.adminClient.rpc("reserve_auth_login_buckets", {
    p_request_id: requestId,
    p_ip_key: ipKey,
    p_pair_key: pairKey,
    p_id_key: idKey,
  });

  if (reserveRes.error || !reserveRes.data || typeof reserveRes.data !== "object") {
    return publicJson(
      { error: "Status lookup service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const reserve = reserveRes.data as {
    allowed?: boolean;
    retry_after_seconds?: number;
  };
  if (reserve.allowed !== true) {
    const retryAfter = Math.max(1, Number(reserve.retry_after_seconds ?? 60) || 60);
    return publicJson(
      {
        error: "Too many status lookup attempts. Please wait and try again.",
        code: "RATE_LIMITED",
        retryAfterSeconds: retryAfter,
      },
      429,
      rawOrigin,
      { "Retry-After": String(retryAfter) }
    );
  }

  const turnstileCheck = await verifyPublicTurnstileChallenge({
    requireTurnstile: envCheck.turnstileRequired,
    turnstileSecret: envCheck.turnstileSecret,
    token: turnstileToken,
    clientIp,
    allowedOrigin: rawOrigin,
    adminClient: deps.adminClient,
    requestId,
    verifyFn: deps.verifyTurnstile,
  });
  if (!turnstileCheck.ok) return turnstileCheck.response;

  const summaryRes = await deps.adminClient.rpc("get_student_registration_status_summary", {
    p_roll_no: rollNo,
    p_email: email,
    p_dob: dob,
  });

  if (summaryRes.error || !summaryRes.data || typeof summaryRes.data !== "object") {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
    return publicJson(
      { error: "Unable to query registration status right now.", code: "SERVICE_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const summary = summaryRes.data as {
    found?: boolean;
    status?: string;
    attempt_number?: number;
    submitted_at?: string | null;
    reviewed_at?: string | null;
    activation_pending?: boolean;
    rejection_reason?: string | null;
  };

  if (summary.found !== true) {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
    return publicJson({ found: false }, 200, rawOrigin);
  }

  await safeCompleteRateLimitReservation(deps.adminClient, requestId, "SUCCEEDED");
  return publicJson(
    {
      found: true,
      status: summary.status,
      attemptNumber: summary.attempt_number ?? 1,
      submittedAt: summary.submitted_at ?? null,
      reviewedAt: summary.reviewed_at ?? null,
      activationPending: Boolean(summary.activation_pending),
      rejectionReason: summary.status === "REJECTED" ? summary.rejection_reason ?? null : null,
    },
    200,
    rawOrigin
  );
}
