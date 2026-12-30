import * as React from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getAuthPersistencePreference,
  setAuthPersistencePreference,
} from "@/lib/authPersistence";
import { getSupabaseClient, isPreviewAuthEnabled } from "@/lib/supabase";
import {
  advancePushAuthTransitionEpoch,
  cleanupPushOnSignOut,
  clearCachedActivePushSubscription,
  getCachedActivePushSubscription,
  type PushManagerSubscriptionLike,
  type WebPushBrowserEnv,
} from "@/services/pushSubscriptionService";
import type { MockUserSession, UserRole } from "@/types/sgi";

export interface GoogleOAuthResolutionResult {
  outcome:
    | "APPROVED"
    | "NEEDS_REGISTRATION"
    | "PENDING_REGISTRATION"
    | "REJECTED_REGISTRATION"
    | "SIGNUP_DISABLED"
    | "ADMIN_GOOGLE_BLOCKED"
    | "DUPLICATE_IDENTITY"
    | "IDENTITY_LINK_MISMATCH"
    | "ACCOUNT_UNAVAILABLE"
    | "CANCELLED"
    | "ERROR";
  session?: MockUserSession;
  email?: string;
  suggestedName?: string;
  ownershipProofJwt?: string;
  message?: string;
  registration?: {
    id?: string;
    rollNo?: string;
    name?: string;
    status?: string;
    rejectionReason?: string | null;
    attemptNumber?: number;
    createdAt?: string | null;
  } | null;
}

interface MockAuthContextValue {
  session: MockUserSession | null;
  authLoading: boolean;
  previewAuthEnabled: boolean;
  signInWithCredentials: (
    identifier: string,
    password: string,
    requestedRole?: UserRole,
    turnstileToken?: string,
    options?: { keepSignedIn?: boolean }
  ) => Promise<MockUserSession>;
  signInWithGoogle?: (options?: { keepSignedIn?: boolean }) => Promise<void>;
  resolveGoogleOAuthCallback?: (callbackUrl?: string) => Promise<GoogleOAuthResolutionResult>;
  signInMock: (identifier: string, requestedRole?: UserRole) => MockUserSession;
  updateSessionProfile: (patch: Partial<MockUserSession>) => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<string>;
  signOutMock: () => void;
}

export const MockAuthContext = React.createContext<MockAuthContextValue | undefined>(undefined);

const SESSION_KEY = "sgi-2-mock-session";

function clearDevPreviewSessionStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

function writeDevPreviewSessionStorage(session: MockUserSession): void {
  if (!isPreviewAuthEnabled() || typeof window === "undefined") return;
  const serialized = JSON.stringify(session);
  const keepSignedIn = getAuthPersistencePreference();
  try {
    if (keepSignedIn) {
      window.localStorage.setItem(SESSION_KEY, serialized);
      window.sessionStorage.removeItem(SESSION_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_KEY, serialized);
      window.localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

function readDevPreviewSessionStorage(): MockUserSession | null {
  if (!isPreviewAuthEnabled() || typeof window === "undefined") return null;
  try {
    const raw =
      window.sessionStorage.getItem(SESSION_KEY) ??
      (getAuthPersistencePreference() ? window.localStorage.getItem(SESSION_KEY) : null);
    return raw ? (JSON.parse(raw) as MockUserSession) : null;
  } catch {
    return null;
  }
}

export function isTransientProfileLookupError(
  err: SupabaseProfileQueryError | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code ?? "").trim();
  const status = typeof err.status === "number" ? err.status : null;
  const msg = String(err.message ?? "").toLowerCase();
  if (
    code === "PGRST301" ||
    code === "42501" ||
    code === "PGRST116" ||
    status === 401 ||
    status === 403
  ) {
    return false;
  }
  return (
    (status !== null && (status === 0 || status >= 500)) ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("fetcherror") ||
    msg.includes("timeout") ||
    msg.includes("load failed")
  );
}

const DEFAULT_PROFILES: Record<UserRole, Omit<MockUserSession, "identifier">> = {
  student: {
    role: "student",
    name: "Aarav Karthik",
    department: "B.E. Computer Science & Engineering",
    batch: "2022–2026 · Batch 11TCS20",
    mentorName: "Dr. Meenakshi Sundaram",
    mentorCode: "MTR-CSE-014",
    authMode: "local_preview",
  },
  mentor: {
    role: "mentor",
    name: "Dr. Meenakshi Sundaram",
    department: "Department of Computer Science",
    batch: "Assigned Cohort: 11TCS20",
    authMode: "local_preview",
  },
  admin: {
    role: "admin",
    name: "Academic Operations Lead",
    department: "TH GROUPS · Institutional Governance",
    batch: "All Departments",
    email: "admin@thgroups.edu",
    authMode: "local_preview",
  },
};

function resolveAssignedRole(identifier: string, fallbackRole: UserRole = "student"): UserRole {
  const normalized = identifier.trim().toLowerCase();
  if (normalized.startsWith("mtr-") || normalized.includes("mentor")) return "mentor";
  if (normalized.startsWith("admin") || normalized.endsWith("@thgroups.edu")) return "admin";
  if (/^\d{2}[a-z]{2,}\d+$/i.test(normalized)) return "student";
  return fallbackRole;
}

const PROFILE_SELECT_COLUMNS =
  "id, role, identifier, name, email, department, batch_no, assigned_mentor_code, account_status, avatar_url";

interface SupabaseProfileQueryError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
  status?: number | null;
}

/**
 * Maps PostgreSQL/PostgREST errors during `public.profiles` retrieval into accurate,
 * non-misleading errors preserving error codes without leaking secrets.
 */
export function buildProfileLookupErrorMessage(
  err: SupabaseProfileQueryError | null | undefined,
  profileExists: boolean
): string {
  if (!err && !profileExists) {
    return "Account profile missing from database. Contact an Administrator.";
  }
  const code = String(err?.code ?? "").trim();
  const status = typeof err?.status === "number" ? err.status : null;
  const msg = String(err?.message ?? "").toLowerCase();

  // PostgREST `.single()` 0-row result genuinely indicates a missing profile row
  if (
    code === "PGRST116" &&
    (msg.includes("0 rows") || msg.includes("json object requested") || msg.includes("no rows"))
  ) {
    return "Account profile missing from database. Contact an Administrator.";
  }
  if (!code && msg === "row not found") {
    return "Account profile missing from database. Contact an Administrator.";
  }
  if (code === "42501" || msg.includes("permission denied")) {
    return "Database permission denied while reading your account profile (42501). Ensure authenticated profile privileges migration is applied and contact an Administrator.";
  }
  if (code === "42P17" || msg.includes("infinite recursion")) {
    return "Database row-level security recursion detected while loading profile (42P17). Contact an Administrator.";
  }
  if (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("could not find the table") ||
    msg.includes("does not exist")
  ) {
    return `Account profiles schema is unavailable (${code || "schema"}). Contact an Administrator.`;
  }
  if (code === "PGRST301" || status === 401 || status === 403 || msg.includes("jwt")) {
    return `Session token was rejected while loading your profile (${code || status || "AUTH"}). Please sign in again.`;
  }
  if (
    (status !== null && (status === 0 || status >= 500)) ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("timeout")
  ) {
    return `Network or server error while retrieving your account profile (${code || status || "NET"}). Please retry.`;
  }

  const ref = code || (status !== null ? String(status) : "DB_ERROR");
  return `Unable to retrieve account profile (${ref}). Contact an Administrator.`;
}

export function isOAuthSessionJwt(accessToken: string | null | undefined): boolean {
  if (!accessToken || typeof accessToken !== "string") return false;
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const jsonText =
      typeof atob === "function"
        ? atob(`${normalized}${pad}`)
        : Buffer.from(`${normalized}${pad}`, "base64").toString("utf8");
    const payload = JSON.parse(jsonText) as { amr?: Array<{ method?: string }> };
    return Array.isArray(payload?.amr) && payload.amr.some((item) => item?.method === "oauth");
  } catch {
    return false;
  }
}

export async function initiateGoogleOAuthSignIn(params: {
  client: SupabaseClient | null;
  origin?: string;
}): Promise<void> {
  if (!params.client) {
    throw new Error(
      "Google sign-in requires a live Supabase Auth configuration."
    );
  }
  const resolvedOrigin =
    params.origin ||
    (typeof window !== "undefined" ? window.location.origin : "");
  if (!resolvedOrigin) {
    throw new Error("Unable to determine callback origin for Google sign-in.");
  }

  const { error } = await params.client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${resolvedOrigin.replace(/\/+$/, "")}/auth/callback`,
      queryParams: {
        prompt: "select_account",
      },
    },
  });
  if (error) {
    throw new Error(error.message || "Unable to start Google sign-in.");
  }
}

export async function resolveGoogleOAuthSession(params: {
  client: SupabaseClient;
  callbackUrl?: string;
  onAuthenticatedAccessToken?: (token: string) => void;
}): Promise<GoogleOAuthResolutionResult> {
  const { client } = params;
  const rawUrl =
    params.callbackUrl ?? (typeof window !== "undefined" ? window.location.href : "");

  let searchParams = new URLSearchParams();
  let hashParams = new URLSearchParams();
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl, "https://sgi.local");
      searchParams = parsed.searchParams;
      hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ""));
    } catch {
      // Ignore malformed URL details
    }
  }

  const oauthError = hashParams.get("error") || searchParams.get("error") || "";
  const oauthErrorCode = hashParams.get("error_code") || searchParams.get("error_code") || "";
  const oauthErrorDesc =
    hashParams.get("error_description") || searchParams.get("error_description") || "";

  if (oauthError || oauthErrorCode) {
    const descLower = `${oauthError} ${oauthErrorCode} ${oauthErrorDesc}`.toLowerCase();
    if (oauthErrorCode === "user_banned" || descLower.includes("banned")) {
      return {
        outcome: "PENDING_REGISTRATION",
        message:
          "Your institutional account is pending Mentor/Admin approval and activation (or currently inactive). Check your registration status below or try again once approved.",
      };
    }
    if (descLower.includes("access_denied") || descLower.includes("cancel")) {
      return {
        outcome: "CANCELLED",
        message: "Google sign-in was cancelled. You can try again or sign in with your institutional ID.",
      };
    }
    return {
      outcome: "ERROR",
      message: oauthErrorDesc || "Google authentication failed. Please try again.",
    };
  }

  let sessionRes = await client.auth.getSession();
  const authCode = searchParams.get("code");
  if (!sessionRes.data?.session && authCode && typeof client.auth.exchangeCodeForSession === "function") {
    const exRes = await client.auth.exchangeCodeForSession(authCode);
    if (exRes.error) {
      return {
        outcome: "ERROR",
        message: exRes.error.message || "Google sign-in session exchange failed. Please retry.",
      };
    }
    sessionRes = await client.auth.getSession();
  }

  const activeSession = sessionRes.data?.session;
  const accessToken = activeSession?.access_token ?? "";
  if (!accessToken || !activeSession?.user?.id) {
    return {
      outcome: "ERROR",
      message: "No active Google authentication session found. Please try signing in again.",
    };
  }

  const { data: resolvedRaw, error: invokeErr } = await client.functions.invoke(
    "google-auth-resolve",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  let resolved = (resolvedRaw ?? null) as (Record<string, unknown> & Partial<GoogleOAuthResolutionResult>) | null;
  if (invokeErr) {
    const errCtx = (invokeErr as { context?: { json?: () => Promise<unknown> } }).context;
    if (errCtx && typeof errCtx.json === "function") {
      try {
        resolved = (await errCtx.json()) as Record<string, unknown> & Partial<GoogleOAuthResolutionResult>;
      } catch {
        // Ignore parse failure
      }
    }
    if (!resolved) {
      // Fail-closed RLS resolution fallback when `google-auth-resolve` Edge Function is unreachable or not yet deployed.
      // Still enforces verified email, Admin Google block, student registration gates, and allowStudentSignup governance.
      const userObj = activeSession.user as {
        id: string;
        email?: string;
        email_confirmed_at?: string | null;
        user_metadata?: Record<string, unknown>;
        identities?: Array<{ provider?: string; identity_data?: Record<string, unknown> }>;
      };
      const verifiedEmail = (userObj.email ?? "").trim().toLowerCase();
      const googleIdentity = Array.isArray(userObj.identities)
        ? userObj.identities.find((i) => String(i?.provider ?? "").toLowerCase() === "google")
        : undefined;
      const emailNotVerified =
        !verifiedEmail ||
        googleIdentity?.identity_data?.email_verified === false ||
        (!userObj.email_confirmed_at && googleIdentity?.identity_data?.email_verified !== true);

      if (emailNotVerified) {
        await client.auth.signOut({ scope: "local" }).catch(() => undefined);
        return {
          outcome: "ERROR",
          message: "Your Google email address must be verified before signing in to SGI.",
        };
      }

      const { data: rlsProfile, error: rlsProfErr } = await client
        .from("profiles")
        .select(PROFILE_SELECT_COLUMNS)
        .eq("id", userObj.id)
        .maybeSingle();

      if (rlsProfErr) {
        await client.auth.signOut({ scope: "local" }).catch(() => undefined);
        return {
          outcome: "ERROR",
          message:
            invokeErr instanceof Error
              ? `${invokeErr.message} (${buildProfileLookupErrorMessage(rlsProfErr, false)})`
              : buildProfileLookupErrorMessage(rlsProfErr, false),
        };
      }

      if (rlsProfile) {
        if (rlsProfile.role === "admin") {
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          return {
            outcome: "ADMIN_GOOGLE_BLOCKED",
            message:
              "Administrator accounts cannot sign in with Google. Please use the dedicated Admin Login portal.",
          };
        }

        if (rlsProfile.role === "student") {
          const { data: regRow } = await client
            .from("student_registration_applications")
            .select("id, roll_no, status, rejection_reason, attempt_number, created_at, auth_activation_state")
            .eq("profile_id", rlsProfile.id)
            .order("attempt_number", { ascending: false })
            .limit(1)
            .maybeSingle();

          const reg = regRow
            ? {
                id: typeof regRow.id === "string" ? regRow.id : undefined,
                rollNo: typeof regRow.roll_no === "string" ? regRow.roll_no : undefined,
                status: typeof regRow.status === "string" ? regRow.status : undefined,
                rejectionReason:
                  typeof regRow.rejection_reason === "string" ? regRow.rejection_reason : null,
                attemptNumber:
                  typeof regRow.attempt_number === "number" ? regRow.attempt_number : 1,
                createdAt: typeof regRow.created_at === "string" ? regRow.created_at : null,
              }
            : null;

          if (regRow?.status === "REJECTED") {
            await client.auth.signOut({ scope: "local" }).catch(() => undefined);
            return {
              outcome: "REJECTED_REGISTRATION",
              message: "Your student registration application was rejected.",
              registration: reg,
            };
          }

          if (
            rlsProfile.account_status === "Pending" ||
            regRow?.status === "PENDING" ||
            (regRow?.status === "APPROVED" && regRow?.auth_activation_state !== "UNBANNED")
          ) {
            await client.auth.signOut({ scope: "local" }).catch(() => undefined);
            return {
              outcome: "PENDING_REGISTRATION",
              message:
                "Your student registration application is pending Mentor/Admin verification and activation.",
              registration: reg,
            };
          }
        }

        if (
          rlsProfile.account_status !== "Active" ||
          (rlsProfile.role !== "student" && rlsProfile.role !== "mentor")
        ) {
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          return {
            outcome: "ACCOUNT_UNAVAILABLE",
            message: `Account is currently ${rlsProfile.account_status}. Sign-in blocked.`,
          };
        }

        params.onAuthenticatedAccessToken?.(accessToken);
        return {
          outcome: "APPROVED",
          session: mapProfileRowToSession(rlsProfile as Record<string, any>, activeSession.user.email),
        };
      }

      // No profile exists yet: enforce institutional_governance.allowStudentSignup via authenticated read RLS
      const { data: govData, error: govErr } = await client
        .from("system_settings")
        .select("setting_value")
        .eq("setting_key", "institutional_governance")
        .maybeSingle();

      const allowSignup = Boolean(
        !govErr &&
          (govData as { setting_value?: { allowStudentSignup?: boolean } } | null)?.setting_value
            ?.allowStudentSignup === true
      );

      if (!allowSignup) {
        await client.auth.signOut({ scope: "local" }).catch(() => undefined);
        return {
          outcome: "SIGNUP_DISABLED",
          message:
            "Student self-registration is currently disabled by institution governance. Contact your Mentor or Institutional Admin.",
        };
      }

      const rawName =
        (typeof userObj.user_metadata?.full_name === "string" && userObj.user_metadata.full_name) ||
        (typeof userObj.user_metadata?.name === "string" && userObj.user_metadata.name) ||
        "";

      return {
        outcome: "NEEDS_REGISTRATION",
        email: verifiedEmail,
        suggestedName: rawName.trim().slice(0, 120),
        ownershipProofJwt: accessToken,
        message:
          "Google email verified. Complete your Student Self-Registration application for Mentor/Admin approval.",
      };
    }
  }

  const outcome = resolved?.outcome;
  if (outcome === "NEEDS_REGISTRATION") {
    return {
      outcome: "NEEDS_REGISTRATION",
      email: typeof resolved?.email === "string" ? resolved.email : activeSession.user.email ?? "",
      suggestedName: typeof resolved?.suggestedName === "string" ? resolved.suggestedName : "",
      ownershipProofJwt: accessToken,
      message:
        typeof resolved?.message === "string"
          ? resolved.message
          : "Complete your Student Self-Registration application.",
    };
  }

  if (outcome !== "APPROVED") {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    const allowedFailOutcomes = new Set([
      "PENDING_REGISTRATION",
      "REJECTED_REGISTRATION",
      "SIGNUP_DISABLED",
      "ADMIN_GOOGLE_BLOCKED",
      "DUPLICATE_IDENTITY",
      "IDENTITY_LINK_MISMATCH",
      "ACCOUNT_UNAVAILABLE",
    ]);
    return {
      outcome:
        typeof outcome === "string" && allowedFailOutcomes.has(outcome)
          ? (outcome as GoogleOAuthResolutionResult["outcome"])
          : "ERROR",
      message:
        typeof resolved?.error === "string"
          ? resolved.error
          : typeof resolved?.message === "string"
            ? resolved.message
            : "Google sign-in could not be authorized for SGI.",
      registration: (resolved?.registration as GoogleOAuthResolutionResult["registration"]) ?? null,
    };
  }

  // Re-verify live RLS profile strictly on client before creating SGI session (never trust Admin role here)
  const { data: profile, error: profErr } = await client
    .from("profiles")
    .select(PROFILE_SELECT_COLUMNS)
    .eq("id", activeSession.user.id)
    .maybeSingle();

  if (
    profErr ||
    !profile ||
    profile.account_status !== "Active" ||
    (profile.role !== "student" && profile.role !== "mentor")
  ) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    return {
      outcome: profile?.role === "admin" ? "ADMIN_GOOGLE_BLOCKED" : "ACCOUNT_UNAVAILABLE",
      message:
        profile?.role === "admin"
          ? "Administrator accounts cannot sign in with Google. Use the dedicated Admin Login portal."
          : buildProfileLookupErrorMessage(profErr, Boolean(profile)),
    };
  }

  params.onAuthenticatedAccessToken?.(accessToken);
  return {
    outcome: "APPROVED",
    session: mapProfileRowToSession(profile as Record<string, any>, activeSession.user.email),
  };
}

export function createAuthFlowController() {
  let loginInFlight = false;
  return {
    isLoginInFlight: () => loginInFlight,
    runLogin: async <T,>(fn: () => Promise<T>): Promise<T> => {
      loginInFlight = true;
      try {
        return await fn();
      } finally {
        loginInFlight = false;
      }
    },
    shouldProcessAuthEvent: (event: string, hasUser: boolean): "sync" | "clear" | "ignore" => {
      if (loginInFlight) return "ignore";
      if (hasUser) return "sync";
      if (event === "SIGNED_OUT") return "clear";
      return "ignore";
    },
  };
}

function mapProfileRowToSession(
  profile: Record<string, any>,
  fallbackEmail?: string
): MockUserSession {
  return {
    role: profile.role as UserRole,
    identifier: profile.identifier,
    name: profile.name,
    department: profile.department,
    batch: profile.batch_no,
    mentorCode: profile.assigned_mentor_code ?? undefined,
    authMode: "supabase",
    userId: profile.id,
    accountStatus: profile.account_status as MockUserSession["accountStatus"],
    email: profile.email ?? fallbackEmail,
    lastLoginAt: new Date().toISOString(),
    avatarUrl: profile.avatar_url ?? null,
  };
}

/**
 * Performs strict production authentication via the SGI `auth-login` broker:
 *  1. Validates a printable-ASCII identifier/email (`^[!-~]{1,254}$`, no `%`)
 *  2. Invokes the `auth-login` Edge Function with identifier, password, requestedRole, and optional Turnstile token
 *  3. Hydrates the client session cleanly via `supabase.auth.setSession({ access_token, refresh_token })`
 *  4. Verifies caller's authoritative `public.profiles` row via RLS (`account_status === 'Active'` and matching role)
 * Uses `{ scope: "local" }` on any revocation/sign-out and never falls back to `signInMock()`.
 */
export function createRaceSafeSignOutRunner(deps: {
  getClient: () => SupabaseClient | null;
  getCapturedAccessToken: () => string | null;
  clearCapturedAccessToken: () => void;
  getCapturedSubscription?: () => PushManagerSubscriptionLike | null | undefined;
  clearCapturedSubscription?: () => void;
  advanceAuthEpoch?: () => number;
  clearReactSession: () => void;
  clearStorage?: () => void;
  cleanupPush?: typeof cleanupPushOnSignOut;
  supabaseUrl?: string;
  publishableKey?: string;
  fetchImpl?: typeof fetch;
  browserEnv?: WebPushBrowserEnv;
  timeoutMs?: number;
}) {
  return async (): Promise<{ deactivatedRemotely: boolean; unsubscribedLocally: boolean }> => {
    const client = deps.getClient();
    const capturedAccessToken = deps.getCapturedAccessToken();
    const capturedSubscription = deps.getCapturedSubscription?.();
    const logoutAuthEpoch = deps.advanceAuthEpoch?.();
    deps.clearCapturedAccessToken();
    deps.clearCapturedSubscription?.();
    deps.clearReactSession();
    deps.clearStorage?.();

    // Perform local Supabase sign-out immediately without awaiting network push deactivation
    // so an async logout cleanup can never cancel a subsequent login on the shared client.
    const localSignOutPromise = client
      ? client.auth.signOut({ scope: "local" }).catch(() => undefined)
      : Promise.resolve();

    const runCleanup = deps.cleanupPush ?? cleanupPushOnSignOut;
    const pushCleanupPromise = runCleanup({
      capturedAccessToken,
      capturedSubscription,
      logoutAuthEpoch,
      supabaseUrl: deps.supabaseUrl,
      publishableKey: deps.publishableKey,
      fetchImpl: deps.fetchImpl,
      browserEnv: deps.browserEnv,
      timeoutMs: deps.timeoutMs,
    });

    const [, cleanupRes] = await Promise.all([localSignOutPromise, pushCleanupPromise]);
    return cleanupRes;
  };
}

export class AuthBrokerError extends Error {
  status: number | null;
  code: string | null;
  challengeRequired: boolean;
  retryAfterSeconds?: number;

  constructor(
    message: string,
    details?: {
      status?: number | null;
      code?: string | null;
      challengeRequired?: boolean;
      retryAfterSeconds?: number;
    }
  ) {
    super(message);
    this.name = "AuthBrokerError";
    this.status = details?.status ?? null;
    this.code = details?.code ?? null;
    this.challengeRequired = Boolean(details?.challengeRequired);
    this.retryAfterSeconds = details?.retryAfterSeconds;
  }
}

const ASCII_IDENTIFIER_INPUT_RE = /^[!-~]{1,254}$/;

async function extractBrokerInvokeError(error: unknown): Promise<{
  status: number | null;
  code: string | null;
  message: string;
  challengeRequired: boolean;
  retryAfterSeconds?: number;
}> {
  const errObj = (error ?? {}) as {
    message?: string;
    context?: { status?: number; json?: () => Promise<unknown> };
  };
  const status: number | null =
    typeof errObj.context?.status === "number" ? errObj.context.status : null;
  let code: string | null = null;
  let message = errObj.message ?? "Unable to reach authentication service.";
  let challengeRequired = false;
  let retryAfterSeconds: number | undefined;

  if (errObj.context && typeof errObj.context.json === "function") {
    try {
      const body = (await errObj.context.json()) as {
        error?: string;
        code?: string;
        challengeRequired?: boolean;
        retryAfterSeconds?: number;
      };
      if (typeof body?.code === "string") code = body.code;
      if (typeof body?.error === "string" && body.error.trim()) message = body.error.trim();
      if (
        body?.challengeRequired === true ||
        code === "CHALLENGE_REQUIRED" ||
        code === "CHALLENGE_FAILED"
      ) {
        challengeRequired = true;
      }
      if (typeof body?.retryAfterSeconds === "number" && body.retryAfterSeconds > 0) {
        retryAfterSeconds = body.retryAfterSeconds;
      }
    } catch {
      // Ignore non-JSON error body
    }
  }

  return { status, code, message, challengeRequired, retryAfterSeconds };
}

export async function authenticateWithSupabaseCredentials(params: {
  client: SupabaseClient;
  identifier: string;
  password: string;
  requestedRole: UserRole;
  turnstileToken?: string;
  onAuthenticatedAccessToken?: (token: string) => void;
}): Promise<MockUserSession> {
  const { client, identifier, password, requestedRole, turnstileToken } = params;
  const cleanedId = identifier.normalize("NFC").trim();
  if (!cleanedId || !password.trim()) {
    throw new Error("Both identifier and password are required.");
  }

  if (!ASCII_IDENTIFIER_INPUT_RE.test(cleanedId) || cleanedId.includes("%")) {
    throw new Error("Enter a valid institutional identifier or email address without spaces.");
  }

  type BrokerLoginResponse = {
    session?: {
      access_token?: string;
      refresh_token?: string;
    } | null;
    profile?: Record<string, any> | null;
  };
  let brokerData: BrokerLoginResponse | null = null;
  let brokerErr: unknown = null;

  try {
    const res = await client.functions.invoke("auth-login", {
      body: {
        identifier: cleanedId,
        password,
        requestedRole,
        ...(turnstileToken ? { turnstileToken } : {}),
      },
    });
    brokerData = (res.data as BrokerLoginResponse | null) ?? null;
    brokerErr = res.error ?? null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unable to reach authentication service.";
    throw new Error(
      msg.toLowerCase().includes("fetch")
        ? "Unable to reach authentication service. Check network or try again shortly."
        : msg
    );
  }

  if (brokerErr) {
    const parsed = await extractBrokerInvokeError(brokerErr);
    if (parsed.status === 429 || parsed.code === "RATE_LIMITED") {
      throw new AuthBrokerError(
        parsed.retryAfterSeconds
          ? `Too many sign-in attempts. Please wait ${parsed.retryAfterSeconds}s and try again.`
          : parsed.message,
        { status: parsed.status, code: parsed.code, retryAfterSeconds: parsed.retryAfterSeconds }
      );
    }
    if (
      parsed.status === 403 ||
      parsed.challengeRequired ||
      parsed.code === "CHALLENGE_REQUIRED" ||
      parsed.code === "CHALLENGE_FAILED"
    ) {
      throw new AuthBrokerError(parsed.message, {
        status: parsed.status,
        code: parsed.code,
        challengeRequired: parsed.challengeRequired,
      });
    }
    if (parsed.status === 401 || parsed.code === "INVALID_CREDENTIALS") {
      throw new AuthBrokerError(parsed.message || "Invalid credentials or account unavailable.", {
        status: parsed.status,
        code: parsed.code,
      });
    }
    if (parsed.status === 400 && parsed.message) {
      throw new AuthBrokerError(parsed.message, { status: parsed.status, code: parsed.code });
    }
    throw new AuthBrokerError(
      parsed.status !== null && parsed.status >= 500
        ? "Authentication service is temporarily unavailable. Please try again shortly."
        : parsed.message || "Unable to complete authentication.",
      { status: parsed.status, code: parsed.code }
    );
  }

  const accessToken = brokerData?.session?.access_token ?? "";
  const refreshToken = brokerData?.session?.refresh_token ?? "";
  if (!accessToken || !refreshToken) {
    throw new Error("Authentication broker did not return a valid session.");
  }

  let sessionUser: { id: string; email?: string } | null = null;
  try {
    const setRes = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (setRes.error) {
      await client.auth.signOut({ scope: "local" }).catch(() => undefined);
      throw new Error(setRes.error.message || "Failed to initialize authenticated session.");
    }
    sessionUser =
      (setRes.data?.user as { id: string; email?: string } | null) ??
      (setRes.data?.session?.user as { id: string; email?: string } | null) ??
      null;
  } catch (err) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw err instanceof Error ? err : new Error("Failed to initialize authenticated session.");
  }

  if (!sessionUser?.id) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new Error("Authentication succeeded, but user identity could not be verified.");
  }

  let profile: Record<string, any> | null = null;
  let profErr: SupabaseProfileQueryError | null = null;
  let queryStatus: number | null = null;
  try {
    const res = await client
      .from("profiles")
      .select(PROFILE_SELECT_COLUMNS)
      .eq("id", sessionUser.id)
      .maybeSingle();
    profile = (res.data as Record<string, any> | null) ?? null;
    profErr = (res.error as SupabaseProfileQueryError | null) ?? null;
    queryStatus = typeof (res as { status?: unknown }).status === "number"
      ? (res as { status: number }).status
      : null;
  } catch (err) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new Error(
      buildProfileLookupErrorMessage(
        { message: err instanceof Error ? err.message : "Network error" },
        false
      )
    );
  }

  if (profErr || !profile) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new Error(
      buildProfileLookupErrorMessage(
        profErr ? { ...profErr, status: profErr.status ?? queryStatus } : null,
        Boolean(profile)
      )
    );
  }

  if (profile.account_status !== "Active") {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new Error(`Account is currently ${profile.account_status}. Sign-in blocked.`);
  }

  if (profile.role !== requestedRole) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new Error(
      `Role mismatch: this account is registered as "${profile.role}". Sign in through the ${profile.role} portal.`
    );
  }

  params.onAuthenticatedAccessToken?.(accessToken);
  return mapProfileRowToSession(profile, sessionUser.email);
}

export function MockAuthProvider({ children }: { children: React.ReactNode }) {
  const previewAuthEnabled = isPreviewAuthEnabled();
  const hasSupabaseClient = Boolean(getSupabaseClient());

  const [session, setSession] = React.useState<MockUserSession | null>(() => {
    // Production builds NEVER bootstrap sessions or roles from browser storage
    if (!previewAuthEnabled || typeof window === "undefined") {
      clearDevPreviewSessionStorage();
      return null;
    }
    return readDevPreviewSessionStorage();
  });

  const [authLoading, setAuthLoading] = React.useState<boolean>(() => hasSupabaseClient);
  // Prevents onAuthStateChange('SIGNED_IN') from racing with explicit credential verification
  const authFlowRef = React.useRef(createAuthFlowController());
  const activeAccessTokenRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const portal = session?.role ?? "student";
    document.documentElement.setAttribute("data-portal", portal);
  }, [session?.role]);

  // Hydrate authenticated Supabase session & authoritative database role when configured
  React.useEffect(() => {
    const client = getSupabaseClient();
    if (!client) {
      setAuthLoading(false);
      return;
    }

    let mounted = true;

    const syncSupabaseUser = async (userId: string, email?: string) => {
      try {
        if (typeof window !== "undefined" && window.location.pathname === "/auth/callback") {
          return;
        }
        let { data: profile, error } = await client
          .from("profiles")
          .select(PROFILE_SELECT_COLUMNS)
          .eq("id", userId)
          .maybeSingle();

        if (
          mounted &&
          error &&
          isTransientProfileLookupError(error as SupabaseProfileQueryError)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (!mounted || authFlowRef.current.isLoginInFlight()) return;
          const retryRes = await client
            .from("profiles")
            .select(PROFILE_SELECT_COLUMNS)
            .eq("id", userId)
            .maybeSingle();
          profile = retryRes.data;
          error = retryRes.error;
        }

        if (!mounted || authFlowRef.current.isLoginInFlight()) return;
        if (error) {
          if (isTransientProfileLookupError(error as SupabaseProfileQueryError)) {
            // Preserve persisted refresh token on transient network/5xx blips during app reopen
            return;
          }
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          if (mounted) setSession(null);
          return;
        }
        if (!profile) {
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          if (mounted) setSession(null);
          return;
        }
        if (profile.role === "admin" && isOAuthSessionJwt(activeAccessTokenRef.current)) {
          activeAccessTokenRef.current = null;
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          if (mounted) setSession(null);
          return;
        }
        if (profile.account_status !== "Active") {
          activeAccessTokenRef.current = null;
          await client.auth.signOut({ scope: "local" }).catch(() => undefined);
          if (mounted) setSession(null);
          return;
        }

        setSession(mapProfileRowToSession(profile as Record<string, any>, email));
      } catch (err) {
        if (!mounted || authFlowRef.current.isLoginInFlight()) return;
        const transient =
          err instanceof Error &&
          isTransientProfileLookupError({ message: err.message, status: 0 });
        if (transient) {
          return;
        }
        activeAccessTokenRef.current = null;
        await client.auth.signOut({ scope: "local" }).catch(() => undefined);
        if (mounted) setSession(null);
      }
    };

    void client.auth
      .getSession()
      .then(async ({ data }) => {
        if (data.session?.user && !authFlowRef.current.isLoginInFlight()) {
          activeAccessTokenRef.current = data.session.access_token ?? null;
          await syncSupabaseUser(data.session.user.id, data.session.user.email);
        }
      })
      .finally(() => {
        if (mounted) setAuthLoading(false);
      });

    const { data: listener } = client.auth.onAuthStateChange((_event, nextAuth) => {
      const action = authFlowRef.current.shouldProcessAuthEvent(
        _event,
        Boolean(nextAuth?.user)
      );
      if (action === "sync" && nextAuth?.user) {
        activeAccessTokenRef.current = nextAuth.access_token ?? activeAccessTokenRef.current;
        void syncSupabaseUser(nextAuth.user.id, nextAuth.user.email);
      } else if (action === "clear") {
        activeAccessTokenRef.current = null;
        setSession(null);
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  const signInMock = React.useCallback(
    (identifier: string, requestedRole: UserRole = "student") => {
      if (!isPreviewAuthEnabled()) {
        throw new Error("Local preview authentication is disabled in production builds.");
      }
      const assignedRole = resolveAssignedRole(identifier, requestedRole);
      const profile = DEFAULT_PROFILES[assignedRole];
      const next: MockUserSession = {
        ...profile,
        identifier: identifier.trim(),
        email: identifier.includes("@") ? identifier.trim() : profile.email,
        lastLoginAt: new Date().toISOString(),
        authMode: "local_preview",
      };
      setSession(next);
      writeDevPreviewSessionStorage(next);
      return next;
    },
    []
  );

  const signInWithCredentials = React.useCallback(
    async (
      identifier: string,
      password: string,
      requestedRole: UserRole = "student",
      turnstileToken?: string,
      options?: { keepSignedIn?: boolean }
    ): Promise<MockUserSession> => {
      if (typeof options?.keepSignedIn === "boolean") {
        setAuthPersistencePreference(options.keepSignedIn);
      }
      const cleanedId = identifier.trim();
      const client = getSupabaseClient();
      if (client) {
        // Strict Supabase Auth: NEVER fall back to signInMock on network, RLS, or credential errors.
        // Hold loginInFlight so onAuthStateChange('SIGNED_IN') cannot race with profile verification.
        return authFlowRef.current.runLogin(async () => {
          try {
            const authenticated = await authenticateWithSupabaseCredentials({
              client,
              identifier: cleanedId,
              password,
              requestedRole,
              turnstileToken,
              onAuthenticatedAccessToken: (tok) => {
                advancePushAuthTransitionEpoch();
                clearCachedActivePushSubscription();
                activeAccessTokenRef.current = tok;
              },
            });
            setSession(authenticated);
            writeDevPreviewSessionStorage(authenticated);
            return authenticated;
          } catch (err) {
            setSession(null);
            throw err;
          }
        });
      }

      if (!isPreviewAuthEnabled()) {
        throw new Error("Supabase authentication is not configured for this production build.");
      }

      return signInMock(cleanedId, requestedRole);
    },
    [signInMock]
  );

  const signInWithGoogle = React.useCallback(
    async (options?: { keepSignedIn?: boolean }): Promise<void> => {
      if (typeof options?.keepSignedIn === "boolean") {
        setAuthPersistencePreference(options.keepSignedIn);
      }
      const client = getSupabaseClient();
      await initiateGoogleOAuthSignIn({ client });
    },
    []
  );

  const resolveGoogleOAuthCallback = React.useCallback(
    async (callbackUrl?: string): Promise<GoogleOAuthResolutionResult> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          outcome: "ERROR",
          message: "Supabase authentication is not configured for Google sign-in.",
        };
      }
      return authFlowRef.current.runLogin(async () => {
        const result = await resolveGoogleOAuthSession({
          client,
          callbackUrl,
          onAuthenticatedAccessToken: (tok) => {
            advancePushAuthTransitionEpoch();
            clearCachedActivePushSubscription();
            activeAccessTokenRef.current = tok;
          },
        });
        if (result.outcome === "APPROVED" && result.session) {
          setSession(result.session);
          writeDevPreviewSessionStorage(result.session);
        } else {
          setSession(null);
          if (result.outcome !== "NEEDS_REGISTRATION") {
            activeAccessTokenRef.current = null;
          }
        }
        return result;
      });
    },
    []
  );

  const updateSessionProfile = React.useCallback((patch: Partial<MockUserSession>) => {
    setSession((prev) => {
      if (!prev) return prev;
      // Privilege safeguard: role, authMode, and userId cannot be escalated via profile edits
      const { role: _ignoredRole, authMode: _ignoredMode, userId: _ignoredId, ...safePatch } =
        patch;
      const updated: MockUserSession = { ...prev, ...safePatch };
      writeDevPreviewSessionStorage(updated);
      return updated;
    });
  }, []);

  const changePassword = React.useCallback(
    async (_currentPassword: string, newPassword: string): Promise<string> => {
      if (newPassword.length < 8) {
        throw new Error("New password must be at least 8 characters long.");
      }
      const client = getSupabaseClient();
      if (client && session?.authMode === "supabase") {
        const { error } = await client.auth.updateUser({ password: newPassword });
        if (error) {
          throw new Error(error.message);
        }
        return "Password updated via Supabase Auth.";
      }
      if (!isPreviewAuthEnabled()) {
        throw new Error("Authenticated Supabase session required to update password.");
      }
      return "Password validation verified (local preview mode — configure live Supabase Auth schema for server password persistence).";
    },
    [session?.authMode]
  );

  const signOutMock = React.useCallback(() => {
    const runSignOut = createRaceSafeSignOutRunner({
      getClient: getSupabaseClient,
      getCapturedAccessToken: () => activeAccessTokenRef.current,
      clearCapturedAccessToken: () => {
        activeAccessTokenRef.current = null;
      },
      getCapturedSubscription: () => getCachedActivePushSubscription() ?? undefined,
      clearCapturedSubscription: clearCachedActivePushSubscription,
      advanceAuthEpoch: advancePushAuthTransitionEpoch,
      clearReactSession: () => setSession(null),
      clearStorage: () => {
        clearDevPreviewSessionStorage();
      },
    });
    void runSignOut();
  }, []);

  return (
    <MockAuthContext.Provider
      value={{
        session,
        authLoading,
        previewAuthEnabled,
        signInWithCredentials,
        signInWithGoogle,
        resolveGoogleOAuthCallback,
        signInMock,
        updateSessionProfile,
        changePassword,
        signOutMock,
      }}
    >
      {children}
    </MockAuthContext.Provider>
  );
}

export function useMockAuth() {
  const ctx = React.useContext(MockAuthContext);
  if (!ctx) throw new Error("useMockAuth must be used inside MockAuthProvider");
  return ctx;
}

export function useOptionalMockAuth(): MockAuthContextValue | null {
  return React.useContext(MockAuthContext) ?? null;
}
