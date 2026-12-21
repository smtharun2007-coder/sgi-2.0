import type {
  LeapApplicationFieldsSnapshot,
  LeapApplicationLifecycleState,
  LeapEditableField,
  LeapModificationRequest,
  LeapRegistrationAuditEntry,
  LeapRegistrationWindow,
  LeapRegistrationWindowStatus,
  LeapStudentApplicationRecord,
} from "@/types/sgi";

/**
 * Pure domain enforcement rules for LEAP registrations, deadlines, locks, and modification workflows.
 * Parameterized by authoritative server timestamps (`nowMs`) rather than trusting local browser UI state.
 */

export function formatLifecycleStateLabel(state: LeapApplicationLifecycleState): string {
  switch (state) {
    case "MODIFICATION_REQUESTED":
      return "MODIFICATION REQUESTED";
    default:
      return state;
  }
}

export function validateCodingUrlStrict(
  url: string,
  expectedDomain: "leetcode.com" | "hackerrank.com",
  required = false
): boolean {
  const trimmed = url.trim();
  if (!trimmed) return !required;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return host === expectedDomain || host.endsWith("." + expectedDomain);
  } catch {
    return false;
  }
}

export function computeRegistrationWindowStatus(
  win: Pick<LeapRegistrationWindow, "openingAt" | "closingAt" | "manuallyClosedAt">,
  nowMs: number
): LeapRegistrationWindowStatus {
  if (win.manuallyClosedAt) return "CLOSED";
  const openMs = Date.parse(win.openingAt);
  const closeMs = Date.parse(win.closingAt);
  if (Number.isNaN(openMs) || Number.isNaN(closeMs) || closeMs <= openMs) {
    return "CLOSED";
  }
  if (nowMs < openMs) return "UPCOMING";
  if (nowMs >= closeMs) return "CLOSED";
  return "OPEN";
}

export function formatCountdownRemaining(targetIso: string, nowMs: number): string {
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return "Invalid deadline";
  const diff = targetMs - nowMs;
  if (diff <= 0) return "Deadline reached (0s)";
  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`, `${secs}s`);
  return parts.join(" ");
}

export function assertRegistrationWindowValid(
  openingAt: string,
  closingAt: string
): void {
  const openMs = Date.parse(openingAt);
  const closeMs = Date.parse(closingAt);
  if (Number.isNaN(openMs) || Number.isNaN(closeMs)) {
    throw new Error("Both opening date/time and closing deadline are required.");
  }
  if (closeMs <= openMs) {
    throw new Error("Closing deadline must be strictly later than opening date/time.");
  }
}

export function assertRegistrationPermitted(
  win: LeapRegistrationWindow | undefined,
  nowMs: number
): void {
  if (!win) {
    throw new Error("No active LEAP registration window was found.");
  }
  const status = computeRegistrationWindowStatus(win, nowMs);
  if (status === "UPCOMING") {
    throw new Error(
      `Registration has not opened yet. Opens on ${new Date(win.openingAt).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })}.`
    );
  }
  if (status === "CLOSED") {
    throw new Error(
      "Registration window is CLOSED. Deadline has expired and updates are no longer accepted."
    );
  }
}

export function createRegistrationWindow(params: {
  id: string;
  title: string;
  targetType: "ENROLLMENT" | "ACTIVITY";
  activityId?: string;
  batchNo: string;
  openingAt: string;
  closingAt: string;
  actorId: string;
  actorRole: "mentor" | "admin";
  nowMs: number;
}): LeapRegistrationWindow {
  if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
    throw new Error("Only Mentor or Admin can publish a LEAP registration window.");
  }
  if (!params.title.trim()) {
    throw new Error("Registration window title is required.");
  }
  assertRegistrationWindowValid(params.openingAt, params.closingAt);

  const nowIso = new Date(params.nowMs).toISOString();
  const auditEntry: LeapRegistrationAuditEntry = {
    id: `LRA-${params.nowMs}`,
    windowId: params.id,
    action: "CREATED",
    actorId: params.actorId,
    actorRole: params.actorRole,
    timestamp: nowIso,
    newClosingAt: params.closingAt,
    reason: `Published registration window (${params.title.trim()}).`,
  };

  return {
    id: params.id,
    title: params.title.trim(),
    targetType: params.targetType,
    activityId: params.activityId,
    batchNo: params.batchNo,
    openingAt: params.openingAt,
    closingAt: params.closingAt,
    createdBy: params.actorId,
    createdRole: params.actorRole,
    createdAt: nowIso,
    reopenedCount: 0,
    auditHistory: [auditEntry],
  };
}

export function closeRegistrationWindowManually(
  win: LeapRegistrationWindow,
  params: { actorId: string; actorRole: "mentor" | "admin"; reason: string; nowMs: number }
): LeapRegistrationWindow {
  if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
    throw new Error("Only Mentor or Admin can close a registration window.");
  }
  if (!params.reason.trim()) {
    throw new Error("Provide a reason before closing the registration window.");
  }
  const nowIso = new Date(params.nowMs).toISOString();
  const entry: LeapRegistrationAuditEntry = {
    id: `LRA-${params.nowMs}-${win.auditHistory.length + 1}`,
    windowId: win.id,
    action: "MANUALLY_CLOSED",
    actorId: params.actorId,
    actorRole: params.actorRole,
    timestamp: nowIso,
    previousClosingAt: win.closingAt,
    reason: params.reason.trim(),
  };

  return {
    ...win,
    manuallyClosedAt: nowIso,
    manuallyClosedBy: params.actorId,
    auditHistory: [entry, ...win.auditHistory],
  };
}

export function reopenRegistrationWindow(
  win: LeapRegistrationWindow,
  params: {
    actorId: string;
    actorRole: string;
    newClosingAt: string;
    reason: string;
    nowMs: number;
  }
): LeapRegistrationWindow {
  if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
    throw new Error(
      "Unauthorized: Only an authorized Mentor or Admin can reopen a closed registration window."
    );
  }
  if (!params.reason.trim()) {
    throw new Error("Audit reason is mandatory when reopening a closed registration window.");
  }
  const newCloseMs = Date.parse(params.newClosingAt);
  const openMs = Date.parse(win.openingAt);
  if (Number.isNaN(newCloseMs) || newCloseMs <= params.nowMs || newCloseMs <= openMs) {
    throw new Error(
      "New closing deadline must be in the future and after the opening timestamp."
    );
  }

  const currentStatus = computeRegistrationWindowStatus(win, params.nowMs);
  if (currentStatus === "OPEN") {
    throw new Error("Registration window is already OPEN.");
  }

  const nowIso = new Date(params.nowMs).toISOString();
  const auditEntry: LeapRegistrationAuditEntry = {
    id: `LRA-${params.nowMs}-${win.auditHistory.length + 1}`,
    windowId: win.id,
    action: "REOPENED",
    actorId: params.actorId,
    actorRole: params.actorRole,
    timestamp: nowIso,
    previousClosingAt: win.closingAt,
    newClosingAt: params.newClosingAt,
    reason: params.reason.trim(),
  };

  return {
    ...win,
    closingAt: params.newClosingAt,
    manuallyClosedAt: undefined,
    manuallyClosedBy: undefined,
    reopenedCount: win.reopenedCount + 1,
    lastReopenedBy: params.actorId,
    lastReopenedAt: nowIso,
    lastReopenReason: params.reason.trim(),
    auditHistory: [auditEntry, ...win.auditHistory],
  };
}

function validateApplicationFields(
  fields: LeapApplicationFieldsSnapshot,
  declarationAccepted: boolean
): void {
  if (fields.willing === "YES") {
    if (!fields.mentorId.trim()) {
      throw new Error("Assigned Mentor ID verification is required.");
    }
    if (!validateCodingUrlStrict(fields.leetcodeUrl, "leetcode.com", true)) {
      throw new Error(
        "Valid LeetCode profile URL starting with https://leetcode.com/... is required."
      );
    }
    if (!validateCodingUrlStrict(fields.hackerrankUrl, "hackerrank.com", true)) {
      throw new Error(
        "Valid HackerRank profile URL starting with https://www.hackerrank.com/... is required."
      );
    }
    if (!declarationAccepted) {
      throw new Error(
        "You must accept the LEAP programme attendance & discipline declaration."
      );
    }
  }
}

export function saveDraftApplication(
  app: LeapStudentApplicationRecord,
  params: {
    actorRoll: string;
    fields: LeapApplicationFieldsSnapshot;
    declarationAccepted: boolean;
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (app.studentRoll !== params.actorRoll) {
    throw new Error("Unauthorized: Students can only edit their own LEAP application.");
  }
  if (app.isLocked || app.lifecycleState !== "DRAFT") {
    throw new Error(
      "Application is LOCKED and cannot be saved as draft. Submit a Mentor modification request instead."
    );
  }
  const nowIso = new Date(params.nowMs).toISOString();
  const nextFields: LeapApplicationFieldsSnapshot = {
    ...params.fields,
    mentorId: params.fields.mentorId.trim(),
    mentorName: params.fields.mentorName.trim(),
    leetcodeUrl: params.fields.leetcodeUrl.trim(),
    hackerrankUrl: params.fields.hackerrankUrl.trim(),
  };

  return {
    ...app,
    fields: nextFields,
    declarationAccepted: params.declarationAccepted,
    history: [
      {
        id: `LAH-${params.nowMs}-${app.history.length + 1}`,
        timestamp: nowIso,
        actorId: params.actorRoll,
        actorRole: "student",
        action: "SAVED_DRAFT",
        stateAfter: "DRAFT",
        snapshot: nextFields,
        remarks: "Saved draft before final submission.",
      },
      ...app.history,
    ],
  };
}

export function submitAndLockApplication(
  app: LeapStudentApplicationRecord,
  win: LeapRegistrationWindow | undefined,
  params: {
    actorRoll: string;
    fields: LeapApplicationFieldsSnapshot;
    declarationAccepted: boolean;
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (app.studentRoll !== params.actorRoll) {
    throw new Error("Unauthorized: Students can only submit their own LEAP application.");
  }
  assertRegistrationPermitted(win, params.nowMs);

  // Enforce lock: only DRAFT or APPROVED-modification applications can submit
  const isApprovedModMode =
    app.lifecycleState === "APPROVED" && app.editableFieldsUnlocked.length > 0;

  if (app.isLocked && !isApprovedModMode) {
    throw new Error(
      "Application is LOCKED. You cannot edit, replace, or withdraw a submitted application without Mentor approval."
    );
  }

  const sanitized: LeapApplicationFieldsSnapshot = {
    willing: params.fields.willing,
    mentorId: params.fields.mentorId.trim(),
    mentorName: params.fields.mentorName.trim(),
    leetcodeUrl: params.fields.leetcodeUrl.trim(),
    hackerrankUrl: params.fields.hackerrankUrl.trim(),
  };

  if (isApprovedModMode) {
    const fieldKeys: LeapEditableField[] = [
      "willing",
      "mentorId",
      "leetcodeUrl",
      "hackerrankUrl",
    ];
    for (const key of fieldKeys) {
      if (
        !app.editableFieldsUnlocked.includes(key) &&
        sanitized[key] !== app.fields[key]
      ) {
        throw new Error(
          `Field "${key}" was not approved for modification and remains locked.`
        );
      }
    }
  }

  validateApplicationFields(sanitized, params.declarationAccepted);

  const nowIso = new Date(params.nowMs).toISOString();
  const nextEnrollmentDecision =
    sanitized.willing === "YES" ? "PENDING" : "NOT_WILLING";

  return {
    ...app,
    fields: sanitized,
    declarationAccepted: params.declarationAccepted,
    lifecycleState: "LOCKED",
    isLocked: true,
    editableFieldsUnlocked: [],
    submittedAt: app.submittedAt ?? nowIso,
    enrollmentDecision: isApprovedModMode
      ? sanitized.willing === "NO"
        ? "NOT_WILLING"
        : app.enrollmentDecision === "ACCEPTED"
          ? "ACCEPTED"
          : "PENDING"
      : nextEnrollmentDecision,
    history: [
      {
        id: `LAH-${params.nowMs}-${app.history.length + 1}`,
        timestamp: nowIso,
        actorId: params.actorRoll,
        actorRole: "student",
        action: isApprovedModMode ? "MODIFIED_AND_RELOCKED" : "SUBMITTED_LOCKED",
        stateAfter: "LOCKED",
        snapshot: sanitized,
        remarks: isApprovedModMode
          ? "Applied mentor-approved changes and automatically re-locked application."
          : "Initial LEAP application submitted and locked.",
      },
      ...app.history,
    ],
  };
}

export function updateApprovedCodingProfilesOnly(
  app: LeapStudentApplicationRecord,
  win: LeapRegistrationWindow | undefined,
  params: {
    actorRoll: string;
    leetcodeUrl: string;
    hackerrankUrl: string;
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (app.studentRoll !== params.actorRoll) {
    throw new Error("Unauthorized coding profile modification attempt.");
  }
  assertRegistrationPermitted(win, params.nowMs);

  const canEditCodingDirectly =
    app.lifecycleState === "DRAFT" ||
    (app.lifecycleState === "APPROVED" &&
      app.editableFieldsUnlocked.includes("leetcodeUrl") &&
      app.editableFieldsUnlocked.includes("hackerrankUrl"));

  if (app.isLocked && !canEditCodingDirectly) {
    throw new Error(
      "Coding profiles are LOCKED as part of your submitted LEAP application. Request Mentor modification approval to update URLs."
    );
  }

  const nextLeetcode = params.leetcodeUrl.trim();
  const nextHackerrank = params.hackerrankUrl.trim();
  if (!validateCodingUrlStrict(nextLeetcode, "leetcode.com", true)) {
    throw new Error("Invalid LeetCode URL. Use https://leetcode.com/...");
  }
  if (!validateCodingUrlStrict(nextHackerrank, "hackerrank.com", true)) {
    throw new Error("Invalid HackerRank URL. Use https://www.hackerrank.com/...");
  }

  const updatedFields: LeapApplicationFieldsSnapshot = {
    ...app.fields,
    leetcodeUrl: nextLeetcode,
    hackerrankUrl: nextHackerrank,
  };

  if (app.lifecycleState === "DRAFT") {
    return saveDraftApplication(app, {
      actorRoll: params.actorRoll,
      fields: updatedFields,
      declarationAccepted: app.declarationAccepted,
      nowMs: params.nowMs,
    });
  }

  return submitAndLockApplication(app, win, {
    actorRoll: params.actorRoll,
    fields: updatedFields,
    declarationAccepted: app.declarationAccepted,
    nowMs: params.nowMs,
  });
}

export function requestApplicationModification(
  app: LeapStudentApplicationRecord,
  params: {
    studentRoll: string;
    reason: string;
    requestedChanges: Partial<LeapApplicationFieldsSnapshot>;
    allowedFields: LeapEditableField[];
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (app.studentRoll !== params.studentRoll) {
    throw new Error("Unauthorized modification request.");
  }
  if (app.lifecycleState === "DRAFT" || !app.isLocked) {
    throw new Error("Submit your LEAP application before requesting a modification.");
  }
  if (app.modificationRequests.some((r) => r.decision === "PENDING")) {
    throw new Error(
      "A modification request is already pending Mentor decision. Wait for approval or rejection."
    );
  }
  if (!params.reason.trim()) {
    throw new Error("Explain why this modification is needed.");
  }
  if (params.allowedFields.length === 0) {
    throw new Error("Select at least one field to request modification for.");
  }

  if (
    params.allowedFields.includes("leetcodeUrl") &&
    params.requestedChanges.leetcodeUrl !== undefined &&
    !validateCodingUrlStrict(params.requestedChanges.leetcodeUrl, "leetcode.com", true)
  ) {
    throw new Error("Requested LeetCode URL must be a valid https://leetcode.com/... link.");
  }
  if (
    params.allowedFields.includes("hackerrankUrl") &&
    params.requestedChanges.hackerrankUrl !== undefined &&
    !validateCodingUrlStrict(
      params.requestedChanges.hackerrankUrl,
      "hackerrank.com",
      true
    )
  ) {
    throw new Error(
      "Requested HackerRank URL must be a valid https://www.hackerrank.com/... link."
    );
  }

  const nowIso = new Date(params.nowMs).toISOString();
  const modReq: LeapModificationRequest = {
    id: `LMOD-${params.nowMs}`,
    applicationId: app.id,
    studentRoll: app.studentRoll,
    studentName: app.studentName,
    requestDate: nowIso,
    reason: params.reason.trim(),
    originalValues: { ...app.fields },
    requestedChanges: { ...params.requestedChanges },
    allowedFields: [...params.allowedFields],
    decision: "PENDING",
  };

  // Original submitted application remains untouched and locked!
  return {
    ...app,
    lifecycleState: "MODIFICATION_REQUESTED",
    isLocked: true,
    editableFieldsUnlocked: [],
    modificationRequests: [modReq, ...app.modificationRequests],
    history: [
      {
        id: `LAH-${params.nowMs}-${app.history.length + 1}`,
        timestamp: nowIso,
        actorId: app.studentRoll,
        actorRole: "student",
        action: "MOD_REQUESTED",
        stateAfter: "MODIFICATION_REQUESTED",
        snapshot: { ...app.fields },
        remarks: `Modification requested (${params.allowedFields.join(", ")}): ${params.reason.trim()}`,
      },
      ...app.history,
    ],
  };
}

export function decideModificationRequest(
  app: LeapStudentApplicationRecord,
  params: {
    requestId: string;
    decision: "APPROVED" | "REJECTED";
    mentorId: string;
    mentorName: string;
    remarks: string;
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (!params.mentorId.trim()) {
    throw new Error("Authorized Mentor ID is required.");
  }
  const target = app.modificationRequests.find((r) => r.id === params.requestId);
  if (!target) {
    throw new Error("Modification request not found.");
  }
  if (target.decision !== "PENDING") {
    throw new Error("This modification request has already been decided.");
  }
  if (params.decision === "REJECTED" && !params.remarks.trim()) {
    throw new Error("Mentor remarks are mandatory when rejecting a modification request.");
  }

  const nowIso = new Date(params.nowMs).toISOString();
  const remarksClean =
    params.remarks.trim() ||
    (params.decision === "APPROVED"
      ? "Approved requested modification for permitted fields."
      : "");

  const updatedReqs = app.modificationRequests.map((req) =>
    req.id === params.requestId
      ? {
          ...req,
          decision: params.decision,
          mentorId: params.mentorId,
          mentorName: params.mentorName,
          decisionDate: nowIso,
          remarks: remarksClean,
        }
      : req
  );

  if (params.decision === "REJECTED") {
    // Original submitted application remains intact and locked!
    return {
      ...app,
      lifecycleState: "REJECTED",
      isLocked: true,
      editableFieldsUnlocked: [],
      modificationRequests: updatedReqs,
      mentorRemarks: remarksClean,
      reviewedByMentorId: params.mentorId,
      reviewedAt: nowIso,
      history: [
        {
          id: `LAH-${params.nowMs}-${app.history.length + 1}`,
          timestamp: nowIso,
          actorId: params.mentorId,
          actorRole: "mentor",
          action: "MOD_REJECTED",
          stateAfter: "REJECTED",
          snapshot: { ...app.fields },
          remarks: remarksClean,
        },
        ...app.history,
      ],
    };
  }

  // Approved: unlock ONLY requested permitted fields while preserving original snapshot in history
  return {
    ...app,
    lifecycleState: "APPROVED",
    isLocked: false,
    editableFieldsUnlocked: [...target.allowedFields],
    modificationRequests: updatedReqs,
    mentorRemarks: remarksClean,
    reviewedByMentorId: params.mentorId,
    reviewedAt: nowIso,
    history: [
      {
        id: `LAH-${params.nowMs}-${app.history.length + 1}`,
        timestamp: nowIso,
        actorId: params.mentorId,
        actorRole: "mentor",
        action: "MOD_APPROVED",
        stateAfter: "APPROVED",
        snapshot: { ...app.fields },
        remarks: `Unlocked fields [${target.allowedFields.join(", ")}]: ${remarksClean}`,
      },
      ...app.history,
    ],
  };
}

export function decideInitialEnrollment(
  app: LeapStudentApplicationRecord,
  params: {
    decision: "ACCEPTED" | "REJECTED";
    mentorId: string;
    mentorName: string;
    remarks: string;
    nowMs: number;
  }
): LeapStudentApplicationRecord {
  if (!params.mentorId.trim()) {
    throw new Error("Mentor ID is required.");
  }
  if (params.decision === "REJECTED" && !params.remarks.trim()) {
    throw new Error("Rejection reason is mandatory when rejecting a LEAP application.");
  }
  if (!app.isLocked && app.lifecycleState === "DRAFT") {
    throw new Error("Cannot review a DRAFT application before student submission.");
  }
  const nowIso = new Date(params.nowMs).toISOString();
  const cleanRemarks =
    params.remarks.trim() ||
    `Enrollment ${params.decision.toLowerCase()} by ${params.mentorName} (${params.mentorId}).`;

  return {
    ...app,
    enrollmentDecision: params.decision,
    lifecycleState: params.decision === "REJECTED" ? "REJECTED" : "LOCKED",
    isLocked: true,
    reviewedByMentorId: params.mentorId,
    reviewedAt: nowIso,
    mentorRemarks: cleanRemarks,
    history: [
      {
        id: `LAH-${params.nowMs}-${app.history.length + 1}`,
        timestamp: nowIso,
        actorId: params.mentorId,
        actorRole: "mentor",
        action:
          params.decision === "ACCEPTED"
            ? "ENROLLMENT_ACCEPTED"
            : "ENROLLMENT_REJECTED",
        stateAfter: params.decision === "REJECTED" ? "REJECTED" : "LOCKED",
        snapshot: { ...app.fields },
        remarks: cleanRemarks,
      },
      ...app.history,
    ],
  };
}


export interface LeapProgrammeMatchTarget {
  id: string;
  title: string;
  batchNo?: string;
}

export interface LeapSessionMatchTarget {
  programmeId?: string | null;
  track: string;
  batchNo?: string;
}

function normalizeBatchCode(batchNo?: string): string {
  return String(batchNo ?? "").trim().toUpperCase();
}

export function doesLeapSessionMatchProgramme(
  session: LeapSessionMatchTarget,
  programme: LeapProgrammeMatchTarget
): boolean {
  if (session.programmeId) {
    return session.programmeId === programme.id;
  }
  const trackMatches =
    session.track.trim().toLowerCase() === programme.title.trim().toLowerCase();
  if (!trackMatches) return false;
  const sessBatch = normalizeBatchCode(session.batchNo);
  const progBatch = normalizeBatchCode(programme.batchNo);
  if (!sessBatch || !progBatch || sessBatch === "ALL" || progBatch === "ALL") {
    return true;
  }
  return sessBatch === progBatch;
}

export function groupLeapSessionsByProgramme<
  P extends LeapProgrammeMatchTarget,
  S extends LeapSessionMatchTarget,
>(
  programmes: P[],
  sessions: S[]
): {
  groups: Array<{ programme: P; sessions: S[] }>;
  unlinkedSessions: S[];
} {
  const byProgId = new Map<string, S[]>();
  for (const p of programmes) {
    byProgId.set(p.id, []);
  }
  const unlinkedSessions: S[] = [];

  for (const s of sessions) {
    const exactMatch = s.programmeId
      ? programmes.find((p) => p.id === s.programmeId)
      : undefined;
    const matchedProgramme =
      exactMatch ??
      (!s.programmeId
        ? programmes.find((p) => doesLeapSessionMatchProgramme(s, p))
        : undefined);
    if (matchedProgramme) {
      byProgId.get(matchedProgramme.id)?.push(s);
    } else {
      unlinkedSessions.push(s);
    }
  }

  return {
    groups: programmes.map((programme) => ({
      programme,
      sessions: byProgId.get(programme.id) ?? [],
    })),
    unlinkedSessions,
  };
}

/**
 * Checks whether a student has an active, accepted LEAP enrollment (`willing === "YES"` and `ACCEPTED`).
 * Students who opted out (`NO` / `NOT_WILLING`), pending, rejected, or unsubmitted are NOT enrolled.
 */
export function isStudentEnrolledInLeap(
  app: Pick<LeapStudentApplicationRecord, "enrollmentDecision" | "fields"> | null | undefined
): boolean {
  return Boolean(
    app &&
      app.fields?.willing === "YES" &&
      app.enrollmentDecision === "ACCEPTED"
  );
}

function normalizeDateTokenToIso(token: string): string | null {
  const trimmed = token.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const dmy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return null;
}

function formatIsoToDDMMYYYY(iso: string): string {
  const parts = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : iso;
}

export function extractActivityDateBounds(
  dateLabel?: string | null,
  explicitStart?: string | null,
  explicitEnd?: string | null
): { startDate: string | null; endDate: string | null } {
  const startFromExplicit = explicitStart ? normalizeDateTokenToIso(explicitStart) : null;
  const endFromExplicit = explicitEnd ? normalizeDateTokenToIso(explicitEnd) : null;
  if (startFromExplicit) {
    const endResolved = endFromExplicit && endFromExplicit >= startFromExplicit ? endFromExplicit : startFromExplicit;
    return { startDate: startFromExplicit, endDate: endResolved };
  }
  const tokens = (dateLabel ?? "").match(/\b(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})\b/g) ?? [];
  const first = tokens[0] ? normalizeDateTokenToIso(tokens[0]) : null;
  const second = tokens[1] ? normalizeDateTokenToIso(tokens[1]) : null;
  if (!first) return { startDate: null, endDate: null };
  return {
    startDate: first,
    endDate: second && second >= first ? second : first,
  };
}

export function isSessionDateWithinActivityRange(
  sessionDate: string,
  startDate: string | null | undefined,
  endDate: string | null | undefined
): boolean {
  const isoSession = normalizeDateTokenToIso(sessionDate);
  const isoStart = startDate ? normalizeDateTokenToIso(startDate) : null;
  if (!isoSession || !isoStart) return true;
  const isoEnd = endDate ? normalizeDateTokenToIso(endDate) ?? isoStart : isoStart;
  return isoSession >= isoStart && isoSession <= isoEnd;
}

export function assertSessionDateWithinActivityDates(
  sessionDate: string,
  activityTitle: string,
  startDate: string | null | undefined,
  endDate: string | null | undefined
): void {
  const isoSession = normalizeDateTokenToIso(sessionDate);
  const isoStart = startDate ? normalizeDateTokenToIso(startDate) : null;
  if (!isoSession || !isoStart) return;
  const isoEnd = endDate ? normalizeDateTokenToIso(endDate) ?? isoStart : isoStart;
  if (isoSession < isoStart || isoSession > isoEnd) {
    const rangeLabel =
      isoStart === isoEnd
        ? formatIsoToDDMMYYYY(isoStart)
        : `${formatIsoToDDMMYYYY(isoStart)} to ${formatIsoToDDMMYYYY(isoEnd)}`;
    throw new Error(
      `Session date (${formatIsoToDDMMYYYY(isoSession)}) must fall within linked activity "${activityTitle}" dates (${rangeLabel}).`
    );
  }
}
