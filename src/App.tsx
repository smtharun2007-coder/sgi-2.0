import * as React from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { MockAuthProvider, useMockAuth } from "@/context/MockAuthContext";
import { NotificationProvider, useNotifications } from "@/context/NotificationContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { Skeleton } from "@/components/ui/skeleton";
import { getSupabaseClient, isPreviewAuthEnabled } from "@/lib/supabase";
import { RolePortalGuard, getHomeRouteForRole, isActiveAuthenticatedSession } from "@/features/shared/RolePortalGuard";
import { AppLaunchVideoIntro } from "@/components/common/AppLaunchVideoIntro";
import { LoginPage } from "@/features/auth/LoginPage";
import { SignupPage } from "@/features/auth/SignupPage";
const AdminLoginPage = React.lazy(() =>
  import("@/features/auth/AdminLoginPage").then((m) => ({
    default: m.AdminLoginPage,
  }))
);
const AuthCallbackPage = React.lazy(() =>
  import("@/features/auth/AuthCallbackPage").then((m) => ({
    default: m.AuthCallbackPage,
  }))
);
const ResetPasswordPage = React.lazy(() =>
  import("@/features/auth/ResetPasswordPage").then((m) => ({
    default: m.ResetPasswordPage,
  }))
);
const VerifyDocumentPage = React.lazy(() =>
  import("@/features/public/VerifyDocumentPage").then((m) => ({
    default: m.VerifyDocumentPage,
  }))
);
const PortalVerifyPage = React.lazy(() =>
  import("@/features/shared/PortalVerifyPage").then((m) => ({
    default: m.PortalVerifyPage,
  }))
);
import { runCumulativeAttendanceThresholdSweep } from "@/services/attendanceMonitorStore";
import { subscribeAttendanceStore } from "@/services/attendanceStore";

// Route-level code splitting for institutional scalability & smaller initial bundles
const StudentDashboardPage = React.lazy(() =>
  import("@/features/student/dashboard/StudentDashboardPage").then((m) => ({
    default: m.StudentDashboardPage,
  }))
);
const AcademicsPage = React.lazy(() =>
  import("@/features/student/academics/AcademicsPage").then((m) => ({
    default: m.AcademicsPage,
  }))
);
const SemesterDetailPage = React.lazy(() =>
  import("@/features/student/academics/SemesterDetailPage").then((m) => ({
    default: m.SemesterDetailPage,
  }))
);
const SgiGrowthPage = React.lazy(() =>
  import("@/features/student/sgi-growth/SgiGrowthPage").then((m) => ({
    default: m.SgiGrowthPage,
  }))
);
const AttendancePage = React.lazy(() =>
  import("@/features/student/attendance/AttendancePage").then((m) => ({
    default: m.AttendancePage,
  }))
);
const AchievementsCodingPage = React.lazy(() =>
  import("@/features/student/achievements/AchievementsCodingPage").then((m) => ({
    default: m.AchievementsCodingPage,
  }))
);
const StudentSapPage = React.lazy(() =>
  import("@/features/student/achievements/StudentSapPage").then((m) => ({
    default: m.StudentSapPage,
  }))
);
const LeapPlacementPage = React.lazy(() =>
  import("@/features/student/placement/LeapPlacementPage").then((m) => ({
    default: m.LeapPlacementPage,
  }))
);
const CalendarPage = React.lazy(() =>
  import("@/features/student/calendar/CalendarPage").then((m) => ({
    default: m.CalendarPage,
  }))
);
const NotificationsPage = React.lazy(() =>
  import("@/features/student/notifications/NotificationsPage").then((m) => ({
    default: m.NotificationsPage,
  }))
);
const ReportsPage = React.lazy(() =>
  import("@/features/student/reports/ReportsPage").then((m) => ({
    default: m.ReportsPage,
  }))
);
const AboutContactPage = React.lazy(() =>
  import("@/features/student/about/AboutContactPage").then((m) => ({
    default: m.AboutContactPage,
  }))
);
const MyProfilePage = React.lazy(() =>
  import("@/features/student/profile/MyProfilePage").then((m) => ({
    default: m.MyProfilePage,
  }))
);
const LegalPage = React.lazy(() =>
  import("@/features/student/legal/LegalPage").then((m) => ({
    default: m.LegalPage,
  }))
);

// Mentor Portal Pages
const MentorDashboardPage = React.lazy(() =>
  import("@/features/mentor/dashboard/MentorDashboardPage").then((m) => ({
    default: m.MentorDashboardPage,
  }))
);
const MentorApprovalsPage = React.lazy(() =>
  import("@/features/mentor/approvals/MentorApprovalsPage").then((m) => ({
    default: m.MentorApprovalsPage,
  }))
);
const MentorAttendancePage = React.lazy(() =>
  import("@/features/mentor/attendance/MentorAttendancePage").then((m) => ({
    default: m.MentorAttendancePage,
  }))
);
const MentorCodingProfilesPage = React.lazy(() =>
  import("@/features/mentor/coding/MentorCodingProfilesPage").then((m) => ({
    default: m.MentorCodingProfilesPage,
  }))
);
const MentorSapPage = React.lazy(() =>
  import("@/features/mentor/sap/MentorSapPage").then((m) => ({
    default: m.MentorSapPage,
  }))
);
const MentorLeapPage = React.lazy(() =>
  import("@/features/mentor/leap/MentorLeapPage").then((m) => ({
    default: m.MentorLeapPage,
  }))
);
const MentorCalendarPage = React.lazy(() =>
  import("@/features/mentor/comms/MentorCalendarAnnouncementsPages").then((m) => ({
    default: m.MentorCalendarPage,
  }))
);
const MentorAnnouncementsPage = React.lazy(() =>
  import("@/features/mentor/comms/MentorCalendarAnnouncementsPages").then((m) => ({
    default: m.MentorAnnouncementsPage,
  }))
);
const MentorProfileSupportPage = React.lazy(() =>
  import("@/features/mentor/profile/MentorProfileSupportPage").then((m) => ({
    default: m.MentorProfileSupportPage,
  }))
);

// Admin Portal Pages
const AdminDashboardPage = React.lazy(() =>
  import("@/features/admin/dashboard/AdminDashboardPage").then((m) => ({
    default: m.AdminDashboardPage,
  }))
);
const AdminUsersPage = React.lazy(() =>
  import("@/features/admin/users/AdminUsersPage").then((m) => ({
    default: m.AdminUsersPage,
  }))
);
const AdminAcademicsPage = React.lazy(() =>
  import("@/features/admin/academics/AdminAcademicsPage").then((m) => ({
    default: m.AdminAcademicsPage,
  }))
);
const AdminAttendancePage = React.lazy(() =>
  import("@/features/admin/attendance/AdminAttendancePage").then((m) => ({
    default: m.AdminAttendancePage,
  }))
);
const AdminCodingProfilesPage = React.lazy(() =>
  import("@/features/admin/coding/AdminCodingProfilesPage").then((m) => ({
    default: m.AdminCodingProfilesPage,
  }))
);
const AdminSapPage = React.lazy(() =>
  import("@/features/admin/sap/AdminSapPage").then((m) => ({
    default: m.AdminSapPage,
  }))
);
const AdminLeapPage = React.lazy(() =>
  import("@/features/admin/governance/AdminGovernancePages").then((m) => ({
    default: m.AdminLeapPage,
  }))
);
const AdminAnnouncementsPage = React.lazy(() =>
  import("@/features/admin/governance/AdminGovernancePages").then((m) => ({
    default: m.AdminAnnouncementsPage,
  }))
);
const AdminReportsPage = React.lazy(() =>
  import("@/features/admin/reports/AdminReportsPage").then((m) => ({
    default: m.AdminReportsPage,
  }))
);
const AdminSettingsPage = React.lazy(() =>
  import("@/features/admin/settings/AdminSettingsPage").then((m) => ({
    default: m.AdminSettingsPage,
  }))
);
const AdminProfilePage = React.lazy(() =>
  import("@/features/admin/profile/AdminProfilePage").then((m) => ({
    default: m.AdminProfilePage,
  }))
);
const AdminAuditLogsPage = React.lazy(() =>
  import("@/features/admin/audit/AdminAuditLogsPage").then((m) => ({
    default: m.AdminAuditLogsPage,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen bg-background p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-10 w-64 rounded-xl" />
        <Skeleton className="h-80 w-full rounded-2xl" />
      </div>
    </div>
  );
}

function StudentRoute({ element }: { element: React.ReactNode }) {
  return <RolePortalGuard allowedRole="student">{element}</RolePortalGuard>;
}

function MentorRoute({ element }: { element: React.ReactNode }) {
  return <RolePortalGuard allowedRole="mentor">{element}</RolePortalGuard>;
}

function AdminRoute({ element }: { element: React.ReactNode }) {
  return <RolePortalGuard allowedRole="admin">{element}</RolePortalGuard>;
}

export function resolveAuthenticatedRouteDecision(params: {
  session: { authMode?: string } | null | undefined;
  authLoading: boolean;
  previewAuthEnabled?: boolean;
}): "loading" | "allow" | "redirect_login" {
  if (params.authLoading) return "loading";
  if (!params.session) return "redirect_login";
  const allowPreview = params.previewAuthEnabled ?? isPreviewAuthEnabled();
  if (!allowPreview && params.session.authMode !== "supabase") {
    return "redirect_login";
  }
  return "allow";
}

export function AuthenticatedRoute({ element }: { element: React.ReactNode }) {
  const { session, authLoading } = useMockAuth();
  const location = useLocation();
  const decision = resolveAuthenticatedRouteDecision({ session, authLoading });

  if (decision === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-xs text-muted-foreground">
        Verifying institutional session...
      </div>
    );
  }

  if (decision === "redirect_login") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <>{element}</>;
}

function AttendanceMonitorBridge() {
  const { session } = useMockAuth();
  React.useEffect(() => {
    if (!session || !isPreviewAuthEnabled() || session.authMode === "supabase") {
      return;
    }
    return subscribeAttendanceStore(() => {
      runCumulativeAttendanceThresholdSweep();
    });
  }, [session]);
  return null;
}

/**
 * Handles Service Worker `SGI_PUSH_NAVIGATE` messages on notification click when
 * SGI is already open, validating `targetPath` strictly against the user's active role.
 */
export function handlePushNavigationMessage(params: {
  eventData: unknown;
  authLoading: boolean;
  session: { role?: string } | null;
  resolveTargetPath: (rawPath: string | null | undefined) => string;
  markRead: (notificationId: string) => Promise<boolean>;
  navigate: (to: string) => void;
}): boolean {
  const payload = (params.eventData ?? {}) as {
    type?: unknown;
    targetPath?: string;
    notificationId?: unknown;
  };
  if (payload.type !== "SGI_PUSH_NAVIGATE") return false;
  if (params.authLoading) return false;
  if (!params.session) {
    params.navigate("/login");
    return true;
  }
  const safePath = params.resolveTargetPath(payload.targetPath);
  const notifId =
    typeof payload.notificationId === "string" ? payload.notificationId.trim() : "";
  if (notifId) {
    void params.markRead(notifId);
  }
  params.navigate(safePath);
  return true;
}

export function PushNavigationBridge() {
  const navigate = useNavigate();
  const { session, authLoading } = useMockAuth();
  const { resolveTargetPath, markRead } = useNotifications();

  React.useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      handlePushNavigationMessage({
        eventData: event.data,
        authLoading,
        session,
        resolveTargetPath,
        markRead,
        navigate,
      });
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, [authLoading, markRead, navigate, resolveTargetPath, session]);

  return null;
}

export function resolveRootRedirectTarget(
  search: string,
  hash: string,
  authenticatedHomeRoute?: string | null
): string {
  const searchParams = new URLSearchParams(search);
  const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
  const isRecovery =
    hashParams.get("type") === "recovery" ||
    searchParams.get("type") === "recovery" ||
    Boolean(searchParams.get("code")) ||
    hashParams.get("error_code") === "otp_expired" ||
    searchParams.get("error_code") === "otp_expired" ||
    Boolean(hashParams.get("error_description") || searchParams.get("error_description"));

  if (isRecovery) {
    return `/reset-password${search}${hash}`;
  }
  if (authenticatedHomeRoute) {
    return authenticatedHomeRoute;
  }
  return "/login";
}

function RootEntryRedirect() {
  const { session, authLoading } = useMockAuth();
  const location = useLocation();
  const effectiveSearch =
    location.search || (typeof window !== "undefined" ? window.location.search : "");
  const effectiveHash =
    location.hash || (typeof window !== "undefined" ? window.location.hash : "");
  const recoveryTarget = resolveRootRedirectTarget(effectiveSearch, effectiveHash);
  if (recoveryTarget.startsWith("/reset-password")) {
    return <Navigate to={recoveryTarget} replace />;
  }
  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-xs text-muted-foreground">
        Verifying institutional session...
      </div>
    );
  }
  const homeRoute =
    isActiveAuthenticatedSession(session) && session
      ? getHomeRouteForRole(session.role)
      : null;
  const target = resolveRootRedirectTarget(effectiveSearch, effectiveHash, homeRoute);
  return <Navigate to={target} replace />;
}

export function PasswordRecoveryBridge() {
  const navigate = useNavigate();
  const location = useLocation();

  React.useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;
    const { data: listener } = client.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY" && location.pathname !== "/reset-password") {
        navigate("/reset-password", { replace: true });
      }
    });
    return () => {
      listener.subscription.unsubscribe();
    };
  }, [location.pathname, navigate]);

  return null;
}

export function App() {
  return (
    <ThemeProvider>
      <MockAuthProvider>
        <NotificationProvider>
          <AttendanceMonitorBridge />
          <AppLaunchVideoIntro />
        <BrowserRouter>
          <PasswordRecoveryBridge />
          <PushNavigationBridge />
          <React.Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/signup" element={<SignupPage />} />
              <Route path="/auth/callback" element={<AuthCallbackPage />} />
              <Route path="/mentor/login" element={<LoginPage defaultRole="mentor" />} />
              <Route path="/mentor/signup" element={<SignupPage defaultRole="mentor" />} />
              <Route path="/admin/login" element={<AdminLoginPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/verify" element={<VerifyDocumentPage />} />
              <Route path="/verify/:verificationId" element={<VerifyDocumentPage />} />

              {/* Student Portal Routes */}
              <Route path="/dashboard" element={<StudentRoute element={<StudentDashboardPage />} />} />
              <Route path="/academics" element={<StudentRoute element={<AcademicsPage />} />} />
              <Route
                path="/academics/semester/:semNo"
                element={<StudentRoute element={<SemesterDetailPage />} />}
              />
              <Route path="/sgi-growth" element={<StudentRoute element={<SgiGrowthPage />} />} />
              <Route path="/attendance" element={<StudentRoute element={<AttendancePage />} />} />
              <Route
                path="/achievements"
                element={<StudentRoute element={<AchievementsCodingPage />} />}
              />
              <Route path="/sap" element={<StudentRoute element={<StudentSapPage />} />} />
              <Route path="/leap" element={<StudentRoute element={<LeapPlacementPage />} />} />
              <Route path="/placement" element={<StudentRoute element={<Navigate to="/leap" replace />} />} />
              <Route path="/calendar" element={<StudentRoute element={<CalendarPage />} />} />
              <Route
                path="/announcements"
                element={<StudentRoute element={<NotificationsPage defaultTab="announcements" />} />}
              />
              <Route path="/reports" element={<StudentRoute element={<ReportsPage />} />} />
              <Route path="/verify-report" element={<StudentRoute element={<PortalVerifyPage />} />} />
              <Route
                path="/verify-report/:verificationId"
                element={<StudentRoute element={<PortalVerifyPage />} />}
              />
              <Route path="/about" element={<StudentRoute element={<AboutContactPage />} />} />
              <Route path="/contact" element={<StudentRoute element={<AboutContactPage />} />} />
              <Route path="/profile" element={<StudentRoute element={<MyProfilePage />} />} />
              <Route path="/approvals" element={<Navigate to="/academics" replace />} />

              {/* Mentor Portal Routes */}
              <Route path="/mentor/dashboard" element={<MentorRoute element={<MentorDashboardPage />} />} />
              <Route path="/mentor/students" element={<MentorRoute element={<MentorDashboardPage />} />} />
              <Route path="/mentor/approvals" element={<MentorRoute element={<MentorApprovalsPage />} />} />
              <Route path="/mentor/verify" element={<MentorRoute element={<PortalVerifyPage />} />} />
              <Route
                path="/mentor/verify/:verificationId"
                element={<MentorRoute element={<PortalVerifyPage />} />}
              />
              <Route path="/mentor/attendance" element={<MentorRoute element={<MentorAttendancePage />} />} />
              <Route path="/mentor/coding-profiles" element={<MentorRoute element={<MentorCodingProfilesPage />} />} />
              <Route path="/mentor/sap" element={<MentorRoute element={<MentorSapPage />} />} />
              <Route path="/mentor/leap" element={<MentorRoute element={<MentorLeapPage />} />} />
              <Route path="/mentor/calendar" element={<MentorRoute element={<MentorCalendarPage />} />} />
              <Route path="/mentor/announcements" element={<MentorRoute element={<MentorAnnouncementsPage />} />} />
              <Route path="/mentor/profile" element={<MentorRoute element={<MentorProfileSupportPage />} />} />
              <Route path="/mentor/about" element={<MentorRoute element={<MentorProfileSupportPage />} />} />
              <Route path="/mentor/contact" element={<MentorRoute element={<MentorProfileSupportPage />} />} />

              {/* Admin Portal Routes */}
              <Route path="/admin/dashboard" element={<AdminRoute element={<AdminDashboardPage />} />} />
              <Route path="/admin/users" element={<AdminRoute element={<AdminUsersPage />} />} />
              <Route path="/admin/academics" element={<AdminRoute element={<AdminAcademicsPage />} />} />
              <Route path="/admin/attendance" element={<AdminRoute element={<AdminAttendancePage />} />} />
              <Route path="/admin/coding-profiles" element={<AdminRoute element={<AdminCodingProfilesPage />} />} />
              <Route path="/admin/sap" element={<AdminRoute element={<AdminSapPage />} />} />
              <Route path="/admin/leap" element={<AdminRoute element={<AdminLeapPage />} />} />
              <Route path="/admin/announcements" element={<AdminRoute element={<AdminAnnouncementsPage />} />} />
              <Route path="/admin/reports" element={<AdminRoute element={<AdminReportsPage />} />} />
              <Route path="/admin/verify" element={<AdminRoute element={<PortalVerifyPage />} />} />
              <Route
                path="/admin/verify/:verificationId"
                element={<AdminRoute element={<PortalVerifyPage />} />}
              />
              <Route path="/admin/audit-logs" element={<AdminRoute element={<AdminAuditLogsPage />} />} />
              <Route path="/admin/settings" element={<AdminRoute element={<AdminSettingsPage />} />} />
              <Route path="/admin/profile" element={<AdminRoute element={<AdminProfilePage />} />} />

              {/* Shared Authenticated Routes */}
              <Route path="/notifications" element={<AuthenticatedRoute element={<NotificationsPage />} />} />
              <Route path="/legal" element={<AuthenticatedRoute element={<LegalPage />} />} />

              <Route path="/" element={<RootEntryRedirect />} />
              <Route path="*" element={<RootEntryRedirect />} />
            </Routes>
          </React.Suspense>
        </BrowserRouter>
        </NotificationProvider>
      </MockAuthProvider>
    </ThemeProvider>
  );
}

export default App;
