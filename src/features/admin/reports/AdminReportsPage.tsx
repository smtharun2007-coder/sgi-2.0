import * as React from "react";
import { Link } from "react-router-dom";
import {
  Award,
  CalendarCheck2,
  Code2,
  Download,
  FileBarChart2,
  GraduationCap,
  Printer,
  Search,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMockAuth } from "@/context/MockAuthContext";
import { computeStudentSapSemesterSummary } from "@/domain/sapRules";
import { getSgiGradeLabel } from "@/domain/sgiRules";
import { hasCurrentVerifiedSgi } from "@/services/adminAnalyticsService";
import { SyncStatusBadge, formatSyncTimestamp } from "@/features/shared/CodingProfileWidgets";
import { ReadOnlyPreviewBanner } from "@/features/shared/PreviewReadOnlyGuard";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveAdminInstitutionalBundle } from "@/services/liveRolePortalService";
import { resolveAcademicResultState } from "@/services/semesterWorkflowService";
import type { IssuedReportRecord } from "@/services/reportVerificationService";
import {
  issueAndBuildOfficialSgiPdf,
  triggerPdfBlobDownload,
  type UniversalReportPdfPayload,
} from "@/services/universalPdfGenerator";
import { loadAdminGovernanceState, subscribeAdminGovernance } from "@/services/adminGovernanceStore";
import { createEmptyAttendanceState, loadAttendanceState, subscribeAttendanceStore } from "@/services/attendanceStore";
import {
  createEmptyCodingProfilesState,
  getStudentPlatformRecords,
  loadCodingProfilesState,
  subscribeCodingProfiles,
} from "@/services/codingProfileStore";
import { loadSapState, subscribeSapStore } from "@/services/sapStore";
import { downloadCsvFile } from "@/utils/exportCsv";

type ReportCategory = "academic" | "sgi" | "attendance" | "sap" | "coding";

export function AdminReportsPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const {
    data: liveBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () => (isLiveSupabase ? fetchLiveAdminInstitutionalBundle() : Promise.resolve(null)),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [govState, setGovState] = React.useState<ReturnType<typeof loadAdminGovernanceState> | null>(
    () => (isLiveSupabase ? null : loadAdminGovernanceState())
  );
  const [attState, setAttState] = React.useState(() =>
    isLiveSupabase ? createEmptyAttendanceState() : loadAttendanceState()
  );
  const [sapState, setSapState] = React.useState<ReturnType<typeof loadSapState> | null>(
    () => (isLiveSupabase ? null : loadSapState())
  );
  const [codingState, setCodingState] = React.useState(() =>
    isLiveSupabase ? createEmptyCodingProfilesState() : loadCodingProfilesState()
  );

  React.useEffect(() => {
    if (isLiveSupabase) return;
    const syncAll = () => {
      setGovState(loadAdminGovernanceState());
      setAttState(loadAttendanceState());
      setSapState(loadSapState());
      setCodingState(loadCodingProfilesState());
    };
    const unsubs = [
      subscribeAdminGovernance(syncAll),
      subscribeAttendanceStore(syncAll),
      subscribeSapStore(syncAll),
      subscribeCodingProfiles(syncAll),
    ];
    return () => unsubs.forEach((u) => u());
  }, [isLiveSupabase]);

  const [tab, setTab] = React.useState<ReportCategory>("academic");
  const [searchInput, setSearchInput] = React.useState("");
  const query = useDebouncedValue(searchInput, 200);
  const [deptFilter, setDeptFilter] = React.useState("All");
  const [batchFilter, setBatchFilter] = React.useState("All");
  const [semFilter, setSemFilter] = React.useState<string>("All");
  const [sortBy, setSortBy] = React.useState<"roll" | "metric_desc" | "metric_asc">("metric_desc");
  const [page, setPage] = React.useState(1);
  const [adminPdfBusy, setAdminPdfBusy] = React.useState(false);
  const [adminPdfErr, setAdminPdfErr] = React.useState("");
  const pageSize = 8;

  React.useEffect(() => {
    setPage(1);
  }, [tab, query, deptFilter, batchFilter, semFilter, sortBy]);

  const activeRule =
    govState?.sgiRuleVersions.find((r) => r.isActive) ?? govState?.sgiRuleVersions[0];

  const students = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (govState?.users ?? []).filter((u) => {
      if (u.role !== "student") return false;
      if (deptFilter !== "All" && u.department !== deptFilter) return false;
      if (batchFilter !== "All" && u.batchNo !== batchFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.identifier.toLowerCase().includes(q) ||
        u.department.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === "roll") return a.identifier.localeCompare(b.identifier);
      const getVal = (u: typeof a) =>
        tab === "attendance"
          ? (u.attendancePct ?? -1)
          : tab === "academic"
            ? (u.latestCgpa ?? -1)
            : hasCurrentVerifiedSgi(u)
              ? (u.latestSgi as number)
              : -1;
      return sortBy === "metric_desc" ? getVal(b) - getVal(a) : getVal(a) - getVal(b);
    });
  }, [batchFilter, deptFilter, govState, query, sortBy, tab]);

  const pagedStudents = React.useMemo(() => {
    const start = (page - 1) * pageSize;
    return students.slice(start, start + pageSize);
  }, [page, students]);

  const departments = React.useMemo(
    () => [
      "All",
      ...Array.from(
        new Set((govState?.users ?? []).filter((u) => u.role === "student").map((u) => u.department))
      ),
    ],
    [govState]
  );
  const batches = React.useMemo(
    () => ["All", ...Array.from(new Set((govState?.batches ?? []).map((b) => b.batchNo)))],
    [govState]
  );

  const handleExportCsv = () => {
    if (tab === "academic") {
      downloadCsvFile(
        "sgi_academic_report",
        ["Roll No", "Student", "Department", "Batch", "CAT Avg %", "GPA", "CGPA", "Trend"],
        students.map((s) => [
          s.identifier,
          s.name,
          s.department,
          s.batchNo,
          s.catAvgPct?.toFixed(2) ?? "—",
          s.latestGpa?.toFixed(2) ?? "—",
          s.latestCgpa?.toFixed(2) ?? "—",
          typeof s.latestGpa === "number" && typeof s.prevGpa === "number"
            ? s.latestGpa < s.prevGpa
              ? "Declining"
              : "Improving/Stable"
            : "—",
        ])
      );
      return;
    }
    if (tab === "sgi") {
      downloadCsvFile(
        "sgi_growth_report",
        ["Rank", "Roll No", "Student", "Department", "Batch", "Latest SGI", "Grade"],
        students.map((s, idx) => [
          idx + 1,
          s.identifier,
          s.name,
          s.department,
          s.batchNo,
          hasCurrentVerifiedSgi(s) ? (s.latestSgi as number).toFixed(2) : "—",
          hasCurrentVerifiedSgi(s)
            ? getSgiGradeLabel(s.latestSgi as number)
            : s.sgiGrade === "INVALIDATED"
              ? "Invalidated"
              : s.sgiGrade === "REJECTED"
                ? "Rejected"
                : "Pending",
        ])
      );
      return;
    }
    if (tab === "attendance") {
      downloadCsvFile(
        "sgi_attendance_report",
        ["Roll No", "Student", "Department", "Batch", "Attendance %", "Threshold Status", "Pending OD"],
        students.map((s) => [
          s.identifier,
          s.name,
          s.department,
          s.batchNo,
          s.attendancePct?.toFixed(1) ?? "—",
          typeof s.attendancePct === "number" &&
          activeRule &&
          s.attendancePct < activeRule.attendanceWarningPct
            ? `Below ${activeRule.attendanceWarningPct}%`
            : "Compliant",
          (attState?.odRequests ?? []).filter(
            (o) => o.studentRoll.toUpperCase() === s.identifier.toUpperCase() && o.status === "PENDING"
          ).length,
        ])
      );
      return;
    }
    if (tab === "sap") {
      downloadCsvFile(
        "sgi_sap_report",
        ["Roll No", "Student", "Department", "Approved Points", "Effective Max", "Final SAP / 5", "Pending"],
        students.map((s) => {
          const sum = computeStudentSapSemesterSummary({
            studentRoll: s.identifier,
            academicYear: "2026 – 2027",
            semesterNumber: s.currentSemester,
            semesterStatus: "OPEN",
            degreeProgram: "BE/BTech",
            submissions: sapState?.submissions ?? [],
          });
          const subs = (sapState?.submissions ?? []).filter(
            (sub) => sub.studentRoll.toUpperCase() === s.identifier.toUpperCase()
          );
          return [
            s.identifier,
            s.name,
            s.department,
            sum.totalApprovedPoints,
            sum.maxMarksLabel,
            (sum.finalizedSapOutOf5 ?? sum.computedSapOutOf5).toFixed(2),
            subs.filter((x) => x.status === "PENDING").length,
          ];
        })
      );
      return;
    }

    downloadCsvFile(
      "sgi_coding_profiles_report",
      ["Roll No", "Student", "LeetCode", "HackerRank", "CodeChef", "GitHub", "Last Sync"],
      students.map((s) => {
        const recs = codingState ? getStudentPlatformRecords(codingState, s.identifier) : [];
        const lc = recs.find((r) => r.platform === "LeetCode");
        const hr = recs.find((r) => r.platform === "HackerRank");
        const cc = recs.find((r) => r.platform === "CodeChef");
        const gh = recs.find((r) => r.platform === "GitHub");
        const latest =
          [
            lc?.lastSuccessfulSyncAt,
            hr?.lastSuccessfulSyncAt,
            cc?.lastSuccessfulSyncAt,
            gh?.lastSuccessfulSyncAt,
          ]
            .filter(Boolean)
            .sort()
            .pop() ?? null;
        return [
          s.identifier,
          s.name,
          lc?.syncStatus ?? "Not Connected",
          hr?.syncStatus ?? "Not Connected",
          cc?.syncStatus ?? "Not Connected",
          gh?.syncStatus ?? "Not Connected",
          formatSyncTimestamp(latest),
        ];
      })
    );
  };

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell portal="admin" title="Institutional Reports & Analytics">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="admin" title="Institutional Reports & Analytics">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const rawStudents = (liveBundle?.profiles ?? []).filter((p) => p.role === "student");
    const liveDepts = ["All", ...Array.from(new Set(rawStudents.map((s) => String(s.department ?? "")).filter(Boolean)))];
    const liveBatches = ["All", ...Array.from(new Set(rawStudents.map((s) => String(s.batch_no ?? "")).filter(Boolean)))];
    const availableSemNumbers = Array.from(
      new Set([
        ...(liveBundle?.academics ?? []).map((a) => Number(a.semester_no ?? 0)),
        ...(liveBundle?.workflows ?? []).map((w) => Number(w.semester_no ?? 0)),
        ...(liveBundle?.semesters ?? []).map((s) => Number(s.semester_no ?? 0)),
        ...(liveBundle?.sapSubmissions ?? []).map((x) => Number(x.semester_no ?? 0)),
      ])
    )
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 8)
      .sort((a, b) => a - b);
    const targetSemNo = semFilter === "All" ? null : Number(semFilter);

    const acadByStudent = new Map<string, Array<Record<string, any>>>();
    for (const a of liveBundle?.academics ?? []) {
      const sid = String(a.student_id);
      if (!acadByStudent.has(sid)) acadByStudent.set(sid, []);
      acadByStudent.get(sid)!.push(a);
    }

    const liveRows = rawStudents
      .filter((s) => {
        if (deptFilter !== "All" && s.department !== deptFilter) return false;
        if (batchFilter !== "All" && s.batch_no !== batchFilter) return false;
        const q = query.trim().toLowerCase();
        if (!q) return true;
        return (
          String(s.name ?? "").toLowerCase().includes(q) ||
          String(s.roll_no || s.identifier || "").toLowerCase().includes(q)
        );
      })
      .map((s) => {
        const sid = String(s.id);
        const recs = (acadByStudent.get(sid) ?? []).sort((a, b) => {
          const aCur = a.is_current !== false && !a.invalidated_at ? 1 : 0;
          const bCur = b.is_current !== false && !b.invalidated_at ? 1 : 0;
          if (aCur !== bCur) return bCur - aCur;
          return Number(b.semester_no ?? 0) - Number(a.semester_no ?? 0);
        });
        const matchedSemRec =
          targetSemNo !== null
            ? recs.find((a) => Number(a.semester_no) === targetSemNo)
            : recs[0];
        const latest = matchedSemRec;
        const wfRow =
          targetSemNo !== null
            ? (liveBundle?.workflows ?? []).find(
                (w) => String(w.student_id) === sid && Number(w.semester_no) === targetSemNo
              )
            : undefined;
        const resolved = latest
          ? resolveAcademicResultState({
              finalSgi: latest.final_sgi !== null && latest.final_sgi !== undefined ? Number(latest.final_sgi) : null,
              sgiGrade: latest.sgi_grade ? String(latest.sgi_grade) : null,
              approvalStatus: latest.approval_status ? String(latest.approval_status) : null,
              projectsApprovalStatus: latest.projects_approval_status ? String(latest.projects_approval_status) : null,
              isCurrent: latest.is_current !== false,
              invalidatedAt: latest.invalidated_at ? String(latest.invalidated_at) : null,
            })
          : null;
        const attPct =
          latest?.attendance_pct !== null && latest?.attendance_pct !== undefined
            ? Number(latest.attendance_pct)
            : null;
        const cp = (liveBundle?.codingProfiles ?? []).filter((c) => String(c.student_id) === sid);
        const sap = (liveBundle?.sapSubmissions ?? []).filter(
          (x) =>
            String(x.student_id) === sid &&
            (targetSemNo === null || Number(x.semester_no) === targetSemNo)
        );

        return {
          id: sid,
          identifier: String(s.roll_no || s.identifier || ""),
          name: String(s.name ?? ""),
          department: String(s.department ?? "—"),
          batchNo: String(s.batch_no ?? "—"),
          semesterLabel:
            latest?.semester_no !== undefined && latest?.semester_no !== null
              ? `Sem ${latest.semester_no}`
              : targetSemNo !== null
                ? `Sem ${targetSemNo}`
                : wfRow?.semester_no
                  ? `Sem ${wfRow.semester_no}`
                  : "—",
          gpa: latest?.gpa !== null && latest?.gpa !== undefined ? Number(latest.gpa) : null,
          cgpa: latest?.cgpa !== null && latest?.cgpa !== undefined ? Number(latest.cgpa) : null,
          verifiedSgi: resolved?.isCurrentVerified ? resolved.verifiedSgi : null,
          statusLabel: resolved?.badgeLabel ?? (wfRow ? String(wfRow.workflow_status ?? "In Progress") : "Pending"),
          attendancePct: attPct,
          sapApprovedPts: sap
            .filter((x) => x.status === "APPROVED")
            .reduce((acc, x) => acc + Number(x.awarded_points ?? x.claimed_points ?? 0), 0),
          codingCount: cp.length,
        };
      });

    const handleLiveCsv = () => {
      downloadCsvFile(
        `sgi_live_${tab}${targetSemNo ? `_sem${targetSemNo}` : ""}_report`,
        ["Roll No", "Student", "Department", "Batch", "Semester", "GPA", "CGPA", "Verified SGI", "Attendance %", "SAP Approved Pts", "Coding Profiles"],
        liveRows.map((r) => [
          r.identifier,
          r.name,
          r.department,
          r.batchNo,
          r.semesterLabel,
          r.gpa?.toFixed(2) ?? "—",
          r.cgpa?.toFixed(2) ?? "—",
          r.verifiedSgi !== null ? r.verifiedSgi.toFixed(2) : r.statusLabel,
          r.attendancePct !== null ? r.attendancePct.toFixed(1) : "—",
          r.sapApprovedPts.toFixed(1),
          r.codingCount,
        ])
      );
    };

    const pagedLiveRows = liveRows.slice((page - 1) * pageSize, page * pageSize);

    const handleAdminDownloadPdf = async () => {
      if (adminPdfBusy) return;
      setAdminPdfErr("");
      setAdminPdfBusy(true);
      try {
        const ayLabel = `${new Date().getFullYear()} - ${new Date().getFullYear() + 1}`;
        const scopeLabel = targetSemNo !== null ? `Semester ${targetSemNo}` : "All Semesters (Latest)";
        const buildPayload = (issued: IssuedReportRecord): UniversalReportPdfPayload => ({
          reportTitle: "Student Growth Index",
          reportSubtitle: `Institutional Summary Report — ${scopeLabel}`,
          reportNumber: issued.report_number,
          verificationUrl: issued.verification_url,
          downloadedAtLabel: formatDateTime12h(new Date()),
          student: {
            name: "Institutional Cohort Summary",
            rollNo: session?.identifier || "ADMIN",
            regNo: deptFilter === "All" ? "All Departments" : deptFilter,
            classSection: batchFilter === "All" ? "All Batches" : batchFilter,
            department: `${deptFilter} · ${scopeLabel}`,
            academicYear: ayLabel,
            batchNo: `${liveRows.length} Students`,
          },
          verification: {
            isVerified: issued.approval_status === "APPROVED",
            mentorId: issued.mentor_id || session?.identifier || "INSTITUTIONAL",
            approvedAtLabel: issued.approved_at ? formatDateTime12h(issued.approved_at) : null,
            sealId: issued.seal_id || "SGI-INST-VERIFIED",
            caoStatus: issued.cao_status,
          },
          sections: [
            { kind: "heading", title: `Institutional Cohort Summary — ${scopeLabel} (${liveRows.length} Students)` },
            {
              kind: "table",
              head: ["Roll No", "Student", "Dept", "Batch", "Sem", "GPA", "CGPA", "SGI", "Att %", "SAP"],
              columnAligns: ["left", "left", "center", "center", "center", "center", "center", "center", "center", "center"],
              body: liveRows.map((r) => [
                r.identifier,
                r.name,
                r.department,
                r.batchNo,
                r.semesterLabel,
                r.gpa?.toFixed(2) ?? "—",
                r.cgpa?.toFixed(2) ?? "—",
                r.verifiedSgi !== null ? r.verifiedSgi.toFixed(2) : r.statusLabel,
                r.attendancePct !== null ? `${r.attendancePct.toFixed(1)}%` : "—",
                r.sapApprovedPts.toFixed(1),
              ]),
            },
          ],
          declarationText:
            "Generated from verified live institutional SGI 2.0 records for administrative reporting.",
        });

        const res = await issueAndBuildOfficialSgiPdf({
          reportType: "admin_report",
          semesterNo: targetSemNo,
          academicYear: ayLabel,
          buildPayload,
        });
        const safeNo = res.issued.report_number.replace(/[^A-Za-z0-9_-]+/g, "_");
        triggerPdfBlobDownload(res.pdfBytes, `SGI_Institutional_${safeNo}.pdf`);
      } catch (err) {
        setAdminPdfErr(err instanceof Error ? err.message : "Failed to generate institutional PDF.");
      } finally {
        setAdminPdfBusy(false);
      }
    };

    return (
      <AppShell
        portal="admin"
        title="Institutional Reports & Analytics"
        subtitle="Live Academic, SGI, Attendance, SAP & Coding Profiles Reporting"
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "Institutional Reports" },
        ]}
      >
        <div className="space-y-6">
          <Card className="print:hidden">
            <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle className="flex items-center gap-2 text-base">
                <FileBarChart2 className="h-4 w-4 text-primary" />
                Live Report Controls ({liveRows.length} students)
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={handleLiveCsv} className="h-8 gap-1.5 text-xs">
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={adminPdfBusy}
                  onClick={() => void handleAdminDownloadPdf()}
                  className="h-8 gap-1.5 bg-[#e94560] text-xs text-white hover:bg-[#d63651]"
                >
                  <Download className="h-3.5 w-3.5" />
                  {adminPdfBusy ? "Generating PDF..." : "Download Official PDF"}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => window.print()} className="h-8 gap-1.5 text-xs">
                  <Printer className="h-3.5 w-3.5" />
                  Print A4 Report
                </Button>
                <Link
                  to="/admin/verify"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                  Verify Reports
                </Link>
              </div>
            </CardHeader>
            {adminPdfErr && (
              <div className="mx-6 mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {adminPdfErr}
              </div>
            )}
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search student or roll no..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <select
                aria-label="Filter report department"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                {liveDepts.map((d) => (
                  <option key={d} value={d}>Dept: {d}</option>
                ))}
              </select>
              <select
                aria-label="Filter report batch"
                value={batchFilter}
                onChange={(e) => setBatchFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                {liveBatches.map((b) => (
                  <option key={b} value={b}>Batch: {b}</option>
                ))}
              </select>
              <select
                aria-label="Filter report semester"
                value={semFilter}
                onChange={(e) => setSemFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">Semester: All (Latest)</option>
                {availableSemNumbers.map((semNo) => (
                  <option key={semNo} value={String(semNo)}>
                    Semester {semNo}
                  </option>
                ))}
              </select>
            </CardContent>
          </Card>

          {pagedLiveRows.length === 0 ? (
            <EmptyState
              icon={FileBarChart2}
              title="No matching institutional report rows"
              description="Student academic, SGI, attendance, SAP, and coding records from Supabase will populate here."
            />
          ) : (
            <Card>
              <CardContent className="space-y-4 pt-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Dept / Batch / Sem</TableHead>
                      <TableHead className="text-center">GPA / CGPA</TableHead>
                      <TableHead className="text-center">Verified SGI</TableHead>
                      <TableHead className="text-center">Att %</TableHead>
                      <TableHead className="text-center">SAP / Coding</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedLiveRows.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-mono text-xs font-semibold">{r.identifier}</TableCell>
                        <TableCell className="text-xs font-medium">{r.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.department} · {r.batchNo} · {r.semesterLabel}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {r.gpa !== null ? r.gpa.toFixed(2) : "—"} / {r.cgpa !== null ? r.cgpa.toFixed(2) : "—"}
                        </TableCell>
                        <TableCell className="text-center">
                          {r.verifiedSgi !== null ? (
                            <Badge variant="success" className="font-mono text-[10px]">
                              {r.verifiedSgi.toFixed(2)} ({getSgiGradeLabel(r.verifiedSgi)})
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px]">
                              {r.statusLabel}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {r.attendancePct !== null ? `${r.attendancePct.toFixed(1)}%` : "—"}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {r.sapApprovedPts.toFixed(1)} pts · {r.codingCount} profiles
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={liveRows.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          )}
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="admin"
      title="Institutional Reports & Analytics"
      subtitle="Dynamic Academic, SGI, Attendance, Independent SAP & Coding Profiles Reporting"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "Institutional Reports" },
      ]}
    >
      <div className="space-y-6">
        <ReadOnlyPreviewBanner
          moduleName="Institutional Reports Preview"
          description="Cross-module tabular reports below currently summarize local preview datasets. Student-level verified academic & historical snapshots are available in Student 360° under Admin Users."
        />
        <Card className="print:hidden">
          <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <FileBarChart2 className="h-4 w-4 text-primary" />
              Report Controls, Search &amp; Export
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleExportCsv} className="h-8 gap-1.5 text-xs">
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
              <Button type="button" size="sm" onClick={() => window.print()} className="h-8 gap-1.5 text-xs">
                <Printer className="h-3.5 w-3.5" />
                Print A4 Report
              </Button>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search student or roll no..."
                className="h-8 pl-8 text-xs"
              />
            </div>
            <select
              aria-label="Filter report department"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              {departments.map((d) => (
                <option key={d} value={d}>
                  Dept: {d}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter report batch"
              value={batchFilter}
              onChange={(e) => setBatchFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              {batches.map((b) => (
                <option key={b} value={b}>
                  Batch: {b}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort order"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="metric_desc">Sort: Highest First</option>
              <option value="metric_asc">Sort: Lowest First</option>
              <option value="roll">Sort: Roll Number</option>
            </select>
          </CardContent>
        </Card>

        <Tabs value={tab} onValueChange={(v) => setTab(v as ReportCategory)}>
          <TabsList className="flex-wrap print:hidden">
            <TabsTrigger value="academic" className="gap-1.5">
              <GraduationCap className="h-3.5 w-3.5" />
              Academic &amp; Rank
            </TabsTrigger>
            <TabsTrigger value="sgi" className="gap-1.5">
              <TrendingUp className="h-3.5 w-3.5" />
              SGI Reports
            </TabsTrigger>
            <TabsTrigger value="attendance" className="gap-1.5">
              <CalendarCheck2 className="h-3.5 w-3.5" />
              Attendance &amp; OD
            </TabsTrigger>
            <TabsTrigger value="sap" className="gap-1.5">
              <Award className="h-3.5 w-3.5" />
              SAP (Independent /5)
            </TabsTrigger>
            <TabsTrigger value="coding" className="gap-1.5">
              <Code2 className="h-3.5 w-3.5" />
              Coding Profiles
            </TabsTrigger>
          </TabsList>

          {/* Academic Report */}
          <TabsContent value="academic" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Academic &amp; CAT Performance Report</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Dept / Batch</TableHead>
                      <TableHead className="text-center">CAT Avg</TableHead>
                      <TableHead className="text-center">GPA</TableHead>
                      <TableHead className="text-center">CGPA</TableHead>
                      <TableHead>Progression</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedStudents.map((s) => {
                      const hasBothGpa =
                        typeof s.latestGpa === "number" &&
                        Number.isFinite(s.latestGpa) &&
                        typeof s.prevGpa === "number" &&
                        Number.isFinite(s.prevGpa);
                      const improving = hasBothGpa && (s.latestGpa as number) > (s.prevGpa as number);
                      const declining = hasBothGpa && (s.latestGpa as number) < (s.prevGpa as number);
                      const hasCatAvg =
                        typeof s.catAvgPct === "number" && Number.isFinite(s.catAvgPct);
                      return (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-semibold">{s.identifier}</TableCell>
                          <TableCell className="text-xs font-medium">{s.name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {s.department} · {s.batchNo}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {hasCatAvg ? `${(s.catAvgPct as number).toFixed(2)}%` : "—"}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {typeof s.latestGpa === "number" && Number.isFinite(s.latestGpa)
                              ? s.latestGpa.toFixed(2)
                              : "—"}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs font-bold">
                            {typeof s.latestCgpa === "number" && Number.isFinite(s.latestCgpa)
                              ? s.latestCgpa.toFixed(2)
                              : "—"}
                          </TableCell>
                          <TableCell>
                            {!hasBothGpa ? (
                              <Badge variant="outline" className="text-[10px]">
                                Unavailable
                              </Badge>
                            ) : improving ? (
                              <Badge variant="success" className="text-[10px]">
                                Improving
                              </Badge>
                            ) : declining ? (
                              <Badge variant="destructive" className="text-[10px]">
                                Declining
                              </Badge>
                            ) : (
                              <Badge variant="secondary" className="text-[10px]">
                                Unchanged
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={students.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          </TabsContent>

          {/* SGI Report */}
          <TabsContent value="sgi" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Institutional SGI Ranking &amp; Grade Report (Rule v{activeRule?.versionNumber ?? 1})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>#</TableHead>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Dept / Year / Batch</TableHead>
                      <TableHead className="text-center">SGI Score</TableHead>
                      <TableHead>SGI Grade</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedStudents.map((s, i) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono text-xs">
                          {(page - 1) * pageSize + i + 1}
                        </TableCell>
                        <TableCell className="font-mono text-xs font-semibold">{s.identifier}</TableCell>
                        <TableCell className="text-xs font-medium">{s.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {s.department} · {s.yearLabel} · {s.batchNo}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs font-bold text-primary">
                          {hasCurrentVerifiedSgi(s) ? (s.latestSgi as number).toFixed(2) : "—"}
                        </TableCell>
                        <TableCell className="text-xs">
                          {hasCurrentVerifiedSgi(s)
                            ? getSgiGradeLabel(s.latestSgi as number)
                            : s.sgiGrade === "INVALIDATED"
                              ? "Invalidated"
                              : s.sgiGrade === "REJECTED"
                                ? "Rejected"
                                : "Pending"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={students.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          </TabsContent>

          {/* Attendance Report */}
          <TabsContent value="attendance" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Attendance Threshold &amp; OD Summary Report (Half-Day Semantics)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Dept / Batch</TableHead>
                      <TableHead className="text-center">Attendance %</TableHead>
                      <TableHead>Standing</TableHead>
                      <TableHead className="text-center">OD Requests</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedStudents.map((s) => {
                      const hasAttendance = typeof s.attendancePct === "number";
                      const pct = hasAttendance ? (s.attendancePct as number) : null;
                      const low = pct !== null && pct < (activeRule?.attendanceWarningPct ?? 80);
                      const odCount = attState.odRequests.filter(
                        (o) => o.studentRoll.toUpperCase() === s.identifier.toUpperCase()
                      ).length;
                      return (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-semibold">{s.identifier}</TableCell>
                          <TableCell className="text-xs font-medium">{s.name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {s.department} · {s.batchNo}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs font-bold">
                            {pct !== null ? `${pct.toFixed(1)}%` : "—"}
                          </TableCell>
                          <TableCell>
                            {pct === null ? (
                              <Badge variant="outline" className="text-[10px]">
                                Unavailable
                              </Badge>
                            ) : (
                              <Badge variant={low ? "destructive" : "success"} className="text-[10px]">
                                {low ? `Below ${activeRule?.attendanceWarningPct ?? 80}%` : "Compliant"}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">{odCount}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={students.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          </TabsContent>

          {/* Independent SAP Report */}
          <TabsContent value="sap" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  KEC Student Activity Points (SAP) Report — Independent Out of 5 Conversion
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead className="text-center">Claimed Pts</TableHead>
                      <TableHead className="text-center">Approved / Max</TableHead>
                      <TableHead className="text-center">SAP (/5)</TableHead>
                      <TableHead className="text-center">Pending</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedStudents.map((s) => {
                      const subs = (sapState?.submissions ?? []).filter(
                        (sub) => sub.studentRoll.toUpperCase() === s.identifier.toUpperCase()
                      );
                      const sum = computeStudentSapSemesterSummary({
                        studentRoll: s.identifier,
                        academicYear: "2026 – 2027",
                        semesterNumber: s.currentSemester,
                        semesterStatus: "OPEN",
                        degreeProgram: "BE/BTech",
                        submissions: sapState?.submissions ?? [],
                      });
                      return (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-semibold">{s.identifier}</TableCell>
                          <TableCell className="text-xs font-medium">{s.name}</TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {sum.totalClaimedPoints}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {sum.totalApprovedPoints} / {sum.maxMarksLabel}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs font-bold text-primary">
                            {(sum.finalizedSapOutOf5 ?? sum.computedSapOutOf5).toFixed(2)} / 5
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {subs.filter((x) => x.status === "PENDING").length}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={students.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          </TabsContent>

          {/* Coding Profiles Report */}
          <TabsContent value="coding" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Coding Profiles Sync &amp; Cached Connectivity Report (No Fabricated Metrics)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>LeetCode</TableHead>
                      <TableHead>HackerRank</TableHead>
                      <TableHead>CodeChef</TableHead>
                      <TableHead>GitHub</TableHead>
                      <TableHead>Last Successful Sync</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedStudents.map((s) => {
                      const recs = getStudentPlatformRecords(codingState, s.identifier);
                      const lc = recs.find((r) => r.platform === "LeetCode")!;
                      const hr = recs.find((r) => r.platform === "HackerRank")!;
                      const cc = recs.find((r) => r.platform === "CodeChef")!;
                      const gh = recs.find((r) => r.platform === "GitHub")!;
                      const latest =
                        [
                          lc.lastSuccessfulSyncAt,
                          hr.lastSuccessfulSyncAt,
                          cc.lastSuccessfulSyncAt,
                          gh.lastSuccessfulSyncAt,
                        ]
                          .filter(Boolean)
                          .sort()
                          .pop() ?? null;
                      return (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-semibold">{s.identifier}</TableCell>
                          <TableCell className="text-xs font-medium">{s.name}</TableCell>
                          <TableCell className="text-xs">
                            <SyncStatusBadge status={lc.syncStatus} />{" "}
                            {lc.leetcode?.totalSolved !== null &&
                            lc.leetcode?.totalSolved !== undefined
                              ? `(${lc.leetcode.totalSolved})`
                              : ""}
                          </TableCell>
                          <TableCell className="text-xs">
                            <SyncStatusBadge status={hr.syncStatus} />{" "}
                            {hr.hackerrank?.totalBadges !== null &&
                            hr.hackerrank?.totalBadges !== undefined
                              ? `(${hr.hackerrank.totalBadges})`
                              : ""}
                          </TableCell>
                          <TableCell className="text-xs">
                            <SyncStatusBadge status={cc.syncStatus} />{" "}
                            {cc.codechef?.currentRating !== null &&
                            cc.codechef?.currentRating !== undefined
                              ? `(${cc.codechef.currentRating})`
                              : ""}
                          </TableCell>
                          <TableCell className="text-xs">
                            <SyncStatusBadge status={gh.syncStatus} />{" "}
                            {gh.github?.publicRepoCount !== null &&
                            gh.github?.publicRepoCount !== undefined
                              ? `(${gh.github.publicRepoCount} repos)`
                              : ""}
                          </TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {formatSyncTimestamp(latest)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={students.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AppShell>
  );
}
