import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFallbackDailyActivityFromSnapshot,
  createDefaultLeetCodeStreakSettings,
  formatReminderTime12Hour,
  validateGuardianReminderTime,
} from "@/domain/leetcodeStreakGuardian";
import {
  buildLeetCodeReminderDedupeKey,
  computeLeetCodeCurrentStreak,
  evaluateDailyLeetCodeSubmissions,
  formatDateInTimeZone,
  LEETCODE_NOTIFICATION_CATEGORY,
  LEETCODE_REMINDER_COPY,
  parseLeetCodeTimestampMs,
} from "../../supabase/functions/_shared/leetcodeActivity";
import { extractEdgeInvokeErrorMessage } from "@/lib/edgeError";
import { handleScheduledLeetCodeStreakGuardian } from "../../supabase/functions/scheduled-leetcode-streak-guardian/handler";
import {
  fetchLeetCodePublic,
  handleSyncCodingProfiles,
  syncProfileRow,
} from "../../supabase/functions/sync-coding-profiles/handler";
import type { SupabaseAdminLike } from "../../supabase/functions/_shared/security";

const ROOT = process.cwd();
const CRON_SECRET = "sgi-leetcode-guardian-test-cron-secret-0123456789";

interface GuardianMockTables {
  profiles: Array<Record<string, any>>;
  coding_profiles: Array<Record<string, any>>;
  leetcode_streak_settings: Array<Record<string, any>>;
  leetcode_daily_activity_logs: Array<Record<string, any>>;
  notifications: Array<Record<string, any>>;
  scheduled_job_runs: Array<Record<string, any>>;
  cron_job_leases: Set<string>;
}

function createGuardianMockAdmin(initial?: {
  profiles?: Array<Record<string, any>>;
  coding_profiles?: Array<Record<string, any>>;
  leetcode_streak_settings?: Array<Record<string, any>>;
  leetcode_daily_activity_logs?: Array<Record<string, any>>;
  notifications?: Array<Record<string, any>>;
  activeLeases?: string[];
  nowMs?: number;
}) {
  const nowMs = initial?.nowMs ?? Date.UTC(2026, 11, 17, 2, 30, 0);
  const db: GuardianMockTables = {
    profiles: initial?.profiles ?? [
      {
        id: "stu-1",
        role: "student",
        identifier: "22CSE048",
        name: "Aarav",
        email: "aarav@kongu.edu",
        account_status: "Active",
      },
    ],
    coding_profiles: initial?.coding_profiles ?? [
      {
        id: "cp-1",
        student_id: "stu-1",
        student_roll: "22CSE048",
        platform: "LeetCode",
        profile_url: "https://leetcode.com/u/aarav_lc/",
        username: "aarav_lc",
        sync_status: "Synced",
        snapshot_data: {
          username: "aarav_lc",
          profileUrl: "https://leetcode.com/u/aarav_lc/",
          totalSolved: 150,
          activeStreakDays: 12,
        },
        last_successful_sync_at: "2026-12-16T02:30:00.000Z",
        next_scheduled_sync_at: "2026-12-17T20:00:00.000Z",
      },
    ],
    leetcode_streak_settings: initial?.leetcode_streak_settings ?? [],
    leetcode_daily_activity_logs: initial?.leetcode_daily_activity_logs ?? [],
    notifications: initial?.notifications ?? [],
    scheduled_job_runs: [],
    cron_job_leases: new Set(initial?.activeLeases ?? []),
  };

  let seq = 1;
  const leaseTokens = new Map<string, string>();

  function buildQuery(table: Exclude<keyof GuardianMockTables, "cron_job_leases">) {
    let op: "select" | "insert" | "update" = "select";
    let payload: any = null;
    const filters: Array<(row: any) => boolean> = [];
    let isSingle = false;
    let isMaybeSingle = false;
    let limitCount: number | null = null;

    const execute = async () => {
      const rows = db[table];
      if (op === "select") {
        let matched = rows.filter((r) => filters.every((fn) => fn(r)));
        if (limitCount !== null) matched = matched.slice(0, limitCount);
        if (isSingle) {
          if (matched.length === 0) return { data: null, error: { message: "Not found" } };
          return { data: { ...matched[0] }, error: null };
        }
        if (isMaybeSingle) {
          return { data: matched[0] ? { ...matched[0] } : null, error: null };
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      if (op === "insert") {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: any[] = [];
        for (const item of items) {
          if (table === "leetcode_daily_activity_logs") {
            const dup = rows.find(
              (r) => r.student_id === item.student_id && r.local_date === item.local_date
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key value" } };
            }
          }
          if (table === "leetcode_streak_settings") {
            const dup = rows.find((r) => r.student_id === item.student_id);
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key value" } };
            }
          }
          const rec = {
            id: item.id ?? `${table}-${seq++}`,
            created_at: new Date(nowMs).toISOString(),
            updated_at: new Date(nowMs).toISOString(),
            ...item,
          };
          rows.push(rec);
          inserted.push({ ...rec });
        }
        if (isSingle) return { data: inserted[0], error: null };
        return { data: inserted, error: null };
      }

      // update
      const updated: any[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        if (filters.every((fn) => fn(rows[i]))) {
          rows[i] = { ...rows[i], ...payload };
          updated.push({ ...rows[i] });
        }
      }
      if (isSingle) {
        if (updated.length === 0) return { data: null, error: { message: "Not found" } };
        return { data: updated[0], error: null };
      }
      if (isMaybeSingle) {
        return { data: updated[0] ?? null, error: null };
      }
      return { data: updated, error: null };
    };

    const q: any = {
      select: () => {
        if (op !== "insert" && op !== "update") op = "select";
        return q;
      },
      insert: (data: any) => {
        op = "insert";
        payload = data;
        return q;
      },
      update: (data: any) => {
        op = "update";
        payload = data;
        return q;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return q;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return q;
      },
      or: (expr: string) => {
        const clauses = expr.split(",").map((s) => s.trim()).filter(Boolean);
        filters.push((r) =>
          clauses.some((clause) => {
            if (clause.endsWith(".is.null")) {
              const col = clause.slice(0, -".is.null".length);
              return r[col] === null || r[col] === undefined;
            }
            const lteIdx = clause.indexOf(".lte.");
            if (lteIdx > 0) {
              const col = clause.slice(0, lteIdx);
              const val = clause.slice(lteIdx + 5);
              return r[col] != null && String(r[col]) <= val;
            }
            return false;
          })
        );
        return q;
      },
      limit: (n: number) => {
        limitCount = n;
        return q;
      },
      single: () => {
        isSingle = true;
        return execute();
      },
      maybeSingle: () => {
        isMaybeSingle = true;
        return execute();
      },
      then: (resolve: (res: any) => void, reject?: (err: any) => void) =>
        execute().then(resolve, reject),
    };
    return q;
  }

  const client: SupabaseAdminLike & { db: GuardianMockTables } = {
    db,
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "Unauthorized" } }),
    },
    from: (table: string) => buildQuery(table as Exclude<keyof GuardianMockTables, "cron_job_leases">),
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === "claim_cron_job_lease") {
        const key = String(params?.p_job_key ?? "");
        if (db.cron_job_leases.has(key)) {
          return { data: { claimed: false, lease_token: null }, error: null };
        }
        db.cron_job_leases.add(key);
        const token = `lease-${seq++}`;
        leaseTokens.set(key, token);
        return { data: { claimed: true, lease_token: token }, error: null };
      }
      if (fn === "release_cron_job_lease") {
        const key = String(params?.p_job_key ?? "");
        db.cron_job_leases.delete(key);
        leaseTokens.delete(key);
        return { data: true, error: null };
      }
      if (fn === "insert_deduped_notifications") {
        const rows = Array.isArray(params?.p_rows) ? (params?.p_rows as any[]) : [];
        let inserted = 0;
        for (const r of rows) {
          const duplicate = db.notifications.some(
            (n) =>
              n.recipient_id === r.recipient_id &&
              r.dedupe_key &&
              n.dedupe_key === r.dedupe_key
          );
          if (!duplicate) {
            db.notifications.push({
              id: `notif-${seq++}`,
              created_at: new Date(nowMs).toISOString(),
              is_read: false,
              ...r,
            });
            inserted += 1;
          }
        }
        return { data: inserted, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
  };

  return client;
}

function makeCronRequest(body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return new Request("https://edge.local/functions/v1/scheduled-leetcode-streak-guardian", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-sgi-cron-secret": CRON_SECRET,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function makeLeetCodeOkResult(opts: {
  username?: string;
  streak?: number | null;
  totalSolved?: number;
  submissions?: Array<{
    title: string;
    titleSlug?: string;
    timestamp: string;
    acceptanceStatus: string;
  }>;
}) {
  return {
    platform: "LeetCode" as const,
    status: "Synced" as const,
    hasSubmissionFeed: true,
    recentAcSubmissions: opts.submissions ?? [],
    leetcode: {
      username: opts.username ?? "aarav_lc",
      profileUrl: `https://leetcode.com/u/${opts.username ?? "aarav_lc"}/`,
      totalSolved: opts.totalSolved ?? 150,
      easySolved: 80,
      mediumSolved: 55,
      hardSolved: 15,
      contestRating: 1680,
      activeStreakDays: opts.streak ?? 12,
      recentHighlights: (opts.submissions ?? []).map((s) => ({
        title: s.title,
        titleSlug: s.titleSlug,
        timestamp: s.timestamp,
        acceptanceStatus: s.acceptanceStatus,
      })),
    },
  };
}

describe("LeetCode Streak Guardian — Daily Activity Detection, Scheduling, Security & Edge Cases", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("Scenario 1: Student solved before 8:00 AM IST -> suppresses BOTH morning and evening reminders and preserves streak", async () => {
    const mock = createGuardianMockAdmin();
    // Solved at 07:15 AM IST (01:45 UTC) on 2026-12-17
    const morningSolveIso = "2026-12-17T01:45:00.000Z";
    const fetcher = vi.fn(async () =>
      makeLeetCodeOkResult({
        streak: 14,
        submissions: [
          {
            title: "Two Sum",
            titleSlug: "two-sum",
            timestamp: morningSolveIso,
            acceptanceStatus: "Accepted",
          },
        ],
      })
    );

    // 8:00 AM IST = 02:30 UTC
    const morningRes = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );
    expect(morningRes.status).toBe(200);
    const morningJson = await morningRes.json();
    expect(morningJson.remindersSent).toBe(0);
    expect(morningJson.completedCount).toBe(1);
    expect(mock.db.notifications).toHaveLength(0);

    const dayLog = mock.db.leetcode_daily_activity_logs[0];
    expect(dayLog.local_date).toBe("2026-12-17");
    expect(dayLog.is_completed).toBe(true);
    expect(dayLog.accepted_problem_count).toBe(1);
    expect(dayLog.current_streak).toBe(14); // exact streak preserved, never incremented to 15
    expect(dayLog.morning_reminder_status).toBe("SUPPRESSED_COMPLETED");
    expect(dayLog.evening_reminder_status).toBe("SUPPRESSED_COMPLETED");

    // 7:00 PM IST = 13:30 UTC
    const eveningRes = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "EVENING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-17T13:30:00.000Z"),
      }
    );
    expect(eveningRes.status).toBe(200);
    const eveningJson = await eveningRes.json();
    expect(eveningJson.remindersSent).toBe(0);
    expect(eveningJson.suppressedCount).toBe(1);
    expect(mock.db.notifications).toHaveLength(0);
  });

  it("Scenario 2 & 3: Student has not solved by 8 AM -> morning reminder sent; solves at 2 PM -> evening reminder suppressed", async () => {
    const mock = createGuardianMockAdmin();
    // Only yesterday's submission at 8:00 AM IST, even if cumulative totalSolved bumped
    const fetcherMorning = vi.fn(async () =>
      makeLeetCodeOkResult({
        streak: 5,
        totalSolved: 200,
        submissions: [
          {
            title: "Valid Parentheses",
            titleSlug: "valid-parentheses",
            timestamp: "2026-12-16T10:00:00.000Z", // 2026-12-16 in IST
            acceptanceStatus: "Accepted",
          },
          {
            title: "3Sum",
            titleSlug: "3sum",
            timestamp: "2026-12-17T02:10:00.000Z",
            acceptanceStatus: "Wrong Answer", // Unsuccessful submissions must NEVER count
          },
        ],
      })
    );

    const morningRes = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher: fetcherMorning,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );
    expect(morningRes.status).toBe(200);
    const morningJson = await morningRes.json();
    expect(morningJson.remindersSent).toBe(1);
    expect(mock.db.notifications).toHaveLength(1);
    expect(mock.db.notifications[0].category).toBe(LEETCODE_NOTIFICATION_CATEGORY);
    expect(mock.db.notifications[0].message_plain).toBe(LEETCODE_REMINDER_COPY.MORNING.message);
    expect(mock.db.notifications[0].dedupe_key).toBe(
      buildLeetCodeReminderDedupeKey("stu-1", "2026-12-17", "MORNING")
    );
    expect(mock.db.notifications[0].target_path).toBe("/achievements");
    expect(mock.db.leetcode_daily_activity_logs[0].morning_reminder_status).toBe("SENT");

    // Student solves at 2:00 PM IST (08:30 UTC)
    const fetcherEvening = vi.fn(async () =>
      makeLeetCodeOkResult({
        streak: 6,
        submissions: [
          {
            title: "Merge Intervals",
            titleSlug: "merge-intervals",
            timestamp: "2026-12-17T08:30:00.000Z",
            acceptanceStatus: "Accepted",
          },
        ],
      })
    );

    const eveningRes = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "EVENING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher: fetcherEvening,
        nowMs: Date.parse("2026-12-17T13:30:00.000Z"),
      }
    );
    expect(eveningRes.status).toBe(200);
    const eveningJson = await eveningRes.json();
    expect(eveningJson.remindersSent).toBe(0);
    expect(eveningJson.completedCount).toBe(1);
    expect(mock.db.notifications).toHaveLength(1); // still only morning notification
    expect(mock.db.leetcode_daily_activity_logs[0].is_completed).toBe(true);
    expect(mock.db.leetcode_daily_activity_logs[0].morning_reminder_status).toBe("SENT");
    expect(mock.db.leetcode_daily_activity_logs[0].evening_reminder_status).toBe(
      "SUPPRESSED_COMPLETED"
    );
  });

  it("Scenario 4 & 5: Not solved by 7 PM -> evening reminder sent; solves after 7 PM -> portal verification marks completed immediately with zero extra reminders", async () => {
    const mock = createGuardianMockAdmin({
      leetcode_daily_activity_logs: [
        {
          id: "log-1",
          student_id: "stu-1",
          local_date: "2026-12-17",
          timezone: "Asia/Kolkata",
          leetcode_username: "aarav_lc",
          is_completed: false,
          accepted_problem_count: 0,
          current_streak: 4,
          morning_reminder_status: "SENT",
          evening_reminder_status: "NONE",
        },
      ],
    });

    // 7:00 PM IST: still no accepted submission today
    const eveningRes = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "EVENING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher: async () => makeLeetCodeOkResult({ streak: 4, submissions: [] }),
        nowMs: Date.parse("2026-12-17T13:30:00.000Z"),
      }
    );
    expect(eveningRes.status).toBe(200);
    const eveningJson = await eveningRes.json();
    expect(eveningJson.remindersSent).toBe(1);
    expect(mock.db.notifications).toHaveLength(1);
    expect(mock.db.notifications[0].message_plain).toBe(LEETCODE_REMINDER_COPY.EVENING.message);
    expect(mock.db.notifications[0].dedupe_key).toBe(
      buildLeetCodeReminderDedupeKey("stu-1", "2026-12-17", "EVENING")
    );
    expect(mock.db.leetcode_daily_activity_logs[0].evening_reminder_status).toBe("SENT");

    // Student solves after 7 PM at 9:15 PM IST (15:45 UTC) & clicks Verify on Student Portal (`syncProfileRow`)
    const syncRes = await syncProfileRow(
      mock,
      mock.db.coding_profiles[0],
      async () =>
        makeLeetCodeOkResult({
          streak: 5,
          submissions: [
            {
              title: "Binary Search",
              titleSlug: "binary-search",
              timestamp: "2026-12-17T15:45:00.000Z",
              acceptanceStatus: "Accepted",
            },
          ],
        }),
      Date.parse("2026-12-17T15:50:00.000Z")
    );
    expect(syncRes.succeeded).toBe(true);
    expect(mock.db.leetcode_daily_activity_logs[0].is_completed).toBe(true);
    expect(mock.db.leetcode_daily_activity_logs[0].accepted_problem_count).toBe(1);
    expect(mock.db.leetcode_daily_activity_logs[0].current_streak).toBe(5);
    expect(mock.db.notifications).toHaveLength(1); // no additional reminder created
  });

  it("Scenario 6 & 7: No connected LeetCode profile or disabled reminders -> zero reminders sent", async () => {
    const noLeetCodeMock = createGuardianMockAdmin({
      coding_profiles: [
        {
          id: "cp-gh",
          student_id: "stu-1",
          platform: "GitHub",
          username: "aarav-cse",
          profile_url: "https://github.com/aarav-cse",
        },
      ],
    });
    const noLcFetcher = vi.fn();
    const res1 = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: noLeetCodeMock,
        cronSecret: CRON_SECRET,
        fetcher: noLcFetcher,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );
    expect(res1.status).toBe(200);
    expect(noLcFetcher).not.toHaveBeenCalled();
    expect(noLeetCodeMock.db.notifications).toHaveLength(0);

    // Scenario 7: connected LeetCode profile, but reminders_enabled = false
    const disabledMock = createGuardianMockAdmin({
      leetcode_streak_settings: [
        {
          student_id: "stu-1",
          reminders_enabled: false,
          morning_reminder_time: "08:00",
          evening_reminder_time: "19:00",
          timezone: "Asia/Kolkata",
        },
      ],
    });
    const disabledFetcher = vi.fn();
    const res2 = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: disabledMock,
        cronSecret: CRON_SECRET,
        fetcher: disabledFetcher,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.skippedDisabledCount).toBe(1);
    expect(json2.remindersSent).toBe(0);
    expect(disabledFetcher).not.toHaveBeenCalled();
    expect(disabledMock.db.notifications).toHaveLength(0);
    expect(disabledMock.db.leetcode_daily_activity_logs[0].morning_reminder_status).toBe(
      "SKIPPED_DISABLED"
    );
  });

  it("Scenario 8: Duplicate sequential and concurrent cron executions produce zero duplicate notifications", async () => {
    const mock = createGuardianMockAdmin();
    const fetcher = vi.fn(async () => makeLeetCodeOkResult({ streak: 3, submissions: [] }));

    const run1 = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );
    expect(run1.status).toBe(200);
    expect((await run1.json()).remindersSent).toBe(1);
    expect(mock.db.notifications).toHaveLength(1);

    // Duplicate sequential MORNING run on same day
    const run2 = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-17T02:31:00.000Z"),
      }
    );
    expect(run2.status).toBe(200);
    expect((await run2.json()).remindersSent).toBe(0);
    expect(mock.db.notifications).toHaveLength(1);

    // Concurrent overlapping run rejected cleanly by cron lease lock
    const lockedMock = createGuardianMockAdmin({
      activeLeases: ["LEETCODE_STREAK_GUARDIAN_EVENING"],
    });
    const runLocked = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "EVENING" }),
      {
        adminClient: lockedMock,
        cronSecret: CRON_SECRET,
        fetcher,
        nowMs: Date.parse("2026-12-17T13:30:00.000Z"),
      }
    );
    expect(runLocked.status).toBe(200);
    expect((await runLocked.json()).reason).toBe("LOCKED_BY_ACTIVE_RUN");
  });

  it("Scenario 9: LeetCode API unavailable or rate-limited -> zero false reminders & existing snapshot preserved", async () => {
    const priorSnapshot = {
      username: "aarav_lc",
      profileUrl: "https://leetcode.com/u/aarav_lc/",
      totalSolved: 150,
      activeStreakDays: 12,
    };
    const mock = createGuardianMockAdmin({
      coding_profiles: [
        {
          id: "cp-1",
          student_id: "stu-1",
          platform: "LeetCode",
          username: "aarav_lc",
          profile_url: "https://leetcode.com/u/aarav_lc/",
          sync_status: "Synced",
          snapshot_data: { ...priorSnapshot },
          last_successful_sync_at: "2026-12-16T02:30:00.000Z",
        },
      ],
    });

    const res = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        fetcher: async () => ({
          platform: "LeetCode",
          status: "Sync Failed",
          error: "LeetCode rate limit reached (HTTP 429).",
        }),
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
      }
    );

    expect(res.status).toBe(500); // all verifications failed -> recorded FAILED run safely
    expect(mock.db.notifications).toHaveLength(0); // NEVER send false reminder!
    expect(mock.db.coding_profiles[0].snapshot_data).toEqual(priorSnapshot);
    expect(mock.db.coding_profiles[0].last_successful_sync_at).toBe("2026-12-16T02:30:00.000Z");
    expect(mock.db.leetcode_daily_activity_logs[0].verification_status).toBe("VERIFICATION_FAILED");
    expect(mock.db.leetcode_daily_activity_logs[0].morning_reminder_status).toBe("SKIPPED_FAILED");
  });

  it("Scenario 10 & 11: Fresh daily evaluation on new day & accurate multi-timezone local-date calculation", async () => {
    const mock = createGuardianMockAdmin({
      profiles: [
        {
          id: "stu-ist",
          role: "student",
          identifier: "22CSE048",
          account_status: "Active",
        },
        {
          id: "stu-ny",
          role: "student",
          identifier: "22CSE049",
          account_status: "Active",
        },
      ],
      coding_profiles: [
        {
          id: "cp-ist",
          student_id: "stu-ist",
          platform: "LeetCode",
          username: "ist_coder",
          profile_url: "https://leetcode.com/u/ist_coder/",
        },
        {
          id: "cp-ny",
          student_id: "stu-ny",
          platform: "LeetCode",
          username: "ny_coder",
          profile_url: "https://leetcode.com/u/ny_coder/",
        },
      ],
      leetcode_streak_settings: [
        {
          student_id: "stu-ist",
          reminders_enabled: true,
          timezone: "Asia/Kolkata",
        },
        {
          student_id: "stu-ny",
          reminders_enabled: true,
          timezone: "America/New_York",
        },
      ],
      leetcode_daily_activity_logs: [
        // Yesterday completed for stu-ist
        {
          id: "log-yesterday",
          student_id: "stu-ist",
          local_date: "2026-12-16",
          timezone: "Asia/Kolkata",
          leetcode_username: "ist_coder",
          is_completed: true,
          accepted_problem_count: 2,
          morning_reminder_status: "SUPPRESSED_COMPLETED",
          evening_reminder_status: "SUPPRESSED_COMPLETED",
        },
      ],
    });

    // Submission timestamp: 2026-12-16T22:00:00.000Z
    // -> In Asia/Kolkata (+05:30): 2026-12-17 03:30 IST -> TODAY (2026-12-17)!
    // -> In America/New_York (-05:00): 2026-12-16 17:00 EST -> SAME DAY AS 2026-12-16 (if evaluated at 2026-12-17T02:30Z, which is 2026-12-16 21:30 EST)
    // Wait: nowMs = 2026-12-17T02:30:00Z -> IST local_date = 2026-12-17, NY local_date = 2026-12-16.
    // Let's give stu-ist ONLY an old 2026-12-16 IST submission (2026-12-16T10:00Z) -> must evaluate FRESH for 2026-12-17 and remind!
    // Give stu-ny a submission at 2026-12-16T22:00Z -> NY local_date is 2026-12-16, which matches NY's current date 2026-12-16 -> suppressed!
    const res = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }),
      {
        adminClient: mock,
        cronSecret: CRON_SECRET,
        nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
        fetcher: async (username) => {
          if (username === "ist_coder") {
            return makeLeetCodeOkResult({
              username,
              streak: 9,
              submissions: [
                {
                  title: "Yesterday Problem",
                  titleSlug: "yesterday-problem",
                  timestamp: "2026-12-16T10:00:00.000Z", // 15:30 IST on Dec 16 -> yesterday!
                  acceptanceStatus: "Accepted",
                },
              ],
            });
          }
          return makeLeetCodeOkResult({
            username,
            streak: 4,
            submissions: [
              {
                title: "NY Evening Solve",
                titleSlug: "ny-evening-solve",
                timestamp: "2026-12-16T22:00:00.000Z", // 17:00 EST on Dec 16 == NY localDate at 02:30Z
                acceptanceStatus: "Accepted",
              },
            ],
          });
        },
      }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.remindersSent).toBe(1);
    expect(json.completedCount).toBe(1);
    expect(mock.db.notifications.map((n) => n.recipient_id)).toEqual(["stu-ist"]);

    // Verify local date calculations explicitly
    expect(formatDateInTimeZone(Date.parse("2026-12-17T02:30:00.000Z"), "Asia/Kolkata")).toBe(
      "2026-12-17"
    );
    expect(
      formatDateInTimeZone(Date.parse("2026-12-17T02:30:00.000Z"), "America/New_York")
    ).toBe("2026-12-16");

    // Verify timestamp parser supports both unix seconds strings & ISO timestamps
    expect(parseLeetCodeTimestampMs("1797474600")).toBe(1797474600 * 1000);
    expect(parseLeetCodeTimestampMs("invalid-ts")).toBeNull();
  });

  it("Enforces domain helper integrity, unauthorized cron rejection, migration RLS isolation, and post_deploy_schedules cron triggers", async () => {
    // 1. Rejects missing or wrong cron secret
    const mock = createGuardianMockAdmin();
    const unauth = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }, { "x-sgi-cron-secret": "wrong-secret" }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(unauth.status).toBe(403);

    const missingSecret = await handleScheduledLeetCodeStreakGuardian(
      makeCronRequest({ slot: "MORNING" }, { "x-sgi-cron-secret": "" }),
      { adminClient: mock, cronSecret: CRON_SECRET }
    );
    expect(missingSecret.status).toBe(401);

    // 2. Domain helpers never fabricate streak or count totalSolved
    const evalNoTimestamp = evaluateDailyLeetCodeSubmissions({
      recentAcSubmissions: [
        { title: "Problem Without TS", timestamp: null, statusDisplay: "Accepted" },
      ],
      activeStreakDays: null,
      timeZone: "Asia/Kolkata",
      nowMs: Date.parse("2026-12-17T05:00:00.000Z"),
    });
    expect(evalNoTimestamp.completedToday).toBe(false);
    expect(evalNoTimestamp.activeStreakDays).toBeNull();

    const defaults = createDefaultLeetCodeStreakSettings("stu-1");
    expect(defaults.remindersEnabled).toBe(true);
    expect(defaults.morningReminderTime).toBe("08:00");
    expect(defaults.eveningReminderTime).toBe("19:00");
    expect(defaults.timezone).toBe("Asia/Kolkata");
    expect(formatReminderTime12Hour("08:00")).toBe("8:00 AM");
    expect(formatReminderTime12Hour("19:00")).toBe("7:00 PM");
    expect(() => validateGuardianReminderTime("25:99", "Morning")).toThrow(/HH:MM/i);

    const fallbackSummary = buildFallbackDailyActivityFromSnapshot({
      record: {
        studentRollNo: "22CSE048",
        platform: "LeetCode",
        profileUrl: "https://leetcode.com/u/aarav_lc/",
        username: "aarav_lc",
        syncStatus: "Synced",
        lastAttemptedSyncAt: "2026-12-17T01:00:00.000Z",
        lastSuccessfulSyncAt: "2026-12-17T01:00:00.000Z",
        nextScheduledSyncAt: null,
        lastError: null,
        snapshotSource: "live_public_api",
        leetcode: {
          username: "aarav_lc",
          profileUrl: "https://leetcode.com/u/aarav_lc/",
          totalSolved: 250,
          easySolved: 100,
          mediumSolved: 100,
          hardSolved: 50,
          contestRating: 1650,
          activeStreakDays: 7,
          recentHighlights: [
            { title: "Two Sum", timestamp: "2026-12-17T00:30:00.000Z", acceptanceStatus: "Accepted" },
            { title: "Two Sum", timestamp: "2026-12-17T00:45:00.000Z", acceptanceStatus: "Accepted" },
          ],
        },
        hackerrank: null,
        github: null,
        codechef: null,
        w3schools: null,
      },
      timezone: "Asia/Kolkata",
      nowMs: Date.parse("2026-12-17T02:30:00.000Z"),
    });
    expect(fallbackSummary.isCompleted).toBe(true);
    expect(fallbackSummary.acceptedProblemCount).toBe(1); // deduplicated problem count
    expect(fallbackSummary.currentStreak).toBe(7);

    // 3. Static SQL & config checks
    const migSql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060034_leetcode_streak_guardian.sql"),
      "utf8"
    );
    expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.leetcode_streak_settings");
    expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.leetcode_daily_activity_logs");
    expect(migSql).toContain("public.current_sgi_role() = 'student'");
    // Mentors must NEVER have write or settings access to leetcode_streak_settings
    expect(migSql).toContain(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leetcode_daily_activity_logs TO service_role;"
    );
    expect(migSql).toContain("GRANT SELECT ON TABLE public.leetcode_daily_activity_logs TO authenticated;");
    expect(migSql).not.toMatch(/GRANT INSERT.*ON TABLE public\.leetcode_daily_activity_logs TO authenticated/i);

    const configToml = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8");
    expect(configToml).toMatch(
      /\[functions\.scheduled-leetcode-streak-guardian\]\r?\nverify_jwt\s*=\s*false/
    );

    const cronSql = fs.readFileSync(path.join(ROOT, "supabase/post_deploy_schedules.sql"), "utf8");
    expect(cronSql).toContain("'sgi-leetcode-streak-morning'");
    expect(cronSql).toContain("'30 2 * * *'");
    expect(cronSql).toContain("'sgi-leetcode-streak-evening'");
    expect(cronSql).toContain("'30 13 * * *'");
  });

  it("Computes current active streak from submissionCalendar separately from historical max streak (userCalendar.streak)", async () => {
    const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
    const daySec = (daysAgo: number) =>
      String(Math.floor(Date.UTC(2026, 11, 18 - daysAgo, 0, 0, 0) / 1000));

    // Case 1: Old 21-day max streak from a month ago, 0 submissions yesterday or today -> current streak MUST be 0, maxStreakDays = 21
    const oldOnlyCalendar = JSON.stringify({
      [daySec(30)]: 4,
      [daySec(31)]: 2,
    });
    expect(
      computeLeetCodeCurrentStreak({
        submissionCalendar: oldOnlyCalendar,
        recentAcSubmissions: [],
        nowMs,
      })
    ).toBe(0);

    // Case 2: 3-day active streak ending yesterday (still valid today before solving)
    const activeYesterdayCalendar = JSON.stringify({
      [daySec(1)]: 2,
      [daySec(2)]: 1,
      [daySec(3)]: 3,
      [daySec(10)]: 5,
    });
    expect(
      computeLeetCodeCurrentStreak({
        submissionCalendar: activeYesterdayCalendar,
        recentAcSubmissions: [],
        nowMs,
      })
    ).toBe(3);

    // Case 3: fetchLeetCodePublic separates maxStreakDays vs activeStreakDays (broken streak -> 0, not max 21)
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              matchedUser: {
                username: "stu_lc",
                submitStats: {
                  acSubmissionNum: [{ difficulty: "All", count: 85 }],
                },
                userCalendar: {
                  streak: 21,
                  totalActiveDays: 40,
                  submissionCalendar: oldOnlyCalendar,
                },
              },
              userContestRanking: null,
              recentAcSubmissionList: [],
            },
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;

      const res = await fetchLeetCodePublic("stu_lc", "https://leetcode.com/u/stu_lc/", nowMs);
      expect(res.status).toBe("Synced");
      expect(res.leetcode?.activeStreakDays).toBe(0);
      expect(res.leetcode?.maxStreakDays).toBe(21);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Case 4: Missing submissionCalendar returns null activeStreakDays instead of guessing max streak
    expect(
      computeLeetCodeCurrentStreak({
        submissionCalendar: undefined,
        recentAcSubmissions: [],
        nowMs,
      })
    ).toBeNull();
  });

  it("Refresh All skips individual cooldown-locked platforms when others are ready and unwraps non-2xx Edge errors", async () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const twoMinsAgo = new Date(nowMs - 2 * 60 * 1000).toISOString();
    const hourAgo = new Date(nowMs - 60 * 60 * 1000).toISOString();

    const mock = createGuardianMockAdmin({
      nowMs,
      coding_profiles: [
        {
          id: "cp-lc",
          student_id: "stu-1",
          student_roll: "22CSE048",
          platform: "LeetCode",
          username: "aarav_lc",
          profile_url: "https://leetcode.com/u/aarav_lc/",
          sync_status: "Synced",
          last_attempted_sync_at: twoMinsAgo, // in 15m cooldown
        },
        {
          id: "cp-gh",
          student_id: "stu-1",
          student_roll: "22CSE048",
          platform: "GitHub",
          username: "aarav-gh",
          profile_url: "https://github.com/aarav-gh",
          sync_status: "Synced",
          last_attempted_sync_at: hourAgo, // ready
        },
      ],
    });
    // Allow auth.getUser for student JWT inside handleSyncCodingProfiles
    mock.auth.getUser = async () => ({
      data: { user: { id: "stu-1", email: "aarav@kongu.edu" } },
      error: null,
    });

    const fetcher = vi.fn(async (platform: string, username: string, profileUrl: string) => ({
      platform,
      status: "Synced" as const,
      github: {
        username,
        profileUrl,
        publicRepoCount: 15,
        annualContributions: null,
        totalStars: 5,
        topLanguages: ["TypeScript"],
        recentActivity: [],
        repositories: [],
      },
    }));

    // Refresh All should succeed (200) for GitHub and cleanly report LeetCode skipped
    const partialRes = await handleSyncCodingProfiles(
      new Request("https://edge.local/functions/v1/sync-coding-profiles", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer stu-1-jwt",
        },
        body: JSON.stringify({ mode: "manual" }),
      }),
      { adminClient: mock, fetcher, nowMs }
    );
    expect(partialRes.status).toBe(200);
    const partialJson = await partialRes.json();
    expect(partialJson.refreshedPlatforms).toEqual(["GitHub"]);
    expect(partialJson.skippedCooldown).toEqual([{ platform: "LeetCode", waitMinutes: 13 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Clicking Refresh All immediately again when ALL platforms are in cooldown returns 429 with clear message
    const cooldownRes = await handleSyncCodingProfiles(
      new Request("https://edge.local/functions/v1/sync-coding-profiles", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer stu-1-jwt",
        },
        body: JSON.stringify({ mode: "manual" }),
      }),
      { adminClient: mock, fetcher, nowMs: nowMs + 5000 }
    );
    expect(cooldownRes.status).toBe(429);
    const unwrappedMsg = await extractEdgeInvokeErrorMessage(
      {
        message: "Edge Function returned a non-2xx status code",
        context: cooldownRes,
      },
      "Fallback error"
    );
    expect(unwrappedMsg).toMatch(/Rate limit active/i);
    expect(unwrappedMsg).not.toContain("Edge Function returned a non-2xx status code");
  });
});
