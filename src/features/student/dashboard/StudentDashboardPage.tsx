import * as React from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Award,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  ChevronRight,
  Code2,
  GraduationCap,
  Layers,
  Mail,
  Phone,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useMockAuth } from "@/context/MockAuthContext";
import { CatPerformanceSummary } from "@/features/student/dashboard/components/CatPerformanceSummary";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { PerformanceTrendChart } from "@/features/student/dashboard/components/PerformanceTrendChart";
import { QuickActionsCard } from "@/features/student/dashboard/components/QuickActionsCard";
import { SgiPillarChart } from "@/features/student/dashboard/components/SgiPillarChart";
import { SubjectsTableCard } from "@/features/student/dashboard/components/SubjectsTableCard";
import { UpcomingEventsCard } from "@/features/student/dashboard/components/UpcomingEventsCard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  MentorAvatarBadge,
  ProfilePortraitFrame,
  StudentSignatureFrame,
} from "@/features/shared/ProfileMediaElements";
import { computeStudentSapSemesterSummary } from "@/domain/sapRules";
import {
  getStudentPlatformRecords,
  loadCodingProfilesState,
  subscribeCodingProfiles,
} from "@/services/codingProfileStore";
import { CODING_PLATFORMS } from "@/domain/codingProfileRules";
import { getSgiGradeLabel } from "@/domain/sgiRules";
import { fetchLiveStudentDashboardExtras } from "@/services/liveStudentPortalService";
import { fetchLiveStudentAndMentorIdentity } from "@/services/profileMediaService";
import { loadSapState, subscribeSapStore } from "@/services/sapStore";
import { supabaseSemesterWorkflowApi } from "@/services/semesterWorkflowService";
import { studentPortalService } from "@/services/studentPortalService";

export function StudentDashboardPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const [mentorModalOpen, setMentorModalOpen] = React.useState(false);
  const [codingState, setCodingState] = React.useState<ReturnType<typeof loadCodingProfilesState> | null>(
    () => (isLiveSupabase ? null : loadCodingProfilesState())
  );
  const [sapState, setSapState] = React.useState<ReturnType<typeof loadSapState> | null>(
    () => (isLiveSupabase ? null : loadSapState())
  );
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setCodingState(loadCodingProfilesState());
    return subscribeCodingProfiles(() => setCodingState(loadCodingProfilesState()));
  }, [isLiveSupabase]);
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setSapState(loadSapState());
    return subscribeSapStore(() => setSapState(loadSapState()));
  }, [isLiveSupabase]);
  const { data, loading, error, reload } = usePortalQuery(
    () =>
      isLiveSupabase
        ? Promise.resolve(null)
        : studentPortalService.fetchDashboardOverview(),
    [isLiveSupabase]
  );
  const {
    data: liveSummary,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session?.userId
        ? supabaseSemesterWorkflowApi.fetchStudentDashboardSummary(session.userId)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId]
  );
  const {
    data: liveExtras,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session?.userId
        ? fetchLiveStudentDashboardExtras(session.userId)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId]
  );
  const { data: identityData } = usePortalQuery(
    () => fetchLiveStudentAndMentorIdentity(session),
    [session?.userId, session?.authMode, session?.identifier, session?.name]
  );

  if (isLiveSupabase ? liveLoading : loading || !data) {
    return (
      <AppShell title="Student Dashboard" subtitle="Loading Student Portal overview...">
        <div className="space-y-6">
          <Skeleton className="h-32 w-full rounded-2xl" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      </AppShell>
    );
  }

  if (isLiveSupabase ? liveError : error) {
    return (
      <AppShell title="Student Dashboard">
        <ErrorState
          message={(isLiveSupabase ? liveError : error) ?? "Failed to load dashboard."}
          onRetry={isLiveSupabase ? reloadLive : reload}
        />
      </AppShell>
    );
  }

  const profile = data?.profile;
  const semesterTrends = isLiveSupabase
    ? liveSummary?.semesterTrends ?? []
    : data?.semesterTrends ?? [];
  const sgiPillars = isLiveSupabase
    ? liveSummary?.sgiPillars ?? []
    : data?.sgiPillars ?? [];
  const catSummaries = isLiveSupabase
    ? [
        {
          exam: "CAT 1" as const,
          averageScore: liveSummary?.cat1Avg ?? null,
          highestScore: 0,
          conductedCount: 0,
          totalInternalCount: 0,
          note: "Live workflow CAT 1 average",
        },
        {
          exam: "CAT 2" as const,
          averageScore: liveSummary?.cat2Avg ?? null,
          highestScore: 0,
          conductedCount: 0,
          totalInternalCount: 0,
          note: "Live workflow CAT 2 average",
        },
        {
          exam: "CAT 3" as const,
          averageScore: liveSummary?.cat3Avg ?? null,
          highestScore: 0,
          conductedCount: 0,
          totalInternalCount: 0,
          note: "Live workflow CAT 3 average",
        },
      ]
    : data?.catSummaries ?? [];
  const subjects = isLiveSupabase
    ? liveSummary?.subjects ?? []
    : data?.subjects ?? [];
  const approvals = isLiveSupabase
    ? liveSummary?.approvals ?? []
    : data?.approvals ?? [];
  const upcomingEvents = isLiveSupabase
    ? liveExtras?.upcomingEvents ?? []
    : data?.upcomingEvents ?? [];

  const liveStudentRollNo =
    session?.role === "student" ? session.identifier : profile?.rollNo ?? "";
  const liveCodingRecs =
    isLiveSupabase || !codingState
      ? []
      : getStudentPlatformRecords(codingState, liveStudentRollNo);
  const liveConnectedCount = isLiveSupabase
    ? liveExtras?.codingConnectedCount ?? 0
    : liveCodingRecs.filter((r) => Boolean(r.profileUrl)).length;
  const liveLcRec = liveCodingRecs.find((r) => r.platform === "LeetCode");
  const liveGhRec = liveCodingRecs.find((r) => r.platform === "GitHub");
  const totalCodingPlatforms = CODING_PLATFORMS.length;
  const liveCodingValue = isLiveSupabase
    ? liveExtras?.totalSolved !== null && liveExtras?.totalSolved !== undefined
      ? `${liveExtras.totalSolved} Solved`
      : liveExtras?.totalPublicRepos !== null && liveExtras?.totalPublicRepos !== undefined
        ? `${liveExtras.totalPublicRepos} Repos`
        : `${liveConnectedCount}/${totalCodingPlatforms} Linked`
    : liveLcRec?.leetcode?.totalSolved !== null && liveLcRec?.leetcode?.totalSolved !== undefined
      ? `${liveLcRec.leetcode.totalSolved} Solved`
      : liveGhRec?.github?.publicRepoCount !== null &&
          liveGhRec?.github?.publicRepoCount !== undefined
        ? `${liveGhRec.github.publicRepoCount} Repos`
        : `${liveConnectedCount}/${totalCodingPlatforms} Linked`;
  const liveCodingSubtext = isLiveSupabase
    ? liveExtras?.streakDays !== null && liveExtras?.streakDays !== undefined
      ? `${liveExtras.streakDays}-Day Streak · ${liveConnectedCount}/${totalCodingPlatforms} linked`
      : liveConnectedCount > 0
        ? `${liveConnectedCount} of ${totalCodingPlatforms} profiles linked`
        : "No coding profiles linked yet"
    : liveLcRec?.leetcode?.activeStreakDays !== null &&
        liveLcRec?.leetcode?.activeStreakDays !== undefined
      ? `${liveLcRec.leetcode.activeStreakDays}-Day Streak`
      : liveConnectedCount > 0
        ? `${liveConnectedCount} of ${totalCodingPlatforms} profiles connected`
        : "Connect LeetCode, HackerRank, CodeChef & GitHub";
  const liveCodingBadge = isLiveSupabase
    ? (liveExtras?.codingSyncedCount ?? 0) > 0
      ? "Synced"
      : liveConnectedCount > 0
        ? "Connected"
        : "Not Linked"
    : liveConnectedCount > 0
      ? liveCodingRecs.some((r) => r.syncStatus === "Synced")
        ? "Synced"
        : "Connected"
      : "Not Connected";

  const activeSapSemester =
    sapState?.semesters.find((s) => s.semesterNumber === (profile?.currentSemester ?? 0)) ??
    sapState?.semesters[0];
  const sapSummary =
    isLiveSupabase || !sapState
      ? null
      : computeStudentSapSemesterSummary({
          studentRoll: liveStudentRollNo,
          academicYear: activeSapSemester?.academicYear ?? profile?.currentAcademicYear ?? "",
          semesterNumber: activeSapSemester?.semesterNumber ?? profile?.currentSemester ?? 0,
          semesterStatus: activeSapSemester?.status ?? "OPEN",
          degreeProgram: "BE/BTech",
          submissions: sapState.submissions,
        });

  const latestSem = semesterTrends[semesterTrends.length - 1];
  const totalCredits = isLiveSupabase
    ? liveSummary?.totalCredits ?? null
    : semesterTrends.reduce((acc, s) => acc + s.credits, 0);

  const studentIdentity = identityData?.student;
  const studentDisplayName =
    studentIdentity?.name ||
    (session?.role === "student" ? session.name : profile?.name ?? "Student");
  const studentRollNo =
    studentIdentity?.rollNo ||
    (session?.role === "student" ? session.identifier : profile?.rollNo ?? "—");
  const studentRegNo = studentIdentity?.regNo || (isLiveSupabase ? "" : profile?.regNo ?? "");
  const studentDept =
    studentIdentity?.department || (isLiveSupabase ? session?.department ?? "—" : profile?.department ?? "—");
  const studentSection =
    studentIdentity?.classSection || (isLiveSupabase ? "" : profile?.classSection ?? "");
  const studentYear =
    studentIdentity?.currentAcademicYear ||
    liveSummary?.activeAcademicYear ||
    (isLiveSupabase ? "" : profile?.currentAcademicYear ?? "");
  const studentSemester =
    studentIdentity?.currentSemester ||
    liveSummary?.activeSemesterNo ||
    (isLiveSupabase ? 1 : profile?.currentSemester ?? 1);
  const studentEmail =
    studentIdentity?.email || (isLiveSupabase ? session?.email ?? "" : profile?.email ?? "");
  const studentPhone =
    studentIdentity?.phone || (isLiveSupabase ? "" : profile?.phone ?? "");
  const studentLeapTier =
    studentIdentity?.leapTier?.trim() || (isLiveSupabase ? "—" : profile?.leapTier ?? "—");
  const studentPhotoUrl =
    isLiveSupabase || identityData?.source === "supabase"
      ? studentIdentity?.photoUrl ?? null
      : studentIdentity?.photoUrl ?? profile?.photoUrl ?? null;
  const studentSignatureUrl =
    isLiveSupabase || identityData?.source === "supabase"
      ? studentIdentity?.signatureUrl ?? null
      : studentIdentity?.signatureUrl ?? profile?.signatureUrl ?? null;

  const initials = studentDisplayName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();

  const resolvedMentor = identityData?.mentor;
  const mentorName =
    resolvedMentor?.name?.trim() ||
    (isLiveSupabase || identityData?.source === "supabase"
      ? ""
      : profile?.mentorName?.trim() || "");
  const mentorId =
    resolvedMentor?.mentorId?.trim() ||
    resolvedMentor?.mentorCode?.trim() ||
    (isLiveSupabase || identityData?.source === "supabase"
      ? session?.mentorCode?.trim() || ""
      : profile?.mentorId?.trim() || "");
  const hasMentor = Boolean(resolvedMentor || mentorName || mentorId);
  const mentorPhotoUrl = resolvedMentor?.photoUrl?.trim() || null;

  const resolvedLiveOverallSgi =
    liveSummary?.overallSgi ??
    (liveSummary?.resultState.isCurrentVerified && liveSummary.resultState.verifiedSgi !== null
      ? liveSummary.resultState.verifiedSgi
      : null);
  const mockOverallSgi =
    semesterTrends.length > 0
      ? Math.round(
          (semesterTrends.reduce((sum, s) => sum + s.sgi, 0) / semesterTrends.length) * 100
        ) / 100
      : null;

  const overallSgiValue = isLiveSupabase
    ? resolvedLiveOverallSgi !== null
      ? resolvedLiveOverallSgi.toFixed(2)
      : "—"
    : mockOverallSgi !== null
      ? mockOverallSgi.toFixed(2)
      : "—";
  const overallSgiSubtext = isLiveSupabase
    ? resolvedLiveOverallSgi !== null
      ? `${getSgiGradeLabel(resolvedLiveOverallSgi)} · ${liveSummary?.verifiedSemestersCount || 1} verified semester(s)`
      : liveSummary?.resultState.kind === "INVALIDATED"
        ? "Invalidated · Reopened workflow"
        : liveSummary?.resultState.kind === "PENDING"
          ? "Pending Mentor verification"
          : liveSummary?.resultState.kind === "RETURNED"
            ? "Returned for revision"
            : "No verified semester SGI yet"
    : mockOverallSgi !== null
      ? `${getSgiGradeLabel(mockOverallSgi)} · ${semesterTrends.length} semesters (Mock)`
      : "No sample data";
  const overallSgiBadge = isLiveSupabase
    ? resolvedLiveOverallSgi !== null
      ? "Cumulative"
      : liveSummary?.resultState.badgeLabel ?? "Unavailable"
    : "Cumulative";
  const overallSgiBadgeTone = isLiveSupabase
    ? resolvedLiveOverallSgi !== null
      ? "positive"
      : "neutral"
    : "positive";

  const mockPrevSem =
    semesterTrends.filter((s) => s.semesterNumber < studentSemester).slice(-1)[0] ??
    (semesterTrends.length >= 2 ? semesterTrends[semesterTrends.length - 2] : latestSem);
  const lastSemGpaValue = isLiveSupabase
    ? liveSummary?.lastSemGpa !== null && liveSummary?.lastSemGpa !== undefined
      ? liveSummary.lastSemGpa.toFixed(2)
      : "—"
    : mockPrevSem
      ? mockPrevSem.gpa.toFixed(2)
      : "—";
  const lastSemGpaSubtext = isLiveSupabase
    ? liveSummary?.lastSemNo
      ? `Semester ${liveSummary.lastSemNo} SGPA`
      : studentSemester <= 1
        ? "First semester in progress"
        : "No previous semester GPA"
    : mockPrevSem
      ? `Semester ${mockPrevSem.semesterNumber} SGPA (Mock)`
      : "No previous semester GPA";
  const lastSemGpaBadge = isLiveSupabase
    ? liveSummary?.lastSemGpa !== null && liveSummary?.lastSemGpa !== undefined
      ? "Completed"
      : "Unavailable"
    : mockPrevSem
      ? "Completed"
      : "Unavailable";
  const lastSemGpaBadgeTone =
    (isLiveSupabase
      ? liveSummary?.lastSemGpa !== null && liveSummary?.lastSemGpa !== undefined
      : Boolean(mockPrevSem))
      ? "positive"
      : "neutral";
  const lastSemTargetRoute = isLiveSupabase
    ? liveSummary?.lastSemNo
      ? `/academics/semester/${liveSummary.lastSemNo}`
      : "/academics"
    : mockPrevSem
      ? `/academics/semester/${mockPrevSem.semesterNumber}`
      : "/academics";

  return (
    <AppShell
      title="Student Dashboard"
      subtitle={`${studentDept} · Semester ${studentSemester}${studentYear ? ` (${studentYear})` : ""}`}
      breadcrumbs={[{ label: "Student Dashboard" }]}
    >
      <div className="space-y-6">
        {/* Student Identity Card */}
        <Card className="overflow-hidden border-border/90 bg-card shadow-sm">
          <div className="h-1 w-full bg-primary" />
          <CardContent className="p-4 sm:p-5">
            {/* Desktop: Left (Photo + Identity) | Right (Student Signature + Assigned Mentor stacked) */}
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
              {/* 1 & 2. Left Group: Student Photograph + Student Information */}
              <div className="flex min-w-0 flex-1 flex-col gap-4 sm:flex-row sm:items-start sm:gap-5">
                <Link
                  to="/profile"
                  className="inline-block w-fit shrink-0 rounded-2xl transition-transform hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  title="View My Profile"
                >
                  <ProfilePortraitFrame
                    src={studentPhotoUrl}
                    alt={`Portrait photograph of ${studentDisplayName}`}
                    initials={initials}
                    fit="cover"
                    className="h-[144px] w-[124px]"
                  />
                </Link>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <h2 className="font-display text-xl font-bold leading-tight tracking-tight text-foreground sm:text-2xl">
                    {studentDisplayName}
                  </h2>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="default" className="font-mono text-[11px]">
                      {studentRollNo}
                    </Badge>
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {studentRegNo}
                    </Badge>
                    {studentLeapTier && (
                      <Badge variant="warning" className="font-mono text-[11px]">
                        LEAP · {studentLeapTier}
                      </Badge>
                    )}
                  </div>

                  <div className="space-y-0.5 text-xs text-muted-foreground sm:text-[13px]">
                    <div className="font-medium text-foreground/90">
                      {studentDept} ({studentSection})
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>Semester {studentSemester}</span>
                      {studentYear ? (
                        <>
                          <span className="text-border" aria-hidden="true">
                            &middot;
                          </span>
                          <span className="font-mono text-foreground/85">{studentYear}</span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-muted-foreground">
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                      <Mail className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span className="truncate">{studentEmail || "Email unavailable"}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                      <Phone className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>{studentPhone || "Phone unavailable"}</span>
                    </span>
                  </div>

                  {(studentIdentity?.photoError ||
                    studentIdentity?.signatureError ||
                    identityData?.profileLoadError) && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      {identityData?.profileLoadError ||
                        studentIdentity?.photoError ||
                        studentIdentity?.signatureError}
                    </p>
                  )}
                </div>
              </div>

              {/* 3 & 4. Right Column: Student Signature on top, Assigned Mentor directly below */}
              <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between lg:w-[272px] lg:flex-col lg:items-end">
                <div className="flex flex-col items-start gap-1 lg:items-end">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Student Signature
                  </span>
                  <StudentSignatureFrame
                    src={studentSignatureUrl}
                    alt={`Uploaded signature of ${studentDisplayName}`}
                    className="h-14 w-[168px]"
                  />
                </div>

                {hasMentor ? (
                  <button
                    type="button"
                    onClick={() => setMentorModalOpen(true)}
                    className="group flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border/80 bg-muted/35 px-3 py-2 text-left transition-colors hover:border-primary/45 hover:bg-muted/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:w-auto sm:min-w-[250px] lg:w-full"
                    title="View Assigned Mentor Details"
                  >
                    <MentorAvatarBadge
                      src={mentorPhotoUrl}
                      alt={mentorName || "Assigned Faculty Mentor"}
                      size="sm"
                      fit="cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Assigned Mentor
                        </span>
                        <span className="font-mono text-[11px] font-medium text-primary">
                          {mentorId || "ID unavailable"}
                        </span>
                      </div>
                      <div className="truncate text-sm font-semibold text-foreground">
                        {mentorName || "Assigned Mentor"}
                      </div>
                    </div>
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <div className="flex w-full min-w-0 items-center rounded-xl border border-border/80 bg-muted/25 px-3 py-2 text-left sm:w-auto sm:min-w-[250px] lg:w-full">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Assigned Mentor
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        Assigned mentor unavailable
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Primary Overview KPI Grid (8 Clickable Cards Covering Every Metric) */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Overall SGI"
            value={overallSgiValue}
            subtext={overallSgiSubtext}
            badgeText={overallSgiBadge}
            badgeTone={overallSgiBadgeTone}
            icon={TrendingUp}
            accentClass="bg-primary/12 text-primary"
            to="/sgi-growth"
          />
          <KpiCard
            label="Last Sem GPA"
            value={lastSemGpaValue}
            subtext={lastSemGpaSubtext}
            badgeText={lastSemGpaBadge}
            badgeTone={lastSemGpaBadgeTone}
            icon={BookOpen}
            accentClass="bg-purple-500/12 text-purple-700 dark:text-purple-300"
            to={lastSemTargetRoute}
          />
          <KpiCard
            label="Overall CGPA"
            value={
              isLiveSupabase
                ? liveSummary?.cgpa !== null && liveSummary?.cgpa !== undefined
                  ? liveSummary.cgpa.toFixed(2)
                  : "—"
                : latestSem
                  ? latestSem.cgpa.toFixed(2)
                  : "—"
            }
            subtext={
              isLiveSupabase
                ? liveSummary?.verifiedSemestersCount
                  ? `Across ${liveSummary.verifiedSemestersCount} verified semester(s)`
                  : "No verified semester records"
                : `Across ${semesterTrends.length} semesters (Mock)`
            }
            badgeText={
              isLiveSupabase
                ? liveSummary?.cgpa !== null && liveSummary?.cgpa !== undefined
                  ? "Cumulative"
                  : "Unavailable"
                : "Cumulative"
            }
            badgeTone={
              isLiveSupabase && liveSummary?.cgpa == null ? "neutral" : "positive"
            }
            icon={GraduationCap}
            accentClass="bg-[var(--portal-bg-mid)]/12 text-[var(--portal-navy)] dark:bg-purple-400/15 dark:text-purple-200"
            to="/academics"
          />
          <KpiCard
            label="Overall Attendance"
            value={
              isLiveSupabase
                ? liveSummary?.attendancePct !== null &&
                  liveSummary?.attendancePct !== undefined
                  ? `${liveSummary.attendancePct.toFixed(1)}%`
                  : "—"
                : latestSem
                  ? `${latestSem.attendancePct.toFixed(1)}%`
                  : "—"
            }
            subtext={
              isLiveSupabase
                ? liveSummary?.attendancePct !== null &&
                  liveSummary?.attendancePct !== undefined
                  ? (liveSummary.attendanceHalfDayCount ?? 0) > 0
                    ? `H1/H5 rule · ${liveSummary.attendanceHalfDayCount} half-day(s)`
                    : "Recorded in live academic workflow"
                  : "No attendance records recorded yet"
                : "H1/H5 rule · 1 subject watch"
            }
            badgeText={
              isLiveSupabase
                ? liveSummary?.attendancePct !== null &&
                  liveSummary?.attendancePct !== undefined
                  ? "Recorded"
                  : "Unavailable"
                : "Good Standing"
            }
            badgeTone={
              isLiveSupabase
                ? liveSummary?.attendancePct !== null &&
                  liveSummary?.attendancePct !== undefined &&
                  liveSummary.attendancePct >= 75
                  ? "positive"
                  : "neutral"
                : "positive"
            }
            icon={CalendarCheck2}
            accentClass="bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
            to="/attendance"
          />
          <KpiCard
            label="Academic Progress"
            value={totalCredits !== null ? `${totalCredits} Cr` : "—"}
            subtext={`Sem ${studentSemester} of ${profile?.totalSemesters ?? 8} semesters`}
            badgeText={
              isLiveSupabase
                ? liveSummary?.workflowStatus
                  ? "Live Workflow"
                  : "Not Started"
                : "On Track"
            }
            badgeTone={
              isLiveSupabase
                ? liveSummary?.workflowStatus === "ACTIVE" ||
                  liveSummary?.workflowStatus === "FINALIZED"
                  ? "positive"
                  : "neutral"
                : "positive"
            }
            icon={Layers}
            accentClass="bg-sky-500/12 text-sky-600 dark:text-sky-400"
            to="/academics"
          />
          <KpiCard
            label="Coding Profiles"
            value={liveCodingValue}
            subtext={liveCodingSubtext}
            badgeText={liveCodingBadge}
            badgeTone={liveConnectedCount > 0 ? "positive" : "neutral"}
            icon={Code2}
            accentClass="bg-amber-500/12 text-amber-600 dark:text-amber-400"
            to="/achievements"
          />
          <KpiCard
            label="SAP Activity Points"
            value={
              isLiveSupabase
                ? liveExtras && liveExtras.sapTotalSubmissions > 0
                  ? `${liveExtras.sapApprovedPoints} Pts`
                  : "0 Pts"
                : sapSummary
                  ? `${sapSummary.totalApprovedPoints} Pts`
                  : "—"
            }
            subtext={
              isLiveSupabase
                ? liveExtras && liveExtras.sapTotalSubmissions > 0
                  ? `${liveExtras.sapTotalSubmissions} submission(s) · ${liveExtras.sapPendingPoints} pending`
                  : "No SAP submissions recorded yet"
                : sapSummary
                  ? `Sem ${sapSummary.semesterNumber} · ${sapSummary.computedSapOutOf5}/5 SAP marks`
                  : "No SAP records"
            }
            badgeText={
              isLiveSupabase
                ? liveExtras && liveExtras.sapPendingPoints > 0
                  ? `${liveExtras.sapPendingPoints} Pending`
                  : "Max 5.0"
                : sapSummary
                  ? sapSummary.totalPendingPoints > 0
                    ? `${sapSummary.totalPendingPoints} Pending`
                    : sapSummary.semesterStatus
                  : "Max 5.0"
            }
            badgeTone={
              (isLiveSupabase
                ? (liveExtras?.sapApprovedPoints ?? 0) > 0
                : Boolean(sapSummary && sapSummary.totalApprovedPoints > 0))
                ? "positive"
                : "neutral"
            }
            icon={Trophy}
            accentClass="bg-rose-500/12 text-rose-600 dark:text-rose-400"
            to="/sap"
          />
          <KpiCard
            label="LEAP Placement"
            value={studentLeapTier}
            subtext={
              isLiveSupabase
                ? "Open LEAP portal for live application status"
                : "92.3% training · 83.5% mock avg"
            }
            badgeText={isLiveSupabase ? "Profile Tier" : "Active Member"}
            badgeTone={isLiveSupabase ? "neutral" : "positive"}
            icon={Award}
            accentClass="bg-indigo-500/12 text-indigo-600 dark:text-indigo-400"
            to="/leap"
          />
        </section>

        {/* Analytics Charts Row */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="min-w-0 xl:col-span-7">
            <PerformanceTrendChart data={semesterTrends} isLiveMode={isLiveSupabase} />
          </div>
          <div className="min-w-0 xl:col-span-5">
            <SgiPillarChart
              data={sgiPillars}
              isLiveMode={isLiveSupabase}
              semesterNumber={isLiveSupabase ? liveSummary?.sgiPillarsSemesterNo ?? null : null}
            />
          </div>
        </section>

        {/* CAT Overview + Quick Actions */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="min-w-0 xl:col-span-7">
            <CatPerformanceSummary summaries={catSummaries} isLiveMode={isLiveSupabase} />
          </div>
          <div className="min-w-0 xl:col-span-5">
            <QuickActionsCard />
          </div>
        </section>

        {/* Subjects Marks Table */}
        <section>
          <SubjectsTableCard semester={Number(studentSemester)} subjects={subjects} />
        </section>

        {/* Events/Announcements & Mentor Feedback / Pending Actions */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <UpcomingEventsCard events={upcomingEvents} isLiveMode={isLiveSupabase} />

          <Card className="flex h-full min-w-0 flex-col">
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <CheckCircle2 className="h-4 w-4 text-primary" />
                Mentor Feedback &amp; Actions
              </CardTitle>
              <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
                <Link to="/academics">
                  All
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {approvals.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-6 text-center text-xs text-muted-foreground">
                  No mentor approval requests recorded yet.
                </div>
              ) : (
                approvals.slice(0, 3).map((item) => (
                  <Link
                    key={item.id}
                    to="/academics"
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/30 p-3 transition-colors hover:border-primary/40"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {item.id}
                        </span>
                        <span className="truncate text-xs font-semibold text-foreground">
                          {item.type}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {item.remarks ?? `Sem ${item.semester} · ${item.submittedAt}`}
                      </p>
                    </div>
                    <Badge
                      variant={
                        item.status === "approved"
                          ? "success"
                          : item.status === "pending"
                            ? "warning"
                            : "destructive"
                      }
                      className="shrink-0 whitespace-nowrap capitalize"
                    >
                      {item.status}
                    </Badge>
                  </Link>
                ))
              )}
              <Link
                to="/sap"
                className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <span className="inline-flex items-center gap-2 font-medium">
                  <Trophy className="h-3.5 w-3.5 text-primary" />
                  {isLiveSupabase
                    ? liveExtras && liveExtras.sapTotalSubmissions > 0
                      ? `SAP Activity Points: ${liveExtras.sapApprovedPoints} pts approved${
                          liveExtras.sapPendingPoints > 0
                            ? ` · ${liveExtras.sapPendingPoints} pts pending review`
                            : ""
                        }`
                      : "SAP Activity Points: 0 pts recorded · View SAP portal"
                    : sapSummary
                      ? `SAP Activity Points: ${sapSummary.totalApprovedPoints} pts approved${
                          sapSummary.totalPendingPoints > 0
                            ? ` · ${sapSummary.totalPendingPoints} pts pending review`
                            : ""
                        }`
                      : "SAP Activity Points: Open SAP portal"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardContent>
          </Card>
        </section>

        {/* Mentor Details Modal */}
        <Dialog
          open={mentorModalOpen}
          onOpenChange={setMentorModalOpen}
          title="Assigned Faculty Mentor"
          description="Official faculty mentor linked to your student cohort."
          footer={
            <Button type="button" size="sm" onClick={() => setMentorModalOpen(false)}>
              Close
            </Button>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="flex flex-col gap-4 rounded-xl border border-border bg-muted/35 p-4 sm:flex-row sm:items-center">
              <MentorAvatarBadge
                src={mentorPhotoUrl}
                alt={mentorName ? `Portrait of ${mentorName}` : "Assigned Faculty Mentor"}
                size="lg"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-base font-bold text-foreground">
                  {mentorName || "Mentor name unavailable"}
                </div>
                <div className="font-mono text-xs text-muted-foreground">
                  {mentorId || "ID unavailable"}
                </div>
                {resolvedMentor?.department && (
                  <div className="text-xs text-muted-foreground">
                    {resolvedMentor.department}
                  </div>
                )}
              </div>
            </div>
            {(resolvedMentor?.loadError || resolvedMentor?.photoError) && (
              <div
                role="alert"
                className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
              >
                {resolvedMentor.loadError || resolvedMentor.photoError}
              </div>
            )}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="rounded-lg border border-border/70 p-2.5">
                <div className="text-[10px] uppercase text-muted-foreground">Department</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {resolvedMentor?.department || "Unavailable"}
                </div>
              </div>
              <div className="rounded-lg border border-border/70 p-2.5">
                <div className="text-[10px] uppercase text-muted-foreground">Assigned Batch</div>
                <div className="mt-0.5 font-mono font-medium text-foreground">
                  {resolvedMentor?.batchNo || "Unavailable"}
                </div>
              </div>
              <div className="rounded-lg border border-border/70 p-2.5">
                <div className="text-[10px] uppercase text-muted-foreground">Email</div>
                <div className="mt-0.5 break-all font-medium text-foreground">
                  {resolvedMentor?.email || "Unavailable"}
                </div>
              </div>
              <div className="rounded-lg border border-border/70 p-2.5">
                <div className="text-[10px] uppercase text-muted-foreground">Phone</div>
                <div className="mt-0.5 font-mono font-medium text-foreground">
                  {resolvedMentor?.phone || "Unavailable"}
                </div>
              </div>
            </div>
          </div>
        </Dialog>
      </div>
    </AppShell>
  );
}
