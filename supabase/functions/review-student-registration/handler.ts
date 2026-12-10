/**
 * SGI 2.0 — Edge Function Handler: Mentor / Admin Registration Decision & Safe Unban
 *
 * Security controls enforced:
 * - Strict SGI Origin allowlist (`SGI_ALLOWED_ORIGINS`, never wildcard `*`, `Vary: Origin`).
 * - Bearer JWT verified via `requireActiveUser` (DB role + `account_status === 'Active'`).
 * - Restricted to Mentor (assigned only, enforced inside `decide_student_registration_application`)
 *   and Active Admin.
 * - Orchestrates 2-phase safe activation:
 *     1) `decide_student_registration_application` locks row & moves PENDING -> APPROVED
 *        while keeping `profiles.account_status = 'Pending'`, OR retries already APPROVED rows
 *        that remain `PENDING_UNBAN` / `FAILED_UNBAN`.
 *     2) Calls GoTrue `auth.admin.updateUserById(id, { ban_duration: 'none', email_confirm: true })`.
 *     3) Calls `mark_student_registration_auth_activated` (`p_success = true/false`).
 *        Profile becomes `'Active'` strictly AFTER GoTrue unban succeeds!
 */

import {
  cleanHeaderText,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import { parseAllowedOrigins } from "../_shared/publicEndpoint.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ReviewRegistrationDeps {
  adminClient: SupabaseAdminLike;
  env: {
    allowedOrigins?: string;
  };
}

function buildReviewCorsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Access-Control-Allow-Credentials"] = "true";
    headers["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return headers;
}

function reviewJson(
  payload: Record<string, unknown>,
  status: number,
  allowedOrigin: string | null
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildReviewCorsHeaders(allowedOrigin),
  });
}

export async function handleReviewStudentRegistration(
  req: Request,
  deps: ReviewRegistrationDeps
): Promise<Response> {
  const allowedOrigins = parseAllowedOrigins(deps.env.allowedOrigins);
  if (allowedOrigins.size === 0) {
    return reviewJson(
      { error: "Review service origin configuration error.", code: "SERVER_CONFIG_ERROR" },
      500,
      null
    );
  }

  const rawOrigin = req.headers.get("origin")?.trim().replace(/\/+$/, "") ?? "";
  if (!rawOrigin || !allowedOrigins.has(rawOrigin)) {
    return reviewJson(
      { error: "Origin not permitted.", code: "FORBIDDEN_ORIGIN" },
      403,
      null
    );
  }

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildReviewCorsHeaders(rawOrigin),
    });
  }

  if (req.method !== "POST") {
    return reviewJson({ error: "Method not allowed. Use POST." }, 405, rawOrigin);
  }

  const auth = await requireActiveUser(req, deps.adminClient);
  if (!auth.ok) {
    let errPayload: Record<string, unknown> = { error: "Unauthorized." };
    try {
      errPayload = (await auth.response.json()) as Record<string, unknown>;
    } catch {
      // keep default
    }
    return reviewJson(errPayload, auth.response.status, rawOrigin);
  }

  if (auth.profile.role !== "mentor" && auth.profile.role !== "admin") {
    return reviewJson(
      { error: "Forbidden: Active Mentor or Admin privileges required." },
      403,
      rawOrigin
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid body");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return reviewJson({ error: "Invalid JSON request body." }, 400, rawOrigin);
  }

  const applicationId = cleanHeaderText(body.applicationId ?? body.application_id);
  const decision = cleanHeaderText(body.decision).toUpperCase();
  const rejectionReason = cleanHeaderText(body.rejectionReason ?? body.rejection_reason);

  if (!UUID_RE.test(applicationId)) {
    return reviewJson({ error: "Valid applicationId UUID is required." }, 400, rawOrigin);
  }

  if (decision !== "APPROVE" && decision !== "REJECT") {
    return reviewJson({ error: "decision must be APPROVE or REJECT." }, 400, rawOrigin);
  }

  if (decision === "REJECT" && rejectionReason.length < 5) {
    return reviewJson(
      { error: "Rejection reason must be at least 5 characters." },
      400,
      rawOrigin
    );
  }

  const decideRes = await deps.adminClient.rpc("decide_student_registration_application", {
    p_application_id: applicationId,
    p_actor_id: auth.profile.id,
    p_decision: decision,
    p_rejection_reason: decision === "REJECT" ? rejectionReason : null,
  });

  if (decideRes.error || !decideRes.data || typeof decideRes.data !== "object") {
    const msg = decideRes.error?.message ?? "Failed to decide student registration application.";
    const statusCode = /forbidden/i.test(msg) ? 403 : /not found/i.test(msg) ? 404 : 400;
    return reviewJson({ error: msg }, statusCode, rawOrigin);
  }

  const decided = decideRes.data as {
    application_id: string;
    auth_user_id: string;
    status: string;
    auth_activation_state?: string;
    already_decided?: boolean;
    needs_unban?: boolean;
  };

  if (decision === "REJECT" || decided.needs_unban !== true) {
    return reviewJson(
      {
        applicationId: decided.application_id,
        status: decided.status,
        authActivationState: decided.auth_activation_state ?? "UNBANNED",
        alreadyDecided: Boolean(decided.already_decided),
      },
      200,
      rawOrigin
    );
  }

  const authAdmin = deps.adminClient.auth?.admin;
  if (!authAdmin || typeof authAdmin.updateUserById !== "function") {
    await deps.adminClient.rpc("mark_student_registration_auth_activated", {
      p_application_id: applicationId,
      p_actor_id: auth.profile.id,
      p_success: false,
      p_error: "Auth admin updateUserById client capability is missing.",
    });
    return reviewJson(
      {
        error: "Auth admin service unavailable; profile kept Pending until unban succeeds.",
        code: "GOTRUE_UNBAN_FAILED",
        retryable: true,
        authActivationState: "FAILED_UNBAN",
      },
      503,
      rawOrigin
    );
  }

  let unbanErrorMsg: string | null = null;
  try {
    const unbanRes = await authAdmin.updateUserById(decided.auth_user_id, {
      ban_duration: "none",
      email_confirm: true,
    });
    if (unbanRes?.error) {
      unbanErrorMsg = unbanRes.error.message ?? "GoTrue unban rejected.";
    }
  } catch (err) {
    unbanErrorMsg = err instanceof Error ? err.message : "GoTrue unban network error.";
  }

  if (unbanErrorMsg) {
    await deps.adminClient.rpc("mark_student_registration_auth_activated", {
      p_application_id: applicationId,
      p_actor_id: auth.profile.id,
      p_success: false,
      p_error: unbanErrorMsg,
    });

    return reviewJson(
      {
        error: `Registration approved in database, but GoTrue activation failed: ${unbanErrorMsg}. Retry approval to complete unban.`,
        code: "GOTRUE_UNBAN_FAILED",
        retryable: true,
        authActivationState: "FAILED_UNBAN",
        applicationId: decided.application_id,
      },
      502,
      rawOrigin
    );
  }

  const activateRes = await deps.adminClient.rpc("mark_student_registration_auth_activated", {
    p_application_id: applicationId,
    p_actor_id: auth.profile.id,
    p_success: true,
    p_error: null,
  });

  if (activateRes.error || !activateRes.data) {
    return reviewJson(
      {
        error:
          activateRes.error?.message ??
          "GoTrue unbanned, but failed to mark database profile Active. Retry approval safely.",
        code: "ACTIVATION_COMMIT_FAILED",
        retryable: true,
      },
      503,
      rawOrigin
    );
  }

  const activated = activateRes.data as {
    application_id: string;
    auth_activation_state: string;
    activated: boolean;
    already_activated?: boolean;
  };

  return reviewJson(
    {
      applicationId: activated.application_id,
      status: "APPROVED",
      authActivationState: activated.auth_activation_state,
      activated: activated.activated,
      alreadyActivated: Boolean(activated.already_activated),
    },
    200,
    rawOrigin
  );
}
