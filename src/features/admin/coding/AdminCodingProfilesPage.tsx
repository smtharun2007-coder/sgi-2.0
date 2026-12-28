import * as React from "react";
import {
  Activity,
  AlertTriangle,
  Award,
  Clock,
  Code2,
  FolderGit2,
  GraduationCap,
  RefreshCw,
  Trophy,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  PlatformDetailCard,
  SyncStatusBadge,
  formatSyncTimestamp,
} from "@/features/shared/CodingProfileWidgets";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import {
  decideLiveCodingManualClaim,
  fetchLiveRoleCodingBundle,
  triggerLiveAdminCodingSync,
} from "@/services/liveRolePortalService";
import {
  createEmptyCodingProfilesState,
  getStudentPlatformRecords,
  loadCodingProfilesState,
  runScheduled24hSyncSweep,
  subscribeCodingProfiles,
} from "@/services/codingProfileStore";
import {
  MOCK_ADMIN_USERS,
  MOCK_MENTOR_STUDENTS,
} from "@/services/mockRoleDatabase";
import type { CodingPlatform, CodingSyncStatus } from "@/types/coding";

interface AdminStudentCodingDirectoryRow {
  rollNo: string;
  name: string;
  department: string;
  year: string;
  section: string;
  batchNo: string;
}

function buildInstitutionalStudentDirectory(): AdminStudentCodingDirectoryRow[] {
  const byRoll = new Map<string, AdminStudentCodingDirectoryRow>();

  MOCK_MENTOR_STUDENTS.forEach((s) => {
    const yearNum = Math.ceil(s.currentSemester / 2);
    const yearMap: Record<number, string> = {
      1: "I Year",
      2: "II Year",
      3: "III Year",
      4: "IV Year",
    };
    const sectionPart = s.classSection.includes("-")
      ? s.classSection.split("-")[1]
      : s.classSection;
    byRoll.set(s.rollNo.toUpperCase(), {
      rollNo: s.rollNo,
      name: s.name,
      department: "CSE",
      year: yearMap[yearNum] ?? "III Year",
      section: sectionPart,
      batchNo: s.batchNo,
    });
  });

  MOCK_ADMIN_USERS.filter((u) => u.role === "student").forEach((u) => {
    const key = u.identifier.toUpperCase();
    if (!byRoll.has(key)) {
      byRoll.set(key, {
        rollNo: u.identifier,
        name: u.name,
        department: u.department,
        year: "III Year",
        section: "A",
        batchNo: u.batchNo,
      });
    }
  });

  return Array.from(byRoll.values());
}

export function AdminCodingProfilesPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session
        ? fetchLiveRoleCodingBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [inspectRollNo, setInspectRollNo] = React.useState<string | null>(null);
  const [storeState, setStoreState] = React.useState(() =>
    isLiveSupabase ? createEmptyCodingProfilesState() : loadCodingProfilesState()
  );
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setStoreState(loadCodingProfilesState());
    return subscribeCodingProfiles(() => setStoreState(loadCodingProfilesState()));
  }, [isLiveSupabase]);

  const directory = React.useMemo(
    () => (isLiveSupabase ? [] : buildInstitutionalStudentDirectory()),
    [isLiveSupabase]
  );

  // Filters
  const [deptFilter, setDeptFilter] = React.useState("All");
  const [yearFilter, setYearFilter] = React.useState("All");
  const [sectionFilter, setSectionFilter] = React.useState("All");
  const [batchFilter, setBatchFilter] = React.useState("All");
  const [platformFilter, setPlatformFilter] = React.useState<"All" | CodingPlatform>("All");
  const [statusFilter, setStatusFilter] = React.useState<
    "All" | "Connected" | CodingSyncStatus
  >("All");
  const [page, setPage] = React.useState(1);
  const pageSize = 8;

  const [inspectStudent, setInspectStudent] =
    React.useState<AdminStudentCodingDirectoryRow | null>(null);
  const [runningCron, setRunningCron] = React.useState(false);
  const [cronNotice, setCronNotice] = React.useState("");

  // Reset pagination when any filter changes
  React.useEffect(() => {
    setPage(1);
  }, [deptFilter, yearFilter, sectionFilter, batchFilter, platformFilter, statusFilter]);

  const departments = React.useMemo(
    () => ["All", ...Array.from(new Set(directory.map((d) => d.department)))],
    [directory]
  );
  const years = ["All", "I Year", "II Year", "III Year", "IV Year"];
  const sections = React.useMemo(
    () => ["All", ...Array.from(new Set(directory.map((d) => d.section)))],
    [directory]
  );
  const batchNumbers = React.useMemo(
    () => ["All", ...Array.from(new Set(directory.map((d) => d.batchNo)))],
    [directory]
  );

  // Aggregate institutional KPIs
  const metrics = React.useMemo(() => {
    let lcConnected = 0;
    let hrConnected = 0;
    let ccConnected = 0;
    let w3Connected = 0;
    let ghConnected = 0;
    let noneConnectedStudents = 0;
    let syncedCount = 0;
    let failedCount = 0;
    let unavailableCount = 0;

    directory.forEach((stu) => {
      const recs = getStudentPlatformRecords(storeState, stu.rollNo);
      const anyConn = recs.some((r) => Boolean(r.profileUrl));
      if (!anyConn) noneConnectedStudents += 1;
      recs.forEach((r) => {
        if (r.profileUrl) {
          if (r.platform === "LeetCode") lcConnected += 1;
          if (r.platform === "HackerRank") hrConnected += 1;
          if (r.platform === "CodeChef") ccConnected += 1;
          if (r.platform === "W3Schools") w3Connected += 1;
          if (r.platform === "GitHub") ghConnected += 1;
        }
        if (r.syncStatus === "Synced") syncedCount += 1;
        else if (r.syncStatus === "Sync Failed") failedCount += 1;
        else if (r.syncStatus === "Data Unavailable") unavailableCount += 1;
      });
    });

    return {
      lcConnected,
      hrConnected,
      ccConnected,
      w3Connected,
      ghConnected,
      noneConnectedStudents,
      syncedCount,
      failedCount,
      unavailableCount,
    };
  }, [directory, storeState]);

  const filteredRows = React.useMemo(() => {
    return directory.filter((stu) => {
      if (deptFilter !== "All" && stu.department !== deptFilter) return false;
      if (yearFilter !== "All" && stu.year !== yearFilter) return false;
      if (sectionFilter !== "All" && stu.section !== sectionFilter) return false;
      if (batchFilter !== "All" && stu.batchNo !== batchFilter) return false;

      const recs = getStudentPlatformRecords(storeState, stu.rollNo);
      const targetRecs =
        platformFilter === "All"
          ? recs
          : recs.filter((r) => r.platform === platformFilter);

      if (statusFilter === "All") return true;
      if (statusFilter === "Connected") {
        return targetRecs.some((r) => Boolean(r.profileUrl));
      }
      if (statusFilter === "Not Connected") {
        return platformFilter === "All"
          ? targetRecs.every((r) => !r.profileUrl)
          : targetRecs.some((r) => !r.profileUrl);
      }
      return targetRecs.some((r) => r.syncStatus === statusFilter);
    });
  }, [
    batchFilter,
    deptFilter,
    directory,
    platformFilter,
    sectionFilter,
    statusFilter,
    storeState,
    yearFilter,
  ]);

  const pagedRows = React.useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, page]);

  const handleRun24hCronSweep = async () => {
    if (!canMutate) {
      setCronNotice("Scheduled 24h sync runs via Edge Cron in production and preview sweeps are disabled in Read-only Preview.");
      return;
    }
    setRunningCron(true);
    setCronNotice("");
    try {
      const log = await runScheduled24hSyncSweep();
      setCronNotice(log.summary);
    } finally {
      setRunningCron(false);
    }
  };

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell portal="admin" title="Institutional Coding Profiles Governance">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="admin" title="Institutional Coding Profiles Governance">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const liveStudents = liveBundle?.students ?? [];
    const liveProfiles = liveBundle?.profiles ?? [];
    const liveClaims = liveBundle?.claims ?? [];
    const syncedCount = liveProfiles.filter((p) => p.syncStatus === "Synced").length;
    const failedCount = liveProfiles.filter((p) => p.syncStatus === "Sync Failed").length;
    const activeStu =
      liveStudents.find((s) => s.rollNo === inspectRollNo) ?? null;

    const handleLiveManualSync = async (studentId?: string) => {
      setRunningCron(true);
      setCronNotice("");
      try {
        await triggerLiveAdminCodingSync(studentId ? { studentId } : {});
        await reloadLive();
        setCronNotice(
          studentId
            ? "Coding profile sync triggered via sync-coding-profiles."
            : "Institutional coding sync triggered via sync-coding-profiles."
        );
      } catch (err) {
        setCronNotice(err instanceof Error ? err.message : "Coding sync request failed.");
      } finally {
        setRunningCron(false);
      }
    };

    return (
      <AppShell
        portal="admin"
        title="Institutional Coding Profiles Governance"
        subtitle="Live Platform Participation, Sync Health & Verification Claims"
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "Coding Profiles" },
        ]}
      >
        <div className="space-y-6">
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Registered Students" value={`${liveStudents.length}`} subtext="Active profiles" icon={Users} />
            <KpiCard label="Connected Profiles" value={`${liveProfiles.length}`} subtext="LeetCode / HackerRank / CodeChef / W3Schools / GitHub" icon={Code2} />
            <KpiCard label="Synced Snapshots" value={`${syncedCount}`} subtext={`${failedCount} failed`} icon={Activity} />
            <KpiCard label="Manual Claims" value={`${liveClaims.length}`} subtext={`${liveClaims.filter((c) => c.status === "Student Submitted").length} pending`} icon={Award} />
          </section>

          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
              <span className="text-muted-foreground">
                Trigger an authenticated server-side refresh via the{" "}
                <span className="font-mono text-foreground">sync-coding-profiles</span> Edge Function.
              </span>
              <Button
                type="button"
                size="sm"
                disabled={runningCron}
                onClick={() => void handleLiveManualSync()}
                className="gap-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${runningCron ? "animate-spin" : ""}`} />
                {runningCron ? "Syncing..." : "Run Live Coding Sync"}
              </Button>
            </CardContent>
          </Card>

          {cronNotice && (
            <div className="rounded-lg border border-border bg-muted/40 px-4 py-2 text-xs font-medium">
              {cronNotice}
            </div>
          )}

          {liveStudents.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No students found in Supabase"
              description="Student profiles and coding snapshots appear here once onboarded."
            />
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Student Coding Profiles ({liveStudents.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Dept / Batch</TableHead>
                      <TableHead>Profiles</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {liveStudents.slice((page - 1) * pageSize, page * pageSize).map((stu) => {
                      const recs = liveProfiles.filter((r) => r.studentRollNo === stu.rollNo);
                      return (
                        <TableRow key={stu.id}>
                          <TableCell className="font-mono text-xs font-semibold">{stu.rollNo}</TableCell>
                          <TableCell className="text-xs font-medium">{stu.name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{stu.department} · {stu.batchNo}</TableCell>
                          <TableCell className="text-xs">
                            {recs.length === 0 ? (
                              <span className="text-muted-foreground">None</span>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {recs.map((r) => (
                                  <Badge key={r.platform} variant="outline" className="text-[10px]">
                                    {r.platform}: {r.syncStatus}
                                  </Badge>
                                ))}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex gap-1.5">
                              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => setInspectRollNo(stu.rollNo)}>
                                Inspect
                              </Button>
                              <Button type="button" size="sm" variant="outline" disabled={runningCron} className="h-7 text-[11px]" onClick={() => void handleLiveManualSync(stu.id)}>
                                Sync
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={page} pageSize={pageSize} totalItems={liveStudents.length} onPageChange={setPage} />
              </CardContent>
            </Card>
          )}

          {liveClaims.some((c) => c.status === "Student Submitted") && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Pending Manual Verification Claims</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                {liveClaims
                  .filter((c) => c.status === "Student Submitted")
                  .map((c) => (
                    <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                      <div>
                        <span className="font-mono font-bold text-primary">{c.studentRollNo}</span> ·{" "}
                        <strong>{c.platform}</strong>: {c.statisticLabel} ({c.claimedValue})
                      </div>
                      <div className="flex gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          disabled={runningCron}
                          onClick={async () => {
                            await decideLiveCodingManualClaim({
                              claimId: c.id,
                              decision: "Mentor Verified",
                              remarks: "Verified by Admin",
                              reviewerIdentifier: session?.identifier ?? "ADMIN",
                            });
                            await reloadLive();
                          }}
                          className="h-7 text-[11px]"
                        >
                          Verify
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={runningCron}
                          onClick={async () => {
                            await decideLiveCodingManualClaim({
                              claimId: c.id,
                              decision: "Rejected",
                              remarks: "Insufficient evidence",
                              reviewerIdentifier: session?.identifier ?? "ADMIN",
                            });
                            await reloadLive();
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
        </div>

        <Dialog open={Boolean(activeStu)} onOpenChange={(o) => !o && setInspectRollNo(null)} title={activeStu ? `${activeStu.name} (${activeStu.rollNo})` : "Student Coding Snapshots"} maxWidthClass="max-w-3xl">
          {activeStu && (
            <div className="space-y-3">
              {liveProfiles.filter((r) => r.studentRollNo === activeStu.rollNo).length === 0 ? (
                <EmptyState title="No connected profiles" description="Student has no linked coding profiles yet." />
              ) : (
                liveProfiles
                  .filter((r) => r.studentRollNo === activeStu.rollNo)
                  .map((rec) => (
                    <PlatformDetailCard
                      key={rec.platform}
                      record={rec}
                      editable={false}
                      nowMs={Date.now()}
                      draftUrl={rec.profileUrl ?? ""}
                      onDraftUrlChange={() => undefined}
                      onConnect={() => undefined}
                      onRefresh={() => undefined}
                      onDisconnect={() => undefined}
                    />
                  ))
              )}
            </div>
          )}
        </Dialog>
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="admin"
      title="Institutional Coding Profiles Governance"
      subtitle="Platform Participation, Sync Health & 24-Hour Automated Synchronization Monitor"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "Coding Profiles" },
      ]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Coding Profiles Monitor" />
        )}
        {/* Summary KPI Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <KpiCard
            label="LeetCode Connected"
            value={`${metrics.lcConnected}`}
            subtext={`of ${directory.length} students`}
            badgeText={`${Math.round((metrics.lcConnected / Math.max(directory.length, 1)) * 100)}%`}
            badgeTone="neutral"
            icon={Code2}
          />
          <KpiCard
            label="HackerRank Connected"
            value={`${metrics.hrConnected}`}
            subtext={`of ${directory.length} students`}
            badgeText={`${Math.round((metrics.hrConnected / Math.max(directory.length, 1)) * 100)}%`}
            badgeTone="neutral"
            icon={Award}
          />
          <KpiCard
            label="CodeChef Connected"
            value={`${metrics.ccConnected}`}
            subtext={`of ${directory.length} students`}
            badgeText={`${Math.round((metrics.ccConnected / Math.max(directory.length, 1)) * 100)}%`}
            badgeTone="neutral"
            icon={Trophy}
          />
          <KpiCard
            label="W3Schools Connected"
            value={`${metrics.w3Connected}`}
            subtext={`of ${directory.length} students`}
            badgeText={`${Math.round((metrics.w3Connected / Math.max(directory.length, 1)) * 100)}%`}
            badgeTone="neutral"
            icon={GraduationCap}
          />
          <KpiCard
            label="GitHub Connected"
            value={`${metrics.ghConnected}`}
            subtext={`of ${directory.length} students`}
            badgeText={`${Math.round((metrics.ghConnected / Math.max(directory.length, 1)) * 100)}%`}
            badgeTone="positive"
            icon={FolderGit2}
          />
          <KpiCard
            label="No Connected Profiles"
            value={`${metrics.noneConnectedStudents}`}
            subtext="Students with 0 URLs linked"
            badgeText={metrics.noneConnectedStudents > 0 ? "Follow-up" : "Complete"}
            badgeTone={metrics.noneConnectedStudents > 0 ? "neutral" : "positive"}
            icon={Users}
          />
          <KpiCard
            label="Sync Health"
            value={`${metrics.syncedCount} OK`}
            subtext={`${metrics.failedCount} failed · ${metrics.unavailableCount} unavailable`}
            badgeText="24h Auto-Sync"
            badgeTone={metrics.failedCount === 0 ? "positive" : "neutral"}
            icon={Activity}
          />
        </section>

        {/* Backend 24h Schedule Monitor */}
        <Card>
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                <Clock className="h-4 w-4 text-primary" />
                <span>24-Hour Automated Synchronization Schedule (Edge Function Ready)</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Last scheduled sweep: {formatSyncTimestamp(storeState.lastScheduledRunAt)} · Next
                scheduled sweep: {formatSyncTimestamp(storeState.nextScheduledRunAt)}. Only profiles
                overdue (&gt;= 24h) are processed so external rate limits are respected.
              </p>
              {cronNotice && (
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  {cronNotice}
                </p>
              )}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={runningCron || !canMutate}
              onClick={handleRun24hCronSweep}
              className="shrink-0 gap-1.5 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${runningCron ? "animate-spin" : ""}`} />
              {runningCron ? "Checking 24h Queue..." : "Run 24h Due Check"}
            </Button>
          </CardContent>
        </Card>

        {/* Institutional Filters & Paginated Directory */}
        <Card>
          <CardHeader className="space-y-4 pb-3">
            <CardTitle className="flex items-center justify-between text-base">
              <span>Student Coding Profile Participation ({filteredRows.length} matching)</span>
              <Badge variant="outline" className="text-xs">
                Paginated ({pageSize}/page)
              </Badge>
            </CardTitle>

            <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
              <div className="space-y-1">
                <Label htmlFor="adm-cp-dept" className="text-[11px]">
                  Department
                </Label>
                <select
                  id="adm-cp-dept"
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {departments.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="adm-cp-year" className="text-[11px]">
                  Year
                </Label>
                <select
                  id="adm-cp-year"
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="adm-cp-sec" className="text-[11px]">
                  Section
                </Label>
                <select
                  id="adm-cp-sec"
                  value={sectionFilter}
                  onChange={(e) => setSectionFilter(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {sections.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="adm-cp-batch" className="text-[11px]">
                  Batch No
                </Label>
                <select
                  id="adm-cp-batch"
                  value={batchFilter}
                  onChange={(e) => setBatchFilter(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {batchNumbers.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="adm-cp-platform" className="text-[11px]">
                  Platform
                </Label>
                <select
                  id="adm-cp-platform"
                  value={platformFilter}
                  onChange={(e) => setPlatformFilter(e.target.value as "All" | CodingPlatform)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="All">All Platforms</option>
                  <option value="LeetCode">LeetCode</option>
                  <option value="HackerRank">HackerRank</option>
                  <option value="CodeChef">CodeChef</option>
                  <option value="W3Schools">W3Schools</option>
                  <option value="GitHub">GitHub</option>
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="adm-cp-status" className="text-[11px]">
                  Connection Status
                </Label>
                <select
                  id="adm-cp-status"
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(
                      e.target.value as "All" | "Connected" | CodingSyncStatus
                    )
                  }
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="All">All Statuses</option>
                  <option value="Connected">Connected (Any)</option>
                  <option value="Not Connected">Not Connected</option>
                  <option value="Synced">Synced</option>
                  <option value="Sync Failed">Sync Failed</option>
                  <option value="Data Unavailable">Data Unavailable</option>
                </select>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {pagedRows.length === 0 ? (
              <EmptyState
                icon={AlertTriangle}
                title="No matching student records"
                description="Adjust department, batch no, platform, or status filters above."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Roll No</TableHead>
                    <TableHead>Student</TableHead>
                    <TableHead>Dept / Batch No</TableHead>
                    <TableHead>LeetCode</TableHead>
                    <TableHead>HackerRank</TableHead>
                    <TableHead>CodeChef</TableHead>
                    <TableHead>W3Schools</TableHead>
                    <TableHead>GitHub</TableHead>
                    <TableHead>Last Sync</TableHead>
                    <TableHead className="text-right">Details</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedRows.map((stu) => {
                    const recs = getStudentPlatformRecords(storeState, stu.rollNo);
                    const lc = recs.find((r) => r.platform === "LeetCode")!;
                    const hr = recs.find((r) => r.platform === "HackerRank")!;
                    const cc = recs.find((r) => r.platform === "CodeChef")!;
                    const w3 = recs.find((r) => r.platform === "W3Schools")!;
                    const gh = recs.find((r) => r.platform === "GitHub")!;
                    const latest =
                      [
                        lc.lastSuccessfulSyncAt,
                        hr.lastSuccessfulSyncAt,
                        cc.lastSuccessfulSyncAt,
                        w3.lastSuccessfulSyncAt,
                        gh.lastSuccessfulSyncAt,
                      ]
                        .filter(Boolean)
                        .sort()
                        .pop() ?? null;

                    return (
                      <TableRow key={stu.rollNo}>
                        <TableCell className="font-mono text-xs font-semibold">
                          {stu.rollNo}
                        </TableCell>
                        <TableCell className="text-xs font-medium">{stu.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {stu.department} · {stu.year} Sec {stu.section} ·{" "}
                          <span className="font-mono text-foreground">{stu.batchNo}</span>
                        </TableCell>
                        <TableCell>
                          <SyncStatusBadge status={lc.syncStatus} />
                        </TableCell>
                        <TableCell>
                          <SyncStatusBadge status={hr.syncStatus} />
                        </TableCell>
                        <TableCell>
                          <SyncStatusBadge status={cc.syncStatus} />
                        </TableCell>
                        <TableCell>
                          <SyncStatusBadge status={w3.syncStatus} />
                        </TableCell>
                        <TableCell>
                          <SyncStatusBadge status={gh.syncStatus} />
                        </TableCell>
                        <TableCell className="font-mono text-[11px] text-muted-foreground">
                          {formatSyncTimestamp(latest)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setInspectStudent(stu)}
                            className="h-7 text-xs"
                          >
                            View
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}

            <Pagination
              page={page}
              pageSize={pageSize}
              totalItems={filteredRows.length}
              onPageChange={setPage}
            />
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={Boolean(inspectStudent)}
        onOpenChange={(open) => {
          if (!open) setInspectStudent(null);
        }}
        title={
          inspectStudent
            ? `${inspectStudent.name} (${inspectStudent.rollNo}) — Coding Profiles`
            : "Student Coding Profiles"
        }
      >
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
          {inspectStudent &&
            getStudentPlatformRecords(storeState, inspectStudent.rollNo).map((rec) => (
              <PlatformDetailCard
                key={`${inspectStudent.rollNo}-${rec.platform}`}
                record={rec}
                editable={false}
              />
            ))}
        </div>
      </Dialog>
    </AppShell>
  );
}
