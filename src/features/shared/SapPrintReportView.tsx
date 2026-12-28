import * as React from "react";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMockAuth } from "@/context/MockAuthContext";
import { formatDateDDMMYYYY, formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  fetchLatestIssuedReportForScope,
  generateQrDataUrl,
  type IssuedReportRecord,
} from "@/services/reportVerificationService";
import {
  buildUniversalSgiPdfBytes,
  issueAndBuildOfficialSgiPdf,
  triggerPdfBlobDownload,
  type UniversalReportPdfPayload,
} from "@/services/universalPdfGenerator";
import {
  BE_BTECH_MSC_CONVERSION_TABLE,
  BSC_CONVERSION_TABLE,
  SAP_CATEGORIES,
} from "@/domain/sapRules";
import type {
  SapScoringRuleOption,
  SapSubmission,
  StudentSapSemesterSummary,
} from "@/types/sap";

export interface SapPrintStudentInfo {
  studentId?: string;
  name: string;
  rollNo: string;
  regNo?: string;
  yearLabel: string; // e.g., "III Year"
  classSection: string;
  department: string;
  academicYears: string;
  batchNo?: string;
  mentorName: string;
  mentorCode?: string;
  photoUrl?: string | null;
  signatureUrl?: string | null;
}

interface SapPrintReportViewProps {
  student: SapPrintStudentInfo;
  summary: StudentSapSemesterSummary;
  submissions: SapSubmission[];
  scoringRules: readonly SapScoringRuleOption[];
}

function formatDateRange(s: SapSubmission): string {
  const start = formatDateDDMMYYYY(s.startDate);
  const end = formatDateDDMMYYYY(s.endDate);
  return s.isMultiDay && s.endDate !== s.startDate
    ? `${start} to ${end} (${s.durationDays}d)`
    : start;
}

/**
 * Official 2026-27 KEC A4 Print-Ready Student Activity Points (SAP) Report.
 * Reproduces the complete 9-category summary, detailed criteria breakdown, PaCC section,
 * and both BE/BTech/MSc & BSc conversion tables without signature fields.
 */
export function SapPrintReportView({
  student,
  summary,
  submissions,
  scoringRules,
}: SapPrintReportViewProps) {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const [issuedReport, setIssuedReport] = React.useState<IssuedReportRecord | null>(null);
  const [qrUrl, setQrUrl] = React.useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = React.useState(false);
  const [pdfErr, setPdfErr] = React.useState("");

  const semesterSubs = React.useMemo(
    () =>
      submissions.filter(
        (s) =>
          s.studentRoll === student.rollNo &&
          s.academicYear === summary.academicYear &&
          s.semesterNumber === summary.semesterNumber
      ),
    [submissions, student.rollNo, summary.academicYear, summary.semesterNumber]
  );

  const paccSubs = semesterSubs.filter((s) => s.categoryNumber === 9);
  const targetStudentId =
    student.studentId ?? (session?.role === "student" ? session.userId : null);

  React.useEffect(() => {
    if (!isLiveSupabase || !targetStudentId) return;
    let cancelled = false;
    (async () => {
      const existing = await fetchLatestIssuedReportForScope({
        studentId: targetStudentId,
        reportType: "sap_report",
        semesterNo: summary.semesterNumber,
        academicYear: summary.academicYear,
      });
      if (cancelled || !existing) return;
      const qr = await generateQrDataUrl(existing.verification_url);
      if (cancelled) return;
      setIssuedReport(existing);
      setQrUrl(qr);
    })();
    return () => {
      cancelled = true;
    };
  }, [isLiveSupabase, targetStudentId, summary.semesterNumber, summary.academicYear]);

  const buildSapPdfPayload = (issued: IssuedReportRecord): UniversalReportPdfPayload => ({
    reportTitle: "Student Growth Index",
    reportSubtitle: `Student Activity Points (SAP) — Semester ${summary.semesterNumber}`,
    reportNumber: issued.report_number,
    verificationUrl: issued.verification_url,
    downloadedAtLabel: formatDateTime12h(new Date()),
    student: {
      name: student.name,
      rollNo: student.rollNo,
      regNo: student.regNo || student.rollNo,
      classSection: student.classSection,
      department: student.department,
      academicYear: summary.academicYear,
      batchNo: student.batchNo || student.yearLabel,
      photoUrl: student.photoUrl,
      signatureUrl: student.signatureUrl,
    },
    verification: {
      isVerified: issued.approval_status === "APPROVED",
      mentorId: issued.mentor_id || student.mentorCode || student.mentorName || "Assigned Mentor",
      approvedAtLabel: issued.approved_at ? formatDateTime12h(issued.approved_at) : null,
      sealId: issued.seal_id || `SGI-SAP-S${summary.semesterNumber}`,
      caoStatus: issued.cao_status,
    },
    sections: [
      {
        kind: "heading",
        title: `Summary of Student Activity Points — Semester ${summary.semesterNumber} (${summary.academicYear})`,
      },
      {
        kind: "table",
        head: ["SI", "Activity", "Max Marks", "Marks Claimed", "Marks Awarded"],
        columnAligns: ["center", "left", "center", "center", "center"],
        body: summary.categories.map((cat) => [
          String(cat.categoryNumber),
          cat.categoryNumber === 9 ? "PaCC" : cat.title,
          cat.maxMarks !== null ? String(cat.maxMarks) : "Manual",
          String(cat.rawClaimedPoints - cat.rejectedClaimedPoints),
          String(cat.cappedApprovedPoints),
        ]),
        foot: [
          [
            "Total",
            "",
            "100",
            String(
              summary.categories.reduce(
                (acc, c) => acc + (c.rawClaimedPoints - c.rejectedClaimedPoints),
                0
              )
            ),
            `${summary.totalApprovedPoints} (SAP: ${(summary.finalizedSapOutOf5 ?? summary.computedSapOutOf5).toFixed(2)} / 5)`,
          ],
        ],
      },
      {
        kind: "heading",
        title: "Submission Criteria Breakdown",
      },
      {
        kind: "table",
        head: ["Activity", "Category", "Date(s)", "Claimed", "Awarded", "Status"],
        columnAligns: ["left", "left", "center", "center", "center", "center"],
        body:
          semesterSubs.length === 0
            ? [["No SAP submissions for this semester.", "—", "—", "—", "—", "—"]]
            : semesterSubs.map((s) => [
                s.eventTitle,
                s.categoryTitle,
                formatDateRange(s),
                String(s.claimedPoints),
                String(s.status === "APPROVED" ? s.mentorReview?.awardedPoints ?? 0 : 0),
                s.status,
              ]),
      },
    ],
    declarationText: `I hereby declare that all Student Activity Points (SAP) claims and supporting records presented for Semester ${summary.semesterNumber} (${summary.academicYear}) are true and accurate.`,
  });

  const handleDownloadSapPdf = async () => {
    if (pdfBusy) return;
    setPdfErr("");
    setPdfBusy(true);
    try {
      if (isLiveSupabase && targetStudentId) {
        const res = await issueAndBuildOfficialSgiPdf({
          reportType: "sap_report",
          semesterNo: summary.semesterNumber,
          academicYear: summary.academicYear,
          targetStudentId: targetStudentId !== session?.userId ? targetStudentId : null,
          buildPayload: buildSapPdfPayload,
        });
        const qr = await generateQrDataUrl(res.issued.verification_url);
        setIssuedReport(res.issued);
        setQrUrl(qr);
        const safeNo = res.issued.report_number.replace(/[^A-Za-z0-9_-]+/g, "_");
        triggerPdfBlobDownload(res.pdfBytes, `${student.rollNo}_${safeNo}.pdf`);
      } else {
        const previewRecord: IssuedReportRecord = {
          id: "sap-preview",
          verification_id: "0123456789abcdef0123456789abcdef",
          report_number: `SGI/2026-27/SAP/00001`,
          report_type: "sap_report",
          report_type_code: "SAP",
          student_id: null,
          workflow_id: null,
          semester_no: summary.semesterNumber,
          academic_year_label: summary.academicYear,
          academic_year_code: "2026-27",
          report_version: 1,
          previous_report_id: null,
          is_latest: true,
          verification_url: `${window.location.origin}/verify/0123456789abcdef0123456789abcdef`,
          pdf_storage_path: null,
          pdf_sha256: null,
          pdf_size_bytes: null,
          approval_status: summary.semesterStatus === "FINALIZED" ? "APPROVED" : "PENDING",
          mentor_id: student.mentorCode || student.mentorName,
          approved_at: null,
          seal_id: `SGI-SAP-S${summary.semesterNumber}`,
          cao_status: "Not Required",
          cao_approved_at: null,
          source_fingerprint: null,
          issued_at: new Date().toISOString(),
          sealed_at: null,
          revoked_at: null,
          revocation_reason: null,
          metadata_snapshot: {},
        };
        const bytes = await buildUniversalSgiPdfBytes(buildSapPdfPayload(previewRecord));
        triggerPdfBlobDownload(bytes, `${student.rollNo}_SAP_Sem${summary.semesterNumber}.pdf`);
      }
    } catch (err) {
      setPdfErr(err instanceof Error ? err.message : "Failed to generate SAP PDF.");
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Screen-only Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 print:hidden">
        <div className="text-xs text-muted-foreground">
          A4 Print Report Preview —{" "}
          <strong className="text-foreground">
            {student.name} ({student.rollNo})
          </strong>{" "}
          · Semester {summary.semesterNumber} ({summary.academicYear}) · Status:{" "}
          <strong className="text-foreground">{summary.semesterStatus}</strong>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={pdfBusy}
            onClick={() => void handleDownloadSapPdf()}
            className="gap-1.5 bg-[#e94560] text-xs text-white hover:bg-[#d63651]"
          >
            <Download className="h-3.5 w-3.5" />
            {pdfBusy ? "Generating PDF..." : "Download Official PDF"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => window.print()}
            className="gap-1.5 text-xs"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / Save as PDF
          </Button>
        </div>
      </div>
      {pdfErr && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive print:hidden">
          {pdfErr}
        </div>
      )}

      {/* Print Sheet (A4 Canvas) */}
      <div className="sgi-print-sheet mx-auto max-w-[900px] border border-[#d4d4d8] bg-white p-4 text-[12px] leading-snug text-[#222] shadow-sm sm:p-[26px] print:border-0 print:p-0 print:shadow-none">
        {/* PAGE 1 PRIORITY: Official Header with SGI Logo & Student Profile */}
        <div className="sgi-print-avoid-break mb-4 flex flex-wrap items-start justify-between gap-4 border-b-[2.5px] border-[#1a1a2e] pb-3.5">
          <div className="flex items-start gap-4">
            <div className="flex h-[156px] w-[108px] shrink-0 items-center justify-center overflow-hidden rounded-[6px] border-2 border-[#1a1a2e] bg-[#f8f9fa]">
              {student.photoUrl ? (
                <img
                  src={student.photoUrl}
                  alt={`${student.name} Photo`}
                  className="h-full w-full object-cover object-top"
                />
              ) : (
                <div className="text-center text-[10px] font-semibold text-[#666]">
                  <div>PHOTO</div>
                  <div className="mt-0.5 font-mono text-[9px]">{student.rollNo}</div>
                </div>
              )}
            </div>

            <div>
              <div className="text-[19px] font-bold text-[#1a1a2e]">{student.name}</div>
              <div className="font-mono text-[14px] font-semibold text-[#e94560]">
                {student.rollNo}
              </div>
              <div className="mt-1 grid grid-cols-2 gap-x-5 gap-y-0.5 text-[11.5px] text-[#444]">
                <div>
                  <span className="font-semibold text-[#1a1a2e]">Year:</span> {student.yearLabel}
                </div>
                <div>
                  <span className="font-semibold text-[#1a1a2e]">Section:</span> {student.classSection}
                </div>
                <div>
                  <span className="font-semibold text-[#1a1a2e]">Semester:</span> Semester{" "}
                  {summary.semesterNumber}
                </div>
                <div>
                  <span className="font-semibold text-[#1a1a2e]">Academic Year:</span>{" "}
                  {summary.academicYear}
                </div>
                {issuedReport?.report_number && (
                  <div className="col-span-2 font-mono text-[11px] text-[#374151]">
                    {issuedReport.report_number}
                  </div>
                )}
                <div className="col-span-2">
                  <span className="font-semibold text-[#1a1a2e]">Mentor:</span>{" "}
                  {student.mentorName}
                </div>
              </div>
            </div>
          </div>

          <div className="ml-auto text-right">
            <img
              src="/assets/branding/th-logo-2.png"
              alt="Student Growth Index Logo"
              className="mb-1.5 ml-auto block h-[52px] w-auto object-contain"
            />
            <h1 className="text-[18px] font-bold text-[#1a1a2e]">Student Growth Index</h1>
            <h2 className="text-[13px] font-semibold text-[#e94560]">
              Student Activity Points (SAP)
            </h2>
            <p className="mt-0.5 text-[11px] text-[#555]">
              Programme: <strong className="text-[#1a1a2e]">{summary.degreeProgram}</strong> ·
              Status: <strong className="text-[#1a1a2e]">{summary.semesterStatus}</strong>
            </p>
          </div>
        </div>

        {/* PAGE 1 PRIORITY: Official 9-Category SAP Summary Table */}
        <div className="mb-4 print:mb-3.5">
          <h3 className="sgi-print-keep-next mb-2 border-l-4 border-[#e94560] pl-2.5 text-[13px] font-bold uppercase tracking-wide text-[#1a1a2e]">
            Summary of Student Activity Points — Semester {summary.semesterNumber} (
            {summary.academicYear})
          </h3>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse border border-[#1a1a2e] text-[11.5px]">
              <thead className="table-header-group bg-[#1a1a2e] text-white">
              <tr>
                <th className="border border-[#334155] px-2.5 py-1.5 text-center w-10">SI</th>
                <th className="border border-[#334155] px-2.5 py-1.5 text-left">Activity</th>
                <th className="border border-[#334155] px-2.5 py-1.5 text-center w-24">
                  Max Marks
                </th>
                <th className="border border-[#334155] px-2.5 py-1.5 text-center w-28">
                  Marks Claimed
                </th>
                <th className="border border-[#334155] px-2.5 py-1.5 text-center w-28">
                  Marks Awarded
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.categories.map((cat, idx) => {
                const activeClaimed = cat.rawClaimedPoints - cat.rejectedClaimedPoints;
                return (
                  <tr
                    key={cat.categoryNumber}
                    className={idx % 2 === 1 ? "bg-[#f8fafc]" : "bg-white"}
                  >
                    <td className="border border-[#cbd5e1] px-2.5 py-1.5 text-center font-mono">
                      {cat.categoryNumber}
                    </td>
                    <td className="border border-[#cbd5e1] px-2.5 py-1.5 font-medium text-[#1a1a2e]">
                      {cat.categoryNumber === 9 ? "PaCC" : cat.title}
                    </td>
                    <td className="border border-[#cbd5e1] px-2.5 py-1.5 text-center font-mono">
                      {cat.maxMarks !== null ? cat.maxMarks : "Manual"}
                    </td>
                    <td className="border border-[#cbd5e1] px-2.5 py-1.5 text-center font-mono">
                      {activeClaimed}
                      {cat.pendingClaimedPoints > 0 && (
                        <span className="ml-1 text-[10px] text-[#b45309]">
                          ({cat.pendingClaimedPoints} pending)
                        </span>
                      )}
                    </td>
                    <td className="border border-[#cbd5e1] px-2.5 py-1.5 text-center font-mono font-semibold text-[#1a1a2e]">
                      {cat.cappedApprovedPoints}
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-[#eef2f7] font-bold text-[#1a1a2e]">
                <td className="border border-[#1a1a2e] px-2.5 py-1.5 text-center" colSpan={2}>
                  Total
                </td>
                <td className="border border-[#1a1a2e] px-2.5 py-1.5 text-center font-mono">
                  750 + PaCC
                </td>
                <td className="border border-[#1a1a2e] px-2.5 py-1.5 text-center font-mono">
                  {summary.totalClaimedPoints}
                  {summary.totalPendingPoints > 0 && (
                    <span className="ml-1 text-[10px] font-normal text-[#b45309]">
                      ({summary.totalPendingPoints} pending)
                    </span>
                  )}
                </td>
                <td className="border border-[#1a1a2e] px-2.5 py-1.5 text-center font-mono">
                  {summary.totalApprovedPoints}
                </td>
              </tr>
              <tr className="bg-[#1a1a2e] font-bold text-white">
                <td className="border border-[#1a1a2e] px-2.5 py-2 text-center" colSpan={2}>
                  Marks earned out of 5
                </td>
                <td className="border border-[#1a1a2e] px-2.5 py-2 text-center font-mono" colSpan={3}>
                  {summary.finalizedSapOutOf5 !== null
                    ? `${summary.finalizedSapOutOf5} / 5 (Finalized)`
                    : "Pending Finalization"}
                </td>
              </tr>
            </tbody>
            </table>
          </div>
          <p className="mt-1.5 text-[10.5px] text-[#555]">
            Note: Categories 1–8 total maximum is 750. Category 9 (PaCC) is manually awarded (
            {summary.paccApprovedPoints} approved pts) and added to the semester total (
            {summary.totalApprovedPoints} pts across all 9 categories). Only Mentor-approved points
            count toward Marks Awarded.
          </p>
        </div>

        {/* Reference: Marks Conversion Tables (Both BE/BTech/MSc & BSc) */}
        <div className="mb-4 space-y-2.5 print:mb-3.5">
          <h3 className="sgi-print-keep-next border-l-4 border-[#e94560] pl-2.5 text-[13px] font-bold uppercase tracking-wide text-[#1a1a2e]">
            Reference: Marks Conversion Table
          </h3>

          <div className="sgi-print-avoid-break">
            <div className="mb-1 text-[11px] font-bold text-[#1a1a2e]">BE/BTech and MSc</div>
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse border border-[#cbd5e1] text-[10.5px]">
              <tbody>
                <tr className="bg-[#f1f5f9]">
                  <th className="border border-[#cbd5e1] px-2 py-1 text-left font-semibold text-[#1a1a2e]">
                    Activity points earned in a semester
                  </th>
                  {BE_BTECH_MSC_CONVERSION_TABLE.map((b) => (
                    <td
                      key={b.label}
                      className="border border-[#cbd5e1] px-2 py-1 text-center font-medium"
                    >
                      {b.label}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th className="border border-[#cbd5e1] px-2 py-1 text-left font-semibold text-[#1a1a2e]">
                    Marks earned per course in the semester
                  </th>
                  {BE_BTECH_MSC_CONVERSION_TABLE.map((b) => (
                    <td
                      key={b.label}
                      className="border border-[#cbd5e1] px-2 py-1 text-center font-mono font-bold text-[#1a1a2e]"
                    >
                      {b.sapMarks}
                    </td>
                  ))}
                </tr>
              </tbody>
              </table>
            </div>
          </div>

          <div className="sgi-print-avoid-break">
            <div className="mb-1 text-[11px] font-bold text-[#1a1a2e]">BSc</div>
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse border border-[#cbd5e1] text-[10.5px]">
              <tbody>
                <tr className="bg-[#f1f5f9]">
                  <th className="border border-[#cbd5e1] px-2 py-1 text-left font-semibold text-[#1a1a2e]">
                    Activity points earned in a semester
                  </th>
                  {BSC_CONVERSION_TABLE.map((b) => (
                    <td
                      key={b.label}
                      className="border border-[#cbd5e1] px-2 py-1 text-center font-medium"
                    >
                      {b.label}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th className="border border-[#cbd5e1] px-2 py-1 text-left font-semibold text-[#1a1a2e]">
                    Marks earned per course in the semester
                  </th>
                  {BSC_CONVERSION_TABLE.map((b) => (
                    <td
                      key={b.label}
                      className="border border-[#cbd5e1] px-2 py-1 text-center font-mono font-bold text-[#1a1a2e]"
                    >
                      {b.sapMarks}
                    </td>
                  ))}
                </tr>
              </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Detailed Breakdown for Categories 1-8 (All Criteria + Student Submissions) */}
        <div className="space-y-4">
          <h3 className="sgi-print-keep-next border-l-4 border-[#e94560] pl-2.5 text-[13px] font-bold uppercase tracking-wide text-[#1a1a2e]">
            Detailed SAP Points Breakdown &amp; Submitted Activities
          </h3>

          {SAP_CATEGORIES.filter((c) => c.categoryNumber !== 9).map((cat) => {
            const catRules = scoringRules.filter(
              (r) => r.categoryNumber === cat.categoryNumber
            );
            const catSubs = semesterSubs.filter(
              (s) => s.categoryNumber === cat.categoryNumber
            );

            return (
              <div
                key={cat.categoryNumber}
                className="rounded border border-[#cbd5e1] p-2.5 print:break-inside-auto"
              >
                <div className="sgi-print-keep-next">
                  <div className="mb-1.5 flex items-center justify-between border-b border-[#e2e8f0] pb-1">
                    <span className="font-bold text-[#1a1a2e]">
                      {cat.categoryNumber}. {cat.title}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[#475569]">
                      Maximum Marks: {cat.maxMarks}
                    </span>
                  </div>

                  {/* Official Scoring Criteria Reference */}
                  <div className="mb-2 flex flex-wrap gap-1.5 text-[10px]">
                    {catRules.map((r) => (
                      <span
                        key={r.id}
                        className="rounded border border-[#cbd5e1] bg-[#f8fafc] px-1.5 py-0.5 text-[#334155]"
                      >
                        <strong>{r.groupLabel}:</strong> {r.optionLabel} —{" "}
                        <span className="font-mono font-bold">{r.points}</span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Student Actual Submitted Records under this Category */}
                <div className="overflow-x-auto print:overflow-visible">
                  <table className="w-full border-collapse text-[11px]">
                  <thead className="table-header-group bg-[#f1f5f9] text-[#1a1a2e]">
                    <tr>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-left">
                        Event Title
                      </th>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-left w-32">
                        Date(s)
                      </th>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-left w-40">
                        Level / Criterion
                      </th>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-center w-16">
                        Claimed
                      </th>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-center w-16">
                        Awarded
                      </th>
                      <th className="border border-[#cbd5e1] px-2 py-1 text-center w-24">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {catSubs.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="border border-[#cbd5e1] px-2 py-1.5 text-center text-[#64748b]"
                        >
                          No submissions in this category for Semester {summary.semesterNumber}.
                        </td>
                      </tr>
                    ) : (
                      catSubs.map((sub) => (
                        <tr key={sub.id}>
                          <td className="border border-[#cbd5e1] px-2 py-1 font-medium text-[#1a1a2e]">
                            {sub.eventTitle}
                          </td>
                          <td className="border border-[#cbd5e1] px-2 py-1 font-mono text-[10px]">
                            {formatDateRange(sub)}
                          </td>
                          <td className="border border-[#cbd5e1] px-2 py-1 text-[10.5px]">
                            {sub.ruleGroupLabel} — {sub.ruleOptionLabel}
                          </td>
                          <td className="border border-[#cbd5e1] px-2 py-1 text-center font-mono">
                            {sub.claimedPoints}
                          </td>
                          <td className="border border-[#cbd5e1] px-2 py-1 text-center font-mono font-bold">
                            {sub.status === "APPROVED"
                              ? sub.mentorReview?.awardedPoints ?? 0
                              : 0}
                          </td>
                          <td className="border border-[#cbd5e1] px-2 py-1 text-center text-[10px] font-semibold">
                            {sub.status}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          {/* Separate 9. PaCC Section */}
          <div className="rounded border border-[#1a1a2e] p-2.5 print:break-inside-auto">
            <div className="sgi-print-keep-next mb-1.5 flex flex-wrap items-center justify-between gap-1 border-b border-[#cbd5e1] pb-1">
              <span className="font-bold text-[#1a1a2e]">
                9. PaCC – Placement and Career Centre
              </span>
              <span className="font-mono text-[11px] font-semibold text-[#475569]">
                Manual Mentor Scoring (No Predefined Cap)
              </span>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse text-[11px]">
              <thead className="table-header-group bg-[#1a1a2e] text-white">
                <tr>
                  <th className="border border-[#334155] px-2 py-1 text-left">
                    Activity Title
                  </th>
                  <th className="border border-[#334155] px-2 py-1 text-left w-36">
                    Activity Type
                  </th>
                  <th className="border border-[#334155] px-2 py-1 text-left w-32">
                    Date(s)
                  </th>
                  <th className="border border-[#334155] px-2 py-1 text-center w-16">
                    Claimed
                  </th>
                  <th className="border border-[#334155] px-2 py-1 text-center w-16">
                    Awarded
                  </th>
                  <th className="border border-[#334155] px-2 py-1 text-center w-24">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {paccSubs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="border border-[#cbd5e1] px-2 py-1.5 text-center text-[#64748b]"
                    >
                      No PaCC submissions for Semester {summary.semesterNumber}.
                    </td>
                  </tr>
                ) : (
                  paccSubs.map((sub) => (
                    <tr key={sub.id}>
                      <td className="border border-[#cbd5e1] px-2 py-1 font-medium text-[#1a1a2e]">
                        {sub.eventTitle}
                        {sub.mentorReview?.remarks && (
                          <div className="text-[10px] font-normal text-[#475569]">
                            Remarks: {sub.mentorReview.remarks}
                          </div>
                        )}
                      </td>
                      <td className="border border-[#cbd5e1] px-2 py-1 text-[10.5px]">
                        {sub.paccActivityType ?? "PaCC Activity"}
                      </td>
                      <td className="border border-[#cbd5e1] px-2 py-1 font-mono text-[10px]">
                        {formatDateRange(sub)}
                      </td>
                      <td className="border border-[#cbd5e1] px-2 py-1 text-center font-mono">
                        {sub.claimedPoints}
                      </td>
                      <td className="border border-[#cbd5e1] px-2 py-1 text-center font-mono font-bold">
                        {sub.status === "APPROVED"
                          ? sub.mentorReview?.awardedPoints ?? 0
                          : 0}
                      </td>
                      <td className="border border-[#cbd5e1] px-2 py-1 text-center text-[10px] font-semibold">
                        {sub.status}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              </table>
            </div>
          </div>
          {qrUrl && (
            <div className="mt-6 flex items-end justify-between border-t border-[#ddd] pt-3 text-[10.5px] text-[#666]">
              <span>&copy; {new Date().getFullYear()} Student Growth Index (SGI), All rights reserved by TG.</span>
              <div className="flex flex-col items-center">
                <img src={qrUrl} alt="SAP Verification QR Code" className="h-[68px] w-[68px] object-contain" />
                <span className="mt-0.5 text-[8px] font-bold uppercase tracking-[0.08em] text-[#555]">
                  SCAN TO VERIFY
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
