import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NotificationsMenu } from "@/components/layout/NotificationsMenu";
import { MockAuthProvider } from "@/context/MockAuthContext";
import {
  NotificationContext,
  NotificationProvider,
  getNotificationSessionIdentityKey,
} from "@/context/NotificationContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { NotificationsPage } from "@/features/student/notifications/NotificationsPage";
import {
  createLiveNotificationController,
  isAuthorizedLiveNotificationSession,
} from "@/services/notificationController";
import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  compareNotificationsDesc,
  fetchNotificationsPage,
  fetchUserNotificationPreferences,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  reconcileNotificationLists,
  saveUserNotificationPreferences,
  validateInternalNotificationTargetPath,
} from "@/services/notificationService";
import type { MockUserSession } from "@/types/sgi";
import {
  handleAdminInstitutionOps,
  resolveAnnouncementNotificationTargetPath,
} from "../../supabase/functions/admin-institution-ops/handler";
import type { SupabaseAdminLike } from "../../supabase/functions/_shared/security";

interface SimDbNotificationRow {
  id: string;
  recipient_id: string | null;
  recipient_role: "student" | "mentor" | "admin" | "all";
  title: string;
  message_plain: string;
  category: string;
  target_path: string;
  attachment_name: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
  notification_type: string;
  related_record_id: string | null;
  dedupe_key: string | null;
  delivery_status: string;
}

interface SimDbPrefRow {
  user_id: string;
  push_enabled: boolean;
  website_sound_enabled: boolean;
  push_categories: Record<string, boolean>;
  updated_at: string;
}

/**
 * Mock boundary simulating Supabase PostgREST + Realtime + Migration 0010 RLS/column grants/triggers.
 * Tests against this mock prove client-side behavior only, NOT live PostgreSQL execution.
 */
function createNotificationMockSupabase(options: {
  authUserId: string;
  authAccountStatus?: "Active" | "Pending" | "Inactive" | "Suspended";
  initialNotifications?: SimDbNotificationRow[];
  initialPreferences?: SimDbPrefRow[];
  failSelectError?: string | null;
  failUpdateError?: string | null;
  failPrefSaveError?: string | null;
  failPrefInsertError?: { code?: string; message: string } | null;
  simulateConcurrentPrefInsertRow?: SimDbPrefRow | null;
  fetchDelayMs?: number;
}) {
  let notifications = [...(options.initialNotifications ?? [])];
  let preferences = [...(options.initialPreferences ?? [])];
  const authStatus = options.authAccountStatus ?? "Active";
  let concurrentPrefConflictInjected = false;

  const recordedOperations: Array<{
    table: string;
    op: "select" | "update" | "upsert" | "insert" | "delete";
    payload?: Record<string, unknown>;
  }> = [];

  const listeners: Record<"INSERT" | "UPDATE", Array<(payload: { new: Record<string, unknown> }) => void>> = {
    INSERT: [],
    UPDATE: [],
  };
  let statusHandler: ((status: string) => void) | null = null;
  let channelCreateCount = 0;
  const removedChannels: unknown[] = [];

  const isRlsAllowedUser = () => Boolean(options.authUserId) && authStatus === "Active";

  const makeQueryBuilder = (table: string) => {
    const filters: Array<{ col: string; val: unknown }> = [];
    let selectHead = false;
    let wantCount = false;
    const orderSpecs: Array<{ col: string; ascending: boolean }> = [];
    let rangeWindow: [number, number] | null = null;
    let op: "select" | "update" | "upsert" | "insert" = "select";
    let updatePayload: Record<string, unknown> | null = null;
    let expectSingle: "single" | "maybeSingle" | null = null;

    const execute = async (): Promise<{
      data: unknown;
      count?: number | null;
      error: { code?: string; message: string } | null;
    }> => {
      // Capture MVCC-like SELECT snapshot before simulated async latency
      const snapshotNotifications = [...notifications];
      if (options.fetchDelayMs && options.fetchDelayMs > 0) {
        await new Promise((r) => setTimeout(r, options.fetchDelayMs));
      }

      if (table === "notifications") {
        if (op === "select") {
          recordedOperations.push({ table, op: "select" });
          if (options.failSelectError) {
            return { data: null, error: { message: options.failSelectError } };
          }
          // Enforce Migration 0010 RLS: own rows + active account_status only (never Admin bypass)
          let rows = isRlsAllowedUser()
            ? snapshotNotifications.filter((r) => r.recipient_id === options.authUserId)
            : [];

          for (const f of filters) {
            rows = rows.filter((r) => (r as unknown as Record<string, unknown>)[f.col] === f.val);
          }

          if (orderSpecs.length > 0) {
            rows = [...rows].sort((a, b) => {
              for (const spec of orderSpecs) {
                const av = String((a as unknown as Record<string, unknown>)[spec.col] ?? "");
                const bv = String((b as unknown as Record<string, unknown>)[spec.col] ?? "");
                if (av !== bv) {
                  return spec.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
                }
              }
              return 0;
            });
          }

          const total = rows.length;
          if (selectHead) {
            return { data: null, count: wantCount ? total : null, error: null };
          }
          if (rangeWindow) {
            rows = rows.slice(rangeWindow[0], rangeWindow[1] + 1);
          }
          if (expectSingle === "maybeSingle") {
            return { data: rows[0] ?? null, error: null };
          }
          return { data: rows, count: wantCount ? total : null, error: null };
        }

        if (op === "update" && updatePayload) {
          recordedOperations.push({ table, op: "update", payload: { ...updatePayload } });
          if (options.failUpdateError) {
            return { data: null, error: { message: options.failUpdateError } };
          }
          const keys = Object.keys(updatePayload);
          if (keys.some((k) => k !== "is_read")) {
            return {
              data: null,
              error: {
                message: `permission denied for table notifications (column grant only permits is_read, got: ${keys.join(", ")})`,
              },
            };
          }
          if (!isRlsAllowedUser()) {
            return { data: expectSingle ? null : [], error: null };
          }

          const nowIso = "2026-12-08T14:00:00.000Z";
          const updated: SimDbNotificationRow[] = [];
          notifications = notifications.map((row) => {
            if (row.recipient_id !== options.authUserId) return row;
            const matches = filters.every(
              (f) => (row as unknown as Record<string, unknown>)[f.col] === f.val
            );
            if (!matches) return row;

            const nextIsRead = Boolean(updatePayload!.is_read);
            // Mirrors tg_notifications_sync_read_at()
            const nextReadAt = nextIsRead
              ? row.is_read
                ? row.read_at ?? nowIso
                : nowIso
              : null;
            const nextRow: SimDbNotificationRow = {
              ...row,
              is_read: nextIsRead,
              read_at: nextReadAt,
            };
            updated.push(nextRow);
            return nextRow;
          });

          if (expectSingle === "maybeSingle") {
            return { data: updated[0] ?? null, error: null };
          }
          return { data: updated, error: null };
        }
      }

      if (table === "user_notification_preferences") {
        const PERMITTED_PREF_INSERT_COLS = new Set([
          "user_id",
          "push_enabled",
          "website_sound_enabled",
          "push_categories",
          "updated_at",
        ]);
        const PERMITTED_PREF_UPDATE_COLS = new Set([
          "push_enabled",
          "website_sound_enabled",
          "push_categories",
          "updated_at",
        ]);

        if (op === "select") {
          recordedOperations.push({ table, op: "select" });
          const row = isRlsAllowedUser()
            ? preferences.find((p) =>
                filters.every(
                  (f) => (p as unknown as Record<string, unknown>)[f.col] === f.val
                )
              ) ?? null
            : null;
          return { data: row, error: null };
        }

        if (op === "upsert" && updatePayload) {
          recordedOperations.push({ table, op: "upsert", payload: { ...updatePayload } });
          return {
            data: null,
            error: {
              code: "42501",
              message:
                "permission denied for table user_notification_preferences (upsert attempts DO UPDATE on user_id without GRANT UPDATE)",
            },
          };
        }

        if (op === "update" && updatePayload) {
          recordedOperations.push({ table, op: "update", payload: { ...updatePayload } });
          if (options.failPrefSaveError) {
            return { data: null, error: { message: options.failPrefSaveError } };
          }
          // Strictly enforce Migration 0010:186 GRANT UPDATE (user_id and created_at forbidden)
          const badCols = Object.keys(updatePayload).filter(
            (k) => !PERMITTED_PREF_UPDATE_COLS.has(k)
          );
          if (badCols.length > 0) {
            return {
              data: null,
              error: {
                code: "42501",
                message: `permission denied for column(s) [${badCols.join(", ")}] on user_notification_preferences UPDATE`,
              },
            };
          }
          if (!isRlsAllowedUser()) {
            return { data: expectSingle === "maybeSingle" ? null : [], error: null };
          }

          const targetIdx = preferences.findIndex((p) =>
            filters.every(
              (f) => (p as unknown as Record<string, unknown>)[f.col] === f.val
            )
          );
          if (targetIdx < 0) {
            return { data: expectSingle === "maybeSingle" ? null : [], error: null };
          }
          const updatedRow: SimDbPrefRow = {
            ...preferences[targetIdx],
            push_enabled: Boolean(updatePayload.push_enabled),
            website_sound_enabled: Boolean(updatePayload.website_sound_enabled),
            push_categories: {
              ...((updatePayload.push_categories as Record<string, boolean>) ?? {}),
            },
            updated_at: String(updatePayload.updated_at),
          };
          preferences[targetIdx] = updatedRow;
          return { data: updatedRow, error: null };
        }

        if (op === "insert" && updatePayload) {
          recordedOperations.push({ table, op: "insert", payload: { ...updatePayload } });
          if (options.failPrefSaveError) {
            return { data: null, error: { message: options.failPrefSaveError } };
          }
          if (options.failPrefInsertError) {
            return { data: null, error: options.failPrefInsertError };
          }
          const badCols = Object.keys(updatePayload).filter(
            (k) => !PERMITTED_PREF_INSERT_COLS.has(k)
          );
          if (badCols.length > 0) {
            return {
              data: null,
              error: {
                code: "42501",
                message: `permission denied for column(s) [${badCols.join(", ")}] on user_notification_preferences INSERT`,
              },
            };
          }
          if (!isRlsAllowedUser() || updatePayload.user_id !== options.authUserId) {
            return {
              data: null,
              error: {
                code: "42501",
                message: "new row violates row-level security policy for user_notification_preferences",
              },
            };
          }
          if (options.simulateConcurrentPrefInsertRow && !concurrentPrefConflictInjected) {
            concurrentPrefConflictInjected = true;
            preferences.push(options.simulateConcurrentPrefInsertRow);
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "user_notification_preferences_pkey"',
              },
            };
          }
          if (preferences.some((p) => p.user_id === updatePayload!.user_id)) {
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "user_notification_preferences_pkey"',
              },
            };
          }
          const nextRow: SimDbPrefRow = {
            user_id: String(updatePayload.user_id),
            push_enabled: Boolean(updatePayload.push_enabled),
            website_sound_enabled: Boolean(updatePayload.website_sound_enabled),
            push_categories: {
              ...((updatePayload.push_categories as Record<string, boolean>) ?? {}),
            },
            updated_at: String(updatePayload.updated_at),
          };
          preferences.push(nextRow);
          return { data: nextRow, error: null };
        }
      }

      return { data: null, error: { message: `Unexpected table/operation: ${table}/${op}` } };
    };

    const builder: any = {
      select(_cols: string, opts?: { count?: string; head?: boolean }) {
        if (opts?.count === "exact") wantCount = true;
        if (opts?.head) selectHead = true;
        return builder;
      },
      update(payload: Record<string, unknown>) {
        op = "update";
        updatePayload = payload;
        return builder;
      },
      upsert(payload: Record<string, unknown>) {
        op = "upsert";
        updatePayload = payload;
        return builder;
      },
      insert(payload: Record<string, unknown>) {
        if (table === "user_notification_preferences") {
          op = "insert";
          updatePayload = payload;
          return builder;
        }
        recordedOperations.push({ table, op: "insert", payload });
        return Promise.resolve({
          data: null,
          error: { message: `permission denied for table ${table}` },
        });
      },
      delete() {
        recordedOperations.push({ table, op: "delete" });
        return {
          eq: () =>
            Promise.resolve({
              data: null,
              error: { message: `permission denied for table ${table}` },
            }),
        };
      },
      eq(col: string, val: unknown) {
        filters.push({ col, val });
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderSpecs.push({ col, ascending: opts?.ascending !== false });
        return builder;
      },
      range(from: number, to: number) {
        rangeWindow = [from, to];
        return builder;
      },
      maybeSingle() {
        expectSingle = "maybeSingle";
        return execute();
      },
      single() {
        expectSingle = "single";
        return execute();
      },
      then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
        return execute().then(resolve, reject);
      },
    };

    return builder;
  };

  const mockChannel = {
    on(
      _type: string,
      filter: { table: string; event: string },
      handler: (payload: { new: Record<string, unknown> }) => void
    ) {
      if (filter.table === "notifications" && (filter.event === "INSERT" || filter.event === "UPDATE")) {
        listeners[filter.event].push(handler);
      }
      return mockChannel;
    },
    subscribe(cb: (status: string) => void) {
      statusHandler = cb;
      cb("SUBSCRIBED");
      return mockChannel;
    },
  };

  const client = {
    from: (table: string) => makeQueryBuilder(table),
    channel: (_name: string) => {
      channelCreateCount += 1;
      return mockChannel;
    },
    removeChannel: vi.fn(async (ch: unknown) => {
      removedChannels.push(ch);
      return "ok";
    }),
  } as unknown as SupabaseClient;

  return {
    client,
    recordedOperations,
    getChannelCreateCount: () => channelCreateCount,
    removedChannels,
    getNotifications: () => notifications,
    emitRealtimeInsert: (row: SimDbNotificationRow) => {
      if (!notifications.some((r) => r.id === row.id)) {
        notifications = [row, ...notifications];
      }
      for (const h of listeners.INSERT) h({ new: row as unknown as Record<string, unknown> });
    },
    emitRealtimeUpdate: (row: SimDbNotificationRow) => {
      notifications = notifications.map((r) => (r.id === row.id ? row : r));
      for (const h of listeners.UPDATE) h({ new: row as unknown as Record<string, unknown> });
    },
    emitStatus: (status: string) => {
      statusHandler?.(status);
    },
  };
}

function makeRow(overrides: Partial<SimDbNotificationRow> & { id: string }): SimDbNotificationRow {
  return {
    recipient_id: "stu-1",
    recipient_role: "student",
    title: `Notification ${overrides.id}`,
    message_plain: `Details for ${overrides.id}`,
    category: "ACADEMIC_APPROVAL",
    target_path: "/academics/semester/5",
    attachment_name: null,
    is_read: false,
    read_at: null,
    created_at: "2026-12-08T10:00:00.000Z",
    notification_type: "ACADEMIC_APPROVAL",
    related_record_id: "req-1",
    dedupe_key: `key:${overrides.id}`,
    delivery_status: "DELIVERED",
    ...overrides,
  };
}

const STUDENT_SESSION: MockUserSession = {
  role: "student",
  identifier: "22CSE048",
  name: "Aarav Karthik",
  department: "CSE",
  batch: "11TCS20",
  authMode: "supabase",
  userId: "stu-1",
  accountStatus: "Active",
};

const ADMIN_SESSION: MockUserSession = {
  role: "admin",
  identifier: "ADMIN-001",
  name: "Academic Operations Lead",
  department: "Administration",
  batch: "All",
  authMode: "supabase",
  userId: "adm-1",
  accountStatus: "Active",
};

describe("Stage 2 — Live Website Notification Integration (Mocked Supabase Boundary)", () => {
  it("fetches only the authenticated active user's notifications with deterministic ordering and server pagination", async () => {
    const dbRows: SimDbNotificationRow[] = [
      makeRow({ id: "n-tie-a", created_at: "2026-12-08T11:00:00.000Z", is_read: false }),
      makeRow({ id: "n-tie-z", created_at: "2026-12-08T11:00:00.000Z", is_read: true, read_at: "2026-12-08T11:05:00.000Z" }),
      makeRow({ id: "n-oldest", created_at: "2026-12-08T09:00:00.000Z", is_read: false }),
      makeRow({ id: "n-other-user", recipient_id: "stu-2", created_at: "2026-12-08T12:00:00.000Z", is_read: false }),
    ];

    // Admin cannot fetch stu-1's private rows under RLS
    const adminMock = createNotificationMockSupabase({
      authUserId: "adm-1",
      initialNotifications: dbRows,
    });
    const adminPage = await fetchNotificationsPage({
      client: adminMock.client,
      userId: "adm-1",
      offset: 0,
      limit: 10,
    });
    expect(adminPage.items).toHaveLength(0);
    expect(adminPage.unreadCount).toBe(0);

    // Inactive/Pending/Suspended account yields zero access
    for (const status of ["Pending", "Inactive", "Suspended"] as const) {
      expect(
        isAuthorizedLiveNotificationSession({
          ...STUDENT_SESSION,
          accountStatus: status,
        })
      ).toBe(false);

      const suspendedMock = createNotificationMockSupabase({
        authUserId: "stu-1",
        authAccountStatus: status,
        initialNotifications: dbRows,
      });
      const res = await fetchNotificationsPage({
        client: suspendedMock.client,
        userId: "stu-1",
        offset: 0,
        limit: 10,
      });
      expect(res.items).toHaveLength(0);
    }

    // Active student paginated fetch + deterministic tie-breaker (created_at DESC, id DESC)
    const stuMock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialNotifications: dbRows,
    });
    const p1 = await fetchNotificationsPage({
      client: stuMock.client,
      userId: "stu-1",
      offset: 0,
      limit: 2,
    });
    expect(p1.totalCount).toBe(3);
    expect(p1.unreadCount).toBe(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.items.map((n) => n.id)).toEqual(["n-tie-z", "n-tie-a"]);

    const p2 = await fetchNotificationsPage({
      client: stuMock.client,
      userId: "stu-1",
      offset: 2,
      limit: 2,
    });
    expect(p2.hasMore).toBe(false);
    expect(p2.items.map((n) => n.id)).toEqual(["n-oldest"]);

    const merged = reconcileNotificationLists(p1.items, p2.items);
    expect(merged.map((n) => n.id)).toEqual(["n-tie-z", "n-tie-a", "n-oldest"]);
    expect([...merged].sort(compareNotificationsDesc).map((n) => n.id)).toEqual([
      "n-tie-z",
      "n-tie-a",
      "n-oldest",
    ]);
  });

  it("marks one or all notifications read using ONLY is_read, tracks trigger read_at, and rolls back on failure", async () => {
    const dbRows: SimDbNotificationRow[] = [
      makeRow({ id: "n1", created_at: "2026-12-08T10:02:00.000Z", is_read: false }),
      makeRow({ id: "n2", created_at: "2026-12-08T10:01:00.000Z", is_read: false }),
      makeRow({ id: "n3", created_at: "2026-12-08T10:00:00.000Z", is_read: true, read_at: "2026-12-08T10:00:30.000Z" }),
    ];

    const mock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialNotifications: dbRows,
    });
    const controller = createLiveNotificationController({ pageSize: 10 });
    await controller.setSession({ session: STUDENT_SESSION, client: mock.client });

    expect(controller.getState().unreadCount).toBe(2);

    // Mark single read -> payload contains ONLY { is_read: true }, never read_at
    const okOne = await controller.markRead("n1");
    expect(okOne).toBe(true);
    const updateOp = mock.recordedOperations.find((op) => op.op === "update");
    expect(updateOp?.payload).toEqual({ is_read: true });
    expect(updateOp?.payload).not.toHaveProperty("read_at");
    expect(
      mock.recordedOperations.some((op) => op.op === "insert" || op.op === "delete" || op.op === "upsert")
    ).toBe(false);

    const updatedN1 = controller.getState().items.find((n) => n.id === "n1");
    expect(updatedN1?.read).toBe(true);
    expect(updatedN1?.readAt).toBe("2026-12-08T14:00:00.000Z");
    expect(controller.getState().unreadCount).toBe(1);

    // Mark all read
    const okAll = await controller.markAllRead();
    expect(okAll).toBe(true);
    expect(controller.getState().unreadCount).toBe(0);
    expect(controller.getState().items.every((n) => n.read)).toBe(true);
    // Original read_at on already-read n3 preserved
    expect(controller.getState().items.find((n) => n.id === "n3")?.readAt).toBe(
      "2026-12-08T10:00:30.000Z"
    );

    // Failure rollback check
    const failingMock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialNotifications: [makeRow({ id: "nf1", is_read: false })],
      failUpdateError: "network timeout",
    });
    await controller.setSession({ session: STUDENT_SESSION, client: failingMock.client });
    expect(controller.getState().unreadCount).toBe(1);

    const markSingleFail = await controller.markRead("nf1");
    expect(markSingleFail).toBe(false);
    expect(controller.getState().unreadCount).toBe(1);
    expect(controller.getState().items[0].read).toBe(false);
    expect(controller.getState().actionError).toMatch(/network timeout/i);

    const markAllFail = await controller.markAllRead();
    expect(markAllFail).toBe(false);
    expect(controller.getState().unreadCount).toBe(1);
    expect(controller.getState().items[0].read).toBe(false);

    // Direct helper verification: attempting to update anything beyond is_read is rejected by mock grants
    expect(
      await markNotificationAsRead({ client: mock.client, userId: "stu-1", notificationId: "missing" })
    ).toBeNull();
    expect(
      await markAllNotificationsAsRead({ client: mock.client, userId: "stu-1" })
    ).toEqual([]);

    controller.dispose();
  });

  it("reconciles Realtime INSERT/UPDATE without duplicates, triggers resync on reconnect, and respects website sound preference safely", async () => {
    const soundCalls: string[] = [];
    const soundPlayer = vi.fn(async () => {
      soundCalls.push("played");
      return "blocked" as const; // Simulate browser autoplay blocking without breaking notifications
    });

    const mock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialNotifications: [makeRow({ id: "n-init", is_read: false })],
      initialPreferences: [
        {
          user_id: "stu-1",
          push_enabled: true,
          website_sound_enabled: true,
          push_categories: { REGISTRATION: false },
          updated_at: "2026-12-08T08:00:00.000Z",
        },
      ],
    });

    const controller = createLiveNotificationController({ pageSize: 10, soundPlayer });
    await controller.setSession({ session: STUDENT_SESSION, client: mock.client });

    // Initial bulk fetch should NOT fire sound
    expect(soundPlayer).toHaveBeenCalledTimes(0);
    expect(controller.getState().realtimeStatus).toBe("connected");

    // Realtime INSERT for even a push-disabled category (REGISTRATION) MUST still appear in-app
    const rtNew = makeRow({
      id: "n-rt-1",
      category: "REGISTRATION",
      notification_type: "REGISTRATION",
      created_at: "2026-12-08T12:00:00.000Z",
      is_read: false,
    });
    mock.emitRealtimeInsert(rtNew);
    // Duplicate Realtime INSERT with same ID must not double-count
    mock.emitRealtimeInsert(rtNew);

    expect(controller.getState().items.map((n) => n.id)).toEqual(["n-rt-1", "n-init"]);
    expect(controller.getState().totalCount).toBe(2);
    expect(controller.getState().unreadCount).toBe(2);
    expect(soundPlayer).toHaveBeenCalledTimes(1);

    // Realtime UPDATE (another tab marked read) decrements unreadCount and does NOT fire sound
    mock.emitRealtimeUpdate({
      ...rtNew,
      is_read: true,
      read_at: "2026-12-08T12:01:00.000Z",
    });
    expect(controller.getState().unreadCount).toBe(1);
    expect(controller.getState().items[0].readAt).toBe("2026-12-08T12:01:00.000Z");
    expect(soundPlayer).toHaveBeenCalledTimes(1);

    // Disable sound preference -> new INSERT stays silent
    await controller.savePreferences({
      pushEnabled: true,
      websiteSoundEnabled: false,
      pushCategories: { REGISTRATION: false },
      nowIso: "2026-12-08T12:02:00.000Z",
    });
    mock.emitRealtimeInsert(
      makeRow({
        id: "n-rt-2",
        created_at: "2026-12-08T12:03:00.000Z",
        is_read: false,
      })
    );
    expect(soundPlayer).toHaveBeenCalledTimes(1);
    expect(controller.getState().unreadCount).toBe(2);

    // Channel error -> fallback status + authoritative resync on reconnect
    const selectCountBefore = mock.recordedOperations.filter((o) => o.op === "select").length;
    mock.emitStatus("CHANNEL_ERROR");
    expect(controller.getState().realtimeStatus).toBe("error");
    mock.emitStatus("SUBSCRIBED");
    await Promise.resolve();
    await Promise.resolve();
    const selectCountAfter = mock.recordedOperations.filter((o) => o.op === "select").length;
    expect(selectCountAfter).toBeGreaterThan(selectCountBefore);

    controller.dispose();
    expect(mock.removedChannels.length).toBeGreaterThanOrEqual(1);
  });

  it("clears state, tears down Realtime, and prevents stale in-flight fetches on logout and account switch", async () => {
    const slowMockA = createNotificationMockSupabase({
      authUserId: "stu-1",
      fetchDelayMs: 40,
      initialNotifications: [
        makeRow({ id: "stu1-secret", recipient_id: "stu-1", title: "Private Student A Alert" }),
      ],
    });
    const fastMockB = createNotificationMockSupabase({
      authUserId: "adm-1",
      fetchDelayMs: 1,
      initialNotifications: [
        makeRow({
          id: "adm1-item",
          recipient_id: "adm-1",
          recipient_role: "admin",
          title: "Admin B Only",
          target_path: "/admin/users",
        }),
      ],
    });

    const controller = createLiveNotificationController({ pageSize: 10 });
    // Start slow load for User A, immediately switch to User B before User A resolves
    const pendingA = controller.setSession({ session: STUDENT_SESSION, client: slowMockA.client });
    const switchB = controller.setSession({ session: ADMIN_SESSION, client: fastMockB.client });
    await Promise.all([pendingA, switchB]);

    // Channel from User A must have been cleaned up and User A's row must NEVER appear in User B
    expect(slowMockA.removedChannels.length).toBe(1);
    expect(controller.getState().items.map((n) => n.id)).toEqual(["adm1-item"]);
    expect(controller.getState().items.some((n) => n.id === "stu1-secret")).toBe(false);

    // Logout must wipe all items, unreadCount, and preferences + remove channel
    await controller.setSession({ session: null, client: fastMockB.client });
    expect(fastMockB.removedChannels.length).toBe(1);
    expect(controller.getState().items).toEqual([]);
    expect(controller.getState().unreadCount).toBe(0);
    expect(controller.getState().preferences).toEqual(DEFAULT_USER_NOTIFICATION_PREFERENCES);
  });

  it("saves preferences via UPDATE-then-INSERT without upsert/user_id-update and handles 23505 race retry once", async () => {
    const mock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialPreferences: [],
    });

    const initial = await fetchUserNotificationPreferences({
      client: mock.client,
      userId: "stu-1",
    });
    expect(initial).toEqual(DEFAULT_USER_NOTIFICATION_PREFERENCES);

    // 1. Initial save when row does not exist: UPDATE (0 rows) -> INSERT permitted cols (never upsert)
    const created = await saveUserNotificationPreferences({
      client: mock.client,
      userId: "stu-1",
      pushEnabled: false,
      websiteSoundEnabled: true,
      pushCategories: { "Attendance Alerts": false, REGISTRATION: true },
      nowIso: "2026-12-08T13:15:00.000Z",
    });
    expect(created.hasPersistedRow).toBe(true);
    expect(created.pushEnabled).toBe(false);
    expect(created.websiteSoundEnabled).toBe(true);
    expect(created.updatedAt).toBe("2026-12-08T13:15:00.000Z");

    expect(mock.recordedOperations.some((op) => op.op === "upsert")).toBe(false);
    const firstUpdate = mock.recordedOperations.find((op) => op.op === "update");
    expect(firstUpdate?.payload).not.toHaveProperty("user_id");
    expect(firstUpdate?.payload).not.toHaveProperty("created_at");
    expect(firstUpdate?.payload?.updated_at).toBe("2026-12-08T13:15:00.000Z");

    const insertOp = mock.recordedOperations.find((op) => op.op === "insert");
    expect(insertOp?.payload).toEqual({
      user_id: "stu-1",
      push_enabled: false,
      website_sound_enabled: true,
      push_categories: { "Attendance Alerts": false, REGISTRATION: true },
      updated_at: "2026-12-08T13:15:00.000Z",
    });
    expect(insertOp?.payload).not.toHaveProperty("created_at");

    // 2. Subsequent update succeeds via single permitted UPDATE (0 inserts)
    const opsBeforeSecondSave = mock.recordedOperations.length;
    const updated = await saveUserNotificationPreferences({
      client: mock.client,
      userId: "stu-1",
      pushEnabled: true,
      websiteSoundEnabled: false,
      pushCategories: { "Attendance Alerts": true, REGISTRATION: false },
      nowIso: "2026-12-08T13:20:00.000Z",
    });
    expect(updated.pushEnabled).toBe(true);
    expect(updated.websiteSoundEnabled).toBe(false);
    const secondOps = mock.recordedOperations.slice(opsBeforeSecondSave);
    expect(secondOps.map((o) => o.op)).toEqual(["update"]);
    expect(secondOps[0].payload).not.toHaveProperty("user_id");

    // 3. Concurrent 23505 unique violation on INSERT retries permitted UPDATE exactly ONCE
    const conflictMock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialPreferences: [],
      simulateConcurrentPrefInsertRow: {
        user_id: "stu-1",
        push_enabled: true,
        website_sound_enabled: false,
        push_categories: {},
        updated_at: "2026-12-08T13:24:00.000Z",
      },
    });
    const resolvedConflict = await saveUserNotificationPreferences({
      client: conflictMock.client,
      userId: "stu-1",
      pushEnabled: false,
      websiteSoundEnabled: true,
      pushCategories: { REGISTRATION: false },
      nowIso: "2026-12-08T13:25:00.000Z",
    });
    expect(resolvedConflict.pushEnabled).toBe(false);
    expect(resolvedConflict.websiteSoundEnabled).toBe(true);
    expect(conflictMock.recordedOperations.map((o) => o.op)).toEqual(["update", "insert", "update"]);

    // 4. Persistent 23505 does NOT loop indefinitely
    const stuckConflictMock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialPreferences: [],
      failPrefInsertError: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    await expect(
      saveUserNotificationPreferences({
        client: stuckConflictMock.client,
        userId: "stu-1",
        pushEnabled: true,
        websiteSoundEnabled: false,
        pushCategories: {},
      })
    ).rejects.toThrow(/concurrent insert conflict/i);
    expect(stuckConflictMock.recordedOperations.map((o) => o.op)).toEqual(["update", "insert", "update"]);

    // 5. Non-23505 error propagates immediately without retry UPDATE
    const hardFailMock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialPreferences: [],
      failPrefInsertError: { code: "42501", message: "row-level security policy violation" },
    });
    await expect(
      saveUserNotificationPreferences({
        client: hardFailMock.client,
        userId: "stu-1",
        pushEnabled: true,
        websiteSoundEnabled: false,
        pushCategories: {},
      })
    ).rejects.toThrow(/row-level security/i);
    expect(hardFailMock.recordedOperations.map((o) => o.op)).toEqual(["update", "insert"]);
  });

  it("enforces fail-closed session authorization across missing, null, non-Active, non-supabase, and missing userId sessions", async () => {
    expect(isAuthorizedLiveNotificationSession(STUDENT_SESSION)).toBe(true);
    expect(isAuthorizedLiveNotificationSession(null)).toBe(false);
    expect(isAuthorizedLiveNotificationSession(undefined)).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, accountStatus: undefined })
    ).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({
        ...STUDENT_SESSION,
        accountStatus: null as unknown as MockUserSession["accountStatus"],
      })
    ).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, accountStatus: "Pending" })
    ).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, accountStatus: "Inactive" })
    ).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, accountStatus: "Suspended" })
    ).toBe(false);
    expect(
      isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, authMode: "local_preview" })
    ).toBe(false);
    expect(isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, userId: undefined })).toBe(
      false
    );
    expect(isAuthorizedLiveNotificationSession({ ...STUDENT_SESSION, userId: "   " })).toBe(false);

    // Controller must refuse to subscribe or load when accountStatus is undefined
    const mock = createNotificationMockSupabase({
      authUserId: "stu-1",
      initialNotifications: [makeRow({ id: "should-not-load" })],
    });
    const controller = createLiveNotificationController({ pageSize: 10 });
    await controller.setSession({
      session: { ...STUDENT_SESSION, accountStatus: undefined },
      client: mock.client,
    });
    expect(controller.getState().isLiveBackendActive).toBe(false);
    expect(controller.getState().items).toEqual([]);
    expect(mock.getChannelCreateCount()).toBe(0);
    controller.dispose();
  });

  it("reconciles initial fetch vs Realtime INSERT/UPDATE races without losing unread counts or duplicating", async () => {
    // Scenario A: Unread INSERT during initial fetch (NOT in fetch snapshot) + off-page unread preserved
    const offPageUnread = [
      makeRow({ id: "old-1", created_at: "2026-12-08T08:01:00.000Z", is_read: false }),
      makeRow({ id: "old-2", created_at: "2026-12-08T08:00:00.000Z", is_read: false }),
    ];
    const onPageUnread = makeRow({ id: "page-1", created_at: "2026-12-08T09:00:00.000Z", is_read: false });
    const mockA = createNotificationMockSupabase({
      authUserId: "stu-1",
      fetchDelayMs: 30,
      initialNotifications: [onPageUnread, ...offPageUnread],
    });
    const ctrlA = createLiveNotificationController({ pageSize: 1 });
    const pendingA = ctrlA.setSession({ session: STUDENT_SESSION, client: mockA.client });

    // Trigger Realtime INSERT while initial fetch hasn't resolved yet (inject via listener only to keep snapshot stale)
    const lateRt = makeRow({
      id: "rt-during-init",
      created_at: "2026-12-08T10:00:00.000Z",
      is_read: false,
    });
    // Wait until subscription attaches, then emit Realtime event before fetch resolves
    await new Promise((r) => setTimeout(r, 5));
    mockA.emitRealtimeInsert(lateRt);
    await pendingA;

    expect(ctrlA.getState().items.map((n) => n.id)).toEqual(["rt-during-init", "page-1"]);
    // Server snapshot saw 3 unread (page-1 + old-1 + old-2) + 1 unseen Realtime insert = 4
    expect(ctrlA.getState().unreadCount).toBe(4);
    ctrlA.dispose();

    // Scenario B: Same INSERT appears in BOTH fetch response AND Realtime -> NO double-count
    const sameRow = makeRow({ id: "both-row", created_at: "2026-12-08T11:00:00.000Z", is_read: false });
    const mockB = createNotificationMockSupabase({
      authUserId: "stu-1",
      fetchDelayMs: 25,
      initialNotifications: [sameRow, ...offPageUnread],
    });
    const ctrlB = createLiveNotificationController({ pageSize: 1 });
    const pendingB = ctrlB.setSession({ session: STUDENT_SESSION, client: mockB.client });
    mockB.emitRealtimeInsert(sameRow);
    await pendingB;

    expect(ctrlB.getState().items.filter((n) => n.id === "both-row")).toHaveLength(1);
    expect(ctrlB.getState().unreadCount).toBe(3); // 1 on-page + 2 off-page, never 4!
    ctrlB.dispose();

    // Scenario C: UPDATE to read & UPDATE to unread during initial fetch win over stale fetch snapshot
    const rowToRead = makeRow({ id: "upd-read", created_at: "2026-12-08T10:05:00.000Z", is_read: false });
    const rowToUnread = makeRow({
      id: "upd-unread",
      created_at: "2026-12-08T10:04:00.000Z",
      is_read: true,
      read_at: "2026-12-08T10:04:10.000Z",
    });
    const mockC = createNotificationMockSupabase({
      authUserId: "stu-1",
      fetchDelayMs: 30,
      initialNotifications: [rowToRead, rowToUnread, ...offPageUnread],
    });
    const ctrlC = createLiveNotificationController({ pageSize: 2 });
    const pendingC = ctrlC.setSession({ session: STUDENT_SESSION, client: mockC.client });
    await new Promise((r) => setTimeout(r, 5));
    mockC.emitRealtimeUpdate({ ...rowToRead, is_read: true, read_at: "2026-12-08T10:06:00.000Z" });
    mockC.emitRealtimeUpdate({ ...rowToUnread, is_read: false, read_at: null });
    await pendingC;

    const mergedRead = ctrlC.getState().items.find((n) => n.id === "upd-read");
    const mergedUnread = ctrlC.getState().items.find((n) => n.id === "upd-unread");
    expect(mergedRead?.read).toBe(true);
    expect(mergedRead?.readAt).toBe("2026-12-08T10:06:00.000Z");
    expect(mergedUnread?.read).toBe(false);
    // Server saw 3 unread -> -1 + 1 = 3 unread
    expect(ctrlC.getState().unreadCount).toBe(3);
    ctrlC.dispose();

    // Scenario D: Notification identity key remains invariant on harmless profile edits,
    // and changes on userId, authMode, accountStatus, role, or logout
    const baseKey = getNotificationSessionIdentityKey(STUDENT_SESSION);
    expect(
      getNotificationSessionIdentityKey({
        ...STUDENT_SESSION,
        name: "Aarav Karthik Updated",
        avatarUrl: "https://cdn.example/avatar.png",
        lastLoginAt: "2026-12-08T18:00:00.000Z",
      })
    ).toBe(baseKey);
    expect(getNotificationSessionIdentityKey({ ...STUDENT_SESSION, userId: "stu-2" })).not.toBe(
      baseKey
    );
    expect(
      getNotificationSessionIdentityKey({ ...STUDENT_SESSION, accountStatus: "Suspended" })
    ).not.toBe(baseKey);
    expect(getNotificationSessionIdentityKey(null)).not.toBe(baseKey);
  });

  it("validates notification target_path strictly against authorized internal routes and blocks external/cross-role redirects", () => {
    // Student valid routes
    expect(validateInternalNotificationTargetPath("/dashboard", "student")).toBe("/dashboard");
    expect(validateInternalNotificationTargetPath("/academics/semester/5", "student")).toBe(
      "/academics/semester/5"
    );
    expect(validateInternalNotificationTargetPath("/attendance", "student")).toBe("/attendance");
    expect(validateInternalNotificationTargetPath("/announcements", "student")).toBe("/announcements");

    // External, protocol-relative, script, traversal, and wrong-role redirects fall back safely
    expect(validateInternalNotificationTargetPath("https://evil.example/phish", "student")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("//evil.example/phish", "student")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("javascript:alert(1)", "student")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("/mentor/approvals", "student")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("/admin/users", "mentor")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("/announcements", "admin")).toBe(
      "/notifications"
    );
    expect(validateInternalNotificationTargetPath("/admin/announcements", "admin")).toBe(
      "/admin/announcements"
    );
    expect(validateInternalNotificationTargetPath("/mentor/announcements", "mentor")).toBe(
      "/mentor/announcements"
    );
    expect(validateInternalNotificationTargetPath("/academics/semester/99", "student")).toBe(
      "/notifications"
    );
  });

  it("maps PUBLISH_ANNOUNCEMENT_NOTIFICATIONS target_path cleanly for Student, Mentor, and Admin recipients", async () => {
    expect(resolveAnnouncementNotificationTargetPath("student")).toBe("/announcements");
    expect(resolveAnnouncementNotificationTargetPath("mentor")).toBe("/mentor/announcements");
    expect(resolveAnnouncementNotificationTargetPath("admin")).toBe("/admin/announcements");
    expect(resolveAnnouncementNotificationTargetPath("unknown")).toBe("/notifications");

    const capturedRows: Array<Record<string, unknown>> = [];
    const fakeAdminClient: SupabaseAdminLike = {
      auth: {
        getUser: async () => ({ data: { user: { id: "adm-1", email: "admin@thgroups.edu" } }, error: null }),
        admin: {
          createUser: async () => ({ data: { user: null }, error: null }),
          updateUserById: async () => ({ data: { user: null }, error: null }),
          deleteUser: async () => ({ error: null }),
        },
      },
      from: (table: string) => {
        if (table === "profiles") {
          const allProfiles = [
            { id: "adm-1", role: "admin", identifier: "ADMIN-1", account_status: "Active" },
            { id: "mtr-1", role: "mentor", identifier: "MTR-1", account_status: "Active" },
            { id: "stu-1", role: "student", identifier: "22CSE048", roll_no: "22CSE048", account_status: "Active" },
          ];
          const q: any = {
            select: () => q,
            eq: (_c: string, _v: unknown) => q,
            single: async () => ({ data: allProfiles[0], error: null }),
            then: (res: (v: unknown) => unknown) =>
              Promise.resolve({ data: allProfiles, error: null }).then(res),
          };
          return q;
        }
        if (table === "announcements") {
          const q: any = {
            select: () => q,
            eq: () => q,
            single: async () => ({
              data: {
                id: "ann-all-1",
                status: "PUBLISHED",
                title: "Institution Maintenance",
                category_type: "General",
                body_sanitized: "<p>Scheduled window at 6 PM</p>",
                target_role: "All",
                target_departments: ["All"],
                target_batches: ["All"],
                target_years: ["All"],
                target_sections: ["All"],
                recipient_rolls: [],
              },
              error: null,
            }),
          };
          return q;
        }
        if (table === "audit_logs") {
          return {
            insert: async () => ({ error: null }),
          };
        }
        return {};
      },
      rpc: async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "insert_deduped_notifications") {
          const rows = (params?.p_rows as Array<Record<string, unknown>>) ?? [];
          capturedRows.push(...rows);
          return { data: rows.length, error: null };
        }
        return { data: null, error: null };
      },
    };

    const req = new Request("https://sgi.example.edu/functions/v1/admin-institution-ops", {
      method: "POST",
      headers: {
        Origin: "https://sgi.example.edu",
        Authorization: "Bearer valid-admin-jwt",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS",
        announcementId: "ann-all-1",
      }),
    });

    const resp = await handleAdminInstitutionOps(req, {
      adminClient: fakeAdminClient,
      allowedOrigins: "https://sgi.example.edu",
    });

    expect(resp.status).toBe(200);
    expect(capturedRows).toHaveLength(3);
    expect(capturedRows.find((r) => r.recipient_role === "student")?.target_path).toBe("/announcements");
    expect(capturedRows.find((r) => r.recipient_role === "mentor")?.target_path).toBe("/mentor/announcements");
    expect(capturedRows.find((r) => r.recipient_role === "admin")?.target_path).toBe("/admin/announcements");
  });

  it("renders NotificationsMenu and NotificationsPage cleanly without Clear-all controls or raw HTML injection", () => {
    const htmlMenu = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            MockAuthProvider,
            null,
            React.createElement(
              NotificationProvider,
              {
                clientOverride: null,
                children: React.createElement(NotificationsMenu),
              }
            )
          )
        )
      )
    );
    expect(htmlMenu).not.toContain("Clear all");

    const htmlPage = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            MockAuthProvider,
            null,
            React.createElement(
              NotificationProvider,
              {
                clientOverride: null,
                children: React.createElement(NotificationsPage, { defaultTab: "notifications" }),
              }
            )
          )
        )
      )
    );
    expect(htmlPage).toContain("Notification Centre");
    expect(htmlPage).toContain("Preferences");
    expect(htmlPage).not.toContain("Clear all");
    expect(htmlPage).not.toContain("sample preview alerts");
    expect(htmlMenu).not.toContain(">POLL<");
  });

  it("queries monthly_attendance_reports without non-existent status_tier and wires Supabase announcements RPCs", async () => {
    const ROOT = process.cwd();
    const sql0025 = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060025_announcements_authoring_rpcs.sql"),
      "utf8"
    );
    expect(sql0025).toContain("CREATE OR REPLACE FUNCTION public.save_announcement_record(");
    expect(sql0025).toContain("CREATE OR REPLACE FUNCTION public.delete_announcement_record(");
    expect(sql0025).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql0025).toContain("GRANT EXECUTE ON FUNCTION public.save_announcement_record(");
    expect(sql0025).toContain("GRANT EXECUTE ON FUNCTION public.delete_announcement_record(uuid) TO authenticated;");
    expect(sql0025).toContain("public.insert_deduped_notifications");

    const studentPortalSrc = fs.readFileSync(
      path.join(ROOT, "src/services/liveStudentPortalService.ts"),
      "utf8"
    );
    const rolePortalSrc = fs.readFileSync(
      path.join(ROOT, "src/services/liveRolePortalService.ts"),
      "utf8"
    );
    const notifPageSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/notifications/NotificationsPage.tsx"),
      "utf8"
    );
    const annManagerSrc = fs.readFileSync(
      path.join(ROOT, "src/features/shared/AnnouncementManager.tsx"),
      "utf8"
    );

    expect(studentPortalSrc).not.toContain("status_tier");
    expect(rolePortalSrc).not.toContain("status_tier");
    expect(notifPageSrc).toContain("Promise.allSettled");
    expect(annManagerSrc).toContain("saveLiveAnnouncementRpc");
    expect(annManagerSrc).toContain("deleteLiveAnnouncementRpc");
    expect(annManagerSrc).toContain("fetchLiveAnnouncementTargetingOptions");

    // Verify runtime derivation of thresholdTier from overall_pct & warnings in fetchLiveMonthlyReportsForRole
    const selectedCols: string[] = [];
    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      isPreviewAuthEnabled: () => false,
      getSupabaseClient: () => ({
        from: (table: string) => {
          if (table === "monthly_attendance_reports") {
            return {
              select: (cols: string) => {
                selectedCols.push(cols);
                return {
                  order: () => ({
                    limit: async () => ({
                      data: [
                        {
                          id: "rep-crit",
                          student_id: "stu-1",
                          student_roll: "25CSR001",
                          semester_no: 5,
                          reporting_month: "2026-12",
                          overall_pct: 61.5,
                          warnings: ["BELOW_65_CRITICAL"],
                          report_markdown: "Critical month",
                          generated_at: "2026-12-01T00:00:00Z",
                        },
                        {
                          id: "rep-warn",
                          student_id: "stu-1",
                          student_roll: "25CSR001",
                          semester_no: 5,
                          reporting_month: "2026-11",
                          overall_pct: 71.0,
                          warnings: [],
                          report_markdown: "Warning month",
                          generated_at: "2026-11-01T00:00:00Z",
                        },
                        {
                          id: "rep-ok",
                          student_id: "stu-1",
                          student_roll: "25CSR001",
                          semester_no: 5,
                          reporting_month: "2026-10",
                          overall_pct: 84.0,
                          warnings: [],
                          report_markdown: "Good month",
                          generated_at: "2026-10-01T00:00:00Z",
                        },
                      ],
                      error: null,
                    }),
                  }),
                };
              },
            };
          }
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            }),
          };
        },
      }),
    }));

    const { fetchLiveMonthlyReportsForRole } = await import("@/services/liveRolePortalService");
    const reports = await fetchLiveMonthlyReportsForRole({
      userId: "stu-1",
      role: "student",
      authMode: "supabase",
      identifier: "25CSR001",
      name: "Test Student",
      email: "stu@test.edu",
      department: "CSE",
      batch: "2026-2030",
    });

    expect(selectedCols[0]).not.toContain("status_tier");
    expect(reports.map((r) => r.thresholdTier)).toEqual([
      "CRITICAL_LT_65",
      "WARNING_LT_75",
      "NORMAL",
    ]);
    vi.doUnmock("@/lib/supabase");
  });

  it("clears only read notifications from DB via Migration 0032 RPC for students & mentors, preserving unread alerts and rolling back on error", async () => {
    const ROOT = process.cwd();
    const sql0032 = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060032_clear_read_notifications_rpc.sql"),
      "utf8"
    );
    expect(sql0032).toContain("CREATE OR REPLACE FUNCTION public.clear_read_notifications()");
    expect(sql0032).toContain("NOT IN ('student', 'mentor', 'admin')");
    expect(sql0032).toContain("WHERE n.recipient_id = v_uid");
    expect(sql0032).toContain("AND n.is_read = TRUE");
    expect(sql0032).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql0032).toContain("GRANT EXECUTE ON FUNCTION public.clear_read_notifications()");

    const mentorSession: MockUserSession = {
      userId: "mtr-1",
      identifier: "MTR-CSE-014",
      name: "Dr. Meenakshi",
      email: "mentor@thgroups.edu",
      role: "mentor",
      department: "CSE",
      batch: "ALL",
      authMode: "supabase",
      accountStatus: "Active",
    };

    const dbRows: SimDbNotificationRow[] = [
      makeRow({ id: "r1", recipient_id: "mtr-1", is_read: true, title: "Old read 1", created_at: "2026-12-08T12:00:00Z" }),
      makeRow({ id: "u1", recipient_id: "mtr-1", is_read: false, title: "Unread alert", created_at: "2026-12-08T11:00:00Z" }),
      makeRow({ id: "r2", recipient_id: "mtr-1", is_read: true, title: "Old read 2", created_at: "2026-12-08T10:00:00Z" }),
    ];

    const mock = createNotificationMockSupabase({
      authUserId: "mtr-1",
      initialNotifications: dbRows,
    });

    let rpcShouldFail = false;
    (mock.client as any).rpc = vi.fn(async (fnName: string) => {
      if (fnName !== "clear_read_notifications") {
        return { data: null, error: { message: `Unexpected RPC ${fnName}` } };
      }
      if (rpcShouldFail) {
        return { data: null, error: { message: "DB clear failed" } };
      }
      const deletedIds = mock
        .getNotifications()
        .filter((r) => r.recipient_id === "mtr-1" && r.is_read === true)
        .map((r) => r.id);
      const remainingCount = mock
        .getNotifications()
        .filter((r) => !(r.recipient_id === "mtr-1" && r.is_read === true)).length;
      return {
        data: {
          deleted_count: deletedIds.length,
          remaining_count: remainingCount,
          cleared_ids: deletedIds,
        },
        error: null,
      };
    });

    const controller = createLiveNotificationController({ pageSize: 10 });
    await controller.setSession({ session: mentorSession, client: mock.client });
    expect(controller.getState().items.map((n) => n.id)).toEqual(["r1", "u1", "r2"]);
    expect(controller.getState().unreadCount).toBe(1);
    expect(controller.getState().totalCount).toBe(3);

    // Clear all read -> deletes r1 & r2, preserves u1
    const ok = await controller.clearReadNotifications();
    expect(ok).toBe(true);
    expect((mock.client as any).rpc).toHaveBeenCalledWith("clear_read_notifications");
    expect(controller.getState().items.map((n) => n.id)).toEqual(["u1"]);
    expect(controller.getState().totalCount).toBe(1);
    expect(controller.getState().unreadCount).toBe(1);

    // Insert a read notification via Realtime & test rollback on RPC error
    mock.emitRealtimeInsert(
      makeRow({ id: "r3", recipient_id: "mtr-1", is_read: true, title: "Read again", created_at: "2026-12-08T13:00:00Z" })
    );
    expect(controller.getState().items.map((n) => n.id)).toEqual(["r3", "u1"]);

    rpcShouldFail = true;
    const failed = await controller.clearReadNotifications();
    expect(failed).toBe(false);
    expect(controller.getState().items.map((n) => n.id)).toEqual(["r3", "u1"]);
    expect(controller.getState().actionError).toMatch(/DB clear failed/i);

    controller.dispose();

    // Render NotificationsPage in live state with a read notification -> Clear all read renders cleanly
    const htmlWithRead = renderToStaticMarkup(
      React.createElement(
        NotificationContext.Provider,
        {
          value: {
            items: [
              {
                id: "read-1",
                recipientId: "stu-1",
                recipientRole: "student",
                category: "ACADEMICS",
                notificationType: "CAT_PUBLISHED",
                title: "CAT1 Marks",
                message: "Marks available",
                targetPath: "/academics",
                read: true,
                createdAt: "2026-12-08T10:00:00Z",
                readAt: "2026-12-08T10:05:00Z",
                timeLabel: "10:00",
                deliveryStatus: "DELIVERED",
              },
            ],
            totalCount: 1,
            unreadCount: 0,
            hasMore: false,
            loading: false,
            loadingMore: false,
            clearingRead: false,
            error: null,
            actionError: null,
            realtimeStatus: "connected",
            isLiveBackendActive: true,
            preferences: {
              pushEnabled: false,
              websiteSoundEnabled: false,
              pushCategories: {},
              updatedAt: null,
              hasPersistedRow: true,
            },
            preferencesLoading: false,
            preferencesSaving: false,
            preferencesError: null,
            refresh: async () => undefined,
            loadMore: async () => undefined,
            markRead: async () => true,
            markAllRead: async () => true,
            clearReadNotifications: async () => true,
            savePreferences: async () => true,
            clearActionError: () => undefined,
            resolveTargetPath: () => "/notifications",
            pushSupport: {
              supported: false,
              isSecureContext: false,
              isOnline: true,
              hasServiceWorker: false,
              hasPushManager: false,
              hasNotificationApi: false,
              permission: "unsupported",
              isIosNonStandalone: false,
              vapidPublicKeyConfigured: false,
              vapidPublicKeyValid: false,
              canEnable: false,
              reason: "Test",
            },
            pushDevices: [],
            pushDevicesLoading: false,
            pushActionBusy: false,
            pushError: null,
            pushStatusMessage: null,
            currentDeviceRegistered: false,
            currentDeviceSubscriptionId: null,
            refreshPushDevices: async () => undefined,
            enableThisDevicePush: async () => true,
            disableThisDevicePush: async () => true,
            deactivateDeviceSubscription: async () => true,
            clearPushFeedback: () => undefined,
          },
        },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/notifications"] },
            React.createElement(
              MockAuthProvider,
              null,
              React.createElement(NotificationsPage, { defaultTab: "notifications" })
            )
          )
        )
      )
    );
    expect(htmlWithRead).toContain("Clear all read");
  });
});
