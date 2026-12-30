import * as React from "react";
import { Link } from "react-router-dom";
import { AlertCircle, CheckCircle2, Eye, RefreshCw, RotateCcw, ShieldCheck, XCircle } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { ReopenWorkflowDialog } from "@/features/shared/ReopenWorkflowDialog";
import { calculateCaPercent, normalizeCatScoreTo100, sortSubjectsDefaultOrder } from "@/domain/sgiRules";
import {
  HistoricalAcademicResultsPanel,
  buildHistoricalAcademicEntries,
} from "@/features/shared/HistoricalAcademicResultsPanel";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import {
  StudentSemesterInspectionModals,
  useStudentSemesterInspection,
} from "@/features/shared/StudentSemesterInspectionModals";
import { StudentRegistrationApplicationsList } from "@/features/shared/StudentRegistrationApplicationsList";
import { StudentWorkflowControlList } from "@/features/shared/StudentWorkflowControlList";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  fetchLiveStudentRegistrations,
  reviewLiveStudentRegistration,
  type LivePendingRegistrationItem,
} from "@/services/liveRolePortalService";
import { rolePortalService } from "@/services/rolePortalService";
import {
  isIsolatedWorkflowPreview,
  supabaseSemesterWorkflowApi,
  type LiveApprovalQueueItem,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import type { ApprovalItem } from "@/types/sgi";

interface NormalizedApprovalViewItem {
  id: string;
  workflowId?: string;
  studentId?: string;
  studentLabel: string;
  semester: number;
  batchSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  type: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  submittedAt: string;
  remarks: string;
  reviewerRemarks?: string | null;
  payload?: Record<string, unknown>;
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asArray(val: unknown): Array<Record<string, unknown>> {
  return Array.isArray(val) ? val.map(asRecord) : [];
}

function formatNum(val: unknown, fallback = "—"): string {
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  if (typeof val === "string" && val.trim() !== "") return val.trim();
  return fallback;
}

export function MentorApprovalsPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const allowMockPreview = isIsolatedWorkflowPreview(session);
  const inspection = useStudentSemesterInspection();

  const { data, loading, error, reload } = usePortalQuery<{
    queue: LiveApprovalQueueItem[] | ApprovalItem[];
    workflows: LiveManageableWorkflowItem[];
    registrations: LivePendingRegistrationItem[];
  }>(async () => {
    if (isLiveSupabase && session) {
      const [queue, workflows, registrations] = await Promise.all([
        supabaseSemesterWorkflowApi.fetchMentorApprovalQueue(),
        supabaseSemesterWorkflowApi.fetchManageableWorkflows(),
        fetchLiveStudentRegistrations(session),
      ]);
      return { queue, workflows, registrations };
    }
    if (!allowMockPreview) {
      return { queue: [], workflows: [], registrations: [] };
    }
    const queue = await rolePortalService.fetchMentorApprovals();
    return { queue, workflows: [], registrations: [] };
  }, [isLiveSupabase, allowMockPreview, session]);

  const [mockQueue, setMockQueue] = React.useState<ApprovalItem[] | null>(null);
  const [activeTab, setActiveTab] = React.useState<"queue" | "workflows" | "registrations">("queue");
  const [statusFilter, setStatusFilter] = React.useState<string>("pending");
  const [typeFilter, setTypeFilter] = React.useState<string>("All");
  const [selected, setSelected] = React.useState<NormalizedApprovalViewItem | null>(null);
  const [reopenTarget, setReopenTarget] = React.useState<LiveManageableWorkflowItem | null>(null);
  const [historicalTarget, setHistoricalTarget] =
    React.useState<LiveManageableWorkflowItem | null>(null);
  const [decisionRemarks, setDecisionRemarks] = React.useState("");
  const [deciding, setDeciding] = React.useState(false);
  const [actionError, setActionError] = React.useState("");
  const [toastMsg, setToastMsg] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  React.useEffect(() => {
    if (!isLiveSupabase && allowMockPreview && data?.queue && !mockQueue) {
      setMockQueue(data.queue as ApprovalItem[]);
    }
  }, [isLiveSupabase, allowMockPreview, data, mockQueue]);

  if (!isLiveSupabase && !allowMockPreview) {
    return (
      <AppShell portal="mentor" title="Approvals Queue">
        <EmptyState
          title="Authenticated Mentor or Admin Session Required"
          description="Sign in with a verified Supabase Mentor or Admin account to review and decide student academic approvals."
        />
      </AppShell>
    );
  }

  if (loading && !data) {
    return (
      <AppShell portal="mentor" title="Approvals Queue">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell portal="mentor" title="Approvals Queue">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  const workflows = data?.workflows ?? [];
  const normalizedList: NormalizedApprovalViewItem[] = isLiveSupabase
    ? ((data?.queue ?? []) as LiveApprovalQueueItem[]).map((row) => ({
        id: row.id,
        workflowId: row.workflowId,
        studentId: row.studentId,
        studentLabel: `${row.studentName} (${row.rollNo})`,
        semester: row.semesterNo,
        batchSemesterStatus: row.batchSemesterStatus ?? null,
        type: row.typeLabel,
        status: row.status,
        submittedAt: formatDateTime12h(row.submittedAt),
        remarks:
          row.studentRemarks ||
          row.reviewerRemarks ||
          `${row.typeLabel} submission for Semester ${row.semesterNo}.`,
        reviewerRemarks: row.reviewerRemarks,
        payload: row.payload,
      }))
    : ((mockQueue ?? (data?.queue as ApprovalItem[] | null) ?? []) as ApprovalItem[]).map((item) => ({
        id: item.id,
        studentLabel: "Aarav Karthik (22CS048) · Mock Preview",
        semester: item.semester,
        type: item.type,
        status: item.status,
        submittedAt: item.submittedAt,
        remarks: item.remarks ?? "",
        reviewerRemarks: null,
      }));

  const pendingCount = normalizedList.filter((a) => a.status === "pending").length;
  const approvedCount = normalizedList.filter((a) => a.status === "approved").length;
  const rejectedCount = normalizedList.filter((a) => a.status === "rejected").length;

  const visible = normalizedList.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (typeFilter !== "All" && item.type !== typeFilter) return false;
    return true;
  });

  const processDecision = async (decision: "approved" | "rejected") => {
    if (!selected || deciding) return;
    setActionError("");
    const trimmed = decisionRemarks.trim();
    if (decision === "rejected" && trimmed.length < 3) {
      setActionError("Rejection remarks (minimum 3 characters) are required before returning a submission.");
      return;
    }

    if (isLiveSupabase) {
      setDeciding(true);
      try {
        await supabaseSemesterWorkflowApi.decideApproval(
          selected.id,
          decision === "approved" ? "APPROVE" : "REJECT",
          trimmed || undefined
        );
        const decidedId = selected.id;
        setSelected(null);
        setDecisionRemarks("");
        await reload();
        setToastMsg(
          `Request ${decidedId.slice(0, 8)} ${decision === "approved" ? "APPROVED" : "REJECTED"} in database.`
        );
        window.setTimeout(() => setToastMsg(""), 4000);
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : "Failed to submit approval decision."
        );
      } finally {
        setDeciding(false);
      }
      return;
    }

    if (!allowMockPreview) return;

    setMockQueue(
      ((mockQueue ?? (data?.queue as ApprovalItem[] | null) ?? []) as ApprovalItem[]).map((item) =>
        item.id === selected.id
          ? {
              ...item,
              status: decision,
              remarks: trimmed || item.remarks || `Marked ${decision} in local preview.`,
            }
          : item
      )
    );
    setSelected(null);
    setDecisionRemarks("");
    setToastMsg(
      `[Local Preview] Approval ${selected.id} ${decision === "approved" ? "APPROVED" : "REJECTED"} in memory only.`
    );
    window.setTimeout(() => setToastMsg(""), 3500);
  };

  const selectedWorkflow =
    selected?.workflowId
      ? workflows.find((w) => w.workflowId === selected.workflowId) ?? null
      : null;

  const selectedSemesterStatus =
    selected?.batchSemesterStatus ?? selectedWorkflow?.batchSemesterStatus ?? null;
  const isSelectedSemesterFrozen = Boolean(
    isLiveSupabase && selectedSemesterStatus && selectedSemesterStatus !== "OPEN"
  );

  const selectedPayload = asRecord(selected?.payload);
  const nestedSnapshot = asRecord(selectedPayload.snapshot);
  const selectedSnapshot =
    Object.keys(nestedSnapshot).length > 0 ? nestedSnapshot : selectedPayload;
  const selectedSgiInputs = asRecord(selectedPayload.inputs);
  const selectedSgiWeights = asRecord(selectedPayload.weights);
  const selectedOtherProjects = asArray(selectedSgiInputs.other_projects);

  return (
    <AppShell
      portal="mentor"
      title="Mentor Approvals Console"
      subtitle={
        isLiveSupabase
          ? "Inspect Assigned Student Submissions, Approve/Reject Stages & Reopen Locked Steps"
          : "Inspect Student Submissions & Approve/Reject Verification Stages · Local Dev Preview"
      }
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Approvals Queue" }]}
    >
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {[
            { key: "pending", label: "Pending Review", count: pendingCount, variant: "warning" as const },
            { key: "approved", label: "Approved", count: approvedCount, variant: "success" as const },
            { key: "rejected", label: "Rejected / Returned", count: rejectedCount, variant: "destructive" as const },
          ].map((stat) => (
            <button
              key={stat.key}
              type="button"
              onClick={() => {
                setActiveTab("queue");
                setStatusFilter(stat.key);
              }}
              className={`rounded-xl border p-4 text-left transition-all ${
                statusFilter === stat.key && activeTab === "queue"
                  ? "border-primary bg-primary/8 ring-1 ring-primary/25"
                  : "border-border bg-card hover:bg-muted/30"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{stat.label}</span>
                <Badge variant={stat.variant} className="font-mono text-[10px]">
                  {stat.count}
                </Badge>
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-foreground">{stat.count}</div>
            </button>
          ))}
        </div>

        {toastMsg && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {toastMsg}
          </div>
        )}

        {actionError && !selected && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as "queue" | "workflows" | "registrations")}
        >
          <TabsList className="flex-wrap">
            <TabsTrigger value="queue">
              Approval Requests ({normalizedList.length})
            </TabsTrigger>
            <TabsTrigger value="workflows">
              Assigned Student Workflows &amp; Reopen ({workflows.length})
            </TabsTrigger>
            {isLiveSupabase && (
              <TabsTrigger value="registrations">
                Student Registrations (
                {(data?.registrations ?? []).filter((r) => r.status === "PENDING").length} pending)
              </TabsTrigger>
            )}
          </TabsList>
          <div className="mt-2 flex justify-end">
            <Link
              to="/mentor/verify"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-primary" />
              Verify Documents
            </Link>
          </div>

          <TabsContent value="queue" className="mt-4">
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-base">Approval Requests</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  {isLiveSupabase && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1 text-xs"
                      onClick={() => reload()}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Refresh
                    </Button>
                  )}
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                    <option value="withdrawn">Withdrawn</option>
                  </select>
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="All">All Types</option>
                    <option value="Semester Registration">Semester Registration</option>
                    <option value="Credit Subjects">Credit Subjects</option>
                    <option value="Verification">Verification</option>
                    <option value="Final CA Marks">Final CA Marks</option>
                    <option value="SGI Calculation">SGI Calculation</option>
                  </select>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {visible.length === 0 ? (
                  <EmptyState
                    title="No approval requests in this queue"
                    description="Switch filters to inspect previously approved or rejected requests."
                  />
                ) : (
                  visible.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/25 p-4 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-primary">
                            {isLiveSupabase ? item.id.slice(0, 8) : item.id}
                          </span>
                          <Badge variant="outline" className="text-[10px]">Sem {item.semester}</Badge>
                          <span className="text-sm font-semibold text-foreground">{item.type}</span>
                          <span className="text-xs text-muted-foreground">{item.studentLabel}</span>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.remarks} &middot; Submitted {item.submittedAt}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge
                          variant={
                            item.status === "approved"
                              ? "success"
                              : item.status === "pending"
                                ? "warning"
                                : "destructive"
                          }
                          className="capitalize"
                        >
                          {item.status}
                        </Badge>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 gap-1 text-xs"
                          onClick={() => {
                            setActionError("");
                            setSelected(item);
                            setDecisionRemarks("");
                          }}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          {item.status === "pending" ? "Inspect & Decide" : "Details"}
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="workflows" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <RotateCcw className="h-4 w-4 text-primary" />
                  Assigned Student Semester Workflows &amp; Reopen Control
                </CardTitle>
              </CardHeader>
              <CardContent>
                {!isLiveSupabase ? (
                  <EmptyState
                    title="Authenticated Supabase Session Required"
                    description="Reopening locked workflow steps executes the live database reopen_student_semester_step RPC and requires an authenticated Mentor or Admin session."
                  />
                ) : (
                  <StudentWorkflowControlList
                    workflows={workflows}
                    loading={loading}
                    onRefresh={() => void reload()}
                    onSelectReopen={(wf) => setReopenTarget(wf)}
                    onViewHistorical={(wf) => setHistoricalTarget(wf)}
                    onInspectStudent={(wf) => void inspection.openStudent(wf.studentId)}
                    onInspectSemester={(wf) =>
                      void inspection.openSemester(wf.studentId, wf.semesterNo)
                    }
                  />
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {isLiveSupabase && (
            <TabsContent value="registrations" className="mt-4">
              <StudentRegistrationApplicationsList
                title={`Assigned Student Self-Registrations (${(data?.registrations ?? []).length})`}
                emptyTitle="No student registration applications"
                emptyDescription="Self-registration applications submitted for your assigned batch/section will appear here for approval."
                registrations={data?.registrations ?? []}
                onRefresh={async () => {
                  await reload();
                }}
                onReviewDecision={(params) => reviewLiveStudentRegistration(params)}
                onSuccessMessage={(msg) => setToastMsg(msg)}
                onErrorMessage={(msg) => setActionError(msg)}
              />
            </TabsContent>
          )}
        </Tabs>

        <Dialog
          open={Boolean(selected)}
          onOpenChange={(o) => {
            if (!o && !deciding) {
              setSelected(null);
              setActionError("");
            }
          }}
          maxWidthClass="max-w-2xl"
          title={selected ? `${selected.type} — Sem ${selected.semester} (${selected.studentLabel})` : "Approval Detail"}
          description={
            isLiveSupabase
              ? "Verify student submitted marks, credit papers, rules & itemized SGI inputs before confirming decision."
              : "Verify student submitted marks, subjects & SGI weights before confirming decision (Local Dev Preview)."
          }
          footer={
            selected?.status === "pending" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deciding}
                  onClick={() => setSelected(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="gap-1"
                  disabled={deciding || isSelectedSemesterFrozen}
                  onClick={() => processDecision("rejected")}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  {deciding ? "Submitting..." : "Reject"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="gap-1"
                  disabled={deciding || isSelectedSemesterFrozen}
                  onClick={() => processDecision("approved")}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {deciding ? "Submitting..." : "Approve"}
                </Button>
              </>
            ) : (
              <>
                {isLiveSupabase &&
                  selectedWorkflow &&
                  selectedWorkflow.registrationApproved &&
                  !selectedWorkflow.hasPendingRequest && (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="gap-1"
                      disabled={isSelectedSemesterFrozen}
                      onClick={() => {
                        setSelected(null);
                        setReopenTarget(selectedWorkflow);
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reopen Workflow Step
                    </Button>
                  )}
                <Button type="button" size="sm" onClick={() => setSelected(null)}>
                  Close
                </Button>
              </>
            )
          }
        >
          {selected && (
            <div className="space-y-4 text-xs">
              {isSelectedSemesterFrozen && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Semester {selected.semester} is marked{" "}
                    <strong>{selectedSemesterStatus}</strong> by Admin. Approvals, rejections, and workflow step reopens are frozen until Admin sets this semester back to <strong>OPEN</strong>.
                  </span>
                </div>
              )}
              {actionError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}

              <div className="rounded-xl border border-border bg-muted/35 p-3.5">
                <div>
                  <strong className="text-foreground">Submission Summary:</strong> {selected.remarks}
                </div>
                {selected.reviewerRemarks && (
                  <div className="mt-1 text-foreground">
                    <strong>Reviewer Remarks:</strong> {selected.reviewerRemarks}
                  </div>
                )}
                <div className="mt-1 text-muted-foreground">
                  Submitted: {selected.submittedAt} &middot; Current State:{" "}
                  <strong className="uppercase text-foreground">{selected.status}</strong>
                </div>
              </div>

              {selected.type === "Semester Registration" && (
                <div className="rounded-xl border border-border p-3.5">
                  <div className="mb-2 font-semibold text-foreground">
                    Semester Registration Details
                  </div>
                  {isLiveSupabase ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                        <div>Dept: {formatNum(selectedPayload.department)}</div>
                        <div>Batch: {formatNum(selectedPayload.batch_no)}</div>
                        <div>Year: {formatNum(selectedPayload.year_label)}</div>
                        <div>Academic Year: {formatNum(selectedPayload.academic_year_label)}</div>
                        <div>Rule Version: v{formatNum(selectedPayload.rule_version, "1")}</div>
                        <div>
                          CAT Max: {formatNum(selectedPayload.cat1_max_marks, "100")} /{" "}
                          {formatNum(selectedPayload.cat2_max_marks, "100")} /{" "}
                          {formatNum(selectedPayload.cat3_max_marks, "100")}
                        </div>
                      </div>
                      <div className="border-t border-border/70 pt-2.5">
                        <div className="mb-1.5 font-semibold text-foreground">
                          Submitted Semester Subjects ({asArray(selectedPayload.subjects).length})
                        </div>
                        {asArray(selectedPayload.subjects).length === 0 ? (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            No explicit subjects payload attached; approval will check institutional curriculum subjects and fail closed if none exist.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {sortSubjectsDefaultOrder(
                              asArray(selectedPayload.subjects) as Array<Record<string, any>>
                            ).map((subj, idx) => (
                              <div
                                key={`${String(subj.code ?? idx)}-${idx}`}
                                className="flex items-center justify-between rounded border border-border/70 bg-muted/20 px-2.5 py-1.5 font-mono text-[11px]"
                              >
                                <span className="truncate">
                                  <strong>{formatNum(subj.code)}</strong> ·{" "}
                                  {formatNum(subj.full_name ?? subj.name)}
                                </span>
                                <span className="ml-2 shrink-0 text-muted-foreground">
                                  {formatNum(subj.credits, "0")} cr ·{" "}
                                  {subj.is_internal === false ? "NON INTERNAL" : "INTERNAL"}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {[
                        "CS3501 · Compiler Design (4 cr · Internal)",
                        "CS3502 · Distributed Systems (4 cr · Internal)",
                        "CS3503 · Machine Learning (3 cr · Internal)",
                        "CS3504 · Computer Networks Lab (2 cr · Non-internal)",
                      ].map((row) => (
                        <div key={row} className="rounded border border-border/70 bg-muted/20 px-2.5 py-1.5 font-mono text-[11px]">
                          {row}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {selected.type === "Credit Subjects" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
                    <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                      + Requested Additions
                    </div>
                    {isLiveSupabase ? (
                      asArray(selectedPayload.additions).length === 0 ? (
                        <p className="mt-1.5 text-[11px] text-muted-foreground">No additions requested.</p>
                      ) : (
                        <ul className="mt-1.5 space-y-1 font-mono text-[11px]">
                          {asArray(selectedPayload.additions).map((a, idx) => (
                            <li key={`${String(a.code)}-${idx}`}>
                              + {formatNum(a.code)} · {formatNum(a.full_name)} ({formatNum(a.credits)} cr · {formatNum(a.subject_type)})
                            </li>
                          ))}
                        </ul>
                      )
                    ) : (
                      <ul className="mt-1.5 space-y-1 font-mono text-[11px]">
                        <li>+ CS3591 · NPTEL Cloud Computing (2 cr · Internal)</li>
                      </ul>
                    )}
                  </div>
                  <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
                    <div className="font-semibold text-destructive">- Requested Deletions</div>
                    {isLiveSupabase && asArray(selectedPayload.deletions).length > 0 ? (
                      <ul className="mt-1.5 space-y-1 font-mono text-[11px]">
                        {asArray(selectedPayload.deletions).map((d, idx) => (
                          <li key={`${String(d.code)}-${idx}`}>
                            - {formatNum(d.code)} · {formatNum(d.full_name)} ({formatNum(d.credits)} cr)
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1.5 text-[11px] text-muted-foreground">
                        No existing subjects removed in this credit amendment.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {selected.type === "Verification" && (
                <div className="space-y-3 rounded-xl border border-border p-3.5">
                  <div className="flex flex-wrap justify-between gap-2 font-semibold text-foreground">
                    <span>Complete Verification Snapshot (CAT 1–3, Credit Papers &amp; History)</span>
                    <span className="font-mono text-primary">
                      {isLiveSupabase
                        ? `Rule v${formatNum(selectedSnapshot.rule_version, "1")} · Reopened: ${formatNum(selectedSnapshot.reopened_count, "0")}`
                        : "Prev GPA: 8.85 · Attendance: 90.8%"}
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="bg-muted/50 text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5">Subject</th>
                          <th className="px-2.5 py-1.5 text-center">CAT 1 (100)</th>
                          <th className="px-2.5 py-1.5 text-center">CAT 2 (100)</th>
                          <th className="px-2.5 py-1.5 text-center">CAT 3 (100)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {isLiveSupabase ? (
                          asArray(selectedSnapshot.cat_marks).length === 0 ? (
                            <tr className="border-t border-border">
                              <td colSpan={4} className="px-2.5 py-2 text-center text-muted-foreground">
                                No internal CAT mark subjects recorded in this verification snapshot.
                              </td>
                            </tr>
                          ) : (
                            sortSubjectsDefaultOrder(
                              asArray(selectedSnapshot.cat_marks).map((row) => {
                                const paper = asArray(selectedSnapshot.current_papers).find(
                                  (p) =>
                                    String(p.subject_record_id ?? "") === String(row.subject_record_id ?? "") ||
                                    String(p.code ?? "").toUpperCase() === String(row.code ?? "").toUpperCase()
                                );
                                return {
                                  ...row,
                                  is_internal: true,
                                  credits: Number(row.credits ?? paper?.credits ?? 0),
                                } as Record<string, any>;
                              })
                            ).map((row, idx) => (
                              <tr key={`${String(row.subject_record_id ?? idx)}`} className="border-t border-border">
                                <td className="px-2.5 py-1.5">{formatNum(row.code)} · {formatNum(row.full_name)}</td>
                                <td className="px-2.5 py-1.5 text-center">
                                  {row.cat1_state === "published" && row.cat1_marks != null && Number.isFinite(Number(row.cat1_marks))
                                    ? `${normalizeCatScoreTo100(Number(row.cat1_marks), Number(selectedSnapshot.cat1_max_marks ?? row.cat1_max_marks ?? 50))}/100`
                                    : row.cat1_state === "published"
                                    ? formatNum(row.cat1_marks)
                                    : String(row.cat1_state ?? "—").toUpperCase()}
                                </td>
                                <td className="px-2.5 py-1.5 text-center">
                                  {row.cat2_state === "published" && row.cat2_marks != null && Number.isFinite(Number(row.cat2_marks))
                                    ? `${normalizeCatScoreTo100(Number(row.cat2_marks), Number(selectedSnapshot.cat2_max_marks ?? row.cat2_max_marks ?? 50))}/100`
                                    : row.cat2_state === "published"
                                    ? formatNum(row.cat2_marks)
                                    : String(row.cat2_state ?? "—").toUpperCase()}
                                </td>
                                <td className="px-2.5 py-1.5 text-center">
                                  {row.cat3_state === "published" && row.cat3_marks != null && Number.isFinite(Number(row.cat3_marks))
                                    ? `${normalizeCatScoreTo100(Number(row.cat3_marks), Number(selectedSnapshot.cat3_max_marks ?? row.cat3_max_marks ?? 100))}/100`
                                    : row.cat3_state === "published"
                                    ? formatNum(row.cat3_marks)
                                    : String(row.cat3_state ?? "—").toUpperCase()}
                                </td>
                              </tr>
                            ))
                          )
                        ) : (
                          <>
                            <tr className="border-t border-border">
                              <td className="px-2.5 py-1.5">CS3501 · Compiler Design</td>
                              <td className="px-2.5 py-1.5 text-center">86</td>
                              <td className="px-2.5 py-1.5 text-center">88</td>
                              <td className="px-2.5 py-1.5 text-center">91</td>
                            </tr>
                            <tr className="border-t border-border">
                              <td className="px-2.5 py-1.5">CS3502 · Distributed Systems</td>
                              <td className="px-2.5 py-1.5 text-center">82</td>
                              <td className="px-2.5 py-1.5 text-center">85</td>
                              <td className="px-2.5 py-1.5 text-center">89</td>
                            </tr>
                          </>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5">
                      <div className="font-semibold text-foreground">
                        Active Semester Subjects (
                        {isLiveSupabase
                          ? asArray(selectedSnapshot.current_papers).length
                          : 3}
                        )
                      </div>
                      <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-muted-foreground">
                        {isLiveSupabase ? (
                          asArray(selectedSnapshot.current_papers).length === 0 ? (
                            <li>No active semester subjects recorded.</li>
                          ) : (
                            sortSubjectsDefaultOrder(
                              asArray(selectedSnapshot.current_papers) as Array<Record<string, any>>
                            ).map((p, idx) => (
                              <li key={`${String(p.subject_record_id ?? idx)}`}>
                                {formatNum(p.code)} · {formatNum(p.full_name)} ({formatNum(p.credits)} cr
                                {p.subject_type ? ` · ${formatNum(p.subject_type)}` : ""}
                                {p.category === "CREDIT_ADDITION" ? " · Added Credit" : ""})
                              </li>
                            ))
                          )
                        ) : (
                          <>
                            <li>CS3501 · Compiler Design (4 cr)</li>
                            <li>CS3502 · Distributed Systems (4 cr)</li>
                            <li>CS3591 · NPTEL Cloud Computing (2 cr)</li>
                          </>
                        )}
                      </ul>
                    </div>
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                      <div className="font-semibold text-emerald-700 dark:text-emerald-300">+ Added Papers</div>
                      <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                        {isLiveSupabase ? (
                          asArray(selectedSnapshot.requested_added_papers).length === 0 ? (
                            <li className="text-muted-foreground">No added papers.</li>
                          ) : (
                            asArray(selectedSnapshot.requested_added_papers).map((p, idx) => (
                              <li key={`${String(p.subject_record_id ?? idx)}`}>
                                + {formatNum(p.code)} · {formatNum(p.full_name)} ({formatNum(p.credits)} cr)
                              </li>
                            ))
                          )
                        ) : (
                          <li>+ CS3591 · NPTEL Cloud Computing (2 cr)</li>
                        )}
                      </ul>
                    </div>
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-2.5">
                      <div className="font-semibold text-destructive">- Deleted Papers</div>
                      {isLiveSupabase && asArray(selectedSnapshot.requested_deleted_papers).length > 0 ? (
                        <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                          {asArray(selectedSnapshot.requested_deleted_papers).map((p, idx) => (
                            <li key={`${String(p.subject_record_id ?? idx)}`}>
                              - {formatNum(p.code)} · {formatNum(p.full_name)} ({formatNum(p.credits)} cr)
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          No deleted papers in approved Credit Subjects request.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/70 bg-muted/15 p-2.5">
                    <div className="font-semibold text-foreground">Approval Status &amp; History</div>
                    <div className="mt-1 space-y-0.5 font-mono text-[11px] text-muted-foreground">
                      {(isLiveSupabase
                        ? asArray(selectedSnapshot.approval_history).map((h, idx) => (
                            <div key={`${String(h.request_id ?? idx)}`}>
                              {formatNum(h.approval_type)} · <span className="uppercase">{formatNum(h.status)}</span>
                              {h.reviewer_remarks ? ` — ${formatNum(h.reviewer_remarks)}` : ""}
                            </div>
                          ))
                        : normalizedList
                            .filter((h) => h.semester === selected.semester)
                            .map((h) => (
                              <div key={h.id}>
                                {h.id} · {h.type} · <span className="uppercase">{h.status}</span>
                              </div>
                            )))}
                    </div>
                  </div>
                </div>
              )}

              {selected.type === "Final CA Marks" && (() => {
                const caEntries = asArray(selectedPayload.entries);
                const resolvedMaxValues = Array.from(
                  new Set(
                    caEntries
                      .map((e) => formatNum(e.final_ca_max_marks ?? selectedPayload.ca_max_marks, ""))
                      .filter(Boolean)
                  )
                );
                const caHeaderMaxLabel =
                  resolvedMaxValues.length > 1
                    ? "CA Max: Per-Subject"
                    : resolvedMaxValues.length === 1
                      ? `CA Max: ${resolvedMaxValues[0]}`
                      : `CA Max: ${formatNum(selectedPayload.ca_max_marks, "100")}`;
                return (
                <div className="space-y-3 rounded-xl border border-border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">Per-Subject Final CA Breakdown</span>
                    <span className="font-mono font-semibold text-primary">
                      {isLiveSupabase
                        ? caHeaderMaxLabel
                        : "GPA: 8.92 · CGPA: 8.57"}
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="bg-muted/50 text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5">Subject</th>
                          <th className="px-2.5 py-1.5 text-center">CA Scored</th>
                          <th className="px-2.5 py-1.5 text-center">CA Max</th>
                          <th className="px-2.5 py-1.5 text-center">CA %</th>
                          <th className="px-2.5 py-1.5 text-center">Grade</th>
                        </tr>
                      </thead>
                      <tbody>
                        {isLiveSupabase ? (
                          caEntries.map((entry, idx) => {
                            const entryCaMaxRaw =
                              entry.final_ca_max_marks ?? selectedPayload.ca_max_marks;
                            const entryScoredNum = Number(entry.final_ca_marks);
                            const entryMaxNum = Number(entryCaMaxRaw ?? 100);
                            const caPct =
                              Number.isFinite(entryScoredNum) &&
                              Number.isFinite(entryMaxNum) &&
                              entryMaxNum > 0
                                ? calculateCaPercent(entryScoredNum, entryMaxNum)
                                : null;
                            const subjCode = formatNum(entry.subject_code, "");
                            const subjName = formatNum(entry.subject_name, "");
                            const subjLabel = subjCode
                              ? subjName
                                ? `${subjCode} · ${subjName}`
                                : subjCode
                              : subjName || formatNum(entry.subject_record_id).slice(0, 8);
                            return (
                              <tr key={`${String(entry.subject_record_id ?? idx)}`} className="border-t border-border">
                                <td className="px-2.5 py-1.5">{subjLabel}</td>
                                <td className="px-2.5 py-1.5 text-center">{formatNum(entry.final_ca_marks)}</td>
                                <td className="px-2.5 py-1.5 text-center">{formatNum(entryCaMaxRaw, "100")}</td>
                                <td className="px-2.5 py-1.5 text-center">{caPct !== null ? `${caPct}%` : "—"}</td>
                                <td className="px-2.5 py-1.5 text-center font-bold">{formatNum(entry.grade)}</td>
                              </tr>
                            );
                          })
                        ) : (
                          <>
                            <tr className="border-t border-border">
                              <td className="px-2.5 py-1.5">CS3501 Compiler Design</td>
                              <td className="px-2.5 py-1.5 text-center">46</td>
                              <td className="px-2.5 py-1.5 text-center">50</td>
                              <td className="px-2.5 py-1.5 text-center">92%</td>
                              <td className="px-2.5 py-1.5 text-center">A+</td>
                            </tr>
                            <tr className="border-t border-border">
                              <td className="px-2.5 py-1.5">CS3502 Distributed Systems</td>
                              <td className="px-2.5 py-1.5 text-center">44</td>
                              <td className="px-2.5 py-1.5 text-center">50</td>
                              <td className="px-2.5 py-1.5 text-center">88%</td>
                              <td className="px-2.5 py-1.5 text-center">A</td>
                            </tr>
                          </>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLiveSupabase ? (
                    <div className="space-y-2 border-t border-border/70 pt-2.5">
                      <div className="font-semibold text-foreground">
                        Attached Persistent Academic Documents (PDF &amp; Images)
                      </div>
                      {asArray(selectedPayload.documents).length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          No CA Mark Sheet or Result Copy files (PDF/JPG/PNG) were attached to this Final CA submission.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {asArray(selectedPayload.documents).map((docMeta, idx) => {
                            const storagePath = String(docMeta.storage_path ?? "");
                            const fileName = String(docMeta.file_name ?? "academic_document.pdf");
                            const docTypeLabel =
                              docMeta.document_type === "RESULT_COPY"
                                ? "Semester Result Copy"
                                : "CA Mark Sheet";
                            return (
                              <SignedAcademicDocumentCard
                                key={`${String(docMeta.document_id ?? idx)}`}
                                fileName={fileName}
                                storagePath={storagePath}
                                studentId={selected.studentId}
                                semesterNo={selected.semester}
                                mimeType={
                                  typeof docMeta.mime_type === "string"
                                    ? docMeta.mime_type
                                    : null
                                }
                                fileSizeBytes={Number(docMeta.file_size_bytes ?? 0)}
                                documentTypeLabel={docTypeLabel}
                                reopenCycle={Number(docMeta.reopen_cycle ?? 0)}
                                createdAt={
                                  typeof docMeta.uploaded_at === "string"
                                    ? docMeta.uploaded_at
                                    : undefined
                                }
                                onPreview={setPreviewDoc}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <DocumentInlineDownloadTrigger
                        doc={{
                          name: `sem${selected.semester}_ca_statement.pdf`,
                          kind: "document",
                          subtitle: `${selected.id} · Final CA Statement`,
                        }}
                        onPreview={setPreviewDoc}
                      />
                      <DocumentInlineDownloadTrigger
                        doc={{
                          name: `sem${selected.semester}_univ_result.pdf`,
                          kind: "document",
                          subtitle: `${selected.id} · University Result Sheet`,
                        }}
                        onPreview={setPreviewDoc}
                      />
                    </div>
                  )}
                </div>
                );
              })()}

              {selected.type === "SGI Calculation" && (
                <div className="space-y-3 rounded-xl border border-border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      5-Component SGI Weightage &amp; Itemized Inputs
                    </span>
                    {isLiveSupabase && (
                      <span className="font-mono font-bold text-primary">
                        Final SGI: {formatNum(selectedPayload.final_sgi)} / 10 ({formatNum(selectedPayload.sgi_grade)}) · Rule v{formatNum(selectedPayload.rule_version, "1")}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {(isLiveSupabase
                      ? [
                          {
                            k: `Academic (${Math.round(Number(selectedSgiWeights.academic_weight ?? 0.4) * 100)}%)`,
                            v: formatNum(selectedPayload.academic_score),
                          },
                          {
                            k: `Skills (${Math.round(Number(selectedSgiWeights.skills_weight ?? 0.2) * 100)}%)`,
                            v: formatNum(selectedPayload.skills_score),
                          },
                          {
                            k: `Projects (${Math.round(Number(selectedSgiWeights.projects_weight ?? 0.1) * 100)}%)`,
                            v: formatNum(selectedPayload.projects_score),
                          },
                          {
                            k: `Activities (${Math.round(Number(selectedSgiWeights.activities_weight ?? 0.2) * 100)}%)`,
                            v: formatNum(selectedPayload.activities_score),
                          },
                          {
                            k: `Discipline (${Math.round(Number(selectedSgiWeights.discipline_weight ?? 0.1) * 100)}%)`,
                            v: formatNum(selectedPayload.discipline_score),
                          },
                        ]
                      : [
                          { k: "Academic (40%)", v: "9.30" },
                          { k: "Skills (20%)", v: "9.00" },
                          { k: "Projects (10%)", v: "8.50" },
                          { k: "Activities (20%)", v: "8.80" },
                          { k: "Discipline (10%)", v: "9.50" },
                        ]
                    ).map((p) => (
                      <div key={p.k} className="rounded-lg border border-border bg-muted/20 p-2 text-center">
                        <div className="text-[10px] text-muted-foreground">{p.k}</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-primary">{p.v}</div>
                      </div>
                    ))}
                  </div>

                  {isLiveSupabase && Object.keys(selectedSgiInputs).length > 0 && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-border/80 bg-muted/15 p-2.5 font-mono text-[11px]">
                        <div className="mb-1 font-sans font-semibold text-foreground">Academic &amp; Attendance</div>
                        <div>CAT Avg %: {formatNum(selectedSgiInputs.cat1_avg)} / {formatNum(selectedSgiInputs.cat2_avg)} / {formatNum(selectedSgiInputs.cat3_avg)}</div>
                        <div>CA %: {formatNum(selectedSgiInputs.ca_percent)} · Attendance: {formatNum(selectedSgiInputs.attendance_pct)}%</div>
                        <div>GPA: {formatNum(selectedSgiInputs.gpa)} · Prev GPA: {formatNum(selectedSgiInputs.prev_gpa)} · CGPA: {formatNum(selectedSgiInputs.cgpa)}</div>
                      </div>
                      <div className="rounded-lg border border-border/80 bg-muted/15 p-2.5 font-mono text-[11px]">
                        <div className="mb-1 font-sans font-semibold text-foreground">
                          Skills &amp; Student-Submitted Projects (Mandatory 10% Pillar)
                        </div>
                        <div>Credit Courses: {formatNum(selectedSgiInputs.credit_courses, "0")} · Coding Platforms: {formatNum(selectedSgiInputs.coding_platforms, "0")} · Normal: {formatNum(selectedSgiInputs.normal_courses, "0")}</div>
                        <div>
                          Mini Projects: {formatNum(selectedSgiInputs.mini_projects, "—")} · Main: {formatNum(selectedSgiInputs.main_projects, "—")}
                        </div>
                        {selectedOtherProjects.length > 0 && (
                          <div>
                            Other: {selectedOtherProjects.map((op) => `${formatNum(op.name)} (${formatNum(op.count)}×${formatNum(op.points)})`).join(", ")}
                          </div>
                        )}
                      </div>
                      <div className="rounded-lg border border-border/80 bg-muted/15 p-2.5 font-mono text-[11px] sm:col-span-2">
                        <div className="mb-1 font-sans font-semibold text-foreground">Co-Curricular Activities</div>
                        <div>
                          Leader Win: {formatNum(selectedSgiInputs.leader_win, "0")} · Member Win: {formatNum(selectedSgiInputs.member_win, "0")} ·
                          Leader Place: {formatNum(selectedSgiInputs.leader_place, "0")} · Member Place: {formatNum(selectedSgiInputs.member_place, "0")} ·
                          Participation: {formatNum(selectedSgiInputs.participation, "0")} · Workshops: {formatNum(selectedSgiInputs.workshop, "0")}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selected.status === "pending" && (
                <div>
                  <Label htmlFor="mentorRemarksInput" className="text-xs">
                    Mentor Remarks (optional for approve, minimum 3 chars required for reject)
                  </Label>
                  <Textarea
                    id="mentorRemarksInput"
                    value={decisionRemarks}
                    onChange={(e) => setDecisionRemarks(e.target.value)}
                    placeholder="Enter verification note or correction feedback..."
                    className="mt-1 text-xs"
                  />
                </div>
              )}
            </div>
          )}
        </Dialog>

        <Dialog
          open={Boolean(historicalTarget)}
          onOpenChange={(o) => {
            if (!o) setHistoricalTarget(null);
          }}
          maxWidthClass="max-w-4xl"
          title={
            historicalTarget
              ? `${historicalTarget.studentName} (${historicalTarget.rollNo}) — Historical Academic Archive`
              : "Historical Academic Archive"
          }
          description="Chronological read-only record of verified cycles, invalidated/superseded SGI snapshots, mentor approval decisions, and archived CA/Result documents."
        >
          {historicalTarget && (
            <HistoricalAcademicResultsPanel
              entries={buildHistoricalAcademicEntries({
                workflows: workflows.filter((w) => w.studentId === historicalTarget.studentId),
              })}
              viewerRole="mentor"
              onPreviewDocument={setPreviewDoc}
              compact
            />
          )}
        </Dialog>

        <ReopenWorkflowDialog
          open={Boolean(reopenTarget)}
          onOpenChange={(o) => {
            if (!o) setReopenTarget(null);
          }}
          workflow={reopenTarget}
          actorRole={session?.role}
          onReopened={async ({ step, reopenedCount }) => {
            await reload();
            setToastMsg(
              `Workflow step ${step} reopened (#${reopenedCount}) and audit log recorded.`
            );
            window.setTimeout(() => setToastMsg(""), 5000);
          }}
        />
      </div>
      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      <StudentSemesterInspectionModals inspection={inspection} />
    </AppShell>
  );
}
