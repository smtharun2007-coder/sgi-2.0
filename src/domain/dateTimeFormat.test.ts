import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { validateLiveAnnouncementStorageAttachmentFile } from "@/domain/announcementSanitizer";
import {
  formatDateDDMMYYYY,
  formatDateTime12h,
  formatDateTimeCompact12h,
  formatDatesInTextDDMMYYYY,
  formatLocalIsoDate,
  formatTime12h,
} from "@/lib/dateTimeFormat";
import {
  AnnouncementCard,
  toViewableAnnouncementAttachment,
} from "@/features/shared/AnnouncementCard";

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

  it("supports live local image/PDF uploads alongside Google Drive links and enforces storage RLS in Migration 0038", () => {
    const validPng = new File([new Uint8Array([137, 80, 78, 71])], "poster.png", {
      type: "image/png",
    });
    const validPdf = new File([new Uint8Array([37, 80, 68, 70])], "circular.pdf", {
      type: "application/pdf",
    });
    expect(() => validateLiveAnnouncementStorageAttachmentFile(validPng)).not.toThrow();
    expect(() => validateLiveAnnouncementStorageAttachmentFile(validPdf)).not.toThrow();

    const badDoc = new File(["hello"], "notes.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(() => validateLiveAnnouncementStorageAttachmentFile(badDoc)).toThrow(/Unsupported live upload/i);

    const driveDoc = toViewableAnnouncementAttachment(
      {
        name: "Circular Drive Link",
        type: "document",
        previewUrl: "https://drive.google.com/file/d/abc123/view",
      },
      "Notice"
    );
    expect(driveDoc.resolveUrl).toBeUndefined();
    expect(driveDoc.url).toBe("https://drive.google.com/file/d/abc123/view");

    const storageDoc = toViewableAnnouncementAttachment(
      {
        name: "welcome.png",
        type: "image",
        storagePath: "admin-uid-1/announcements/170000_welcome.png",
        previewUrl: "",
      },
      "Notice"
    );
    expect(typeof storageDoc.resolveUrl).toBe("function");
    expect(typeof storageDoc.resolveDownloadUrl).toBe("function");

    const managerSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/shared/AnnouncementManager.tsx"),
      "utf8"
    );
    expect(managerSrc).not.toContain("disabled={isLiveSupabase || !canCompose}");
    expect(managerSrc).toContain("Upload Image / PDF from Computer (max 5 MB each)");
    expect(managerSrc).toContain("uploadPrivateStorageFile");
    expect(managerSrc).toContain("Attach Google Drive / Docs Link (Previewed in portal)");

    const sql0038 = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/202612060038_announcement_attachments_storage.sql"
      ),
      "utf8"
    );
    expect(sql0038).toContain("CREATE POLICY sgi_attachments_read ON storage.objects");
    expect(sql0038).toContain("storage.foldername(storage.objects.name)");
    expect(sql0038).toContain("FROM public.announcements a");
  });

  it("formats dates cleanly in DD-MM-YYYY without UTC off-by-one drift and anchors Calendar Weekly Focus to the current week", () => {
    expect(formatDateDDMMYYYY("2026-12-21")).toBe("21-12-2026");
    expect(formatDateDDMMYYYY("05-01-2027")).toBe("05-01-2027");
    expect(formatDatesInTextDDMMYYYY("2026-12-10 · 10:00 AM")).toBe("10-12-2026 · 10:00 AM");
    expect(formatLocalIsoDate(new Date(2026, 11, 1, 0, 0, 0))).toBe("2026-12-01");

    const calSrc = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/calendar/CalendarPage.tsx"),
      "utf8"
    );
    expect(calSrc).toContain("weeklyAnchorDate");
    expect(calSrc).toContain("Current Week");
    expect(calSrc).toContain("formatDateDDMMYYYY(weekStartIso)");
    expect(calSrc).toContain("formatDateDDMMYYYY(weekEndIso)");
  });
});
