import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockUserSession } from "@/types/sgi";

const ROOT = process.cwd();

function makeMockAuthHook(overrides?: {
  session?: MockUserSession | null;
  authLoading?: boolean;
  previewAuthEnabled?: boolean;
}) {
  return {
    AuthBrokerError: class AuthBrokerError extends Error {
      challengeRequired = false;
    },
    useMockAuth: () => ({
      session: overrides?.session ?? null,
      authLoading: overrides?.authLoading ?? false,
      previewAuthEnabled: overrides?.previewAuthEnabled ?? false,
      signInWithCredentials: vi.fn(),
      signInMock: vi.fn(),
      updateSessionProfile: vi.fn(),
      changePassword: vi.fn(),
      signOutMock: vi.fn(),
    }),
  };
}

describe("SGI 2.0 — Separate Admin Login & Portal Separation", () => {
  afterEach(() => {
    vi.doUnmock("@/context/MockAuthContext");
    vi.doUnmock("@/lib/supabase");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("1-2. Student and Mentor login at /login excludes all Admin options, tabs, cards, and links", async () => {
    const loginSrc = fs.readFileSync(path.join(ROOT, "src/features/auth/LoginPage.tsx"), "utf8");
    expect(loginSrc).not.toContain('value="admin"');
    expect(loginSrc).not.toContain("Sign in as Admin");
    expect(loginSrc).not.toContain("admin/login");
    expect(loginSrc).not.toContain("TabsList className=\"grid h-11 w-full grid-cols-3");
    expect(loginSrc).toContain("grid h-11 w-full grid-cols-2");

    vi.resetModules();
    vi.doMock("@/context/MockAuthContext", () => makeMockAuthHook());
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { LoginPage } = await import("@/features/auth/LoginPage");

    const studentHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/login"] },
          React.createElement(LoginPage, { defaultRole: "student" })
        )
      )
    );
    expect(studentHtml).toContain("Student");
    expect(studentHtml).toContain("Mentor");
    expect(studentHtml).toContain("Sign in as Student");
    expect(studentHtml).toContain("Roll Number");
    expect(studentHtml).not.toContain("Admin");
    expect(studentHtml).not.toContain("Sign in as Admin");

    const mentorHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/login"] },
          React.createElement(LoginPage, { defaultRole: "mentor" })
        )
      )
    );
    expect(mentorHtml).toContain("Sign in as Mentor");
    expect(mentorHtml).toContain("Mentor ID");
    expect(mentorHtml).not.toContain("Admin");
  });

  it("3. /admin/login renders dedicated AdminLoginPage with SGI logo, no registration link, no sample credentials, and no exposed dashboard", async () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    const adminLoginSrc = fs.readFileSync(
      path.join(ROOT, "src/features/auth/AdminLoginPage.tsx"),
      "utf8"
    );

    expect(appSrc).toContain('<Route path="/admin/login" element={<AdminLoginPage />} />');
    expect(appSrc).toContain('<Route path="/login" element={<LoginPage />} />');
    expect(adminLoginSrc).not.toContain("service_role");
    expect(adminLoginSrc).not.toContain("Sample Admin");
    expect(adminLoginSrc).not.toContain("/signup");

    vi.resetModules();
    vi.doMock("@/context/MockAuthContext", () => makeMockAuthHook({ session: null }));
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { AdminLoginPage } = await import("@/features/auth/AdminLoginPage");

    const adminHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/admin/login"] },
          React.createElement(AdminLoginPage)
        )
      )
    );

    expect(adminHtml).toContain("/assets/branding/sgi_icon.png");
    expect(adminHtml).toContain("SGI Administration Login");
    expect(adminHtml).toContain("Email / Admin Username");
    expect(adminHtml).toContain('aria-label="Show password"');
    expect(adminHtml).toContain("Forgot password?");
    expect(adminHtml).toContain("Sign in to Admin Portal");
    expect(adminHtml).toContain("Self-registration is disabled");
    expect(adminHtml).not.toContain("Create Student Account");
    expect(adminHtml).not.toContain("Roll Number");
    expect(adminHtml).not.toContain("Admin Dashboard");
  });

  it("4-5. Denies Student and Mentor access on /admin/login and blocks credential login with wrong role on the backend", async () => {
    vi.resetModules();
    const { authenticateWithSupabaseCredentials } = await import("@/context/MockAuthContext");

    for (const nonAdminRole of ["student", "mentor"] as const) {
      const signOutSpy = vi.fn(async () => ({ error: null }));
      const invokeSpy = vi.fn(async () => ({
        data: {
          session: { access_token: "tok", refresh_token: "ref" },
          profile: { id: "u-1", role: nonAdminRole },
        },
        error: null,
      }));
      const fakeClient = {
        functions: { invoke: invokeSpy },
        auth: {
          setSession: vi.fn(async () => ({
            data: { user: { id: "u-1", email: `${nonAdminRole}@sgi.edu` } },
            error: null,
          })),
          signOut: signOutSpy,
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "u-1",
                  role: nonAdminRole,
                  identifier: nonAdminRole === "student" ? "22CSE048" : "MTR01",
                  name: "Non Admin",
                  email: `${nonAdminRole}@sgi.edu`,
                  department: "CSE",
                  batch_no: "2022-2026",
                  assigned_mentor_code: null,
                  account_status: "Active",
                  avatar_url: null,
                },
                error: null,
              }),
            }),
          }),
        }),
      };

      await expect(
        authenticateWithSupabaseCredentials({
          client: fakeClient as any,
          identifier: `${nonAdminRole}@sgi.edu`,
          password: "ValidPassword!1",
          requestedRole: "admin",
        })
      ).rejects.toThrow(/Role mismatch/i);

      expect(invokeSpy).toHaveBeenCalledWith(
        "auth-login",
        expect.objectContaining({
          body: expect.objectContaining({ requestedRole: "admin" }),
        })
      );
      expect(signOutSpy).toHaveBeenCalledWith({ scope: "local" });
    }

    // Authenticated Student or Mentor visiting /admin/login sees Access Denied (never Admin Dashboard)
    for (const activeRole of ["student", "mentor"] as const) {
      vi.resetModules();
      const nonAdminSession: MockUserSession = {
        userId: `id-${activeRole}`,
        identifier: activeRole === "student" ? "22CSE048" : "MTR-CSE-014",
        name: "Regular User",
        role: activeRole,
        department: "CSE",
        batch: "2022-2026",
        authMode: "supabase",
        accountStatus: "Active",
      };
      vi.doMock("@/context/MockAuthContext", () =>
        makeMockAuthHook({ session: nonAdminSession, authLoading: false })
      );
      const { ThemeProvider } = await import("@/context/ThemeContext");
      const { AdminLoginPage } = await import("@/features/auth/AdminLoginPage");

      const html = renderToStaticMarkup(
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/admin/login"] },
            React.createElement(AdminLoginPage)
          )
        )
      );
      expect(html).toContain("Access Denied");
      expect(html).toContain("Administrator Privileges Required");
      expect(html).not.toContain("Sign in to Admin Portal");
    }
  });

  it("6-8. Enforces Admin route guard redirect to /admin/login, direct URL isolation, and existing session restoration", async () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    const adminRoutes = [
      "/admin/dashboard",
      "/admin/users",
      "/admin/academics",
      "/admin/attendance",
      "/admin/coding-profiles",
      "/admin/sap",
      "/admin/leap",
      "/admin/announcements",
      "/admin/reports",
      "/admin/audit-logs",
      "/admin/settings",
      "/admin/profile",
    ];
    for (const r of adminRoutes) {
      expect(appSrc).toContain(`<Route path="${r}" element={<AdminRoute`);
    }

    const { resolveRolePortalDecision } = await import("@/features/shared/RolePortalGuard");

    // Cold auth loading never leaks or redirects prematurely
    expect(
      resolveRolePortalDecision({ allowedRole: "admin", session: null, authLoading: true })
    ).toEqual({ action: "loading" });

    // Unauthenticated Admin access -> /admin/login
    expect(
      resolveRolePortalDecision({ allowedRole: "admin", session: null, authLoading: false })
    ).toEqual({ action: "redirect", to: "/admin/login", includeStateFrom: true });

    // Unauthenticated Student/Mentor access -> /login
    expect(
      resolveRolePortalDecision({ allowedRole: "student", session: null, authLoading: false })
    ).toEqual({ action: "redirect", to: "/login", includeStateFrom: true });
    expect(
      resolveRolePortalDecision({ allowedRole: "mentor", session: null, authLoading: false })
    ).toEqual({ action: "redirect", to: "/login", includeStateFrom: true });

    // Preview session in prod build -> /admin/login
    expect(
      resolveRolePortalDecision({
        allowedRole: "admin",
        session: { role: "admin", authMode: "local_preview" },
        authLoading: false,
        previewAuthEnabled: false,
      })
    ).toEqual({ action: "redirect", to: "/admin/login", includeStateFrom: true });

    // Suspended Admin in Supabase -> /admin/login
    expect(
      resolveRolePortalDecision({
        allowedRole: "admin",
        session: { role: "admin", authMode: "supabase", accountStatus: "Suspended" },
        authLoading: false,
      })
    ).toEqual({ action: "redirect", to: "/admin/login", includeStateFrom: true });

    // Direct Admin URL visited by Student or Mentor -> safely redirected to their own home portal
    expect(
      resolveRolePortalDecision({
        allowedRole: "admin",
        session: { role: "student", authMode: "supabase", accountStatus: "Active" },
        authLoading: false,
      })
    ).toEqual({ action: "redirect", to: "/dashboard", includeStateFrom: false });

    expect(
      resolveRolePortalDecision({
        allowedRole: "admin",
        session: { role: "mentor", authMode: "supabase", accountStatus: "Active" },
        authLoading: false,
      })
    ).toEqual({ action: "redirect", to: "/mentor/dashboard", includeStateFrom: false });

    // Restored active Admin session -> allowed
    expect(
      resolveRolePortalDecision({
        allowedRole: "admin",
        session: { role: "admin", authMode: "supabase", accountStatus: "Active" },
        authLoading: false,
      })
    ).toEqual({ action: "allow" });

    // Authenticated Admin visiting /admin/login renders redirect away to /admin/dashboard (no login form flash)
    vi.resetModules();
    const adminSession: MockUserSession = {
      userId: "adm-1",
      identifier: "admin@thgroups.edu",
      name: "System Admin",
      role: "admin",
      department: "Administration",
      batch: "ALL",
      authMode: "supabase",
      accountStatus: "Active",
    };
    vi.doMock("@/context/MockAuthContext", () =>
      makeMockAuthHook({ session: adminSession, authLoading: false })
    );
    vi.doMock("react-router-dom", async () => {
      const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
      return {
        ...actual,
        Navigate: ({ to }: { to: string }) =>
          React.createElement("div", { "data-testid": "navigate-target" }, `NAVIGATE:${to}`),
      };
    });
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { AdminLoginPage } = await import("@/features/auth/AdminLoginPage");

    const rendered = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/admin/login"] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: "/admin/login",
              element: React.createElement(AdminLoginPage),
            })
          )
        )
      )
    );
    vi.doUnmock("react-router-dom");
    expect(rendered).toContain("NAVIGATE:/admin/dashboard");
  });

  it("9-10. Preserves Admin logout redirect to /admin/login, Student/Mentor logout to /login, and SIGNED_OUT expiry clearing", async () => {
    const appShellSrc = fs.readFileSync(
      path.join(ROOT, "src/components/layout/AppShell.tsx"),
      "utf8"
    );
    expect(appShellSrc).toContain('session?.role === "admin" ? "/admin/login" : "/login"');

    const { createAuthFlowController } = await import("@/context/MockAuthContext");
    const ctrl = createAuthFlowController();
    expect(ctrl.shouldProcessAuthEvent("SIGNED_OUT", false)).toBe("clear");

    // Root redirect honors active authenticated session home route while keeping recovery precedence
    const { resolveRootRedirectTarget } = await import("@/App");
    expect(resolveRootRedirectTarget("", "", "/dashboard")).toBe("/dashboard");
    expect(resolveRootRedirectTarget("", "", "/mentor/dashboard")).toBe("/mentor/dashboard");
    expect(
      resolveRootRedirectTarget("", "#access_token=abc&type=recovery", "/dashboard")
    ).toBe("/reset-password#access_token=abc&type=recovery");

    // Authenticated Student visiting /login redirects straight to /dashboard instead of asking to sign in again
    vi.resetModules();
    const studentSession: MockUserSession = {
      userId: "stu-1",
      identifier: "22CSE048",
      name: "Aarav Karthik",
      role: "student",
      department: "CSE",
      batch: "2022-2026",
      authMode: "supabase",
      accountStatus: "Active",
    };
    vi.doMock("@/context/MockAuthContext", () =>
      makeMockAuthHook({ session: studentSession, authLoading: false })
    );
    vi.doMock("react-router-dom", async () => {
      const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
      return {
        ...actual,
        Navigate: ({ to }: { to: string }) =>
          React.createElement("div", { "data-testid": "navigate-target" }, `NAVIGATE:${to}`),
      };
    });
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { LoginPage } = await import("@/features/auth/LoginPage");

    const loginRendered = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/login"] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: "/login",
              element: React.createElement(LoginPage),
            })
          )
        )
      )
    );
    vi.doUnmock("react-router-dom");
    expect(loginRendered).toContain("NAVIGATE:/dashboard");
  });
});
