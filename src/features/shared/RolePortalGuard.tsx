import { Navigate, useLocation } from "react-router-dom";
import { useMockAuth } from "@/context/MockAuthContext";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import type { UserRole } from "@/types/sgi";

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

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-xs text-muted-foreground">
        Verifying institutional session...
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  // Never allow local_preview sessions to grant access in production builds
  if (!isPreviewAuthEnabled() && session.authMode !== "supabase") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (session.role !== allowedRole) {
    return <Navigate to={getHomeRouteForRole(session.role)} replace />;
  }

  return <>{children}</>;
}
