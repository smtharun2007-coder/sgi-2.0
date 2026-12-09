import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  History,
  Lock,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  getWorkflowDisplayState,
  isReopenStepCompletedOnWorkflow,
  REOPEN_WORKFLOW_STEPS,
  supabaseSemesterWorkflowApi,
  validateReopenWorkflowInput,
  type LiveManageableWorkflowItem,
  type SelectableReopenWorkflowStep,
} from "@/services/semesterWorkflowService";

export interface ReopenWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflow: LiveManageableWorkflowItem | null;
  actorRole: "mentor" | "admin" | "student" | undefined;
  initialStep?: SelectableReopenWorkflowStep;
  onReopened?: (result: {
    workflowId: string;
    step: SelectableReopenWorkflowStep;
    reopenedCount: number;
  }) => Promise<void> | void;
  executeReopen?: (
    workflowId: string,
    step: SelectableReopenWorkflowStep,
    reason: string
  ) => Promise<unknown>;
}

function getDefaultReopenStep(
  wf: LiveManageableWorkflowItem | null,
  preferred?: SelectableReopenWorkflowStep
): SelectableReopenWorkflowStep {
  if (preferred) return preferred;
  if (!wf) return "CAT1";
  const reverseOrder = [...REOPEN_WORKFLOW_STEPS].reverse();
  const latestDone = reverseOrder.find((d) => isReopenStepCompletedOnWorkflow(wf, d.step));
  return latestDone?.step ?? "CAT1";
}

export function ReopenWorkflowDialog({
  open,
  onOpenChange,
  workflow,
  actorRole,
  initialStep,
  onReopened,
  executeReopen,
}: ReopenWorkflowDialogProps) {
  const [selectedStep, setSelectedStep] = React.useState<SelectableReopenWorkflowStep>(() =>
    getDefaultReopenStep(workflow, initialStep)
  );
  const [reason, setReason] = React.useState("");
  const [confirming, setConfirming] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState("");
  const [successMsg, setSuccessMsg] = React.useState("");
  const submitGuardRef = React.useRef(false);

  React.useEffect(() => {
    if (!open || !workflow) return;
    setSelectedStep(getDefaultReopenStep(workflow, initialStep));
    setReason("");
    setConfirming(false);
    setSubmitting(false);
    setErrorMsg("");
    setSuccessMsg("");
    submitGuardRef.current = false;
  }, [open, workflow?.workflowId, initialStep]);

  if (!workflow) return null;

  const statusMeta = getWorkflowDisplayState(workflow);
  const stepDescriptor =
    REOPEN_WORKFLOW_STEPS.find((d) => d.step === selectedStep) ?? REOPEN_WORKFLOW_STEPS[0];
  const trimmedReason = reason.trim();
  const validationPreview = validateReopenWorkflowInput({
    actorRole,
    registrationApproved: workflow.registrationApproved,
    hasPendingRequest: workflow.hasPendingRequest,
    step: selectedStep,
    reason,
  });

  const handleReviewClick = () => {
    setErrorMsg("");
    if (!validationPreview.ok) {
      setErrorMsg(validationPreview.error);
      return;
    }
    setConfirming(true);
  };

  const handleExecuteReopen = async () => {
    if (submitGuardRef.current || submitting) return;
    setErrorMsg("");
    const check = validateReopenWorkflowInput({
      actorRole,
      registrationApproved: workflow.registrationApproved,
      hasPendingRequest: workflow.hasPendingRequest,
      step: selectedStep,
      reason,
    });
    if (!check.ok) {
      setErrorMsg(check.error);
      setConfirming(false);
      return;
    }

    submitGuardRef.current = true;
    setSubmitting(true);
    try {
      const rpcRunner =
        executeReopen ??
        ((wfId, step, rsn) => supabaseSemesterWorkflowApi.reopenStep(wfId, step, rsn));
      const rpcResult = (await rpcRunner(
        workflow.workflowId,
        check.step,
        check.reason
      )) as Record<string, unknown> | null;
      const nextReopenedCount = Number(
        rpcResult?.reopened_count ?? workflow.reopenedCount + 1
      );
      setConfirming(false);
      setSuccessMsg(
        `Step ${stepDescriptor.label} reopened (Reopen #${nextReopenedCount}). Downstream approvals invalidated and student notified.`
      );
      if (onReopened) {
        await onReopened({
          workflowId: workflow.workflowId,
          step: check.step,
          reopenedCount: nextReopenedCount,
        });
      }
    } catch (err) {
      setConfirming(false);
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to reopen academic workflow step."
      );
    } finally {
      submitGuardRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
      maxWidthClass="max-w-xl"
      title="Reopen Workflow Step"
      description="Authorized Mentor/Admin correction flow via reopen_student_semester_step RPC."
      footer={
        successMsg ? (
          <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        ) : confirming ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setConfirming(false)}
            >
              Back to Edit
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="gap-1.5"
              disabled={submitting}
              onClick={() => void handleExecuteReopen()}
            >
              <RotateCcw className={`h-3.5 w-3.5 ${submitting ? "animate-spin" : ""}`} />
              {submitting ? "Reopening Step..." : "Confirm Reopen Step"}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="gap-1.5"
              disabled={
                submitting ||
                !workflow.registrationApproved ||
                workflow.hasPendingRequest ||
                (actorRole !== "mentor" && actorRole !== "admin")
              }
              onClick={handleReviewClick}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Review &amp; Confirm Reopen
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3.5 text-xs">
        {/* Student & Workflow Context Summary */}
        <div className="rounded-xl border border-border bg-muted/35 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-foreground">
                {workflow.studentName}{" "}
                <span className="font-mono text-primary">({workflow.rollNo})</span>
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {workflow.regNo ? `Reg ${workflow.regNo} · ` : ""}
                {workflow.department} ({workflow.batchNo})
              </div>
            </div>
            <Badge variant={statusMeta.variant} className="shrink-0 text-[10px]">
              {statusMeta.label}
            </Badge>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-border/70 pt-2 text-[11px] sm:grid-cols-3">
            <div>
              <span className="text-muted-foreground">Semester:</span>{" "}
              <strong className="font-mono text-foreground">Sem {workflow.semesterNo}</strong>
            </div>
            <div>
              <span className="text-muted-foreground">Academic Year:</span>{" "}
              <strong className="font-mono text-foreground">{workflow.academicYearLabel}</strong>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <span className="text-muted-foreground">Prior Reopens:</span>{" "}
              <strong className="font-mono text-foreground">{workflow.reopenedCount}</strong>
            </div>
          </div>

          {workflow.academics && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-[11px]">
              <span className="text-muted-foreground">SGI State:</span>
              {workflow.academics.verifiedFinalSgi !== null ? (
                <Badge variant="success" className="font-mono text-[10px]">
                  Verified SGI {workflow.academics.verifiedFinalSgi.toFixed(2)} (
                  {workflow.academics.sgiGrade})
                </Badge>
              ) : (
                <Badge variant="outline" className="font-mono text-[10px]">
                  {workflow.academics.sgiGrade === "INVALIDATED" ||
                  !workflow.academics.isCurrent ||
                  Boolean(workflow.academics.invalidatedAt)
                    ? "Previous SGI Invalidated"
                    : `Unverified (${workflow.academics.approvalStatus})`}
                </Badge>
              )}
              {(workflow.approvalHistory.length > 0 ||
                workflow.academics.historicalSnapshots.length > 0) && (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <History className="h-3 w-3" />
                  {workflow.approvalHistory.length} approval record(s),{" "}
                  {workflow.academics.historicalSnapshots.length} snapshot(s) preserved
                </span>
              )}
            </div>
          )}
        </div>

        {/* Blocking preconditions */}
        {workflow.hasPendingRequest && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-amber-800 dark:text-amber-300"
          >
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              A pending <strong>{workflow.pendingRequestType?.replace(/_/g, " ")}</strong> approval
              request is open for this workflow. Decide or withdraw the pending request before
              reopening any workflow step.
            </span>
          </div>
        )}

        {!workflow.registrationApproved && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-amber-800 dark:text-amber-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Semester registration must be approved before steps can be reopened.
            </span>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-destructive"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg ? (
          <div
            role="status"
            className="space-y-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-emerald-800 dark:text-emerald-300"
          >
            <div className="flex items-start gap-2 font-semibold">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
            <p className="text-[11px] opacity-90">
              Historical approvals and prior SGI snapshots remain preserved in audit history.
            </p>
          </div>
        ) : confirming ? (
          <div className="space-y-2.5 rounded-xl border border-destructive/40 bg-destructive/5 p-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-destructive">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              Confirm Reopen Execution Summary
            </div>
            <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
              <div>
                <span className="text-muted-foreground">Student:</span>{" "}
                <strong className="text-foreground">
                  {workflow.studentName} ({workflow.rollNo})
                </strong>
              </div>
              <div>
                <span className="text-muted-foreground">Semester / AY:</span>{" "}
                <strong className="text-foreground">
                  Sem {workflow.semesterNo} · {workflow.academicYearLabel}
                </strong>
              </div>
              <div className="sm:col-span-2">
                <span className="text-muted-foreground">Step to Reopen:</span>{" "}
                <Badge variant="destructive" className="ml-1 font-mono text-[10px]">
                  {stepDescriptor.step} ({stepDescriptor.label})
                </Badge>
              </div>
              <div className="sm:col-span-2">
                <span className="text-muted-foreground">Logged Audit Reason:</span>{" "}
                <span className="font-medium text-foreground">{trimmedReason}</span>
              </div>
            </div>
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[11px] text-amber-900 dark:text-amber-200">
              <strong>Downstream Invalidation:</strong> {stepDescriptor.downstreamSummary}
            </div>
          </div>
        ) : (
          <>
            {/* Step Selector */}
            <div className="space-y-1.5">
              <Label htmlFor="reopen-step-select" className="text-xs font-semibold">
                Target Workflow Step to Reopen
              </Label>
              <select
                id="reopen-step-select"
                value={selectedStep}
                disabled={submitting}
                onChange={(e) => {
                  setSelectedStep(e.target.value as SelectableReopenWorkflowStep);
                  setErrorMsg("");
                }}
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground"
              >
                {REOPEN_WORKFLOW_STEPS.map((desc) => {
                  const done = isReopenStepCompletedOnWorkflow(workflow, desc.step);
                  return (
                    <option key={desc.step} value={desc.step}>
                      {desc.order}. {desc.step} — {desc.label} (
                      {done ? "Completed / Locked" : "Not Yet Completed"})
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Downstream Invalidation Warning */}
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] text-amber-900 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <div className="font-semibold">
                  Downstream Invalidation Warning ({stepDescriptor.label})
                </div>
                <p>{stepDescriptor.downstreamSummary}</p>
                <p className="opacity-85">
                  Prior approval decisions, academic snapshots, and audit history are preserved and
                  not deleted. Invalidated SGI results will no longer appear as current verified
                  results.
                </p>
              </div>
            </div>

            {/* Mandatory Reason Field */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="reopen-reason-input" className="text-xs font-semibold">
                  Mandatory Audit Reason <span className="text-destructive">*</span>
                </Label>
                <span
                  className={`font-mono text-[10px] ${
                    trimmedReason.length >= 5 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
                  }`}
                >
                  {trimmedReason.length} / 5 min chars
                </span>
              </div>
              <Textarea
                id="reopen-reason-input"
                rows={3}
                value={reason}
                disabled={submitting}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (errorMsg) setErrorMsg("");
                }}
                placeholder="Explain why this locked academic step is being reopened (e.g., CAT 2 revaluation correction requested by HOD)..."
                className="text-xs"
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
