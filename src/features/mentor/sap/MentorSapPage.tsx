import * as React from "react";
import {
  Award,
  CheckCircle2,
  Clock,
  Eye,
  Lock,
  MessageSquareWarning,
  Printer,
  XCircle,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveRoleSapBundle } from "@/services/liveRolePortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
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
import { MOCK_MENTOR_PROFILE, MOCK_MENTOR_STUDENTS } from "@/services/mockRoleDatabase";
import { getResolvedStudentProfile } from "@/services/mockStudentDatabase";
import { loadSapState, sapStore, subscribeSapStore } from "@/services/sapStore";
import type { SapCategoryNumber, SapSubmission } from "@/types/sap";

function deriveYearLabel(semNo: number): string {
  if (semNo <= 2) return "I Year";
  if (semNo <= 4) return "II Year";
  if (semNo <= 6) return "III Year";
  return "IV Year";
}

export function MentorSapPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveSapBundle,
    loading: liveSapLoading,
    error: liveSapError,
    reload: reloadLiveSap,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session
        ? fetchLiveRoleSapBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [sapState, setSapState] = React.useState(() => loadSapState());
  React.useEffect(() => {
    if (isLiveSupabase) return;
    return subscribeSapStore(() => setSapState(loadSapState()));
  }, [isLiveSupabase]);

  const mentorId =
    session?.role === "mentor" ? session.identifier : isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.mentorId;
  const mentorName =
    session?.role === "mentor" ? session.name : isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.name;

  // Strictly scope submissions to students assigned to this Mentor
  const assignedSubmissions = React.useMemo(
    () =>
      isLiveSupabase
        ? []
        : sapState.submissions.filter(
            (s) => s.assignedMentorId.toUpperCase() === mentorId.trim().toUpperCase()
          ),
    [isLiveSupabase, sapState.submissions, mentorId]
  );

  const [queueFilter, setQueueFilter] = React.useState<
    "PENDING" | "CLARIFICATION_REQUESTED" | "APPROVED" | "REJECTED" | "ALL"
  >("PENDING");
  const [yearFilter, setYearFilter] = React.useState("All");
  const [semFilter, setSemFilter] = React.useState("All");
  const [catFilter, setCatFilter] = React.useState<"All" | SapCategoryNumber>("All");
  const [searchQuery, setSearchQuery] = React.useState("");

  // Review Modal State
  const [reviewTarget, setReviewTarget] = React.useState<{
    sub: SapSubmission;
    decision: "APPROVED" | "REJECTED" | "CLARIFICATION_REQUESTED";
  } | null>(null);
  const [awardedInput, setAwardedInput] = React.useState<string>("");
  const [reviewRemarks, setReviewRemarks] = React.useState("");

  // Student Correction Request Decision Modal
  const [corrReviewTarget, setCorrReviewTarget] = React.useState<{
    submissionId: string;
    correctionId: string;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [corrDecisionRemarks, setCorrDecisionRemarks] = React.useState("");

  // Print Report Selector State
  const assignedStudentList = React.useMemo(() => {
    const map = new Map<string, { rollNo: string; name: string; classSection: string; department: string; academicYears: string }>();
    for (const s of assignedSubmissions) {
      if (!map.has(s.studentRoll)) {
        map.set(s.studentRoll, {
          rollNo: s.studentRoll,
          name: s.studentName,
          classSection: s.classSection,
          department: s.department,
          academicYears: "2022 – 2026",
        });
      }
    }
    if (mentorId.toUpperCase() === MOCK_MENTOR_PROFILE.mentorId.toUpperCase()) {
      for (const stu of MOCK_MENTOR_STUDENTS) {
        if (!map.has(stu.rollNo)) {
          map.set(stu.rollNo, {
            rollNo: stu.rollNo,
            name: stu.name,
            classSection: stu.classSection,
            department: stu.department,
            academicYears: stu.academicYears,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [assignedSubmissions, mentorId]);

  const [reportStudentRoll, setReportStudentRoll] = React.useState(
    assignedStudentList[0]?.rollNo ?? ""
  );
  const [reportSemId, setReportSemId] = React.useState(
    sapState.semesters[0]?.id ?? ""
  );
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(
    null
  );

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4500);
  };

  React.useEffect(() => {
    if (
      assignedStudentList.length > 0 &&
      !assignedStudentList.some((s) => s.rollNo === reportStudentRoll)
    ) {
      setReportStudentRoll(assignedStudentList[0].rollNo);
    }
  }, [assignedStudentList, reportStudentRoll]);

  const filteredQueue = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assignedSubmissions.filter((sub) => {
      if (queueFilter !== "ALL" && sub.status !== queueFilter) return false;
      if (yearFilter !== "All" && sub.academicYear !== yearFilter) return false;
      if (semFilter !== "All" && String(sub.semesterNumber) !== semFilter) return false;
      if (catFilter !== "All" && sub.categoryNumber !== catFilter) return false;
      if (!q) return true;
      if (isLiveSupabase) {
    if (liveSapLoading && !liveSapBundle) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveSapError) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <ErrorState message={liveSapError} onRetry={() => void reloadLiveSap()} />
        </AppShell>
      );
    }

    const liveSubs = liveSapBundle?.submissions ?? [];
    const pendingLiveSubs = liveSubs.filter((s) => s.status === "PENDING");
    return (
      <AppShell
        portal="mentor"
        title="Mentor SAP Approval Console"
        subtitle={`Assigned Mentor: ${mentorName || session?.name || ""} · Live SAP Submissions`}
        breadcrumbs={[
          { label: "Mentor Portal", to: "/mentor/dashboard" },
          { label: "SAP Approvals" },
        ]}
      >
        <div className="space-y-6">
          <ReadOnlyPreviewBanner
            moduleName="Mentor SAP Approval Console"
            description="Live database SAP submissions are listed below. Mentor SAP approval/rejection actions remain read-only until dedicated SAP write RPCs are added to Supabase."
          />
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <KpiCard label="Total Cohort SAP Rows" value={`${liveSubs.length}`} subtext="Stored in Supabase" icon={Award} />
            <KpiCard label="Pending Review" value={`${pendingLiveSubs.length}`} subtext="Awaiting SAP decision RPC" icon={Clock} />
            <KpiCard
              label="Approved Submissions"
              value={`${liveSubs.filter((s) => s.status === "APPROVED").length}`}
              subtext="Max 5.0 pts / semester"
              icon={CheckCircle2}
            />
          </section>

          {liveSubs.length === 0 ? (
            <EmptyState
              icon={Award}
              title="No SAP submissions found for assigned students"
              description="Student SAP activity submissions stored in Supabase will appear here."
            />
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Cohort SAP Submissions ({liveSubs.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {liveSubs.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3.5"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-primary">{sub.studentRoll}</span>
                        <span className="font-semibold text-foreground">{sub.studentName}</span>
                        <Badge variant="outline">{sub.status}</Badge>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        {sub.eventTitle} · Sem {sub.semesterNumber} ({sub.academicYear}) · Claimed{" "}
                        {sub.claimedPoints} pts
                      </p>
                    </div>
                    <Button type="button" size="sm" disabled={!canMutate} className="text-xs">
                      Review Locked
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </AppShell>
    );
  }

  return (
        sub.id.toLowerCase().includes(q) ||
        sub.studentName.toLowerCase().includes(q) ||
        sub.studentRoll.toLowerCase().includes(q) ||
        sub.eventTitle.toLowerCase().includes(q)
      );
    });
  }, [assignedSubmissions, queueFilter, yearFilter, semFilter, catFilter, searchQuery]);

  const pendingCount = assignedSubmissions.filter((s) => s.status === "PENDING").length;
  const clarCount = assignedSubmissions.filter(
    (s) => s.status === "CLARIFICATION_REQUESTED"
  ).length;
  const approvedCount = assignedSubmissions.filter((s) => s.status === "APPROVED").length;
  const rejectedCount = assignedSubmissions.filter((s) => s.status === "REJECTED").length;
  const paccPendingCount = assignedSubmissions.filter(
    (s) => s.categoryNumber === 9 && s.status === "PENDING"
  ).length;

  const openReviewModal = (
    sub: SapSubmission,
    decision: "APPROVED" | "REJECTED" | "CLARIFICATION_REQUESTED"
  ) => {
    setReviewTarget({ sub, decision });
    setAwardedInput(
      decision === "APPROVED" ? String(sub.claimedPoints) : "0"
    );
    setReviewRemarks("");
  };

  const confirmReviewDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    if (!canMutate) {
      showToast("SAP review decisions are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      sapStore.reviewSapSubmission({
        submissionId: reviewTarget.sub.id,
        actorId: mentorId,
        actorName: mentorName,
        actorRole: "mentor",
        decision: reviewTarget.decision,
        awardedPoints: Number(awardedInput),
        remarks: reviewRemarks,
      });
      showToast(
        `SAP submission ${reviewTarget.sub.id} marked ${reviewTarget.decision}.`
      );
      setReviewTarget(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Review failed.", "err");
    }
  };

  const confirmCorrectionDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrReviewTarget) return;
    if (!canMutate) {
      showToast("SAP correction approvals are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      sapStore.decideSapCorrection({
        submissionId: corrReviewTarget.submissionId,
        correctionId: corrReviewTarget.correctionId,
        actorId: mentorId,
        actorRole: "mentor",
        decision: corrReviewTarget.decision,
        remarks: corrDecisionRemarks,
      });
      showToast(`SAP correction ${corrReviewTarget.decision.toLowerCase()}.`);
      setCorrReviewTarget(null);
      setCorrDecisionRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Correction failed.", "err");
    }
  };

  const activeReportSemester =
    sapState.semesters.find((s) => s.id === reportSemId) ?? sapState.semesters[0];
  const selectedReportStu =
    assignedStudentList.find((s) => s.rollNo === reportStudentRoll) ??
    assignedStudentList[0];
  const resolvedDefaultPhoto =
    selectedReportStu?.rollNo === "22CSE048"
      ? getResolvedStudentProfile().photoUrl
      : null;

  const reportSummary = selectedReportStu && activeReportSemester
    ? computeStudentSapSemesterSummary({
        studentRoll: selectedReportStu.rollNo,
        academicYear: activeReportSemester.academicYear,
        semesterNumber: activeReportSemester.semesterNumber,
        semesterStatus: activeReportSemester.status,
        degreeProgram: "BE/BTech",
        submissions: sapState.submissions,
      })
    : null;

  if (isLiveSupabase) {
    if (liveSapLoading && !liveSapBundle) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveSapError) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <ErrorState message={liveSapError} onRetry={() => void reloadLiveSap()} />
        </AppShell>
      );
    }

    const liveSubs = liveSapBundle?.submissions ?? [];
    const pendingLiveSubs = liveSubs.filter((s) => s.status === "PENDING");
    return (
      <AppShell
        portal="mentor"
        title="Mentor SAP Approval Console"
        subtitle={`Assigned Mentor: ${mentorName || session?.name || ""} · Live SAP Submissions`}
        breadcrumbs={[
          { label: "Mentor Portal", to: "/mentor/dashboard" },
          { label: "SAP Approvals" },
        ]}
      >
        <div className="space-y-6">
          <ReadOnlyPreviewBanner
            moduleName="Mentor SAP Approval Console"
            description="Live database SAP submissions are listed below. Mentor SAP approval/rejection actions remain read-only until dedicated SAP write RPCs are added to Supabase."
          />
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <KpiCard label="Total Cohort SAP Rows" value={`${liveSubs.length}`} subtext="Stored in Supabase" icon={Award} />
            <KpiCard label="Pending Review" value={`${pendingLiveSubs.length}`} subtext="Awaiting SAP decision RPC" icon={Clock} />
            <KpiCard
              label="Approved Submissions"
              value={`${liveSubs.filter((s) => s.status === "APPROVED").length}`}
              subtext="Max 5.0 pts / semester"
              icon={CheckCircle2}
            />
          </section>

          {liveSubs.length === 0 ? (
            <EmptyState
              icon={Award}
              title="No SAP submissions found for assigned students"
              description="Student SAP activity submissions stored in Supabase will appear here."
            />
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Cohort SAP Submissions ({liveSubs.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {liveSubs.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3.5"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-primary">{sub.studentRoll}</span>
                        <span className="font-semibold text-foreground">{sub.studentName}</span>
                        <Badge variant="outline">{sub.status}</Badge>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        {sub.eventTitle} · Sem {sub.semesterNumber} ({sub.academicYear}) · Claimed{" "}
                        {sub.claimedPoints} pts
                      </p>
                    </div>
                    <Button type="button" size="sm" disabled={!canMutate} className="text-xs">
                      Review Locked
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="mentor"
      title="Mentor SAP Approval Console"
      subtitle={`Assigned Mentor: ${mentorName} (${mentorId}) · Independent 2026–27 KEC SAP Review`}
      breadcrumbs={[
        { label: "Mentor Portal", to: "/mentor/dashboard" },
        { label: "SAP Approvals" },
      ]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Mentor SAP Approval Console" />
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
            label="Pending SAP Reviews"
            value={`${pendingCount}`}
            subtext={`${paccPendingCount} manual PaCC submission(s)`}
            badgeTone={pendingCount > 0 ? "warning" : "positive"}
            icon={Clock}
          />
          <KpiCard
            label="Clarifications Open"
            value={`${clarCount}`}
            subtext="Awaiting student response"
            badgeTone={clarCount > 0 ? "warning" : "neutral"}
            icon={MessageSquareWarning}
          />
          <KpiCard
            label="Approved Submissions"
            value={`${approvedCount}`}
            subtext={`${rejectedCount} rejected across cohort`}
            badgeTone="positive"
            icon={CheckCircle2}
          />
          <KpiCard
            label="Assigned Cohort Size"
            value={`${assignedStudentList.length}`}
            subtext="Strictly mentor-scoped records"
            icon={Award}
          />
        </section>

        <Tabs defaultValue="queue">
          <TabsList className="flex-wrap print:hidden">
            <TabsTrigger value="queue">SAP Approval Queue ({pendingCount})</TabsTrigger>
            <TabsTrigger value="reports">Student SAP Summary &amp; A4 Print</TabsTrigger>
          </TabsList>

          <TabsContent value="queue" className="space-y-4">
            <Card>
              <CardHeader className="space-y-3 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    Assigned Cohort SAP Submissions ({filteredQueue.length})
                  </CardTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ["PENDING", `Pending (${pendingCount})`],
                        ["CLARIFICATION_REQUESTED", `Clarification (${clarCount})`],
                        ["APPROVED", `Approved (${approvedCount})`],
                        ["REJECTED", `Rejected (${rejectedCount})`],
                        ["ALL", `All (${assignedSubmissions.length})`],
                      ] as const
                    ).map(([k, lbl]) => (
                      <Button
                        key={k}
                        type="button"
                        size="sm"
                        variant={queueFilter === k ? "default" : "outline"}
                        onClick={() => setQueueFilter(k)}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        {lbl}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search roll no, student, event, ID..."
                    className="h-8 text-xs"
                  />
                  <select
                    value={yearFilter}
                    onChange={(e) => setYearFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Academic Years</option>
                    {sapState.academicYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                  <select
                    value={semFilter}
                    onChange={(e) => setSemFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">All Semesters</option>
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                      <option key={n} value={String(n)}>
                        Semester {n}
                      </option>
                    ))}
                  </select>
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
                    <option value="All">All 9 Categories</option>
                    {SAP_CATEGORIES.map((c) => (
                      <option key={c.categoryNumber} value={String(c.categoryNumber)}>
                        {c.categoryNumber}. {c.shortTitle}
                      </option>
                    ))}
                  </select>
                </div>
              </CardHeader>

              <CardContent className="space-y-3">
                {filteredQueue.length === 0 ? (
                  <EmptyState
                    title="No SAP submissions match this filter"
                    description="Switch queue tabs or adjust search/semester filters."
                  />
                ) : (
                  filteredQueue.map((sub) => {
                    const semCfg = sapState.semesters.find(
                      (s) =>
                        s.academicYear === sub.academicYear &&
                        s.semesterNumber === sub.semesterNumber
                    );
                    const semBlocked = semCfg?.status !== "OPEN";

                    if (isLiveSupabase) {
    if (liveSapLoading && !liveSapBundle) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveSapError) {
      return (
        <AppShell portal="mentor" title="Mentor SAP Approval Console">
          <ErrorState message={liveSapError} onRetry={() => void reloadLiveSap()} />
        </AppShell>
      );
    }

    const liveSubs = liveSapBundle?.submissions ?? [];
    const pendingLiveSubs = liveSubs.filter((s) => s.status === "PENDING");
    return (
      <AppShell
        portal="mentor"
        title="Mentor SAP Approval Console"
        subtitle={`Assigned Mentor: ${mentorName || session?.name || ""} · Live SAP Submissions`}
        breadcrumbs={[
          { label: "Mentor Portal", to: "/mentor/dashboard" },
          { label: "SAP Approvals" },
        ]}
      >
        <div className="space-y-6">
          <ReadOnlyPreviewBanner
            moduleName="Mentor SAP Approval Console"
            description="Live database SAP submissions are listed below. Mentor SAP approval/rejection actions remain read-only until dedicated SAP write RPCs are added to Supabase."
          />
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <KpiCard label="Total Cohort SAP Rows" value={`${liveSubs.length}`} subtext="Stored in Supabase" icon={Award} />
            <KpiCard label="Pending Review" value={`${pendingLiveSubs.length}`} subtext="Awaiting SAP decision RPC" icon={Clock} />
            <KpiCard
              label="Approved Submissions"
              value={`${liveSubs.filter((s) => s.status === "APPROVED").length}`}
              subtext="Max 5.0 pts / semester"
              icon={CheckCircle2}
            />
          </section>

          {liveSubs.length === 0 ? (
            <EmptyState
              icon={Award}
              title="No SAP submissions found for assigned students"
              description="Student SAP activity submissions stored in Supabase will appear here."
            />
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Cohort SAP Submissions ({liveSubs.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {liveSubs.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3.5"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-primary">{sub.studentRoll}</span>
                        <span className="font-semibold text-foreground">{sub.studentName}</span>
                        <Badge variant="outline">{sub.status}</Badge>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        {sub.eventTitle} · Sem {sub.semesterNumber} ({sub.academicYear}) · Claimed{" "}
                        {sub.claimedPoints} pts
                      </p>
                    </div>
                    <Button type="button" size="sm" disabled={!canMutate} className="text-xs">
                      Review Locked
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </AppShell>
    );
  }

  return (
                      <div
                        key={sub.id}
                        className="space-y-2.5 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs"
                      >
                        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-primary">
                                {sub.id}
                              </span>
                              <span className="font-semibold text-foreground">
                                {sub.studentName} ({sub.studentRoll})
                              </span>
                              <Badge variant="outline" className="font-mono text-[10px]">
                                {deriveYearLabel(sub.semesterNumber)} · {sub.classSection} ·
                                Sem {sub.semesterNumber}
                              </Badge>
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
                              {semBlocked && (
                                <Badge variant="secondary" className="gap-1 text-[10px]">
                                  <Lock className="h-2.5 w-2.5" />
                                  Sem {semCfg?.status}
                                </Badge>
                              )}
                            </div>

                            <div className="mt-1 font-medium text-foreground">
                              {sub.eventTitle} —{" "}
                              <span className="text-muted-foreground">
                                Cat {sub.categoryNumber}: {sub.categoryTitle} (
                                {sub.academicYear})
                              </span>
                            </div>

                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {sub.categoryNumber === 9
                                ? `PaCC Type: ${sub.paccActivityType} · Organizer: ${sub.organizerDetails}`
                                : `KEC Criterion: ${sub.ruleGroupLabel} — ${sub.ruleOptionLabel}`}
                              {" · "}Dates: {sub.startDate}
                              {sub.isMultiDay && sub.endDate !== sub.startDate
                                ? ` to ${sub.endDate} (${sub.durationDays}d)`
                                : ""}
                            </div>

                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              Suggested:{" "}
                              <strong className="font-mono text-foreground">
                                {sub.suggestedPoints !== null
                                  ? `${sub.suggestedPoints} pts`
                                  : "Manual (PaCC)"}
                              </strong>{" "}
                              &middot; Student Claimed:{" "}
                              <strong className="font-mono text-primary">
                                {sub.claimedPoints} pts
                              </strong>
                              {sub.mentorReview && (
                                <>
                                  {" "}
                                  &middot; Awarded:{" "}
                                  <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                                    {sub.mentorReview.awardedPoints} pts
                                  </strong>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap gap-1.5">
                            {sub.evidence.fileName && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setPreviewDoc({
                                    name: sub.evidence.fileName,
                                    url: sub.evidence.fileUrl ?? null,
                                    subtitle: `${sub.id} · ${sub.studentRoll}`,
                                  })
                                }
                                className="h-8 gap-1 text-xs"
                              >
                                <Eye className="h-3.5 w-3.5" />
                                Proof
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              disabled={!canMutate || semBlocked}
                              onClick={() => openReviewModal(sub, "APPROVED")}
                              className="h-8 gap-1 text-xs"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!canMutate || semBlocked}
                              onClick={() =>
                                openReviewModal(sub, "CLARIFICATION_REQUESTED")
                              }
                              className="h-8 gap-1 text-xs"
                            >
                              Clarify
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={!canMutate || semBlocked}
                              onClick={() => openReviewModal(sub, "REJECTED")}
                              className="h-8 gap-1 text-xs"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                          </div>
                        </div>

                        <p className="text-foreground">{sub.description}</p>

                        {sub.claimDifferenceReason && (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                            <strong>Student Claim Explanation:</strong>{" "}
                            {sub.claimDifferenceReason}
                          </div>
                        )}

                        {sub.clarificationResponse && (
                          <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-1.5 text-[11px] text-foreground">
                            <strong>Student Clarification Response:</strong>{" "}
                            {sub.clarificationResponse.message}
                          </div>
                        )}

                        <DocumentInlineDownloadTrigger
                          doc={{
                            name: sub.evidence.fileName,
                            url: sub.evidence.fileUrl ?? null,
                            subtitle: `${sub.id} · Supporting Proof`,
                          }}
                          onPreview={setPreviewDoc}
                        />

                        {sub.correctionHistory
                          .filter((c) => c.status === "PENDING")
                          .map((c) => (
                            <div
                              key={c.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-card p-2.5 text-[11px]"
                            >
                              <div>
                                <Badge variant="warning" className="mr-2 text-[10px]">
                                  Correction Requested
                                </Badge>
                                <span>{c.reason}</span>
                                {c.proposedClaimedPoints !== undefined && (
                                  <span className="ml-2 font-mono text-primary">
                                    (Claim: {c.proposedClaimedPoints} pts)
                                  </span>
                                )}
                              </div>
                              <div className="flex gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  disabled={!canMutate}
                                  className="h-7 text-[11px]"
                                  onClick={() => {
                                    setCorrDecisionRemarks("");
                                    setCorrReviewTarget({
                                      submissionId: sub.id,
                                      correctionId: c.id,
                                      decision: "REJECTED",
                                    });
                                  }}
                                >
                                  Reject Correction
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={!canMutate}
                                  className="h-7 text-[11px]"
                                  onClick={() => {
                                    setCorrDecisionRemarks("");
                                    setCorrReviewTarget({
                                      submissionId: sub.id,
                                      correctionId: c.id,
                                      decision: "APPROVED",
                                    });
                                  }}
                                >
                                  Approve Correction
                                </Button>
                              </div>
                            </div>
                          ))}
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="reports" className="space-y-4">
            <Card className="print:hidden">
              <CardContent className="flex flex-wrap items-center gap-3 p-4 text-xs">
                <div>
                  <Label className="text-[11px] text-muted-foreground">Assigned Student</Label>
                  <select
                    value={reportStudentRoll}
                    onChange={(e) => setReportStudentRoll(e.target.value)}
                    className="mt-1 block h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    {assignedStudentList.map((stu) => (
                      <option key={stu.rollNo} value={stu.rollNo}>
                        {stu.rollNo} · {stu.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-[11px] text-muted-foreground">Semester Window</Label>
                  <select
                    value={reportSemId}
                    onChange={(e) => setReportSemId(e.target.value)}
                    className="mt-1 block h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    {sapState.semesters.map((sem) => (
                      <option key={sem.id} value={sem.id}>
                        {sem.academicYear} · Sem {sem.semesterNumber} ({sem.status})
                      </option>
                    ))}
                  </select>
                </div>
                {reportSummary && (
                  <div className="ml-auto flex items-center gap-2 pt-4">
                    <Badge variant="outline" className="font-mono text-xs">
                      Approved: {reportSummary.totalApprovedPoints} pts (PaCC:{" "}
                      {reportSummary.paccApprovedPoints})
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => window.print()}
                      className="h-8 gap-1 text-xs"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Print A4 SAP Report
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {selectedReportStu && reportSummary && (
              <SapPrintReportView
                student={{
                  name: selectedReportStu.name,
                  rollNo: selectedReportStu.rollNo,
                  yearLabel: deriveYearLabel(reportSummary.semesterNumber),
                  classSection: selectedReportStu.classSection,
                  department: selectedReportStu.department,
                  academicYears: selectedReportStu.academicYears,
                  mentorName,
                  photoUrl: resolvedDefaultPhoto,
                }}
                summary={reportSummary}
                submissions={sapState.submissions}
                scoringRules={sapState.scoringRules}
              />
            )}
          </TabsContent>
        </Tabs>

        {/* Review Decision Modal */}
        <Dialog
          open={Boolean(reviewTarget)}
          onOpenChange={(o) => !o && setReviewTarget(null)}
          title={
            reviewTarget
              ? `${reviewTarget.decision} — ${reviewTarget.sub.id}`
              : "Review SAP"
          }
          description={
            reviewTarget?.sub.categoryNumber === 9
              ? "PaCC Manual Scoring: Enter manually determined awarded points and reason."
              : "Verify supporting proof against official KEC scoring criteria before confirming."
          }
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReviewTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="mentor-sap-review-form"
                size="sm"
                disabled={!canMutate}
                variant={reviewTarget?.decision === "REJECTED" ? "destructive" : "default"}
              >
                Confirm {reviewTarget?.decision}
              </Button>
            </>
          }
        >
          {reviewTarget && (
            <form
              id="mentor-sap-review-form"
              onSubmit={confirmReviewDecision}
              className="space-y-3 text-xs"
            >
              <div className="rounded-lg border border-border bg-muted/30 p-2.5 text-[11px]">
                <div>
                  <strong>Student:</strong> {reviewTarget.sub.studentName} (
                  {reviewTarget.sub.studentRoll})
                </div>
                <div>
                  <strong>Event:</strong> {reviewTarget.sub.eventTitle}
                </div>
                <div>
                  <strong>Suggested / Claimed:</strong>{" "}
                  {reviewTarget.sub.suggestedPoints ?? "Manual"} /{" "}
                  {reviewTarget.sub.claimedPoints} pts
                </div>
              </div>

              {reviewTarget.decision === "APPROVED" && (
                <div>
                  <Label className="text-xs">
                    Final Marks Awarded{" "}
                    {reviewTarget.sub.categoryNumber === 9 ? "(PaCC Manual *)" : "*"}
                  </Label>
                  <Input
                    type="number"
                    min={0}
                    value={awardedInput}
                    onChange={(e) => setAwardedInput(e.target.value)}
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
              )}

              <div>
                <Label className="text-xs">
                  Mentor Remarks{" "}
                  {reviewTarget.decision !== "APPROVED" ||
                  reviewTarget.sub.categoryNumber === 9 ||
                  Number(awardedInput) !== reviewTarget.sub.claimedPoints
                    ? "(Mandatory *)"
                    : "(Recommended)"}
                </Label>
                <Textarea
                  value={reviewRemarks}
                  onChange={(e) => setReviewRemarks(e.target.value)}
                  placeholder="Enter verification notes, scoring override reason, or PaCC award basis..."
                  className="mt-1 text-xs"
                  required={
                    reviewTarget.decision !== "APPROVED" ||
                    reviewTarget.sub.categoryNumber === 9 ||
                    Number(awardedInput) !== reviewTarget.sub.claimedPoints
                  }
                />
              </div>
            </form>
          )}
        </Dialog>

        {/* Correction Decision Modal */}
        <Dialog
          open={Boolean(corrReviewTarget)}
          onOpenChange={(o) => !o && setCorrReviewTarget(null)}
          title={
            corrReviewTarget
              ? `${corrReviewTarget.decision} Correction Request`
              : "Correction Review"
          }
          description="Mandatory remarks required when approving or rejecting a student's correction request."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCorrReviewTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="mentor-sap-corr-form"
                size="sm"
                disabled={!canMutate}
                variant={corrReviewTarget?.decision === "REJECTED" ? "destructive" : "default"}
              >
                Confirm {corrReviewTarget?.decision}
              </Button>
            </>
          }
        >
          <form
            id="mentor-sap-corr-form"
            onSubmit={confirmCorrectionDecision}
            className="space-y-2 text-xs"
          >
            <Label className="text-xs">Mandatory Decision Remarks *</Label>
            <Textarea
              value={corrDecisionRemarks}
              onChange={(e) => setCorrDecisionRemarks(e.target.value)}
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
