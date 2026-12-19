import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();
const MIGRATION_0023_PATH = path.join(
  ROOT,
  "supabase/migrations/202612060023_semester_subjects_and_student_coding_profiles.sql"
);

describe("Migration 0023 & Live Registration / Approval Withdrawal / Coding Profile Contracts", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/supabase");
    vi.doUnmock("@/services/profileMediaService");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("verifies Migration 0023 SQL safety, subject attachment, fail-closed approval, workflow cleanup, and coding RPCs", () => {
    const sql = fs.readFileSync(MIGRATION_0023_PATH, "utf8");

    expect(sql).toContain("DROP FUNCTION IF EXISTS public.register_student_semester(integer, text, text);");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.register_student_semester(");
    expect(sql).toContain("p_subjects jsonb DEFAULT NULL");
    expect(sql).toContain("v_empty_active_recovery");
    expect(sql).toContain("At least one semester subject is required before submitting registration");
    expect(sql).toContain("'subjects', v_subjects_payload");

    // Safe UUID guard on subject_id so custom student-entered subjects with null subject_id never crash parse_safe_json_uuid
    expect(sql).toContain("WHEN jsonb_typeof(elem -> 'subject_id') = 'string'");
    expect(sql).toContain("Cannot approve Semester Registration without at least one subject.");

    // Delete unapproved / empty workflow RPC
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.delete_unapproved_semester_workflow(");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.delete_unapproved_semester_workflow(uuid) TO authenticated;");

    // Student coding profile connect & disconnect RPCs
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.connect_student_coding_profile(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.disconnect_student_coding_profile(");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.connect_student_coding_profile(text, text) TO authenticated;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.disconnect_student_coding_profile(text) TO authenticated;");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
  });

  it("preserves full UUID on approvals, maps WITHDRAWN cleanly, and hides invalidated GPA/CGPA in fetchLiveStudentAcademicsOverview", async () => {
    vi.resetModules();
    const reqUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

    const tableRows: Record<string, any[]> = {
      student_semester_workflows: [
        {
          id: "wf-1",
          academic_year_label: "2026-2027",
          semester_no: 5,
          workflow_status: "PENDING_REGISTRATION_APPROVAL",
          registration_approved: false,
          credit_subjects_approved: false,
          verification_approved: false,
          final_ca_approved: false,
          sgi_submitted: false,
          sgi_approved: false,
          cat1_max_marks: 50,
          cat2_max_marks: 50,
          cat3_max_marks: 100,
          ca_max_marks: 100,
          last_reopened_reason: null,
        },
      ],
      student_subject_records: [],
      student_academics: [
        {
          id: "acad-1",
          semester_no: 5,
          academic_year_label: "2026-2027",
          cat1_avg: null,
          cat2_avg: null,
          cat3_avg: null,
          gpa: 9.1,
          cgpa: 8.9,
          attendance_pct: 90,
          academic_score: null,
          skills_score: null,
          projects_score: null,
          activities_score: null,
          discipline_score: null,
          final_sgi: null,
          sgi_grade: "INVALIDATED",
          approval_status: "REJECTED",
          projects_approval_status: "INVALIDATED",
          is_current: false,
          invalidated_at: "2026-12-10T00:00:00.000Z",
          historical_snapshots: [],
        },
      ],
      academic_approval_requests: [
        {
          id: reqUuid,
          workflow_id: "wf-1",
          semester_no: 5,
          approval_type: "SEMESTER_REGISTRATION",
          status: "WITHDRAWN",
          student_remarks: "Initial registration",
          reviewer_remarks: "Withdrawn by student",
          created_at: "2026-12-10T09:00:00.000Z",
          reviewed_at: "2026-12-10T09:05:00.000Z",
        },
      ],
      sgi_rule_versions: [
        { cat1_max_marks: 50, cat2_max_marks: 50, cat3_max_marks: 100, ca_max_marks: 100 },
      ],
    };

    const makeBuilder = (table: string) => {
      const rows = [...(tableRows[table] ?? [])];
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        order: () => builder,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (val: { data: any[]; error: null }) => void) =>
          resolve({ data: rows, error: null }),
      };
      return builder;
    };

    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => ({ from: (t: string) => makeBuilder(t) }),
    }));
    vi.doMock("@/services/profileMediaService", () => ({
      fetchLiveStudentAndMentorIdentity: async () => ({
        student: null,
        mentor: { name: "Mentor Name", mentorCode: "MTG000" },
      }),
    }));

    const { fetchLiveStudentAcademicsOverview } = await import(
      "@/services/liveStudentPortalService"
    );
    const res = await fetchLiveStudentAcademicsOverview({
      userId: "stu-1",
      role: "student",
      identifier: "25CSR000",
      name: "Student",
      department: "CSE",
      batch: "2025-2029",
      authMode: "supabase",
    });

    expect(res.approvals).toHaveLength(1);
    expect(res.approvals[0].id).toBe(reqUuid);
    expect(res.approvals[0].status).toBe("withdrawn");
    expect(res.semesters[0].gpa).toBeNull();
    expect(res.semesters[0].cgpa).toBeNull();
  });

  it("wires registerSemester with subjects, catalog subject priority, workflow deletion, and coding connect/disconnect RPCs", async () => {
    vi.resetModules();
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const invokeCalls: Array<{ fn: string; body: Record<string, unknown> }> = [];

    const mockClient = {
      from: (table: string) => {
        const rows =
          table === "subjects"
            ? [
                {
                  code: "CS3501",
                  full_name: "Compiler Design Generic",
                  short_name: "CD",
                  subject_type: "Theory",
                  credits: 4,
                  department: "CSE",
                  batch_no: "ALL",
                },
                {
                  code: "CS3501",
                  full_name: "Compiler Design Batch Specific",
                  short_name: "CDBS",
                  subject_type: "Theory",
                  credits: 4,
                  department: "CSE",
                  batch_no: "2025-2029",
                },
                {
                  code: "CS3511",
                  full_name: "Compiler Lab",
                  short_name: "CDLAB",
                  subject_type: "Lab",
                  credits: 2,
                  department: "CSE",
                  batch_no: "ALL",
                },
                {
                  code: "ATT301",
                  full_name: "Placement Training",
                  short_name: "PLACE",
                  subject_type: "Theory",
                  credits: 0,
                  department: "CSE",
                  batch_no: "2025-2029",
                  attendance_only: true,
                },
              ]
            : [];
        const b: any = {
          select: () => b,
          eq: () => b,
          order: () => b,
          then: (resolve: (val: { data: any[]; error: null }) => void) =>
            resolve({ data: rows, error: null }),
        };
        return b;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        return { data: { ok: true }, error: null };
      },
      functions: {
        invoke: async (fn: string, opts: { body: Record<string, unknown> }) => {
          invokeCalls.push({ fn, body: opts.body });
          return { data: null, error: new Error("Upstream rate limit") };
        },
      },
    };

    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => mockClient,
      isPreviewAuthEnabled: () => false,
    }));

    const { supabaseSemesterWorkflowApi } = await import(
      "@/services/semesterWorkflowService"
    );
    const { connectLiveCodingProfile, disconnectLiveCodingProfile } = await import(
      "@/services/liveStudentPortalService"
    );

    const catalog = await supabaseSemesterWorkflowApi.fetchCatalogSubjectsForStudent({
      department: "CSE",
      batchNo: "2025-2029",
      semesterNo: 5,
    });
    expect(catalog).toHaveLength(2);
    expect(catalog.some((c) => c.code === "ATT301")).toBe(false);
    expect(catalog.find((c) => c.code === "CS3501")?.fullName).toBe(
      "Compiler Design Batch Specific"
    );
    expect(catalog.find((c) => c.code === "CS3511")?.isInternal).toBe(false);

    await supabaseSemesterWorkflowApi.registerSemester(5, "2026-2027", "Sem 5", catalog);
    expect(rpcCalls[0]).toMatchObject({
      fn: "register_student_semester",
      args: {
        p_semester_no: 5,
        p_academic_year_label: "2026-2027",
        p_remarks: "Sem 5",
      },
    });
    expect(Array.isArray(rpcCalls[0].args.p_subjects)).toBe(true);
    expect((rpcCalls[0].args.p_subjects as any[]).length).toBe(2);

    await supabaseSemesterWorkflowApi.deleteUnapprovedSemesterWorkflow("wf-uuid-1");
    expect(rpcCalls[1]).toEqual({
      fn: "delete_unapproved_semester_workflow",
      args: { p_workflow_id: "wf-uuid-1" },
    });

    // Coding profile connect persists via RPC even if immediate external sync returns an error
    const connectRes = await connectLiveCodingProfile(
      "LeetCode",
      "https://leetcode.com/u/test_student"
    );
    expect(connectRes).toMatchObject({
      username: "test_student",
      canonicalUrl: "https://leetcode.com/u/test_student/",
      synced: false,
      syncError: "Upstream rate limit",
    });
    expect(rpcCalls[2]).toEqual({
      fn: "connect_student_coding_profile",
      args: {
        p_platform: "LeetCode",
        p_profile_url: "https://leetcode.com/u/test_student/",
      },
    });
    expect(invokeCalls[0]).toEqual({
      fn: "sync-coding-profiles",
      body: { mode: "manual", platform: "LeetCode" },
    });

    await disconnectLiveCodingProfile("LeetCode");
    expect(rpcCalls[3]).toEqual({
      fn: "disconnect_student_coding_profile",
      args: { p_platform: "LeetCode" },
    });
  });

  it("confirms UI pages expose subject entry, pending approval withdrawal, and live coding URL connection", () => {
    const academicsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    const semDetailSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    const mentorApprovalsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/approvals/MentorApprovalsPage.tsx"),
      "utf8"
    );
    const codingSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/achievements/AchievementsCodingPage.tsx"),
      "utf8"
    );

    expect(academicsSrc).toContain("fetchCatalogSubjectsForStudent");
    expect(academicsSrc).toContain("withdrawApproval");
    expect(academicsSrc).toContain("deleteUnapprovedSemesterWorkflow");

    expect(semDetailSrc).toContain("handleWithdrawPendingRequest");
    expect(semDetailSrc).toContain("fetchCatalogSubjectsForStudent");
    expect(semDetailSrc).toContain("Withdraw Registration");

    expect(mentorApprovalsSrc).toContain("Submitted Semester Subjects");

    expect(codingSrc).toContain("connectLiveCodingProfile");
    expect(codingSrc).toContain("disconnectLiveCodingProfile");
    expect(codingSrc).toContain("editable={true}");
    expect(codingSrc).toContain("editable={canMutate}");
  });

  it("preserves added credit IDs & removed subjects in mapLiveStudentWorkflowBundle and supports cascading live inspection", async () => {
    const { mapLiveStudentWorkflowBundle, supabaseSemesterWorkflowApi } = await import(
      "@/services/semesterWorkflowService"
    );

    const bundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: {
        id: "wf-5",
        academic_year_label: "2026-2027",
        semester_no: 5,
        workflow_status: "ACTIVE",
        registration_approved: true,
        credit_subjects_submitted: true,
        credit_subjects_approved: true,
        cat1_saved: true,
        cat2_saved: true,
        cat3_saved: true,
        verification_submitted: true,
        verification_approved: false,
      },
      subjectRows: [
        {
          id: "sub-core",
          semester_no: 5,
          code: "CS3501",
          full_name: "Compiler Design",
          subject_type: "Theory",
          credits: 4,
          category: "CORE",
          is_internal: true,
          credit_status: "ACTIVE",
          cat1_state: "published",
          cat1_marks: 42,
          cat2_state: "published",
          cat2_marks: 44,
          cat3_state: "published",
          cat3_marks: 86,
        },
        {
          id: "sub-add",
          semester_no: 5,
          code: "OE3591",
          full_name: "Cloud Credits",
          subject_type: "Elective",
          credits: 2,
          category: "CREDIT_ADDITION",
          is_internal: false,
          credit_status: "ACTIVE",
        },
        {
          id: "sub-del",
          semester_no: 5,
          code: "OE3509",
          full_name: "Dropped Elective",
          subject_type: "Elective",
          credits: 2,
          category: "CORE",
          is_internal: false,
          credit_status: "REMOVED",
        },
      ],
      requestRows: [],
      ruleRow: { version_number: 1, cat1_max_marks: 50, cat2_max_marks: 50, cat3_max_marks: 100, ca_max_marks: 100 },
      academicRow: null,
    });

    expect(bundle.subjects.map((s) => s.id)).toEqual(["sub-core", "sub-add"]);
    expect(bundle.creditAddedSubjectIds).toEqual(["sub-add"]);
    expect(bundle.removedSubjects).toEqual([
      {
        id: "sub-del",
        code: "OE3509",
        name: "Dropped Elective",
        credits: 2,
        subjectType: "Elective",
      },
    ]);
    expect(typeof supabaseSemesterWorkflowApi.fetchStudentInspectionBundle).toBe("function");

    const mentorApprovalsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/approvals/MentorApprovalsPage.tsx"),
      "utf8"
    );
    const semDetailSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    const mentorDashSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/dashboard/MentorDashboardPage.tsx"),
      "utf8"
    );
    const adminUsersSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/users/AdminUsersPage.tsx"),
      "utf8"
    );
    const adminAcadSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/academics/AdminAcademicsPage.tsx"),
      "utf8"
    );

    // Verification snapshot reads root payload fields emitted by Migration 0014 submit_verification_step
    expect(mentorApprovalsSrc).toContain("Object.keys(nestedSnapshot).length > 0 ? nestedSnapshot : selectedPayload");
    expect(mentorApprovalsSrc).toContain("Active Semester Subjects");
    expect(semDetailSrc).toContain("Semester Subjects Included in Verification");
    expect(semDetailSrc).toContain("Updated Credit Additions");

    // Cascading student -> semester inspection dialogs wired across Mentor & Admin portals
    expect(mentorDashSrc).toContain("StudentSemesterInspectionModals");
    expect(mentorDashSrc).toContain("inspection.openStudent");
    expect(mentorApprovalsSrc).toContain("StudentSemesterInspectionModals");
    expect(adminUsersSrc).toContain("inspection.openSemester");
    expect(adminAcadSrc).toContain("StudentSemesterInspectionModals");
  });

  it("orders subjects with Internal (credits DESC) before Non-Internal (credits DESC) and enforces Admin is_internal catalog setting", async () => {
    const { sortSubjectsDefaultOrder } = await import("@/domain/sgiRules");
    const sample = [
      { code: "LAB2", name: "Lab Low", isInternal: false, credits: 1 },
      { code: "INT3B", name: "Int 3B", isInternal: true, credits: 3 },
      { code: "LAB4", name: "Non-Int High", isInternal: false, credits: 3 },
      { code: "INT4", name: "Int 4", isInternal: true, credits: 4 },
      { code: "INT3A", name: "Int 3A", isInternal: true, credits: 3 },
    ];
    expect(sortSubjectsDefaultOrder(sample).map((s) => s.code)).toEqual([
      "INT4",
      "INT3A",
      "INT3B",
      "LAB4",
      "LAB2",
    ]);

    vi.resetModules();
    const mockClient = {
      from: () => {
        const rows = [
          {
            code: "TH200",
            full_name: "Non-Internal Theory Course",
            short_name: "NIT",
            subject_type: "Theory",
            credits: 3,
            is_internal: false,
            department: "CSE",
            batch_no: "86TCS25",
          },
          {
            code: "EL100",
            full_name: "Internal Elective",
            short_name: "IE",
            subject_type: "Elective",
            credits: 3,
            is_internal: true,
            department: "CSE",
            batch_no: "86TCS25",
          },
          {
            code: "CS401",
            full_name: "Core Theory",
            short_name: "CT",
            subject_type: "Theory",
            credits: 4,
            is_internal: true,
            department: "CSE",
            batch_no: "86TCS25",
          },
          {
            code: "LB100",
            full_name: "Lab Non-Internal",
            short_name: "LNI",
            subject_type: "Lab",
            credits: 1,
            is_internal: false,
            department: "CSE",
            batch_no: "86TCS25",
          },
        ];
        const b: any = {
          select: () => b,
          eq: () => b,
          order: () => b,
          then: (resolve: (val: { data: any[]; error: null }) => void) =>
            resolve({ data: rows, error: null }),
        };
        return b;
      },
    };
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => mockClient,
      isPreviewAuthEnabled: () => false,
    }));

    const { supabaseSemesterWorkflowApi } = await import(
      "@/services/semesterWorkflowService"
    );
    const catalog = await supabaseSemesterWorkflowApi.fetchCatalogSubjectsForStudent({
      department: "CSE",
      batchNo: "86TCS25",
      semesterNo: 4,
    });
    expect(catalog.map((c) => `${c.code}:${c.isInternal ? "INT" : "NON"}`)).toEqual([
      "CS401:INT",
      "EL100:INT",
      "TH200:NON",
      "LB100:NON",
    ]);

    const sql0037 = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060037_subject_catalog_is_internal.sql"),
      "utf8"
    );
    expect(sql0037).toContain("ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT TRUE");
    expect(sql0037).toContain("CREATE OR REPLACE FUNCTION public.parse_semester_registration_subjects");
    expect(sql0037).toContain("v_is_internal := v_catalog_is_internal");
    expect(sql0037).toContain("CREATE OR REPLACE FUNCTION public.decide_academic_approval");

    const adminAcadSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/academics/AdminAcademicsPage.tsx"),
      "utf8"
    );
    const studentAcadSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/AcademicsPage.tsx"),
      "utf8"
    );
    const studentDetailSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    expect(adminAcadSrc).toContain("Subject Evaluation Mode");
    expect(adminAcadSrc).toContain('<option value="internal">INTERNAL</option>');
    expect(adminAcadSrc).toContain('<option value="non_internal">NON INTERNAL</option>');
    expect(studentAcadSrc).toContain("disabled={Boolean(row.fromCatalog)}");
    expect(studentDetailSrc).toContain("disabled={Boolean(row.fromCatalog)}");
  });
});
