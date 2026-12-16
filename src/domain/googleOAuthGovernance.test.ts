import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { handleGoogleAuthResolve } from "../../supabase/functions/google-auth-resolve/handler";
import { handleStudentRegister } from "../../supabase/functions/student-register/handler";
import {
  initiateGoogleOAuthSignIn,
  isOAuthSessionJwt,
  resolveGoogleOAuthSession,
} from "@/context/MockAuthContext";

const ROOT = path.resolve(__dirname, "../..");
const ORIGIN = "https://tgsgi.vercel.app";

function makeFakeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
}

function makeGoogleAdminMock(config: {
  authUser?: {
    id: string;
    email?: string | null;
    email_confirmed_at?: string | null;
    app_metadata?: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
    identities?: Array<{ provider?: string; identity_data?: Record<string, unknown> }>;
  } | null;
  brokerRpc?: { match_count: number; profile?: Record<string, unknown> | null };
  profileRow?: Record<string, unknown> | null;
  latestRegRow?: Record<string, unknown> | null;
  allowStudentSignup?: boolean;
}) {
  const deletedUsers: string[] = [];
  const rpcCalls: Array<{ fn: string; params?: Record<string, unknown> }> = [];
  const adminClient = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: config.authUser ?? null },
        error: config.authUser ? null : { message: "Invalid JWT" },
      })),
      admin: {
        deleteUser: vi.fn(async (id: string) => {
          deletedUsers.push(id);
          return { error: null };
        }),
      },
    },
    rpc: vi.fn(async (fn: string, params?: Record<string, unknown>) => {
      rpcCalls.push({ fn, params });
      if (fn === "resolve_login_profile_for_broker") {
        return { data: config.brokerRpc ?? { match_count: 0 }, error: null };
      }
      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "system_settings") {
            return {
              data: {
                setting_value: {
                  allowStudentSignup: Boolean(config.allowStudentSignup),
                },
              },
              error: null,
            };
          }
          if (table === "student_registration_applications") {
            return { data: config.latestRegRow ?? null, error: null };
          }
          if (table === "profiles") {
            return { data: config.profileRow ?? null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    }),
  };

  return { adminClient, deletedUsers, rpcCalls };
}

function makeResolveReq(token: string | null) {
  return new Request("https://edge.local/functions/v1/google-auth-resolve", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

describe("SGI 2.0 — Google Sign-In, Registration Governance & Security", () => {
  afterEach(() => {
    vi.doUnmock("@/context/MockAuthContext");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("1. LoginPage has Continue with Google button + SVG, AdminLoginPage has zero Google login, and frontend exposes no Google Client Secret", async () => {
    const loginSrc = fs.readFileSync(path.join(ROOT, "src/features/auth/LoginPage.tsx"), "utf8");
    const adminLoginSrc = fs.readFileSync(
      path.join(ROOT, "src/features/auth/AdminLoginPage.tsx"),
      "utf8"
    );
    const mockAuthSrc = fs.readFileSync(path.join(ROOT, "src/context/MockAuthContext.tsx"), "utf8");

    expect(loginSrc).toContain("Continue with Google");
    expect(loginSrc).toContain("signInWithGoogle");
    expect(mockAuthSrc).toContain('provider: "google"');
    expect(mockAuthSrc).toContain("/auth/callback");

    // Admin login MUST remain strictly free of Google sign-in
    expect(adminLoginSrc).not.toContain("Continue with Google");
    expect(adminLoginSrc).not.toContain("signInWithGoogle");
    expect(adminLoginSrc).not.toContain("signInWithOAuth");

    // Never expose Google client secret in frontend
    expect(loginSrc).not.toMatch(/GOCSPX-|CLIENT_SECRET|google_client_secret/i);
    expect(mockAuthSrc).not.toMatch(/GOCSPX-|CLIENT_SECRET|google_client_secret/i);

    vi.resetModules();
    vi.doMock("@/context/MockAuthContext", () => ({
      AuthBrokerError: class AuthBrokerError extends Error {
        challengeRequired = false;
      },
      useMockAuth: () => ({
        session: null,
        authLoading: false,
        previewAuthEnabled: false,
        signInWithCredentials: vi.fn(),
        signInWithGoogle: vi.fn(),
        signInMock: vi.fn(),
        updateSessionProfile: vi.fn(),
        changePassword: vi.fn(),
        signOutMock: vi.fn(),
      }),
    }));
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { LoginPage } = await import("@/features/auth/LoginPage");
    const html = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(MemoryRouter, null, React.createElement(LoginPage))
      )
    );
    expect(html).toContain("Continue with Google");
    expect(html).toContain('viewBox="0 0 24 24"');
  });

  it("2. Calls supabase.auth.signInWithOAuth({ provider: 'google' }) with /auth/callback redirectTo and handles errors", async () => {
    const signInWithOAuth = vi.fn(async () => ({ data: { provider: "google", url: "https://accounts.google.com" }, error: null }));
    const client = { auth: { signInWithOAuth } } as unknown as SupabaseClient;

    await initiateGoogleOAuthSignIn({ client, origin: "https://tgsgi.vercel.app" });
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: "https://tgsgi.vercel.app/auth/callback",
        queryParams: { prompt: "select_account" },
      },
    });

    const failingClient = {
      auth: {
        signInWithOAuth: vi.fn(async () => ({
          data: null,
          error: { message: "OAuth provider disabled" },
        })),
      },
    } as unknown as SupabaseClient;
    await expect(
      initiateGoogleOAuthSignIn({ client: failingClient, origin: ORIGIN })
    ).rejects.toThrow("OAuth provider disabled");
  });

  it("3. Approves existing Active Student & Mentor by verified identity while sanitizing registration fields", async () => {
    const studentProfile = {
      id: "stu-uuid-1",
      role: "student",
      identifier: "22CSE048",
      roll_no: "22CSE048",
      name: "Aarav Karthik",
      email: "aarav@kongu.edu",
      department: "CSE",
      batch_no: "B22CS",
      account_status: "Active",
      registration_status: "APPROVED",
      registration_activation_state: "UNBANNED",
    };

    const { adminClient } = makeGoogleAdminMock({
      authUser: {
        id: "stu-uuid-1",
        email: "aarav@kongu.edu",
        email_confirmed_at: "2026-12-01T00:00:00Z",
        app_metadata: { provider: "google", providers: ["google"] },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: { match_count: 1, profile: studentProfile },
    });

    const stuRes = await handleGoogleAuthResolve(makeResolveReq("jwt-stu"), {
      adminClient: adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(stuRes.status).toBe(200);
    const stuBody = await stuRes.json();
    expect(stuBody.outcome).toBe("APPROVED");
    expect(stuBody.profile.role).toBe("student");
    expect(stuBody.profile.email).toBeUndefined();
    expect(stuBody.profile.registration_activation_state).toBeUndefined();

    // Mentor user resolution
    const mentorProfile = {
      id: "mtr-uuid-1",
      role: "mentor",
      identifier: "MTG001",
      mentor_code: "MTG001",
      name: "Dr. Meenakshi",
      email: "mentor@kongu.edu",
      department: "CSE",
      account_status: "Active",
    };
    const mtrMock = makeGoogleAdminMock({
      authUser: {
        id: "mtr-uuid-1",
        email: "mentor@kongu.edu",
        email_confirmed_at: "2026-12-01T00:00:00Z",
        app_metadata: { provider: "google", providers: ["email", "google"] },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: { match_count: 1, profile: mentorProfile },
    });

    const mtrRes = await handleGoogleAuthResolve(makeResolveReq("jwt-mtr"), {
      adminClient: mtrMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(mtrRes.status).toBe(200);
    const mtrBody = await mtrRes.json();
    expect(mtrBody.outcome).toBe("APPROVED");
    expect(mtrBody.profile.role).toBe("mentor");
  });

  it("4. Blocks Admin Google Sign-In unconditionally and detects OAuth JWTs during session restore", async () => {
    const adminMock = makeGoogleAdminMock({
      authUser: {
        id: "adm-uuid-1",
        email: "admin@kongu.edu",
        email_confirmed_at: "2026-12-01T00:00:00Z",
        app_metadata: { provider: "google" },
        user_metadata: { role: "admin" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: {
        match_count: 1,
        profile: {
          id: "adm-uuid-1",
          role: "admin",
          identifier: "ADMIN01",
          name: "Root Admin",
          department: "Governance",
          account_status: "Active",
        },
      },
    });

    const res = await handleGoogleAuthResolve(makeResolveReq("jwt-adm"), {
      adminClient: adminMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.outcome).toBe("ADMIN_GOOGLE_BLOCKED");

    const oauthJwt = makeFakeJwt({ sub: "adm-uuid-1", amr: [{ method: "oauth", timestamp: 1700000 }] });
    const pwdJwt = makeFakeJwt({ sub: "adm-uuid-1", amr: [{ method: "password", timestamp: 1700000 }] });
    expect(isOAuthSessionJwt(oauthJwt)).toBe(true);
    expect(isOAuthSessionJwt(pwdJwt)).toBe(false);
  });

  it("5. Blocks new Google users when allowStudentSignup is false and removes unapproved orphan Google auth user", async () => {
    const { adminClient, deletedUsers } = makeGoogleAdminMock({
      authUser: {
        id: "new-google-1",
        email: "stranger@gmail.com",
        email_confirmed_at: "2026-12-16T10:00:00Z",
        app_metadata: { provider: "google", providers: ["google"] },
        user_metadata: { role: "mentor", full_name: "Malicious Escalation" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: { match_count: 0 },
      allowStudentSignup: false,
    });

    const res = await handleGoogleAuthResolve(makeResolveReq("jwt-new-disabled"), {
      adminClient: adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.outcome).toBe("SIGNUP_DISABLED");
    expect(deletedUsers).toEqual(["new-google-1"]);
  });

  it("6. Routes new Google users to NEEDS_REGISTRATION when allowStudentSignup is true and reuses Auth user ID without duplicates in student-register", async () => {
    const { adminClient, deletedUsers } = makeGoogleAdminMock({
      authUser: {
        id: "google-new-2",
        email: "newstudent@kongu.edu",
        email_confirmed_at: "2026-12-16T10:00:00Z",
        app_metadata: { provider: "google", providers: ["google"] },
        user_metadata: { role: "admin", full_name: "Priya Darshini" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: { match_count: 0 },
      allowStudentSignup: true,
    });

    const res = await handleGoogleAuthResolve(makeResolveReq("jwt-new-enabled"), {
      adminClient: adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.outcome).toBe("NEEDS_REGISTRATION");
    expect(body.email).toBe("newstudent@kongu.edu");
    expect(body.suggestedName).toBe("Priya Darshini");
    expect(deletedUsers).toEqual([]);

    // Now submit student-register with ownershipProofJwt from that verified Google session
    const createUser = vi.fn();
    const updateUserById = vi.fn(async () => ({ data: { user: { id: "google-new-2" } }, error: null }));
    const rpc = vi.fn(async (fn: string, params?: Record<string, unknown>) => {
      if (fn === "reserve_auth_login_buckets") {
        return { data: { allowed: true, challenge_required: false }, error: null };
      }
      if (fn === "complete_auth_login_reservations") return { data: null, error: null };
      if (fn === "lookup_rejected_registration_for_resubmit") {
        return { data: { mode: "NEW" }, error: null };
      }
      if (fn === "submit_or_resubmit_student_registration_record") {
        expect(params?.p_auth_user_id).toBe("google-new-2");
        return {
          data: { application_id: "app-google-1", status: "PENDING", assigned_mentor_id: "mtr-1" },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const regAdmin = {
      rpc,
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { setting_value: { allowStudentSignup: true } },
              error: null,
            }),
          }),
        }),
      }),
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: { id: "google-new-2", email: "newstudent@kongu.edu" } },
          error: null,
        })),
        admin: { createUser, updateUserById, deleteUser: vi.fn() },
      },
    };

    const regRes = await handleStudentRegister(
      new Request("https://edge.local/functions/v1/student-register", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          rollNo: "25CSR105",
          regNo: "711525CSR105",
          name: "Priya Darshini",
          email: "newstudent@kongu.edu",
          phone: "9876543210",
          dob: "2007-05-12",
          programme: "B.E.",
          department: "CSE",
          academicYears: "2025-2029",
          yearLabel: "I Year",
          batchNo: "B25CS",
          section: "A",
          password: "StrongPassword!123",
          ownershipProofJwt: "jwt-new-enabled",
        }),
      }),
      {
        adminClient: regAdmin as any,
        env: {
          allowedOrigins: ORIGIN,
          rateLimitSalt: "0123456789abcdef0123456789abcdef",
          requireTurnstile: false,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.10",
      }
    );

    expect(regRes.status).toBe(201);
    const regJson = await regRes.json();
    expect(regJson.status).toBe("PENDING");
    expect(createUser).not.toHaveBeenCalled();
    expect(updateUserById).toHaveBeenCalledWith(
      "google-new-2",
      expect.objectContaining({ ban_duration: "876000h", email_confirm: true })
    );
  });

  it("7. Blocks PENDING and REJECTED registrations, duplicate identities, UUID mismatches, and unverified Google emails", async () => {
    // Pending student
    const pendingMock = makeGoogleAdminMock({
      authUser: {
        id: "stu-pend",
        email: "pending@kongu.edu",
        email_confirmed_at: "2026-12-10T00:00:00Z",
        app_metadata: { provider: "google" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: {
        match_count: 1,
        profile: {
          id: "stu-pend",
          role: "student",
          identifier: "25CSR001",
          name: "Pending Student",
          department: "CSE",
          account_status: "Pending",
          registration_status: "PENDING",
        },
      },
      latestRegRow: { id: "app-p", roll_no: "25CSR001", status: "PENDING" },
    });
    const pendRes = await handleGoogleAuthResolve(makeResolveReq("jwt-p"), {
      adminClient: pendingMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(pendRes.status).toBe(403);
    expect((await pendRes.json()).outcome).toBe("PENDING_REGISTRATION");

    // Rejected student
    const rejectedMock = makeGoogleAdminMock({
      authUser: {
        id: "stu-rej",
        email: "rej@kongu.edu",
        email_confirmed_at: "2026-12-10T00:00:00Z",
        app_metadata: { provider: "google" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: {
        match_count: 1,
        profile: {
          id: "stu-rej",
          role: "student",
          identifier: "25CSR002",
          name: "Rejected Student",
          department: "CSE",
          account_status: "Inactive",
          registration_status: "REJECTED",
        },
      },
      latestRegRow: {
        id: "app-r",
        roll_no: "25CSR002",
        status: "REJECTED",
        rejection_reason: "Invalid Register Number",
      },
    });
    const rejRes = await handleGoogleAuthResolve(makeResolveReq("jwt-r"), {
      adminClient: rejectedMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(rejRes.status).toBe(403);
    const rejBody = await rejRes.json();
    expect(rejBody.outcome).toBe("REJECTED_REGISTRATION");
    expect(rejBody.registration.rejectionReason).toBe("Invalid Register Number");

    // Duplicate email identity (match_count > 1)
    const dupMock = makeGoogleAdminMock({
      authUser: {
        id: "dup-uid",
        email: "dup@kongu.edu",
        email_confirmed_at: "2026-12-10T00:00:00Z",
        app_metadata: { provider: "google" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: { match_count: 2 },
    });
    const dupRes = await handleGoogleAuthResolve(makeResolveReq("jwt-d"), {
      adminClient: dupMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(dupRes.status).toBe(409);
    expect((await dupRes.json()).outcome).toBe("DUPLICATE_IDENTITY");

    // Takeover / UID mismatch guard
    const mismatchMock = makeGoogleAdminMock({
      authUser: {
        id: "different-uid",
        email: "aarav@kongu.edu",
        email_confirmed_at: "2026-12-10T00:00:00Z",
        app_metadata: { provider: "google" },
        identities: [{ provider: "google", identity_data: { email_verified: true } }],
      },
      brokerRpc: {
        match_count: 1,
        profile: {
          id: "real-stu-uid",
          role: "student",
          identifier: "22CSE048",
          name: "Aarav",
          department: "CSE",
          account_status: "Active",
        },
      },
    });
    const mmRes = await handleGoogleAuthResolve(makeResolveReq("jwt-m"), {
      adminClient: mismatchMock.adminClient as any,
      allowedOrigins: ORIGIN,
    });
    expect(mmRes.status).toBe(409);
    expect((await mmRes.json()).outcome).toBe("IDENTITY_LINK_MISMATCH");
  });

  it("8. Client resolveGoogleOAuthSession handles cancellation, GoTrue banned callback, exchange failure, and client-side signOut on rejection", async () => {
    const signOut = vi.fn(async () => ({ error: null }));
    const baseClient = { auth: { signOut } } as unknown as SupabaseClient;

    const cancelled = await resolveGoogleOAuthSession({
      client: baseClient,
      callbackUrl: "https://tgsgi.vercel.app/auth/callback?error=access_denied&error_description=User+cancelled",
    });
    expect(cancelled.outcome).toBe("CANCELLED");

    const banned = await resolveGoogleOAuthSession({
      client: baseClient,
      callbackUrl: "https://tgsgi.vercel.app/auth/callback?error=access_denied&error_code=user_banned&error_description=User+is+banned",
    });
    expect(banned.outcome).toBe("PENDING_REGISTRATION");

    const exFailClient = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        exchangeCodeForSession: vi.fn(async () => ({ data: null, error: { message: "PKCE verifier missing" } })),
        signOut,
      },
    } as unknown as SupabaseClient;
    const exFail = await resolveGoogleOAuthSession({
      client: exFailClient,
      callbackUrl: "https://tgsgi.vercel.app/auth/callback?code=bad-code",
    });
    expect(exFail.outcome).toBe("ERROR");
    expect(exFail.message).toContain("PKCE verifier missing");

    // Server returns ADMIN_GOOGLE_BLOCKED -> must immediately signOut({ scope: "local" })
    const blockedClient = {
      auth: {
        getSession: vi.fn(async () => ({
          data: {
            session: {
              access_token: "tok-adm",
              user: { id: "adm-1", email: "admin@kongu.edu" },
            },
          },
          error: null,
        })),
        signOut,
      },
      functions: {
        invoke: vi.fn(async () => ({
          data: null,
          error: {
            context: {
              json: async () => ({
                outcome: "ADMIN_GOOGLE_BLOCKED",
                error: "Administrator accounts cannot sign in with Google.",
              }),
            },
          },
        })),
      },
    } as unknown as SupabaseClient;

    const blockedRes = await resolveGoogleOAuthSession({
      client: blockedClient,
      callbackUrl: "https://tgsgi.vercel.app/auth/callback",
    });
    expect(blockedRes.outcome).toBe("ADMIN_GOOGLE_BLOCKED");
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });

    // Edge Function unreachable ("Failed to send a request to the Edge Function"): fails closed for disabled signup & Admin, approves Active Student via RLS
    const signOutFallback = vi.fn(async () => ({ error: null }));
    const mkRlsFallbackClient = (cfg: {
      profileRow?: Record<string, unknown> | null;
      allowSignup?: boolean;
    }) =>
      ({
        auth: {
          getSession: vi.fn(async () => ({
            data: {
              session: {
                access_token: "tok-fallback",
                user: {
                  id: "fb-user-1",
                  email: "student@kongu.edu",
                  email_confirmed_at: "2026-12-16T00:00:00Z",
                  identities: [{ provider: "google", identity_data: { email_verified: true } }],
                },
              },
            },
            error: null,
          })),
          signOut: signOutFallback,
        },
        functions: {
          invoke: vi.fn(async () => ({
            data: null,
            error: new Error("Failed to send a request to the Edge Function"),
          })),
        },
        from: (table: string) => {
          const ch: any = {
            select: () => ch,
            eq: () => ch,
            order: () => ch,
            limit: () => ch,
            maybeSingle: async () => {
              if (table === "profiles") return { data: cfg.profileRow ?? null, error: null };
              if (table === "student_registration_applications") {
                return { data: null, error: null };
              }
              if (table === "system_settings") {
                return {
                  data: { setting_value: { allowStudentSignup: Boolean(cfg.allowSignup) } },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          return ch;
        },
      }) as unknown as SupabaseClient;

    const fbDisabled = await resolveGoogleOAuthSession({
      client: mkRlsFallbackClient({ profileRow: null, allowSignup: false }),
      callbackUrl: "https://tgsgi.vercel.app/auth/callback",
    });
    expect(fbDisabled.outcome).toBe("SIGNUP_DISABLED");
    expect(signOutFallback).toHaveBeenCalledWith({ scope: "local" });

    const fbAdmin = await resolveGoogleOAuthSession({
      client: mkRlsFallbackClient({
        profileRow: {
          id: "fb-user-1",
          role: "admin",
          identifier: "ADM01",
          name: "Admin",
          department: "Gov",
          account_status: "Active",
        },
      }),
      callbackUrl: "https://tgsgi.vercel.app/auth/callback",
    });
    expect(fbAdmin.outcome).toBe("ADMIN_GOOGLE_BLOCKED");

    const fbStudent = await resolveGoogleOAuthSession({
      client: mkRlsFallbackClient({
        profileRow: {
          id: "fb-user-1",
          role: "student",
          identifier: "25CSR001",
          name: "Approved Student",
          department: "CSE",
          batch_no: "B25CS",
          account_status: "Active",
        },
      }),
      callbackUrl: "https://tgsgi.vercel.app/auth/callback",
    });
    expect(fbStudent.outcome).toBe("APPROVED");
    expect(fbStudent.session?.role).toBe("student");
  });
});
