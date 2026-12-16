import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserRole } from "@/types/sgi";

export type NotificationDeliveryStatus = "SENT" | "DELIVERED" | "FAILED";

export interface DatabaseNotificationRow {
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

export interface LiveNotificationItem {
  id: string;
  recipientId: string | null;
  recipientRole: "student" | "mentor" | "admin" | "all";
  title: string;
  message: string;
  category: string;
  targetPath: string;
  attachmentName?: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
  timeLabel: string;
  notificationType: string;
  relatedRecordId?: string;
  dedupeKey?: string;
  deliveryStatus: string;
}

export interface UserNotificationPreferences {
  pushEnabled: boolean;
  websiteSoundEnabled: boolean;
  pushCategories: Record<string, boolean>;
  updatedAt: string | null;
  hasPersistedRow: boolean;
}

export interface NotificationCategoryOption {
  key: string;
  label: string;
  description: string;
}

/**
 * Exact `public.notifications.category` / `notification_type` keys emitted by
 * Migrations 0009/0010 and Edge Functions so `tg_enqueue_notification_push_deliveries()`
 * matches preference toggles directly.
 */
export const NOTIFICATION_CATEGORY_OPTIONS: NotificationCategoryOption[] = [
  {
    key: "REGISTRATION",
    label: "Registration & Activation",
    description: "Student onboarding, mentor assignment, and account activation alerts.",
  },
  {
    key: "ACADEMIC_APPROVAL",
    label: "Academic Approvals",
    description: "Semester registration, credit subjects, verification, Final CA, SGI, and reopen notices.",
  },
  {
    key: "Attendance Alerts",
    label: "Attendance Alerts",
    description: "Cumulative threshold alerts (<80% overall or <60% subject) and OD status updates.",
  },
  {
    key: "General Announcements",
    label: "Announcements",
    description: "Published institutional and mentor announcements.",
  },
  {
    key: "LEAP Updates",
    label: "LEAP Updates",
    description: "LEAP placement eligibility, tier, and activity alerts.",
  },
  {
    key: "Mentor Feedback",
    label: "Mentor & SAP Feedback",
    description: "SAP review outcomes and direct mentor feedback notifications.",
  },
  {
    key: "CODING_STREAK_REMINDER",
    label: "LeetCode Streak Guardian",
    description: "Morning (8:00 AM) and Evening (7:00 PM) daily LeetCode streak reminders.",
  },
];

export const NOTIFICATION_SELECT_COLUMNS =
  "id, recipient_id, recipient_role, title, message_plain, category, target_path, attachment_name, is_read, read_at, created_at, notification_type, related_record_id, dedupe_key, delivery_status";

export const USER_NOTIFICATION_PREFERENCES_SELECT_COLUMNS =
  "user_id, push_enabled, website_sound_enabled, push_categories, updated_at";

export const DEFAULT_USER_NOTIFICATION_PREFERENCES: UserNotificationPreferences = {
  pushEnabled: true,
  websiteSoundEnabled: false,
  pushCategories: {},
  updatedAt: null,
  hasPersistedRow: false,
};

const SHARED_EXACT_ROUTES = new Set(["/notifications", "/legal"]);

const STUDENT_EXACT_ROUTES = new Set([
  "/dashboard",
  "/academics",
  "/sgi-growth",
  "/attendance",
  "/achievements",
  "/sap",
  "/leap",
  "/calendar",
  "/announcements",
  "/reports",
  "/about",
  "/contact",
  "/profile",
]);

const MENTOR_EXACT_ROUTES = new Set([
  "/mentor/dashboard",
  "/mentor/students",
  "/mentor/approvals",
  "/mentor/attendance",
  "/mentor/coding-profiles",
  "/mentor/sap",
  "/mentor/leap",
  "/mentor/calendar",
  "/mentor/announcements",
  "/mentor/profile",
  "/mentor/about",
  "/mentor/contact",
]);

const ADMIN_EXACT_ROUTES = new Set([
  "/admin/dashboard",
  "/admin/users",
  "/admin/academics",
  "/admin/attendance",
  "/admin/coding-profiles",
  "/admin/sap",
  "/admin/leap",
  "/admin/announcements",
  "/admin/reports",
  "/admin/audit-logs",
  "/admin/settings",
  "/admin/profile",
]);

const SEMESTER_DETAIL_PATTERN = /^\/academics\/semester\/[1-8]$/;

/**
 * Validates a notification `target_path` before client navigation:
 * - Rejects external URLs, protocol-relative paths (`//`), backslashes, and control chars.
 * - Verifies the destination route is authorized for the current user's role in `App.tsx`.
 * - Falls back safely to `/notifications` whenever validation fails.
 */
export function validateInternalNotificationTargetPath(
  rawPath: string | null | undefined,
  role?: UserRole | null
): string {
  const candidate = String(rawPath ?? "").trim();
  if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return "/notifications";
  }
  if (candidate.includes("\\") || candidate.includes("..") || /[\u0000-\u001F\u007F]/.test(candidate)) {
    return "/notifications";
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate, "https://sgi.internal");
  } catch {
    return "/notifications";
  }

  if (parsed.origin !== "https://sgi.internal") {
    return "/notifications";
  }

  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const suffix = `${parsed.search}${parsed.hash}`;

  if (SHARED_EXACT_ROUTES.has(pathname)) {
    return `${pathname}${suffix}`;
  }

  if (role === "student") {
    if (STUDENT_EXACT_ROUTES.has(pathname) || SEMESTER_DETAIL_PATTERN.test(pathname)) {
      return `${pathname}${suffix}`;
    }
    return "/notifications";
  }

  if (role === "mentor") {
    return MENTOR_EXACT_ROUTES.has(pathname) ? `${pathname}${suffix}` : "/notifications";
  }

  if (role === "admin") {
    return ADMIN_EXACT_ROUTES.has(pathname) ? `${pathname}${suffix}` : "/notifications";
  }

  return "/notifications";
}

export function formatNotificationTimeLabel(isoTimestamp: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 60 && diffSec >= -30) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin >= 1 && diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr >= 1 && diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays >= 1 && diffDays < 7) return `${diffDays}d ago`;

  return new Date(ts).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function getNotificationCategoryLabel(category: string): string {
  const match = NOTIFICATION_CATEGORY_OPTIONS.find((opt) => opt.key === category);
  if (match) return match.label;
  return category || "Notification";
}

export function mapDatabaseNotificationRow(
  row: Record<string, unknown>
): LiveNotificationItem {
  const createdAt = String(row.created_at ?? new Date().toISOString());
  return {
    id: String(row.id ?? ""),
    recipientId: row.recipient_id ? String(row.recipient_id) : null,
    recipientRole: (String(row.recipient_role ?? "student") as LiveNotificationItem["recipientRole"]),
    title: String(row.title ?? "Notification"),
    message: String(row.message_plain ?? ""),
    category: String(row.category ?? "General Announcements"),
    targetPath: String(row.target_path ?? "/notifications"),
    attachmentName: row.attachment_name ? String(row.attachment_name) : undefined,
    read: Boolean(row.is_read),
    readAt: row.read_at ? String(row.read_at) : null,
    createdAt,
    timeLabel: formatNotificationTimeLabel(createdAt),
    notificationType: String(row.notification_type ?? row.category ?? "Announcement"),
    relatedRecordId: row.related_record_id ? String(row.related_record_id) : undefined,
    dedupeKey: row.dedupe_key ? String(row.dedupe_key) : undefined,
    deliveryStatus: String(row.delivery_status ?? "DELIVERED"),
  };
}

/**
 * Deterministic descending order: newest `created_at` first, `id` descending tie-breaker.
 */
export function compareNotificationsDesc(
  a: Pick<LiveNotificationItem, "createdAt" | "id">,
  b: Pick<LiveNotificationItem, "createdAt" | "id">
): number {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  const aValid = !Number.isNaN(ta);
  const bValid = !Number.isNaN(tb);

  if (aValid && bValid && tb !== ta) {
    return tb - ta;
  }
  if (aValid !== bValid) {
    return bValid ? 1 : -1;
  }
  if (b.createdAt !== a.createdAt) {
    return b.createdAt.localeCompare(a.createdAt);
  }
  return b.id.localeCompare(a.id);
}

/**
 * Deduplicates by primary key `id` (later entries win for updated fields such as `is_read` / `read_at`)
 * and maintains deterministic ordering.
 */
export function reconcileNotificationLists(
  existing: LiveNotificationItem[],
  incoming: LiveNotificationItem[]
): LiveNotificationItem[] {
  const map = new Map<string, LiveNotificationItem>();
  for (const item of existing) {
    if (item.id) map.set(item.id, item);
  }
  for (const item of incoming) {
    if (item.id) map.set(item.id, item);
  }
  return Array.from(map.values()).sort(compareNotificationsDesc);
}

export interface FetchNotificationsPageResult {
  items: LiveNotificationItem[];
  totalCount: number;
  unreadCount: number;
  hasMore: boolean;
}

export async function fetchNotificationsPage(params: {
  client: SupabaseClient;
  userId: string;
  offset: number;
  limit: number;
}): Promise<FetchNotificationsPageResult> {
  const safeOffset = Math.max(0, Math.floor(params.offset));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(params.limit)));
  const rangeEnd = safeOffset + safeLimit - 1;

  const [rowsRes, unreadRes] = await Promise.all([
    params.client
      .from("notifications")
      .select(NOTIFICATION_SELECT_COLUMNS, { count: "exact" })
      .eq("recipient_id", params.userId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(safeOffset, rangeEnd),
    params.client
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("recipient_id", params.userId)
      .eq("is_read", false),
  ]);

  if (rowsRes.error) {
    throw new Error(rowsRes.error.message || "Unable to load notifications.");
  }
  if (unreadRes.error) {
    throw new Error(unreadRes.error.message || "Unable to load unread notification count.");
  }

  const mapped = (rowsRes.data ?? []).map((row) =>
    mapDatabaseNotificationRow(row as Record<string, unknown>)
  );
  const totalCount =
    typeof rowsRes.count === "number" ? rowsRes.count : safeOffset + mapped.length;
  const unreadCount =
    typeof unreadRes.count === "number"
      ? unreadRes.count
      : mapped.filter((n) => !n.read).length;

  return {
    items: mapped.sort(compareNotificationsDesc),
    totalCount,
    unreadCount,
    hasMore: safeOffset + mapped.length < totalCount,
  };
}

/**
 * Updates ONLY `is_read = true` so Migration 0010 `tg_notifications_sync_read_at` maintains `read_at`.
 */
export async function markNotificationAsRead(params: {
  client: SupabaseClient;
  userId: string;
  notificationId: string;
}): Promise<{ id: string; isRead: boolean; readAt: string | null } | null> {
  const { data, error } = await params.client
    .from("notifications")
    .update({ is_read: true })
    .eq("id", params.notificationId)
    .eq("recipient_id", params.userId)
    .select("id, is_read, read_at")
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Unable to mark notification as read.");
  }
  if (!data) return null;

  const row = data as Record<string, unknown>;
  return {
    id: String(row.id),
    isRead: Boolean(row.is_read),
    readAt: row.read_at ? String(row.read_at) : null,
  };
}

/**
 * Marks all currently unread notifications for the authenticated user as read
 * using column-permitted `UPDATE (is_read)` only.
 */
export async function markAllNotificationsAsRead(params: {
  client: SupabaseClient;
  userId: string;
}): Promise<Array<{ id: string; isRead: boolean; readAt: string | null }>> {
  const { data, error } = await params.client
    .from("notifications")
    .update({ is_read: true })
    .eq("recipient_id", params.userId)
    .eq("is_read", false)
    .select("id, is_read, read_at");

  if (error) {
    throw new Error(error.message || "Unable to mark all notifications as read.");
  }

  return (data ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      id: String(row.id),
      isRead: Boolean(row.is_read),
      readAt: row.read_at ? String(row.read_at) : null,
    };
  });
}

/**
 * Permanently deletes all ALREADY-READ (`is_read = TRUE`) notifications owned by the
 * authenticated user (student, mentor, or admin) via `clear_read_notifications` RPC.
 * Unread notifications remain untouched.
 */
export async function clearReadNotificationsFromDb(params: {
  client: SupabaseClient;
  userId: string;
}): Promise<{ deletedCount: number; remainingCount: number; clearedIds: string[] }> {
  if (!params.userId.trim()) {
    throw new Error("Authenticated user id is required to clear read notifications.");
  }
  const { data, error } = await params.client.rpc("clear_read_notifications");
  if (error) {
    throw new Error(error.message || "Unable to clear read notifications.");
  }
  const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const clearedIds = Array.isArray(obj.cleared_ids)
    ? obj.cleared_ids.map((id) => String(id ?? "")).filter(Boolean)
    : [];
  const rawDeleted = Number(obj.deleted_count);
  const rawRemaining = Number(obj.remaining_count);
  return {
    deletedCount: Number.isFinite(rawDeleted) ? Math.max(0, Math.floor(rawDeleted)) : clearedIds.length,
    remainingCount: Number.isFinite(rawRemaining) ? Math.max(0, Math.floor(rawRemaining)) : -1,
    clearedIds,
  };
}

export function normalizePushCategories(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const normalized: Record<string, boolean> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    normalized[cleanKey] = String(val).toLowerCase() !== "false" && val !== false;
  }
  return normalized;
}

export async function fetchUserNotificationPreferences(params: {
  client: SupabaseClient;
  userId: string;
}): Promise<UserNotificationPreferences> {
  const { data, error } = await params.client
    .from("user_notification_preferences")
    .select(USER_NOTIFICATION_PREFERENCES_SELECT_COLUMNS)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Unable to load notification preferences.");
  }

  if (!data) {
    return {
      ...DEFAULT_USER_NOTIFICATION_PREFERENCES,
      pushCategories: {},
    };
  }

  const row = data as Record<string, unknown>;
  return {
    pushEnabled: row.push_enabled !== false,
    websiteSoundEnabled: Boolean(row.website_sound_enabled),
    pushCategories: normalizePushCategories(row.push_categories),
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    hasPersistedRow: true,
  };
}

/**
 * Maps a persisted preference row into `UserNotificationPreferences`.
 */
function mapUserNotificationPreferenceRow(
  row: Record<string, unknown>,
  fallbackUpdatedAt: string
): UserNotificationPreferences {
  return {
    pushEnabled: row.push_enabled !== false,
    websiteSoundEnabled: Boolean(row.website_sound_enabled),
    pushCategories: normalizePushCategories(row.push_categories),
    updatedAt: row.updated_at ? String(row.updated_at) : fallbackUpdatedAt,
    hasPersistedRow: true,
  };
}

function isUniqueViolationError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (String(error.code ?? "").trim() === "23505") return true;
  return String(error.message ?? "").toLowerCase().includes("duplicate key value violates unique constraint");
}

/**
 * Persists user notification preferences in strict compliance with Migration 0010 column grants:
 * - Attempts permitted `UPDATE` (`push_enabled`, `website_sound_enabled`, `push_categories`, `updated_at`)
 *   scoped by `.eq("user_id", userId)` WITHOUT including `user_id` or `created_at` in the UPDATE payload.
 * - If 0 rows matched (`data === null`), performs permitted `INSERT` with `user_id` and non-`created_at` columns.
 * - If concurrent INSERT hits PostgreSQL unique violation `23505`, retries the permitted `UPDATE` once.
 */
export async function saveUserNotificationPreferences(params: {
  client: SupabaseClient;
  userId: string;
  pushEnabled: boolean;
  websiteSoundEnabled: boolean;
  pushCategories: Record<string, boolean>;
  nowIso?: string;
}): Promise<UserNotificationPreferences> {
  const updatedAt = params.nowIso ?? new Date().toISOString();
  const normalizedCategories = normalizePushCategories(params.pushCategories);
  const updatePayload = {
    push_enabled: Boolean(params.pushEnabled),
    website_sound_enabled: Boolean(params.websiteSoundEnabled),
    push_categories: normalizedCategories,
    updated_at: updatedAt,
  };

  const runPermittedUpdate = async () =>
    params.client
      .from("user_notification_preferences")
      .update(updatePayload)
      .eq("user_id", params.userId)
      .select(USER_NOTIFICATION_PREFERENCES_SELECT_COLUMNS)
      .maybeSingle();

  const updateRes = await runPermittedUpdate();
  if (updateRes.error) {
    throw new Error(updateRes.error.message || "Unable to save notification preferences.");
  }
  if (updateRes.data) {
    return mapUserNotificationPreferenceRow(updateRes.data as Record<string, unknown>, updatedAt);
  }

  const insertPayload = {
    user_id: params.userId,
    ...updatePayload,
  };

  const insertRes = await params.client
    .from("user_notification_preferences")
    .insert(insertPayload)
    .select(USER_NOTIFICATION_PREFERENCES_SELECT_COLUMNS)
    .single();

  if (!insertRes.error) {
    if (!insertRes.data) {
      throw new Error("Preference insert did not return the persisted row.");
    }
    return mapUserNotificationPreferenceRow(insertRes.data as Record<string, unknown>, updatedAt);
  }

  if (isUniqueViolationError(insertRes.error as { code?: string | null; message?: string | null })) {
    const retryRes = await runPermittedUpdate();
    if (retryRes.error) {
      throw new Error(retryRes.error.message || "Unable to save notification preferences.");
    }
    if (!retryRes.data) {
      throw new Error("Unable to persist notification preferences after concurrent insert conflict.");
    }
    return mapUserNotificationPreferenceRow(retryRes.data as Record<string, unknown>, updatedAt);
  }

  throw new Error(insertRes.error.message || "Unable to save notification preferences.");
}
