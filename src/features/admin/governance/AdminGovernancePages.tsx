import * as React from "react";
import {
  Award,
  CalendarClock,
  CheckCircle2,
  Eye,
  History,
  RotateCcw,
  Trash2,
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
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  assignLiveLeapPaccTierRpc,
  closeLiveLeapWindowRpc,
  createLiveLeapWindowRpc,
  decideLiveLeapEnrollmentRpc,
  decideLiveLeapModificationRpc,
  deleteLiveLeapWindowRpc,
  fetchLiveRoleLeapBundle,
  reopenLiveLeapWindowRpc,
  type LeapPaccTier,
} from "@/services/liveRolePortalService";
import { computeRegistrationWindowStatus } from "@/domain/leapRules";
import {
  LeapLifecycleBadge,
  LeapModificationRequestCard,
  LeapWindowAuditList,
  LeapWindowStatusBadge,
  LeapWindowTimingSummary,
} from "@/features/shared/LeapRuleWidgets";
import {
  getAuthoritativeNowMs,
  leapGovernanceService,
  loadLeapSnapshot,
  subscribeLeapStore,
} from "@/services/leapGovernanceStore";
import { AnnouncementManager } from "@/features/shared/AnnouncementManager";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { MOCK_MENTOR_STUDENTS } from "@/services/mockRoleDatabase";
import type { LeapModificationRequest, LeapRegistrationWindow } from "@/types/sgi";

export function AdminAnnouncementsPage() {
  return (
    <AppShell
      portal="admin"
      title="Announcements & Institutional Broadcast"
      subtitle="Rich-Text Institution-Wide & Department-Scoped Announcements, Drafts & Live Preview"
      breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Announcements" }]}
    >
      <AnnouncementManager portalRole="admin" />
    </AppShell>
  );
}

function toAdminLocalDatetime(hoursOffset: number): string {
  const dt = new Date(Date.now() + hoursOffset * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
}

export function AdminLeapPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveLeapBundle,
    loading: liveLeapLoading,
    error: liveLeapError,
    reload: reloadLiveLeap,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session ? fetchLiveRoleLeapBundle(session) : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [liveBusy, setLiveBusy] = React.useState(false);

  const adminId = session?.role === "admin" ? session.identifier : isLiveSupabase ? "" : "ADMIN-001";
  const adminName =
    session?.role === "admin" ? session.name : isLiveSupabase ? "" : "Academic Operations Lead";

  const [govSnap, setGovSnap] = React.useState<ReturnType<typeof loadLeapSnapshot> | null>(() =>
    isLiveSupabase ? null : loadLeapSnapshot()
  );
  const [nowMs, setNowMs] = React.useState(() => getAuthoritativeNowMs());

  React.useEffect(() => {
    const unsub = isLiveSupabase
      ? () => undefined
      : subscribeLeapStore(() => {
          setGovSnap(loadLeapSnapshot());
          setNowMs(getAuthoritativeNowMs());
        });
    const timer = window.setInterval(
      () => setNowMs(isLiveSupabase ? Date.now() : getAuthoritativeNowMs()),
      1000
    );
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, [isLiveSupabase]);

  const [winTitle, setWinTitle] = React.useState("");
  const [winBatch, setWinBatch] = React.useState("11TCS20");
  const [winOpenAt, setWinOpenAt] = React.useState(() => toAdminLocalDatetime(0));
  const [winCloseAt, setWinCloseAt] = React.useState(() => toAdminLocalDatetime(120));
  const [reopenTarget, setReopenTarget] = React.useState<LeapRegistrationWindow | null>(null);
  const [reopenCloseAt, setReopenCloseAt] = React.useState(() => toAdminLocalDatetime(72));
  const [reopenReason, setReopenReason] = React.useState("");
  const [auditTarget, setAuditTarget] = React.useState<LeapRegistrationWindow | null>(null);
  const [modDecisionTarget, setModDecisionTarget] = React.useState<{
    req: LeapModificationRequest;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [modRemarks, setModRemarks] = React.useState("");
  const [liveDrillStudentId, setLiveDrillStudentId] = React.useState<string | null>(null);
  const [deleteWindowTarget, setDeleteWindowTarget] = React.useState<LeapRegistrationWindow | null>(null);
  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4000);
  };

  const tiers = isLiveSupabase
    ? []
    : [
        { tier: "ELITE", count: MOCK_MENTOR_STUDENTS.filter((s) => s.leapTier === "ELITE").length },
        { tier: "SUPER", count: MOCK_MENTOR_STUDENTS.filter((s) => s.leapTier === "SUPER").length },
        { tier: "ADVANCE", count: MOCK_MENTOR_STUDENTS.filter((s) => s.leapTier === "ADVANCE").length },
        { tier: "UNASSIGNED", count: MOCK_MENTOR_STUDENTS.filter((s) => s.leapTier === null).length },
      ];

  const allModRequests = isLiveSupabase
    ? []
    : (govSnap?.applications ?? []).flatMap((a) => a.modificationRequests);

  const handlePublishWindow = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("LEAP Governance actions are disabled in Read-only Preview until Supabase LEAP RPC wiring is connected.", "err");
      return;
    }
    try {
      const created = leapGovernanceService.publishRegistrationWindow({
        title: winTitle,
        targetType: "ENROLLMENT",
        batchNo: winBatch.trim() || "11TCS20",
        openingAt: new Date(winOpenAt).toISOString(),
        closingAt: new Date(winCloseAt).toISOString(),
        actorId: adminId,
        actorRole: "admin",
      });
      setWinTitle("");
      showToast(`Admin opened registration window "${created.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to publish window.", "err");
    }
  };

  const handleReopenWindow = () => {
    if (!reopenTarget) return;
    if (!canMutate) {
      showToast("LEAP Governance actions are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      const updated = leapGovernanceService.reopenWindow({
        windowId: reopenTarget.id,
        actorId: adminId,
        actorRole: "admin",
        newClosingAt: new Date(reopenCloseAt).toISOString(),
        reason: reopenReason,
      });
      showToast(`Admin reopened "${updated.title}" with mandatory audit record.`);
      setReopenTarget(null);
      setReopenReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Reopen failed.", "err");
    }
  };

  const handleModDecision = () => {
    if (!modDecisionTarget) return;
    if (!canMutate) {
      showToast("LEAP Modification approvals are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      leapGovernanceService.decideModification({
        applicationId: modDecisionTarget.req.applicationId,
        requestId: modDecisionTarget.req.id,
        decision: modDecisionTarget.decision,
        mentorId: adminId,
        mentorName: adminName,
        remarks: modRemarks,
      });
      showToast(`Admin recorded ${modDecisionTarget.decision} decision on modification request.`);
      setModDecisionTarget(null);
      setModRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Decision failed.", "err");
    }
  };

  if (isLiveSupabase) {
    if (liveLeapLoading && !liveLeapBundle) {
      return (
        <AppShell portal="admin" title="LEAP Program Oversight">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveLeapError) {
      return (
        <AppShell portal="admin" title="LEAP Program Oversight">
          <ErrorState message={liveLeapError} onRetry={() => void reloadLiveLeap()} />
        </AppShell>
      );
    }

    const liveWindows = liveLeapBundle?.windows ?? [];
    const liveApps = liveLeapBundle?.applications ?? [];
    const liveBatches = liveLeapBundle?.batches ?? [];
    const liveCohortStudents = liveLeapBundle?.cohortStudents ?? [];
    const livePaccAvailable = liveLeapBundle?.paccAvailable ?? true;
    const liveDrillStudent =
      liveCohortStudents.find((s) => s.id === liveDrillStudentId) ?? null;
    const liveTiers = [
      { tier: "ELITE", count: liveCohortStudents.filter((s) => s.leapTier === "ELITE").length },
      { tier: "SUPER", count: liveCohortStudents.filter((s) => s.leapTier === "SUPER").length },
      { tier: "ADVANCE", count: liveCohortStudents.filter((s) => s.leapTier === "ADVANCE").length },
      { tier: "UNASSIGNED", count: liveCohortStudents.filter((s) => !s.leapTier).length },
    ];
    const pendingLiveMods = liveApps.flatMap((a) =>
      a.modificationRequests
        .filter((m) => m.decision === "PENDING")
        .map((m) => ({ app: a, mod: m }))
    );

    const handleLiveAdminCreateWindow = async (e: React.FormEvent) => {
      e.preventDefault();
      const targetBatch = winBatch || liveBatches[0] || "";
      if (!winTitle.trim() || !targetBatch) {
        showToast("Enter title and target batch.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await createLiveLeapWindowRpc({
          title: winTitle.trim(),
          targetType: "ENROLLMENT",
          batchNo: targetBatch,
          openingAt: new Date(winOpenAt).toISOString(),
          closingAt: new Date(winCloseAt).toISOString(),
        });
        setWinTitle("");
        await reloadLiveLeap();
        showToast("LEAP registration window created in Supabase.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Unable to create LEAP window.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    return (
      <AppShell
        portal="admin"
        title="LEAP Program Oversight"
        subtitle="Live Registration Deadline Governance & Student Application Oversight"
        breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "LEAP Governance" }]}
      >
        <div className="space-y-6">
          {notice && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
                notice.tone === "err"
                  ? "border-destructive/30 bg-destructive/10 text-destructive"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {notice.text}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Card>
              <CardContent className="p-4 text-xs">
                <div className="text-muted-foreground">Total LEAP Windows</div>
                <div className="mt-1 font-mono text-2xl font-bold">{liveWindows.length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 text-xs">
                <div className="text-muted-foreground">LEAP Applications</div>
                <div className="mt-1 font-mono text-2xl font-bold">{liveApps.length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 text-xs">
                <div className="text-muted-foreground">Pending Modification Requests</div>
                <div className="mt-1 font-mono text-2xl font-bold">{pendingLiveMods.length}</div>
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarClock className="h-4 w-4 text-primary" />
                  Create Registration Window
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleLiveAdminCreateWindow} className="space-y-3 text-xs">
                  <div>
                    <Label className="text-xs">Title *</Label>
                    <Input value={winTitle} onChange={(e) => setWinTitle(e.target.value)} placeholder="e.g. Institutional LEAP Cycle" className="mt-1 h-9 text-xs" required />
                  </div>
                  <div>
                    <Label className="text-xs">Batch *</Label>
                    <Input value={winBatch} onChange={(e) => setWinBatch(e.target.value)} placeholder="e.g. 22CSE" className="mt-1 h-9 font-mono text-xs" required />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <Label className="text-xs">Opens</Label>
                      <Input type="datetime-local" value={winOpenAt} onChange={(e) => setWinOpenAt(e.target.value)} className="mt-1 h-9 text-xs" />
                    </div>
                    <div>
                      <Label className="text-xs">Closes</Label>
                      <Input type="datetime-local" value={winCloseAt} onChange={(e) => setWinCloseAt(e.target.value)} className="mt-1 h-9 text-xs" />
                    </div>
                  </div>
                  <Button type="submit" disabled={liveBusy} className="w-full text-xs">
                    Publish Registration Window
                  </Button>
                </form>
              </CardContent>
            </Card>

            <div className="space-y-3 lg:col-span-7">
              {liveWindows.length === 0 ? (
                <EmptyState
                  title="No LEAP registration windows configured"
                  description="Create a LEAP enrollment window on the left to manage institutional registration deadlines."
                />
              ) : (
                liveWindows.map((w) => {
                  const st = computeRegistrationWindowStatus(w, nowMs);
                  return (
                    <Card key={w.id}>
                      <CardContent className="space-y-2.5 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-foreground">{w.title}</div>
                            <div className="font-mono text-[11px] text-muted-foreground">Batch {w.batchNo}</div>
                          </div>
                          <LeapWindowStatusBadge windowItem={w} nowMs={nowMs} />
                        </div>
                        <LeapWindowTimingSummary windowItem={w} nowMs={nowMs} />
                        <div className="flex flex-wrap gap-2">
                          {st === "OPEN" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={liveBusy}
                              onClick={async () => {
                                setLiveBusy(true);
                                try {
                                  await closeLiveLeapWindowRpc(w.id, "Closed manually by Admin");
                                  await reloadLiveLeap();
                                  showToast("Window closed.");
                                } catch (err) {
                                  showToast(err instanceof Error ? err.message : "Close failed.", "err");
                                } finally {
                                  setLiveBusy(false);
                                }
                              }}
                              className="h-7 text-[11px]"
                            >
                              Close Window
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={liveBusy}
                              onClick={async () => {
                                const nextClose = new Date(Date.now() + 3 * 86400_000).toISOString();
                                setLiveBusy(true);
                                try {
                                  await reopenLiveLeapWindowRpc(
                                    w.id,
                                    nextClose,
                                    "Admin deadline extension"
                                  );
                                  await reloadLiveLeap();
                                  showToast("Window reopened (+3 days).");
                                } catch (err) {
                                  showToast(err instanceof Error ? err.message : "Reopen failed.", "err");
                                } finally {
                                  setLiveBusy(false);
                                }
                              }}
                              className="h-7 text-[11px]"
                            >
                              Reopen Window
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={liveBusy}
                            onClick={() => setDeleteWindowTarget(w)}
                            className="h-7 gap-1 text-[11px]"
                          >
                            <Trash2 className="h-3 w-3" />
                            Delete
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </div>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                LEAP Applications Oversight ({liveApps.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {liveApps.length === 0 ? (
                <EmptyState
                  title="No LEAP applications found"
                  description="Student LEAP enrollment records will appear here once submitted."
                />
              ) : (
                liveApps.map((app) => (
                  <div
                    key={app.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-primary">{app.studentRoll}</span>
                        <span className="font-semibold text-foreground">{app.studentName}</span>
                        <Badge variant={app.enrollmentDecision === "ACCEPTED" ? "success" : "warning"}>
                          {app.enrollmentDecision}
                        </Badge>
                        <LeapLifecycleBadge state={app.lifecycleState} isLocked={app.isLocked} />
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                        Willing: {app.fields.willing} · LeetCode: {app.fields.leetcodeUrl || "—"}
                      </p>
                    </div>
                    {app.enrollmentDecision === "PENDING" && (
                      <div className="flex gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          disabled={liveBusy}
                          onClick={async () => {
                            setLiveBusy(true);
                            try {
                              await decideLiveLeapEnrollmentRpc(
                                app.id,
                                "ACCEPTED",
                                "Approved by Admin"
                              );
                              await reloadLiveLeap();
                              showToast(`Accepted ${app.studentRoll}.`);
                            } finally {
                              setLiveBusy(false);
                            }
                          }}
                          className="h-7 text-[11px]"
                        >
                          Accept
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={liveBusy}
                          onClick={async () => {
                            setLiveBusy(true);
                            try {
                              await decideLiveLeapEnrollmentRpc(
                                app.id,
                                "REJECTED",
                                "Rejected by Admin"
                              );
                              await reloadLiveLeap();
                              showToast(`Rejected ${app.studentRoll}.`);
                            } finally {
                              setLiveBusy(false);
                            }
                          }}
                          className="h-7 text-[11px]"
                        >
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {pendingLiveMods.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Pending Modification Requests ({pendingLiveMods.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                {pendingLiveMods.map(({ app, mod }) => (
                  <div
                    key={mod.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3"
                  >
                    <div>
                      <span className="font-semibold">{app.studentName} ({app.studentRoll})</span> ·{" "}
                      <span>{mod.allowedFields.join(", ")}</span>
                      <p className="text-muted-foreground">{mod.reason}</p>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        disabled={liveBusy}
                        onClick={async () => {
                          setLiveBusy(true);
                          try {
                            await decideLiveLeapModificationRpc(
                              mod.id,
                              "APPROVED",
                              "Approved by Admin"
                            );
                            await reloadLiveLeap();
                            showToast("Modification approved.");
                          } finally {
                            setLiveBusy(false);
                          }
                        }}
                        className="h-7 text-[11px]"
                      >
                        Approve
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={liveBusy}
                        onClick={async () => {
                          setLiveBusy(true);
                          try {
                            await decideLiveLeapModificationRpc(
                              mod.id,
                              "REJECTED",
                              "Rejected by Admin"
                            );
                            await reloadLiveLeap();
                            showToast("Modification rejected.");
                          } finally {
                            setLiveBusy(false);
                          }
                        }}
                        className="h-7 text-[11px]"
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                PACC Tier Allocation &amp; LEAP Student Details ({liveCohortStudents.length})
              </CardTitle>
              <div className="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-4">
                {liveTiers.map((t) => (
                  <div key={t.tier} className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs">
                    <div className="text-[10px] font-semibold text-muted-foreground">{t.tier}</div>
                    <div className="font-mono text-lg font-bold text-foreground">{t.count}</div>
                  </div>
                ))}
              </div>
            </CardHeader>
            <CardContent className="px-0 pb-2 text-xs">
              {liveCohortStudents.length === 0 ? (
                <div className="px-6 py-4">
                  <EmptyState
                    title="No active students found"
                    description="Student PACC tier allocation and LEAP details will appear here once student profiles exist."
                  />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student &amp; Batch</TableHead>
                      <TableHead>SGI / CGPA</TableHead>
                      <TableHead className="text-center">PACC Tier</TableHead>
                      <TableHead className="text-right">Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {liveCohortStudents.map((st) => (
                      <TableRow key={st.id}>
                        <TableCell className="font-mono text-xs font-semibold">{st.rollNo}</TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">{st.name}</div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            Batch {st.batchNo} · {st.department} · Sem {st.currentSemester}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          SGI {st.latestSgi !== null ? st.latestSgi.toFixed(2) : "—"} · CGPA{" "}
                          {st.latestCgpa !== null ? st.latestCgpa.toFixed(2) : "—"}
                        </TableCell>
                        <TableCell className="text-center">
                          <select
                            aria-label={`Admin assign PACC tier for ${st.name}`}
                            disabled={liveBusy || !livePaccAvailable}
                            value={st.leapTier ?? ""}
                            onChange={async (e) => {
                              const nextTier = (e.target.value || null) as LeapPaccTier | null;
                              setLiveBusy(true);
                              try {
                                await assignLiveLeapPaccTierRpc(st.id, nextTier, "Updated by Admin");
                                await reloadLiveLeap();
                                showToast(
                                  nextTier
                                    ? `Assigned PACC tier ${nextTier} to ${st.rollNo}.`
                                    : `Cleared PACC tier for ${st.rollNo}.`
                                );
                              } catch (err) {
                                showToast(
                                  err instanceof Error ? err.message : "Failed to update PACC tier.",
                                  "err"
                                );
                              } finally {
                                setLiveBusy(false);
                              }
                            }}
                            className="h-8 rounded-md border border-input bg-card px-2 font-mono text-xs"
                          >
                            <option value="">Unassigned</option>
                            <option value="ELITE">ELITE</option>
                            <option value="SUPER">SUPER</option>
                            <option value="ADVANCE">ADVANCE</option>
                          </select>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 text-[11px]"
                            onClick={() => setLiveDrillStudentId(st.id)}
                          >
                            <Eye className="h-3 w-3" />
                            View Details
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Dialog
            open={Boolean(liveDrillStudent)}
            onOpenChange={(o) => !o && setLiveDrillStudentId(null)}
            maxWidthClass="max-w-lg"
            title={
              liveDrillStudent
                ? `${liveDrillStudent.name} (${liveDrillStudent.rollNo}) — LEAP Student Details`
                : "LEAP Student Details"
            }
            footer={
              <Button type="button" size="sm" onClick={() => setLiveDrillStudentId(null)}>
                Close
              </Button>
            }
          >
            {liveDrillStudent && (() => {
              const stuApp = liveApps.find(
                (a) => a.studentRoll.toUpperCase() === liveDrillStudent.rollNo.toUpperCase()
              );
              return (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg border border-border bg-muted/20 p-2 text-center">
                      <div className="text-muted-foreground">SGI</div>
                      <div className="font-mono font-bold text-primary">
                        {liveDrillStudent.latestSgi !== null ? liveDrillStudent.latestSgi.toFixed(2) : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-2 text-center">
                      <div className="text-muted-foreground">CGPA</div>
                      <div className="font-mono font-bold">
                        {liveDrillStudent.latestCgpa !== null ? liveDrillStudent.latestCgpa.toFixed(2) : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-2 text-center">
                      <div className="text-muted-foreground">PACC Tier</div>
                      <div className="font-mono font-bold text-primary">
                        {liveDrillStudent.leapTier ?? "Unassigned"}
                      </div>
                    </div>
                  </div>
                  <div className="rounded-lg border border-border p-3 space-y-1">
                    <div className="font-semibold">
                      {liveDrillStudent.department} · Batch {liveDrillStudent.batchNo} · Sem {liveDrillStudent.currentSemester}
                    </div>
                    <div className="text-muted-foreground">{liveDrillStudent.email || "Email unavailable"}</div>
                    <div className="text-muted-foreground">
                      LEAP Enrollment: <strong className="text-foreground">{stuApp?.enrollmentDecision ?? "NOT SUBMITTED"}</strong>
                    </div>
                    {stuApp?.fields.leetcodeUrl && (
                      <div className="truncate font-mono text-[11px] text-primary">
                        LeetCode: {stuApp.fields.leetcodeUrl}
                      </div>
                    )}
                    {stuApp?.fields.hackerrankUrl && (
                      <div className="truncate font-mono text-[11px] text-primary">
                        HackerRank: {stuApp.fields.hackerrankUrl}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </Dialog>

          <Dialog
            open={Boolean(deleteWindowTarget)}
            onOpenChange={(o) => !o && !liveBusy && setDeleteWindowTarget(null)}
            title={
              deleteWindowTarget
                ? `Delete Registration Window: ${deleteWindowTarget.title}`
                : "Delete Registration Window"
            }
            description="Only windows with zero student applications or activity registrations can be deleted permanently."
            footer={
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={liveBusy}
                  onClick={() => setDeleteWindowTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={liveBusy}
                  onClick={async () => {
                    if (!deleteWindowTarget) return;
                    setLiveBusy(true);
                    try {
                      await deleteLiveLeapWindowRpc(
                        deleteWindowTarget.id,
                        "Deleted manually by Admin"
                      );
                      setDeleteWindowTarget(null);
                      await reloadLiveLeap();
                      showToast("LEAP registration window deleted.");
                    } catch (err) {
                      showToast(
                        err instanceof Error ? err.message : "Delete failed.",
                        "err"
                      );
                    } finally {
                      setLiveBusy(false);
                    }
                  }}
                >
                  Confirm Delete
                </Button>
              </>
            }
          >
            {deleteWindowTarget && (
              <div className="space-y-1 text-xs text-muted-foreground">
                <div>
                  Batch: <strong className="font-mono text-foreground">{deleteWindowTarget.batchNo}</strong>
                </div>
                <div>
                  Type: <strong className="font-mono text-foreground">{deleteWindowTarget.targetType}</strong>
                </div>
              </div>
            )}
          </Dialog>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="admin"
      title="LEAP Program Oversight"
      subtitle="Registration Deadline Governance, Audit Logs, Application Locks & PACC Allocation"
      breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "LEAP Governance" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="LEAP Governance Oversight" />
        )}
        {notice && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
              notice.tone === "err"
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            }`}
          >
            {notice.text}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tiers.map((t) => (
            <Card key={t.tier}>
              <CardContent className="flex items-center justify-between p-5">
                <div>
                  <div className="text-xs font-medium text-muted-foreground">PACC {t.tier}</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{t.count} Students</div>
                </div>
                <Award className="h-6 w-6 text-primary" />
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Admin Registration Windows & Audit Controls */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <Card className="lg:col-span-5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarClock className="h-4 w-4 text-primary" />
                Open Institutional LEAP Registration Window
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handlePublishWindow} className="space-y-3 text-xs">
                <div>
                  <Label className="text-xs">Cycle / Window Title *</Label>
                  <Input
                    value={winTitle}
                    onChange={(e) => setWinTitle(e.target.value)}
                    placeholder="e.g. Institutional LEAP Cycle 2026–27"
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs">Target Batch Code</Label>
                  <Input
                    value={winBatch}
                    onChange={(e) => setWinBatch(e.target.value)}
                    className="mt-1 h-9 font-mono text-xs"
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Opening Date &amp; Time *</Label>
                    <Input
                      type="datetime-local"
                      value={winOpenAt}
                      onChange={(e) => setWinOpenAt(e.target.value)}
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Closing Deadline *</Label>
                    <Input
                      type="datetime-local"
                      value={winCloseAt}
                      onChange={(e) => setWinCloseAt(e.target.value)}
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                </div>
                <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                  Publish Registration Window
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="lg:col-span-7">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                All LEAP Registration Windows &amp; Closure History ({govSnap?.windows.length ?? 0})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(govSnap?.windows ?? []).map((win) => {
                const status = leapGovernanceService.getWindowStatus(win.id);
                return (
                  <div
                    key={win.id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{win.title}</span>
                        <LeapWindowStatusBadge windowItem={win} nowMs={nowMs} />
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {win.targetType}
                        </Badge>
                      </div>
                      <LeapWindowTimingSummary windowItem={win} nowMs={nowMs} />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 text-[11px]"
                        onClick={() => setAuditTarget(win)}
                      >
                        <History className="h-3 w-3" />
                        Audit ({win.auditHistory.length})
                      </Button>
                      {status === "CLOSED" && canMutate && (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 gap-1 text-[11px]"
                          onClick={() => {
                            setReopenReason("");
                            setReopenCloseAt(toAdminLocalDatetime(72));
                            setReopenTarget(win);
                          }}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </Button>
                      )}
                      {canMutate && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 gap-1 text-[11px]"
                          onClick={() => {
                            try {
                              leapGovernanceService.deleteWindow({
                                windowId: win.id,
                                actorRole: "admin",
                              });
                              showToast(`Deleted "${win.title}".`);
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : "Delete failed.",
                                "err"
                              );
                            }
                          }}
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>

        {/* Cross-Cohort Locked Application & Modification Request Oversight */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              Application Lock &amp; Modification Request Oversight ({govSnap?.applications.length ?? 0})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Roll No</TableHead>
                  <TableHead>Student</TableHead>
                  <TableHead className="text-center">Willing</TableHead>
                  <TableHead className="text-center">Enrollment</TableHead>
                  <TableHead className="text-center">Lock State</TableHead>
                  <TableHead className="text-center">Mod Requests</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(govSnap?.applications ?? []).map((app) => (
                  <TableRow key={app.id}>
                    <TableCell className="font-mono text-xs font-semibold text-primary">
                      {app.studentRoll}
                    </TableCell>
                    <TableCell className="text-xs font-medium">{app.studentName}</TableCell>
                    <TableCell className="text-center font-mono text-xs">
                      {app.fields.willing}
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge variant="outline" className="text-[10px]">
                        {app.enrollmentDecision}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-center">
                      <LeapLifecycleBadge state={app.lifecycleState} isLocked={app.isLocked} />
                    </TableCell>
                    <TableCell className="text-center font-mono text-xs">
                      {app.modificationRequests.length}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            {allModRequests.length > 0 && (
              <div className="space-y-2.5 pt-2">
                <div className="text-xs font-semibold text-foreground">
                  Modification Requests Audit
                </div>
                {allModRequests.map((req) => (
                  <LeapModificationRequestCard
                    key={req.id}
                    req={req}
                    actions={
                      req.decision === "PENDING" && canMutate ? (
                        <div className="flex gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-7 gap-1 text-[11px]"
                            onClick={() => {
                              setModRemarks("");
                              setModDecisionTarget({ req, decision: "REJECTED" });
                            }}
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-7 gap-1 text-[11px]"
                            onClick={() => {
                              setModRemarks("Approved by Admin Governance oversight.");
                              setModDecisionTarget({ req, decision: "APPROVED" });
                            }}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Approve
                          </Button>
                        </div>
                      ) : undefined
                    }
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog
          open={Boolean(reopenTarget)}
          onOpenChange={(o) => !o && setReopenTarget(null)}
          title={reopenTarget ? `Admin Reopen: ${reopenTarget.title}` : "Reopen Window"}
          description="Every Admin reopen action requires a future deadline and audit reason."
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setReopenTarget(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={!canMutate} onClick={handleReopenWindow}>
                Reopen &amp; Log Audit
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <div>
              <Label className="text-xs">New Closing Deadline *</Label>
              <Input
                type="datetime-local"
                value={reopenCloseAt}
                onChange={(e) => setReopenCloseAt(e.target.value)}
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs">Mandatory Reopen Reason *</Label>
              <Textarea
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                placeholder="Reason logged in immutable audit trail..."
                className="mt-1 text-xs"
              />
            </div>
          </div>
        </Dialog>

        <Dialog
          open={Boolean(auditTarget)}
          onOpenChange={(o) => !o && setAuditTarget(null)}
          maxWidthClass="max-w-xl"
          title={auditTarget ? `Audit History — ${auditTarget.title}` : "Audit Log"}
          footer={
            <Button size="sm" onClick={() => setAuditTarget(null)}>
              Close
            </Button>
          }
        >
          {auditTarget && <LeapWindowAuditList auditHistory={auditTarget.auditHistory} />}
        </Dialog>

        <Dialog
          open={Boolean(modDecisionTarget)}
          onOpenChange={(o) => !o && setModDecisionTarget(null)}
          title={
            modDecisionTarget
              ? `${modDecisionTarget.decision} Request (${modDecisionTarget.req.id})`
              : "Review Request"
          }
          footer={
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setModDecisionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!canMutate}
                variant={
                  modDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"
                }
                onClick={handleModDecision}
              >
                Confirm
              </Button>
            </>
          }
        >
          <Textarea
            value={modRemarks}
            onChange={(e) => setModRemarks(e.target.value)}
            placeholder="Decision remarks (mandatory for Reject)..."
            className="text-xs"
          />
        </Dialog>
      </div>
    </AppShell>
  );
}
