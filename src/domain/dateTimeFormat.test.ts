import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  formatDateTime12h,
  formatDateTimeCompact12h,
  formatTime12h,
} from "@/lib/dateTimeFormat";
import { AnnouncementCard } from "@/features/shared/AnnouncementCard";

describe("12-hour date & time formatting and announcement published timestamps", () => {
  it("formats morning and afternoon/evening timestamps strictly in 12-hour AM/PM format", () => {
    const afternoon = formatDateTime12h("2026-12-16T14:45:00");
    expect(afternoon).toMatch(/16\s+Dec\s+2026/i);
    expect(afternoon).toMatch(/0?2:45\s*PM/);
    expect(afternoon).not.toContain("14:45");

    const midnight = formatTime12h("2026-12-16T00:15:00");
    expect(midnight).toMatch(/12:15\s*AM/);

    const compactEvening = formatDateTimeCompact12h("2026-12-16T19:05:00");
    expect(compactEvening).toMatch(/16\s+Dec/i);
    expect(compactEvening).toMatch(/0?7:05\s*PM/);
    expect(compactEvening).not.toContain("19:05");
  });

  it("renders both published date and 12-hour time on AnnouncementCard when created by Mentor or Admin", () => {
    const htmlWithPublishAt = renderToStaticMarkup(
      React.createElement(AnnouncementCard, {
        showStatus: true,
        announcement: {
          id: "ann-1",
          title: "Mid-Sem Exam Schedule",
          body: "<p>Check exam hall allocation.</p>",
          type: "Exam & SGI",
          color: "#3B82F6",
          recipientScope: "Students",
          attachmentsCount: 0,
          createdAtLabel: formatDateTime12h("2026-12-16T09:15:00"),
          publishAt: "2026-12-16T16:30:00",
          status: "PUBLISHED",
          priority: "Important",
          authorName: "Institutional Admin",
          authorRole: "admin",
        },
      })
    );

    expect(htmlWithPublishAt).toContain("Published:");
    expect(htmlWithPublishAt).toMatch(/0?4:30\s*PM/);
    expect(htmlWithPublishAt).not.toContain("16:30");
    // Avoid showing duplicate createdAtLabel alongside Published timestamp
    expect(htmlWithPublishAt).not.toMatch(/0?9:15\s*AM/);

    const htmlImmediatePublish = renderToStaticMarkup(
      React.createElement(AnnouncementCard, {
        showStatus: true,
        announcement: {
          id: "ann-2",
          title: "Mentor Lab Reminder",
          body: "<p>Submit records before evening.</p>",
          type: "Academic Notice",
          color: "#197B5E",
          recipientScope: "All Assigned Students",
          attachmentsCount: 0,
          createdAtLabel: formatDateTime12h("2026-12-16T20:05:00"),
          publishAt: "2026-12-16T20:05:00",
          status: "PUBLISHED",
          priority: "Normal",
          authorName: "Faculty Mentor",
          authorRole: "mentor",
        },
      })
    );

    expect(htmlImmediatePublish).toContain("Published:");
    const eveningMatches = htmlImmediatePublish.match(/16\s+Dec\s+2026,\s*0?8:05\s*PM/gi) ?? [];
    expect(eveningMatches).toHaveLength(1);
    expect(htmlImmediatePublish).not.toContain("20:05");

    const htmlNoPublishAt = renderToStaticMarkup(
      React.createElement(AnnouncementCard, {
        showStatus: true,
        announcement: {
          id: "ann-3",
          title: "Workshop Update",
          body: "<p>Hall updated.</p>",
          type: "General Notice",
          color: "#3B82F6",
          recipientScope: "Students",
          attachmentsCount: 0,
          createdAtLabel: formatDateTime12h("2026-12-16T20:05:00"),
          status: "PUBLISHED",
          priority: "Normal",
          authorName: "Faculty Mentor",
          authorRole: "mentor",
        },
      })
    );
    const noPublishAtMatches = htmlNoPublishAt.match(/16\s+Dec\s+2026,\s*0?8:05\s*PM/gi) ?? [];
    expect(htmlNoPublishAt).toContain("Published:");
    expect(noPublishAtMatches).toHaveLength(1);
  });
});
