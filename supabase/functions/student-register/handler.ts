/**
 * SGI 2.0 — Edge Function Handler: Public Student Self-Registration & Resubmission
 *
 * Security controls enforced:
 * - Strict Origin allowlist, POST-only, bounded 8192-byte JSON body.
 * - Validated `cf-connecting-ip`, atomic 3-bucket rate-limit reservation, and Turnstile verification.
 * - Fails closed unless `system_settings['institutional_governance'].allowStudentSignup === true`.
 * - Reuses existing banned/inactive Auth user ONLY on verified REJECTED resubmission
 *   (exact roll_no + reg_no + email + dob match via `lookup_rejected_registration_for_resubmit`).
 * - Never creates duplicate Auth users; keeps new and resubmitted Auth users banned (`876000h`)
 *   until Mentor/Admin approval and confirmed GoTrue unban.
 */

import {
  cleanHeaderText,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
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
  type TurnstileVerifyResult,
} from "../_shared/publicEndpoint.ts";

const MAX_BODY_BYTES = 8192;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DOB_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Z0-9_-]{2,24}$/;

export interface StudentRegisterAdminClient extends SupabaseAdminLike {
  auth: SupabaseAdminLike["auth"] & {
    admin: {
      createUser: (args: Record<string, unknown>) => Promise<{
        data: { user: { id: string } | null };
        error: { message?: string } | null;
      }>;
      updateUserById: (
        id: string,
        args: Record<string, unknown>
      ) => Promise<{
        data?: { user: { id: string } | null };
        error: { message?: string; status?: number } | null;
      }>;
      deleteUser: (id: string) => Promise<{ error: unknown }>;
    };
  };
}

export interface HandleStudentRegisterDeps {
  adminClient: StudentRegisterAdminClient;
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

export async function handleStudentRegister(
  req: Request,
  deps: HandleStudentRegisterDeps
): Promise<Response> {
  const envCheck = validatePublicEndpointEnv(deps.env);
  if (!envCheck.valid) {
    return publicJson(
      { error: "Registration service configuration error.", code: "SERVER_CONFIG_ERROR" },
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
  const regNo = cleanHeaderText(body.regNo ?? body.reg_no).toUpperCase();
  const name = cleanHeaderText(body.name);
  const email = cleanHeaderText(body.email).toLowerCase();
  const phone = cleanHeaderText(body.phone);
  const dob = cleanHeaderText(body.dob);
  const fatherName = cleanHeaderText(body.fatherName ?? body.father_name);
  const motherName = cleanHeaderText(body.motherName ?? body.mother_name);
  const programme = cleanHeaderText(body.programme);
  const department = cleanHeaderText(body.department);
  const academicYears = cleanHeaderText(body.academicYears ?? body.academic_years);
  const yearLabel = cleanHeaderText(body.yearLabel ?? body.year_label);
  const batchNo = cleanHeaderText(body.batchNo ?? body.batch_no);
  const section = cleanHeaderText(body.section) || "A";
  const currentSemester = Number(body.currentSemester ?? body.current_semester ?? 1);
  const password = typeof body.password === "string" ? body.password : "";
  const replacePassword = body.replacePassword === true;
  const retainExistingPassword = body.retainExistingPassword === true;
  const ownershipProofJwt =
    typeof body.ownershipProofJwt === "string" ? body.ownershipProofJwt.trim() : "";
  const turnstileToken =
    typeof body.turnstileToken === "string" ? body.turnstileToken.trim() : "";

  const validNewOrReplacementPassword =
    password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;

  if (
    !CODE_RE.test(rollNo) ||
    !CODE_RE.test(regNo) ||
    !name ||
    name.length > 120 ||
    !EMAIL_RE.test(email) ||
    !DOB_RE.test(dob) ||
    !programme ||
    !department ||
    !academicYears ||
    !yearLabel ||
    !batchNo ||
    !Number.isInteger(currentSemester) ||
    currentSemester < 1 ||
    currentSemester > 8 ||
    (!retainExistingPassword && !validNewOrReplacementPassword)
  ) {
    return publicJson(
      { error: "Invalid or incomplete registration details.", code: "INVALID_REQUEST" },
      400,
      rawOrigin
    );
  }

  const normKey = normalizeLoginIdentifier(rollNo) ?? rollNo.toLowerCase();
  const salt = deps.env.rateLimitSalt as string;
  const [ipKey, pairKey, idKey] = await Promise.all([
    hmacSha256Hex(salt, "ip", `reg:${clientIp}`),
    hmacSha256Hex(salt, "pair", `reg:${clientIp}\0${normKey}`),
    hmacSha256Hex(salt, "id", `reg:${normKey}`),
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
      { error: "Registration service temporarily unavailable.", code: "AUTH_UNAVAILABLE" },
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
        error: "Too many registration attempts. Please wait and try again.",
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

  // Enforce institution governance gate (`allowStudentSignup` defaults closed = false)
  let authUserId = "";
  let createdNewAuthUser = false;
  try {
  const { data: govSetting, error: govErr } = await deps.adminClient
    .from("system_settings")
    .select("setting_value")
    .eq("setting_key", "institutional_governance")
    .maybeSingle();

  if (govErr) {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
    return publicJson(
      { error: "Unable to verify institutional signup policy.", code: "SERVICE_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const allowSignup = Boolean(govSetting?.setting_value?.allowStudentSignup === true);
  if (!allowSignup) {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
    return publicJson(
      {
        error: "Student self-registration is currently disabled by institution governance.",
        code: "SIGNUP_DISABLED",
      },
      403,
      rawOrigin
    );
  }

  // Classify NEW vs verified REJECTED RESUBMIT vs CONFLICT/IDENTITY_MISMATCH
  const lookupRes = await deps.adminClient.rpc("lookup_rejected_registration_for_resubmit", {
    p_roll_no: rollNo,
    p_reg_no: regNo,
    p_email: email,
    p_dob: dob,
  });

  if (lookupRes.error || !lookupRes.data || typeof lookupRes.data !== "object") {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
    return publicJson(
      { error: "Unable to verify registration eligibility.", code: "SERVICE_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }

  const lookup = lookupRes.data as {
    mode?: string;
    error?: string;
    auth_user_id?: string;
    prior_application_id?: string;
  };

  if (lookup.mode !== "NEW" && lookup.mode !== "RESUBMIT") {
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
    return publicJson(
      {
        error:
          "Unable to complete registration with the submitted details. Please verify your information or contact your administrator.",
        code: lookup.mode === "INVALID_INPUT" ? "INVALID_REQUEST" : "REGISTRATION_UNAVAILABLE",
      },
      lookup.mode === "INVALID_INPUT" ? 400 : 409,
      rawOrigin
    );
  }

  let passwordUpdated = false;

  if (lookup.mode === "RESUBMIT") {
    if (!lookup.auth_user_id || !lookup.prior_application_id) {
      await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
      return publicJson(
        { error: "Resubmission identity reference is incomplete.", code: "SERVICE_UNAVAILABLE" },
        503,
        rawOrigin
      );
    }
    authUserId = lookup.auth_user_id;

    // Fix D: Never overwrite an existing Auth user's password via unauthenticated identity fields.
    // Password replacement on resubmission requires verified session/recovery JWT ownership proof;
    // otherwise password replacement is disabled and the existing banned credentials remain unchanged.
    if (replacePassword) {
      if (!validNewOrReplacementPassword) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
        return publicJson(
          { error: "Invalid replacement password requirements.", code: "INVALID_REQUEST" },
          400,
          rawOrigin
        );
      }
      if (!ownershipProofJwt) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
        return publicJson(
          {
            error:
              "Password replacement requires verified account ownership. Resubmit keeping your existing password or contact an administrator for recovery.",
            code: "PASSWORD_VERIFICATION_REQUIRED",
          },
          403,
          rawOrigin
        );
      }

      const proofRes = await deps.adminClient.auth.getUser(ownershipProofJwt);
      const proofUser = proofRes?.data?.user;
      if (
        proofRes?.error ||
        !proofUser ||
        proofUser.id !== authUserId ||
        (proofUser.email ?? "").trim().toLowerCase() !== email
      ) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
        return publicJson(
          {
            error:
              "Password ownership verification failed. Resubmit keeping your existing password or contact an administrator for recovery.",
            code: "PASSWORD_VERIFICATION_REQUIRED",
          },
          403,
          rawOrigin
        );
      }

      const { error: updateErr } = await deps.adminClient.auth.admin.updateUserById(authUserId, {
        password,
        ban_duration: "876000h",
        email_confirm: true,
      });
      if (updateErr) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
        return publicJson(
          {
            error: updateErr.message ?? "Failed to update verified credentials for resubmission.",
            code: "AUTH_PROVISION_FAILED",
          },
          502,
          rawOrigin
        );
      }
      passwordUpdated = true;
    }
  } else {
    if (!validNewOrReplacementPassword) {
      await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
      return publicJson(
        { error: "Invalid or incomplete registration details.", code: "INVALID_REQUEST" },
        400,
        rawOrigin
      );
    }

    if (ownershipProofJwt) {
      // Verified Google OAuth onboarding: reuse the existing verified Auth user instead of creating a duplicate,
      // and enforce banned state until Mentor/Admin approval & unban.
      const proofRes = await deps.adminClient.auth.getUser(ownershipProofJwt);
      const proofUser = proofRes?.data?.user;
      if (
        proofRes?.error ||
        !proofUser?.id ||
        (proofUser.email ?? "").trim().toLowerCase() !== email
      ) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
        return publicJson(
          {
            error: "Verified Google session ownership could not be confirmed for this email.",
            code: "OAUTH_VERIFICATION_FAILED",
          },
          403,
          rawOrigin
        );
      }

      const { error: updErr } = await deps.adminClient.auth.admin.updateUserById(proofUser.id, {
        password,
        ban_duration: "876000h",
        email_confirm: true,
        user_metadata: {
          role: "student",
          roll_no: rollNo,
          reg_no: regNo,
          name,
        },
      });
      if (updErr) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
        return publicJson(
          {
            error: updErr.message ?? "Failed to secure account for registration review.",
            code: "AUTH_PROVISION_FAILED",
          },
          502,
          rawOrigin
        );
      }

      authUserId = proofUser.id;
      createdNewAuthUser = false;
      passwordUpdated = true;
    } else {
      const { data: created, error: createErr } = await deps.adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        ban_duration: "876000h",
        user_metadata: {
          role: "student",
          roll_no: rollNo,
          reg_no: regNo,
          name,
        },
      });

      if (createErr || !created?.user?.id) {
        await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
        return publicJson(
          {
            error:
              "Unable to complete registration with the submitted details. Please verify your information or contact your administrator.",
            code: "REGISTRATION_UNAVAILABLE",
          },
          409,
          rawOrigin
        );
      }

      authUserId = created.user.id;
      createdNewAuthUser = true;
      passwordUpdated = true;
    }
  }

  const submitRes = await deps.adminClient.rpc("submit_or_resubmit_student_registration_record", {
    p_auth_user_id: authUserId,
    p_roll_no: rollNo,
    p_reg_no: regNo,
    p_name: name,
    p_email: email,
    p_phone: phone,
    p_dob: dob,
    p_father_name: fatherName || null,
    p_mother_name: motherName || null,
    p_programme: programme,
    p_department: department,
    p_academic_years: academicYears,
    p_year_label: yearLabel,
    p_batch_no: batchNo,
    p_section: section,
    p_current_semester: currentSemester,
    p_prior_application_id: lookup.mode === "RESUBMIT" ? lookup.prior_application_id : null,
  });

  if (submitRes.error || !submitRes.data || typeof submitRes.data !== "object") {
    let authDeleted = false;
    if (createdNewAuthUser) {
      const delRes = await deps.adminClient.auth.admin
        .deleteUser(authUserId)
        .catch((err) => ({ error: err }));
      authDeleted = !delRes?.error;
    }
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "FAILED");
    return publicJson(
      {
        error: submitRes.error?.message ?? "Failed to persist registration application.",
        code: "REGISTRATION_SAVE_FAILED",
        ...(createdNewAuthUser ? { authRollbackCleaned: authDeleted } : {}),
      },
      400,
      rawOrigin
    );
  }

  await safeCompleteRateLimitReservation(deps.adminClient, requestId, "SUCCEEDED");
  const result = submitRes.data as Record<string, unknown>;

  return publicJson(
    {
      applicationId: result.application_id,
      status: result.status ?? "PENDING",
      mentorAssigned: Boolean(result.assigned_mentor_id),
      passwordUpdated,
      message:
        "Registration submitted and queued for Mentor verification. Login unlocks once approved.",
    },
    201,
    rawOrigin
  );
  } catch {
    if (createdNewAuthUser && authUserId) {
      await deps.adminClient.auth.admin.deleteUser(authUserId).catch(() => undefined);
    }
    await safeCompleteRateLimitReservation(deps.adminClient, requestId, "CANCELLED");
    return publicJson(
      { error: "Registration service encountered an unexpected error.", code: "SERVICE_UNAVAILABLE" },
      503,
      rawOrigin
    );
  }
}
