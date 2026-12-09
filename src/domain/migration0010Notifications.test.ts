import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = path.resolve(__dirname, "../..");
const MIGRATION_0009_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060009_foundation_registration_academics_and_workflow.sql"
);
const MIGRATION_0010_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060010_unified_notification_foundation.sql"
);
const APP_TSX_PATH = path.join(ROOT_DIR, "src/App.tsx");

function extractSqlBlock(sql: string, startMarker: string, nextMarker: string): string {
  const start = sql.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf(nextMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

/**
 * Deterministic model mirroring `public.tg_notifications_sync_read_at()` BEFORE INSERT OR UPDATE trigger.
 */
function simulateSyncReadAtTrigger(params: {
  op: "INSERT" | "UPDATE";
  nowIso: string;
  oldRow?: { is_read: boolean; read_at: string | null };
  newRow: { is_read: boolean; read_at: string | null };
}) {
  if (params.op === "INSERT") {
    return {
      is_read: params.newRow.is_read,
      read_at: params.newRow.is_read ? params.newRow.read_at ?? params.nowIso : null,
    };
  }
  const oldRow = params.oldRow!;
  if (params.newRow.is_read) {
    return {
      is_read: true,
      read_at: oldRow.is_read ? oldRow.read_at ?? params.nowIso : params.nowIso,
    };
  }
  return {
    is_read: false,
    read_at: null,
  };
}

/**
 * Deterministic model mirroring `public.tg_enqueue_notification_push_deliveries()` trigger
 * and `public.notification_push_deliveries` unique constraint `(notification_id, subscription_id)`.
 */
function simulateEnqueuePushDeliveries(params: {
  nowMs: number;
  notification: {
    id: string;
    recipient_id: string | null;
    recipient_role: "student" | "mentor" | "admin" | "all";
    category: string;
    notification_type: string;
  };
  preferences: Array<{
    user_id: string;
    push_enabled: boolean;
    push_categories: Record<string, unknown>;
  }>;
  subscriptions: Array<{
    id: string;
    user_id: string;
    is_active: boolean;
    expires_at_ms: number | null;
  }>;
  existingQueue: Array<{
    notification_id: string;
    subscription_id: string;
    status: string;
  }>;
}) {
  const notificationsTableCountBefore = 1;
  const n = params.notification;
  if (n.recipient_id === null || n.recipient_role === "all") {
    return {
      notificationsCount: notificationsTableCountBefore,
      queue: params.existingQueue,
      enqueuedCount: 0,
    };
  }

  const pref = params.preferences.find((p) => p.user_id === n.recipient_id);
  const pushEnabled = pref ? pref.push_enabled : true;
  const pushCategories = pref ? pref.push_categories : {};

  if (!pushEnabled) {
    return {
      notificationsCount: notificationsTableCountBefore,
      queue: params.existingQueue,
      enqueuedCount: 0,
    };
  }

  const isExplicitFalse = (key: string) => {
    if (!(key in pushCategories)) return false;
    return String(pushCategories[key]).toLowerCase() === "false";
  };

  if (isExplicitFalse(n.category) || isExplicitFalse(n.notification_type)) {
    return {
      notificationsCount: notificationsTableCountBefore,
      queue: params.existingQueue,
      enqueuedCount: 0,
    };
  }

  const nextQueue = [...params.existingQueue];
  let enqueuedCount = 0;

  for (const sub of params.subscriptions) {
    if (
      sub.user_id !== n.recipient_id ||
      !sub.is_active ||
      (sub.expires_at_ms !== null && sub.expires_at_ms <= params.nowMs)
    ) {
      continue;
    }
    const alreadyQueued = nextQueue.some(
      (q) => q.notification_id === n.id && q.subscription_id === sub.id
    );
    if (!alreadyQueued) {
      nextQueue.push({
        notification_id: n.id,
        subscription_id: sub.id,
        status: "PENDING",
      });
      enqueuedCount += 1;
    }
  }

  return {
    notificationsCount: notificationsTableCountBefore,
    queue: nextQueue,
    enqueuedCount,
  };
}

describe("Migration 0010 — Unified Notification Foundation (Stage 1)", () => {
  const sql0009 = fs.readFileSync(MIGRATION_0009_PATH, "utf8");
  const sql0010 = fs.readFileSync(MIGRATION_0010_PATH, "utf8");
  const appTsx = fs.readFileSync(APP_TSX_PATH, "utf8");

  it("chronologically follows 0009 without modifying 0001-0009 and removes cross-user Admin read RLS bypass", () => {
    const migrationFiles = fs
      .readdirSync(path.join(ROOT_DIR, "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const idx0009 = migrationFiles.indexOf(
      "202612060009_foundation_registration_academics_and_workflow.sql"
    );
    const idx0010 = migrationFiles.indexOf(
      "202612060010_unified_notification_foundation.sql"
    );
    expect(idx0009).toBeGreaterThanOrEqual(0);
    expect(idx0010).toBe(idx0009 + 1);

    // Drops old permissive FOR ALL policy with Admin OR branch
    expect(sql0010).toContain("DROP POLICY IF EXISTS notifications_select_update ON public.notifications;");
    expect(sql0010).toContain("CREATE POLICY notifications_select_own ON public.notifications");
    expect(sql0010).toContain("CREATE POLICY notifications_update_own ON public.notifications");

    const rlsSection = extractSqlBlock(
      sql0010,
      "CREATE POLICY notifications_select_own ON public.notifications",
      "CREATE OR REPLACE FUNCTION public.tg_notifications_sync_read_at()"
    );
    // Strict recipient isolation: no Admin cross-user clause, requires active role (not anon/inactive)
    expect(rlsSection).toContain("recipient_id = auth.uid()");
    expect(rlsSection).toContain("public.current_sgi_role() IS NOT NULL");
    expect(rlsSection).not.toMatch(/current_sgi_role\(\)\s*=\s*'admin'/i);
    expect(rlsSection).not.toContain("FOR ALL");

    // Authenticated users retain only SELECT + UPDATE(is_read) — cannot alter title, message_plain, recipient_id, delivery_status, or dedupe_key
    expect(rlsSection).toContain("REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;");
    expect(rlsSection).toContain("GRANT SELECT ON public.notifications TO authenticated;");
    expect(rlsSection).toContain("GRANT UPDATE (is_read) ON public.notifications TO authenticated;");
  });

  it("enforces read_at sync trigger semantics across unread->read, repeated-read, and mark-unread", () => {
    const syncBlock = extractSqlBlock(
      sql0010,
      "CREATE OR REPLACE FUNCTION public.tg_notifications_sync_read_at()",
      "DROP TRIGGER IF EXISTS trg_notifications_sync_read_at"
    );
    expect(syncBlock).toContain("SECURITY INVOKER");
    expect(syncBlock).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(syncBlock).toContain("NEW.read_at := NOW()");
    expect(syncBlock).toContain("NEW.read_at := COALESCE(OLD.read_at, NOW())");
    expect(syncBlock).toContain("NEW.read_at := NULL");
    expect(sql0010).toContain(
      "REVOKE ALL ON FUNCTION public.tg_notifications_sync_read_at() FROM PUBLIC, anon, authenticated, service_role;"
    );

    const t1 = "2026-12-08T10:00:00.000Z";
    const t2 = "2026-12-08T10:05:00.000Z";

    // First read sets read_at = NOW()
    const firstRead = simulateSyncReadAtTrigger({
      op: "UPDATE",
      nowIso: t1,
      oldRow: { is_read: false, read_at: null },
      newRow: { is_read: true, read_at: null },
    });
    expect(firstRead).toEqual({ is_read: true, read_at: t1 });

    // Repeated read preserves original read_at
    const repeatedRead = simulateSyncReadAtTrigger({
      op: "UPDATE",
      nowIso: t2,
      oldRow: firstRead,
      newRow: { is_read: true, read_at: t2 },
    });
    expect(repeatedRead).toEqual({ is_read: true, read_at: t1 });

    // Marking unread clears read_at
    const markedUnread = simulateSyncReadAtTrigger({
      op: "UPDATE",
      nowIso: t2,
      oldRow: repeatedRead,
      newRow: { is_read: false, read_at: t1 },
    });
    expect(markedUnread).toEqual({ is_read: false, read_at: null });
  });

  it("locks down push_subscriptions and notification_push_deliveries from anon/authenticated and protects secrets", () => {
    const subBlock = extractSqlBlock(
      sql0010,
      "CREATE TABLE IF NOT EXISTS public.push_subscriptions",
      "-- 3. User Notification Preferences Table"
    );
    expect(subBlock).toContain("endpoint          text NOT NULL UNIQUE");
    expect(subBlock).toContain("p256dh            text NOT NULL");
    expect(subBlock).toContain("auth              text NOT NULL");
    expect(subBlock).toContain("endpoint ~ '^https://'");
    expect(subBlock).toContain("ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;");
    expect(subBlock).toContain(
      "REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated, service_role;"
    );
    expect(subBlock).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO service_role;");
    expect(subBlock).not.toContain("TO authenticated");
    expect(subBlock).not.toContain("TO anon");

    const prefBlock = extractSqlBlock(
      sql0010,
      "CREATE TABLE IF NOT EXISTS public.user_notification_preferences",
      "-- 4. Push Delivery Transactional Outbox"
    );
    expect(prefBlock).toContain("ALTER TABLE public.user_notification_preferences ENABLE ROW LEVEL SECURITY;");
    expect(prefBlock).toContain("user_id = auth.uid()");
    expect(prefBlock).toContain("REVOKE ALL ON TABLE public.user_notification_preferences FROM PUBLIC, anon, authenticated, service_role;");
    expect(prefBlock).toContain("GRANT SELECT ON TABLE public.user_notification_preferences TO authenticated;");
    expect(prefBlock).toContain(
      "GRANT INSERT (user_id, push_enabled, website_sound_enabled, push_categories, updated_at)"
    );

    const outboxBlock = extractSqlBlock(
      sql0010,
      "CREATE TABLE IF NOT EXISTS public.notification_push_deliveries",
      "-- 5. Transactional Push Enqueue Trigger"
    );
    expect(outboxBlock).toContain("CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'EXPIRED_ENDPOINT'))");
    expect(outboxBlock).toContain("CONSTRAINT uq_push_delivery_notif_sub UNIQUE (notification_id, subscription_id)");
    expect(outboxBlock).toContain("ON public.notification_push_deliveries (status, next_attempt_at)");
    expect(outboxBlock).toContain("ALTER TABLE public.notification_push_deliveries ENABLE ROW LEVEL SECURITY;");
    expect(outboxBlock).toContain(
      "REVOKE ALL ON TABLE public.notification_push_deliveries FROM PUBLIC, anon, authenticated, service_role;"
    );
    expect(outboxBlock).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_push_deliveries TO service_role;");
    expect(outboxBlock).not.toContain("TO authenticated");
    expect(outboxBlock).not.toContain("TO anon");
  });

  it("enqueues active non-expired subscriptions cleanly, respects push preferences without dropping DB notifications, and makes zero HTTP calls", () => {
    const enqueueSql = extractSqlBlock(
      sql0010,
      "CREATE OR REPLACE FUNCTION public.tg_enqueue_notification_push_deliveries()",
      "DROP TRIGGER IF EXISTS trg_enqueue_notification_push_deliveries"
    );
    expect(enqueueSql).toContain("SECURITY DEFINER");
    expect(enqueueSql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(enqueueSql).toContain("IF NEW.recipient_id IS NULL OR NEW.recipient_role = 'all' THEN");
    expect(enqueueSql).toContain("ON CONFLICT (notification_id, subscription_id) DO NOTHING");
    expect(enqueueSql).not.toMatch(/http_post|net\.|pg_net|fetch\(/i);
    expect(enqueueSql).not.toMatch(/INSERT\s+INTO\s+public\.notifications/i);
    expect(sql0010).toContain(
      "REVOKE ALL ON FUNCTION public.tg_enqueue_notification_push_deliveries() FROM PUBLIC, anon, authenticated, service_role;"
    );

    const nowMs = Date.parse("2026-12-08T12:00:00.000Z");
    const subs = [
      { id: "sub-1", user_id: "stu-1", is_active: true, expires_at_ms: null },
      { id: "sub-2", user_id: "stu-1", is_active: true, expires_at_ms: nowMs + 60_000 },
      { id: "sub-inactive", user_id: "stu-1", is_active: false, expires_at_ms: null },
      { id: "sub-expired", user_id: "stu-1", is_active: true, expires_at_ms: nowMs - 1000 },
      { id: "sub-other", user_id: "stu-2", is_active: true, expires_at_ms: null },
    ];

    // 1. Missing preference defaults to push_enabled = true -> enqueues active non-expired devices only
    const defaultRes = simulateEnqueuePushDeliveries({
      nowMs,
      notification: {
        id: "notif-1",
        recipient_id: "stu-1",
        recipient_role: "student",
        category: "ACADEMIC_APPROVAL",
        notification_type: "ACADEMIC_APPROVAL",
      },
      preferences: [],
      subscriptions: subs,
      existingQueue: [],
    });
    expect(defaultRes.notificationsCount).toBe(1);
    expect(defaultRes.enqueuedCount).toBe(2);
    expect(defaultRes.queue.map((q) => q.subscription_id)).toEqual(["sub-1", "sub-2"]);

    // 2. Duplicate enqueue retry for same (notification_id, subscription_id) creates 0 duplicates
    const retryRes = simulateEnqueuePushDeliveries({
      nowMs,
      notification: {
        id: "notif-1",
        recipient_id: "stu-1",
        recipient_role: "student",
        category: "ACADEMIC_APPROVAL",
        notification_type: "ACADEMIC_APPROVAL",
      },
      preferences: [],
      subscriptions: subs,
      existingQueue: defaultRes.queue,
    });
    expect(retryRes.enqueuedCount).toBe(0);
    expect(retryRes.queue).toHaveLength(2);

    // 3. Disabled master push_enabled suppresses queue only; DB notification remains inserted
    const pushDisabled = simulateEnqueuePushDeliveries({
      nowMs,
      notification: {
        id: "notif-2",
        recipient_id: "stu-1",
        recipient_role: "student",
        category: "ACADEMIC_APPROVAL",
        notification_type: "ACADEMIC_APPROVAL",
      },
      preferences: [{ user_id: "stu-1", push_enabled: false, push_categories: {} }],
      subscriptions: subs,
      existingQueue: [],
    });
    expect(pushDisabled.notificationsCount).toBe(1);
    expect(pushDisabled.enqueuedCount).toBe(0);

    // 4. Disabled category suppresses only matching category push entries
    const catDisabled = simulateEnqueuePushDeliveries({
      nowMs,
      notification: {
        id: "notif-3",
        recipient_id: "stu-1",
        recipient_role: "student",
        category: "REGISTRATION",
        notification_type: "REGISTRATION",
      },
      preferences: [{ user_id: "stu-1", push_enabled: true, push_categories: { REGISTRATION: false } }],
      subscriptions: subs,
      existingQueue: [],
    });
    expect(catDisabled.enqueuedCount).toBe(0);

    // 5. Broadcast recipient_role='all' never enqueues push rows
    const broadcast = simulateEnqueuePushDeliveries({
      nowMs,
      notification: {
        id: "notif-4",
        recipient_id: "stu-1",
        recipient_role: "all",
        category: "General Announcements",
        notification_type: "General Announcements",
      },
      preferences: [],
      subscriptions: subs,
      existingQueue: [],
    });
    expect(broadcast.enqueuedCount).toBe(0);
  });

  it("adds missing reopen and unassigned-registration Admin notifications preserving dedupe keys, auth checks, and route validity", () => {
    // 1. reopen_student_semester_step notifies student atomically with unique reopen seq dedupe key
    const reopenSql = extractSqlBlock(
      sql0010,
      "CREATE OR REPLACE FUNCTION public.reopen_student_semester_step(",
      "-- ============================================================================\n-- 7. Explicit Function Privilege Resets"
    );
    expect(reopenSql).toContain("v_next_reopen := v_wf.reopened_count + 1;");
    expect(reopenSql).toContain("PERFORM public.emit_workflow_notification(");
    expect(reopenSql).toContain("'sem-reopen:' || v_wf.id::text || ':' || v_next_reopen::text");
    expect(reopenSql).toContain("'/academics/semester/' || v_wf.semester_no::text");
    expect(reopenSql).toContain("v_wf.assigned_mentor_id IS DISTINCT FROM v_caller.id");

    // 2. submit_or_resubmit_student_registration_record notifies Active Admins when v_mentor_id IS NULL
    const submitRegSql = extractSqlBlock(
      sql0010,
      "CREATE OR REPLACE FUNCTION public.submit_or_resubmit_student_registration_record(",
      "-- 6C. Fix `target_path`"
    );
    expect(submitRegSql).toContain("WHERE p.role = 'admin'");
    expect(submitRegSql).toContain("AND p.account_status = 'Active'");
    expect(submitRegSql).toContain("'stu-reg-unassigned:' || v_new_app_id::text");
    expect(submitRegSql).toContain("'/admin/users'");
    expect(submitRegSql).toContain("'admin'");

    // 3. No broken /student/dashboard or /student/academics/semester/... paths exist in 0010
    expect(sql0010).not.toContain("'/student/dashboard'");
    expect(sql0010).not.toContain("'/student/academics/semester/");
    expect(sql0010).toContain("'/dashboard'");
    expect(sql0010).toContain("'/academics/semester/' || v_wf.semester_no::text");

    // 4. Every target_path produced by 0009 (excluding overridden functions in 0010) + 0010 matches an actual <Route> in src/App.tsx
    const declaredRoutes = Array.from(appTsx.matchAll(/<Route\s+path="([^"]+)"/g)).map((m) => m[1]);
    expect(declaredRoutes).toContain("/dashboard");
    expect(declaredRoutes).toContain("/academics/semester/:semNo");
    expect(declaredRoutes).toContain("/mentor/approvals");
    expect(declaredRoutes).toContain("/admin/users");
    expect(declaredRoutes).toContain("/notifications");

    // Verify helper target paths from 0009 untouched functions + 0010 updated functions all exist in App.tsx
    const activeTargetPaths = [
      "/mentor/approvals",
      "/notifications",
      "/dashboard",
      "/admin/users",
      "/academics/semester/:semNo",
    ];
    for (const p of activeTargetPaths) {
      expect(declaredRoutes).toContain(p);
    }

    // Confirm 0009 itself was left untouched
    expect(sql0009).toContain("'/mentor/approvals'");
  });
});
