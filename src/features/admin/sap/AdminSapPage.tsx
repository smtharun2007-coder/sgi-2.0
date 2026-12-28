import * as React from "react";
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  Download,
  History,
  Lock,
  LockOpen,
  Plus,
  Printer,
  Settings2,
  ShieldAlert,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateDDMMYYYY } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  createSemesterInDb,
  fetchAcademicConfiguration,
  updateSemesterStatusInDb,
} from "@/services/adminSupabaseService";
import {
  decideLiveSapSubmission,
  fetchLiveRoleSapBundle,
} from "@/services/liveRolePortalService";
import type { InstitutionalSemesterConfig } from "@/types/admin";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  DEFAULT_SAP_SCORING_RULES,
  SAP_CATEGORIES,
  computeStudentSapSemesterSummary,
} from "@/domain/sapRules";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { SapPrintReportView } from "@/features/shared/SapPrintReportView";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { MOCK_MENTOR_STUDENTS } from "@/services/mockRoleDatabase";
import { getResolvedStudentProfile } from "@/services/mockStudentDatabase";
import { loadSapState, sapStore, subscribeSapStore } from "@/services/sapStore";
import type { SapCategoryNumber, SapSemesterConfig, SapSubmission } from "@/types/sap";

function deriveYearLabel(semNo: number): string {
  if (semNo <= 2) return "I Year";
  if (semNo <= 4) return "II Year";
  if (semNo <= 6) return "III Year";
  return "IV Year";
}

export function AdminSapPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);
  const canGovernSap = isLiveSupabase ? session?.role === "admin" : canMutate;
  const adminId = session?.role === "admin" ? session.identifier : isLiveSupabase ? "" : "ADMIN-001";

  const {
    data: liveData,
    loading: liveSapLoading,
    error: liveSapError,
    reload: reloadLiveSap,
  } = usePortalQuery(
    async () => {
      if (!isLiveSupabase || !session) return null;
      const [sapBundle, adminConfig] = await Promise.all([
        fetchLiveRoleSapBundle(session),
        fetchAcademicConfiguration(),
      ]);
      return { sapBundle, adminConfig };
    },
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const liveSapBundle = liveData?.sapBundle ?? null;
  const liveAdminConfig = liveData?.adminConfig ?? null;

  const [sapState, setSapState] = React.useState<ReturnType<typeof loadSapState> | null>(() =>
    isLiveSupabase ? null : loadSapState()
  );
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setSapState(loadSapState());
    return subscribeSapStore(() => setSapState(loadSapState()));
  }, [isLiveSupabase]);
  const effectiveScoringRules = isLiveSupabase
    ? [...DEFAULT_SAP_SCORING_RULES]
    : sapState?.scoringRules ?? [...DEFAULT_SAP_SCORING_RULES];

  const effectiveSemesters = React.useMemo<SapSemesterConfig[]>(() => {
    if (isLiveSupabase) {
      return (liveAdminConfig?.semesters ?? []).map((s) => ({
        id: s.id,
        academicYear: s.academicYearLabel,
        semesterNumber: s.semesterNo,
        startDate: s.startDate,
        endDate: s.endDate,
        status:
          s.status === "OPEN" ? "OPEN" : s.status === "LOCKED" ? "LOCKED" : "FINALIZED",
        openedBy: s.updatedBy,
        openedAt: s.updatedAt,
        batchNo: s.batchNo,
        department: s.department,
      })) as Array<SapSemesterConfig & { batchNo?: string; department?: string }>;
    }
    return sapState?.semesters ?? [];
  }, [isLiveSupabase, liveAdminConfig?.semesters, sapState]);

  const effectiveSubmissions = isLiveSupabase
    ? liveSapBundle?.submissions ?? []
    : sapState?.submissions ?? [];

  const [selectedSemId, setSelectedSemId] = React.useState(
    () => (isLiveSupabase ? "" : sapState?.semesters[0]?.id ?? "")
  );
  React.useEffect(() => {
    if (
      effectiveSemesters.length > 0 &&
      !effectiveSemesters.some((s) => s.id === selectedSemId)
    ) {
      setSelectedSemId(effectiveSemesters[0].id);
    }
  }, [effectiveSemesters, selectedSemId]);

  const [deptFilter, setDeptFilter] = React.useState("All");
  const [batchFilter, setBatchFilter] = React.useState("All");
  const [catFilter, setCatFilter] = React.useState<"All" | SapCategoryNumber>("All");
  const [statusFilter, setStatusFilter] = React.useState<
    "All" | SapSubmission["status"]
  >("All");
  const [searchQuery, setSearchQuery] = React.useState("");

  // Create Semester Form (Batch defaults AY -> Admin can pick any Academic Year)
  const [liveBatchNo, setLiveBatchNo] = React.useState("");
  const [newAcademicYearId, setNewAcademicYearId] = React.useState("");
  const [newYear, setNewYear] = React.useState("2026 – 2027");
  const [newSemNo, setNewSemNo] = React.useState("1");
  const [newStart, setNewStart] = React.useState("2027-07-01");
  const [newEnd, setNewEnd] = React.useState("2027-12-31");
  const [newLinkAttendanceWithSgi, setNewLinkAttendanceWithSgi] = React.useState(false);
  const [liveBusy, setLiveBusy] = React.useState(false);

  React.useEffect(() => {
    if (!isLiveSupabase || !liveAdminConfig?.batches.length) return;
    const chosen =
      liveAdminConfig.batches.find((b) => b.batchNo === liveBatchNo) ??
      liveAdminConfig.batches[0];
    setLiveBatchNo(chosen.batchNo);
    const matchedAy =
      liveAdminConfig.academicYears.find((y) => y.id === chosen.academicYearId) ??
      liveAdminConfig.academicYears.find((y) => y.label === chosen.academicYearLabel) ??
      liveAdminConfig.academicYears.find((y) => y.status === "ACTIVE") ??
      liveAdminConfig.academicYears[0];
    if (matchedAy) {
      setNewAcademicYearId(matchedAy.id);
      setNewYear(matchedAy.label);
      setNewStart(matchedAy.startDate);
      setNewEnd(matchedAy.endDate);
    } else {
      setNewYear(chosen.academicYearLabel);
    }
  }, [isLiveSupabase, liveAdminConfig?.batches, liveAdminConfig?.academicYears, liveBatchNo]);

  // Semester Lifecycle Modal
  const [lifecycleTarget, setLifecycleTarget] = React.useState<{
    sem: SapSemesterConfig;
    targetStatus: "OPEN" | "LOCKED" | "FINALIZED";
  } | null>(null);
  const [lifecycleReason, setLifecycleReason] = React.useState("");

  // Exceptional Correction Modal
  const [exceptionalTarget, setExceptionalTarget] =
    React.useState<SapSubmission | null>(null);
  const [excStatus, setExcStatus] = React.useState<"APPROVED" | "REJECTED">("APPROVED");
  const [excPoints, setExcPoints] = React.useState("0");
  const [excReason, setExcReason] = React.useState("");

  // Rule Config Edit Modal
  const [ruleTarget, setRuleTarget] = React.useState<{
    id: string;
    label: string;
    points: number;
  } | null>(null);
  const [rulePtsInput, setRulePtsInput] = React.useState("0");
  const [ruleAuditReason, setRuleAuditReason] = React.useState("");

  // Print modal / selector
  const [printStudentRoll, setPrintStudentRoll] = React.useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(
    null
  );

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4500);
  };

  const activeSemester =
    effectiveSemesters.find((s) => s.id === selectedSemId) ?? effectiveSemesters[0];

  // Build institutional student list across all submissions + cohort roster
  const allStudents = React.useMemo(() => {
    if (isLiveSupabase) {
      return (liveSapBundle?.students ?? []).map((s) => ({
        id: s.id,
        rollNo: s.rollNo,
        regNo: s.regNo,
        name: s.name,
        department: s.department,
        batchCode: s.batchCode,
        classSection: s.classSection,
        mentorName: s.assignedMentorCode || "Assigned Mentor",
        mentorCode: s.assignedMentorCode || "",
        academicYears: s.academicYears || "",
      }));
    }
    const map = new Map<
      string,
      {
        id?: string;
        rollNo: string;
        regNo?: string;
        name: string;
        department: string;
        batchCode: string;
        classSection: string;
        mentorName: string;
        mentorCode?: string;
        academicYears: string;
      }
    >();
    for (const s of MOCK_MENTOR_STUDENTS) {
      map.set(s.rollNo, {
        rollNo: s.rollNo,
        name: s.name,
        department: s.department,
        batchCode: s.batchNo,
        classSection: s.classSection,
        mentorName: "Dr. Meenakshi Sundaram",
        academicYears: s.academicYears,
      });
    }
    for (const sub of sapState?.submissions ?? []) {
      if (!map.has(sub.studentRoll)) {
        map.set(sub.studentRoll, {
          rollNo: sub.studentRoll,
          name: sub.studentName,
          department: sub.department,
          batchCode: sub.batchCode,
          classSection: sub.classSection,
          mentorName: sub.assignedMentorName,
          academicYears: "2022 – 2026",
        });
      }
    }
    return Array.from(map.values());
  }, [isLiveSupabase, liveSapBundle?.students, sapState]);

  const studentSummaryRows = React.useMemo(() => {
    if (!activeSemester) return [];
    return allStudents
      .filter(
        (stu) =>
          (deptFilter === "All" || stu.department === deptFilter) &&
          (batchFilter === "All" || stu.batchCode === batchFilter)
      )
      .map((stu) => ({
        student: stu,
        summary: computeStudentSapSemesterSummary({
          studentRoll: stu.rollNo,
          academicYear: activeSemester.academicYear,
          semesterNumber: activeSemester.semesterNumber,
          semesterStatus: activeSemester.status,
          degreeProgram: "BE/BTech",
          submissions: effectiveSubmissions,
        }),
      }));
  }, [allStudents, activeSemester, deptFilter, batchFilter, effectiveSubmissions]);

  const filteredSubmissions = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return effectiveSubmissions.filter((sub) => {
      if (deptFilter !== "All" && sub.department !== deptFilter) return false;
      if (batchFilter !== "All" && sub.batchCode !== batchFilter) return false;
      if (catFilter !== "All" && sub.categoryNumber !== catFilter) return false;
      if (statusFilter !== "All" && sub.status !== statusFilter) return false;
      if (!q) return true;
      return (
        sub.id.toLowerCase().includes(q) ||
        sub.studentRoll.toLowerCase().includes(q) ||
        sub.studentName.toLowerCase().includes(q) ||
        sub.eventTitle.toLowerCase().includes(q)
      );
    });
  }, [effectiveSubmissions, deptFilter, batchFilter, catFilter, statusFilter, searchQuery]);

  const totalPending = effectiveSubmissions.filter(
    (s) => s.status === "PENDING" || s.status === "CLARIFICATION_REQUESTED"
  ).length;
  const totalPaccApproved = effectiveSubmissions
    .filter((s) => s.categoryNumber === 9 && s.status === "APPROVED")
    .reduce((acc, s) => acc + (s.mentorReview?.awardedPoints ?? 0), 0);

  const exportCsvReport = () => {
    if (!activeSemester) return;
    const header =
      "RollNo,Student,Batch,Department,AcademicYear,Semester,Status,ClaimedPts,Cat1To8Approved,PaCCApproved,TotalApproved,SapOutOf5";
    const lines = studentSummaryRows.map(({ student, summary }) => {
      const sapVal =
        summary.finalizedSapOutOf5 !== null
          ? String(summary.finalizedSapOutOf5)
          : `Pending (${summary.computedSapOutOf5})`;
      return `${student.rollNo},"${student.name}",${student.batchCode},"${student.department}","${summary.academicYear}",${summary.semesterNumber},${summary.semesterStatus},${summary.totalClaimedPoints},${summary.categories1To8ApprovedCapped},${summary.paccApprovedPoints},${summary.totalApprovedPoints},"${sapVal}"`;
    });
    const csv = [header, ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sgi-sap-semester-${activeSemester.semesterNumber}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("Exported Semester SAP summary CSV report.");
  };

  const handleCreateSemester = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canGovernSap || liveBusy) {
      if (!canGovernSap) showToast("SAP governance mutations are disabled in Read-only Preview.", "err");
      return;
    }
    if (isLiveSupabase) {
      const batchObj = (liveAdminConfig?.batches ?? []).find((b) => b.batchNo === liveBatchNo);
      if (!batchObj) {
        showToast("Create an Academic Year and Batch first before creating a semester.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        const selectedAy =
          (liveAdminConfig?.academicYears ?? []).find((y) => y.id === newAcademicYearId) ??
          (liveAdminConfig?.academicYears ?? []).find((y) => y.id === batchObj.academicYearId);
        const created = await createSemesterInDb({
          academicYearId: selectedAy?.id ?? batchObj.academicYearId,
          academicYearLabel: selectedAy?.label ?? batchObj.academicYearLabel,
          semesterNo: Number(newSemNo),
          department: batchObj.department,
          batchNo: batchObj.batchNo,
          startDate: newStart,
          endDate: newEnd,
          status: "OPEN",
          linkAttendanceWithSgi: newLinkAttendanceWithSgi,
        });
        setSelectedSemId(created.id);
        await reloadLiveSap();
        showToast(
          `Created & opened Semester ${created.semesterNo} for batch ${created.batchNo} (${created.academicYearLabel}) across SGI, SAP & Attendance.`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not create semester.", "err");
      } finally {
        setLiveBusy(false);
      }
      return;
    }
    try {
      const created = sapStore.createOrOpenSemesterAdmin({
        academicYear: newYear,
        semesterNumber: Number(newSemNo),
        startDate: newStart,
        endDate: newEnd,
        adminId,
        actorRole: "admin",
      });
      setSelectedSemId(created.id);
      showToast(`Opened SAP window for ${created.academicYear} Semester ${created.semesterNumber}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not create semester.", "err");
    }
  };

  const confirmLifecycleChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lifecycleTarget || liveBusy) return;
    if (!canGovernSap) {
      showToast("SAP lifecycle updates are disabled in Read-only Preview.", "err");
      return;
    }
    if (isLiveSupabase) {
      const rawSem = (liveAdminConfig?.semesters ?? []).find((s) => s.id === lifecycleTarget.sem.id);
      if (!rawSem) {
        showToast("Institutional semester record not found.", "err");
        return;
      }
      const nextDbStatus: InstitutionalSemesterConfig["status"] =
        lifecycleTarget.targetStatus === "OPEN"
          ? "OPEN"
          : lifecycleTarget.targetStatus === "LOCKED"
            ? "LOCKED"
            : "CLOSED";
      setLiveBusy(true);
      try {
        await updateSemesterStatusInDb(rawSem, nextDbStatus, lifecycleReason);
        setLifecycleTarget(null);
        setLifecycleReason("");
        await reloadLiveSap();
        showToast(
          `Semester ${rawSem.semesterNo} (${rawSem.batchNo}) set to ${nextDbStatus} in Supabase.`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Lifecycle change failed.", "err");
      } finally {
        setLiveBusy(false);
      }
      return;
    }
    try {
      sapStore.setSemesterLifecycleAdmin({
        semesterId: lifecycleTarget.sem.id,
        targetStatus: lifecycleTarget.targetStatus,
        adminId,
        actorRole: "admin",
        reason: lifecycleReason,
      });
      showToast(
        `Semester ${lifecycleTarget.sem.semesterNumber} (${lifecycleTarget.sem.academicYear}) set to ${lifecycleTarget.targetStatus}.`
      );
      setLifecycleTarget(null);
      setLifecycleReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Lifecycle change failed.", "err");
    }
  };

  const confirmExceptionalCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exceptionalTarget || liveBusy) return;
    if (!canGovernSap) {
      showToast("SAP exceptional corrections are disabled in Read-only Preview.", "err");
      return;
    }
    if (isLiveSupabase) {
      setLiveBusy(true);
      try {
        await decideLiveSapSubmission({
          submissionId: exceptionalTarget.id,
          decision: excStatus,
          awardedPoints: excStatus === "APPROVED" ? Number(excPoints) : 0,
          remarks: excReason,
        });
        setExceptionalTarget(null);
        setExcReason("");
        await reloadLiveSap();
        showToast(`Applied Admin SAP decision (${excStatus}) with immutable audit log.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Correction failed.", "err");
      } finally {
        setLiveBusy(false);
      }
      return;
    }
    try {
      sapStore.applyExceptionalCorrectionAdmin({
        submissionId: exceptionalTarget.id,
        adminId,
        actorRole: "admin",
        newStatus: excStatus,
        awardedPoints: Number(excPoints),
        reason: excReason,
      });
      showToast(`Applied exceptional correction to ${exceptionalTarget.id} with audit log.`);
      setExceptionalTarget(null);
      setExcReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Correction failed.", "err");
    }
  };

  const confirmRuleUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleTarget) return;
    if (!canMutate) {
      showToast("SAP scoring rule updates are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      sapStore.updateScoringRulePointsAdmin({
        ruleId: ruleTarget.id,
        points: Number(rulePtsInput),
        adminId,
        actorRole: "admin",
        reason: ruleAuditReason,
      });
      showToast(`Updated SAP rule ${ruleTarget.id} points to ${rulePtsInput}.`);
      setRuleTarget(null);
      setRuleAuditReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Rule update failed.", "err");
    }
  };

  const printTarget = printStudentRoll
    ? studentSummaryRows.find((r) => r.student.rollNo === printStudentRoll)
    : null;

  if (isLiveSupabase) {
    if (liveSapLoading && !liveData) {
      return (
        <AppShell portal="admin" title="Admin SAP Governance">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveSapError) {
      return (
        <AppShell portal="admin" title="Admin SAP Governance">
          <ErrorState message={liveSapError} onRetry={() => void reloadLiveSap()} />
        </AppShell>
      );
    }
  }

  return (
    <AppShell
      portal="admin"
      title="Admin SAP Governance"
      subtitle="Institutional Student Activity Points Lifecycle Linked with Batches & Semesters"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "SAP Governance" },
      ]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && !canMutate && (
          <ReadOnlyPreviewBanner moduleName="Admin SAP Governance" />
        )}
        {notice && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-2.5 text-xs font-medium print:hidden ${
              notice.tone === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-destructive/30 bg-destructive/10 text-destructive"
            }`}
          >
            {notice.text}
          </div>
        )}

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 print:hidden">
          <KpiCard
            label="Active SAP Semesters"
            value={`${effectiveSemesters.length}`}
            subtext={`${effectiveSemesters.filter((s) => s.status === "OPEN").length} Open · ${
              effectiveSemesters.filter((s) => s.status === "FINALIZED").length
            } Closed/Finalized`}
            icon={Award}
          />
          <KpiCard
            label="Pending Mentor Reviews"
            value={`${totalPending}`}
            subtext="Must resolve before Finalized"
            badgeTone={totalPending > 0 ? "warning" : "positive"}
            icon={ClipboardCheck}
          />
          <KpiCard
            label="PaCC Manual Points"
            value={`${totalPaccApproved} pts`}
            subtext="No auto rubric · separately tracked"
            badgeTone="neutral"
            icon={ShieldAlert}
          />
          <KpiCard
            label="Total SAP Submissions"
            value={`${effectiveSubmissions.length}`}
            subtext="All admin & mentor actions audited"
            icon={History}
          />
        </section>

        <Tabs defaultValue="semesters">
          <TabsList className="flex-wrap print:hidden">
            <TabsTrigger value="semesters">Semester Lifecycle &amp; Student Summaries</TabsTrigger>
            <TabsTrigger value="submissions">
              Submissions &amp; Exceptional Corrections ({effectiveSubmissions.length})
            </TabsTrigger>
            <TabsTrigger value="rules">Scoring Rules Config (Cat 1–8)</TabsTrigger>
            {!isLiveSupabase && (
              <TabsTrigger value="audit">Audit History ({sapState?.auditLogs.length ?? 0})</TabsTrigger>
            )}
          </TabsList>

          {/* TAB 1: Semester Lifecycle + Student Summaries */}
          <TabsContent value="semesters" className="space-y-6">
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
              <Card className="xl:col-span-4">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Plus className="h-4 w-4 text-primary" />
                    Open Batch Semester (SGI · SAP · Attendance)
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={(e) => void handleCreateSemester(e)} className="space-y-3 text-xs">
                    {isLiveSupabase ? (
                      <>
                        {(liveAdminConfig?.academicYears.length === 0 ||
                          liveAdminConfig?.batches.length === 0) && (
                          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
                            Create an Academic Year and Batch first before opening a Semester.
                          </div>
                        )}
                        <div>
                          <Label className="text-xs">Linked Batch *</Label>
                          <select
                            aria-label="SAP semester batch"
                            value={liveBatchNo}
                            onChange={(e) => setLiveBatchNo(e.target.value)}
                            className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            required
                          >
                            {(liveAdminConfig?.batches ?? []).length === 0 && (
                              <option value="">Create Batch first</option>
                            )}
                            {(liveAdminConfig?.batches ?? []).map((b) => (
                              <option key={b.id} value={b.batchNo}>
                                {b.batchNo} · {b.department} ({b.academicYearLabel})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <Label className="text-xs">Academic Year *</Label>
                          <select
                            aria-label="SAP semester academic year"
                            value={newAcademicYearId}
                            onChange={(e) => {
                              const ayId = e.target.value;
                              setNewAcademicYearId(ayId);
                              const matched = (liveAdminConfig?.academicYears ?? []).find(
                                (y) => y.id === ayId
                              );
                              if (matched) {
                                setNewYear(matched.label);
                                setNewStart(matched.startDate);
                                setNewEnd(matched.endDate);
                              }
                            }}
                            className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            required
                          >
                            {(liveAdminConfig?.academicYears ?? []).length === 0 && (
                              <option value="">Create Academic Year first</option>
                            )}
                            {(liveAdminConfig?.academicYears ?? []).map((y) => (
                              <option key={y.id} value={y.id}>
                                {y.label} ({y.status})
                              </option>
                            ))}
                          </select>
                        </div>
                      </>
                    ) : (
                      <div>
                        <Label className="text-xs">Academic Year *</Label>
                        <Input
                          value={newYear}
                          onChange={(e) => setNewYear(e.target.value)}
                          placeholder="e.g., 2026 – 2027"
                          className="mt-1 h-8 text-xs"
                          required
                        />
                      </div>
                    )}
                    <div>
                      <Label className="text-xs">Semester Number (1–8) *</Label>
                      <Input
                        type="number"
                        min={1}
                        max={8}
                        value={newSemNo}
                        onChange={(e) => setNewSemNo(e.target.value)}
                        className="mt-1 h-8 text-xs"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-xs">Start Date *</Label>
                        <Input
                          type="date"
                          value={newStart}
                          onChange={(e) => setNewStart(e.target.value)}
                          className="mt-1 h-8 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Tentative End Date *</Label>
                        <Input
                          type="date"
                          value={newEnd}
                          onChange={(e) => setNewEnd(e.target.value)}
                          className="mt-1 h-8 text-xs"
                          required
                        />
                      </div>
                    </div>
                    {isLiveSupabase && (
                      <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-[11px] font-medium text-foreground">
                        <input
                          type="checkbox"
                          checked={newLinkAttendanceWithSgi}
                          onChange={(e) => setNewLinkAttendanceWithSgi(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border accent-primary"
                        />
                        <span>Link Attendance with SGI (Auto H1/H5 % in Calculate SGI)</span>
                      </label>
                    )}
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        !canGovernSap ||
                        liveBusy ||
                        (isLiveSupabase && (liveAdminConfig?.batches.length ?? 0) === 0)
                      }
                      className="w-full text-xs"
                    >
                      {liveBusy ? "Opening..." : "Create & Open SAP Semester"}
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="xl:col-span-8">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Semester Lifecycle Controls (Manual Close / Reopen / Lock)
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  {effectiveSemesters.length === 0 ? (
                    <EmptyState
                      icon={Award}
                      title="No semesters created yet"
                      description="Create an Academic Year and Batch first, then open a semester on the left."
                    />
                  ) : (
                    effectiveSemesters.map((sem) => {
                      const batchTag = (sem as SapSemesterConfig & { batchNo?: string; department?: string }).batchNo;
                      return (
                        <div
                          key={sem.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/25 p-3.5"
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">
                                {sem.academicYear} · Semester {sem.semesterNumber}
                                {batchTag ? ` · ${batchTag}` : ""}
                              </span>
                              <Badge
                                variant={
                                  sem.status === "OPEN"
                                    ? "success"
                                    : sem.status === "LOCKED"
                                      ? "warning"
                                      : "default"
                                }
                                className="text-[10px]"
                              >
                                {sem.status}
                              </Badge>
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                              Window: {formatDateDDMMYYYY(sem.startDate)} to {formatDateDDMMYYYY(sem.endDate)} (Tentative)
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {sem.status === "OPEN" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canGovernSap}
                                onClick={() => {
                                  setLifecycleReason("");
                                  setLifecycleTarget({ sem, targetStatus: "LOCKED" });
                                }}
                                className="h-7 gap-1 text-[11px]"
                              >
                                <Lock className="h-3 w-3" />
                                Lock Semester
                              </Button>
                            )}
                            {sem.status !== "OPEN" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canGovernSap}
                                onClick={() => {
                                  setLifecycleReason("");
                                  setLifecycleTarget({ sem, targetStatus: "OPEN" });
                                }}
                                className="h-7 gap-1 text-[11px]"
                              >
                                <LockOpen className="h-3 w-3" />
                                Reopen Semester
                              </Button>
                            )}
                            {sem.status !== "FINALIZED" && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={!canGovernSap}
                                onClick={() => {
                                  setLifecycleReason("");
                                  setLifecycleTarget({ sem, targetStatus: "FINALIZED" });
                                }}
                                className="h-7 gap-1 text-[11px]"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Close Semester
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Institutional Student Summary Table */}
            <Card>
              <CardHeader className="space-y-3 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    Student-Wise SAP Report —{" "}
                    {activeSemester
                      ? `${activeSemester.academicYear} · Semester ${activeSemester.semesterNumber}`
                      : ""}
                  </CardTitle>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={exportCsvReport}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <select
                    value={selectedSemId}
                    onChange={(e) => setSelectedSemId(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    {effectiveSemesters.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.academicYear} · Semester {s.semesterNumber} ({s.status})
                      </option>
                    ))}
                  </select>
                  <select
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Departments</option>
                    {Array.from(new Set(allStudents.map((s) => s.department))).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    value={batchFilter}
                    onChange={(e) => setBatchFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Batches</option>
                    {Array.from(new Set(allStudents.map((s) => s.batchCode))).map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Student</TableHead>
                      <TableHead>Batch / Dept</TableHead>
                      <TableHead className="text-center">Claimed</TableHead>
                      <TableHead className="text-center">Cat 1–8 / 750</TableHead>
                      <TableHead className="text-center">PaCC (Manual)</TableHead>
                      <TableHead className="text-center">Total (750+PaCC)</TableHead>
                      <TableHead className="text-center">SAP / 5</TableHead>
                      <TableHead className="text-right">A4 Print</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {studentSummaryRows.map(({ student, summary }) => (
                      <TableRow key={student.rollNo}>
                        <TableCell className="text-xs">
                          <span className="font-mono font-semibold text-primary">
                            {student.rollNo}
                          </span>{" "}
                          · {student.name}
                        </TableCell>
                        <TableCell className="text-[11px] text-muted-foreground">
                          {student.batchCode} · {student.department}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.totalClaimedPoints}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.categories1To8ApprovedCapped}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.paccApprovedPoints}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs font-bold">
                          {summary.totalApprovedPoints}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.finalizedSapOutOf5 !== null
                            ? `${summary.finalizedSapOutOf5} / 5`
                            : `Pending (${summary.computedSapOutOf5}/5)`}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPrintStudentRoll(student.rollNo)}
                            className="h-7 gap-1 text-[11px]"
                          >
                            <Printer className="h-3 w-3" />
                            A4 Report
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 2: Submissions, PaCC Oversight & Exceptional Corrections */}
          <TabsContent value="submissions" className="space-y-4">
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
              <strong className="text-foreground">PaCC Governance Rule:</strong> Category 9
              (PaCC) submissions have no automatic scoring rubric and are awarded manually by the
              assigned Mentor. Admin exceptional corrections require a mandatory audit reason and
              are permanently logged.
            </div>

            <Card>
              <CardHeader className="space-y-2 pb-3">
                <CardTitle className="text-base">
                  Cross-Batch Submissions ({filteredSubmissions.length})
                </CardTitle>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ID, roll, name, event..."
                    className="h-8 text-xs"
                  />
                  <select
                    value={String(catFilter)}
                    onChange={(e) =>
                      setCatFilter(
                        e.target.value === "All"
                          ? "All"
                          : (Number(e.target.value) as SapCategoryNumber)
                      )
                    }
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Categories (1–9)</option>
                    {SAP_CATEGORIES.map((c) => (
                      <option key={c.categoryNumber} value={String(c.categoryNumber)}>
                        {c.categoryNumber}. {c.shortTitle}
                      </option>
                    ))}
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(
                        e.target.value as "All" | SapSubmission["status"]
                      )
                    }
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="CLARIFICATION_REQUESTED">Clarification Requested</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                  <select
                    value={batchFilter}
                    onChange={(e) => setBatchFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Batches</option>
                    {Array.from(new Set(allStudents.map((s) => s.batchCode))).map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {filteredSubmissions.map((sub) => (
                  <div
                    key={sub.id}
                    className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-primary">{sub.id}</span>
                          <span className="font-semibold text-foreground">
                            {sub.studentName} ({sub.studentRoll}) · {sub.batchCode}
                          </span>
                          <Badge
                            variant={
                              sub.status === "APPROVED"
                                ? "success"
                                : sub.status === "REJECTED"
                                  ? "destructive"
                                  : "warning"
                            }
                            className="text-[10px]"
                          >
                            {sub.status}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {sub.eventTitle} · Cat {sub.categoryNumber} ({sub.academicYear} Sem{" "}
                          {sub.semesterNumber}) · Claimed: {sub.claimedPoints} · Awarded:{" "}
                          {sub.mentorReview?.awardedPoints ?? 0}
                        </div>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!canGovernSap}
                        onClick={() => {
                          setExceptionalTarget(sub);
                          setExcStatus(sub.status === "REJECTED" ? "REJECTED" : "APPROVED");
                          setExcPoints(String(sub.mentorReview?.awardedPoints ?? sub.claimedPoints));
                          setExcReason("");
                        }}
                        className="h-7 gap-1 text-[11px]"
                      >
                        <ShieldAlert className="h-3 w-3" />
                        Exceptional Correction
                      </Button>
                    </div>

                    <DocumentInlineDownloadTrigger
                      doc={{
                        name: sub.evidence.fileName,
                        url: sub.evidence.fileUrl ?? null,
                        subtitle: `${sub.id} · Evidence`,
                      }}
                      onPreview={setPreviewDoc}
                    />
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: Configurable Scoring Rules for Categories 1-8 (Never PaCC) */}
          <TabsContent value="rules">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Settings2 className="h-4 w-4 text-primary" />
                  Official Scoring Configuration — Categories 1–8 (PaCC Excluded / Manual)
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-16 text-center">Cat</TableHead>
                      <TableHead>Group</TableHead>
                      <TableHead>Criterion / Level</TableHead>
                      <TableHead className="text-center">Points</TableHead>
                      {!isLiveSupabase && <TableHead className="text-right">Action</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {effectiveScoringRules.map((rule) => (
                      <TableRow key={rule.id}>
                        <TableCell className="text-center font-mono text-xs font-semibold">
                          {rule.categoryNumber}
                        </TableCell>
                        <TableCell className="text-xs">{rule.groupLabel}</TableCell>
                        <TableCell className="text-xs">{rule.optionLabel}</TableCell>
                        <TableCell className="text-center font-mono text-xs font-bold text-primary">
                          {rule.points}
                        </TableCell>
                        {!isLiveSupabase && (
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!canMutate}
                              onClick={() => {
                                setRuleTarget({
                                  id: rule.id,
                                  label: `${rule.groupLabel} — ${rule.optionLabel}`,
                                  points: rule.points,
                                });
                                setRulePtsInput(String(rule.points));
                                setRuleAuditReason("");
                              }}
                              className="h-7 text-[11px]"
                            >
                              Edit Points
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 4: Immutable SAP Audit Trail */}
          <TabsContent value="audit">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Immutable SAP Audit Log ({sapState?.auditLogs.length ?? 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Timestamp</TableHead>
                      <TableHead>Actor</TableHead>
                      <TableHead>Action</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Reason</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(sapState?.auditLogs ?? []).map((log) => (
                      <TableRow key={log.id}>
                        <TableCell className="whitespace-nowrap font-mono text-[11px]">
                          {log.timestamp.slice(0, 16).replace("T", " ")}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {log.actorId} ({log.actorRole})
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {log.action}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-primary">
                          {log.targetId}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {log.reason}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Lifecycle Confirmation Modal */}
        <Dialog
          open={Boolean(lifecycleTarget)}
          onOpenChange={(o) => !o && setLifecycleTarget(null)}
          title={
            lifecycleTarget
              ? `${lifecycleTarget.targetStatus} — Semester ${lifecycleTarget.sem.semesterNumber}`
              : "Semester Action"
          }
          description="Provide a mandatory institutional audit reason. Finalizing requires all Pending/Clarification submissions to be resolved."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLifecycleTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" form="admin-sap-lifecycle-form" size="sm" disabled={!canGovernSap || liveBusy}>
                {liveBusy ? "Updating..." : `Confirm ${lifecycleTarget?.targetStatus}`}
              </Button>
            </>
          }
        >
          <form
            id="admin-sap-lifecycle-form"
            onSubmit={(e) => void confirmLifecycleChange(e)}
            className="space-y-3 text-xs"
          >
            <Label className="text-xs">Mandatory Audit Reason *</Label>
            <Textarea
              value={lifecycleReason}
              onChange={(e) => setLifecycleReason(e.target.value)}
              placeholder="Enter institutional authorization reason..."
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        {/* Exceptional Correction Modal */}
        <Dialog
          open={Boolean(exceptionalTarget)}
          onOpenChange={(o) => !o && setExceptionalTarget(null)}
          title={
            exceptionalTarget
              ? `Exceptional SAP Correction — ${exceptionalTarget.id}`
              : "Exceptional Correction"
          }
          description="Overrides submission status or awarded points even on locked/finalized semesters with permanent audit trail."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setExceptionalTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" form="admin-sap-exc-form" size="sm" variant="destructive" disabled={!canGovernSap || liveBusy}>
                {liveBusy ? "Applying..." : "Apply Correction"}
              </Button>
            </>
          }
        >
          <form
            id="admin-sap-exc-form"
            onSubmit={(e) => void confirmExceptionalCorrection(e)}
            className="space-y-3 text-xs"
          >
            <div>
              <Label className="text-xs">Target Status *</Label>
              <select
                value={excStatus}
                onChange={(e) => setExcStatus(e.target.value as "APPROVED" | "REJECTED")}
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
              >
                <option value="APPROVED">APPROVED</option>
                <option value="REJECTED">REJECTED</option>
              </select>
            </div>
            {excStatus === "APPROVED" && (
              <div>
                <Label className="text-xs">Final Awarded Points *</Label>
                <Input
                  type="number"
                  min={0}
                  value={excPoints}
                  onChange={(e) => setExcPoints(e.target.value)}
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
            )}
            <div>
              <Label className="text-xs">Mandatory Audit Reason *</Label>
              <Textarea
                value={excReason}
                onChange={(e) => setExcReason(e.target.value)}
                required
                className="text-xs"
              />
            </div>
          </form>
        </Dialog>

        {/* Rule Update Modal */}
        <Dialog
          open={Boolean(ruleTarget)}
          onOpenChange={(o) => !o && setRuleTarget(null)}
          title={ruleTarget ? `Edit SAP Rule Points (${ruleTarget.id})` : "Edit Rule"}
          description={ruleTarget?.label}
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setRuleTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" form="admin-sap-rule-form" size="sm" disabled={!canMutate}>
                Save Rule
              </Button>
            </>
          }
        >
          <form id="admin-sap-rule-form" onSubmit={confirmRuleUpdate} className="space-y-3 text-xs">
            <div>
              <Label className="text-xs">Updated Points *</Label>
              <Input
                type="number"
                min={0}
                value={rulePtsInput}
                onChange={(e) => setRulePtsInput(e.target.value)}
                className="mt-1 h-9 text-xs"
                required
              />
            </div>
            <div>
              <Label className="text-xs">Mandatory Audit Reason *</Label>
              <Textarea
                value={ruleAuditReason}
                onChange={(e) => setRuleAuditReason(e.target.value)}
                required
                className="text-xs"
              />
            </div>
          </form>
        </Dialog>

        {/* Admin A4 Print Preview Modal */}
        <Dialog
          open={Boolean(printTarget)}
          onOpenChange={(o) => !o && setPrintStudentRoll(null)}
          title={
            printTarget
              ? `SAP A4 Print Report — ${printTarget.student.name} (${printTarget.student.rollNo})`
              : "SAP Report"
          }
          maxWidthClass="max-w-5xl"
          footer={
            <Button type="button" variant="outline" size="sm" onClick={() => setPrintStudentRoll(null)}>
              Close Preview
            </Button>
          }
        >
          {printTarget && (
            <div className="max-h-[75vh] overflow-y-auto pr-1">
              <SapPrintReportView
                student={{
                  studentId: printTarget.student.id,
                  name: printTarget.student.name,
                  rollNo: printTarget.student.rollNo,
                  regNo: printTarget.student.regNo,
                  yearLabel: deriveYearLabel(printTarget.summary.semesterNumber),
                  classSection: printTarget.student.classSection,
                  department: printTarget.student.department,
                  academicYears: printTarget.student.academicYears,
                  batchNo: printTarget.student.batchCode,
                  mentorName: printTarget.student.mentorName,
                  mentorCode: printTarget.student.mentorCode,
                  photoUrl:
                    !isLiveSupabase && printTarget.student.rollNo === "22CSE048"
                      ? getResolvedStudentProfile().photoUrl
                      : null,
                }}
                summary={printTarget.summary}
                submissions={effectiveSubmissions}
                scoringRules={effectiveScoringRules}
              />
            </div>
          )}
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
