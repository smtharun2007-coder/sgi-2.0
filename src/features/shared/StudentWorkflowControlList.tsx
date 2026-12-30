import * as React from "react";
import { Eye, History, Lock, RefreshCw, RotateCcw, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
  getWorkflowDisplayState,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import { formatDateTime12h } from "@/lib/dateTimeFormat";

interface StudentWorkflowControlListProps {
  workflows: LiveManageableWorkflowItem[];
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  showAssignedMentor?: boolean;
  onRefresh?: () => void;
  onSelectReopen: (workflow: LiveManageableWorkflowItem) => void;
  onViewHistorical?: (workflow: LiveManageableWorkflowItem) => void;
  onInspectStudent?: (workflow: LiveManageableWorkflowItem) => void;
  onInspectSemester?: (workflow: LiveManageableWorkflowItem) => void;
}

export function StudentWorkflowControlList({
  workflows,
  loading = false,
  emptyTitle = "No student semester workflows found",
  emptyDescription = "Student semester workflows appear here once students register a semester.",
  showAssignedMentor = false,
  onRefresh,
  onSelectReopen,
  onViewHistorical,
  onInspectStudent,
  onInspectSemester,
}: StudentWorkflowControlListProps) {
  const [search, setSearch] = React.useState("");
  const [stateFilter, setStateFilter] = React.useState<
    "all" | "finalized" | "reopened" | "pending" | "active"
  >("all");
  const [expandedHistoryId, setExpandedHistoryId] = React.useState<string | null>(null);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return workflows.filter((wf) => {
      const display = getWorkflowDisplayState(wf);
      if (stateFilter !== "all" && display.key !== stateFilter) return false;
      if (!q) return true;
      return (
        wf.studentName.toLowerCase().includes(q) ||
        wf.rollNo.toLowerCase().includes(q) ||
        (wf.regNo ?? "").toLowerCase().includes(q) ||
        wf.department.toLowerCase().includes(q) ||
        wf.batchNo.toLowerCase().includes(q) ||
        wf.academicYearLabel.toLowerCase().includes(q) ||
        `sem ${wf.semesterNo}`.includes(q)
      );
    });
  }, [workflows, search, stateFilter]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by student, roll no, batch, semester..."
            className="h-8 pl-8 text-xs"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter workflow state"
            value={stateFilter}
            onChange={(e) =>
              setStateFilter(
                e.target.value as "all" | "finalized" | "reopened" | "pending" | "active"
              )
            }
            className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
          >
            <option value="all">All Workflow States ({workflows.length})</option>
            <option value="finalized">Finalized</option>
            <option value="reopened">Reopened</option>
            <option value="pending">Pending Approval</option>
            <option value="active">Active / In Progress</option>
          </select>
          {onRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={onRefresh}
              className="h-8 gap-1 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : (
        <div className="space-y-3">
          {filtered.map((wf) => {
            const state = getWorkflowDisplayState(wf);
            const isAdminSemFrozen = Boolean(
              wf.batchSemesterStatus && wf.batchSemesterStatus !== "OPEN"
            );
            const canReopen =
              wf.registrationApproved && !wf.hasPendingRequest && !isAdminSemFrozen;
            const historyExpanded = expandedHistoryId === wf.workflowId;
            const milestones = [
              { label: "CAT1", done: wf.cat1Saved },
              { label: "CAT2", done: wf.cat2Saved },
              { label: "CAT3", done: wf.cat3Saved },
              { label: "Credits", done: wf.creditSubjectsApproved },
              { label: "Verify", done: wf.verificationApproved },
              { label: "Final CA", done: wf.finalCaApproved },
              { label: "SGI", done: wf.sgiApproved },
            ];
            const historyCount =
              wf.approvalHistory.length + (wf.academics?.historicalSnapshots.length ?? 0);

            return (
              <div
                key={wf.workflowId}
                className="rounded-xl border border-border/85 bg-muted/20 p-3.5 text-xs"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {onInspectStudent ? (
                        <button
                          type="button"
                          onClick={() => onInspectStudent(wf)}
                          className="text-left text-sm font-semibold text-foreground underline-offset-2 hover:text-primary hover:underline"
                          title="Inspect student details and all semesters"
                        >
                          {wf.studentName}
                        </button>
                      ) : (
                        <span className="text-sm font-semibold text-foreground">
                          {wf.studentName}
                        </span>
                      )}
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {wf.rollNo}
                      </Badge>
                      {onInspectSemester ? (
                        <button
                          type="button"
                          onClick={() => onInspectSemester(wf)}
                          className="inline-flex items-center rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-[10px] font-semibold text-secondary-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
                          title={`Inspect Semester ${wf.semesterNo} details`}
                        >
                          Sem {wf.semesterNo} · {wf.academicYearLabel}
                        </button>
                      ) : (
                        <Badge variant="secondary" className="font-mono text-[10px]">
                          Sem {wf.semesterNo} · {wf.academicYearLabel}
                        </Badge>
                      )}
                      <Badge variant={state.variant} className="text-[10px]">
                        {state.label}
                      </Badge>
                      {isAdminSemFrozen && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-800 dark:text-amber-300"
                        >
                          Admin {wf.batchSemesterStatus}
                        </Badge>
                      )}
                      {wf.academics?.verifiedFinalSgi !== null &&
                      wf.academics?.verifiedFinalSgi !== undefined ? (
                        <Badge variant="success" className="font-mono text-[10px]">
                          Verified SGI {wf.academics.verifiedFinalSgi.toFixed(2)}
                        </Badge>
                      ) : wf.academics &&
                        (wf.academics.sgiGrade === "INVALIDATED" ||
                          !wf.academics.isCurrent ||
                          Boolean(wf.academics.invalidatedAt)) ? (
                        <Badge variant="outline" className="font-mono text-[10px] text-amber-700 dark:text-amber-300">
                          SGI Invalidated
                        </Badge>
                      ) : null}
                    </div>

                    <div className="text-[11px] text-muted-foreground">
                      {wf.department} ({wf.batchNo})
                      {wf.regNo ? ` · Reg ${wf.regNo}` : ""}
                      {showAssignedMentor ? ` · Mentor ${wf.assignedMentorCode}` : ""}
                    </div>

                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      {milestones.map((m) => (
                        <span
                          key={m.label}
                          className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                            m.done
                              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : "border-border/70 bg-background text-muted-foreground"
                          }`}
                        >
                          {m.done ? "✓" : "○"} {m.label}
                        </span>
                      ))}
                    </div>

                    {wf.reopenedCount > 0 && wf.lastReopenedReason && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-900 dark:text-amber-200">
                        <strong>Last Reopened ({wf.reopenedCount}×):</strong> {wf.lastReopenedReason}
                        {wf.lastReopenedAt
                          ? ` · ${formatDateTime12h(wf.lastReopenedAt)}`
                          : ""}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {onInspectSemester && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => onInspectSemester(wf)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Sem Details
                      </Button>
                    )}
                    {historyCount > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 gap-1 text-xs"
                        onClick={() =>
                          setExpandedHistoryId((prev) =>
                            prev === wf.workflowId ? null : wf.workflowId
                          )
                        }
                      >
                        <History className="h-3.5 w-3.5" />
                        History ({historyCount})
                      </Button>
                    )}

                    {onViewHistorical && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => onViewHistorical(wf)}
                      >
                        <History className="h-3.5 w-3.5" />
                        Historical Results
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant={canReopen ? "destructive" : "outline"}
                      size="sm"
                      disabled={!canReopen}
                      title={
                        isAdminSemFrozen
                          ? `Semester ${wf.semesterNo} (${wf.batchNo}) is ${wf.batchSemesterStatus} by Admin. Reopen it in Admin -> Academics first.`
                          : !wf.registrationApproved
                            ? "Registration must be approved first"
                            : wf.hasPendingRequest
                              ? "Decide or withdraw pending request before reopening"
                              : "Reopen a locked academic workflow step"
                      }
                      className="h-8 gap-1.5 text-xs"
                      onClick={() => onSelectReopen(wf)}
                    >
                      {canReopen ? (
                        <RotateCcw className="h-3.5 w-3.5" />
                      ) : (
                        <Lock className="h-3.5 w-3.5" />
                      )}
                      Reopen Workflow Step
                    </Button>
                  </div>
                </div>

                {historyExpanded && (
                  <div className="mt-3 space-y-2 border-t border-border/70 pt-2.5 text-[11px]">
                    {wf.approvalHistory.length > 0 && (
                      <div>
                        <div className="font-semibold text-foreground">
                          Preserved Approval Requests ({wf.approvalHistory.length})
                        </div>
                        <div className="mt-1 space-y-1 font-mono text-muted-foreground">
                          {wf.approvalHistory.map((req) => (
                            <div key={req.id} className="flex flex-wrap items-center gap-x-2">
                              <span className="text-foreground">{req.approvalType}</span>
                              <span>·</span>
                              <span>{req.status}</span>
                              {req.reviewerRole && <span>· {req.reviewerRole.toUpperCase()}</span>}
                              {req.reviewerRemarks && <span>— {req.reviewerRemarks}</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {wf.academics && wf.academics.historicalSnapshots.length > 0 && (
                      <div>
                        <div className="font-semibold text-foreground">
                          Archived SGI Snapshots ({wf.academics.historicalSnapshots.length})
                        </div>
                        <div className="mt-1 space-y-1 font-mono text-muted-foreground">
                          {wf.academics.historicalSnapshots.map((snap, idx) => (
                            <div key={`${snap.archivedAt}-${idx}`}>
                              Reopened {snap.reopenedStep} (#{snap.reopenedCount}) · Prior SGI{" "}
                              {snap.finalSgi !== null ? snap.finalSgi.toFixed(2) : "—"} (
                              {snap.sgiGrade} / {snap.approvalStatus}) — {snap.reason}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
