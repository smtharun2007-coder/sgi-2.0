import {
  extractAnnouncementPlainText,
  normalizeAnnouncementContentToHtml,
  sanitizeAnnouncementHtml,
} from "@/domain/announcementSanitizer";
import { recordAdminAuditLog } from "@/services/adminGovernanceStore";
import { MOCK_MENTOR_ANNOUNCEMENTS, MOCK_MENTOR_PROFILE } from "@/services/mockRoleDatabase";
import { notificationStore } from "@/services/notificationStore";
import type {
  AnnouncementAttachment,
  AnnouncementPriority,
  AnnouncementStatus,
  AnnouncementTargetRole,
  MentorAnnouncementItem,
  UserRole,
} from "@/types/sgi";

const STORAGE_KEY = "sgi-2-announcements-v1";
const listeners = new Set<() => void>();

export interface AnnouncementActor {
  role: UserRole;
  id: string;
  name: string;
}

export interface SaveAnnouncementInput {
  id?: string;
  title: string;
  body: string;
  type: string;
  color: string;
  recipientScope: MentorAnnouncementItem["recipientScope"];
  status: AnnouncementStatus;
  priority: AnnouncementPriority;
  targetRole: AnnouncementTargetRole;
  targetDepartment?: string;
  targetBatch?: string;
  targetYear?: string;
  targetSection?: string;
  recipientRolls?: string[];
  publishAt?: string;
  expiresAt?: string;
  attachments?: AnnouncementAttachment[];
}

let memoryList: MentorAnnouncementItem[] | null = null;

function formatTimestampLabel(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "Just now";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildInitialAnnouncements(): MentorAnnouncementItem[] {
  return MOCK_MENTOR_ANNOUNCEMENTS.map((ann, idx) => ({
    ...ann,
    body: normalizeAnnouncementContentToHtml(ann.body),
    status: "PUBLISHED" as AnnouncementStatus,
    priority: (idx === 0 ? "Important" : "Normal") as AnnouncementPriority,
    targetRole: "Students" as AnnouncementTargetRole,
    targetDepartment: "Computer Science & Engineering",
    targetBatch: "All",
    targetYear: "All",
    targetSection: "All",
    authorId: MOCK_MENTOR_PROFILE.mentorId,
    authorName: MOCK_MENTOR_PROFILE.name,
    authorRole: "mentor",
    attachments:
      idx === 0
        ? [
            {
              id: "ATT-SEED-1",
              name: "Lab_Verification_Schedule.png",
              type: "image",
              previewUrl: "/assets/branding/sgi_icon.png",
            },
            {
              id: "ATT-SEED-2",
              name: "Cloud_Lab_Rubric.pdf",
              type: "document",
              previewUrl: "/assets/branding/sgi_icon.png",
            },
          ]
        : [],
  }));
}

function sanitizeStoredItem(item: MentorAnnouncementItem): MentorAnnouncementItem {
  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  return {
    ...item,
    body: item.body ? sanitizeAnnouncementHtml(normalizeAnnouncementContentToHtml(item.body)) : "<p></p>",
    status: item.status ?? "PUBLISHED",
    priority: item.priority ?? "Normal",
    targetRole:
      item.targetRole ??
      (item.recipientScope === "Mentors Only"
        ? "Mentors"
        : item.recipientScope === "Institutional"
          ? "All"
          : "Students"),
    targetDepartment: item.targetDepartment || "All",
    targetBatch: item.targetBatch || "All",
    targetYear: item.targetYear || "All",
    targetSection: item.targetSection || "All",
    attachments,
    attachmentsCount: attachments.length > 0 ? attachments.length : item.attachmentsCount || 0,
  };
}

function notifyListeners(): void {
  listeners.forEach((cb) => cb());
}

function readList(): MentorAnnouncementItem[] {
  if (memoryList) return memoryList;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as MentorAnnouncementItem[];
        if (Array.isArray(parsed)) {
          memoryList = parsed.map(sanitizeStoredItem);
          return memoryList;
        }
      }
    } catch {
      // Fallback to initial seed
    }
  }
  const initial = buildInitialAnnouncements();
  persistList(initial);
  return initial;
}

function persistList(next: MentorAnnouncementItem[]): void {
  memoryList = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  notifyListeners();
}

export function loadAnnouncements(): MentorAnnouncementItem[] {
  return [...readList()];
}

export function subscribeAnnouncements(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) {
      memoryList = null;
      cb();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(cb);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function assertAuthorizedAuthor(actor: AnnouncementActor): "admin" | "mentor" {
  if (actor.role !== "admin" && actor.role !== "mentor") {
    throw new Error("Only authorized Mentor or Admin accounts can create or edit announcements.");
  }
  return actor.role;
}

function pushAnnouncementNotification(item: MentorAnnouncementItem): void {
  const plainSnippet = extractAnnouncementPlainText(item.body);
  const summary =
    plainSnippet.length > 140 ? `${plainSnippet.slice(0, 137)}...` : plainSnippet || item.title;
  const targetRole = item.targetRole ?? "Students";

  if (
    targetRole !== "Mentors" &&
    item.recipientScope === "Selected Cohort" &&
    item.recipientRolls &&
    item.recipientRolls.length > 0
  ) {
    item.recipientRolls.forEach((rollNo) => {
      notificationStore.push({
        title: `${item.type}: ${item.title}`,
        message: summary,
        category: "General Announcements",
        notificationType: "Announcement",
        relatedRecordId: item.id,
        dedupeKey: `ANN_PUB:${item.id}:${rollNo.toUpperCase()}`,
        targetPath: "/announcements",
        recipientRole: "student",
        recipientId: rollNo,
        attachmentName: item.attachments?.[0]?.name,
      });
    });
    return;
  }

  if (targetRole === "All") {
    notificationStore.push({
      title: `${item.type}: ${item.title}`,
      message: summary,
      category: "General Announcements",
      notificationType: "Announcement",
      relatedRecordId: item.id,
      dedupeKey: `ANN_PUB:${item.id}:ALL`,
      targetPath: "/announcements",
      recipientRole: "all",
      attachmentName: item.attachments?.[0]?.name,
    });
    return;
  }

  if (targetRole === "Mentors") {
    notificationStore.push({
      title: `${item.type}: ${item.title}`,
      message: summary,
      category: "General Announcements",
      notificationType: "Announcement",
      relatedRecordId: item.id,
      dedupeKey: `ANN_PUB:${item.id}:MENTORS`,
      targetPath: "/mentor/announcements",
      recipientRole: "mentor",
      attachmentName: item.attachments?.[0]?.name,
    });
    return;
  }

  notificationStore.push({
    title: `${item.type}: ${item.title}`,
    message: summary,
    category: "General Announcements",
    notificationType: "Announcement",
    relatedRecordId: item.id,
    dedupeKey: `ANN_PUB:${item.id}:STUDENTS`,
    targetPath: "/announcements",
    recipientRole: "student",
    attachmentName: item.attachments?.[0]?.name,
  });
}

export function saveAnnouncement(
  input: SaveAnnouncementInput,
  actor: AnnouncementActor
): MentorAnnouncementItem {
  const authorRole = assertAuthorizedAuthor(actor);
  const title = input.title.trim();
  if (!title) {
    throw new Error("Announcement title is required.");
  }

  const sanitizedBody = sanitizeAnnouncementHtml(input.body);
  const plainBody = extractAnnouncementPlainText(sanitizedBody);
  const hasImage = /<img\b/i.test(sanitizedBody);
  if (!plainBody && !hasImage) {
    throw new Error("Announcement content cannot be empty.");
  }

  const current = readList();
  const existing = input.id ? current.find((item) => item.id === input.id) : undefined;
  if (existing && authorRole === "mentor" && existing.authorRole === "admin") {
    throw new Error("Mentors cannot edit institutional announcements created by Admin.");
  }

  const attachments = (input.attachments ?? []).slice(0, 8);
  const nowIso = new Date().toISOString();
  const createdAtLabel =
    input.status === "DRAFT"
      ? `Draft saved · ${formatTimestampLabel(nowIso)}`
      : input.publishAt
        ? `Published · ${formatTimestampLabel(input.publishAt)}`
        : "Just now";

  const nextItem: MentorAnnouncementItem = sanitizeStoredItem({
    id: existing?.id ?? `ANN-${Date.now()}`,
    title,
    body: sanitizedBody,
    type: input.type.trim() || "General Notice",
    color: input.color || "#3B82F6",
    recipientScope: input.recipientScope,
    attachmentsCount: attachments.length,
    createdAtLabel: existing && existing.status === "PUBLISHED" && input.status === "PUBLISHED"
      ? existing.createdAtLabel
      : createdAtLabel,
    status: input.status,
    priority: input.priority || "Normal",
    targetRole: input.targetRole,
    targetDepartment: input.targetDepartment || "All",
    targetBatch: input.targetBatch || "All",
    targetYear: input.targetYear || "All",
    targetSection: input.targetSection || "All",
    recipientRolls:
      input.recipientScope === "Selected Cohort" ? input.recipientRolls ?? [] : [],
    publishAt: input.publishAt || undefined,
    expiresAt: input.expiresAt || undefined,
    attachments,
    authorId: existing?.authorId ?? actor.id,
    authorName: existing?.authorName ?? actor.name,
    authorRole: existing?.authorRole ?? authorRole,
    updatedAt: nowIso,
  });

  const nextList = existing
    ? current.map((item) => (item.id === existing.id ? nextItem : item))
    : [nextItem, ...current];
  persistList(nextList);

  const shouldNotify =
    nextItem.status === "PUBLISHED" &&
    (!existing || existing.status === "DRAFT");
  if (shouldNotify) {
    pushAnnouncementNotification(nextItem);
  }
  if (authorRole === "admin") {
    recordAdminAuditLog({
      action:
        nextItem.status === "PUBLISHED"
          ? "ANNOUNCEMENT_PUBLISHED"
          : "ANNOUNCEMENT_DRAFT_SAVED",
      entityType: "ANNOUNCEMENT",
      entityId: nextItem.id,
      actorIdentifier: actor.id,
      actorRole: "admin",
      updatedValue: `${nextItem.title} · Audience ${nextItem.targetRole} · Batch ${nextItem.targetBatch}`,
    });
  }

  return nextItem;
}

export function publishDraftAnnouncement(
  id: string,
  actor: AnnouncementActor
): MentorAnnouncementItem {
  assertAuthorizedAuthor(actor);
  const current = readList();
  const target = current.find((item) => item.id === id);
  if (!target) {
    throw new Error("Announcement not found.");
  }
  return saveAnnouncement(
    {
      id: target.id,
      title: target.title,
      body: target.body,
      type: target.type,
      color: target.color,
      recipientScope: target.recipientScope,
      status: "PUBLISHED",
      priority: target.priority ?? "Normal",
      targetRole: target.targetRole ?? "Students",
      targetDepartment: target.targetDepartment,
      targetBatch: target.targetBatch,
      targetYear: target.targetYear,
      targetSection: target.targetSection,
      recipientRolls: target.recipientRolls,
      publishAt: target.publishAt,
      expiresAt: target.expiresAt,
      attachments: target.attachments,
    },
    actor
  );
}

export function deleteAnnouncement(id: string, actor: AnnouncementActor): void {
  const role = assertAuthorizedAuthor(actor);
  const current = readList();
  const target = current.find((item) => item.id === id);
  if (!target) return;
  if (role === "mentor" && target.authorRole === "admin") {
    throw new Error("Mentors cannot delete institutional announcements created by Admin.");
  }
  persistList(current.filter((item) => item.id !== id));
  if (role === "admin") {
    recordAdminAuditLog({
      action: "ANNOUNCEMENT_DELETED",
      entityType: "ANNOUNCEMENT",
      entityId: target.id,
      actorIdentifier: actor.id,
      actorRole: "admin",
      previousValue: target.title,
    });
  }
}

export function isAnnouncementExpired(
  item: MentorAnnouncementItem,
  nowMs: number = Date.now()
): boolean {
  if (!item.expiresAt) return false;
  const expMs = new Date(item.expiresAt).getTime();
  if (Number.isNaN(expMs)) return false;
  return expMs < nowMs;
}

export function isAnnouncementScheduledForFuture(
  item: MentorAnnouncementItem,
  nowMs: number = Date.now()
): boolean {
  if (!item.publishAt) return false;
  const pubMs = new Date(item.publishAt).getTime();
  if (Number.isNaN(pubMs)) return false;
  return pubMs > nowMs;
}

function yearMatchesSemester(targetYear: string, currentSemester?: number): boolean {
  if (!targetYear || targetYear === "All" || !currentSemester) return true;
  const yearNum = Math.ceil(currentSemester / 2);
  const map: Record<number, string[]> = {
    1: ["I Year", "1st Year", "1"],
    2: ["II Year", "2nd Year", "2"],
    3: ["III Year", "3rd Year", "3"],
    4: ["IV Year", "4th Year", "4"],
  };
  return (map[yearNum] ?? []).some((v) => v.toLowerCase() === targetYear.toLowerCase());
}

export function isAnnouncementVisibleToStudent(
  item: MentorAnnouncementItem,
  student: {
    rollNo: string;
    department?: string;
    batchNo?: string;
    currentSemester?: number;
    classSection?: string;
  },
  nowMs: number = Date.now()
): boolean {
  if ((item.status ?? "PUBLISHED") !== "PUBLISHED") return false;
  if (isAnnouncementExpired(item, nowMs)) return false;
  if (isAnnouncementScheduledForFuture(item, nowMs)) return false;

  const targetRole = item.targetRole ?? "Students";
  if (targetRole === "Mentors" || item.recipientScope === "Mentors Only") return false;

  if (
    item.targetDepartment &&
    item.targetDepartment !== "All" &&
    student.department &&
    item.targetDepartment.toLowerCase() !== student.department.toLowerCase()
  ) {
    return false;
  }

  if (
    item.targetBatch &&
    item.targetBatch !== "All" &&
    student.batchNo &&
    item.targetBatch.toLowerCase() !== student.batchNo.toLowerCase()
  ) {
    return false;
  }

  if (item.targetYear && item.targetYear !== "All") {
    if (!yearMatchesSemester(item.targetYear, student.currentSemester)) return false;
  }

  if (item.targetSection && item.targetSection !== "All" && student.classSection) {
    const secNorm = item.targetSection.toUpperCase();
    const stuSecNorm = student.classSection.toUpperCase();
    if (stuSecNorm !== secNorm && !stuSecNorm.endsWith(`-${secNorm}`)) {
      return false;
    }
  }

  if (
    item.recipientScope === "Selected Cohort" &&
    item.recipientRolls &&
    item.recipientRolls.length > 0
  ) {
    return item.recipientRolls.some(
      (roll) => roll.trim().toUpperCase() === student.rollNo.trim().toUpperCase()
    );
  }

  return true;
}

export function isAnnouncementVisibleToMentor(
  item: MentorAnnouncementItem,
  mentor: { department?: string; batchNo?: string },
  nowMs: number = Date.now()
): boolean {
  if (item.authorRole === "mentor") return true;
  if ((item.status ?? "PUBLISHED") !== "PUBLISHED") return false;
  if (isAnnouncementExpired(item, nowMs)) return false;
  if (isAnnouncementScheduledForFuture(item, nowMs)) return false;
  if (item.targetRole === "Students") return false;
  if (
    item.targetDepartment &&
    item.targetDepartment !== "All" &&
    mentor.department &&
    item.targetDepartment.toLowerCase() !== mentor.department.toLowerCase()
  ) {
    return false;
  }
  if (
    item.targetBatch &&
    item.targetBatch !== "All" &&
    mentor.batchNo &&
    item.targetBatch.toLowerCase() !== mentor.batchNo.toLowerCase()
  ) {
    return false;
  }
  return true;
}

export function resetAnnouncementsForTests(): void {
  memoryList = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  notifyListeners();
}
