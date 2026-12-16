import type {
  ConnectedCodingPlatformRecord,
  LeetCodeDailyActivitySummary,
  LeetCodeStreakSettings,
} from "@/types/coding";

export const DEFAULT_LEETCODE_GUARDIAN_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_LEETCODE_MORNING_TIME = "08:00";
export const DEFAULT_LEETCODE_EVENING_TIME = "19:00";

export const SUPPORTED_GUARDIAN_TIMEZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "Asia/Kolkata", label: "Asia/Kolkata (IST, UTC+05:30)" },
  { value: "UTC", label: "UTC (Coordinated Universal Time)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (SGT, UTC+08:00)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (GST, UTC+04:00)" },
  { value: "Europe/London", label: "Europe/London (GMT/BST)" },
  { value: "America/New_York", label: "America/New_York (ET)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (PT)" },
];

const HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function normalizeGuardianTimeZone(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_LEETCODE_GUARDIAN_TIMEZONE;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return DEFAULT_LEETCODE_GUARDIAN_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_LEETCODE_GUARDIAN_TIMEZONE;
  }
}

export function validateGuardianReminderTime(raw: unknown, label: string): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!HHMM_RE.test(clean)) {
    throw new Error(`${label} must use 24-hour HH:MM format (e.g. 08:00 or 19:00).`);
  }
  return clean;
}

export function formatGuardianLocalDate(
  dateOrMs: Date | number = Date.now(),
  rawTimeZone?: string
): string {
  const timeZone = normalizeGuardianTimeZone(rawTimeZone);
  const date = typeof dateOrMs === "number" ? new Date(dateOrMs) : dateOrMs;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function formatReminderTime12Hour(hhmm: string): string {
  if (!HHMM_RE.test(hhmm)) return hhmm;
  const [hStr, mStr] = hhmm.split(":");
  const hour24 = Number(hStr);
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${mStr} ${suffix}`;
}

export function createDefaultLeetCodeStreakSettings(studentId: string): LeetCodeStreakSettings {
  return {
    studentId,
    remindersEnabled: true,
    morningReminderTime: DEFAULT_LEETCODE_MORNING_TIME,
    eveningReminderTime: DEFAULT_LEETCODE_EVENING_TIME,
    timezone: DEFAULT_LEETCODE_GUARDIAN_TIMEZONE,
    updatedAt: null,
    hasPersistedRow: false,
  };
}

/**
 * Derives a truthful daily status view from retrieved Accepted highlight timestamps
 * when no server `leetcode_daily_activity_logs` row exists yet for today.
 * Never uses cumulative `totalSolved` and never fabricates completion or streak values.
 */
export function buildFallbackDailyActivityFromSnapshot(params: {
  record: ConnectedCodingPlatformRecord | undefined;
  timezone: string;
  nowMs?: number;
}): LeetCodeDailyActivitySummary {
  const nowMs = params.nowMs ?? Date.now();
  const tz = normalizeGuardianTimeZone(params.timezone);
  const localDate = formatGuardianLocalDate(nowMs, tz);
  const lc = params.record?.leetcode ?? null;
  const currentStreak =
    lc && typeof lc.activeStreakDays === "number" && Number.isFinite(lc.activeStreakDays)
      ? lc.activeStreakDays
      : null;

  const solvedTodayKeys = new Set<string>();
  let latestAcceptedMs: number | null = null;

  for (const item of lc?.recentHighlights ?? []) {
    const status = String(item.acceptanceStatus ?? "Accepted").trim().toLowerCase();
    if (status && status !== "accepted") continue;
    if (!item.timestamp) continue;
    const tsMs = Date.parse(item.timestamp);
    if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
    if (latestAcceptedMs === null || tsMs > latestAcceptedMs) {
      latestAcceptedMs = tsMs;
    }
    if (formatGuardianLocalDate(tsMs, tz) === localDate) {
      const key = (item.titleSlug || item.title || "").trim().toLowerCase() || String(tsMs);
      solvedTodayKeys.add(key);
    }
  }

  const verifiedAt = params.record?.lastSuccessfulSyncAt ?? null;
  const verifiedToday =
    verifiedAt !== null &&
    !Number.isNaN(Date.parse(verifiedAt)) &&
    formatGuardianLocalDate(Date.parse(verifiedAt), tz) === localDate;
  const completed = solvedTodayKeys.size > 0;

  return {
    localDate,
    timezone: tz,
    isCompleted: completed,
    acceptedProblemCount: solvedTodayKeys.size,
    currentStreak,
    lastAcceptedSubmissionAt:
      latestAcceptedMs !== null ? new Date(latestAcceptedMs).toISOString() : null,
    lastVerifiedAt: verifiedAt,
    verificationStatus: completed
      ? "VERIFIED_COMPLETED"
      : params.record?.syncStatus === "Sync Failed"
        ? "VERIFICATION_FAILED"
        : verifiedToday
          ? "VERIFIED_INCOMPLETE"
          : "PENDING",
    verificationError: params.record?.lastError ?? null,
    morningReminderStatus: completed ? "SUPPRESSED_COMPLETED" : "NONE",
    eveningReminderStatus: completed ? "SUPPRESSED_COMPLETED" : "NONE",
  };
}
