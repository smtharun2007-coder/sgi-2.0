import { Navigate, useLocation } from "react-router-dom";
import { useMockAuth } from "@/context/MockAuthContext";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import type { MockUserSession, UserRole } from "@/types/sgi";

export function getHomeRouteForRole(role: UserRole): string {
  switch (role) {
    case "mentor":
      return "/mentor/dashboard";
    case "admin":
      return "/admin/dashboard";
    default:
      return "/dashboard";
  }
}

export function getLoginRouteForRole(role: UserRole): string {
  return role === "admin" ? "/admin/login" : "/login";
}

export function isActiveAuthenticatedSession(
  session: Pick<MockUserSession, "role" | "authMode" | "accountStatus"> | null | undefined,
  previewAuthEnabled?: boolean
): boolean {
  if (!session) return false;
  const allowPreview = previewAuthEnabled ?? isPreviewAuthEnabled();
  if (!allowPreview && session.authMode !== "supabase") {
    return false;
  }
  if (
    session.authMode === "supabase" &&
    session.accountStatus &&
    session.accountStatus !== "Active"
  ) {
    return false;
  }
  return true;
}

export function resolveRolePortalDecision(params: {
  allowedRole: UserRole;
  session: Pick<MockUserSession, "role" | "authMode" | "accountStatus"> | null | undefined;
  authLoading: boolean;
  previewAuthEnabled?: boolean;
}):
  | { action: "loading" }
  | { action: "allow" }
  | { action: "redirect"; to: string; includeStateFrom: boolean } {
  if (params.authLoading) {
    return { action: "loading" };
  }

  const loginPath = getLoginRouteForRole(params.allowedRole);
  if (!params.session) {
    return { action: "redirect", to: loginPath, includeStateFrom: true };
  }

  const allowPreview = params.previewAuthEnabled ?? isPreviewAuthEnabled();
  if (!allowPreview && params.session.authMode !== "supabase") {
    return { action: "redirect", to: loginPath, includeStateFrom: true };
  }

  if (
    params.session.authMode === "supabase" &&
    params.session.accountStatus &&
    params.session.accountStatus !== "Active"
  ) {
    return { action: "redirect", to: loginPath, includeStateFrom: true };
  }

  if (params.session.role !== params.allowedRole) {
    return {
      action: "redirect",
      to: getHomeRouteForRole(params.session.role),
      includeStateFrom: false,
    };
  }

  return { action: "allow" };
}

interface RolePortalGuardProps {
  allowedRole: UserRole;
  children: React.ReactNode;
}

/**
 * Frontend route isolation boundary enforcing role-based separation across
 * Student, Mentor, and Admin portals. Production builds strictly require an
 * authoritative `supabase` session; backend RLS remains authoritative.
 */
export function RolePortalGuard({ allowedRole, children }: RolePortalGuardProps) {
  const { session, authLoading } = useMockAuth();
  const location = useLocation();
  const decision = resolveRolePortalDecision({ allowedRole, session, authLoading });

  if (decision.action === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-xs text-muted-foreground">
        Verifying institutional session...
      </div>
    );
  }

  if (decision.action === "redirect") {
    return (
      <Navigate
        to={decision.to}
        replace
        state={decision.includeStateFrom ? { from: location.pathname } : undefined}
      />
    );
  }

  return <>{children}</>;
}
