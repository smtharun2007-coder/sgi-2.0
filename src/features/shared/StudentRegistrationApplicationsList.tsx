import * as React from "react";
import { CheckCircle2, RefreshCw, RotateCcw, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  needsRegistrationActivationRetry,
  type LivePendingRegistrationItem,
} from "@/services/liveRolePortalService";

export interface StudentRegistrationApplicationsListProps {
  title: string;
  emptyTitle: string;
  emptyDescription: string;
  registrations: LivePendingRegistrationItem[];
  onRefresh: () => Promise<void>;
  onReviewDecision: (params: {
    applicationId: string;
    decision: "APPROVE" | "REJECT";
    rejectionReason?: string;
  }) => Promise<{ status: string; authActivationState: string }>;
  onSuccessMessage: (msg: string) => void;
  onErrorMessage: (msg: string) => void;
}

export function StudentRegistrationApplicationsList({
  title,
  emptyTitle,
  emptyDescription,
  registrations,
  onRefresh,
  onReviewDecision,
  onSuccessMessage,
  onErrorMessage,
}: StudentRegistrationApplicationsListProps) {
  const [busyByAppId, setBusyByAppId] = React.useState<Record<string, boolean>>({});
  const [rejectTarget, setRejectTarget] = React.useState<LivePendingRegistrationItem | null>(null);
  const [rejectReason, setRejectReason] = React.useState("");

  const setAppBusy = (appId: string, busy: boolean) => {
    setBusyByAppId((prev) => {
      if (busy) return { ...prev, [appId]: true };
      const { [appId]: _removed, ...rest } = prev;
      return rest;
    });
  };

  const handleApproveOrRetry = async (
    reg: LivePendingRegistrationItem,
    isRetry: boolean
  ) => {
    if (busyByAppId[reg.id]) return;
    onErrorMessage("");
    setAppBusy(reg.id, true);
    try {
      const result = await onReviewDecision({
        applicationId: reg.id,
        decision: "APPROVE",
      });
      await onRefresh();
      if (result.authActivationState === "UNBANNED") {
        onSuccessMessage(
          isRetry
            ? `Completed Auth activation for ${reg.rollNo} (${result.authActivationState}).`
            : `Approved and activated student registration for ${reg.rollNo}.`
        );
      } else {
        onSuccessMessage(
          `Updated ${reg.rollNo} (${result.status} · ${result.authActivationState}).`
        );
      }
    } catch (err) {
      await onRefresh().catch(() => undefined);
      onErrorMessage(
        err instanceof Error
          ? err.message
          : isRetry
            ? "Retry activation failed."
            : "Approval failed."
      );
    } finally {
      setAppBusy(reg.id, false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-base">{title}</CardTitle>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void onRefresh()}
            className="h-8 gap-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {registrations.length === 0 ? (
            <EmptyState title={emptyTitle} description={emptyDescription} />
          ) : (
            registrations.map((reg) => {
              const isBusy = Boolean(busyByAppId[reg.id]);
              const retryNeeded = needsRegistrationActivationRetry(reg);

              return (
                <div
                  key={reg.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-primary">{reg.rollNo}</span>
                      <span className="font-semibold text-foreground">{reg.name}</span>
                      <Badge
                        variant={
                          reg.status === "APPROVED"
                            ? "success"
                            : reg.status === "REJECTED"
                              ? "destructive"
                              : "warning"
                        }
                      >
                        {reg.status}
                      </Badge>
                      {retryNeeded && (
                        <Badge variant="warning">
                          {reg.authActivationState === "FAILED_UNBAN"
                            ? "Activation Failed · Retry Needed"
                            : "Pending Auth Activation"}
                        </Badge>
                      )}
                    </div>
                    <p className="text-muted-foreground">
                      {reg.department} · Batch {reg.batchNo} · Sec {reg.section} · Sem{" "}
                      {reg.currentSemester} · {reg.email}
                    </p>
                    {reg.rejectionReason && (
                      <p className="text-destructive">Reason: {reg.rejectionReason}</p>
                    )}
                  </div>

                  {reg.status === "PENDING" && (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleApproveOrRetry(reg, false)}
                        className="h-8 gap-1 text-xs"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {isBusy ? "Approving..." : "Approve"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={isBusy}
                        onClick={() => {
                          setRejectReason("");
                          setRejectTarget(reg);
                        }}
                        className="h-8 gap-1 text-xs"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    </div>
                  )}

                  {retryNeeded && (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleApproveOrRetry(reg, true)}
                        className="h-8 gap-1 border-amber-400 text-amber-800 hover:bg-amber-500/15 dark:border-amber-600 dark:text-amber-300 text-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {isBusy ? "Retrying Activation..." : "Retry Activation"}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(rejectTarget)}
        onOpenChange={(o) => !o && setRejectTarget(null)}
        title={rejectTarget ? `Reject Registration — ${rejectTarget.rollNo}` : "Reject Registration"}
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setRejectTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={
                !rejectTarget ||
                rejectReason.trim().length < 5 ||
                Boolean(rejectTarget && busyByAppId[rejectTarget.id])
              }
              onClick={async () => {
                if (!rejectTarget) return;
                const target = rejectTarget;
                onErrorMessage("");
                setAppBusy(target.id, true);
                try {
                  await onReviewDecision({
                    applicationId: target.id,
                    decision: "REJECT",
                    rejectionReason: rejectReason.trim(),
                  });
                  setRejectTarget(null);
                  await onRefresh();
                  onSuccessMessage(`Rejected registration for ${target.rollNo}.`);
                } catch (err) {
                  onErrorMessage(err instanceof Error ? err.message : "Rejection failed.");
                } finally {
                  setAppBusy(target.id, false);
                }
              }}
            >
              Confirm Reject
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-xs">
          <Label>Rejection Reason (min 5 characters) *</Label>
          <Input
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Explain why registration was rejected..."
            className="h-9 text-xs"
          />
        </div>
      </Dialog>
    </>
  );
}
