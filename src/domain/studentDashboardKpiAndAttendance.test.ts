import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calculateCreditPointTotalSummary,
  getSubjectGradePoint,
} from "./sgiRules";

function makeDashboardQueryClient(config: {
  batchNo?: string;
  currentSemester?: number;
  activeBatchSemesters?: Array<Record<string, unknown>>;
  workflows?: Array<Record<string, unknown>>;
  academics?: Array<Record<string, unknown>>;
  sessions?: Array<Record<string, unknown>>;
  records?: Array<Record<string, unknown>>;
  subjectRecords?: Array<Record<string, unknown>>;
}) {
  const mkChain = (rows: unknown, singleObj?: unknown) => {
    const allRows = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
    const filters: Array<[string, unknown]> = [];
    const applyFilters = () =>
      filters.length === 0
        ? allRows
        : allRows.filter((row) =>
            filters.every(
              ([k, v]) =>
                !Object.prototype.hasOwnProperty.call(row, k) ||
                String(row[k] ?? "") === String(v ?? "")
            )
          );
    const chain: Record<string, any> = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        return chain;
      },
      neq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: singleObj ?? null, error: null }),
      then: (resolve: (val: unknown) => unknown) =>
        Promise.resolve({ data: applyFilters(), error: null }).then(resolve),
    };
    return chain;
  };

  return {
    from(table: string) {
      if (table === "profiles") {
        return mkChain([], {
          batch_no: config.batchNo ?? "2024-2028",
          department: "CSE",
          current_semester: config.currentSemester ?? 5,
        });
      }
      if (table === "academic_batches" || table === "batch_semesters" || table === "semesters") {
        return mkChain(config.activeBatchSemesters ?? []);
      }
      if (table === "student_semester_workflows") {
        return mkChain(config.workflows ?? []);
      }
      if (table === "student_academics") {
        return mkChain(config.academics ?? []);
      }
      if (table === "student_subject_records") {
        return mkChain(config.subjectRecords ?? []);
      }
      if (table === "academic_approval_requests") {
        return mkChain([]);
      }
      if (table === "attendance_sessions") {
        return mkChain(config.sessions ?? []);
      }
      if (table === "attendance_records") {
        return mkChain(config.records ?? []);
      }
      return mkChain([]);
    },
  };
}

describe("Student Dashboard KPI & Live Half-Day Attendance Integration", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/supabase");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("computes cumulative overallSgi, lastSemGpa before active semester, and live H1/H5 attendancePct", async () => {
    const fakeClient = makeDashboardQueryClient({
      batchNo: "2024-2028",
      currentSemester: 5,
      activeBatchSemesters: [
        {
          id: "bsem-5",
          batch_no: "2024-2028",
          semester_no: 5,
          academic_year_label: "2026-2027",
          status: "OPEN",
        },
      ],
      workflows: [
        {
          id: "wf-5",
          semester_no: 5,
          academic_year_label: "2026-2027",
          workflow_status: "CAT1_PUBLISHED",
        },
      ],
      academics: [
        {
          semester_no: 3,
          gpa: 8.15,
          cgpa: 8.1,
          final_sgi: 8.4,
          sgi_grade: "Outstanding",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
        {
          semester_no: 4,
          gpa: 8.75,
          cgpa: 8.43,
          final_sgi: 8.9,
          sgi_grade: "Outstanding",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
      ],
      sessions: [
        { id: "s1", session_date: "2026-12-10", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS3501", status: "CONDUCTED" },
        { id: "s2", session_date: "2026-12-10", period_no: 2, half_day_slot: "AM_OTHER", subject_code: "CS3502", status: "CONDUCTED" },
        { id: "s3", session_date: "2026-12-10", period_no: 5, half_day_slot: "PM_H5", subject_code: "CS3503", status: "CONDUCTED" },
        { id: "s4", session_date: "2026-12-11", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS3501", status: "CONDUCTED" },
      ],
      records: [
        { id: "r1", session_id: "s1", mark_status: "PRESENT" },
        { id: "r2", session_id: "s2", mark_status: "ABSENT" },
        { id: "r3", session_id: "s3", mark_status: "OD" },
        { id: "r4", session_id: "s4", mark_status: "ABSENT" },
      ],
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => fakeClient,
      isPreviewAuthEnabled: () => false,
    }));
    const { supabaseSemesterWorkflowApi } = await import("@/services/semesterWorkflowService");
    const summary = await supabaseSemesterWorkflowApi.fetchStudentDashboardSummary("stu-123");

    expect(summary.activeSemesterNo).toBe(5);
    expect(summary.lastSemNo).toBe(4);
    expect(summary.lastSemGpa).toBe(8.75);
    expect(summary.cgpa).toBe(8.43);
    expect(summary.overallSgi).toBe(8.65);
    // 3 half-day anchors (s1=PRESENT, s3=OD, s4=ABSENT; s2 is AM_OTHER so ignored for half-day denominator) -> 2/3 = 66.7%
    expect(summary.attendanceHalfDayCount).toBe(3);
    expect(summary.attendancePct).toBe(66.7);
  });

  it("displays Overall SGI and Last Sem GPA labels on StudentDashboardPage instead of Current SGI Score and Current Sem GPA", () => {
    const dashboardPath = path.join(
      process.cwd(),
      "src/features/student/dashboard/StudentDashboardPage.tsx"
    );
    const content = fs.readFileSync(dashboardPath, "utf8");
    expect(content).toContain('label="Overall SGI"');
    expect(content).toContain('label="Last Sem GPA"');
    expect(content).toContain('label="Overall Attendance"');
    expect(content).not.toContain('label="Current SGI Score"');
    expect(content).not.toContain('label="Current Sem GPA"');
  });

  it("does not display Sem 3 subjects or CAT averages under Sem 4 when Sem 4 is OPEN but unregistered", async () => {
    const fakeClient = makeDashboardQueryClient({
      batchNo: "86TCS25",
      currentSemester: 4,
      activeBatchSemesters: [
        {
          id: "sem-4",
          batch_no: "86TCS25",
          department: "CSE",
          semester_no: 4,
          academic_year_label: "2026 - 2027",
          status: "OPEN",
        },
      ],
      workflows: [
        {
          id: "wf-3",
          semester_no: 3,
          academic_year_label: "2026 - 2027",
          workflow_status: "FINALIZED",
          cat1_max_marks: 100,
          cat2_max_marks: 100,
          cat3_max_marks: 100,
        },
      ],
      academics: [
        {
          semester_no: 3,
          cat1_avg: 72.5,
          cat2_avg: 81.25,
          cat3_avg: 76.0,
          ca_percent: 82.0,
          gpa: 8.85,
          cgpa: 8.78,
          final_sgi: 8.1,
          sgi_grade: "A (Very Good)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
      ],
      subjectRecords: [
        {
          workflow_id: "wf-3",
          code: "24CSC31",
          full_name: "Data Structures",
          is_internal: true,
          credits: 4,
          cat1_state: "published",
          cat1_marks: 72,
          cat2_state: "published",
          cat2_marks: 81,
          cat3_state: "published",
          cat3_marks: 76,
          final_ca_marks: 82,
        },
      ],
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => fakeClient,
      isPreviewAuthEnabled: () => false,
    }));
    const { supabaseSemesterWorkflowApi } = await import("@/services/semesterWorkflowService");
    const summary = await supabaseSemesterWorkflowApi.fetchStudentDashboardSummary("stu-sem4");

    expect(summary.activeSemesterNo).toBe(4);
    expect(summary.workflowStatus).toBeNull();
    expect(summary.gpa).toBeNull();
    expect(summary.subjects).toEqual([]);
    expect(summary.cat1Avg).toBeNull();
    expect(summary.cat2Avg).toBeNull();
    expect(summary.cat3Avg).toBeNull();
    expect(summary.lastSemNo).toBe(3);
    expect(summary.lastSemGpa).toBe(8.85);
    expect(summary.cgpa).toBe(8.78);
    expect(summary.overallSgi).toBe(8.1);
  });

  it("falls back past 0.00 GPA/CGPA placeholders to the latest published semester and wires AcademicsPage KPI cards", async () => {
    const fakeClient = makeDashboardQueryClient({
      batchNo: "86TCS25",
      currentSemester: 4,
      activeBatchSemesters: [
        {
          id: "sem-4",
          batch_no: "86TCS25",
          department: "CSE",
          semester_no: 4,
          academic_year_label: "2026 - 2027",
          status: "OPEN",
        },
      ],
      workflows: [
        {
          id: "wf-4",
          semester_no: 4,
          academic_year_label: "2026 - 2027",
          workflow_status: "ACTIVE",
        },
      ],
      academics: [
        {
          semester_no: 1,
          gpa: 8.96,
          cgpa: 8.96,
          final_sgi: 6.24,
          sgi_grade: "C (Average)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
        {
          semester_no: 2,
          gpa: 9.0,
          cgpa: 8.98,
          final_sgi: 6.82,
          sgi_grade: "C (Average)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
        {
          semester_no: 3,
          gpa: 0.0,
          cgpa: 0.0,
          final_sgi: 5.13,
          sgi_grade: "D (Needs Improvement)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
      ],
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => fakeClient,
      isPreviewAuthEnabled: () => false,
    }));
    const { supabaseSemesterWorkflowApi } = await import("@/services/semesterWorkflowService");
    const summary = await supabaseSemesterWorkflowApi.fetchStudentDashboardSummary("stu-25csr326");

    expect(summary.activeSemesterNo).toBe(4);
    expect(summary.lastSemNo).toBe(2);
    expect(summary.lastSemGpa).toBe(9.0);
    expect(summary.cgpa).toBe(8.98);
    expect(summary.overallSgi).toBe(6.06);

    const academicsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    expect(academicsPageSrc).toContain("const kpiGpaSem");
    expect(academicsPageSrc).toContain("const kpiCgpaSem");
    expect(academicsPageSrc).toContain("const kpiSgiSem");
  });

  it("includes per-semester SGI Component Scores and Subject Grade column in Semester-Wise Performance Report", () => {
    const reportsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/reports/ReportsPage.tsx"),
      "utf8"
    );
    const liveServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/liveStudentPortalService.ts"),
      "utf8"
    );

    expect(liveServiceSrc).toContain("sgiPillars:");
    expect(liveServiceSrc).toContain("acad.academic_score");
    expect(liveServiceSrc).toContain("acad.discipline_score");
    expect(reportsPageSrc).toContain("selectedSemesterPillars");
    expect(reportsPageSrc).toContain("SGI Component Scores");
    expect(reportsPageSrc).toContain(">Grade</th>");
    expect(reportsPageSrc).toContain('sub.grade ?? "—"');
    expect(reportsPageSrc).not.toContain("normalizeCatScoreTo100(cell.score, cell.maxScore)}/100");
    expect(reportsPageSrc).not.toContain("${sub.cat1}/100");
    expect(reportsPageSrc).toContain(">CA Marks</th>");
    expect(reportsPageSrc).not.toContain(">CA Scored</th>");
    expect(reportsPageSrc).not.toContain(">CA Max</th>");
    expect(reportsPageSrc).toContain("`${caScored}/${caMax}`");
    expect(liveServiceSrc).toContain("resolveSubjectShortName");
    expect(reportsPageSrc).toContain("sub.shortName || sub.name");
    expect(reportsPageSrc).toContain("matched?.shortName || sub.subject");
  });

  it("persists and reads per-subject final_ca_max_marks across Migration 0044, SemesterDetailPage, and workflow services", () => {
    const sql0044 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/202612060044_per_subject_final_ca_max_marks.sql"),
      "utf8"
    );
    const semesterDetailSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    const workflowServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/semesterWorkflowService.ts"),
      "utf8"
    );
    const liveServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/liveStudentPortalService.ts"),
      "utf8"
    );

    expect(sql0044).toContain("ADD COLUMN IF NOT EXISTS final_ca_max_marks numeric(8,2)");
    expect(sql0044).toContain("COALESCE(NULLIF(final_ca_max_marks, 0), v_cfg.ca_max)");
    expect(sql0044).toContain("SET final_ca_marks = v_ca,\n           final_ca_max_marks = v_entry_ca_max");
    expect(semesterDetailSrc).toContain("final_ca_max_marks: validation.validated[sub.id].max");
    expect(semesterDetailSrc).toContain("extractRemarkMetric");
    expect(semesterDetailSrc).toContain("Semester GPA (0–10)");
    expect(semesterDetailSrc).toContain("Cumulative CGPA (0–10)");
    expect(semesterDetailSrc).toContain("Previous Semester GPA (0–10)");
    expect(workflowServiceSrc).toContain("final_ca_max_marks");
    expect(workflowServiceSrc).toContain("subject_code: entry.subject_code ?? rec.code ?? null");
    expect(liveServiceSrc).toContain("final_ca_max_marks");

    const mentorApprovalsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/mentor/approvals/MentorApprovalsPage.tsx"),
      "utf8"
    );
    const mentorDashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/mentor/dashboard/MentorDashboardPage.tsx"),
      "utf8"
    );
    const adminDashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/admin/dashboard/AdminDashboardPage.tsx"),
      "utf8"
    );
    const adminReportsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/admin/reports/AdminReportsPage.tsx"),
      "utf8"
    );

    expect(mentorApprovalsSrc).toContain("entry.final_ca_max_marks ?? selectedPayload.ca_max_marks");
    expect(mentorApprovalsSrc).toContain("calculateCaPercent(entryScoredNum, entryMaxNum)");
    expect(mentorDashboardSrc).toContain("calculateCaPercent(sub.finalCa.score, sub.finalCa.maxScore)");
    expect(mentorDashboardSrc).toContain("`${sub.finalCa.score}/${sub.finalCa.maxScore}`");
    expect(mentorDashboardSrc).toContain("finalCaPct !== null && finalCaPct < 50");
    expect(adminDashboardSrc).toContain("analytics.academic.avgCatPct.toFixed(2)");
    expect(adminReportsSrc).toContain("s.catAvgPct?.toFixed(2)");
    expect(adminReportsSrc).toContain("(s.catAvgPct as number).toFixed(2)");
  });

  it("formats All Subject Performance Report without a subject Rank column and selects Best/Worst subject via Credit+CAT+CA eligibility and 50% GP + 25% CAT + 25% CA", async () => {
    const reportsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/reports/ReportsPage.tsx"),
      "utf8"
    );
    const aboutPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/about/AboutContactPage.tsx"),
      "utf8"
    );
    const academicsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );

    expect(reportsPageSrc).toContain("sortSubjectsDefaultOrder(sem.subjects)");
    expect(reportsPageSrc).not.toContain(">CA Rank</th>");
    expect(reportsPageSrc).not.toContain("rankByCaPct");
    expect(reportsPageSrc).toContain("NO CAT Exams");
    expect(reportsPageSrc).toContain('item.avgCat !== null ? item.avgCat : "NC"');
    expect(reportsPageSrc).toContain('item.grade ?? "—"');
    expect(reportsPageSrc).not.toContain(">Performance</th>");
    expect(reportsPageSrc).toContain('{ label: "CGPA", val: computedSubjectCgpa }');
    expect(reportsPageSrc).toContain("calculateSubjectRankingScore(");
    expect(reportsPageSrc).toContain("item.credits > 0 &&");
    expect(reportsPageSrc).toContain(">GP</th>");
    expect(reportsPageSrc).toContain(">Cr × GP</th>");
    expect(reportsPageSrc).toContain("calculateCreditPointTotalSummary");

    expect(academicsPageSrc).toContain("calculateSubjectRankingScore(");
    expect(academicsPageSrc).toContain("50% GP · 25% CAT · 25% CA");
    expect(aboutPageSrc).toContain("50% Grade Point + 25% Avg CAT Marks + 25% CA Marks");
    expect(aboutPageSrc).toContain("Credits (&gt; 0), CAT Marks, and CA Marks");

    const { calculateSubjectRankingScore } = await import("./sgiRules");
    // GP=10 (50), Avg CAT=80 (20), CA=88 (22) => 92
    expect(calculateSubjectRankingScore(10, 80, 88)).toBe(92);
    // GP=9 (45), Avg CAT=100 (25), CA=100 (25) => 95
    expect(calculateSubjectRankingScore(9, 100, 100)).toBe(95);
  });

  it("maps official grade points (S=10, A+=9, A=8, B+=7, B=6.5, C+=6, C=5, U=0, SC=0, AB/WH/WC=null) and computes weighted GPA/CGPA", () => {
    expect(getSubjectGradePoint("S")).toBe(10);
    expect(getSubjectGradePoint("A+")).toBe(9);
    expect(getSubjectGradePoint("A")).toBe(8);
    expect(getSubjectGradePoint("B+")).toBe(7);
    expect(getSubjectGradePoint("B")).toBe(6.5);
    expect(getSubjectGradePoint("C+")).toBe(6);
    expect(getSubjectGradePoint("C")).toBe(5);
    expect(getSubjectGradePoint("U")).toBe(0);
    expect(getSubjectGradePoint("SC")).toBe(0);
    expect(getSubjectGradePoint("AB")).toBeNull();
    expect(getSubjectGradePoint("WH")).toBeNull();
    expect(getSubjectGradePoint("WC")).toBeNull();

    const summary = calculateCreditPointTotalSummary([
      { credits: 4, grade: "A+" }, // 36
      { credits: 3, grade: "B" },  // 19.5
      { credits: 1, grade: "S" },  // 10
      { credits: 0, grade: "SC" }, // 0
      { credits: 2, grade: "AB" }, // excluded from gradedCredits
    ]);
    expect(summary.totalCredits).toBe(10);
    expect(summary.gradedCredits).toBe(8);
    expect(summary.totalCreditPoints).toBe(65.5);
    expect(summary.gpa).toBe(8.19);
  });

  it("populates SGI Contribution Snapshot pillars from the latest verified semester when active semester is in progress, and excludes invalidated/pending rows", async () => {
    const openSemClient = makeDashboardQueryClient({
      batchNo: "86TCS25",
      currentSemester: 4,
      activeBatchSemesters: [
        {
          id: "sem-4",
          batch_no: "86TCS25",
          department: "CSE",
          semester_no: 4,
          academic_year_label: "2026 - 2027",
          status: "OPEN",
        },
      ],
      workflows: [
        {
          id: "wf-4",
          semester_no: 4,
          academic_year_label: "2026 - 2027",
          workflow_status: "ACTIVE",
        },
      ],
      academics: [
        {
          semester_no: 1,
          academic_score: 8.36,
          skills_score: 6.0,
          projects_score: 3.0,
          activities_score: 2.0,
          discipline_score: 9.95,
          final_sgi: 6.24,
          sgi_grade: "C (Average)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
        {
          semester_no: 3,
          academic_score: 7.83,
          skills_score: 6.0,
          projects_score: 5.0,
          activities_score: 7.0,
          discipline_score: 5.92,
          final_sgi: 6.82,
          sgi_grade: "C (Average)",
          approval_status: "VERIFIED",
          is_current: true,
          invalidated_at: null,
          projects_approval_status: "APPROVED",
        },
      ],
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => openSemClient,
      isPreviewAuthEnabled: () => false,
    }));
    const { supabaseSemesterWorkflowApi } = await import("@/services/semesterWorkflowService");
    const openSummary = await supabaseSemesterWorkflowApi.fetchStudentDashboardSummary("stu-open");

    expect(openSummary.activeSemesterNo).toBe(4);
    expect(openSummary.sgiPillarsSemesterNo).toBe(3);
    expect(openSummary.sgiPillars).toEqual([
      { pillar: "Academic", weightLabel: "40%", weightPercent: 40, score: 7.83, maxScore: 10 },
      { pillar: "Skills", weightLabel: "20%", weightPercent: 20, score: 6, maxScore: 10 },
      { pillar: "Projects", weightLabel: "10%", weightPercent: 10, score: 5, maxScore: 10 },
      { pillar: "Activities", weightLabel: "20%", weightPercent: 20, score: 7, maxScore: 10 },
      { pillar: "Discipline", weightLabel: "10%", weightPercent: 10, score: 5.92, maxScore: 10 },
    ]);

    const unverifiedClient = makeDashboardQueryClient({
      batchNo: "86TCS25",
      currentSemester: 1,
      activeBatchSemesters: [
        {
          id: "sem-1",
          batch_no: "86TCS25",
          department: "CSE",
          semester_no: 1,
          academic_year_label: "2026 - 2027",
          status: "OPEN",
        },
      ],
      academics: [
        {
          semester_no: 1,
          academic_score: 9.0,
          skills_score: 8.0,
          projects_score: 7.0,
          activities_score: 6.0,
          discipline_score: 9.5,
          final_sgi: 8.25,
          approval_status: "PENDING",
          is_current: true,
          invalidated_at: "2026-12-28T00:00:00Z",
          projects_approval_status: "APPROVED",
        },
      ],
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => unverifiedClient,
      isPreviewAuthEnabled: () => false,
    }));
    const mod2 = await import("@/services/semesterWorkflowService");
    const unverifiedSummary = await mod2.supabaseSemesterWorkflowApi.fetchStudentDashboardSummary("stu-unverified");
    expect(unverifiedSummary.sgiPillarsSemesterNo).toBeNull();
    expect(unverifiedSummary.sgiPillars).toEqual([]);
  });

  it("exposes Mentor digital verification metadata and renders a digitally signed seal on verified Student Reports", () => {
    const reportsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/reports/ReportsPage.tsx"),
      "utf8"
    );
    const liveServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/liveStudentPortalService.ts"),
      "utf8"
    );

    expect(liveServiceSrc).toContain("finalized_at, sgi_snapshot_hash, assigned_mentor_code");
    expect(liveServiceSrc).toContain("verifiedBy,");
    expect(liveServiceSrc).toContain("verifiedAt,");
    expect(liveServiceSrc).toContain("verificationCode,");

    expect(reportsPageSrc).not.toContain("Digitally Signed &amp; Verified");
    expect(reportsPageSrc).not.toContain("Verified by Mentor");
    expect(reportsPageSrc).toContain("CheckCircle2");
    expect(reportsPageSrc).toContain(">VERIFIED<");
    expect(reportsPageSrc).toContain("Mentor ID: {verifiedMentorId}");
    expect(reportsPageSrc).toContain("Approved: {verifiedAtLabel");
    expect(reportsPageSrc).toContain("Seal ID: {verificationSealCode}");
    expect(reportsPageSrc).toContain("Downloaded on: {downloadedAtLabel}");
    expect(reportsPageSrc).toContain("formatDateTime12h(verifiedAtRaw, verifiedAtRaw)");
    expect(reportsPageSrc).toContain("Pending Verification");
    expect(reportsPageSrc).not.toContain("academic record digitally verified");

    const mentorSection =
      reportsPageSrc.split("{/* Mentor Verification Column */}")[1]?.split("{/* CAO Signature Box")[0] ?? "";
    expect(mentorSection).not.toContain("bg-[#eafaf1]");
    expect(mentorSection).not.toContain("border-[#27ae60]");

    // Ensure every React hook in ReportsPage executes unconditionally before early loading/error returns
    const beforeLoadingReturn = reportsPageSrc.split("if (loading)")[0] ?? "";
    const afterLoadingReturn = reportsPageSrc.split("if (loading)")[1] ?? "";
    expect(beforeLoadingReturn).toContain("downloadedAtLabel = React.useMemo");
    expect(afterLoadingReturn).not.toMatch(/\bReact\.use(State|Effect|Memo|Callback|Ref)\b/);

    const workflowServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/semesterWorkflowService.ts"),
      "utf8"
    );
    expect(workflowServiceSrc).toContain("latestWfCaMax");

    expect(reportsPageSrc).toContain("const approvedSgiSemesters = [...allSemesters]");
    expect(reportsPageSrc).toContain('.filter((s) => s.sgiScore !== null && s.approvalStatus === "Approved")');
    expect(reportsPageSrc).toContain("fetchLiveStudentAttendanceSubjectsBySemester");
    expect(reportsPageSrc).toContain("liveReportData.attendanceBySemester?.[selectedSemNo]");
    expect(reportsPageSrc).toContain("selectedCatRows.map(");
    expect(reportsPageSrc).toContain("CAT Marks Summary — Semester {selectedSemNo}");
    expect(reportsPageSrc).toContain("leapTests: leap.mockTests");
    expect(liveServiceSrc).toContain("export async function fetchLiveStudentAttendanceSubjectsBySemester");
  });

  it("excludes 0-credit internal subjects consistently in live CAT summary and rounds 25CSR336 Sem 3 percentages to 2 decimals", () => {
    const liveServiceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/services/liveStudentPortalService.ts"),
      "utf8"
    );
    const academicsPageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    const catSummarySrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/dashboard/components/CatPerformanceSummary.tsx"),
      "utf8"
    );

    expect(liveServiceSrc).toContain("s.isInternal && s.credits > 0");
    expect(liveServiceSrc).toContain("calculateCatTotals(");
    expect(academicsPageSrc).toContain("{cat.averageScore.toFixed(2)}%");
    expect(catSummarySrc).toContain("`${item.averageScore.toFixed(2)}%`");
  });

  it("allows Step 07 Final CA & Grades submission with optional blank GPA/CGPA while validating non-empty 0-10 bounds", () => {
    const semesterDetailSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    expect(semesterDetailSrc).toContain('const parsedGpa = trimmedGpa === "" ? null : Number(trimmedGpa);');
    expect(semesterDetailSrc).toContain('const parsedCgpa = trimmedCgpa === "" ? null : Number(trimmedCgpa);');
    expect(semesterDetailSrc).toContain("Semester GPA (0–10, Optional here)");
    expect(semesterDetailSrc).toContain("Cumulative CGPA (0–10, Optional here)");
  });

  it("keeps Step 06 Verification snapshot hashes resilient to cosmetic short_name edits in Migration 0048", () => {
    const sql0048 = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/202612060048_exclude_short_name_from_verification_hash.sql"
      ),
      "utf8"
    );
    expect(sql0048).toContain("CREATE OR REPLACE FUNCTION public.compute_workflow_verification_snapshot");
    expect(sql0048).toContain("'current_papers', v_core_papers");
    expect(sql0048).toContain("WHERE wf.verification_approved = TRUE");
  });
});
