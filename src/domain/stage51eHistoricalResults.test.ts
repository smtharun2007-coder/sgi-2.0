import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  HistoricalAcademicResultsPanel,
  buildHistoricalAcademicEntries,
} from "@/features/shared/HistoricalAcademicResultsPanel";
import {
  computeAdminOverviewAnalytics,
  hasCurrentVerifiedSgi,
} from "@/services/adminAnalyticsService";
import {
  createAdminUser,
  resetAdminGovernanceForTests,
} from "@/services/adminGovernanceStore";
import { fetchStudent360Record } from "@/services/adminSupabaseService";
import {
  mapHistoricalAcademicSnapshots,
  resolveAcademicResultState,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import type { StudentSemesterDocumentRecord } from "@/services/academicDocumentService";

const ROOT_DIR = process.cwd();
const HISTORICAL_PANEL_PATH = path.join(
  ROOT_DIR,
  "src/features/shared/HistoricalAcademicResultsPanel.tsx"
);
const SEMESTER_DETAIL_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/SemesterDetailPage.tsx"
);
const MENTOR_APPROVALS_PATH = path.join(
  ROOT_DIR,
  "src/features/mentor/approvals/MentorApprovalsPage.tsx"
);
const ADMIN_USERS_PATH = path.join(
  ROOT_DIR,
  "src/features/admin/users/AdminUsersPage.tsx"
);
const ADMIN_ACADEMICS_PATH = path.join(
  ROOT_DIR,
  "src/features/admin/academics/AdminAcademicsPage.tsx"
);
const STUDENT_WORKFLOW_LIST_PATH = path.join(
  ROOT_DIR,
  "src/features/shared/StudentWorkflowControlList.tsx"
);
const STUDENT_DASHBOARD_PATH = path.join(
  ROOT_DIR,
  "src/features/student/dashboard/StudentDashboardPage.tsx"
);

const STU_A = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";

function createFake360Client(params: {
  academics: Array<Record<string, unknown>>;
  workflows?: Array<Record<string, unknown>>;
}) {
  const { academics, workflows = [] } = params;
  return {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: ADMIN_ID } } },
        error: null,
      }),
    },
    from: (table: string) => {
      let wantSingle = false;
      let wantMaybeSingle = false;
      const chain: Record<string, any> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        single: () => {
          wantSingle = true;
          return chain;
        },
        maybeSingle: () => {
          wantMaybeSingle = true;
          return chain;
        },
        then: (resolve: (val: any) => void) => {
          if (table === "profiles" && wantSingle) {
            return resolve({
              data: { id: ADMIN_ID, role: "admin", identifier: "ADMIN-001", account_status: "Active" },
              error: null,
            });
          }
          if (table === "student_academics") {
            return resolve({ data: academics, error: null });
          }
          if (table === "student_semester_workflows") {
            return resolve({ data: workflows, error: null });
          }
          if (table === "coding_profiles" || table === "sap_submissions") {
            return resolve({ data: [], error: null });
          }
          if (table === "leap_applications" && wantMaybeSingle) {
            return resolve({ data: null, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  } as any;
}

describe("Stage 5.1E — Historical & Invalidated Academic Results UI", () => {
  afterEach(() => {
    resetAdminGovernanceForTests();
  });

  it("distinguishes current verified SGI, authentic 0.00 verified score, and invalidated/pending states", () => {
    const verified = resolveAcademicResultState({
      finalSgi: 8.74,
      sgiGrade: "A",
      approvalStatus: "VERIFIED",
      isCurrent: true,
      invalidatedAt: null,
    });
    expect(verified.kind).toBe("VERIFIED_CURRENT");
    expect(verified.isCurrentVerified).toBe(true);
    expect(verified.verifiedSgi).toBe(8.74);

    // Authentic verified 0.00 must be preserved as a valid numeric score
    const authenticZero = resolveAcademicResultState({
      finalSgi: 0,
      sgiGrade: "D",
      approvalStatus: "VERIFIED",
      isCurrent: true,
      invalidatedAt: null,
    });
    expect(authenticZero.kind).toBe("VERIFIED_CURRENT");
    expect(authenticZero.isCurrentVerified).toBe(true);
    expect(authenticZero.verifiedSgi).toBe(0);

    // Invalidated via sgi_grade, is_current=false, or invalidated_at must NEVER return verified SGI
    for (const invCase of [
      { finalSgi: 8.9, sgiGrade: "INVALIDATED", approvalStatus: "VERIFIED", isCurrent: true, invalidatedAt: null },
      { finalSgi: 8.9, sgiGrade: "A", approvalStatus: "VERIFIED", isCurrent: false, invalidatedAt: null },
      { finalSgi: 8.9, sgiGrade: "A", approvalStatus: "VERIFIED", isCurrent: true, invalidatedAt: "2026-12-08T09:00:00Z" },
    ]) {
      const inv = resolveAcademicResultState(invCase);
      expect(inv.kind).toBe("INVALIDATED");
      expect(inv.isCurrentVerified).toBe(false);
      expect(inv.verifiedSgi).toBeNull();
    }

    const pending = resolveAcademicResultState({
      finalSgi: 8.2,
      sgiGrade: "A",
      approvalStatus: "PENDING",
      isCurrent: true,
      invalidatedAt: null,
    });
    expect(pending.kind).toBe("PENDING");
    expect(pending.verifiedSgi).toBeNull();

    const empty = resolveAcademicResultState(null);
    expect(empty.kind).toBe("NOT_CALCULATED");
    expect(empty.verifiedSgi).toBeNull();
  });

  it("excludes invalidated/non-current SGI from institutional analytics without diluting verified averages", () => {
    expect(
      hasCurrentVerifiedSgi({
        latestSgi: 8.85,
        sgiApprovalStatus: "VERIFIED",
        isSgiCurrent: true,
        sgiGrade: "A",
      })
    ).toBe(true);

    // Authentic verified 0.00 counts in verified analytics
    expect(
      hasCurrentVerifiedSgi({
        latestSgi: 0,
        sgiApprovalStatus: "VERIFIED",
        isSgiCurrent: true,
        sgiGrade: "D",
      })
    ).toBe(true);

    // Invalidated, non-current, pending, or missing scores are excluded
    expect(
      hasCurrentVerifiedSgi({
        latestSgi: 9.1,
        sgiApprovalStatus: "VERIFIED",
        isSgiCurrent: false,
        sgiGrade: "INVALIDATED",
      })
    ).toBe(false);
    expect(
      hasCurrentVerifiedSgi({
        latestSgi: 8.4,
        sgiApprovalStatus: "PENDING",
        isSgiCurrent: true,
        sgiGrade: "A",
      })
    ).toBe(false);
    expect(hasCurrentVerifiedSgi({ latestSgi: undefined })).toBe(false);

    const baseline = computeAdminOverviewAnalytics();
    // Adding a new student without verified SGI must not dilute avgSgi to 0 or pull down average
    createAdminUser(
      {
        role: "student",
        identifier: "24CSE999",
        name: "Pending SGI Student",
        email: "pending.sgi@student.thgroups.edu",
        phone: "+91 98400 00999",
        department: "CSE",
        yearLabel: "II Year",
        section: "A",
        batchNo: "11TCS20",
        currentSemester: 3,
        assignedMentorCode: "MTR-CSE-014",
      },
      "ADMIN-001"
    );
    const afterPendingAdded = computeAdminOverviewAnalytics();
    expect(afterPendingAdded.academic.avgSgi).toBe(baseline.academic.avgSgi);
    expect(afterPendingAdded.academic.excludedSgiCount).toBe(
      baseline.academic.excludedSgiCount + 1
    );
  });

  it("maps chronological multi-cycle reopen snapshots and archived metadata accurately", () => {
    const snapshots = mapHistoricalAcademicSnapshots([
      {
        archived_at: "2026-12-01T10:00:00Z",
        reopened_step: "CAT2",
        reopened_count: 1,
        reason: "CAT2 paper re-evaluation approved",
        prior_approval_status: "VERIFIED",
        prior_finalized_at: "2026-11-20T12:00:00Z",
        rule_version: 2,
        cat1_avg: 82,
        cat2_avg: 74,
        cat3_avg: 85,
        ca_percent: 80.33,
        prev_gpa: 8.1,
        gpa: 8.4,
        cgpa: 8.25,
        attendance_pct: 91.5,
        academic_score: 8.2,
        skills_score: 7.9,
        projects_score: 8.0,
        activities_score: 7.5,
        discipline_score: 9.0,
        final_sgi: 8.18,
        sgi_grade: "A",
        was_verified_at_archive: true,
      },
      {
        archived_at: "2026-12-05T14:30:00Z",
        reopened_step: "FINAL_CA_GRADES",
        reopened_count: 2,
        reason: "Updated external practical grade",
        approval_status: "PENDING",
        rule_version: 2,
        gpa: 8.6,
        cgpa: 8.35,
        attendance_pct: 92,
        final_sgi: 8.51,
        sgi_grade: "A",
        was_verified_at_archive: false,
      },
    ]);

    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].reopenedCount).toBe(1);
    expect(snapshots[0].reopenedStep).toBe("CAT2");
    expect(snapshots[0].finalSgi).toBe(8.18);
    expect(snapshots[0].gpa).toBe(8.4);
    expect(snapshots[0].academicScore).toBe(8.2);
    expect(snapshots[0].wasVerifiedAtArchive).toBe(true);
    expect(snapshots[1].reopenedCount).toBe(2);
    expect(snapshots[1].reopenedStep).toBe("FINAL_CA_GRADES");
    expect(snapshots[1].wasVerifiedAtArchive).toBe(false);
  });

  it("returns null current SGI for invalidated Student 360 rows while keeping authentic 0.00 verified SGI and full archive", async () => {
    const client = createFake360Client({
      academics: [
        {
          id: "acad-sem5",
          academic_year_label: "2026-2027",
          semester_no: 5,
          gpa: 8.6,
          cgpa: 8.4,
          final_sgi: 8.42,
          sgi_grade: "INVALIDATED",
          attendance_pct: 92,
          approval_status: "PENDING",
          is_current: false,
          invalidated_at: "2026-12-06T08:00:00Z",
          finalized_at: null,
          historical_snapshots: [
            {
              archived_at: "2026-12-06T08:00:00Z",
              reopened_step: "CAT3",
              reopened_count: 1,
              reason: "Re-evaluation requested by mentor",
              prior_approval_status: "VERIFIED",
              final_sgi: 8.42,
              sgi_grade: "A",
              was_verified_at_archive: true,
            },
          ],
        },
        {
          id: "acad-sem4",
          academic_year_label: "2025-2026",
          semester_no: 4,
          gpa: 0,
          cgpa: 6.5,
          final_sgi: 0,
          sgi_grade: "D",
          attendance_pct: 76,
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          finalized_at: "2026-05-15T10:00:00Z",
          historical_snapshots: [],
        },
      ],
      workflows: [
        {
          id: "wf-sem5",
          academic_year_label: "2026-2027",
          semester_no: 5,
          workflow_status: "ACTIVE",
          reopened_count: 1,
          last_reopened_reason: "Re-evaluation requested by mentor",
          last_reopened_at: "2026-12-06T08:00:00Z",
        },
      ],
    });

    const snap = await fetchStudent360Record(STU_A, client);
    expect(snap.academics).toHaveLength(2);
    expect(snap.academics[0].finalSgi).toBeNull();
    expect(snap.academics[0].isInvalidated).toBe(true);
    expect(snap.academics[0].resultStatus).toBe("INVALIDATED");
    expect(snap.academics[0].historicalSnapshotCount).toBe(1);
    expect(snap.academics[0].reopenedCount).toBe(1);
    expect(snap.academics[0].lastReopenedReason).toBe("Re-evaluation requested by mentor");

    // Authentic 0.00 verified score preserved
    expect(snap.academics[1].finalSgi).toBe(0);
    expect(snap.academics[1].isInvalidated).toBe(false);
    expect(snap.academics[1].resultStatus).toBe("VERIFIED_CURRENT");
  });

  it("renders read-only HistoricalAcademicResultsPanel with snapshots, approvals, and PDF/JPG documents without mutation controls", () => {
    const sampleDocs: StudentSemesterDocumentRecord[] = [
      {
        id: "doc-1",
        studentId: STU_A,
        workflowId: "wf-5",
        semesterNo: 5,
        academicYearLabel: "2026-2027",
        documentType: "CA_MARK_SHEET",
        storageBucket: "sgi-attachments",
        fileName: "sem5_ca_cycle1.pdf",
        storagePath: `${STU_A}/sem-5/2026-2027/CA_MARK_SHEET/uuid1-sem5_ca_cycle1.pdf`,
        mimeType: "application/pdf",
        fileSizeBytes: 128_400,
        sha256Digest: "abc123",
        reopenCycle: 0,
        submissionVersion: 1,
        approvalRequestId: null,
        status: "ARCHIVED",
        isCurrent: false,
        createdAt: "2026-11-20T09:00:00Z",
        archivedAt: "2026-12-06T08:00:00Z",
      },
      {
        id: "doc-2",
        studentId: STU_A,
        workflowId: "wf-5",
        semesterNo: 5,
        academicYearLabel: "2026-2027",
        documentType: "RESULT_COPY",
        storageBucket: "sgi-attachments",
        fileName: "sem5_result_scan.jpg",
        storagePath: `${STU_A}/sem-5/2026-2027/RESULT_COPY/uuid2-sem5_result_scan.jpg`,
        mimeType: "image/jpeg",
        fileSizeBytes: 245_000,
        sha256Digest: "def456",
        reopenCycle: 1,
        submissionVersion: 2,
        approvalRequestId: null,
        status: "ACTIVE",
        isCurrent: true,
        createdAt: "2026-12-07T11:30:00Z",
        archivedAt: null,
      },
    ];

    const workflows: LiveManageableWorkflowItem[] = [
      {
        workflowId: "wf-5",
        studentId: STU_A,
        studentName: "Aarav Karthik",
        rollNo: "22CSE042",
        regNo: "INT22CSE042",
        department: "CSE",
        batchNo: "11TCS20",
        yearLabel: "III Year",
        section: "A",
        semesterNo: 5,
        academicYearLabel: "2026-2027",
        assignedMentorId: "men-1",
        assignedMentorCode: "MTR-CSE-014",
        workflowStatus: "ACTIVE",
        registrationApproved: true,
        cat1Saved: true,
        cat2Saved: true,
        cat3Saved: true,
        creditSubjectsSubmitted: true,
        creditSubjectsApproved: true,
        verificationSubmitted: true,
        verificationApproved: true,
        finalCaSubmitted: false,
        finalCaApproved: false,
        sgiSubmitted: false,
        sgiApproved: false,
        reopenedCount: 1,
        lastReopenedReason: "CAT3 re-evaluation approved by CoE",
        lastReopenedAt: "2026-12-06T08:00:00Z",
        hasPendingRequest: false,
        pendingRequestType: null,
        updatedAt: "2026-12-07T12:00:00Z",
        academics: {
          verifiedFinalSgi: null,
          rawFinalSgi: 8.64,
          sgiGrade: "INVALIDATED",
          approvalStatus: "PENDING",
          isCurrent: false,
          invalidatedAt: "2026-12-06T08:00:00Z",
          historicalSnapshots: [
            {
              archivedAt: "2026-12-06T08:00:00Z",
              reopenedStep: "CAT3",
              reopenedCount: 1,
              reason: "CAT3 re-evaluation approved by CoE",
              approvalStatus: "VERIFIED",
              finalizedAt: "2026-11-28T10:00:00Z",
              ruleVersion: 2,
              cat1Avg: 84,
              cat2Avg: 86,
              cat3Avg: 88,
              caPercent: 86,
              prevGpa: 8.4,
              gpa: 8.75,
              cgpa: 8.58,
              attendancePct: 94.5,
              academicScore: 8.6,
              skillsScore: 8.4,
              projectsScore: 8.8,
              activitiesScore: 8.1,
              disciplineScore: 9.2,
              finalSgi: 8.64,
              sgiGrade: "A",
              wasVerifiedAtArchive: true,
            },
          ],
        },
        approvalHistory: [
          {
            id: "req-1",
            workflowId: "wf-5",
            studentId: STU_A,
            semesterNo: 5,
            approvalType: "SGI_CALCULATION",
            status: "APPROVED",
            submissionVersion: 1,
            studentRemarks: "Initial SGI submission",
            reviewerRole: "mentor",
            reviewerRemarks: "Verified against mark sheets",
            createdAt: "2026-11-27T10:00:00Z",
            reviewedAt: "2026-11-28T10:00:00Z",
            payload: { finalSgi: 8.64 },
          },
        ],
        documents: sampleDocs,
      },
      {
        workflowId: "wf-4",
        studentId: STU_A,
        studentName: "Aarav Karthik",
        rollNo: "22CSE042",
        regNo: "INT22CSE042",
        department: "CSE",
        batchNo: "11TCS20",
        yearLabel: "II Year",
        section: "A",
        semesterNo: 4,
        academicYearLabel: "2025-2026",
        assignedMentorId: "men-1",
        assignedMentorCode: "MTR-CSE-014",
        workflowStatus: "FINALIZED",
        registrationApproved: true,
        cat1Saved: true,
        cat2Saved: true,
        cat3Saved: true,
        creditSubjectsSubmitted: true,
        creditSubjectsApproved: true,
        verificationSubmitted: true,
        verificationApproved: true,
        finalCaSubmitted: true,
        finalCaApproved: true,
        sgiSubmitted: true,
        sgiApproved: true,
        reopenedCount: 0,
        lastReopenedReason: null,
        lastReopenedAt: null,
        hasPendingRequest: false,
        pendingRequestType: null,
        updatedAt: "2026-05-15T10:00:00Z",
        academics: {
          verifiedFinalSgi: 8.31,
          rawFinalSgi: 8.31,
          sgiGrade: "A",
          approvalStatus: "VERIFIED",
          isCurrent: true,
          invalidatedAt: null,
          historicalSnapshots: [],
        },
        approvalHistory: [],
        documents: [],
      },
    ];

    const entries = buildHistoricalAcademicEntries({ workflows });
    expect(entries).toHaveLength(2);
    expect(entries[0].semesterNo).toBe(5);
    expect(entries[1].semesterNo).toBe(4);

    for (const role of ["student", "mentor", "admin"] as const) {
      const html = renderToStaticMarkup(
        React.createElement(HistoricalAcademicResultsPanel, {
          entries,
          viewerRole: role,
          onPreviewDocument: () => {},
        })
      );
      expect(html).toContain("Read-Only Archive");
      expect(html).toContain("Semester 5");
      expect(html).toContain("Semester 4");
      expect(html).toContain("Invalidated — Not Current");
      expect(html).toContain("8.31");
      expect(html).toContain("8.64");
      expect(html).toContain("CAT3 re-evaluation approved by CoE");
      expect(html).toContain("sem5_ca_cycle1.pdf");
      expect(html).toContain("sem5_result_scan.jpg");
      // No mutation buttons on historical results
      expect(html).not.toContain("Approve Decision");
      expect(html).not.toContain("Reject Decision");
      expect(html).not.toContain("Reopen Workflow Step");
    }
  });

  it("verifies portal wiring across Student, Mentor, and Admin without modifying StudentDashboardPage", () => {
    const panelTsx = fs.readFileSync(HISTORICAL_PANEL_PATH, "utf8");
    const semesterTsx = fs.readFileSync(SEMESTER_DETAIL_PATH, "utf8");
    const mentorTsx = fs.readFileSync(MENTOR_APPROVALS_PATH, "utf8");
    const adminUsersTsx = fs.readFileSync(ADMIN_USERS_PATH, "utf8");
    const adminAcadTsx = fs.readFileSync(ADMIN_ACADEMICS_PATH, "utf8");
    const controlListTsx = fs.readFileSync(STUDENT_WORKFLOW_LIST_PATH, "utf8");
    const studentDashboardTsx = fs.readFileSync(STUDENT_DASHBOARD_PATH, "utf8");

    expect(panelTsx).toContain("resolveAcademicResultState");
    expect(panelTsx).toContain("SignedAcademicDocumentCard");
    expect(panelTsx).not.toContain("reopenStep");
    expect(panelTsx).not.toContain("decide_academic_approval");

    const studentAcademicsTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    expect(studentAcademicsTsx).toContain("HistoricalAcademicResultsPanel");
    expect(studentAcademicsTsx).toContain('value="history"');
    expect(studentAcademicsTsx.indexOf("const historicalEntries = React.useMemo")).toBeGreaterThan(-1);
    expect(studentAcademicsTsx.indexOf("const historicalEntries = React.useMemo")).toBeLessThan(
      studentAcademicsTsx.indexOf("if (loading)")
    );
    expect(semesterTsx).not.toContain("HistoricalAcademicResultsPanel");
    expect(semesterTsx).toContain("resolveAcademicResultState");
    expect(semesterTsx).toContain("Current SGI Invalidated");

    const attendanceWidgetsTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/shared/AttendanceCalendarWidgets.tsx"),
      "utf8"
    );
    expect(attendanceWidgetsTsx).not.toContain("Quick select:");

    const studentAttendanceTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/student/attendance/AttendancePage.tsx"),
      "utf8"
    );
    const mentorAttendanceTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/mentor/attendance/MentorAttendancePage.tsx"),
      "utf8"
    );
    expect(studentAttendanceTsx).toContain("alt.effectiveDate === activeAlterationDate");
    expect(mentorAttendanceTsx).toContain("alt.effectiveDate === effectiveLiveDate");

    expect(controlListTsx).toContain("onViewHistorical");
    expect(controlListTsx).toContain("Historical Results");

    expect(mentorTsx).toContain("HistoricalAcademicResultsPanel");
    expect(mentorTsx).toContain("onViewHistorical");

    expect(adminUsersTsx).toContain("HistoricalAcademicResultsPanel");
    expect(adminAcadTsx).toContain("HistoricalAcademicResultsPanel");
    expect(adminAcadTsx).toContain("onViewHistorical");

    // StudentDashboardPage remains frozen and untouched by Stage 5.1E
    expect(studentDashboardTsx).not.toContain("HistoricalAcademicResultsPanel");
  });
});
