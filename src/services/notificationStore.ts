import type { PortalNotification, UserRole } from "@/types/sgi";

export type NotificationDeliveryStatus = "SENT" | "DELIVERED" | "FAILED";

export interface RoleScopedNotification extends PortalNotification {
  recipientRole?: UserRole | "all";
  recipientId?: string;
  notificationType?:
    | "Academic"
    | "Attendance"
    | "Attendance Report"
    | "Application"
    | "LEAP"
    | "SAP"
    | "Announcement";
  relatedRecordId?: string;
  dedupeKey?: string;
  deliveryStatus?: NotificationDeliveryStatus;
  createdAt?: string;
  reportId?: string;
}

/**
 * In-memory-only workflow event bus retained solely for unmigrated Stage 3 local domain stores
 * (`attendanceStore`, `attendanceMonitorStore`, `sapStore`, `announcementStore`) and their unit tests.
 * Never persists to localStorage, never seeds demo/mock notifications, and never writes to Supabase.
 * Live website UI notifications use `NotificationContext` + `notificationService` backed by `public.notifications`.
 */
let memoryList: RoleScopedNotification[] = [];

function matchesRecipient(
  item: RoleScopedNotification,
  role?: UserRole,
  identifier?: string
): boolean {
  if (!role) return true;
  if (!item.recipientRole || item.recipientRole === "all") return true;
  if (item.recipientRole !== role) return false;
  if (item.recipientId && identifier) {
    return item.recipientId.toUpperCase() === identifier.trim().toUpperCase();
  }
  if (item.recipientId && !identifier) return false;
  return true;
}

export const notificationStore = {
  getAll(role?: UserRole, identifier?: string): RoleScopedNotification[] {
    if (!role) return [...memoryList];
    return memoryList.filter((item) => matchesRecipient(item, role, identifier));
  },

  push(entry: Omit<RoleScopedNotification, "id" | "timeLabel" | "read">): boolean {
    if (entry.dedupeKey) {
      const normRecipient = (entry.recipientId ?? entry.recipientRole ?? "all").toUpperCase();
      const alreadyExists = memoryList.some(
        (existing) =>
          existing.dedupeKey === entry.dedupeKey &&
          (existing.recipientId ?? existing.recipientRole ?? "all").toUpperCase() === normRecipient
      );
      if (alreadyExists) {
        return false;
      }
    }

    const nowIso = entry.createdAt ?? new Date().toISOString();
    const item: RoleScopedNotification = {
      ...entry,
      id: `NTF-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      timeLabel: "Just now",
      read: false,
      deliveryStatus: entry.deliveryStatus ?? "DELIVERED",
      createdAt: nowIso,
    };
    memoryList = [item, ...memoryList].slice(0, 120);
    return true;
  },

  resetForTests(): void {
    memoryList = [];
  },
};
