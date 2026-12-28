import { describe, expect, it } from "vitest";
import {
  buildUpcomingDashboardMilestones,
  filterUpcomingAgendaEvents,
} from "@/domain/upcomingEvents";
import type { StudentCalendarEvent } from "@/types/sgi";

describe("Student Dashboard Upcoming Events & Notices", () => {
  const now = new Date("2026-12-28T21:20:00+05:30");

  it("excludes past announcements (no future expiry), expired announcements, closed/past LEAP windows, and past calendar dates", () => {
    const result = buildUpcomingDashboardMilestones({
      now,
      leapWindows: [
        {
          id: "w-past",
          title: "PST-1",
          target_type: "TEST",
          batch_no: "86TCS25",
          closing_at: "2026-12-22T01:00:00Z",
          manually_closed_at: null,
        },
        {
          id: "w-manual",
          title: "LEAP Manual Closed",
          target_type: "ENROLLMENT",
          batch_no: "86TCS25",
          closing_at: "2027-01-10T10:00:00+05:30",
          manually_closed_at: "2026-12-27T06:05:00Z",
        },
      ],
      announcements: [
        {
          id: "a-old-no-exp",
          title: "Semester IV Registration – Open Now",
          category_type: "Academic Notice",
          publish_at: "2026-12-20T08:35:00Z",
          expires_at: null,
          created_at: "2026-12-19T19:58:05Z",
        },
        {
          id: "a-expired",
          title: "Expired Exam Registration",
          category_type: "CAT & Exam",
          publish_at: "2026-12-18T08:00:00Z",
          expires_at: "2026-12-27T23:59:00+05:30",
          created_at: "2026-12-18T08:00:00Z",
        },
      ],
      calendarEvents: [
        {
          id: "c-past",
          event_date: "2026-12-27",
          title: "HOLIDAY",
          event_type: "Holiday",
          description: "",
          author_role: "admin",
        },
        {
          id: "c-future-1",
          event_date: "2027-01-01",
          title: "HOLIDAY",
          event_type: "Holiday",
          description: "New_Year@2027",
          author_role: "admin",
        },
        {
          id: "c-future-blank",
          event_date: "2027-01-02",
          title: "HOLIDAY",
          event_type: "Holiday",
          description: "",
          author_role: "admin",
        },
        {
          id: "c-future-2",
          event_date: "2027-01-09",
          title: "FUNCTION",
          event_type: "Function",
          description: "Panchatantra_Events@2027",
          author_role: "admin",
        },
      ],
    });

    expect(result.map((r) => r.id)).toEqual(["cal-c-future-1", "cal-c-future-2"]);
    expect(result[0]).toMatchObject({
      title: "HOLIDAY · New_Year@2027",
      dateLabel: "01-01-2027 · Scheduled Event",
      targetPath: "/calendar",
    });
    expect(result[1]).toMatchObject({
      title: "FUNCTION",
      category: "Function",
      dateLabel: "09-01-2027 · Scheduled Event",
      detail: "Panchatantra_Events@2027 · Function",
    });
  });

  it("includes today's notices, announcements with active future expiry, and open future LEAP windows sorted soonest-first", () => {
    const result = buildUpcomingDashboardMilestones({
      now,
      leapWindows: [
        {
          id: "w-open",
          title: "LEAP Cohort Registration",
          target_type: "ENROLLMENT",
          batch_no: "86TCS25",
          closing_at: "2026-12-30T17:00:00+05:30",
          manually_closed_at: null,
        },
      ],
      announcements: [
        {
          id: "a-today",
          title: "Today's Lab Update",
          category_type: "Academic Notice",
          publish_at: "2026-12-28T10:00:00+05:30",
          expires_at: null,
        },
        {
          id: "a-active-exp",
          title: "Scholarship Renewal Window",
          category_type: "General Notice",
          publish_at: "2026-12-22T09:00:00+05:30",
          expires_at: "2026-12-29T18:00:00+05:30",
        },
      ],
      calendarEvents: [
        {
          id: "c-today",
          event_date: "2026-12-28",
          title: "Orientation Briefing",
          event_type: "Academic Event",
          description: "Auditorium 4 PM",
          author_role: "mentor",
        },
      ],
    });

    expect(result.map((r) => r.id)).toEqual([
      "cal-c-today",
      "ann-a-today",
      "ann-a-active-exp",
      "leap-w-open",
    ]);
    expect(result[0].dateLabel).toBe("Today (28-12-2026)");
    expect(result[1].dateLabel.startsWith("Today ·")).toBe(true);
    expect(result[2].dateLabel.startsWith("Valid until")).toBe(true);
    expect(result[3].dateLabel.startsWith("Closes")).toBe(true);
  });

  it("filters Upcoming Schedule Agenda in CalendarPage to today and future events only", () => {
    const sampleEvents: StudentCalendarEvent[] = [
      {
        id: "past-1",
        date: "2026-12-20",
        timeLabel: "08:30 AM",
        title: "Old Notice",
        category: "Announcement",
        locationOrMode: "Students",
        description: "Notice",
      },
      {
        id: "today-1",
        date: "2026-12-28",
        timeLabel: "Scheduled Event",
        title: "Today Event",
        category: "Academic Event",
        locationOrMode: "Cohort",
        description: "Today",
      },
      {
        id: "future-1",
        date: "2027-01-01",
        timeLabel: "Scheduled Event",
        title: "New Year",
        category: "Holiday",
        locationOrMode: "Institutional",
        description: "New_Year@2027",
      },
    ];

    expect(filterUpcomingAgendaEvents(sampleEvents, now).map((e) => e.id)).toEqual([
      "today-1",
      "future-1",
    ]);
  });
});
