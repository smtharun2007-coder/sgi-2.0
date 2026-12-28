import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  defaultFetchHackerRankProfile,
  defaultFetchLeetCodeProfile,
  fetchCachedCodingProfilesFromEdge,
  resolveCodingEdgeAuthHeaders,
} from "@/services/codingProfileProviders";
import {
  encodeMimeHeaderValue,
  formatMimeFromHeader,
  sendTransactionalEmail,
} from "../../supabase/functions/_shared/emailProvider";
import { handleAdminInstitutionOps } from "../../supabase/functions/admin-institution-ops/handler";
import { handleAdminManageUsers } from "../../supabase/functions/admin-manage-users/handler";
import { handleOdProofRetentionCleanup } from "../../supabase/functions/od-proof-retention-cleanup/handler";
import { handlePushSubscriptions } from "../../supabase/functions/push-subscriptions/handler";
import { handleScheduledAttendanceMonitor } from "../../supabase/functions/scheduled-attendance-monitor/handler";
import { handleScheduledCodingProfileSync } from "../../supabase/functions/scheduled-coding-profile-sync/handler";
import { handleScheduledLeapDeadlineClose } from "../../supabase/functions/scheduled-leap-deadline-close/handler";
import { handleSendSupportEmail } from "../../supabase/functions/send-support-email/handler";
import {
  clearHackerRankPublicCache,
  EXTERNAL_PROVIDER_TIMEOUT_MS,
  fetchCodeChefPublic,
  fetchGitHubPublic,
  fetchHackerRankPublic,
  fetchLeetCodePublic,
  fetchW3SchoolsPublic,
  HACKERRANK_PUBLIC_CACHE_TTL_MS,
  handleSyncCodingProfiles,
  parseCodeChefProfileHtml,
  parseW3SchoolsPublicProfilePayload,
  syncProfileRow,
} from "../../supabase/functions/sync-coding-profiles/handler";

const CRON_SECRET = "sgi-test-high-entropy-cron-secret-0123456789abcdef";

interface DbTables {
  profiles: any[];
  audit_logs: any[];
  leap_registration_windows: any[];
  leap_registration_audit_logs: any[];
  announcements: any[];
  notifications: any[];
  semesters: any[];
  subjects: any[];
  attendance_records: any[];
  attendance_threshold_alerts: any[];
  monthly_attendance_reports: any[];
  scheduled_job_runs: any[];
  coding_profiles: any[];
  od_requests: any[];
  support_requests: any[];
  email_delivery_logs: any[];
  student_semester_documents: any[];
  push_subscriptions: any[];
  cron_job_leases: string[];
}

function createMockSupabase(initial?: Partial<DbTables>, getNowMs: () => number = () => Date.now()) {
  const db: DbTables = {
    profiles: [
      {
        id: "admin-active",
        role: "admin",
        identifier: "ADMIN-001",
        name: "Active Admin",
        email: "admin@thgroups.edu",
        department: "Administration",
        batch_no: "All",
        year_label: "All",
        section: "All",
        account_status: "Active",
      },
      {
        id: "admin-suspended",
        role: "admin",
        identifier: "ADMIN-002",
        name: "Suspended Admin",
        email: "oldadmin@thgroups.edu",
        department: "Administration",
        batch_no: "All",
        year_label: "All",
        section: "All",
        account_status: "Suspended",
      },
      {
        id: "mentor-1",
        role: "mentor",
        identifier: "MTR-CSE-014",
        mentor_code: "MTR-CSE-014",
        name: "Dr. Meenakshi",
        email: "meenakshi@kongu.edu",
        department: "CSE",
        batch_no: "11TCS20",
        year_label: "III Year",
        section: "A",
        account_status: "Active",
      },
      {
        id: "stu-1",
        role: "student",
        identifier: "22CSE048",
        roll_no: "22CSE048",
        name: "Aarav Karthik",
        email: "22cse048@kongu.edu",
        department: "CSE",
        batch_no: "11TCS20",
        year_label: "III Year",
        section: "A",
        current_semester: 5,
        assigned_mentor_id: "mentor-1",
        assigned_mentor_code: "MTR-CSE-014",
        account_status: "Active",
      },
      {
        id: "stu-2",
        role: "student",
        identifier: "22ECE010",
        roll_no: "22ECE010",
        name: "Priya R",
        email: "22ece010@kongu.edu",
        department: "ECE",
        batch_no: "11TEC05",
        year_label: "II Year",
        section: "B",
        current_semester: 3,
        assigned_mentor_id: "mentor-other",
        assigned_mentor_code: "MTR-ECE-001",
        account_status: "Active",
      },
    ],
    audit_logs: [],
    leap_registration_windows: [],
    leap_registration_audit_logs: [],
    announcements: [],
    notifications: [],
    semesters: [],
    subjects: [],
    attendance_records: [],
    attendance_threshold_alerts: [],
    monthly_attendance_reports: [],
    scheduled_job_runs: [],
    coding_profiles: [],
    od_requests: [],
    support_requests: [],
    email_delivery_logs: [],
    student_semester_documents: [],
    push_subscriptions: [],
    cron_job_leases: [],
    ...initial,
  };

  const removedStoragePaths: string[] = [];
  let storageRemoveError: string | null = null;
  let injectedErrors: Record<string, string | null> = {};
    let seq = 1;
    let supportSeq = 1001;
    const activeLeaseTokens = new Map<string, string>();
    for (const key of db.cron_job_leases) {
      activeLeaseTokens.set(key, `seed-lease-${key}`);
    }

  const getVal = (row: any, field: string) => {
    const parts = field.split(".");
    let cur = row;
    for (const p of parts) {
      if (cur == null) return undefined;
      cur = cur[p];
    }
    return cur;
  };

  function makeQuery(table: keyof DbTables) {
    let filters: Array<(row: any) => boolean> = [];
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payloadData: any = null;
    let conflictCols: string[] = [];
    let ignoreDuplicates = false;
    let isSingle = false;
  let rangeFrom: number | null = null;
  let rangeTo: number | null = null;
  let orderByCol: string | null = null;
  let orderAsc = true;

    const execute = async () => {
      const injected = injectedErrors[`${table}:${op}`] ?? injectedErrors[table];
      if (injected) {
        return { data: null, error: { message: injected } };
      }

      const list = db[table] as any[];
      if (op === "select") {
        let matchedAll = list.filter((r) => filters.every((fn) => fn(r)));
        if (orderByCol) {
          const col = orderByCol;
          matchedAll = [...matchedAll].sort((a, b) => {
            const av = String(getVal(a, col) ?? "");
            const bv = String(getVal(b, col) ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        const matched =
          rangeFrom !== null && rangeTo !== null
            ? matchedAll.slice(rangeFrom, rangeTo + 1)
            : matchedAll;
        if (isSingle) {
          if (matched.length === 0) return { data: null, error: { message: "Not found" } };
          return { data: { ...matched[0] }, error: null };
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      if (op === "insert") {
        const items = Array.isArray(payloadData) ? payloadData : [payloadData];
        const inserted: any[] = [];
        for (const raw of items) {
          const mockNowIso = new Date(getNowMs()).toISOString();
          const rec = {
            id: raw.id ?? `${table}-${seq++}`,
            created_at: raw.created_at ?? mockNowIso,
            updated_at: raw.updated_at ?? mockNowIso,
            ...raw,
          };
          list.push(rec);
          inserted.push({ ...rec });
        }
        if (isSingle) return { data: inserted[0], error: null };
        return { data: inserted, error: null };
      }

      if (op === "update") {
        const updated: any[] = [];
        for (let i = 0; i < list.length; i++) {
          if (filters.every((fn) => fn(list[i]))) {
            list[i] = { ...list[i], ...payloadData };
            updated.push({ ...list[i] });
          }
        }
        if (isSingle) {
          if (updated.length === 0) return { data: null, error: { message: "Not found" } };
          return { data: updated[0], error: null };
        }
        return { data: updated, error: null };
      }

      if (op === "upsert") {
        const items = Array.isArray(payloadData) ? payloadData : [payloadData];
        const out: any[] = [];
        for (const raw of items) {
          const idx = list.findIndex((existing) =>
            conflictCols.length > 0 && conflictCols.every((c) => existing[c] === raw[c])
          );
          if (idx >= 0) {
            if (!ignoreDuplicates) {
              list[idx] = { ...list[idx], ...raw };
              out.push({ ...list[idx] });
            }
          } else {
            const rec = {
              id: raw.id ?? `${table}-${seq++}`,
              created_at: raw.created_at ?? new Date().toISOString(),
              ...raw,
            };
            list.push(rec);
            out.push({ ...rec });
          }
        }
        return { data: out, error: null };
      }

      return { data: null, error: null };
    };

    const q: any = {
      select: () => {
        if (op !== "insert" && op !== "update" && op !== "upsert") op = "select";
        return q;
      },
      insert: (data: any) => {
        op = "insert";
        payloadData = data;
        return q;
      },
      update: (data: any) => {
        op = "update";
        payloadData = data;
        return q;
      },
      upsert: (data: any, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        op = "upsert";
        payloadData = data;
        conflictCols = (opts?.onConflict || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
        return q;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => getVal(r, col) === val);
        return q;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(getVal(r, col)));
        return q;
      },
      not: (col: string, operator: string, value: any) => {
        if (operator === "is" && value === null) {
          filters.push((r) => getVal(r, col) !== null && getVal(r, col) !== undefined);
        } else if (operator === "in") {
          const parsed = String(value)
            .replace(/[()"]/g, "")
            .split(",")
            .map((s) => s.trim());
          filters.push((r) => !parsed.includes(String(getVal(r, col))));
        }
        return q;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (getVal(r, col) ?? null) === val);
        return q;
      },
      lt: (col: string, val: string) => {
        filters.push((r) => String(getVal(r, col) ?? "") < val);
        return q;
      },
      lte: (col: string, val: string) => {
        filters.push((r) => String(getVal(r, col) ?? "") <= val);
        return q;
      },
      gt: (col: string, val: string) => {
        filters.push((r) => String(getVal(r, col) ?? "") > val);
        return q;
      },
      limit: (_n: number) => q,
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderByCol = col;
        orderAsc = opts?.ascending !== false;
        return q;
      },
      range: (from: number, to: number) => {
        rangeFrom = from;
        rangeTo = to;
        return q;
      },
      single: () => {
        isSingle = true;
        return execute();
      },
      then: (resolve: any, reject: any) => execute().then(resolve, reject),
    };
    return q;
  }

  const client: any = {
    db,
    removedStoragePaths,
    setStorageRemoveError: (err: string | null) => {
      storageRemoveError = err;
    },
    setInjectedError: (target: string, err: string | null) => {
      injectedErrors[target] = err;
    },
    auth: {
      getUser: async (token: string) => {
        const profile = db.profiles.find((p) => `jwt-${p.id}` === token);
        if (!profile) return { data: { user: null }, error: { message: "Invalid JWT" } };
        return { data: { user: { id: profile.id, email: profile.email } }, error: null };
      },
      admin: {
        createUser: async ({ email }: { email: string }) => {
          const id = `created-${seq++}`;
          return { data: { user: { id, email } }, error: null };
        },
        updateUserById: async () => ({ data: { user: { id: "updated" } }, error: null }),
        deleteUser: async () => ({ error: null }),
      },
    },
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      const injected = injectedErrors[`rpc:${fn}`];
      if (injected) return { data: null, error: { message: injected } };

      if (fn === "insert_deduped_notifications") {
        // Simulates exact PostgreSQL partial unique index: (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL
        const rows = Array.isArray(params?.p_rows) ? (params!.p_rows as any[]) : [];
        let inserted = 0;
        for (const r of rows) {
          const hasDedupe = typeof r.dedupe_key === "string" && r.dedupe_key.trim().length > 0;
          const dup =
            hasDedupe &&
            db.notifications.some(
              (n) => n.recipient_id === r.recipient_id && n.dedupe_key === r.dedupe_key
            );
          if (!dup) {
            db.notifications.push({
              id: `notif-${seq++}`,
              created_at: new Date().toISOString(),
              ...r,
            });
            inserted += 1;
          }
        }
        return { data: inserted, error: null };
      }

      if (fn === "claim_due_coding_profiles") {
        // Atomic SKIP LOCKED + abandoned Syncing claim
        const batchLimit = Math.min(Math.max(Number(params?.p_batch_limit ?? 20), 1), 100);
        const staleMins = Number(params?.p_stale_sync_minutes ?? 15);
        const nowMs = Date.now();
        const staleCutoff = nowMs - staleMins * 60_000;
        const claimed: any[] = [];

        for (let i = 0; i < db.coding_profiles.length && claimed.length < batchLimit; i++) {
          const cp = db.coding_profiles[i];
          const due =
            cp.sync_status !== "Syncing" &&
            (!cp.next_scheduled_sync_at || new Date(cp.next_scheduled_sync_at).getTime() <= nowMs);
          const stale =
            cp.sync_status === "Syncing" &&
            cp.updated_at &&
            new Date(cp.updated_at).getTime() <= staleCutoff;

          if (due || stale) {
            db.coding_profiles[i] = {
              ...cp,
              sync_status: "Syncing",
              last_attempted_sync_at: new Date(nowMs).toISOString(),
              updated_at: new Date(nowMs).toISOString(),
            };
            claimed.push({ ...db.coding_profiles[i] });
          }
        }
        return { data: claimed, error: null };
      }

      if (fn === "next_support_request_code") {
        return { data: `SUP-2026-${supportSeq++}`, error: null };
      }

      if (fn === "submit_support_request_with_cooldown") {
        const userId = String(params?.p_user_id ?? "");
        const cooldownSecs = Math.min(Math.max(Number(params?.p_cooldown_seconds ?? 30), 1), 3600);
        const nowMs = getNowMs();
        const nowIso = new Date(nowMs).toISOString();
        const recent = db.support_requests.some(
          (r) =>
            r.user_id === userId &&
            new Date(r.created_at).getTime() > nowMs - cooldownSecs * 1000
        );
        if (recent) {
          return { data: { created: false, reason: "COOLDOWN_ACTIVE" }, error: null };
        }
        const requestCode = `SUP-2026-${supportSeq++}`;
        const row = {
          id: `support_requests-${seq++}`,
          request_code: requestCode,
          user_id: userId,
          student_name: String(params?.p_student_name ?? ""),
          roll_number: String(params?.p_roll_number ?? ""),
          email: String(params?.p_email ?? ""),
          category: String(params?.p_category ?? "General"),
          subject: String(params?.p_subject ?? ""),
          message: String(params?.p_message ?? ""),
          attachment_path: (params?.p_attachment_path as string | null) ?? null,
          attachment_name: (params?.p_attachment_name as string | null) ?? null,
          status: "PENDING",
          email_delivered: false,
          delivery_provider: "none",
          retry_count: 0,
          created_at: nowIso,
          updated_at: nowIso,
          last_emailed_at: null,
        };
        db.support_requests.push(row);
        return { data: { created: true, request: { ...row } }, error: null };
      }

      if (fn === "claim_support_email_retry") {
        const requestId = String(params?.p_request_id || "");
        const cooldownSecs = Math.min(Math.max(Number(params?.p_cooldown_seconds ?? 30), 1), 3600);
        const staleSecs = Math.min(Math.max(Number(params?.p_stale_lock_seconds ?? 90), 10), 3600);
        const nowMs = getNowMs();
        const nowIso = new Date(nowMs).toISOString();

        const idx = db.support_requests.findIndex((r) => r.id === requestId);
        if (idx < 0) {
          return { data: { claimed: false, reason: "NOT_FOUND" }, error: null };
        }

        const existing = db.support_requests[idx];
        const lockActive =
          Boolean(existing.retry_claimed_at) &&
          new Date(existing.retry_claimed_at).getTime() > nowMs - staleSecs * 1000;
        if (lockActive) {
          return { data: { claimed: false, reason: "IN_FLIGHT" }, error: null };
        }

        const lastStartCooldown =
          Boolean(existing.last_retry_started_at) &&
          new Date(existing.last_retry_started_at).getTime() > nowMs - cooldownSecs * 1000;
        const recentLog = db.email_delivery_logs.some(
          (l) =>
            l.support_request_id === requestId &&
            new Date(l.created_at).getTime() > nowMs - cooldownSecs * 1000
        );
        if (lastStartCooldown || recentLog) {
          return { data: { claimed: false, reason: "COOLDOWN_ACTIVE" }, error: null };
        }

        const claimToken = `claim-token-${seq++}`;
        db.support_requests[idx] = {
          ...existing,
          retry_claimed_at: nowIso,
          retry_claim_token: claimToken,
          last_retry_started_at: nowIso,
          updated_at: nowIso,
        };
        return {
          data: {
            claimed: true,
            claim_token: claimToken,
            request: { ...db.support_requests[idx] },
          },
          error: null,
        };
      }

      if (fn === "release_support_email_retry_claim") {
        const requestId = String(params?.p_request_id || "");
        const claimToken = String(params?.p_claim_token || "");
        const idx = db.support_requests.findIndex(
          (r) => r.id === requestId && r.retry_claim_token === claimToken
        );
        if (idx >= 0) {
          db.support_requests[idx] = {
            ...db.support_requests[idx],
            retry_claimed_at: null,
            retry_claim_token: null,
          };
          return { data: true, error: null };
        }
        return { data: false, error: null };
      }

      if (fn === "claim_expired_od_proof_cleanups") {
        const cutoffMs = new Date(String(params?.p_cutoff ?? 0)).getTime();
        const limitN = Math.min(Math.max(Number(params?.p_limit ?? 100), 1), 500);
        const claimed: any[] = [];
        for (let i = 0; i < db.od_requests.length && claimed.length < limitN; i++) {
          const row = db.od_requests[i];
          if (
            String(row.status ?? "").toUpperCase() === "APPROVED" &&
            row.proof_url &&
            row.reviewed_at &&
            new Date(row.reviewed_at).getTime() < cutoffMs &&
            !row.retention_claimed_at
          ) {
            db.od_requests[i] = {
              ...row,
              retention_claimed_at: new Date(getNowMs()).toISOString(),
            };
            claimed.push({ ...db.od_requests[i] });
          }
        }
        return { data: claimed, error: null };
      }

      if (fn === "release_od_proof_cleanup_claim") {
        const odId = String(params?.p_od_id ?? "");
        const idx = db.od_requests.findIndex((r) => r.id === odId);
        if (idx >= 0) {
          db.od_requests[idx] = { ...db.od_requests[idx], retention_claimed_at: null };
          return { data: true, error: null };
        }
        return { data: false, error: null };
      }

      if (fn === "claim_cron_job_lease") {
        const jobKey = String(params?.p_job_key ?? "");
        const ttlSecs = Math.min(Math.max(Number(params?.p_ttl_seconds ?? 300), 10), 3600);
        if (db.cron_job_leases.includes(jobKey)) {
          return { data: { claimed: false, lease_token: null }, error: null };
        }
        const token = `lease-${jobKey}-${seq++}`;
        db.cron_job_leases.push(jobKey);
        activeLeaseTokens.set(jobKey, token);
        return {
          data: {
            claimed: true,
            lease_token: token,
            expires_at: new Date(getNowMs() + ttlSecs * 1000).toISOString(),
          },
          error: null,
        };
      }

      if (fn === "release_cron_job_lease") {
        const jobKey = String(params?.p_job_key ?? "");
        const providedToken = String(params?.p_lease_token ?? "");
        const expectedToken = activeLeaseTokens.get(jobKey);
        if (!providedToken || expectedToken !== providedToken) {
          return { data: false, error: null };
        }
        activeLeaseTokens.delete(jobKey);
        db.cron_job_leases = db.cron_job_leases.filter((k) => k !== jobKey);
        return { data: true, error: null };
      }

      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
    from: (table: keyof DbTables) => makeQuery(table),
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          if (storageRemoveError) return { error: { message: storageRemoveError } };
          removedStoragePaths.push(...paths.map((p) => `${bucket}/${p}`));
          return { error: null };
        },
      }),
    },
  };
  return client;
}

function makePost(body: unknown, opts?: { bearerToken?: string; cronSecret?: string }) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts?.bearerToken) headers.Authorization = `Bearer ${opts.bearerToken}`;
  if (opts?.cronSecret !== undefined) headers["x-sgi-cron-secret"] = opts.cronSecret;
  return new Request("https://edge.local/test", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function expectCorsHeaders(res: Response) {
  expect(res.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
}

describe("Supabase Edge Functions Deployment-Readiness Security & Telemetry", () => {
  it("scheduled-only endpoints reject missing, malformed, invalid cron secrets AND Student/Mentor/Admin JWTs", async () => {
    const mock = createMockSupabase();

    // 1. Missing cron secret -> 401
    const missingSecret = await handleScheduledAttendanceMonitor(makePost({}), {
      adminClient: mock,
      cronSecret: CRON_SECRET,
    });
    expect(missingSecret.status).toBe(401);
    expectCorsHeaders(missingSecret);

    // 2. Malformed / short cron secret -> 403
    const shortSecret = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: "short-secret" }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(shortSecret.status).toBe(403);
    expectCorsHeaders(shortSecret);

    // 3. Wrong cron secret -> 403
    const wrongSecret = await handleScheduledLeapDeadlineClose(
      makePost({}, { cronSecret: "wrong-cron-secret-that-is-over-32-characters-long" }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(wrongSecret.status).toBe(403);
    expectCorsHeaders(wrongSecret);

    // 4. Student, Mentor, and Admin JWTs rejected on scheduled-only endpoints (even if cron header omitted or sent)
    for (const jwt of ["jwt-stu-1", "jwt-mentor-1", "jwt-admin-active"]) {
      const r1 = await handleScheduledAttendanceMonitor(
        makePost({ mode: "FORCE_MONTHLY_REPORT" }, { bearerToken: jwt, cronSecret: CRON_SECRET }),
        { adminClient: mock, cronSecret: CRON_SECRET }
      );
      expect(r1.status).toBe(403);
      expectCorsHeaders(r1);

      const r2 = await handleScheduledCodingProfileSync(
        makePost({}, { bearerToken: jwt }),
        { adminClient: mock, cronSecret: CRON_SECRET }
      );
      expect([401, 403]).toContain(r2.status);
      expectCorsHeaders(r2);
    }

    // 5. Mixed endpoints explicitly reject deprecated scheduled operations
    const oldLeapOp = await handleAdminInstitutionOps(
      makePost({ operation: "AUTO_CLOSE_LEAP_DEADLINES" }, { bearerToken: "jwt-admin-active" }),
      { adminClient: mock }
    );
    expect(oldLeapOp.status).toBe(403);

    const oldSyncOp = await handleSyncCodingProfiles(
      makePost({ mode: "scheduled_24h" }, { bearerToken: "jwt-admin-active" }),
      { adminClient: mock }
    );
    expect(oldSyncOp.status).toBe(403);
  });

  it("validates cron authentication and executes dedicated LEAP deadline closure & OD retention with accurate telemetry", async () => {
    const mock = createMockSupabase({
      leap_registration_windows: [
        {
          id: "win-expired",
          batch_no: "11TCS20",
          opening_at: "2026-11-01T00:00:00Z",
          closing_at: "2026-12-01T00:00:00Z",
          manually_closed_at: null,
        },
        {
          id: "win-open",
          batch_no: "11TCS20",
          opening_at: "2026-12-01T00:00:00Z",
          closing_at: "2026-12-20T00:00:00Z",
          manually_closed_at: null,
        },
      ],
      od_requests: [
        {
          id: "od-1",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/od/od_proof.pdf",
          reviewed_at: "2026-11-20T00:00:00Z",
        },
      ],
    });

    // Scheduled LEAP deadline close closes only expired window + logs audit + telemetry
    const leapRes = await handleScheduledLeapDeadlineClose(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(leapRes.status).toBe(200);
    const leapJson = await leapRes.json();
    expect(leapJson.closedCount).toBe(1);
    expect(mock.db.leap_registration_windows[1].manually_closed_at).toBeNull();
    expect(mock.db.leap_registration_audit_logs).toHaveLength(1);
    expect(mock.db.scheduled_job_runs[0].job_name).toBe("SCHEDULED_LEAP_DEADLINE_CLOSE");
    expect(mock.db.scheduled_job_runs[0].status).toBe("SUCCESS");

    // OD cleanup preserves proof_url on storage removal error and succeeds cleanly afterward
    mock.setStorageRemoveError("Bucket unreachable");
    const odFail = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(odFail.status).toBe(500);
    expect(mock.db.od_requests[0].proof_url).toBe("stu-1/od/od_proof.pdf");
    expect(mock.db.scheduled_job_runs[1].status).toBe("FAILED");

    mock.setStorageRemoveError(null);
    const odOk = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(odOk.status).toBe(200);
    expect(mock.db.od_requests[0].proof_url).toBeNull();
    expect(mock.removedStoragePaths).toContain("sgi-attachments/stu-1/od/od_proof.pdf");
    expect(mock.db.scheduled_job_runs[2].status).toBe("SUCCESS");
  });

  it("scheduled-attendance-monitor checks DB/RPC failures, enforces H1/H5/OD/Cancelled rules, and avoids false SUCCESS", async () => {
    const mock = createMockSupabase({
      semesters: [
        { semester_no: 5, academic_year_label: "2026 – 2027", batch_no: "11TCS20", status: "OPEN" },
      ],
      subjects: [
        { code: "CS22501", full_name: "Cloud Computing", short_name: "CC", department: "CSE", batch_no: "11TCS20", semester_no: 5, is_active: true },
      ],
      attendance_records: [
        // Day 1 Morning H1 Absent -> whole morning absent; Day 1 Cancelled excluded
        {
          student_id: "stu-1",
          mark_status: "ABSENT",
          attendance_sessions: { id: "s1", session_date: "2026-12-01", period_no: 1, half_day_slot: "AM_H1", semester_no: 5, batch_no: "11TCS20", subject_code: "CS22501", status: "CONDUCTED" },
        },
        {
          student_id: "stu-1",
          mark_status: "PRESENT",
          attendance_sessions: { id: "s2", session_date: "2026-12-01", period_no: 2, half_day_slot: "AM_OTHER", semester_no: 5, batch_no: "11TCS20", subject_code: "CS22501", status: "CANCELLED" },
        },
        // Cross-batch session must be ignored by attendance_sessions.batch_no filter
        {
          student_id: "stu-1",
          mark_status: "PRESENT",
          attendance_sessions: { id: "s3-other-batch", session_date: "2026-12-02", period_no: 1, half_day_slot: "AM_H1", semester_no: 5, batch_no: "11OLD01", subject_code: "CS22501", status: "CONDUCTED" },
        },
      ],
    });

    // Inject notification RPC failure -> must NOT report SUCCESS or increment thresholdAlertsSent!
    mock.setInjectedError("rpc:insert_deduped_notifications", "RPC 42P10 simulated failure");
    const errRun = await handleScheduledAttendanceMonitor(
      makePost({ mode: "FORCE_MONTHLY_REPORT" }, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    const errBody = await errRun.json();
    expect(errBody.thresholdAlertsSent).toBe(0);
    expect(errBody.monthlyReportsGenerated).toBe(1);
    expect(errBody.status).toBe("PARTIAL"); // never SUCCESS!
    expect(mock.db.scheduled_job_runs[0].status).toBe("PARTIAL");
    expect(mock.db.scheduled_job_runs[0].error_count).toBe(1);

    // Clear RPC error and disarm alerts via fresh mock -> deduplication RPC prevents duplicate alerts
    mock.setInjectedError("rpc:insert_deduped_notifications", null);
    mock.db.attendance_threshold_alerts = [];
    const okRun1 = await handleScheduledAttendanceMonitor(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(okRun1.status).toBe(200);
    const okBody1 = await okRun1.json();
    expect(okBody1.thresholdAlertsSent).toBe(2); // OVERALL_80 + SUBJECT_60:CS22501
    expect(okBody1.status).toBe("SUCCESS");
    expect(okBody1.telemetryRecorded).toBe(true);
    expect(mock.db.notifications).toHaveLength(2);
    // Cross-batch PRESENT session must NOT dilute overallPct above 0%
    expect(mock.db.attendance_threshold_alerts[0].last_pct).toBe(0);

    // Telemetry insert failure must return HTTP 500 & telemetryRecorded: false
    mock.setInjectedError("scheduled_job_runs:insert", "Telemetry ledger write failed");
    const logFailRes = await handleScheduledAttendanceMonitor(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(logFailRes.status).toBe(500);
    const logFailJson = await logFailRes.json();
    expect(logFailJson.ok).toBe(false);
    expect(logFailJson.telemetryRecorded).toBe(false);
    mock.setInjectedError("scheduled_job_runs:insert", null);
  });

  it("coding-profile sync guards missing handles, prevents overlapping concurrent claims, and preserves snapshots on failure", async () => {
    const existingSnapshot = { username: "aarav_lc", totalSolved: 150 };
    const mock = createMockSupabase({
      coding_profiles: [
        {
          id: "cp-1",
          student_id: "stu-1",
          student_roll: "22CSE048",
          platform: "LeetCode",
          profile_url: "https://leetcode.com/u/aarav_lc/",
          username: "aarav_lc",
          sync_status: "Synced",
          snapshot_data: existingSnapshot,
          last_successful_sync_at: "2026-12-01T00:00:00Z",
          next_scheduled_sync_at: "2026-12-02T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
        {
          id: "cp-blank",
          student_id: "stu-2",
          student_roll: "22ECE010",
          platform: "GitHub",
          profile_url: "https://github.com/",
          username: "   ",
          sync_status: "Connected",
          snapshot_data: { publicRepoCount: 4 },
          next_scheduled_sync_at: null,
          updated_at: "2026-12-01T00:00:00Z",
        },
        {
          id: "cp-stale-syncing",
          student_id: "stu-2",
          student_roll: "22ECE010",
          platform: "HackerRank",
          profile_url: "https://www.hackerrank.com/profile/priya_hr",
          username: "priya_hr",
          sync_status: "Syncing",
          snapshot_data: null,
          next_scheduled_sync_at: "2026-12-10T00:00:00Z",
          updated_at: "2020-01-01T00:00:00Z", // abandoned > 15m -> must be reclaimed!
        },
      ],
    });

    const fetcher = vi.fn(async (platform: string) => {
      if (platform === "LeetCode") {
        return { platform: "LeetCode", status: "Sync Failed" as const, error: "HTTP 429" };
      }
      return {
        platform: "HackerRank",
        status: "Synced" as const,
        hackerrank: { username: "priya_hr", totalBadges: 5 },
      };
    });

    // Two concurrent invocations racing on claim_due_coding_profiles
    const [resA, resB] = await Promise.all([
      handleScheduledCodingProfileSync(makePost({ batchLimit: 10 }, { cronSecret: CRON_SECRET }), {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-05T10:00:00Z"),
      }),
      handleScheduledCodingProfileSync(makePost({ batchLimit: 10 }, { cronSecret: CRON_SECRET }), {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-05T10:00:00Z"),
      }),
    ]);

    const bodyA = await resA.json();
    const bodyB = await resB.json();
    expect(bodyA.claimedCount + bodyB.claimedCount).toBe(3); // Never processed twice!
    expect(Math.min(bodyA.claimedCount, bodyB.claimedCount)).toBe(0);

    // Blank username never triggered external fetcher
    expect(fetcher).toHaveBeenCalledTimes(2); // LeetCode + abandoned HackerRank only
    const blankRow = mock.db.coding_profiles.find((c: any) => c.id === "cp-blank");
    expect(blankRow.sync_status).toBe("Data Unavailable");
    expect(blankRow.snapshot_data).toEqual({ publicRepoCount: 4 }); // preserved!

    // Failed LeetCode preserved prior snapshot
    const lcRow = mock.db.coding_profiles.find((c: any) => c.id === "cp-1");
    expect(lcRow.sync_status).toBe("Sync Failed");
    expect(lcRow.snapshot_data).toEqual(existingSnapshot);

    // Abandoned Syncing HackerRank recovered & synced
    const hrRow = mock.db.coding_profiles.find((c: any) => c.id === "cp-stale-syncing");
    expect(hrRow.sync_status).toBe("Synced");
    expect(hrRow.snapshot_data).toEqual({ username: "priya_hr", totalBadges: 5 });

    // Telemetry insert failure on coding-profile sync must return HTTP 500 & telemetryRecorded: false
    mock.setInjectedError("scheduled_job_runs:insert", "Telemetry write rejected");
    const codingLogFailRes = await handleScheduledCodingProfileSync(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, fetcher }
    );
    expect(codingLogFailRes.status).toBe(500);
    const codingLogFailJson = await codingLogFailRes.json();
    expect(codingLogFailJson.ok).toBe(false);
    expect(codingLogFailJson.telemetryRecorded).toBe(false);
    mock.setInjectedError("scheduled_job_runs:insert", null);

    // Fatal DB error records FAILED scheduled_job_runs entry
    mock.setInjectedError("rpc:claim_due_coding_profiles", "Connection lost");
    const fatalRes = await handleScheduledCodingProfileSync(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, fetcher }
    );
    expect(fatalRes.status).toBe(500);
    expect(mock.db.scheduled_job_runs.some((r: any) => r.status === "FAILED")).toBe(true);
  });

  it("send-support-email uses HTTPS email providers, rejects blocked gmail_smtp, and checks DB logging errors", async () => {
    // 1. Hosted gmail_smtp returns clear error without attempting SMTP sockets
    const smtpBlocked = await sendTransactionalEmail(
      { to: "test@kongu.edu", subject: "Hello", html: "<p>Hi</p>", text: "Hi" },
      { envGet: (k) => (k === "EMAIL_PROVIDER" ? "gmail_smtp" : undefined) }
    );
    expect(smtpBlocked.delivered).toBe(false);
    expect(smtpBlocked.error).toMatch(/outbound SMTP ports.*blocked/i);

    // 2. Missing gmail_api config returns clear error
    const missingGmailApi = await sendTransactionalEmail(
      { to: "test@kongu.edu", subject: "Hello", html: "<p>Hi</p>", text: "Hi" },
      { envGet: (k) => (k === "EMAIL_PROVIDER" ? "gmail_api" : undefined) }
    );
    expect(missingGmailApi.delivered).toBe(false);
    expect(missingGmailApi.error).toMatch(/GMAIL_OAUTH_CLIENT_ID/i);

    // 3. Valid Resend HTTPS config succeeds via fetch
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ id: "re_123" }), { status: 200 })
    ) as unknown as typeof fetch;
    const resendOk = await sendTransactionalEmail(
      { to: "test@kongu.edu", subject: "Hello", html: "<p>Hi</p>", text: "Hi" },
      {
        envGet: (k) =>
          ({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_key", SGI_SENDER_EMAIL: "noreply@thgroups.edu" }[k]),
        fetchImpl: mockFetch,
      }
    );
    expect(resendOk.delivered).toBe(true);
    expect(resendOk.messageId).toBe("re_123");

    // 4. send-support-email checks email_delivery_logs insert failure -> does NOT claim emailDelivered: true
    const mock = createMockSupabase();
    mock.setInjectedError("email_delivery_logs:insert", "Log table unavailable");
    const sendEmail = vi.fn(async () => ({
      delivered: true,
      provider: "gmail_api" as const,
      messageId: "gm-1",
    }));

    const submitRes = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Academics",
          subject: "CAT-2 discrepancy",
          message: "Please verify my CS22501 marks.",
        },
        { bearerToken: "jwt-stu-1" }
      ),
      { adminClient: mock, supportInbox: "support@thgroups.edu", appUrl: "https://sgi.thgroups.edu", sendEmail }
    );
    expect(submitRes.status).toBe(500);
    const submitJson = await submitRes.json();
    expect(submitJson.emailDelivered).toBe(false);
    expect(submitJson.request.request_code).toBe("SUP-2026-1001");
  });

  it("admin-manage-users & admin-institution-ops enforce Active Admin auth, mentor code lookup, and announcement RPC dedupe", async () => {
    const mock = createMockSupabase({
      announcements: [
        {
          id: "ann-1",
          title: "CSE Exam Notice",
          body_sanitized: "<p>Verify hall ticket</p>",
          category_type: "Exam",
          status: "PUBLISHED",
          target_role: "Students",
          target_departments: ["CSE"],
          target_batches: ["11TCS20"],
          target_years: ["III Year"],
          target_sections: ["A"],
          recipient_rolls: [],
        },
      ],
    });

    // Suspended admin blocked
    const susp = await handleAdminManageUsers(
      makePost({ action: "SET_STATUS", payload: { targetId: "stu-1", account_status: "Inactive" } }, { bearerToken: "jwt-admin-suspended" }),
      mock
    );
    expect(susp.status).toBe(403);

    // Invalid mentor code rejected
    const badMentor = await handleAdminManageUsers(
      makePost(
        {
          action: "REASSIGN_MENTOR",
          payload: { studentId: "stu-1", mentorCode: "MTR-UNKNOWN" },
        },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(badMentor.status).toBe(400);

    // Announcement fan-out via insert_deduped_notifications RPC notifies only matched student & deduplicates on retry
    const pub1 = await handleAdminInstitutionOps(
      makePost({ operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS", announcementId: "ann-1" }, { bearerToken: "jwt-admin-active" }),
      { adminClient: mock }
    );
    expect(pub1.status).toBe(200);
    expect((await pub1.json()).recipientsNotified).toBe(1);

    const pub2 = await handleAdminInstitutionOps(
      makePost({ operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS", announcementId: "ann-1" }, { bearerToken: "jwt-admin-active" }),
      { adminClient: mock }
    );
    expect(pub2.status).toBe(200);
    expect((await pub2.json()).recipientsNotified).toBe(0); // deduplicated cleanly!
    expect(mock.db.notifications).toHaveLength(1);
  });

  it("enforces pre-body auth on admin-institution-ops/sync-coding-profiles, GoTrue ban sync & Pending guard in SET_STATUS, RETRY_DELIVERY cooldown, coding sync headers, Migration 0012 SQL, and SPA rewrites", async () => {
    const mock = createMockSupabase({
      profiles: [
        {
          id: "admin-active",
          role: "admin",
          identifier: "ADMIN-001",
          name: "Active Admin",
          email: "admin@thgroups.edu",
          department: "Administration",
          batch_no: "All",
          year_label: "All",
          section: "All",
          account_status: "Active",
        },
        {
          id: "stu-pending",
          role: "student",
          identifier: "22CSE999",
          name: "Pending Student",
          email: "pending@thgroups.edu",
          account_status: "Pending",
        },
        {
          id: "stu-active",
          role: "student",
          identifier: "22CSE048",
          name: "Active Student",
          email: "stu@thgroups.edu",
          account_status: "Active",
        },
      ],
      support_requests: [
        {
          id: "req-retry-1",
          request_code: "SUP-2026-1009",
          user_id: "stu-active",
          student_name: "Active Student",
          roll_number: "22CSE048",
          email: "stu@thgroups.edu",
          category: "Academics",
          subject: "CAT check",
          message: "Please verify my CAT score.",
          status: "Submitted",
          email_delivery_status: "FAILED",
        },
      ],
      email_delivery_logs: [
        {
          id: "edl-1",
          support_request_id: "req-retry-1",
          template_key: "support_request",
          recipient_email: "support@thgroups.edu",
          created_at: new Date().toISOString(),
        },
      ],
    });

    // 1. Unauthenticated deprecated operation probes return 401 before body checks
    const unauthOps = await handleAdminInstitutionOps(
      makePost({ operation: "AUTO_CLOSE_LEAP_DEADLINES" }),
      { adminClient: mock }
    );
    expect(unauthOps.status).toBe(401);

    const unauthSync = await handleSyncCodingProfiles(
      makePost({ mode: "scheduled_24h" }),
      { adminClient: mock }
    );
    expect(unauthSync.status).toBe(401);

    // 2. admin-manage-users SET_STATUS blocks Pending -> Active bypass and syncs GoTrue ban state
    const updateUserSpy = vi.spyOn(mock.auth.admin, "updateUserById");
    const pendingActivate = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-pending", account_status: "Active" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(pendingActivate.status).toBe(409);
    expect(updateUserSpy).not.toHaveBeenCalled();

    const suspendOk = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-active", account_status: "Suspended" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(suspendOk.status).toBe(200);
    expect(updateUserSpy).toHaveBeenCalledWith("stu-active", { ban_duration: "876000h" });

    // If GoTrue sync fails when reactivating, DB account_status must remain Suspended
    updateUserSpy.mockResolvedValueOnce({
      error: { message: "Auth admin rate limited", status: 502 },
    });
    const reactivateFail = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-active", account_status: "Active" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(reactivateFail.status).toBe(502);
    expect(
      mock.db.profiles.find((p: { id?: string; account_status?: string }) => p.id === "stu-active")
        ?.account_status
    ).toBe("Suspended");

    updateUserSpy.mockResolvedValueOnce({ data: { user: { id: "stu-active" } }, error: null });
    const reactivateOk = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-active", account_status: "Active" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(reactivateOk.status).toBe(200);
    expect(updateUserSpy).toHaveBeenLastCalledWith("stu-active", {
      ban_duration: "none",
      email_confirm: true,
    });

    // 3. send-support-email RETRY_DELIVERY enforces 30s per-request cooldown
    const sendEmail = vi.fn(async () => ({ delivered: true, provider: "gmail_api" as const }));
    const retryLimited = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-retry-1" }, { bearerToken: "jwt-stu-active" }),
      { adminClient: mock, supportInbox: "support@thgroups.edu", appUrl: "https://sgi.thgroups.edu", sendEmail }
    );
    expect(retryLimited.status).toBe(429);
    expect(sendEmail).not.toHaveBeenCalled();

    // 4. Coding sync Edge auth header helper requires JWT + publishable key
    expect(
      await resolveCodingEdgeAuthHeaders({
        getAccessToken: async () => null,
        publishableKey: "sb_publishable_test",
      })
    ).toBeNull();
    expect(
      await resolveCodingEdgeAuthHeaders({
        getAccessToken: async () => "jwt-student-abc",
        publishableKey: "sb_publishable_test",
      })
    ).toEqual({
      Authorization: "Bearer jwt-student-abc",
      apikey: "sb_publishable_test",
      Accept: "application/json",
    });

    // 5. Static verification of Migration 0012 hardening & SPA hosting files
    const rootDir = path.resolve(__dirname, "../..");
    const m012 = fs.readFileSync(
      path.join(rootDir, "supabase/migrations/202612060012_staging_readiness_security_hardening.sql"),
      "utf8"
    );
    expect(m012).toContain("ALTER FUNCTION public.claim_due_push_deliveries(integer, integer, integer)");
    expect(m012).toContain("SET search_path = pg_catalog, public, pg_temp;");
    expect(m012).toContain("ALTER FUNCTION public.finalize_push_delivery_attempt(");
    expect(m012).toContain("DROP POLICY IF EXISTS stu_sem_wf_select ON public.student_semester_workflows;");
    expect(m012).toContain("DROP POLICY IF EXISTS sgi_avatars_owner_delete ON storage.objects;");
    expect(m012).toContain("DROP POLICY IF EXISTS sgi_attachments_owner_delete ON storage.objects;");
    expect(m012).toContain("REVOKE UPDATE ON TABLE public.od_requests FROM PUBLIC, anon, authenticated;");
    expect(m012).toContain("REVOKE UPDATE ON TABLE public.coding_manual_claims FROM PUBLIC, anon, authenticated;");
    expect(m012).toContain("REVOKE UPDATE ON TABLE public.support_requests FROM PUBLIC, anon, authenticated;");
    expect(m012).toContain("REVOKE INSERT, UPDATE ON TABLE public.leap_registration_windows FROM PUBLIC, anon, authenticated;");

    const vercelConfig = fs.readFileSync(path.join(rootDir, "vercel.json"), "utf8");
    const parsedVercel = JSON.parse(vercelConfig) as { rewrites: Array<{ source: string; destination: string }> };
    expect(parsedVercel.rewrites[0].destination).toBe("/index.html");
    expect(parsedVercel.rewrites[0].source).toContain("sw\\.js");
    expect(parsedVercel.rewrites[0].source).toContain("manifest\\.webmanifest");
    expect(parsedVercel.rewrites[0].source).toContain("SGI\\.pdf");

    const m013 = fs.readFileSync(
      path.join(rootDir, "supabase/migrations/202612060013_support_email_retry_claim.sql"),
      "utf8"
    );
    expect(m013).toContain("CREATE OR REPLACE FUNCTION public.claim_support_email_retry(");
    expect(m013).toContain("CREATE OR REPLACE FUNCTION public.release_support_email_retry_claim(");
    expect(m013).toContain("GRANT EXECUTE ON FUNCTION public.claim_support_email_retry(uuid, integer, integer)");
  });

  it("blocks all Pending transitions in SET_STATUS, handles GoTrue compensating rollback successes/failures with redacted logs, and enforces atomic RETRY_DELIVERY concurrency locks", async () => {
    let clockMs = Date.UTC(2026, 11, 8, 12, 0, 0);
    const mock = createMockSupabase(
      {
        profiles: [
          {
            id: "admin-active",
            role: "admin",
            identifier: "ADMIN-001",
            name: "Active Admin",
            email: "admin@thgroups.edu",
            department: "Administration",
            batch_no: "All",
            year_label: "All",
            section: "All",
            account_status: "Active",
          },
          {
            id: "stu-pending",
            role: "student",
            identifier: "22CSE999",
            name: "Pending Student",
            email: "pending@thgroups.edu",
            account_status: "Pending",
          },
          {
            id: "stu-approved",
            role: "student",
            identifier: "22CSE048",
            name: "Approved Student",
            email: "stu@thgroups.edu",
            account_status: "Active",
          },
        ],
        support_requests: [
          {
            id: "req-a",
            request_code: "SUP-2026-2001",
            user_id: "stu-approved",
            student_name: "Approved Student",
            roll_number: "22CSE048",
            email: "stu@thgroups.edu",
            category: "Academics",
            subject: "Ticket A",
            message: "First request needing retry.",
            status: "Submitted",
            email_delivery_status: "FAILED",
            retry_claimed_at: null,
            retry_claim_token: null,
            last_retry_started_at: null,
          },
          {
            id: "req-b",
            request_code: "SUP-2026-2002",
            user_id: "stu-approved",
            student_name: "Approved Student",
            roll_number: "22CSE048",
            email: "stu@thgroups.edu",
            category: "LEAP",
            subject: "Ticket B",
            message: "Independent second request.",
            status: "Submitted",
            email_delivery_status: "FAILED",
            retry_claimed_at: null,
            retry_claim_token: null,
            last_retry_started_at: null,
          },
        ],
      },
      () => clockMs
    );

    const updateUserSpy = vi.spyOn(mock.auth.admin, "updateUserById");

    // 1. All Pending -> * transitions must be rejected with 409 REGISTRATION_APPROVAL_REQUIRED
    for (const targetStatus of ["Active", "Suspended", "Inactive"]) {
      const res = await handleAdminManageUsers(
        makePost(
          { action: "SET_STATUS", payload: { targetId: "stu-pending", account_status: targetStatus } },
          { bearerToken: "jwt-admin-active" }
        ),
        mock
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe("REGISTRATION_APPROVAL_REQUIRED");
      expect(updateUserSpy).not.toHaveBeenCalled();
    }

    // Legitimate approved Active -> Suspended -> Active remains allowed
    const suspendOk = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Suspended" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(suspendOk.status).toBe(200);
    expect(updateUserSpy).toHaveBeenLastCalledWith("stu-approved", { ban_duration: "876000h" });

    const unbanOk = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Active" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(unbanOk.status).toBe(200);
    expect(updateUserSpy).toHaveBeenLastCalledWith("stu-approved", {
      ban_duration: "none",
      email_confirm: true,
    });

    // 2. Compensating GoTrue rollback when profiles.update fails
    const errLogSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // Case A: DB update fails, GoTrue rollback succeeds -> preserves 400 + logs rollbackSucceeded: true
      updateUserSpy.mockClear();
      errLogSpy.mockClear();
      updateUserSpy
        .mockResolvedValueOnce({ data: { user: { id: "stu-approved" } }, error: null })
        .mockResolvedValueOnce({ data: { user: { id: "stu-approved" } }, error: null });
      mock.setInjectedError("profiles:update", "Simulated DB constraint failure");

      const rbOkRes = await handleAdminManageUsers(
        makePost(
          { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Suspended" } },
          { bearerToken: "jwt-admin-active" }
        ),
        mock
      );
      expect(rbOkRes.status).toBe(400);
      expect(updateUserSpy).toHaveBeenNthCalledWith(1, "stu-approved", { ban_duration: "876000h" });
      expect(updateUserSpy).toHaveBeenNthCalledWith(2, "stu-approved", { ban_duration: "none" });
      expect(errLogSpy).toHaveBeenCalledTimes(1);
      const okLog = JSON.parse(String(errLogSpy.mock.calls[0][0]));
      expect(okLog.targetUserId).toBe("stu-approved");
      expect(okLog.rollbackSucceeded).toBe(true);

      // Case B: DB update fails, GoTrue rollback returns { error } -> explicit 500 GOTRUE_ROLLBACK_FAILED
      updateUserSpy.mockClear();
      errLogSpy.mockClear();
      updateUserSpy
        .mockResolvedValueOnce({ data: { user: { id: "stu-approved" } }, error: null })
        .mockResolvedValueOnce({
          data: undefined,
          error: { message: "GoTrue down Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload.sig sb_secret_raw123" },
        });

      const rbErrRes = await handleAdminManageUsers(
        makePost(
          { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Suspended" } },
          { bearerToken: "jwt-admin-active" }
        ),
        mock
      );
      expect(rbErrRes.status).toBe(500);
      const rbErrBody = await rbErrRes.json();
      expect(rbErrBody.code).toBe("GOTRUE_ROLLBACK_FAILED");
      expect(rbErrBody.reconciliationRequired).toBe(true);
      const errLogRaw = String(errLogSpy.mock.calls[0][0]);
      expect(errLogRaw).not.toContain("secretpayload");
      expect(errLogRaw).not.toContain("sb_secret_raw123");
      expect(JSON.parse(errLogRaw).rollbackSucceeded).toBe(false);

      // Case C: DB update fails, GoTrue rollback throws -> explicit 500 GOTRUE_ROLLBACK_FAILED + redacted log
      updateUserSpy.mockClear();
      errLogSpy.mockClear();
      updateUserSpy
        .mockResolvedValueOnce({ data: { user: { id: "stu-approved" } }, error: null })
        .mockRejectedValueOnce(new Error("Timeout refresh_token=topsecret_refresh_val"));

      const rbThrowRes = await handleAdminManageUsers(
        makePost(
          { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Suspended" } },
          { bearerToken: "jwt-admin-active" }
        ),
        mock
      );
      expect(rbThrowRes.status).toBe(500);
      const rbThrowBody = await rbThrowRes.json();
      expect(rbThrowBody.code).toBe("GOTRUE_ROLLBACK_FAILED");
      const throwLogRaw = String(errLogSpy.mock.calls[0][0]);
      expect(throwLogRaw).not.toContain("topsecret_refresh_val");
      expect(JSON.parse(throwLogRaw).rollbackSucceeded).toBe(false);

      // Case D: Strict class-based Auth Admin (`this.fetch`) works for SET_STATUS primary + rollback
      class ReceiverStrictAuthAdmin {
        public readonly calls: Array<{ uid: string; attrs: Record<string, unknown> }> = [];
        private readonly fetch = async (uid: string, attrs: Record<string, unknown>) => {
          this.calls.push({ uid, attrs });
          return { data: { user: { id: uid } }, error: null };
        };
        async updateUserById(uid: string, attrs: Record<string, unknown>) {
          return await this.fetch(uid, attrs);
        }
        async createUser() {
          return { data: { user: { id: "new-u" } }, error: null };
        }
        async deleteUser() {
          return { error: null };
        }
      }
      const strictAuthAdmin = new ReceiverStrictAuthAdmin();
      const origAdmin = mock.auth.admin;
      (mock.auth as any).admin = strictAuthAdmin;
      try {
        mock.setInjectedError("profiles:update", "Trigger strict rollback");
        const strictRbRes = await handleAdminManageUsers(
          makePost(
            { action: "SET_STATUS", payload: { targetId: "stu-approved", account_status: "Suspended" } },
            { bearerToken: "jwt-admin-active" }
          ),
          mock
        );
        expect(strictRbRes.status).toBe(400);
        expect(strictAuthAdmin.calls).toEqual([
          { uid: "stu-approved", attrs: { ban_duration: "876000h" } },
          { uid: "stu-approved", attrs: { ban_duration: "none" } },
        ]);
      } finally {
        (mock.auth as any).admin = origAdmin;
      }
    } finally {
      mock.setInjectedError("profiles:update", null);
      errLogSpy.mockRestore();
      updateUserSpy.mockRestore();
    }

    // 3. Atomic RETRY_DELIVERY claim prevents concurrent duplicate sends & releases cleanly
    let releaseFirstSend!: () => void;
    let firstSendStarted = false;
    let deliveryShouldSucceed = false;
    const sendEmailSpy = vi.fn(async () => {
      if (!firstSendStarted) {
        firstSendStarted = true;
        await new Promise<void>((resolve) => {
          releaseFirstSend = resolve;
        });
      }
      return deliveryShouldSucceed
        ? { delivered: true, provider: "gmail_api" as const, messageId: "msg-ok" }
        : { delivered: false, provider: "gmail_api" as const, error: "Temporary 503" };
    });

    const firstRetryPromise = handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs,
      }
    );

    // Wait until first request reaches deps.sendEmail while holding the DB lock
    await vi.waitFor(() => expect(firstSendStarted).toBe(true));

    // Concurrent retry on same request MUST reject immediately with 429 RETRY_IN_PROGRESS without sending
    const concurrentSecond = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs,
      }
    );
    expect(concurrentSecond.status).toBe(429);
    const concurrentBody = await concurrentSecond.json();
    expect(concurrentBody.code).toBe("RETRY_IN_PROGRESS");

    // Different support request (req-b) is NOT blocked while req-a is in-flight
    const otherReqRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-b" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs,
      }
    );
    expect(otherReqRes.status).toBe(200);

    // Complete first request (failed external delivery -> lock released in finally)
    releaseFirstSend();
    const firstRetryRes = await firstRetryPromise;
    expect(firstRetryRes.status).toBe(200);
    expect((await firstRetryRes.json()).emailDelivered).toBe(false);
    // Lock must be released cleanly after failure
    const reqARow = mock.db.support_requests.find((r: any) => r.id === "req-a");
    expect(reqARow.retry_claimed_at).toBeNull();
    // Total sends so far: 2 for req-a + 2 for req-b = 4 (zero duplicate send from concurrent req-a)
    expect(sendEmailSpy).toHaveBeenCalledTimes(4);

    // Within 30s cooldown -> blocked with 429 RETRY_COOLDOWN_ACTIVE
    const withinCooldown = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs + 10_000,
      }
    );
    expect(withinCooldown.status).toBe(429);
    expect((await withinCooldown.json()).code).toBe("RETRY_COOLDOWN_ACTIVE");

    // Advance clock past 30s cooldown -> legitimate retry succeeds cleanly
    clockMs += 35_000;
    deliveryShouldSucceed = true;
    const afterCooldown = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs,
      }
    );
    expect(afterCooldown.status).toBe(200);
    expect((await afterCooldown.json()).emailDelivered).toBe(true);

    // Reset ticket to FAILED + clear SENT logs before crash/stale-lock recovery tests
    mock.db.support_requests[0].email_delivery_status = "FAILED";
    mock.db.email_delivery_logs = [];

    // If sendEmail throws unexpectedly, finally releases the claim lock cleanly
    clockMs += 35_000;
    const throwingSend = vi.fn(async () => {
      throw new Error("Transient transport crash");
    });
    const crashedRetry = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: throwingSend,
        nowMs: clockMs,
      }
    );
    expect(crashedRetry.status).toBe(500);
    expect(mock.db.support_requests.find((r: any) => r.id === "req-a")?.retry_claimed_at).toBeNull();

    // Abandoned stale lock (> 90s) recovers automatically on next retry after cooldown
    mock.db.support_requests[0].email_delivery_status = "FAILED";
    mock.db.support_requests[0].retry_claimed_at = new Date(clockMs - 100_000).toISOString();
    mock.db.support_requests[0].retry_claim_token = "abandoned-stale-token";
    mock.db.support_requests[0].last_retry_started_at = new Date(clockMs - 100_000).toISOString();
    clockMs += 35_000;
    const staleRecovered = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-a" }, { bearerToken: "jwt-stu-approved" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendEmailSpy,
        nowMs: clockMs,
      }
    );
    expect(staleRecovered.status).toBe(200);
    expect((await staleRecovered.json()).emailDelivered).toBe(true);
  });

  it("handles coding and email provider AbortController timeouts cleanly, cleans timers, redacts secrets, preserves coding snapshots, and sends explicit mode=manual vs mode=read", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      const seenSignals: AbortSignal[] = [];
      const hangingFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) seenSignals.push(init.signal);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("The operation was aborted due to timeout");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        });
      });
      globalThis.fetch = hangingFetch as unknown as typeof fetch;

      // 1. Coding providers abort at EXTERNAL_PROVIDER_TIMEOUT_MS and clear timers
      const lcPromise = fetchLeetCodePublic("aarav_lc", "https://leetcode.com/u/aarav_lc/");
      await vi.advanceTimersByTimeAsync(EXTERNAL_PROVIDER_TIMEOUT_MS + 10);
      const lcRes = await lcPromise;
      expect(lcRes.status).toBe("Sync Failed");
      expect(vi.getTimerCount()).toBe(0);

      const hrPromise = fetchHackerRankPublic("aarav_hr", "https://www.hackerrank.com/profile/aarav_hr");
      await vi.advanceTimersByTimeAsync(EXTERNAL_PROVIDER_TIMEOUT_MS + 10);
      const hrRes = await hrPromise;
      expect(hrRes.status).toBe("Sync Failed");
      expect(vi.getTimerCount()).toBe(0);

      const ghPromise = fetchGitHubPublic("aarav_gh", "https://github.com/aarav_gh");
      await vi.advanceTimersByTimeAsync(EXTERNAL_PROVIDER_TIMEOUT_MS + 10);
      const ghRes = await ghPromise;
      expect(ghRes.status).toBe("Sync Failed");
      expect(vi.getTimerCount()).toBe(0);

      expect(seenSignals.length).toBe(3);
      expect(seenSignals.every((s) => s.aborted)).toBe(true);

      // Abort must NOT overwrite existing successful coding snapshot or last_successful_sync_at
      const mock = createMockSupabase({
        coding_profiles: [
          {
            id: "cp-existing",
            student_id: "stu-1",
            platform: "HackerRank",
            username: "aarav_hr",
            profile_url: "https://www.hackerrank.com/profile/aarav_hr",
            sync_status: "Synced",
            snapshot_data: { totalBadges: 4 },
            last_successful_sync_at: "2026-12-01T00:00:00Z",
          },
        ],
      });
      const rowResPromise = syncProfileRow(
        mock,
        mock.db.coding_profiles[0],
        (_p, u, url) => fetchHackerRankPublic(u, url),
        Date.UTC(2026, 11, 8, 12, 0, 0)
      );
      await vi.advanceTimersByTimeAsync(EXTERNAL_PROVIDER_TIMEOUT_MS + 10);
      const rowRes = await rowResPromise;
      expect(rowRes.succeeded).toBe(false);
      expect(rowRes.row.sync_status).toBe("Sync Failed");
      expect(rowRes.row.snapshot_data).toEqual({ totalBadges: 4 });
      expect(rowRes.row.last_successful_sync_at).toBe("2026-12-01T00:00:00Z");

      // 2. Email provider timeouts (Gmail OAuth/API + Resend) abort cleanly, clean timers, never retry, never leak secrets
      const gmailTimeoutPromise = sendTransactionalEmail(
        {
          to: "stu@thgroups.edu",
          subject: "Timeout check",
          html: "<p>Hello</p>",
          text: "Hello",
        },
        {
          fetchImpl: hangingFetch as unknown as typeof fetch,
          envGet: (k) =>
            ({
              EMAIL_PROVIDER: "gmail_api",
              GMAIL_OAUTH_CLIENT_ID: "cid-secret-01",
              GMAIL_OAUTH_CLIENT_SECRET: "csec-secret-99",
              GMAIL_OAUTH_REFRESH_TOKEN: "rtok-secret-88",
              SGI_SENDER_EMAIL: "noreply@thgroups.edu",
            })[k],
        }
      );
      await vi.advanceTimersByTimeAsync(10_050);
      const gmailRes = await gmailTimeoutPromise;
      expect(gmailRes.delivered).toBe(false);
      expect(gmailRes.provider).toBe("gmail_api");
      expect(gmailRes.error).not.toContain("csec-secret-99");
      expect(gmailRes.error).not.toContain("rtok-secret-88");
      expect(vi.getTimerCount()).toBe(0);

      const callsBeforeResend = hangingFetch.mock.calls.length;
      const resendTimeoutPromise = sendTransactionalEmail(
        {
          to: "stu@thgroups.edu",
          subject: "Timeout check",
          html: "<p>Hello</p>",
          text: "Hello",
        },
        {
          fetchImpl: hangingFetch as unknown as typeof fetch,
          envGet: (k) =>
            ({
              EMAIL_PROVIDER: "resend",
              RESEND_API_KEY: "re_super_secret_key_77",
              SGI_SENDER_EMAIL: "noreply@thgroups.edu",
            })[k],
        }
      );
      await vi.advanceTimersByTimeAsync(10_050);
      const resendRes = await resendTimeoutPromise;
      expect(resendRes.delivered).toBe(false);
      expect(resendRes.provider).toBe("resend");
      expect(resendRes.error).not.toContain("re_super_secret_key_77");
      expect(hangingFetch.mock.calls.length - callsBeforeResend).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      // 3. Custom coding sync endpoint sends explicit mode=manual for refreshes & mode=read for cached reads with auth headers
      const recordedCalls: Array<{ url: string; headers: HeadersInit | undefined }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        recordedCalls.push({ url: u, headers: init?.headers });
        if (u.includes("mode=manual") && u.includes("platform=LeetCode")) {
          return new Response(
            JSON.stringify({
              ok: true,
              cachedOnly: false,
              profiles: [
                {
                  platform: "LeetCode",
                  username: "aarav_lc",
                  profile_url: "https://leetcode.com/u/aarav_lc/",
                  sync_status: "Synced",
                  snapshot_data: { totalSolved: 210, easySolved: 100, mediumSolved: 90, hardSolved: 20 },
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            cachedOnly: true,
            profiles: [{ platform: "HackerRank", username: "aarav_hr", sync_status: "Synced", snapshot_data: { totalBadges: 3 } }],
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch;

      const edgeHeaders = async () => ({
        Authorization: "Bearer jwt-student-abc",
        apikey: "sb_publishable_test",
        Accept: "application/json",
      });

      const manualLc = await defaultFetchLeetCodeProfile("aarav_lc", "https://leetcode.com/u/aarav_lc/", {
        edgeUrlOverride: "https://edge.local/functions/v1/sync-coding-profiles",
        getAuthHeaders: edgeHeaders,
      });
      expect(manualLc.status).toBe("Synced");
      expect(manualLc.leetcode?.totalSolved).toBe(210);
      expect(recordedCalls[0].url).toContain("mode=manual");
      expect(recordedCalls[0].headers).toEqual({
        Authorization: "Bearer jwt-student-abc",
        apikey: "sb_publishable_test",
        Accept: "application/json",
      });

      const manualHr = await defaultFetchHackerRankProfile(
        "aarav_hr",
        "https://www.hackerrank.com/profile/aarav_hr",
        {
          mode: "manual",
          edgeUrlOverride: "https://edge.local/functions/v1/sync-coding-profiles",
          getAuthHeaders: edgeHeaders,
        }
      );
      expect(manualHr.status).toBe("Synced");
      expect(recordedCalls[1].url).toContain("mode=manual");

      const cachedRead = await fetchCachedCodingProfilesFromEdge({
        platform: "HackerRank",
        edgeUrlOverride: "https://edge.local/functions/v1/sync-coding-profiles",
        getAuthHeaders: edgeHeaders,
      });
      expect(cachedRead?.cachedOnly).toBe(true);
      expect(cachedRead?.profiles).toHaveLength(1);
      expect(recordedCalls[2].url).toContain("mode=read");
      expect(recordedCalls[2].url).toContain("platform=HackerRank");
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it("observes and safely logs release_support_email_retry_claim failures without leaking claim tokens or masking handler responses", async () => {
    const mock = createMockSupabase({
      profiles: [
        {
          id: "stu-rel",
          role: "student",
          identifier: "22CSE101",
          name: "Release Tester",
          email: "rel@thgroups.edu",
          account_status: "Active",
        },
      ],
      support_requests: [
        {
          id: "req-rel-1",
          request_code: "SUP-2026-3001",
          user_id: "stu-rel",
          student_name: "Release Tester",
          roll_number: "22CSE101",
          email: "rel@thgroups.edu",
          category: "Technical Issue",
          subject: "Release check",
          message: "Verifying claim release logging behavior.",
          status: "Submitted",
          email_delivery_status: "FAILED",
          retry_claimed_at: null,
          retry_claim_token: null,
          last_retry_started_at: null,
        },
      ],
    });

    const sendEmail = vi.fn(async () => ({
      delivered: true,
      provider: "gmail_api" as const,
      messageId: "msg-rel",
    }));
    const errLogSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const origRpc = mock.rpc.bind(mock);

    try {
      // 1. Release returns { data: true, error: null } -> no error logged
      let clockMs = Date.UTC(2026, 11, 8, 14, 0, 0);
      const okRes = await handleSendSupportEmail(
        makePost({ action: "RETRY_DELIVERY", requestId: "req-rel-1" }, { bearerToken: "jwt-stu-rel" }),
        {
          adminClient: mock,
          supportInbox: "support@thgroups.edu",
          appUrl: "https://sgi.thgroups.edu",
          sendEmail,
          nowMs: clockMs,
        }
      );
      expect(okRes.status).toBe(200);
      expect(errLogSpy).not.toHaveBeenCalled();

      // Reset ticket back to FAILED + advance cooldown for controlled release-failure cases
      const resetTicket = (offsetMs: number) => {
        clockMs += offsetMs;
        mock.db.support_requests[0] = {
          ...mock.db.support_requests[0],
          email_delivery_status: "FAILED",
          retry_claimed_at: null,
          retry_claim_token: null,
          last_retry_started_at: null,
        };
        mock.db.email_delivery_logs = [];
      };

      // 2. Release returns { data: false, error: null } -> logged safely, 200 response preserved
      resetTicket(60_000);
      mock.rpc = async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "release_support_email_retry_claim") {
          return { data: false, error: null };
        }
        return origRpc(fn, params);
      };
      const falseRes = await handleSendSupportEmail(
        makePost({ action: "RETRY_DELIVERY", requestId: "req-rel-1" }, { bearerToken: "jwt-stu-rel" }),
        {
          adminClient: mock,
          supportInbox: "support@thgroups.edu",
          appUrl: "https://sgi.thgroups.edu",
          sendEmail,
          nowMs: clockMs,
        }
      );
      expect(falseRes.status).toBe(200);
      expect(errLogSpy).toHaveBeenCalledTimes(1);
      const falseLog = JSON.parse(String(errLogSpy.mock.calls[0][0]));
      expect(falseLog.event).toBe("support_email_retry_claim_release_failed");
      expect(falseLog.requestId).toBe("req-rel-1");
      expect(falseLog.releaseSucceeded).toBe(false);
      expect(falseLog.error).toMatch(/not matched|false/i);

      // 3. Release returns { data: null, error: ... } with claim token + secret in message -> redacted
      errLogSpy.mockClear();
      resetTicket(60_000);
      let capturedToken = "";
      mock.rpc = async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "claim_support_email_retry") {
          const claimed = await origRpc(fn, params);
          capturedToken = String(claimed?.data?.claim_token || "");
          return claimed;
        }
        if (fn === "release_support_email_retry_claim") {
          return {
            data: null,
            error: {
              message: `RPC error for ${capturedToken} Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload.sig sb_secret_leak123 re_secret_key_999`,
            },
          };
        }
        return origRpc(fn, params);
      };
      const rpcErrRes = await handleSendSupportEmail(
        makePost({ action: "RETRY_DELIVERY", requestId: "req-rel-1" }, { bearerToken: "jwt-stu-rel" }),
        {
          adminClient: mock,
          supportInbox: "support@thgroups.edu",
          appUrl: "https://sgi.thgroups.edu",
          sendEmail,
          nowMs: clockMs,
        }
      );
      expect(rpcErrRes.status).toBe(200);
      expect(errLogSpy).toHaveBeenCalledTimes(1);
      const rpcErrLogRaw = String(errLogSpy.mock.calls[0][0]);
      expect(capturedToken).toBeTruthy();
      expect(rpcErrLogRaw).not.toContain(capturedToken);
      expect(rpcErrLogRaw).not.toContain("secretpayload");
      expect(rpcErrLogRaw).not.toContain("sb_secret_leak123");
      expect(rpcErrLogRaw).not.toContain("re_secret_key_999");
      const rpcErrLog = JSON.parse(rpcErrLogRaw);
      expect(rpcErrLog.releaseSucceeded).toBe(false);
      expect(rpcErrLog.requestId).toBe("req-rel-1");

      // 4. Release RPC throws exception -> caught, logged redacted, handler response preserved
      errLogSpy.mockClear();
      resetTicket(60_000);
      mock.rpc = async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "claim_support_email_retry") {
          const claimed = await origRpc(fn, params);
          capturedToken = String(claimed?.data?.claim_token || "");
          return claimed;
        }
        if (fn === "release_support_email_retry_claim") {
          throw new Error(`Socket dropped token=${capturedToken} refresh_token=rtok_secret_val`);
        }
        return origRpc(fn, params);
      };
      const throwRes = await handleSendSupportEmail(
        makePost({ action: "RETRY_DELIVERY", requestId: "req-rel-1" }, { bearerToken: "jwt-stu-rel" }),
        {
          adminClient: mock,
          supportInbox: "support@thgroups.edu",
          appUrl: "https://sgi.thgroups.edu",
          sendEmail,
          nowMs: clockMs,
        }
      );
      expect(throwRes.status).toBe(200);
      expect(errLogSpy).toHaveBeenCalledTimes(1);
      const throwLogRaw = String(errLogSpy.mock.calls[0][0]);
      expect(throwLogRaw).not.toContain(capturedToken);
      expect(throwLogRaw).not.toContain("rtok_secret_val");
      expect(JSON.parse(throwLogRaw).releaseSucceeded).toBe(false);
    } finally {
      mock.rpc = origRpc;
      errLogSpy.mockRestore();
    }
  });

  it("prevents duplicate support emails on DELIVERED tickets and retries only missing/FAILED templates on partial delivery", async () => {
    let clockMs = Date.UTC(2026, 11, 8, 15, 0, 0);
    const oldCreatedAt = new Date(clockMs - 120_000).toISOString();

    const makeSupportClient = (
      ticketStatus: "FAILED" | "DELIVERED",
      logs: Array<{ template_key: string; status: string }>
    ) =>
      createMockSupabase(
        {
          profiles: [
            {
              id: "stu-part",
              role: "student",
              identifier: "22CSE102",
              name: "Partial Tester",
              email: "part@thgroups.edu",
              account_status: "Active",
            },
          ],
          support_requests: [
            {
              id: "req-part",
              request_code: "SUP-2026-4001",
              user_id: "stu-part",
              student_name: "Partial Tester",
              roll_number: "22CSE102",
              email: "part@thgroups.edu",
              category: "Academics",
              subject: "Partial retry test",
              message: "Testing per-template retry deduplication.",
              status: "Submitted",
              email_delivery_status: ticketStatus,
              retry_claimed_at: null,
              retry_claim_token: null,
              last_retry_started_at: null,
            },
          ],
          email_delivery_logs: logs.map((l, idx) => ({
            id: `log-seed-${idx}`,
            support_request_id: "req-part",
            template_key: l.template_key,
            recipient_email:
              l.template_key === "support_admin_notification"
                ? "support@thgroups.edu"
                : "part@thgroups.edu",
            provider: "gmail_api",
            status: l.status,
            created_at: oldCreatedAt,
          })),
        },
        () => clockMs
      );

    // 1. Fully delivered ticket returns 409 ALREADY_DELIVERED and sends zero emails
    const mockDelivered = makeSupportClient("DELIVERED", [
      { template_key: "support_admin_notification", status: "SENT" },
      { template_key: "support_acknowledgement", status: "SENT" },
    ]);
    const sendDelivered = vi.fn(async () => ({ delivered: true, provider: "gmail_api" as const }));
    const deliveredRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockDelivered,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendDelivered,
        nowMs: clockMs,
      }
    );
    expect(deliveredRes.status).toBe(409);
    expect((await deliveredRes.json()).code).toBe("ALREADY_DELIVERED");
    expect(sendDelivered).not.toHaveBeenCalled();

    // 2. Admin notification SENT, acknowledgement missing -> only acknowledgement sent & becomes DELIVERED
    const mockAdminOnly = makeSupportClient("FAILED", [
      { template_key: "support_admin_notification", status: "SENT" },
    ]);
    const sendAdminOnly = vi.fn(async () => ({
      delivered: true,
      provider: "gmail_api" as const,
      messageId: "ack-only",
    }));
    const adminOnlyRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockAdminOnly,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendAdminOnly,
        nowMs: clockMs,
      }
    );
    expect(adminOnlyRes.status).toBe(200);
    expect(sendAdminOnly).toHaveBeenCalledTimes(1);
    expect(sendAdminOnly).toHaveBeenCalledWith(
      expect.objectContaining({ to: "part@thgroups.edu" })
    );
    expect(
      mockAdminOnly.db.email_delivery_logs.filter(
        (l: any) => l.template_key === "support_admin_notification" && l.status === "SENT"
      )
    ).toHaveLength(1);
    expect(mockAdminOnly.db.support_requests[0].email_delivery_status).toBe("DELIVERED");

    // 3. Acknowledgement SENT, admin notification missing -> only admin sent & becomes DELIVERED
    const mockAckOnly = makeSupportClient("FAILED", [
      { template_key: "support_acknowledgement", status: "SENT" },
    ]);
    const sendAckOnly = vi.fn(async () => ({
      delivered: true,
      provider: "gmail_api" as const,
      messageId: "adm-only",
    }));
    const ackOnlyRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockAckOnly,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendAckOnly,
        nowMs: clockMs,
      }
    );
    expect(ackOnlyRes.status).toBe(200);
    expect(sendAckOnly).toHaveBeenCalledTimes(1);
    expect(sendAckOnly).toHaveBeenCalledWith(
      expect.objectContaining({ to: "support@thgroups.edu" })
    );
    expect(
      mockAckOnly.db.email_delivery_logs.filter(
        (l: any) => l.template_key === "support_acknowledgement" && l.status === "SENT"
      )
    ).toHaveLength(1);
    expect(mockAckOnly.db.support_requests[0].email_delivery_status).toBe("DELIVERED");

    // 4. Both templates SENT even if status lagged at FAILED -> sends neither, reconciles DELIVERED
    const mockBothSent = makeSupportClient("FAILED", [
      { template_key: "support_admin_notification", status: "SENT" },
      { template_key: "support_acknowledgement", status: "SENT" },
    ]);
    const sendBothSent = vi.fn(async () => ({ delivered: true, provider: "gmail_api" as const }));
    const bothSentRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockBothSent,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendBothSent,
        nowMs: clockMs,
      }
    );
    expect(bothSentRes.status).toBe(200);
    expect((await bothSentRes.json()).emailDelivered).toBe(true);
    expect(sendBothSent).not.toHaveBeenCalled();
    expect(mockBothSent.db.email_delivery_logs).toHaveLength(2);
    expect(mockBothSent.db.support_requests[0].email_delivery_status).toBe("DELIVERED");

    // 5. One template SENT, other FAILED -> retries only FAILED; failed retry keeps ticket FAILED
    const mockMixed = makeSupportClient("FAILED", [
      { template_key: "support_admin_notification", status: "SENT" },
      { template_key: "support_acknowledgement", status: "FAILED" },
    ]);
    const sendMixedFail = vi.fn(async () => ({
      delivered: false,
      provider: "gmail_api" as const,
      error: "Mailbox unavailable",
    }));
    const mixedFailRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockMixed,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendMixedFail,
        nowMs: clockMs,
      }
    );
    expect(mixedFailRes.status).toBe(200);
    expect((await mixedFailRes.json()).emailDelivered).toBe(false);
    expect(sendMixedFail).toHaveBeenCalledTimes(1);
    expect(sendMixedFail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "part@thgroups.edu" })
    );
    expect(mockMixed.db.support_requests[0].email_delivery_status).toBe("FAILED");

    // 6. Both FAILED -> both retried cleanly
    const mockBothFailed = makeSupportClient("FAILED", [
      { template_key: "support_admin_notification", status: "FAILED" },
      { template_key: "support_acknowledgement", status: "FAILED" },
    ]);
    const sendBothOk = vi.fn(async () => ({
      delivered: true,
      provider: "gmail_api" as const,
      messageId: "ok-both",
    }));
    const bothFailedRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockBothFailed,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendBothOk,
        nowMs: clockMs,
      }
    );
    expect(bothFailedRes.status).toBe(200);
    expect(sendBothOk).toHaveBeenCalledTimes(2);
    expect(mockBothFailed.db.support_requests[0].email_delivery_status).toBe("DELIVERED");

    // 7. Missing delivery-log rows on FAILED ticket -> both templates sent, concurrent second call rejected
    const mockNoLogs = makeSupportClient("FAILED", []);
    let releaseAck!: () => void;
    let ackBlocked = false;
    const sendConcurrent = vi.fn(async (p: { to: string }) => {
      if (p.to === "part@thgroups.edu" && !ackBlocked) {
        ackBlocked = true;
        await new Promise<void>((resolve) => {
          releaseAck = resolve;
        });
      }
      return { delivered: true, provider: "gmail_api" as const };
    });

    const p1 = handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockNoLogs,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendConcurrent,
        nowMs: clockMs,
      }
    );
    await vi.waitFor(() => expect(ackBlocked).toBe(true));

    const p2 = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "req-part" }, { bearerToken: "jwt-stu-part" }),
      {
        adminClient: mockNoLogs,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: sendConcurrent,
        nowMs: clockMs,
      }
    );
    expect(p2.status).toBe(429);
    expect((await p2.json()).code).toBe("RETRY_IN_PROGRESS");

    releaseAck();
    const res1 = await p1;
    expect(res1.status).toBe(200);
    expect(sendConcurrent).toHaveBeenCalledTimes(2);
    expect(mockNoLogs.db.support_requests[0].email_delivery_status).toBe("DELIVERED");
  });

  it("Stage 5.1I CRIT-4: protects academic documents, other students' folders, traversal & concurrent runs in OD retention cleanup", async () => {
    const mock = createMockSupabase({
      od_requests: [
        {
          id: "od-valid",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/od/medical-note.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
        {
          id: "od-other-stu",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-2/od/other-student-proof.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
        {
          id: "od-academics",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/academics/sem-5/22CSE048/result-copy/official.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
        {
          id: "od-traversal",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/od/../academics/result.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
        {
          id: "od-registered-doc",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/od/cross-registered.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
      ],
      student_semester_documents: [
        {
          id: "doc-protected-1",
          storage_path: "stu-1/od/cross-registered.pdf",
        },
      ],
    });

    const res = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.purgedCount).toBe(1);
    expect(body.skippedCount).toBe(4);
    expect(mock.removedStoragePaths).toEqual(["sgi-attachments/stu-1/od/medical-note.pdf"]);
    expect(mock.db.od_requests.find((r: any) => r.id === "od-academics")?.proof_url).toContain("/academics/");
    expect(mock.db.od_requests.find((r: any) => r.id === "od-other-stu")?.proof_url).toBe("stu-2/od/other-student-proof.pdf");
    expect(mock.db.od_requests.find((r: any) => r.id === "od-registered-doc")?.proof_url).toBe("stu-1/od/cross-registered.pdf");

    // Audit logging failure after purge MUST surface as FAILED / 500 instead of silently succeeding
    const auditFailMock = createMockSupabase({
      od_requests: [
        {
          id: "od-audit-fail",
          student_id: "stu-1",
          roll_no: "22CSE048",
          status: "APPROVED",
          proof_url: "stu-1/od/note.pdf",
          reviewed_at: "2026-11-15T00:00:00Z",
        },
      ],
    });
    auditFailMock.setInjectedError("audit_logs:insert", "audit write failed");
    const auditFailRes = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: auditFailMock, cronSecret: CRON_SECRET, now: new Date("2026-12-05T12:00:00Z") }
    );
    expect(auditFailRes.status).toBe(500);
    expect((await auditFailRes.json()).errorCount).toBe(1);
  });

  it("Stage 5.1I CRIT-5: strips internal retry tokens/timestamps from all send-support-email responses and rejects traversal attachments", async () => {
    const mock = createMockSupabase({
      support_requests: [
        {
          id: "sup-existing",
          request_code: "SUP-2026-9901",
          user_id: "stu-1",
          student_name: "Aarav Karthik",
          roll_number: "22CSE048",
          email: "22cse048@kongu.edu",
          category: "Academics",
          subject: "Need verification",
          message: "Details here please.",
          status: "Submitted",
          email_delivery_status: "FAILED",
          retry_claim_token: "secret-internal-token-do-not-leak",
          retry_claimed_at: null,
          last_retry_started_at: null,
          email_error: "internal smtp debug detail",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
      ],
      email_delivery_logs: [
        { support_request_id: "sup-existing", template_key: "support_admin_notification", status: "FAILED", created_at: "2026-12-01T00:00:00Z" },
        { support_request_id: "sup-existing", template_key: "support_acknowledgement", status: "FAILED", created_at: "2026-12-01T00:00:00Z" },
      ],
    });

    // 1. Traversal attachment rejected cleanly
    const travRes = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Academics",
          subject: "Bad attachment",
          message: "Trying traversal path.",
          attachmentPath: "stu-1/../../academics/secret.pdf",
          attachmentName: "secret.pdf",
        },
        { bearerToken: "jwt-stu-1" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: async () => ({ delivered: true, provider: "gmail_api" as const, messageId: "ok" }),
      }
    );
    expect(travRes.status).toBe(400);

    // 2. Retry response contains sanitized request ONLY — zero internal retry fields
    const retryRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "sup-existing" }, { bearerToken: "jwt-stu-1" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: async () => ({ delivered: true, provider: "gmail_api", messageId: "ok" }),
        nowMs: Date.parse("2026-12-05T00:00:00Z"),
      }
    );
    expect(retryRes.status).toBe(200);
    const retryJson = await retryRes.json();
    expect(retryJson.request.retry_claim_token).toBeUndefined();
    expect(retryJson.request.retry_claimed_at).toBeUndefined();
    expect(retryJson.request.last_retry_started_at).toBeUndefined();
    expect(retryJson.request.email_error).toBeUndefined();
    expect(retryJson.request.email).toBe("22cse048@kongu.edu");

    // 3. ALREADY_DELIVERED path also strips internal columns
    const alreadyRes = await handleSendSupportEmail(
      makePost({ action: "RETRY_DELIVERY", requestId: "sup-existing" }, { bearerToken: "jwt-stu-1" }),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail: async () => ({ delivered: true, provider: "gmail_api" as const, messageId: "ok" }),
      }
    );
    expect(alreadyRes.status).toBe(409);
    const alreadyJson = await alreadyRes.json();
    expect(alreadyJson.code).toBe("ALREADY_DELIVERED");
    expect(alreadyJson.request.retry_claim_token).toBeUndefined();
  });

  it("Stage 5.1I CRIT-6: enforces allowlisted CORS and rejects disallowed origins across all 5 interactive Edge Functions", async () => {
    const allowedOrigins = "https://sgi.kec.edu.in";
    const mock = createMockSupabase();

    const makeInteractive = (
      method: string,
      origin: string,
      opts?: { body?: unknown; token?: string }
    ) =>
      new Request("https://edge.local/fn", {
        method,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
        body: method === "POST" ? JSON.stringify(opts?.body ?? {}) : undefined,
      });

    const invokers = [
      (req: Request) =>
        handleAdminInstitutionOps(req, { adminClient: mock, allowedOrigins }),
      (req: Request) =>
        handleAdminManageUsers(req, mock, { allowedOrigins }),
      (req: Request) =>
        handleSyncCodingProfiles(req, { adminClient: mock, allowedOrigins }),
      (req: Request) =>
        handlePushSubscriptions(req, { adminClient: mock, allowedOrigins }),
      (req: Request) =>
        handleSendSupportEmail(req, {
          adminClient: mock,
          supportInbox: "support@thgroups.edu",
          appUrl: "https://sgi.thgroups.edu",
          sendEmail: async () => ({ delivered: true, provider: "gmail_api" as const, messageId: "ok" }),
          allowedOrigins,
        }),
    ];

    for (const invoke of invokers) {
      // Disallowed Origin rejected (403) without wildcard *
      const blocked = await invoke(makeInteractive("POST", "https://evil.example", { token: "jwt-admin-active" }));
      expect(blocked.status).toBe(403);
      expect(blocked.headers.get("Access-Control-Allow-Origin")).toBeNull();

      // Allowed Origin on OPTIONS -> 200 preflight echoing exact allowed origin
      const preflight = await invoke(makeInteractive("OPTIONS", "https://sgi.kec.edu.in"));
      expect(preflight.status).toBe(200);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");

      // Allowed Origin on unauthenticated error response -> still echoes exact allowed origin (never *)
      const unauthErr = await invoke(makeInteractive("POST", "https://sgi.kec.edu.in", {}));
      expect(unauthErr.status).toBe(401);
      expect(unauthErr.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");
    }

    // Allowed Origin on GET (push-subscriptions & sync-coding-profiles)
    const pushGet = await handlePushSubscriptions(
      makeInteractive("GET", "https://sgi.kec.edu.in", { token: "jwt-stu-1" }),
      { adminClient: mock, allowedOrigins }
    );
    expect(pushGet.status).toBe(200);
    expect(pushGet.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");
  });

  it("Stage 5.1I HIGH-3: scheduled-attendance-monitor skips overlapping runs when lease is locked and releases lease cleanly", async () => {
    const mock = createMockSupabase({
      semesters: [{ semester_no: 5, academic_year_label: "2026 – 2027", batch_no: "11TCS20", status: "OPEN" }],
      cron_job_leases: ["ATTENDANCE_MONITOR"],
    });
    const skipped = await handleScheduledAttendanceMonitor(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(skipped.status).toBe(200);
    const skippedJson = await skipped.json();
    expect(skippedJson.status).toBe("SKIPPED");
    expect(skippedJson.reason).toBe("LOCKED_BY_ACTIVE_RUN");

    // Once released, normal run acquires and releases lease cleanly
    mock.db.cron_job_leases = [];
    const okRes = await handleScheduledAttendanceMonitor(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(okRes.status).toBe(200);
    expect(mock.db.cron_job_leases).toEqual([]);
  });

  it("Stage 5.1K: scheduled-attendance-monitor paginates >1000 attendance_records and enforces fenced cron lease tokens", async () => {
    // Place 1000 PRESENT records for CS22501 first, and 50 ABSENT records for CS22502 AFTER the 1,000-row boundary
    const manyRecords = Array.from({ length: 1050 }, (_, idx) => {
      const dateStr = new Date(Date.UTC(2024, 0, 1 + idx)).toISOString().slice(0, 10);
      const isPostThousand = idx >= 1000;
      return {
        id: `att-${String(idx + 1).padStart(4, "0")}`,
        student_id: "stu-1",
        mark_status: isPostThousand ? "ABSENT" : "PRESENT",
        attendance_sessions: {
          status: "SUBMITTED",
          semester_no: 5,
          batch_no: "11TCS20",
          session_date: dateStr,
          half_day_slot: "AM_H1",
          period_no: 1,
          subject_code: isPostThousand ? "CS22502" : "CS22501",
        },
      };
    });

    const mock = createMockSupabase({
      semesters: [{ semester_no: 5, academic_year_label: "2026–2027", batch_no: "11TCS20", status: "OPEN" }],
      subjects: [
        { department: "CSE", batch_no: "11TCS20", semester_no: 5, subject_code: "CS22501", subject_name: "OS" },
        { department: "CSE", batch_no: "11TCS20", semester_no: 5, subject_code: "CS22502", subject_name: "DBMS" },
      ],
      attendance_records: manyRecords,
    });

    const res = await handleScheduledAttendanceMonitor(
      makePost({ mode: "DAILY_AND_MONTHLY_CHECK" }, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-09T09:00:00.000Z") }
    );
    expect(res.status).toBe(200);
    // Records 1000..1049 (CS22502) were paginated past the 1,000-row boundary and triggered SUBJECT_60:CS22502
    const cs22502Alert = mock.db.attendance_threshold_alerts.find(
      (a: any) => a.metric_scope === "SUBJECT_60:CS22502"
    );
    expect(cs22502Alert).toBeDefined();
    expect(cs22502Alert.conducted_count).toBe(50);
    expect(cs22502Alert.attended_count).toBe(0);
    expect(cs22502Alert.last_pct).toBe(0);

    // Fenced lease: Run 2 claims lease, stale Run 1 token cannot release Run 2's active lease
    const claim2 = await mock.rpc("claim_cron_job_lease", { p_job_key: "ATTENDANCE_MONITOR", p_ttl_seconds: 600 });
    expect(claim2.data.claimed).toBe(true);
    const staleRelease = await mock.rpc("release_cron_job_lease", {
      p_job_key: "ATTENDANCE_MONITOR",
      p_lease_token: "stale-run-1-token",
    });
    expect(staleRelease.data).toBe(false);
    expect(mock.db.cron_job_leases).toContain("ATTENDANCE_MONITOR");

    const validRelease = await mock.rpc("release_cron_job_lease", {
      p_job_key: "ATTENDANCE_MONITOR",
      p_lease_token: claim2.data.lease_token,
    });
    expect(validRelease.data).toBe(true);
    expect(mock.db.cron_job_leases).not.toContain("ATTENDANCE_MONITOR");
  });

  it("Stage 5.1K: od-proof-retention-cleanup handles idempotent 404 removal and releases claim on DB update failure", async () => {
    const mock404 = createMockSupabase({
      od_requests: [
        {
          id: "od-404",
          student_id: "stu-1",
          status: "APPROVED",
          proof_url: "stu-1/od/missing-proof.pdf",
          reviewed_at: "2026-12-01T00:00:00.000Z",
          retention_claimed_at: null,
        },
      ],
    });
    mock404.setStorageRemoveError("Object not found (404)");
    const res404 = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock404, cronSecret: CRON_SECRET, now: new Date("2026-12-09T09:00:00.000Z") }
    );
    expect(res404.status).toBe(200);
    const json404 = await res404.json();
    expect(json404.purgedIds).toEqual(["od-404"]);
    expect(mock404.db.od_requests[0].proof_url).toBeNull();
    expect(mock404.db.od_requests[0].retention_claimed_at).toBeNull();

    // If DB update fails after Storage deletion, release_od_proof_cleanup_claim clears retention_claimed_at so retry is not stuck
    const mockDbFail = createMockSupabase({
      od_requests: [
        {
          id: "od-dbfail",
          student_id: "stu-1",
          status: "APPROVED",
          proof_url: "stu-1/od/valid-proof.pdf",
          reviewed_at: "2026-12-01T00:00:00.000Z",
          retention_claimed_at: null,
        },
      ],
    });
    mockDbFail.setInjectedError("od_requests:update", "Transient DB error");
    const resDbFail = await handleOdProofRetentionCleanup(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mockDbFail, cronSecret: CRON_SECRET, now: new Date("2026-12-09T09:00:00.000Z") }
    );
    expect(resDbFail.status).toBe(500);
    expect(mockDbFail.db.od_requests[0].retention_claimed_at).toBeNull();
  });

  it("Stage 5.1K: send-support-email enforces atomic 30s SUBMIT cooldown and omits internal claim fields", async () => {
    const nowMs = Date.parse("2026-12-09T10:00:00.000Z");
    const mock = createMockSupabase({}, () => nowMs);
    const sendEmail = vi.fn(async () => ({
      delivered: true,
      provider: "resend" as const,
      messageId: "re_ok_1",
    }));

    const first = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Academics",
          subject: "SGI query",
          message: "Need help verifying CAT1 marks.",
        },
        { bearerToken: "jwt-stu-1" }
      ),
      { adminClient: mock, supportInbox: "support@thgroups.edu", appUrl: "https://sgi.thgroups.edu", sendEmail, nowMs }
    );
    expect(first.status).toBe(200);
    const firstJson = await first.json();
    expect(firstJson.request.retry_claim_token).toBeUndefined();
    expect(firstJson.request.last_retry_started_at).toBeUndefined();

    // Concurrent/immediate second SUBMIT within 30s hits atomic DB cooldown -> 429
    const second = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Academics",
          subject: "Duplicate SGI query",
          message: "Need help verifying CAT1 marks again.",
        },
        { bearerToken: "jwt-stu-1" }
      ),
      { adminClient: mock, supportInbox: "support@thgroups.edu", appUrl: "https://sgi.thgroups.edu", sendEmail, nowMs: nowMs + 5000 }
    );
    expect(second.status).toBe(429);
    const secondJson = await second.json();
    expect(secondJson.code).toBe("SUBMIT_COOLDOWN_ACTIVE");
    expect(mock.db.support_requests).toHaveLength(1);
    // First SUBMIT sent 2 emails (support inbox + student confirmation); cooled-down 2nd sent 0
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("Stage 5.1K: admin-institution-ops deterministically paginates >1000 active profiles and ignores blank audience elements", async () => {
    // Seed 1,050 active students across CSE with shuffled storage order to verify deterministic order("id")
    const manyStudents = Array.from({ length: 1050 }, (_, idx) => {
      const n = 1050 - idx;
      return {
        id: `stu-page-${String(n).padStart(4, "0")}`,
        role: "student",
        identifier: `22CSE${String(n).padStart(4, "0")}`,
        roll_no: `22CSE${String(n).padStart(4, "0")}`,
        name: `Student ${n}`,
        email: `s${n}@kongu.edu`,
        department: "CSE",
        batch_no: "11TCS20",
        year_label: "III Year",
        section: "A",
        account_status: "Active",
      };
    });

    const mock = createMockSupabase({
      profiles: [
        {
          id: "admin-active",
          role: "admin",
          identifier: "ADMIN-001",
          name: "Active Admin",
          email: "admin@thgroups.edu",
          department: "Administration",
          account_status: "Active",
        },
        ...manyStudents,
      ],
      announcements: [
        {
          id: "ann-paged",
          title: "Institutional Notice",
          body_sanitized: "<p>Hello</p>",
          category_type: "General",
          status: "PUBLISHED",
          target_role: "Students",
          target_departments: ["", "CSE"],
          target_batches: ["", "11TCS20"],
          target_years: ["III Year"],
          target_sections: ["A"],
          recipient_rolls: [""],
        },
      ],
    });

    const res = await handleAdminInstitutionOps(
      makePost({ operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS", announcementId: "ann-paged" }, { bearerToken: "jwt-admin-active" }),
      { adminClient: mock }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.recipientsMatched).toBe(1050);
    expect(json.recipientsNotified).toBe(1050);
  });

  it("Stage 5.1K: scheduled-leap-deadline-close returns 500 and telemetryRecorded: false when telemetry insert fails", async () => {
    const mock = createMockSupabase({
      leap_registration_windows: [
        {
          id: "win-expired-1",
          title: "Spring Cycle",
          status: "OPEN",
          closing_at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    mock.setInjectedError("scheduled_job_runs:insert", "Telemetry write failed");

    const res = await handleScheduledLeapDeadlineClose(
      makePost({}, { cronSecret: CRON_SECRET }),
      { adminClient: mock, cronSecret: CRON_SECRET, now: new Date("2026-12-09T09:00:00.000Z") }
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.telemetryRecorded).toBe(false);
    expect(json.status).toBe("PARTIAL");
    expect(json.closedCount).toBe(1);
  });

  it("Admin CREATE_USER provisions Active confirmed unbanned Mentors with mentor_code, preserves Auth receiver on status/rollback, and rejects whitespace identifiers", async () => {
    const mock = createMockSupabase();
    class ReceiverStrictMentorAuthAdmin {
      public readonly createdPayloads: Array<Record<string, unknown>> = [];
      public readonly updatedPayloads: Array<{ id: string; attrs: Record<string, unknown> }> = [];
      private readonly fetch = async (
        op: "create" | "update" | "delete",
        payload: Record<string, unknown>
      ) => {
        if (op === "create") {
          this.createdPayloads.push(payload);
          return { data: { user: { id: "mtr-uuid-created" } }, error: null };
        }
        if (op === "update") {
          this.updatedPayloads.push({
            id: String(payload.id),
            attrs: payload.attrs as Record<string, unknown>,
          });
          return { data: { user: { id: String(payload.id) } }, error: null };
        }
        return { error: null };
      };
      async createUser(attrs: Record<string, unknown>) {
        return await this.fetch("create", attrs);
      }
      async updateUserById(id: string, attrs: Record<string, unknown>) {
        return await this.fetch("update", { id, attrs });
      }
      async deleteUser(id: string) {
        return await this.fetch("delete", { id });
      }
    }

    const strictAdmin = new ReceiverStrictMentorAuthAdmin();
    (mock.auth as any).admin = strictAdmin;

    // Identifier with spaces / % is rejected before creating an un-loginable Auth user
    const badIdRes = await handleAdminManageUsers(
      makePost(
        {
          action: "CREATE_USER",
          payload: {
            role: "mentor",
            identifier: "MTG 000",
            name: "Dr. Karthik",
            email: "karthik@kongu.edu",
            password: "MentorPassword!1",
            department: "CSE",
          },
        },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(badIdRes.status).toBe(400);
    expect(strictAdmin.createdPayloads).toHaveLength(0);

    // Valid Mentor provisioning creates confirmed, explicitly unbanned Auth user and Active profile with mentor_code
    const createRes = await handleAdminManageUsers(
      makePost(
        {
          action: "CREATE_USER",
          payload: {
            role: "mentor",
            identifier: "MTG000",
            name: "Dr. Karthik",
            email: "karthik@kongu.edu",
            password: "MentorPassword!1",
            department: "CSE",
            reg_no: "IGNORED_FOR_MENTOR",
            assigned_mentor_code: "MTR-CSE-014",
          },
        },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(createRes.status).toBe(200);
    const createdJson = await createRes.json();
    expect(createdJson.user).toEqual(
      expect.objectContaining({
        id: "mtr-uuid-created",
        role: "mentor",
        identifier: "MTG000",
        mentor_code: "MTG000",
        roll_no: null,
        reg_no: null,
        assigned_mentor_id: null,
        assigned_mentor_code: null,
        account_status: "Active",
      })
    );
    expect(strictAdmin.createdPayloads).toEqual([
      expect.objectContaining({
        email: "karthik@kongu.edu",
        email_confirm: true,
        ban_duration: "none",
        user_metadata: { name: "Dr. Karthik", role: "mentor", identifier: "MTG000" },
      }),
    ]);

    // Deactivate then Reactivate Mentor via SET_STATUS preserves GoTrue receiver (`this.fetch`)
    const deactivateRes = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "mtr-uuid-created", account_status: "Suspended" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(deactivateRes.status).toBe(200);
    const reactivateRes = await handleAdminManageUsers(
      makePost(
        { action: "SET_STATUS", payload: { targetId: "mtr-uuid-created", account_status: "Active" } },
        { bearerToken: "jwt-admin-active" }
      ),
      mock
    );
    expect(reactivateRes.status).toBe(200);
    expect(strictAdmin.updatedPayloads).toEqual([
      { id: "mtr-uuid-created", attrs: { ban_duration: "876000h" } },
      { id: "mtr-uuid-created", attrs: { ban_duration: "none", email_confirm: true } },
    ]);

    // admin-manage-users/index.ts keeps stateless service-role auth options
    const indexSrc = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/functions/admin-manage-users/index.ts"),
      "utf8"
    );
    expect(indexSrc).toContain("autoRefreshToken: false");
    expect(indexSrc).toContain("persistSession: false");
  });

  it("allows Active Mentors to SUBMIT and RETRY_DELIVERY on support requests while still rejecting Admins and foreign attachments", async () => {
    const nowMs = Date.parse("2026-12-10T09:00:00.000Z");
    const mock = createMockSupabase({}, () => nowMs);
    const sendEmail = vi.fn(async (_mail: { to: string; subject: string; html: string; text?: string }) => ({
      delivered: true,
      provider: "resend" as const,
      messageId: "re_mentor_1",
    }));

    // 1. Active Mentor submits a support request with mentor-scoped attachment
    const submitRes = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "LEAP",
          subject: "Batch LEAP enrollment discrepancy",
          message: "Please verify LEAP session sync for batch 11TCS20.",
          attachmentPath: "mentor-1/leap-evidence.pdf",
          attachmentName: "leap-evidence.pdf",
        },
        { bearerToken: "jwt-mentor-1" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail,
        nowMs,
      }
    );
    expect(submitRes.status).toBe(200);
    const submitJson = await submitRes.json();
    expect(submitJson.emailDelivered).toBe(true);
    expect(submitJson.request).toEqual(
      expect.objectContaining({
        user_id: "mentor-1",
        student_name: "Dr. Meenakshi",
        roll_number: "MTR-CSE-014",
        email: "meenakshi@kongu.edu",
        category: "LEAP",
        email_delivery_status: "DELIVERED",
      })
    );
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail.mock.calls[0]?.[0]?.html).toContain(
      "<strong>Requester:</strong> Dr. Meenakshi (MTR-CSE-014)"
    );

    // 2. Mentor cannot attach another user's folder path
    const foreignAttRes = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Technical Issue",
          subject: "Foreign attachment probe",
          message: "Trying another user folder path here.",
          attachmentPath: "stu-1/secret.pdf",
          attachmentName: "secret.pdf",
        },
        { bearerToken: "jwt-mentor-1" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail,
        nowMs: nowMs + 60_000,
      }
    );
    expect(foreignAttRes.status).toBe(400);

    // 3. Mentor can RETRY_DELIVERY on their own FAILED ticket (student cannot retry mentor's ticket)
    mock.db.support_requests.push({
      id: "req-mentor-failed",
      request_code: "SUP-2026-2001",
      user_id: "mentor-1",
      student_name: "Dr. Meenakshi",
      roll_number: "MTR-CSE-014",
      email: "meenakshi@kongu.edu",
      category: "LEAP",
      subject: "Pending retry ticket",
      message: "Notification retry test for mentor ticket.",
      status: "Submitted",
      email_delivery_status: "FAILED",
      retry_claim_token: null,
      retry_claimed_at: null,
      last_retry_started_at: null,
      created_at: new Date(nowMs - 120_000).toISOString(),
      updated_at: new Date(nowMs - 120_000).toISOString(),
    });

    const studentRetryMentorRes = await handleSendSupportEmail(
      makePost(
        { action: "RETRY_DELIVERY", requestId: "req-mentor-failed" },
        { bearerToken: "jwt-stu-1" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail,
        nowMs: nowMs + 120_000,
      }
    );
    expect(studentRetryMentorRes.status).toBe(403);

    const mentorRetryRes = await handleSendSupportEmail(
      makePost(
        { action: "RETRY_DELIVERY", requestId: "req-mentor-failed" },
        { bearerToken: "jwt-mentor-1" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail,
        nowMs: nowMs + 120_000,
      }
    );
    expect(mentorRetryRes.status).toBe(200);
    const mentorRetryJson = await mentorRetryRes.json();
    expect(mentorRetryJson.emailDelivered).toBe(true);
    expect(mentorRetryJson.request.email_delivery_status).toBe("DELIVERED");

    // 4. Admin cannot use student/mentor SUBMIT endpoint -> 403
    const adminSubmitRes = await handleSendSupportEmail(
      makePost(
        {
          action: "SUBMIT",
          category: "Other",
          subject: "Admin probe",
          message: "Admins manage support rather than filing student/mentor tickets.",
        },
        { bearerToken: "jwt-admin-active" }
      ),
      {
        adminClient: mock,
        supportInbox: "support@thgroups.edu",
        appUrl: "https://sgi.thgroups.edu",
        sendEmail,
        nowMs: nowMs + 180_000,
      }
    );
    expect(adminSubmitRes.status).toBe(403);
  });

  it("encodes non-ASCII Gmail MIME headers with RFC 2047 UTF-8 Base64 folding while preserving ASCII headers, injection checks, and Base64URL body", async () => {
    const decodeRfc2047Value = (headerVal: string): string => {
      const unfolded = headerVal.replace(/\r\n[ \t]+/g, " ");
      const words = [...unfolded.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g)];
      expect(words.length).toBeGreaterThan(0);
      const byteChunks = words.map((m) => Buffer.from(m[1], "base64"));
      return Buffer.concat(byteChunks).toString("utf8");
    };

    // 1. ASCII sender name & subject remain plain ASCII without unnecessary RFC 2047 encoding
    expect(formatMimeFromHeader("SGI Support", "support.tgsgi@gmail.com")).toBe(
      '"SGI Support" <support.tgsgi@gmail.com>'
    );
    expect(encodeMimeHeaderValue("Support Ticket SUP-2026-1002", "Subject: ".length)).toBe(
      "Support Ticket SUP-2026-1002"
    );

    // 2. Default Unicode sender name ("SGI — Student Growth Index") uses unquoted RFC 2047 + plain email
    const defaultFrom = formatMimeFromHeader("SGI — Student Growth Index", "support.tgsgi@gmail.com");
    expect(defaultFrom).not.toContain('"=?UTF-8');
    expect(defaultFrom).toContain("=?UTF-8?B?");
    expect(defaultFrom).toContain("<support.tgsgi@gmail.com>");
    expect(decodeRfc2047Value(defaultFrom)).toBe("SGI — Student Growth Index");
    for (const line of `From: ${defaultFrom}`.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
    }

    // 3. Em dash, curly quotes, bullet, accented characters, and emoji encode cleanly without splitting UTF-8 code points
    const trickyText = "SGI — Café ’26 • Update 🎓 End";
    const encodedTricky = encodeMimeHeaderValue(trickyText, "Subject: ".length);
    expect(decodeRfc2047Value(encodedTricky)).toBe(trickyText);

    // 4. Long Unicode headers fold cleanly within RFC 2047 (<=75 chars/word) and RFC 5322 line length (<=76 chars)
    const longUnicodeSubject =
      "SGI — Student Growth Index Notification — Semesters I–VIII Verification Update · Café résumé 🎓🚀";
    const encodedLongSubject = encodeMimeHeaderValue(longUnicodeSubject, "Subject: ".length);
    expect(encodedLongSubject).toContain("\r\n ");
    expect(decodeRfc2047Value(encodedLongSubject)).toBe(longUnicodeSubject);
    for (const word of encodedLongSubject.split("\r\n ")) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
    }
    for (const line of `Subject: ${encodedLongSubject}`.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
    }

    // 5. CR/LF/NUL header injection attempts are neutralized before encoding
    const injectedFrom = formatMimeFromHeader(
      "SGI — Portal\r\nBcc: attacker@evil.com\0",
      "support.tgsgi@gmail.com\r\nCc: bad@evil.com"
    );
    expect(injectedFrom).not.toMatch(/[\r\n]\s*Bcc:/i);
    expect(injectedFrom).not.toMatch(/[\r\n]\s*Cc:/i);
    const injectedSubj = encodeMimeHeaderValue("Alert — Verify\r\nBcc: evil@test.com", "Subject: ".length);
    expect(injectedSubj).not.toMatch(/[\r\n]\s*Bcc:/i);
    expect(decodeRfc2047Value(injectedSubj)).toBe("Alert — Verify Bcc: evil@test.com");

    // 6. Full Gmail API end-to-end Base64URL MIME message verification
    let capturedRaw = "";
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.test-token" }), { status: 200 });
      }
      if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        capturedRaw = String(body.raw ?? "");
        return new Response(JSON.stringify({ id: "gmail-msg-utf8" }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const result = await sendTransactionalEmail(
      {
        to: "student@kongu.edu",
        replyTo: "mentor@kongu.edu",
        subject: "SGI Support Request Received — SUP-2026-1002",
        html: "<p>Hello — your ticket <strong>SUP-2026-1002</strong> was received.</p>",
        text: "Hello — your ticket SUP-2026-1002 was received.",
      },
      {
        fetchImpl: mockFetch,
        envGet: (k) =>
          ({
            EMAIL_PROVIDER: "gmail_api",
            GMAIL_OAUTH_CLIENT_ID: "cid",
            GMAIL_OAUTH_CLIENT_SECRET: "csec",
            GMAIL_OAUTH_REFRESH_TOKEN: "rtok",
            SGI_SENDER_EMAIL: "support.tgsgi@gmail.com",
          })[k],
      }
    );

    expect(result).toEqual({
      delivered: true,
      provider: "gmail_api",
      messageId: "gmail-msg-utf8",
    });
    // Base64URL has no +, /, or trailing = padding
    expect(capturedRaw).not.toMatch(/[+/=]/);

    const decodedMime = Buffer.from(
      capturedRaw.replace(/-/g, "+").replace(/_/g, "/"),
      "base64"
    ).toString("utf8");

    const [rawHeaders, rawHtmlBody] = decodedMime.split("\r\n\r\n");
    const unfoldedHeaders = rawHeaders.replace(/\r\n /g, " ");
    const fromHeader = unfoldedHeaders
      .split("\r\n")
      .find((line) => line.startsWith("From: ")) ?? "";
    const subjectHeader = unfoldedHeaders
      .split("\r\n")
      .find((line) => line.startsWith("Subject: ")) ?? "";

    expect(fromHeader).toMatch(/^From: =\?UTF-8\?B\?.*?\?= <support\.tgsgi@gmail\.com>$/);
    expect(decodeRfc2047Value(fromHeader)).toBe("SGI — Student Growth Index");
    expect(subjectHeader).toContain("=?UTF-8?B?");
    expect(decodeRfc2047Value(subjectHeader)).toBe(
      "SGI Support Request Received — SUP-2026-1002"
    );
    expect(rawHeaders).toContain("To: student@kongu.edu");
    expect(rawHeaders).toContain("Reply-To: mentor@kongu.edu");
    expect(rawHeaders).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(rawHtmlBody).toBe(
      "<p>Hello — your ticket <strong>SUP-2026-1002</strong> was received.</p>"
    );
  });

  it("Option A HackerRank sync verifies /profile + /rest/hackers/{username}/badges with User-Agent, caches synced snapshots, fails closed on 404/malformed schema, preserves prior snapshots, and keeps LeetCode/GitHub intact", async () => {
    clearHackerRankPublicCache();
    const originalFetch = globalThis.fetch;
    try {
      // 1. Successful retrieval + short-TTL caching
      const requestedUrls: Array<{ url: string; userAgent: string | null }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const h = new Headers(init?.headers);
        requestedUrls.push({ url: u, userAgent: h.get("User-Agent") });
        if (u.endsWith("/rest/contests/master/hackers/aarav_hr/profile")) {
          return new Response(
            JSON.stringify({ model: { username: "aarav_hr", country: "India" } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (u.endsWith("/rest/hackers/aarav_hr/badges")) {
          return new Response(
            JSON.stringify({
              status: true,
              models: [
                { badge_name: "Problem Solving", badge_type: "problem_solving", stars: 5, level: 3 },
                { badge_name: "Python", badge_type: "python", stars: 4 },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (u.endsWith("/community/v1/test_results/hacker_certificate?username=aarav_hr")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "cert123456",
                  type: "test_results",
                  attributes: {
                    status: "test_passed",
                    certificates: ["Python (Basic)"],
                    certificate: { label: "Python", level: "Basic" },
                    completed_at: "2026-12-10T12:00:00.000Z",
                    certificate_image: "https://hrcdn.net/certs/cert123456.png",
                  },
                },
                {
                  id: "ab685ab6ce8f",
                  type: "test_results",
                  attributes: {
                    status: "test_failed",
                    certificates: ["Java (Basic)"],
                    certificate: { label: "Java", level: "Basic" },
                    completed_at: "2026-12-16T18:29:44.010Z",
                    certificate_image: null,
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Not found", { status: 404 });
      }) as unknown as typeof fetch;

      const t0 = Date.UTC(2026, 11, 16, 10, 0, 0);
      const okRes = await fetchHackerRankPublic(
        "aarav_hr",
        "https://www.hackerrank.com/profile/aarav_hr",
        { nowMs: t0 }
      );
      expect(okRes.status).toBe("Synced");
      expect(okRes.hackerrank).toEqual({
        username: "aarav_hr",
        profileUrl: "https://www.hackerrank.com/profile/aarav_hr",
        totalBadges: 2,
        badges: [
          { name: "Problem Solving", level: "Level 3", stars: 5 },
          { name: "Python", level: "4 Star", stars: 4 },
        ],
        problemSolvingStars: 5,
        skillBadges: ["Problem Solving", "Python"],
        challengeHighlights: [],
        totalCertifications: 1,
        certifications: [
          {
            id: "cert123456",
            title: "Python (Basic)",
            level: "Basic",
            completedAt: "2026-12-10T12:00:00.000Z",
            verifyUrl: "https://www.hackerrank.com/certificates/cert123456",
            imageUrl: "https://hrcdn.net/certs/cert123456.png",
          },
        ],
      });
      expect(requestedUrls).toHaveLength(3);
      expect(requestedUrls[0].url).toBe(
        "https://www.hackerrank.com/rest/contests/master/hackers/aarav_hr/profile"
      );
      expect(requestedUrls[1].url).toBe(
        "https://www.hackerrank.com/rest/hackers/aarav_hr/badges"
      );
      expect(requestedUrls[2].url).toBe(
        "https://www.hackerrank.com/community/v1/test_results/hacker_certificate?username=aarav_hr"
      );
      expect(requestedUrls.every((r) => r.userAgent === "SGI-2.0-CodingSync/1.0")).toBe(true);

      // Cached hit within TTL makes 0 additional HTTP calls
      const cachedRes = await fetchHackerRankPublic(
        "aarav_hr",
        "https://www.hackerrank.com/profile/aarav_hr",
        { nowMs: t0 + 30_000 }
      );
      expect(cachedRes).toEqual(okRes);
      expect(requestedUrls).toHaveLength(3);

      // After TTL expiry, re-fetches
      clearHackerRankPublicCache();

      // Certificates endpoint HTTP 404 still keeps profile + badges Synced with fallback nulls
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith("/profile")) {
          return new Response(JSON.stringify({ model: { username: "aarav_fallback" } }), { status: 200 });
        }
        if (u.endsWith("/badges")) {
          return new Response(
            JSON.stringify({ status: true, models: [{ badge_name: "SQL", stars: 3 }] }),
            { status: 200 }
          );
        }
        return new Response("Not found", { status: 404 });
      }) as unknown as typeof fetch;

      const cert404Res = await fetchHackerRankPublic(
        "aarav_fallback",
        "https://www.hackerrank.com/profile/aarav_fallback",
        { nowMs: t0 + HACKERRANK_PUBLIC_CACHE_TTL_MS + 500 }
      );
      expect(cert404Res.status).toBe("Synced");
      expect(cert404Res.hackerrank).toMatchObject({
        totalBadges: 1,
        totalCertifications: null,
        certifications: [],
      });
      clearHackerRankPublicCache();

      // 2. HTTP 404 on badges endpoint fails closed -> Data Unavailable (no fabricated stats)
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith("/profile")) {
          return new Response(JSON.stringify({ model: { username: "priya_hr" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }) as unknown as typeof fetch;

      const badge404Res = await fetchHackerRankPublic(
        "priya_hr",
        "https://www.hackerrank.com/profile/priya_hr",
        { nowMs: t0 + HACKERRANK_PUBLIC_CACHE_TTL_MS + 1000 }
      );
      expect(badge404Res.status).toBe("Data Unavailable");
      expect(badge404Res.hackerrank).toBeUndefined();
      expect(badge404Res.error).toContain("HTTP 404");
      expect(badge404Res.error).toContain("Mentor verification available");

      // 3. Preserves previous successful snapshot in syncProfileRow when HTTP 404 or malformed schema happens
      const prevSnap = {
        username: "priya_hr",
        profileUrl: "https://www.hackerrank.com/profile/priya_hr",
        totalBadges: 3,
        badges: [{ name: "Problem Solving", level: "4 Star", stars: 4 }],
        problemSolvingStars: 4,
        skillBadges: ["Problem Solving"],
        challengeHighlights: [],
      };
      const mock = createMockSupabase({
        coding_profiles: [
          {
            id: "cp-hr-prev",
            student_id: "stu-hr-1",
            platform: "HackerRank",
            username: "priya_hr",
            profile_url: "https://www.hackerrank.com/profile/priya_hr",
            sync_status: "Synced",
            snapshot_data: prevSnap,
            last_successful_sync_at: "2026-12-10T08:00:00Z",
          },
        ],
      });
      const preserved = await syncProfileRow(
        mock,
        mock.db.coding_profiles[0],
        (_p, u, url) => fetchHackerRankPublic(u, url),
        Date.UTC(2026, 11, 16, 12, 0, 0)
      );
      expect(preserved.succeeded).toBe(false);
      expect(preserved.row.sync_status).toBe("Data Unavailable");
      expect(preserved.row.snapshot_data).toEqual(prevSnap);
      expect(preserved.row.last_successful_sync_at).toBe("2026-12-10T08:00:00Z");

      // 4. Malformed schema on badges (e.g. models contains invalid types / status: false) fails closed
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith("/profile")) {
          return new Response(JSON.stringify({ model: { username: "mal_hr" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: true, models: [{ bad: 123 }] }), { status: 200 });
      }) as unknown as typeof fetch;

      const malformedRes = await fetchHackerRankPublic(
        "mal_hr",
        "https://www.hackerrank.com/profile/mal_hr"
      );
      expect(malformedRes.status).toBe("Data Unavailable");
      expect(malformedRes.hackerrank).toBeUndefined();

      // 5. Rate-limit HTTP 429 returns Sync Failed
      globalThis.fetch = vi.fn(async () => new Response("Slow down", { status: 429 })) as unknown as typeof fetch;
      const rateLimitRes = await fetchHackerRankPublic(
        "rate_hr",
        "https://www.hackerrank.com/profile/rate_hr"
      );
      expect(rateLimitRes.status).toBe("Sync Failed");
      expect(rateLimitRes.error).toContain("rate limit");

      // 6. LeetCode & GitHub fetchers continue operating cleanly alongside HackerRank fix
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("leetcode.com/graphql")) {
          return new Response(
            JSON.stringify({
              data: {
                matchedUser: {
                  username: "lc_ok",
                  submitStats: {
                    acSubmissionNum: [
                      { difficulty: "All", count: 50 },
                      { difficulty: "Easy", count: 30 },
                      { difficulty: "Medium", count: 15 },
                      { difficulty: "Hard", count: 5 },
                    ],
                  },
                  userCalendar: { streak: 7 },
                },
                userContestRanking: { rating: 1620 },
                recentAcSubmissionList: [],
              },
            }),
            { status: 200 }
          );
        }
        if (u.endsWith("/users/gh_ok")) {
          return new Response(JSON.stringify({ login: "gh_ok", public_repos: 12 }), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }) as unknown as typeof fetch;

      const lcCheck = await fetchLeetCodePublic("lc_ok", "https://leetcode.com/u/lc_ok/");
      const ghCheck = await fetchGitHubPublic("gh_ok", "https://github.com/gh_ok");
      expect(lcCheck.status).toBe("Synced");
      expect(lcCheck.leetcode?.totalSolved).toBe(50);
      expect(ghCheck.status).toBe("Synced");
      expect(ghCheck.github?.publicRepoCount).toBe(12);
    } finally {
      clearHackerRankPublicCache();
      globalThis.fetch = originalFetch;
    }
  });

  it("parses and syncs CodeChef public profile HTML (sums, streak, daily total, badges, certificates), LeetCode badges, and HackerRank certificates", async () => {
    const nowMs = Date.UTC(2026, 11, 28, 6, 0, 0);
    const sampleHtml = `
      <html>
        <script>
          jQuery.extend(Drupal.settings, {"currentUser":"tharun_cc","date_versus_rating":{"all":[{"code":"START149B","name":"Starters 149","rating":1780,"rank":"210","end_date":"2026-11-15"},{"code":"START150B","name":"Starters 150","rating":1842,"rank":"145","end_date":"2026-11-22"}]}});
          var userDailySubmissionsStats = [{"date":"2026-12-26","value":2},{"date":"2026-12-27","value":3},{"date":"2026-12-28","value":4}];
        </script>
        <span class='rating'>4&#9733;</span><span class='m-username--link'>tharun_cc</span>
        <div class="contest-participated-count">No. of Contests Participated: <b>19</b></div>
        <section class="rating-data-section problems-solved">
          <h3>Learning Paths (1)</h3>
          <div class='content'><h5>Python for Problem Solving</h5></div>
          <h3>Practice Paths (0) </h3><p>None</p>
          <h3>Total Problems Solved: 185</h3>
        </section>
        <div class="rating-number"> 1842 </div>
        <small>(Highest Rating 1905)</small>
        <div class="rating-ranks"><ul>
          <li><a href="/ratings/all"><strong> 4210 </strong></a> Global Rank</li>
          <li><a href="/ratings/all?filterBy=Country%3DIndia"><strong> 3120 </strong></a> Country Rank</li>
        </ul></div>
        <div class='widget badges'>
          <h4>Badges</h4>
          <div class='badge'>
            <div class='badge__image'><img src='https://cdn.codechef.com/images/badges/streak/bronze.svg' alt='Daily Streak - Bronze Badge'/></div>
            <div><p class='badge__title'>Daily Streak - Bronze Badge</p><p class='badge__description'>Received for maintaining a streak of <span class='badge__goal'>5</span> days</p></div>
          </div>
        </div>
        <a href='/certificates/cert123'>DSA Skill Certificate</a>
        <div class="widget recent-activity"><h4>Recent Activity</h4></div>
      </html>
    `;

    const parsed = parseCodeChefProfileHtml(
      sampleHtml,
      "tharun_cc",
      "https://www.codechef.com/users/tharun_cc",
      nowMs
    );
    expect(parsed).toMatchObject({
      username: "tharun_cc",
      currentRating: 1842,
      highestRating: 1905,
      stars: "4★",
      globalRank: 4210,
      countryRank: 3120,
      totalSolved: 185,
      contestsParticipated: 19,
      currentStreakDays: 3,
      maxStreakDays: 3,
      dailySubmissionsTotal: 9,
      activeDaysCount: 3,
      totalBadges: 1,
      totalCertificates: 2,
    });
    expect((parsed as any).badges?.[0]).toMatchObject({
      title: "Daily Streak - Bronze Badge",
      description: "Received for maintaining a streak of 5 days",
    });
    expect((parsed as any).certificates?.[0]).toMatchObject({
      title: "DSA Skill Certificate",
      verifyUrl: "https://www.codechef.com/certificates/cert123",
    });
    expect((parsed as any).recentContests?.[0]?.name).toBe("Starters 150");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/users/tharun_cc")) {
        return new Response(sampleHtml, { status: 200 });
      }
      if (u.includes("/users/missing_cc")) {
        return new Response("<html><title>CodeChef Home</title></html>", { status: 200 });
      }
      if (u.includes("leetcode.com/graphql")) {
        return new Response(
          JSON.stringify({
            data: {
              matchedUser: {
                username: "lc_badge_user",
                submitStats: {
                  acSubmissionNum: [{ difficulty: "All", count: 42 }],
                },
                userCalendar: { streak: 5 },
                badges: [
                  {
                    id: "101",
                    name: "Knight",
                    displayName: "Knight",
                    category: "COMPETITION",
                    creationDate: "2026-11-10",
                    icon: "/static/images/badges/knight.png",
                  },
                ],
              },
              userContestRanking: { rating: 1920 },
              recentAcSubmissionList: [],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("/rest/contests/master/hackers/hr_cert/profile")) {
        return new Response(JSON.stringify({ model: { username: "hr_cert" } }), { status: 200 });
      }
      if (u.includes("/rest/hackers/hr_cert/badges")) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      if (u.includes("hacker_certificate?username=hr_cert")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "1ada3aaf8a85",
                attributes: {
                  status: "test_passed",
                  alloted_at: "2020-09-10T17:08:58.000Z",
                  completed_at: null,
                  certificates: ["Python (Basic)"],
                  certificate: {
                    label: "Python",
                    level: "Basic",
                    description: "Covers Scalar Types and Control Flow",
                  },
                  certificate_image: "https://downloads.hackerrank.com/certificates/1ada3aaf8a85",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("", { status: 429 });
    }) as unknown as typeof fetch;

    try {
      const ok = await fetchCodeChefPublic("tharun_cc", "https://www.codechef.com/users/tharun_cc", nowMs);
      expect(ok.status).toBe("Synced");
      expect(ok.codechef?.currentRating).toBe(1842);

      const lcBadgesRes = await fetchLeetCodePublic("lc_badge_user", "https://leetcode.com/u/lc_badge_user/", nowMs);
      expect(lcBadgesRes.status).toBe("Synced");
      expect(lcBadgesRes.leetcode?.totalBadges).toBe(1);
      expect((lcBadgesRes.leetcode?.badges as any[])?.[0]).toMatchObject({
        name: "Knight",
        category: "COMPETITION",
        iconUrl: "https://leetcode.com/static/images/badges/knight.png",
      });

      clearHackerRankPublicCache();
      const hrCertRes = await fetchHackerRankPublic("hr_cert", "https://www.hackerrank.com/profile/hr_cert", { useCache: false });
      expect(hrCertRes.status).toBe("Synced");
      expect((hrCertRes.hackerrank?.certifications as any[])?.[0]).toMatchObject({
        id: "1ada3aaf8a85",
        title: "Python (Basic)",
        description: "Covers Scalar Types and Control Flow",
        completedAt: "2020-09-10T17:08:58.000Z",
      });

      const missing = await fetchCodeChefPublic("missing_cc", "https://www.codechef.com/users/missing_cc", nowMs);
      expect(missing.status).toBe("Data Unavailable");

      const rateLimited = await fetchCodeChefPublic("rate_cc", "https://www.codechef.com/users/rate_cc", nowMs);
      expect(rateLimited.status).toBe("Sync Failed");
    } finally {
      clearHackerRankPublicCache();
      globalThis.fetch = originalFetch;
    }

    const sql0045 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/202612060045_add_codechef_coding_platform.sql"),
      "utf8"
    );
    expect(sql0045).toContain("CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef'))");
    expect(sql0045).toContain("CREATE OR REPLACE FUNCTION public.connect_student_coding_profile");
    expect(sql0045).toContain("ELSIF v_platform = 'CodeChef' THEN");
    expect(sql0045).toContain("CREATE OR REPLACE FUNCTION public.disconnect_student_coding_profile");

    const w3Payload = {
      userId: "u-w3-1",
      nickname: "tharun_w3",
      personal: { firstName: "Tharun", lastName: "S M" },
      activity: {
        stars: 12,
        totalPoints: 2450,
        lessonsRead: 88,
        exercisePoints: 900,
        quizPoints: 620,
        completedChallenges: 18,
      },
      skills: [
        { id: "css", name: "CSS", activities: 32 },
        { id: "html", name: "HTML", activities: 48 },
        { id: "sql", name: "SQL", activities: 24 },
      ],
      certifications: [
        {
          id: "W3C-101",
          title: "Certified HTML Developer",
          dateCompleted: "2026-11-20",
          verifyUrl: "https://verify.w3schools.com/101",
        },
      ],
      interests: [{ tagName: "Web Development" }, "Databases"],
    };
    const parsedW3 = parseW3SchoolsPublicProfilePayload(
      w3Payload,
      "tharun_w3",
      "https://www.w3profile.com/tharun_w3"
    );
    expect(parsedW3).toMatchObject({
      username: "tharun_w3",
      displayName: "Tharun S M",
      stars: 12,
      totalPoints: 2450,
      lessonsRead: 88,
      exercisePoints: 900,
      quizPoints: 620,
      completedChallenges: 18,
      totalCourses: 3,
      totalCertificates: 1,
      interests: ["Web Development", "Databases"],
    });
    expect((parsedW3 as any).courses.map((c: any) => c.name)).toEqual(["HTML", "CSS", "SQL"]);

    const origFetchW3 = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith("/public-profile-api/tharun_w3")) {
        return new Response(JSON.stringify(w3Payload), { status: 200 });
      }
      if (u.endsWith("/public-profile-api/private_w3")) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      return new Response("", { status: 429 });
    }) as unknown as typeof fetch;

    try {
      const w3Ok = await fetchW3SchoolsPublic("tharun_w3", "https://www.w3profile.com/tharun_w3");
      expect(w3Ok.status).toBe("Synced");
      expect(w3Ok.w3schools?.totalCourses).toBe(3);

      const w3Missing = await fetchW3SchoolsPublic("private_w3", "https://www.w3profile.com/private_w3");
      expect(w3Missing.status).toBe("Data Unavailable");

      const w3Rate = await fetchW3SchoolsPublic("rate_w3", "https://www.w3profile.com/rate_w3");
      expect(w3Rate.status).toBe("Sync Failed");
    } finally {
      globalThis.fetch = origFetchW3;
    }

    const sql0046 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/202612060046_add_w3schools_coding_platform.sql"),
      "utf8"
    );
    expect(sql0046).toContain("CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef', 'W3Schools'))");
    expect(sql0046).toContain("ELSIF v_platform = 'W3Schools' THEN");
  });
});
