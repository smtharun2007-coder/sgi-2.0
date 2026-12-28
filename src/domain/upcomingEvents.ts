import {
  formatDateDDMMYYYY,
  formatDateTime12h,
  formatLocalIsoDate,
} from "@/lib/dateTimeFormat";
import type { StudentCalendarEvent, UpcomingMilestone } from "@/types/sgi";

export interface RawUpcomingLeapWindow {
  id?: string | number | null;
  title?: string | null;
  target_type?: string | null;
  batch_no?: string | null;
  closing_at?: string | null;
  manually_closed_at?: string | null;
}

export interface RawUpcomingCalendarEvent {
  id?: string | number | null;
  event_date?: string | null;
  title?: string | null;
  event_type?: string | null;
  description?: string | null;
  author_role?: string | null;
}

export interface RawUpcomingAnnouncement {
  id?: string | number | null;
  title?: string | null;
  category_type?: string | null;
  publish_at?: string | null;
  expires_at?: string | null;
  created_at?: string | null;
}

interface RankedMilestone {
  sortMs: number;
  isRoutineBlankHoliday?: boolean;
  item: UpcomingMilestone;
}

function parseIsoDateLocalNoonMs(isoDate: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return Number.NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0, 0).getTime();
}

export function buildUpcomingDashboardMilestones(params: {
  leapWindows: RawUpcomingLeapWindow[];
  calendarEvents: RawUpcomingCalendarEvent[];
  announcements: RawUpcomingAnnouncement[];
  now?: Date;
  limit?: number;
  routes?: {
    leap?: { targetPath: string };
    announcement?: { targetPath: string };
    calendar?: { targetPath: string };
  };
}): UpcomingMilestone[] {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const todayIso = formatLocalIsoDate(now);
  const limit = params.limit ?? 5;
  const leapTargetPath = params.routes?.leap?.targetPath ?? "/leap";
  const announcementTargetPath =
    params.routes?.announcement?.targetPath ?? "/announcements";
  const calendarTargetPath = params.routes?.calendar?.targetPath ?? "/calendar";

  const ranked: RankedMilestone[] = [];

  for (const w of params.leapWindows) {
    if (w.manually_closed_at) continue;
    const closingRaw = String(w.closing_at ?? "").trim();
    if (!closingRaw) continue;
    const closingMs = Date.parse(closingRaw);
    if (Number.isNaN(closingMs) || closingMs < nowMs) continue;
    ranked.push({
      sortMs: closingMs,
      item: {
        id: `leap-${w.id}`,
        title: String(w.title || "LEAP Registration Window"),
        category: "LEAP",
        dateLabel: `Closes ${formatDateTime12h(closingRaw)}`,
        detail: `Batch ${String(w.batch_no || "Cohort")} · ${String(w.target_type || "ENROLLMENT")}`,
        targetPath: leapTargetPath,
      },
    });
  }

  for (const ann of params.announcements) {
    const expiresRaw = ann.expires_at ? String(ann.expires_at).trim() : "";
    const publishRaw = String(ann.publish_at || ann.created_at || "").trim();

    if (expiresRaw) {
      const expiresMs = Date.parse(expiresRaw);
      if (Number.isNaN(expiresMs) || expiresMs < nowMs) continue;
      ranked.push({
        sortMs: expiresMs,
        item: {
          id: `ann-${ann.id}`,
          title: String(ann.title || "Institutional Notice"),
          category: "Announcement",
          dateLabel: `Valid until ${formatDateTime12h(expiresRaw)}`,
          detail: String(ann.category_type || "Notice"),
          targetPath: announcementTargetPath,
        },
      });
      continue;
    }

    if (!publishRaw) continue;
    const publishMs = Date.parse(publishRaw);
    if (Number.isNaN(publishMs)) continue;
    const publishDateIso = formatLocalIsoDate(new Date(publishMs));
    if (!publishDateIso || publishDateIso < todayIso) continue;

    ranked.push({
      sortMs: publishMs,
      item: {
        id: `ann-${ann.id}`,
        title: String(ann.title || "Institutional Notice"),
        category: "Announcement",
        dateLabel:
          publishDateIso === todayIso
            ? `Today · ${formatDateTime12h(publishRaw)}`
            : formatDateTime12h(publishRaw),
        detail: String(ann.category_type || "Notice"),
        targetPath: announcementTargetPath,
      },
    });
  }

  const calendarRanked: RankedMilestone[] = [];
  for (const ev of params.calendarEvents) {
    const eventIso = String(ev.event_date ?? "").slice(0, 10);
    if (!eventIso || eventIso < todayIso) continue;
    const sortMs = parseIsoDateLocalNoonMs(eventIso);
    if (Number.isNaN(sortMs)) continue;

    const rawTitle = String(ev.title || "Academic Event").trim();
    const rawType = String(ev.event_type || "Academic").trim() || "Academic";
    const rawDesc = String(ev.description || "").trim();
    const isRoutineBlankHoliday =
      rawType.toLowerCase() === "holiday" &&
      rawTitle.toUpperCase() === "HOLIDAY" &&
      rawDesc.length === 0;

    calendarRanked.push({
      sortMs,
      isRoutineBlankHoliday,
      item: {
        id: `cal-${ev.id}`,
        title: rawDesc && rawTitle.toUpperCase() === "HOLIDAY" ? `${rawTitle} · ${rawDesc}` : rawTitle,
        category: rawType,
        dateLabel:
          eventIso === todayIso
            ? `Today (${formatDateDDMMYYYY(eventIso)})`
            : `${formatDateDDMMYYYY(eventIso)} · Scheduled Event`,
        detail:
          rawDesc && rawTitle.toUpperCase() !== "HOLIDAY"
            ? `${rawDesc} · ${rawType}`
            : ev.author_role === "admin"
              ? "Institutional Calendar"
              : "Cohort Mentor Event",
        targetPath: calendarTargetPath,
      },
    });
  }

  const nonRoutineCalendar = calendarRanked.filter((c) => !c.isRoutineBlankHoliday);
  const selectedCalendar =
    nonRoutineCalendar.length > 0 ? nonRoutineCalendar : calendarRanked;

  const combined = [...ranked, ...selectedCalendar].sort((a, b) => a.sortMs - b.sortMs);
  return combined.slice(0, limit).map((entry) => entry.item);
}

export function filterUpcomingAgendaEvents(
  events: StudentCalendarEvent[],
  now: Date = new Date()
): StudentCalendarEvent[] {
  const todayIso = formatLocalIsoDate(now);
  return events.filter((ev) => Boolean(ev.date) && ev.date >= todayIso);
}
