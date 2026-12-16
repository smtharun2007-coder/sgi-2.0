/**
 * SGI 2.0 — Edge Function Handler: Authoritative Google OAuth Session Resolver
 *
 * Security & Governance Guarantees:
 * - Verifies caller JWT via `adminClient.auth.getUser(token)` (never trusts frontend roles or Google metadata).
 * - Requires verified Google email identity (`email_confirmed_at` / `email_verified !== false`).
 * - Admin accounts are ALWAYS blocked from Google sign-in (`ADMIN_GOOGLE_BLOCKED`).
 * - Existing approved Students/Mentors are matched unambiguously and gated by live DB
 *   `account_status`, registration status, and activation clearance (`UNBANNED`).
 * - Pending / Rejected student registrations route to their respective status screens without portal access.
 * - New Google users NEVER receive automatic roles or profiles; they are blocked when
 *   `institutional_governance.allowStudentSignup !== true` and routed to SGI Student Registration when enabled.
 */

import {
  cleanHeaderText,
  guardInteractiveOrigin,
  jsonResponse,
} from "../_shared/security.ts";
import {
  isBrokerProfileRecord,
  type BrokerProfileRecord,
} from "../auth-login/handler.ts";

const ALLOWED_GOOGLE_PORTAL_ROLES = new Set(["student", "mentor"]);

export interface GoogleAuthUserShape {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
  identities?: Array<{
    provider?: string | null;
    identity_data?: Record<string, unknown> | null;
  }> | null;
}

export interface GoogleResolveAdminClient {
  auth: {
    getUser: (token: string) => Promise<{
      data: { user: GoogleAuthUserShape | null };
      error: unknown;
    }>;
    admin?: {
      deleteUser?: (id: string) => Promise<{ error: unknown }>;
    };
  };
  from: (table: string) => any;
  rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: any; error: any }>;
}

function isGoogleAuthenticatedUser(user: GoogleAuthUserShape): {
  ok: boolean;
  email: string;
  suggestedName: string;
  googleOnlyAccount: boolean;
  reason?: string;
} {
  const email = cleanHeaderText(user.email ?? "").toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return {
      ok: false,
      email: "",
      suggestedName: "",
      googleOnlyAccount: false,
      reason: "Google account did not provide a valid verified email address.",
    };
  }

  const appMeta = user.app_metadata && typeof user.app_metadata === "object" ? user.app_metadata : {};
  const providersList = Array.isArray(appMeta.providers)
    ? appMeta.providers.map((p) => String(p).toLowerCase())
    : [];
  const primaryProvider = typeof appMeta.provider === "string" ? appMeta.provider.toLowerCase() : "";
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const googleIdentity = identities.find(
    (i) => String(i?.provider ?? "").toLowerCase() === "google"
  );

  const hasGoogleProvider =
    primaryProvider === "google" ||
    providersList.includes("google") ||
    Boolean(googleIdentity);

  if (!hasGoogleProvider) {
    return {
      ok: false,
      email,
      suggestedName: "",
      googleOnlyAccount: false,
      reason: "Google OAuth identity was not verified on this session.",
    };
  }

  const googleEmailVerified = googleIdentity?.identity_data?.email_verified;
  if (googleEmailVerified === false || (!user.email_confirmed_at && googleEmailVerified !== true)) {
    return {
      ok: false,
      email,
      suggestedName: "",
      googleOnlyAccount: false,
      reason: "Your Google email address must be verified before signing in to SGI.",
    };
  }

  const rawSuggestedName =
    (typeof user.user_metadata?.full_name === "string" && user.user_metadata.full_name) ||
    (typeof user.user_metadata?.name === "string" && user.user_metadata.name) ||
    (typeof googleIdentity?.identity_data?.full_name === "string" &&
      String(googleIdentity.identity_data.full_name)) ||
    "";

  const googleOnlyAccount =
    identities.length > 0 &&
    identities.every((i) => String(i?.provider ?? "").toLowerCase() === "google") &&
    !providersList.includes("email");

  return {
    ok: true,
    email,
    suggestedName: cleanHeaderText(rawSuggestedName).slice(0, 120),
    googleOnlyAccount,
  };
}

function sanitizeResolvedProfile(profile: BrokerProfileRecord) {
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

function isStudentActivationCleared(profile: BrokerProfileRecord): boolean {
  if (profile.role !== "student") return true;
  if (profile.registration_status != null && profile.registration_status !== "APPROVED") {
    return false;
  }
  const state = profile.registration_activation_state;
  return state == null || state === "UNBANNED";
}

async function fetchLatestRegistrationSummary(
  adminClient: GoogleResolveAdminClient,
  filter: { profileId?: string; email?: string }
): Promise<{
  id?: string;
  rollNo?: string;
  name?: string;
  status?: string;
  rejectionReason?: string | null;
  attemptNumber?: number;
  createdAt?: string | null;
  authActivationState?: string | null;
} | null> {
  try {
    let query = adminClient
      .from("student_registration_applications")
      .select("id, roll_no, name, status, rejection_reason, attempt_number, created_at, auth_activation_state")
      .order("attempt_number", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1);

    if (filter.profileId) {
      query = query.eq("profile_id", filter.profileId);
    } else if (filter.email) {
      query = query.ilike("email", filter.email);
    } else {
      return null;
    }

    const { data, error } = await query.maybeSingle();
    if (error || !data || typeof data !== "object") return null;
    const row = data as Record<string, unknown>;
    return {
      id: typeof row.id === "string" ? row.id : undefined,
      rollNo: typeof row.roll_no === "string" ? row.roll_no : undefined,
      name: typeof row.name === "string" ? row.name : undefined,
      status: typeof row.status === "string" ? row.status : undefined,
      rejectionReason: typeof row.rejection_reason === "string" ? row.rejection_reason : null,
      attemptNumber: typeof row.attempt_number === "number" ? row.attempt_number : 1,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      authActivationState:
        typeof row.auth_activation_state === "string" ? row.auth_activation_state : null,
    };
  } catch {
    return null;
  }
}

export async function handleGoogleAuthResolve(
  req: Request,
  deps: {
    adminClient: GoogleResolveAdminClient;
    allowedOrigins?: string;
  }
): Promise<Response> {
  const originGuard = guardInteractiveOrigin(req, deps.allowedOrigins);
  if (originGuard) return originGuard;

  if (req.method !== "POST") {
    return jsonResponse(
      { outcome: "ERROR", error: "Method not allowed. Use POST." },
      405,
      req,
      deps.allowedOrigins
    );
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return jsonResponse(
      { outcome: "UNAUTHENTICATED", error: "Missing Bearer session token." },
      401,
      req,
      deps.allowedOrigins
    );
  }

  try {
    const authRes = await deps.adminClient.auth.getUser(token);
    const authUser = authRes?.data?.user;
    if (authRes?.error || !authUser?.id) {
      return jsonResponse(
        { outcome: "UNAUTHENTICATED", error: "Google OAuth session could not be verified." },
        401,
        req,
        deps.allowedOrigins
      );
    }

    const identity = isGoogleAuthenticatedUser(authUser);
    if (!identity.ok) {
      return jsonResponse(
        {
          outcome: "UNVERIFIED_EMAIL",
          error: identity.reason ?? "Verified Google email is required.",
        },
        403,
        req,
        deps.allowedOrigins
      );
    }

    // Look up matching SGI profile strictly via authoritative server broker RPC by verified email
    const rpcRes = await deps.adminClient.rpc("resolve_login_profile_for_broker", {
      p_identifier: identity.email,
    });
    if (rpcRes.error || !rpcRes.data || typeof rpcRes.data !== "object") {
      return jsonResponse(
        {
          outcome: "SERVICE_UNAVAILABLE",
          error: "Unable to verify institutional profile state. Please try again shortly.",
        },
        503,
        req,
        deps.allowedOrigins
      );
    }

    const rpcPayload = rpcRes.data as { match_count?: unknown; profile?: unknown };
    const matchCount =
      typeof rpcPayload.match_count === "number" && Number.isInteger(rpcPayload.match_count)
        ? rpcPayload.match_count
        : -1;

    if (matchCount < 0) {
      return jsonResponse(
        {
          outcome: "SERVICE_UNAVAILABLE",
          error: "Malformed institutional profile response.",
        },
        503,
        req,
        deps.allowedOrigins
      );
    }

    if (matchCount > 1) {
      return jsonResponse(
        {
          outcome: "DUPLICATE_IDENTITY",
          error:
            "Multiple institutional profiles match this email address. Contact your Administrator to resolve duplicates.",
        },
        409,
        req,
        deps.allowedOrigins
      );
    }

    let resolvedProfile: BrokerProfileRecord | null = null;
    if (matchCount === 1) {
      if (!isBrokerProfileRecord(rpcPayload.profile)) {
        return jsonResponse(
          {
            outcome: "SERVICE_UNAVAILABLE",
            error: "Malformed institutional profile structure.",
          },
          503,
          req,
          deps.allowedOrigins
        );
      }
      resolvedProfile = rpcPayload.profile;
    } else {
      // Secondary exact check by authenticated user ID in case email differs on an already-linked profile
      const byIdRes = await deps.adminClient
        .from("profiles")
        .select(
          "id, role, identifier, roll_no, reg_no, mentor_code, name, email, phone, department, year_label, section, batch_no, current_semester, assigned_mentor_id, assigned_mentor_code, account_status, avatar_url, profile_completed"
        )
        .eq("id", authUser.id)
        .maybeSingle();

      if (byIdRes?.data && isBrokerProfileRecord(byIdRes.data)) {
        const reg = await fetchLatestRegistrationSummary(deps.adminClient, {
          profileId: byIdRes.data.id,
        });
        resolvedProfile = {
          ...byIdRes.data,
          registration_status: reg?.status ?? null,
          registration_activation_state: reg?.authActivationState ?? null,
        };
      }
    }

    if (resolvedProfile) {
      // Admin accounts MUST NEVER sign in via Google OAuth
      if (resolvedProfile.role === "admin") {
        return jsonResponse(
          {
            outcome: "ADMIN_GOOGLE_BLOCKED",
            error:
              "Administrator accounts cannot sign in with Google. Please use the dedicated Admin Login portal.",
          },
          403,
          req,
          deps.allowedOrigins
        );
      }

      if (!ALLOWED_GOOGLE_PORTAL_ROLES.has(resolvedProfile.role)) {
        return jsonResponse(
          {
            outcome: "ACCOUNT_UNAVAILABLE",
            error: "Account role is not eligible for Google sign-in.",
          },
          403,
          req,
          deps.allowedOrigins
        );
      }

      const regSummary =
        resolvedProfile.role === "student"
          ? await fetchLatestRegistrationSummary(deps.adminClient, {
              profileId: resolvedProfile.id,
            })
          : null;

      if (resolvedProfile.id !== authUser.id) {
        if (
          resolvedProfile.account_status === "Pending" ||
          resolvedProfile.registration_status === "PENDING" ||
          regSummary?.status === "PENDING"
        ) {
          return jsonResponse(
            {
              outcome: "PENDING_REGISTRATION",
              error:
                "Your student registration application is pending Mentor/Admin verification.",
              registration: regSummary,
            },
            403,
            req,
            deps.allowedOrigins
          );
        }
        if (
          resolvedProfile.registration_status === "REJECTED" ||
          regSummary?.status === "REJECTED"
        ) {
          return jsonResponse(
            {
              outcome: "REJECTED_REGISTRATION",
              error: "Your student registration application was rejected.",
              registration: regSummary,
            },
            403,
            req,
            deps.allowedOrigins
          );
        }

        // Prevent duplicate profiles or mismatched-UID takeover
        if (
          identity.googleOnlyAccount &&
          typeof deps.adminClient.auth.admin?.deleteUser === "function"
        ) {
          await deps.adminClient.auth.admin.deleteUser(authUser.id).catch(() => undefined);
        }
        return jsonResponse(
          {
            outcome: "IDENTITY_LINK_MISMATCH",
            error:
              "An institutional account with this email already exists. Sign in with your institutional ID and password or ask an Administrator to link your account.",
          },
          409,
          req,
          deps.allowedOrigins
        );
      }

      if (
        resolvedProfile.registration_status === "REJECTED" ||
        regSummary?.status === "REJECTED"
      ) {
        return jsonResponse(
          {
            outcome: "REJECTED_REGISTRATION",
            error:
              "Your student registration application was rejected. Review the remarks and resubmit from Student Self-Registration.",
            registration: regSummary,
          },
          403,
          req,
          deps.allowedOrigins
        );
      }

      if (
        resolvedProfile.account_status === "Pending" ||
        resolvedProfile.registration_status === "PENDING" ||
        (resolvedProfile.role === "student" &&
          resolvedProfile.registration_status === "APPROVED" &&
          resolvedProfile.registration_activation_state !== "UNBANNED")
      ) {
        return jsonResponse(
          {
            outcome: "PENDING_REGISTRATION",
            error:
              "Your student registration application is pending Mentor/Admin verification and activation.",
            registration: regSummary,
          },
          403,
          req,
          deps.allowedOrigins
        );
      }

      if (resolvedProfile.account_status !== "Active" || !isStudentActivationCleared(resolvedProfile)) {
        return jsonResponse(
          {
            outcome: "ACCOUNT_UNAVAILABLE",
            error: `Account is currently ${resolvedProfile.account_status}. Sign-in blocked.`,
          },
          403,
          req,
          deps.allowedOrigins
        );
      }

      return jsonResponse(
        {
          outcome: "APPROVED",
          profile: sanitizeResolvedProfile(resolvedProfile),
        },
        200,
        req,
        deps.allowedOrigins
      );
    }

    // No profile row exists yet: check if an unlinked registration application exists for this email
    const appSummary = await fetchLatestRegistrationSummary(deps.adminClient, {
      email: identity.email,
    });
    if (appSummary?.status === "PENDING") {
      return jsonResponse(
        {
          outcome: "PENDING_REGISTRATION",
          error: "Your student registration application is pending Mentor/Admin verification.",
          registration: appSummary,
        },
        403,
        req,
        deps.allowedOrigins
      );
    }
    if (appSummary?.status === "REJECTED") {
      return jsonResponse(
        {
          outcome: "REJECTED_REGISTRATION",
          error: "Your student registration application was rejected.",
          registration: appSummary,
        },
        403,
        req,
        deps.allowedOrigins
      );
    }

    // Enforce institutional_governance.allowStudentSignup before allowing new user registration flow
    const { data: govSetting, error: govErr } = await deps.adminClient
      .from("system_settings")
      .select("setting_value")
      .eq("setting_key", "institutional_governance")
      .maybeSingle();

    if (govErr) {
      return jsonResponse(
        {
          outcome: "SERVICE_UNAVAILABLE",
          error: "Unable to verify institutional student signup policy.",
        },
        503,
        req,
        deps.allowedOrigins
      );
    }

    const allowSignup = Boolean(govSetting?.setting_value?.allowStudentSignup === true);
    if (!allowSignup) {
      if (
        identity.googleOnlyAccount &&
        typeof deps.adminClient.auth.admin?.deleteUser === "function"
      ) {
        await deps.adminClient.auth.admin.deleteUser(authUser.id).catch(() => undefined);
      }
      return jsonResponse(
        {
          outcome: "SIGNUP_DISABLED",
          error:
            "Student self-registration is currently disabled by institution governance. Contact your Mentor or Institutional Admin.",
        },
        403,
        req,
        deps.allowedOrigins
      );
    }

    return jsonResponse(
      {
        outcome: "NEEDS_REGISTRATION",
        email: identity.email,
        suggestedName: identity.suggestedName,
        message:
          "Google email verified. Complete your Student Self-Registration application for Mentor/Admin approval.",
      },
      200,
      req,
      deps.allowedOrigins
    );
  } catch (err) {
    return jsonResponse(
      {
        outcome: "SERVICE_UNAVAILABLE",
        error: err instanceof Error ? err.message : "Unable to resolve Google authentication.",
      },
      500,
      req,
      deps.allowedOrigins
    );
  }
}
