import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  FileCheck2,
  History,
  Layers,
  MessageSquarePlus,
  Plus,
  PlusCircle,
  Target,
  Trash2,
  TrendingDown,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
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
import {
  calculateCaPercent,
  calculateSubjectCatSummary,
  calculateSubjectRankingScore,
  extractCatCellValue,
  getSgiGradeLabel,
  getSubjectGradePoint,
} from "@/domain/sgiRules";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { normalizeCatScoreTo100 } from "@/domain/sgiRules";
import { PerformanceTrendChart } from "@/features/student/dashboard/components/PerformanceTrendChart";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { useMockAuth } from "@/context/MockAuthContext";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  HistoricalAcademicResultsPanel,
  buildHistoricalAcademicEntries,
} from "@/features/shared/HistoricalAcademicResultsPanel";
import type { StudentSemesterDocumentRecord } from "@/services/academicDocumentService";
import { fetchLiveStudentAcademicsOverview } from "@/services/liveStudentPortalService";
import {
  supabaseSemesterWorkflowApi,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import { studentPortalService } from "@/services/studentPortalService";
import type { ApprovalItem, MarkCellValue, SemesterRecord } from "@/types/sgi";

function formatMarkCell(val: MarkCellValue, normalizeTo100 = false): { label: string; tone: string } {
  switch (val.state) {
    case "published":
      return {
        label: normalizeTo100
          ? `${normalizeCatScoreTo100(val.score, val.maxScore)}/100`
          : `${val.score}/${val.maxScore}`,
        tone: "text-foreground font-semibold",
      };
    case "absent":
      return { label: "AB (Absent)", tone: "text-destructive font-semibold" };
    case "nil":
      return { label: "NIL (Excluded)", tone: "text-muted-foreground" };
    case "not_attempted":
      return { label: "Not Attempted", tone: "text-amber-600 dark:text-amber-400" };
    case "not_applicable":
      return { label: "N/A", tone: "text-muted-foreground/70" };
    case "not_published":
      return { label: "Not Published", tone: "text-muted-foreground italic" };
  }
}

function getSemesterStatusVariant(status: SemesterRecord["status"]) {
  switch (status) {
    case "Finalized":
      return "success";
    case "Completed":
      return "default";
    case "In Progress":
      return "warning";
    case "Upcoming":
      return "outline";
  }
}

type StudentAcademicsPageData = Awaited<
  ReturnType<typeof fetchLiveStudentAcademicsOverview>
> & {
  manageableWorkflows: LiveManageableWorkflowItem[];
  studentDocs: StudentSemesterDocumentRecord[];
};

export function AcademicsPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const canMutate = canMutatePreviewModule(session);
  const { data, loading, error, reload } = usePortalQuery<StudentAcademicsPageData | null>(async () => {
    if (isLiveSupabase) {
      const [overview, manageableWorkflows, studentDocs] = await Promise.all([
        fetchLiveStudentAcademicsOverview(session),
        session?.userId
          ? supabaseSemesterWorkflowApi
              .fetchManageableWorkflows({ studentId: session.userId })
              .catch(() => [] as LiveManageableWorkflowItem[])
          : Promise.resolve([] as LiveManageableWorkflowItem[]),
        session?.userId
          ? supabaseSemesterWorkflowApi
              .fetchStudentSemesterDocuments(session.userId)
              .catch(() => [] as StudentSemesterDocumentRecord[])
          : Promise.resolve([] as StudentSemesterDocumentRecord[]),
      ]);
      return {
        ...overview,
        manageableWorkflows,
        studentDocs,
      };
    }
    if (!canMutate) {
      return null;
    }
    const mock = await studentPortalService.fetchAcademicsData();
    return {
      ...mock,
      assignedMentorName: null,
      assignedMentorCode: session?.mentorCode ?? null,
      batchNo: undefined,
      openBatchSemesters: [],
      manageableWorkflows: [] as LiveManageableWorkflowItem[],
      studentDocs: [] as StudentSemesterDocumentRecord[],
    };
  }, [isLiveSupabase, canMutate, session?.userId]);
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = React.useState(() => {
    const requested = searchParams.get("tab");
    return requested === "history" ||
      requested === "cat" ||
      requested === "analytics" ||
      requested === "approvals"
      ? requested
      : "semesters";
  });
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [approvalFilter, setApprovalFilter] = React.useState<string>("all");
  const [approvalSemFilter, setApprovalSemFilter] = React.useState<string>("all");
  const [yearFilter, setYearFilter] = React.useState<string>("all");
  const [localSemesters, setLocalSemesters] = React.useState<SemesterRecord[] | null>(null);
  const [localApprovals, setLocalApprovals] = React.useState<ApprovalItem[] | null>(null);
  const [actionToast, setActionToast] = React.useState("");

  // Add Semester modal
  const [addSemOpen, setAddSemOpen] = React.useState(false);
  const [newSemNo, setNewSemNo] = React.useState("5");
  const [newSemAy, setNewSemAy] = React.useState("2026-2027");
  const [newSemMentorId, setNewSemMentorId] = React.useState(session?.mentorCode ?? "");
  const [newSemRemarks, setNewSemRemarks] = React.useState("");
  const [mentorVerifyMsg, setMentorVerifyMsg] = React.useState("");
  const [registerBusy, setRegisterBusy] = React.useState(false);
  const [registerErr, setRegisterErr] = React.useState("");
  const [catalogNotice, setCatalogNotice] = React.useState("");
  const [catalogLoading, setCatalogLoading] = React.useState(false);
  const [newSubjects, setNewSubjects] = React.useState<
    Array<{
      name: string;
      shortName?: string;
      code: string;
      credits: string;
      subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
      internal: "yes" | "no";
      fromCatalog?: boolean;
    }>
  >([{ name: "", code: "", credits: "3", subjectType: "Theory", internal: "yes", fromCatalog: false }]);

  // Delete semester & delete pending approval confirmations
  const [deleteSemTarget, setDeleteSemTarget] = React.useState<SemesterRecord | null>(null);
  const [deleteApprovalTarget, setDeleteApprovalTarget] = React.useState<ApprovalItem | null>(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionErr, setActionErr] = React.useState("");

  // Correction modal
  const [correctionOpen, setCorrectionOpen] = React.useState(false);
  const [correctionType, setCorrectionType] = React.useState("CAT / CA Clarification");
  const [correctionSem, setCorrectionSem] = React.useState("5");
  const [correctionRemarks, setCorrectionRemarks] = React.useState("");

  React.useEffect(() => {
    if (data) {
      setLocalSemesters(data.semesters);
      setLocalApprovals(data.approvals);
      if (data.assignedMentorCode) {
        setNewSemMentorId((prev) => prev || data.assignedMentorCode || "");
      }
      if (isLiveSupabase && data.openBatchSemesters && data.openBatchSemesters.length > 0) {
        const firstOpen = data.openBatchSemesters[0];
        setNewSemNo(String(firstOpen.semesterNo));
        setNewSemAy(firstOpen.academicYearLabel);
      }
    }
  }, [data, isLiveSupabase]);

  React.useEffect(() => {
    if (!addSemOpen || !isLiveSupabase) return;
    const semInt = Number.parseInt(newSemNo, 10);
    if (!Number.isFinite(semInt) || semInt < 1 || semInt > 8) return;
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogNotice("");
    supabaseSemesterWorkflowApi
      .fetchCatalogSubjectsForStudent({
        department: session?.department,
        batchNo: session?.batch,
        semesterNo: semInt,
      })
      .then((catalog) => {
        if (cancelled) return;
        if (catalog.length > 0) {
          setNewSubjects(
            catalog.map((c) => ({
              code: c.code,
              name: c.fullName,
              shortName: c.shortName,
              credits: String(c.credits),
              subjectType: c.subjectType,
              internal: c.isInternal ? "yes" : "no",
              fromCatalog: true,
            }))
          );
          setCatalogNotice(
            `Loaded ${catalog.length} curriculum subject(s) for Semester ${semInt} with Admin-fixed INTERNAL / NON INTERNAL settings.`
          );
        } else {
          setNewSubjects([
            { name: "", code: "", credits: "3", subjectType: "Theory", internal: "yes", fromCatalog: false },
          ]);
          setCatalogNotice(
            `No pre-configured curriculum subjects matched Semester ${semInt}. Enter your subjects below to include them in the Mentor approval request.`
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNewSubjects([
            { name: "", code: "", credits: "3", subjectType: "Theory", internal: "yes" },
          ]);
          setCatalogNotice("Enter your Semester subjects below before submitting for Mentor approval.");
        }
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [addSemOpen, newSemNo, isLiveSupabase, session?.department, session?.batch]);

  const historicalEntries = React.useMemo(() => {
    const workflows = data?.manageableWorkflows ?? [];
    const docs = data?.studentDocs ?? [];
    if (workflows.length === 0 && docs.length === 0) return [];
    return buildHistoricalAcademicEntries({
      workflows,
      documents: docs,
    });
  }, [data?.manageableWorkflows, data?.studentDocs]);

  const showToast = (msg: string) => {
    setActionErr("");
    setActionToast(msg);
    window.setTimeout(() => setActionToast(""), 4000);
  };

  if (loading) {
    return (
      <AppShell title="Academics" subtitle="Loading academic records...">
        <Skeleton className="h-96 rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="Academics">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell title="Academics">
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified student account to inspect your live semester workflows, CAT marks, SGI scores, and approvals."
        />
      </AppShell>
    );
  }

  const semesters = localSemesters ?? data.semesters;
  const { trends, catSummaries } = data;
  const approvalsList = localApprovals ?? data.approvals;
  const currentSem: SemesterRecord | null =
    semesters.find((s) => s.status === "In Progress") ??
    semesters[semesters.length - 1] ??
    null;
  const kpiGpaSem: SemesterRecord | null =
    (currentSem?.gpa !== null && currentSem?.gpa !== undefined && currentSem.gpa > 0
      ? currentSem
      : null) ??
    [...semesters]
      .reverse()
      .find((s) => s.gpa !== null && s.gpa !== undefined && s.gpa > 0) ??
    (currentSem?.gpa !== null && currentSem?.gpa !== undefined ? currentSem : null) ??
    [...semesters].reverse().find((s) => s.gpa !== null && s.gpa !== undefined) ??
    null;
  const kpiCgpaSem: SemesterRecord | null =
    (currentSem?.cgpa !== null && currentSem?.cgpa !== undefined && currentSem.cgpa > 0
      ? currentSem
      : null) ??
    [...semesters]
      .reverse()
      .find((s) => s.cgpa !== null && s.cgpa !== undefined && s.cgpa > 0) ??
    (currentSem?.cgpa !== null && currentSem?.cgpa !== undefined ? currentSem : null) ??
    [...semesters].reverse().find((s) => s.cgpa !== null && s.cgpa !== undefined) ??
    null;
  const kpiSgiSem: SemesterRecord | null =
    (currentSem?.sgiScore !== null && currentSem?.sgiScore !== undefined ? currentSem : null) ??
    [...semesters]
      .reverse()
      .find((s) => s.sgiScore !== null && s.sgiScore !== undefined) ??
    null;
  const earnedCredits = semesters.reduce((sum, s) => sum + s.earnedCredits, 0);
  const plannedProgrammeCredits = semesters.reduce((sum, s) => sum + s.plannedCredits, 0);
  const creditProgressPct =
    plannedProgrammeCredits > 0 ? Math.round((earnedCredits / plannedProgrammeCredits) * 100) : 0;

  const academicYears = Array.from(new Set(semesters.map((s) => s.academicYear)));
  const visibleSemesters =
    yearFilter === "all"
      ? semesters
      : semesters.filter((s) => s.academicYear === yearFilter);

  const activeSubjectsForCat = (currentSem?.subjects ?? []).filter((s) => s.isInternal);
  const catChartData = activeSubjectsForCat.map((s) => ({
    code: s.code,
    CAT1: s.cat1.state === "published" ? normalizeCatScoreTo100(s.cat1.score, s.cat1.maxScore) : null,
    CAT2: s.cat2.state === "published" ? normalizeCatScoreTo100(s.cat2.score, s.cat2.maxScore) : null,
    CAT3: s.cat3.state === "published" ? normalizeCatScoreTo100(s.cat3.score, s.cat3.maxScore) : null,
  }));

  // Analytics highlights & charts
  const scoredTrends = trends.filter((t) => typeof t.sgi === "number" && t.sgi >= 0);
  const bestSem = [...scoredTrends].sort((a, b) => b.sgi - a.sgi)[0];
  const worstSem = [...scoredTrends].sort((a, b) => a.sgi - b.sgi)[0];
  const lowAttendanceSems = trends.filter((t) => t.attendancePct < 80);

  const chartSem =
    (currentSem?.subjects.some((s) => s.finalCa.state === "published")
      ? currentSem
      : null) ??
    kpiSgiSem ??
    currentSem;

  const analyticsSubjectRows = (chartSem?.subjects ?? [])
    .filter((s) => s.isInternal && s.finalCa.state === "published")
    .map((s) => {
      const c1 = extractCatCellValue(s.cat1);
      const c2 = extractCatCellValue(s.cat2);
      const c3 = extractCatCellValue(s.cat3);
      const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
        cat1Max: c1.maxScore,
        cat2Max: c2.maxScore,
        cat3Max: c3.maxScore,
      });
      const caPct =
        s.finalCa.state === "published" &&
        s.finalCa.maxScore > 0 &&
        s.finalCa.score >= 0 &&
        s.finalCa.score <= s.finalCa.maxScore
          ? calculateCaPercent(s.finalCa.score, s.finalCa.maxScore)
          : 0;
      const catAvg = catSummary.percentage ?? 0;
      const gp = getSubjectGradePoint(s.grade);
      return {
        code: s.code,
        name: s.name,
        catAvg,
        caPct,
        composite:
          gp !== null && catSummary.conducted > 0 && catSummary.percentage !== null && s.credits > 0
            ? calculateSubjectRankingScore(gp, catAvg, caPct)
            : calculateSubjectRankingScore(gp ?? 0, catAvg, caPct),
      };
    });

  const rankedAllSemSubjects = semesters
    .filter((sem) => sem.sgiScore !== null && sem.approvalStatus === "Approved")
    .flatMap((sem) =>
      sem.subjects.map((s) => {
        const c1 = extractCatCellValue(s.cat1);
        const c2 = extractCatCellValue(s.cat2);
        const c3 = extractCatCellValue(s.cat3);
        const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
          cat1Max: c1.maxScore,
          cat2Max: c2.maxScore,
          cat3Max: c3.maxScore,
        });
        const caPct =
          s.finalCa.state === "published" &&
          s.finalCa.maxScore > 0 &&
          s.finalCa.score >= 0 &&
          s.finalCa.score <= s.finalCa.maxScore
            ? calculateCaPercent(s.finalCa.score, s.finalCa.maxScore)
            : null;
        const avgCat =
          s.isInternal && catSummary.conducted > 0 ? catSummary.percentage : null;
        const gp = getSubjectGradePoint(s.grade);
        if (s.credits <= 0 || avgCat === null || caPct === null || gp === null) {
          return null;
        }
        return {
          semNo: sem.semesterNumber,
          code: s.code,
          name: s.shortName || s.name,
          avgCat,
          caPct,
          gp,
          composite: calculateSubjectRankingScore(gp, avgCat, caPct),
        };
      })
    )
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort(
      (a, b) =>
        b.composite - a.composite ||
        b.caPct - a.caPct ||
        b.avgCat - a.avgCat ||
        a.semNo - b.semNo
    );

  const bestSubject = rankedAllSemSubjects[0];
  const needsFocusSubject = rankedAllSemSubjects[rankedAllSemSubjects.length - 1];

  const filteredApprovals = approvalsList.filter((a) => {
    if (approvalFilter !== "all" && a.status !== approvalFilter) return false;
    if (approvalSemFilter !== "all" && String(a.semester) !== approvalSemFilter) return false;
    return true;
  });

  const openBatchSemesters = data.openBatchSemesters ?? [];
  const hasLiveOpenSemesterGate =
    isLiveSupabase && data.openBatchSemesters !== undefined;
  const canSubmitLiveRegistration =
    !hasLiveOpenSemesterGate || openBatchSemesters.length > 0;

  const handleAddSemesterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisterErr("");
    if (isLiveSupabase) {
      if (hasLiveOpenSemesterGate && openBatchSemesters.length === 0) {
        setRegisterErr(
          `No OPEN semester has been created by Admin for batch "${data.batchNo ?? "Unassigned"}". SGI semester registration is disabled until Admin creates and opens a semester.`
        );
        return;
      }
      const semInt = Number.parseInt(newSemNo, 10) || 1;
      if (
        hasLiveOpenSemesterGate &&
        !openBatchSemesters.some((s) => s.semesterNo === semInt)
      ) {
        setRegisterErr(
          `Semester ${semInt} is not created and OPEN for your batch. Select an OPEN semester first.`
        );
        return;
      }
      const nonEmptyRows = newSubjects.filter((s) => s.name.trim() || s.code.trim());
      if (nonEmptyRows.length === 0) {
        setRegisterErr("Add at least one semester subject (Code & Name) before submitting registration.");
        return;
      }
      const seenCodes = new Set<string>();
      const preparedSubjects: Array<{
        code: string;
        fullName: string;
        shortName: string;
        subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
        credits: number;
        isInternal: boolean;
      }> = [];
      for (const row of nonEmptyRows) {
        const code = row.code.trim().toUpperCase();
        const fullName = row.name.trim();
        const credits = Number.parseInt(row.credits, 10);
        if (!code || !fullName) {
          setRegisterErr("Every subject row must include both Subject Code and Subject Name.");
          return;
        }
        if (seenCodes.has(code)) {
          setRegisterErr(`Duplicate subject code "${code}" found. Keep each subject code unique.`);
          return;
        }
        if (!Number.isFinite(credits) || credits < 0 || credits > 10) {
          setRegisterErr(`Credits for ${code} must be between 0 and 10.`);
          return;
        }
        seenCodes.add(code);
        preparedSubjects.push({
          code,
          fullName,
          shortName: (row.shortName?.trim() || fullName).slice(0, 16),
          subjectType: row.subjectType,
          credits,
          isInternal: row.internal === "yes",
        });
      }
      setRegisterBusy(true);
      try {
        await supabaseSemesterWorkflowApi.registerSemester(
          semInt,
          newSemAy.trim() || "2026-2027",
          newSemRemarks.trim() || undefined,
          preparedSubjects
        );
        setAddSemOpen(false);
        setNewSemRemarks("");
        showToast(
          `Semester ${semInt} registered with ${preparedSubjects.length} subject(s) and sent for Mentor approval.`
        );
        await reload();
      } catch (err) {
        setRegisterErr(err instanceof Error ? err.message : "Failed to register semester.");
      } finally {
        setRegisterBusy(false);
      }
      return;
    }
    if (!canMutate) {
      showToast("Semester registration requires an active Supabase student session.");
      return;
    }
    const validSubs = newSubjects.filter((s) => s.name.trim() && s.code.trim());
    if (validSubs.length === 0) return;
    const semInt = Number.parseInt(newSemNo, 10) || 6;
    const req: ApprovalItem = {
      id: `APR-${515 + approvalsList.length}`,
      type: "Semester Registration",
      semester: semInt,
      submittedAt: "Local Preview",
      status: "pending",
      reviewer: data.assignedMentorName ?? "Assigned Mentor",
      remarks: `Sem ${semInt} registration (${validSubs.length} subjects) sent to ${newSemMentorId}`,
    };
    setLocalApprovals([req, ...approvalsList]);
    setAddSemOpen(false);
    setNewSubjects([{ name: "", code: "", credits: "3", subjectType: "Theory", internal: "yes" }]);
    showToast(`Semester ${semInt} Registration submitted for mentor approval (Local Preview).`);
  };

  const handleDeleteSemesterConfirm = async () => {
    if (!deleteSemTarget || actionBusy) return;
    if (isLiveSupabase) {
      setActionErr("");
      setActionBusy(true);
      try {
        await supabaseSemesterWorkflowApi.deleteUnapprovedSemesterWorkflow(deleteSemTarget.id);
        const semNo = deleteSemTarget.semesterNumber;
        setDeleteSemTarget(null);
        await reload();
        showToast(`Deleted unstarted Semester ${semNo} registration.`);
      } catch (err) {
        setActionErr(
          err instanceof Error ? err.message : "Unable to delete semester registration."
        );
        setDeleteSemTarget(null);
      } finally {
        setActionBusy(false);
      }
      return;
    }
    if (!canMutate) return;
    setLocalSemesters(semesters.filter((s) => s.id !== deleteSemTarget.id));
    showToast(`Removed unstarted Semester ${deleteSemTarget.semesterNumber} from local preview.`);
    setDeleteSemTarget(null);
  };

  const handleDeletePendingApproval = async () => {
    if (!deleteApprovalTarget || actionBusy) return;
    if (isLiveSupabase) {
      setActionErr("");
      setActionBusy(true);
      try {
        await supabaseSemesterWorkflowApi.withdrawApproval(
          deleteApprovalTarget.id,
          "Withdrawn by student"
        );
        const shortId = deleteApprovalTarget.id.slice(0, 8).toUpperCase();
        setDeleteApprovalTarget(null);
        await reload();
        showToast(`Pending approval ${shortId} withdrawn.`);
      } catch (err) {
        setActionErr(
          err instanceof Error ? err.message : "Unable to withdraw pending approval."
        );
        setDeleteApprovalTarget(null);
      } finally {
        setActionBusy(false);
      }
      return;
    }
    if (!canMutate) return;
    setLocalApprovals(approvalsList.filter((a) => a.id !== deleteApprovalTarget.id));
    showToast(`Deleted pending approval ${deleteApprovalTarget.id}.`);
    setDeleteApprovalTarget(null);
  };

  const handleSubmitCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate || !correctionRemarks.trim()) return;
    const nextItem: ApprovalItem = {
      id: `APR-${520 + approvalsList.length}`,
      type: correctionType,
      semester: Number.parseInt(correctionSem, 10) || 5,
      submittedAt: "Local Preview",
      status: "pending",
      reviewer: data.assignedMentorName ?? "Assigned Mentor",
      remarks: correctionRemarks.trim(),
    };
    setLocalApprovals([nextItem, ...approvalsList]);
    setCorrectionRemarks("");
    setCorrectionOpen(false);
    showToast("Local preview correction request queued under Academic Approvals.");
  };

  return (
    <AppShell
      title="Academics"
      subtitle={
        isLiveSupabase
          ? "8-Semester Programme, CAT Marks, Analytics & Live Workflow Approvals"
          : "8-Semester Programme, Add Semester, CAT, Analytics & Approvals · Local Preview"
      }
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Academics" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && canMutate && (
          <ReadOnlyPreviewBanner moduleName="8-Semester Directory & Analytics (Local Preview)" />
        )}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label={
              kpiGpaSem
                ? currentSem && kpiGpaSem.semesterNumber !== currentSem.semesterNumber
                  ? `Last Sem SGPA (Sem ${kpiGpaSem.semesterNumber})`
                  : `Sem ${kpiGpaSem.semesterNumber} SGPA`
                : currentSem
                  ? `Sem ${currentSem.semesterNumber} SGPA`
                  : "Current SGPA"
            }
            value={
              kpiGpaSem?.gpa !== null && kpiGpaSem?.gpa !== undefined
                ? kpiGpaSem.gpa.toFixed(2)
                : "—"
            }
            subtext={
              kpiGpaSem
                ? `AY ${kpiGpaSem.academicYear}`
                : currentSem
                  ? `AY ${currentSem.academicYear}`
                  : "No semester registered yet"
            }
            badgeText={kpiGpaSem?.status ?? currentSem?.status ?? "Not Started"}
            badgeTone="neutral"
            icon={BookOpen}
          />
          <KpiCard
            label="Cumulative CGPA"
            value={
              kpiCgpaSem?.cgpa !== null && kpiCgpaSem?.cgpa !== undefined
                ? kpiCgpaSem.cgpa.toFixed(2)
                : "—"
            }
            subtext={
              kpiCgpaSem
                ? `As of Semester ${kpiCgpaSem.semesterNumber}`
                : "Institutional standing"
            }
            badgeText="Out of 10"
            badgeTone="positive"
            icon={FileCheck2}
          />
          <KpiCard
            label="Latest SGI Snapshot"
            value={
              kpiSgiSem?.sgiScore !== null && kpiSgiSem?.sgiScore !== undefined
                ? kpiSgiSem.sgiScore.toFixed(2)
                : "—"
            }
            subtext={
              kpiSgiSem?.sgiScore !== null && kpiSgiSem?.sgiScore !== undefined
                ? `Sem ${kpiSgiSem.semesterNumber} · ${getSgiGradeLabel(kpiSgiSem.sgiScore)}`
                : "Pending / Not Finalized"
            }
            badgeText="SGI History"
            badgeTone="positive"
            icon={CheckCircle2}
            to="/sgi-growth"
          />
          <KpiCard
            label="Programme Credits"
            value={`${earnedCredits} / ${plannedProgrammeCredits}`}
            subtext={`${creditProgressPct}% of 8-sem credit plan`}
            badgeText="Sem 1–8 Plan"
            badgeTone="neutral"
            icon={Layers}
          />
        </section>

        {actionToast && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {actionToast}
          </div>
        )}
        {actionErr && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive">
            {actionErr}
          </div>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="flex-wrap">
              <TabsTrigger value="semesters">Semesters (1–8)</TabsTrigger>
              <TabsTrigger value="cat">CAT Performance</TabsTrigger>
              <TabsTrigger value="analytics">All-Sem Analytics</TabsTrigger>
              <TabsTrigger value="approvals">Approvals ({approvalsList.length})</TabsTrigger>
              <TabsTrigger value="history" className="gap-1.5">
                <History className="h-3.5 w-3.5" />
                Historical Results &amp; Archive ({historicalEntries.length})
              </TabsTrigger>
            </TabsList>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="gap-1.5 text-xs" onClick={() => setAddSemOpen(true)}>
                <PlusCircle className="h-3.5 w-3.5" />
                Add Semester
              </Button>
              {!isLiveSupabase && (
                <Button type="button" variant="outline" size="sm" className="gap-1.5 text-xs" onClick={() => setCorrectionOpen(true)}>
                  <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                  Correction
                </Button>
              )}
              {isLiveSupabase && (
                <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                  <Link to="/about">
                    <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                    Request Support
                  </Link>
                </Button>
              )}
            </div>
          </div>

          {/* TAB 1: All Semesters */}
          <TabsContent value="semesters" className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Academic Year:</span>
                <select
                  aria-label="Filter semesters by academic year"
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs text-foreground"
                >
                  <option value="all">All Academic Years</option>
                  {academicYears.map((yr) => (
                    <option key={yr} value={yr}>{yr}</option>
                  ))}
                </select>
              </div>
            </div>

            {visibleSemesters.length === 0 ? (
              <div className="space-y-4">
                {hasLiveOpenSemesterGate && openBatchSemesters.length === 0 ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <strong>Semester Prerequisite Required:</strong> Admin has not created and opened a semester for batch{" "}
                    <span className="font-mono font-semibold">{data.batchNo || "Unassigned"}</span> yet. Students cannot submit SGI semester registration requests until an institutional semester is created and marked <strong>OPEN</strong>.
                  </div>
                ) : (
                  <>
                    <EmptyState
                      title="No Registered Semesters Yet"
                      description="Click Add Semester above or select an OPEN Semester below to submit your semester registration for Mentor approval."
                    />
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {(hasLiveOpenSemesterGate
                        ? openBatchSemesters.map((s) => s.semesterNo)
                        : [1, 2, 3, 4, 5, 6, 7, 8]
                      ).map((semNo) => (
                        <Button key={semNo} asChild variant="outline" size="sm" className="justify-between text-xs">
                          <Link to={`/academics/semester/${semNo}`}>
                            <span>Semester {semNo}</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </Button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {visibleSemesters.map((sem) => {
                const canDelete = sem.status === "Upcoming";
                return (
                  <Card key={sem.id} className="flex flex-col justify-between transition-all hover:border-primary/40 hover:shadow-sm">
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="text-base">Semester {sem.semesterNumber}</CardTitle>
                        <Badge variant={getSemesterStatusVariant(sem.status)} className="text-[10px]">
                          {sem.status}
                        </Badge>
                      </div>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        AY {sem.academicYear}
                      </p>
                    </CardHeader>
                    <CardContent className="space-y-3 pt-1">
                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-2.5 text-center">
                        <div>
                          <div className="text-[10px] text-muted-foreground">GPA</div>
                          <div className="font-mono text-sm font-bold">{sem.gpa !== null ? sem.gpa.toFixed(2) : "—"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">CGPA</div>
                          <div className="font-mono text-sm font-bold">{sem.cgpa !== null ? sem.cgpa.toFixed(2) : "—"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">SGI</div>
                          <div className="font-mono text-sm font-bold text-primary">{sem.sgiScore !== null ? sem.sgiScore.toFixed(2) : "—"}</div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Cr: {sem.earnedCredits}/{sem.plannedCredits}</span>
                        <span>Att: {sem.attendancePct !== null ? `${sem.attendancePct}%` : "Pending"}</span>
                      </div>
                      <div className="flex gap-2">
                        <Button asChild variant="outline" size="sm" className="flex-1 justify-between text-xs">
                          <Link to={`/academics/semester/${sem.semesterNumber}`}>
                            <span>Open Details</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </Button>
                        {canDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                            onClick={() => setDeleteSemTarget(sem)}
                            aria-label={`Delete Semester ${sem.semesterNumber}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
            )}
          </TabsContent>

          {/* TAB 2: CAT Performance */}
          <TabsContent value="cat" className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {catSummaries.map((cat) => (
                <Card key={cat.exam}>
                  <CardContent className="p-5">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-base font-bold">{cat.exam}</span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {cat.conductedCount}/{cat.totalInternalCount} Credited
                      </Badge>
                    </div>
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="font-mono text-3xl font-bold text-primary">
                        {cat.averageScore.toFixed(2)}%
                      </span>
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{cat.note}</p>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  {currentSem
                    ? `CAT 1 vs CAT 2 vs CAT 3 Marks Comparison (Semester ${currentSem.semesterNumber})`
                    : "CAT 1 vs CAT 2 vs CAT 3 Marks Comparison"}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-80 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={catChartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <Tooltip contentStyle={{ backgroundColor: "var(--card)", borderColor: "var(--border)", borderRadius: "10px", fontSize: "12px" }} />
                      <Legend wrapperStyle={{ fontSize: "12px" }} />
                      <Bar dataKey="CAT1" name="CAT 1" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="CAT2" name="CAT 2" fill="var(--chart-3)" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="CAT3" name="CAT 3" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="px-0 pb-2 pt-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Subject</TableHead>
                      <TableHead className="text-center">CAT 1 (100)</TableHead>
                      <TableHead className="text-center">CAT 2 (100)</TableHead>
                      <TableHead className="text-center">CAT 3 (100)</TableHead>
                      <TableHead className="text-center">Final CA</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(currentSem?.subjects ?? []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-6 text-center text-xs text-muted-foreground">
                          No subjects registered for this semester yet.
                        </TableCell>
                      </TableRow>
                    ) : (
                    (currentSem?.subjects ?? []).map((sub) => {
                      const c1 = formatMarkCell(sub.cat1, true);
                      const c2 = formatMarkCell(sub.cat2, true);
                      const c3 = formatMarkCell(sub.cat3, true);
                      const ca = formatMarkCell(sub.finalCa);
                      return (
                        <TableRow key={sub.id}>
                          <TableCell className="font-mono text-xs font-semibold">{sub.code}</TableCell>
                          <TableCell className="font-medium text-xs">{sub.name}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c1.tone}`}>{c1.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c2.tone}`}>{c2.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c3.tone}`}>{c3.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${ca.tone}`}>{ca.label}</TableCell>
                        </TableRow>
                      );
                    }))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: Full analytics.php Parity (Highlights + 3 Charts + Alerts) */}
          <TabsContent value="analytics" className="space-y-6">
            {lowAttendanceSems.length > 0 && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <span>
                  Low Attendance Alert: Semester{" "}
                  {lowAttendanceSems.map((s) => s.semesterNumber).join(", ")} below 80%.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {bestSem && (
                <KpiCard
                  label="Best Semester"
                  value={bestSem.semester}
                  subtext={`SGI ${bestSem.sgi.toFixed(2)} · ${getSgiGradeLabel(bestSem.sgi)}`}
                  badgeText="Top SGI"
                  badgeTone="positive"
                  icon={Award}
                />
              )}
              {worstSem && (
                <KpiCard
                  label="Baseline Semester"
                  value={worstSem.semester}
                  subtext={`SGI ${worstSem.sgi.toFixed(2)} · ${getSgiGradeLabel(worstSem.sgi)}`}
                  badgeText="Lowest SGI"
                  badgeTone="neutral"
                  icon={TrendingDown}
                />
              )}
              {bestSubject && (
                <KpiCard
                  label="Best Subject"
                  value={`${bestSubject.composite}/100`}
                  subtext={`Sem ${bestSubject.semNo} · ${bestSubject.code} — ${bestSubject.name}`}
                  badgeText="50% GP · 25% CAT · 25% CA"
                  badgeTone="positive"
                  icon={Award}
                />
              )}
              {needsFocusSubject && (
                <KpiCard
                  label="Needs Focus"
                  value={`${needsFocusSubject.composite}/100`}
                  subtext={`Sem ${needsFocusSubject.semNo} · ${needsFocusSubject.code} — ${needsFocusSubject.name}`}
                  badgeText="Target Review"
                  badgeTone="warning"
                  icon={Target}
                />
              )}
            </div>

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Subject CAT Average (%)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-72 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analyticsSubjectRows} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                        <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <Tooltip />
                        <Bar dataKey="catAvg" name="Avg CAT %" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Final CA Marks (%)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-72 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analyticsSubjectRows} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                        <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <Tooltip />
                        <Bar dataKey="caPct" name="CA %" fill="var(--chart-3)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </div>

            <PerformanceTrendChart data={trends} linkTo="/sgi-growth" />
          </TabsContent>

          {/* TAB 4: Student Approvals (student_approvals.php parity + delete pending) */}
          <TabsContent value="approvals" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {["all", "pending", "approved", "rejected", "withdrawn"].map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setApprovalFilter(key)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium capitalize transition-colors ${
                      approvalFilter === key
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {key === "rejected" ? "Returned / Rejected" : key}
                  </button>
                ))}
              </div>
              <select
                value={approvalSemFilter}
                onChange={(e) => setApprovalSemFilter(e.target.value)}
                className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs"
              >
                <option value="all">All Semesters</option>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={String(n)}>Semester {n}</option>
                ))}
              </select>
            </div>

            {filteredApprovals.length === 0 ? (
              <EmptyState title="No matching approvals" description="Change filters to view other requests." />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredApprovals.map((item) => (
                  <Card key={item.id}>
                    <CardContent className="space-y-2.5 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {item.id.length > 12 ? item.id.slice(0, 8).toUpperCase() : item.id}
                            </span>
                            <span className="text-sm font-bold text-foreground">{item.type}</span>
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Semester {item.semester} &middot; {item.reviewer} &middot; {item.submittedAt}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant={
                              item.status === "approved"
                                ? "success"
                                : item.status === "pending"
                                  ? "warning"
                                  : item.status === "withdrawn"
                                    ? "outline"
                                    : "destructive"
                            }
                            className="capitalize"
                          >
                            {item.status}
                          </Badge>
                          {item.status === "pending" && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              onClick={() => setDeleteApprovalTarget(item)}
                              aria-label={`Delete pending request ${item.id}`}
                              title="Withdraw / Delete pending approval"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                      {item.remarks && (
                        <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                          {item.remarks}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          {/* TAB 5: Common Historical Academic Results & Cycle Archive */}
          <TabsContent value="history" className="space-y-4">
            <HistoricalAcademicResultsPanel
              entries={historicalEntries}
              loading={loading}
              error={error}
              onRetry={() => void reload()}
              viewerRole="student"
              onPreviewDocument={setPreviewDoc}
            />
          </TabsContent>
        </Tabs>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />

        {/* Add Semester Dialog (add_semester.php parity) */}
        <Dialog
          open={addSemOpen}
          onOpenChange={setAddSemOpen}
          title="Add Semester Registration"
          description={
            isLiveSupabase
              ? "Register a semester workflow in Supabase and assign it to your faculty mentor."
              : "Submit subjects for a new semester to your faculty mentor for approval."
          }
          maxWidthClass="max-w-2xl"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setAddSemOpen(false)}>Cancel</Button>
              <Button type="submit" form="add-sem-form" size="sm" disabled={registerBusy || !canSubmitLiveRegistration}>
                {registerBusy ? "Registering..." : "Submit Registration"}
              </Button>
            </>
          }
        >
          <form id="add-sem-form" onSubmit={handleAddSemesterSubmit} className="space-y-4">
            {hasLiveOpenSemesterGate && openBatchSemesters.length === 0 && (
              <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                No OPEN semester has been created by Admin for batch <span className="font-mono font-semibold">{data.batchNo || "Unassigned"}</span>. SGI semester registration is unavailable until Admin creates and opens a semester.
              </div>
            )}
            {registerErr && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {registerErr}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Semester (1–8)</Label>
                {hasLiveOpenSemesterGate ? (
                  <select
                    aria-label="Select open semester"
                    value={newSemNo}
                    disabled={openBatchSemesters.length === 0}
                    onChange={(e) => {
                      const chosenNo = e.target.value;
                      setNewSemNo(chosenNo);
                      const matched = openBatchSemesters.find(
                        (s) => String(s.semesterNo) === chosenNo
                      );
                      if (matched) setNewSemAy(matched.academicYearLabel);
                    }}
                    className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-60"
                    required
                  >
                    {openBatchSemesters.length === 0 && (
                      <option value="">No OPEN semester created for batch</option>
                    )}
                    {openBatchSemesters.map((s) => (
                      <option key={s.semesterNo} value={String(s.semesterNo)}>
                        Semester {s.semesterNo} ({s.academicYearLabel})
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input type="number" min={1} max={8} value={newSemNo} onChange={(e) => setNewSemNo(e.target.value)} className="mt-1 h-9 text-xs" required />
                )}
              </div>
              {isLiveSupabase ? (
                <div>
                  <Label className="text-xs">Academic Year</Label>
                  <Input value={newSemAy} readOnly={hasLiveOpenSemesterGate} onChange={(e) => setNewSemAy(e.target.value)} placeholder="2026-2027" className="mt-1 h-9 bg-muted/40 text-xs" required />
                </div>
              ) : null}
              <div className={isLiveSupabase ? "sm:col-span-2" : ""}>
                <Label className="text-xs">
                  {isLiveSupabase ? "Assigned Faculty Mentor" : "Mentor Code / ID"}
                </Label>
                <div className="mt-1 flex gap-2">
                  <Input
                    value={
                      isLiveSupabase
                        ? `${data.assignedMentorName ?? "Assigned Mentor"} (${data.assignedMentorCode ?? (newSemMentorId || "Unassigned")})`
                        : newSemMentorId
                    }
                    readOnly={isLiveSupabase}
                    disabled={isLiveSupabase}
                    onChange={(e) => setNewSemMentorId(e.target.value)}
                    placeholder="MTR-..."
                    className="h-9 font-mono text-xs"
                    required={!isLiveSupabase}
                  />
                  {!isLiveSupabase && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 text-xs"
                      onClick={() => setMentorVerifyMsg(`Verified: ${data.assignedMentorName ?? "Assigned Mentor"}`)}
                    >
                      Verify
                    </Button>
                  )}
                </div>
                {mentorVerifyMsg && <span className="text-[11px] text-primary">{mentorVerifyMsg}</span>}
              </div>
              {isLiveSupabase && (
                <div className="sm:col-span-2">
                  <Label className="text-xs">Registration Remarks (Optional)</Label>
                  <Input
                    value={newSemRemarks}
                    onChange={(e) => setNewSemRemarks(e.target.value)}
                    placeholder="e.g. Regular Semester 5 registration subjects"
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs">Semester Subjects (Submitted for Mentor Approval)</Label>
                {catalogLoading && (
                  <span className="text-[11px] text-muted-foreground">Loading catalog subjects...</span>
                )}
              </div>
              {catalogNotice && (
                <div className="rounded-lg border border-border/80 bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
                  {catalogNotice}
                </div>
              )}
              {newSubjects.map((row, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <Input
                    placeholder="Subject Name"
                    value={row.name}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                      )
                    }
                    className="col-span-5 h-8 text-xs"
                    required
                  />
                  <Input
                    placeholder="Code"
                    value={row.code}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, code: e.target.value } : r))
                      )
                    }
                    className="col-span-2 h-8 font-mono text-xs"
                    required
                  />
                  <Input
                    type="number"
                    min={0}
                    max={10}
                    value={row.credits}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, credits: e.target.value } : r))
                      )
                    }
                    className="col-span-2 h-8 text-xs"
                    required
                  />
                  <select
                    aria-label={`Internal type for subject ${idx + 1}`}
                    value={row.internal}
                    disabled={Boolean(row.fromCatalog)}
                    title={row.fromCatalog ? "Fixed by Admin in Subject Catalog" : "Select INTERNAL or NON INTERNAL"}
                    onChange={(e) => {
                      const internalVal = e.target.value as "yes" | "no";
                      setNewSubjects((prev) =>
                        prev.map((r, i) =>
                          i === idx
                            ? {
                                ...r,
                                internal: internalVal,
                                subjectType: internalVal === "no" ? "Lab" : "Theory",
                              }
                            : r
                        )
                      );
                    }}
                    className="col-span-2 h-8 rounded-md border border-input bg-background px-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-75"
                  >
                    <option value="yes">INTERNAL</option>
                    <option value="no">NON INTERNAL</option>
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-span-1 h-8 w-8 text-muted-foreground hover:text-destructive"
                    disabled={newSubjects.length === 1}
                    onClick={() => setNewSubjects((prev) => prev.filter((_, i) => idx !== i))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1 text-xs"
                onClick={() =>
                  setNewSubjects((prev) => [
                    ...prev,
                    { name: "", code: "", credits: "3", subjectType: "Theory", internal: "yes" },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Subject Row
              </Button>
            </div>
          </form>
        </Dialog>

        {/* Confirm Delete Semester Dialog */}
        <Dialog
          open={Boolean(deleteSemTarget)}
          onOpenChange={(o) => !o && !actionBusy && setDeleteSemTarget(null)}
          title={`Delete Semester ${deleteSemTarget?.semesterNumber}?`}
          description="Only unstarted semester registrations prior to subject approval can be deleted."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" disabled={actionBusy} onClick={() => setDeleteSemTarget(null)}>Cancel</Button>
              <Button type="button" variant="destructive" size="sm" disabled={actionBusy} onClick={() => void handleDeleteSemesterConfirm()}>
                {actionBusy ? "Deleting..." : "Yes, Delete"}
              </Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            Confirm deleting Semester {deleteSemTarget?.semesterNumber} registration
            {isLiveSupabase ? " from your active workspace" : " from local preview"}.
          </p>
        </Dialog>

        {/* Confirm Delete Pending Approval Dialog */}
        <Dialog
          open={Boolean(deleteApprovalTarget)}
          onOpenChange={(o) => !o && !actionBusy && setDeleteApprovalTarget(null)}
          title="Withdraw Pending Approval?"
          description="Only pending approval requests can be withdrawn and returned for editing."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" disabled={actionBusy} onClick={() => setDeleteApprovalTarget(null)}>Cancel</Button>
              <Button type="button" variant="destructive" size="sm" disabled={actionBusy} onClick={() => void handleDeletePendingApproval()}>
                {actionBusy ? "Withdrawing..." : "Withdraw Request"}
              </Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            Withdraw{" "}
            <strong className="text-foreground">
              {deleteApprovalTarget?.id && deleteApprovalTarget.id.length > 12
                ? deleteApprovalTarget.id.slice(0, 8).toUpperCase()
                : deleteApprovalTarget?.id}
            </strong>{" "}
            ({deleteApprovalTarget?.type})?
          </p>
        </Dialog>

        {/* Correction Request Dialog */}
        <Dialog
          open={correctionOpen}
          onOpenChange={setCorrectionOpen}
          title="Request Academic Record Correction"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setCorrectionOpen(false)}>Cancel</Button>
              <Button type="submit" form="correction-form" size="sm">Submit Request</Button>
            </>
          }
        >
          <form id="correction-form" onSubmit={handleSubmitCorrection} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Category</Label>
                <Input value={correctionType} onChange={(e) => setCorrectionType(e.target.value)} className="mt-1 h-9 text-xs" required />
              </div>
              <div>
                <Label className="text-xs">Semester</Label>
                <Input type="number" min={1} max={8} value={correctionSem} onChange={(e) => setCorrectionSem(e.target.value)} className="mt-1 h-9 text-xs" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Correction Remarks</Label>
              <Textarea value={correctionRemarks} onChange={(e) => setCorrectionRemarks(e.target.value)} required className="mt-1 text-xs" />
            </div>
          </form>
        </Dialog>
      </div>
    </AppShell>
  );
}
