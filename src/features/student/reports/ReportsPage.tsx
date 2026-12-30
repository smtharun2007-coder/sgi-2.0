import * as React from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, Info, Lock, Printer, ShieldCheck } from "lucide-react";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  calculateCaPercent,
  calculateCatTotals,
  calculateCreditPointTotalSummary,
  calculateSubjectCatSummary,
  calculateSubjectRankingScore,
  extractCatCellValue,
  formatCatOutOf100Total,
  getSgiGradeLabel,
  getSubjectGradePoint,
  normalizeCatScoreTo100,
  sortSubjectsDefaultOrder,
} from "@/domain/sgiRules";
import {
  fetchLiveStudentAcademicsOverview,
  fetchLiveStudentAttendanceSubjectsBySemester,
  fetchLiveStudentLeapBundle,
  fetchLiveStudentSgiGrowth,
} from "@/services/liveStudentPortalService";
import { fetchLiveStudentAndMentorIdentity } from "@/services/profileMediaService";
import {
  fetchLatestIssuedReportForScope,
  generateQrDataUrl,
  issueOfficialPrintSeal,
  type IssuedReportRecord,
} from "@/services/reportVerificationService";
import {
  REPORT_VALIDITY_NOTE,
  type PdfSection,
  type UniversalReportPdfPayload,
} from "@/services/universalPdfGenerator";
import {
  getResolvedStudentProfile,
  MOCK_ALL_SEMESTERS,
  MOCK_ATTENDANCE_SUBJECTS,
  MOCK_CURRENT_SUBJECTS,
  MOCK_LEAP_TESTS,
  MOCK_SEMESTER_TRENDS,
  MOCK_SGI_PILLARS,
} from "@/services/mockStudentDatabase";
import type {
  AttendanceSubjectSummary,
  LeapMockTestItem,
  MarkCellValue,
  SemesterRecord,
  SemesterTrendPoint,
  SgiPillarBreakdown,
  SubjectMarkRow,
} from "@/types/sgi";

type ReportType =
  | "overall_sgi"
  | "semester_academic"
  | "gpa_history"
  | "cat_performance"
  | "subject_performance"
  | "attendance"
  | "leap_participation";

const REPORT_OPTIONS: Array<{ id: ReportType; label: string; group: string }> = [
  { id: "overall_sgi", label: "Overall SGI Report", group: "SGI & Academics" },
  { id: "semester_academic", label: "Semester-Wise Performance Report", group: "SGI & Academics" },
  { id: "subject_performance", label: "All Subject Performance Report", group: "SGI & Academics" },
  { id: "gpa_history", label: "GPA & CGPA History", group: "SGI & Academics" },
  { id: "cat_performance", label: "CAT Performance Report", group: "SGI & Academics" },
  { id: "attendance", label: "Semester Attendance Report", group: "Attendance" },
  { id: "leap_participation", label: "LEAP Participation Report", group: "LEAP" },
];

function formatCell(cell: MarkCellValue, normalizeTo100 = false): string {
  if (cell.state === "published") {
    return normalizeTo100
      ? String(normalizeCatScoreTo100(cell.score, cell.maxScore))
      : String(cell.score);
  }
  if (cell.state === "absent") return "AB";
  if (cell.state === "nil") return "NIL";
  return "—";
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="sgi-print-keep-next mt-5 mb-2.5 border-l-4 border-[#e94560] pl-2.5 text-[13px] font-bold uppercase tracking-[1px] text-[#e94560] print:mt-3.5 print:mb-1.5"
    >
      {children}
    </div>
  );
}

const PRINT_CHART_DESKTOP_WIDTH = 700;

function ReportChartLegend({
  items,
}: {
  items: Array<{ label: string; color: string }>;
}) {
  return (
    <div className="mt-1 mb-3 flex flex-wrap items-center justify-center gap-x-6 gap-y-1.5 text-[11px] font-semibold">
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-2">
          <span className="inline-flex items-center" aria-hidden="true">
            <span
              className="h-[2.5px] w-3 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            <span
              className="-mx-1 h-2.5 w-2.5 rounded-full border-2 bg-white"
              style={{ borderColor: item.color }}
            />
            <span
              className="h-[2.5px] w-3 rounded-full"
              style={{ backgroundColor: item.color }}
            />
          </span>
          <span style={{ color: item.color }}>{item.label}</span>
        </span>
      ))}
    </div>
  );
}

function PrintableReportChart({
  height,
  printHeight = height,
  renderLineChart,
}: {
  height: number;
  printHeight?: number;
  renderLineChart: (fixedDimensions?: { width: number; height: number }) => React.ReactElement;
}) {
  return (
    <div className="my-2.5 w-full min-w-0 print:mt-2 print:mb-0">
      <div
        className="sgi-print-chart-screen w-full min-w-0 overflow-hidden"
        style={{ height }}
      >
        <ResponsiveContainer width="100%" height="100%">
          {renderLineChart()}
        </ResponsiveContainer>
      </div>
      <div
        aria-hidden="true"
        className="sgi-print-chart-desktop pointer-events-none fixed left-0 top-0 -z-10 overflow-hidden opacity-0"
        style={{ width: PRINT_CHART_DESKTOP_WIDTH, height: printHeight }}
      >
        {renderLineChart({ width: PRINT_CHART_DESKTOP_WIDTH, height: printHeight })}
      </div>
    </div>
  );
}

export function ReportsPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const allowPreview = canMutatePreviewModule(session);

  const { data: liveReportData, loading, error, reload } = usePortalQuery<{
    name: string;
    rollNo: string;
    regNo: string;
    department: string;
    classSection: string;
    batchNo: string;
    academicYears: string;
    currentAcademicYear: string;
    currentSemester: number;
    mentorName: string;
    mentorId: string;
    photoUrl: string | null;
    signatureUrl: string | null;
    semesters: SemesterRecord[];
    trends: SemesterTrendPoint[];
    pillars: SgiPillarBreakdown[];
    catRows: SubjectMarkRow[];
    attendanceSubjects: AttendanceSubjectSummary[];
    attendanceBySemester: Record<number, AttendanceSubjectSummary[]>;
    leapTests: LeapMockTestItem[];
    leapSummaryText: string | null;
  } | null>(async () => {
    if (isLiveSupabase) {
      if (!session?.userId) return null;
      const [identity, acad, growth, attBySem, leap] = await Promise.all([
        fetchLiveStudentAndMentorIdentity(session),
        fetchLiveStudentAcademicsOverview(session),
        fetchLiveStudentSgiGrowth(session.userId),
        fetchLiveStudentAttendanceSubjectsBySemester(session),
        fetchLiveStudentLeapBundle(session),
      ]);
      const approvedSems = acad.semesters
        .filter((s) => s.sgiScore !== null && s.approvalStatus === "Approved")
        .sort((a, b) => a.semesterNumber - b.semesterNumber);
      const activeSem =
        approvedSems[approvedSems.length - 1] ??
        acad.semesters.find((s) => s.status === "In Progress") ??
        acad.semesters[acad.semesters.length - 1];
      const catRows: SubjectMarkRow[] = sortSubjectsDefaultOrder(
        activeSem?.subjects ?? []
      ).map((sub) => {
        const c1 = extractCatCellValue(sub.cat1);
        const c2 = extractCatCellValue(sub.cat2);
        const c3 = extractCatCellValue(sub.cat3);
        const caPct =
          sub.finalCa.state === "published" &&
          sub.finalCa.maxScore > 0 &&
          sub.finalCa.score >= 0 &&
          sub.finalCa.score <= sub.finalCa.maxScore
            ? calculateCaPercent(sub.finalCa.score, sub.finalCa.maxScore)
            : null;
        const toSubjectCatVal = (
          cell: typeof sub.cat1,
          extracted: ReturnType<typeof extractCatCellValue>
        ): number | "NIL" | null => {
          if (cell.state === "absent") return 0;
          if (extracted.mark === "NIL" || extracted.mark === "nil") return "NIL";
          if (typeof extracted.mark === "number") {
            return cell.state === "published"
              ? normalizeCatScoreTo100(extracted.mark, cell.maxScore)
              : extracted.mark;
          }
          return null;
        };
        return {
          code: sub.code,
          name: sub.name,
          shortName: sub.shortName ?? null,
          credits: sub.credits,
          isInternal: sub.isInternal,
          cat1: toSubjectCatVal(sub.cat1, c1),
          cat2: toSubjectCatVal(sub.cat2, c2),
          cat3: toSubjectCatVal(sub.cat3, c3),
          finalCaPercent: caPct,
          status: activeSem?.approvalStatus === "Approved" ? "Verified" : "In Progress",
        };
      });
      return {
        name: identity?.student.name || session.name,
        rollNo: identity?.student.rollNo || session.identifier,
        regNo: identity?.student.regNo || "—",
        department: identity?.student.department || session.department,
        classSection: identity?.student.classSection || "—",
        batchNo: identity?.student.batchNo || session.batch || "—",
        academicYears:
          identity?.student.academicYears ||
          identity?.student.currentAcademicYear ||
          "—",
        currentAcademicYear: identity?.student.currentAcademicYear || "—",
        currentSemester: identity?.student.currentSemester || activeSem?.semesterNumber || 1,
        mentorName: identity?.mentor?.name || acad.assignedMentorName || "Assigned Mentor",
        mentorId: identity?.mentor?.mentorCode || acad.assignedMentorCode || session.mentorCode || "—",
        photoUrl: identity?.student.photoUrl ?? null,
        signatureUrl: identity?.student.signatureUrl ?? null,
        semesters: acad.semesters,
        trends: growth.trends,
        pillars: growth.pillars,
        catRows,
        attendanceSubjects: activeSem ? (attBySem[activeSem.semesterNumber] ?? []) : [],
        attendanceBySemester: attBySem,
        leapTests: leap.mockTests,
        leapSummaryText: leap.application
          ? `Enrollment ${leap.application.enrollmentDecision} (${leap.application.lifecycleState}) · Registered Activities: ${leap.registeredActivityIds.length}`
          : "No LEAP enrollment application submitted yet.",
      };
    }

    if (!allowPreview) return null;
    const mockProfile = getResolvedStudentProfile(
      session?.role === "student"
        ? { name: session.name, rollNo: session.identifier }
        : undefined
    );
    return {
      name: mockProfile.name,
      rollNo: mockProfile.rollNo,
      regNo: mockProfile.regNo,
      department: mockProfile.department,
      classSection: mockProfile.classSection,
      batchNo: mockProfile.batchNo,
      academicYears: mockProfile.academicYears,
      currentAcademicYear: mockProfile.currentAcademicYear,
      currentSemester: mockProfile.currentSemester,
      mentorName: mockProfile.mentorName,
      mentorId: mockProfile.mentorId,
      photoUrl: mockProfile.photoUrl,
      signatureUrl: mockProfile.signatureUrl,
      semesters: MOCK_ALL_SEMESTERS,
      trends: MOCK_SEMESTER_TRENDS,
      pillars: MOCK_SGI_PILLARS,
      catRows: MOCK_CURRENT_SUBJECTS,
      attendanceSubjects: MOCK_ATTENDANCE_SUBJECTS,
      attendanceBySemester: { [mockProfile.currentSemester]: MOCK_ATTENDANCE_SUBJECTS },
      leapTests: MOCK_LEAP_TESTS,
      leapSummaryText: null,
    };
  }, [isLiveSupabase, allowPreview, session?.userId]);

  const [reportType, setReportType] = React.useState<ReportType>("semester_academic");
  const [semesterFilter, setSemesterFilter] = React.useState<string>("5");
  const [categoryFilter, setCategoryFilter] = React.useState<string>("All");

  const filteredOptions =
    categoryFilter === "All"
      ? REPORT_OPTIONS
      : REPORT_OPTIONS.filter((o) => o.group === categoryFilter);

  React.useEffect(() => {
    if (!filteredOptions.some((o) => o.id === reportType) && filteredOptions[0]) {
      setReportType(filteredOptions[0].id);
    }
  }, [filteredOptions, reportType]);

  React.useEffect(() => {
    if (liveReportData && liveReportData.semesters.length > 0) {
      const allSorted = [...liveReportData.semesters].sort(
        (a, b) => a.semesterNumber - b.semesterNumber
      );
      const approvedSems = allSorted.filter(
        (s) => s.sgiScore !== null && s.approvalStatus === "Approved"
      );
      const hasValid = allSorted.some(
        (s) => String(s.semesterNumber) === semesterFilter
      );
      if (!hasValid) {
        const defaultTarget =
          approvedSems.length > 0
            ? approvedSems[approvedSems.length - 1]
            : allSorted[allSorted.length - 1];
        setSemesterFilter(String(defaultTarget.semesterNumber));
      }
    }
  }, [liveReportData, semesterFilter]);

  const downloadedAtLabel = React.useMemo(
    () => formatDateTime12h(new Date()),
    [reportType, semesterFilter]
  );

  const [issuedByScope, setIssuedByScope] = React.useState<Record<string, IssuedReportRecord>>({});
  const [qrByScope, setQrByScope] = React.useState<Record<string, string>>({});
  const sheetRef = React.useRef<HTMLDivElement | null>(null);
  const issuedAttemptRef = React.useRef<Set<string>>(new Set());
  const inFlightIssueRef = React.useRef<Map<string, Promise<void>>>(new Map());
  const latestPdfIssuerRef = React.useRef<{
    scopeKey: string;
    isVerified: boolean;
    semesterNo: number;
    academicYear: string;
    buildPayload: (issued: IssuedReportRecord) => UniversalReportPdfPayload;
  } | null>(null);

  React.useEffect(() => {
    const studentUid = session?.userId;
    if (!isLiveSupabase || !studentUid || !liveReportData || !latestPdfIssuerRef.current) {
      return;
    }
    const snap = latestPdfIssuerRef.current;
    const scopeKey = snap.scopeKey;
    const expectedStatus = snap.isVerified ? "APPROVED" : "PENDING";
    if (
      issuedByScope[scopeKey]?.pdf_sha256 &&
      issuedByScope[scopeKey]?.approval_status === expectedStatus &&
      qrByScope[scopeKey]
    ) {
      return;
    }
    if (inFlightIssueRef.current.has(scopeKey)) {
      return;
    }
    let cancelled = false;
    const task = (async () => {
      try {
        const existing = await fetchLatestIssuedReportForScope({
          studentId: studentUid,
          reportType,
          semesterNo: snap.semesterNo,
          academicYear: snap.academicYear,
        });
        if (cancelled) return;
        if (
          existing &&
          existing.pdf_sha256 &&
          existing.approval_status === expectedStatus
        ) {
          const qr = await generateQrDataUrl(existing.verification_url);
          if (cancelled) return;
          setIssuedByScope((prev) => ({ ...prev, [scopeKey]: existing }));
          setQrByScope((prev) => ({ ...prev, [scopeKey]: qr }));
          return;
        }
        const attemptKey = `${scopeKey}:${expectedStatus}`;
        if (!issuedAttemptRef.current.has(attemptKey)) {
          issuedAttemptRef.current.add(attemptKey);
          const issuedRecord = await issueOfficialPrintSeal({
            reportType,
            semesterNo: snap.semesterNo,
            academicYear: snap.academicYear,
          });
          if (cancelled) return;
          const qr = await generateQrDataUrl(issuedRecord.verification_url);
          if (cancelled) return;
          setIssuedByScope((prev) => ({ ...prev, [scopeKey]: issuedRecord }));
          setQrByScope((prev) => ({ ...prev, [scopeKey]: qr }));
        }
      } catch {
        // Non-fatal on background sealing; print sheet still displays cleanly
      } finally {
        inFlightIssueRef.current.delete(scopeKey);
      }
    })();
    inFlightIssueRef.current.set(scopeKey, task);
    return () => {
      cancelled = true;
    };
  }, [
    isLiveSupabase,
    session?.userId,
    liveReportData,
    reportType,
    semesterFilter,
    issuedByScope,
    qrByScope,
  ]);

  React.useEffect(() => {
    const onBeforePrint = () => {
      window.dispatchEvent(new Event("resize"));
    };
    window.addEventListener("beforeprint", onBeforePrint);
    return () => window.removeEventListener("beforeprint", onBeforePrint);
  }, []);

  if (loading) {
    return (
      <AppShell title="Reports & Print">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="Reports & Print">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!liveReportData) {
    return (
      <AppShell title="Reports & Print">
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified student account to generate verified printable academic, attendance, and LEAP reports."
        />
      </AppShell>
    );
  }

  const resolvedProfile = liveReportData;
  const allSemesters = liveReportData.semesters;
  const allTrends = liveReportData.trends;
  const activePillars = liveReportData.pillars;

  const approvedSgiSemesters = [...allSemesters]
    .filter((s) => s.sgiScore !== null && s.approvalStatus === "Approved")
    .sort((a, b) => a.semesterNumber - b.semesterNumber);
  const completedSemesters = approvedSgiSemesters;
  const scopeSelectableSemesters = [...allSemesters].sort(
    (a, b) => a.semesterNumber - b.semesterNumber
  );

  const selectedSemesterObj: SemesterRecord | null =
    scopeSelectableSemesters.find((s) => String(s.semesterNumber) === semesterFilter) ??
    scopeSelectableSemesters[scopeSelectableSemesters.length - 1] ??
    null;

  const prevSemesterObj = selectedSemesterObj
    ? allSemesters.find((s) => s.semesterNumber === selectedSemesterObj.semesterNumber - 1)
    : undefined;
  const selectedSemesterPillars =
    selectedSemesterObj?.sgiPillars && selectedSemesterObj.sgiPillars.length > 0
      ? selectedSemesterObj.sgiPillars
      : isLiveSupabase
        ? []
        : activePillars;

  const semesterSubjects = sortSubjectsDefaultOrder(selectedSemesterObj?.subjects ?? []);
  const semesterInternalSubjects = semesterSubjects.filter((s) => s.isInternal);
  const semesterCatTotals = calculateCatTotals(
    semesterInternalSubjects.map((s) => {
      const c1 = extractCatCellValue(s.cat1);
      const c2 = extractCatCellValue(s.cat2);
      const c3 = extractCatCellValue(s.cat3);
      return {
        credits: s.credits,
        isInternal: s.isInternal,
        cat1: c1.mark,
        cat2: c2.mark,
        cat3: c3.mark,
        cat1Max: c1.maxScore,
        cat2Max: c2.maxScore,
        cat3Max: c3.maxScore,
      };
    })
  );

  const semesterCatChartData = semesterInternalSubjects.map((sub) => {
    const label = sub.shortName || sub.name;
    return {
      subject: label.length > 18 ? `${label.slice(0, 16)}…` : label,
      cat1: sub.cat1.state === "published" ? normalizeCatScoreTo100(sub.cat1.score, sub.cat1.maxScore) : 0,
      cat2: sub.cat2.state === "published" ? normalizeCatScoreTo100(sub.cat2.score, sub.cat2.maxScore) : 0,
      cat3: sub.cat3.state === "published" ? normalizeCatScoreTo100(sub.cat3.score, sub.cat3.maxScore) : 0,
    };
  });

  const trendCount = allTrends.length;
  const avgGpa =
    trendCount > 0
      ? (allTrends.reduce((a, r) => a + r.gpa, 0) / trendCount).toFixed(2)
      : "—";
  const avgCgpa =
    trendCount > 0
      ? (allTrends.reduce((a, r) => a + r.cgpa, 0) / trendCount).toFixed(2)
      : "—";
  const avgSgi =
    trendCount > 0
      ? (allTrends.reduce((a, r) => a + r.sgi, 0) / trendCount).toFixed(2)
      : "—";
  const totalCreditsAllSemesters = completedSemesters.reduce(
    (acc, sem) => acc + sem.earnedCredits,
    0
  );
  const lastCgpaSem =
    [...allSemesters]
      .filter((s) => s.cgpa !== null && s.cgpa !== undefined && s.cgpa > 0)
      .sort((a, b) => b.semesterNumber - a.semesterNumber)[0] ??
    [...allSemesters]
      .filter((s) => s.cgpa !== null && s.cgpa !== undefined)
      .sort((a, b) => b.semesterNumber - a.semesterNumber)[0];
  const lastSemCgpa =
    lastCgpaSem?.cgpa !== null && lastCgpaSem?.cgpa !== undefined
      ? lastCgpaSem.cgpa.toFixed(2)
      : allTrends.length > 0
        ? [...allTrends].sort((a, b) => b.semesterNumber - a.semesterNumber)[0].cgpa.toFixed(2)
        : "—";

  const bestSem = [...allTrends].sort((a, b) => b.sgi - a.sgi)[0];
  const worstSem = [...allTrends].sort((a, b) => a.sgi - b.sgi)[0];

  const subjectReportSemesters =
    approvedSgiSemesters.length > 0
      ? approvedSgiSemesters
      : [...allSemesters]
          .filter(
            (sem) =>
              sem.sgiScore !== null ||
              sem.subjects.some(
                (sub) => sub.finalCa.state === "published" || Boolean(sub.grade)
              )
          )
          .sort((a, b) => a.semesterNumber - b.semesterNumber);

  const allSubjectRawRows = subjectReportSemesters.flatMap((sem) =>
    sortSubjectsDefaultOrder(sem.subjects).map((sub) => {
      const c1 = extractCatCellValue(sub.cat1);
      const c2 = extractCatCellValue(sub.cat2);
      const c3 = extractCatCellValue(sub.cat3);
      const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
        cat1Max: c1.maxScore,
        cat2Max: c2.maxScore,
        cat3Max: c3.maxScore,
      });
      const caScored =
        sub.finalCa.state === "published" ? sub.finalCa.score : null;
      const caMax =
        sub.finalCa.state === "published" ? sub.finalCa.maxScore : null;
      const caPct =
        caScored !== null &&
        caMax &&
        caMax > 0 &&
        caScored >= 0 &&
        caScored <= caMax
          ? calculateCaPercent(caScored, caMax)
          : null;
      const hasCatMarks =
        sub.isInternal &&
        catSummary.conducted > 0 &&
        catSummary.percentage !== null;
      const gradePoint = getSubjectGradePoint(sub.grade);
      const creditPoints =
        gradePoint !== null
          ? Math.round(sub.credits * gradePoint * 100) / 100
          : null;
      return {
        sem: sem.semesterNumber,
        code: sub.code,
        name: sub.shortName || sub.name,
        credits: sub.credits,
        isInternal: sub.isInternal,
        avgCat: hasCatMarks ? catSummary.percentage : null,
        caScored,
        caMax,
        caPct,
        grade: sub.grade ?? null,
        gradePoint,
        creditPoints,
      };
    })
  );

  const allSubjectStats = allSubjectRawRows.map((item) => {
    const isEligibleForBestWorst =
      item.credits > 0 &&
      item.avgCat !== null &&
      item.caPct !== null &&
      item.gradePoint !== null;
    const rankingScore = isEligibleForBestWorst
      ? calculateSubjectRankingScore(
          item.gradePoint as number,
          item.avgCat as number,
          item.caPct as number
        )
      : null;
    return {
      ...item,
      rankingScore,
    };
  });

  const eligibleRankedSubjects = [...allSubjectStats]
    .filter(
      (item): item is typeof item & { rankingScore: number } =>
        item.rankingScore !== null
    )
    .sort(
      (a, b) =>
        b.rankingScore - a.rankingScore ||
        (b.caPct ?? 0) - (a.caPct ?? 0) ||
        (b.avgCat ?? 0) - (a.avgCat ?? 0) ||
        b.credits - a.credits ||
        a.sem - b.sem
    );

  const semesterCreditPointSummary = calculateCreditPointTotalSummary(semesterSubjects);
  const allSubjectCreditPointSummary = calculateCreditPointTotalSummary(allSubjectStats);
  const computedSubjectCgpa =
    allSubjectCreditPointSummary.gpa !== null
      ? allSubjectCreditPointSummary.gpa.toFixed(2)
      : lastSemCgpa;

  const bestSubject = eligibleRankedSubjects[0];
  const worstSubject = eligibleRankedSubjects[eligibleRankedSubjects.length - 1];

  const openPrintPreview = (targetType: ReportType, semNo?: number) => {
    setCategoryFilter("All");
    setReportType(targetType);
    if (semNo !== undefined) {
      setSemesterFilter(String(semNo));
    }
  };

  const selectedSemNo = selectedSemesterObj?.semesterNumber ?? resolvedProfile.currentSemester;
  const selectedAy = selectedSemesterObj?.academicYear ?? resolvedProfile.currentAcademicYear;

  const selectedCatRows: Array<{
    code: string;
    name: string;
    credits: number;
    isInternal: boolean;
    cat1: MarkCellValue;
    cat2: MarkCellValue;
    cat3: MarkCellValue;
    avgCat: number | null;
    caScored: number | null;
    caMax: number | null;
    caPct: number | null;
  }> = semesterSubjects.map((sub) => {
    const c1 = extractCatCellValue(sub.cat1);
    const c2 = extractCatCellValue(sub.cat2);
    const c3 = extractCatCellValue(sub.cat3);
    const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
      cat1Max: c1.maxScore,
      cat2Max: c2.maxScore,
      cat3Max: c3.maxScore,
    });
    const caScored = sub.finalCa.state === "published" ? sub.finalCa.score : null;
    const caMax = sub.finalCa.state === "published" ? sub.finalCa.maxScore : null;
    const caPct =
      caScored !== null && caMax && caMax > 0 && caScored >= 0 && caScored <= caMax
        ? calculateCaPercent(caScored, caMax)
        : null;
    return {
      code: sub.code,
      name: sub.shortName || sub.name,
      credits: sub.credits,
      isInternal: sub.isInternal,
      cat1: sub.cat1,
      cat2: sub.cat2,
      cat3: sub.cat3,
      avgCat: sub.isInternal && catSummary.conducted > 0 ? catSummary.percentage : null,
      caScored,
      caMax,
      caPct,
    };
  });

  const selectedSemAttSource = isLiveSupabase
    ? (liveReportData.attendanceBySemester?.[selectedSemNo] ?? [])
    : liveReportData.attendanceSubjects;
  const hasSessionAttendanceLogs = selectedSemAttSource.some((sub) => sub.conducted > 0);
  type ReportAttendanceRow = {
    id: string;
    code: string;
    subject: string;
    isInternal: boolean | undefined;
    credits: number;
    conducted: number | null;
    present: number | null;
    odApproved: number | null;
    absent: number | null;
    percentage: number | null;
  };
  const attendanceInputRows: ReportAttendanceRow[] = hasSessionAttendanceLogs
    ? selectedSemAttSource.map((sub) => {
        const matched = semesterSubjects.find(
          (s) => s.code.toUpperCase() === sub.code.toUpperCase()
        );
        return {
          id: sub.id,
          code: sub.code,
          subject: matched?.shortName || sub.subject,
          isInternal: matched?.isInternal ?? sub.isInternal,
          credits: matched?.credits ?? sub.credits ?? 0,
          conducted: sub.conducted,
          present: sub.present,
          odApproved: sub.odApproved,
          absent: sub.absent,
          percentage: sub.percentage,
        };
      })
    : semesterSubjects.map((sub) => ({
        id: sub.id,
        code: sub.code,
        subject: sub.shortName || sub.name,
        isInternal: sub.isInternal,
        credits: sub.credits,
        conducted: null,
        present: null,
        odApproved: null,
        absent: null,
        percentage: null,
      }));
  const semesterAttendanceRows = sortSubjectsDefaultOrder(attendanceInputRows);

  const reportHeaderSubtitle =
    reportType === "semester_academic"
      ? `Semester ${selectedSemNo} Performance Report`
      : reportType === "attendance"
        ? `Semester ${selectedSemNo} Attendance Report`
        : reportType === "overall_sgi"
          ? "Academic Report (All Semesters)"
          : reportType === "subject_performance"
            ? "Subject-wise Performance Report"
            : (REPORT_OPTIONS.find((o) => o.id === reportType)?.label ?? "Performance Report");

  const declarationText =
    reportType === "attendance"
      ? `I hereby declare that the semester-wise and subject-wise attendance details (including conducted classes, attended hours, approved On-Duty records, and standing percentages) presented for Semester ${selectedSemNo} (${selectedAy}) are true and correct to the best of my knowledge.`
      : reportType === "leap_participation"
        ? "I hereby declare that all the LEAP assessment and participation details presented in this report are true and correct to the best of my knowledge."
        : reportType === "overall_sgi" || reportType === "subject_performance"
          ? "I hereby declare that all the information provided in this report including GPA, CGPA, and SGI scores are true and correct to the best of my knowledge."
          : "I hereby declare that all the information provided in this report including CAT marks, CA marks, GPA, CGPA, attendance, and SGI scores are true and correct to the best of my knowledge.";

  const latestApprovedSemester =
    [...allSemesters]
      .filter((s) => s.approvalStatus === "Approved")
      .sort((a, b) => b.semesterNumber - a.semesterNumber)[0] ?? null;
  const isCumulativeReport =
    reportType === "overall_sgi" ||
    reportType === "subject_performance" ||
    reportType === "gpa_history" ||
    reportType === "leap_participation";
  const verificationTargetSem = isCumulativeReport
    ? latestApprovedSemester
    : selectedSemesterObj;
  const isDigitallyVerified = verificationTargetSem?.approvalStatus === "Approved";
  const verifiedMentorId =
    (() => {
      const rawBy = verificationTargetSem?.verifiedBy?.trim() ?? "";
      const codeMatch = /\(([^)]+)\)\s*$/.exec(rawBy);
      if (codeMatch?.[1]) return codeMatch[1].trim();
      if (resolvedProfile.mentorId && resolvedProfile.mentorId !== "—") {
        return resolvedProfile.mentorId;
      }
      return rawBy || "Assigned Mentor";
    })();
  const verifiedAtRaw =
    verificationTargetSem?.verifiedAt ||
    (!isLiveSupabase ? verificationTargetSem?.endDate ?? null : null);
  const verifiedAtLabel = verifiedAtRaw ? formatDateTime12h(verifiedAtRaw, verifiedAtRaw) : null;
  const verificationSealCode =
    verificationTargetSem?.verificationCode ||
    (verificationTargetSem
      ? `SGI-SEM${verificationTargetSem.semesterNumber}-VERIFIED`
      : null);

  const issueScopeSemNo =
    isCumulativeReport && latestApprovedSemester
      ? latestApprovedSemester.semesterNumber
      : selectedSemNo;
  const issueScopeAy =
    isCumulativeReport && latestApprovedSemester
      ? latestApprovedSemester.academicYear
      : selectedAy;
  const currentScopeKey = `${reportType}:${issueScopeSemNo}:${issueScopeAy}`;
  const activeIssuedReport = issuedByScope[currentScopeKey] ?? null;
  const activeQrUrl = qrByScope[currentScopeKey] ?? null;

  const buildPdfPayload = (issued: IssuedReportRecord): UniversalReportPdfPayload => {
    const sections: PdfSection[] = [];
    if (reportType === "semester_academic") {
      sections.push({ kind: "heading", title: `Subject Marks — Semester ${selectedSemNo}` });
      sections.push({
        kind: "table",
        head: [
          "Subject",
          "Code",
          "Cr",
          "CAT 1",
          "CAT 2",
          "CAT 3",
          "Total",
          "%",
          "CA",
          "CA %",
          "Grade",
          "GP",
          "Cr×GP",
        ],
        columnAligns: [
          "left",
          "left",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
        ],
        body: semesterSubjects.map((sub) => {
          const c1 = extractCatCellValue(sub.cat1);
          const c2 = extractCatCellValue(sub.cat2);
          const c3 = extractCatCellValue(sub.cat3);
          const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
            cat1Max: c1.maxScore,
            cat2Max: c2.maxScore,
            cat3Max: c3.maxScore,
          });
          const caScored = sub.finalCa.state === "published" ? sub.finalCa.score : null;
          const caMax = sub.finalCa.state === "published" ? sub.finalCa.maxScore : null;
          const caPct =
            caScored !== null && caMax && caMax > 0 && caScored >= 0 && caScored <= caMax
              ? calculateCaPercent(caScored, caMax)
              : null;
          const gp = getSubjectGradePoint(sub.grade);
          const crGp = gp !== null ? Math.round(sub.credits * gp * 100) / 100 : null;
          return [
            sub.shortName || sub.name,
            sub.code,
            String(sub.credits),
            sub.isInternal ? formatCell(sub.cat1, true) : "—",
            sub.isInternal ? formatCell(sub.cat2, true) : "No Internal",
            sub.isInternal ? formatCell(sub.cat3, true) : "—",
            sub.isInternal && catSummary.conducted > 0 ? String(catSummary.total) : "—",
            sub.isInternal && catSummary.percentage !== null ? `${catSummary.percentage}%` : "—",
            caScored !== null && caMax !== null ? `${caScored}/${caMax}` : String(caScored ?? "—"),
            caPct !== null ? `${caPct}%` : "—",
            sub.grade ?? "—",
            gp !== null ? String(gp) : "—",
            crGp !== null ? String(crGp) : "—",
          ];
        }),
        foot: [
          [
            "Total",
            "",
            String(semesterCreditPointSummary.totalCredits),
            "",
            "",
            "",
            "",
            "",
            semesterCreditPointSummary.gpa !== null
              ? `SGPA: ${semesterCreditPointSummary.gpa.toFixed(2)}`
              : "—",
            "",
            "—",
            "",
            semesterCreditPointSummary.gradedCredits > 0
              ? String(semesterCreditPointSummary.totalCreditPoints)
              : "—",
          ],
        ],
      });
      if (semesterCatTotals.cat1Max > 0) {
        sections.push({
          kind: "kpiGrid",
          items: [
            {
              label: "CAT 1 Total",
              value: `${formatCatOutOf100Total(semesterCatTotals.cat1Total, semesterCatTotals.cat1Max)} / 100`,
              subtext: `${formatCatOutOf100Total(semesterCatTotals.cat1Total, semesterCatTotals.cat1Max)}%`,
            },
            {
              label: "CAT 2 Total",
              value: `${formatCatOutOf100Total(semesterCatTotals.cat2Total, semesterCatTotals.cat2Max)} / 100`,
              subtext: `${formatCatOutOf100Total(semesterCatTotals.cat2Total, semesterCatTotals.cat2Max)}%`,
            },
            {
              label: "CAT 3 Total",
              value: `${formatCatOutOf100Total(semesterCatTotals.cat3Total, semesterCatTotals.cat3Max)} / 100`,
              subtext: `${formatCatOutOf100Total(semesterCatTotals.cat3Total, semesterCatTotals.cat3Max)}%`,
            },
          ],
        });
      }
      sections.push({ kind: "heading", title: "Academic Summary" });
      sections.push({
        kind: "kpiGrid",
        items: [
          { label: "GPA", value: selectedSemesterObj?.gpa?.toFixed(2) ?? "—" },
          { label: "CGPA", value: selectedSemesterObj?.cgpa?.toFixed(2) ?? "—" },
          {
            label: "Attendance",
            value:
              selectedSemesterObj && selectedSemesterObj.attendancePct !== null
                ? `${selectedSemesterObj.attendancePct.toFixed(1)}%`
                : "—",
          },
          { label: "Previous GPA", value: prevSemesterObj?.gpa?.toFixed(2) ?? "—" },
        ],
      });
      if (selectedSemesterPillars.length > 0) {
        sections.push({ kind: "heading", title: "SGI Component Scores" });
        sections.push({
          kind: "kpiGrid",
          items: selectedSemesterPillars.map((p) => ({
            label: p.pillar,
            value: p.score.toFixed(2),
          })),
        });
      }
      if (selectedSemesterObj?.sgiScore !== null && selectedSemesterObj?.sgiScore !== undefined) {
        sections.push({
          kind: "sgiBanner",
          score: selectedSemesterObj.sgiScore.toFixed(2),
          gradeLabel: getSgiGradeLabel(selectedSemesterObj.sgiScore),
        });
      }
    } else if (reportType === "overall_sgi") {
      sections.push({ kind: "heading", title: "Overall Summary" });
      sections.push({
        kind: "kpiGrid",
        items: [
          { label: "Average GPA", value: avgGpa },
          { label: "Average CGPA", value: avgCgpa },
          { label: "Average SGI", value: avgSgi },
          { label: "Total Semesters", value: String(trendCount) },
          { label: "Total Credits", value: String(totalCreditsAllSemesters) },
        ],
      });
      if (bestSem || worstSem) {
        sections.push({ kind: "heading", title: "Performance Highlights" });
        sections.push({
          kind: "kpiGrid",
          items: [
            ...(bestSem
              ? [
                  {
                    label: "Best Semester",
                    value: bestSem.semester,
                    subtext: `SGI: ${bestSem.sgi.toFixed(2)} — ${getSgiGradeLabel(bestSem.sgi)}`,
                    tone: "positive" as const,
                  },
                ]
              : []),
            ...(worstSem
              ? [
                  {
                    label: "Needs Improvement",
                    value: worstSem.semester,
                    subtext: `SGI: ${worstSem.sgi.toFixed(2)} — ${getSgiGradeLabel(worstSem.sgi)}`,
                    tone: "warning" as const,
                  },
                ]
              : []),
          ],
        });
      }
      sections.push({ kind: "heading", title: "Semester-wise Performance" });
      sections.push({
        kind: "table",
        head: ["Semester", "GPA", "CGPA", "Attendance", "SGI Score", "Grade"],
        columnAligns: ["center", "center", "center", "center", "center", "center"],
        body: allTrends.map((row) => [
          row.semester,
          row.gpa.toFixed(2),
          row.cgpa.toFixed(2),
          `${row.attendancePct.toFixed(1)}%`,
          row.sgi.toFixed(2),
          getSgiGradeLabel(row.sgi),
        ]),
      });
    } else if (reportType === "subject_performance") {
      sections.push({ kind: "heading", title: "Overall Summary" });
      sections.push({
        kind: "kpiGrid",
        items: [
          { label: "CGPA", value: computedSubjectCgpa },
          { label: "Average SGI", value: avgSgi },
          { label: "Total Semesters", value: String(trendCount) },
          {
            label: "Total Credits",
            value: String(allSubjectCreditPointSummary.totalCredits || totalCreditsAllSemesters),
          },
        ],
      });
      if (bestSem || worstSem || bestSubject || worstSubject) {
        sections.push({ kind: "heading", title: "Performance Highlights" });
        sections.push({
          kind: "kpiGrid",
          items: [
            ...(bestSem
              ? [
                  {
                    label: "Best Semester",
                    value: bestSem.semester,
                    subtext: `SGI: ${bestSem.sgi.toFixed(2)}`,
                    tone: "positive" as const,
                  },
                ]
              : []),
            ...(worstSem
              ? [
                  {
                    label: "Needs Improvement",
                    value: worstSem.semester,
                    subtext: `SGI: ${worstSem.sgi.toFixed(2)}`,
                    tone: "warning" as const,
                  },
                ]
              : []),
            ...(bestSubject
              ? [
                  {
                    label: "Best Subject",
                    value: bestSubject.name,
                    subtext: `Score ${bestSubject.rankingScore}/100 · Sem ${bestSubject.sem}`,
                    tone: "positive" as const,
                  },
                ]
              : []),
            ...(worstSubject
              ? [
                  {
                    label: "Needs Focus",
                    value: worstSubject.name,
                    subtext: `Score ${worstSubject.rankingScore}/100 · Sem ${worstSubject.sem}`,
                    tone: "warning" as const,
                  },
                ]
              : []),
          ],
        });
      }
      sections.push({ kind: "heading", title: "All Subjects Summary" });
      sections.push({
        kind: "table",
        head: ["S.No", "Subject", "Sem", "Avg CAT", "CA Marks", "CA %", "Grade", "Cr", "GP", "Cr × GP"],
        columnAligns: [
          "center",
          "left",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
          "center",
        ],
        body: allSubjectStats.map((item, idx) => [
          String(idx + 1),
          item.name,
          `Sem ${item.sem}`,
          item.avgCat !== null ? String(item.avgCat) : "NC",
          item.caScored !== null && item.caMax !== null
            ? `${item.caScored}/${item.caMax}`
            : String(item.caScored ?? "—"),
          item.caPct !== null ? `${item.caPct}%` : "—",
          item.grade ?? "—",
          String(item.credits),
          item.gradePoint !== null ? String(item.gradePoint) : "—",
          item.creditPoints !== null ? String(item.creditPoints) : "—",
        ]),
        foot: [
          [
            "Total",
            "",
            "",
            "",
            "",
            "",
            allSubjectCreditPointSummary.gpa !== null
              ? `CGPA: ${allSubjectCreditPointSummary.gpa.toFixed(2)}`
              : "—",
            String(allSubjectCreditPointSummary.totalCredits),
            "—",
            allSubjectCreditPointSummary.gradedCredits > 0
              ? String(allSubjectCreditPointSummary.totalCreditPoints)
              : "—",
          ],
        ],
        note: "NC — NO CAT Exams · GP Scale — S:10, A+:9, A:8, B+:7, B:6.5, C+:6, C:5, U/SC:0 · Best/Worst Rule — Credited subjects with CAT & CA marks · 50% GP + 25% Avg CAT + 25% CA",
      });
    } else if (reportType === "gpa_history") {
      sections.push({ kind: "heading", title: "GPA, CGPA & SGI Progression" });
      sections.push({
        kind: "table",
        head: ["Semester", "Credits", "GPA", "CGPA", "SGI Score", "Grade"],
        columnAligns: ["center", "center", "center", "center", "center", "center"],
        body: allTrends.map((r) => [
          r.semester,
          String(r.credits),
          r.gpa.toFixed(2),
          r.cgpa.toFixed(2),
          r.sgi.toFixed(2),
          getSgiGradeLabel(r.sgi),
        ]),
      });
    } else if (reportType === "cat_performance") {
      sections.push({
        kind: "heading",
        title: `CAT Marks Summary — Semester ${selectedSemNo} (${selectedAy})`,
      });
      sections.push({
        kind: "table",
        head: ["Code", "Subject", "CAT 1 (100)", "CAT 2 (100)", "CAT 3 (100)", "Avg CAT %", "CA %"],
        columnAligns: ["left", "left", "center", "center", "center", "center", "center"],
        body: selectedCatRows.map((sub) => [
          sub.code,
          sub.name,
          sub.isInternal ? formatCell(sub.cat1, true) : "—",
          sub.isInternal ? formatCell(sub.cat2, true) : "No Internal",
          sub.isInternal ? formatCell(sub.cat3, true) : "—",
          sub.isInternal ? (sub.avgCat !== null ? `${sub.avgCat}%` : "NC") : "—",
          sub.caPct !== null ? `${sub.caPct}%` : "—",
        ]),
      });
    } else if (reportType === "attendance") {
      sections.push({
        kind: "heading",
        title: `Semester ${selectedSemNo} Attendance Overview (${selectedAy})`,
      });
      sections.push({
        kind: "kpiGrid",
        items: [
          { label: "Semester Scope", value: `Semester ${selectedSemNo}` },
          { label: "Subjects in Semester", value: String(semesterAttendanceRows.length) },
          {
            label: "Overall Semester Attendance",
            value:
              selectedSemesterObj && selectedSemesterObj.attendancePct !== null
                ? `${selectedSemesterObj.attendancePct.toFixed(1)}%`
                : "—",
          },
        ],
      });
      sections.push({
        kind: "heading",
        title: `Semester ${selectedSemNo} — Subject-Wise Attendance Summary`,
      });
      sections.push({
        kind: "table",
        head: ["Code", "Subject", "Cr", "Conducted", "Present + OD", "Absent", "Standing %"],
        columnAligns: ["left", "left", "center", "center", "center", "center", "center"],
        body: semesterAttendanceRows.map((sub) => [
          sub.code,
          sub.subject,
          String(sub.credits),
          sub.conducted !== null ? String(sub.conducted) : "—",
          sub.present !== null && sub.odApproved !== null
            ? `${sub.present + sub.odApproved}${sub.odApproved > 0 ? ` (${sub.odApproved} OD)` : ""}`
            : "—",
          sub.absent !== null ? String(sub.absent) : "—",
          sub.percentage !== null ? `${sub.percentage.toFixed(1)}%` : "—",
        ]),
        note:
          !hasSessionAttendanceLogs && semesterAttendanceRows.length > 0
            ? `Per-session subject attendance logs were not recorded in SGI 2.0 for Semester ${selectedSemNo}; overall semester attendance reflects the verified institutional record.`
            : undefined,
      });
    } else {
      sections.push({ kind: "heading", title: "LEAP Assessment & Participation Report" });
      if (resolvedProfile.leapSummaryText) {
        sections.push({ kind: "notice", text: resolvedProfile.leapSummaryText });
      }
      sections.push({
        kind: "table",
        head: ["Assessment", "Schedule", "Score", "Status"],
        columnAligns: ["left", "left", "center", "center"],
        body:
          resolvedProfile.leapTests.length === 0
            ? [["No LEAP mock test records recorded yet.", "—", "—", "—"]]
            : resolvedProfile.leapTests.map((t) => [
                t.title,
                t.dateLabel,
                t.scoredMarks !== null ? `${t.scoredMarks}/${t.maxMarks}` : `Max ${t.maxMarks}`,
                t.status,
              ]),
      });
    }

    const authoritativeMentorId = issued.mentor_id || verifiedMentorId;
    const authoritativeApproved = issued.approval_status === "APPROVED";
    const authoritativeApprovedAt = issued.approved_at
      ? formatDateTime12h(issued.approved_at, issued.approved_at)
      : verifiedAtLabel;
    const authoritativeSeal = issued.seal_id || verificationSealCode;

    return {
      reportTitle: "Student Growth Index",
      reportSubtitle: reportHeaderSubtitle,
      reportNumber: issued.report_number,
      verificationUrl: issued.verification_url,
      downloadedAtLabel,
      student: {
        name: resolvedProfile.name,
        rollNo: resolvedProfile.rollNo,
        regNo: resolvedProfile.regNo,
        classSection: resolvedProfile.classSection,
        department: resolvedProfile.department,
        academicYear: resolvedProfile.academicYears,
        batchNo: resolvedProfile.batchNo,
        photoUrl: resolvedProfile.photoUrl,
        signatureUrl: resolvedProfile.signatureUrl,
      },
      verification: {
        isVerified: authoritativeApproved,
        mentorId: authoritativeMentorId,
        approvedAtLabel: authoritativeApprovedAt,
        sealId: authoritativeSeal,
        semesterSuffix:
          isCumulativeReport && verificationTargetSem
            ? `Sem ${verificationTargetSem.semesterNumber}`
            : undefined,
        caoStatus: issued.cao_status,
      },
      sections,
      declarationText,
    };
  };

  latestPdfIssuerRef.current = {
    scopeKey: currentScopeKey,
    isVerified: Boolean(isDigitallyVerified),
    semesterNo: issueScopeSemNo,
    academicYear: issueScopeAy,
    buildPayload: buildPdfPayload,
  };

  return (
    <AppShell
      title="Reports & Print"
      subtitle={
        isLiveSupabase
          ? "Official Print Reports Powered by Verified Live Supabase Academic & Attendance Data"
          : "Official Legacy Print Design with Per-Semester Details, TH Logo 2 & Auto Student Signature · Local Preview"
      }
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Reports" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && allowPreview && (
          <div className="print:hidden">
            <ReadOnlyPreviewBanner moduleName="Reports & Print (Local Preview)" />
          </div>
        )}
        <div className="flex items-start gap-2.5 rounded-xl border border-primary/25 bg-primary/8 px-4 py-3 text-xs text-foreground print:hidden">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <span>
            Print layout follows the official SGI specification (<strong>TH Logo 2</strong>, high-contrast academic &amp; attendance tables, anti-page-break sections, student profile signature, and an empty CAO verification signature box).
          </span>
        </div>

        {/* Quick Print Report Selector (SGI 1.0 print_select.php parity) */}
        <Card className="print:hidden">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">Print Report Selector</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5">
                <div>
                  <div className="text-sm font-semibold text-foreground">Overall Report</div>
                  <p className="text-xs text-muted-foreground">All semesters summary.</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={reportType === "overall_sgi" ? "default" : "outline"}
                  onClick={() => openPrintPreview("overall_sgi")}
                >
                  Open
                </Button>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5">
                <div>
                  <div className="text-sm font-semibold text-foreground">All Subject Report</div>
                  <p className="text-xs text-muted-foreground">
                    Best/worst semester, subject averages &amp; CA marks.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={reportType === "subject_performance" ? "default" : "outline"}
                  onClick={() => openPrintPreview("subject_performance")}
                >
                  Open
                </Button>
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Print by Semester (All Semesters — Old, Current &amp; Upcoming)
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
                {scopeSelectableSemesters.map((sem) => {
                  const hasSgi = sem.sgiScore !== null && sem.approvalStatus === "Approved";
                  const isActive =
                    String(sem.semesterNumber) === String(selectedSemNo) &&
                    reportType === "semester_academic";
                  return (
                    <button
                      key={sem.id}
                      type="button"
                      onClick={() => openPrintPreview("semester_academic", sem.semesterNumber)}
                      className={`flex flex-col items-center justify-center rounded-xl border px-2.5 py-2 text-center transition ${
                        isActive
                          ? "border-[#1a1a2e] bg-[#1a1a2e] text-white shadow-sm"
                          : hasSgi
                            ? "border-border bg-card hover:border-primary/50 hover:bg-muted/40"
                            : "border-dashed border-border/80 bg-muted/25 text-muted-foreground hover:border-primary/40 hover:bg-muted/40"
                      }`}
                    >
                      <span className="text-xs font-bold">Semester {sem.semesterNumber}</span>
                      {hasSgi ? (
                        <span className="mt-0.5 font-mono text-[10px] opacity-90">
                          SGI {sem.sgiScore?.toFixed(2)}
                        </span>
                      ) : (
                        <span className="mt-0.5 inline-flex items-center gap-0.5 text-[10px]">
                          <Lock className="h-2.5 w-2.5" />
                          {sem.status === "Upcoming" ? "Upcoming" : "In Progress"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Report Controls */}
        <Card className="print:hidden">
          <CardContent className="p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <Label htmlFor="repCat" className="text-xs">Report Category</Label>
                <select
                  id="repCat"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                >
                  <option value="All">All Categories</option>
                  <option value="SGI & Academics">SGI &amp; Academics</option>
                  <option value="Attendance">Attendance</option>
                  <option value="LEAP">LEAP</option>
                </select>
              </div>
              <div>
                <Label htmlFor="repType" className="text-xs">Report Template</Label>
                <select
                  id="repType"
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value as ReportType)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                >
                  {filteredOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="repSem" className="text-xs">Semester Scope</Label>
                <select
                  id="repSem"
                  value={String(selectedSemNo)}
                  onChange={(e) => setSemesterFilter(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                >
                  {scopeSelectableSemesters.map((s) => (
                    <option key={s.id} value={String(s.semesterNumber)}>
                      Semester {s.semesterNumber} ({s.academicYear})
                      {s.approvalStatus === "Approved" && s.sgiScore !== null
                        ? " — Approved"
                        : ` — ${s.status}`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-[120px] flex-1 rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
                  Scope:{" "}
                  <strong className="text-foreground">
                    {isCumulativeReport
                      ? approvedSgiSemesters.length > 0
                        ? `Cumulative (${approvedSgiSemesters.length} Approved Sem)`
                        : "All Semesters"
                      : `Sem ${selectedSemNo} (${selectedAy})`}
                  </strong>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      window.dispatchEvent(new Event("resize"));
                      requestAnimationFrame(() => window.print());
                    }}
                    className="h-9 gap-1.5 px-4 text-xs"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print
                  </Button>
                  <Link
                    to={
                      activeIssuedReport?.verification_id
                        ? `/verify-report/${activeIssuedReport.verification_id}`
                        : "/verify-report"
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    Verify
                  </Link>
                </div>
              </div>
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground">
              When saving via <strong>Print</strong>, choose <strong>Save as PDF</strong> (rather than Microsoft Print to PDF / image-only drivers) so QR &amp; document verification can read the text layer.
            </p>
          </CardContent>
        </Card>

        {/* ====================================================================
            EXACT LEGACY PRINT VERSION SHEET (white A4 canvas, #1a1a2e + #e94560)
            ==================================================================== */}
        <div
          ref={sheetRef}
          className="sgi-print-sheet mx-auto w-full min-w-0 max-w-[900px] overflow-x-hidden border border-[#ddd] bg-white p-3 text-[12px] text-[#333] shadow-sm sm:p-[30px] sm:text-[13px] print:overflow-visible print:border-0 print:p-0 print:text-[12px] print:shadow-none"
        >
          {/* REPORT HEADER (matches print_report / print_dashboard / print_subjects) */}
          <div className="sgi-print-avoid-break mb-5 flex flex-wrap items-start justify-between gap-4 border-b-[3px] border-[#1a1a2e] pb-4 sm:flex-nowrap print:mb-3.5 print:flex-nowrap print:pb-3">
            <div className="flex min-w-0 items-start gap-3 sm:gap-5 print:gap-4">
              <div className="flex h-[132px] w-[98px] shrink-0 items-center justify-center overflow-hidden rounded-[6px] border-2 border-[#1a1a2e] bg-[#f8f9fa] sm:h-[165px] sm:w-[124px] print:h-[150px] print:w-[112px]">
                {resolvedProfile.photoUrl ? (
                  <img
                    src={resolvedProfile.photoUrl}
                    alt="Student Photo"
                    className="h-full w-full object-cover object-top"
                  />
                ) : (
                  <div className="text-center text-xs font-semibold text-[#777]">
                    <div>PHOTO</div>
                    <div className="mt-0.5 font-mono text-[10px]">{resolvedProfile.rollNo}</div>
                  </div>
                )}
              </div>

              <div className="min-w-0 text-left break-words">
                <div className="text-[18px] font-bold leading-snug text-[#1a1a2e] sm:text-[22px] print:text-[20px]">
                  {resolvedProfile.name}
                </div>
                <div className="my-0.5 text-[15px] font-semibold text-[#e94560] sm:my-1 sm:text-[17px] print:text-[16px]">
                  {resolvedProfile.rollNo}
                </div>
                <p className="my-0.5 text-[12px] text-[#555] sm:text-[13px]">{resolvedProfile.classSection}</p>
                <p className="my-0.5 text-[12px] text-[#555] sm:text-[13px]">{resolvedProfile.regNo}</p>
                <p className="my-0.5 text-[12px] text-[#555] sm:text-[13px]">{resolvedProfile.department}</p>
                <p className="my-0.5 text-[12px] text-[#555] sm:text-[13px]">{resolvedProfile.academicYears}</p>
                {activeIssuedReport?.report_number && (
                  <p className="my-0.5 font-mono text-[10.5px] text-[#444] sm:text-[11.5px]">
                    {activeIssuedReport.report_number}
                  </p>
                )}
              </div>
            </div>

            <div className="ml-auto w-full text-right sm:w-auto sm:shrink-0 print:w-auto print:shrink-0">
              <img
                src="/assets/branding/th-logo-2.png"
                alt="TH Logo 2"
                className="ml-auto mb-2 block h-[46px] w-auto object-contain sm:h-[55px] print:h-[52px]"
              />
              <h1 className="text-[18px] font-bold text-[#1a1a2e] sm:text-[22px] print:text-[20px]">Student Growth Index</h1>
              <h2 className="mt-1 text-[13.5px] font-semibold text-[#e94560] sm:text-[15px] print:text-[14px]">
                {reportHeaderSubtitle}
              </h2>
              <p className="mt-1.5 text-[11.5px] text-[#555] sm:text-[12px]">
                Batch: <strong className="text-[#1a1a2e]">{resolvedProfile.batchNo}</strong>
              </p>
              <p className="mt-0.5 text-[11.5px] text-[#555] sm:text-[12px]">
                Mentor ID: <strong className="text-[#1a1a2e]">{resolvedProfile.mentorId}</strong>
              </p>
            </div>
          </div>

          {/* ------------------------------------------------------------------
              1. SEMESTER-WISE REPORT (Exact print_report.php parity)
              ------------------------------------------------------------------ */}
          {reportType === "semester_academic" && (
            <div>
              <SectionHeading>Subject Marks — Semester {selectedSemNo}</SectionHeading>
              <div className="w-full overflow-x-auto rounded-[8px] border border-[#cbd5e1] print:overflow-visible print:rounded-none">
                <table className="sgi-sem-marks-table w-full border-collapse text-[11.5px] tabular-nums print:text-[10.25px]">
                  <thead className="table-header-group">
                    <tr>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-2.5 py-2.5 text-left font-semibold text-white">
                        Subject
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-2 py-2.5 text-left font-semibold text-white">
                        Code
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        Cr
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        CAT 1
                        <span className="block text-[9px] font-normal text-white/75">(100)</span>
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        CAT 2
                        <span className="block text-[9px] font-normal text-white/75">(100)</span>
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        CAT 3
                        <span className="block text-[9px] font-normal text-white/75">(100)</span>
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        Total
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        %
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        CA
                        <span className="block text-[9px] font-normal text-white/75">Marks</span>
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        CA %
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        Grade
                      </th>
                      <th className="border-r border-white/15 bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        GP
                      </th>
                      <th className="bg-[#1a1a2e] px-1.5 py-2.5 text-center font-semibold text-white">
                        Cr × GP
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {semesterSubjects.map((sub, i) => {
                      const c1 = extractCatCellValue(sub.cat1);
                      const c2 = extractCatCellValue(sub.cat2);
                      const c3 = extractCatCellValue(sub.cat3);
                      const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
                        cat1Max: c1.maxScore,
                        cat2Max: c2.maxScore,
                        cat3Max: c3.maxScore,
                      });
                      const caScored =
                        sub.finalCa.state === "published" ? sub.finalCa.score : null;
                      const caMax =
                        sub.finalCa.state === "published" ? sub.finalCa.maxScore : null;
                      const caPercent =
                        caScored !== null &&
                        caMax &&
                        caMax > 0 &&
                        caScored >= 0 &&
                        caScored <= caMax
                          ? calculateCaPercent(caScored, caMax)
                          : null;
                      const gp = getSubjectGradePoint(sub.grade);
                      const crGp =
                        gp !== null
                          ? Math.round(sub.credits * gp * 100) / 100
                          : null;
                      return (
                        <tr key={sub.id} className={i % 2 === 1 ? "bg-[#f8fafc]" : "bg-white"}>
                          <td className="border-b border-r border-[#e2e8f0] px-2.5 py-2.5 font-medium text-[#1a1a2e]">
                            {sub.shortName || sub.name}
                          </td>
                          <td className="border-b border-r border-[#e2e8f0] px-2 py-2.5 font-mono whitespace-nowrap text-[#475569]">
                            {sub.code}
                          </td>
                          <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center font-medium">
                            {sub.credits}
                          </td>
                          {sub.isInternal ? (
                            <>
                              <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center">
                                {formatCell(sub.cat1, true)}
                              </td>
                              <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center">
                                {formatCell(sub.cat2, true)}
                              </td>
                              <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center">
                                {formatCell(sub.cat3, true)}
                              </td>
                              <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center font-semibold text-[#1a1a2e]">
                                {catSummary.conducted > 0 ? catSummary.total : "—"}
                              </td>
                              <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center whitespace-nowrap">
                                {catSummary.percentage !== null ? `${catSummary.percentage}%` : "—"}
                              </td>
                            </>
                          ) : (
                            <td
                              colSpan={5}
                              className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center text-[#94a3b8]"
                            >
                              No Internal
                            </td>
                          )}
                          <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center whitespace-nowrap">
                            {caScored !== null && caMax !== null ? `${caScored}/${caMax}` : caScored ?? "—"}
                          </td>
                          <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center font-semibold whitespace-nowrap text-[#1a1a2e]">
                            {caPercent !== null ? `${caPercent}%` : "—"}
                          </td>
                          <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center font-bold text-[#1a1a2e] whitespace-nowrap">
                            {sub.grade ?? "—"}
                          </td>
                          <td className="border-b border-r border-[#e2e8f0] px-1.5 py-2.5 text-center font-medium whitespace-nowrap">
                            {gp !== null ? gp : "—"}
                          </td>
                          <td className="border-b border-[#e2e8f0] px-1.5 py-2.5 text-center font-semibold text-[#1a1a2e] whitespace-nowrap">
                            {crGp !== null ? crGp : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-[#f1f5f9] font-bold text-[#1a1a2e]">
                      <td colSpan={2} className="border-t-2 border-r border-[#1a1a2e] border-r-[#cbd5e1] px-2.5 py-2.5 text-left">
                        Total
                      </td>
                      <td className="border-t-2 border-r border-[#1a1a2e] border-r-[#cbd5e1] px-1.5 py-2.5 text-center">
                        {semesterCreditPointSummary.totalCredits}
                      </td>
                      <td colSpan={8} className="border-t-2 border-r border-[#1a1a2e] border-r-[#cbd5e1] px-2 py-2.5 text-right text-[10.5px] font-semibold text-[#475569]">
                        {semesterCreditPointSummary.gpa !== null
                          ? `SGPA (${semesterCreditPointSummary.totalCreditPoints} / ${semesterCreditPointSummary.gradedCredits}) = ${semesterCreditPointSummary.gpa.toFixed(2)}`
                          : "—"}
                      </td>
                      <td className="border-t-2 border-r border-[#1a1a2e] border-r-[#cbd5e1] px-1.5 py-2.5 text-center">—</td>
                      <td className="border-t-2 border-[#1a1a2e] px-1.5 py-2.5 text-center">
                        {semesterCreditPointSummary.gradedCredits > 0
                          ? semesterCreditPointSummary.totalCreditPoints
                          : "—"}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* CAT Summary Cards (3 equal 2px #1a1a2e bordered boxes) */}
              {semesterCatTotals.cat1Max > 0 && (
                <div className="sgi-print-avoid-break my-5 grid grid-cols-1 gap-3 sm:grid-cols-3 print:my-2.5 print:grid-cols-3">
                  {[
                    {
                      label: "CAT 1 Total",
                      t: semesterCatTotals.cat1Total,
                      m: semesterCatTotals.cat1Max,
                    },
                    {
                      label: "CAT 2 Total",
                      t: semesterCatTotals.cat2Total,
                      m: semesterCatTotals.cat2Max,
                    },
                    {
                      label: "CAT 3 Total",
                      t: semesterCatTotals.cat3Total,
                      m: semesterCatTotals.cat3Max,
                    },
                  ].map((c) => {
                    const pct = formatCatOutOf100Total(c.t, c.m);
                    return (
                      <div
                        key={c.label}
                        className="rounded-[10px] border-2 border-[#1a1a2e] p-3.5 text-center print:p-2.5"
                      >
                        <span className="mb-1.5 block text-[11px] uppercase tracking-[0.5px] text-[#888] print:mb-1">
                          {c.label}
                        </span>
                        <span className="mb-1 block text-[18px] font-bold text-[#1a1a2e] print:mb-0.5 print:text-[17px]">
                          {formatCatOutOf100Total(c.t, c.m)} / 100
                        </span>
                        <span className="block text-[14px] font-semibold text-[#e94560] print:text-[13px]">
                          {pct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* CAT Performance Line Chart */}
              {semesterCatChartData.length > 0 && (
                <div
                  className={`sgi-print-avoid-break mt-6 w-full min-w-0 overflow-hidden print:overflow-visible ${
                    semesterSubjects.length >= 10 ? "print:mt-2.5" : "print:mt-6"
                  }`}
                >
                  <SectionHeading>CAT Performance Chart</SectionHeading>
                  <ReportChartLegend
                    items={[
                      { label: "CAT 1", color: "#e94560" },
                      { label: "CAT 2", color: "#1a1a2e" },
                      { label: "CAT 3", color: "#f5a623" },
                    ]}
                  />
                  <PrintableReportChart
                    height={275}
                    printHeight={semesterSubjects.length >= 10 ? 270 : 285}
                    renderLineChart={(dimensions) => (
                      <LineChart
                        width={dimensions?.width}
                        height={dimensions?.height}
                        data={semesterCatChartData}
                        margin={{
                          top: 10,
                          right: 18,
                          left: dimensions ? 26 : 14,
                          bottom: 8,
                        }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis
                          dataKey="subject"
                          interval={0}
                          angle={-20}
                          textAnchor="end"
                          height={64}
                          padding={{
                            left: dimensions ? 38 : 26,
                            right: dimensions ? 16 : 12,
                          }}
                          tick={{ fontSize: 8.5, fill: "#333" }}
                        />
                        <YAxis width={36} domain={[0, 100]} tick={{ fontSize: 10, fill: "#333" }} />
                        <Tooltip />
                        <Line
                          type="monotone"
                          dataKey="cat1"
                          name="CAT 1"
                          stroke="#e94560"
                          strokeWidth={2.2}
                          dot={{ r: 4.5 }}
                          isAnimationActive={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="cat2"
                          name="CAT 2"
                          stroke="#1a1a2e"
                          strokeWidth={2.2}
                          dot={{ r: 4.5 }}
                          isAnimationActive={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="cat3"
                          name="CAT 3"
                          stroke="#f5a623"
                          strokeWidth={2.2}
                          dot={{ r: 4.5 }}
                          isAnimationActive={false}
                        />
                      </LineChart>
                    )}
                  />
                </div>
              )}

              {/* Academic Summary */}
              <div
                className={`sgi-print-avoid-break ${
                  semesterCatChartData.length > 0 ? "print:break-before-page" : ""
                }`}
              >
                <SectionHeading>Academic Summary</SectionHeading>
                <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[11px] uppercase text-[#888]">GPA</label>
                    <span className="text-[22px] font-bold text-[#1a1a2e]">
                      {selectedSemesterObj?.gpa?.toFixed(2) ?? "—"}
                    </span>
                  </div>
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[11px] uppercase text-[#888]">CGPA</label>
                    <span className="text-[22px] font-bold text-[#1a1a2e]">
                      {selectedSemesterObj?.cgpa?.toFixed(2) ?? "—"}
                    </span>
                  </div>
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[11px] uppercase text-[#888]">Attendance</label>
                    <span className="text-[22px] font-bold text-[#1a1a2e]">
                      {selectedSemesterObj && selectedSemesterObj.attendancePct !== null
                        ? `${selectedSemesterObj.attendancePct.toFixed(1)}%`
                        : "—"}
                    </span>
                  </div>
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[11px] uppercase text-[#888]">Previous GPA</label>
                    <span className="text-[22px] font-bold text-[#1a1a2e]">
                      {prevSemesterObj?.gpa?.toFixed(2) ?? "—"}
                    </span>
                  </div>
                </div>
              </div>

              {/* SGI Component Scores & Dark Navy Banner */}
              {selectedSemesterObj?.sgiScore !== null && selectedSemesterObj?.sgiScore !== undefined && (
                <div className="sgi-print-avoid-break">
                  {selectedSemesterPillars.length > 0 && (
                    <>
                      <SectionHeading>SGI Component Scores</SectionHeading>
                      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5 print:grid-cols-5">
                        {selectedSemesterPillars.map((pillar) => (
                          <div
                            key={pillar.pillar}
                            className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center"
                          >
                            <label className="mb-1 block text-[11px] uppercase text-[#888]">
                              {pillar.pillar}
                            </label>
                            <span className="text-[22px] font-bold text-[#1a1a2e]">
                              {pillar.score.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  <div className="sgi-print-avoid-break my-4 flex flex-wrap items-center justify-between gap-4 rounded-[10px] bg-[#1a1a2e] px-7 py-5 text-white">
                    <div>
                      <div className="text-[11px] uppercase tracking-[1px] text-white/70">
                        Student Growth Index
                      </div>
                      <div className="text-[46px] font-bold leading-tight text-white">
                        {selectedSemesterObj.sgiScore.toFixed(2)}
                      </div>
                      <div className="mt-0.5 text-[12px] text-white/60">out of 10</div>
                    </div>
                    <div className="rounded-[8px] bg-white/15 px-5 py-2.5 text-[18px] font-bold text-white">
                      {getSgiGradeLabel(selectedSemesterObj.sgiScore)}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ------------------------------------------------------------------
              2. OVERALL REPORT (Exact print_dashboard.php parity)
              ------------------------------------------------------------------ */}
          {reportType === "overall_sgi" && (
            <div>
              <div className="sgi-print-avoid-break">
                <SectionHeading>Overall Summary</SectionHeading>
                <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5 print:grid-cols-5">
                  {[
                    { label: "Average GPA", val: avgGpa },
                    { label: "Average CGPA", val: avgCgpa },
                    { label: "Average SGI", val: avgSgi },
                    { label: "Total Semesters", val: String(trendCount) },
                    { label: "Total Credits", val: String(totalCreditsAllSemesters) },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-[10px] border-2 border-[#1a1a2e] px-2.5 py-3.5 text-center"
                    >
                      <label className="mb-1.5 block text-[10px] uppercase tracking-[0.5px] text-[#888]">
                        {item.label}
                      </label>
                      <span className="text-[24px] font-bold text-[#1a1a2e]">{item.val}</span>
                    </div>
                  ))}
                </div>
              </div>

              {(bestSem || worstSem) && (
                <div className="sgi-print-avoid-break">
                  <SectionHeading>Performance Highlights</SectionHeading>
                  <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 print:grid-cols-2">
                    {bestSem && (
                      <div className="rounded-[10px] border-2 border-[#27ae60] bg-[#eafaf1] p-3.5 text-center">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-[0.5px] text-[#27ae60]">
                          Best Semester
                        </label>
                        <span className="text-[22px] font-bold text-[#1a1a2e]">
                          {bestSem.semester}
                        </span>
                        <div className="mt-1 text-[12px] text-[#666]">
                          SGI: {bestSem.sgi.toFixed(2)} — {getSgiGradeLabel(bestSem.sgi)}
                        </div>
                      </div>
                    )}
                    {worstSem && (
                      <div className="rounded-[10px] border-2 border-[#f5a623] bg-[#fef9f0] p-3.5 text-center">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-[0.5px] text-[#f5a623]">
                          Needs Improvement
                        </label>
                        <span className="text-[22px] font-bold text-[#1a1a2e]">
                          {worstSem.semester}
                        </span>
                        <div className="mt-1 text-[12px] text-[#666]">
                          SGI: {worstSem.sgi.toFixed(2)} — {getSgiGradeLabel(worstSem.sgi)}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <SectionHeading>Semester-wise Performance</SectionHeading>
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] sm:text-[12px]">
                <thead>
                  <tr>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Semester</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">GPA</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CGPA</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Attendance</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">SGI Score</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {allTrends.map((row, idx) => (
                    <tr key={row.semester} className={idx % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}>
                      <td className="border-b border-[#eee] px-3 py-2 text-center font-medium">
                        {row.semester}
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">
                        {row.gpa.toFixed(2)}
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">
                        {row.cgpa.toFixed(2)}
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">
                        {row.attendancePct.toFixed(1)}%
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center font-bold text-[#1a1a2e]">
                        {row.sgi.toFixed(2)}
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">
                        {getSgiGradeLabel(row.sgi)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                </table>
              </div>

              <div className="sgi-print-avoid-break w-full min-w-0 overflow-hidden print:overflow-visible">
                <SectionHeading>Performance Chart</SectionHeading>
                <ReportChartLegend
                  items={[
                    { label: "GPA", color: "#2563eb" },
                    { label: "CGPA", color: "#27ae60" },
                    { label: "SGI", color: "#e94560" },
                  ]}
                />
                <PrintableReportChart
                  height={265}
                  printHeight={275}
                  renderLineChart={(dimensions) => (
                    <LineChart
                      width={dimensions?.width}
                      height={dimensions?.height}
                      data={allTrends}
                      margin={{ top: 10, right: 18, left: 6, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                      <XAxis
                        dataKey="semester"
                        padding={{ left: 16, right: 16 }}
                        tick={{ fontSize: 10.5, fill: "#333" }}
                      />
                      <YAxis width={36} domain={[0, 10]} tick={{ fontSize: 10.5, fill: "#333" }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="gpa" name="GPA" stroke="#2563eb" strokeWidth={2.2} dot={{ r: 4 }} isAnimationActive={false} />
                      <Line type="monotone" dataKey="cgpa" name="CGPA" stroke="#27ae60" strokeWidth={2.2} dot={{ r: 4 }} isAnimationActive={false} />
                      <Line type="monotone" dataKey="sgi" name="SGI" stroke="#e94560" strokeWidth={2.6} dot={{ r: 4.5 }} isAnimationActive={false} />
                    </LineChart>
                  )}
                />
              </div>
            </div>
          )}

          {/* ------------------------------------------------------------------
              3. ALL SUBJECT PERFORMANCE REPORT (Exact print_subjects.php parity)
              ------------------------------------------------------------------ */}
          {reportType === "subject_performance" && (
            <div>
              <div className="sgi-print-avoid-break">
                <SectionHeading>Overall Summary</SectionHeading>
                <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
                  {[
                    { label: "CGPA", val: computedSubjectCgpa },
                    { label: "Average SGI", val: avgSgi },
                    { label: "Total Semesters", val: String(trendCount) },
                    { label: "Total Credits", val: String(allSubjectCreditPointSummary.totalCredits || totalCreditsAllSemesters) },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-[10px] border-2 border-[#1a1a2e] px-2.5 py-3.5 text-center"
                    >
                      <label className="mb-1.5 block text-[10px] uppercase tracking-[0.5px] text-[#888]">
                        {item.label}
                      </label>
                      <span className="text-[24px] font-bold text-[#1a1a2e]">{item.val}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="sgi-print-avoid-break">
                <SectionHeading>Performance Highlights</SectionHeading>
                <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 print:grid-cols-2">
                  {bestSem && (
                    <div className="rounded-[10px] border-2 border-[#27ae60] bg-[#eafaf1] px-4 py-3.5">
                      <label className="mb-1 block text-[11px] font-bold uppercase text-[#27ae60]">
                        Best Semester
                      </label>
                      <span className="text-[15px] font-bold text-[#1a1a2e]">
                        {bestSem.semester}
                      </span>
                      <small className="mt-0.5 block text-[12px] text-[#666]">
                        SGI: {bestSem.sgi.toFixed(2)} — {getSgiGradeLabel(bestSem.sgi)}
                      </small>
                    </div>
                  )}
                  {worstSem && (
                    <div className="rounded-[10px] border-2 border-[#f5a623] bg-[#fef9f0] px-4 py-3.5">
                      <label className="mb-1 block text-[11px] font-bold uppercase text-[#f5a623]">
                        Needs Improvement
                      </label>
                      <span className="text-[15px] font-bold text-[#1a1a2e]">
                        {worstSem.semester}
                      </span>
                      <small className="mt-0.5 block text-[12px] text-[#666]">
                        SGI: {worstSem.sgi.toFixed(2)} — {getSgiGradeLabel(worstSem.sgi)}
                      </small>
                    </div>
                  )}
                  {bestSubject && (
                    <div className="rounded-[10px] border-2 border-[#27ae60] bg-[#eafaf1] px-4 py-3.5">
                      <label className="mb-1 block text-[11px] font-bold uppercase text-[#27ae60]">
                        Best Subject
                      </label>
                      <span className="text-[15px] font-bold text-[#1a1a2e]">
                        {bestSubject.name}
                      </span>
                      <small className="mt-0.5 block text-[12px] text-[#666]">
                        {`Score: ${bestSubject.rankingScore}/100 (GP ${bestSubject.gradePoint} · CAT ${bestSubject.avgCat}% · CA ${bestSubject.caPct}%) · Sem ${bestSubject.sem}`}
                      </small>
                    </div>
                  )}
                  {worstSubject && (
                    <div className="rounded-[10px] border-2 border-[#f5a623] bg-[#fef9f0] px-4 py-3.5">
                      <label className="mb-1 block text-[11px] font-bold uppercase text-[#f5a623]">
                        Needs Focus
                      </label>
                      <span className="text-[15px] font-bold text-[#1a1a2e]">
                        {worstSubject.name}
                      </span>
                      <small className="mt-0.5 block text-[12px] text-[#666]">
                        {`Score: ${worstSubject.rankingScore}/100 (GP ${worstSubject.gradePoint} · CAT ${worstSubject.avgCat}% · CA ${worstSubject.caPct}%) · Sem ${worstSubject.sem}`}
                      </small>
                    </div>
                  )}
                </div>
              </div>

              <SectionHeading>All Subjects Summary</SectionHeading>
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] tabular-nums print:text-[10px]">
                  <thead className="table-header-group">
                    <tr>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">S.No</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-left text-white">Subject</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">Sem</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">Avg CAT (100)</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">CA Marks</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">CA %</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">Grade</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">Cr</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">GP</th>
                      <th className="bg-[#1a1a2e] px-2 py-2 text-center text-white">Cr × GP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allSubjectStats.map((item, idx) => (
                      <tr
                        key={`${item.sem}-${item.code}`}
                        className={idx % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}
                      >
                        <td className="border-b border-[#eee] px-2 py-2 text-center">{idx + 1}</td>
                        <td className="border-b border-[#eee] px-2 py-2 text-left font-medium text-[#1a1a2e]">
                          {item.name}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center whitespace-nowrap">
                          Sem {item.sem}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center font-medium">
                          {item.avgCat !== null ? item.avgCat : "NC"}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center whitespace-nowrap">
                          {item.caScored !== null && item.caMax !== null
                            ? `${item.caScored}/${item.caMax}`
                            : (item.caScored ?? "—")}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center font-semibold whitespace-nowrap">
                          {item.caPct !== null ? `${item.caPct}%` : "—"}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center font-semibold text-[#1a1a2e] whitespace-nowrap">
                          {item.grade ?? "—"}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center">
                          {item.credits}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center font-medium">
                          {item.gradePoint !== null ? item.gradePoint : "—"}
                        </td>
                        <td className="border-b border-[#eee] px-2 py-2 text-center font-semibold text-[#1a1a2e]">
                          {item.creditPoints !== null ? item.creditPoints : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-[#f3f4f6] font-bold text-[#1a1a2e]">
                      <td colSpan={6} className="border-t-2 border-[#1a1a2e] px-2 py-2 text-right">
                        Total (Credits &amp; Grade Points)
                      </td>
                      <td className="border-t-2 border-[#1a1a2e] px-2 py-2 text-center whitespace-nowrap">
                        {allSubjectCreditPointSummary.gpa !== null
                          ? `CGPA: ${allSubjectCreditPointSummary.gpa.toFixed(2)}`
                          : "—"}
                      </td>
                      <td className="border-t-2 border-[#1a1a2e] px-2 py-2 text-center">
                        {allSubjectCreditPointSummary.totalCredits}
                      </td>
                      <td className="border-t-2 border-[#1a1a2e] px-2 py-2 text-center">—</td>
                      <td className="border-t-2 border-[#1a1a2e] px-2 py-2 text-center">
                        {allSubjectCreditPointSummary.gradedCredits > 0
                          ? allSubjectCreditPointSummary.totalCreditPoints
                          : "—"}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="sgi-print-avoid-break mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#e5e7eb] bg-[#f8f9fa] px-3 py-2 text-[11px] text-[#555]">
                <span>
                  <strong className="text-[#1a1a2e]">NC</strong> — NO CAT Exams (Non-Internal / no CAT exams conducted)
                </span>
                <span>
                  <strong className="text-[#1a1a2e]">GP Scale</strong> — S:10, A+:9, A:8, B+:7, B:6.5, C+:6, C:5, U/SC:0 ·{" "}
                  <strong className="text-[#1a1a2e]">CGPA</strong> = Σ(Cr × GP) / Total Credits
                </span>
                <span>
                  <strong className="text-[#1a1a2e]">Best / Worst Rule</strong> — Credited subjects with CAT &amp; CA marks · 50% GP + 25% Avg CAT + 25% CA
                </span>
              </div>
            </div>
          )}

          {/* ------------------------------------------------------------------
              4. REMAINING REPORT TEMPLATES IN EXACT LEGACY PRINT DESIGN
              ------------------------------------------------------------------ */}
          {reportType === "gpa_history" && (
            <div>
              <SectionHeading>GPA, CGPA &amp; SGI Progression</SectionHeading>
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] sm:text-[12px]">
                <thead>
                  <tr>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Semester</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Credits</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">GPA</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CGPA</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">SGI Score</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {allTrends.map((r, i) => {
                    const matchedSem = allSemesters.find(
                      (s) => s.semesterNumber === Number(r.semester.replace(/\D+/g, ""))
                    );
                    const rowCredits =
                      r.credits > 0 ? r.credits : (matchedSem?.earnedCredits ?? r.credits);
                    return (
                    <tr key={r.semester} className={i % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{r.semester}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{rowCredits}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{r.gpa.toFixed(2)}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{r.cgpa.toFixed(2)}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center font-bold">{r.sgi.toFixed(2)}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{getSgiGradeLabel(r.sgi)}</td>
                    </tr>
                    );
                  })}
                </tbody>
                </table>
              </div>
            </div>
          )}

          {reportType === "cat_performance" && (
            <div>
              <SectionHeading>
                CAT Marks Summary — Semester {selectedSemNo} ({selectedAy})
              </SectionHeading>
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] sm:text-[12px]">
                <thead>
                  <tr>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Code</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Subject</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CAT 1 (100)</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CAT 2 (100)</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CAT 3 (100)</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Avg CAT %</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">CA %</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedCatRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="border-b border-[#eee] px-3 py-4 text-center text-[#666]">
                        No subjects registered for Semester {selectedSemNo}.
                      </td>
                    </tr>
                  ) : (
                    selectedCatRows.map((sub, i) => (
                      <tr key={sub.code} className={i % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}>
                        <td className="border-b border-[#eee] px-3 py-2 font-mono">{sub.code}</td>
                        <td className="border-b border-[#eee] px-3 py-2 font-medium">{sub.name}</td>
                        {sub.isInternal ? (
                          <>
                            <td className="border-b border-[#eee] px-3 py-2 text-center">{formatCell(sub.cat1, true)}</td>
                            <td className="border-b border-[#eee] px-3 py-2 text-center">{formatCell(sub.cat2, true)}</td>
                            <td className="border-b border-[#eee] px-3 py-2 text-center">{formatCell(sub.cat3, true)}</td>
                            <td className="border-b border-[#eee] px-3 py-2 text-center font-semibold">
                              {sub.avgCat !== null ? `${sub.avgCat}%` : "NC"}
                            </td>
                          </>
                        ) : (
                          <td colSpan={4} className="border-b border-[#eee] px-3 py-2 text-center text-[#999]">
                            No Internal
                          </td>
                        )}
                        <td className="border-b border-[#eee] px-3 py-2 text-center font-semibold">
                          {sub.caPct !== null ? `${sub.caPct}%` : "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                </table>
              </div>
            </div>
          )}

          {reportType === "attendance" && (
            <div>
              <div className="sgi-print-avoid-break mb-4">
                <SectionHeading>
                  Semester {selectedSemNo} Attendance Overview ({selectedAy})
                </SectionHeading>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 print:grid-cols-3">
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[10px] uppercase text-[#888]">Semester Scope</label>
                    <span className="text-[18px] font-bold text-[#1a1a2e]">
                      Semester {selectedSemNo}
                    </span>
                  </div>
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[10px] uppercase text-[#888]">Subjects in Semester</label>
                    <span className="text-[18px] font-bold text-[#1a1a2e]">
                      {semesterAttendanceRows.length}
                    </span>
                  </div>
                  <div className="rounded-[8px] border-2 border-[#1a1a2e] p-3 text-center">
                    <label className="mb-1 block text-[10px] uppercase text-[#888]">Overall Semester Attendance</label>
                    <span className="text-[18px] font-bold text-[#1a1a2e]">
                      {selectedSemesterObj && selectedSemesterObj.attendancePct !== null
                        ? `${selectedSemesterObj.attendancePct.toFixed(1)}%`
                        : "—"}
                    </span>
                  </div>
                </div>
              </div>

              <SectionHeading>
                Semester {selectedSemNo} — Subject-Wise Attendance Summary
              </SectionHeading>
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] sm:text-[12px]">
                <thead className="table-header-group">
                  <tr>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Code</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Subject</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Cr</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Conducted</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Present + OD</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Absent</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Standing %</th>
                  </tr>
                </thead>
                <tbody>
                  {semesterAttendanceRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="border-b border-[#eee] px-3 py-4 text-center text-[#666]">
                        No subjects registered for Semester {selectedSemNo}.
                      </td>
                    </tr>
                  ) : (
                    semesterAttendanceRows.map((sub, i) => (
                      <tr key={sub.id} className={i % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}>
                        <td className="border-b border-[#eee] px-3 py-2 font-mono">{sub.code}</td>
                        <td className="border-b border-[#eee] px-3 py-2">{sub.subject}</td>
                        <td className="border-b border-[#eee] px-3 py-2 text-center">{sub.credits}</td>
                        <td className="border-b border-[#eee] px-3 py-2 text-center">
                          {sub.conducted !== null ? sub.conducted : "—"}
                        </td>
                        <td className="border-b border-[#eee] px-3 py-2 text-center">
                          {sub.present !== null && sub.odApproved !== null
                            ? `${sub.present + sub.odApproved}${sub.odApproved > 0 ? ` (${sub.odApproved} OD)` : ""}`
                            : "—"}
                        </td>
                        <td className="border-b border-[#eee] px-3 py-2 text-center">
                          {sub.absent !== null ? sub.absent : "—"}
                        </td>
                        <td className="border-b border-[#eee] px-3 py-2 text-center font-bold">
                          {sub.percentage !== null ? `${sub.percentage.toFixed(1)}%` : "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                </table>
              </div>
              {!hasSessionAttendanceLogs && semesterAttendanceRows.length > 0 && (
                <p className="mt-2.5 rounded border border-[#e5e7eb] bg-[#f8f9fa] px-3 py-2 text-[11px] text-[#555]">
                  Per-session subject attendance logs were not recorded in SGI 2.0 for Semester {selectedSemNo}; overall semester attendance (
                  {selectedSemesterObj && selectedSemesterObj.attendancePct !== null
                    ? `${selectedSemesterObj.attendancePct.toFixed(1)}%`
                    : "—"}
                  ) reflects the verified institutional record.
                </p>
              )}
            </div>
          )}

          {reportType === "leap_participation" && (
            <div>
              <SectionHeading>LEAP Assessment &amp; Participation Report</SectionHeading>
              {resolvedProfile.leapSummaryText && (
                <p className="mb-3 rounded border border-[#ddd] bg-[#f8f9fa] px-3 py-2 text-[12px] text-[#333]">
                  {resolvedProfile.leapSummaryText}
                </p>
              )}
              <div className="w-full overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[11px] sm:text-[12px]">
                <thead>
                  <tr>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Assessment</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-left text-white">Schedule</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Score</th>
                    <th className="bg-[#1a1a2e] px-3 py-2 text-center text-white">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {resolvedProfile.leapTests.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="border-b border-[#eee] px-3 py-4 text-center text-[#666]">
                        No LEAP mock test records recorded yet.
                      </td>
                    </tr>
                  ) : (
                  resolvedProfile.leapTests.map((t, i) => (
                    <tr key={t.id} className={i % 2 === 1 ? "bg-[#f9f9f9]" : "bg-white"}>
                      <td className="border-b border-[#eee] px-3 py-2 font-medium">{t.title}</td>
                      <td className="border-b border-[#eee] px-3 py-2">{t.dateLabel}</td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center font-mono">
                        {t.scoredMarks !== null ? `${t.scoredMarks}/${t.maxMarks}` : `Max ${t.maxMarks}`}
                      </td>
                      <td className="border-b border-[#eee] px-3 py-2 text-center">{t.status}</td>
                    </tr>
                  )))}
                </tbody>
                </table>
              </div>
            </div>
          )}

          {/* OFFICIAL DECLARATION + REMARKS + STUDENT SIGNATURE + MENTOR DIGITAL VERIFICATION + CAO SIGNATURE */}
          <div className="sgi-print-avoid-break mt-7 rounded-[8px] border border-[#ddd] px-5 py-4">
            <p className="text-[12px] leading-[1.8] text-[#444]">{declarationText}</p>

            {/* Remarks Box */}
            <div className="mt-4">
              <div className="mb-1 text-[11px] font-medium text-[#666]">Remarks</div>
              <div
                aria-label="Remarks"
                className="min-h-[54px] rounded-[6px] border border-[#ddd] bg-[#fafafa] px-3 py-2 text-left text-[11px] text-[#555]"
              >
                {(() => {
                  if (reportType !== "semester_academic") return null;
                  const r = selectedSemesterObj?.mentorRemarks?.trim() ?? "";
                  if (
                    !r ||
                    r === "Verified by assigned faculty mentor." ||
                    r === "Progress synced with live semester workflow."
                  ) {
                    return null;
                  }
                  return r;
                })()}
              </div>
            </div>

            <div className="mt-7 grid grid-cols-1 items-start gap-5 sm:grid-cols-3 print:grid-cols-3">
              {/* Student Signature Box — placed automatically by default using uploaded student image */}
              <div className="text-center">
                <div className="mb-1 flex h-[54px] items-end justify-center">
                  {resolvedProfile.signatureUrl ? (
                    <img
                      src={resolvedProfile.signatureUrl}
                      alt={`${resolvedProfile.name} Signature`}
                      className="max-h-[54px] max-w-full object-contain"
                    />
                  ) : null}
                </div>
                <div className="mb-1.5 border-t border-[#333]" />
                <p className="text-[11px] font-medium text-[#555]">Student Signature</p>
                <p className="text-[11px] text-[#888]">
                  {resolvedProfile.name} ({resolvedProfile.rollNo})
                </p>
              </div>

              {/* Mentor Verification Column */}
              <div className="text-center">
                <div className="mb-1 flex h-[54px] flex-col items-center justify-end pb-1">
                  {isDigitallyVerified ? (
                    <div className="inline-flex flex-col items-center gap-0.5 text-[#16a34a]">
                      <CheckCircle2 className="h-5 w-5 shrink-0" />
                      <span className="text-[10px] font-bold tracking-[0.12em]">VERIFIED</span>
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#888]">Pending Verification</span>
                  )}
                </div>
                <div className="mb-1.5 border-t border-[#333]" />
                {isDigitallyVerified ? (
                  <div className="space-y-0.5">
                    <p className="font-mono text-[11px] font-medium text-[#444]">
                      Mentor ID: {verifiedMentorId}
                    </p>
                    <p className="text-[10.5px] text-[#666]">
                      Approved: {verifiedAtLabel ?? "Verified"}
                    </p>
                    {verificationSealCode && (
                      <p className="font-mono text-[10px] text-[#777]">
                        Seal ID: {verificationSealCode}
                        {isCumulativeReport && verificationTargetSem
                          ? ` · Sem ${verificationTargetSem.semesterNumber}`
                          : ""}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="font-mono text-[11px] text-[#888]">
                    Mentor ID: {verifiedMentorId}
                  </p>
                )}
              </div>

              {/* CAO Signature Box — intentionally kept empty in soft copy */}
              <div className="text-center">
                <div className="mb-1 h-[54px]" aria-label="Empty CAO signature area" />
                <div className="mb-1.5 border-t border-[#333]" />
                <p className="text-[11px] font-medium text-[#555]">CAO Signature</p>
                <p className="text-[11px] text-[#888]">Chief Academic Officer</p>
              </div>
            </div>
          </div>

          <div className="sgi-print-avoid-break mt-8 flex flex-wrap items-end justify-between gap-4 border-t border-[#ddd] pt-4 text-[11px] text-[#888] sm:flex-nowrap print:flex-nowrap">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-[9.5px] leading-snug text-[#555]">
                {REPORT_VALIDITY_NOTE}
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  &copy; {new Date().getFullYear()} Student Growth Index (SGI), All rights reserved by TG.
                </span>
                <span className="font-mono text-[10.5px] text-[#666]">
                  Downloaded on: {downloadedAtLabel}
                </span>
              </div>
            </div>
            {activeQrUrl && (
              <div className="ml-auto flex shrink-0 flex-col items-center">
                <img
                  src={activeQrUrl}
                  alt="Document Verification QR Code"
                  className="h-[70px] w-[70px] object-contain"
                />
                <span className="mt-0.5 text-[8px] font-bold uppercase tracking-[0.08em] text-[#555]">
                  SCAN TO VERIFY
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
