import {
  AUTO_SYNC_INTERVAL_MS,
  CODING_PLATFORMS,
  findDuplicatePlatformOwner,
  getManualRefreshRemainingSeconds,
  isPlatformDueForScheduledSync,
  validateAndParseCodingProfileUrl,
} from "@/domain/codingProfileRules";
import { validateGoogleDriveAttachmentUrl } from "@/domain/announcementSanitizer";
import { fetchPlatformPublicSnapshot } from "@/services/codingProfileProviders";
import type {
  CodingManualClaim,
  CodingPlatform,
  CodingProfilesStoreState,
  CodingSyncJobLog,
  ConnectedCodingPlatformRecord,
} from "@/types/coding";

const STORAGE_KEY = "sgi-2-coding-profiles-v1";
const listeners = new Set<() => void>();

export class DuplicateCodingProfileError extends Error {
  readonly existingOwnerRollNo: string;
  readonly platform: CodingPlatform;
  readonly username: string;

  constructor(platform: CodingPlatform, username: string, existingOwnerRollNo: string) {
    super(
      `${platform} handle "@${username}" is already linked to student ${existingOwnerRollNo}. Confirm reassignment before claiming it.`
    );
    this.name = "DuplicateCodingProfileError";
    this.existingOwnerRollNo = existingOwnerRollNo;
    this.platform = platform;
    this.username = username;
  }
}

let memoryState: CodingProfilesStoreState | null = null;

export function createEmptyCodingProfilesState(): CodingProfilesStoreState {
  const nextRun = new Date(Date.now() + AUTO_SYNC_INTERVAL_MS).toISOString();
  return {
    records: [],
    claims: [],
    syncLogs: [],
    lastScheduledRunAt: null,
    nextScheduledRunAt: nextRun,
  };
}

function createEmptyState(): CodingProfilesStoreState {
  return createEmptyCodingProfilesState();
}

function notify(): void {
  listeners.forEach((cb) => cb());
}

function readState(): CodingProfilesStoreState {
  if (memoryState) return memoryState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CodingProfilesStoreState>;
        if (parsed && Array.isArray(parsed.records)) {
          memoryState = {
            records: parsed.records,
            claims: Array.isArray(parsed.claims) ? parsed.claims : [],
            syncLogs: Array.isArray(parsed.syncLogs) ? parsed.syncLogs : [],
            lastScheduledRunAt: parsed.lastScheduledRunAt ?? null,
            nextScheduledRunAt:
              parsed.nextScheduledRunAt ??
              new Date(Date.now() + AUTO_SYNC_INTERVAL_MS).toISOString(),
          };
          return memoryState;
        }
      }
    } catch {
      // ignore corrupted storage
    }
  }
  const initial = createEmptyState();
  persistState(initial);
  return initial;
}

function persistState(next: CodingProfilesStoreState): void {
  memoryState = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  notify();
}

export function loadCodingProfilesState(): CodingProfilesStoreState {
  return readState();
}

export function subscribeCodingProfiles(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) {
      memoryState = null;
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

export function resetCodingProfilesForTests(): void {
  memoryState = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  notify();
}

export function createUnconnectedPlatformRecord(
  studentRollNo: string,
  platform: CodingPlatform
): ConnectedCodingPlatformRecord {
  return {
    studentRollNo,
    platform,
    profileUrl: null,
    username: null,
    syncStatus: "Not Connected",
    lastAttemptedSyncAt: null,
    lastSuccessfulSyncAt: null,
    nextScheduledSyncAt: null,
    lastError: null,
    snapshotSource: "none",
    leetcode: null,
    hackerrank: null,
    github: null,
    codechef: null,
    w3schools: null,
  };
}

export function getStudentPlatformRecords(
  state: CodingProfilesStoreState,
  studentRollNo: string
): ConnectedCodingPlatformRecord[] {
  const normRoll = studentRollNo.trim().toUpperCase();
  return CODING_PLATFORMS.map((platform) => {
    const existing = state.records.find(
      (r) => r.studentRollNo.trim().toUpperCase() === normRoll && r.platform === platform
    );
    return existing ?? createUnconnectedPlatformRecord(studentRollNo, platform);
  });
}

function upsertPlatformRecord(
  state: CodingProfilesStoreState,
  nextRecord: ConnectedCodingPlatformRecord
): CodingProfilesStoreState {
  const normRoll = nextRecord.studentRollNo.trim().toUpperCase();
  const idx = state.records.findIndex(
    (r) =>
      r.studentRollNo.trim().toUpperCase() === normRoll &&
      r.platform === nextRecord.platform
  );
  const records =
    idx >= 0
      ? state.records.map((item, i) => (i === idx ? nextRecord : item))
      : [...state.records, nextRecord];
  return { ...state, records };
}

export async function connectCodingProfile(params: {
  studentRollNo: string;
  platform: CodingPlatform;
  rawUrl: string;
  confirmReassignOwnership?: boolean;
  nowMs?: number;
}): Promise<ConnectedCodingPlatformRecord> {
  const { studentRollNo, platform, rawUrl, confirmReassignOwnership = false } = params;
  const nowMs = params.nowMs ?? Date.now();
  const parsed = validateAndParseCodingProfileUrl(rawUrl, platform);
  const current = readState();

  const duplicate = findDuplicatePlatformOwner(
    current.records,
    studentRollNo,
    platform,
    parsed.username
  );

  let nextRecords = current.records;
  if (duplicate) {
    if (!confirmReassignOwnership) {
      throw new DuplicateCodingProfileError(
        platform,
        parsed.username,
        duplicate.studentRollNo
      );
    }
    // Explicitly confirmed reassignment clears old owner's association cleanly
    nextRecords = current.records.filter(
      (r) =>
        !(
          r.studentRollNo.trim().toUpperCase() ===
            duplicate.studentRollNo.trim().toUpperCase() && r.platform === platform
        )
    );
  }

  const normRoll = studentRollNo.trim().toUpperCase();
  const previousSameOwner = nextRecords.find(
    (r) =>
      r.studentRollNo.trim().toUpperCase() === normRoll &&
      r.platform === platform &&
      (r.username ?? "").toLowerCase() === parsed.username.toLowerCase()
  );

  const connectingRecord: ConnectedCodingPlatformRecord = {
    ...(previousSameOwner ?? createUnconnectedPlatformRecord(studentRollNo, platform)),
    studentRollNo,
    platform,
    profileUrl: parsed.canonicalUrl,
    username: parsed.username,
    syncStatus: "Syncing",
    lastError: null,
  };

  persistState(upsertPlatformRecord({ ...current, records: nextRecords }, connectingRecord));

  return syncSinglePlatform(studentRollNo, platform, {
    mode: "FIRST_CONNECT",
    bypassCooldown: true,
    nowMs,
  });
}

export function disconnectCodingProfile(
  studentRollNo: string,
  platform: CodingPlatform
): void {
  const current = readState();
  const normRoll = studentRollNo.trim().toUpperCase();
  persistState({
    ...current,
    records: current.records.filter(
      (r) => !(r.studentRollNo.trim().toUpperCase() === normRoll && r.platform === platform)
    ),
  });
}

function appendSyncLog(
  state: CodingProfilesStoreState,
  entry: Omit<CodingSyncJobLog, "id">
): CodingProfilesStoreState {
  const log: CodingSyncJobLog = {
    ...entry,
    id: `SYNC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
  };
  return {
    ...state,
    syncLogs: [log, ...state.syncLogs].slice(0, 30),
  };
}

export async function syncSinglePlatform(
  studentRollNo: string,
  platform: CodingPlatform,
  options?: {
    mode?: "FIRST_CONNECT" | "MANUAL" | "SCHEDULED_24H";
    bypassCooldown?: boolean;
    nowMs?: number;
  }
): Promise<ConnectedCodingPlatformRecord> {
  const mode = options?.mode ?? "MANUAL";
  const nowMs = options?.nowMs ?? Date.now();
  const state = readState();
  const existing = getStudentPlatformRecords(state, studentRollNo).find(
    (r) => r.platform === platform
  )!;

  if (!existing.profileUrl || !existing.username) {
    throw new Error(`Connect your ${platform} profile URL before syncing.`);
  }

  if (mode === "MANUAL" && !options?.bypassCooldown) {
    const waitSeconds = getManualRefreshRemainingSeconds(existing, nowMs);
    if (waitSeconds > 0) {
      throw new Error(
        `Please wait ${waitSeconds}s before refreshing ${platform} again to respect rate limits.`
      );
    }
  }

  persistState(
    upsertPlatformRecord(readState(), {
      ...existing,
      syncStatus: "Syncing",
      lastError: null,
    })
  );

  const attemptIso = new Date(nowMs).toISOString();
  const nextScheduledIso = new Date(nowMs + AUTO_SYNC_INTERVAL_MS).toISOString();

  const result = await fetchPlatformPublicSnapshot(
    platform,
    existing.username,
    existing.profileUrl
  );

  const latestState = readState();
  const latestRecord =
    getStudentPlatformRecords(latestState, studentRollNo).find((r) => r.platform === platform) ??
    existing;

  // If user disconnected while async fetch was in-flight, do not resurrect record
  if (!latestRecord.profileUrl || !latestRecord.username) {
    return latestRecord;
  }

  let updatedRecord: ConnectedCodingPlatformRecord;
  if (result.status === "Synced") {
    updatedRecord = {
      ...latestRecord,
      syncStatus: "Synced",
      lastAttemptedSyncAt: attemptIso,
      lastSuccessfulSyncAt: attemptIso,
      nextScheduledSyncAt: nextScheduledIso,
      lastError: null,
      snapshotSource: "live_public_api",
      leetcode: platform === "LeetCode" ? result.leetcode ?? latestRecord.leetcode : latestRecord.leetcode,
      hackerrank:
        platform === "HackerRank" ? result.hackerrank ?? latestRecord.hackerrank : latestRecord.hackerrank,
      github: platform === "GitHub" ? result.github ?? latestRecord.github : latestRecord.github,
      codechef:
        platform === "CodeChef" ? result.codechef ?? latestRecord.codechef : latestRecord.codechef,
      w3schools:
        platform === "W3Schools"
          ? result.w3schools ?? latestRecord.w3schools
          : latestRecord.w3schools,
    };
  } else {
    // Crucial requirement: keep prior successful snapshot and lastSuccessfulSyncAt intact on failure!
    const hasPriorSnapshot =
      latestRecord.snapshotSource === "live_public_api" &&
      Boolean(latestRecord.lastSuccessfulSyncAt);

    updatedRecord = {
      ...latestRecord,
      syncStatus: result.status,
      lastAttemptedSyncAt: attemptIso,
      lastSuccessfulSyncAt: latestRecord.lastSuccessfulSyncAt,
      nextScheduledSyncAt: nextScheduledIso,
      lastError: result.error ?? `${platform} synchronization could not retrieve public statistics.`,
      snapshotSource: hasPriorSnapshot ? "live_public_api" : "none",
      leetcode: hasPriorSnapshot
        ? latestRecord.leetcode
        : platform === "LeetCode"
          ? result.leetcode ?? null
          : latestRecord.leetcode,
      hackerrank: hasPriorSnapshot
        ? latestRecord.hackerrank
        : platform === "HackerRank"
          ? result.hackerrank ?? null
          : latestRecord.hackerrank,
      github: hasPriorSnapshot
        ? latestRecord.github
        : platform === "GitHub"
          ? result.github ?? null
          : latestRecord.github,
      codechef: hasPriorSnapshot
        ? latestRecord.codechef
        : platform === "CodeChef"
          ? result.codechef ?? null
          : latestRecord.codechef,
      w3schools: hasPriorSnapshot
        ? latestRecord.w3schools
        : platform === "W3Schools"
          ? result.w3schools ?? null
          : latestRecord.w3schools,
    };
  }

  const withRecord = upsertPlatformRecord(latestState, updatedRecord);
  const withLog = appendSyncLog(withRecord, {
    triggeredAt: attemptIso,
    mode,
    processedCount: 1,
    succeededCount: result.status === "Synced" ? 1 : 0,
    unavailableCount: result.status === "Data Unavailable" ? 1 : 0,
    failedCount: result.status === "Sync Failed" ? 1 : 0,
    summary: `${platform} (@${existing.username}): ${result.status}`,
  });

  persistState(withLog);
  return updatedRecord;
}

export async function syncAllStudentPlatforms(
  studentRollNo: string,
  options?: { bypassCooldown?: boolean; nowMs?: number }
): Promise<ConnectedCodingPlatformRecord[]> {
  const nowMs = options?.nowMs ?? Date.now();
  const current = readState();
  const connected = getStudentPlatformRecords(current, studentRollNo).filter(
    (r) => Boolean(r.profileUrl && r.username)
  );
  if (connected.length === 0) {
    throw new Error("Connect at least one coding profile URL before refreshing.");
  }

  const results = await Promise.allSettled(
    connected.map((rec) =>
      syncSinglePlatform(studentRollNo, rec.platform, {
        mode: "MANUAL",
        bypassCooldown: options?.bypassCooldown ?? false,
        nowMs,
      })
    )
  );

  const out: ConnectedCodingPlatformRecord[] = [];
  const errors: string[] = [];
  results.forEach((res, idx) => {
    if (res.status === "fulfilled") {
      out.push(res.value);
    } else {
      errors.push(
        res.reason instanceof Error
          ? res.reason.message
          : `${connected[idx].platform} refresh skipped`
      );
    }
  });

  if (out.length === 0 && errors.length > 0) {
    throw new Error(errors[0]);
  }
  return out;
}

/**
 * Scheduled 24-hour backend sync runner: processes only connected profiles due >= 24h.
 */
export async function runScheduled24hSyncSweep(nowMs: number = Date.now()): Promise<CodingSyncJobLog> {
  const state = readState();
  const dueRecords = state.records.filter((r) => isPlatformDueForScheduledSync(r, nowMs));
  const triggeredAt = new Date(nowMs).toISOString();

  let succeededCount = 0;
  let unavailableCount = 0;
  let failedCount = 0;

  for (const rec of dueRecords) {
    try {
      const updated = await syncSinglePlatform(rec.studentRollNo, rec.platform, {
        mode: "SCHEDULED_24H",
        bypassCooldown: true,
        nowMs,
      });
      if (updated.syncStatus === "Synced") succeededCount += 1;
      else if (updated.syncStatus === "Data Unavailable") unavailableCount += 1;
      else failedCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  const after = readState();
  const logEntry: CodingSyncJobLog = {
    id: `CRON-24H-${nowMs}`,
    triggeredAt,
    mode: "SCHEDULED_24H",
    processedCount: dueRecords.length,
    succeededCount,
    unavailableCount,
    failedCount,
    summary:
      dueRecords.length === 0
        ? "Scheduled 24h check: all connected profiles are within their 24h freshness window."
        : `Scheduled 24h sweep processed ${dueRecords.length} due profile(s): ${succeededCount} synced, ${unavailableCount} unavailable, ${failedCount} failed.`,
  };

  persistState({
    ...after,
    lastScheduledRunAt: triggeredAt,
    nextScheduledRunAt: new Date(nowMs + AUTO_SYNC_INTERVAL_MS).toISOString(),
    syncLogs: [logEntry, ...after.syncLogs].slice(0, 30),
  });

  return logEntry;
}

export function submitManualCodingClaim(input: {
  studentRollNo: string;
  studentName: string;
  assignedMentorId: string;
  platform: CodingPlatform;
  profileUrl: string;
  statisticLabel: string;
  claimedValue: string;
  evidenceUrl: string;
  evidenceName: string;
  explanation: string;
}): CodingManualClaim {
  const parsed = validateAndParseCodingProfileUrl(input.profileUrl, input.platform);
  const label = input.statisticLabel.trim();
  const value = input.claimedValue.trim();
  const explanation = input.explanation.trim();

  if (!label) throw new Error("Statistic or achievement title is required.");
  if (!value) throw new Error("Claimed value is required.");
  if (!explanation) throw new Error("Explanation is required for Mentor verification.");

  const rawEvidence = input.evidenceUrl.trim();
  if (!rawEvidence) {
    throw new Error("Attach a supporting screenshot or Google Drive evidence link.");
  }
  const isImageData = /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(
    rawEvidence
  );
  if (!isImageData) {
    validateGoogleDriveAttachmentUrl(rawEvidence);
  }

  const claim: CodingManualClaim = {
    id: `CCL-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    studentRollNo: input.studentRollNo,
    studentName: input.studentName,
    assignedMentorId: input.assignedMentorId,
    platform: input.platform,
    profileUrl: parsed.canonicalUrl,
    statisticLabel: label,
    claimedValue: value,
    evidenceUrl: rawEvidence,
    evidenceName: input.evidenceName.trim() || `${input.platform}_Evidence`,
    explanation,
    status: "Student Submitted",
    submittedAt: new Date().toISOString(),
  };

  const current = readState();
  persistState({
    ...current,
    claims: [claim, ...current.claims],
  });
  return claim;
}

export function reviewManualCodingClaim(params: {
  claimId: string;
  mentorId: string;
  decision: "Mentor Verified" | "Rejected";
  remarks: string;
}): CodingManualClaim {
  const current = readState();
  const target = current.claims.find((c) => c.id === params.claimId);
  if (!target) {
    throw new Error("Verification claim not found.");
  }
  if (
    target.assignedMentorId.trim().toUpperCase() !==
    params.mentorId.trim().toUpperCase()
  ) {
    throw new Error("Only the student's assigned mentor can verify this submission.");
  }

  const remarks = params.remarks.trim();
  if (params.decision === "Rejected" && !remarks) {
    throw new Error("Provide remarks when rejecting a manual verification claim.");
  }

  const updated: CodingManualClaim = {
    ...target,
    status: params.decision,
    reviewedBy: params.mentorId,
    reviewedAt: new Date().toISOString(),
    mentorRemarks: remarks || (params.decision === "Mentor Verified" ? "Verified against evidence." : ""),
  };

  persistState({
    ...current,
    claims: current.claims.map((c) => (c.id === params.claimId ? updated : c)),
  });
  return updated;
}
