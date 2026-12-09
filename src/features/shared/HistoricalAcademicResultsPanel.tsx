import * as React from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Lock,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import type { ViewableDocument } from "@/features/shared/DocumentViewer";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import type { StudentSemesterDocumentRecord } from "@/services/academicDocumentService";
import type { Student360Snapshot } from "@/services/adminSupabaseService";
import {
  resolveAcademicResultState,
  type AcademicApprovalStepType,
  type HistoricalAcademicArchiveItem,
  type LiveManageableWorkflowItem,
  type WorkflowApprovalRequestRecord,
} from "@/services/semesterWorkflowService";

export type HistoricalResultFilter =
  | "ALL"
  | "CURRENT"
  | "FINALIZED"
  | "REOPENED"
  | "ARCHIVED"
  | "INVALIDATED";

export interface HistoricalAcademicTermEntry {
  id: string;
  semesterNo: number;
  academicYearLabel: string;
  workflowStatus: string | null;
  reopenedCount: number;
  lastReopenedReason: string | null;
  lastReopenedAt: string | null;
  academics: {
    verifiedFinalSgi: number | null;
    rawFinalSgi: number | null;
    sgiGrade: string | null;
    approvalStatus: string;
    isCurrent: boolean;
    invalidatedAt: string | null;
    finalizedAt?: string | null;
    historicalSnapshots: HistoricalAcademicArchiveItem[];
    gpa?: number | null;
    cgpa?: number | null;
    attendancePct?: number | null;
  } | null;
  approvalHistory: WorkflowApprovalRequestRecord[];
  documents: StudentSemesterDocumentRecord[];
}

const STEP_LABELS: Record<AcademicApprovalStepType | string, string> = {
  SEMESTER_REGISTRATION: "Semester Registration",
  CREDIT_SUBJECTS: "Credit Subjects",
  VERIFICATION: "Verification",
  FINAL_CA_GRADES: "Final CA & Grades",
  SGI_CALCULATION: "SGI Calculation",
  CAT1: "CAT 1",
  CAT2: "CAT 2",
  CAT3: "CAT 3",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatNum(val: number | null | undefined, digits = 2): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  return val.toFixed(digits);
}

/**
 * Normalizes semester workflows, Student 360 academic rows, and persisted CA/Result
 * documents into unified chronological term entries for read-only historical inspection.
 */
export function buildHistoricalAcademicEntries(params: {
  workflows?: LiveManageableWorkflowItem[];
  student360Academics?: Student360Snapshot["academics"];
  documents?: StudentSemesterDocumentRecord[];
}): HistoricalAcademicTermEntry[] {
  const { workflows = [], student360Academics = [], documents = [] } = params;
  const map = new Map<string, HistoricalAcademicTermEntry>();

  const makeKey = (semNo: number, yearLabel: string) =>
    `${semNo}::${yearLabel.trim() || "Unknown"}`;

  for (const wf of workflows) {
    const key = makeKey(wf.semesterNo, wf.academicYearLabel);
    map.set(key, {
      id: wf.workflowId || key,
      semesterNo: wf.semesterNo,
      academicYearLabel: wf.academicYearLabel,
      workflowStatus: wf.workflowStatus,
      reopenedCount: wf.reopenedCount,
      lastReopenedReason: wf.lastReopenedReason,
      lastReopenedAt: wf.lastReopenedAt,
      academics: wf.academics
        ? {
            verifiedFinalSgi: wf.academics.verifiedFinalSgi,
            rawFinalSgi: wf.academics.rawFinalSgi,
            sgiGrade: wf.academics.sgiGrade,
            approvalStatus: wf.academics.approvalStatus,
            isCurrent: wf.academics.isCurrent,
            invalidatedAt: wf.academics.invalidatedAt,
            historicalSnapshots: wf.academics.historicalSnapshots ?? [],
          }
        : null,
      approvalHistory: [...(wf.approvalHistory ?? [])],
      documents: [...(wf.documents ?? [])],
    });
  }

  for (const acad of student360Academics) {
    const key = makeKey(acad.semesterNo, acad.academicYearLabel);
    const existing = map.get(key);
    const mergedAcad = {
      verifiedFinalSgi: acad.finalSgi,
      rawFinalSgi: acad.finalSgi,
      sgiGrade: acad.sgiGrade,
      approvalStatus: acad.approvalStatus,
      isCurrent: acad.isCurrent,
      invalidatedAt: acad.invalidatedAt,
      finalizedAt: acad.finalizedAt,
      historicalSnapshots:
        acad.historicalSnapshots?.length
          ? acad.historicalSnapshots
          : existing?.academics?.historicalSnapshots ?? [],
      gpa: acad.gpa,
      cgpa: acad.cgpa,
      attendancePct: acad.attendancePct,
    };

    if (existing) {
      map.set(key, {
        ...existing,
        workflowStatus: existing.workflowStatus ?? acad.workflowStatus ?? null,
        reopenedCount: Math.max(existing.reopenedCount, acad.reopenedCount ?? 0),
        lastReopenedReason: existing.lastReopenedReason ?? acad.lastReopenedReason ?? null,
        lastReopenedAt: existing.lastReopenedAt ?? acad.lastReopenedAt ?? null,
        academics: mergedAcad,
      });
    } else {
      map.set(key, {
        id: acad.id || key,
        semesterNo: acad.semesterNo,
        academicYearLabel: acad.academicYearLabel,
        workflowStatus: acad.workflowStatus ?? null,
        reopenedCount: acad.reopenedCount ?? 0,
        lastReopenedReason: acad.lastReopenedReason ?? null,
        lastReopenedAt: acad.lastReopenedAt ?? null,
        academics: mergedAcad,
        approvalHistory: [],
        documents: [],
      });
    }
  }

  for (const doc of documents) {
    const key = makeKey(doc.semesterNo, doc.academicYearLabel);
    const existing = map.get(key);
    if (existing) {
      const seen = new Set(existing.documents.map((d) => d.id));
      if (!seen.has(doc.id)) {
        existing.documents.push(doc);
      }
    } else {
      map.set(key, {
        id: key,
        semesterNo: doc.semesterNo,
        academicYearLabel: doc.academicYearLabel,
        workflowStatus: null,
        reopenedCount: 0,
        lastReopenedReason: null,
        lastReopenedAt: null,
        academics: null,
        approvalHistory: [],
        documents: [doc],
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (b.semesterNo !== a.semesterNo) return b.semesterNo - a.semesterNo;
    return b.academicYearLabel.localeCompare(a.academicYearLabel);
  });
}

function getApprovalBadgeVariant(
  status: string
): "success" | "warning" | "destructive" | "outline" {
  const s = status.toUpperCase();
  if (s === "APPROVED") return "success";
  if (s === "PENDING") return "warning";
  if (s === "REJECTED") return "destructive";
  return "outline";
}

function getWorkflowBadgeVariant(
  status: string | null
): "success" | "warning" | "destructive" | "secondary" | "outline" {
  if (!status) return "outline";
  const s = status.toUpperCase();
  if (s === "FINALIZED") return "success";
  if (s === "ACTIVE") return "secondary";
  if (s === "PENDING_REGISTRATION_APPROVAL") return "warning";
  if (s === "REJECTED") return "destructive";
  return "outline";
}

function formatWorkflowLabel(status: string | null): string {
  if (!status) return "Archive Only";
  if (status === "FINALIZED") return "Finalized";
  if (status === "ACTIVE") return "Active Cycle";
  if (status === "PENDING_REGISTRATION_APPROVAL") return "Pending Registration";
  if (status === "REJECTED") return "Returned";
  if (status === "NOT_REGISTERED") return "Not Registered";
  return status;
}

export interface HistoricalAcademicResultsPanelProps {
  entries: HistoricalAcademicTermEntry[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  viewerRole: "student" | "mentor" | "admin";
  title?: string;
  subtitle?: string;
  onPreviewDocument: (doc: ViewableDocument) => void;
  compact?: boolean;
}

export function HistoricalAcademicResultsPanel({
  entries,
  loading = false,
  error = null,
  onRetry,
  viewerRole,
  title = "Historical Academic Results & Cycle Archive",
  subtitle = "Chronological verified cycles, invalidated or superseded SGI snapshots, approval audit timeline, and archived documents (read-only)",
  onPreviewDocument,
  compact = false,
}: HistoricalAcademicResultsPanelProps) {
  const [filter, setFilter] = React.useState<HistoricalResultFilter>("ALL");
  const [expandedPayloadIds, setExpandedPayloadIds] = React.useState<Record<string, boolean>>({});

  const counts = React.useMemo(() => {
    let currentVerified = 0;
    let finalized = 0;
    let reopened = 0;
    let archived = 0;
    let invalidated = 0;

    for (const entry of entries) {
      const state = resolveAcademicResultState(entry.academics);
      const snapCount = entry.academics?.historicalSnapshots.length ?? 0;
      const archivedDocCount = entry.documents.filter((d) => d.status === "ARCHIVED").length;
      if (state.isCurrentVerified) currentVerified += 1;
      if (entry.workflowStatus === "FINALIZED") finalized += 1;
      if (entry.reopenedCount > 0) reopened += 1;
      if (snapCount > 0 || archivedDocCount > 0) archived += 1;
      if (state.kind === "INVALIDATED") invalidated += 1;
    }

    return {
      all: entries.length,
      currentVerified,
      finalized,
      reopened,
      archived,
      invalidated,
    };
  }, [entries]);

  const filteredEntries = React.useMemo(() => {
    return entries.filter((entry) => {
      const state = resolveAcademicResultState(entry.academics);
      const snapCount = entry.academics?.historicalSnapshots.length ?? 0;
      const archivedDocCount = entry.documents.filter((d) => d.status === "ARCHIVED").length;
      if (filter === "ALL") return true;
      if (filter === "CURRENT") return state.isCurrentVerified;
      if (filter === "FINALIZED") return entry.workflowStatus === "FINALIZED";
      if (filter === "REOPENED") return entry.reopenedCount > 0;
      if (filter === "ARCHIVED") return snapCount > 0 || archivedDocCount > 0;
      if (filter === "INVALIDATED") return state.kind === "INVALIDATED";
      return true;
    });
  }, [entries, filter]);

  const filterButtons: Array<{ id: HistoricalResultFilter; label: string; count: number }> = [
    { id: "ALL", label: "All Terms", count: counts.all },
    { id: "CURRENT", label: "Current Verified", count: counts.currentVerified },
    { id: "FINALIZED", label: "Finalized", count: counts.finalized },
    { id: "REOPENED", label: "Reopened", count: counts.reopened },
    { id: "ARCHIVED", label: "Archived Snapshots", count: counts.archived },
    { id: "INVALIDATED", label: "Invalidated", count: counts.invalidated },
  ];

  const togglePayload = (id: string) => {
    setExpandedPayloadIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <Card className="border-border/90" data-testid="historical-academic-results-panel">
      <CardHeader className={compact ? "pb-2" : "pb-3"}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-primary" />
              <span>{title}</span>
              <Badge variant="outline" className="gap-1 font-mono text-[10px]">
                <Lock className="h-2.5 w-2.5" />
                Read-Only Archive
              </Badge>
            </CardTitle>
            <p className="text-xs text-muted-foreground">{subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <Badge variant="success" className="font-mono">
              {counts.currentVerified} Verified
            </Badge>
            {counts.invalidated > 0 && (
              <Badge variant="destructive" className="font-mono">
                {counts.invalidated} Invalidated
              </Badge>
            )}
            {counts.reopened > 0 && (
              <Badge variant="warning" className="font-mono">
                {counts.reopened} Reopened
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 pt-2">
          {filterButtons.map((btn) => (
            <Button
              key={btn.id}
              type="button"
              size="sm"
              variant={filter === btn.id ? "default" : "outline"}
              className="h-7 gap-1 px-2.5 text-[11px]"
              onClick={() => setFilter(btn.id)}
            >
              <span>{btn.label}</span>
              <span className="font-mono opacity-80">({btn.count})</span>
            </Button>
          ))}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {error ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : loading ? (
          <div className="space-y-2.5">
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        ) : filteredEntries.length === 0 ? (
          <EmptyState
            icon={Archive}
            title="No historical academic records match this filter"
            description={
              filter === "ALL"
                ? viewerRole === "student"
                  ? "Completed semester workflows, reopened cycles, and archived CA/Result documents will appear here automatically."
                  : "No persisted academic cycles, archived SGI snapshots, or documents were found for this student."
                : "Switch the filter pills above to inspect other academic cycles."
            }
          />
        ) : (
          <div className="space-y-4">
            {filteredEntries.map((entry) => {
              const resultState = resolveAcademicResultState(entry.academics);
              const chronologicalSnapshots = [...(entry.academics?.historicalSnapshots ?? [])].sort(
                (a, b) => a.reopenedCount - b.reopenedCount || a.archivedAt.localeCompare(b.archivedAt)
              );
              const chronologicalApprovals = [...entry.approvalHistory].sort((a, b) =>
                a.createdAt.localeCompare(b.createdAt)
              );
              const chronologicalDocs = [...entry.documents].sort((a, b) => {
                if (a.reopenCycle !== b.reopenCycle) return a.reopenCycle - b.reopenCycle;
                return a.createdAt.localeCompare(b.createdAt);
              });

              return (
                <div
                  key={entry.id}
                  data-testid={`historical-term-sem-${entry.semesterNo}`}
                  className="space-y-3 rounded-xl border border-border bg-muted/15 p-3.5"
                >
                  {/* Term Header + Current Result Separation */}
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-foreground">
                          Semester {entry.semesterNo} · {entry.academicYearLabel}
                        </span>
                        <Badge variant={getWorkflowBadgeVariant(entry.workflowStatus)}>
                          {formatWorkflowLabel(entry.workflowStatus)}
                        </Badge>
                        <Badge variant={resultState.badgeVariant}>{resultState.badgeLabel}</Badge>
                        {entry.reopenedCount > 0 && (
                          <Badge variant="warning" className="gap-1 font-mono text-[10px]">
                            <RotateCcw className="h-2.5 w-2.5" />
                            Reopened {entry.reopenedCount}x
                          </Badge>
                        )}
                      </div>
                      {entry.lastReopenedReason && (
                        <p className="text-xs text-muted-foreground">
                          Latest Reopen Reason:{" "}
                          <span className="font-medium text-foreground">
                            {entry.lastReopenedReason}
                          </span>
                          {entry.lastReopenedAt
                            ? ` (${formatDateTime(entry.lastReopenedAt)})`
                            : ""}
                        </p>
                      )}
                    </div>

                    {/* Explicit Current SGI Display Box — never coalesces null/invalidated to 0 */}
                    <div className="rounded-lg border border-border bg-background px-3 py-2 text-right">
                      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                        Current SGI Status
                      </div>
                      {resultState.kind === "VERIFIED_CURRENT" &&
                      resultState.verifiedSgi !== null ? (
                        <div className="flex items-baseline justify-end gap-1.5">
                          <span className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400">
                            {resultState.verifiedSgi.toFixed(2)}
                          </span>
                          {resultState.sgiGrade && (
                            <Badge variant="success" className="font-mono text-[10px]">
                              {resultState.sgiGrade}
                            </Badge>
                          )}
                        </div>
                      ) : resultState.kind === "INVALIDATED" ? (
                        <div className="font-mono text-xs font-semibold text-destructive">
                          Invalidated — Not Current
                        </div>
                      ) : (
                        <div className="font-mono text-xs font-semibold text-muted-foreground">
                          {resultState.badgeLabel} (—)
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Invalidated Notice */}
                  {resultState.kind === "INVALIDATED" && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-red-300/80 bg-red-500/10 p-2.5 text-xs text-red-900 dark:border-red-500/40 dark:text-red-200">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                      <div>
                        <span className="font-semibold">Result Invalidated After Reopen: </span>
                        {entry.academics?.invalidatedAt
                          ? `Marked invalidated on ${formatDateTime(entry.academics.invalidatedAt)}. `
                          : ""}
                        Prior scores are preserved strictly as archived snapshots below and excluded
                        from current verified SGI metrics until recalculated and verified.
                      </div>
                    </div>
                  )}

                  {/* Chronological Archived SGI Snapshots */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Archive className="h-3.5 w-3.5 text-primary" />
                      <span>
                        Archived SGI Snapshots &amp; Reopen Cycles ({chronologicalSnapshots.length})
                      </span>
                    </div>

                    {chronologicalSnapshots.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border/80 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
                        No prior SGI snapshots have been superseded by workflow reopening for this semester.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        {chronologicalSnapshots.map((snap, idx) => (
                          <div
                            key={`${snap.archivedAt}-${idx}`}
                            className="space-y-2 rounded-lg border border-amber-300/70 bg-amber-500/5 p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant="warning" className="font-mono text-[10px]">
                                  Cycle #{Math.max(1, snap.reopenedCount)} Archive
                                </Badge>
                                <Badge variant="outline" className="text-[10px]">
                                  Reopened {STEP_LABELS[snap.reopenedStep] ?? snap.reopenedStep}
                                </Badge>
                              </div>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {formatDateTime(snap.archivedAt)}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5">
                              <div>
                                <div className="text-[10px] text-muted-foreground">
                                  Archived Prior SGI
                                </div>
                                <div className="font-mono text-sm font-bold text-foreground">
                                  {formatNum(snap.finalSgi)}{" "}
                                  <span className="text-xs font-normal text-muted-foreground">
                                    ({snap.sgiGrade} · {snap.approvalStatus})
                                  </span>
                                </div>
                              </div>
                              {snap.wasVerifiedAtArchive && (
                                <Badge variant="secondary" className="text-[10px]">
                                  Was Verified Prior to Reopen
                                </Badge>
                              )}
                            </div>

                            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] text-muted-foreground sm:grid-cols-4">
                              <div>GPA: {formatNum(snap.gpa)}</div>
                              <div>CGPA: {formatNum(snap.cgpa)}</div>
                              <div>CA: {formatNum(snap.caPercent, 1)}%</div>
                              <div>Att: {formatNum(snap.attendancePct, 1)}%</div>
                            </div>

                            <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
                              <span>Acad: {formatNum(snap.academicScore)}</span>
                              <span>Skills: {formatNum(snap.skillsScore)}</span>
                              <span>Projects: {formatNum(snap.projectsScore)}</span>
                              <span>Activities: {formatNum(snap.activitiesScore)}</span>
                              <span>Discipline: {formatNum(snap.disciplineScore)}</span>
                            </div>

                            {snap.approvedProjectsPayload && (
                              <div className="rounded border border-border/60 bg-background/80 px-2 py-1 text-[10px] text-muted-foreground">
                                <span className="font-medium text-foreground">
                                  Archived Projects ({snap.projectsApprovalStatus ?? "Recorded"}):
                                </span>{" "}
                                Mini: {snap.approvedProjectsPayload.miniProjects} · Main:{" "}
                                {snap.approvedProjectsPayload.mainProjects}
                                {snap.approvedProjectsPayload.otherProjects.length > 0 &&
                                  ` · Other: ${snap.approvedProjectsPayload.otherProjects
                                    .map((o) => `${o.name} (${o.count}×${o.points})`)
                                    .join(", ")}`}
                              </div>
                            )}

                            <div className="text-[11px] text-muted-foreground">
                              <span className="font-medium text-foreground">Reopen Reason:</span>{" "}
                              {snap.reason}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Chronological Approval & Submission Timeline */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Clock className="h-3.5 w-3.5 text-primary" />
                      <span>
                        Chronological Approval &amp; Submission History (
                        {chronologicalApprovals.length})
                      </span>
                    </div>

                    {chronologicalApprovals.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border/80 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
                        No approval requests recorded for this semester cycle yet.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {chronologicalApprovals.map((req) => {
                          const expanded = Boolean(expandedPayloadIds[req.id]);
                          return (
                            <div
                              key={req.id}
                              className="rounded-lg border border-border/80 bg-background p-2.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />
                                  <span className="font-semibold text-foreground">
                                    {STEP_LABELS[req.approvalType] ?? req.approvalType}
                                  </span>
                                  <Badge variant="outline" className="font-mono text-[10px]">
                                    v{req.submissionVersion}
                                  </Badge>
                                  <Badge
                                    variant={getApprovalBadgeVariant(req.status)}
                                    className="text-[10px]"
                                  >
                                    {req.status}
                                  </Badge>
                                  {req.reviewerRole && (
                                    <Badge variant="secondary" className="gap-1 text-[10px]">
                                      <ShieldCheck className="h-2.5 w-2.5" />
                                      {req.reviewerRole.toUpperCase()}
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    Submitted {formatDateTime(req.createdAt)}
                                    {req.reviewedAt
                                      ? ` · Decided ${formatDateTime(req.reviewedAt)}`
                                      : ""}
                                  </span>
                                  {Object.keys(req.payload ?? {}).length > 0 && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 px-2 text-[10px]"
                                      onClick={() => togglePayload(req.id)}
                                    >
                                      {expanded ? "Hide Snapshot" : "Inspect Snapshot"}
                                    </Button>
                                  )}
                                </div>
                              </div>

                              {(req.studentRemarks || req.reviewerRemarks) && (
                                <div className="mt-1.5 space-y-0.5 text-[11px] text-muted-foreground">
                                  {req.studentRemarks && (
                                    <div>
                                      <span className="font-medium text-foreground">
                                        Student Note:
                                      </span>{" "}
                                      {req.studentRemarks}
                                    </div>
                                  )}
                                  {req.reviewerRemarks && (
                                    <div>
                                      <span className="font-medium text-foreground">
                                        Reviewer Remarks:
                                      </span>{" "}
                                      {req.reviewerRemarks}
                                    </div>
                                  )}
                                </div>
                              )}

                              {expanded && (
                                <pre className="mt-2 max-h-44 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[10px] text-muted-foreground">
                                  {JSON.stringify(req.payload, null, 2)}
                                </pre>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Persisted / Archived CA & Result Documents */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <FileText className="h-3.5 w-3.5 text-primary" />
                      <span>
                        Archived &amp; Current Academic Documents ({chronologicalDocs.length})
                      </span>
                    </div>

                    {chronologicalDocs.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border/80 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
                        No CA Mark Sheet or Result Copy files (PDF, JPEG, PNG) stored for this term.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {chronologicalDocs.map((docItem) => (
                          <SignedAcademicDocumentCard
                            key={docItem.id}
                            fileName={docItem.fileName}
                            storagePath={docItem.storagePath}
                            studentId={docItem.studentId}
                            semesterNo={docItem.semesterNo}
                            mimeType={docItem.mimeType}
                            fileSizeBytes={docItem.fileSizeBytes}
                            documentTypeLabel={
                              docItem.documentType === "RESULT_COPY"
                                ? "Result Copy"
                                : "CA Mark Sheet"
                            }
                            reopenCycle={docItem.reopenCycle}
                            statusLabel={docItem.status}
                            createdAt={docItem.createdAt}
                            onPreview={onPreviewDocument}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
