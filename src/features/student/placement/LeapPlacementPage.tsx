import * as React from "react";
import {
  Award,
  Bell,
  BookMarked,
  Calendar,
  CheckCircle2,
  Code2,
  Edit3,
  FileSpreadsheet,
  LineChart as LineChartIcon,
  Lock,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
  XCircle,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { Label } from "@/components/ui/label";
import { formatDateDDMMYYYY, formatDatesInTextDDMMYYYY } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  fetchLiveStudentLeapBundle,
  registerLiveLeapActivityRpc,
  requestLiveLeapModification,
  submitLiveLeapApplication,
} from "@/services/liveStudentPortalService";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import {
  computeRegistrationWindowStatus,
  groupLeapSessionsByProgramme,
  isStudentEnrolledInLeap,
  validateCodingUrlStrict,
} from "@/domain/leapRules";
import {
  LeapApplicationHistoryList,
  LeapLifecycleBadge,
  LeapModificationRequestCard,
  LeapWindowStatusBadge,
  LeapWindowTimingSummary,
} from "@/features/shared/LeapRuleWidgets";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  getAuthoritativeNowMs,
  getStudentApplicationOrDraft,
  leapGovernanceService,
  loadLeapSnapshot,
  subscribeLeapStore,
  type LeapGovernanceSnapshot,
} from "@/services/leapGovernanceStore";
import { MOCK_PROFILE } from "@/services/mockStudentDatabase";
import { studentPortalService } from "@/services/studentPortalService";
import type {
  LeapApplicationFieldsSnapshot,
  LeapEditableField,
  LeapStudentApplicationRecord,
} from "@/types/sgi";

function getLeapEnrollmentGateReason(
  app: LeapStudentApplicationRecord | null | undefined
): string {
  if (!app || app.enrollmentDecision === "NOT_SUBMITTED") {
    return "You are not enrolled in LEAP yet. Submit your LEAP Enrollment application (Willing: Yes) when an enrollment window is open to unlock activities, training sessions, and mock tests.";
  }
  if (app.fields.willing !== "YES" || app.enrollmentDecision === "NOT_WILLING") {
    return "You opted out of LEAP (Willing: No). Only enrolled LEAP students can apply for activities, join training sessions, or take mock tests. Use Request Modification under Enrollment & Governance to switch to Willing: Yes.";
  }
  if (app.enrollmentDecision === "REJECTED") {
    return "Your LEAP enrollment application was not accepted, so LEAP activities, training sessions, and mock tests are locked.";
  }
  if (app.enrollmentDecision !== "ACCEPTED") {
    return "Your LEAP enrollment application is pending Mentor approval. Activities, training sessions, and mock tests unlock once Accepted.";
  }
  return "";
}

const EMPTY_LIVE_LEAP_SNAPSHOT: LeapGovernanceSnapshot = {
  serverOffsetMs: 0,
  windows: [],
  applications: [],
  activities: [],
};

function buildEmptyLiveApplicationRecord(
  studentRoll: string,
  studentName: string,
  batchNo: string
): LeapStudentApplicationRecord {
  return {
    id: "",
    studentRoll,
    studentName,
    batchNo,
    windowId: "",
    enrollmentDecision: "NOT_SUBMITTED",
    lifecycleState: "DRAFT",
    isLocked: false,
    editableFieldsUnlocked: [],
    fields: {
      willing: "YES",
      mentorId: "",
      mentorName: "",
      leetcodeUrl: "",
      hackerrankUrl: "",
    },
    declarationAccepted: false,
    modificationRequests: [],
    history: [],
  };
}

interface StudentLeapAnnouncement {
  id: string;
  title: string;
  category: "TRAINING" | "TEST" | "ACTIVITY" | "GENERAL";
  postedAt: string;
  message: string;
}

const INITIAL_LEAP_ANNOUNCEMENTS: StudentLeapAnnouncement[] = [
  {
    id: "lann-1",
    title: "Mock Placement Drive #4 Window Open",
    category: "TEST",
    postedAt: "2026-12-04",
    message:
      "Cohort members holding SUPER or DREAM PACC tiers must confirm availability before 10 Dec.",
  },
  {
    id: "lann-2",
    title: "Dynamic Programming Bootcamp Rescheduled",
    category: "TRAINING",
    postedAt: "2026-12-02",
    message:
      "Session #5 (DP & Bitmasking) moved to Lab 302 from 03:30 PM to 05:30 PM. Suspended session #4 excluded from attendance %.",
  },
  {
    id: "lann-3",
    title: "Coding Profile Sync Verification",
    category: "GENERAL",
    postedAt: "2026-11-28",
    message:
      "Ensure both LeetCode and HackerRank public profile links remain valid under Edit Coding Profiles.",
  },
];

export function LeapPlacementPage() {
  const { session } = useMockAuth();
  const isLiveStudent = session?.role === "student" && session?.authMode === "supabase";
  const isLiveMode = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveMode && canMutatePreviewModule(session);

  const {
    data: liveLeapBundle,
    loading: liveLeapLoading,
    error: liveLeapError,
    reload: reloadLiveLeap,
  } = usePortalQuery(
    () => (isLiveStudent && session ? fetchLiveStudentLeapBundle(session) : Promise.resolve(null)),
    [isLiveStudent, session?.userId, session?.authMode]
  );

  const { data, loading, error, reload } = usePortalQuery(
    () => (isLiveMode ? Promise.resolve(null) : studentPortalService.fetchLeapData()),
    [isLiveMode]
  );

  const studentRoll =
    session?.role === "student" ? session.identifier : isLiveMode ? "" : MOCK_PROFILE.rollNo;
  const studentName =
    session?.role === "student" ? session.name : isLiveMode ? "" : MOCK_PROFILE.name;

  const [govSnap, setGovSnap] = React.useState<LeapGovernanceSnapshot>(() =>
    isLiveStudent || isLiveMode ? EMPTY_LIVE_LEAP_SNAPSHOT : loadLeapSnapshot()
  );
  const [nowMs, setNowMs] = React.useState(() =>
    isLiveStudent || isLiveMode ? Date.now() : getAuthoritativeNowMs()
  );
  const [liveSubmitting, setLiveSubmitting] = React.useState(false);

  React.useEffect(() => {
    const unsub = isLiveMode
      ? () => undefined
      : subscribeLeapStore(() => {
          setGovSnap(loadLeapSnapshot());
          setNowMs(getAuthoritativeNowMs());
        });
    const timer = window.setInterval(() => {
      setNowMs(isLiveMode ? Date.now() : getAuthoritativeNowMs());
    }, 1000);
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, [isLiveMode]);

  const appRecord = React.useMemo(
    () =>
      isLiveStudent && liveLeapBundle?.application
        ? liveLeapBundle.application
        : isLiveStudent || isLiveMode
          ? buildEmptyLiveApplicationRecord(
              studentRoll,
              studentName,
              liveLeapBundle?.batchNo ?? ""
            )
          : getStudentApplicationOrDraft(
              studentRoll || "PREVIEW",
              studentName || "Student",
              MOCK_PROFILE.batchNo
            ),
    [govSnap, isLiveMode, isLiveStudent, liveLeapBundle, studentRoll, studentName]
  );

  const enrollmentWindow = React.useMemo(
    () =>
      isLiveStudent
        ? (liveLeapBundle?.windows ?? []).find(
            (w) =>
              w.id === liveLeapBundle?.application?.windowId ||
              w.targetType === "ENROLLMENT"
          )
        : govSnap.windows.find(
            (w) =>
              w.id === appRecord.windowId ||
              (w.targetType === "ENROLLMENT" && w.batchNo === MOCK_PROFILE.batchNo)
          ),
    [govSnap.windows, appRecord.windowId, isLiveStudent, liveLeapBundle]
  );

  const enrollmentWindowStatus = enrollmentWindow
    ? computeRegistrationWindowStatus(enrollmentWindow, nowMs)
    : "CLOSED";

  const [activeTab, setActiveTab] = React.useState("overview");
  const [selectedProgrammeId, setSelectedProgrammeId] = React.useState<string>("ALL");
  const [registeredProgIds, setRegisteredProgIds] = React.useState<string[]>([]);
  const [cancelActivityId, setCancelActivityId] = React.useState<string | null>(null);

  // Form mirror synced to persisted/locked application record
  const [willing, setWilling] = React.useState<"YES" | "NO">(appRecord.fields.willing);
  const [applyMentorId, setApplyMentorId] = React.useState(appRecord.fields.mentorId);
  const [mentorVerified, setMentorVerified] = React.useState(true);
  const [leetcodeUrl, setLeetcodeUrl] = React.useState(appRecord.fields.leetcodeUrl);
  const [hackerrankUrl, setHackerrankUrl] = React.useState(appRecord.fields.hackerrankUrl);
  const [applyDeclaration, setApplyDeclaration] = React.useState(
    appRecord.declarationAccepted
  );

  // Keep form values aligned whenever authoritative store changes (locks / approvals / resets)
  React.useEffect(() => {
    setWilling(appRecord.fields.willing);
    setApplyMentorId(appRecord.fields.mentorId);
    setLeetcodeUrl(appRecord.fields.leetcodeUrl);
    setHackerrankUrl(appRecord.fields.hackerrankUrl);
    setApplyDeclaration(appRecord.declarationAccepted);
  }, [
    appRecord.id,
    appRecord.lifecycleState,
    appRecord.fields.willing,
    appRecord.fields.mentorId,
    appRecord.fields.leetcodeUrl,
    appRecord.fields.hackerrankUrl,
    appRecord.declarationAccepted,
  ]);

  // Modification request dialog state
  const [modModalOpen, setModModalOpen] = React.useState(false);
  const [modReason, setModReason] = React.useState("");
  const [modFieldsSelected, setModFieldsSelected] = React.useState<LeapEditableField[]>([
    "leetcodeUrl",
  ]);
  const [modWilling, setModWilling] = React.useState<"YES" | "NO">(appRecord.fields.willing);
  const [modMentorId, setModMentorId] = React.useState(appRecord.fields.mentorId);
  const [modLeetcode, setModLeetcode] = React.useState(appRecord.fields.leetcodeUrl);
  const [modHackerrank, setModHackerrank] = React.useState(appRecord.fields.hackerrankUrl);

  const [registeredTestIds, setRegisteredTestIds] = React.useState<string[]>([]);
  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4500);
  };

  if (isLiveStudent) {
    if (liveLeapLoading && !liveLeapBundle) {
      return (
        <AppShell title="LEAP Placement">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveLeapError) {
      return (
        <AppShell title="LEAP Placement">
          <ErrorState message={liveLeapError} onRetry={() => void reloadLiveLeap()} />
        </AppShell>
      );
    }

    const liveApp = liveLeapBundle?.application ?? null;
    const liveWindows = liveLeapBundle?.windows ?? [];
    const liveModulesAvailable = liveLeapBundle?.modulesAvailable ?? false;
    const liveProgrammes = liveLeapBundle?.programmes ?? [];
    const liveSessions = liveLeapBundle?.sessions ?? [];
    const liveActivities = liveLeapBundle?.activities ?? [];
    const liveMockTests = liveLeapBundle?.mockTests ?? [];
    const liveConductedSessions = liveSessions.filter((s) => s.status === "CONDUCTED");
    const livePresentSessions = liveConductedSessions.filter((s) => s.attendance === "PRESENT");
    const liveAttendancePct =
      liveConductedSessions.length > 0
        ? Math.round((livePresentSessions.length / liveConductedSessions.length) * 1000) / 10
        : null;
    const activeEnrollmentWin =
      liveWindows.find((w) => w.id === liveApp?.windowId) ??
      liveWindows.find((w) => w.targetType === "ENROLLMENT") ??
      liveWindows[0] ??
      null;
    const activeWinStatus = activeEnrollmentWin
      ? computeRegistrationWindowStatus(activeEnrollmentWin, nowMs)
      : "CLOSED";
    const liveEditableUnlocked = liveApp?.editableFieldsUnlocked ?? [];
    const canSubmitLiveForm =
      Boolean(activeEnrollmentWin) &&
      activeWinStatus === "OPEN" &&
      (!liveApp ||
        !liveApp.isLocked ||
        liveApp.lifecycleState === "DRAFT" ||
        (liveApp.lifecycleState === "APPROVED" && liveEditableUnlocked.length > 0));

    const isEnrolledInLeap = isStudentEnrolledInLeap(liveApp);
    const enrollmentGateReason = getLeapEnrollmentGateReason(liveApp);

    const handleLiveSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!activeEnrollmentWin) {
        showToast("No LEAP registration window is open for your batch.", "err");
        return;
      }
      const mentorUuid = liveLeapBundle?.assignedMentorUuid;
      if (!mentorUuid) {
        showToast("No assigned Mentor UUID is linked to your profile.", "err");
        return;
      }
      if (willing === "YES") {
        if (!applyDeclaration) {
          showToast("Accept the student declaration before submitting.", "err");
          return;
        }
        if (!validateCodingUrlStrict(leetcodeUrl, "leetcode.com", true)) {
          showToast("Enter a valid https://leetcode.com/... URL.", "err");
          return;
        }
        if (!validateCodingUrlStrict(hackerrankUrl, "hackerrank.com", true)) {
          showToast("Enter a valid https://www.hackerrank.com/... URL.", "err");
          return;
        }
      }
      setLiveSubmitting(true);
      try {
        await submitLiveLeapApplication({
          windowId: activeEnrollmentWin.id,
          willing,
          mentorId: mentorUuid,
          leetcodeUrl: willing === "YES" ? leetcodeUrl.trim() : "",
          hackerrankUrl: willing === "YES" ? hackerrankUrl.trim() : "",
          declaration: willing === "YES" ? applyDeclaration : false,
        });
        await reloadLiveLeap();
        showToast("LEAP application submitted and persisted to Supabase.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to submit LEAP application.", "err");
      } finally {
        setLiveSubmitting(false);
      }
    };

    const handleLiveRegisterActivity = async (windowId: string, activityCode: string, title: string) => {
      if (!isEnrolledInLeap) {
        showToast(enrollmentGateReason, "err");
        return;
      }
      setLiveSubmitting(true);
      try {
        await registerLiveLeapActivityRpc(windowId, activityCode);
        await reloadLiveLeap();
        showToast(`Registered for LEAP activity: ${title}`);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to register for LEAP activity.",
          "err"
        );
      } finally {
        setLiveSubmitting(false);
      }
    };

    const handleLiveModSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!liveApp) return;
      if (modReason.trim().length < 5) {
        showToast("Provide a modification reason of at least 5 characters.", "err");
        return;
      }
      const requestedChanges: Record<string, unknown> = {};
      if (modFieldsSelected.includes("willing")) requestedChanges.willing = modWilling;
      if (modFieldsSelected.includes("leetcodeUrl")) requestedChanges.leetcode_url = modLeetcode.trim();
      if (modFieldsSelected.includes("hackerrankUrl")) requestedChanges.hackerrank_url = modHackerrank.trim();
      setLiveSubmitting(true);
      try {
        await requestLiveLeapModification({
          applicationId: liveApp.id,
          reason: modReason.trim(),
          requestedChanges,
          allowedFields: modFieldsSelected,
        });
        setModModalOpen(false);
        await reloadLiveLeap();
        showToast("Modification request submitted to your Mentor.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Unable to request modification.", "err");
      } finally {
        setLiveSubmitting(false);
      }
    };

    return (
      <AppShell
        title="LEAP Placement & Readiness"
        subtitle={`${studentName} (${studentRoll}) · Batch ${liveLeapBundle?.batchNo || "—"}`}
        breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "LEAP Placement" }]}
      >
        <div className="space-y-6">
          {notice && (
            <div
              role={notice.tone === "err" ? "alert" : "status"}
              className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
                notice.tone === "err"
                  ? "border-destructive/35 bg-destructive/10 text-destructive"
                  : "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {notice.text}
            </div>
          )}

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Enrollment Decision"
              value={liveApp?.enrollmentDecision ?? "PENDING"}
              subtext={
                liveLeapBundle?.leapTier
                  ? `PACC Tier: ${liveLeapBundle.leapTier}`
                  : liveApp?.submittedAt
                    ? `Submitted ${formatDateDDMMYYYY(liveApp.submittedAt)}`
                    : "Not submitted yet"
              }
              icon={Award}
            />
            <KpiCard
              label="PACC Tier &amp; Lifecycle"
              value={liveLeapBundle?.leapTier ?? "UNASSIGNED"}
              subtext={`${liveApp?.lifecycleState ?? "DRAFT"}${liveApp?.isLocked ? " · Locked" : ""}`}
              icon={Lock}
            />
            <KpiCard
              label="Registration Window"
              value={activeEnrollmentWin ? activeWinStatus : "NONE"}
              subtext={activeEnrollmentWin?.title ?? "No active batch window"}
              icon={Calendar}
            />
            <KpiCard
              label="Assigned Mentor"
              value={liveLeapBundle?.assignedMentorName ?? "—"}
              subtext={liveApp?.mentorRemarks ?? "Reviews LEAP eligibility"}
              icon={UserCheck}
            />
          </section>

          {!liveModulesAvailable && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
              LEAP Events, Training Programmes, Session Attendance, and Mock Tests are not yet enabled for this cohort. Enrollment and Governance remain active.
            </div>
          )}

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="flex-wrap">
              <TabsTrigger value="overview">Enrollment &amp; Governance</TabsTrigger>
              <TabsTrigger value="activities">Activities &amp; Events ({liveActivities.length})</TabsTrigger>
              <TabsTrigger value="programmes">Training &amp; Mock Tests ({liveSessions.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-5">
              {activeEnrollmentWin ? (
                <Card>
                  <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <CardTitle className="text-base">{activeEnrollmentWin.title}</CardTitle>
                      <LeapWindowTimingSummary windowItem={activeEnrollmentWin} nowMs={nowMs} />
                    </div>
                    <LeapWindowStatusBadge windowItem={activeEnrollmentWin} nowMs={nowMs} />
                  </CardHeader>
                </Card>
              ) : (
                <EmptyState
                  icon={Calendar}
                  title="No LEAP registration window configured"
                  description="Your batch does not currently have an open or historical LEAP enrollment window in Supabase."
                />
              )}

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <Card className="lg:col-span-6">
                  <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
                    <CardTitle className="text-base">Student Enrollment Form</CardTitle>
                    {liveApp && <LeapLifecycleBadge state={liveApp.lifecycleState} isLocked={liveApp.isLocked} />}
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleLiveSubmit} className="space-y-3.5 text-xs">
                      <div>
                        <Label className="text-xs">Willing to Enroll in LEAP?</Label>
                        <div className="mt-1.5 flex gap-3">
                          {(["YES", "NO"] as const).map((opt) => (
                            <label key={opt} className="inline-flex items-center gap-1.5">
                              <input
                                type="radio"
                                name="live-willing"
                                checked={willing === opt}
                                disabled={!canSubmitLiveForm}
                                onChange={() => setWilling(opt)}
                              />
                              <span>{opt === "YES" ? "Yes, Willing" : "No, Opt Out"}</span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <div>
                        <Label className="text-xs">Assigned Mentor</Label>
                        <Input
                          value={liveLeapBundle?.assignedMentorName ?? ""}
                          readOnly
                          className="mt-1 h-9 bg-muted/40 text-xs"
                        />
                      </div>

                      {willing === "YES" ? (
                        <>
                          <div>
                            <Label className="text-xs">LeetCode Profile URL *</Label>
                            <Input
                              value={leetcodeUrl}
                              disabled={!canSubmitLiveForm}
                              onChange={(e) => setLeetcodeUrl(e.target.value)}
                              placeholder="https://leetcode.com/u/username"
                              className="mt-1 h-9 font-mono text-xs"
                            />
                          </div>

                          <div>
                            <Label className="text-xs">HackerRank Profile URL *</Label>
                            <Input
                              value={hackerrankUrl}
                              disabled={!canSubmitLiveForm}
                              onChange={(e) => setHackerrankUrl(e.target.value)}
                              placeholder="https://www.hackerrank.com/profile/username"
                              className="mt-1 h-9 font-mono text-xs"
                            />
                          </div>

                          <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
                            <input
                              type="checkbox"
                              checked={applyDeclaration}
                              disabled={!canSubmitLiveForm}
                              onChange={(e) => setApplyDeclaration(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span className="text-[11px] text-muted-foreground">
                              I confirm that the above coding profile URLs belong to me and understand the
                              submission locks upon confirmation.
                            </span>
                          </label>
                        </>
                      ) : (
                        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] text-amber-800 dark:text-amber-300">
                          Submitting <strong>No, Opt Out</strong> marks your LEAP status as{" "}
                          <strong>NOT_WILLING</strong> and locks LEAP activities, training programmes, and mock tests.
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="submit"
                          disabled={!canSubmitLiveForm || liveSubmitting}
                          className="text-xs"
                        >
                          {liveSubmitting ? "Submitting..." : "Submit LEAP Application"}
                        </Button>
                        {liveApp?.isLocked && (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setModWilling(liveApp.fields.willing);
                              setModLeetcode(liveApp.fields.leetcodeUrl);
                              setModHackerrank(liveApp.fields.hackerrankUrl);
                              setModFieldsSelected(["leetcodeUrl"]);
                              setModReason("");
                              setModModalOpen(true);
                            }}
                            className="gap-1.5 text-xs"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Request Modification
                          </Button>
                        )}
                      </div>
                    </form>
                  </CardContent>
                </Card>

                <Card className="lg:col-span-6">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">
                      Modification Requests &amp; Governance Audit
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {!liveApp ? (
                      <EmptyState
                        title="No LEAP submission yet"
                        description="Complete the enrollment form when a window is open to record your decision and coding profiles."
                      />
                    ) : (
                      <>
                        {liveApp.modificationRequests.length > 0 && (
                          <div className="space-y-2.5">
                            {liveApp.modificationRequests.map((m) => (
                              <LeapModificationRequestCard key={m.id} req={m} />
                            ))}
                          </div>
                        )}
                        <LeapApplicationHistoryList history={liveApp.history} />
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="activities" className="space-y-4">
              {!isEnrolledInLeap && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="space-y-1">
                    <div className="font-semibold text-foreground">Enrolled LEAP Students Only</div>
                    <p className="text-muted-foreground">{enrollmentGateReason}</p>
                  </div>
                </div>
              )}
              {liveActivities.length === 0 ? (
                <EmptyState
                  icon={Calendar}
                  title="No LEAP activities scheduled yet"
                  description="LEAP events, workshops, and bootcamps published by your Mentor or Admin will appear here."
                />
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {liveActivities.map((act) => {
                    const win = liveWindows.find((w) => w.id === act.windowId);
                    const winStatus = win ? computeRegistrationWindowStatus(win, nowMs) : "CLOSED";
                    return (
                      <Card key={act.id}>
                        <CardContent className="space-y-2.5 p-4 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge variant="outline" className="font-mono text-[10px]">
                                {act.activityType}
                              </Badge>
                              <span className="text-sm font-semibold text-foreground">
                                {act.title}
                              </span>
                            </div>
                            {win && <LeapWindowStatusBadge windowItem={win} nowMs={nowMs} />}
                          </div>
                          <p className="text-muted-foreground">
                            {formatDatesInTextDDMMYYYY(act.dateLabel)} · {act.venue}
                          </p>
                          {act.description && (
                            <p className="text-[11px] text-muted-foreground">{act.description}</p>
                          )}
                          {win && <LeapWindowTimingSummary windowItem={win} nowMs={nowMs} />}
                          <div className="pt-1">
                            {act.registered ? (
                              <Badge variant="success" className="gap-1 text-[10px]">
                                <CheckCircle2 className="h-3 w-3" />
                                Registered
                              </Badge>
                            ) : !isEnrolledInLeap ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled
                                className="h-8 gap-1 text-xs"
                              >
                                <Lock className="h-3 w-3" />
                                Enrolled LEAP Students Only
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                disabled={liveSubmitting || winStatus !== "OPEN"}
                                onClick={() =>
                                  void handleLiveRegisterActivity(
                                    act.windowId,
                                    act.activityCode,
                                    act.title
                                  )
                                }
                                className="h-8 text-xs"
                              >
                                {winStatus === "OPEN"
                                  ? liveSubmitting
                                    ? "Registering..."
                                    : "Register for Event"
                                  : winStatus === "UPCOMING"
                                    ? "Opens Soon"
                                    : "Registration Closed"}
                              </Button>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </TabsContent>

            <TabsContent value="programmes" className="space-y-5">
              {!isEnrolledInLeap ? (
                <Card>
                  <CardContent className="p-6">
                    <EmptyState
                      icon={Lock}
                      title="LEAP Training & Mock Tests Locked"
                      description={enrollmentGateReason}
                      actionLabel="Go to Enrollment & Governance"
                      onAction={() => setActiveTab("overview")}
                    />
                  </CardContent>
                </Card>
              ) : !liveModulesAvailable ? (
                <EmptyState
                  icon={BookMarked}
                  title="LEAP Programmes, Sessions & Mock Tests Unavailable"
                  description="Cohort training tracks, LEAP session attendance, and mock assessments are not configured yet."
                />
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <KpiCard
                      label="LEAP Attendance"
                      value={liveAttendancePct !== null ? `${liveAttendancePct.toFixed(1)}%` : "—"}
                      subtext={`${livePresentSessions.length} / ${liveConductedSessions.length} conducted session(s)`}
                      icon={Users}
                    />
                    <KpiCard
                      label="Training Programmes"
                      value={`${liveProgrammes.length}`}
                      subtext="Active batch tracks"
                      icon={BookMarked}
                    />
                    <KpiCard
                      label="Mock Assessments"
                      value={`${liveMockTests.length}`}
                      subtext={`${liveMockTests.filter((t) => t.status === "PUBLISHED" || t.status === "COMPLETED").length} published`}
                      icon={FileSpreadsheet}
                    />
                  </div>

                  {(() => {
                    const { groups, unlinkedSessions } = groupLeapSessionsByProgramme(
                      liveProgrammes,
                      liveSessions
                    );
                    const visibleGroups =
                      selectedProgrammeId === "ALL"
                        ? groups
                        : groups.filter((g) => g.programme.id === selectedProgrammeId);
                    const registeredActivityCount = liveActivities.filter((a) => a.registered).length;

                    const renderStudentSessionsTable = (rows: typeof liveSessions) => (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Session</TableHead>
                            <TableHead>Track</TableHead>
                            <TableHead>Topic</TableHead>
                            <TableHead>Schedule</TableHead>
                            <TableHead className="text-center">Session State</TableHead>
                            <TableHead className="text-center">Your Attendance</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {rows.map((sess) => (
                            <TableRow key={sess.id}>
                              <TableCell className="font-mono text-xs font-semibold">
                                #{sess.sessionNumber}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {sess.track}
                              </TableCell>
                              <TableCell className="text-xs font-medium text-foreground">
                                {sess.title}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {formatDatesInTextDDMMYYYY(sess.dateLabel)} · {sess.timeLabel}
                              </TableCell>
                              <TableCell className="text-center">
                                <Badge
                                  variant={
                                    sess.status === "CONDUCTED"
                                      ? "success"
                                      : sess.status === "SUSPENDED" || sess.status === "CANCELLED"
                                        ? "outline"
                                        : "warning"
                                  }
                                  className="text-[10px]"
                                >
                                  {sess.status}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-center">
                                {sess.attendance ? (
                                  <Badge
                                    variant={
                                      sess.attendance === "PRESENT" ? "success" : "destructive"
                                    }
                                    className="text-[10px]"
                                  >
                                    {sess.attendance}
                                  </Badge>
                                ) : (
                                  <span className="text-[11px] text-muted-foreground">—</span>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    );

                    return (
                      <div className="space-y-4">
                        {liveProgrammes.length > 0 && (
                          <div className="space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-foreground">
                                Training Programmes &amp; Your Registration ({liveApp?.enrollmentDecision ?? "PENDING"} · {registeredActivityCount} event reg)
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={selectedProgrammeId === "ALL" ? "default" : "outline"}
                                  className="h-7 text-[11px]"
                                  onClick={() => setSelectedProgrammeId("ALL")}
                                >
                                  All Programmes ({liveProgrammes.length})
                                </Button>
                                {liveProgrammes.map((p) => (
                                  <Button
                                    key={`stu-chip-${p.id}`}
                                    type="button"
                                    size="sm"
                                    variant={selectedProgrammeId === p.id ? "default" : "outline"}
                                    className="h-7 text-[11px]"
                                    onClick={() =>
                                      setSelectedProgrammeId((prev) => (prev === p.id ? "ALL" : p.id))
                                    }
                                  >
                                    {p.title}
                                  </Button>
                                ))}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                              {liveProgrammes.map((p) => {
                                const selected = selectedProgrammeId === p.id;
                                return (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onClick={() =>
                                      setSelectedProgrammeId((prev) => (prev === p.id ? "ALL" : p.id))
                                    }
                                    className={`rounded-xl border p-4 text-left text-xs transition-all ${
                                      selected
                                        ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                                        : "border-border bg-card hover:border-primary/40"
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <Badge variant="outline" className="text-[10px]">
                                        {p.category}
                                      </Badge>
                                      <Badge variant={p.status === "Enrolled" ? "success" : "secondary"} className="text-[10px]">
                                        {p.status}
                                      </Badge>
                                    </div>
                                    <div className="mt-1.5 font-semibold text-foreground">{p.title}</div>
                                    <div className="text-muted-foreground">
                                      Coordinator: {p.coordinator} · {p.sessionsCount} session(s)
                                    </div>
                                    <div className="mt-1 text-[10px] font-medium text-primary">
                                      {selected ? "Selected — showing sessions below" : "Click to view sessions under this programme"}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {liveProgrammes.length === 0 && liveSessions.length === 0 ? (
                          <Card>
                            <CardContent className="px-6 py-4">
                              <EmptyState
                                title="No LEAP training sessions scheduled yet"
                                description="Scheduled LEAP programmes, sessions, and your marked attendance will appear here."
                              />
                            </CardContent>
                          </Card>
                        ) : (
                          <>
                            {visibleGroups.map(({ programme, sessions: progSessions }) => (
                              <Card key={`stu-group-${programme.id}`}>
                                <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
                                  <div>
                                    <CardTitle className="text-base">
                                      {programme.title} — Sessions ({progSessions.length})
                                    </CardTitle>
                                    <p className="text-[11px] text-muted-foreground">
                                      {programme.category} · Coordinator: {programme.coordinator} · Enrollment:{" "}
                                      {liveApp?.enrollmentDecision ?? "PENDING"}
                                    </p>
                                  </div>
                                  <Badge variant="outline" className="text-[10px]">
                                    {programme.status}
                                  </Badge>
                                </CardHeader>
                                <CardContent className="px-0 pb-2">
                                  {progSessions.length === 0 ? (
                                    <div className="px-6 py-4 text-xs text-muted-foreground">
                                      No sessions scheduled under this programme yet.
                                    </div>
                                  ) : (
                                    renderStudentSessionsTable(progSessions)
                                  )}
                                </CardContent>
                              </Card>
                            ))}

                            {selectedProgrammeId === "ALL" && unlinkedSessions.length > 0 && (
                              <Card>
                                <CardHeader className="pb-2">
                                  <CardTitle className="text-base">
                                    Other LEAP Training Sessions &amp; Attendance ({unlinkedSessions.length})
                                  </CardTitle>
                                </CardHeader>
                                <CardContent className="px-0 pb-2">
                                  {renderStudentSessionsTable(unlinkedSessions)}
                                </CardContent>
                              </Card>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })()}

                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">
                        LEAP Mock Assessments ({liveMockTests.length})
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {liveMockTests.length === 0 ? (
                        <EmptyState
                          title="No mock assessments scheduled yet"
                          description="Mock assessments created by your Mentor or Admin will appear here."
                        />
                      ) : (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                          {liveMockTests.map((t) => (
                            <div
                              key={t.id}
                              className="space-y-2 rounded-xl border border-border p-3.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-foreground">{t.title}</span>
                                <Badge
                                  variant={
                                    t.status === "PUBLISHED" || t.status === "COMPLETED"
                                      ? "success"
                                      : t.status === "ABSENT"
                                        ? "destructive"
                                        : "warning"
                                  }
                                  className="text-[10px]"
                                >
                                  {t.status}
                                </Badge>
                              </div>
                              <div className="text-muted-foreground">
                                {formatDatesInTextDDMMYYYY(t.dateLabel)} · {t.duration} · Max {t.maxMarks}
                              </div>
                              <div className="font-mono text-sm font-bold text-primary">
                                {t.status === "ABSENT"
                                  ? "Absent"
                                  : t.scoredMarks !== null
                                    ? `${t.scoredMarks} / ${t.maxMarks}`
                                    : "Pending"}
                              </div>
                              {t.remarks && (
                                <div className="text-[11px] text-muted-foreground">{t.remarks}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </>
              )}
            </TabsContent>
          </Tabs>

          <Dialog
            open={modModalOpen}
            onOpenChange={setModModalOpen}
            title="Request LEAP Application Modification"
            description="Select fields to modify and explain why unlocking is needed."
            footer={
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => setModModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" form="live-leap-mod-form" size="sm" disabled={liveSubmitting}>
                  {liveSubmitting ? "Sending..." : "Submit Request"}
                </Button>
              </>
            }
          >
            <form id="live-leap-mod-form" onSubmit={handleLiveModSubmit} className="space-y-3 text-xs">
              <div className="flex flex-wrap gap-3">
                {(["willing", "leetcodeUrl", "hackerrankUrl"] as LeapEditableField[]).map((f) => (
                  <label key={f} className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={modFieldsSelected.includes(f)}
                      onChange={() => toggleModField(f)}
                    />
                    <span>{f}</span>
                  </label>
                ))}
              </div>
              {modFieldsSelected.includes("willing") && (
                <div>
                  <Label className="text-xs">Requested LEAP Willingness</Label>
                  <div className="mt-1.5 flex gap-3">
                    {(["YES", "NO"] as const).map((opt) => (
                      <label key={opt} className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="live-mod-willing"
                          checked={modWilling === opt}
                          onChange={() => setModWilling(opt)}
                        />
                        <span>{opt === "YES" ? "Yes, Willing" : "No, Opt Out"}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {modFieldsSelected.includes("leetcodeUrl") && (
                <div>
                  <Label className="text-xs">New LeetCode URL</Label>
                  <Input
                    value={modLeetcode}
                    onChange={(e) => setModLeetcode(e.target.value)}
                    className="mt-1 h-8 font-mono text-xs"
                  />
                </div>
              )}
              {modFieldsSelected.includes("hackerrankUrl") && (
                <div>
                  <Label className="text-xs">New HackerRank URL</Label>
                  <Input
                    value={modHackerrank}
                    onChange={(e) => setModHackerrank(e.target.value)}
                    className="mt-1 h-8 font-mono text-xs"
                  />
                </div>
              )}
              <div>
                <Label className="text-xs">Reason *</Label>
                <Textarea
                  value={modReason}
                  onChange={(e) => setModReason(e.target.value)}
                  className="mt-1 text-xs"
                  rows={3}
                  required
                />
              </div>
            </form>
          </Dialog>
        </div>
      </AppShell>
    );
  }

  if (loading || !data) {
    return (
      <AppShell title="LEAP Placement">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="LEAP Placement">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  const isFieldEditable = (field: LeapEditableField): boolean => {
    if (!appRecord.isLocked && appRecord.lifecycleState === "DRAFT") return true;
    if (
      appRecord.lifecycleState === "APPROVED" &&
      appRecord.editableFieldsUnlocked.includes(field)
    ) {
      return true;
    }
    return false;
  };

  const canModifyCodingDirectly =
    isFieldEditable("leetcodeUrl") && isFieldEditable("hackerrankUrl");
  const isApprovedModificationMode =
    appRecord.lifecycleState === "APPROVED" &&
    appRecord.editableFieldsUnlocked.length > 0;
  const canSubmitApplicationForm =
    (!appRecord.isLocked && appRecord.lifecycleState === "DRAFT") ||
    isApprovedModificationMode;

  const isMemberActive = isStudentEnrolledInLeap(appRecord);
  const previewGateReason = getLeapEnrollmentGateReason(appRecord);

  const handleApplyProgramme = (id: string, title: string) => {
    if (!canMutate) {
      showToast("LEAP programme actions are disabled in Read-only Preview.", "err");
      return;
    }
    if (!isMemberActive) {
      showToast(previewGateReason, "err");
      return;
    }
    if (registeredProgIds.includes(id)) return;
    setRegisteredProgIds((prev) => [...prev, id]);
    showToast(`Enrolled interest for "${title}" — Pending Mentor confirmation.`);
  };

  const handleVerifyMentor = () => {
    if (!canMutate) {
      showToast("Mentor verification is disabled in Read-only Preview.", "err");
      return;
    }
    const clean = applyMentorId.trim().toUpperCase();
    if (!clean || !clean.startsWith("MTR-")) {
      setMentorVerified(false);
      showToast("Enter a valid Mentor ID (e.g. MTR-CSE-014) before verifying.", "err");
      return;
    }
    setMentorVerified(true);
    showToast(`Verified Mentor ID ${clean} (${MOCK_PROFILE.mentorName}).`);
  };

  const buildCurrentSnapshot = (): LeapApplicationFieldsSnapshot => ({
    willing,
    mentorId: applyMentorId.trim(),
    mentorName: MOCK_PROFILE.mentorName,
    leetcodeUrl: leetcodeUrl.trim(),
    hackerrankUrl: hackerrankUrl.trim(),
  });

  const handleSaveDraft = () => {
    if (!canMutate) {
      showToast("LEAP draft saves are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      leapGovernanceService.saveStudentDraft({
        studentRoll,
        studentName,
        batchNo: MOCK_PROFILE.batchNo,
        fields: buildCurrentSnapshot(),
        declarationAccepted: applyDeclaration,
      });
      showToast("LEAP draft saved locally.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not save draft.", "err");
    }
  };

  const handleSubmitLeapApplication = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("LEAP application submission is disabled in Read-only Preview until live LEAP RPC wiring is active.", "err");
      return;
    }
    if (!enrollmentWindow) {
      showToast("No registration window configured.", "err");
      return;
    }
    if (!mentorVerified) {
      showToast("Please verify your assigned Mentor ID first.", "err");
      return;
    }
    try {
      const updated = leapGovernanceService.submitStudentApplication({
        studentRoll,
        studentName,
        batchNo: MOCK_PROFILE.batchNo,
        windowId: enrollmentWindow.id,
        fields: buildCurrentSnapshot(),
        declarationAccepted: applyDeclaration,
      });
      showToast(
        isApprovedModificationMode
          ? `Approved changes saved and application re-LOCKED (${updated.lifecycleState}).`
          : `LEAP application submitted and LOCKED (${updated.enrollmentDecision}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Submission blocked.", "err");
    }
  };

  const handleOpenModRequestModal = () => {
    if (!canMutate) {
      showToast("LEAP modification requests are disabled in Read-only Preview.", "err");
      return;
    }
    setModWilling(appRecord.fields.willing);
    setModMentorId(appRecord.fields.mentorId);
    setModLeetcode(appRecord.fields.leetcodeUrl);
    setModHackerrank(appRecord.fields.hackerrankUrl);
    setModFieldsSelected(["leetcodeUrl"]);
    setModReason("");
    setModModalOpen(true);
  };

  const toggleModField = (f: LeapEditableField) => {
    setModFieldsSelected((prev) =>
      prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]
    );
  };

  const handleSubmitModRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("LEAP modification requests are disabled in Read-only Preview.", "err");
      return;
    }
    const requestedChanges: Partial<LeapApplicationFieldsSnapshot> = {};
    if (modFieldsSelected.includes("willing")) requestedChanges.willing = modWilling;
    if (modFieldsSelected.includes("mentorId")) requestedChanges.mentorId = modMentorId.trim();
    if (modFieldsSelected.includes("leetcodeUrl"))
      requestedChanges.leetcodeUrl = modLeetcode.trim();
    if (modFieldsSelected.includes("hackerrankUrl"))
      requestedChanges.hackerrankUrl = modHackerrank.trim();

    try {
      leapGovernanceService.requestModification({
        studentRoll,
        reason: modReason,
        requestedChanges,
        allowedFields: modFieldsSelected,
      });
      setModModalOpen(false);
      showToast(
        "Modification request sent to your assigned Mentor. Original submitted application remains locked until approved."
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Request failed.", "err");
    }
  };

  const handleUpdateCodingProfiles = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("LEAP coding profile updates are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      if (!validateCodingUrlStrict(leetcodeUrl, "leetcode.com", true)) {
        showToast("Invalid LeetCode URL. Must start with https://leetcode.com/...", "err");
        return;
      }
      if (!validateCodingUrlStrict(hackerrankUrl, "hackerrank.com", true)) {
        showToast("Invalid HackerRank URL. Must start with https://www.hackerrank.com/...", "err");
        return;
      }
      leapGovernanceService.updateStudentCodingProfiles({
        studentRoll,
        leetcodeUrl,
        hackerrankUrl,
      });
      showToast("Updated LEAP coding profile URLs and re-locked application.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Coding profile update blocked.", "err");
    }
  };

  const handleRegisterActivity = (id: string) => {
    if (!canMutate) {
      showToast("LEAP activity registrations are disabled in Read-only Preview.", "err");
      return;
    }
    if (!isMemberActive) {
      showToast(previewGateReason, "err");
      return;
    }
    try {
      leapGovernanceService.registerForActivity({
        activityId: id,
        studentRoll,
      });
      showToast("Registered for LEAP activity.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Registration closed.", "err");
    }
  };

  const confirmCancelActivity = () => {
    if (!cancelActivityId) return;
    if (!canMutate) {
      showToast("LEAP activity cancellations are disabled in Read-only Preview.", "err");
      setCancelActivityId(null);
      return;
    }
    try {
      leapGovernanceService.cancelActivityRegistration({
        activityId: cancelActivityId,
        studentRoll,
      });
      setCancelActivityId(null);
      showToast("Cancelled activity registration.");
    } catch (err) {
      setCancelActivityId(null);
      showToast(err instanceof Error ? err.message : "Cancellation blocked after deadline.", "err");
    }
  };

  // Chronological test scores for leap_progress.php chart
  const testProgressData = data.tests
    .filter((t) => t.scoredMarks !== null)
    .map((t) => ({
      name: t.title.split(" ").slice(0, 3).join(" "),
      scorePct: Math.round(((t.scoredMarks ?? 0) / t.maxMarks) * 100),
      marks: `${t.scoredMarks}/${t.maxMarks}`,
    }));

  const conductedCount = data.sessions.filter((s) => s.status === "CONDUCTED").length;
  const presentCount = data.sessions.filter(
    (s) => s.status === "CONDUCTED" && s.attendance === "PRESENT"
  ).length;
  const attendancePct =
    conductedCount > 0 ? ((presentCount / conductedCount) * 100).toFixed(1) : "0.0";

  const activitiesWithWindow = govSnap.activities.map((act) => {
    const win = govSnap.windows.find((w) => w.id === act.windowId);
    const status = win ? computeRegistrationWindowStatus(win, nowMs) : "CLOSED";
    const registered = act.registeredRolls.includes(studentRoll.toUpperCase());
    return { ...act, win, windowStatus: status, registered };
  });

  return (
    <AppShell
      title="LEAP Placement"
      subtitle="Application, Announcements, Activities, Training, Tests, Progress & Coding Profiles · Mock Preview"
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "LEAP Placement" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="LEAP Placement Preview" />
        )}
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
              <img
                src="/assets/branding/LEAP.png"
                alt="LEAP Placement Series Logo"
                className="h-12 w-16 shrink-0 rounded-xl border border-border/70 bg-white object-contain p-1 shadow-xs"
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-foreground">
                    LEAP Placement Readiness Series
                  </h2>
                  <Badge variant="warning" className="font-mono">
                    PACC · {data.tier}
                  </Badge>
                  <Badge
                    variant={
                      appRecord.enrollmentDecision === "ACCEPTED"
                        ? "success"
                        : appRecord.enrollmentDecision === "PENDING"
                          ? "warning"
                          : appRecord.enrollmentDecision === "REJECTED"
                            ? "destructive"
                            : "outline"
                    }
                    className="font-mono text-[10px]"
                  >
                    {appRecord.enrollmentDecision === "ACCEPTED"
                      ? "APPROVED MEMBER"
                      : appRecord.enrollmentDecision}
                  </Badge>
                  <LeapLifecycleBadge
                    state={appRecord.lifecycleState}
                    isLocked={appRecord.isLocked}
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Mentor: {MOCK_PROFILE.mentorName} ({MOCK_PROFILE.mentorId}) &middot; Cohort:{" "}
                  {MOCK_PROFILE.batchNo}
                </p>
                {enrollmentWindow && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-1.5">
                    <span className="text-[11px] font-semibold text-foreground">
                      Enrollment Window:
                    </span>
                    <LeapWindowStatusBadge windowItem={enrollmentWindow} nowMs={nowMs} />
                    <LeapWindowTimingSummary windowItem={enrollmentWindow} nowMs={nowMs} />
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setActiveTab("apply")}
              >
                Application Status
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setActiveTab("coding")}
              >
                Edit Coding Profiles
              </Button>
            </div>
          </CardContent>
        </Card>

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

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="PACC Tier"
            value={data.tier}
            subtext="Mentor-verified placement band"
            badgeText={appRecord.lifecycleState}
            badgeTone={appRecord.enrollmentDecision === "ACCEPTED" ? "positive" : "neutral"}
            icon={Award}
          />
          <KpiCard
            label="Training Attendance"
            value={`${attendancePct}%`}
            subtext={`${presentCount}/${conductedCount} conducted (suspended excl.)`}
            badgeText="Live Computed"
            badgeTone="positive"
            icon={Users}
          />
          <KpiCard
            label="Mock Assessment Avg"
            value="83.5%"
            subtext="2 published results"
            badgeText="Completed"
            badgeTone="positive"
            icon={FileSpreadsheet}
          />
          <KpiCard
            label="Registered Activities"
            value={String(activitiesWithWindow.filter((a) => a.registered).length)}
            subtext={`${activitiesWithWindow.length} total cohort events`}
            badgeText="Cohort"
            badgeTone="neutral"
            icon={Calendar}
          />
        </section>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="overview">Overview &amp; Notices</TabsTrigger>
            <TabsTrigger value="apply">Apply / Status</TabsTrigger>
            <TabsTrigger value="activities">Activities ({activitiesWithWindow.length})</TabsTrigger>
            <TabsTrigger value="training">Training &amp; Sessions</TabsTrigger>
            <TabsTrigger value="tests">Tests &amp; Results</TabsTrigger>
            <TabsTrigger value="progress">Progress &amp; Charts</TabsTrigger>
            <TabsTrigger value="coding">Coding Profiles</TabsTrigger>
          </TabsList>

          {/* 1. Overview & Announcements (leap.php + leap_announcements.php) */}
          <TabsContent value="overview" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Bell className="h-4 w-4 text-primary" />
                  LEAP Cohort Announcements
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {INITIAL_LEAP_ANNOUNCEMENTS.map((ann) => (
                  <div
                    key={ann.id}
                    className="rounded-xl border border-border bg-muted/20 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{ann.title}</span>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {ann.category}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {ann.postedAt}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{ann.message}</p>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookMarked className="h-4 w-4 text-primary" />
                  Learning Resources &amp; Shortcuts
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.resources.map((res) => (
                  <div key={res.id} className="rounded-xl border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-foreground">{res.title}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {res.format}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{res.topic}</p>
                    <p className="mt-1.5 text-[11px] text-primary">
                      <ShieldCheck className="mr-1 inline h-3 w-3" />
                      Updated {formatDatesInTextDDMMYYYY(res.updatedAt)}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 2. Apply / Status (Enforces Registration Window + Application Lock + Modification Approval) */}
          <TabsContent value="apply" className="space-y-5">
            {enrollmentWindow && (
              <Card>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-foreground">
                        {enrollmentWindow.title}
                      </span>
                      <LeapWindowStatusBadge windowItem={enrollmentWindow} nowMs={nowMs} />
                    </div>
                    <div className="mt-1">
                      <LeapWindowTimingSummary windowItem={enrollmentWindow} nowMs={nowMs} />
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {enrollmentWindowStatus === "OPEN"
                      ? "Submissions permitted until deadline expires."
                      : "Submissions & status updates are blocked by deadline rule."}
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <UserCheck className="h-4 w-4 text-primary" />
                  LEAP Programme Application &amp; Willingness Declaration
                </CardTitle>
                <LeapLifecycleBadge
                  state={appRecord.lifecycleState}
                  isLocked={appRecord.isLocked}
                />
              </CardHeader>
              <CardContent className="space-y-5">
                {appRecord.isLocked && (
                  <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300">
                        <Lock className="h-4 w-4" />
                        Application Locked After Submission
                      </div>
                      <p className="text-foreground/85">
                        Direct editing, replacement, or withdrawal is disabled. To update
                        willingness, Mentor ID, or coding profile URLs, request Mentor
                        modification approval.
                      </p>
                      {appRecord.mentorRemarks && (
                        <p className="font-medium text-foreground">
                          Latest Mentor Decision Remarks ({appRecord.reviewedByMentorId}):{" "}
                          {appRecord.mentorRemarks}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canMutate || appRecord.lifecycleState === "MODIFICATION_REQUESTED"}
                      onClick={handleOpenModRequestModal}
                      className="shrink-0 gap-1.5"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {appRecord.lifecycleState === "MODIFICATION_REQUESTED"
                        ? "Modification Pending"
                        : "Request Modification"}
                    </Button>
                  </div>
                )}

                {isApprovedModificationMode && (
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                      <ShieldCheck className="h-4 w-4" />
                      Modification Approved by Mentor ({appRecord.reviewedByMentorId})
                    </div>
                    <p className="mt-1 text-foreground">
                      Unlocked fields:{" "}
                      <strong className="font-mono">
                        {appRecord.editableFieldsUnlocked.join(", ")}
                      </strong>
                      . Update only the approved fields below and click{" "}
                      <strong>Submit Approved Changes &amp; Re-Lock</strong>.
                    </p>
                  </div>
                )}

                <form onSubmit={handleSubmitLeapApplication} className="space-y-5">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="leapWilling" className="text-xs">
                        Placement &amp; Training Willingness
                      </Label>
                      <select
                        id="leapWilling"
                        value={willing}
                        disabled={!isFieldEditable("willing")}
                        onChange={(e) => setWilling(e.target.value as "YES" | "NO")}
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs disabled:cursor-not-allowed disabled:opacity-65"
                      >
                        <option value="YES">Yes — Willing to Join &amp; Commit Attendance</option>
                        <option value="NO">No — Opt Out (Higher Studies / Own Placement)</option>
                      </select>
                    </div>

                    <div>
                      <Label htmlFor="leapMentorId" className="text-xs">
                        Verify Assigned Mentor ID
                      </Label>
                      <div className="mt-1 flex gap-2">
                        <Input
                          id="leapMentorId"
                          value={applyMentorId}
                          disabled={!isFieldEditable("mentorId")}
                          onChange={(e) => {
                            setApplyMentorId(e.target.value);
                            setMentorVerified(false);
                          }}
                          placeholder="MTR-CSE-014"
                          className="h-9 font-mono text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canMutate || !isFieldEditable("mentorId")}
                          onClick={handleVerifyMentor}
                        >
                          Verify ID
                        </Button>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {mentorVerified
                          ? `Verified: ${MOCK_PROFILE.mentorName} (${MOCK_PROFILE.department})`
                          : "Click Verify ID to confirm mentor assignment."}
                      </p>
                    </div>
                  </div>

                  {willing === "YES" && (
                    <>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="applyLeetcode" className="text-xs">
                            LeetCode Profile URL (Required)
                          </Label>
                          <Input
                            id="applyLeetcode"
                            value={leetcodeUrl}
                            disabled={!isFieldEditable("leetcodeUrl")}
                            onChange={(e) => setLeetcodeUrl(e.target.value)}
                            placeholder="https://leetcode.com/u/username"
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                        <div>
                          <Label htmlFor="applyHackerrank" className="text-xs">
                            HackerRank Profile URL (Required)
                          </Label>
                          <Input
                            id="applyHackerrank"
                            value={hackerrankUrl}
                            disabled={!isFieldEditable("hackerrankUrl")}
                            onChange={(e) => setHackerrankUrl(e.target.value)}
                            placeholder="https://www.hackerrank.com/profile/username"
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3 text-xs">
                        <input
                          type="checkbox"
                          checked={applyDeclaration}
                          disabled={!canSubmitApplicationForm}
                          onChange={(e) => setApplyDeclaration(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-border"
                        />
                        <span>
                          I commit to attending all scheduled LEAP training sessions, mock tests,
                          and maintaining accurate coding profiles.
                        </span>
                      </label>
                    </>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                    <div className="text-xs text-muted-foreground">
                      Enrollment Decision:{" "}
                      <strong className="font-mono text-foreground">
                        {appRecord.enrollmentDecision}
                      </strong>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!appRecord.isLocked && appRecord.lifecycleState === "DRAFT" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canMutate}
                          onClick={handleSaveDraft}
                        >
                          Save Draft
                        </Button>
                      )}
                      {canSubmitApplicationForm && (
                        <Button
                          type="submit"
                          size="sm"
                          disabled={!canMutate || enrollmentWindowStatus !== "OPEN"}
                        >
                          {isApprovedModificationMode
                            ? "Submit Approved Changes & Re-Lock"
                            : "Submit & Lock Application"}
                        </Button>
                      )}
                    </div>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Modification Requests & Immutable Audit History */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Modification Requests ({appRecord.modificationRequests.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {appRecord.modificationRequests.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No modification requests submitted yet. Once locked, use &ldquo;Request
                      Modification&rdquo; above if changes are required.
                    </p>
                  ) : (
                    appRecord.modificationRequests.map((req) => (
                      <LeapModificationRequestCard key={req.id} req={req} />
                    ))
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Application Submission &amp; Audit History ({appRecord.history.length})
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <LeapApplicationHistoryList history={appRecord.history} />
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* 3. Activities & Registration (Strict Deadline Enforcement) */}
          <TabsContent value="activities" className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {activitiesWithWindow.map((act) => {
              const isOpen = act.windowStatus === "OPEN";
              return (
                <Card key={act.id} className="flex flex-col justify-between">
                  <CardContent className="flex flex-1 flex-col justify-between gap-4 p-5">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {act.type}
                        </Badge>
                        <div className="flex items-center gap-1.5">
                          {act.win && (
                            <LeapWindowStatusBadge windowItem={act.win} nowMs={nowMs} />
                          )}
                          {act.registered && (
                            <Badge variant="success" className="text-[10px]">
                              Registered
                            </Badge>
                          )}
                        </div>
                      </div>
                      <h3 className="mt-2.5 font-display text-base font-bold text-foreground">
                        {act.title}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {act.dateLabel} &middot; {act.venue}
                      </p>
                      <p className="mt-2 text-xs text-foreground/85">{act.description}</p>
                      {act.win && (
                        <div className="mt-3 rounded-lg border border-border/70 bg-muted/25 p-2.5">
                          <LeapWindowTimingSummary windowItem={act.win} nowMs={nowMs} />
                        </div>
                      )}
                    </div>
                    {!isMemberActive ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled
                        className="w-full gap-1.5 text-xs"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        Enrolled LEAP Students Only
                      </Button>
                    ) : act.registered ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!isOpen}
                        onClick={() => setCancelActivityId(act.id)}
                        className="w-full gap-1.5 text-xs text-destructive hover:text-destructive disabled:opacity-60"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        {isOpen
                          ? "Cancel Registration"
                          : "Status Locked (Registration Closed)"}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        disabled={!isOpen}
                        onClick={() => handleRegisterActivity(act.id)}
                        className="w-full text-xs"
                      >
                        {act.windowStatus === "UPCOMING"
                          ? "Opens Soon (UPCOMING)"
                          : act.windowStatus === "CLOSED"
                            ? "Registration CLOSED"
                            : "Register Now"}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </TabsContent>

          {/* 4. Training & Sessions (leap_training.php) */}
          <TabsContent value="training" className="space-y-5">
            {!isMemberActive && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Active LEAP Membership required (`ACCEPTED` by Mentor) to enroll or log live
                  sessions. Current enrollment decision:{" "}
                  <strong className="font-mono">{appRecord.enrollmentDecision}</strong>.
                </span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {data.programmes.map((prog) => {
                const pendingReg = registeredProgIds.includes(prog.id);
                const isPicked = selectedProgrammeId === prog.id;
                return (
                  <Card
                    key={prog.id}
                    className={`flex flex-col justify-between transition-all ${
                      isPicked ? "border-primary ring-1 ring-primary/30" : ""
                    }`}
                  >
                    <CardContent className="flex flex-1 flex-col justify-between gap-4 p-5">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="outline" className="text-[10px]">
                            {prog.category}
                          </Badge>
                          <Badge
                            variant={
                              prog.status === "Completed" || prog.status === "Enrolled"
                                ? "success"
                                : pendingReg
                                  ? "warning"
                                  : "default"
                            }
                            className="text-[10px]"
                          >
                            {pendingReg ? "Enrolled (Mock)" : prog.status}
                          </Badge>
                        </div>
                        <h3 className="mt-2.5 font-display text-base font-bold text-foreground">
                          {prog.title}
                        </h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Coordinator: {prog.coordinator} &middot; {prog.sessionsCount} sessions
                        </p>
                        <p className="mt-2 font-mono text-[11px] text-primary">{prog.eligibility}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={isPicked ? "default" : "outline"}
                          className="flex-1 text-xs"
                          onClick={() =>
                            setSelectedProgrammeId((prev) => (prev === prog.id ? "ALL" : prog.id))
                          }
                        >
                          {isPicked ? "Showing Sessions" : "View Sessions"}
                        </Button>
                        {isMemberActive && prog.status === "Available" && !pendingReg && (
                          <Button
                            type="button"
                            size="sm"
                            className="flex-1 text-xs"
                            onClick={() => handleApplyProgramme(prog.id, prog.title)}
                          >
                            Enroll in Programme
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            {(() => {
              const { groups, unlinkedSessions } = groupLeapSessionsByProgramme(
                data.programmes,
                data.sessions
              );
              const filteredSessions =
                selectedProgrammeId === "ALL"
                  ? [...groups.flatMap((g) => g.sessions), ...unlinkedSessions]
                  : groups.find((g) => g.programme.id === selectedProgrammeId)?.sessions ?? [];
              const selectedProg = data.programmes.find((p) => p.id === selectedProgrammeId);

              return (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  {selectedProg
                    ? `${selectedProg.title} — Sessions & Attendance History`
                    : "Training Sessions & Attendance History"}
                </CardTitle>
                <div className="flex items-center gap-2">
                  {selectedProg && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setSelectedProgrammeId("ALL")}
                    >
                      Show All
                    </Button>
                  )}
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {presentCount} / {conductedCount} PRESENT
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Session</TableHead>
                      <TableHead>Track</TableHead>
                      <TableHead>Topic</TableHead>
                      <TableHead>Schedule</TableHead>
                      <TableHead className="text-center">Session State</TableHead>
                      <TableHead className="text-center">Attendance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredSessions.map((sess) => (
                      <TableRow key={sess.id}>
                        <TableCell className="font-mono text-xs font-semibold">
                          #{sess.sessionNumber}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {sess.track}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs font-medium text-foreground">
                          {sess.title}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {sess.dateLabel} · {sess.timeLabel}
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge
                            variant={
                              sess.status === "CONDUCTED"
                                ? "default"
                                : sess.status === "SUSPENDED"
                                  ? "outline"
                                  : "warning"
                            }
                            className="text-[10px]"
                          >
                            {sess.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          {sess.attendance ? (
                            <Badge
                              variant={sess.attendance === "PRESENT" ? "success" : "destructive"}
                              className="text-[10px]"
                            >
                              {sess.attendance}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
              );
            })()}
          </TabsContent>

          {/* 5. Tests & Results (leap_tests.php + leap_results.php) */}
          <TabsContent value="tests" className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {data.tests.map((test) => {
              const registered = registeredTestIds.includes(test.id);
              const isUpcoming = test.status === "UPCOMING";
              return (
                <Card key={test.id} className="flex flex-col justify-between">
                  <CardContent className="flex flex-1 flex-col justify-between gap-4 p-5">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {test.id}
                        </span>
                        <Badge
                          variant={
                            test.status === "PUBLISHED" || test.status === "COMPLETED"
                              ? "success"
                              : test.status === "ABSENT"
                                ? "destructive"
                                : "warning"
                          }
                          className="text-[10px]"
                        >
                          {registered ? "REGISTERED" : test.status}
                        </Badge>
                      </div>
                      <h3 className="mt-2 font-display text-sm font-bold text-foreground">
                        {test.title}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {test.dateLabel} &middot; {test.duration}
                      </p>
                      {test.remarks && (
                        <p className="mt-2 text-xs text-muted-foreground">{test.remarks}</p>
                      )}
                    </div>
                    <div className="space-y-3 border-t border-border/70 pt-3">
                      <div className="font-mono text-sm font-bold text-foreground">
                        {test.scoredMarks !== null
                          ? `${test.scoredMarks} / ${test.maxMarks} (${Math.round(
                              (test.scoredMarks / test.maxMarks) * 100
                            )}%)`
                          : `Max Marks: ${test.maxMarks}`}
                      </div>
                      {isUpcoming && !registered && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={!isMemberActive}
                          className="w-full text-xs"
                          onClick={() => {
                            if (!isMemberActive) {
                              showToast(previewGateReason, "err");
                              return;
                            }
                            setRegisteredTestIds((p) => [...p, test.id]);
                            showToast(`Registered for test "${test.title}".`);
                          }}
                        >
                          {isMemberActive ? "Register for Mock Test" : "Enrolled LEAP Students Only"}
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </TabsContent>

          {/* 6. Progress & Charts (leap_progress.php) */}
          <TabsContent value="progress" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <TrendingUp className="h-4 w-4 text-primary" />
                  Track Completion &amp; Attendance Breakdown
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {[
                  { label: "DSA Placement Sprint", pct: 95 },
                  { label: "Aptitude & Verbal Track", pct: 88 },
                  { label: "Mock Interview Readiness", pct: 80 },
                  { label: "Overall Training Attendance", pct: Number(attendancePct) },
                ].map((item) => (
                  <div key={item.label} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{item.label}</span>
                      <span className="font-mono font-bold text-primary">{item.pct}%</span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, item.pct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <LineChartIcon className="h-4 w-4 text-primary" />
                  Chronological Test Score Progression (%)
                </CardTitle>
              </CardHeader>
              <CardContent className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={testProgressData} margin={{ top: 10, right: 20, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Line
                      type="monotone"
                      dataKey="scorePct"
                      name="Score %"
                      stroke="hsl(var(--primary))"
                      strokeWidth={2.5}
                      dot={{ r: 5 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </TabsContent>

          {/* 7. Edit Coding Profiles (Enforces Lock & Approved Modification Rule) */}
          <TabsContent value="coding">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Code2 className="h-4 w-4 text-primary" />
                  LEAP Coding Profiles
                </CardTitle>
                <LeapLifecycleBadge
                  state={appRecord.lifecycleState}
                  isLocked={appRecord.isLocked}
                />
              </CardHeader>
              <CardContent className="space-y-4">
                {!canModifyCodingDirectly && (
                  <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-foreground">
                      <Lock className="h-4 w-4 shrink-0 text-amber-600" />
                      <span>
                        Coding profile URLs are locked with your submitted LEAP application.
                        Mentor modification approval is required before changing URLs.
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={appRecord.lifecycleState === "MODIFICATION_REQUESTED"}
                      onClick={handleOpenModRequestModal}
                      className="shrink-0 text-xs"
                    >
                      {appRecord.lifecycleState === "MODIFICATION_REQUESTED"
                        ? "Modification Pending"
                        : "Request URL Change"}
                    </Button>
                  </div>
                )}

                <form onSubmit={handleUpdateCodingProfiles} className="max-w-xl space-y-4">
                  <div>
                    <Label htmlFor="editLeetcode" className="text-xs">
                      LeetCode Profile URL (leetcode.com domain validated)
                    </Label>
                    <Input
                      id="editLeetcode"
                      value={leetcodeUrl}
                      disabled={!isFieldEditable("leetcodeUrl")}
                      onChange={(e) => setLeetcodeUrl(e.target.value)}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editHackerrank" className="text-xs">
                      HackerRank Profile URL (hackerrank.com domain validated)
                    </Label>
                    <Input
                      id="editHackerrank"
                      value={hackerrankUrl}
                      disabled={!isFieldEditable("hackerrankUrl")}
                      onChange={(e) => setHackerrankUrl(e.target.value)}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pt-2">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!canModifyCodingDirectly || enrollmentWindowStatus !== "OPEN"}
                    >
                      Save Approved Coding Profiles
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      Synchronized with mentor placement PACC reviews.
                    </span>
                  </div>
                </form>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Request Modification Dialog */}
        <Dialog
          open={modModalOpen}
          onOpenChange={setModModalOpen}
          maxWidthClass="max-w-lg"
          title="Request LEAP Application Modification"
          description="Submitted applications are locked. Select fields to modify and explain why; your assigned Mentor must approve before changes take effect."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setModModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" form="leapModReqForm" size="sm">
                Send Request to Mentor
              </Button>
            </>
          }
        >
          <form id="leapModReqForm" onSubmit={handleSubmitModRequest} className="space-y-4 text-xs">
            <div>
              <Label className="text-xs font-semibold">Select Fields to Modify</Label>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {(
                  [
                    { key: "leetcodeUrl", label: "LeetCode URL" },
                    { key: "hackerrankUrl", label: "HackerRank URL" },
                    { key: "willing", label: "Willingness" },
                    { key: "mentorId", label: "Assigned Mentor ID" },
                  ] as Array<{ key: LeapEditableField; label: string }>
                ).map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-2"
                  >
                    <input
                      type="checkbox"
                      checked={modFieldsSelected.includes(item.key)}
                      onChange={() => toggleModField(item.key)}
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {modFieldsSelected.includes("willing") && (
              <div>
                <Label className="text-xs">Requested Willingness</Label>
                <select
                  value={modWilling}
                  onChange={(e) => setModWilling(e.target.value as "YES" | "NO")}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                >
                  <option value="YES">YES</option>
                  <option value="NO">NO</option>
                </select>
              </div>
            )}

            {modFieldsSelected.includes("mentorId") && (
              <div>
                <Label className="text-xs">Requested Mentor ID</Label>
                <Input
                  value={modMentorId}
                  onChange={(e) => setModMentorId(e.target.value)}
                  className="mt-1 h-9 font-mono text-xs"
                  required
                />
              </div>
            )}

            {modFieldsSelected.includes("leetcodeUrl") && (
              <div>
                <Label className="text-xs">Requested LeetCode Profile URL</Label>
                <Input
                  value={modLeetcode}
                  onChange={(e) => setModLeetcode(e.target.value)}
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
            )}

            {modFieldsSelected.includes("hackerrankUrl") && (
              <div>
                <Label className="text-xs">Requested HackerRank Profile URL</Label>
                <Input
                  value={modHackerrank}
                  onChange={(e) => setModHackerrank(e.target.value)}
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
            )}

            <div>
              <Label className="text-xs">Modification Reason *</Label>
              <Textarea
                value={modReason}
                onChange={(e) => setModReason(e.target.value)}
                placeholder="Explain clearly why these submitted details need updating..."
                className="mt-1 text-xs"
                required
              />
            </div>
          </form>
        </Dialog>

        {/* Cancel Activity Confirmation Dialog */}
        <Dialog
          open={!!cancelActivityId}
          onOpenChange={(o) => !o && setCancelActivityId(null)}
          title="Cancel Activity Registration?"
          description="Are you sure you want to withdraw from this LEAP activity before the deadline?"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setCancelActivityId(null)}>
                Keep Registration
              </Button>
              <Button type="button" variant="destructive" size="sm" onClick={confirmCancelActivity}>
                Confirm Cancellation
              </Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            You can re-register anytime before the event registration deadline closes.
          </p>
        </Dialog>
      </div>
    </AppShell>
  );
}
