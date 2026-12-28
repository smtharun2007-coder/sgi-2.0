import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

const ROOT = path.resolve(__dirname, "../..");

describe("SGI 2.0 — Frontend Cleanup, Mock Removal & GitHub Readiness", () => {
  it("contains zero hardcoded 'Preview Only' placeholders or service-role keys in frontend source", () => {
    const srcDir = path.join(ROOT, "src");
    const files: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
          files.push(full);
        }
      }
    };
    walk(srcDir);

    const previewOnlyHits: string[] = [];
    const secretHits: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      if (file.includes(`${path.sep}features${path.sep}`) && content.includes("Preview Only")) {
        previewOnlyHits.push(path.relative(ROOT, file));
      }
      if (
        content.includes("SUPABASE_SERVICE_ROLE_KEY") ||
        content.includes("sb_secret_") ||
        content.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9")
      ) {
        secretHits.push(path.relative(ROOT, file));
      }
    }

    expect(previewOnlyHits).toEqual([]);
    expect(secretHits).toEqual([]);
  });

  it("wires live Supabase services across Student, Mentor, Admin, and Signup portals", () => {
    const expectedContracts: Array<{ file: string; tokens: string[] }> = [
      {
        file: "src/features/auth/SignupPage.tsx",
        tokens: ["submitLiveStudentRegistration", "checkLiveStudentRegistrationStatus"],
      },
      {
        file: "src/features/student/dashboard/StudentDashboardPage.tsx",
        tokens: ["fetchStudentDashboardSummary", "fetchLiveStudentDashboardExtras"],
      },
      {
        file: "src/features/student/academics/AcademicsPage.tsx",
        tokens: ["fetchLiveStudentAcademicsOverview", "registerSemester"],
      },
      {
        file: "src/features/student/sgi-growth/SgiGrowthPage.tsx",
        tokens: ["fetchLiveStudentSgiGrowth"],
      },
      {
        file: "src/features/student/reports/ReportsPage.tsx",
        tokens: ["fetchLiveStudentAcademicsOverview", "fetchLiveStudentAttendanceSubjectsBySemester"],
      },
      {
        file: "src/features/student/calendar/CalendarPage.tsx",
        tokens: ["fetchLiveAnnouncementsForViewer", "fetchLiveStudentLeapBundle"],
      },
      {
        file: "src/features/student/attendance/AttendancePage.tsx",
        tokens: ["fetchLiveStudentAttendanceBundle", "submitLiveOdRequest", "resolveLiveAttachmentSignedUrl"],
      },
      {
        file: "src/features/student/achievements/AchievementsCodingPage.tsx",
        tokens: ["fetchLiveStudentCodingBundle", "triggerLiveCodingProfileSync", "submitLiveCodingManualClaim"],
      },
      {
        file: "src/features/student/achievements/SapStudentSection.tsx",
        tokens: ["fetchLiveStudentSapBundle"],
      },
      {
        file: "src/features/student/placement/LeapPlacementPage.tsx",
        tokens: ["fetchLiveStudentLeapBundle", "submitLiveLeapApplication", "requestLiveLeapModification"],
      },
      {
        file: "src/features/student/notifications/NotificationsPage.tsx",
        tokens: ["fetchLiveAnnouncementsForViewer", "fetchLiveMonthlyReportsForRole"],
      },
      {
        file: "src/features/mentor/dashboard/MentorDashboardPage.tsx",
        tokens: ["fetchLiveMentorDashboardBundle"],
      },
      {
        file: "src/features/mentor/approvals/MentorApprovalsPage.tsx",
        tokens: ["fetchLiveStudentRegistrations", "reviewLiveStudentRegistration"],
      },
      {
        file: "src/features/mentor/attendance/MentorAttendancePage.tsx",
        tokens: ["fetchLiveRoleAttendanceBundle", "markLiveAttendanceSessionRpc", "decideLiveOdRequest"],
      },
      {
        file: "src/features/mentor/coding/MentorCodingProfilesPage.tsx",
        tokens: ["fetchLiveRoleCodingBundle", "decideLiveCodingManualClaim"],
      },
      {
        file: "src/features/mentor/leap/MentorLeapPage.tsx",
        tokens: ["fetchLiveRoleLeapBundle", "createLiveLeapWindowRpc", "decideLiveLeapEnrollmentRpc"],
      },
      {
        file: "src/features/mentor/profile/MentorProfileSupportPage.tsx",
        tokens: [
          "fetchLiveOwnProfileDetails",
          "updateLiveOwnProfileFields",
          "submitSupportRequest",
          "fetchLiveSupportRequestsForUser",
          "retrySupportEmailDelivery",
        ],
      },
      {
        file: "src/features/admin/dashboard/AdminDashboardPage.tsx",
        tokens: ["get_admin_dashboard_summary", "fetchLiveAdminInstitutionalBundle"],
      },
      {
        file: "src/features/admin/reports/AdminReportsPage.tsx",
        tokens: ["fetchLiveAdminInstitutionalBundle"],
      },
      {
        file: "src/features/admin/attendance/AdminAttendancePage.tsx",
        tokens: ["fetchLiveRoleAttendanceBundle", "decideLiveOdRequest"],
      },
      {
        file: "src/features/admin/coding/AdminCodingProfilesPage.tsx",
        tokens: ["fetchLiveRoleCodingBundle", "triggerLiveAdminCodingSync"],
      },
      {
        file: "src/features/admin/users/AdminUsersPage.tsx",
        tokens: ["fetchLiveStudentRegistrations", "reviewLiveStudentRegistration"],
      },
      {
        file: "src/features/shared/AnnouncementManager.tsx",
        tokens: ["fetchLiveAnnouncementsForViewer", "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS"],
      },
    ];

    for (const item of expectedContracts) {
      const content = fs.readFileSync(path.join(ROOT, item.file), "utf8");
      for (const tok of item.tokens) {
        expect(content, `${item.file} missing ${tok}`).toContain(tok);
      }
    }
  });

  it("renders honest empty states with zero mock student leakage in authenticated live mode", async () => {
    vi.resetModules();
    vi.doMock("@/context/MockAuthContext", () => ({
      useMockAuth: () => ({
        session: {
          userId: "live-stu-uuid",
          role: "student",
          authMode: "supabase",
          identifier: "99LIVE001",
          name: "Live Verified Student",
          email: "live@institution.edu",
          department: "Computer Science & Engineering",
          batch: "2026-2030",
        },
        loading: false,
        previewAuthEnabled: false,
        updateSessionProfile: vi.fn(),
        changePassword: vi.fn(),
        signOutMock: vi.fn(),
      }),
    }));
    vi.doMock("@/context/NotificationContext", () => ({
      useNotifications: () => ({
        items: [],
        totalCount: 0,
        unreadCount: 0,
        hasMore: false,
        loading: false,
        loadingMore: false,
        error: null,
        actionError: null,
        realtimeStatus: "SUBSCRIBED",
        isLiveBackendActive: true,
        preferences: {
          pushEnabled: false,
          websiteSoundEnabled: false,
          pushCategories: {},
        },
        preferencesLoading: false,
        preferencesSaving: false,
        preferencesError: null,
        refresh: vi.fn(),
        loadMore: vi.fn(),
        markRead: vi.fn(),
        markAllRead: vi.fn(),
        savePreferences: vi.fn(),
        clearActionError: vi.fn(),
        resolveTargetPath: () => "/notifications",
        pushSupport: { supported: false, reason: "Test" },
        pushDevices: [],
        pushDevicesLoading: false,
        pushActionBusy: false,
        pushError: null,
        pushStatusMessage: null,
        currentDeviceRegistered: false,
        currentDeviceSubscriptionId: null,
        refreshPushDevices: vi.fn(),
        enableThisDevicePush: vi.fn(),
        disableThisDevicePush: vi.fn(),
        deactivateDeviceSubscription: vi.fn(),
      }),
    }));
    vi.doMock("@/hooks/usePortalQuery", () => ({
      usePortalQuery: () => ({
        data: null,
        loading: false,
        error: null,
        reload: vi.fn(),
      }),
    }));
    vi.doMock("@/lib/supabase", () => ({
      isPreviewAuthEnabled: () => false,
      isSupabaseConfigured: () => true,
      getSupabaseClient: () => null,
      checkSupabaseConnectivity: async () => ({
        configured: true,
        reachable: true,
        message: "OK",
      }),
    }));

    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { SgiGrowthPage } = await import("@/features/student/sgi-growth/SgiGrowthPage");
    const { CalendarPage } = await import("@/features/student/calendar/CalendarPage");
    const { AttendancePage } = await import("@/features/student/attendance/AttendancePage");

    const renderPage = (el: React.ReactElement) =>
      renderToStaticMarkup(
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(MemoryRouter, null, el)
        )
      );

    for (const PageComponent of [SgiGrowthPage, CalendarPage, AttendancePage]) {
      const html = renderPage(React.createElement(PageComponent));
      expect(html).not.toContain("22CSE048");
      expect(html).not.toContain("Dr. Rajeshwari");
      expect(html).not.toContain("MTR-CSE-014");
      expect(html).not.toContain("Mock Placement Drive");
    }

    vi.resetModules();
  }, 15000);

  it("ensures GitHub readiness files (.gitignore and README.md) protect local secrets and temp CLI metadata", () => {
    const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
    expect(gitignore).toContain(".env");
    expect(gitignore).toContain(".env.*");
    expect(gitignore).toContain("*.local");
    expect(gitignore).toContain("supabase/.temp/");
    expect(gitignore).toContain("sgi-local-migrations.zip");

    const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("VITE_SUPABASE_URL");
    expect(readme).toContain("VITE_SUPABASE_PUBLISHABLE_KEY");
    expect(readme).not.toContain("bvfpgystfrrpivjishza"); // Keep README generic/template-safe unless documented elsewhere
  });

  it("removes Sample login buttons, Development Preview divider, and Preview signup labels from LoginPage and MockAuthContext", async () => {
    const loginSrc = fs.readFileSync(path.join(ROOT, "src/features/auth/LoginPage.tsx"), "utf8");
    const mockAuthSrc = fs.readFileSync(path.join(ROOT, "src/context/MockAuthContext.tsx"), "utf8");
    const signupSrc = fs.readFileSync(path.join(ROOT, "src/features/auth/SignupPage.tsx"), "utf8");

    for (const forbidden of [
      "Sample Student",
      "Sample Mentor",
      "Sample Admin",
      "Development Preview",
      "handleDemoRole",
      "signInDemoStudent",
      "signInDemoMentor",
      "signInDemoAdmin",
      "Account (Preview)",
    ]) {
      expect(loginSrc).not.toContain(forbidden);
      expect(mockAuthSrc).not.toContain(forbidden);
      expect(signupSrc).not.toContain(forbidden);
    }

    expect(loginSrc).toContain("Create Student Account");
    expect(loginSrc).toContain('to="/signup"');
    expect(signupSrc).toContain("submitLiveStudentRegistration");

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
        signInMock: vi.fn(),
        updateSessionProfile: vi.fn(),
        changePassword: vi.fn(),
        signOutMock: vi.fn(),
      }),
    }));

    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { LoginPage } = await import("@/features/auth/LoginPage");

    const studentHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(MemoryRouter, null, React.createElement(LoginPage, { defaultRole: "student" }))
      )
    );
    expect(studentHtml).toContain("Sign in as Student");
    expect(studentHtml).toContain("Forgot password?");
    expect(studentHtml).toContain("Keep me signed in");
    expect(studentHtml).toContain("Create Student Account");
    expect(studentHtml).toContain('href="/signup"');
    expect(studentHtml).not.toContain("Sample Student");
    expect(studentHtml).not.toContain("Sample Mentor");
    expect(studentHtml).not.toContain("Sample Admin");
    expect(studentHtml).not.toContain("Development Preview");
    expect(studentHtml).not.toContain("(Preview)");

    const mentorHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(MemoryRouter, null, React.createElement(LoginPage, { defaultRole: "mentor" }))
      )
    );
    expect(mentorHtml).toContain("Sign in as Mentor");
    expect(mentorHtml).not.toContain("Sample Mentor");
    expect(mentorHtml).not.toContain("Create Mentor Account");

    vi.resetModules();
  });

  it("routes root recovery callbacks and errors to /reset-password instead of /login", async () => {
    const { resolveRootRedirectTarget } = await import("@/App");

    expect(resolveRootRedirectTarget("", "")).toBe("/login");
    expect(resolveRootRedirectTarget("?tab=overview", "")).toBe("/login");
    expect(
      resolveRootRedirectTarget("", "#access_token=abc&refresh_token=def&type=recovery")
    ).toBe("/reset-password#access_token=abc&refresh_token=def&type=recovery");
    expect(
      resolveRootRedirectTarget("?code=pkce-code-123", "")
    ).toBe("/reset-password?code=pkce-code-123");
    expect(
      resolveRootRedirectTarget(
        "?token_hash=tok123&type=recovery",
        ""
      )
    ).toBe("/reset-password?token_hash=tok123&type=recovery");
    expect(
      resolveRootRedirectTarget(
        "",
        "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid"
      )
    ).toBe(
      "/reset-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid"
    );
  });

  it("exposes clear Student Self-Registration discovery & helper copy on AdminSettingsPage without duplicating controls", () => {
    const settingsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/settings/AdminSettingsPage.tsx"),
      "utf8"
    );
    const serviceSrc = fs.readFileSync(
      path.join(ROOT, "src/services/adminSupabaseService.ts"),
      "utf8"
    );

    expect(settingsSrc).toContain("Allow Student Self-Registration");
    expect(settingsSrc).not.toContain("Allow Student/Mentor Self-Registration");
    expect(settingsSrc).toContain("Mentor/Admin approval and Turnstile verification remain enforced server-side");
    expect(settingsSrc).toContain("Student Self-Registration Policy");
    expect(settingsSrc).toContain("Configure in Security &amp; Limits");
    expect(settingsSrc).toContain("bundle.telemetryWarnings");
    expect(settingsSrc.match(/id="allow-student-self-registration"/g)?.length).toBe(1);
    expect(serviceSrc).toContain('"SYSTEM_SETTINGS"');
    expect(serviceSrc).toContain("requireMentorApprovalForRegistration");
    expect(serviceSrc).toContain("requireTurnstileForRegistration");
  });

  it("omits manual semester input on Student Signup and hides Year/Section for Mentor/Admin account creation", async () => {
    const signupSrc = fs.readFileSync(
      path.join(ROOT, "src/features/auth/SignupPage.tsx"),
      "utf8"
    );
    const adminUsersSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/users/AdminUsersPage.tsx"),
      "utf8"
    );

    expect(signupSrc).not.toContain("Semester (1-8)");
    expect(adminUsersSrc).toContain('formRole === "student"');
    expect(adminUsersSrc).toContain("{editingUser && (");
    expect(adminUsersSrc).not.toMatch(/setFormSem\(5\)/);

    vi.resetModules();
    const { ThemeProvider } = await import("@/context/ThemeContext");
    const { SignupPage } = await import("@/features/auth/SignupPage");

    const signupHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(MemoryRouter, null, React.createElement(SignupPage, { defaultRole: "student" }))
      )
    );
    expect(signupHtml).toContain("Batch No *");
    expect(signupHtml).toContain("Year Label *");
    expect(signupHtml).not.toContain("Semester (1-8)");
  });

  it("enforces Academic Year -> Batch -> Semester hierarchy and blocks SGI, SAP & Attendance without an OPEN batch semester", () => {
    const adminUsersSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/users/AdminUsersPage.tsx"),
      "utf8"
    );
    const adminAcademicsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/academics/AdminAcademicsPage.tsx"),
      "utf8"
    );
    const academicsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    const semDetailSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    const sapSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/achievements/SapStudentSection.tsx"),
      "utf8"
    );
    const stuAttSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/attendance/AttendancePage.tsx"),
      "utf8"
    );
    const mentorAttSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/attendance/MentorAttendancePage.tsx"),
      "utf8"
    );
    const migration0026 = fs.readFileSync(
      path.join(
        ROOT,
        "supabase/migrations/202612060026_hierarchy_prerequisites_and_semester_gating.sql"
      ),
      "utf8"
    );

    // 1. Batch creation requires Academic Year and omits Semester No input
    expect(adminUsersSrc).not.toContain("newBatchSem");
    expect(adminUsersSrc).not.toContain("Current Semester");
    expect(adminUsersSrc).toContain("academicYears.length === 0");

    // 2. Semester creation requires Batch, links Batch/AY/Department, fetches dates, closes manually
    expect(adminAcademicsSrc).toContain('aria-label="Semester batch"');
    expect(adminAcademicsSrc).toContain("bundle.batches.length === 0");
    expect(adminAcademicsSrc).toContain("setSemStart(matchedYear.startDate)");
    expect(adminAcademicsSrc).toContain("setSemEnd(matchedYear.endDate)");
    expect(adminAcademicsSrc).toContain("semesters never auto-close by date");

    // 3. Student SGI, SAP, and Attendance + Mentor Attendance enforce OPEN batch semester gate
    expect(academicsSrc).toContain("openBatchSemesters");
    expect(academicsSrc).toContain("canSubmitLiveRegistration");
    expect(semDetailSrc).toContain("registrationBlockedBySemester");
    expect(sapSrc).toContain("hasOpenSemester");
    expect(stuAttSrc).toContain("hasOpenSemester");
    expect(mentorAttSrc).toContain("activeOpenSemester");

    // 4. Forward-only Migration 0026 enforces all prerequisites & gates in PostgreSQL
    expect(migration0026).toContain("trg_enforce_batch_academic_year");
    expect(migration0026).toContain("trg_enforce_semester_batch_link");
    expect(migration0026).toContain("trg_enforce_od_request_open_semester");
    expect(migration0026).toContain("trg_enforce_sap_open_semester");
    expect(migration0026).toContain("CREATE OR REPLACE FUNCTION public.register_student_semester");
    expect(migration0026).toContain("CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session");
    expect(migration0026).toContain("SET search_path = pg_catalog, public, pg_temp");

    // 5. Migration 0027 provides live SAP write RPCs linked to Admin semesters & removes ReadOnlyPreviewBanner from live SAP
    const migration0027 = fs.readFileSync(
      path.join(
        ROOT,
        "supabase/migrations/202612060027_live_sap_write_rpcs_and_semester_link.sql"
      ),
      "utf8"
    );
    expect(migration0027).toContain("CREATE OR REPLACE FUNCTION public.submit_student_sap_activity");
    expect(migration0027).toContain("CREATE OR REPLACE FUNCTION public.respond_sap_clarification");
    expect(migration0027).toContain("CREATE OR REPLACE FUNCTION public.decide_sap_submission");
    expect(migration0027).toContain("FROM public.semesters s");
    expect(migration0027).toContain("SET search_path = pg_catalog, public, pg_temp");

    expect(sapSrc).not.toContain("until a dedicated SAP write RPC is enabled");
    expect(sapSrc).toContain("submitLiveSapActivity");
    expect(sapSrc).toContain("respondLiveSapClarification");

    const mentorSapSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/sap/MentorSapPage.tsx"),
      "utf8"
    );
    expect(mentorSapSrc).not.toContain("until dedicated SAP write RPCs are added");
    expect(mentorSapSrc).toContain("decideLiveSapSubmission");

    const adminSapSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/sap/AdminSapPage.tsx"),
      "utf8"
    );
    expect(adminSapSrc).not.toContain("until dedicated Supabase SAP governance RPCs are implemented");
    expect(adminSapSrc).toContain("createSemesterInDb");
    expect(adminSapSrc).toContain("updateSemesterStatusInDb");
  });

  it("enforces 14-hour attendance auto-lock and Admin-only unlock across Migration 0028, Mentor UI, and Admin UI", () => {
    const migration0028 = fs.readFileSync(
      path.join(
        ROOT,
        "supabase/migrations/202612060028_attendance_14h_autolock_and_admin_unlock.sql"
      ),
      "utf8"
    );
    expect(migration0028).toContain("ADD COLUMN IF NOT EXISTS auto_lock_at timestamptz");
    expect(migration0028).toContain("interval '14 hours'");
    expect(migration0028).toContain("CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session(");
    expect(migration0028).toContain("CREATE OR REPLACE FUNCTION public.admin_set_attendance_session_lock(");
    expect(migration0028).toContain("v_admin.role <> 'admin'");
    expect(migration0028).toContain("CREATE OR REPLACE FUNCTION public.auto_lock_expired_attendance_sessions()");
    expect(migration0028).toContain("GRANT EXECUTE ON FUNCTION public.auto_lock_expired_attendance_sessions()\n  TO service_role;");
    expect(migration0028).toContain("GRANT EXECUTE ON FUNCTION public.admin_set_attendance_session_lock(uuid, boolean, text)\n  TO authenticated;");
    expect(migration0028).toContain("ATTENDANCE_SESSION_UNLOCKED");
    expect(migration0028).toContain("ATTENDANCE_SESSION_AUTO_LOCKED");

    const mentorAttSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/attendance/MentorAttendancePage.tsx"),
      "utf8"
    );
    expect(mentorAttSrc).toContain("resolveEffectiveAttendanceSessionLock");
    expect(mentorAttSrc).toContain("Lock session immediately after saving");
    expect(mentorAttSrc).toContain("locks automatically after 14 hours");

    const adminAttSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/attendance/AdminAttendancePage.tsx"),
      "utf8"
    );
    expect(adminAttSrc).toContain("adminSetLiveAttendanceSessionLockRpc");
    expect(adminAttSrc).toContain("Unlock Attendance Session (Admin Only)");
    expect(adminAttSrc).toContain("Mandatory Governance Reason");

    // 6. Migration 0029 + live parity tabs across Student, Mentor, and Admin Attendance
    const migration0029 = fs.readFileSync(
      path.join(
        ROOT,
        "supabase/migrations/202612060029_live_attendance_timetable_calendar_corrections.sql"
      ),
      "utf8"
    );
    expect(migration0029).toContain("CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable");
    expect(migration0029).toContain("CREATE TABLE IF NOT EXISTS public.attendance_daily_alterations");
    expect(migration0029).toContain("CREATE TABLE IF NOT EXISTS public.attendance_calendar_rules");
    expect(migration0029).toContain("CREATE TABLE IF NOT EXISTS public.attendance_correction_requests");
    expect(migration0029).toContain("CREATE OR REPLACE FUNCTION public.upsert_live_weekly_timetable_slot");
    expect(migration0029).toContain("CREATE OR REPLACE FUNCTION public.publish_live_attendance_alteration");
    expect(migration0029).toContain("CREATE OR REPLACE FUNCTION public.admin_upsert_attendance_calendar_rule");
    expect(migration0029).toContain("CREATE OR REPLACE FUNCTION public.mentor_submit_attendance_correction_request");
    expect(migration0029).toContain("CREATE OR REPLACE FUNCTION public.admin_decide_attendance_correction");

    const stuAttSrc2 = fs.readFileSync(
      path.join(ROOT, "src/features/student/attendance/AttendancePage.tsx"),
      "utf8"
    );
    expect(stuAttSrc2).not.toContain("Weekly timetable is not configured in live database");
    expect(stuAttSrc2).toContain("liveDailySchedule");
    expect(stuAttSrc2).toContain("liveWeeklyTimetable");

    expect(mentorAttSrc).toContain("upsertLiveWeeklyTimetableSlotRpc");
    expect(mentorAttSrc).toContain("publishLiveAttendanceAlterationRpc");
    expect(mentorAttSrc).toContain("submitLiveAttendanceCorrectionRpc");

    expect(adminAttSrc).toContain("exportLiveCsvReport");
    expect(adminAttSrc).toContain("decideLiveAttendanceCorrectionRpc");
    expect(adminAttSrc).toContain("adminUpsertLiveCalendarRuleRpc");

    // 7. Migration 0030 aligns H1-H7 weekly timetable, H8-H10 date-only extra hours, Sunday one-off timetables, and attendance-only subjects
    const migration0030 = fs.readFileSync(
      path.join(
        ROOT,
        "supabase/migrations/202612060030_attendance_h1_h7_extra_hours_sunday_and_att_only_subjects.sql"
      ),
      "utf8"
    );
    expect(migration0030).toContain("ADD COLUMN IF NOT EXISTS attendance_only boolean");
    expect(migration0030).toContain("CREATE OR REPLACE FUNCTION public.mentor_or_admin_create_attendance_only_subject");
    expect(migration0030).toContain("COALESCE(subj.attendance_only, FALSE) = FALSE");
    expect(migration0030).toContain("CHECK (period_no BETWEEN 1 AND 7)");
    expect(migration0030).toContain("CHECK (period_no BETWEEN 1 AND 10)");
    expect(mentorAttSrc).toContain("WEEKLY_ATTENDANCE_TIME_SLOTS");
    expect(mentorAttSrc).toContain("EXTRA_ATTENDANCE_TIME_SLOTS");
    expect(mentorAttSrc).toContain("createLiveAttendanceOnlySubjectRpc");
    expect(mentorAttSrc).toContain("Create Sunday Timetable Hour");
    expect(mentorAttSrc).toContain("Add Extra Hour (After H7)");
  });
});
