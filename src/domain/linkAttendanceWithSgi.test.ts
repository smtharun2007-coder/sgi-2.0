import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();
const MIGRATION_0031_PATH = path.join(
  ROOT,
  "supabase/migrations/202612060031_link_attendance_with_sgi_per_semester.sql"
);

function makeWorkflowQueryClient(config: {
  linkAttendanceWithSgi: boolean;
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
      if (table === "student_semester_workflows") {
        return mkChain([], null);
      }
      if (table === "profiles") {
        return mkChain([], { batch_no: "2024-2028", department: "CSE" });
      }
      if (table === "semesters") {
        return mkChain([
          {
            semester_no: 5,
            academic_year_label: "2026-2027",
            batch_no: "2024-2028",
            department: "CSE",
            status: "OPEN",
            link_attendance_with_sgi: config.linkAttendanceWithSgi,
            updated_at: "2026-12-16T10:00:00Z",
          },
        ]);
      }
      if (table === "sgi_rule_versions") {
        return mkChain([], null);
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

describe("Migration 0031 — Link Semester Overall Attendance % with Calculate SGI", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/supabase");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("verifies Migration 0031 adds link_attendance_with_sgi, H1/H5 helper RPC, and authoritative server resolution in submit_sgi_calculation", () => {
    const sql = fs.readFileSync(MIGRATION_0031_PATH, "utf8");

    expect(sql).toContain("ADD COLUMN IF NOT EXISTS link_attendance_with_sgi boolean NOT NULL DEFAULT FALSE");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.compute_student_semester_halfday_attendance_pct(");
    expect(sql).toContain("IN ('AM_H1', 'PM_H5')");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.submit_sgi_calculation(");
    expect(sql).toContain("IF COALESCE(v_sem.link_attendance_with_sgi, FALSE) THEN");
    expect(sql).toContain("Attendance is linked with SGI for this semester, but no H1/H5 attendance sessions have been recorded for you yet.");
    expect(sql).toContain("'attendance_linked_to_sgi', v_att_linked");
  });

  it("loads linkAttendanceWithSgi and computes linkedAttendancePct using H1/H5 half-day rule in fetchStudentSemesterState", async () => {
    const clientLinked = makeWorkflowQueryClient({
      linkAttendanceWithSgi: true,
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
      getSupabaseClient: () => clientLinked,
      isPreviewAuthEnabled: () => false,
    }));
    let mod = await import("@/services/semesterWorkflowService");
    const linkedState = await mod.supabaseSemesterWorkflowApi.fetchStudentSemesterState("stu-1", 5);
    expect(linkedState.linkAttendanceWithSgi).toBe(true);
    expect(linkedState.linkedAttendanceHalfDays).toBe(3);
    expect(linkedState.linkedAttendancePct).toBe(66.7);

    const clientManual = makeWorkflowQueryClient({ linkAttendanceWithSgi: false });
    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => clientManual,
      isPreviewAuthEnabled: () => false,
    }));
    mod = await import("@/services/semesterWorkflowService");
    const manualState = await mod.supabaseSemesterWorkflowApi.fetchStudentSemesterState("stu-1", 5);
    expect(manualState.linkAttendanceWithSgi).toBe(false);
    expect(manualState.linkedAttendanceHalfDays).toBe(0);
    expect(manualState.linkedAttendancePct).toBeNull();
  });

  it("verifies Admin semester creation & Student Calculate SGI UI expose Link Attendance with SGI and manual fallback", () => {
    const adminAcad = fs.readFileSync(
      path.join(ROOT, "src/features/admin/academics/AdminAcademicsPage.tsx"),
      "utf8"
    );
    const adminSap = fs.readFileSync(
      path.join(ROOT, "src/features/admin/sap/AdminSapPage.tsx"),
      "utf8"
    );
    const stuSem = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );

    expect(adminAcad).toContain("Link Attendance with SGI");
    expect(adminAcad).toContain("updateSemesterAttendanceLinkInDb");
    expect(adminSap).toContain("Link Attendance with SGI");
    expect(stuSem).toContain("Linked with Attendance (H1/H5)");
    expect(stuSem).toContain("Semester Overall Attendance % (Discipline Pillar)");
    expect(stuSem).toContain("Manual Input");
  });
});
