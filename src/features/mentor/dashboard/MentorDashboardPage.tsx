import * as React from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Award, CheckSquare, ChevronLeft, Eye, Mail, Phone, Search, ShieldCheck, Users } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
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
  calculateCaPercent,
  calculateCatTotals,
  extractCatCellValue,
  formatCatOutOf100Total,
  normalizeCatScoreTo100,
} from "@/domain/sgiRules";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  StudentSemesterInspectionModals,
  useStudentSemesterInspection,
} from "@/features/shared/StudentSemesterInspectionModals";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { ReadOnlyPreviewBanner } from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveMentorDashboardBundle } from "@/services/liveRolePortalService";
import {
  getSgiGradeLabel,
  MOCK_ALL_SEMESTERS,
  MOCK_SGI_PILLARS,
} from "@/services/mockStudentDatabase";
import { rolePortalService } from "@/services/rolePortalService";
import type { MarkCellValue, MentorAssignedStudent, SemesterRecord } from "@/types/sgi";

function formatMarkCell(cell: MarkCellValue, normalizeTo100 = false): string {
  if (cell.state === "published") {
    return normalizeTo100
      ? `${normalizeCatScoreTo100(cell.score, cell.maxScore)}/100`
      : String(cell.score);
  }
  if (cell.state === "absent") return "AB";
  if (cell.state === "nil") return "NIL";
  return "—";
}

export function MentorDashboardPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const {
    data: liveData,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session
        ? fetchLiveMentorDashboardBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const { data, loading, error, reload } = usePortalQuery(
    () => (isLiveSupabase ? Promise.resolve(null) : rolePortalService.fetchMentorDashboard()),
    [isLiveSupabase]
  );
  const [query, setQuery] = React.useState("");
  const [inspectedStudent, setInspectedStudent] =
    React.useState<MentorAssignedStudent | null>(null);
  const [inspectedSemester, setInspectedSemester] =
    React.useState<SemesterRecord | null>(null);
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const inspection = useStudentSemesterInspection();

  if (isLiveSupabase) {
    if (liveLoading && !liveData) {
      return (
        <AppShell portal="mentor" title="Mentor Dashboard">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError || !liveData) {
      return (
        <AppShell portal="mentor" title="Mentor Dashboard">
          <ErrorState
            message={liveError ?? "Unable to load live mentor dashboard."}
            onRetry={() => void reloadLive()}
          />
        </AppShell>
      );
    }

    const {
      profile: liveProfile,
      students: liveStudents,
      approvals: liveApprovals,
      pendingLeapCount,
      pendingOdCount,
      pendingRegistrationsCount,
    } = liveData;
    const pendingLiveApprovals = liveApprovals.filter((a) => a.status === "pending");
    const verifiedSgis = liveStudents.map((s) => s.latestSgi).filter((v) => v > 0);
    const avgLiveSgi =
      verifiedSgis.length > 0
        ? (verifiedSgis.reduce((a, b) => a + b, 0) / verifiedSgis.length).toFixed(2)
        : "—";
    const mentorInitials = liveProfile.name
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join("")
      .toUpperCase();

    const filteredLiveStudents = liveStudents.filter((st) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return (
        st.name.toLowerCase().includes(q) ||
        st.rollNo.toLowerCase().includes(q) ||
        st.classSection.toLowerCase().includes(q)
      );
    });

    return (
      <AppShell
        portal="mentor"
        title="Mentor Dashboard"
        subtitle={`${liveProfile.department || "Faculty"} · Batch ${liveProfile.batchNo || "—"}`}
        breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Dashboard" }]}
      >
        <div className="space-y-6">
          <Card className="overflow-hidden border-border/90">
            <div
              className="h-1.5 w-full"
              style={{
                background:
                  "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
              }}
            />
            <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-4">
                <div
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl font-display text-lg font-bold text-white shadow-sm"
                  style={{
                    background:
                      "linear-gradient(135deg, var(--portal-bg-start), var(--primary))",
                  }}
                >
                  {mentorInitials || "MT"}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-bold text-foreground">
                      {liveProfile.name}
                    </h2>
                    <Badge variant="default" className="font-mono">
                      {liveProfile.mentorId}
                    </Badge>
                    <Badge variant="outline">FACULTY MENTOR</Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {liveProfile.department || "—"} &middot; Assigned Batch:{" "}
                    <span className="font-mono text-foreground">{liveProfile.batchNo || "—"}</span>
                  </p>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Mail className="h-3 w-3 text-primary" />
                      {liveProfile.email}
                    </span>
                    {liveProfile.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="h-3 w-3 text-primary" />
                        {liveProfile.phone}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" className="text-xs">
                  <Link to="/mentor/approvals">
                    Workflow Approvals ({pendingLiveApprovals.length})
                  </Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="text-xs">
                  <Link to="/mentor/leap">LEAP Console ({pendingLeapCount})</Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                  <Link to="/mentor/verify">
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    Verify Documents
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Assigned Students"
              value={`${liveStudents.length}`}
              subtext={`Cohort ${liveProfile.batchNo || "—"} · ${pendingRegistrationsCount} signup pending`}
              badgeText="Live Roster"
              badgeTone="positive"
              icon={Users}
              to="/mentor/students"
            />
            <KpiCard
              label="Pending Approvals"
              value={`${pendingLiveApprovals.length}`}
              subtext="CAT / Credits / CA / SGI requests"
              badgeText={pendingLiveApprovals.length > 0 ? "Action Required" : "Caught Up"}
              badgeTone={pendingLiveApprovals.length > 0 ? "warning" : "positive"}
              icon={CheckSquare}
              to="/mentor/approvals"
            />
            <KpiCard
              label="Pending LEAP & OD"
              value={`${pendingLeapCount} / ${pendingOdCount}`}
              subtext="LEAP reviews / Pending OD requests"
              badgeText="Queue Summary"
              badgeTone={pendingLeapCount + pendingOdCount > 0 ? "warning" : "neutral"}
              icon={Award}
              to="/mentor/attendance"
            />
            <KpiCard
              label="Cohort Verified Avg SGI"
              value={avgLiveSgi}
              subtext={
                verifiedSgis.length > 0
                  ? `${verifiedSgis.length} verified student record(s)`
                  : "No verified SGI results yet"
              }
              badgeText="Live Aggregate"
              badgeTone={verifiedSgis.length > 0 ? "positive" : "neutral"}
              icon={ArrowRight}
              to="/mentor/approvals"
            />
          </section>

          <Card>
            <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle className="text-base">
                Assigned Students ({filteredLiveStudents.length}) — Click a student to inspect details &amp; semesters
              </CardTitle>
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search roll no, name, section..."
                  className="h-9 pl-9 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent className="px-0 pb-2">
              {filteredLiveStudents.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={Users}
                    title="No assigned students found"
                    description="Students assigned to your mentor profile in Supabase will appear here."
                  />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead className="text-center">Section</TableHead>
                      <TableHead className="text-center">GPA / CGPA</TableHead>
                      <TableHead className="text-center">Attendance</TableHead>
                      <TableHead className="text-center">Verified SGI</TableHead>
                      <TableHead className="text-center">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredLiveStudents.map((st) => (
                      <TableRow
                        key={st.id}
                        className="cursor-pointer transition-colors hover:bg-muted/40"
                        onClick={() => void inspection.openStudent(st.id)}
                      >
                        <TableCell className="whitespace-nowrap font-mono text-xs font-semibold">
                          {st.rollNo}
                        </TableCell>
                        <TableCell className="min-w-[160px]">
                          <div className="text-xs font-semibold text-foreground">{st.name}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">{st.regNo}</div>
                        </TableCell>
                        <TableCell className="text-center text-xs">{st.classSection}</TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {st.latestGpa > 0 ? st.latestGpa.toFixed(2) : "—"} /{" "}
                          {st.latestCgpa > 0 ? st.latestCgpa.toFixed(2) : "—"}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {st.attendancePct > 0 ? `${st.attendancePct.toFixed(1)}%` : "—"}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs font-bold text-primary">
                          {st.latestSgi > 0 ? st.latestSgi.toFixed(2) : "—"}
                        </TableCell>
                        <TableCell className="text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 text-xs text-primary"
                              onClick={(e) => {
                                e.stopPropagation();
                                void inspection.openStudent(st.id);
                              }}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Semesters
                            </Button>
                            <Button
                              asChild
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Link to="/mentor/approvals">Workflows</Link>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
        <StudentSemesterInspectionModals inspection={inspection} />
      </AppShell>
    );
  }

  if (loading || !data) {
    return (
      <AppShell portal="mentor" title="Mentor Dashboard">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell portal="mentor" title="Mentor Dashboard">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  const { profile, students, approvals, leapApplications } = data;
  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const pendingLeapApps = leapApplications.filter((a) => a.status === "PENDING");
  const activeLeapCount = students.filter((s) => s.leapTier !== null).length;

  const filteredStudents = students.filter((st) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      st.name.toLowerCase().includes(q) ||
      st.rollNo.toLowerCase().includes(q) ||
      st.classSection.toLowerCase().includes(q)
    );
  });

  return (
    <AppShell
      portal="mentor"
      title="Mentor Dashboard"
      subtitle={`${profile.department} · Cohort ${profile.batchNo}`}
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Dashboard" }]}
    >
      <div className="space-y-6">
        <ReadOnlyPreviewBanner
          moduleName="Mentor Cohort Dashboard"
          description="Dashboard cohort KPIs and CAT/SGI inspection below use preview data. Live assigned-student academic workflow approvals & step reopening are active under Workflow Approvals."
        />
        {/* Mentor Profile Strip */}
        <Card className="overflow-hidden border-border/90">
          <div
            className="h-1.5 w-full"
            style={{
              background:
                "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
            }}
          />
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <div
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl font-display text-lg font-bold text-white shadow-sm"
                style={{
                  background:
                    "linear-gradient(135deg, var(--portal-bg-start), var(--primary))",
                }}
              >
                MS
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-foreground">
                    {profile.name}
                  </h2>
                  <Badge variant="default" className="font-mono">
                    {profile.mentorId}
                  </Badge>
                  <Badge variant="outline">FACULTY MENTOR</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {profile.department} &middot; Assigned Batch:{" "}
                  <span className="font-mono text-foreground">{profile.batchNo}</span>
                </p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Mail className="h-3 w-3 text-primary" />
                    {profile.email}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3 w-3 text-primary" />
                    {profile.phone}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" className="text-xs">
                <Link to="/mentor/approvals">
                  Review Approvals ({pendingApprovals.length})
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="text-xs">
                <Link to="/mentor/leap">LEAP Console</Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                <Link to="/mentor/verify">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                  Verify Documents
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Mentor Overview KPIs */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Assigned Students"
            value={`${students.length}`}
            subtext={`Cohort ${profile.batchNo} (Mock)`}
            badgeText="Active Roster"
            badgeTone="positive"
            icon={Users}
            to="/mentor/students"
          />
          <KpiCard
            label="Pending Approvals"
            value={`${pendingApprovals.length}`}
            subtext="CAT / Credits / CA / SGI requests"
            badgeText={pendingApprovals.length > 0 ? "Action Required" : "Caught Up"}
            badgeTone={pendingApprovals.length > 0 ? "warning" : "positive"}
            icon={CheckSquare}
            to="/mentor/approvals"
          />
          <KpiCard
            label="Active LEAP Students"
            value={`${activeLeapCount}`}
            subtext={`${pendingLeapApps.length} pending LEAP application`}
            badgeText="Placement Series"
            badgeTone="neutral"
            icon={Award}
            to="/mentor/leap"
          />
          <KpiCard
            label="Batch Avg SGI"
            value="8.51"
            subtext="Sample cohort aggregate"
            badgeText="Sem 4–5"
            badgeTone="positive"
            icon={ArrowRight}
            to="/mentor/attendance"
          />
        </section>

        {/* Assigned Students Directory (mentor_dashboard.php + mentor_student_semesters.php modal) */}
        <Card>
          <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-base">
              Assigned Students (Click a student to inspect semesters, CATs &amp; SGI)
            </CardTitle>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search roll no, name, section..."
                className="h-9 pl-9 text-xs"
              />
            </div>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Roll No</TableHead>
                  <TableHead>Student</TableHead>
                  <TableHead className="text-center">Section</TableHead>
                  <TableHead className="text-center">GPA</TableHead>
                  <TableHead className="text-center">CGPA</TableHead>
                  <TableHead className="text-center">Attendance</TableHead>
                  <TableHead className="text-center">Latest SGI</TableHead>
                  <TableHead className="text-center">LEAP Tier</TableHead>
                  <TableHead className="text-center">Inspect</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredStudents.map((st) => (
                  <TableRow
                    key={st.id}
                    className="cursor-pointer transition-colors hover:bg-muted/40"
                    onClick={() => {
                      setInspectedSemester(null);
                      setInspectedStudent(st);
                    }}
                  >
                    <TableCell className="whitespace-nowrap font-mono text-xs font-semibold">
                      {st.rollNo}
                    </TableCell>
                    <TableCell className="min-w-[160px]">
                      <div className="text-xs font-semibold text-foreground">{st.name}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{st.regNo}</div>
                    </TableCell>
                    <TableCell className="text-center text-xs">{st.classSection}</TableCell>
                    <TableCell className="text-center font-mono text-xs">{st.latestGpa.toFixed(2)}</TableCell>
                    <TableCell className="text-center font-mono text-xs">{st.latestCgpa.toFixed(2)}</TableCell>
                    <TableCell className="text-center">
                      <Badge variant={st.attendancePct >= 80 ? "success" : "warning"} className="font-mono text-[10px]">
                        {st.attendancePct.toFixed(1)}%
                      </Badge>
                    </TableCell>
                    <TableCell className="text-center font-mono text-xs font-bold text-primary">
                      {st.latestSgi.toFixed(2)}
                    </TableCell>
                    <TableCell className="text-center">
                      {st.leapTier ? (
                        <Badge variant="default" className="font-mono text-[10px]">{st.leapTier}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 text-xs text-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInspectedSemester(null);
                          setInspectedStudent(st);
                        }}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Semesters
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        {/* Student Semesters Inspection Modal (mentor_student_semesters.php parity) */}
        <Dialog
          open={Boolean(inspectedStudent) && !inspectedSemester}
          onOpenChange={(open) => {
            if (!open) {
              setInspectedStudent(null);
            }
          }}
          title={
            inspectedStudent
              ? `${inspectedStudent.name} (${inspectedStudent.rollNo})`
              : "Student Semesters"
          }
          description="Student profile summary & clickable semesters for CAT, Final CA, SGI component & document inspection (Mock preview)."
          maxWidthClass="max-w-3xl"
          footer={
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setInspectedStudent(null);
                setInspectedSemester(null);
              }}
            >
              Close
            </Button>
          }
        >
          {inspectedStudent && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/35 p-3.5 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-muted-foreground">Reg No:</span>
                  <div className="font-mono font-semibold">{inspectedStudent.regNo}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Department / Class:</span>
                  <div className="font-semibold">
                    {inspectedStudent.department.split(" ")[0]} ({inspectedStudent.classSection})
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">Email:</span>
                  <div className="truncate font-mono text-[11px]">{inspectedStudent.email}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Phone / Batch:</span>
                  <div className="font-mono text-[11px]">
                    {inspectedStudent.phone} · {inspectedStudent.batchNo}
                  </div>
                </div>
              </div>

              <div className="text-xs font-semibold text-muted-foreground">
                Click any semester below to open full CAT Marks, CA Sheets &amp; SGI Component breakdown:
              </div>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Semester</TableHead>
                    <TableHead className="text-center">Status</TableHead>
                    <TableHead className="text-center">Credits</TableHead>
                    <TableHead className="text-center">GPA / CGPA</TableHead>
                    <TableHead className="text-center">Att %</TableHead>
                    <TableHead className="text-center">SGI</TableHead>
                    <TableHead className="text-center">Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {MOCK_ALL_SEMESTERS.map((sem) => (
                    <TableRow
                      key={sem.id}
                      className="cursor-pointer hover:bg-muted/40"
                      onClick={() => setInspectedSemester(sem)}
                    >
                      <TableCell className="font-medium text-xs">Sem {sem.semesterNumber}</TableCell>
                      <TableCell className="text-center">
                        <Badge
                          variant={
                            sem.sgiScore !== null
                              ? "success"
                              : sem.status === "Upcoming"
                                ? "outline"
                                : "warning"
                          }
                          className="text-[10px]"
                        >
                          {sem.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs">{sem.earnedCredits}</TableCell>
                      <TableCell className="text-center font-mono text-xs">
                        {sem.gpa?.toFixed(2) ?? "—"} / {sem.cgpa?.toFixed(2) ?? "—"}
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs">
                        {sem.attendancePct !== null ? `${sem.attendancePct.toFixed(1)}%` : "—"}
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs font-bold text-primary">
                        {sem.sgiScore !== null ? sem.sgiScore.toFixed(2) : "—"}
                      </TableCell>
                      <TableCell className="text-center">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInspectedSemester(sem);
                          }}
                        >
                          Inspect
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Dialog>

        {/* Cascading Semester Detail Modal (mentor_dashboard.php showSemesterDetail) */}
        <Dialog
          open={Boolean(inspectedSemester)}
          onOpenChange={(open) => !open && setInspectedSemester(null)}
          maxWidthClass="max-w-3xl"
          title={
            inspectedSemester && inspectedStudent
              ? `${inspectedStudent.name} — Semester ${inspectedSemester.semesterNumber} Detail`
              : "Semester Detail"
          }
          description={inspectedSemester ? `Status: ${inspectedSemester.status} · Academic Year ${inspectedSemester.academicYear}` : ""}
          footer={
            <div className="flex w-full justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1"
                onClick={() => setInspectedSemester(null)}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Back to Semesters
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setInspectedSemester(null);
                  setInspectedStudent(null);
                }}
              >
                Done
              </Button>
            </div>
          }
        >
          {inspectedSemester && (() => {
            const semSubjects = inspectedSemester.subjects;
            const catTotals = calculateCatTotals(
              semSubjects.map((s) => {
                const c1 = extractCatCellValue(s.cat1);
                const c2 = extractCatCellValue(s.cat2);
                const c3 = extractCatCellValue(s.cat3);
                return {
                  credits: s.credits,
                  isInternal: s.isInternal,
                  cat1: c1.mark,
                  cat2: c2.mark,
                  cat3: c3.mark,
                  cat1Max: c1.maxScore,
                  cat2Max: c2.maxScore,
                  cat3Max: c3.maxScore,
                };
              })
            );
            return (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">SGI Score</div>
                    <div className="font-mono text-xl font-bold text-primary">
                      {inspectedSemester.sgiScore?.toFixed(2) ?? "—"}
                    </div>
                    {inspectedSemester.sgiScore !== null && (
                      <div className="text-[10px] text-muted-foreground">
                        {getSgiGradeLabel(inspectedSemester.sgiScore)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">GPA</div>
                    <div className="font-mono text-xl font-bold">
                      {inspectedSemester.gpa?.toFixed(2) ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">CGPA</div>
                    <div className="font-mono text-xl font-bold">
                      {inspectedSemester.cgpa?.toFixed(2) ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">Attendance</div>
                    <div className="font-mono text-xl font-bold">
                      {inspectedSemester.attendancePct !== null
                        ? `${inspectedSemester.attendancePct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* 5 SGI Components */}
                <div>
                  <div className="mb-2 font-semibold text-foreground">SGI Component Scores</div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {MOCK_SGI_PILLARS.map((p) => (
                      <div key={p.pillar} className="rounded-lg border border-border bg-card p-2.5 text-center">
                        <div className="text-[10px] text-muted-foreground">{p.pillar}</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-primary">
                          {inspectedSemester.sgiScore !== null ? p.score.toFixed(2) : "—"}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* CAT & Final CA Subject Marks Table */}
                {semSubjects.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5 text-center text-muted-foreground">
                    No subjects have been registered for Semester {inspectedSemester.semesterNumber} yet.
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto rounded-xl border border-border">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-muted/50 text-muted-foreground">
                          <tr>
                            <th className="px-2.5 py-2">Subject</th>
                            <th className="px-2.5 py-2 text-center">Code</th>
                            <th className="px-2.5 py-2 text-center">Cr</th>
                            <th className="px-2.5 py-2 text-center">Type</th>
                            <th className="px-2.5 py-2 text-center">CAT 1 (100)</th>
                            <th className="px-2.5 py-2 text-center">CAT 2 (100)</th>
                            <th className="px-2.5 py-2 text-center">CAT 3 (100)</th>
                            <th className="px-2.5 py-2 text-center">Final CA</th>
                          </tr>
                        </thead>
                        <tbody>
                          {semSubjects.map((sub) => {
                            const finalCaPct =
                              sub.finalCa.state === "published" && sub.finalCa.maxScore > 0
                                ? calculateCaPercent(sub.finalCa.score, sub.finalCa.maxScore)
                                : null;
                            const finalCaLabel =
                              sub.finalCa.state === "published"
                                ? `${sub.finalCa.score}/${sub.finalCa.maxScore}`
                                : formatMarkCell(sub.finalCa);
                            return (
                              <tr key={sub.id} className="border-t border-border">
                                <td className="px-2.5 py-1.5 font-medium">{sub.name}</td>
                                <td className="px-2.5 py-1.5 text-center font-mono">{sub.code}</td>
                                <td className="px-2.5 py-1.5 text-center font-mono">{sub.credits}</td>
                                <td className="px-2.5 py-1.5 text-center">
                                  {sub.isInternal ? "Internal" : "Non-internal"}
                                </td>
                                <td className="px-2.5 py-1.5 text-center font-mono">
                                  {sub.isInternal ? formatMarkCell(sub.cat1, true) : "—"}
                                </td>
                                <td className="px-2.5 py-1.5 text-center font-mono">
                                  {sub.isInternal ? formatMarkCell(sub.cat2, true) : "—"}
                                </td>
                                <td className="px-2.5 py-1.5 text-center font-mono">
                                  {sub.isInternal ? formatMarkCell(sub.cat3, true) : "—"}
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 text-center font-mono font-bold ${
                                    finalCaPct !== null && finalCaPct < 50
                                      ? "text-destructive"
                                      : finalCaPct !== null
                                        ? "text-emerald-600 dark:text-emerald-400"
                                        : "text-muted-foreground"
                                  }`}
                                >
                                  {finalCaLabel}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* CAT Totals Summary Row */}
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      {[
                        { lbl: "CAT 1 Total", t: catTotals.cat1Total, m: catTotals.cat1Max },
                        { lbl: "CAT 2 Total", t: catTotals.cat2Total, m: catTotals.cat2Max },
                        { lbl: "CAT 3 Total", t: catTotals.cat3Total, m: catTotals.cat3Max },
                      ].map((c) => (
                        <div
                          key={c.lbl}
                          className="flex items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2"
                        >
                          <span className="font-medium text-muted-foreground">{c.lbl}</span>
                          <span className="font-mono font-bold text-foreground">
                            {formatCatOutOf100Total(c.t, c.m)} / 100 ({formatCatOutOf100Total(c.t, c.m).toFixed(2)}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="font-semibold text-foreground">Mentor Remarks</div>
                  <p className="mt-1 text-muted-foreground">{inspectedSemester.mentorRemarks}</p>
                </div>

                {/* Documents Preview (Inline + Download only) */}
                {inspectedSemester.status !== "Upcoming" && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <span className="font-semibold text-foreground">Uploaded Documents:</span>
                    <DocumentInlineDownloadTrigger
                      doc={{
                        name: `Result_Sheet_Sem${inspectedSemester.semesterNumber}.pdf`,
                        kind: "document",
                        subtitle: `${inspectedStudent?.name ?? ""} · Semester ${inspectedSemester.semesterNumber} Result Sheet`,
                      }}
                      onPreview={setPreviewDoc}
                    />
                    <DocumentInlineDownloadTrigger
                      doc={{
                        name: `CA_Marks_Statement_Sem${inspectedSemester.semesterNumber}.pdf`,
                        kind: "document",
                        subtitle: `${inspectedStudent?.name ?? ""} · Semester ${inspectedSemester.semesterNumber} CA Statement`,
                      }}
                      onPreview={setPreviewDoc}
                    />
                  </div>
                )}
              </div>
            );
          })()}
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
