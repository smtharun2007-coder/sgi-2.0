import * as React from "react";
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileWarning,
  History,
  Lock,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  DocumentInlineDownloadTrigger,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import type {
  AttendanceOdApplication,
  OdApplicationSnapshot,
  OdModificationRequest,
} from "@/types/attendance";

/**
 * Consistent semantic badge for OD lifecycle states: PENDING, APPROVED, REJECTED, CANCELLED.
 */
export function OdStatusBadge({
  status,
}: {
  status: AttendanceOdApplication["status"];
}) {
  if (status === "APPROVED") {
    return (
      <Badge variant="success" className="gap-1 text-[10px]">
        <CheckCircle2 className="h-3 w-3" />
        APPROVED
      </Badge>
    );
  }
  if (status === "REJECTED") {
    return (
      <Badge variant="destructive" className="gap-1 text-[10px]">
        <XCircle className="h-3 w-3" />
        REJECTED
      </Badge>
    );
  }
  if (status === "CANCELLED") {
    return (
      <Badge variant="secondary" className="gap-1 border border-destructive/30 text-[10px] text-destructive">
        <Ban className="h-3 w-3" />
        CANCELLED
      </Badge>
    );
  }
  return (
    <Badge variant="warning" className="gap-1 text-[10px]">
      <Clock className="h-3 w-3" />
      PENDING
    </Badge>
  );
}

function formatDateTimeShort(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateOnly(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

/**
 * Displays the 4-day post-approval proof retention status or purged tombstone notice.
 */
export function OdRetentionNotice({
  od,
  compact = false,
}: {
  od: AttendanceOdApplication;
  compact?: boolean;
}) {
  if (od.proofDeletedAt) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
        <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <div>
          <span className="font-semibold text-foreground">
            Proof Deleted (Audit &amp; Remarks Retained)
          </span>
          {!compact && (
            <p className="mt-0.5">
              Original supporting document ({od.attachmentName}) was automatically purged on{" "}
              {formatDateTimeShort(od.proofDeletedAt)}. Full application metadata, remarks,
              and attendance history remain archived.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (od.status === "APPROVED" && od.proofExpiresAt) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
        <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div>
          <span>
            Supporting document will be automatically deleted four days after approval
          </span>{" "}
          <span className="font-semibold">
            (scheduled deletion: {formatDateOnly(od.proofExpiresAt)})
          </span>
          .
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
      <FileWarning className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        Policy: Supporting document will be automatically deleted four days after approval;
        remarks and audit trail stay permanently retained.
      </span>
    </div>
  );
}

const SNAPSHOT_FIELD_LABELS: Array<{
  key: keyof OdApplicationSnapshot;
  label: string;
}> = [
  { key: "eventTitle", label: "Event Title" },
  { key: "activityLevel", label: "Level of Activity" },
  { key: "activityCategory", label: "Activity Category" },
  { key: "customCategory", label: "Other Category" },
  { key: "organizerName", label: "Organizing Institution / Dept / Org" },
  { key: "venue", label: "Venue" },
  { key: "dateFrom", label: "From Date" },
  { key: "dateTo", label: "To Date" },
  { key: "periodCodes", label: "Periods" },
  { key: "hoursLabel", label: "Session Summary" },
  { key: "reason", label: "Reason / Description" },
  { key: "attachmentName", label: "Supporting Document" },
];

function formatSnapshotVal(val: unknown): string {
  if (val === undefined || val === null || val === "") return "—";
  if (Array.isArray(val)) return val.length > 0 ? val.join(", ") : "—";
  return String(val);
}

/**
 * Side-by-side comparison card for an OD modification request (Original vs Requested).
 */
export function OdModificationDiffCard({
  mod,
  actions,
}: {
  mod: OdModificationRequest;
  actions?: React.ReactNode;
}) {
  const changedRows = SNAPSHOT_FIELD_LABELS.filter(({ key }) => {
    if (!mod.requestedChanges) return false;
    return mod.requestedChanges[key] !== undefined;
  });

  return (
    <div className="space-y-2.5 rounded-xl border border-border/80 bg-muted/20 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold text-primary">{mod.id}</span>
          <Badge
            variant={
              mod.decision === "APPROVED"
                ? "success"
                : mod.decision === "REJECTED"
                  ? "destructive"
                  : "warning"
            }
            className="text-[10px]"
          >
            {mod.decision}
          </Badge>
          <span className="text-[11px] text-muted-foreground">
            Requested: {formatDateTimeShort(mod.requestDate)}
          </span>
        </div>
        {actions}
      </div>

      <p className="text-foreground">
        <strong className="text-muted-foreground">Student Explanation:</strong> {mod.reason}
      </p>

      {changedRows.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border/70 bg-card">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-border/70 bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-2.5 py-1.5 font-medium">Field</th>
                <th className="px-2.5 py-1.5 font-medium">Original Submitted Value</th>
                <th className="px-2.5 py-1.5 font-medium">Requested Change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {changedRows.map(({ key, label }) => (
                <tr key={key}>
                  <td className="px-2.5 py-1.5 font-medium text-foreground">{label}</td>
                  <td className="px-2.5 py-1.5 text-muted-foreground">
                    {formatSnapshotVal(mod.originalValues?.[key])}
                  </td>
                  <td className="px-2.5 py-1.5 font-medium text-primary">
                    {formatSnapshotVal(mod.requestedChanges?.[key])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-[11px] text-muted-foreground">
          {mod.proposedReason && (
            <div>
              <strong>Proposed Reason:</strong> {mod.proposedReason}
            </div>
          )}
          {mod.proposedHoursLabel && (
            <div>
              <strong>Proposed Sessions:</strong> {mod.proposedHoursLabel}
            </div>
          )}
        </div>
      )}

      {mod.decision !== "PENDING" && (
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <strong className="text-foreground">
            Mentor Decision ({mod.decidedBy ?? "Mentor"} · {formatDateTimeShort(mod.decisionDate)}):
          </strong>{" "}
          {mod.decisionRemarks ?? "Recorded."}
        </div>
      )}
    </div>
  );
}

/**
 * Full-detail OD Application inspection modal shared across Student, Mentor, and Admin portals.
 */
export function OdDetailDialog({
  od,
  open,
  onOpenChange,
  onPreviewDoc,
  academicYear,
  semesterNumber,
  actions,
}: {
  od: AttendanceOdApplication | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPreviewDoc: (doc: ViewableDocument) => void;
  academicYear?: string;
  semesterNumber?: number;
  actions?: React.ReactNode;
}) {
  if (!od) return null;

  const categoryLabel =
    od.activityCategory === "Other" && od.customCategory
      ? `Other (${od.customCategory})`
      : od.activityCategory;

  const hasPerDatePeriods =
    od.selectedDatesPeriods && Object.keys(od.selectedDatesPeriods).length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${od.id} — ${od.eventTitle}`}
      description={`${od.type} · ${od.studentName} (${od.studentRoll}) · Batch ${od.batchCode}`}
      maxWidthClass="max-w-3xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      }
    >
      <div className="max-h-[72vh] space-y-4 overflow-y-auto pr-1 text-xs">
        {/* Status Tracker & Lock Banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <OdStatusBadge status={od.status} />
            <Badge variant="outline" className="gap-1 text-[10px]">
              <Lock className="h-2.5 w-2.5" />
              Submission Locked
            </Badge>
            <Badge variant="outline" className="text-[10px]">
              {od.activityLevel}
            </Badge>
          </div>
          <div className="text-[11px] text-muted-foreground">
            Submitted: <strong className="text-foreground">{formatDateTimeShort(od.submittedAt)}</strong>
          </div>
        </div>

        {/* Visual Status Tracker */}
        <div className="grid grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-2">
            <div className="font-semibold text-primary">1. Submitted &amp; Locked</div>
            <div className="text-muted-foreground">{formatDateTimeShort(od.submittedAt)}</div>
          </div>
          <div
            className={`rounded-lg border px-2.5 py-2 ${
              od.status === "PENDING"
                ? "border-amber-500/40 bg-amber-500/10"
                : "border-emerald-500/30 bg-emerald-500/5"
            }`}
          >
            <div className="font-semibold text-foreground">2. Mentor Review</div>
            <div className="text-muted-foreground">
              {od.status === "PENDING"
                ? `Awaiting ${od.assignedMentorId}`
                : `Reviewed by ${od.reviewedBy ?? od.assignedMentorId}`}
            </div>
          </div>
          <div
            className={`rounded-lg border px-2.5 py-2 ${
              od.status === "APPROVED"
                ? "border-emerald-500/40 bg-emerald-500/10"
                : od.status === "REJECTED" || od.status === "CANCELLED"
                  ? "border-destructive/30 bg-destructive/10"
                  : "border-border bg-muted/20"
            }`}
          >
            <div className="font-semibold text-foreground">3. Final Outcome</div>
            <div className="text-muted-foreground">
              {od.status === "APPROVED"
                ? "Attendance Updated to OD"
                : od.status === "REJECTED"
                  ? "Rejected (Attendance Unchanged)"
                  : od.status === "CANCELLED"
                    ? "Cancelled (Audit Preserved)"
                    : "Pending Decision"}
            </div>
          </div>
        </div>

        {/* Structured Details Grid */}
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-border/80 bg-card p-3.5 sm:grid-cols-2">
          <div>
            <span className="text-[11px] text-muted-foreground">Student &amp; Batch</span>
            <p className="font-medium text-foreground">
              {od.studentName} ({od.studentRoll}) · {od.batchCode}
            </p>
            {(academicYear || semesterNumber) && (
              <p className="text-[11px] text-muted-foreground">
                {academicYear ? `AY ${academicYear}` : ""}{" "}
                {semesterNumber ? `· Semester ${semesterNumber}` : ""}
              </p>
            )}
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground">Assigned Mentor</span>
            <p className="font-medium text-foreground">{od.assignedMentorId}</p>
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground">Level of Activity</span>
            <p className="font-medium text-foreground">{od.activityLevel}</p>
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground">Activity Category</span>
            <p className="font-medium text-foreground">{categoryLabel}</p>
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground">
              Organizing {od.organizerType}
            </span>
            <p className="font-medium text-foreground">{od.organizerName}</p>
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground">Venue</span>
            <p className="font-medium text-foreground">
              {od.venue?.trim() ? od.venue : "Not specified (Optional)"}
            </p>
          </div>
          <div className="sm:col-span-2">
            <span className="text-[11px] text-muted-foreground">OD Dates &amp; Sessions</span>
            <p className="font-medium text-foreground">
              {od.dateFrom}
              {od.dateTo !== od.dateFrom ? ` to ${od.dateTo}` : ""} &middot; {od.hoursLabel}
            </p>
            {hasPerDatePeriods && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {Object.entries(od.selectedDatesPeriods ?? {}).map(([d, periods]) => (
                  <span
                    key={d}
                    className="rounded-md border border-border bg-muted/30 px-2 py-0.5 font-mono text-[10px]"
                  >
                    {d}: {periods.join(", ")}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="sm:col-span-2">
            <span className="text-[11px] text-muted-foreground">Reason / Description</span>
            <p className="mt-0.5 whitespace-pre-wrap text-foreground">{od.reason}</p>
          </div>
        </div>

        {/* Supporting Proof & 4-Day Retention Notice */}
        <div className="space-y-2 rounded-xl border border-border/80 bg-card p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">Supporting Document</span>
            {!od.proofDeletedAt && od.attachmentName && (
              <DocumentInlineDownloadTrigger
                doc={{
                  name: od.attachmentName,
                  url: od.attachmentUrl ?? null,
                  subtitle: `${od.id} · ${od.eventTitle}`,
                }}
                onPreview={onPreviewDoc}
              />
            )}
          </div>
          <OdRetentionNotice od={od} />
        </div>

        {/* Mentor Decision & Remarks */}
        {od.reviewedBy && (
          <div className="rounded-xl border border-border/80 bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                Mentor Decision &amp; Remarks
              </span>
              <span className="text-[11px] text-muted-foreground">
                {od.reviewedBy} · {formatDateTimeShort(od.reviewedAt)}
              </span>
            </div>
            <p className="mt-1 text-foreground">{od.mentorRemarks || "No remarks provided."}</p>
          </div>
        )}

        {/* Attendance Updates Linked to OD */}
        {od.attendanceUpdateRefs && od.attendanceUpdateRefs.length > 0 && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
              Linked Attendance Updates ({od.attendanceUpdateRefs.length})
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {od.attendanceUpdateRefs.map((ref) => (
                <span
                  key={ref.sessionId}
                  className="rounded-md border border-emerald-500/30 bg-card px-2 py-0.5 font-mono text-[10px]"
                >
                  {ref.date} {ref.periodCode} ({ref.previousStatus} → {ref.newStatus})
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Cancellation Record */}
        {od.cancellationRecord && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-destructive">
              <ShieldAlert className="h-4 w-4" />
              OD Cancellation Audit Record
            </div>
            <p className="mt-1 text-foreground">
              Cancelled by <strong>{od.cancellationRecord.cancelledBy}</strong> (
              {od.cancellationRecord.cancelledRole}) on{" "}
              {formatDateTimeShort(od.cancellationRecord.cancelledAt)}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              <strong>Reason:</strong> {od.cancellationRecord.reason}
            </p>
            {od.cancellationRecord.initiatedCorrectionIds &&
              od.cancellationRecord.initiatedCorrectionIds.length > 0 && (
                <p className="mt-1 text-[11px] text-foreground">
                  <strong>Initiated Attendance Corrections:</strong>{" "}
                  {od.cancellationRecord.initiatedCorrectionIds.join(", ")}
                </p>
              )}
          </div>
        )}

        {/* Modification History */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <History className="h-4 w-4 text-primary" />
            Modification History ({od.modificationRequests.length})
          </div>
          {od.modificationRequests.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No modification requests submitted for this OD application.
            </p>
          ) : (
            <div className="space-y-2">
              {od.modificationRequests.map((m) => (
                <OdModificationDiffCard key={m.id} mod={m} />
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
