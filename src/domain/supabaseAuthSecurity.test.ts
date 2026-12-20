import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  authenticateWithSupabaseCredentials,
  buildProfileLookupErrorMessage,
  createAuthFlowController,
  isTransientProfileLookupError,
} from "@/context/MockAuthContext";
import {
  checkSupabaseConnectivity,
  createAdaptiveSupabaseStorage,
  getAuthPersistencePreference,
  isPreviewAuthEnabled,
  setAuthPersistencePreference,
} from "@/lib/supabase";

function makeAuthTestClient(overrides?: {
  sessionUser?: { id: string; email?: string } | null;
  rpcResult?: { data?: any; error?: any; status?: number };
  invokeResult?: { data?: any; error?: any };
  setSessionResult?: { data?: any; error?: any };
  signInResult?: { data?: any; error?: any };
  profileResult?: { data?: any; error?: any; status?: number };
  throwOnRpc?: Error;
  throwOnInvoke?: Error;
  onSetSessionCallback?: () => Promise<void> | void;
  onSignInCallback?: () => Promise<void> | void;
}) {
  const fromCalls: string[] = [];
  const rpcCalls: Array<{ fn: string; args: unknown }> = [];
  const invokeCalls: Array<{ fn: string; body: unknown }> = [];
  const signOutMock = vi.fn(async (_opts?: { scope?: string }) => ({ error: null }));

  const defaultProfile = {
    id: "u-stu-1",
    role: "student",
    identifier: "22CSE048",
    name: "Aarav Karthik",
    email: "22cse048@kongu.edu",
    department: "CSE",
    batch_no: "11TCS20",
    assigned_mentor_code: "MTR-CSE-014",
    account_status: "Active",
    avatar_url: null,
  };

  const resolvedProfile = overrides?.profileResult?.data ?? defaultProfile;
  const sessionUserId = resolvedProfile?.id ?? "u-stu-1";

  const setSessionMock = vi.fn(async (_tokens?: { access_token: string; refresh_token: string }) => {
    if (overrides?.onSetSessionCallback) {
      await overrides.onSetSessionCallback();
    }
    if (overrides?.onSignInCallback) {
      await overrides.onSignInCallback();
    }
    return (
      overrides?.setSessionResult ??
      overrides?.signInResult ?? {
        data: { user: { id: sessionUserId, email: resolvedProfile?.email ?? "22cse048@kongu.edu" } },
        error: null,
      }
    );
  });

  const invokeMock = vi.fn(async (fn: string, opts?: { body?: unknown }) => {
    invokeCalls.push({ fn, body: opts?.body });
    if (overrides?.throwOnInvoke) throw overrides.throwOnInvoke;
    if (overrides?.signInResult?.error) {
      const msg = overrides.signInResult.error.message ?? "Invalid credentials";
      return {
        data: null,
        error: {
          message: msg,
          context: {
            status: 401,
            json: async () => ({ error: msg, code: "INVALID_CREDENTIALS" }),
          },
        },
      };
    }
    return (
      overrides?.invokeResult ?? {
        data: {
          session: {
            access_token: "test-access-token",
            refresh_token: "test-refresh-token",
            token_type: "bearer",
          },
          profile: resolvedProfile,
        },
        error: null,
      }
    );
  });

  const client = {
    auth: {
      getSession: vi.fn(async () => {
        if (overrides?.throwOnRpc && overrides?.sessionUser !== undefined) {
          throw overrides.throwOnRpc;
        }
        return {
          data: { session: overrides?.sessionUser ? { user: overrides.sessionUser } : null },
          error: null,
        };
      }),
      setSession: setSessionMock,
      signInWithPassword: setSessionMock,
      signOut: signOutMock,
    },
    functions: {
      invoke: invokeMock,
    },
    rpc: vi.fn(async (fn: string, args: unknown) => {
      rpcCalls.push({ fn, args });
      if (overrides?.throwOnRpc) throw overrides.throwOnRpc;
      return overrides?.rpcResult ?? { data: { ok: true }, error: null, status: 200 };
    }),
    from: vi.fn((table: string) => {
      fromCalls.push(table);
      const result = overrides?.profileResult ?? {
        data: defaultProfile,
        error: null,
        status: 200,
      };
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => result,
        single: async () => result,
      };
      return q;
    }),
  } as unknown as SupabaseClient;

  return { client, fromCalls, rpcCalls, invokeCalls, signOutMock, setSessionMock, signInMock: setSessionMock };
}

describe("Supabase connectivity & production authentication security", () => {
  it("logged-out connectivity probe avoids anonymous schema RPCs and never queries profiles as anon", async () => {
    const { client, fromCalls, rpcCalls } = makeAuthTestClient({
      sessionUser: null,
      rpcResult: { data: null, error: null, status: 200 },
    });

    const report = await checkSupabaseConnectivity(client);
    expect(report.configured).toBe(true);
    expect(report.authReachable).toBe(true);
    expect(report.apiReachable).toBe(true);
    expect(report.schemaReady).toBe(false);
    expect(report.authenticatedSession).toBe(false);
    expect(report.authenticatedProfileReady).toBe(false);
    expect(rpcCalls).toEqual([]);
    expect(fromCalls).not.toContain("profiles");
  });

  it("distinguishes missing schema RPC (PGRST202), permission denial, network errors, and authenticated check_sgi_schema_health checks", async () => {
    const missingRpc = makeAuthTestClient({
      sessionUser: { id: "u-stu-1", email: "22cse048@kongu.edu" },
      rpcResult: {
        data: null,
        error: { code: "PGRST202", message: "Could not find the function public.check_sgi_schema_health" },
        status: 404,
      },
    });
    const missingReport = await checkSupabaseConnectivity(missingRpc.client);
    expect(missingReport.apiReachable).toBe(true);
    expect(missingReport.schemaReady).toBe(false);

    const permDenied = makeAuthTestClient({
      sessionUser: { id: "u-stu-1", email: "22cse048@kongu.edu" },
      rpcResult: { data: null, error: { code: "42501", message: "permission denied" }, status: 401 },
    });
    const permReport = await checkSupabaseConnectivity(permDenied.client);
    expect(permReport.schemaReady).toBe(true);
    expect(permReport.authenticatedProfileReady).toBe(false);

    const netDown = makeAuthTestClient({
      sessionUser: { id: "u-stu-1", email: "22cse048@kongu.edu" },
      throwOnRpc: new Error("Failed to fetch"),
    });
    const netReport = await checkSupabaseConnectivity(netDown.client);
    expect(netReport.authReachable).toBe(false);
    expect(netReport.apiReachable).toBe(false);
    expect(netReport.schemaReady).toBe(false);

    const loggedIn = makeAuthTestClient({
      sessionUser: { id: "u-stu-1", email: "22cse048@kongu.edu" },
      rpcResult: { data: { ok: true }, error: null, status: 200 },
    });
    const authedReport = await checkSupabaseConnectivity(loggedIn.client);
    expect(authedReport.schemaReady).toBe(true);
    expect(authedReport.authenticatedSession).toBe(true);
    expect(authedReport.authenticatedProfileReady).toBe(true);
    expect(loggedIn.rpcCalls).toEqual([{ fn: "check_sgi_schema_health", args: undefined }]);
    expect(loggedIn.fromCalls).toContain("profiles");
  });

  it("authenticates bootstrap Admin, Student, and Mentor accounts cleanly via auth-login broker + setSession + profile check", async () => {
    // Bootstrap Admin
    const adminAuth = makeAuthTestClient({
      profileResult: {
        data: {
          id: "35d2e297-3b40-4001-ab55-d43eb36df87d",
          role: "admin",
          identifier: "ADMIN-001",
          name: "Institutional Admin",
          email: "support.tgsgi@gmail.com",
          department: "Administration",
          batch_no: "All",
          assigned_mentor_code: null,
          account_status: "Active",
          avatar_url: null,
        },
        error: null,
      },
    });

    const adminSession = await authenticateWithSupabaseCredentials({
      client: adminAuth.client,
      identifier: "ADMIN-001",
      password: "AdminPassword!1",
      requestedRole: "admin",
    });
    expect(adminSession.authMode).toBe("supabase");
    expect(adminSession.role).toBe("admin");
    expect(adminSession.identifier).toBe("ADMIN-001");
    expect(adminSession.userId).toBe("35d2e297-3b40-4001-ab55-d43eb36df87d");
    expect(adminAuth.invokeCalls[0]).toEqual({
      fn: "auth-login",
      body: { identifier: "ADMIN-001", password: "AdminPassword!1", requestedRole: "admin" },
    });
    expect(adminAuth.rpcCalls).toEqual([]);

    // Student
    const stuAuth = makeAuthTestClient();
    const stuSession = await authenticateWithSupabaseCredentials({
      client: stuAuth.client,
      identifier: "22CSE048",
      password: "ValidPassword123!",
      requestedRole: "student",
    });
    expect(stuAuth.invokeCalls[0]).toEqual({
      fn: "auth-login",
      body: { identifier: "22CSE048", password: "ValidPassword123!", requestedRole: "student" },
    });
    expect(stuSession.role).toBe("student");
    expect(stuSession.identifier).toBe("22CSE048");

    // Mentor
    const mentorAuth = makeAuthTestClient({
      profileResult: {
        data: {
          id: "u-mtr-1",
          role: "mentor",
          identifier: "MTR-CSE-014",
          name: "Dr. Meenakshi",
          email: "meenakshi@kongu.edu",
          department: "CSE",
          batch_no: "11TCS20",
          assigned_mentor_code: null,
          account_status: "Active",
          avatar_url: null,
        },
        error: null,
      },
    });
    const mentorSession = await authenticateWithSupabaseCredentials({
      client: mentorAuth.client,
      identifier: "MTR-CSE-014",
      password: "ValidPassword123!",
      requestedRole: "mentor",
    });
    expect(mentorSession.role).toBe("mentor");
    expect(mentorSession.identifier).toBe("MTR-CSE-014");
  });

  it("distinguishes permission denied (42501), RLS recursion (42P17), and network errors from genuinely missing profiles", async () => {
    // 42501 must NOT say "Account profile missing from database"
    const permDenied = makeAuthTestClient({
      profileResult: {
        data: null,
        error: { code: "42501", message: "permission denied for table profiles" },
        status: 401,
      },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: permDenied.client,
        identifier: "ADMIN-001",
        password: "ValidPassword123!",
        requestedRole: "admin",
      })
    ).rejects.toThrow(/permission denied.*42501/i);
    expect(permDenied.signOutMock).toHaveBeenCalledWith({ scope: "local" });

    // 42P17 recursion must preserve 42P17 diagnostic
    const recursion = makeAuthTestClient({
      profileResult: {
        data: null,
        error: { code: "42P17", message: 'infinite recursion detected in policy for relation "profiles"' },
        status: 500,
      },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: recursion.client,
        identifier: "ADMIN-001",
        password: "ValidPassword123!",
        requestedRole: "admin",
      })
    ).rejects.toThrow(/42P17/i);

    // Network/server errors must NOT say missing profile
    expect(buildProfileLookupErrorMessage({ message: "Failed to fetch", status: 0 }, false)).toMatch(
      /Network or server error/i
    );
    expect(
      buildProfileLookupErrorMessage({ code: "PGRST301", message: "JWT expired", status: 401 }, false)
    ).toMatch(/Session token was rejected/i);

    // Truly missing profile (data: null, error: null or PGRST116 0 rows) reports missing-profile message
    const genuinelyMissing = makeAuthTestClient({
      profileResult: { data: null, error: null },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: genuinelyMissing.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Account profile missing from database/i);
    expect(genuinelyMissing.signOutMock).toHaveBeenCalledWith({ scope: "local" });

    const zeroRows = makeAuthTestClient({
      profileResult: {
        data: null,
        error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned; 0 rows" },
      },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: zeroRows.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Account profile missing from database/i);
  });

  it("prevents SIGNED_IN listener from racing with login verification while preserving normal lifecycle events", async () => {
    const coordinator = createAuthFlowController();
    const eventsHandled: string[] = [];

    const simulateOnAuthStateChange = (event: string, hasUser: boolean) => {
      const decision = coordinator.shouldProcessAuthEvent(event, hasUser);
      eventsHandled.push(`${event}:${decision}`);
    };

    const { client } = makeAuthTestClient({
      rpcResult: { data: "support.tgsgi@gmail.com", error: null },
      profileResult: {
        data: {
          id: "35d2e297-3b40-4001-ab55-d43eb36df87d",
          role: "admin",
          identifier: "ADMIN-001",
          name: "Institutional Admin",
          email: "support.tgsgi@gmail.com",
          department: "Administration",
          batch_no: "All",
          account_status: "Active",
        },
        error: null,
      },
      onSignInCallback: () => {
        // GoTrueClient invokes _notifyAllSubscribers('SIGNED_IN') before returning from signInWithPassword
        simulateOnAuthStateChange("SIGNED_IN", true);
      },
    });

    await coordinator.runLogin(() =>
      authenticateWithSupabaseCredentials({
        client,
        identifier: "ADMIN-001",
        password: "ValidPassword123!",
        requestedRole: "admin",
      })
    );

    // Concurrent SIGNED_IN during active login verification must be ignored
    expect(eventsHandled).toEqual(["SIGNED_IN:ignore"]);
    expect(coordinator.isLoginInFlight()).toBe(false);

    // Outside active login, session refresh and sign-out events are processed normally
    expect(coordinator.shouldProcessAuthEvent("TOKEN_REFRESHED", true)).toBe("sync");
    expect(coordinator.shouldProcessAuthEvent("SIGNED_OUT", false)).toBe("clear");
  });

  it("rejects invalid credentials, inactive accounts, role mismatches, and network errors without mock fallback", async () => {
    const badCreds = makeAuthTestClient({
      signInResult: { data: { user: null }, error: { message: "Invalid login credentials" } },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: badCreds.client,
        identifier: "22CSE048",
        password: "wrong",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Invalid login credentials/i);

    const suspended = makeAuthTestClient({
      profileResult: {
        data: { id: "u-stu-1", role: "student", account_status: "Suspended", identifier: "22CSE048" },
        error: null,
      },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: suspended.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Suspended/i);
    expect(suspended.signOutMock).toHaveBeenCalledWith({ scope: "local" });

    const inactive = makeAuthTestClient({
      profileResult: {
        data: { id: "u-stu-1", role: "student", account_status: "Inactive", identifier: "22CSE048" },
        error: null,
      },
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: inactive.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Inactive/i);

    // Student or Mentor cannot enter Admin portal
    const roleMismatch = makeAuthTestClient();
    await expect(
      authenticateWithSupabaseCredentials({
        client: roleMismatch.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "admin",
      })
    ).rejects.toThrow(/Role mismatch/i);
    expect(roleMismatch.signOutMock).toHaveBeenCalledWith({ scope: "local" });

    const networkFail = makeAuthTestClient({
      throwOnInvoke: new Error("Failed to fetch"),
    });
    await expect(
      authenticateWithSupabaseCredentials({
        client: networkFail.client,
        identifier: "22CSE048",
        password: "ValidPassword123!",
        requestedRole: "student",
      })
    ).rejects.toThrow(/Unable to reach authentication service/i);
  });

  it("verifies migration 0007 enforces least-privilege authenticated grants, blocks anon, and splits profile RLS cleanly", () => {
    const migrationPath = path.resolve(
      process.cwd(),
      "supabase/migrations/202612060007_authenticated_table_privileges_and_profile_rls.sql"
    );
    const sql = fs.readFileSync(migrationPath, "utf8");

    const statements = sql
      .split(";")
      .map((s) =>
        s
          .split(/\r?\n/)
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim()
      )
      .filter(Boolean);

    const grantStatements = statements.filter((s) => /^GRANT\b/i.test(s));

    // 1. Explicit table-level AND column-level privilege reset across all 28 managed tables
    //    before restoring any grants (never touching postgres or service_role).
    const tableRevokeMatch =
      /REVOKE ALL ON TABLE[\s\S]*?public\.profiles[\s\S]*?public\.email_delivery_logs[\s\S]*?FROM PUBLIC, anon, authenticated;/i.exec(
        sql
      );
    expect(tableRevokeMatch).not.toBeNull();

    const columnRevokeDoMatch =
      /DO \$\$[\s\S]*?information_schema\.column_privileges[\s\S]*?END\s*\$\$;/i.exec(sql);
    expect(columnRevokeDoMatch).not.toBeNull();
    const columnRevokeSql = columnRevokeDoMatch![0];

    expect(columnRevokeSql).toMatch(/'PUBLIC', 'anon', 'authenticated'/);
    expect(columnRevokeSql).toMatch(/'SELECT', 'INSERT', 'UPDATE', 'REFERENCES'/);
    expect(columnRevokeSql).toMatch(/REVOKE %s \(%I\) ON TABLE %I\.%I FROM PUBLIC/);
    expect(columnRevokeSql).toMatch(/REVOKE %s \(%I\) ON TABLE %I\.%I FROM %I/);
    expect(columnRevokeSql).not.toMatch(/FROM\s+service_role|FROM\s+postgres/i);

    const managedTables = [
      "profiles",
      "academic_years",
      "batches",
      "semesters",
      "subjects",
      "sgi_rule_versions",
      "system_settings",
      "student_academics",
      "sap_submissions",
      "coding_profiles",
      "leap_applications",
      "announcements",
      "notifications",
      "audit_logs",
      "attendance_threshold_alerts",
      "monthly_attendance_reports",
      "scheduled_job_runs",
      "attendance_sessions",
      "attendance_records",
      "od_requests",
      "coding_manual_claims",
      "leap_registration_windows",
      "leap_registration_audit_logs",
      "leap_application_modification_requests",
      "leap_application_history",
      "leap_activity_registrations",
      "support_requests",
      "email_delivery_logs",
    ];
    for (const tbl of managedTables) {
      expect(columnRevokeSql).toContain(`'${tbl}'`);
    }

    const firstTableGrantIdx = sql.search(/^\s*GRANT\s+(SELECT|INSERT|UPDATE)\b[\s\S]*?\bON\b/im);
    expect(firstTableGrantIdx).toBeGreaterThan(-1);
    expect(tableRevokeMatch!.index).toBeLessThan(firstTableGrantIdx);
    expect(columnRevokeDoMatch!.index).toBeLessThan(firstTableGrantIdx);

    // 2. Authenticated users CANNOT TRUNCATE, create TRIGGERs, add REFERENCES, or DELETE;
    //    PUBLIC and anon receive zero table/column grants; only profiles (5 cols) & notifications (is_read)
    //    receive column-level UPDATE grants.
    const columnLevelGrants: string[] = [];
    for (const stmt of grantStatements) {
      expect(stmt).not.toMatch(/\b(TRUNCATE|TRIGGER|REFERENCES|DELETE|ALL)\b/i);
      if (/\bON\s+(TABLE\s+)?public\./i.test(stmt)) {
        expect(stmt).not.toMatch(/\bTO\b[^;]*\b(anon|PUBLIC)\b/i);
      }
      if (/^GRANT\s+(SELECT|INSERT|UPDATE)\s*\(/i.test(stmt)) {
        columnLevelGrants.push(stmt);
      }
    }
    expect(columnLevelGrants).toHaveLength(2);
    expect(columnLevelGrants[0]).toMatch(
      /^GRANT UPDATE \(name, phone, avatar_url, profile_completed, updated_at\)\s+ON public\.profiles TO authenticated$/i
    );
    expect(columnLevelGrants[1]).toMatch(
      /^GRANT UPDATE \(is_read\)\s+ON public\.notifications TO authenticated$/i
    );

    // 3. Profiles: non-recursive self-update policy + 5-column-level UPDATE grant ONLY (no table-level UPDATE)
    expect(sql).toMatch(/GRANT SELECT ON public\.profiles TO authenticated;/i);
    const profileColMatch =
      /GRANT UPDATE \(([^)]+)\)\s+ON public\.profiles TO authenticated;/i.exec(sql);
    expect(profileColMatch).not.toBeNull();
    const grantedProfileCols = profileColMatch![1]
      .split(",")
      .map((c) => c.trim().toLowerCase())
      .sort();
    expect(grantedProfileCols).toEqual([
      "avatar_url",
      "name",
      "phone",
      "profile_completed",
      "updated_at",
    ]);
    expect(sql).not.toMatch(/GRANT\b[^;]*\bUPDATE\s+ON\s+(TABLE\s+)?public\.profiles\b/i);
    expect(sql).not.toMatch(/CREATE POLICY profiles_admin_(insert|update|delete|all)_policy/i);
    expect(sql).toMatch(/DROP POLICY IF EXISTS profiles_admin_all_policy ON public\.profiles;/i);
    expect(sql).toMatch(/DROP POLICY IF EXISTS profiles_admin_update_policy ON public\.profiles;/i);
    expect(sql).toMatch(/CREATE POLICY profiles_select_policy ON public\.profiles/i);
    expect(sql).toMatch(/public\.current_sgi_role\(\) = 'mentor' AND assigned_mentor_id = auth\.uid\(\)/i);
    expect(sql).toMatch(/ALTER TABLE public\.profiles ENABLE ROW LEVEL SECURITY;/i);

    const selfUpdatePolicyMatch = /CREATE POLICY profiles_self_update_policy ON public\.profiles[\s\S]*?;/i.exec(
      sql
    );
    expect(selfUpdatePolicyMatch).not.toBeNull();
    const selfUpdateSql = selfUpdatePolicyMatch![0];
    expect(selfUpdateSql).toMatch(/USING \(id = auth\.uid\(\)\)/i);
    expect(selfUpdateSql).toMatch(/WITH CHECK \(id = auth\.uid\(\)\)/i);
    expect(selfUpdateSql).not.toMatch(/FROM\s+public\.profiles/i);

    // 4. Phase 2/3 RLS & privilege hardening verified
    const policyStatements = statements.filter((s) => /^(DROP|CREATE)\s+POLICY\b/i.test(s));
    expect(policyStatements.some((s) => /\batt_sessions_select\b/i.test(s))).toBe(false);
    expect(sql).toMatch(/att_sessions_select[\s\S]*?permissive RLS policies combine using `OR`/i);

    const attSessionsPolicyMatch =
      /CREATE POLICY att_sessions_mentor_admin_write ON public\.attendance_sessions[\s\S]*?;\s*\r?\n/i.exec(
        sql
      );
    expect(attSessionsPolicyMatch).not.toBeNull();
    const attSessionsSql = attSessionsPolicyMatch![0];
    const [attUsingBranch, attWithCheckBranch] = attSessionsSql.split(/\bWITH CHECK\b/i);
    expect(attUsingBranch).toBeTruthy();
    expect(attWithCheckBranch).toBeTruthy();

    for (const branchSql of [attUsingBranch, attWithCheckBranch]) {
      expect(branchSql).toMatch(/public\.current_sgi_role\(\)\s*=\s*'admin'/i);
      expect(branchSql).toMatch(/UPPER\(attendance_sessions\.batch_no\)\s*<>\s*'ALL'/i);

      // Both mentor assignment paths (mentor_code & assigned_mentor_id) sit INSIDE the
      // `b.batch_no = attendance_sessions.batch_no AND b.status = 'ACTIVE'` EXISTS block.
      const activeBatchStart = branchSql.search(/FROM public\.batches b/i);
      const activeStatusIdx = branchSql.search(/b\.status = 'ACTIVE'/i);
      const mentorCodeIdx = branchSql.search(/m\.mentor_code = b\.assigned_mentor_code/i);
      const assignedStudentIdx = branchSql.search(/s\.assigned_mentor_id = auth\.uid\(\)/i);

      expect(activeBatchStart).toBeGreaterThan(-1);
      expect(activeStatusIdx).toBeGreaterThan(activeBatchStart);
      expect(mentorCodeIdx).toBeGreaterThan(activeStatusIdx);
      expect(assignedStudentIdx).toBeGreaterThan(activeStatusIdx);
      expect(branchSql).toMatch(/s\.batch_no = b\.batch_no[\s\S]*?s\.role = 'student'[\s\S]*?s\.assigned_mentor_id = auth\.uid\(\)/i);
    }

    expect(sql).toMatch(/CREATE POLICY att_records_mentor_admin_write ON public\.attendance_records[\s\S]*?assigned_mentor_id = auth\.uid\(\)/i);
    expect(sql).toMatch(/CREATE POLICY od_requests_student_insert ON public\.od_requests[\s\S]*?status = 'PENDING'[\s\S]*?mentor_remarks IS NULL/i);
    expect(sql).toMatch(/CREATE POLICY coding_claims_student_insert ON public\.coding_manual_claims[\s\S]*?status = 'Student Submitted'[\s\S]*?mentor_remarks IS NULL/i);
    expect(sql).toMatch(/CREATE POLICY leap_windows_update_admin_mentor ON public\.leap_registration_windows[\s\S]*?WITH CHECK[\s\S]*?assigned_mentor_id = auth\.uid\(\)/i);

    // RPC-only LEAP history/application tables & email logs remain SELECT-only for authenticated
    expect(sql).toMatch(/GRANT SELECT ON[\s\S]*?public\.leap_applications[\s\S]*?public\.email_delivery_logs[\s\S]*?TO authenticated;/i);
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE) ON[\s\S]*?\b(audit_logs|leap_applications|email_delivery_logs)\b/i);

    // 5. Audit logs & SECURITY DEFINER Admin RPC controls (hardened search_path & EXECUTE grants)
    expect(sql).toMatch(/GRANT SELECT ON[\s\S]*?public\.audit_logs[\s\S]*?TO authenticated;/i);

    const auditFnMatch =
      /CREATE OR REPLACE FUNCTION public\.admin_create_audit_log\([\s\S]*?\$_\$|\$\$;/i.exec(sql);
    const auditFnBlock =
      /CREATE OR REPLACE FUNCTION public\.admin_create_audit_log\([\s\S]*?\$\$;[\s\S]*?(?=CREATE OR REPLACE FUNCTION)/i.exec(
        sql
      );
    expect(auditFnMatch).not.toBeNull();
    expect(auditFnBlock).not.toBeNull();
    expect(auditFnBlock![0]).toMatch(/SECURITY DEFINER\s+SET search_path = pg_catalog, public, pg_temp/i);
    expect(auditFnBlock![0]).not.toMatch(/SET search_path = public, pg_temp/i);

    const summaryFnBlock =
      /CREATE OR REPLACE FUNCTION public\.get_admin_dashboard_summary\([\s\S]*?\$\$;/i.exec(sql);
    expect(summaryFnBlock).not.toBeNull();
    expect(summaryFnBlock![0]).toMatch(/SECURITY DEFINER\s+SET search_path = pg_catalog, public, pg_temp/i);
    expect(summaryFnBlock![0]).not.toMatch(/SET search_path = public, pg_temp/i);

    expect(sql).toMatch(/v_role IS DISTINCT FROM 'admin' OR v_status IS DISTINCT FROM 'Active'/i);
    expect(sql).toMatch(
      /IF v_entity_upper NOT IN \('ATTENDANCE', 'SAP', 'LEAP', 'ANNOUNCEMENT', 'PROFILE'\)/i
    );
    expect(sql).toMatch(/IF NOT v_authorized_mentor_target THEN/i);

    const fnRevokeMap = new Map<string, string[]>();
    const fnGrantMap = new Map<string, string[]>();
    const normalizeRoleList = (raw: string) =>
      raw
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
        .sort();

    for (const stmt of statements) {
      const revMatch =
        /^REVOKE ALL ON FUNCTION\s+(public\.[a-z0-9_]+\([^)]*\))\s+FROM\s+(.+)$/i.exec(stmt);
      if (revMatch) {
        const sig = revMatch[1].replace(/\s+/g, " ").trim();
        fnRevokeMap.set(sig, normalizeRoleList(revMatch[2]));
      }
      const grantFnMatch =
        /^GRANT EXECUTE ON FUNCTION\s+(public\.[a-z0-9_]+\([^)]*\))\s+TO\s+(.+)$/i.exec(stmt);
      if (grantFnMatch) {
        const sig = grantFnMatch[1].replace(/\s+/g, " ").trim();
        fnGrantMap.set(sig, normalizeRoleList(grantFnMatch[2]));
      }
    }

    const expectedFnPrivileges: Record<string, string[]> = {
      "public.current_sgi_role()": ["authenticated", "service_role"],
      "public.resolve_login_email(text)": ["anon", "authenticated", "service_role"],
      "public.admin_create_audit_log(text, text, text, jsonb, jsonb, text)": ["authenticated"],
      "public.get_admin_dashboard_summary(text, text, text, integer)": ["authenticated"],
    };

    expect([...fnRevokeMap.keys()].sort()).toEqual(Object.keys(expectedFnPrivileges).sort());
    expect([...fnGrantMap.keys()].sort()).toEqual(Object.keys(expectedFnPrivileges).sort());

    for (const [sig, allowedRoles] of Object.entries(expectedFnPrivileges)) {
      expect(fnRevokeMap.get(sig)).toEqual(
        ["PUBLIC", "anon", "authenticated", "service_role"].sort()
      );
      expect(fnGrantMap.get(sig)).toEqual([...allowedRoles].sort());

      const escapedSig = sig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const revokeIdx = sql.search(new RegExp(`REVOKE ALL ON FUNCTION ${escapedSig}`, "i"));
      const grantIdx = sql.search(new RegExp(`GRANT EXECUTE ON FUNCTION ${escapedSig}`, "i"));
      expect(revokeIdx).toBeGreaterThan(-1);
      expect(grantIdx).toBeGreaterThan(revokeIdx);
    }
  });

  it("gates mock and demo authentication strictly behind DEV mode", () => {
    expect(isPreviewAuthEnabled(true)).toBe(true);
    expect(isPreviewAuthEnabled(false)).toBe(false);
  });

  it("persists Supabase session in localStorage when Keep me signed in is enabled and sessionStorage otherwise", () => {
    const makeMemoryStorage = () => {
      const map = new Map<string, string>();
      return {
        get length() {
          return map.size;
        },
        key: (i: number) => Array.from(map.keys())[i] ?? null,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          map.set(k, v);
        },
        removeItem: (k: string) => {
          map.delete(k);
        },
        clear: () => map.clear(),
      };
    };

    const localMock = makeMemoryStorage();
    const sessionMock = makeMemoryStorage();
    const origWindow = globalThis.window;
    vi.stubGlobal("window", {
      localStorage: localMock,
      sessionStorage: sessionMock,
    });

    try {
      const storage = createAdaptiveSupabaseStorage();

      // Default (unchecked) uses sessionStorage so closing browser logs out
      expect(getAuthPersistencePreference()).toBe(false);
      storage.setItem("sb-test-auth-token", "session-tok");
      expect(sessionMock.getItem("sb-test-auth-token")).toBe("session-tok");
      expect(localMock.getItem("sb-test-auth-token")).toBeNull();
      expect(storage.getItem("sb-test-auth-token")).toBe("session-tok");

      // Keep me signed in enabled -> moves token to localStorage for restart survival
      setAuthPersistencePreference(true);
      expect(getAuthPersistencePreference()).toBe(true);
      storage.setItem("sb-test-auth-token", "persisted-tok");
      expect(localMock.getItem("sb-test-auth-token")).toBe("persisted-tok");
      expect(sessionMock.getItem("sb-test-auth-token")).toBeNull();
      expect(storage.getItem("sb-test-auth-token")).toBe("persisted-tok");

      // Explicit sign-out removes from both storages
      storage.removeItem("sb-test-auth-token");
      expect(localMock.getItem("sb-test-auth-token")).toBeNull();
      expect(sessionMock.getItem("sb-test-auth-token")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      if (origWindow !== undefined) {
        vi.stubGlobal("window", origWindow);
      }
    }
  });

  it("classifies transient network/5xx profile lookup errors separately from auth rejections so refresh tokens survive wakeups", () => {
    expect(isTransientProfileLookupError({ message: "Failed to fetch", status: 0 })).toBe(true);
    expect(isTransientProfileLookupError({ message: "upstream timeout", status: 503 })).toBe(true);
    expect(isTransientProfileLookupError({ code: "PGRST301", message: "JWT expired", status: 401 })).toBe(false);
    expect(isTransientProfileLookupError({ code: "42501", message: "permission denied", status: 403 })).toBe(false);
    expect(isTransientProfileLookupError({ code: "PGRST116", message: "0 rows" })).toBe(false);
  });
});
