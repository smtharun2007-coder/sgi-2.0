import * as React from "react";
import { Clock, History, Lock, ShieldAlert, ShieldCheck, Unlock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  computeRegistrationWindowStatus,
  formatCountdownRemaining,
  formatLifecycleStateLabel,
} from "@/domain/leapRules";
import type {
  LeapApplicationHistoryEntry,
  LeapApplicationLifecycleState,
  LeapModificationRequest,
  LeapRegistrationAuditEntry,
  LeapRegistrationWindow,
} from "@/types/sgi";

export function formatIsoDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LeapWindowStatusBadge({
  windowItem,
  nowMs,
}: {
  windowItem: Pick<LeapRegistrationWindow, "openingAt" | "closingAt" | "manuallyClosedAt">;
  nowMs: number;
}) {
  const status = computeRegistrationWindowStatus(windowItem, nowMs);
  const variant =
    status === "OPEN" ? "success" : status === "UPCOMING" ? "warning" : "destructive";
  return (
    <Badge variant={variant} className="font-mono text-[10px]">
      {status}
    </Badge>
  );
}

export function LeapWindowTimingSummary({
  windowItem,
  nowMs,
}: {
  windowItem: LeapRegistrationWindow;
  nowMs: number;
}) {
  const status = computeRegistrationWindowStatus(windowItem, nowMs);
  return (
    <div className="space-y-1 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>
          <strong className="text-foreground">Opens:</strong>{" "}
          {formatIsoDateTime(windowItem.openingAt)}
        </span>
        <span>
          <strong className="text-foreground">Deadline:</strong>{" "}
          {formatIsoDateTime(windowItem.closingAt)}
        </span>
      </div>
      <div className="flex items-center gap-1.5 font-mono text-[11px]">
        <Clock className="h-3.5 w-3.5 text-primary" />
        {status === "OPEN" ? (
          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
            Remaining: {formatCountdownRemaining(windowItem.closingAt, nowMs)}
          </span>
        ) : status === "UPCOMING" ? (
          <span className="font-semibold text-amber-600 dark:text-amber-400">
            Opens in: {formatCountdownRemaining(windowItem.openingAt, nowMs)}
          </span>
        ) : (
          <span className="font-semibold text-destructive">
            Registration CLOSED{windowItem.manuallyClosedAt ? " (Closed by authority)" : " (Deadline elapsed)"}
          </span>
        )}
      </div>
    </div>
  );
}

export function LeapLifecycleBadge({
  state,
  isLocked,
}: {
  state: LeapApplicationLifecycleState;
  isLocked: boolean;
}) {
  const label =
    state === "LOCKED"
      ? "SUBMITTED · LOCKED"
      : formatLifecycleStateLabel(state);

  const variant =
    state === "APPROVED"
      ? "success"
      : state === "REJECTED"
        ? "destructive"
        : state === "MODIFICATION_REQUESTED"
          ? "warning"
          : state === "DRAFT"
            ? "outline"
            : "default";

  return (
    <Badge variant={variant} className="inline-flex items-center gap-1 font-mono text-[10px]">
      {isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
      {label}
    </Badge>
  );
}

export function LeapModificationRequestCard({
  req,
  actions,
}: {
  req: LeapModificationRequest;
  actions?: React.ReactNode;
}) {
  const decisionBadgeVariant =
    req.decision === "APPROVED"
      ? "success"
      : req.decision === "REJECTED"
        ? "destructive"
        : "warning";

  const fieldRows: Array<{
    key: "willing" | "mentorId" | "leetcodeUrl" | "hackerrankUrl";
    label: string;
  }> = [
    { key: "willing", label: "Willingness" },
    { key: "mentorId", label: "Mentor ID" },
    { key: "leetcodeUrl", label: "LeetCode URL" },
    { key: "hackerrankUrl", label: "HackerRank URL" },
  ];

  return (
    <div className="rounded-xl border border-border/80 bg-muted/20 p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-bold text-primary">{req.id}</span>
            <span className="font-semibold text-foreground">
              {req.studentName} ({req.studentRoll})
            </span>
            <Badge variant={decisionBadgeVariant} className="font-mono text-[10px]">
              {req.decision}
            </Badge>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Requested on {formatIsoDateTime(req.requestDate)} &middot; Fields:{" "}
            <span className="font-mono text-foreground">{req.allowedFields.join(", ")}</span>
          </p>
        </div>
        {actions}
      </div>

      <p className="mt-2.5 rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-foreground">
        <strong>Reason:</strong> {req.reason}
      </p>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-lg border border-border/70 bg-card p-2.5">
          <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Original Submitted Values
          </div>
          {fieldRows
            .filter((f) => req.allowedFields.includes(f.key))
            .map((f) => (
              <div key={f.key} className="truncate py-0.5 text-[11px]">
                <span className="text-muted-foreground">{f.label}:</span>{" "}
                <span className="font-mono text-foreground">
                  {req.originalValues[f.key] || "—"}
                </span>
              </div>
            ))}
        </div>
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-2.5">
          <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-primary">
            Requested Changes
          </div>
          {fieldRows
            .filter((f) => req.allowedFields.includes(f.key))
            .map((f) => (
              <div key={f.key} className="truncate py-0.5 text-[11px]">
                <span className="text-muted-foreground">{f.label}:</span>{" "}
                <span className="font-mono font-semibold text-foreground">
                  {req.requestedChanges[f.key] ?? "(unchanged)"}
                </span>
              </div>
            ))}
        </div>
      </div>

      {req.decision !== "PENDING" && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-[11px]">
          <span>
            {req.decision === "APPROVED" ? (
              <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <ShieldAlert className="mr-1 inline h-3.5 w-3.5 text-destructive" />
            )}
            <strong>Decision:</strong> {req.decision}
          </span>
          <span>
            <strong>Mentor:</strong> {req.mentorName} ({req.mentorId})
          </span>
          <span>
            <strong>Decided:</strong> {formatIsoDateTime(req.decisionDate)}
          </span>
          {req.remarks && (
            <span className="basis-full text-foreground">
              <strong>Remarks:</strong> {req.remarks}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function LeapApplicationHistoryList({
  history,
}: {
  history: LeapApplicationHistoryEntry[];
}) {
  if (history.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No application history events recorded yet.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {history.map((entry) => (
        <div
          key={entry.id}
          className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-foreground">
              <History className="h-3.5 w-3.5 text-primary" />
              {entry.action}
            </span>
            <span className="font-mono text-[10px] text-muted-foreground">
              {formatIsoDateTime(entry.timestamp)} · {entry.actorRole.toUpperCase()} ({entry.actorId})
            </span>
          </div>
          {entry.remarks && <p className="text-[11px] text-muted-foreground">{entry.remarks}</p>}
        </div>
      ))}
    </div>
  );
}

export function LeapWindowAuditList({
  auditHistory,
}: {
  auditHistory: LeapRegistrationAuditEntry[];
}) {
  if (auditHistory.length === 0) {
    return <p className="text-xs text-muted-foreground">No audit entries recorded.</p>;
  }
  return (
    <div className="space-y-1.5">
      {auditHistory.map((item) => (
        <div
          key={item.id}
          className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="outline" className="font-mono text-[10px]">
              {item.action}
            </Badge>
            <span className="font-mono text-[10px] text-muted-foreground">
              {formatIsoDateTime(item.timestamp)} · {item.actorRole.toUpperCase()} ({item.actorId})
            </span>
          </div>
          <p className="mt-1 text-foreground">{item.reason}</p>
          {item.newClosingAt && (
            <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
              Closing Deadline: {formatIsoDateTime(item.newClosingAt)}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
