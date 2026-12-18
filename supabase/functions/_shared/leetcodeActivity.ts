export const DEFAULT_LEETCODE_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_MORNING_REMINDER_TIME = "08:00";
export const DEFAULT_EVENING_REMINDER_TIME = "19:00";
export const LEETCODE_NOTIFICATION_CATEGORY = "CODING_STREAK_REMINDER";
export const LEETCODE_MORNING_NOTIFICATION_TYPE = "LEETCODE_MORNING_REMINDER";
export const LEETCODE_EVENING_NOTIFICATION_TYPE = "LEETCODE_EVENING_REMINDER";
export const LEETCODE_TARGET_PATH = "/achievements";

export type GuardianReminderSlot = "MORNING" | "EVENING";

export const LEETCODE_REMINDER_COPY: Record<
  GuardianReminderSlot,
  { title: string; message: string; notificationType: string }
> = {
  MORNING: {
    title: "LeetCode Morning Streak Reminder",
    message:
      "Good morning! ☀️ Your LeetCode streak is waiting. Solve at least one problem today and keep your coding consistency alive. One problem today, one step closer to your goal!",
    notificationType: LEETCODE_MORNING_NOTIFICATION_TYPE,
  },
  EVENING: {
    title: "LeetCode Evening Streak Reminder",
    message:
      "Your daily coding challenge is still pending! ⏳ Don't let today's opportunity pass. Solve one LeetCode problem before the day ends. Protect your streak! 🔥",
    notificationType: LEETCODE_EVENING_NOTIFICATION_TYPE,
  },
};

export interface LeetCodeSubmissionNode {
  title?: unknown;
  titleSlug?: unknown;
  timestamp?: unknown;
  statusDisplay?: unknown;
  acceptanceStatus?: unknown;
}

export interface LeetCodeDailyVerificationPayload {
  username: string;
  profileUrl: string;
  totalSolved: number | null;
  easySolved: number | null;
  mediumSolved: number | null;
  hardSolved: number | null;
  contestRating: number | null;
  activeStreakDays: number | null;
  recentAcSubmissions: Array<{
    title: string;
    titleSlug?: string;
    timestamp: string;
    acceptanceStatus: string;
  }>;
}

export interface DailyLeetCodeEvaluation {
  localDate: string;
  timezone: string;
  completedToday: boolean;
  acceptedProblemCount: number;
  acceptedProblemTitles: string[];
  lastAcceptedSubmissionAt: string | null;
  activeStreakDays: number | null;
}

const VALID_HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function normalizeReminderTime(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return VALID_HHMM_RE.test(trimmed) ? trimmed : fallback;
}

export function normalizeIanaTimeZone(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_LEETCODE_TIMEZONE;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return DEFAULT_LEETCODE_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_LEETCODE_TIMEZONE;
  }
}

export function formatDateInTimeZone(dateOrMs: Date | number, rawTimeZone?: string): string {
  const timeZone = normalizeIanaTimeZone(rawTimeZone);
  const date = typeof dateOrMs === "number" ? new Date(dateOrMs) : dateOrMs;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

export function getLocalClockParts(
  dateOrMs: Date | number,
  rawTimeZone?: string
): { localDate: string; hour: number; minute: number; hhmm: string } {
  const timeZone = normalizeIanaTimeZone(rawTimeZone);
  const date = typeof dateOrMs === "number" ? new Date(dateOrMs) : dateOrMs;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const year = lookup("year");
  const month = lookup("month");
  const day = lookup("day");
  const rawHour = Number(lookup("hour"));
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const minute = Number(lookup("minute")) || 0;
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return {
    localDate: `${year}-${month}-${day}`,
    hour,
    minute,
    hhmm: `${hh}:${mm}`,
  };
}

export function parseLeetCodeTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? Math.trunc(raw * 1000) : Math.trunc(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{9,16}$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      return trimmed.length <= 10 || numeric < 1e12
        ? Math.trunc(numeric * 1000)
        : Math.trunc(numeric);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function isAcceptedLeetCodeSubmission(
  node: Pick<LeetCodeSubmissionNode, "statusDisplay" | "acceptanceStatus">,
  assumeRecentAcList = true
): boolean {
  const statusRaw =
    node.statusDisplay !== undefined && node.statusDisplay !== null && String(node.statusDisplay).trim() !== ""
      ? node.statusDisplay
      : node.acceptanceStatus;
  if (statusRaw === undefined || statusRaw === null || String(statusRaw).trim() === "") {
    return assumeRecentAcList;
  }
  return String(statusRaw).trim().toLowerCase() === "accepted";
}

export function buildLeetCodeReminderDedupeKey(
  studentId: string,
  localDate: string,
  slot: GuardianReminderSlot
): string {
  return `leetcode-streak:${studentId}:${localDate}:${slot}`;
}

/**
 * Computes LeetCode's true *current active streak* strictly from `userCalendar.submissionCalendar`
 * (UTC midnight epoch-second map) merged with recent Accepted submission timestamps.
 * Unlike `userCalendar.streak` (which reports the user's historical/annual MAX streak),
 * this returns `0` when neither today nor yesterday (UTC) has activity, or `null` when
 * `submissionCalendar` is absent/unparseable.
 */
export function computeLeetCodeCurrentStreak(params: {
  submissionCalendar: unknown;
  recentAcSubmissions?: LeetCodeSubmissionNode[];
  nowMs?: number;
}): number | null {
  let calendarObj: Record<string, unknown> | null = null;
  if (typeof params.submissionCalendar === "string") {
    const trimmed = params.submissionCalendar.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        calendarObj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (
    params.submissionCalendar &&
    typeof params.submissionCalendar === "object" &&
    !Array.isArray(params.submissionCalendar)
  ) {
    calendarObj = params.submissionCalendar as Record<string, unknown>;
  }

  if (!calendarObj) {
    return null;
  }

  const activeUtcDays = new Set<number>();
  for (const [rawEpochSec, rawCount] of Object.entries(calendarObj)) {
    const sec = Number(rawEpochSec);
    const count = Number(rawCount);
    if (Number.isFinite(sec) && sec > 0 && Number.isFinite(count) && count > 0) {
      activeUtcDays.add(Math.floor(sec / 86400));
    }
  }

  for (const node of params.recentAcSubmissions ?? []) {
    if (!node || typeof node !== "object") continue;
    if (!isAcceptedLeetCodeSubmission(node, true)) continue;
    const tsMs = parseLeetCodeTimestampMs(node.timestamp);
    if (tsMs !== null) {
      activeUtcDays.add(Math.floor(tsMs / 86_400_000));
    }
  }

  const nowMs = params.nowMs ?? Date.now();
  const todayUtcDay = Math.floor(nowMs / 86_400_000);
  let anchorDay: number | null = null;
  if (activeUtcDays.has(todayUtcDay)) {
    anchorDay = todayUtcDay;
  } else if (activeUtcDays.has(todayUtcDay - 1)) {
    anchorDay = todayUtcDay - 1;
  }

  if (anchorDay === null) {
    return 0;
  }

  let streak = 0;
  while (activeUtcDays.has(anchorDay - streak)) {
    streak += 1;
  }
  return streak;
}

export function inferReminderSlotFromTimeZone(
  dateOrMs: Date | number,
  timeZone: string = DEFAULT_LEETCODE_TIMEZONE
): GuardianReminderSlot {
  const { hour } = getLocalClockParts(dateOrMs, timeZone);
  return hour < 13 ? "MORNING" : "EVENING";
}

/**
 * Evaluates daily LeetCode completion strictly from verified Accepted submission timestamps
 * in the student's configured local timezone. Never uses cumulative `totalSolved`, never
 * counts non-Accepted submissions, and never artificially alters `activeStreakDays`.
 */
export function evaluateDailyLeetCodeSubmissions(params: {
  recentAcSubmissions: LeetCodeSubmissionNode[];
  activeStreakDays: number | null;
  timeZone?: string;
  targetDate?: string;
  nowMs?: number;
  assumeRecentAcList?: boolean;
}): DailyLeetCodeEvaluation {
  const timeZone = normalizeIanaTimeZone(params.timeZone);
  const nowMs = params.nowMs ?? Date.now();
  const localDate = params.targetDate ?? formatDateInTimeZone(nowMs, timeZone);
  const assumeRecentAcList = params.assumeRecentAcList !== false;

  const solvedKeys = new Set<string>();
  const acceptedProblemTitles: string[] = [];
  let maxAcceptedTsMs: number | null = null;

  for (const node of params.recentAcSubmissions) {
    if (!node || typeof node !== "object") continue;
    if (!isAcceptedLeetCodeSubmission(node, assumeRecentAcList)) continue;

    const tsMs = parseLeetCodeTimestampMs(node.timestamp);
    if (tsMs === null) continue;

    if (maxAcceptedTsMs === null || tsMs > maxAcceptedTsMs) {
      maxAcceptedTsMs = tsMs;
    }

    const subDate = formatDateInTimeZone(tsMs, timeZone);
    if (subDate !== localDate) continue;

    const rawTitle = typeof node.title === "string" ? node.title.trim() : "";
    const rawSlug = typeof node.titleSlug === "string" ? node.titleSlug.trim() : "";
    const dedupeProblemKey = (rawSlug || rawTitle).toLowerCase() || `ts:${tsMs}`;

    if (!solvedKeys.has(dedupeProblemKey)) {
      solvedKeys.add(dedupeProblemKey);
      if (rawTitle) {
        acceptedProblemTitles.push(rawTitle);
      } else if (rawSlug) {
        acceptedProblemTitles.push(rawSlug);
      }
    }
  }

  return {
    localDate,
    timezone: timeZone,
    completedToday: solvedKeys.size > 0,
    acceptedProblemCount: solvedKeys.size,
    acceptedProblemTitles,
    lastAcceptedSubmissionAt: maxAcceptedTsMs !== null ? new Date(maxAcceptedTsMs).toISOString() : null,
    activeStreakDays:
      typeof params.activeStreakDays === "number" && Number.isFinite(params.activeStreakDays)
        ? params.activeStreakDays
        : null,
  };
}
