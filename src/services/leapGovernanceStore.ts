import {
  assertRegistrationPermitted,
  closeRegistrationWindowManually,
  computeRegistrationWindowStatus,
  createRegistrationWindow,
  decideInitialEnrollment,
  decideModificationRequest,
  extractActivityDateBounds,
  isStudentEnrolledInLeap,
  reopenRegistrationWindow,
  requestApplicationModification,
  saveDraftApplication,
  submitAndLockApplication,
  updateApprovedCodingProfilesOnly,
} from "@/domain/leapRules";
import type {
  LeapApplicationFieldsSnapshot,
  LeapEditableField,
  LeapRegistrationWindow,
  LeapStudentApplicationRecord,
} from "@/types/sgi";

export interface LeapActivityCatalogItem {
  id: string;
  title: string;
  type: "TRAINING" | "MEETING" | "WORKSHOP" | "OTHER";
  dateLabel: string;
  startDate?: string | null;
  endDate?: string | null;
  venue: string;
  description: string;
  windowId: string;
  registeredRolls: string[];
}

export interface LeapGovernanceSnapshot {
  serverOffsetMs: number;
  windows: LeapRegistrationWindow[];
  applications: LeapStudentApplicationRecord[];
  activities: LeapActivityCatalogItem[];
}

const STORAGE_KEY = "sgi-2-leap-governance-v1";
const listeners = new Set<() => void>();

function isoOffsetFromBase(baseMs: number, hoursDelta: number): string {
  return new Date(baseMs + hoursDelta * 3600 * 1000).toISOString();
}

function buildInitialSnapshot(anchorMs: number = Date.now()): LeapGovernanceSnapshot {
  const enrollmentOpenWindow: LeapRegistrationWindow = {
    id: "LRW-ENROLL-2026",
    title: "Batch 11TCS20 LEAP Enrollment Cycle (2026–27)",
    targetType: "ENROLLMENT",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, -24 * 10),
    closingAt: isoOffsetFromBase(anchorMs, 24 * 5),
    createdBy: "MTR-CSE-014",
    createdRole: "mentor",
    createdAt: isoOffsetFromBase(anchorMs, -24 * 11),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-INIT-1",
        windowId: "LRW-ENROLL-2026",
        action: "CREATED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        timestamp: isoOffsetFromBase(anchorMs, -24 * 11),
        newClosingAt: isoOffsetFromBase(anchorMs, 24 * 5),
        reason: "Published Semester 5 LEAP cohort enrollment window.",
      },
    ],
  };

  const enrollmentClosedWindow: LeapRegistrationWindow = {
    id: "LRW-ENROLL-2025",
    title: "Batch 11TCS20 Pre-Placement Induction (Sem 4 Archive)",
    targetType: "ENROLLMENT",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, -24 * 90),
    closingAt: isoOffsetFromBase(anchorMs, -24 * 60),
    createdBy: "ADMIN-001",
    createdRole: "admin",
    createdAt: isoOffsetFromBase(anchorMs, -24 * 92),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-INIT-0B",
        windowId: "LRW-ENROLL-2025",
        action: "AUTO_CLOSED",
        actorId: "SYSTEM",
        actorRole: "system",
        timestamp: isoOffsetFromBase(anchorMs, -24 * 60),
        previousClosingAt: isoOffsetFromBase(anchorMs, -24 * 60),
        reason: "Deadline reached — automatically closed by server clock.",
      },
      {
        id: "LRA-INIT-0A",
        windowId: "LRW-ENROLL-2025",
        action: "CREATED",
        actorId: "ADMIN-001",
        actorRole: "admin",
        timestamp: isoOffsetFromBase(anchorMs, -24 * 92),
        newClosingAt: isoOffsetFromBase(anchorMs, -24 * 60),
        reason: "Opened Semester 4 LEAP onboarding cycle.",
      },
    ],
  };

  const actWin1: LeapRegistrationWindow = {
    id: "LRW-ACT-1",
    title: "Aptitude & Quantitative Sprint Registration",
    targetType: "ACTIVITY",
    activityId: "MLA-1",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, -48),
    closingAt: isoOffsetFromBase(anchorMs, 72),
    createdBy: "MTR-CSE-014",
    createdRole: "mentor",
    createdAt: isoOffsetFromBase(anchorMs, -50),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-ACT-1",
        windowId: "LRW-ACT-1",
        action: "CREATED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        timestamp: isoOffsetFromBase(anchorMs, -50),
        newClosingAt: isoOffsetFromBase(anchorMs, 72),
        reason: "Opened registration for Aptitude & Quantitative Sprint.",
      },
    ],
  };

  const actWin2: LeapRegistrationWindow = {
    id: "LRW-ACT-2",
    title: "Resume & System Design Clinic Registration",
    targetType: "ACTIVITY",
    activityId: "MLA-2",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, -24),
    closingAt: isoOffsetFromBase(anchorMs, 120),
    createdBy: "MTR-CSE-014",
    createdRole: "mentor",
    createdAt: isoOffsetFromBase(anchorMs, -25),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-ACT-2",
        windowId: "LRW-ACT-2",
        action: "CREATED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        timestamp: isoOffsetFromBase(anchorMs, -25),
        newClosingAt: isoOffsetFromBase(anchorMs, 120),
        reason: "Opened registration for Resume & System Design Clinic.",
      },
    ],
  };

  const actWin3Expired: LeapRegistrationWindow = {
    id: "LRW-ACT-3",
    title: "Early Diagnostic Coding Challenge Registration",
    targetType: "ACTIVITY",
    activityId: "MLA-3",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, -24 * 12),
    closingAt: isoOffsetFromBase(anchorMs, -24 * 2),
    createdBy: "MTR-CSE-014",
    createdRole: "mentor",
    createdAt: isoOffsetFromBase(anchorMs, -24 * 13),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-ACT-3B",
        windowId: "LRW-ACT-3",
        action: "AUTO_CLOSED",
        actorId: "SYSTEM",
        actorRole: "system",
        timestamp: isoOffsetFromBase(anchorMs, -24 * 2),
        previousClosingAt: isoOffsetFromBase(anchorMs, -24 * 2),
        reason: "Deadline reached — automatically closed.",
      },
      {
        id: "LRA-ACT-3A",
        windowId: "LRW-ACT-3",
        action: "CREATED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        timestamp: isoOffsetFromBase(anchorMs, -24 * 13),
        newClosingAt: isoOffsetFromBase(anchorMs, -24 * 2),
        reason: "Published Diagnostic Coding Challenge registration.",
      },
    ],
  };

  const actWin4Upcoming: LeapRegistrationWindow = {
    id: "LRW-ACT-4",
    title: "Pre-Placement Cohort Briefing Registration",
    targetType: "ACTIVITY",
    activityId: "MLA-4",
    batchNo: "11TCS20",
    openingAt: isoOffsetFromBase(anchorMs, 24 * 2),
    closingAt: isoOffsetFromBase(anchorMs, 24 * 10),
    createdBy: "MTR-CSE-014",
    createdRole: "mentor",
    createdAt: isoOffsetFromBase(anchorMs, -4),
    reopenedCount: 0,
    auditHistory: [
      {
        id: "LRA-ACT-4",
        windowId: "LRW-ACT-4",
        action: "CREATED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        timestamp: isoOffsetFromBase(anchorMs, -4),
        newClosingAt: isoOffsetFromBase(anchorMs, 24 * 10),
        reason: "Scheduled upcoming cohort briefing registration.",
      },
    ],
  };

  const aaravSnapshot: LeapApplicationFieldsSnapshot = {
    willing: "YES",
    mentorId: "MTR-CSE-014",
    mentorName: "Dr. Meenakshi Sundaram",
    leetcodeUrl: "https://leetcode.com/u/aaravkarthik22",
    hackerrankUrl: "https://www.hackerrank.com/profile/aaravkarthik22",
  };

  const divyaSnapshot: LeapApplicationFieldsSnapshot = {
    willing: "YES",
    mentorId: "MTR-CSE-014",
    mentorName: "Dr. Meenakshi Sundaram",
    leetcodeUrl: "https://leetcode.com/u/divya_b22",
    hackerrankUrl: "https://www.hackerrank.com/profile/divya_22cse019",
  };

  const nithyaSnapshot: LeapApplicationFieldsSnapshot = {
    willing: "YES",
    mentorId: "MTR-CSE-014",
    mentorName: "Dr. Meenakshi Sundaram",
    leetcodeUrl: "https://leetcode.com/u/nithya_n",
    hackerrankUrl: "https://www.hackerrank.com/profile/nithya_22cse064",
  };

  return {
    serverOffsetMs: 0,
    windows: [
      enrollmentOpenWindow,
      actWin1,
      actWin2,
      actWin3Expired,
      actWin4Upcoming,
      enrollmentClosedWindow,
    ],
    applications: [
      {
        id: "LA-289",
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchNo: "11TCS20",
        windowId: "LRW-ENROLL-2026",
        enrollmentDecision: "ACCEPTED",
        lifecycleState: "LOCKED",
        isLocked: true,
        editableFieldsUnlocked: [],
        fields: aaravSnapshot,
        declarationAccepted: true,
        submittedAt: isoOffsetFromBase(anchorMs, -24 * 8),
        reviewedByMentorId: "MTR-CSE-014",
        reviewedAt: isoOffsetFromBase(anchorMs, -24 * 7),
        mentorRemarks: "Verified coding profiles and active PACC SUPER standing.",
        modificationRequests: [],
        history: [
          {
            id: "LAH-289-2",
            timestamp: isoOffsetFromBase(anchorMs, -24 * 7),
            actorId: "MTR-CSE-014",
            actorRole: "mentor",
            action: "ENROLLMENT_ACCEPTED",
            stateAfter: "LOCKED",
            snapshot: aaravSnapshot,
            remarks: "Verified coding profiles and active PACC SUPER standing.",
          },
          {
            id: "LAH-289-1",
            timestamp: isoOffsetFromBase(anchorMs, -24 * 8),
            actorId: "22CSE048",
            actorRole: "student",
            action: "SUBMITTED_LOCKED",
            stateAfter: "LOCKED",
            snapshot: aaravSnapshot,
            remarks: "Initial LEAP application submitted and locked.",
          },
        ],
      },
      {
        id: "LA-301",
        studentRoll: "22CSE064",
        studentName: "Nithya Narayanan",
        batchNo: "11TCS20",
        windowId: "LRW-ENROLL-2026",
        enrollmentDecision: "PENDING",
        lifecycleState: "LOCKED",
        isLocked: true,
        editableFieldsUnlocked: [],
        fields: nithyaSnapshot,
        declarationAccepted: true,
        submittedAt: isoOffsetFromBase(anchorMs, -18),
        modificationRequests: [],
        history: [
          {
            id: "LAH-301-1",
            timestamp: isoOffsetFromBase(anchorMs, -18),
            actorId: "22CSE064",
            actorRole: "student",
            action: "SUBMITTED_LOCKED",
            stateAfter: "LOCKED",
            snapshot: nithyaSnapshot,
            remarks: "Initial LEAP application submitted and locked.",
          },
        ],
      },
      {
        id: "LA-284",
        studentRoll: "22CSE019",
        studentName: "Divya Bharathi",
        batchNo: "11TCS20",
        windowId: "LRW-ENROLL-2026",
        enrollmentDecision: "ACCEPTED",
        lifecycleState: "MODIFICATION_REQUESTED",
        isLocked: true,
        editableFieldsUnlocked: [],
        fields: divyaSnapshot,
        declarationAccepted: true,
        submittedAt: isoOffsetFromBase(anchorMs, -24 * 8),
        reviewedByMentorId: "MTR-CSE-014",
        reviewedAt: isoOffsetFromBase(anchorMs, -24 * 7),
        mentorRemarks: "Verified ELITE cohort standing.",
        modificationRequests: [
          {
            id: "LMOD-284-1",
            applicationId: "LA-284",
            studentRoll: "22CSE019",
            studentName: "Divya Bharathi",
            requestDate: isoOffsetFromBase(anchorMs, -6),
            reason: "Migrated primary competitive handle to new LeetCode username.",
            originalValues: divyaSnapshot,
            requestedChanges: {
              leetcodeUrl: "https://leetcode.com/u/divya_bharathi_dev",
            },
            allowedFields: ["leetcodeUrl"],
            decision: "PENDING",
          },
        ],
        history: [
          {
            id: "LAH-284-3",
            timestamp: isoOffsetFromBase(anchorMs, -6),
            actorId: "22CSE019",
            actorRole: "student",
            action: "MOD_REQUESTED",
            stateAfter: "MODIFICATION_REQUESTED",
            snapshot: divyaSnapshot,
            remarks:
              "Modification requested (leetcodeUrl): Migrated primary competitive handle to new LeetCode username.",
          },
          {
            id: "LAH-284-2",
            timestamp: isoOffsetFromBase(anchorMs, -24 * 7),
            actorId: "MTR-CSE-014",
            actorRole: "mentor",
            action: "ENROLLMENT_ACCEPTED",
            stateAfter: "LOCKED",
            snapshot: divyaSnapshot,
            remarks: "Verified ELITE cohort standing.",
          },
        ],
      },
    ],
    activities: [
      {
        id: "MLA-1",
        title: "Aptitude & Quantitative Sprint",
        type: "TRAINING",
        dateLabel: "2026-12-10 · 10:00 AM",
        venue: "Placement Seminar Hall B",
        description:
          "Timed problem-solving bootcamp covering Permutations, Probability & Data Interpretation.",
        windowId: "LRW-ACT-1",
        registeredRolls: ["22CSE048", "22CSE019"],
      },
      {
        id: "MLA-2",
        title: "Resume & System Design Clinic",
        type: "WORKSHOP",
        dateLabel: "2026-12-14 · 02:00 PM",
        venue: "CSE Innovation Studio",
        description:
          "1-on-1 resume critique and scalable backend architecture walkthrough with alumni mentors.",
        windowId: "LRW-ACT-2",
        registeredRolls: ["22CSE019"],
      },
      {
        id: "MLA-3",
        title: "Early Diagnostic Coding Challenge",
        type: "TRAINING",
        dateLabel: "2026-12-03 · 09:30 AM",
        venue: "Central Assessment Lab",
        description:
          "Baseline DSA timed diagnostic test (closed once registration deadline passed).",
        windowId: "LRW-ACT-3",
        registeredRolls: ["22CSE048", "22CSE019", "22CSE031"],
      },
      {
        id: "MLA-4",
        title: "Pre-Placement Cohort Briefing",
        type: "MEETING",
        dateLabel: "2026-12-18 · 04:00 PM",
        venue: "Main Auditorium",
        description:
          "Mandatory orientation on Drive Round guidelines, attendance thresholds & PACC eligibility.",
        windowId: "LRW-ACT-4",
        registeredRolls: [],
      },
    ],
  };
}

let inMemoryCache: LeapGovernanceSnapshot | null = null;

function notify(): void {
  listeners.forEach((cb) => cb());
}

export function subscribeLeapStore(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) {
      inMemoryCache = null;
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

export function loadLeapSnapshot(): LeapGovernanceSnapshot {
  if (inMemoryCache) return inMemoryCache;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as LeapGovernanceSnapshot;
        if (parsed && Array.isArray(parsed.windows) && Array.isArray(parsed.applications)) {
          inMemoryCache = parsed;
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh initial snapshot
    }
  }
  const initial = buildInitialSnapshot();
  persistSnapshot(initial);
  return initial;
}

function persistSnapshot(snapshot: LeapGovernanceSnapshot): void {
  inMemoryCache = snapshot;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota issues
    }
  }
  notify();
}

export function resetLeapStoreForTests(anchorMs?: number): LeapGovernanceSnapshot {
  const fresh = buildInitialSnapshot(anchorMs);
  persistSnapshot(fresh);
  return fresh;
}

export function getAuthoritativeNowMs(): number {
  const snap = loadLeapSnapshot();
  return Date.now() + snap.serverOffsetMs;
}

export function setServerClockOffsetForVerification(offsetMs: number): void {
  const snap = loadLeapSnapshot();
  persistSnapshot({ ...snap, serverOffsetMs: offsetMs });
}

export function getStudentApplicationOrDraft(
  studentRoll: string,
  studentName = "Student User",
  batchNo = "11TCS20"
): LeapStudentApplicationRecord {
  const snap = loadLeapSnapshot();
  const normalizedRoll = studentRoll.trim().toUpperCase();
  const existing = snap.applications.find(
    (a) => a.studentRoll.toUpperCase() === normalizedRoll
  );
  if (existing) return existing;

  const defaultWindow = snap.windows.find((w) => w.targetType === "ENROLLMENT");
  return {
    id: `LA-DRAFT-${normalizedRoll}`,
    studentRoll: normalizedRoll,
    studentName,
    batchNo,
    windowId: defaultWindow?.id ?? "LRW-ENROLL-2026",
    enrollmentDecision: "NOT_SUBMITTED",
    lifecycleState: "DRAFT",
    isLocked: false,
    editableFieldsUnlocked: [],
    fields: {
      willing: "YES",
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      leetcodeUrl: "",
      hackerrankUrl: "",
    },
    declarationAccepted: false,
    modificationRequests: [],
    history: [],
  };
}

export const leapGovernanceService = {
  getSnapshot(): LeapGovernanceSnapshot {
    return loadLeapSnapshot();
  },

  publishRegistrationWindow(params: {
    title: string;
    targetType: "ENROLLMENT" | "ACTIVITY";
    activityId?: string;
    batchNo: string;
    openingAt: string;
    closingAt: string;
    actorId: string;
    actorRole: "mentor" | "admin";
  }): LeapRegistrationWindow {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const win = createRegistrationWindow({
      id: `LRW-${nowMs}`,
      ...params,
      nowMs,
    });
    persistSnapshot({
      ...snap,
      windows: [win, ...snap.windows],
    });
    return win;
  },

  createActivityWithDeadline(params: {
    title: string;
    type: LeapActivityCatalogItem["type"];
    dateLabel: string;
    startDate?: string | null;
    endDate?: string | null;
    venue: string;
    description: string;
    openingAt: string;
    closingAt: string;
    batchNo: string;
    actorId: string;
    actorRole: "mentor" | "admin";
  }): { activity: LeapActivityCatalogItem; window: LeapRegistrationWindow } {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const activityId = `MLA-${nowMs}`;
    const windowId = `LRW-ACT-${nowMs}`;
    const bounds = extractActivityDateBounds(
      params.dateLabel,
      params.startDate ?? null,
      params.endDate ?? null
    );
    const win = createRegistrationWindow({
      id: windowId,
      title: `${params.title.trim()} Registration`,
      targetType: "ACTIVITY",
      activityId,
      batchNo: params.batchNo,
      openingAt: params.openingAt,
      closingAt: params.closingAt,
      actorId: params.actorId,
      actorRole: params.actorRole,
      nowMs,
    });
    const activity: LeapActivityCatalogItem = {
      id: activityId,
      title: params.title.trim(),
      type: params.type,
      dateLabel: params.dateLabel.trim(),
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      venue: params.venue.trim(),
      description: params.description.trim(),
      windowId,
      registeredRolls: [],
    };
    persistSnapshot({
      ...snap,
      windows: [win, ...snap.windows],
      activities: [activity, ...snap.activities],
    });
    return { activity, window: win };
  },

  closeWindowManually(params: {
    windowId: string;
    actorId: string;
    actorRole: "mentor" | "admin";
    reason: string;
  }): LeapRegistrationWindow {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const existing = snap.windows.find((w) => w.id === params.windowId);
    if (!existing) throw new Error("Registration window not found.");
    const updated = closeRegistrationWindowManually(existing, {
      ...params,
      nowMs,
    });
    persistSnapshot({
      ...snap,
      windows: snap.windows.map((w) => (w.id === existing.id ? updated : w)),
    });
    return updated;
  },

  reopenWindow(params: {
    windowId: string;
    actorId: string;
    actorRole: string;
    newClosingAt: string;
    reason: string;
  }): LeapRegistrationWindow {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const existing = snap.windows.find((w) => w.id === params.windowId);
    if (!existing) throw new Error("Registration window not found.");
    const updated = reopenRegistrationWindow(existing, {
      ...params,
      nowMs,
    });
    persistSnapshot({
      ...snap,
      windows: snap.windows.map((w) => (w.id === existing.id ? updated : w)),
    });
    return updated;
  },

  deleteWindow(params: {
    windowId: string;
    actorRole: "mentor" | "admin";
  }): LeapRegistrationWindow {
    if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
      throw new Error("Only Mentor or Admin can delete a registration window.");
    }
    const snap = loadLeapSnapshot();
    const existing = snap.windows.find((w) => w.id === params.windowId);
    if (!existing) throw new Error("Registration window not found.");

    const appCount = snap.applications.filter((a) => a.windowId === existing.id).length;
    const linkedActivity = existing.activityId
      ? snap.activities.find((a) => a.id === existing.activityId)
      : snap.activities.find((a) => a.windowId === existing.id);
    const regCount = linkedActivity?.registeredRolls.length ?? 0;

    if (appCount > 0 || regCount > 0) {
      throw new Error(
        `Cannot delete registration window: ${appCount} student application(s) and ${regCount} activity registration(s) already exist. Close the window instead.`
      );
    }

    persistSnapshot({
      ...snap,
      windows: snap.windows.filter((w) => w.id !== existing.id),
      activities: snap.activities.filter((a) => a.windowId !== existing.id),
    });
    return existing;
  },

  registerForActivity(params: {
    activityId: string;
    studentRoll: string;
  }): void {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const act = snap.activities.find((a) => a.id === params.activityId);
    if (!act) throw new Error("Activity not found.");
    const win = snap.windows.find((w) => w.id === act.windowId);
    assertRegistrationPermitted(win, nowMs);

    const roll = params.studentRoll.trim().toUpperCase();
    const app = snap.applications.find((a) => a.studentRoll.toUpperCase() === roll);
    if (!app) {
      throw new Error(
        "Only enrolled LEAP students can register for LEAP activities. Submit your LEAP enrollment application first."
      );
    }
    if (app.fields.willing !== "YES" || app.enrollmentDecision === "NOT_WILLING") {
      throw new Error(
        "Students who opted out of LEAP (Willing: No) cannot register for LEAP activities."
      );
    }
    if (!isStudentEnrolledInLeap(app)) {
      throw new Error(
        "Your LEAP enrollment must be Accepted by your Mentor before registering for LEAP activities."
      );
    }

    if (act.registeredRolls.includes(roll)) return;

    persistSnapshot({
      ...snap,
      activities: snap.activities.map((a) =>
        a.id === act.id
          ? { ...a, registeredRolls: [...a.registeredRolls, roll] }
          : a
      ),
    });
  },

  cancelActivityRegistration(params: {
    activityId: string;
    studentRoll: string;
  }): void {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const act = snap.activities.find((a) => a.id === params.activityId);
    if (!act) throw new Error("Activity not found.");
    const win = snap.windows.find((w) => w.id === act.windowId);
    // Registration status changes must stop after deadline closes!
    assertRegistrationPermitted(win, nowMs);

    const roll = params.studentRoll.trim().toUpperCase();
    persistSnapshot({
      ...snap,
      activities: snap.activities.map((a) =>
        a.id === act.id
          ? {
              ...a,
              registeredRolls: a.registeredRolls.filter((r) => r !== roll),
            }
          : a
      ),
    });
  },

  saveStudentDraft(params: {
    studentRoll: string;
    studentName: string;
    batchNo: string;
    fields: LeapApplicationFieldsSnapshot;
    declarationAccepted: boolean;
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const current = getStudentApplicationOrDraft(
      params.studentRoll,
      params.studentName,
      params.batchNo
    );
    const updated = saveDraftApplication(current, {
      actorRoll: params.studentRoll.trim().toUpperCase(),
      fields: params.fields,
      declarationAccepted: params.declarationAccepted,
      nowMs,
    });
    const existsInList = snap.applications.some((a) => a.id === updated.id);
    persistSnapshot({
      ...snap,
      applications: existsInList
        ? snap.applications.map((a) => (a.id === updated.id ? updated : a))
        : [updated, ...snap.applications],
    });
    return updated;
  },

  submitStudentApplication(params: {
    studentRoll: string;
    studentName: string;
    batchNo: string;
    windowId: string;
    fields: LeapApplicationFieldsSnapshot;
    declarationAccepted: boolean;
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const win = snap.windows.find((w) => w.id === params.windowId);
    const current = getStudentApplicationOrDraft(
      params.studentRoll,
      params.studentName,
      params.batchNo
    );
    const updated = submitAndLockApplication(current, win, {
      actorRoll: params.studentRoll.trim().toUpperCase(),
      fields: params.fields,
      declarationAccepted: params.declarationAccepted,
      nowMs,
    });
    const existsInList = snap.applications.some((a) => a.id === updated.id);
    persistSnapshot({
      ...snap,
      applications: existsInList
        ? snap.applications.map((a) => (a.id === updated.id ? updated : a))
        : [updated, ...snap.applications],
    });
    return updated;
  },

  updateStudentCodingProfiles(params: {
    studentRoll: string;
    leetcodeUrl: string;
    hackerrankUrl: string;
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const current = getStudentApplicationOrDraft(params.studentRoll);
    const win = snap.windows.find((w) => w.id === current.windowId);
    const updated = updateApprovedCodingProfilesOnly(current, win, {
      actorRoll: params.studentRoll.trim().toUpperCase(),
      leetcodeUrl: params.leetcodeUrl,
      hackerrankUrl: params.hackerrankUrl,
      nowMs,
    });
    const existsInList = snap.applications.some((a) => a.id === updated.id);
    persistSnapshot({
      ...snap,
      applications: existsInList
        ? snap.applications.map((a) => (a.id === updated.id ? updated : a))
        : [updated, ...snap.applications],
    });
    return updated;
  },

  requestModification(params: {
    studentRoll: string;
    reason: string;
    requestedChanges: Partial<LeapApplicationFieldsSnapshot>;
    allowedFields: LeapEditableField[];
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const current = getStudentApplicationOrDraft(params.studentRoll);
    const updated = requestApplicationModification(current, {
      ...params,
      studentRoll: params.studentRoll.trim().toUpperCase(),
      nowMs,
    });
    persistSnapshot({
      ...snap,
      applications: snap.applications.map((a) => (a.id === updated.id ? updated : a)),
    });
    return updated;
  },

  decideModification(params: {
    applicationId: string;
    requestId: string;
    decision: "APPROVED" | "REJECTED";
    mentorId: string;
    mentorName: string;
    remarks: string;
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const app = snap.applications.find((a) => a.id === params.applicationId);
    if (!app) throw new Error("Student LEAP application not found.");
    const updated = decideModificationRequest(app, {
      ...params,
      nowMs,
    });
    persistSnapshot({
      ...snap,
      applications: snap.applications.map((a) => (a.id === updated.id ? updated : a)),
    });
    return updated;
  },

  decideEnrollment(params: {
    applicationId: string;
    decision: "ACCEPTED" | "REJECTED";
    mentorId: string;
    mentorName: string;
    remarks: string;
  }): LeapStudentApplicationRecord {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const app = snap.applications.find((a) => a.id === params.applicationId);
    if (!app) throw new Error("Student LEAP application not found.");
    const updated = decideInitialEnrollment(app, {
      ...params,
      nowMs,
    });
    persistSnapshot({
      ...snap,
      applications: snap.applications.map((a) => (a.id === updated.id ? updated : a)),
    });
    return updated;
  },

  getWindowStatus(windowId: string) {
    const snap = loadLeapSnapshot();
    const nowMs = Date.now() + snap.serverOffsetMs;
    const win = snap.windows.find((w) => w.id === windowId);
    return win ? computeRegistrationWindowStatus(win, nowMs) : "CLOSED";
  },
};
