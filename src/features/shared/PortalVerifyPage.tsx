import * as React from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Ban,
  FileCheck2,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { VerifyDocumentPage } from "@/features/public/VerifyDocumentPage";
import { getHomeRouteForRole } from "@/features/shared/RolePortalGuard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  listIssuedSgiReports,
  revokeIssuedSgiReport,
  type IssuedReportRecord,
} from "@/services/reportVerificationService";
import type { UserRole } from "@/types/sgi";

export function getPortalVerifyBasePath(role: UserRole): string {
  switch (role) {
    case "admin":
      return "/admin/verify";
    case "mentor":
      return "/mentor/verify";
    default:
      return "/verify-report";
  }
}

export function PortalVerifyPage() {
  const { session } = useMockAuth();
  const navigate = useNavigate();
  const role: UserRole = session?.role ?? "student";
  const baseVerifyPath = getPortalVerifyBasePath(role);
  const homeRoute = getHomeRouteForRole(role);
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();

  const {
    data: issuedReports,
    loading: listLoading,
    error: listError,
    reload: reloadIssued,
  } = usePortalQuery<IssuedReportRecord[]>(
    async () => {
      if (!isLiveSupabase || !session?.userId) return [];
      return listIssuedSgiReports();
    },
    [isLiveSupabase, session?.userId, role]
  );

  const [revokeTarget, setRevokeTarget] = React.useState<IssuedReportRecord | null>(null);
  const [revokeReason, setRevokeReason] = React.useState("");
  const [revoking, setRevoking] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState("");
  const [revokeToast, setRevokeToast] = React.useState("");

  const handleBack = () => {
    const hasAppHistory =
      typeof window !== "undefined" &&
      typeof window.history?.state?.idx === "number" &&
      window.history.state.idx > 0;
    if (hasAppHistory) {
      navigate(-1);
      return;
    }
    navigate(homeRoute);
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    const reason = revokeReason.trim();
    if (reason.length < 4) {
      setRevokeError("Provide a clear revocation reason (minimum 4 characters).");
      return;
    }
    setRevoking(true);
    setRevokeError("");
    try {
      const updated = await revokeIssuedSgiReport(revokeTarget.id, reason);
      setRevokeTarget(null);
      setRevokeReason("");
      await reloadIssued();
      setRevokeToast(`Report ${updated.report_number} has been revoked.`);
      window.setTimeout(() => setRevokeToast(""), 4000);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "Failed to revoke report.");
    } finally {
      setRevoking(false);
    }
  };

  const subtitle =
    role === "admin"
      ? "Verify SGI QR codes, check printed PDF semester marks integrity, and govern issued reports."
      : role === "mentor"
        ? "Verify student report QR codes and printed PDF semester marks against approved records."
        : "Verify your official SGI report QR codes and printed PDF semester marks.";

  const portalLabel =
    role === "admin"
      ? "Admin Portal"
      : role === "mentor"
        ? "Mentor Portal"
        : "Student Portal";

  const reports = issuedReports ?? [];

  return (
    <AppShell
      portal={role}
      title="Document Verification"
      subtitle={subtitle}
      breadcrumbs={[
        { label: portalLabel, to: homeRoute },
        { label: "Document Verification" },
      ]}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleBack}
            className="h-8 gap-1.5 text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Button>
          <span className="text-[11px] text-muted-foreground">
            External verification remains publicly accessible at{" "}
            <span className="font-mono font-semibold text-foreground">/verify</span> without login.
          </span>
        </div>

        <VerifyDocumentPage embeddedInPortal portalBasePath={baseVerifyPath} />

        {/* Role-Scoped Issued Reports Registry */}
        {isLiveSupabase && (
          <Card className="border-border/80 shadow-xs print:hidden">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/20 px-4 py-3 sm:px-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle className="text-sm font-bold">
                    {role === "admin"
                      ? "Institutional Issued Reports Registry"
                      : role === "mentor"
                        ? "Assigned Students' Issued Reports"
                        : "My Issued Reports"}
                  </CardTitle>
                  <p className="text-[11px] text-muted-foreground">
                    Click Verify to run Step 1 QR check for any issued report, then upload its printed PDF for marks verification.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={listLoading}
                onClick={() => void reloadIssued()}
                className="h-8 gap-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${listLoading ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </CardHeader>
            <CardContent className="space-y-3 p-4 sm:p-5">
              {revokeToast && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                  {revokeToast}
                </div>
              )}

              {listError ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {listError}
                </div>
              ) : listLoading && reports.length === 0 ? (
                <Skeleton className="h-28 w-full rounded-xl" />
              ) : reports.length === 0 ? (
                <EmptyState
                  icon={FileCheck2}
                  title="No issued reports found yet"
                  description="Issued Report Numbers and QR verification records appear here after printing/issuing an SGI report."
                />
              ) : (
                <div className="space-y-2">
                  {reports.slice(0, 20).map((rep) => {
                    const meta = (rep.metadata_snapshot ?? {}) as Record<string, unknown>;
                    const isRevoked = rep.approval_status === "REVOKED";
                    const canRevoke =
                      (role === "admin" || role === "mentor") && !isRevoked;
                    return (
                      <div
                        key={rep.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/20 p-3 text-xs sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-foreground">
                              {rep.report_number}
                            </span>
                            <Badge
                              variant={
                                rep.approval_status === "APPROVED"
                                  ? "success"
                                  : rep.approval_status === "REVOKED"
                                    ? "destructive"
                                    : "warning"
                              }
                              className="text-[10px]"
                            >
                              {rep.approval_status}
                            </Badge>
                            {rep.semester_no !== null && (
                              <Badge variant="outline" className="font-mono text-[10px]">
                                Sem {rep.semester_no} (v{rep.report_version})
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {meta.studentName ? `${String(meta.studentName)} · ` : ""}
                            {String(meta.reportTitle ?? rep.report_type)} · Issued{" "}
                            {formatDateTime12h(rep.issued_at, rep.issued_at)}
                            {rep.mentor_id ? ` · Mentor ${rep.mentor_id}` : ""}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => navigate(`${baseVerifyPath}/${rep.verification_id}`)}
                            className="h-8 gap-1.5 text-xs"
                          >
                            <QrCode className="h-3.5 w-3.5 text-primary" />
                            Verify
                          </Button>
                          {canRevoke && (
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              onClick={() => {
                                setRevokeError("");
                                setRevokeReason("");
                                setRevokeTarget(rep);
                              }}
                              className="h-8 gap-1.5 text-xs"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              Revoke
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Revoke Report Dialog (Admin / Mentor) */}
      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open && !revoking) setRevokeTarget(null);
        }}
        title={`Revoke Report · ${revokeTarget?.report_number ?? ""}`}
        footer={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={revoking}
              onClick={() => setRevokeTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              className="gap-1.5"
            >
              {revoking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" />
              )}
              {revoking ? "Revoking..." : "Confirm Revoke"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {revokeError && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">
              {revokeError}
            </div>
          )}
          <p className="text-muted-foreground">
            Revoking permanently marks <strong className="font-mono text-foreground">{revokeTarget?.report_number}</strong> as{" "}
            <strong className="text-destructive">REVOKED</strong> across both the public QR verification portal and internal checks.
          </p>
          <div className="space-y-1">
            <Label htmlFor="revoke-reason" className="text-xs">
              Mandatory Revocation Reason
            </Label>
            <Textarea
              id="revoke-reason"
              rows={3}
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              placeholder="e.g., Marks amended or report superseded..."
              className="text-xs"
            />
          </div>
        </div>
      </Dialog>
    </AppShell>
  );
}
