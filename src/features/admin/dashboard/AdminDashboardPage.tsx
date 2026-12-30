import * as React from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  BellRing,
  Building2,
  CalendarCheck2,
  CheckCircle2,
  ClipboardList,
  Database,
  Filter,
  GraduationCap,
  Layers,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateTimeCompact12h } from "@/lib/dateTimeFormat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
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
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { ReadOnlyPreviewBanner } from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveAdminInstitutionalBundle } from "@/services/liveRolePortalService";
import { resolveAcademicResultState } from "@/services/semesterWorkflowService";
import { getSgiGradeLabel } from "@/domain/sgiRules";
import {
  checkSupabaseConnectivity,
  getSupabaseClient,
  isSupabaseConfigured,
  type SupabaseConnectivityReport,
} from "@/lib/supabase";
import {
  DEFAULT_ADMIN_DASHBOARD_FILTER,
  computeAdminOverviewAnalytics,
  type AdminDashboardFilter,
} from "@/services/adminAnalyticsService";
import {
  loadAdminGovernanceState,
  subscribeAdminGovernance,
} from "@/services/adminGovernanceStore";
import { subscribeAnnouncements } from "@/services/announcementStore";
import { subscribeAttendanceStore } from "@/services/attendanceStore";
import { subscribeLeapStore } from "@/services/leapGovernanceStore";
import { subscribeSapStore } from "@/services/sapStore";

export function AdminDashboardPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const {
    data: liveBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () => (isLiveSupabase ? fetchLiveAdminInstitutionalBundle() : Promise.resolve(null)),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [filter, setFilter] = React.useState<AdminDashboardFilter>(
    DEFAULT_ADMIN_DASHBOARD_FILTER
  );
  const [govState, setGovState] = React.useState<ReturnType<typeof loadAdminGovernanceState> | null>(
    () => (isLiveSupabase ? null : loadAdminGovernanceState())
  );
  const [tick, setTick] = React.useState(0);
  const [dbReport, setDbReport] = React.useState<SupabaseConnectivityReport | null>(null);
  const [liveSummary, setLiveSummary] = React.useState<{
    totalStudents: number;
    verifiedStudentsCount: number;
    avgSgi: number | null;
  } | null>(null);
  const [liveSummaryError, setLiveSummaryError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const refresh = () => {
      if (isLiveSupabase) return;
      setGovState(loadAdminGovernanceState());
      setTick((t) => t + 1);
    };
    const unsubs = isLiveSupabase
      ? []
      : [
          subscribeAdminGovernance(refresh),
          subscribeAttendanceStore(refresh),
          subscribeSapStore(refresh),
          subscribeLeapStore(refresh),
          subscribeAnnouncements(refresh),
        ];
    void checkSupabaseConnectivity().then(setDbReport);
    if (session?.authMode === "supabase" && isSupabaseConfigured()) {
      const client = getSupabaseClient();
      if (client) {
        void (async () => {
          const { data, error } = await client.rpc("get_admin_dashboard_summary");
          if (error) {
            setLiveSummaryError(error.message);
            return;
          }
          if (data && typeof data === "object") {
            const raw = data as {
              totalStudents?: unknown;
              verifiedStudentsCount?: unknown;
              avgSgi?: unknown;
            };
            const parsedAvg =
              raw.avgSgi !== null &&
              raw.avgSgi !== undefined &&
              Number.isFinite(Number(raw.avgSgi))
                ? Number(raw.avgSgi)
                : null;
            setLiveSummary({
              totalStudents: Number(raw.totalStudents ?? 0),
              verifiedStudentsCount: Number(
                raw.verifiedStudentsCount ?? (parsedAvg !== null ? 1 : 0)
              ),
              avgSgi: parsedAvg,
            });
          }
        })();
      }
    }
    return () => unsubs.forEach((u) => u());
  }, [isLiveSupabase, session?.authMode, session?.userId]);

  const analytics = React.useMemo(
    () => (isLiveSupabase ? null : computeAdminOverviewAnalytics(filter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isLiveSupabase, filter, tick]
  );

  const filterOptions = React.useMemo(() => {
    if (isLiveSupabase) {
      return {
        academicYears: ["All"],
        departments: ["All"],
        years: ["All", "I Year", "II Year", "III Year", "IV Year"],
        sections: ["All"],
        semesters: ["All", "1", "2", "3", "4", "5", "6", "7", "8"],
        batches: ["All"],
      };
    }
    const students = (govState?.users ?? []).filter((u) => u.role === "student");
    return {
      academicYears: ["All", ...(govState?.academicYears ?? []).map((y) => y.label)],
      departments: ["All", ...Array.from(new Set(students.map((s) => s.department)))],
      years: ["All", "I Year", "II Year", "III Year", "IV Year"],
      sections: ["All", ...Array.from(new Set(students.map((s) => s.section)))],
      semesters: ["All", "1", "2", "3", "4", "5", "6", "7", "8"],
      batches: ["All", ...Array.from(new Set((govState?.batches ?? []).map((b) => b.batchNo)))],
    };
  }, [govState, isLiveSupabase]);

  const activeFilterCount = Object.values(filter).filter((v) => v !== "All").length;

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell portal="admin" title="Admin Control Overview">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="admin" title="Admin Control Overview">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const profiles = liveBundle?.profiles ?? [];
    const students = profiles.filter((p) => p.role === "student");
    const mentors = profiles.filter((p) => p.role === "mentor");
    const filteredStudents = students.filter((s) => {
      if (filter.department !== "All" && s.department !== filter.department) return false;
      if (filter.batchNo !== "All" && s.batch_no !== filter.batchNo) return false;
      if (filter.yearLabel !== "All" && s.year_label !== filter.yearLabel) return false;
      if (filter.section !== "All" && s.section !== filter.section) return false;
      if (filter.semesterNo !== "All" && String(s.current_semester) !== filter.semesterNo) return false;
      return true;
    });
    const studentIdSet = new Set(filteredStudents.map((s) => String(s.id)));

    const academics = (liveBundle?.academics ?? []).filter((a) => studentIdSet.has(String(a.student_id)));
    const verifiedAcademics = academics.filter((a) => {
      const res = resolveAcademicResultState({
        finalSgi: a.final_sgi !== null && a.final_sgi !== undefined ? Number(a.final_sgi) : null,
        sgiGrade: a.sgi_grade ? String(a.sgi_grade) : null,
        approvalStatus: a.approval_status ? String(a.approval_status) : null,
        projectsApprovalStatus: a.projects_approval_status ? String(a.projects_approval_status) : null,
        isCurrent: a.is_current !== false,
        invalidatedAt: a.invalidated_at ? String(a.invalidated_at) : null,
      });
      return res.isCurrentVerified && res.verifiedSgi !== null;
    });

    const verifiedSgis = verifiedAcademics.map((a) => Number(a.final_sgi));
    const avgLiveSgi =
      verifiedSgis.length > 0
        ? verifiedSgis.reduce((x, y) => x + y, 0) / verifiedSgis.length
        : null;

    const deptSet = Array.from(new Set(students.map((s) => String(s.department ?? "")).filter(Boolean)));
    const batchSet = Array.from(new Set(students.map((s) => String(s.batch_no ?? "")).filter(Boolean)));
    const aySet = Array.from(new Set((liveBundle?.academicYears ?? []).map((y) => String(y.label))));

    const gradeCounts: Record<string, number> = { O: 0, A: 0, B: 0, C: 0, D: 0 };
    for (const s of verifiedSgis) {
      const lbl = getSgiGradeLabel(s).charAt(0);
      if (lbl in gradeCounts) gradeCounts[lbl] += 1;
    }
    const gradeData = Object.entries(gradeCounts).map(([grade, count]) => ({ grade, count }));

    const semMap = new Map<number, { sgis: number[]; gpas: number[] }>();
    for (const a of verifiedAcademics) {
      const sem = Number(a.semester_no ?? 1);
      if (!semMap.has(sem)) semMap.set(sem, { sgis: [], gpas: [] });
      const b = semMap.get(sem)!;
      b.sgis.push(Number(a.final_sgi));
      if (a.gpa !== null && a.gpa !== undefined && Number.isFinite(Number(a.gpa))) {
        b.gpas.push(Number(a.gpa));
      }
    }
    const semTrendData = Array.from(semMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([sem, vals]) => ({
        semester: `Sem ${sem}`,
        avgSgi: Number((vals.sgis.reduce((x, y) => x + y, 0) / vals.sgis.length).toFixed(2)),
        avgGpa:
          vals.gpas.length > 0
            ? Number((vals.gpas.reduce((x, y) => x + y, 0) / vals.gpas.length).toFixed(2))
            : null,
      }));

    const deptDistData = deptSet.map((dept) => {
      const dStudents = filteredStudents.filter((s) => s.department === dept);
      const dIds = new Set(dStudents.map((s) => String(s.id)));
      const dAcad = verifiedAcademics.filter((a) => dIds.has(String(a.student_id)));
      const dAvg =
        dAcad.length > 0
          ? Number(
              ((dAcad.reduce((acc, a) => acc + Number(a.final_sgi), 0) / dAcad.length) * 10).toFixed(1)
            )
          : null;
      return {
        dept,
        students: dStudents.length,
        avgSgiScaled: dAvg,
      };
    });

    const pendingOdCount = (liveBundle?.odRequests ?? []).filter((o) => o.status === "PENDING").length;
    const pendingSapCount = (liveBundle?.sapSubmissions ?? []).filter((s) => s.status === "PENDING").length;
    const pendingLeapCount = (liveBundle?.leapApplications ?? []).filter((l) => l.enrollment_decision === "PENDING").length;
    const activeNoticesCount = (liveBundle?.announcements ?? []).filter((a) => a.status === "PUBLISHED").length;
    const auditLogs = liveBundle?.auditLogs ?? [];

    return (
      <AppShell
        portal="admin"
        title="Admin Control Overview"
        subtitle="Live Institutional Governance & Supabase Analytics"
        breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Overview" }]}
      >
        <div className="space-y-6">
          <Card className="border-emerald-500/30 bg-emerald-500/5">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Live Supabase Database Summary (`get_admin_dashboard_summary`)
                </div>
                <p className="text-xs text-muted-foreground">
                  Verified non-invalidated institutional records from PostgreSQL.
                </p>
              </div>
              <div className="flex items-center gap-6 font-mono text-sm font-bold">
                <div>
                  <span className="mr-1.5 text-xs font-normal text-muted-foreground">Students:</span>
                  {liveSummary?.totalStudents ?? students.length}
                </div>
                <div>
                  <span className="mr-1.5 text-xs font-normal text-muted-foreground">Verified Avg SGI:</span>
                  {liveSummary?.avgSgi !== null && liveSummary?.avgSgi !== undefined
                    ? `${liveSummary.avgSgi.toFixed(2)} (${liveSummary.verifiedStudentsCount} verified)`
                    : avgLiveSgi !== null
                      ? `${avgLiveSgi.toFixed(2)} (${verifiedSgis.length} verified)`
                      : "No verified academic records"}
                </div>
                <Link to="/admin/verify">
                  <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    Verify Reports
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Filter className="h-4 w-4 text-primary" />
                Cohort Filter ({filteredStudents.length} of {students.length} students)
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-3 text-xs">
              <select
                value={filter.academicYear}
                onChange={(e) => setFilter((f) => ({ ...f, academicYear: e.target.value }))}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">AY: All</option>
                {aySet.map((ay) => (
                  <option key={ay} value={ay}>{ay}</option>
                ))}
              </select>
              <select
                value={filter.department}
                onChange={(e) => setFilter((f) => ({ ...f, department: e.target.value }))}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">Dept: All</option>
                {deptSet.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <select
                value={filter.batchNo}
                onChange={(e) => setFilter((f) => ({ ...f, batchNo: e.target.value }))}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">Batch: All</option>
                {batchSet.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
              {activeFilterCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setFilter(DEFAULT_ADMIN_DASHBOARD_FILTER)}
                  className="h-8 gap-1 text-xs"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </Button>
              )}
            </CardContent>
          </Card>

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="Institutional Students" value={`${filteredStudents.length}`} subtext={`${mentors.length} Mentors active`} icon={GraduationCap} to="/admin/users" />
            <KpiCard label="Verified Avg SGI" value={avgLiveSgi !== null ? avgLiveSgi.toFixed(2) : "—"} subtext={`${verifiedAcademics.length} verified records`} icon={TrendingUp} to="/admin/reports" />
            <KpiCard label="Pending Academic Requests" value={`${(liveBundle?.approvals ?? []).length}`} subtext="Recent approval requests" icon={ClipboardList} to="/admin/users" />
            <KpiCard label="Pending OD / SAP / LEAP" value={`${pendingOdCount} / ${pendingSapCount} / ${pendingLeapCount}`} subtext={`${activeNoticesCount} published notices`} icon={Activity} to="/admin/audit-logs" />
          </section>

          <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Verified Semester Growth Trends</CardTitle>
              </CardHeader>
              <CardContent className="h-72">
                {semTrendData.length === 0 ? (
                  <EmptyState icon={TrendingUp} title="No verified semester trends" description="Verified current academic records will appear here once approved." />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={semTrendData}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                      <XAxis dataKey="semester" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 10]} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="avgSgi" name="Avg SGI" stroke="#e94560" strokeWidth={2.5} />
                      <Line type="monotone" dataKey="avgGpa" name="Avg GPA" stroke="#10b981" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Verified SGI Grade Distribution</CardTitle>
              </CardHeader>
              <CardContent className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={gradeData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                    <XAxis dataKey="grade" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Students" fill="#3b82f6" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </section>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <CheckCircle2 className="h-4 w-4 text-primary" />
                Department Summary ({deptDistData.length})
              </CardTitle>
              <Link to="/admin/audit-logs" className="text-xs font-medium text-primary hover:underline">
                View All Audit Logs ({auditLogs.length})
              </Link>
            </CardHeader>
            <CardContent className="px-0 pb-2">
              {deptDistData.length === 0 ? (
                <div className="p-4">
                  <EmptyState icon={Building2} title="No departments found" description="Department counts appear once student profiles are registered." />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Department</TableHead>
                      <TableHead className="text-center">Students</TableHead>
                      <TableHead className="text-center">Verified Avg SGI (×10)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {deptDistData.map((d) => (
                      <TableRow key={d.dept}>
                        <TableCell className="text-xs font-medium">{d.dept}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{d.students}</TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {d.avgSgiScaled !== null ? `${d.avgSgiScaled}%` : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (!analytics) return null;

  return (
    <AppShell
      portal="admin"
      title="Admin Control Overview"
      subtitle="Institutional Governance Summary & Analytics Preview Console"
      breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Overview" }]}
    >
      <div className="space-y-6">
        <ReadOnlyPreviewBanner
          moduleName="Institutional Analytics Charts & Breakdowns"
          description="Detailed cross-department attendance, SAP, LEAP, and cohort charts below use preview sample stores until multi-module institutional analytics queries are wired. Live database summary counts from Supabase are shown separately below."
        />

        {liveSummary && (
          <Card className="border-emerald-500/30 bg-emerald-500/5">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Live Supabase Database Summary (`get_admin_dashboard_summary`)
                </div>
                <p className="text-xs text-muted-foreground">
                  Verified non-invalidated institutional records from PostgreSQL.
                </p>
              </div>
              <div className="flex items-center gap-6 font-mono text-sm font-bold">
                <div>
                  <span className="mr-1.5 text-xs font-normal text-muted-foreground">Students:</span>
                  {liveSummary.totalStudents}
                </div>
                <div>
                  <span className="mr-1.5 text-xs font-normal text-muted-foreground">Verified Avg SGI:</span>
                  {liveSummary.avgSgi !== null && liveSummary.verifiedStudentsCount > 0
                    ? `${liveSummary.avgSgi.toFixed(2)} (${liveSummary.verifiedStudentsCount} verified)`
                    : "No verified academic records"}
                </div>
              </div>
            </CardContent>
          </Card>
        )}
        {liveSummaryError && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            Live database summary unavailable: {liveSummaryError}
          </div>
        )}

        {/* Institutional Header & Supabase Connection Banner */}
        <Card className="overflow-hidden border-border/90">
          <div
            className="h-1.5 w-full"
            style={{
              background:
                "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--corporate-gold))",
            }}
          />
          <CardContent className="flex flex-col gap-3 p-5 md:flex-row md:items-center md:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-foreground">
                  {govState?.settings.institutionName ?? "SGI Institutional Portal"}
                </h2>
                <Badge variant="warning" className="font-mono text-[10px]">
                  PREVIEW RULE v{analytics.growth.activeRuleVersion.versionNumber}
                </Badge>
                {!dbReport ? (
                  <Skeleton className="h-5 w-40 rounded-full" />
                ) : dbReport.schemaReady ? (
                  <Badge variant="outline" className="gap-1 border-emerald-400 text-emerald-700 dark:text-emerald-300">
                    <Database className="h-3 w-3" />
                    DB Reachable · Charts in Preview
                  </Badge>
                ) : (
                  <Badge variant="outline" className="gap-1 border-amber-400 text-amber-700 dark:text-amber-300">
                    <Database className="h-3 w-3" />
                    Supabase Schema Pending
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {dbReport?.message ?? "Checking Supabase connectivity..."} · Centralized governance across{" "}
                {analytics.institution.totalDepartments} dept(s), {analytics.institution.totalBatches} batch(es).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link to="/admin/audit-logs">
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                  <ClipboardList className="h-3.5 w-3.5" />
                  Audit Logs
                </Button>
              </Link>
              <Link to="/admin/reports">
                <Button size="sm" variant="default" className="h-8 gap-1.5 text-xs">
                  <Activity className="h-3.5 w-3.5" />
                  Institutional Reports
                </Button>
              </Link>
              <Link to="/admin/verify">
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                  Verify Reports
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>

        {/* F. Dashboard Filters */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Filter className="h-4 w-4 text-primary" />
              Institution Scope Filters
              {activeFilterCount > 0 && (
                <Badge variant="secondary" className="text-[10px]">
                  {activeFilterCount} active
                </Badge>
              )}
            </CardTitle>
            {activeFilterCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setFilter(DEFAULT_ADMIN_DASHBOARD_FILTER)}
                className="h-7 gap-1 text-xs"
              >
                <RotateCcw className="h-3 w-3" />
                Reset Filters
              </Button>
            )}
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="space-y-1">
              <Label htmlFor="dash-ay" className="text-[11px]">
                Academic Year
              </Label>
              <select
                id="dash-ay"
                value={filter.academicYear}
                onChange={(e) => setFilter((f) => ({ ...f, academicYear: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.academicYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dash-dept" className="text-[11px]">
                Department
              </Label>
              <select
                id="dash-dept"
                value={filter.department}
                onChange={(e) => setFilter((f) => ({ ...f, department: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dash-year" className="text-[11px]">
                Year
              </Label>
              <select
                id="dash-year"
                value={filter.yearLabel}
                onChange={(e) => setFilter((f) => ({ ...f, yearLabel: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dash-sec" className="text-[11px]">
                Section
              </Label>
              <select
                id="dash-sec"
                value={filter.section}
                onChange={(e) => setFilter((f) => ({ ...f, section: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.sections.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dash-sem" className="text-[11px]">
                Semester
              </Label>
              <select
                id="dash-sem"
                value={filter.semesterNo}
                onChange={(e) => setFilter((f) => ({ ...f, semesterNo: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.semesters.map((sem) => (
                  <option key={sem} value={sem}>
                    {sem === "All" ? "All" : `Semester ${sem}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dash-batch" className="text-[11px]">
                Batch No
              </Label>
              <select
                id="dash-batch"
                value={filter.batchNo}
                onChange={(e) => setFilter((f) => ({ ...f, batchNo: e.target.value }))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {filterOptions.batches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          </CardContent>
        </Card>

        {/* A. Institution Overview KPIs */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Institution Overview
          </h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Total & Active Students"
              value={`${analytics.institution.activeStudents} / ${analytics.institution.totalStudents}`}
              subtext={`${analytics.institution.inactiveOrSuspendedStudents} inactive or suspended`}
              badgeText={`${analytics.institution.completedProfiles} profiles ready`}
              badgeTone={analytics.institution.inactiveOrSuspendedStudents === 0 ? "positive" : "neutral"}
              icon={Users}
              to="/admin/users"
            />
            <KpiCard
              label="Mentors & Departments"
              value={`${analytics.institution.totalMentors} Mentors`}
              subtext={`${analytics.institution.totalDepartments} department(s) active`}
              badgeText={`${analytics.institution.totalBatches} Batch(es)`}
              badgeTone="neutral"
              icon={Building2}
              to="/admin/users"
            />
            <KpiCard
              label="Academic Avg SGI"
              value={
                analytics.academic.verifiedSgiCount > 0 && analytics.academic.avgSgi !== null
                  ? analytics.academic.avgSgi.toFixed(2)
                  : "—"
              }
              subtext={
                analytics.academic.excludedSgiCount > 0
                  ? `Verified cohorts (${analytics.academic.excludedSgiCount} pending/invalidated excluded)`
                  : `Avg GPA ${analytics.academic.avgGpa !== null ? analytics.academic.avgGpa.toFixed(2) : "—"} · CGPA ${analytics.academic.avgCgpa !== null ? analytics.academic.avgCgpa.toFixed(2) : "—"}`
              }
              badgeText={`${analytics.academic.improvingStudents} improving · ${analytics.academic.decliningStudents} declining`}
              badgeTone="positive"
              icon={GraduationCap}
              to="/admin/academics"
            />
            <KpiCard
              label="Institution Attendance"
              value={
                analytics.attendance.overallAttendancePct !== null
                  ? `${analytics.attendance.overallAttendancePct.toFixed(1)}%`
                  : "—"
              }
              subtext={`${analytics.attendance.belowThresholdCount} below ${analytics.attendance.warningThresholdPct}% · ${analytics.attendance.excellentAttendanceCount} >= ${analytics.attendance.excellentThresholdPct}%`}
              badgeText={`${analytics.attendance.markingCompletionPct.toFixed(0)}% sessions marked`}
              badgeTone={analytics.attendance.belowThresholdCount === 0 ? "positive" : "neutral"}
              icon={CalendarCheck2}
              to="/admin/attendance"
            />
          </div>
        </section>

        {/* B & C Detailed Academic + Attendance Breakdown Cards */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-primary" />
                  Academic &amp; SGI Pillar Snapshot
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  Avg CAT:{" "}
                  {analytics.academic.avgCatPct !== null
                    ? `${analytics.academic.avgCatPct.toFixed(2)}%`
                    : "—"}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {analytics.filteredStudents.length === 0 ? (
                <EmptyState
                  icon={GraduationCap}
                  title="No students match selected filters"
                  description="Reset filters above to view institution-wide academic and SGI averages."
                />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                    <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                      <div className="text-[11px] text-muted-foreground">Avg Verified SGI</div>
                      <div className="font-mono text-base font-bold">
                        {analytics.academic.verifiedSgiCount > 0 && analytics.academic.avgSgi !== null
                          ? analytics.academic.avgSgi.toFixed(2)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                      <div className="text-[11px] text-muted-foreground">Avg GPA</div>
                      <div className="font-mono text-base font-bold">
                        {analytics.academic.avgGpa !== null
                          ? analytics.academic.avgGpa.toFixed(2)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                      <div className="text-[11px] text-muted-foreground">Improving</div>
                      <div className="inline-flex items-center gap-1 font-mono text-base font-bold text-emerald-600 dark:text-emerald-400">
                        <TrendingUp className="h-3.5 w-3.5" />
                        {analytics.academic.improvingStudents}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                      <div className="text-[11px] text-muted-foreground">Declining</div>
                      <div className="inline-flex items-center gap-1 font-mono text-base font-bold text-rose-600 dark:text-rose-400">
                        <TrendingDown className="h-3.5 w-3.5" />
                        {analytics.academic.decliningStudents}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      SGI Pillar Contributions (Active Rule v{analytics.growth.activeRuleVersion.versionNumber})
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {analytics.growth.pillarContributions.map((p) => (
                        <div
                          key={p.pillar}
                          className="rounded-lg border border-border/70 bg-card p-2 text-center text-xs"
                        >
                          <div className="font-medium text-muted-foreground">{p.pillar}</div>
                          <div className="mt-0.5 font-mono font-bold text-foreground">
                            {p.score.toFixed(1)}/10
                          </div>
                          <div className="text-[10px] text-primary">{p.weightPct}% wt</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-primary" />
                  Administrative Queues &amp; Attendance Health
                </span>
                <Badge variant="outline" className="text-xs">
                  {analytics.institution.totalSemesters} Semesters
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
              <Link
                to="/admin/attendance"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="text-muted-foreground">Pending OD Requests</div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.administrative.pendingOdApplications}
                </div>
              </Link>
              <Link
                to="/admin/attendance"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="text-muted-foreground">Attendance Corrections</div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.attendance.pendingCorrectionsCount}
                </div>
              </Link>
              <Link
                to="/admin/sap"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="text-muted-foreground">Pending SAP Reviews</div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.administrative.pendingSapApprovals}
                </div>
              </Link>
              <Link
                to="/admin/leap"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="text-muted-foreground">Pending LEAP Apps</div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.administrative.pendingLeapApplications}
                </div>
              </Link>
              <Link
                to="/admin/leap"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="text-muted-foreground">Open/Upcoming LEAP</div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.administrative.upcomingLeapDeadlines}
                </div>
              </Link>
              <Link
                to="/admin/announcements"
                className="rounded-lg border border-border/70 bg-muted/25 p-3 hover:border-primary/40"
              >
                <div className="flex items-center gap-1 text-muted-foreground">
                  <BellRing className="h-3 w-3" />
                  Active Notices
                </div>
                <div className="mt-1 font-mono text-lg font-bold">
                  {analytics.administrative.activeAnnouncements}
                </div>
              </Link>
            </CardContent>
          </Card>
        </section>

        {/* G. Recharts Analytics */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                Department SGI &amp; Attendance Comparison
              </CardTitle>
            </CardHeader>
            <CardContent className="h-72">
              {analytics.academic.deptSgiData.length === 0 ? (
                <EmptyState
                  icon={Layers}
                  title="No department metrics"
                  description="No students match the current filter."
                />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={analytics.academic.deptSgiData.map((d) => ({
                      dept: d.department,
                      avgSgiScaled:
                        d.avgSgi !== null ? Number((d.avgSgi * 10).toFixed(1)) : null,
                      attendancePct:
                        analytics.attendance.deptAttendanceData.find(
                          (a) => a.department === d.department
                        )?.attendancePct ?? null,
                    }))}
                  >
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                    <XAxis dataKey="dept" tick={{ fontSize: 12 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="avgSgiScaled" name="SGI (×10)" fill="#e94560" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="attendancePct" name="Attendance %" fill="#197b5e" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">SGI Grade Distribution</CardTitle>
            </CardHeader>
            <CardContent className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.growth.gradeDistribution}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                  <XAxis dataKey="grade" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Students" fill="#3b82f6" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                Semester-Wise Academic Growth &amp; CAT Performance Trends
              </CardTitle>
            </CardHeader>
            <CardContent className="h-72">
              {analytics.charts.semesterGrowthData.length === 0 ? (
                <EmptyState
                  icon={TrendingUp}
                  title="No semester trends available"
                  description="Adjust filters to inspect semester progression."
                />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={analytics.charts.semesterGrowthData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                    <XAxis dataKey="semester" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 10]} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="avgSgi" name="Avg SGI" stroke="#e94560" strokeWidth={2.5} />
                    <Line type="monotone" dataKey="avgGpa" name="Avg GPA" stroke="#10b981" strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                Student Distribution by Department &amp; Year (CAT Trend Avg:{" "}
                {analytics.academic.avgCatPct !== null
                  ? `${analytics.academic.avgCatPct.toFixed(2)}%`
                  : "—"}
                )
              </CardTitle>
            </CardHeader>
            <CardContent className="h-72">
              {analytics.charts.studentDistributionData.length === 0 ? (
                <EmptyState
                  icon={Users}
                  title="No student distribution records"
                  description="No cohorts match current filter selection."
                />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analytics.charts.studentDistributionData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                    <XAxis dataKey="group" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="students" name="Students" fill="#8b5cf6" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </section>

        {/* Recent Administrative Activity History */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-primary" />
              Recent Administrative Activity History
            </CardTitle>
            <Link to="/admin/audit-logs" className="text-xs font-medium text-primary hover:underline">
              View All Audit Logs
            </Link>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>Entity</TableHead>
                  <TableHead>Admin / Actor</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead>Timestamp</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.administrative.recentAuditLogs.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell className="font-mono text-xs font-semibold">
                      {log.action}
                    </TableCell>
                    <TableCell className="text-xs">
                      <Badge variant="outline" className="text-[10px]">
                        {log.entityType}
                      </Badge>{" "}
                      <span className="font-mono">{log.entityId}</span>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{log.actorIdentifier}</TableCell>
                    <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                      {log.updatedValue || log.reason || "—"}
                    </TableCell>
                    <TableCell className="font-mono text-[11px] text-muted-foreground">
                      {formatDateTimeCompact12h(log.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
