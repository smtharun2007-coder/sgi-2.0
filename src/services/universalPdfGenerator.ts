import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  computePdfSha256Hex,
  generateQrDataUrl,
  reserveSgiReport,
  sealSgiReportPdf,
  type IssuedReportRecord,
  type SgiReportTypeKey,
} from "@/services/reportVerificationService";

export const REPORT_VALIDITY_NOTE =
  "Note: This report is considered valid upon digital verification by the assigned Faculty Mentor. The CAO's signature is optional and is not mandatory for the validity of this report.";

export interface PdfKpiCard {
  label: string;
  value: string;
  subtext?: string;
  tone?: "default" | "positive" | "warning";
}

export type PdfSection =
  | {
      kind: "heading";
      title: string;
    }
  | {
      kind: "kpiGrid";
      items: PdfKpiCard[];
    }
  | {
      kind: "sgiBanner";
      score: string;
      gradeLabel: string;
    }
  | {
      kind: "table";
      head: string[];
      body: string[][];
      foot?: string[][];
      columnAligns?: Array<"left" | "center" | "right">;
      note?: string;
    }
  | {
      kind: "notice";
      text: string;
    };

export interface UniversalReportPdfPayload {
  reportTitle: string;
  reportSubtitle: string;
  reportNumber: string;
  verificationUrl: string;
  downloadedAtLabel: string;
  student: {
    name: string;
    rollNo: string;
    regNo: string;
    classSection: string;
    department: string;
    academicYear: string;
    batchNo: string;
    photoUrl?: string | null;
    signatureUrl?: string | null;
  };
  verification: {
    isVerified: boolean;
    mentorId: string;
    approvedAtLabel: string | null;
    sealId: string | null;
    semesterSuffix?: string;
    caoStatus?: "Not Required" | "Pending Approval" | "Approved";
  };
  sections: PdfSection[];
  declarationText: string;
}

interface LoadedImageData {
  dataUrl: string;
  format: "PNG" | "JPEG";
}

async function downscaleDataUrlIfPossible(
  rawDataUrl: string,
  preferPng: boolean
): Promise<LoadedImageData> {
  const defaultFormat: "PNG" | "JPEG" = rawDataUrl.startsWith("data:image/png") ? "PNG" : "JPEG";
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return { dataUrl: rawDataUrl, format: defaultFormat };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 480;
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h || (w <= maxDim && h <= maxDim && rawDataUrl.length < 180_000)) {
          resolve({ dataUrl: rawDataUrl, format: defaultFormat });
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ dataUrl: rawDataUrl, format: defaultFormat });
          return;
        }
        if (!preferPng) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, targetW, targetH);
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const targetMime = preferPng ? "image/png" : "image/jpeg";
        const outUrl = canvas.toDataURL(targetMime, 0.86);
        resolve({ dataUrl: outUrl, format: preferPng ? "PNG" : "JPEG" });
      } catch {
        resolve({ dataUrl: rawDataUrl, format: defaultFormat });
      }
    };
    img.onerror = () => resolve({ dataUrl: rawDataUrl, format: defaultFormat });
    img.src = rawDataUrl;
  });
}

async function fetchImageAsDataUrl(
  url: string | null | undefined,
  preferPng = false
): Promise<LoadedImageData | null> {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:image/png") || trimmed.startsWith("data:image/jpeg") || trimmed.startsWith("data:image/jpg") || trimmed.startsWith("data:image/webp")) {
    return downscaleDataUrlIfPossible(trimmed, preferPng || trimmed.startsWith("data:image/png"));
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(trimmed, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const blob = await res.blob();
    const mime = blob.type.toLowerCase();
    if (!mime.startsWith("image/")) return null;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("Image conversion failed"));
      };
      reader.onerror = () => reject(new Error("Image conversion error"));
      reader.readAsDataURL(blob);
    });
    return downscaleDataUrlIfPossible(dataUrl, preferPng || mime.includes("png"));
  } catch {
    return null;
  }
}

function sanitizePdfText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00d7/g, "x")
    .replace(/\u00b7/g, "|")
    .replace(/\u2026/g, "...")
    .replace(/\u2022/g, "*")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\u00a0-\u00ff]/g, "-");
}

function drawGreenCircleCheck(doc: jsPDF, cx: number, cy: number, r: number) {
  doc.setDrawColor(22, 163, 74); // #16a34a
  doc.setLineWidth(0.55);
  doc.circle(cx, cy, r, "S");
  // Checkmark inside circle
  doc.setLineWidth(0.65);
  doc.line(cx - r * 0.42, cy + r * 0.02, cx - r * 0.1, cy + r * 0.34);
  doc.line(cx - r * 0.1, cy + r * 0.34, cx + r * 0.44, cy - r * 0.32);
}

/**
 * Generates a deterministic, vector-crisp A4 PDF document with:
 * - Page 1 student profile + Report Number immediately below Academic Year (no "Report No:" label)
 * - No Report Number anywhere else in the PDF
 * - Minimal Mentor Verification block (green circle-check + VERIFIED + Mentor ID + Approval timestamp + Seal ID)
 * - Real QR code ONLY in the bottom-right corner of the final page ("SCAN TO VERIFY")
 */
export async function buildUniversalSgiPdfBytes(
  payload: UniversalReportPdfPayload
): Promise<Uint8Array> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentW = pageW - marginX * 2;

  const [qrDataUrl, logoImg, photoImg, sigImg] = await Promise.all([
    generateQrDataUrl(payload.verificationUrl),
    fetchImageAsDataUrl("/assets/branding/th-logo-2.png", true),
    fetchImageAsDataUrl(payload.student.photoUrl, false),
    fetchImageAsDataUrl(payload.student.signatureUrl, true),
  ]);

  // --------------------------------------------------------------------------
  // PAGE 1 HEADER (Photo + Profile + Report Number directly below Academic Year)
  // --------------------------------------------------------------------------
  let y = 13;
  const photoW = 24;
  const photoH = 31;
  doc.setDrawColor(26, 26, 46);
  doc.setLineWidth(0.45);
  doc.setFillColor(248, 249, 250);
  doc.rect(marginX, y, photoW, photoH, "FD");
  if (photoImg) {
    try {
      doc.addImage(photoImg.dataUrl, photoImg.format, marginX + 0.4, y + 0.4, photoW - 0.8, photoH - 0.8, undefined, "FAST");
    } catch {
      // Fallback text below if image decoding fails
    }
  } else {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(119, 119, 119);
    doc.text("PHOTO", marginX + photoW / 2, y + 14, { align: "center" });
    doc.setFont("courier", "normal");
    doc.setFontSize(6.5);
    doc.text(sanitizePdfText(payload.student.rollNo), marginX + photoW / 2, y + 19, { align: "center" });
  }

  // Left profile stack beside photograph
  const profX = marginX + photoW + 5;
  let py = y + 4.5;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13.5);
  doc.setTextColor(26, 26, 46);
  doc.text(sanitizePdfText(payload.student.name), profX, py);
  py += 5;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(233, 69, 96);
  doc.text(sanitizePdfText(payload.student.rollNo), profX, py);
  py += 4.3;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(85, 85, 85);
  const profileLines = [
    payload.student.classSection,
    payload.student.regNo,
    payload.student.department,
    payload.student.academicYear,
  ];
  for (const line of profileLines) {
    doc.text(sanitizePdfText(line || "-"), profX, py);
    py += 3.8;
  }

  // Report Number immediately below Academic Year — NO "Report No:" label
  if (payload.reportNumber) {
    doc.setFont("courier", "normal");
    doc.setFontSize(8.2);
    doc.setTextColor(55, 65, 81);
    doc.text(sanitizePdfText(payload.reportNumber), profX, py);
    py += 3.8;
  }

  // Right header block (Logo + Title + Subtitle + Batch + Mentor ID)
  let ry = y;
  if (logoImg) {
    try {
      doc.addImage(logoImg.dataUrl, logoImg.format, pageW - marginX - 30, ry, 30, 11, undefined, "FAST");
      ry += 14.5;
    } catch {
      ry += 2;
    }
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(26, 26, 46);
  doc.text(sanitizePdfText(payload.reportTitle), pageW - marginX, ry, { align: "right" });
  ry += 4.8;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(233, 69, 96);
  doc.text(sanitizePdfText(payload.reportSubtitle), pageW - marginX, ry, { align: "right" });
  ry += 4.5;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.2);
  doc.setTextColor(85, 85, 85);
  doc.text(sanitizePdfText(`Batch: ${payload.student.batchNo}`), pageW - marginX, ry, { align: "right" });
  ry += 3.8;
  doc.text(sanitizePdfText(`Mentor ID: ${payload.verification.mentorId}`), pageW - marginX, ry, { align: "right" });

  y = Math.max(y + photoH + 3, py + 1.5, ry + 3);
  doc.setDrawColor(26, 26, 46);
  doc.setLineWidth(0.75);
  doc.line(marginX, y, pageW - marginX, y);
  y += 6;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageH - 22) {
      doc.addPage();
      y = 14;
    }
  };

  // --------------------------------------------------------------------------
  // DYNAMIC BODY SECTIONS
  // --------------------------------------------------------------------------
  for (const sec of payload.sections) {
    if (sec.kind === "heading") {
      ensureSpace(12);
      doc.setFillColor(233, 69, 96);
      doc.rect(marginX, y, 1.2, 4.5, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.2);
      doc.setTextColor(233, 69, 96);
      doc.text(sanitizePdfText(sec.title).toUpperCase(), marginX + 3.2, y + 3.4);
      y += 7;
    } else if (sec.kind === "kpiGrid" && sec.items.length > 0) {
      const cols = Math.min(sec.items.length, 5);
      const rows = Math.ceil(sec.items.length / cols);
      const cardH = sec.items.some((i) => i.subtext) ? 19 : 15;
      ensureSpace(rows * (cardH + 3));
      const gap = 3;
      const cardW = (contentW - gap * (cols - 1)) / cols;
      sec.items.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cx = marginX + col * (cardW + gap);
        const cy = y + row * (cardH + 3);
        if (item.tone === "positive") {
          doc.setDrawColor(39, 174, 96);
          doc.setFillColor(234, 250, 241);
        } else if (item.tone === "warning") {
          doc.setDrawColor(245, 166, 35);
          doc.setFillColor(254, 249, 240);
        } else {
          doc.setDrawColor(26, 26, 46);
          doc.setFillColor(255, 255, 255);
        }
        doc.setLineWidth(0.35);
        doc.roundedRect(cx, cy, cardW, cardH, 1.8, 1.8, "FD");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(120, 120, 120);
        doc.text(sanitizePdfText(item.label).toUpperCase(), cx + cardW / 2, cy + 4.3, {
          align: "center",
          maxWidth: cardW - 3,
        });
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.setTextColor(26, 26, 46);
        doc.text(sanitizePdfText(item.value), cx + cardW / 2, cy + 10.5, {
          align: "center",
          maxWidth: cardW - 3,
        });
        if (item.subtext) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(6.6);
          doc.setTextColor(102, 102, 102);
          doc.text(sanitizePdfText(item.subtext), cx + cardW / 2, cy + 15.5, {
            align: "center",
            maxWidth: cardW - 3,
          });
        }
      });
      y += rows * (cardH + 3) + 2;
    } else if (sec.kind === "sgiBanner") {
      ensureSpace(24);
      doc.setFillColor(26, 26, 46);
      doc.roundedRect(marginX, y, contentW, 20, 2, 2, "F");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.2);
      doc.setTextColor(210, 214, 220);
      doc.text("STUDENT GROWTH INDEX", marginX + 6, y + 5.5);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(18);
      doc.setTextColor(255, 255, 255);
      doc.text(sanitizePdfText(sec.score), marginX + 6, y + 13.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(190, 196, 204);
      doc.text("out of 10", marginX + 6, y + 17.5);

      doc.setFillColor(55, 58, 82);
      doc.roundedRect(pageW - marginX - 54, y + 5.5, 48, 9, 1.5, 1.5, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(255, 255, 255);
      doc.text(sanitizePdfText(sec.gradeLabel), pageW - marginX - 30, y + 11.2, { align: "center" });
      y += 24;
    } else if (sec.kind === "table") {
      ensureSpace(20);
      const colStyles: Record<number, { halign: "left" | "center" | "right" }> = {};
      (sec.columnAligns ?? []).forEach((align, idx) => {
        colStyles[idx] = { halign: align };
      });
      autoTable(doc, {
        startY: y,
        margin: { left: marginX, right: marginX, top: 14, bottom: 26 },
        head: [sec.head.map(sanitizePdfText)],
        body: sec.body.map((r) => r.map(sanitizePdfText)),
        foot: sec.foot ? sec.foot.map((r) => r.map(sanitizePdfText)) : undefined,
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: 6.9,
          cellPadding: 1.4,
          textColor: [34, 34, 34],
          lineColor: [230, 232, 236],
          lineWidth: 0.2,
          overflow: "linebreak",
        },
        headStyles: {
          fillColor: [26, 26, 46],
          textColor: [255, 255, 255],
          fontStyle: "bold",
          halign: "center",
          fontSize: 6.7,
        },
        footStyles: {
          fillColor: [243, 244, 246],
          textColor: [26, 26, 46],
          fontStyle: "bold",
          fontSize: 6.9,
        },
        alternateRowStyles: {
          fillColor: [249, 249, 249],
        },
        columnStyles: colStyles,
      });
      const lastY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
      y = (lastY ?? y + 12) + 3.5;
      if (sec.note) {
        ensureSpace(9);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        doc.setTextColor(90, 95, 105);
        const noteLines = doc.splitTextToSize(sanitizePdfText(sec.note), contentW);
        doc.text(noteLines, marginX, y);
        y += noteLines.length * 3.3 + 2;
      }
    } else if (sec.kind === "notice") {
      const lines = doc.splitTextToSize(sanitizePdfText(sec.text), contentW - 6);
      const boxH = lines.length * 3.5 + 5;
      ensureSpace(boxH + 3);
      doc.setDrawColor(220, 224, 230);
      doc.setFillColor(248, 249, 250);
      doc.roundedRect(marginX, y, contentW, boxH, 1.5, 1.5, "FD");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(68, 68, 68);
      doc.text(lines, marginX + 3, y + 4.3);
      y += boxH + 3;
    }
  }

  // --------------------------------------------------------------------------
  // DECLARATION + 3-COLUMN SIGNATURE & MENTOR VERIFICATION (FINAL PAGE)
  // Reserve 86mm so signature + QR footer always stay cleanly on the final page
  // --------------------------------------------------------------------------
  if (y + 84 > pageH - 12) {
    doc.addPage();
    y = 14;
  }

  const declLines = doc.splitTextToSize(payload.declarationText, contentW - 8);
  const sigTopHeight = 16;
  const sigBelowHeight = 17;
  const declBoxH = declLines.length * 3.8 + 10 + sigTopHeight + sigBelowHeight + 6;
  doc.setDrawColor(221, 221, 221);
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(marginX, y, contentW, declBoxH, 2, 2, "S");

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.setTextColor(68, 68, 68);
  const cleanDecl = sanitizePdfText(payload.declarationText);
  const cleanDeclLines = doc.splitTextToSize(cleanDecl, contentW - 8);
  doc.text(cleanDeclLines, marginX + 4, y + 5.5);

  const lineY = y + declLines.length * 3.8 + 10 + sigTopHeight;
  const colW = (contentW - 16) / 3;
  const col1X = marginX + 4;
  const col2X = col1X + colW + 4;
  const col3X = col2X + colW + 4;

  // Column 1: Student Signature
  if (sigImg) {
    try {
      doc.addImage(sigImg.dataUrl, sigImg.format, col1X + colW / 2 - 14, lineY - 12.5, 28, 11.5, undefined, "FAST");
    } catch {
      // skip if invalid
    }
  }
  doc.setDrawColor(51, 51, 51);
  doc.setLineWidth(0.35);
  doc.line(col1X, lineY, col1X + colW, lineY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.6);
  doc.setTextColor(85, 85, 85);
  doc.text("Student Signature", col1X + colW / 2, lineY + 4.2, { align: "center" });
  doc.setFontSize(7.2);
  doc.setTextColor(136, 136, 136);
  doc.text(`${payload.student.name} (${payload.student.rollNo})`, col1X + colW / 2, lineY + 8, {
    align: "center",
    maxWidth: colW,
  });

  // Column 2: Mentor Verification (simple green circle-check + VERIFIED, no box/card, neutral details)
  if (payload.verification.isVerified) {
    drawGreenCircleCheck(doc, col2X + colW / 2, lineY - 8.5, 2.6);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.2);
    doc.setTextColor(22, 163, 74); // green ONLY for tick + VERIFIED label
    doc.text("VERIFIED", col2X + colW / 2, lineY - 2.3, { align: "center" });
  } else {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(136, 136, 136);
    doc.text("Pending Verification", col2X + colW / 2, lineY - 3, { align: "center" });
  }
  doc.setDrawColor(51, 51, 51);
  doc.setLineWidth(0.35);
  doc.line(col2X, lineY, col2X + colW, lineY);
  doc.setFont("courier", "normal");
  doc.setFontSize(7.3);
  doc.setTextColor(68, 68, 68);
  doc.text(sanitizePdfText(`Mentor ID: ${payload.verification.mentorId}`), col2X + colW / 2, lineY + 4.2, {
    align: "center",
    maxWidth: colW,
  });
  if (payload.verification.isVerified) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.9);
    doc.setTextColor(102, 102, 102);
    doc.text(
      sanitizePdfText(`Approved: ${payload.verification.approvedAtLabel ?? "Verified"}`),
      col2X + colW / 2,
      lineY + 7.9,
      { align: "center", maxWidth: colW }
    );
    if (payload.verification.sealId) {
      doc.setFont("courier", "normal");
      doc.setFontSize(6.7);
      doc.setTextColor(119, 119, 119);
      const sealSuffix = payload.verification.semesterSuffix
        ? ` | ${payload.verification.semesterSuffix}`
        : "";
      doc.text(
        sanitizePdfText(`Seal ID: ${payload.verification.sealId}${sealSuffix}`),
        col2X + colW / 2,
        lineY + 11.4,
        {
          align: "center",
          maxWidth: colW,
        }
      );
    }
  }

  // Column 3: CAO Signature
  doc.setDrawColor(51, 51, 51);
  doc.setLineWidth(0.35);
  doc.line(col3X, lineY, col3X + colW, lineY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.6);
  doc.setTextColor(85, 85, 85);
  doc.text("CAO Signature", col3X + colW / 2, lineY + 4.2, { align: "center" });
  doc.setFontSize(7.2);
  doc.setTextColor(136, 136, 136);
  const caoSubtitle =
    payload.verification.caoStatus && payload.verification.caoStatus !== "Not Required"
      ? `Chief Academic Officer (${payload.verification.caoStatus})`
      : "Chief Academic Officer";
  doc.text(caoSubtitle, col3X + colW / 2, lineY + 8, { align: "center", maxWidth: colW });

  // --------------------------------------------------------------------------
  // FINAL PAGE FOOTER + REAL QR CODE (Directly below declaration box on final page)
  // --------------------------------------------------------------------------
  const totalPages = doc.getNumberOfPages();
  doc.setPage(totalPages);

  const qrSizeMm = 19; // ~72px at 96 DPI
  const qrX = pageW - marginX - qrSizeMm;
  const footerLineY = Math.min(pageH - 27, y + declBoxH + 8);
  const qrY = footerLineY + 2;

  doc.setDrawColor(221, 221, 221);
  doc.setLineWidth(0.25);
  doc.line(marginX, footerLineY, pageW - marginX, footerLineY);

  const footerTextMaxW = pageW - marginX * 2 - qrSizeMm - 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(85, 85, 85);
  const noteLines = doc.splitTextToSize(REPORT_VALIDITY_NOTE, footerTextMaxW) as string[];
  doc.text(noteLines, marginX, footerLineY + 4.4);
  const copyrightY = footerLineY + 4.4 + noteLines.length * 3.1 + 1.2;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.4);
  doc.setTextColor(136, 136, 136);
  doc.text(
    `© ${new Date().getFullYear()} Student Growth Index (SGI), All rights reserved by TG.`,
    marginX,
    copyrightY
  );
  doc.setFont("courier", "normal");
  doc.setFontSize(7);
  doc.setTextColor(102, 102, 102);
  doc.text(`Downloaded on: ${payload.downloadedAtLabel}`, marginX, copyrightY + 3.8);

  // Embed real QR image on bottom-right of final page + "SCAN TO VERIFY" caption only
  doc.addImage(qrDataUrl, "PNG", qrX, qrY, qrSizeMm, qrSizeMm, undefined, "FAST");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(5.8);
  doc.setTextColor(75, 85, 99);
  doc.text("SCAN TO VERIFY", qrX + qrSizeMm / 2, qrY + qrSizeMm + 2.8, { align: "center" });

  const arrayBuffer = doc.output("arraybuffer");
  return new Uint8Array(arrayBuffer);
}

/**
 * Captures the rendered `.sgi-print-sheet` DOM node (including live SVG charts, layout,
 * Report Number, signature section, and footer/QR right below it) into an A4 PDF Uint8Array.
 */
export async function captureSheetElementToPdfBytes(element: HTMLElement): Promise<Uint8Array> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("DOM capture requires a browser environment.");
  }
  const { default: html2canvas } = await import("html2canvas");
  const canvas = await html2canvas(element, {
    scale: 2,
    useCORS: true,
    allowTaint: false,
    backgroundColor: "#ffffff",
    logging: false,
    windowWidth: Math.max(element.scrollWidth, 900),
  });

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 8;
  const marginY = 8;
  const printableW = pageW - marginX * 2;
  const printableH = pageH - marginY * 2;

  const pxPerMm = canvas.width / printableW;
  const sliceMaxPx = Math.max(1, Math.floor(printableH * pxPerMm));

  let offsetY = 0;
  let pageIndex = 0;
  while (offsetY < canvas.height) {
    const sliceHeightPx = Math.min(sliceMaxPx, canvas.height - offsetY);
    const sliceCanvas = document.createElement("canvas");
    sliceCanvas.width = canvas.width;
    sliceCanvas.height = sliceHeightPx;
    const ctx = sliceCanvas.getContext("2d");
    if (!ctx) {
      throw new Error("Unable to allocate canvas context for PDF slicing.");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
    ctx.drawImage(
      canvas,
      0,
      offsetY,
      canvas.width,
      sliceHeightPx,
      0,
      0,
      canvas.width,
      sliceHeightPx
    );

    if (pageIndex > 0) {
      doc.addPage();
    }
    const imgData = sliceCanvas.toDataURL("image/jpeg", 0.88);
    const sliceHeightMm = sliceHeightPx / pxPerMm;
    doc.addImage(imgData, "JPEG", marginX, marginY, printableW, sliceHeightMm, undefined, "FAST");
    offsetY += sliceHeightPx;
    pageIndex += 1;
  }

  const arrayBuffer = doc.output("arraybuffer");
  return new Uint8Array(arrayBuffer);
}

/**
 * Reserves a unique server-side Report Number & Verification URL (or reuses unchanged sealed report),
 * builds the universal QR-embedded PDF bytes (from exact DOM sheet capture when provided),
 * seals its SHA-256 hash on the backend, and returns both the sealed IssuedReportRecord and bytes.
 */
export async function issueAndBuildOfficialSgiPdf(params: {
  reportType: SgiReportTypeKey;
  semesterNo?: number | null;
  academicYear: string;
  targetStudentId?: string | null;
  forceNewVersion?: boolean;
  onReserved?: (issued: IssuedReportRecord) => Promise<void> | void;
  getSheetElement?: () => HTMLElement | null;
  buildPayload: (issued: IssuedReportRecord) => UniversalReportPdfPayload;
}): Promise<{
  issued: IssuedReportRecord;
  pdfBytes: Uint8Array;
  sha256: string;
  reused: boolean;
}> {
  const reserved = await reserveSgiReport({
    reportType: params.reportType,
    semesterNo: params.semesterNo ?? null,
    academicYear: params.academicYear,
    targetStudentId: params.targetStudentId ?? null,
    forceNewVersion: params.forceNewVersion,
  });

  if (reserved.reused && reserved.signedPdfUrl) {
    try {
      const dlRes = await fetch(reserved.signedPdfUrl);
      if (dlRes.ok) {
        const existingBytes = new Uint8Array(await dlRes.arrayBuffer());
        const existingSha = await computePdfSha256Hex(existingBytes);
        if (
          reserved.report.pdf_sha256 &&
          existingSha === reserved.report.pdf_sha256.toLowerCase()
        ) {
          return {
            issued: reserved.report,
            pdfBytes: existingBytes,
            sha256: existingSha,
            reused: true,
          };
        }
      }
    } catch {
      // Fall through to re-reserve clean version if stored PDF fetch fails
    }
  }

  let targetReport = reserved.report;
  if (reserved.reused && targetReport.pdf_sha256) {
    const fresh = await reserveSgiReport({
      reportType: params.reportType,
      semesterNo: params.semesterNo ?? null,
      academicYear: params.academicYear,
      targetStudentId: params.targetStudentId ?? null,
      forceNewVersion: true,
    });
    targetReport = fresh.report;
  }

  if (params.onReserved) {
    await params.onReserved(targetReport);
  }

  const pdfPayload = params.buildPayload(targetReport);
  let pdfBytes: Uint8Array | null = null;
  const sheetEl = params.getSheetElement?.() ?? null;
  if (sheetEl) {
    try {
      pdfBytes = await captureSheetElementToPdfBytes(sheetEl);
    } catch {
      pdfBytes = null;
    }
  }
  if (!pdfBytes) {
    pdfBytes = await buildUniversalSgiPdfBytes(pdfPayload);
  }

  const clientSha256 = await computePdfSha256Hex(pdfBytes);
  const fileSafeReportNo = targetReport.report_number.replace(/[^A-Za-z0-9_-]+/g, "_");
  const fileName = `${pdfPayload.student.rollNo}_${fileSafeReportNo}.pdf`;

  const sealed = await sealSgiReportPdf({
    reportId: targetReport.id,
    pdfBytes,
    clientSha256,
    fileName,
  });

  return {
    issued: sealed.report,
    pdfBytes,
    sha256: clientSha256,
    reused: false,
  };
}

export function triggerPdfBlobDownload(pdfBytes: Uint8Array, fileName: string) {
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
