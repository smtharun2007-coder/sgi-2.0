import * as React from "react";
import {
  Award,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  FilePlus2,
  Lock,
  MessageSquareWarning,
  Printer,
  ShieldCheck,
} from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateDDMMYYYY } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  fetchLiveStudentSapBundle,
  respondLiveSapClarification,
  submitLiveSapActivity,
} from "@/services/liveStudentPortalService";
import {
  DEFAULT_SAP_SCORING_RULES,
  PACC_ACTIVITY_TYPES,
  SAP_CATEGORIES,
  calculateDurationDaysInclusive,
  calculateSuggestedSapPoints,
  computeStudentSapSemesterSummary,
  validateSapGoogleDriveLink,
} from "@/domain/sapRules";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { SapPrintReportView } from "@/features/shared/SapPrintReportView";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { getResolvedStudentProfile } from "@/services/mockStudentDatabase";
import { loadSapState, sapStore, subscribeSapStore } from "@/services/sapStore";
import type { SapCategoryNumber, SapSubmission } from "@/types/sap";

function sapStatusBadge(status: SapSubmission["status"]) {
  if (status === "APPROVED") {
    return (
      <Badge variant="success" className="gap-1 text-[10px]">
        <CheckCircle2 className="h-3 w-3" />
        Approved
      </Badge>
    );
  }
  if (status === "REJECTED") {
    return (
      <Badge variant="destructive" className="text-[10px]">
        Rejected
      </Badge>
    );
  }
  if (status === "CLARIFICATION_REQUESTED") {
    return (
      <Badge variant="warning" className="gap-1 text-[10px]">
        <MessageSquareWarning className="h-3 w-3" />
        Clarification Requested
      </Badge>
    );
  }
  return (
    <Badge variant="warning" className="gap-1 text-[10px]">
      <Clock className="h-3 w-3" />
      Pending
    </Badge>
  );
}

function semesterStatusBadge(status: "OPEN" | "LOCKED" | "FINALIZED") {
  if (status === "OPEN") {
    return <Badge variant="success" className="text-[10px]">OPEN</Badge>;
  }
  if (status === "LOCKED") {
    return (
      <Badge variant="warning" className="gap-1 text-[10px]">
        <Lock className="h-3 w-3" />
        LOCKED
      </Badge>
    );
  }
  return (
    <Badge variant="default" className="gap-1 text-[10px]">
      <ShieldCheck className="h-3 w-3" />
      FINALIZED
    </Badge>
  );
}

function deriveYearLabel(semNo: number): string {
  if (semNo <= 2) return "I Year";
  if (semNo <= 4) return "II Year";
  if (semNo <= 6) return "III Year";
  return "IV Year";
}

export function SapStudentSection() {
  const { session } = useMockAuth();
  const [liveSubmitting, setLiveSubmitting] = React.useState(false);

  const isLiveStudent = session?.role === "student" && session?.authMode === "supabase";
  const isLiveMode = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = isLiveStudent || (!isLiveMode && canMutatePreviewModule(session));

  const {
    data: liveSapBundle,
    loading: liveSapLoading,
    error: liveSapError,
    reload: reloadLiveSap,
  } = usePortalQuery(
    () => (isLiveStudent && session ? fetchLiveStudentSapBundle(session) : Promise.resolve(null)),
    [isLiveStudent, session?.userId, session?.authMode]
  );

  const [sapState, setSapState] = React.useState<ReturnType<typeof loadSapState> | null>(() =>
    isLiveMode ? null : loadSapState()
  );
  React.useEffect(() => {
    if (isLiveMode) return;
    setSapState(loadSapState());
    return subscribeSapStore(() => setSapState(loadSapState()));
  }, [isLiveMode]);
  const effectiveScoringRules = isLiveMode
    ? [...DEFAULT_SAP_SCORING_RULES]
    : sapState?.scoringRules ?? [...DEFAULT_SAP_SCORING_RULES];

  const resolvedProfile = React.useMemo(
    () => (isLiveMode ? null : getResolvedStudentProfile()),
    [isLiveMode]
  );
  const studentRoll =
    session?.role === "student" ? session.identifier : resolvedProfile?.rollNo ?? "";
  const studentName =
    session?.role === "student" ? session.name : resolvedProfile?.name ?? "";

  const effectiveSemesters = isLiveStudent
    ? liveSapBundle?.semesters ?? []
    : sapState?.semesters ?? [];
  const effectiveSubmissions = isLiveStudent
    ? liveSapBundle?.submissions ?? []
    : sapState?.submissions ?? [];
  const effectiveAcademicYears = React.useMemo(
    () =>
      isLiveStudent
        ? Array.from(new Set(effectiveSemesters.map((s) => s.academicYear)))
        : sapState?.academicYears ?? [],
    [isLiveStudent, effectiveSemesters, sapState]
  );

  const [subView, setSubView] = React.useState<"overview" | "submit" | "print">("overview");
  const [selectedYear, setSelectedYear] = React.useState(
    effectiveAcademicYears[0] ?? "2026 – 2027"
  );

  React.useEffect(() => {
    if (
      effectiveAcademicYears.length > 0 &&
      !effectiveAcademicYears.includes(selectedYear)
    ) {
      const openSem = effectiveSemesters.find((s) => s.status === "OPEN");
      setSelectedYear(openSem?.academicYear ?? effectiveAcademicYears[0]);
    }
  }, [effectiveAcademicYears, effectiveSemesters, selectedYear]);

  const yearSemesters = React.useMemo(
    () =>
      effectiveSemesters
        .filter((s) => s.academicYear === selectedYear)
        .sort((a, b) => a.semesterNumber - b.semesterNumber),
    [effectiveSemesters, selectedYear]
  );

  const [selectedSemNo, setSelectedSemNo] = React.useState<number>(
    yearSemesters[0]?.semesterNumber ?? 1
  );

  React.useEffect(() => {
    if (
      yearSemesters.length > 0 &&
      !yearSemesters.some((s) => s.semesterNumber === selectedSemNo)
    ) {
      const openInYear = yearSemesters.find((s) => s.status === "OPEN");
      setSelectedSemNo((openInYear ?? yearSemesters[0]).semesterNumber);
    }
  }, [yearSemesters, selectedSemNo]);

  const activeSemester =
    yearSemesters.find((s) => s.semesterNumber === selectedSemNo) ?? effectiveSemesters[0] ?? null;

  const degreeProgram = (resolvedProfile?.programme ?? "").startsWith("B.Sc")
    ? ("BSc" as const)
    : (resolvedProfile?.programme ?? "").startsWith("M.Sc")
      ? ("MSc" as const)
      : ("BE/BTech" as const);

  const summary = React.useMemo(
    () =>
      computeStudentSapSemesterSummary({
        studentRoll,
        academicYear: activeSemester?.academicYear ?? selectedYear,
        semesterNumber: activeSemester?.semesterNumber ?? selectedSemNo,
        semesterStatus: activeSemester?.status ?? "LOCKED",
        degreeProgram,
        submissions: effectiveSubmissions,
      }),
    [studentRoll, activeSemester, selectedYear, selectedSemNo, degreeProgram, effectiveSubmissions]
  );

  const semesterSubmissions = React.useMemo(
    () =>
      effectiveSubmissions.filter(
        (s) =>
          s.studentRoll === studentRoll &&
          s.academicYear === (activeSemester?.academicYear ?? selectedYear) &&
          s.semesterNumber === (activeSemester?.semesterNumber ?? selectedSemNo)
      ),
    [effectiveSubmissions, studentRoll, activeSemester, selectedYear, selectedSemNo]
  );

  const [historyFilter, setHistoryFilter] = React.useState<
    "ALL" | SapSubmission["status"]
  >("ALL");
  const [historyQuery, setHistoryQuery] = React.useState("");

  const filteredSubmissions = React.useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return semesterSubmissions.filter((s) => {
      if (historyFilter !== "ALL" && s.status !== historyFilter) return false;
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        s.eventTitle.toLowerCase().includes(q) ||
        s.categoryTitle.toLowerCase().includes(q)
      );
    });
  }, [semesterSubmissions, historyFilter, historyQuery]);

  // Submission Form State
  const [categoryNumber, setCategoryNumber] = React.useState<SapCategoryNumber>(1);
  const categoryRules = React.useMemo(
    () =>
      effectiveScoringRules.filter((r) => r.categoryNumber === categoryNumber),
    [effectiveScoringRules, categoryNumber]
  );
  const [ruleId, setRuleId] = React.useState<string>(categoryRules[0]?.id ?? "");

  React.useEffect(() => {
    if (categoryNumber === 9) {
      setRuleId("");
      return;
    }
    if (!categoryRules.some((r) => r.id === ruleId)) {
      setRuleId(categoryRules[0]?.id ?? "");
    }
  }, [categoryNumber, categoryRules, ruleId]);

  const [paccType, setPaccType] = React.useState<string>(PACC_ACTIVITY_TYPES[0]);
  const [organizerDetails, setOrganizerDetails] = React.useState(
    "KEC Placement and Career Centre (PaCC)"
  );
  const [eventTitle, setEventTitle] = React.useState("");
  const [isMultiDay, setIsMultiDay] = React.useState(false);
  const [startDate, setStartDate] = React.useState(
    activeSemester?.startDate || new Date().toISOString().slice(0, 10)
  );
  const [endDate, setEndDate] = React.useState(
    activeSemester?.startDate || new Date().toISOString().slice(0, 10)
  );

  React.useEffect(() => {
    if (activeSemester?.startDate) {
      setStartDate((prev) =>
        prev >= activeSemester.startDate && (!activeSemester.endDate || prev <= activeSemester.endDate)
          ? prev
          : activeSemester.startDate
      );
      setEndDate((prev) =>
        prev >= activeSemester.startDate && (!activeSemester.endDate || prev <= activeSemester.endDate)
          ? prev
          : activeSemester.startDate
      );
    }
  }, [activeSemester?.id, activeSemester?.startDate, activeSemester?.endDate]);
  const [isPhysical, setIsPhysical] = React.useState(true);
  const [description, setDescription] = React.useState("");
  const [claimedPoints, setClaimedPoints] = React.useState<number>(5);
  const [claimDiffReason, setClaimDiffReason] = React.useState("");
  const [proofLink, setProofLink] = React.useState("");
  const [proofLabel, setProofLabel] = React.useState("");
  const [previewSubmitOpen, setPreviewSubmitOpen] = React.useState(false);
  const [formError, setFormError] = React.useState("");
  const [formSuccess, setFormSuccess] = React.useState("");

  const durationDays = calculateDurationDaysInclusive(
    startDate,
    isMultiDay ? endDate || startDate : startDate
  );

  const selectedRule = categoryRules.find((r) => r.id === ruleId);
  const suggestion = React.useMemo(
    () =>
      calculateSuggestedSapPoints({
        categoryNumber,
        ruleId,
        durationDays,
        isPhysicalParticipation: isPhysical,
        scoringRules: effectiveScoringRules,
      }),
    [categoryNumber, ruleId, durationDays, isPhysical, effectiveScoringRules]
  );

  React.useEffect(() => {
    if (categoryNumber !== 9 && suggestion.suggestedPoints !== null && !suggestion.eligibilityError) {
      setClaimedPoints(suggestion.suggestedPoints);
    }
  }, [categoryNumber, suggestion.suggestedPoints, suggestion.eligibilityError]);

  // Clarification & Controlled Correction Dialogs
  const [clarTarget, setClarTarget] = React.useState<SapSubmission | null>(null);
  const [clarMsg, setClarMsg] = React.useState("");
  const [clarProofLink, setClarProofLink] = React.useState("");
  const [corrTarget, setCorrTarget] = React.useState<SapSubmission | null>(null);
  const [corrTitle, setCorrTitle] = React.useState("");
  const [corrClaim, setCorrClaim] = React.useState<string>("");
  const [corrReason, setCorrReason] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  const canSubmit = activeSemester?.status === "OPEN" && canMutate;

  const claimDiffers =
    categoryNumber !== 9 &&
    suggestion.suggestedPoints !== null &&
    claimedPoints !== suggestion.suggestedPoints;

  const openPreviewConfirmation = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");
    if (!canMutate) {
      setFormError("SAP submissions are disabled in Read-only Preview.");
      return;
    }
    if (!activeSemester) {
      setFormError(
        "Admin has not created any semester for your batch yet. SAP submissions are disabled."
      );
      return;
    }
    if (!canSubmit) {
      setFormError(
        `Semester ${activeSemester.semesterNumber} is ${activeSemester.status}. Submissions are closed.`
      );
      return;
    }
    if (!eventTitle.trim()) {
      setFormError("Event / Activity Title is required.");
      return;
    }
    if (suggestion.eligibilityError) {
      setFormError(suggestion.eligibilityError);
      return;
    }
    if (claimDiffers && claimDiffReason.trim().length < 5) {
      setFormError(
        "Explain why your claimed points differ from the official suggested points."
      );
      return;
    }
    try {
      validateSapGoogleDriveLink(proofLink);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Enter a valid Google Drive proof link."
      );
      return;
    }
    setPreviewSubmitOpen(true);
  };

  const confirmFinalSubmit = async () => {
    if (!activeSemester || liveSubmitting) return;
    if (!canMutate) {
      setFormError("SAP submissions are disabled in Read-only Preview.");
      setPreviewSubmitOpen(false);
      return;
    }
    if (isLiveStudent) {
      setLiveSubmitting(true);
      try {
        const res = await submitLiveSapActivity({
          semesterNumber: activeSemester.semesterNumber,
          categoryNumber,
          ruleId: categoryNumber === 9 ? undefined : ruleId,
          paccActivityType: categoryNumber === 9 ? paccType : undefined,
          organizerDetails: categoryNumber === 9 ? organizerDetails : undefined,
          eventTitle,
          isMultiDay,
          startDate,
          endDate: isMultiDay ? endDate : startDate,
          isPhysicalParticipation: isPhysical,
          description,
          suggestedPoints: categoryNumber === 9 ? null : suggestion.suggestedPoints,
          claimedPoints,
          claimDifferenceReason: claimDiffReason,
          proofLink,
        });
        setPreviewSubmitOpen(false);
        setEventTitle("");
        setDescription("");
        setClaimDiffReason("");
        setProofLink("");
        setProofLabel("");
        setFormSuccess(
          `SAP activity saved for Semester ${res.semesterNo} (${res.academicYear}) and routed to your Mentor for approval.`
        );
        setSubView("overview");
        await reloadLiveSap();
      } catch (err) {
        setPreviewSubmitOpen(false);
        setFormError(err instanceof Error ? err.message : "SAP submission failed.");
      } finally {
        setLiveSubmitting(false);
      }
      return;
    }
    try {
      const created = sapStore.submitSapActivity({
        studentRoll,
        studentName,
        department: resolvedProfile?.department ?? session?.department ?? "",
        batchCode: resolvedProfile?.batchNo ?? "",
        classSection: resolvedProfile?.classSection ?? "",
        assignedMentorId: resolvedProfile?.mentorId ?? session?.mentorCode ?? "",
        assignedMentorName: resolvedProfile?.mentorName ?? session?.mentorName ?? "",
        degreeProgram,
        academicYear: activeSemester.academicYear,
        semesterNumber: activeSemester.semesterNumber,
        categoryNumber,
        ruleId: categoryNumber === 9 ? undefined : ruleId,
        paccActivityType: categoryNumber === 9 ? paccType : undefined,
        organizerDetails: categoryNumber === 9 ? organizerDetails : undefined,
        eventTitle,
        isMultiDay,
        startDate,
        endDate: isMultiDay ? endDate : startDate,
        isPhysicalParticipation: isPhysical,
        description,
        claimedPoints,
        claimDifferenceReason: claimDiffReason,
        proofLink,
        proofLabel: proofLabel.trim() || `${eventTitle.trim()} — Drive Proof`,
      });
      setPreviewSubmitOpen(false);
      setEventTitle("");
      setDescription("");
      setClaimDiffReason("");
      setProofLink("");
      setProofLabel("");
      setFormSuccess(
        `SAP submission ${created.id} sent to ${resolvedProfile?.mentorName ?? "Mentor"} (${resolvedProfile?.mentorId ?? ""}). Pending Mentor review.`
      );
      setSubView("overview");
    } catch (err) {
      setPreviewSubmitOpen(false);
      setFormError(err instanceof Error ? err.message : "SAP submission failed.");
    }
  };

  const handleSubmitClarification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clarTarget || liveSubmitting) return;
    if (!canMutate) {
      setFormError("SAP clarification replies are disabled in Read-only Preview.");
      return;
    }
    if (isLiveStudent) {
      setLiveSubmitting(true);
      try {
        await respondLiveSapClarification({
          submissionId: clarTarget.id,
          message: clarMsg,
          updatedProofLink: clarProofLink.trim() || undefined,
        });
        setClarTarget(null);
        setClarMsg("");
        setClarProofLink("");
        setFormSuccess("Clarification submitted to Mentor for re-review.");
        await reloadLiveSap();
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Could not send clarification.");
      } finally {
        setLiveSubmitting(false);
      }
      return;
    }
    try {
      sapStore.respondToClarification({
        submissionId: clarTarget.id,
        studentRoll,
        message: clarMsg,
        updatedProofLink: clarProofLink.trim() || undefined,
      });
      setClarTarget(null);
      setClarMsg("");
      setClarProofLink("");
      setFormSuccess("Clarification submitted to Mentor for re-review.");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not send clarification.");
    }
  };

  const handleSubmitCorrectionRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrTarget || isLiveStudent) return;
    if (!canMutate) {
      setFormError("SAP correction requests are disabled in Read-only Preview.");
      return;
    }
    try {
      sapStore.requestSapCorrection({
        submissionId: corrTarget.id,
        studentRoll,
        reason: corrReason,
        proposedEventTitle:
          corrTitle.trim() && corrTitle.trim() !== corrTarget.eventTitle
            ? corrTitle.trim()
            : undefined,
        proposedClaimedPoints:
          corrClaim.trim() !== "" && Number(corrClaim) !== corrTarget.claimedPoints
            ? Number(corrClaim)
            : undefined,
      });
      setCorrTarget(null);
      setCorrReason("");
      setFormSuccess("Correction request queued for Mentor/Admin authorization.");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not request correction.");
    }
  };

  if (isLiveStudent) {
    if (liveSapLoading && !liveSapBundle) {
      return <Skeleton className="h-72 w-full rounded-2xl" />;
    }
    if (liveSapError) {
      return <ErrorState message={liveSapError} onRetry={() => void reloadLiveSap()} />;
    }
  }

  return (
    <div className="space-y-5">
      {!isLiveStudent && !canMutate && (
        <ReadOnlyPreviewBanner moduleName="SAP Activity Points Preview" />
      )}
      {isLiveStudent && liveSapBundle && !liveSapBundle.hasOpenSemester && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <strong>Semester Prerequisite Required:</strong> Admin has not created and opened a semester for batch{" "}
          <span className="font-mono font-semibold">{liveSapBundle.batchNo || "Unassigned"}</span> yet. Students cannot submit SAP registration/activity requests until an institutional semester is created and marked <strong>OPEN</strong>.
        </div>
      )}
      {/* Header Controls: Academic Year + Semester + View Switcher */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div>
              <Label className="text-[11px] text-muted-foreground">Academic Year</Label>
              <select
                value={selectedYear}
                disabled={effectiveAcademicYears.length === 0}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="mt-1 block h-8 rounded-lg border border-input bg-background px-2.5 text-xs disabled:opacity-60"
              >
                {effectiveAcademicYears.length === 0 && (
                  <option value="">No Academic Year / Semester Created</option>
                )}
                {effectiveAcademicYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-[11px] text-muted-foreground">Semester</Label>
              <select
                value={yearSemesters.length > 0 ? selectedSemNo : ""}
                disabled={yearSemesters.length === 0}
                onChange={(e) => setSelectedSemNo(Number(e.target.value))}
                className="mt-1 block h-8 rounded-lg border border-input bg-background px-2.5 text-xs disabled:opacity-60"
              >
                {yearSemesters.length === 0 && (
                  <option value="">No Semester Created</option>
                )}
                {yearSemesters.map((s) => (
                  <option key={s.id} value={s.semesterNumber}>
                    Semester {s.semesterNumber} ({s.status})
                  </option>
                ))}
              </select>
            </div>
            {activeSemester && (
              <div className="pt-4">
                {semesterStatusBadge(activeSemester.status)}
                <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                  Window: {formatDateDDMMYYYY(activeSemester.startDate)} to {formatDateDDMMYYYY(activeSemester.endDate)}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 print:hidden">
            <Button
              type="button"
              size="sm"
              variant={subView === "overview" ? "default" : "outline"}
              onClick={() => setSubView("overview")}
              className="h-8 text-xs"
            >
              SAP Summary &amp; History
            </Button>
            <Button
              type="button"
              size="sm"
              variant={subView === "submit" ? "default" : "outline"}
              disabled={!canSubmit}
              onClick={() => setSubView("submit")}
              className="h-8 gap-1 text-xs"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              Submit Activity
            </Button>
            <Button
              type="button"
              size="sm"
              variant={subView === "print" ? "default" : "outline"}
              onClick={() => setSubView("print")}
              className="h-8 gap-1 text-xs"
            >
              <Printer className="h-3.5 w-3.5" />
              A4 Print Report
            </Button>
          </div>
        </CardContent>
      </Card>

      {!canSubmit && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 print:hidden">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {activeSemester ? (
              <>
                <strong>Semester {activeSemester.status}:</strong> New SAP submissions and direct edits are disabled. Existing SAP records remain available for viewing and printing.
              </>
            ) : (
              <>
                <strong>No Semester Created:</strong> Admin has not created and opened a semester for this batch yet. SAP submissions are disabled.
              </>
            )}
          </div>
        </div>
      )}

      {formError && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive">
          {formError}
        </div>
      )}
      {formSuccess && (
        <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {formSuccess}
        </div>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 print:hidden">
        <KpiCard
          label="Total Claimed Points"
          value={`${summary.totalClaimedPoints}`}
          subtext={`Max benchmark: ${summary.maxMarksLabel}`}
          icon={FilePlus2}
        />
        <KpiCard
          label="Approved Points"
          value={`${summary.totalApprovedPoints}`}
          subtext={`Cat 1–8: ${summary.categories1To8ApprovedCapped}/750 · PaCC: ${summary.paccApprovedPoints}`}
          badgeText="Mentor Approved"
          badgeTone="positive"
          icon={CheckCircle2}
        />
        <KpiCard
          label="Pending / Rejected"
          value={`${summary.totalPendingPoints} pts`}
          subtext={`${summary.totalRejectedCount} rejected submission(s)`}
          badgeTone={summary.totalPendingPoints > 0 ? "warning" : "neutral"}
          icon={Clock}
        />
        <KpiCard
          label="SAP Score (out of 5)"
          value={
            summary.finalizedSapOutOf5 !== null
              ? `${summary.finalizedSapOutOf5} / 5`
              : "Pending Finalization"
          }
          subtext={`Independent of SGI · Projected ${summary.computedSapOutOf5}/5 (${degreeProgram})`}
          badgeText={summary.semesterStatus}
          badgeTone={summary.finalizedSapOutOf5 !== null ? "positive" : "neutral"}
          icon={Award}
        />
      </section>

      {subView === "overview" && (
        <div className="space-y-6">
          {/* 9-Category Breakdown Summary */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                Category-Wise SAP Summary — Semester {summary.semesterNumber} (
                {summary.academicYear})
              </CardTitle>
            </CardHeader>
            <CardContent className="px-0 pb-2">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12 text-center">SI</TableHead>
                    <TableHead>Activity Category</TableHead>
                    <TableHead className="text-center">Max Marks</TableHead>
                    <TableHead className="text-center">Marks Claimed</TableHead>
                    <TableHead className="text-center">Marks Awarded</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.categories.map((cat) => (
                    <TableRow key={cat.categoryNumber}>
                      <TableCell className="text-center font-mono text-xs">
                        {cat.categoryNumber}
                      </TableCell>
                      <TableCell className="text-xs font-medium">{cat.title}</TableCell>
                      <TableCell className="text-center font-mono text-xs">
                        {cat.maxMarks !== null ? cat.maxMarks : "Manual"}
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs">
                        {cat.rawClaimedPoints - cat.rejectedClaimedPoints}
                        {cat.pendingClaimedPoints > 0 && (
                          <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400">
                            ({cat.pendingClaimedPoints} pending)
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs font-bold text-primary">
                        {cat.cappedApprovedPoints}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/40 font-bold">
                    <TableCell className="text-center text-xs" colSpan={2}>
                      Total
                    </TableCell>
                    <TableCell className="text-center font-mono text-xs">
                      {summary.maxMarksLabel}
                    </TableCell>
                    <TableCell className="text-center font-mono text-xs">
                      {summary.totalClaimedPoints}
                    </TableCell>
                    <TableCell className="text-center font-mono text-xs text-primary">
                      {summary.totalApprovedPoints}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Submission History */}
          <Card>
            <CardHeader className="space-y-2 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">
                  SAP Submission History ({filteredSubmissions.length})
                </CardTitle>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={historyQuery}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                    placeholder="Search title, ID, category..."
                    className="h-8 w-44 text-xs"
                  />
                  <select
                    value={historyFilter}
                    onChange={(e) =>
                      setHistoryFilter(
                        e.target.value as "ALL" | SapSubmission["status"]
                      )
                    }
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="CLARIFICATION_REQUESTED">Clarification Requested</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {filteredSubmissions.length === 0 ? (
                <EmptyState
                  title="No SAP submissions in this view"
                  description="Use 'Submit Activity' above while the semester is Open to claim points under any of the 9 KEC categories."
                />
              ) : (
                filteredSubmissions.map((sub) => (
                  <div
                    key={sub.id}
                    className="space-y-2.5 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-primary">{sub.id}</span>
                          <span className="font-semibold text-foreground">{sub.eventTitle}</span>
                          {sapStatusBadge(sub.status)}
                          <Badge variant="outline" className="gap-1 text-[10px]">
                            <Lock className="h-2.5 w-2.5" />
                            Submitted Lock
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          Cat {sub.categoryNumber}: {sub.categoryTitle} &middot;{" "}
                          {sub.categoryNumber === 9
                            ? sub.paccActivityType
                            : `${sub.ruleGroupLabel} — ${sub.ruleOptionLabel}`}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          Dates:{" "}
                          <strong className="text-foreground">
                            {formatDateDDMMYYYY(sub.startDate)}
                            {sub.isMultiDay && sub.endDate !== sub.startDate
                              ? ` to ${formatDateDDMMYYYY(sub.endDate)} (${sub.durationDays} days)`
                              : " (1 day)"}
                          </strong>{" "}
                          &middot; Suggested:{" "}
                          <strong className="font-mono">
                            {sub.suggestedPoints !== null ? `${sub.suggestedPoints} pts` : "Manual"}
                          </strong>{" "}
                          &middot; Claimed:{" "}
                          <strong className="font-mono">{sub.claimedPoints} pts</strong>
                          {sub.status === "APPROVED" && (
                            <>
                              {" "}
                              &middot; Awarded:{" "}
                              <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                                {sub.mentorReview?.awardedPoints ?? 0} pts
                              </strong>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {sub.status === "CLARIFICATION_REQUESTED" && canSubmit && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={!canMutate || liveSubmitting}
                            onClick={() => {
                              setClarTarget(sub);
                              setClarMsg("");
                              setClarProofLink("");
                            }}
                            className="h-7 text-[11px]"
                          >
                            Respond to Clarification
                          </Button>
                        )}
                        {!isLiveStudent && canSubmit && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canMutate || sub.correctionHistory.some(
                              (c) => c.status === "PENDING"
                            )}
                            onClick={() => {
                              setCorrTarget(sub);
                              setCorrTitle(sub.eventTitle);
                              setCorrClaim(String(sub.claimedPoints));
                              setCorrReason("");
                            }}
                            className="h-7 gap-1 text-[11px]"
                          >
                            <Edit3 className="h-3 w-3" />
                            {sub.correctionHistory.some((c) => c.status === "PENDING")
                              ? "Correction Pending"
                              : "Request Correction"}
                          </Button>
                        )}
                      </div>
                    </div>

                    <p className="text-foreground">{sub.description}</p>
                    {sub.claimDifferenceReason && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        <strong>Claim Explanation:</strong> {sub.claimDifferenceReason}
                      </p>
                    )}

                    <DocumentInlineDownloadTrigger
                      doc={{
                        name: sub.evidence.fileName,
                        url: sub.evidence.fileUrl ?? null,
                        subtitle: `${sub.id} · Supporting Proof`,
                      }}
                      onPreview={setPreviewDoc}
                    />

                    {sub.mentorReview && (
                      <div className="rounded-lg bg-card px-3 py-2 text-[11px] text-muted-foreground">
                        <strong className="text-foreground">
                          Mentor Review ({sub.mentorReview.reviewedByMentorName} ·{" "}
                          {sub.mentorReview.decision}):
                        </strong>{" "}
                        {sub.mentorReview.remarks}
                      </div>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {subView === "submit" && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <FilePlus2 className="h-4 w-4 text-primary" />
              Submit SAP Activity — Semester {activeSemester?.semesterNumber} (
              {activeSemester?.academicYear})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={openPreviewConfirmation} className="space-y-4 text-xs" noValidate>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">SAP Activity Category (1–9) *</Label>
                  <select
                    value={categoryNumber}
                    onChange={(e) =>
                      setCategoryNumber(Number(e.target.value) as SapCategoryNumber)
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    {SAP_CATEGORIES.map((c) => (
                      <option key={c.categoryNumber} value={c.categoryNumber}>
                        {c.categoryNumber}. {c.title} (
                        {c.maxMarks !== null ? `Max ${c.maxMarks}` : "Manual"})
                      </option>
                    ))}
                  </select>
                </div>

                {categoryNumber === 9 ? (
                  <div>
                    <Label className="text-xs">PaCC Activity Type *</Label>
                    <select
                      value={paccType}
                      onChange={(e) => setPaccType(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      {PACC_ACTIVITY_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <Label className="text-xs">Official KEC Scoring Criterion *</Label>
                    <select
                      value={ruleId}
                      onChange={(e) => setRuleId(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      {categoryRules.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.groupLabel} — {r.optionLabel} ({r.points} pts)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {categoryNumber === 9 && (
                <div>
                  <Label className="text-xs">PaCC Organizer Details *</Label>
                  <Input
                    value={organizerDetails}
                    onChange={(e) => setOrganizerDetails(e.target.value)}
                    placeholder="e.g., KEC Placement and Career Centre"
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
              )}

              {(categoryNumber === 2 || categoryNumber === 6) && (
                <label className="flex items-center gap-2 rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-xs">
                  <input
                    type="checkbox"
                    checked={isPhysical}
                    onChange={(e) => setIsPhysical(e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                  <span>
                    Confirm <strong>Physical Participation</strong> (mandatory under KEC rules
                    for Category {categoryNumber})
                  </span>
                </label>
              )}

              <div>
                <Label className="text-xs">
                  {categoryNumber === 9
                    ? "Activity / Training / Programme Title *"
                    : "Event / Activity Title *"}
                </Label>
                <Input
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  placeholder="Enter exact event or programme title..."
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <Label className="text-xs">Event Duration Mode *</Label>
                  <select
                    value={isMultiDay ? "MULTI" : "SINGLE"}
                    onChange={(e) => {
                      const m = e.target.value === "MULTI";
                      setIsMultiDay(m);
                      if (!m) setEndDate(startDate);
                    }}
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="SINGLE">One-Day Activity</option>
                    <option value="MULTI">Multiple-Day Activity</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Event Start Date *</Label>
                  <Input
                    type="date"
                    value={startDate}
                    min={activeSemester?.startDate}
                    max={activeSemester?.endDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      if (!isMultiDay || endDate < e.target.value) {
                        setEndDate(e.target.value);
                      }
                    }}
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs">
                    {isMultiDay ? "Event End Date *" : "Event End Date (Auto-matched)"}
                  </Label>
                  <Input
                    type="date"
                    value={isMultiDay ? endDate : startDate}
                    min={startDate}
                    max={activeSemester?.endDate}
                    disabled={!isMultiDay}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
              </div>

              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                Duration: <strong className="text-foreground">{durationDays} day(s)</strong> (Single
                submission for multi-day event) &middot;{" "}
                {categoryNumber === 9 ? (
                  <span>
                    PaCC Suggestion: <strong className="text-foreground">Manual Mentor Scoring</strong>
                  </span>
                ) : suggestion.eligibilityError ? (
                  <span className="font-semibold text-destructive">
                    {suggestion.eligibilityError}
                  </span>
                ) : (
                  <span>
                    Suggested Points:{" "}
                    <strong className="font-mono text-primary">
                      {suggestion.suggestedPoints} pts
                    </strong>{" "}
                    ({selectedRule?.groupLabel} — {selectedRule?.optionLabel})
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">
                    Student-Claimed Points {categoryNumber === 9 ? "(Optional)" : "*"}
                  </Label>
                  <Input
                    type="number"
                    min={0}
                    value={claimedPoints}
                    onChange={(e) => setClaimedPoints(Number(e.target.value))}
                    className="mt-1 h-9 text-xs"
                    required={categoryNumber !== 9}
                  />
                </div>
                <div>
                  <Label className="text-xs">
                    Google Drive Supporting Proof Link *
                  </Label>
                  <Input
                    type="url"
                    value={proofLink}
                    onChange={(e) => {
                      setProofLink(e.target.value);
                      if (formError) setFormError("");
                    }}
                    placeholder="https://drive.google.com/file/d/..."
                    className="mt-1 h-9 text-xs"
                    required
                  />
                  {proofLink.trim().startsWith("https://") && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5">
                      <Input
                        value={proofLabel}
                        onChange={(e) => setProofLabel(e.target.value)}
                        placeholder="Optional proof title (e.g., Prize_Certificate.pdf)"
                        className="h-7 max-w-[240px] text-[11px]"
                      />
                      <DocumentInlineDownloadTrigger
                        doc={{
                          name: proofLabel.trim() || "Preview Drive Proof",
                          url: proofLink.trim(),
                          subtitle: eventTitle || "Google Drive Proof Link",
                        }}
                        onPreview={setPreviewDoc}
                      />
                    </div>
                  )}
                </div>
              </div>

              {claimDiffers && (
                <div>
                  <Label className="text-xs text-amber-700 dark:text-amber-300">
                    Explanation for Claimed Points Differing from Suggestion (Mandatory *)
                  </Label>
                  <Textarea
                    value={claimDiffReason}
                    onChange={(e) => setClaimDiffReason(e.target.value)}
                    placeholder="Explain why your claimed points differ from the automatic KEC suggestion..."
                    className="mt-1 text-xs"
                    required
                  />
                </div>
              )}

              <div>
                <Label className="text-xs">Activity Description *</Label>
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe participation details, prize achieved, venue, or training outcomes..."
                  className="mt-1 text-xs"
                  required
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSubView("overview")}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={!canMutate || liveSubmitting} className="gap-1.5 text-xs">
                  <Eye className="h-3.5 w-3.5" />
                  Preview &amp; Submit to Mentor
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {subView === "print" && (
        <SapPrintReportView
          student={{
            studentId: session?.userId,
            name: studentName,
            rollNo: studentRoll,
            regNo: resolvedProfile?.regNo ?? "",
            yearLabel: deriveYearLabel(summary.semesterNumber),
            classSection: resolvedProfile?.classSection ?? "",
            department:
              resolvedProfile?.department ?? liveSapBundle?.department ?? session?.department ?? "",
            academicYears: resolvedProfile?.academicYears ?? activeSemester?.academicYear ?? "",
            batchNo: resolvedProfile?.batchNo ?? liveSapBundle?.batchNo ?? "",
            mentorName:
              resolvedProfile?.mentorName ??
              liveSapBundle?.assignedMentorCode ??
              session?.mentorName ??
              "",
            mentorCode:
              resolvedProfile?.mentorId ??
              liveSapBundle?.assignedMentorCode ??
              session?.mentorCode ??
              "",
            photoUrl: resolvedProfile?.photoUrl ?? null,
            signatureUrl: resolvedProfile?.signatureUrl ?? null,
          }}
          summary={summary}
          submissions={effectiveSubmissions}
          scoringRules={effectiveScoringRules}
        />
      )}

      {/* Submission Preview Confirmation Dialog */}
      <Dialog
        open={previewSubmitOpen}
        onOpenChange={setPreviewSubmitOpen}
        title="Confirm SAP Submission Preview"
        description={`Verify all activity details before sending to ${resolvedProfile?.mentorName ?? session?.mentorName ?? "Mentor"} (${resolvedProfile?.mentorId ?? liveSapBundle?.assignedMentorCode ?? session?.mentorCode ?? ""}). Submitted items cannot be edited directly.`}
        maxWidthClass="max-w-xl"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={liveSubmitting}
              onClick={() => setPreviewSubmitOpen(false)}
            >
              Back to Edit
            </Button>
            <Button type="button" size="sm" disabled={!canMutate || liveSubmitting} onClick={() => void confirmFinalSubmit()}>
              {liveSubmitting ? "Submitting..." : "Confirm & Submit SAP Activity"}
            </Button>
          </>
        }
      >
        <div className="space-y-2.5 text-xs">
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <div>
              <strong>Semester:</strong> Semester {activeSemester?.semesterNumber} (
              {activeSemester?.academicYear})
            </div>
            <div>
              <strong>Category {categoryNumber}:</strong>{" "}
              {SAP_CATEGORIES.find((c) => c.categoryNumber === categoryNumber)?.title}
            </div>
            <div>
              <strong>Criterion / Type:</strong>{" "}
              {categoryNumber === 9
                ? paccType
                : `${selectedRule?.groupLabel} — ${selectedRule?.optionLabel}`}
            </div>
            <div>
              <strong>Title:</strong> {eventTitle}
            </div>
            <div>
              <strong>Dates:</strong> {formatDateDDMMYYYY(startDate)}
              {isMultiDay && endDate !== startDate ? ` to ${formatDateDDMMYYYY(endDate)}` : ""} ({durationDays} day(s))
            </div>
            <div>
              <strong>Suggested / Claimed Points:</strong>{" "}
              {suggestion.suggestedPoints !== null ? suggestion.suggestedPoints : "Manual"} /{" "}
              <strong className="text-primary">{claimedPoints} pts</strong>
            </div>
            <div>
              <strong>Supporting Proof (Google Drive):</strong>{" "}
              <button
                type="button"
                onClick={() =>
                  setPreviewDoc({
                    name: proofLabel.trim() || `${eventTitle} Proof`,
                    url: proofLink.trim(),
                    subtitle: "Google Drive Proof Preview",
                  })
                }
                className="font-mono text-primary underline"
              >
                {proofLink}
              </button>
            </div>
          </div>
          {claimDiffReason && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px]">
              <strong>Claim Difference Note:</strong> {claimDiffReason}
            </div>
          )}
        </div>
      </Dialog>

      {/* Clarification Response Dialog */}
      <Dialog
        open={Boolean(clarTarget)}
        onOpenChange={(o) => !o && setClarTarget(null)}
        title={clarTarget ? `Respond to Clarification — ${clarTarget.id}` : "Clarification"}
        description={
          clarTarget?.mentorReview?.remarks ??
          "Provide requested clarification and optional updated proof for Mentor re-review."
        }
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setClarTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" form="sap-clar-form" size="sm" disabled={!canMutate || liveSubmitting}>
              {liveSubmitting ? "Sending..." : "Send Clarification"}
            </Button>
          </>
        }
      >
        <form id="sap-clar-form" onSubmit={handleSubmitClarification} className="space-y-3 text-xs">
          <div>
            <Label className="text-xs">Clarification Response *</Label>
            <Textarea
              value={clarMsg}
              onChange={(e) => setClarMsg(e.target.value)}
              placeholder="Explain details requested by your Mentor..."
              className="mt-1 text-xs"
              required
            />
          </div>
          <div>
            <Label className="text-xs">Updated Google Drive Proof Link (Optional)</Label>
            <Input
              type="url"
              value={clarProofLink}
              onChange={(e) => setClarProofLink(e.target.value)}
              placeholder="https://drive.google.com/file/d/..."
              className="mt-1 h-9 text-xs"
            />
          </div>
        </form>
      </Dialog>

      {/* Controlled Correction Request Dialog */}
      <Dialog
        open={Boolean(corrTarget)}
        onOpenChange={(o) => !o && setCorrTarget(null)}
        title={corrTarget ? `Request Correction — ${corrTarget.id}` : "Request Correction"}
        description="Submitted SAP records are locked. Mentor/Admin authorization is required for edits."
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setCorrTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" form="sap-corr-form" size="sm" disabled={!canMutate}>
              Submit Correction Request
            </Button>
          </>
        }
      >
        <form id="sap-corr-form" onSubmit={handleSubmitCorrectionRequest} className="space-y-3 text-xs">
          <div>
            <Label className="text-xs">Updated Event Title</Label>
            <Input
              value={corrTitle}
              onChange={(e) => setCorrTitle(e.target.value)}
              className="mt-1 h-9 text-xs"
            />
          </div>
          <div>
            <Label className="text-xs">Updated Claimed Points</Label>
            <Input
              type="number"
              min={0}
              value={corrClaim}
              onChange={(e) => setCorrClaim(e.target.value)}
              className="mt-1 h-9 text-xs"
            />
          </div>
          <div>
            <Label className="text-xs">Mandatory Reason for Correction *</Label>
            <Textarea
              value={corrReason}
              onChange={(e) => setCorrReason(e.target.value)}
              placeholder="Explain why correction is required..."
              className="mt-1 text-xs"
              required
            />
          </div>
        </form>
      </Dialog>

      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
    </div>
  );
}
