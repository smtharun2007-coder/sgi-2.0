import { afterEach, describe, expect, it } from "vitest";
import {
  extractAnnouncementPlainText,
  isGoogleDriveUrl,
  isSafeHyperlinkUrl,
  isSafeImageSource,
  normalizeAnnouncementContentToHtml,
  sanitizeAnnouncementHtml,
  sanitizeStyleDeclaration,
  validateAnnouncementAttachmentFile,
  validateAnnouncementImageFile,
  validateGoogleDriveAttachmentUrl,
} from "./announcementSanitizer";
import { normalizeGoogleDrivePreviewUrl } from "@/features/shared/DocumentViewer";
import {
  deleteAnnouncement,
  isAnnouncementVisibleToMentor,
  isAnnouncementVisibleToStudent,
  loadAnnouncements,
  publishDraftAnnouncement,
  resetAnnouncementsForTests,
  saveAnnouncement,
} from "@/services/announcementStore";
import { notificationStore } from "@/services/notificationStore";

describe("announcementSanitizer", () => {
  it("strips script, iframe, svg, and inline event handlers while keeping safe formatting", () => {
    const dirty =
      '<h1>Notice</h1><script>alert(1)</script><p onclick="steal()"><strong>Important</strong> <em>Update</em></p><iframe src="https://evil.example"></iframe><svg onload="alert(2)"><circle /></svg><img src="x" onerror="alert(3)" />';
    const clean = sanitizeAnnouncementHtml(dirty);

    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("alert(1)");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("<svg");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).toContain("<h1>Notice</h1>");
    expect(clean).toContain("<strong>Important</strong>");
    expect(clean).toContain("<em>Update</em>");
  });

  it("validates hyperlink protocols and blocks javascript/data URLs", () => {
    expect(isSafeHyperlinkUrl("https://kongu.ac.in/notices")).toBe(true);
    expect(isSafeHyperlinkUrl("mailto:mentor@kongu.edu")).toBe(true);
    expect(isSafeHyperlinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHyperlinkUrl("   JaVaScRiPt:alert(1)")).toBe(false);
    expect(isSafeHyperlinkUrl("data:text/html,<script>alert(1)</script>")).toBe(false);

    const sanitizedLink = sanitizeAnnouncementHtml(
      '<p><a href="javascript:alert(1)">Bad</a> <a href="https://kongu.ac.in">Good</a></p>'
    );
    expect(sanitizedLink).not.toContain("javascript:");
    expect(sanitizedLink).toContain('href="https://kongu.ac.in"');
    expect(sanitizedLink).toContain('rel="noopener noreferrer"');
  });

  it("blocks SVG image payloads and unsafe inline CSS while keeping allowed rich styles", () => {
    expect(isSafeImageSource("/assets/branding/sgi_icon.png")).toBe(true);
    expect(isSafeImageSource("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeImageSource("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeImageSource("javascript:alert(1)")).toBe(false);

    const filteredStyle = sanitizeStyleDeclaration(
      "color: #1D4ED8; background-color: #FEF08A; font-size: 16px; text-align: center; position: fixed; background-image: url(https://evil.test/x)"
    );
    expect(filteredStyle).toContain("color: #1D4ED8");
    expect(filteredStyle).toContain("background-color: #FEF08A");
    expect(filteredStyle).toContain("font-size: 16px");
    expect(filteredStyle).toContain("text-align: center");
    expect(filteredStyle).not.toContain("position");
    expect(filteredStyle).not.toContain("url(");
  });

  it("normalizes legacy plain text and extracts readable notification plain text", () => {
    const legacy = "Line one & verification\nLine two";
    const normalized = normalizeAnnouncementContentToHtml(legacy);
    expect(normalized).toContain("<p>Line one &amp; verification</p>");
    expect(normalized).toContain("<p>Line two</p>");
    expect(normalizeAnnouncementContentToHtml("Text <script>alert(1)</script>")).not.toContain(
      "<script"
    );

    const plain = extractAnnouncementPlainText(
      "<h2>CAT-II Dates</h2><ul><li>Bring <strong>ID card</strong></li><li>No phones</li></ul>"
    );
    expect(plain).toBe("CAT-II Dates Bring ID card No phones");
    expect(plain).not.toContain("<");
  });

  it("enforces file type and 5 MB limits for images and attachments", () => {
    const validImg = new File([new Uint8Array(1024)], "schedule.png", { type: "image/png" });
    expect(() => validateAnnouncementImageFile(validImg)).not.toThrow();

    const svgImg = new File([new Uint8Array(100)], "bad.svg", { type: "image/svg+xml" });
    expect(() => validateAnnouncementImageFile(svgImg)).toThrow();

    const oversized = new File([new Uint8Array(6 * 1024 * 1024)], "big.pdf", {
      type: "application/pdf",
    });
    expect(() => validateAnnouncementAttachmentFile(oversized)).toThrow(/5 MB/);

    const badExt = new File([new Uint8Array(128)], "payload.html", { type: "text/html" });
    expect(() => validateAnnouncementAttachmentFile(badExt)).toThrow(/Unsupported/);
  });
});

describe("announcementStore workflows & targeting", () => {
  afterEach(() => {
    resetAnnouncementsForTests();
  });

  it("enforces role permissions for create, edit, and delete", () => {
    expect(() =>
      saveAnnouncement(
        {
          title: "Student Hack",
          body: "<p>Test</p>",
          type: "General Notice",
          color: "#3B82F6",
          recipientScope: "Students",
          status: "PUBLISHED",
          priority: "Normal",
          targetRole: "Students",
        },
        { role: "student", id: "22CSE048", name: "Aarav Karthik" }
      )
    ).toThrow(/authorized/i);

    const adminAnn = saveAnnouncement(
      {
        title: "Exam Cell Circular",
        body: "<h2>Semester Exams</h2><p>Schedule released.</p>",
        type: "CAT & Exams",
        color: "#E94560",
        recipientScope: "Institutional",
        status: "PUBLISHED",
        priority: "Urgent",
        targetRole: "All",
      },
      { role: "admin", id: "ADM-01", name: "Institutional Admin" }
    );

    expect(() =>
      deleteAnnouncement(adminAnn.id, {
        role: "mentor",
        id: "MTR-CSE-014",
        name: "Dr. Meenakshi Sundaram",
      })
    ).toThrow(/Admin/i);
  });

  it("keeps drafts hidden from students until published and strips XSS + pushes plain notification", () => {
    const draft = saveAnnouncement(
      {
        title: "Placement Pre-Talk",
        body: '<p><strong>Mandatory</strong> briefing <script>alert("xss")</script></p>',
        type: "Events & Deadlines",
        color: "#8B5CF6",
        recipientScope: "Selected Cohort",
        recipientRolls: ["22CSE048"],
        targetDepartment: "Computer Science & Engineering",
        status: "DRAFT",
        priority: "Important",
        targetRole: "Students",
      },
      { role: "mentor", id: "MTR-014", name: "Dr. Meenakshi Sundaram" }
    );

    expect(draft.body).not.toContain("<script");
    expect(draft.body).toContain("<strong>Mandatory</strong>");

    const studentA = {
      rollNo: "22CSE048",
      department: "Computer Science & Engineering",
      batchNo: "11TCS20",
      currentSemester: 5,
      classSection: "CSE-A",
    };
    const studentB = {
      rollNo: "22CSE019",
      department: "Computer Science & Engineering",
      batchNo: "11TCS20",
      currentSemester: 5,
      classSection: "CSE-A",
    };

    expect(isAnnouncementVisibleToStudent(draft, studentA)).toBe(false);

    const published = publishDraftAnnouncement(draft.id, {
      role: "mentor",
      id: "MTR-014",
      name: "Dr. Meenakshi Sundaram",
    });

    expect(published.status).toBe("PUBLISHED");
    expect(isAnnouncementVisibleToStudent(published, studentA)).toBe(true);
    expect(isAnnouncementVisibleToStudent(published, studentB)).toBe(false);

    const notifs = notificationStore.getAll("student", "22CSE048");
    const pushed = notifs.find((n) => n.title.includes("Placement Pre-Talk"));
    expect(pushed).toBeDefined();
    expect(pushed?.message).toBe("Mandatory briefing");
    expect(pushed?.message).not.toContain("<");

    const allSeeded = loadAnnouncements();
    expect(allSeeded.length).toBeGreaterThanOrEqual(3);
  });

  it("validates Google Drive attachment links for preview and filters announcements by batchNo", () => {
    const validDrive = validateGoogleDriveAttachmentUrl(
      "https://drive.google.com/file/d/1DemoCircularPdf/view?usp=sharing"
    );
    expect(isGoogleDriveUrl(validDrive)).toBe(true);
    expect(normalizeGoogleDrivePreviewUrl(validDrive)).toBe(
      "https://drive.google.com/file/d/1DemoCircularPdf/preview"
    );
    expect(() => validateGoogleDriveAttachmentUrl("https://evil.example/doc.pdf")).toThrow(
      /Google Drive/i
    );
    expect(() => validateGoogleDriveAttachmentUrl("http://drive.google.com/file/d/123/view")).toThrow(
      /HTTPS/i
    );

    const batchNotice = saveAnnouncement(
      {
        title: "Batch 11TCS20 Hackathon Circular",
        body: "<p>Check attached Google Drive schedule.</p>",
        type: "Events & Deadlines",
        color: "#3B82F6",
        recipientScope: "Institutional",
        status: "PUBLISHED",
        priority: "Important",
        targetRole: "All",
        targetBatch: "11TCS20",
        attachments: [
          {
            id: "ATT-DRV-1",
            name: "Hackathon Circular",
            type: "document",
            previewUrl: validDrive,
          },
        ],
      },
      { role: "admin", id: "ADMIN-001", name: "Academic Operations Lead" }
    );

    expect(
      isAnnouncementVisibleToStudent(batchNotice, {
        rollNo: "22CSE048",
        batchNo: "11TCS20",
      })
    ).toBe(true);
    expect(
      isAnnouncementVisibleToStudent(batchNotice, {
        rollNo: "22ECE012",
        batchNo: "11TEC20",
      })
    ).toBe(false);
    expect(
      isAnnouncementVisibleToMentor(batchNotice, {
        department: "Computer Science & Engineering",
        batchNo: "11TCS20",
      })
    ).toBe(true);
    expect(
      isAnnouncementVisibleToMentor(batchNotice, {
        department: "Electronics & Communication Engineering",
        batchNo: "11TEC20",
      })
    ).toBe(false);
  });
});
