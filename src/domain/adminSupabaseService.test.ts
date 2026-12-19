import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  SYSTEM_GOVERNANCE_SETTING_KEY,
  createAcademicYearInDb,
  createBatchInDb,
  createSemesterInDb,
  createSubjectInDb,
  createUserAccount,
  dispatchAnnouncementNotificationsViaEdge,
  fetchAdminSettingsBundle,
  fetchStudent360Record,
  listAuditLogsPage,
  listProfilesPage,
  publishSgiRuleVersionInDb,
  reassignStudentMentorInDb,
  requireAdminAuditLog,
  requireAuthenticatedAdminClient,
  saveSystemGovernanceSettingsInDb,
  setUserAccountStatus,
  updateAcademicYearStatusInDb,
  updateBatchInDb,
  updateSemesterStatusInDb,
  updateSubjectInDb,
  updateUserAccount,
} from "@/services/adminSupabaseService";

interface QueryLog {
  table: string;
  op: "select" | "insert" | "update" | "upsert";
  selectCols?: string;
  filters: Array<{ kind: string; args: unknown[] }>;
  payload?: unknown;
  range?: [number, number];
}

interface FakeClientConfig {
  sessionUserId?: string | null;
  callerProfile?: Record<string, unknown> | null;
  profileError?: string | null;
  tables?: Record<string, Array<Record<string, unknown>>>;
  onRpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: { message: string } | null };
  onFunctionInvoke?: (
    fnName: string,
    options?: { body?: Record<string, unknown> }
  ) => Promise<{ data: unknown; error: unknown }>;
  onMutateError?: (table: string, op: string) => { message: string } | null;
  onSelectError?: (table: string) => { message: string } | null;
}

function createFakeAdminSupabase(cfg: FakeClientConfig = {}) {
  const queries: QueryLog[] = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const fnCalls: Array<{ fnName: string; body: Record<string, unknown> | undefined }> = [];
  const tables: Record<string, Array<Record<string, unknown>>> = {
    profiles: [],
    academic_years: [],
    batches: [],
    semesters: [],
    subjects: [],
    sgi_rule_versions: [],
    system_settings: [],
    audit_logs: [],
    scheduled_job_runs: [],
    attendance_threshold_alerts: [],
    monthly_attendance_reports: [],
    announcements: [],
    ...(cfg.tables ?? {}),
  };

  const callerProfile =
    cfg.callerProfile !== undefined
      ? cfg.callerProfile
      : {
          id: "admin-uuid-1",
          role: "admin",
          identifier: "ADMIN-001",
          name: "Root Admin",
          email: "admin@thgroups.edu",
          account_status: "Active",
        };

  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session:
            cfg.sessionUserId === null
              ? null
              : { user: { id: cfg.sessionUserId ?? "admin-uuid-1" } },
        },
        error: null,
      }),
    },
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ fn, args });
      if (fn === "resolve_login_email") {
        return { data: null, error: null, status: 200 };
      }
      if (cfg.onRpc) {
        return cfg.onRpc(fn, args);
      }
      return { data: "audit-uuid-1", error: null };
    },
    functions: {
      invoke: async (fnName: string, options?: { body?: Record<string, unknown> }) => {
        fnCalls.push({ fnName, body: options?.body });
        if (cfg.onFunctionInvoke) {
          return cfg.onFunctionInvoke(fnName, options);
        }
        return { data: { ok: true }, error: null };
      },
    },
    from: (table: string) => {
      const log: QueryLog = { table, op: "select", filters: [] };
      queries.push(log);
      let headOnly = false;
      let wantSingle = false;
      let wantMaybeSingle = false;
      let mutationErr: { message: string } | null = null;
      let mutatedRows: Array<Record<string, unknown>> | null = null;

      const applyFilters = (rows: Array<Record<string, unknown>>) => {
        let out = [...rows];
        for (const f of log.filters) {
          if (f.kind === "eq") {
            const [col, val] = f.args as [string, unknown];
            out = out.filter((r) => r[col] === val);
          } else if (f.kind === "in") {
            const [col, vals] = f.args as [string, unknown[]];
            out = out.filter((r) => vals.includes(r[col]));
          } else if (f.kind === "or") {
            const expr = String(f.args[0] ?? "");
            const match = /\.ilike\.%([^%]+)%/.exec(expr);
            if (match) {
              const needle = match[1].toLowerCase();
              const cols = expr
                .split(",")
                .map((part) => part.split(".ilike.")[0].trim())
                .filter(Boolean);
              out = out.filter((r) =>
                cols.some((c) => String(r[c] ?? "").toLowerCase().includes(needle))
              );
            }
          }
        }
        return out;
      };

      const execute = () => {
        if (mutationErr) {
          return { data: null, count: null, error: mutationErr };
        }
        if (log.op === "select") {
          const selectErr = cfg.onSelectError?.(table) ?? null;
          if (selectErr) {
            return { data: null, count: null, error: selectErr };
          }
        }
        // Special case: caller profile self-lookup during auth verification
        if (
          table === "profiles" &&
          log.op === "select" &&
          wantSingle &&
          log.filters.some((f) => f.kind === "eq" && f.args[0] === "id")
        ) {
          if (cfg.profileError) {
            return { data: null, error: { message: cfg.profileError } };
          }
          if (!callerProfile) {
            return { data: null, error: { message: "Profile not found" } };
          }
          return { data: callerProfile, error: null };
        }

        const source = mutatedRows ?? applyFilters(tables[table] ?? []);
        const total = source.length;
        const ranged = log.range ? source.slice(log.range[0], log.range[1] + 1) : source;

        if (wantSingle) {
          return {
            data: ranged[0] ?? null,
            error: ranged[0] ? null : { message: "No rows found" },
          };
        }
        if (wantMaybeSingle) {
          return { data: ranged[0] ?? null, error: null };
        }
        if (headOnly) {
          return { data: null, count: total, error: null };
        }
        return { data: ranged, count: total, error: null };
      };

      const builder: Record<string, any> = {
        select: (cols?: string, opts?: { count?: string; head?: boolean }) => {
          if (cols) log.selectCols = cols;
          if (opts?.head) headOnly = true;
          return builder;
        },
        insert: (payload: Record<string, unknown>) => {
          log.op = "insert";
          log.payload = payload;
          const err = cfg.onMutateError?.(table, "insert") ?? null;
          if (err) {
            mutationErr = err;
          } else {
            const row = {
              id: payload.id ?? `${table}-${(tables[table]?.length ?? 0) + 1}`,
              created_at: "2026-12-06T00:00:00Z",
              updated_at: "2026-12-06T00:00:00Z",
              effective_from: "2026-12-06T00:00:00Z",
              ...payload,
            };
            tables[table] = [...(tables[table] ?? []), row];
            mutatedRows = [row];
          }
          return builder;
        },
        update: (payload: Record<string, unknown>) => {
          log.op = "update";
          log.payload = payload;
          const err = cfg.onMutateError?.(table, "update") ?? null;
          if (err) {
            mutationErr = err;
          }
          return builder;
        },
        upsert: (payload: Record<string, unknown>) => {
          log.op = "upsert";
          log.payload = payload;
          const err = cfg.onMutateError?.(table, "upsert") ?? null;
          if (err) {
            mutationErr = err;
          } else {
            const row = { ...payload };
            tables[table] = [row];
            mutatedRows = [row];
          }
          return builder;
        },
        eq: (col: string, val: unknown) => {
          log.filters.push({ kind: "eq", args: [col, val] });
          if (log.op === "update" && !mutationErr) {
            const matches = applyFilters(tables[table] ?? []);
            const payload = log.payload as Record<string, unknown>;
            mutatedRows = matches.map((m) => Object.assign(m, payload));
          }
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          log.filters.push({ kind: "in", args: [col, vals] });
          return builder;
        },
        or: (expr: string) => {
          log.filters.push({ kind: "or", args: [expr] });
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        range: (from: number, to: number) => {
          log.range = [from, to];
          return builder;
        },
        single: () => {
          wantSingle = true;
          return Promise.resolve(execute());
        },
        maybeSingle: () => {
          wantMaybeSingle = true;
          return Promise.resolve(execute());
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown
        ) => Promise.resolve(execute()).then(onFulfilled, onRejected),
      };

      return builder;
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    queries,
    rpcCalls,
    fnCalls,
    tables,
  };
}

describe("Phase 1 Admin live Supabase integration & security controls", () => {
  it("enforces authenticated active admin verification and rejects non-admin or suspended accounts", async () => {
    await expect(requireAuthenticatedAdminClient(null)).rejects.toThrow(/not configured/i);

    const unauthed = createFakeAdminSupabase({ sessionUserId: null });
    await expect(requireAuthenticatedAdminClient(unauthed.client)).rejects.toThrow(
      /Admin session required/i
    );

    const student = createFakeAdminSupabase({
      callerProfile: {
        id: "stu-1",
        role: "student",
        identifier: "22CSE048",
        name: "Student",
        email: "stu@thgroups.edu",
        account_status: "Active",
      },
    });
    await expect(requireAuthenticatedAdminClient(student.client)).rejects.toThrow(
      /Unauthorized: active Administrator role/i
    );

    const suspendedAdmin = createFakeAdminSupabase({
      callerProfile: {
        id: "adm-2",
        role: "admin",
        identifier: "ADMIN-002",
        name: "Suspended Admin",
        email: "adm2@thgroups.edu",
        account_status: "Suspended",
      },
    });
    await expect(requireAuthenticatedAdminClient(suspendedAdmin.client)).rejects.toThrow(
      /currently Suspended/i
    );
  });

  it("queries public.profiles with server-side pagination, sanitized search, and role/cohort filters", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        profiles: [
          {
            id: "u-1",
            role: "student",
            identifier: "22CSE048",
            roll_no: "22CSE048",
            reg_no: "INT22CSE0048",
            name: "Aarav Karthik",
            email: "22cse048@thgroups.edu",
            phone: "9999999999",
            department: "CSE",
            year_label: "III Year",
            section: "A",
            batch_no: "11TCS20",
            current_semester: 5,
            assigned_mentor_code: "MTR-CSE-014",
            account_status: "Active",
          },
          {
            id: "u-2",
            role: "mentor",
            identifier: "MTR-CSE-014",
            mentor_code: "MTR-CSE-014",
            name: "Dr. Meenakshi",
            email: "meenakshi@thgroups.edu",
            phone: "9888888888",
            department: "CSE",
            year_label: "All",
            section: "All",
            batch_no: "11TCS20",
            current_semester: 5,
            account_status: "Active",
          },
        ],
      },
    });

    const res = await listProfilesPage(
      {
        roleFilter: "student",
        department: "CSE",
        yearLabel: "III Year",
        batchNo: "11TCS20",
        accountStatus: "Active",
        search: "22CSE048,()",
        page: 2,
        pageSize: 8,
      },
      fake.client
    );

    const listQuery = fake.queries.find((q) => q.table === "profiles" && q.range);
    expect(listQuery?.range).toEqual([8, 15]);
    expect(listQuery?.filters.some((f) => f.kind === "eq" && f.args[0] === "role" && f.args[1] === "student")).toBe(true);
    expect(listQuery?.filters.some((f) => f.kind === "or" && String(f.args[0]).includes("22CSE048") && !String(f.args[0]).includes("()"))).toBe(true);
    expect(res.roleCounts).toEqual({ students: 1, mentors: 1, admins: 0 });
  });

  it("routes user creation, permitted updates, status changes, and mentor reassignment through admin-manage-users and surfaces server errors", async () => {
    const fake = createFakeAdminSupabase({
      onFunctionInvoke: async (_fn, opts) => {
        const body = opts?.body ?? {};
        if (body.action === "SET_STATUS") {
          return {
            data: null,
            error: {
              message: "Edge Function returned a non-2xx status code",
              context: new Response(
                JSON.stringify({
                  error: "Administrators cannot deactivate or suspend their own active session.",
                }),
                { status: 400 }
              ),
            },
          };
        }
        return {
          data: {
            user: {
              id: "new-user-uuid",
              role: (body.payload as Record<string, unknown>)?.role ?? "student",
              identifier: (body.payload as Record<string, unknown>)?.identifier ?? "23CSE101",
              name: (body.payload as Record<string, unknown>)?.name ?? "Kaviya Priya",
              email: (body.payload as Record<string, unknown>)?.email ?? "kaviya@thgroups.edu",
              phone: "9876543210",
              department: "CSE",
              year_label: "II Year",
              section: "A",
              batch_no: "11TCS20",
              current_semester: 3,
              assigned_mentor_code: "MTR-CSE-014",
              account_status: "Active",
              profile_completed: true,
              created_at: "2026-12-06T00:00:00Z",
            },
          },
          error: null,
        };
      },
    });

    await expect(
      createUserAccount(
        {
          role: "mentor",
          identifier: "MTG 000",
          name: "Dr. Karthik",
          email: "karthik@thgroups.edu",
          password: "StrongPassword!1",
          department: "CSE",
          yearLabel: "III Year",
          section: "A",
          batchNo: "All",
          currentSemester: 5,
        },
        undefined,
        fake.client
      )
    ).rejects.toThrow(/must not contain spaces/i);

    await expect(
      createUserAccount(
        {
          role: "student",
          identifier: "23CSE101",
          name: "Kaviya Priya",
          email: "kaviya@thgroups.edu",
          password: "short",
          department: "CSE",
          yearLabel: "II Year",
          section: "A",
          batchNo: "11TCS20",
          currentSemester: 3,
        },
        undefined,
        fake.client
      )
    ).rejects.toThrow(/at least 8 characters/i);

    const created = await createUserAccount(
      {
        role: "admin",
        identifier: "admin-002",
        name: "Operations Admin",
        email: "ops@thgroups.edu",
        password: "StrongPassword!1",
        department: "Administration",
        yearLabel: "All",
        section: "All",
        batchNo: "All",
        currentSemester: 5,
      },
      "Provision secondary admin",
      fake.client
    );
    expect(created.identifier).toBe("ADMIN-002");
    expect(fake.fnCalls[0]).toEqual({
      fnName: "admin-manage-users",
      body: expect.objectContaining({
        action: "CREATE_USER",
        payload: expect.objectContaining({ role: "admin", identifier: "ADMIN-002" }),
      }),
    });

    // Update sends permitted fields only (never role/identifier/account_status)
    await updateUserAccount(
      "new-user-uuid",
      { name: "Updated Name", department: "CSE" },
      "Correct spelling",
      fake.client
    );
    const updateBody = fake.fnCalls[1].body?.payload as Record<string, unknown>;
    expect(updateBody.role).toBeUndefined();
    expect(updateBody.identifier).toBeUndefined();
    expect(updateBody.account_status).toBeUndefined();

    await reassignStudentMentorInDb("stu-uuid", "mtr-ece-003", "Cohort shift", fake.client);
    expect(fake.fnCalls[2].body).toEqual({
      action: "REASSIGN_MENTOR",
      payload: { studentId: "stu-uuid", mentorCode: "MTR-ECE-003" },
      reason: "Cohort shift",
    });

    // Edge Function 400 JSON error body is extracted accurately
    await expect(
      setUserAccountStatus("admin-uuid-1", "Suspended", "Self check", fake.client)
    ).rejects.toThrow(/cannot deactivate or suspend their own active session/i);

    // Mentor creation without yearLabel/section/currentSemester normalizes to "All" and semester 1
    await createUserAccount(
      {
        role: "mentor",
        identifier: "MTR-CSE-099",
        name: "Dr. Meera",
        email: "meera@thgroups.edu",
        password: "StrongPassword!1",
        department: "CSE",
        batchNo: "11TCS20",
      },
      "Provision mentor without year/sec",
      fake.client
    );
    const mentorCallPayload = fake.fnCalls[4].body?.payload as Record<string, unknown>;
    expect(mentorCallPayload.year_label).toBe("All");
    expect(mentorCallPayload.section).toBe("All");
    expect(mentorCallPayload.current_semester).toBe(1);
    expect(mentorCallPayload.batch_no).toBe("11TCS20");

    // Student creation without explicit currentSemester safely defaults to 1
    await createUserAccount(
      {
        role: "student",
        identifier: "25CSR101",
        name: "Aarav S",
        email: "aarav@thgroups.edu",
        password: "StrongPassword!1",
        department: "CSE",
        yearLabel: "I Year",
        section: "A",
        batchNo: "14TCS01",
      },
      "Provision student without manual semester prompt",
      fake.client
    );
    const studentCallPayload = fake.fnCalls[5].body?.payload as Record<string, unknown>;
    expect(studentCallPayload.year_label).toBe("I Year");
    expect(studentCallPayload.section).toBe("A");
    expect(studentCallPayload.current_semester).toBe(1);
  });

  it("persists academic configuration CRUD, SGI rule versions, batches, and requires non-swallowed audit RPCs", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        profiles: [
          {
            id: "mentor-1",
            role: "mentor",
            identifier: "MTR-CSE-014",
            account_status: "Active",
          },
        ],
        sgi_rule_versions: [
          {
            id: "rule-v1",
            version_number: 1,
            effective_from: "2026-07-01T00:00:00Z",
            academic_weight: 0.4,
            skills_weight: 0.2,
            projects_weight: 0.1,
            activities_weight: 0.2,
            discipline_weight: 0.1,
            cat1_max_marks: 50,
            cat2_max_marks: 50,
            cat3_max_marks: 100,
            ca_max_marks: 100,
            attendance_warning_pct: 75,
            attendance_excellent_pct: 90,
            projects_enabled: true,
            notes: "Initial",
            updated_by: "ADMIN-001",
            is_active: true,
          },
        ],
      },
    });

    const ay = await createAcademicYearInDb(
      { label: "2026 – 2027", startDate: "2026-07-01", endDate: "2027-05-30", status: "ACTIVE" },
      fake.client
    );
    await updateAcademicYearStatusInDb(ay, "CLOSED", "Year closed", fake.client);

    const batch = await createBatchInDb(
      {
        batchNo: "11TCS20",
        academicYearId: ay.id,
        academicYearLabel: ay.label,
        department: "CSE",
        yearLabel: "III Year",
        section: "A",
        semesterNo: 5,
        assignedMentorCode: "MTR-CSE-014",
        status: "ACTIVE",
      },
      fake.client
    );
    expect(batch.batchNo).toBe("11TCS20");

    const sem = await createSemesterInDb(
      {
        academicYearId: ay.id,
        academicYearLabel: ay.label,
        semesterNo: 5,
        department: "CSE",
        batchNo: "11TCS20",
        startDate: "2026-07-01",
        endDate: "2026-12-20",
        status: "OPEN",
      },
      fake.client
    );
    const closed = await updateSemesterStatusInDb(sem, "CLOSED", "Exams done", fake.client);
    const reopened = await updateSemesterStatusInDb(closed, "OPEN", "Re-entry window", fake.client);
    expect(reopened.reopenCount).toBe(1);

    const sub = await createSubjectInDb(
      {
        code: "CS3501",
        fullName: "Distributed Systems",
        shortName: "DS",
        subjectType: "Theory",
        credits: 4,
        semesterNo: 5,
        department: "CSE",
        batchNo: "11TCS20",
        facultyName: "Dr. Meenakshi Sundaram",
        isActive: true,
      },
      fake.client
    );
    const updSub = await updateSubjectInDb(sub, { isActive: false }, fake.client);
    expect(updSub.isActive).toBe(false);

    // Invalid SGI weight sum rejected before DB write
    await expect(
      publishSgiRuleVersionInDb(
        {
          academicWeightPct: 50,
          skillsWeightPct: 20,
          projectsWeightPct: 10,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          cat1MaxMarks: 50,
          cat2MaxMarks: 50,
          cat3MaxMarks: 100,
          caMaxMarks: 100,
          attendanceWarningPct: 75,
          attendanceExcellentPct: 90,
          projectsEnabled: true,
          notes: "Bad sum",
        },
        [],
        fake.client
      )
    ).rejects.toThrow(/100%/);

    await expect(
      publishSgiRuleVersionInDb(
        {
          academicWeightPct: 45,
          skillsWeightPct: 20,
          projectsWeightPct: 5,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          cat1MaxMarks: 50,
          cat2MaxMarks: 50,
          cat3MaxMarks: 100,
          caMaxMarks: 100,
          attendanceWarningPct: 75,
          attendanceExcellentPct: 90,
          projectsEnabled: true,
          notes: "Cannot alter mandatory 40/20/10/20/10 weights",
        },
        [],
        fake.client
      )
    ).rejects.toThrow(/Projects/i);

    const v2 = await publishSgiRuleVersionInDb(
      {
        academicWeightPct: 40,
        skillsWeightPct: 20,
        projectsWeightPct: 10,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        cat1MaxMarks: 60,
        cat2MaxMarks: 50,
        cat3MaxMarks: 100,
        caMaxMarks: 100,
        attendanceWarningPct: 80,
        attendanceExcellentPct: 90,
        projectsEnabled: true,
        notes: "Council revision AC-2026-09",
      },
      [
        {
          id: "rule-v1",
          versionNumber: 1,
          effectiveFrom: "2026-07-01T00:00:00Z",
          academicWeightPct: 40,
          skillsWeightPct: 20,
          projectsWeightPct: 10,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          cat1MaxMarks: 50,
          cat2MaxMarks: 50,
          cat3MaxMarks: 100,
          caMaxMarks: 100,
          attendanceWarningPct: 75,
          attendanceExcellentPct: 90,
          projectsEnabled: true,
          notes: "Initial",
          updatedBy: "ADMIN-001",
          isActive: true,
        },
      ],
      fake.client
    );
    expect(v2.versionNumber).toBe(2);
    expect(v2.cat1MaxMarks).toBe(60);
    expect(fake.tables.sgi_rule_versions[0].is_active).toBe(false);
    expect(fake.tables.sgi_rule_versions[1].cat1_max_marks).toBe(60);
    expect(fake.rpcCalls.filter((c) => c.fn === "admin_create_audit_log").length).toBe(9);
  });

  it("enforces Academic Year -> Batch -> Semester prerequisites and auto-fetches AY dates", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        profiles: [
          {
            id: "mentor-1",
            role: "mentor",
            identifier: "MTR-CSE-014",
            account_status: "Active",
          },
        ],
      },
    });

    await expect(
      createBatchInDb(
        {
          batchNo: "99TCS01",
          academicYearId: "",
          academicYearLabel: "2026 – 2027",
          department: "CSE",
          yearLabel: "I Year",
          section: "A",
          assignedMentorCode: "MTR-CSE-014",
          status: "ACTIVE",
        },
        fake.client
      )
    ).rejects.toThrow(/Academic Year/i);

    const ay = await createAcademicYearInDb(
      { label: "2027 – 2028", startDate: "2027-07-10", endDate: "2028-05-25", status: "ACTIVE" },
      fake.client
    );

    const noSemBatch = await createBatchInDb(
      {
        batchNo: "14TCS02",
        academicYearId: ay.id,
        academicYearLabel: ay.label,
        department: "CSE",
        yearLabel: "I Year",
        section: "A",
        assignedMentorCode: "MTR-CSE-014",
        status: "ACTIVE",
      },
      fake.client
    );
    expect(noSemBatch.batchNo).toBe("14TCS02");

    await expect(
      createSemesterInDb(
        {
          semesterNo: 1,
          batchNo: "NONEXISTENT-BATCH",
          status: "OPEN",
        },
        fake.client
      )
    ).rejects.toThrow(/does not exist/i);

    const autoDateSem = await createSemesterInDb(
      {
        semesterNo: 1,
        batchNo: "14TCS02",
        status: "OPEN",
      },
      fake.client
    );
    expect(autoDateSem.department).toBe("CSE");
    expect(autoDateSem.academicYearLabel).toBe(ay.label);
    expect(autoDateSem.startDate).toBe("2027-07-10");
    expect(autoDateSem.endDate).toBe("2028-05-25");

    const ayNext = await createAcademicYearInDb(
      { label: "2028 – 2029", startDate: "2028-06-15", endDate: "2029-05-15", status: "UPCOMING" },
      fake.client
    );

    const explicitAySem = await createSemesterInDb(
      {
        academicYearId: ayNext.id,
        academicYearLabel: ayNext.label,
        semesterNo: 3,
        batchNo: "14TCS02",
        status: "OPEN",
      },
      fake.client
    );
    expect(explicitAySem.academicYearLabel).toBe("2028 – 2029");
    expect(
      fake.tables.semesters.find((s) => s.id === explicitAySem.id)?.academic_year_id
    ).toBe(ayNext.id);
    expect(explicitAySem.startDate).toBe("2028-06-15");
    expect(explicitAySem.endDate).toBe("2029-05-15");

    const relinkedBatch = await updateBatchInDb(
      noSemBatch,
      {
        academicYearId: ayNext.id,
        academicYearLabel: ayNext.label,
        yearLabel: "II Year",
        semesterNo: 3,
        section: "All",
        reason: "Promoted cohort to II Year",
      },
      fake.client
    );
    expect(relinkedBatch.batchNo).toBe("14TCS02");
    expect(relinkedBatch.academicYearId).toBe(ayNext.id);
    expect(relinkedBatch.academicYearLabel).toBe("2028 – 2029");
    expect(relinkedBatch.yearLabel).toBe("II Year");
    expect(relinkedBatch.semesterNo).toBe(3);
    expect(relinkedBatch.section).toBe("All");

    const batchAudit = fake.rpcCalls.filter(
      (c) =>
        c.fn === "admin_create_audit_log" &&
        (c.args as Record<string, unknown>).p_action === "BATCH_UPDATED"
    );
    expect(batchAudit.length).toBe(1);

    await expect(
      updateBatchInDb(relinkedBatch, { academicYearId: "missing-ay" }, fake.client)
    ).rejects.toThrow(/does not exist/i);
    await expect(
      updateBatchInDb(relinkedBatch, { semesterNo: 9 }, fake.client)
    ).rejects.toThrow(/between 1 and 8/i);
  });

  it("never swallows audit RPC failures and queries public.audit_logs with normalized filters", async () => {
    const failingAudit = createFakeAdminSupabase({
      onRpc: (fn) => {
        if (fn === "admin_create_audit_log") {
          return { data: null, error: { message: "Unauthorized audit log attempt" } };
        }
        return { data: null, error: null };
      },
    });

    await expect(
      requireAdminAuditLog(failingAudit.client, {
        action: "SETTINGS_UPDATED",
        entityType: "SETTINGS",
        entityId: SYSTEM_GOVERNANCE_SETTING_KEY,
        reason: "Audit failure propagation test",
      })
    ).rejects.toThrow(/Audit logging failed/i);

    const auditReader = createFakeAdminSupabase({
      tables: {
        audit_logs: [
          {
            id: "aud-1",
            action: "USER_CREATED",
            entity_type: "profile",
            entity_id: "23CSE101",
            actor_identifier: "ADMIN-001",
            actor_role: "admin",
            previous_value: null,
            updated_value: { role: "student", department: "CSE" },
            reason: "Initial enrollment",
            created_at: "2026-12-06T00:10:00Z",
          },
          {
            id: "aud-2",
            action: "SYSTEM_SETTINGS_UPDATED",
            entity_type: "SETTINGS",
            entity_id: SYSTEM_GOVERNANCE_SETTING_KEY,
            actor_identifier: "ADMIN-001",
            actor_role: "admin",
            previous_value: { sessionTimeoutMinutes: 60 },
            updated_value: { sessionTimeoutMinutes: 45 },
            reason: "Hardening",
            created_at: "2026-12-06T00:05:00Z",
          },
        ],
      },
    });

    const userLogs = await listAuditLogsPage(
      { entityType: "USER", actorRole: "admin", search: "23CSE101", page: 1, pageSize: 12 },
      auditReader.client
    );
    expect(userLogs.totalCount).toBe(1);
    expect(userLogs.rows[0].entityType).toBe("USER");
    expect(userLogs.rows[0].updatedValue).toContain("role: student");
  });

  it("loads genuine system_settings, scheduled_job_runs, and invokes admin-institution-ops cleanly", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        scheduled_job_runs: [
          {
            id: "job-1",
            job_name: "scheduled-attendance-monitor",
            reporting_key: "2026-12",
            status: "SUCCESS",
            processed_count: 12,
            skipped_count: 0,
            error_count: 0,
            summary: "Completed",
            executed_at: "2026-12-06T00:00:00Z",
          },
        ],
        attendance_threshold_alerts: [{ id: "alt-1", is_active_breach: true }],
        monthly_attendance_reports: [{ id: "rep-1" }, { id: "rep-2" }],
        announcements: [
          {
            id: "ann-1",
            title: "Semester 5 Schedule",
            category_type: "Circular",
            target_role: "Students",
            status: "PUBLISHED",
            created_at: "2026-12-06T00:00:00Z",
          },
        ],
      },
      onFunctionInvoke: async () => ({
        data: { ok: true, recipientsMatched: 10, recipientsNotified: 10 },
        error: null,
      }),
    });

    const bundle = await fetchAdminSettingsBundle(fake.client);
    expect(bundle.persistedInDb).toBe(false);
    expect(bundle.activeBreachAlertsCount).toBe(1);
    expect(bundle.monthlyReportsCount).toBe(2);
    expect(bundle.jobRuns[0].status).toBe("SUCCESS");

    const saved = await saveSystemGovernanceSettingsInDb(
      { ...bundle.settings, sessionTimeoutMinutes: 45 },
      bundle.settings,
      "Strict security policy",
      fake.client
    );
    expect(saved.sessionTimeoutMinutes).toBe(45);
    expect(fake.tables.system_settings[0].setting_key).toBe(SYSTEM_GOVERNANCE_SETTING_KEY);

    const dispatch = await dispatchAnnouncementNotificationsViaEdge("ann-1", fake.client);
    expect(dispatch).toEqual({ recipientsMatched: 10, recipientsNotified: 10 });
    expect(fake.fnCalls[0]).toEqual({
      fnName: "admin-institution-ops",
      body: { operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS", announcementId: "ann-1" },
    });
  });

  it("queries valid Student 360 columns on coding_profiles, sap_submissions, and leap_applications without fabricating missing tier data", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        student_academics: [
          {
            id: "acad-1",
            student_id: "stu-uuid-360",
            academic_year_label: "2025-2026",
            semester_no: 5,
            gpa: 8.75,
            cgpa: 8.62,
            final_sgi: 8.4,
            sgi_grade: "A",
            attendance_pct: 91.5,
            approval_status: "VERIFIED",
          },
        ],
        coding_profiles: [
          {
            student_id: "stu-uuid-360",
            platform: "LeetCode",
            username: "aarav_lc",
            sync_status: "Synced",
            snapshot_data: { totalSolved: 142 },
            last_successful_sync_at: "2026-12-08T10:00:00Z",
          },
          {
            student_id: "stu-uuid-360",
            platform: "HackerRank",
            username: "aarav_hr",
            sync_status: "Data Unavailable",
            snapshot_data: null,
            last_successful_sync_at: null,
          },
        ],
        sap_submissions: [
          { student_id: "stu-uuid-360", status: "APPROVED", awarded_points: 45 },
          { student_id: "stu-uuid-360", status: "APPROVED", awarded_points: 30 },
          { student_id: "stu-uuid-360", status: "PENDING", awarded_points: null },
        ],
        leap_applications: [
          {
            student_id: "stu-uuid-360",
            enrollment_decision: "ACCEPTED",
            lifecycle_state: "LOCKED",
            willing: "YES",
            is_locked: true,
            submitted_at: "2026-12-07T09:30:00Z",
          },
        ],
      },
    });

    const snap = await fetchStudent360Record("stu-uuid-360", fake.client);

    const codingQuery = fake.queries.find((q) => q.table === "coding_profiles");
    expect(codingQuery?.selectCols).toContain("snapshot_data");
    expect(codingQuery?.selectCols).toContain("last_successful_sync_at");
    expect(codingQuery?.selectCols).not.toMatch(/total_solved|public_repo_count|last_synced_at/);

    const sapQuery = fake.queries.find((q) => q.table === "sap_submissions");
    expect(sapQuery?.selectCols).toContain("awarded_points");
    expect(sapQuery?.selectCols).not.toContain("verified_points");

    const leapQuery = fake.queries.find((q) => q.table === "leap_applications");
    expect(leapQuery?.selectCols).toContain("enrollment_decision");
    expect(leapQuery?.selectCols).toContain("lifecycle_state");
    expect(leapQuery?.selectCols).not.toContain("assigned_tier");

    expect(snap.codingProfiles).toEqual([
      {
        platform: "LeetCode",
        username: "aarav_lc",
        syncStatus: "Synced",
        totalSolved: 142,
        publicRepoCount: null,
        lastSyncedAt: "2026-12-08T10:00:00Z",
      },
      {
        platform: "HackerRank",
        username: "aarav_hr",
        syncStatus: "Data Unavailable",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
    ]);
    expect(snap.sapSummary).toEqual({
      totalSubmissions: 3,
      approvedCount: 2,
      pendingCount: 1,
      approvedPoints: 75,
    });
    expect(snap.leapApplication).toEqual({
      enrollmentDecision: "ACCEPTED",
      lifecycleState: "LOCKED",
      willing: "YES",
      assignedTier: null,
      tierAvailable: false,
      isLocked: true,
      submittedAt: "2026-12-07T09:30:00Z",
    });
  });

  it("handles Student 360 snapshot_data edge cases (null, {}, [], malformed/valid JSON strings, numeric strings, NaN/Infinity) and empty results safely", async () => {
    const fakeMalformed = createFakeAdminSupabase({
      tables: {
        student_academics: [],
        coding_profiles: [
          {
            student_id: "stu-edge-1",
            platform: "LeetCode",
            username: "edge_null",
            sync_status: "Data Unavailable",
            snapshot_data: null,
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "GitHub",
            username: "edge_empty_obj",
            sync_status: "Connected",
            snapshot_data: {},
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "HackerRank",
            username: "edge_array",
            sync_status: "Data Unavailable",
            snapshot_data: [1, 2, 3],
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "LeetCode",
            username: "edge_bad_json",
            sync_status: "Sync Failed",
            snapshot_data: "{not valid json",
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "LeetCode",
            username: "edge_valid_json_str",
            sync_status: "Synced",
            snapshot_data: '{"totalSolved": 95, "publicRepoCount": 12}',
            last_successful_sync_at: "2026-12-08T11:00:00Z",
          },
          {
            student_id: "stu-edge-1",
            platform: "LeetCode",
            username: "edge_num_strings",
            sync_status: "Synced",
            snapshot_data: { totalSolved: "142", publicRepoCount: "7" },
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "GitHub",
            username: "edge_non_finite",
            sync_status: "Synced",
            snapshot_data: { totalSolved: Number.NaN, publicRepoCount: Number.POSITIVE_INFINITY },
            last_successful_sync_at: null,
          },
          {
            student_id: "stu-edge-1",
            platform: "GitHub",
            username: "edge_missing_metrics",
            sync_status: "Synced",
            snapshot_data: { username: "only_handle" },
            last_successful_sync_at: null,
          },
        ],
        sap_submissions: [],
        leap_applications: [],
      },
    });

    const snap = await fetchStudent360Record("stu-edge-1", fakeMalformed.client);
    expect(snap.academics).toEqual([]);
    expect(snap.sapSummary).toEqual({
      totalSubmissions: 0,
      approvedCount: 0,
      pendingCount: 0,
      approvedPoints: 0,
    });
    expect(snap.leapApplication).toBeNull();
    expect(snap.codingProfiles).toEqual([
      {
        platform: "LeetCode",
        username: "edge_null",
        syncStatus: "Data Unavailable",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "GitHub",
        username: "edge_empty_obj",
        syncStatus: "Connected",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "HackerRank",
        username: "edge_array",
        syncStatus: "Data Unavailable",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "LeetCode",
        username: "edge_bad_json",
        syncStatus: "Sync Failed",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "LeetCode",
        username: "edge_valid_json_str",
        syncStatus: "Synced",
        totalSolved: 95,
        publicRepoCount: 12,
        lastSyncedAt: "2026-12-08T11:00:00Z",
      },
      {
        platform: "LeetCode",
        username: "edge_num_strings",
        syncStatus: "Synced",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "GitHub",
        username: "edge_non_finite",
        syncStatus: "Synced",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
      {
        platform: "GitHub",
        username: "edge_missing_metrics",
        syncStatus: "Synced",
        totalSolved: null,
        publicRepoCount: null,
        lastSyncedAt: null,
      },
    ]);

    const fakeAllEmpty = createFakeAdminSupabase({
      tables: {
        student_academics: [],
        coding_profiles: [],
        sap_submissions: [],
        leap_applications: [],
      },
    });
    const emptySnap = await fetchStudent360Record("stu-empty", fakeAllEmpty.client);
    expect(emptySnap).toEqual({
      academics: [],
      codingProfiles: [],
      sapSummary: {
        totalSubmissions: 0,
        approvedCount: 0,
        pendingCount: 0,
        approvedPoints: 0,
      },
      leapApplication: null,
    });
  });

  it("preserves Migration 0009 governance keys on save, loads SYSTEM_SETTINGS audit history, and isolates secondary telemetry errors", async () => {
    const fake = createFakeAdminSupabase({
      tables: {
        system_settings: [
          {
            setting_key: SYSTEM_GOVERNANCE_SETTING_KEY,
            category: "governance",
            setting_value: {
              institutionName: "TH Groups Engineering College",
              contactEmail: "sgi.support@thgroups.edu",
              allowStudentSignup: false,
              requireMentorApprovalForRegistration: true,
              requireTurnstileForRegistration: true,
              customGovernanceFlag: "preserved",
            },
            updated_by: "migration_0009",
            updated_at: "2026-12-06T00:00:00Z",
          },
        ],
        audit_logs: [
          {
            id: "aud-sys-1",
            action: "SYSTEM_SETTINGS_UPDATED",
            entity_type: "SYSTEM_SETTINGS",
            entity_id: SYSTEM_GOVERNANCE_SETTING_KEY,
            actor_identifier: "ADMIN-001",
            actor_role: "admin",
            previous_value: { allowStudentSignup: false },
            updated_value: { allowStudentSignup: false, sessionTimeoutMinutes: 45 },
            reason: "Adjusted session timeout",
            created_at: "2026-12-07T00:00:00Z",
          },
        ],
      },
      onRpc: (fn, args) => {
        if (fn === "admin_upsert_system_setting") {
          return {
            data: {
              setting_key: args.p_setting_key,
              category: args.p_category,
              setting_value: args.p_setting_value,
              updated_by: "ADMIN-001",
              updated_at: "2026-12-10T09:00:00Z",
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });

    const bundle = await fetchAdminSettingsBundle(fake.client);
    expect(bundle.persistedInDb).toBe(true);
    expect(bundle.settings.allowStudentSignup).toBe(false);
    expect(bundle.telemetryWarnings).toEqual([]);
    expect(bundle.settingsHistory).toHaveLength(1);
    expect(bundle.settingsHistory[0].entityType).toBe("SETTINGS");

    await saveSystemGovernanceSettingsInDb(
      {
        ...bundle.settings,
        preservedGovernanceKeys: undefined,
        requireMentorApprovalForRegistration: undefined,
        requireTurnstileForRegistration: undefined,
        sessionTimeoutMinutes: 30,
      },
      bundle.settings,
      "Policy hardening",
      fake.client
    );

    const upsertCall = fake.rpcCalls.find((c) => c.fn === "admin_upsert_system_setting");
    expect(upsertCall).toBeDefined();
    const sentVal = upsertCall!.args.p_setting_value as Record<string, unknown>;
    expect(sentVal.allowStudentSignup).toBe(false);
    expect(sentVal.requireMentorApprovalForRegistration).toBe(true);
    expect(sentVal.requireTurnstileForRegistration).toBe(true);
    expect(sentVal.customGovernanceFlag).toBe("preserved");
    expect(sentVal.preservedGovernanceKeys).toBeUndefined();

    const partialFail = createFakeAdminSupabase({
      tables: {
        system_settings: [
          {
            setting_key: SYSTEM_GOVERNANCE_SETTING_KEY,
            category: "governance",
            setting_value: { allowStudentSignup: false },
            updated_by: "migration_0009",
            updated_at: "2026-12-06T00:00:00Z",
          },
        ],
      },
      onSelectError: (table) => {
        if (
          table === "audit_logs" ||
          table === "scheduled_job_runs" ||
          table === "attendance_threshold_alerts" ||
          table === "monthly_attendance_reports" ||
          table === "announcements"
        ) {
          return { message: `permission denied for table ${table}` };
        }
        return null;
      },
    });

    const partialBundle = await fetchAdminSettingsBundle(partialFail.client);
    expect(partialBundle.persistedInDb).toBe(true);
    expect(partialBundle.settings.allowStudentSignup).toBe(false);
    expect(partialBundle.settingsHistory).toEqual([]);
    expect(partialBundle.jobRuns).toEqual([]);
    expect(partialBundle.activeBreachAlertsCount).toBe(0);
    expect(partialBundle.monthlyReportsCount).toBe(0);
    expect(partialBundle.publishedAnnouncements).toEqual([]);
    expect(partialBundle.telemetryWarnings).toHaveLength(5);

    const primaryFail = createFakeAdminSupabase({
      onSelectError: (table) =>
        table === "system_settings" ? { message: "system_settings read failed" } : null,
    });
    await expect(fetchAdminSettingsBundle(primaryFail.client)).rejects.toThrow(
      "Unable to fetch system settings: system_settings read failed"
    );
  });
});
