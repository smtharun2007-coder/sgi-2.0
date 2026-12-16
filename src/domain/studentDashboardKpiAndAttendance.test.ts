import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

function makeDashboardQueryClient(config: {
  batchNo?: string;
  currentSemester?: number;
  activeBatchSemesters?: Array<Record<string, unknown>>;
  workflows?: Array<Record<string, unknown>>;
  academics?: Array<Record<string, unknown>>;
  sessions?: Array<Record<string, unknown>>;
  records?: Array<Record<string, unknown>>;
}) {
  const mkChain = (rows: unknown, singleObj?: unknown) => {
    const chain: Record<string, any> = {
      select: () => chain,
      eq: () => chain,
      neq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: singleObj ?? null, error: null }),
      then: (resolve: (val: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve),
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
      if (table === "academic_batches" || table === "batch_semesters") {
        return mkChain(config.activeBatchSemesters ?? []);
      }
      if (table === "student_semester_workflows") {
        return mkChain(config.workflows ?? []);
      }
      if (table === "student_academics") {
        return mkChain(config.academics ?? []);
      }
      if (table === "academic_approval_requests" || table === "student_subject_records") {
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
});
