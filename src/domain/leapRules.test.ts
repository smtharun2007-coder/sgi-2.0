import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertRegistrationPermitted,
  assertSessionDateWithinActivityDates,
  closeRegistrationWindowManually,
  computeRegistrationWindowStatus,
  createRegistrationWindow,
  decideModificationRequest,
  doesLeapSessionMatchProgramme,
  extractActivityDateBounds,
  formatCountdownRemaining,
  groupLeapSessionsByProgramme,
  isStudentEnrolledInLeap,
  reopenRegistrationWindow,
  requestApplicationModification,
  submitAndLockApplication,
  updateApprovedCodingProfilesOnly,
  validateCodingUrlStrict,
} from "./leapRules";
import {
  leapGovernanceService,
  resetLeapStoreForTests,
  setServerClockOffsetForVerification,
} from "@/services/leapGovernanceStore";

const BASE_MS = Date.UTC(2026, 11, 5, 12, 0, 0); // 2026-12-05T12:00:00Z
const HOUR_MS = 3600 * 1000;

describe("LEAP Registration Deadlines & Auto-Closure Rules", () => {
  it("computes UPCOMING -> OPEN -> CLOSED states deterministically from server timestamps", () => {
    const win = createRegistrationWindow({
      id: "WIN-1",
      title: "Cohort Cycle",
      targetType: "ENROLLMENT",
      batchNo: "11TCS20",
      openingAt: new Date(BASE_MS + HOUR_MS).toISOString(),
      closingAt: new Date(BASE_MS + 5 * HOUR_MS).toISOString(),
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      nowMs: BASE_MS,
    });

    expect(computeRegistrationWindowStatus(win, BASE_MS)).toBe("UPCOMING");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 2 * HOUR_MS)).toBe("OPEN");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 5 * HOUR_MS)).toBe("CLOSED");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 6 * HOUR_MS)).toBe("CLOSED");
    expect(formatCountdownRemaining(win.closingAt, BASE_MS + 5 * HOUR_MS)).toContain(
      "Deadline reached"
    );
  });

  it("rejects creating windows where closing deadline is before or equal to opening time", () => {
    expect(() =>
      createRegistrationWindow({
        id: "WIN-BAD",
        title: "Invalid Window",
        targetType: "ACTIVITY",
        batchNo: "11TCS20",
        openingAt: new Date(BASE_MS + 3 * HOUR_MS).toISOString(),
        closingAt: new Date(BASE_MS + 2 * HOUR_MS).toISOString(),
        actorId: "ADMIN-001",
        actorRole: "admin",
        nowMs: BASE_MS,
      })
    ).toThrow(/strictly later/i);
  });

  it("prevents submissions, activity registrations, and status cancellations after closure", () => {
    resetLeapStoreForTests(BASE_MS);
    // Test expired activity MLA-3 in initial store
    expect(() =>
      leapGovernanceService.registerForActivity({
        activityId: "MLA-3",
        studentRoll: "22CSE031",
      })
    ).toThrow(/CLOSED/i);

    expect(() =>
      leapGovernanceService.cancelActivityRegistration({
        activityId: "MLA-3",
        studentRoll: "22CSE048",
      })
    ).toThrow(/CLOSED/i);

    // Advance server clock beyond enrollment window closing (+6 days)
    setServerClockOffsetForVerification(10 * 24 * HOUR_MS);
    expect(leapGovernanceService.getWindowStatus("LRW-ENROLL-2026")).toBe("CLOSED");
    expect(() =>
      leapGovernanceService.submitStudentApplication({
        studentRoll: "22CSE099",
        studentName: "Fresh Student",
        batchNo: "11TCS20",
        windowId: "LRW-ENROLL-2026",
        fields: {
          willing: "YES",
          mentorId: "MTR-CSE-014",
          mentorName: "Dr. Meenakshi Sundaram",
          leetcodeUrl: "https://leetcode.com/u/fresh99",
          hackerrankUrl: "https://www.hackerrank.com/profile/fresh99",
        },
        declarationAccepted: true,
      })
    ).toThrow(/CLOSED/i);
  });

  it("forbids silent reopening and requires Mentor/Admin authorization + mandatory audit reason", () => {
    const win = createRegistrationWindow({
      id: "WIN-REOPEN",
      title: "Mock Event",
      targetType: "ACTIVITY",
      batchNo: "11TCS20",
      openingAt: new Date(BASE_MS - 10 * HOUR_MS).toISOString(),
      closingAt: new Date(BASE_MS - 1 * HOUR_MS).toISOString(),
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      nowMs: BASE_MS - 12 * HOUR_MS,
    });

    // Student cannot reopen
    expect(() =>
      reopenRegistrationWindow(win, {
        actorId: "22CSE048",
        actorRole: "student",
        newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
        reason: "Need extension",
        nowMs: BASE_MS,
      })
    ).toThrow(/Unauthorized/i);

    // Blank reason rejected
    expect(() =>
      reopenRegistrationWindow(win, {
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
        reason: "   ",
        nowMs: BASE_MS,
      })
    ).toThrow(/mandatory/i);

    // Valid authorized reopen creates audit trail
    const reopened = reopenRegistrationWindow(win, {
      actorId: "ADMIN-001",
      actorRole: "admin",
      newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
      reason: "Extended for university symposium participants.",
      nowMs: BASE_MS,
    });
    expect(reopened.reopenedCount).toBe(1);
    expect(reopened.auditHistory[0].action).toBe("REOPENED");
    expect(reopened.auditHistory[0].actorId).toBe("ADMIN-001");
    expect(computeRegistrationWindowStatus(reopened, BASE_MS)).toBe("OPEN");

    const closed = closeRegistrationWindowManually(reopened, {
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      reason: "Seats filled.",
      nowMs: BASE_MS + 1000,
    });
    expect(computeRegistrationWindowStatus(closed, BASE_MS + 2000)).toBe("CLOSED");
    expect(() => assertRegistrationPermitted(closed, BASE_MS + 2000)).toThrow(/CLOSED/i);
  });
});

describe("LEAP Application Lock & Mentor Modification Approval Rules", () => {
  const openWin = createRegistrationWindow({
    id: "WIN-APP",
    title: "Cohort Cycle",
    targetType: "ENROLLMENT",
    batchNo: "11TCS20",
    openingAt: new Date(BASE_MS - 24 * HOUR_MS).toISOString(),
    closingAt: new Date(BASE_MS + 72 * HOUR_MS).toISOString(),
    actorId: "MTR-CSE-014",
    actorRole: "mentor",
    nowMs: BASE_MS - 24 * HOUR_MS,
  });

  const draftApp = {
    id: "LA-TEST",
    studentRoll: "22CSE088",
    studentName: "Test Student",
    batchNo: "11TCS20",
    windowId: openWin.id,
    enrollmentDecision: "NOT_SUBMITTED" as const,
    lifecycleState: "DRAFT" as const,
    isLocked: false,
    editableFieldsUnlocked: [],
    fields: {
      willing: "YES" as const,
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      leetcodeUrl: "https://leetcode.com/u/test88",
      hackerrankUrl: "https://www.hackerrank.com/profile/test88",
    },
    declarationAccepted: true,
    modificationRequests: [],
    history: [],
  };

  it("enforces strict https/http domain checks on coding profile URLs", () => {
    expect(validateCodingUrlStrict("https://leetcode.com/u/demo", "leetcode.com", true)).toBe(
      true
    );
    expect(validateCodingUrlStrict("javascript:alert(1)", "leetcode.com", true)).toBe(false);
    expect(validateCodingUrlStrict("https://evil.com/leetcode.com", "leetcode.com", true)).toBe(
      false
    );
  });

  it("locks application & coding profiles immediately upon submit and blocks direct bypass edits", () => {
    const submitted = submitAndLockApplication(draftApp, openWin, {
      actorRoll: "22CSE088",
      fields: draftApp.fields,
      declarationAccepted: true,
      nowMs: BASE_MS,
    });

    expect(submitted.isLocked).toBe(true);
    expect(submitted.lifecycleState).toBe("LOCKED");
    expect(submitted.enrollmentDecision).toBe("PENDING");
    expect(submitted.history[0].action).toBe("SUBMITTED_LOCKED");

    // Student cannot directly replace, withdraw (NO), or edit coding URLs
    expect(() =>
      submitAndLockApplication(submitted, openWin, {
        actorRoll: "22CSE088",
        fields: { ...submitted.fields, willing: "NO" },
        declarationAccepted: true,
        nowMs: BASE_MS + 1000,
      })
    ).toThrow(/LOCKED/i);

    expect(() =>
      updateApprovedCodingProfilesOnly(submitted, openWin, {
        actorRoll: "22CSE088",
        leetcodeUrl: "https://leetcode.com/u/hijacked",
        hackerrankUrl: submitted.fields.hackerrankUrl,
        nowMs: BASE_MS + 1000,
      })
    ).toThrow(/LOCKED/i);
  });

  it("preserves original values on Rejected modification and unlocks only permitted fields on Approved modification", () => {
    const submitted = submitAndLockApplication(draftApp, openWin, {
      actorRoll: "22CSE088",
      fields: draftApp.fields,
      declarationAccepted: true,
      nowMs: BASE_MS,
    });

    // Request modification to LeetCode URL only
    const requested = requestApplicationModification(submitted, {
      studentRoll: "22CSE088",
      reason: "Changed LeetCode handle",
      requestedChanges: { leetcodeUrl: "https://leetcode.com/u/test88_new" },
      allowedFields: ["leetcodeUrl"],
      nowMs: BASE_MS + 2000,
    });
    expect(requested.lifecycleState).toBe("MODIFICATION_REQUESTED");
    expect(requested.isLocked).toBe(true);
    const reqId = requested.modificationRequests[0].id;

    // Mentor Rejects without remarks -> throws
    expect(() =>
      decideModificationRequest(requested, {
        requestId: reqId,
        decision: "REJECTED",
        mentorId: "MTR-CSE-014",
        mentorName: "Dr. Meenakshi Sundaram",
        remarks: "",
        nowMs: BASE_MS + 3000,
      })
    ).toThrow(/mandatory/i);

    // Mentor Rejects with reason -> original submitted application stays untouched & locked
    const rejected = decideModificationRequest(requested, {
      requestId: reqId,
      decision: "REJECTED",
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      remarks: "Handle ownership mismatch.",
      nowMs: BASE_MS + 3000,
    });
    expect(rejected.lifecycleState).toBe("REJECTED");
    expect(rejected.isLocked).toBe(true);
    expect(rejected.fields.leetcodeUrl).toBe("https://leetcode.com/u/test88");

    // Student submits second request -> Mentor Approves
    const requestedAgain = requestApplicationModification(rejected, {
      studentRoll: "22CSE088",
      reason: "Verified ownership with screenshot.",
      requestedChanges: { leetcodeUrl: "https://leetcode.com/u/test88_new" },
      allowedFields: ["leetcodeUrl"],
      nowMs: BASE_MS + 4000,
    });
    const reqId2 = requestedAgain.modificationRequests[0].id;
    const approved = decideModificationRequest(requestedAgain, {
      requestId: reqId2,
      decision: "APPROVED",
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      remarks: "Verified, approved leetcodeUrl edit.",
      nowMs: BASE_MS + 5000,
    });

    expect(approved.lifecycleState).toBe("APPROVED");
    expect(approved.isLocked).toBe(false);
    expect(approved.editableFieldsUnlocked).toEqual(["leetcodeUrl"]);

    // Attempting to change an unapproved field ("willing") while APPROVED is blocked!
    expect(() =>
      submitAndLockApplication(approved, openWin, {
        actorRoll: "22CSE088",
        fields: {
          ...approved.fields,
          willing: "NO",
          leetcodeUrl: "https://leetcode.com/u/test88_new",
        },
        declarationAccepted: true,
        nowMs: BASE_MS + 6000,
      })
    ).toThrow(/not approved for modification/i);

    // Updating ONLY approved field succeeds and immediately re-locks application!
    const relocked = submitAndLockApplication(approved, openWin, {
      actorRoll: "22CSE088",
      fields: {
        ...approved.fields,
        leetcodeUrl: "https://leetcode.com/u/test88_new",
      },
      declarationAccepted: true,
      nowMs: BASE_MS + 7000,
    });
    expect(relocked.isLocked).toBe(true);
    expect(relocked.lifecycleState).toBe("LOCKED");
    expect(relocked.fields.leetcodeUrl).toBe("https://leetcode.com/u/test88_new");
    expect(relocked.history[0].action).toBe("MODIFIED_AND_RELOCKED");
  });
});

describe("Migration 0022 — Live LEAP Events, Sessions, Attendance & Mock Tests", () => {
  it("enforces RLS, RPC-only writes, cohort authorization, and search_path safety in Migration 0022 SQL", () => {
    const sql0022 = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/202612060022_leap_events_sessions_attendance_and_tests.sql"),
      "utf8"
    );

    for (const tbl of [
      "public.leap_programmes",
      "public.leap_training_sessions",
      "public.leap_session_attendance",
      "public.leap_activities",
      "public.leap_mock_tests",
      "public.leap_mock_test_results",
    ]) {
      expect(sql0022).toContain(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`);
      expect(sql0022).toContain(tbl);
    }

    expect(sql0022).toContain("REVOKE ALL ON TABLE");
    expect(sql0022).toContain("GRANT SELECT ON TABLE");
    expect(sql0022).toContain("public.assert_leap_window_authority");
    expect(sql0022).toContain("v_stu.assigned_mentor_id IS DISTINCT FROM auth.uid()");
    expect(sql0022).toContain("Cannot mark attendance for a % LEAP session.");
    expect(sql0022).toContain("SET search_path = pg_catalog, public, pg_temp");

    for (const fn of [
      "create_leap_programme",
      "create_leap_training_session",
      "update_leap_training_session_status",
      "save_leap_session_attendance",
      "create_leap_activity_with_window",
      "create_leap_mock_test",
      "save_leap_mock_test_results",
    ]) {
      expect(sql0022).toContain(`CREATE OR REPLACE FUNCTION public.${fn}`);
      expect(sql0022).toContain(`REVOKE ALL ON FUNCTION public.${fn}`);
      expect(sql0022).toContain(`GRANT EXECUTE ON FUNCTION public.${fn}`);
    }
  });

  it("loads live Mentor LEAP programmes, activities, sessions, attendance & mock tests, invokes RPCs, and degrades gracefully if Migration 0022 is pending", async () => {
    vi.resetModules();
    const rpcCalls: Array<{ fn: string; params?: Record<string, unknown> }> = [];

    const mockData: Record<string, any[]> = {
      profiles: [
        { id: "stu-1", roll_no: "25CSR000", identifier: "25CSR000", name: "Student One", batch_no: "11TCS20" },
      ],
      batches: [{ batch_no: "11TCS20" }],
      leap_registration_windows: [
        {
          id: "win-act-1",
          title: "Cloud Bootcamp",
          target_type: "ACTIVITY",
          activity_id: "ACT-CLOUD01",
          batch_no: "11TCS20",
          opening_at: "2026-12-09T00:00:00.000Z",
          closing_at: "2026-12-20T00:00:00.000Z",
          created_by: "mentor-1",
          created_role: "mentor",
          created_at: "2026-12-09T00:00:00.000Z",
          reopened_count: 0,
        },
      ],
      leap_registration_audit_logs: [],
      leap_applications: [],
      leap_application_modification_requests: [],
      leap_application_history: [],
      leap_programmes: [
        {
          id: "prog-1",
          title: "DSA Sprint",
          category: "Technical",
          batch_no: "11TCS20",
          coordinator_name: "Dr. Karthik",
          eligibility: "All Enrolled",
          status: "ACTIVE",
        },
      ],
      leap_training_sessions: [
        {
          id: "sess-1",
          programme_id: "prog-1",
          session_number: 1,
          batch_no: "11TCS20",
          track: "DSA Sprint",
          title: "Dynamic Programming Basics",
          session_date: "2026-12-12",
          time_label: "03:30 PM",
          venue: "Lab 302",
          status: "CONDUCTED",
          status_reason: null,
        },
      ],
      leap_session_attendance: [
        { session_id: "sess-1", student_id: "stu-1", mark_status: "PRESENT" },
      ],
      leap_activities: [
        {
          id: "act-1",
          window_id: "win-act-1",
          activity_code: "ACT-CLOUD01",
          title: "Cloud Bootcamp",
          activity_type: "WORKSHOP",
          batch_no: "11TCS20",
          event_date_label: "2026-12-15 · 10:00 AM",
          venue: "Auditorium",
          description: "Hands-on cloud workshop",
        },
      ],
      leap_activity_registrations: [
        { activity_id: "ACT-CLOUD01", window_id: "win-act-1", student_id: "stu-1", registered_at: "2026-12-10T09:00:00.000Z" },
      ],
      leap_mock_tests: [
        {
          id: "test-1",
          title: "System Design Mock #1",
          batch_no: "11TCS20",
          test_date: "2026-12-18",
          duration: "90 mins",
          max_marks: 100,
          status: "PUBLISHED",
        },
      ],
      leap_mock_test_results: [
        { test_id: "test-1", student_id: "stu-1", scored_marks: 84, is_absent: false, remarks: "Strong design" },
      ],
    };

    const makeQuery = (table: string, pendingSchema: boolean) => {
      const missingNewTables = new Set([
        "leap_programmes",
        "leap_training_sessions",
        "leap_session_attendance",
        "leap_activities",
        "leap_mock_tests",
        "leap_mock_test_results",
      ]);
      const q: any = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: mockData[table]?.[0] ?? null, error: null }),
        single: async () => ({ data: { batch_no: "11TCS20", assigned_mentor_id: "mentor-1" }, error: null }),
        then: (resolve: (res: { data: any; error: any }) => void) => {
          if (pendingSchema && missingNewTables.has(table)) {
            resolve({
              data: null,
              error: { code: "42P01", message: `relation "public.${table}" does not exist` },
            });
            return;
          }
          resolve({ data: mockData[table] ?? [], error: null });
        },
      };
      return q;
    };

    let simulatePendingMigration = false;
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => ({
        from: (table: string) => makeQuery(table, simulatePendingMigration),
        rpc: async (fn: string, params?: Record<string, unknown>) => {
          rpcCalls.push({ fn, params });
          return { data: {}, error: null };
        },
      }),
    }));
    vi.doMock("@/services/profileMediaService", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/services/profileMediaService")>();
      return {
        ...actual,
        fetchLiveStudentAndMentorIdentity: async () => ({
          student: null,
          mentor: { name: "Dr. Karthik", mentorCode: "MTG000" },
        }),
      };
    });

    try {
      const roleSvc = await import("@/services/liveRolePortalService");
      const stuSvc = await import("@/services/liveStudentPortalService");

      const roleBundle = await roleSvc.fetchLiveRoleLeapBundle({
        userId: "mentor-1",
        role: "mentor",
        identifier: "MTG000",
        name: "Dr. Karthik",
        department: "CSE",
        batch: "11TCS20",
        authMode: "supabase",
      });

      expect(roleBundle.modulesAvailable).toBe(true);
      expect(roleBundle.programmes).toHaveLength(1);
      expect(roleBundle.sessions[0]).toMatchObject({
        title: "Dynamic Programming Basics",
        status: "CONDUCTED",
        presentCount: 1,
        absentCount: 0,
      });
      expect(roleBundle.activities[0].registeredStudents[0].rollNo).toBe("25CSR000");
      expect(roleBundle.mockTests[0].resultsByStudentId["stu-1"]).toMatchObject({
        scoredMarks: 84,
        isAbsent: false,
      });

      await roleSvc.createLiveLeapActivityWithWindowRpc({
        title: "Security Clinic",
        activityType: "MEETING",
        batchNo: "11TCS20",
        eventDateLabel: "2026-12-20 · 02:00 PM",
        venue: "Seminar Hall",
        description: "Cohort clinic",
        openingAt: "2026-12-10T00:00:00.000Z",
        closingAt: "2026-12-19T00:00:00.000Z",
      });
      await roleSvc.saveLiveLeapSessionAttendanceRpc("sess-1", [
        { studentId: "stu-1", markStatus: "ABSENT" },
      ]);
      await stuSvc.registerLiveLeapActivityRpc("win-act-1", "ACT-CLOUD01");

      expect(rpcCalls.map((c) => c.fn)).toEqual([
        "create_leap_activity_with_window",
        "save_leap_session_attendance",
        "register_leap_activity",
      ]);

      const stuBundle = await stuSvc.fetchLiveStudentLeapBundle({
        userId: "stu-1",
        role: "student",
        identifier: "25CSR000",
        name: "Student One",
        department: "CSE",
        batch: "11TCS20",
        authMode: "supabase",
      });
      expect(stuBundle.modulesAvailable).toBe(true);
      expect(stuBundle.sessions[0].programmeId).toBe("prog-1");
      expect(stuBundle.programmes[0].sessionsCount).toBe(1);
      expect(stuBundle.sessions[0].attendance).toBe("PRESENT");
      expect(stuBundle.activities[0].registered).toBe(true);
      expect(stuBundle.mockTests[0].scoredMarks).toBe(84);

      // Graceful fallback when Migration 0022 is not yet applied remotely
      simulatePendingMigration = true;
      const pendingRoleBundle = await roleSvc.fetchLiveRoleLeapBundle({
        userId: "mentor-1",
        role: "mentor",
        identifier: "MTG000",
        name: "Dr. Karthik",
        department: "CSE",
        batch: "11TCS20",
        authMode: "supabase",
      });
      expect(pendingRoleBundle.modulesAvailable).toBe(false);
      expect(pendingRoleBundle.windows).toHaveLength(1);
    } finally {
      vi.doUnmock("@/lib/supabase");
      vi.doUnmock("@/services/profileMediaService");
      vi.resetModules();
    }
  });
});

describe("LEAP Programme-Session Grouping & Calendar /leap Routing", () => {
  it("groups sessions under their selected Programme by programmeId and avoids batch cross-contamination on track fallback", () => {
    const programmes = [
      { id: "prog-a", title: "DSA Sprint", batchNo: "11TCS20" },
      { id: "prog-b", title: "DSA Sprint", batchNo: "22CSE" },
      { id: "prog-c", title: "Cloud Bootcamp", batchNo: "11TCS20" },
    ];
    const sessions = [
      { id: "s1", programmeId: "prog-a", track: "Legacy Track Name", batchNo: "11TCS20" },
      { id: "s2", programmeId: null, track: "DSA Sprint", batchNo: "22CSE" },
      { id: "s3", programmeId: null, track: "Unlinked Seminar", batchNo: "11TCS20" },
    ];

    expect(doesLeapSessionMatchProgramme(sessions[0], programmes[0])).toBe(true);
    expect(doesLeapSessionMatchProgramme(sessions[0], programmes[1])).toBe(false);
    expect(doesLeapSessionMatchProgramme(sessions[1], programmes[0])).toBe(false);
    expect(doesLeapSessionMatchProgramme(sessions[1], programmes[1])).toBe(true);

    const grouped = groupLeapSessionsByProgramme(programmes, sessions);
    expect(grouped.groups).toHaveLength(3);
    expect(grouped.groups[0].sessions.map((s) => s.id)).toEqual(["s1"]);
    expect(grouped.groups[1].sessions.map((s) => s.id)).toEqual(["s2"]);
    expect(grouped.groups[2].sessions).toEqual([]);
    expect(grouped.unlinkedSessions.map((s) => s.id)).toEqual(["s3"]);
  });

  it("routes Calendar LEAP events and Dashboard LEAP links to /leap instead of stale /placement route", () => {
    const calendarSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/features/student/calendar/CalendarPage.tsx"),
      "utf8"
    );
    const studentSvcSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/services/liveStudentPortalService.ts"),
      "utf8"
    );
    const appSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/App.tsx"),
      "utf8"
    );
    const mentorCalSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/features/mentor/comms/MentorCalendarAnnouncementsPages.tsx"),
      "utf8"
    );

    expect(calendarSrc).not.toContain('"/placement"');
    expect(calendarSrc).toContain('targetPath: "/leap"');
    expect(studentSvcSrc).not.toContain('"/placement"');
    expect(studentSvcSrc).toContain('targetPath: "/leap"');
    expect(appSrc).toContain('path="/leap"');
    expect(appSrc).toContain('path="/placement"');
    expect(mentorCalSrc).not.toMatch(/map\(\(dayNum\)[\s\S]*useEffect/i);
  });
});

describe("Migration 0024 — Active Batch Semester, LEAP Notifications, PACC Allocation & Manual Semester Close", () => {
  it("enforces Migration 0024 SQL security, PACC tier RPC, LEAP notifications, and batch OPEN semester sync", () => {
    const sql0024 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/202612060024_active_semester_leap_notifications_and_pacc.sql"
      ),
      "utf8"
    );

    expect(sql0024).toContain("ADD COLUMN IF NOT EXISTS leap_tier text");
    expect(sql0024).toContain("IN ('ELITE', 'SUPER', 'ADVANCE')");
    expect(sql0024).toContain("CREATE OR REPLACE FUNCTION public.assign_leap_pacc_tier");
    expect(sql0024).toContain("v_stu.assigned_mentor_id IS DISTINCT FROM v_uid");
    expect(sql0024).toContain("LEAP_PACC_TIER_ASSIGNED");
    expect(sql0024).toContain("GRANT EXECUTE ON FUNCTION public.assign_leap_pacc_tier(uuid, text, text)");

    expect(sql0024).toContain("CREATE OR REPLACE FUNCTION public.tg_semesters_sync_batch_active");
    expect(sql0024).toContain("CREATE TRIGGER trg_semesters_sync_batch_active");

    expect(sql0024).toContain("REVOKE ALL ON FUNCTION public.notify_leap_batch_students");
    expect(sql0024).toContain("'LEAP Updates'");
    expect(sql0024).toContain("'/leap'");
    expect(sql0024).toContain("perform public.notify_leap_batch_students".toLowerCase().replace("perform", "PERFORM"));
    expect(sql0024).toContain("set_config('sgi.bypass_app_lock_rpc', 'false', true)");
  });

  it("resolves student active semester from batch OPEN rows in public.semesters", async () => {
    const { pickActiveBatchSemesterRow } = await import("@/services/profileMediaService");

    const rows = [
      { batch_no: "11TCS20", department: "CSE", semester_no: 4, academic_year_label: "2025 – 2026", status: "CLOSED" },
      { batch_no: "11TCS20", department: "CSE", semester_no: 5, academic_year_label: "2026 – 2027", status: "OPEN" },
      { batch_no: "11TCS20", department: "ECE", semester_no: 6, academic_year_label: "2026 – 2027", status: "OPEN" },
      { batch_no: "22CSE", department: "CSE", semester_no: 3, academic_year_label: "2026 – 2027", status: "OPEN" },
    ];

    expect(pickActiveBatchSemesterRow(rows, "11tcs20", "CSE")).toEqual({
      semesterNo: 5,
      academicYearLabel: "2026 – 2027",
    });
    expect(pickActiveBatchSemesterRow(rows, "22CSE", "CSE")).toEqual({
      semesterNo: 3,
      academicYearLabel: "2026 – 2027",
    });
    expect(pickActiveBatchSemesterRow(rows, "UNKNOWN", "CSE")).toBeNull();
  });

  it("allows Admin to close a semester manually even when tentative endDate is still in the future", async () => {
    const academicsPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/features/admin/academics/AdminAcademicsPage.tsx"),
      "utf8"
    );
    const attendancePageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/features/admin/attendance/AdminAttendancePage.tsx"),
      "utf8"
    );
    expect(academicsPageSrc).toContain("Tentative End Date");
    expect(attendancePageSrc).toContain("Manual Semester Lifecycle Controls");
    expect(attendancePageSrc).toContain("Close Semester");
  });

  it("loads live student SGI, CGPA, coding links & PACC tier, assigns tier via RPC, and degrades cleanly if 0024 is pending", async () => {
    vi.resetModules();
    const rpcCalls: Array<{ fn: string; params?: Record<string, unknown> }> = [];
    let simulatePending0024 = false;

    const fakeTables: Record<string, any[]> = {
      profiles: [
        {
          id: "stu-1",
          roll_no: "25CSR000",
          identifier: "25CSR000",
          name: "Student One",
          email: "stu1@edu.test",
          department: "CSE",
          section: "A",
          class_section: "CSE-A",
          batch_no: "11TCS20",
          current_semester: 5,
          leap_tier: "SUPER",
        },
      ],
      student_academics: [
        {
          student_id: "stu-1",
          semester_no: 5,
          cgpa: 8.75,
          attendance_pct: 91.2,
          final_sgi: 8.64,
          sgi_grade: "A+",
          approval_status: "VERIFIED",
          projects_approval_status: "APPROVED",
          is_current: true,
          invalidated_at: null,
        },
      ],
      coding_profiles: [
        {
          student_id: "stu-1",
          platform: "LeetCode",
          profile_url: "https://leetcode.com/u/stu1",
          sync_status: "Synced",
        },
      ],
      batches: [{ batch_no: "11TCS20" }],
      leap_registration_windows: [],
      leap_registration_audit_logs: [],
      leap_applications: [],
      leap_application_modification_requests: [],
      leap_application_history: [],
      leap_programmes: [],
      leap_training_sessions: [],
      leap_session_attendance: [],
      leap_activities: [],
      leap_activity_registrations: [],
      leap_mock_tests: [],
      leap_mock_test_results: [],
    };

    const makeBuilder = (table: string, cols?: string) => {
      const builder: any = {
        select(selectedCols?: string) {
          return makeBuilder(table, selectedCols ?? cols);
        },
        eq() {
          return builder;
        },
        in() {
          return builder;
        },
        order() {
          return builder;
        },
        then(resolve: any) {
          if (simulatePending0024 && table === "profiles" && cols === "id, leap_tier") {
            return resolve({ data: null, error: { code: "42703", message: "column profiles.leap_tier does not exist" } });
          }
          return resolve({ data: fakeTables[table] ?? [], error: null });
        },
      };
      return builder;
    };

    vi.doMock("@/lib/supabase", () => ({
      isSupabaseConfigured: () => true,
      isPreviewAuthEnabled: () => false,
      getSupabaseClient: () => ({
        from: (table: string) => makeBuilder(table),
        rpc: async (fn: string, params?: Record<string, unknown>) => {
          rpcCalls.push({ fn, params });
          return { data: { leap_tier: params?.p_tier ?? null }, error: null };
        },
      }),
    }));

    try {
      const roleSvc = await import("@/services/liveRolePortalService");
      const bundle = await roleSvc.fetchLiveRoleLeapBundle({
        userId: "mentor-1",
        role: "mentor",
        identifier: "MTG000",
        name: "Dr. Karthik",
        department: "CSE",
        batch: "11TCS20",
        authMode: "supabase",
      });

      expect(bundle.paccAvailable).toBe(true);
      expect(bundle.cohortStudents[0]).toMatchObject({
        id: "stu-1",
        rollNo: "25CSR000",
        leapTier: "SUPER",
        latestSgi: 8.64,
        latestCgpa: 8.75,
        attendancePct: 91.2,
      });
      expect(bundle.cohortStudents[0].codingLinks).toHaveLength(1);

      await roleSvc.assignLiveLeapPaccTierRpc("stu-1", "ELITE", "Top coding rank");
      expect(rpcCalls[0]).toEqual({
        fn: "assign_leap_pacc_tier",
        params: { p_student_id: "stu-1", p_tier: "ELITE", p_reason: "Top coding rank" },
      });

      simulatePending0024 = true;
      const pendingBundle = await roleSvc.fetchLiveRoleLeapBundle({
        userId: "mentor-1",
        role: "mentor",
        identifier: "MTG000",
        name: "Dr. Karthik",
        department: "CSE",
        batch: "11TCS20",
        authMode: "supabase",
      });
      expect(pendingBundle.paccAvailable).toBe(false);
      expect(pendingBundle.cohortStudents[0].leapTier).toBeNull();
    } finally {
      vi.doUnmock("@/lib/supabase");
      vi.resetModules();
    }
  });

  it("supports deleting unused LEAP registration windows for Admin & Mentor while blocking windows with student submissions", async () => {
    resetLeapStoreForTests(Date.UTC(2026, 11, 10, 10, 0, 0));

    // Unused activity window -> deletes cleanly (and removes linked empty activity)
    const created = leapGovernanceService.publishRegistrationWindow({
      title: "Temp Unused LEAP Window",
      targetType: "ENROLLMENT",
      batchNo: "22CSE",
      openingAt: "2026-12-10T10:00:00.000Z",
      closingAt: "2026-12-15T10:00:00.000Z",
      actorId: "ADMIN-1",
      actorRole: "admin",
    });
    const deleted = leapGovernanceService.deleteWindow({
      windowId: created.id,
      actorRole: "admin",
    });
    expect(deleted.id).toBe(created.id);
    expect(
      leapGovernanceService.getSnapshot().windows.some((w) => w.id === created.id)
    ).toBe(false);

    // Enrollment window with existing student applications -> blocks deletion
    const enrollWin = leapGovernanceService
      .getSnapshot()
      .windows.find((w) => w.targetType === "ENROLLMENT")!;
    expect(() =>
      leapGovernanceService.deleteWindow({
        windowId: enrollWin.id,
        actorRole: "mentor",
      })
    ).toThrow(/Cannot delete registration window/i);

    // Verify migration 0041, RPC wrapper, and Admin/Mentor UI wiring
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = process.cwd();
    const migSql = fs.readFileSync(
      path.join(root, "supabase/migrations/202612060041_delete_leap_registration_window_rpc.sql"),
      "utf8"
    );
    expect(migSql).toContain("CREATE OR REPLACE FUNCTION public.delete_leap_registration_window(");
    expect(migSql).toContain("public.assert_leap_window_authority(v_win.batch_no)");
    expect(migSql).toContain("GRANT EXECUTE ON FUNCTION public.delete_leap_registration_window(uuid, text) TO authenticated, service_role;");

    const adminUi = fs.readFileSync(
      path.join(root, "src/features/admin/governance/AdminGovernancePages.tsx"),
      "utf8"
    );
    const mentorUi = fs.readFileSync(
      path.join(root, "src/features/mentor/leap/MentorLeapPage.tsx"),
      "utf8"
    );
    expect(adminUi).toContain("deleteLiveLeapWindowRpc");
    expect(mentorUi).toContain("deleteLiveLeapWindowRpc");
    expect(mentorUi).toContain("Multiple Days");
    expect(mentorUi).toContain("buildActivityDateLabel");
  });
});

describe("Migration 0042 — Activity-Programme Linking, Session Date Constraints & Enrollment Gate", () => {
  it("extracts activity date bounds and restricts linked session dates strictly to activity dates", () => {
    expect(extractActivityDateBounds("21-12-2026 to 23-12-2026 (3 days) · 10:00 AM")).toEqual({
      startDate: "2026-12-21",
      endDate: "2026-12-23",
    });
    expect(extractActivityDateBounds("25-12-2026 · 11:00 AM")).toEqual({
      startDate: "2026-12-25",
      endDate: "2026-12-25",
    });

    expect(() =>
      assertSessionDateWithinActivityDates(
        "2026-12-22",
        "Winter Bootcamp",
        "2026-12-21",
        "2026-12-23"
      )
    ).not.toThrow();

    expect(() =>
      assertSessionDateWithinActivityDates(
        "2026-12-24",
        "Winter Bootcamp",
        "2026-12-21",
        "2026-12-23"
      )
    ).toThrow(/21-12-2026 to 23-12-2026/i);

    expect(() =>
      assertSessionDateWithinActivityDates(
        "2026-12-20",
        "Single Day Workshop",
        "2026-12-25",
        "2026-12-25"
      )
    ).toThrow(/25-12-2026/i);
  });

  it("blocks Willing: NO and unaccepted students from LEAP activity registration while permitting enrolled students", () => {
    resetLeapStoreForTests(Date.now());

    expect(
      isStudentEnrolledInLeap({
        enrollmentDecision: "ACCEPTED",
        fields: { willing: "YES", mentorId: "M1", mentorName: "M", leetcodeUrl: "", hackerrankUrl: "" },
      })
    ).toBe(true);
    expect(
      isStudentEnrolledInLeap({
        enrollmentDecision: "NOT_WILLING",
        fields: { willing: "NO", mentorId: "M1", mentorName: "M", leetcodeUrl: "", hackerrankUrl: "" },
      })
    ).toBe(false);
    expect(
      isStudentEnrolledInLeap({
        enrollmentDecision: "PENDING",
        fields: { willing: "YES", mentorId: "M1", mentorName: "M", leetcodeUrl: "", hackerrankUrl: "" },
      })
    ).toBe(false);

    const openEnrollWin = leapGovernanceService
      .getSnapshot()
      .windows.find((w) => w.targetType === "ENROLLMENT")!;
    const openAct = leapGovernanceService.getSnapshot().activities[0];

    // Student opts out (willing: NO) -> blocked from registering for LEAP activities
    leapGovernanceService.submitStudentApplication({
      studentRoll: "22CSE099",
      studentName: "Opt Out Student",
      batchNo: "11TCS20",
      windowId: openEnrollWin.id,
      fields: {
        willing: "NO",
        mentorId: "MTR-CSE-014",
        mentorName: "Dr. Meenakshi",
        leetcodeUrl: "",
        hackerrankUrl: "",
      },
      declarationAccepted: false,
    });
    expect(() =>
      leapGovernanceService.registerForActivity({
        activityId: openAct.id,
        studentRoll: "22CSE099",
      })
    ).toThrow(/Willing: No/i);

    // Pending student -> blocked until ACCEPTED
    expect(() =>
      leapGovernanceService.registerForActivity({
        activityId: openAct.id,
        studentRoll: "22CSE064",
      })
    ).toThrow(/Accepted/i);

    // Accepted + Willing: YES student -> allowed
    expect(() =>
      leapGovernanceService.registerForActivity({
        activityId: openAct.id,
        studentRoll: "22CSE048",
      })
    ).not.toThrow();
  });

  it("verifies Migration 0042 SQL constraints, linking RPC, date bounds, and enrolled-student gates", () => {
    const sql0042 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/202612060042_leap_activity_programme_link_and_enrollment_gate.sql"
      ),
      "utf8"
    );

    expect(sql0042).toContain("ADD COLUMN IF NOT EXISTS start_date date");
    expect(sql0042).toContain("ADD COLUMN IF NOT EXISTS end_date date");
    expect(sql0042).toContain("ADD COLUMN IF NOT EXISTS activity_id uuid REFERENCES public.leap_activities(id)");
    expect(sql0042).toContain("CREATE OR REPLACE FUNCTION public.link_leap_programme_activity");
    expect(sql0042).toContain("CREATE OR REPLACE FUNCTION public.is_student_leap_enrolled");
    expect(sql0042).toContain("p_session_date < v_act.start_date OR p_session_date > v_act_end");
    expect(sql0042).toContain("Students who opted out of LEAP (Willing: No) cannot register for LEAP activities.");
    expect(sql0042).toContain("NOT public.is_student_leap_enrolled(v_stu.id)");
    expect(sql0042).toContain("GRANT EXECUTE ON FUNCTION public.link_leap_programme_activity(uuid, uuid)");
  });
});
