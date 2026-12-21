import * as React from "react";
import {
  AlertTriangle,
  Award,
  Bell,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  History,
  Lock,
  PlusCircle,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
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
import {
  assertSessionDateWithinActivityDates,
  computeRegistrationWindowStatus,
  groupLeapSessionsByProgramme,
  isStudentEnrolledInLeap,
} from "@/domain/leapRules";
import { useMockAuth } from "@/context/MockAuthContext";
import {
  formatDateDDMMYYYY,
  formatDatesInTextDDMMYYYY,
  formatLocalIsoDate,
} from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  assignLiveLeapPaccTierRpc,
  closeLiveLeapWindowRpc,
  createLiveLeapActivityWithWindowRpc,
  createLiveLeapMockTestRpc,
  createLiveLeapProgrammeRpc,
  createLiveLeapTrainingSessionRpc,
  createLiveLeapWindowRpc,
  decideLiveLeapEnrollmentRpc,
  decideLiveLeapModificationRpc,
  deleteLiveLeapWindowRpc,
  fetchLiveRoleLeapBundle,
  linkLiveLeapProgrammeActivityRpc,
  reopenLiveLeapWindowRpc,
  saveLiveLeapMockTestResultsRpc,
  saveLiveLeapSessionAttendanceRpc,
  updateLiveLeapSessionStatusRpc,
  type LeapPaccTier,
  type LiveLeapActivityItem,
  type LiveLeapMockTestItem,
  type LiveLeapTrainingSessionItem,
} from "@/services/liveRolePortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  LeapApplicationHistoryList,
  LeapLifecycleBadge,
  LeapModificationRequestCard,
  LeapWindowAuditList,
  LeapWindowStatusBadge,
  LeapWindowTimingSummary,
} from "@/features/shared/LeapRuleWidgets";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  getAuthoritativeNowMs,
  leapGovernanceService,
  loadLeapSnapshot,
  subscribeLeapStore,
  type LeapActivityCatalogItem,
} from "@/services/leapGovernanceStore";
import { MOCK_MENTOR_PROFILE } from "@/services/mockRoleDatabase";
import { rolePortalService } from "@/services/rolePortalService";
import type {
  LeapMockTestItem,
  LeapModificationRequest,
  LeapProgramme,
  LeapRegistrationWindow,
  LeapStudentApplicationRecord,
  LeapTrainingSessionItem,
  MentorAssignedStudent,
} from "@/types/sgi";

interface MentorLeapNoticeItem {
  id: string;
  title: string;
  category: "TRAINING" | "TEST" | "ACTIVITY" | "GENERAL";
  postedAt: string;
  body: string;
}

const INITIAL_LEAP_NOTICES: MentorLeapNoticeItem[] = [
  {
    id: "MLN-1",
    title: "Mock Placement Drive #4 Window Open",
    category: "TEST",
    postedAt: "2026-12-04",
    body: "Cohort members under SUPER & ELITE PACC bands must confirm attendance by 10 Dec.",
  },
  {
    id: "MLN-2",
    title: "Dynamic Programming Bootcamp Schedule",
    category: "TRAINING",
    postedAt: "2026-12-02",
    body: "Lab 302 confirmed for upcoming DSA & Bitmasking evening sprint.",
  },
];

function toLocalDatetimeInput(msOffsetHours: number): string {
  const dt = new Date(Date.now() + msOffsetHours * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
}

export function MentorLeapPage() {
  const { session } = useMockAuth();
  const isLiveMentor = session?.role === "mentor" && session?.authMode === "supabase";
  const isLiveMode = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveMode && canMutatePreviewModule(session);

  const {
    data: liveLeapBundle,
    loading: liveLeapLoading,
    error: liveLeapError,
    reload: reloadLiveLeap,
  } = usePortalQuery(
    () => (isLiveMentor && session ? fetchLiveRoleLeapBundle(session) : Promise.resolve(null)),
    [isLiveMentor, session?.userId, session?.authMode]
  );

  const { data, loading, error, reload } = usePortalQuery(
    () =>
      isLiveMode
        ? Promise.resolve({ students: [], programmes: [], sessions: [], tests: [] } as any)
        : rolePortalService.fetchMentorLeapOverview(),
    [isLiveMode]
  );

  const mentorId =
    session?.role === "mentor" ? session.identifier : isLiveMode ? "" : MOCK_MENTOR_PROFILE.mentorId;
  const mentorName =
    session?.role === "mentor" ? session.name : isLiveMode ? "" : MOCK_MENTOR_PROFILE.name;

  const [govSnap, setGovSnap] = React.useState<ReturnType<typeof loadLeapSnapshot> | null>(() =>
    isLiveMode ? null : loadLeapSnapshot()
  );
  const [nowMs, setNowMs] = React.useState(() => getAuthoritativeNowMs());
  const [liveBusy, setLiveBusy] = React.useState(false);

  React.useEffect(() => {
    const unsub = isLiveMode
      ? () => undefined
      : subscribeLeapStore(() => {
          setGovSnap(loadLeapSnapshot());
          setNowMs(getAuthoritativeNowMs());
        });
    const timer = window.setInterval(
      () => setNowMs(isLiveMode ? Date.now() : getAuthoritativeNowMs()),
      1000
    );
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, [isLiveMode]);

  const [students, setStudents] = React.useState<MentorAssignedStudent[]>([]);
  const [programmes, setProgrammes] = React.useState<LeapProgramme[]>([]);
  const [sessions, setSessions] = React.useState<LeapTrainingSessionItem[]>([]);
  const [tests, setTests] = React.useState<LeapMockTestItem[]>([]);
  const [leapNotices, setLeapNotices] = React.useState<MentorLeapNoticeItem[]>(() =>
    isLiveMode ? [] : INITIAL_LEAP_NOTICES
  );

  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [activeTab, setActiveTab] = React.useState("apps");
  const [paccFilter, setPaccFilter] = React.useState("ALL");

  // Enrollment Reject modal + History modal + Modification Decision modal
  const [rejectAppId, setRejectAppId] = React.useState<string | null>(null);
  const [rejectReason, setRejectReason] = React.useState("");
  const [historyApp, setHistoryApp] = React.useState<LeapStudentApplicationRecord | null>(null);
  const [modDecisionTarget, setModDecisionTarget] = React.useState<{
    req: LeapModificationRequest;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [modDecisionRemarks, setModDecisionRemarks] = React.useState("");
  const [liveModRemarks, setLiveModRemarks] = React.useState<Record<string, string>>({});

  // Registration Window publish / reopen / manual close
  const [winTitle, setWinTitle] = React.useState("");
  const [winBatch, setWinBatch] = React.useState("11TCS20");
  const [winOpenAt, setWinOpenAt] = React.useState(() => toLocalDatetimeInput(0));
  const [winCloseAt, setWinCloseAt] = React.useState(() => toLocalDatetimeInput(72));
  const [reopenTarget, setReopenTarget] = React.useState<LeapRegistrationWindow | null>(null);
  const [reopenNewCloseAt, setReopenNewCloseAt] = React.useState(() =>
    toLocalDatetimeInput(96)
  );
  const [reopenReason, setReopenReason] = React.useState("");
  const [closeTarget, setCloseTarget] = React.useState<LeapRegistrationWindow | null>(null);
  const [closeReason, setCloseReason] = React.useState("");
  const [deleteLiveWindowTarget, setDeleteLiveWindowTarget] =
    React.useState<LeapRegistrationWindow | null>(null);
  const [auditWindow, setAuditWindow] = React.useState<LeapRegistrationWindow | null>(null);

  // Student Drill-Down modal (mentor_leap_student_modal.php)
  const [drillStudent, setDrillStudent] = React.useState<MentorAssignedStudent | null>(null);

  // Programme & Session forms + modals
  const [progTitle, setProgTitle] = React.useState("");
  const [progCategory, setProgCategory] = React.useState("Technical");
  const [progActivityId, setProgActivityId] = React.useState("");
  const [sessTitle, setSessTitle] = React.useState("");
  const [sessTrack, setSessTrack] = React.useState("DSA Sprint");
  const [sessDate, setSessDate] = React.useState("2026-12-15");
  const [sessTime, setSessTime] = React.useState("03:30 PM");

  const [suspendSessId, setSuspendSessId] = React.useState<string | null>(null);
  const [suspendMode, setSuspendMode] = React.useState<"SUSPENDED" | "CANCELLED">("SUSPENDED");
  const [suspendReason, setSuspendReason] = React.useState("");
  const [attendanceSess, setAttendanceSess] =
    React.useState<LeapTrainingSessionItem | null>(null);
  const [attendanceRoster, setAttendanceRoster] = React.useState<
    Record<string, "PRESENT" | "ABSENT">
  >({});

  // Activity form & registrations modal (Opening + Closing required!)
  const [actTitle, setActTitle] = React.useState("");
  const [actType, setActType] =
    React.useState<LeapActivityCatalogItem["type"]>("TRAINING");
  const [actIsMultiDay, setActIsMultiDay] = React.useState(false);
  const [actStartDate, setActStartDate] = React.useState(() => formatLocalIsoDate(new Date()));
  const [actEndDate, setActEndDate] = React.useState(() => formatLocalIsoDate(new Date()));
  const [actTimeLabel, setActTimeLabel] = React.useState("11:00 AM");
  const [actVenue, setActVenue] = React.useState("Main Auditorium");
  const [actDescription, setActDescription] = React.useState(
    "Structured cohort placement readiness session."
  );
  const [actOpenAt, setActOpenAt] = React.useState(() => toLocalDatetimeInput(0));
  const [actCloseAt, setActCloseAt] = React.useState(() => toLocalDatetimeInput(72));
  const [actLinkProgId, setActLinkProgId] = React.useState("");
  const [viewRegActivity, setViewRegActivity] =
    React.useState<LeapActivityCatalogItem | null>(null);

  const buildActivityDateLabel = (): string => {
    const startFmt = formatDateDDMMYYYY(actStartDate);
    const timeSuffix = actTimeLabel.trim() ? ` · ${actTimeLabel.trim()}` : "";
    if (!actIsMultiDay || !actEndDate || actEndDate === actStartDate) {
      return `${startFmt}${timeSuffix}`;
    }
    const startMs = Date.parse(`${actStartDate}T00:00:00Z`);
    const endMs = Date.parse(`${actEndDate}T00:00:00Z`);
    const days =
      Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
        ? Math.floor((endMs - startMs) / 86_400_000) + 1
        : 1;
    const endFmt = formatDateDDMMYYYY(actEndDate);
    return `${startFmt} to ${endFmt} (${days} days)${timeSuffix}`;
  };

  // Mock test creation & Results Entry dialog
  const [testTitle, setTestTitle] = React.useState("");
  const [testDate, setTestDate] = React.useState("2026-12-20");
  const [testMaxMarks, setTestMaxMarks] = React.useState("100");
  const [gradingTest, setGradingTest] = React.useState<LeapMockTestItem | null>(null);
  const [draftTestIds, setDraftTestIds] = React.useState<string[]>([]);
  const [marksDraft, setMarksDraft] = React.useState<
    Record<string, { score: string; absent: boolean; remarks: string }>
  >({});

  // LEAP Notice form
  const [annTitle, setAnnTitle] = React.useState("");
  const [annCat, setAnnCat] =
    React.useState<MentorLeapNoticeItem["category"]>("GENERAL");
  const [annBody, setAnnBody] = React.useState("");

  // Live Supabase LEAP Programme / Session Attendance / Activity / Mock Test state
  const [liveFormBatch, setLiveFormBatch] = React.useState("");
  const [liveSessionProgId, setLiveSessionProgId] = React.useState<string>("");
  const [liveSelectedProgFilter, setLiveSelectedProgFilter] = React.useState<string>("ALL");
  const [previewSessionProgId, setPreviewSessionProgId] = React.useState<string>("");
  const [previewSelectedProgFilter, setPreviewSelectedProgFilter] = React.useState<string>("ALL");
  const [liveSessVenue, setLiveSessVenue] = React.useState("LEAP Training Hall");
  const [liveTestDuration, setLiveTestDuration] = React.useState("90 mins");
  const [liveAttSess, setLiveAttSess] = React.useState<LiveLeapTrainingSessionItem | null>(null);
  const [liveAttRoster, setLiveAttRoster] = React.useState<Record<string, "PRESENT" | "ABSENT">>({});
  const [liveAttOnlyRegistered, setLiveAttOnlyRegistered] = React.useState(true);
  const [liveSuspendSess, setLiveSuspendSess] = React.useState<{
    session: LiveLeapTrainingSessionItem;
    mode: "SUSPENDED" | "CANCELLED";
  } | null>(null);
  const [liveSuspendReason, setLiveSuspendReason] = React.useState("");
  const [liveActViewTarget, setLiveActViewTarget] = React.useState<LiveLeapActivityItem | null>(
    null
  );
  const [liveGradeTest, setLiveGradeTest] = React.useState<LiveLeapMockTestItem | null>(null);
  const [liveMarksDraft, setLiveMarksDraft] = React.useState<
    Record<string, { score: string; absent: boolean; remarks: string }>
  >({});
  const [livePaccFilter, setLivePaccFilter] = React.useState<
    "ALL" | LeapPaccTier | "UNASSIGNED"
  >("ALL");
  const [liveStudentSearch, setLiveStudentSearch] = React.useState("");
  const [liveDrillStudentId, setLiveDrillStudentId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!data) return;
    if (students.length === 0) setStudents(data.students);
    if (programmes.length === 0) setProgrammes(data.programmes);
    if (sessions.length === 0) setSessions(data.sessions);
    if (tests.length === 0) setTests(data.tests);
  }, [data, students.length, programmes.length, sessions.length, tests.length]);

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4000);
  };

  if (loading || !data) {
    return (
      <AppShell portal="mentor" title="LEAP Management">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell portal="mentor" title="LEAP Management">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  const sessionsNeedingAttendance = sessions.filter(
    (s) => s.status !== "CONDUCTED" && s.status !== "SUSPENDED" && s.status !== "CANCELLED"
  );

  const allModRequests = (govSnap?.applications ?? []).flatMap((a) => a.modificationRequests);
  const pendingModRequestsCount = allModRequests.filter(
    (r) => r.decision === "PENDING"
  ).length;
  const unassignedPaccCount = students.filter((s) => s.leapTier === null).length;

  const acceptApp = (id: string) => {
    if (!canMutate) {
      showToast("LEAP approval actions are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      leapGovernanceService.decideEnrollment({
        applicationId: id,
        decision: "ACCEPTED",
        mentorId,
        mentorName,
        remarks: `Verified and accepted by ${mentorName}.`,
      });
      showToast(`LEAP Application ${id} accepted into cohort.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not accept.", "err");
    }
  };

  const confirmRejectApp = () => {
    if (!rejectAppId) return;
    if (!canMutate) {
      showToast("LEAP rejection actions are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      leapGovernanceService.decideEnrollment({
        applicationId: rejectAppId,
        decision: "REJECTED",
        mentorId,
        mentorName,
        remarks: rejectReason,
      });
      showToast(`LEAP Application ${rejectAppId} rejected: ${rejectReason.trim()}`);
      setRejectAppId(null);
      setRejectReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Rejection failed.", "err");
    }
  };

  const submitModDecision = () => {
    if (!modDecisionTarget) return;
    if (!canMutate) {
      showToast("LEAP modification decisions are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      leapGovernanceService.decideModification({
        applicationId: modDecisionTarget.req.applicationId,
        requestId: modDecisionTarget.req.id,
        decision: modDecisionTarget.decision,
        mentorId,
        mentorName,
        remarks: modDecisionRemarks,
      });
      showToast(
        `Modification request ${modDecisionTarget.req.id} ${modDecisionTarget.decision}.`
      );
      setModDecisionTarget(null);
      setModDecisionRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Decision failed.", "err");
    }
  };

  const handlePublishWindow = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("LEAP window publishing is disabled in Read-only Preview.", "err");
      return;
    }
    try {
      const created = leapGovernanceService.publishRegistrationWindow({
        title: winTitle,
        targetType: "ENROLLMENT",
        batchNo: winBatch.trim() || "11TCS20",
        openingAt: new Date(winOpenAt).toISOString(),
        closingAt: new Date(winCloseAt).toISOString(),
        actorId: mentorId,
        actorRole: "mentor",
      });
      setWinTitle("");
      showToast(`Published registration window "${created.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Invalid window dates.", "err");
    }
  };

  const handleConfirmReopenWindow = () => {
    if (!reopenTarget) return;
    if (!canMutate) {
      showToast("LEAP window reopening is disabled in Read-only Preview.", "err");
      return;
    }
    try {
      const updated = leapGovernanceService.reopenWindow({
        windowId: reopenTarget.id,
        actorId: mentorId,
        actorRole: "mentor",
        newClosingAt: new Date(reopenNewCloseAt).toISOString(),
        reason: reopenReason,
      });
      showToast(`Reopened "${updated.title}" with audit log entry.`);
      setReopenTarget(null);
      setReopenReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Reopen failed.", "err");
    }
  };

  const handleConfirmCloseWindow = () => {
    if (!closeTarget) return;
    if (!canMutate) {
      showToast("LEAP window closing is disabled in Read-only Preview.", "err");
      return;
    }
    try {
      const updated = leapGovernanceService.closeWindowManually({
        windowId: closeTarget.id,
        actorId: mentorId,
        actorRole: "mentor",
        reason: closeReason,
      });
      showToast(`Closed "${updated.title}" and logged reason.`);
      setCloseTarget(null);
      setCloseReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Close failed.", "err");
    }
  };

  const assignPacc = (rollNo: string, tier: MentorAssignedStudent["leapTier"]) => {
    if (!canMutate) {
      showToast("PACC tier assignment is disabled in Read-only Preview.", "err");
      return;
    }
    setStudents((prev) =>
      prev.map((s) => (s.rollNo === rollNo ? { ...s, leapTier: tier } : s))
    );
    showToast(`PACC level updated to ${tier ?? "Unassigned"} for ${rollNo}.`);
  };

  const handleCreateProgramme = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Programme creation is disabled in Read-only Preview.", "err");
      return;
    }
    if (!progTitle.trim()) return;
    const pickedActivity = progActivityId
      ? (govSnap?.activities ?? []).find((a) => a.id === progActivityId)
      : undefined;
    const nextProg: LeapProgramme = {
      id: `prog-${programmes.length + 10}`,
      title: progTitle.trim(),
      category: progCategory,
      activityId: pickedActivity?.id ?? null,
      coordinator: "Dr. Meenakshi Sundaram",
      sessionsCount: 0,
      eligibility: "Active Cohort",
      status: "Available",
    };
    setProgrammes([nextProg, ...programmes]);
    setPreviewSessionProgId(nextProg.id);
    setPreviewSelectedProgFilter(nextProg.id);
    setSessTrack(nextProg.title);
    if (pickedActivity?.startDate) {
      setSessDate(pickedActivity.startDate);
    }
    setProgTitle("");
    setProgActivityId("");
    showToast(
      `Created training programme "${nextProg.title}"${
        pickedActivity ? ` linked to "${pickedActivity.title}"` : ""
      }.`
    );
  };

  const handleCreateSession = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Session scheduling is disabled in Read-only Preview.", "err");
      return;
    }
    if (!sessTitle.trim()) return;
    const effectivePreviewProgId =
      previewSessionProgId ||
      (previewSelectedProgFilter !== "ALL" ? previewSelectedProgFilter : programmes[0]?.id ?? "__custom");
    const matchedProg =
      effectivePreviewProgId !== "__custom"
        ? programmes.find((p) => p.id === effectivePreviewProgId)
        : undefined;
    const linkedAct = matchedProg?.activityId
      ? (govSnap?.activities ?? []).find((a) => a.id === matchedProg.activityId)
      : undefined;
    if (linkedAct) {
      try {
        assertSessionDateWithinActivityDates(
          sessDate,
          linkedAct.title,
          linkedAct.startDate,
          linkedAct.endDate
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Invalid session date.", "err");
        return;
      }
    }
    const nextSess: LeapTrainingSessionItem = {
      id: `sess-${sessions.length + 10}`,
      programmeId: matchedProg?.id ?? null,
      sessionNumber: sessions.length + 1,
      track: matchedProg ? matchedProg.title : sessTrack.trim() || "General Track",
      title: sessTitle.trim(),
      dateLabel: sessDate,
      timeLabel: sessTime,
      status: "SCHEDULED",
      attendance: undefined,
    };
    setSessions([nextSess, ...sessions]);
    if (matchedProg) {
      setProgrammes((prev) =>
        prev.map((p) =>
          p.id === matchedProg.id ? { ...p, sessionsCount: p.sessionsCount + 1 } : p
        )
      );
    }
    setSessTitle("");
    showToast(
      `Scheduled Session #${nextSess.sessionNumber}: "${nextSess.title}"${matchedProg ? ` under ${matchedProg.title}` : ""}.`
    );
  };

  const getPreviewEnrolledStudents = () =>
    students.filter((st) => {
      const app = (govSnap?.applications ?? []).find(
        (a) => a.studentRoll.toUpperCase() === st.rollNo.toUpperCase()
      );
      return isStudentEnrolledInLeap(app);
    });

  const openAttendanceDialog = (sess: LeapTrainingSessionItem) => {
    if (!canMutate) {
      showToast("Session attendance marking is disabled in Read-only Preview.", "err");
      return;
    }
    const enrolled = getPreviewEnrolledStudents();
    if (enrolled.length === 0) {
      showToast(
        "No enrolled LEAP students (Willing: Yes & Accepted) available to mark attendance.",
        "err"
      );
      return;
    }
    const initialRoster: Record<string, "PRESENT" | "ABSENT"> = {};
    enrolled.forEach((s) => {
      initialRoster[s.rollNo] = "PRESENT";
    });
    setAttendanceRoster(initialRoster);
    setAttendanceSess(sess);
  };

  const saveSessionAttendance = () => {
    if (!attendanceSess) return;
    if (!canMutate) {
      showToast("Session attendance updates are disabled in Read-only Preview.", "err");
      return;
    }
    const enrolledCount = Object.keys(attendanceRoster).length;
    setSessions((prev) =>
      prev.map((s) =>
        s.id === attendanceSess.id
          ? { ...s, status: "CONDUCTED", attendance: "PRESENT" }
          : s
      )
    );
    const presentCount = Object.values(attendanceRoster).filter(
      (v) => v === "PRESENT"
    ).length;
    showToast(
      `Saved attendance for Session #${attendanceSess.sessionNumber} (${presentCount}/${enrolledCount} Enrolled Present).`
    );
    setAttendanceSess(null);
  };

  const confirmSuspendSession = () => {
    if (!suspendSessId) return;
    if (!canMutate) {
      showToast("Session suspension is disabled in Read-only Preview.", "err");
      return;
    }
    setSessions((prev) =>
      prev.map((s) => (s.id === suspendSessId ? { ...s, status: suspendMode } : s))
    );
    showToast(
      `Session ${suspendMode.toLowerCase()}${suspendReason ? ` (${suspendReason})` : ""} and excluded from attendance %.`
    );
    setSuspendSessId(null);
    setSuspendReason("");
  };

  const handleCreateActivity = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Activity creation is disabled in Read-only Preview.", "err");
      return;
    }
    if (!actTitle.trim() || !actStartDate) return;
    if (actIsMultiDay && (!actEndDate || actEndDate < actStartDate)) {
      showToast("Event End Date must be on or after Start Date.", "err");
      return;
    }
    try {
      const created = leapGovernanceService.createActivityWithDeadline({
        title: actTitle.trim(),
        type: actType,
        dateLabel: buildActivityDateLabel(),
        startDate: actStartDate,
        endDate: actIsMultiDay ? actEndDate : actStartDate,
        venue: actVenue,
        description: actDescription,
        openingAt: new Date(actOpenAt).toISOString(),
        closingAt: new Date(actCloseAt).toISOString(),
        batchNo: "11TCS20",
        actorId: mentorId,
        actorRole: "mentor",
      });
      if (actLinkProgId) {
        setProgrammes((prev) =>
          prev.map((p) =>
            p.id === actLinkProgId ? { ...p, activityId: created.activity.id } : p
          )
        );
      }
      setActTitle("");
      setActLinkProgId("");
      showToast(
        `Created LEAP activity "${created.activity.title}" with enforced deadline window.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Invalid activity window.", "err");
    }
  };

  const handleCreateTest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Mock test publishing is disabled in Read-only Preview.", "err");
      return;
    }
    if (!testTitle.trim()) return;
    const nextTest: LeapMockTestItem = {
      id: `MT-${tests.length + 10}`,
      title: testTitle.trim(),
      dateLabel: testDate,
      duration: "90 mins",
      maxMarks: Number(testMaxMarks) || 100,
      scoredMarks: null,
      status: "UPCOMING",
    };
    setTests([nextTest, ...tests]);
    setTestTitle("");
    showToast(`Published Mock Test "${nextTest.title}".`);
  };

  const openGradingDialog = (test: LeapMockTestItem) => {
    const draft: Record<string, { score: string; absent: boolean; remarks: string }> = {};
    students.forEach((s) => {
      draft[s.rollNo] = {
        score: String(Math.min(test.maxMarks, Math.round(test.maxMarks * 0.85))),
        absent: false,
        remarks: "",
      };
    });
    setMarksDraft(draft);
    setGradingTest(test);
  };

  const finalizeTestMarks = (publishState: "DRAFT" | "PUBLISHED") => {
    if (!gradingTest) return;
    if (!canMutate) {
      showToast("Mock test grading is disabled in Read-only Preview.", "err");
      return;
    }
    if (publishState === "DRAFT") {
      setDraftTestIds((p) => (p.includes(gradingTest.id) ? p : [...p, gradingTest.id]));
    } else {
      setDraftTestIds((p) => p.filter((id) => id !== gradingTest.id));
    }
    setTests((prev) =>
      prev.map((t) =>
        t.id === gradingTest.id
          ? {
              ...t,
              status: publishState === "PUBLISHED" ? "PUBLISHED" : "UPCOMING",
              remarks:
                publishState === "PUBLISHED"
                  ? "Cohort marks published by mentor."
                  : "Marks saved as draft.",
            }
          : t
      )
    );
    showToast(
      `${gradingTest.title} marks ${
        publishState === "PUBLISHED" ? "published to students" : "saved as draft"
      }.`
    );
    setGradingTest(null);
  };

  const handlePostLeapNotice = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Posting cohort LEAP notices is disabled in Read-only Preview.", "err");
      return;
    }
    if (!annTitle.trim() || !annBody.trim()) return;
    setLeapNotices([
      {
        id: `MLN-${leapNotices.length + 10}`,
        title: annTitle.trim(),
        category: annCat,
        postedAt: "Today",
        body: annBody.trim(),
      },
      ...leapNotices,
    ]);
    setAnnTitle("");
    setAnnBody("");
    showToast("Posted LEAP cohort announcement.");
  };

  if (isLiveMentor) {
    if (liveLeapLoading && !liveLeapBundle) {
      return (
        <AppShell portal="mentor" title="Mentor LEAP Console">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveLeapError) {
      return (
        <AppShell portal="mentor" title="Mentor LEAP Console">
          <ErrorState message={liveLeapError} onRetry={() => void reloadLiveLeap()} />
        </AppShell>
      );
    }
  }

  if (isLiveMentor) {

    const liveWindows = liveLeapBundle?.windows ?? [];
    const liveApps = liveLeapBundle?.applications ?? [];
    const liveBatches = liveLeapBundle?.batches ?? (session?.batch ? [session.batch] : []);
    const liveModulesAvailable = liveLeapBundle?.modulesAvailable ?? false;
    const livePaccAvailable = liveLeapBundle?.paccAvailable ?? true;
    const liveCohortStudents = liveLeapBundle?.cohortStudents ?? [];
    const liveProgrammes = liveLeapBundle?.programmes ?? [];
    const liveSessions = liveLeapBundle?.sessions ?? [];
    const liveActivities = liveLeapBundle?.activities ?? [];
    const liveMockTests = liveLeapBundle?.mockTests ?? [];
    const liveDrillStudent =
      liveCohortStudents.find((st) => st.id === liveDrillStudentId) ?? null;

    const handleLiveAssignPaccTier = async (
      studentId: string,
      studentRoll: string,
      tier: LeapPaccTier | null
    ) => {
      setLiveBusy(true);
      try {
        await assignLiveLeapPaccTierRpc(studentId, tier);
        await reloadLiveLeap();
        showToast(
          tier
            ? `Allocated PACC tier ${tier} to ${studentRoll} and notified student.`
            : `Cleared PACC tier allocation for ${studentRoll}.`
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to assign PACC tier.",
          "err"
        );
      } finally {
        setLiveBusy(false);
      }
    };
    const defaultLiveBatch =
      liveFormBatch || liveBatches[0] || liveCohortStudents[0]?.batchNo || session?.batch || "";
    const pendingLiveApps = liveApps.filter((a) => a.enrollmentDecision === "PENDING");
    const pendingLiveMods = liveApps.flatMap((a) =>
      a.modificationRequests
        .filter((m) => m.decision === "PENDING")
        .map((m) => ({ app: a, mod: m }))
    );

    const resolveLiveBatchInput = () => (liveFormBatch || defaultLiveBatch).trim();

    const handleLivePublishWin = async (e: React.FormEvent) => {
      e.preventDefault();
      const targetBatch = winBatch || liveBatches[0] || defaultLiveBatch;
      if (!winTitle.trim() || !targetBatch) {
        showToast("Enter a window title and batch.", "err");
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
        showToast("Published LEAP registration window.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to publish LEAP window.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveCreateProgramme = async (e: React.FormEvent) => {
      e.preventDefault();
      const targetBatch = resolveLiveBatchInput();
      if (!progTitle.trim() || !targetBatch) {
        showToast("Enter a programme title and target batch.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        const created = await createLiveLeapProgrammeRpc({
          title: progTitle.trim(),
          category: progCategory,
          batchNo: targetBatch,
          activityId: progActivityId || null,
        });
        const linkedAct = progActivityId
          ? liveActivities.find((a) => a.id === progActivityId)
          : undefined;
        setProgTitle("");
        setProgActivityId("");
        await reloadLiveLeap();
        if (created) {
          setLiveSessionProgId(created.id);
          setLiveSelectedProgFilter(created.id);
          setSessTrack(created.title);
          setLiveFormBatch(created.batchNo);
          if (linkedAct?.startDate) {
            setSessDate(linkedAct.startDate);
          }
        }
        showToast(
          `Created LEAP programme for batch ${targetBatch}${
            linkedAct ? ` linked to "${linkedAct.title}"` : ""
          }. Sessions added next will link under this programme.`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to create LEAP programme.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveLinkProgrammeActivity = async (
      programmeId: string,
      activityId: string | null
    ) => {
      setLiveBusy(true);
      try {
        await linkLiveLeapProgrammeActivityRpc(programmeId, activityId);
        if (activityId) {
          const pickedAct = liveActivities.find((a) => a.id === activityId);
          if (pickedAct?.startDate) {
            setSessDate(pickedAct.startDate);
          }
        }
        await reloadLiveLeap();
        showToast(
          activityId
            ? "Linked activity to LEAP training programme. Session dates are now restricted to the activity dates."
            : "Unlinked activity from LEAP training programme."
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update programme link.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const resolvedSessionProgId =
      liveSessionProgId === "__custom"
        ? "__custom"
        : liveProgrammes.some((p) => p.id === liveSessionProgId)
          ? liveSessionProgId
          : liveSelectedProgFilter !== "ALL" && liveProgrammes.some((p) => p.id === liveSelectedProgFilter)
            ? liveSelectedProgFilter
            : liveProgrammes[0]?.id ?? "__custom";

    const selectedSessionProg =
      resolvedSessionProgId !== "__custom"
        ? liveProgrammes.find((p) => p.id === resolvedSessionProgId)
        : undefined;

    const linkedSessionActivity = selectedSessionProg?.activityId
      ? liveActivities.find((a) => a.id === selectedSessionProg.activityId) ?? null
      : null;

    const handleLiveCreateSession = async (e: React.FormEvent) => {
      e.preventDefault();
      const matchedProg =
        resolvedSessionProgId !== "__custom"
          ? liveProgrammes.find((p) => p.id === resolvedSessionProgId)
          : undefined;
      const targetBatch = matchedProg ? matchedProg.batchNo : resolveLiveBatchInput();
      if (!sessTitle.trim() || !targetBatch || !sessDate) {
        showToast("Enter session title, date, and programme or target batch.", "err");
        return;
      }
      const matchedActivity = matchedProg?.activityId
        ? liveActivities.find((a) => a.id === matchedProg.activityId) ?? null
        : null;
      if (matchedActivity) {
        try {
          assertSessionDateWithinActivityDates(
            sessDate,
            matchedActivity.title,
            matchedActivity.startDate,
            matchedActivity.endDate
          );
        } catch (err) {
          showToast(err instanceof Error ? err.message : "Session date outside linked activity range.", "err");
          return;
        }
      }
      setLiveBusy(true);
      try {
        await createLiveLeapTrainingSessionRpc({
          title: sessTitle.trim(),
          track: matchedProg ? matchedProg.title : sessTrack.trim() || "General Track",
          batchNo: targetBatch,
          sessionDate: sessDate,
          timeLabel: sessTime.trim() || "03:30 PM",
          venue: liveSessVenue.trim() || "LEAP Training Hall",
          programmeId: matchedProg?.id ?? null,
        });
        setSessTitle("");
        if (matchedProg) {
          setLiveSelectedProgFilter(matchedProg.id);
        }
        await reloadLiveLeap();
        showToast(
          matchedProg
            ? `Scheduled LEAP session under "${matchedProg.title}" (Batch ${matchedProg.batchNo}).`
            : "Scheduled LEAP training session in Supabase."
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to schedule LEAP session.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const getBatchCohortForTarget = (batchNo: string) =>
      liveCohortStudents.filter(
        (st) =>
          batchNo.toUpperCase() === "ALL" || st.batchNo.toUpperCase() === batchNo.toUpperCase()
      );

    const enrolledAppRollSet = new Set(
      liveApps
        .filter((a) => isStudentEnrolledInLeap(a))
        .map((a) => a.studentRoll.trim().toUpperCase())
    );

    const getEnrolledCohortForTarget = (batchNo: string) =>
      getBatchCohortForTarget(batchNo).filter((st) =>
        enrolledAppRollSet.has(st.rollNo.trim().toUpperCase())
      );

    const getAttendanceEligibleCohort = (
      sess: LiveLeapTrainingSessionItem,
      onlyRegistered: boolean
    ) => {
      const enrolledCohort = getEnrolledCohortForTarget(sess.batchNo);
      const prog = sess.programmeId
        ? liveProgrammes.find((p) => p.id === sess.programmeId)
        : undefined;
      const linkedAct = prog?.activityId
        ? liveActivities.find((a) => a.id === prog.activityId)
        : undefined;
      const registeredIds = new Set(
        (linkedAct?.registeredStudents ?? []).map((r) => r.studentId)
      );
      const displayedCohort =
        onlyRegistered && registeredIds.size > 0
          ? enrolledCohort.filter((st) => registeredIds.has(st.id))
          : enrolledCohort;
      return {
        allBatchCount: getBatchCohortForTarget(sess.batchNo).length,
        enrolledCohort,
        displayedCohort,
        linkedAct,
        registeredCount: registeredIds.size,
      };
    };

    const openLiveAttendanceDialog = (sess: LiveLeapTrainingSessionItem) => {
      const { enrolledCohort, registeredCount } = getAttendanceEligibleCohort(sess, true);
      if (enrolledCohort.length === 0) {
        showToast(
          "No enrolled LEAP students (Willing: Yes & Accepted) available in this batch. Students who opted out (Willing: No) are excluded.",
          "err"
        );
        return;
      }
      setLiveAttOnlyRegistered(registeredCount > 0);
      const roster: Record<string, "PRESENT" | "ABSENT"> = {};
      for (const st of enrolledCohort) {
        roster[st.id] = sess.attendanceByStudentId[st.id] ?? "PRESENT";
      }
      setLiveAttRoster(roster);
      setLiveAttSess(sess);
    };

    const handleLiveSaveAttendance = async () => {
      if (!liveAttSess) return;
      const { displayedCohort } = getAttendanceEligibleCohort(
        liveAttSess,
        liveAttOnlyRegistered
      );
      if (displayedCohort.length === 0) {
        showToast("No eligible enrolled LEAP students found for this session roster.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await saveLiveLeapSessionAttendanceRpc(
          liveAttSess.id,
          displayedCohort.map((st) => ({
            studentId: st.id,
            markStatus: liveAttRoster[st.id] ?? "PRESENT",
          }))
        );
        setLiveAttSess(null);
        await reloadLiveLeap();
        showToast("Saved LEAP session attendance to Supabase.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to save attendance.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveConfirmSuspend = async () => {
      if (!liveSuspendSess) return;
      if (liveSuspendReason.trim().length < 3) {
        showToast("Provide a reason (minimum 3 characters).", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await updateLiveLeapSessionStatusRpc(
          liveSuspendSess.session.id,
          liveSuspendSess.mode,
          liveSuspendReason.trim()
        );
        setLiveSuspendSess(null);
        setLiveSuspendReason("");
        await reloadLiveLeap();
        showToast(`Marked LEAP session ${liveSuspendSess.mode.toLowerCase()}.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update session status.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveCreateActivity = async (e: React.FormEvent) => {
      e.preventDefault();
      const targetBatch = resolveLiveBatchInput();
      if (!actTitle.trim() || !targetBatch || !actStartDate || !actOpenAt || !actCloseAt) {
        showToast("Enter activity title, target batch, event date(s), and opening/closing deadlines.", "err");
        return;
      }
      if (actIsMultiDay && (!actEndDate || actEndDate < actStartDate)) {
        showToast("Event End Date must be on or after Start Date.", "err");
        return;
      }
      if (new Date(actCloseAt).getTime() <= new Date(actOpenAt).getTime()) {
        showToast("Closing deadline must be after opening timestamp.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await createLiveLeapActivityWithWindowRpc({
          title: actTitle.trim(),
          activityType: actType,
          batchNo: targetBatch,
          eventDateLabel: buildActivityDateLabel(),
          venue: actVenue.trim() || "Main Auditorium",
          description: actDescription.trim(),
          openingAt: new Date(actOpenAt).toISOString(),
          closingAt: new Date(actCloseAt).toISOString(),
          startDate: actStartDate,
          endDate: actIsMultiDay ? actEndDate : actStartDate,
          programmeId: actLinkProgId || null,
        });
        setActTitle("");
        setActLinkProgId("");
        await reloadLiveLeap();
        showToast("Published LEAP activity event and registration deadline.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to publish LEAP activity.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveCreateMockTest = async (e: React.FormEvent) => {
      e.preventDefault();
      const targetBatch = resolveLiveBatchInput();
      const maxM = Number(testMaxMarks) || 100;
      if (!testTitle.trim() || !targetBatch || !testDate) {
        showToast("Enter test title, date, and batch.", "err");
        return;
      }
      if (maxM < 1 || maxM > 500) {
        showToast("Max marks must be between 1 and 500.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await createLiveLeapMockTestRpc({
          title: testTitle.trim(),
          batchNo: targetBatch,
          testDate,
          maxMarks: maxM,
          duration: liveTestDuration.trim() || "90 mins",
        });
        setTestTitle("");
        await reloadLiveLeap();
        showToast("Created LEAP mock assessment.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to create mock assessment.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const openLiveGradingDialog = (t: LiveLeapMockTestItem) => {
      const cohort = getEnrolledCohortForTarget(t.batchNo);
      if (cohort.length === 0) {
        showToast(
          "No enrolled LEAP students (Willing: Yes & Accepted) found in this batch.",
          "err"
        );
        return;
      }
      const draft: Record<string, { score: string; absent: boolean; remarks: string }> = {};
      for (const st of cohort) {
        const existing = t.resultsByStudentId[st.id];
        draft[st.id] = {
          score:
            existing?.scoredMarks !== null && existing?.scoredMarks !== undefined
              ? String(existing.scoredMarks)
              : "",
          absent: existing?.isAbsent ?? false,
          remarks: existing?.remarks ?? "",
        };
      }
      setLiveMarksDraft(draft);
      setLiveGradeTest(t);
    };

    const handleLiveSaveMockResults = async (publishState: "DRAFT" | "PUBLISHED") => {
      if (!liveGradeTest) return;
      const cohort = getEnrolledCohortForTarget(liveGradeTest.batchNo);
      if (cohort.length === 0) {
        showToast("No enrolled LEAP students found in this test's batch.", "err");
        return;
      }
      const entries: Array<{
        studentId: string;
        scoredMarks: number | null;
        isAbsent: boolean;
        remarks?: string;
      }> = [];
      for (const st of cohort) {
        const item = liveMarksDraft[st.id] ?? { score: "0", absent: false, remarks: "" };
        if (!item.absent) {
          const val = Number(item.score);
          if (!item.score.trim() || Number.isNaN(val) || val < 0 || val > liveGradeTest.maxMarks) {
            showToast(
              `Enter valid marks (0–${liveGradeTest.maxMarks}) or mark Absent for ${st.rollNo}.`,
              "err"
            );
            return;
          }
          entries.push({
            studentId: st.id,
            scoredMarks: val,
            isAbsent: false,
            remarks: item.remarks.trim(),
          });
        } else {
          entries.push({
            studentId: st.id,
            scoredMarks: null,
            isAbsent: true,
            remarks: item.remarks.trim(),
          });
        }
      }
      setLiveBusy(true);
      try {
        await saveLiveLeapMockTestResultsRpc(liveGradeTest.id, publishState, entries);
        setLiveGradeTest(null);
        await reloadLiveLeap();
        showToast(
          publishState === "PUBLISHED"
            ? "Published LEAP mock test results."
            : "Saved LEAP mock test draft marks."
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to save mock test marks.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveEnrollDecision = async (
      applicationId: string,
      decision: "ACCEPTED" | "REJECTED"
    ) => {
      const rem = decision === "REJECTED" ? rejectReason.trim() : "Approved by Mentor";
      if (decision === "REJECTED" && rem.length < 3) {
        showToast("Enter rejection remarks (min 3 chars).", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await decideLiveLeapEnrollmentRpc(applicationId, decision, rem);
        setRejectAppId(null);
        setRejectReason("");
        await reloadLiveLeap();
        showToast(`LEAP enrollment marked ${decision}.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Enrollment decision failed.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveModDecision = async (
      modificationId: string,
      decision: "APPROVED" | "REJECTED"
    ) => {
      setLiveBusy(true);
      try {
        await decideLiveLeapModificationRpc(
          modificationId,
          decision,
          liveModRemarks[modificationId] ?? ""
        );
        await reloadLiveLeap();
        showToast(`Modification request ${decision.toLowerCase()}.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Modification decision failed.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    return (
      <AppShell
        portal="mentor"
        title="Mentor LEAP Console"
        subtitle={`Live LEAP Governance · Mentor ${session?.identifier ?? ""}`}
        breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "LEAP Management" }]}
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

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Registration Windows" value={`${liveWindows.length}`} subtext="Enrollment & activity deadlines" icon={CalendarClock} />
            <KpiCard label="Student Applications" value={`${liveApps.length}`} subtext={`${pendingLiveApps.length} pending`} icon={Users} />
            <KpiCard label="LEAP Activities & Sessions" value={`${liveActivities.length} / ${liveSessions.length}`} subtext={`${liveSessions.filter((s) => s.status === "CONDUCTED").length} conducted sessions`} icon={ClipboardCheck} />
            <KpiCard label="Modification Requests" value={`${pendingLiveMods.length}`} subtext="Awaiting Mentor decision" icon={ShieldCheck} />
          </section>

          {!liveModulesAvailable && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
              LEAP Events, Training Programmes, Session Attendance, and Mock Tests require Migration{" "}
              <code className="font-mono font-semibold">202612060022_leap_events_sessions_attendance_and_tests.sql</code>{" "}
              to be applied in Supabase. Enrollment applications, registration windows, and modification requests remain active.
            </div>
          )}

          <Tabs defaultValue="applications">
            <TabsList className="flex-wrap">
              <TabsTrigger value="applications">Enrollment Applications ({liveApps.length})</TabsTrigger>
              <TabsTrigger value="students">PACC &amp; Student Details ({liveCohortStudents.length})</TabsTrigger>
              <TabsTrigger value="windows">Registration Windows ({liveWindows.length})</TabsTrigger>
              <TabsTrigger value="mods">Modification Requests ({pendingLiveMods.length} pending)</TabsTrigger>
              <TabsTrigger value="activities">Activities &amp; Events ({liveActivities.length})</TabsTrigger>
              <TabsTrigger value="training">Training &amp; Attendance ({liveSessions.length})</TabsTrigger>
              <TabsTrigger value="tests">Mock Tests ({liveMockTests.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="applications" className="mt-4 space-y-3">
              {liveApps.length === 0 ? (
                <EmptyState
                  title="No LEAP applications submitted yet"
                  description="Assigned students' LEAP enrollment submissions will appear here for review."
                />
              ) : (
                liveApps.map((app) => {
                  const matchedStu = liveCohortStudents.find(
                    (st) => st.rollNo.toUpperCase() === app.studentRoll.toUpperCase()
                  );
                  return (
                  <Card key={app.id}>
                    <CardContent className="space-y-2.5 p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-primary">{app.studentRoll}</span>
                          <span className="font-semibold text-foreground">{app.studentName}</span>
                          <Badge variant={app.enrollmentDecision === "ACCEPTED" ? "success" : app.enrollmentDecision === "REJECTED" ? "destructive" : "warning"}>
                            {app.enrollmentDecision}
                          </Badge>
                          <LeapLifecycleBadge state={app.lifecycleState} isLocked={app.isLocked} />
                          {matchedStu?.leapTier && (
                            <Badge variant="default" className="font-mono text-[10px]">
                              PACC: {matchedStu.leapTier}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-muted-foreground">
                            Willing: {app.fields.willing}
                          </span>
                          {matchedStu && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 gap-1 text-[11px]"
                              onClick={() => setLiveDrillStudentId(matchedStu.id)}
                            >
                              <Eye className="h-3 w-3" />
                              View Details
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-4 font-mono text-[11px] text-muted-foreground">
                        <span>LeetCode: {app.fields.leetcodeUrl || "—"}</span>
                        <span>HackerRank: {app.fields.hackerrankUrl || "—"}</span>
                      </div>
                      {app.enrollmentDecision === "PENDING" && (
                        <div className="flex gap-2 border-t border-border pt-2.5">
                          <Button
                            type="button"
                            size="sm"
                            disabled={liveBusy}
                            onClick={() => void handleLiveEnrollDecision(app.id, "ACCEPTED")}
                            className="h-8 gap-1 text-xs"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Accept Enrollment
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={liveBusy}
                            onClick={() => {
                              setRejectReason("");
                              setRejectAppId(app.id);
                            }}
                            className="h-8 gap-1 text-xs"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </Button>
                        </div>
                      )}
                      {rejectAppId === app.id && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5">
                          <Input
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="Rejection reason (min 3 chars)..."
                            className="h-8 flex-1 text-xs"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={liveBusy}
                            onClick={() => void handleLiveEnrollDecision(app.id, "REJECTED")}
                            className="h-8 text-xs"
                          >
                            Confirm Reject
                          </Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                  );
                })
              )}
            </TabsContent>

            <TabsContent value="students" className="mt-4 space-y-4">
              {!livePaccAvailable && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                  Persistent PACC tier allocation requires Migration{" "}
                  <code className="font-mono font-semibold">
                    202612060024_active_semester_leap_notifications_and_pacc.sql
                  </code>{" "}
                  to be applied in Supabase. Student details remain visible below.
                </div>
              )}

              {(() => {
                const tierCounts = {
                  ALL: liveCohortStudents.length,
                  ELITE: liveCohortStudents.filter((s) => s.leapTier === "ELITE").length,
                  SUPER: liveCohortStudents.filter((s) => s.leapTier === "SUPER").length,
                  ADVANCE: liveCohortStudents.filter((s) => s.leapTier === "ADVANCE").length,
                  UNASSIGNED: liveCohortStudents.filter((s) => !s.leapTier).length,
                };
                const q = liveStudentSearch.trim().toLowerCase();
                const filteredCohort = liveCohortStudents.filter((st) => {
                  const matchesTier =
                    livePaccFilter === "ALL" ||
                    (livePaccFilter === "UNASSIGNED"
                      ? !st.leapTier
                      : st.leapTier === livePaccFilter);
                  if (!matchesTier) return false;
                  if (!q) return true;
                  return (
                    st.name.toLowerCase().includes(q) ||
                    st.rollNo.toLowerCase().includes(q) ||
                    st.batchNo.toLowerCase().includes(q)
                  );
                });

                return (
                  <Card>
                    <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <CardTitle className="text-base">
                          LEAP Student Details &amp; PACC Allocation ({filteredCohort.length})
                        </CardTitle>
                        <p className="text-[11px] text-muted-foreground">
                          Assign ELITE, SUPER, or ADVANCE PACC tiers and inspect each student&apos;s verified SGI, coding profiles, session attendance, and mock test performance.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          value={liveStudentSearch}
                          onChange={(e) => setLiveStudentSearch(e.target.value)}
                          placeholder="Search roll, name, batch..."
                          className="h-8 w-48 text-xs"
                        />
                        {(["ALL", "ELITE", "SUPER", "ADVANCE", "UNASSIGNED"] as const).map((tierKey) => (
                          <Button
                            key={tierKey}
                            type="button"
                            size="sm"
                            variant={livePaccFilter === tierKey ? "default" : "outline"}
                            className="h-7 px-2.5 text-[11px]"
                            onClick={() => setLivePaccFilter(tierKey)}
                          >
                            {tierKey} ({tierCounts[tierKey]})
                          </Button>
                        ))}
                      </div>
                    </CardHeader>
                    <CardContent className="px-0 pb-2">
                      {filteredCohort.length === 0 ? (
                        <div className="px-6 py-4">
                          <EmptyState
                            title="No matching LEAP students found"
                            description="Assigned active students will appear here for PACC allocation and full LEAP progress inspection."
                          />
                        </div>
                      ) : (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Roll No</TableHead>
                              <TableHead>Student &amp; Cohort</TableHead>
                              <TableHead>SGI / CGPA</TableHead>
                              <TableHead>Enrollment &amp; Coding</TableHead>
                              <TableHead className="text-center">PACC Tier</TableHead>
                              <TableHead className="text-center">Allocate Tier</TableHead>
                              <TableHead className="text-right">Details</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredCohort.map((st) => {
                              const matchedApp = liveApps.find(
                                (a) => a.studentRoll.toUpperCase() === st.rollNo.toUpperCase()
                              );
                              return (
                                <TableRow key={st.id}>
                                  <TableCell className="font-mono text-xs font-semibold">
                                    {st.rollNo}
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    <div className="font-semibold text-foreground">{st.name}</div>
                                    <div className="font-mono text-[10px] text-muted-foreground">
                                      Batch {st.batchNo} · {st.department} ({st.classSection}) · Sem {st.currentSemester}
                                    </div>
                                  </TableCell>
                                  <TableCell className="font-mono text-xs">
                                    <div>SGI: {st.latestSgi !== null ? st.latestSgi.toFixed(2) : "—"}</div>
                                    <div className="text-[10px] text-muted-foreground">
                                      CGPA: {st.latestCgpa !== null ? st.latestCgpa.toFixed(2) : "—"}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge
                                        variant={
                                          matchedApp?.enrollmentDecision === "ACCEPTED"
                                            ? "success"
                                            : matchedApp?.enrollmentDecision === "REJECTED"
                                              ? "destructive"
                                              : "outline"
                                        }
                                        className="text-[10px]"
                                      >
                                        {matchedApp?.enrollmentDecision ?? "NOT APPLIED"}
                                      </Badge>
                                      {matchedApp?.fields.leetcodeUrl && (
                                        <a
                                          href={matchedApp.fields.leetcodeUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline"
                                        >
                                          LC <ExternalLink className="h-2.5 w-2.5" />
                                        </a>
                                      )}
                                      {matchedApp?.fields.hackerrankUrl && (
                                        <a
                                          href={matchedApp.fields.hackerrankUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline"
                                        >
                                          HR <ExternalLink className="h-2.5 w-2.5" />
                                        </a>
                                      )}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-center">
                                    {st.leapTier ? (
                                      <Badge variant="default" className="font-mono text-[10px]">
                                        {st.leapTier}
                                      </Badge>
                                    ) : (
                                      <Badge variant="outline" className="text-[10px]">
                                        Unassigned
                                      </Badge>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-center">
                                    <select
                                      aria-label={`Assign PACC tier for ${st.name}`}
                                      disabled={liveBusy || !livePaccAvailable}
                                      value={st.leapTier ?? ""}
                                      onChange={(e) =>
                                        void handleLiveAssignPaccTier(
                                          st.id,
                                          st.rollNo,
                                          (e.target.value || null) as LeapPaccTier | null
                                        )
                                      }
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
                              );
                            })}
                          </TableBody>
                        </Table>
                      )}
                    </CardContent>
                  </Card>
                );
              })()}
            </TabsContent>

            <TabsContent value="windows" className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
              <Card className="lg:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Open Enrollment Window</CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleLivePublishWin} className="space-y-3 text-xs">
                    <div>
                      <Label className="text-xs">Title *</Label>
                      <Input value={winTitle} onChange={(e) => setWinTitle(e.target.value)} placeholder="e.g. Semester 5 LEAP Enrollment" className="mt-1 h-9 text-xs" required />
                    </div>
                    <div>
                      <Label className="text-xs">Batch *</Label>
                      <Input value={winBatch || liveBatches[0] || ""} onChange={(e) => setWinBatch(e.target.value)} placeholder="e.g. 22CSE" className="mt-1 h-9 font-mono text-xs" required />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <Label className="text-xs">Opens At</Label>
                        <Input type="datetime-local" value={winOpenAt} onChange={(e) => setWinOpenAt(e.target.value)} className="mt-1 h-9 text-xs" />
                      </div>
                      <div>
                        <Label className="text-xs">Closes At</Label>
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
                    title="No registration windows configured"
                    description="Create a batch LEAP enrollment window on the left."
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
                                    await closeLiveLeapWindowRpc(w.id, "Closed manually by Mentor");
                                    await reloadLiveLeap();
                                    showToast("Window manually closed.");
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
                                      "Extended by Mentor"
                                    );
                                    await reloadLiveLeap();
                                    showToast("Window reopened for 3 days.");
                                  } catch (err) {
                                    showToast(err instanceof Error ? err.message : "Reopen failed.", "err");
                                  } finally {
                                    setLiveBusy(false);
                                  }
                                }}
                                className="h-7 text-[11px]"
                              >
                                Reopen (+3 Days)
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={liveBusy}
                              onClick={() => setDeleteLiveWindowTarget(w)}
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
            </TabsContent>

            <TabsContent value="mods" className="mt-4 space-y-3">
              {pendingLiveMods.length === 0 ? (
                <EmptyState
                  title="No pending LEAP modification requests"
                  description="Student requests to unlock submitted LEAP fields will appear here."
                />
              ) : (
                pendingLiveMods.map(({ app, mod }) => (
                  <Card key={mod.id}>
                    <CardContent className="space-y-2.5 p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          {app.studentName} ({app.studentRoll}) · Fields: {mod.allowedFields.join(", ")}
                        </span>
                        <Badge variant="warning">{mod.decision}</Badge>
                      </div>
                      <p className="text-muted-foreground">{mod.reason}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          value={liveModRemarks[mod.id] ?? ""}
                          onChange={(e) =>
                            setLiveModRemarks((prev) => ({ ...prev, [mod.id]: e.target.value }))
                          }
                          placeholder="Mentor remarks..."
                          className="h-8 flex-1 text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={liveBusy}
                          onClick={() => void handleLiveModDecision(mod.id, "APPROVED")}
                          className="h-8 text-xs"
                        >
                          Approve Unlock
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={liveBusy}
                          onClick={() => void handleLiveModDecision(mod.id, "REJECTED")}
                          className="h-8 text-xs"
                        >
                          Reject
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            <TabsContent value="activities" className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12">
              <Card className="lg:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Create LEAP Event / Activity</CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleLiveCreateActivity} className="space-y-3 text-xs">
                    <div>
                      <Label className="text-xs">Activity Title *</Label>
                      <Input
                        value={actTitle}
                        onChange={(e) => setActTitle(e.target.value)}
                        placeholder="e.g. Cloud Architecture Bootcamp"
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Activity Type</Label>
                        <select
                          value={actType}
                          onChange={(e) =>
                            setActType(e.target.value as LeapActivityCatalogItem["type"])
                          }
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="TRAINING">TRAINING</option>
                          <option value="MEETING">MEETING</option>
                          <option value="WORKSHOP">WORKSHOP</option>
                          <option value="OTHER">OTHER</option>
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Target Batch *</Label>
                        <Input
                          value={defaultLiveBatch}
                          onChange={(e) => setLiveFormBatch(e.target.value)}
                          placeholder="e.g. 11TCS20"
                          className="mt-1 h-9 font-mono text-xs"
                          required
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Venue *</Label>
                        <Input
                          value={actVenue}
                          onChange={(e) => setActVenue(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Event Time (optional)</Label>
                        <Input
                          value={actTimeLabel}
                          onChange={(e) => setActTimeLabel(e.target.value)}
                          placeholder="e.g. 11:00 AM"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                    </div>
                    <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-foreground">
                          Event Duration
                        </span>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-foreground">
                          <input
                            type="checkbox"
                            checked={actIsMultiDay}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setActIsMultiDay(checked);
                              if (!checked || actEndDate < actStartDate) {
                                setActEndDate(actStartDate);
                              }
                            }}
                            className="h-3.5 w-3.5 rounded border-input accent-primary"
                          />
                          <span>Multiple Days</span>
                        </label>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <Label className="text-xs">
                            {actIsMultiDay ? "Start Date *" : "Event Date *"}
                          </Label>
                          <Input
                            type="date"
                            value={actStartDate}
                            onChange={(e) => {
                              const nextStart = e.target.value;
                              setActStartDate(nextStart);
                              if (!actIsMultiDay || actEndDate < nextStart) {
                                setActEndDate(nextStart);
                              }
                            }}
                            className="mt-1 h-9 text-xs"
                            required
                          />
                        </div>
                        <div>
                          <Label className="text-xs">
                            {actIsMultiDay ? "End Date *" : "End Date (Single Day)"}
                          </Label>
                          <Input
                            type="date"
                            value={actIsMultiDay ? actEndDate : actStartDate}
                            min={actStartDate}
                            disabled={!actIsMultiDay}
                            onChange={(e) => setActEndDate(e.target.value)}
                            className="mt-1 h-9 text-xs"
                            required={actIsMultiDay}
                          />
                        </div>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        Schedule label:{" "}
                        <strong className="font-mono text-foreground">
                          {buildActivityDateLabel()}
                        </strong>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Registration Opens *</Label>
                        <Input
                          type="datetime-local"
                          value={actOpenAt}
                          onChange={(e) => setActOpenAt(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Closing Deadline *</Label>
                        <Input
                          type="datetime-local"
                          value={actCloseAt}
                          onChange={(e) => setActCloseAt(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs">Link to Training Programme (Optional)</Label>
                      <select
                        aria-label="Link Activity to Programme"
                        value={actLinkProgId}
                        onChange={(e) => setActLinkProgId(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="">No programme linked yet (can link after creating)</option>
                        {liveProgrammes.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} · Batch {p.batchNo} ({p.category})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Description</Label>
                      <Textarea
                        value={actDescription}
                        onChange={(e) => setActDescription(e.target.value)}
                        className="mt-1 text-xs"
                      />
                    </div>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={liveBusy || !liveModulesAvailable}
                      className="w-full text-xs"
                    >
                      Publish Activity &amp; Deadline
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="lg:col-span-7">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Scheduled LEAP Activities</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {liveActivities.length === 0 ? (
                    <EmptyState
                      icon={Award}
                      title="No LEAP activities scheduled yet"
                      description="Create an event or workshop on the left with registration opening and closing deadlines."
                    />
                  ) : (
                    liveActivities.map((a) => {
                      const win = liveWindows.find((w) => w.id === a.windowId);
                      const st = win ? computeRegistrationWindowStatus(win, nowMs) : "CLOSED";
                      const linkedProgs = liveProgrammes.filter((p) => p.activityId === a.id);
                      const compatibleProgs = liveProgrammes.filter(
                        (p) =>
                          a.batchNo.toUpperCase() === "ALL" ||
                          p.batchNo.toUpperCase() === "ALL" ||
                          p.batchNo.toUpperCase() === a.batchNo.toUpperCase()
                      );
                      return (
                        <div
                          key={a.id}
                          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs"
                        >
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="outline" className="font-mono text-[10px]">
                                {a.activityType}
                              </Badge>
                              <Badge variant="secondary" className="font-mono text-[10px]">
                                {a.batchNo}
                              </Badge>
                              <span className="text-sm font-semibold text-foreground">{a.title}</span>
                              {win && <LeapWindowStatusBadge windowItem={win} nowMs={nowMs} />}
                            </div>
                            <p className="text-muted-foreground">
                              {formatDatesInTextDDMMYYYY(a.dateLabel)} · {a.venue}
                            </p>
                            {a.description && (
                              <p className="text-[11px] text-muted-foreground">{a.description}</p>
                            )}
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {linkedProgs.length > 0 ? (
                                linkedProgs.map((lp) => (
                                  <Badge key={lp.id} variant="success" className="text-[10px]">
                                    Linked Programme: {lp.title}
                                  </Badge>
                                ))
                              ) : (
                                <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                  No programme linked
                                </Badge>
                              )}
                              {compatibleProgs.length > 0 && (
                                <select
                                  aria-label={`Link programme to ${a.title}`}
                                  disabled={liveBusy}
                                  value=""
                                  onChange={(e) => {
                                    const pid = e.target.value;
                                    if (pid) {
                                      void handleLiveLinkProgrammeActivity(pid, a.id);
                                    }
                                  }}
                                  className="h-7 rounded-md border border-input bg-background px-2 text-[11px]"
                                >
                                  <option value="">Link to Programme...</option>
                                  {compatibleProgs.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.title} ({p.category})
                                    </option>
                                  ))}
                                </select>
                              )}
                              {linkedProgs.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-[11px]"
                                  onClick={() => {
                                    const targetProg = linkedProgs[0];
                                    setLiveSessionProgId(targetProg.id);
                                    setLiveSelectedProgFilter(targetProg.id);
                                    setSessTrack(targetProg.title);
                                    setLiveFormBatch(targetProg.batchNo);
                                    if (a.startDate) {
                                      setSessDate(a.startDate);
                                    }
                                    setActiveTab("training");
                                  }}
                                >
                                  Schedule Session
                                </Button>
                              )}
                            </div>
                            {win && <LeapWindowTimingSummary windowItem={win} nowMs={nowMs} />}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs"
                              onClick={() => setLiveActViewTarget(a)}
                            >
                              Registrations ({a.registeredStudents.length})
                            </Button>
                            {win &&
                              (st === "OPEN" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  disabled={liveBusy}
                                  className="h-8 text-xs"
                                  onClick={async () => {
                                    setLiveBusy(true);
                                    try {
                                      await closeLiveLeapWindowRpc(
                                        win.id,
                                        "Activity window closed by Mentor"
                                      );
                                      await reloadLiveLeap();
                                      showToast("Activity registration closed.");
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error ? err.message : "Close failed.",
                                        "err"
                                      );
                                    } finally {
                                      setLiveBusy(false);
                                    }
                                  }}
                                >
                                  Close
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={liveBusy}
                                  className="h-8 text-xs"
                                  onClick={async () => {
                                    setLiveBusy(true);
                                    try {
                                      await reopenLiveLeapWindowRpc(
                                        win.id,
                                        new Date(Date.now() + 3 * 86400_000).toISOString(),
                                        "Activity deadline extended by Mentor"
                                      );
                                      await reloadLiveLeap();
                                      showToast("Activity registration reopened for 3 days.");
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error ? err.message : "Reopen failed.",
                                        "err"
                                      );
                                    } finally {
                                      setLiveBusy(false);
                                    }
                                  }}
                                >
                                  Reopen (+3d)
                                </Button>
                              ))}
                            {win && (
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                disabled={liveBusy}
                                className="h-8 gap-1 text-xs"
                                onClick={() => setDeleteLiveWindowTarget(win)}
                              >
                                <Trash2 className="h-3 w-3" />
                                Delete
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="training" className="mt-4 space-y-5">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <PlusCircle className="h-4 w-4 text-primary" />
                      Create Training Programme
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleLiveCreateProgramme} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                      <div className="sm:col-span-2">
                        <Label className="text-[11px] text-muted-foreground">Programme Title *</Label>
                        <Input
                          value={progTitle}
                          onChange={(e) => setProgTitle(e.target.value)}
                          placeholder="e.g. DP Sprint"
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] text-muted-foreground">Category *</Label>
                        <select
                          aria-label="Programme Category"
                          value={progCategory}
                          onChange={(e) => setProgCategory(e.target.value)}
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="Technical">Technical</option>
                          <option value="Aptitude">Aptitude</option>
                          <option value="Soft Skills">Soft Skills</option>
                          <option value="Placement">Placement</option>
                        </select>
                      </div>
                      <div>
                        <Label className="text-[11px] text-muted-foreground">Target Batch *</Label>
                        <Input
                          value={defaultLiveBatch}
                          onChange={(e) => setLiveFormBatch(e.target.value)}
                          placeholder="e.g. 2027"
                          className="mt-1 h-9 font-mono text-xs"
                          required
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <Label className="text-[11px] text-muted-foreground">
                          Link to Activity / Event (Optional — restricts session dates to activity dates)
                        </Label>
                        <select
                          aria-label="Link Programme to Activity"
                          value={progActivityId}
                          onChange={(e) => setProgActivityId(e.target.value)}
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="">No activity linked (unrestricted dates)</option>
                          {liveActivities.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.title} · {formatDatesInTextDDMMYYYY(a.dateLabel)} (Batch {a.batchNo})
                            </option>
                          ))}
                        </select>
                      </div>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={liveBusy || !liveModulesAvailable}
                        className="sm:col-span-4 h-9 text-xs"
                      >
                        Create Training Track
                      </Button>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <CalendarPlus className="h-4 w-4 text-primary" />
                      Schedule LEAP Training Session
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleLiveCreateSession} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                      <div className="col-span-2 sm:col-span-3">
                        <Label className="text-[11px] text-muted-foreground">Select Programme *</Label>
                        <select
                          aria-label="Select Programme"
                          value={resolvedSessionProgId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setLiveSessionProgId(nextId);
                            if (nextId !== "__custom") {
                              const picked = liveProgrammes.find((p) => p.id === nextId);
                              if (picked) {
                                setSessTrack(picked.title);
                                setLiveFormBatch(picked.batchNo);
                                setLiveSelectedProgFilter(picked.id);
                                const linkedAct = picked.activityId
                                  ? liveActivities.find((a) => a.id === picked.activityId)
                                  : undefined;
                                if (linkedAct?.startDate) {
                                  const endBound = linkedAct.endDate ?? linkedAct.startDate;
                                  if (sessDate < linkedAct.startDate || sessDate > endBound) {
                                    setSessDate(linkedAct.startDate);
                                  }
                                }
                              }
                            }
                          }}
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          {liveProgrammes.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title} · Batch {p.batchNo} ({p.category})
                            </option>
                          ))}
                          <option value="__custom">Custom Track (Unlinked)</option>
                        </select>
                      </div>
                      <div className="col-span-2 sm:col-span-3">
                        <Label className="text-[11px] text-muted-foreground">Session Topic Title *</Label>
                        <Input
                          value={sessTitle}
                          onChange={(e) => setSessTitle(e.target.value)}
                          placeholder="e.g. Arrays & Two Pointers"
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      {resolvedSessionProgId === "__custom" ? (
                        <>
                          <div className="col-span-1">
                            <Label className="text-[11px] text-muted-foreground">Track Name *</Label>
                            <Input
                              value={sessTrack}
                              onChange={(e) => setSessTrack(e.target.value)}
                              placeholder="e.g. Aptitude Booster"
                              className="mt-1 h-9 text-xs"
                              required
                            />
                          </div>
                          <div className="col-span-1">
                            <Label className="text-[11px] text-muted-foreground">Target Batch *</Label>
                            <Input
                              value={defaultLiveBatch}
                              onChange={(e) => setLiveFormBatch(e.target.value)}
                              placeholder="e.g. 2027"
                              className="mt-1 h-9 font-mono text-xs"
                              required
                            />
                          </div>
                        </>
                      ) : (
                        <div className="col-span-2">
                          <Label className="text-[11px] text-muted-foreground">Linked Track & Batch</Label>
                          <div className="mt-1 flex h-9 items-center justify-between rounded-lg border border-border/80 bg-muted/30 px-2.5 text-[11px] text-muted-foreground">
                            <span className="truncate font-medium text-foreground">
                              {selectedSessionProg?.title}
                            </span>
                            <span className="font-mono text-[10px]">
                              Batch {selectedSessionProg?.batchNo}
                            </span>
                          </div>
                        </div>
                      )}
                      <div className="col-span-1 sm:col-span-2">
                        <Label className="text-[11px] text-muted-foreground">
                          Session Date *{linkedSessionActivity?.startDate ? " (Activity Window)" : ""}
                        </Label>
                        <Input
                          type="date"
                          aria-label="Session Date"
                          value={sessDate}
                          min={linkedSessionActivity?.startDate ?? undefined}
                          max={
                            linkedSessionActivity?.endDate ??
                            linkedSessionActivity?.startDate ??
                            undefined
                          }
                          onChange={(e) => setSessDate(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div className="col-span-1 sm:col-span-2">
                        <Label className="text-[11px] text-muted-foreground">Time Slot</Label>
                        <Input
                          value={sessTime}
                          onChange={(e) => setSessTime(e.target.value)}
                          placeholder="e.g. 03:30 PM"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-4">
                        <Label className="text-[11px] text-muted-foreground">Venue / Room</Label>
                        <Input
                          value={liveSessVenue}
                          onChange={(e) => setLiveSessVenue(e.target.value)}
                          placeholder="e.g. Lab 302 / Seminar Hall"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                      <div className="col-span-2 flex items-end">
                        <Button
                          type="submit"
                          size="sm"
                          disabled={liveBusy || !liveModulesAvailable}
                          className="h-9 w-full text-xs"
                        >
                          Schedule Session
                        </Button>
                      </div>
                      {linkedSessionActivity ? (
                        <div className="col-span-2 sm:col-span-6 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-[11px] text-foreground">
                          Linked Activity: <strong>{linkedSessionActivity.title}</strong> · Allowed session dates:{" "}
                          <strong className="font-mono">
                            {linkedSessionActivity.startDate
                              ? linkedSessionActivity.endDate &&
                                linkedSessionActivity.endDate !== linkedSessionActivity.startDate
                                ? `${formatDateDDMMYYYY(linkedSessionActivity.startDate)} to ${formatDateDDMMYYYY(linkedSessionActivity.endDate)}`
                                : formatDateDDMMYYYY(linkedSessionActivity.startDate)
                              : formatDatesInTextDDMMYYYY(linkedSessionActivity.dateLabel)}
                          </strong>
                          . Attendance can only be marked after creating a session, for enrolled LEAP students.
                        </div>
                      ) : selectedSessionProg ? (
                        <div className="col-span-2 sm:col-span-6 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                          Not linked to an activity yet. Link an activity to{" "}
                          <strong className="text-foreground">{selectedSessionProg.title}</strong> below to restrict session dates to the event schedule.
                        </div>
                      ) : null}
                    </form>
                  </CardContent>
                </Card>
              </div>

              {(() => {
                const { groups, unlinkedSessions } = groupLeapSessionsByProgramme(
                  liveProgrammes,
                  liveSessions
                );
                const visibleGroups =
                  liveSelectedProgFilter === "ALL"
                    ? groups
                    : groups.filter((g) => g.programme.id === liveSelectedProgFilter);

                const getRegSummaryForBatch = (batchNo: string) => {
                  const norm = batchNo.trim().toUpperCase();
                  const batchApps = liveApps.filter(
                    (a) => norm === "ALL" || a.batchNo.trim().toUpperCase() === norm
                  );
                  const accepted = batchApps.filter((a) => a.enrollmentDecision === "ACCEPTED").length;
                  const pending = batchApps.filter((a) => a.enrollmentDecision === "PENDING").length;
                  const batchWin = liveWindows.find(
                    (w) =>
                      w.targetType === "ENROLLMENT" &&
                      (w.batchNo.trim().toUpperCase() === norm || w.batchNo.trim().toUpperCase() === "ALL")
                  );
                  const winStatus = batchWin ? computeRegistrationWindowStatus(batchWin, nowMs) : null;
                  const batchActivities = liveActivities.filter(
                    (a) => norm === "ALL" || a.batchNo.trim().toUpperCase() === norm
                  );
                  const activityRegs = batchActivities.reduce(
                    (sum, a) => sum + a.registeredStudents.length,
                    0
                  );
                  return { accepted, pending, winStatus, activityCount: batchActivities.length, activityRegs };
                };

                const renderLiveSessionsTable = (rows: LiveLeapTrainingSessionItem[]) => (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Session</TableHead>
                        <TableHead>Batch / Track</TableHead>
                        <TableHead>Title &amp; Venue</TableHead>
                        <TableHead>Schedule</TableHead>
                        <TableHead className="text-center">Attendance</TableHead>
                        <TableHead className="text-center">Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((s) => (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-semibold">
                            #{s.sessionNumber}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <span className="font-mono text-foreground">{s.batchNo}</span> · {s.track}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium text-foreground">{s.title}</div>
                            <div className="text-[11px] text-muted-foreground">{s.venue}</div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {formatDatesInTextDDMMYYYY(s.dateLabel)} · {s.timeLabel}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            {s.presentCount + s.absentCount > 0
                              ? `${s.presentCount}P / ${s.absentCount}A`
                              : "Unmarked"}
                          </TableCell>
                          <TableCell className="text-center">
                            <Badge
                              variant={
                                s.status === "CONDUCTED"
                                  ? "success"
                                  : s.status === "SUSPENDED" || s.status === "CANCELLED"
                                    ? "outline"
                                    : "warning"
                              }
                            >
                              {s.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex gap-1.5">
                              {s.status !== "SUSPENDED" && s.status !== "CANCELLED" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={liveBusy}
                                  className="h-7 text-[11px]"
                                  onClick={() => openLiveAttendanceDialog(s)}
                                >
                                  {s.status === "CONDUCTED" ? "Update Attendance" : "Mark Attendance"}
                                </Button>
                              )}
                              {s.status === "SCHEDULED" && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={liveBusy}
                                    className="h-7 text-[11px] text-amber-600"
                                    onClick={() => {
                                      setLiveSuspendReason("");
                                      setLiveSuspendSess({ session: s, mode: "SUSPENDED" });
                                    }}
                                  >
                                    Suspend
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={liveBusy}
                                    className="h-7 text-[11px] text-destructive"
                                    onClick={() => {
                                      setLiveSuspendReason("");
                                      setLiveSuspendSess({ session: s, mode: "CANCELLED" });
                                    }}
                                  >
                                    Cancel
                                  </Button>
                                </>
                              )}
                            </div>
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
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            Select a Programme to filter its sessions &amp; registration standing
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={liveSelectedProgFilter === "ALL" ? "default" : "outline"}
                              className="h-7 text-[11px]"
                              onClick={() => setLiveSelectedProgFilter("ALL")}
                            >
                              All Programmes ({liveProgrammes.length})
                            </Button>
                            {liveProgrammes.map((p) => (
                              <Button
                                key={`chip-${p.id}`}
                                type="button"
                                size="sm"
                                variant={liveSelectedProgFilter === p.id ? "default" : "outline"}
                                className="h-7 text-[11px]"
                                onClick={() => {
                                  setLiveSelectedProgFilter(p.id);
                                  setLiveSessionProgId(p.id);
                                  setSessTrack(p.title);
                                  setLiveFormBatch(p.batchNo);
                                }}
                              >
                                {p.title}
                              </Button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                          {liveProgrammes.map((p) => {
                            const selected = liveSelectedProgFilter === p.id;
                            const reg = getRegSummaryForBatch(p.batchNo);
                            const linkedAct = p.activityId
                              ? liveActivities.find((a) => a.id === p.activityId)
                              : undefined;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  const next = selected ? "ALL" : p.id;
                                  setLiveSelectedProgFilter(next);
                                  if (next !== "ALL") {
                                    setLiveSessionProgId(p.id);
                                    setSessTrack(p.title);
                                    setLiveFormBatch(p.batchNo);
                                    if (linkedAct?.startDate) {
                                      setSessDate(linkedAct.startDate);
                                    }
                                  }
                                }}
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
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    Batch {p.batchNo} · {p.sessionsCount} session(s)
                                  </span>
                                </div>
                                <div className="mt-1.5 font-semibold text-foreground">{p.title}</div>
                                <div className="text-muted-foreground">Coordinator: {p.coordinatorName}</div>
                                <div className="mt-1.5">
                                  {linkedAct ? (
                                    <Badge variant="success" className="text-[10px]">
                                      Activity: {linkedAct.title}
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                      No Activity Linked
                                    </Badge>
                                  )}
                                </div>
                                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                                  <Badge variant={reg.winStatus === "OPEN" ? "success" : "secondary"} className="text-[10px]">
                                    {reg.winStatus ? `Reg ${reg.winStatus}` : "No Window"}
                                  </Badge>
                                  <span className="text-muted-foreground">
                                    {reg.accepted} Enrolled · {reg.pending} Pending
                                    {reg.activityCount > 0 ? ` · ${reg.activityRegs} Event Regs` : ""}
                                  </span>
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
                            title="No LEAP programmes or sessions scheduled"
                            description="Create a training programme first, then schedule sessions under it and mark cohort attendance."
                          />
                        </CardContent>
                      </Card>
                    ) : (
                      <>
                        {visibleGroups.map(({ programme, sessions: progSessions }) => {
                          const reg = getRegSummaryForBatch(programme.batchNo);
                          const linkedAct = programme.activityId
                            ? liveActivities.find((a) => a.id === programme.activityId)
                            : undefined;
                          const compatibleActs = liveActivities.filter(
                            (a) =>
                              programme.batchNo.toUpperCase() === "ALL" ||
                              a.batchNo.toUpperCase() === "ALL" ||
                              a.batchNo.toUpperCase() === programme.batchNo.toUpperCase()
                          );
                          return (
                            <Card key={`group-${programme.id}`}>
                              <CardHeader className="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <CardTitle className="text-base">{programme.title}</CardTitle>
                                    <Badge variant="outline" className="text-[10px]">
                                      {programme.category}
                                    </Badge>
                                    <Badge variant="secondary" className="font-mono text-[10px]">
                                      Batch {programme.batchNo}
                                    </Badge>
                                    {linkedAct && (
                                      <Badge variant="success" className="text-[10px]">
                                        Linked: {linkedAct.title} ({formatDatesInTextDDMMYYYY(linkedAct.dateLabel)})
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground">
                                    Coordinator: {programme.coordinatorName} · Registration:{" "}
                                    {reg.winStatus ?? "No Active Window"} ({reg.accepted} Enrolled, {reg.pending} Pending)
                                    {reg.activityCount > 0
                                      ? ` · ${reg.activityCount} Batch Event(s) (${reg.activityRegs} registered)`
                                      : ""}
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <select
                                    aria-label={`Linked activity for ${programme.title}`}
                                    disabled={liveBusy}
                                    value={programme.activityId ?? ""}
                                    onChange={(e) =>
                                      void handleLiveLinkProgrammeActivity(
                                        programme.id,
                                        e.target.value || null
                                      )
                                    }
                                    className="h-7 rounded-md border border-input bg-background px-2 text-[11px]"
                                  >
                                    <option value="">No Linked Activity</option>
                                    {compatibleActs.map((a) => (
                                      <option key={a.id} value={a.id}>
                                        Link: {a.title} ({formatDatesInTextDDMMYYYY(a.dateLabel)})
                                      </option>
                                    ))}
                                  </select>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-[11px]"
                                    onClick={() => {
                                      setLiveSessionProgId(programme.id);
                                      setSessTrack(programme.title);
                                      setLiveFormBatch(programme.batchNo);
                                      setLiveSelectedProgFilter(programme.id);
                                      if (linkedAct?.startDate) {
                                        setSessDate(linkedAct.startDate);
                                      }
                                    }}
                                  >
                                    Target for New Session ({progSessions.length})
                                  </Button>
                                </div>
                              </CardHeader>
                              <CardContent className="px-0 pb-2">
                                {progSessions.length === 0 ? (
                                  <div className="px-6 py-4 text-xs text-muted-foreground">
                                    No sessions scheduled under <strong>{programme.title}</strong> yet. Use the Schedule Session form above with this programme selected.
                                  </div>
                                ) : (
                                  renderLiveSessionsTable(progSessions)
                                )}
                              </CardContent>
                            </Card>
                          );
                        })}

                        {liveSelectedProgFilter === "ALL" && unlinkedSessions.length > 0 && (
                          <Card>
                            <CardHeader className="pb-2">
                              <CardTitle className="text-base">
                                Other / Custom Track Sessions ({unlinkedSessions.length})
                              </CardTitle>
                            </CardHeader>
                            <CardContent className="px-0 pb-2">
                              {renderLiveSessionsTable(unlinkedSessions)}
                            </CardContent>
                          </Card>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
            </TabsContent>

            <TabsContent value="tests" className="mt-4 space-y-5">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Create LEAP Mock Assessment</CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleLiveCreateMockTest} className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                    <Input
                      value={testTitle}
                      onChange={(e) => setTestTitle(e.target.value)}
                      placeholder="Test title (e.g. System Design Mock #1)"
                      className="sm:col-span-2 h-9 text-xs"
                      required
                    />
                    <Input
                      value={defaultLiveBatch}
                      onChange={(e) => setLiveFormBatch(e.target.value)}
                      placeholder="Batch"
                      className="h-9 font-mono text-xs"
                      required
                    />
                    <Input
                      type="date"
                      value={testDate}
                      onChange={(e) => setTestDate(e.target.value)}
                      className="h-9 text-xs"
                      required
                    />
                    <Input
                      value={liveTestDuration}
                      onChange={(e) => setLiveTestDuration(e.target.value)}
                      placeholder="90 mins"
                      className="h-9 text-xs"
                    />
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        min={1}
                        max={500}
                        value={testMaxMarks}
                        onChange={(e) => setTestMaxMarks(e.target.value)}
                        placeholder="Max"
                        className="h-9 w-20 text-xs"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={liveBusy || !liveModulesAvailable}
                        className="h-9 flex-1 text-xs"
                      >
                        Create
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              {liveMockTests.length === 0 ? (
                <EmptyState
                  title="No LEAP mock assessments created"
                  description="Create a mock assessment above to record scores or publish results for your cohort."
                />
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {liveMockTests.map((t) => (
                    <Card key={t.id}>
                      <CardContent className="space-y-3 p-4 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            Batch {t.batchNo}
                          </Badge>
                          <Badge
                            variant={
                              t.status === "PUBLISHED" || t.status === "COMPLETED"
                                ? "success"
                                : "warning"
                            }
                            className="text-[10px]"
                          >
                            {t.status}
                          </Badge>
                        </div>
                        <div className="text-sm font-semibold text-foreground">{t.title}</div>
                        <div className="text-muted-foreground">
                          {formatDatesInTextDDMMYYYY(t.dateLabel)} · {t.duration} · Max {t.maxMarks} marks
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={liveBusy}
                          className="w-full text-xs"
                          onClick={() => openLiveGradingDialog(t)}
                        >
                          Enter Marks / Publish Results
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>

          {/* Live Attendance Roster Dialog */}
          <Dialog
            open={Boolean(liveAttSess)}
            onOpenChange={(o) => !o && setLiveAttSess(null)}
            title={
              liveAttSess
                ? `LEAP Attendance — Session #${liveAttSess.sessionNumber}: ${liveAttSess.title}`
                : "Mark LEAP Attendance"
            }
            footer={
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => setLiveAttSess(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={liveBusy}
                  onClick={() => void handleLiveSaveAttendance()}
                >
                  {liveBusy ? "Saving..." : "Save Session Attendance"}
                </Button>
              </>
            }
          >
            {liveAttSess && (() => {
              const {
                allBatchCount,
                enrolledCohort,
                displayedCohort,
                linkedAct,
                registeredCount,
              } = getAttendanceEligibleCohort(liveAttSess, liveAttOnlyRegistered);
              const excludedCount = Math.max(0, allBatchCount - enrolledCohort.length);
              return (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2">
                    <div className="space-y-0.5">
                      <span className="text-muted-foreground">
                        Batch <strong className="font-mono text-foreground">{liveAttSess.batchNo}</strong> ·{" "}
                        {displayedCohort.length} eligible enrolled LEAP student(s)
                      </span>
                      {excludedCount > 0 && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300">
                          {excludedCount} non-enrolled / Willing: No student(s) automatically excluded.
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {linkedAct && registeredCount > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant={liveAttOnlyRegistered ? "default" : "outline"}
                          className="h-7 text-[11px]"
                          onClick={() => setLiveAttOnlyRegistered((prev) => !prev)}
                        >
                          {liveAttOnlyRegistered
                            ? `Registered for Event (${registeredCount})`
                            : `Showing All Enrolled (${enrolledCohort.length})`}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px]"
                        onClick={() => {
                          const allPresent: Record<string, "PRESENT" | "ABSENT"> = { ...liveAttRoster };
                          displayedCohort.forEach((st) => {
                            allPresent[st.id] = "PRESENT";
                          });
                          setLiveAttRoster(allPresent);
                        }}
                      >
                        Mark All Present
                      </Button>
                    </div>
                  </div>
                  {displayedCohort.length === 0 ? (
                    <div className="rounded-lg border border-border p-4 text-center text-muted-foreground">
                      No enrolled LEAP students (Willing: Yes &amp; Accepted) available for this roster.
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {displayedCohort.map((st) => {
                        const state = liveAttRoster[st.id] ?? "PRESENT";
                        return (
                          <div
                            key={st.id}
                            className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                          >
                            <div>
                              <span className="font-mono font-semibold text-primary">{st.rollNo}</span>
                              <span className="ml-2 font-medium text-foreground">{st.name}</span>
                            </div>
                            <div className="flex gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant={state === "PRESENT" ? "default" : "outline"}
                                className="h-7 px-2.5 text-[11px]"
                                onClick={() =>
                                  setLiveAttRoster((prev) => ({ ...prev, [st.id]: "PRESENT" }))
                                }
                              >
                                Present
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant={state === "ABSENT" ? "destructive" : "outline"}
                                className="h-7 px-2.5 text-[11px]"
                                onClick={() =>
                                  setLiveAttRoster((prev) => ({ ...prev, [st.id]: "ABSENT" }))
                                }
                              >
                                Absent
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </Dialog>

          {/* Live Suspend/Cancel Session Dialog */}
          <Dialog
            open={Boolean(liveSuspendSess)}
            onOpenChange={(o) => !o && setLiveSuspendSess(null)}
            title={
              liveSuspendSess
                ? `${liveSuspendSess.mode === "SUSPENDED" ? "Suspend" : "Cancel"} Session #${
                    liveSuspendSess.session.sessionNumber
                  }`
                : "Update Session"
            }
            footer={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setLiveSuspendSess(null)}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={liveBusy}
                  onClick={() => void handleLiveConfirmSuspend()}
                >
                  Confirm {liveSuspendSess?.mode}
                </Button>
              </>
            }
          >
            <div className="space-y-2 text-xs">
              <Label className="text-xs">Reason *</Label>
              <Textarea
                value={liveSuspendReason}
                onChange={(e) => setLiveSuspendReason(e.target.value)}
                placeholder="Reason (minimum 3 characters)..."
                rows={3}
              />
            </div>
          </Dialog>

          {/* Live Activity Registrations Dialog */}
          <Dialog
            open={Boolean(liveActViewTarget)}
            onOpenChange={(o) => !o && setLiveActViewTarget(null)}
            title={
              liveActViewTarget
                ? `Registrations — ${liveActViewTarget.title}`
                : "Activity Registrations"
            }
          >
            {liveActViewTarget && (
              <div className="space-y-2 text-xs">
                {liveActViewTarget.registeredStudents.length === 0 ? (
                  <p className="text-muted-foreground">No students have registered yet.</p>
                ) : (
                  liveActViewTarget.registeredStudents.map((st) => (
                    <div
                      key={st.studentId}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                    >
                      <span>
                        <strong className="font-mono text-primary">{st.rollNo}</strong> · {st.name}
                      </span>
                      <Badge variant="success" className="text-[10px]">
                        Registered
                      </Badge>
                    </div>
                  ))
                )}
              </div>
            )}
          </Dialog>

          {/* Live Mock Test Grading Dialog */}
          <Dialog
            open={Boolean(liveGradeTest)}
            onOpenChange={(o) => !o && setLiveGradeTest(null)}
            title={liveGradeTest ? `Marks Entry — ${liveGradeTest.title}` : "Enter Marks"}
            footer={
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => setLiveGradeTest(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={liveBusy}
                  onClick={() => void handleLiveSaveMockResults("DRAFT")}
                >
                  Save Draft
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={liveBusy}
                  onClick={() => void handleLiveSaveMockResults("PUBLISHED")}
                >
                  Publish Results
                </Button>
              </>
            }
          >
            {liveGradeTest && (() => {
              const cohort = getEnrolledCohortForTarget(liveGradeTest.batchNo);
              return (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1 text-xs">
                  {cohort.length === 0 ? (
                    <p className="text-muted-foreground">
                      No enrolled LEAP students (Willing: Yes &amp; Accepted) found in batch {liveGradeTest.batchNo}.
                    </p>
                  ) : (
                    cohort.map((st) => {
                      const entry = liveMarksDraft[st.id] ?? {
                        score: "",
                        absent: false,
                        remarks: "",
                      };
                      return (
                        <div
                          key={st.id}
                          className="grid grid-cols-1 gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-12 sm:items-center"
                        >
                          <div className="sm:col-span-4">
                            <span className="font-mono font-semibold text-primary">{st.rollNo}</span>
                            <div className="truncate font-medium">{st.name}</div>
                          </div>
                          <div className="sm:col-span-3">
                            <Input
                              type="number"
                              min={0}
                              max={liveGradeTest.maxMarks}
                              disabled={entry.absent}
                              value={entry.score}
                              onChange={(e) =>
                                setLiveMarksDraft((prev) => ({
                                  ...prev,
                                  [st.id]: { ...entry, score: e.target.value },
                                }))
                              }
                              placeholder={`0–${liveGradeTest.maxMarks}`}
                              className="h-8 text-xs"
                            />
                          </div>
                          <label className="inline-flex items-center gap-1.5 sm:col-span-2">
                            <input
                              type="checkbox"
                              checked={entry.absent}
                              onChange={(e) =>
                                setLiveMarksDraft((prev) => ({
                                  ...prev,
                                  [st.id]: { ...entry, absent: e.target.checked },
                                }))
                              }
                            />
                            <span>Absent</span>
                          </label>
                          <div className="sm:col-span-3">
                            <Input
                              value={entry.remarks}
                              onChange={(e) =>
                                setLiveMarksDraft((prev) => ({
                                  ...prev,
                                  [st.id]: { ...entry, remarks: e.target.value },
                                }))
                              }
                              placeholder="Remarks"
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })()}
          </Dialog>
          {/* Live Student LEAP Details & Drill-Down Dialog */}
          <Dialog
            open={Boolean(liveDrillStudent)}
            onOpenChange={(o) => !o && setLiveDrillStudentId(null)}
            maxWidthClass="max-w-2xl"
            title={
              liveDrillStudent
                ? `${liveDrillStudent.name} (${liveDrillStudent.rollNo}) — LEAP Student Details`
                : "LEAP Student Details"
            }
            description="Cohort academic standing, PACC allocation, LEAP session attendance, coding links, and mock test results."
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
              const conductedSessions = liveSessions.filter((s) => s.status === "CONDUCTED");
              const presentCount = conductedSessions.filter(
                (s) => s.attendanceByStudentId[liveDrillStudent.id] === "PRESENT"
              ).length;
              const leapAttPct =
                conductedSessions.length > 0
                  ? Math.round((presentCount / conductedSessions.length) * 1000) / 10
                  : null;
              const registeredActs = liveActivities.filter((a) =>
                a.registeredStudents.some((r) => r.studentId === liveDrillStudent.id)
              );

              return (
                <div className="space-y-4 text-xs">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                      <div className="text-muted-foreground">Verified SGI</div>
                      <div className="font-mono text-base font-bold text-primary">
                        {liveDrillStudent.latestSgi !== null
                          ? liveDrillStudent.latestSgi.toFixed(2)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                      <div className="text-muted-foreground">CGPA</div>
                      <div className="font-mono text-base font-bold">
                        {liveDrillStudent.latestCgpa !== null
                          ? liveDrillStudent.latestCgpa.toFixed(2)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                      <div className="text-muted-foreground">LEAP Attendance</div>
                      <div className="font-mono text-base font-bold">
                        {leapAttPct !== null ? `${leapAttPct.toFixed(1)}%` : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                      <div className="text-muted-foreground">PACC Tier</div>
                      <div className="mt-1">
                        <select
                          aria-label={`Detail PACC tier for ${liveDrillStudent.name}`}
                          disabled={liveBusy || !livePaccAvailable}
                          value={liveDrillStudent.leapTier ?? ""}
                          onChange={(e) =>
                            void handleLiveAssignPaccTier(
                              liveDrillStudent.id,
                              liveDrillStudent.rollNo,
                              (e.target.value || null) as LeapPaccTier | null
                            )
                          }
                          className="h-7 rounded-md border border-input bg-card px-2 font-mono text-xs"
                        >
                          <option value="">Unassigned</option>
                          <option value="ELITE">ELITE</option>
                          <option value="SUPER">SUPER</option>
                          <option value="ADVANCE">ADVANCE</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        {liveDrillStudent.department} · Section {liveDrillStudent.classSection} · Batch{" "}
                        {liveDrillStudent.batchNo} · Sem {liveDrillStudent.currentSemester}
                      </span>
                      <Badge
                        variant={stuApp?.enrollmentDecision === "ACCEPTED" ? "success" : "outline"}
                        className="text-[10px]"
                      >
                        Enrollment: {stuApp?.enrollmentDecision ?? "NOT SUBMITTED"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{liveDrillStudent.email || "Email unavailable"}</p>
                    <div className="flex flex-wrap gap-3 pt-1 text-[11px]">
                      {stuApp?.fields.leetcodeUrl && (
                        <a
                          href={stuApp.fields.leetcodeUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          LeetCode (LEAP) <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {stuApp?.fields.hackerrankUrl && (
                        <a
                          href={stuApp.fields.hackerrankUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          HackerRank (LEAP) <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {liveDrillStudent.codingLinks.map((cl) => (
                        <a
                          key={cl.platform}
                          href={cl.profileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          {cl.platform} ({cl.syncStatus}) <ExternalLink className="h-3 w-3" />
                        </a>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-border p-3">
                      <div className="mb-1.5 font-semibold text-foreground">
                        LEAP Session Attendance ({presentCount}/{conductedSessions.length} conducted)
                      </div>
                      {liveSessions.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">No LEAP sessions recorded yet.</p>
                      ) : (
                        <div className="max-h-40 space-y-1 overflow-y-auto">
                          {liveSessions.slice(0, 8).map((sess) => {
                            const att = sess.attendanceByStudentId[liveDrillStudent.id];
                            return (
                              <div key={sess.id} className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="truncate">
                                  #{sess.sessionNumber} {sess.title}
                                </span>
                                <Badge
                                  variant={
                                    att === "PRESENT"
                                      ? "success"
                                      : att === "ABSENT"
                                        ? "destructive"
                                        : "outline"
                                  }
                                  className="text-[9px]"
                                >
                                  {att ?? sess.status}
                                </Badge>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-border p-3">
                      <div className="mb-1.5 font-semibold text-foreground">
                        Mock Test Results &amp; Activity Registrations
                      </div>
                      {liveMockTests.length === 0 && registeredActs.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          No mock tests or activity registrations found yet.
                        </p>
                      ) : (
                        <div className="max-h-40 space-y-1.5 overflow-y-auto">
                          {liveMockTests.slice(0, 6).map((t) => {
                            const res = t.resultsByStudentId[liveDrillStudent.id];
                            return (
                              <div key={t.id} className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="truncate">{t.title}</span>
                                <span className="font-mono font-semibold text-primary">
                                  {res?.isAbsent
                                    ? "ABSENT"
                                    : res?.scoredMarks !== null && res?.scoredMarks !== undefined
                                      ? `${res.scoredMarks}/${t.maxMarks}`
                                      : t.status}
                                </span>
                              </div>
                            );
                          })}
                          {registeredActs.length > 0 && (
                            <div className="border-t border-border pt-1.5 text-[11px] text-muted-foreground">
                              Registered Events: {registeredActs.map((a) => a.title).join(", ")}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
          </Dialog>

          {/* Live Delete Registration Window Dialog */}
          <Dialog
            open={Boolean(deleteLiveWindowTarget)}
            onOpenChange={(o) => !o && !liveBusy && setDeleteLiveWindowTarget(null)}
            title={
              deleteLiveWindowTarget
                ? `Delete Registration Window: ${deleteLiveWindowTarget.title}`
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
                  onClick={() => setDeleteLiveWindowTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={liveBusy}
                  onClick={async () => {
                    if (!deleteLiveWindowTarget) return;
                    setLiveBusy(true);
                    try {
                      await deleteLiveLeapWindowRpc(
                        deleteLiveWindowTarget.id,
                        "Deleted manually by Mentor"
                      );
                      setDeleteLiveWindowTarget(null);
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
            {deleteLiveWindowTarget && (
              <div className="space-y-1 text-xs text-muted-foreground">
                <div>
                  Batch: <strong className="font-mono text-foreground">{deleteLiveWindowTarget.batchNo}</strong>
                </div>
                <div>
                  Type: <strong className="font-mono text-foreground">{deleteLiveWindowTarget.targetType}</strong>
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
      portal="mentor"
      title="Mentor LEAP Console"
      subtitle="Applications, Student Drill-Down, PACC Tiers, Sessions, Activities, Tests & Notices"
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "LEAP Management" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Mentor LEAP Governance Console" />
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

        {/* Sessions Needing Attendance Banner (mentor_leap_dashboard.php parity) */}
        {sessionsNeedingAttendance.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                <strong>{sessionsNeedingAttendance.length} scheduled training session(s)</strong>{" "}
                await attendance marking (`{sessionsNeedingAttendance[0]?.title}`).
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canMutate}
              className="h-7 text-xs"
              onClick={() => {
                setActiveTab("training");
                openAttendanceDialog(sessionsNeedingAttendance[0]);
              }}
            >
              Mark Attendance Now
            </Button>
          </div>
        )}

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard
            label="Active LEAP Students"
            value={`${students.filter((s) => s.leapTier !== null).length}`}
            subtext="Verified cohort memberships"
            icon={Award}
          />
          <KpiCard
            label="Pending Apps / Mod Reqs"
            value={`${(govSnap?.applications ?? []).filter((a) => a.enrollmentDecision === "PENDING").length} / ${pendingModRequestsCount}`}
            subtext="Initial review / Modification queue"
            badgeTone="warning"
            icon={Users}
          />
          <KpiCard
            label="Unassigned PACC"
            value={`${unassignedPaccCount}`}
            subtext="Cohort students without tier"
            badgeTone={unassignedPaccCount > 0 ? "warning" : "positive"}
            icon={Lock}
          />
          <KpiCard
            label="Training Programs"
            value={`${programmes.length}`}
            subtext={`${sessions.length} tracked sessions`}
            icon={ClipboardCheck}
          />
          <KpiCard
            label="Mock Tests & Activities"
            value={`${tests.length} / ${govSnap?.activities.length ?? 0}`}
            subtext="Assessments / Open Events"
            icon={FileSpreadsheet}
          />
        </section>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="apps">
              Applications &amp; Modifications ({pendingModRequestsCount})
            </TabsTrigger>
            <TabsTrigger value="windows">Registration Deadlines</TabsTrigger>
            <TabsTrigger value="pacc">PACC &amp; Cohort</TabsTrigger>
            <TabsTrigger value="training">Training &amp; Attendance</TabsTrigger>
            <TabsTrigger value="activities">Activities</TabsTrigger>
            <TabsTrigger value="tests">Tests &amp; Marks</TabsTrigger>
            <TabsTrigger value="notices">LEAP Notices</TabsTrigger>
          </TabsList>

          {/* 1. Applications & Modification Requests Queue */}
          <TabsContent value="apps" className="space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center justify-between text-base">
                  <span>Application Modification Requests Queue</span>
                  <Badge variant={pendingModRequestsCount > 0 ? "warning" : "outline"}>
                    {pendingModRequestsCount} Pending
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {allModRequests.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No student modification requests submitted yet.
                  </p>
                ) : (
                  allModRequests.map((req) => (
                    <LeapModificationRequestCard
                      key={req.id}
                      req={req}
                      actions={
                        req.decision === "PENDING" ? (
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={!canMutate}
                              className="h-7 gap-1 text-[11px]"
                              onClick={() => {
                                setModDecisionRemarks("");
                                setModDecisionTarget({ req, decision: "REJECTED" });
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={!canMutate}
                              className="h-7 gap-1 text-[11px]"
                              onClick={() => {
                                setModDecisionRemarks(
                                  "Approved requested field modification."
                                );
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
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Student LEAP Enrollment Applications (Submitted &amp; Locked)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(govSnap?.applications ?? []).map((app) => (
                  <div
                    key={app.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/25 p-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-primary">
                          {app.studentRoll}
                        </span>
                        <span className="text-sm font-semibold">{app.studentName}</span>
                        <Badge
                          variant={
                            app.enrollmentDecision === "ACCEPTED"
                              ? "success"
                              : app.enrollmentDecision === "PENDING"
                                ? "warning"
                                : "destructive"
                          }
                          className="text-[10px]"
                        >
                          {app.enrollmentDecision}
                        </Badge>
                        <LeapLifecycleBadge
                          state={app.lifecycleState}
                          isLocked={app.isLocked}
                        />
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 text-xs text-primary">
                        {app.fields.leetcodeUrl && (
                          <a
                            href={app.fields.leetcodeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 hover:underline"
                          >
                            LeetCode <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {app.fields.hackerrankUrl && (
                          <a
                            href={app.fields.hackerrankUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 hover:underline"
                          >
                            HackerRank <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        <span className="font-mono text-[11px] text-muted-foreground">
                          Willingness: {app.fields.willing}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1 text-xs"
                        onClick={() => setHistoryApp(app)}
                      >
                        <History className="h-3.5 w-3.5" />
                        History ({app.history.length})
                      </Button>
                      {app.enrollmentDecision === "PENDING" && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={!canMutate}
                            className="h-8 gap-1 text-xs"
                            onClick={() => setRejectAppId(app.id)}
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={!canMutate}
                            className="h-8 gap-1 text-xs"
                            onClick={() => acceptApp(app.id)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Accept
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 1B. Registration Deadlines, Auto-Closure & Reopen Audit Log */}
          <TabsContent value="windows" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarClock className="h-4 w-4 text-primary" />
                  Open New LEAP Registration Window
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handlePublishWindow} className="space-y-3 text-xs">
                  <div>
                    <Label className="text-xs">Window Title *</Label>
                    <Input
                      value={winTitle}
                      onChange={(e) => setWinTitle(e.target.value)}
                      placeholder="e.g. Semester 6 Supplementary LEAP Intake"
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Batch Code</Label>
                    <Input
                      value={winBatch}
                      onChange={(e) => setWinBatch(e.target.value)}
                      className="mt-1 h-9 font-mono text-xs"
                      required
                    />
                  </div>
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
                  <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                    Publish Enforced Window
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Registration Windows &amp; Closure History ({govSnap?.windows.length ?? 0})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(govSnap?.windows ?? []).map((win) => {
                  const status = leapGovernanceService.getWindowStatus(win.id);
                  return (
                    <div
                      key={win.id}
                      className="rounded-xl border border-border/80 bg-muted/20 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-foreground">{win.title}</span>
                            <LeapWindowStatusBadge windowItem={win} nowMs={nowMs} />
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {win.targetType} · {win.batchNo}
                            </Badge>
                          </div>
                          <div className="mt-1.5">
                            <LeapWindowTimingSummary windowItem={win} nowMs={nowMs} />
                          </div>
                          <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                            Created by {win.createdBy} ({win.createdRole}) · Reopens:{" "}
                            {win.reopenedCount}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 text-[11px]"
                            onClick={() => setAuditWindow(win)}
                          >
                            <History className="h-3 w-3" />
                            Audit ({win.auditHistory.length})
                          </Button>
                          {status !== "CLOSED" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={!canMutate}
                              className="h-7 text-[11px]"
                              onClick={() => {
                                setCloseReason("");
                                setCloseTarget(win);
                              }}
                            >
                              Close Early
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              disabled={!canMutate}
                              className="h-7 gap-1 text-[11px]"
                              onClick={() => {
                                setReopenReason("");
                                setReopenNewCloseAt(toLocalDatetimeInput(72));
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
                                    actorRole: "mentor",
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
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 2. PACC & Clickable Student Drill-Down (mentor_leap_pacc.php parity) */}
          <TabsContent value="pacc">
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-base">
                  Assign PACC Placement Tier &amp; Inspect Cohort Profiles
                </CardTitle>
                <select
                  value={paccFilter}
                  onChange={(e) => setPaccFilter(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  <option value="ALL">All PACC Tiers</option>
                  <option value="ELITE">ELITE</option>
                  <option value="SUPER">SUPER</option>
                  <option value="ADVANCE">ADVANCE</option>
                  <option value="UNASSIGNED">Unassigned</option>
                </select>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Roll No</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead>Coding Profiles</TableHead>
                      <TableHead className="text-center">Current PACC</TableHead>
                      <TableHead className="text-center">Update Tier</TableHead>
                      <TableHead className="text-center">Profile</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {students
                      .filter((st) => {
                        if (paccFilter === "ALL") return true;
                        if (paccFilter === "UNASSIGNED") return st.leapTier === null;
                        return st.leapTier === paccFilter;
                      })
                      .map((st) => {
                        const matchedApp = (govSnap?.applications ?? []).find(
                          (a) => a.studentRoll === st.rollNo
                        );
                        return (
                          <TableRow key={st.id}>
                            <TableCell className="font-mono text-xs font-semibold">
                              {st.rollNo}
                            </TableCell>
                            <TableCell className="text-xs font-medium">
                              <div>{st.name}</div>
                              <div className="font-mono text-[10px] text-muted-foreground">
                                SGI {st.latestSgi.toFixed(2)} · CGPA {st.latestCgpa.toFixed(2)}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              {matchedApp ? (
                                <div className="flex flex-wrap gap-2 text-[11px] text-primary">
                                  <a
                                    href={matchedApp.fields.leetcodeUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 hover:underline"
                                  >
                                    LeetCode <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                  <a
                                    href={matchedApp.fields.hackerrankUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 hover:underline"
                                  >
                                    HackerRank <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                </div>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="text-center">
                              {st.leapTier ? (
                                <Badge variant="default" className="font-mono text-[10px]">
                                  {st.leapTier}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-[10px]">
                                  Unassigned
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-center">
                              <select
                                aria-label={`Assign PACC tier for ${st.name}`}
                                disabled={!canMutate}
                                value={st.leapTier ?? ""}
                                onChange={(e) =>
                                  assignPacc(
                                    st.rollNo,
                                    (e.target.value || null) as MentorAssignedStudent["leapTier"]
                                  )
                                }
                                className="h-8 rounded-md border border-input bg-card px-2 font-mono text-xs"
                              >
                                <option value="">Select Tier...</option>
                                <option value="ELITE">ELITE</option>
                                <option value="SUPER">SUPER</option>
                                <option value="ADVANCE">ADVANCE</option>
                              </select>
                            </TableCell>
                            <TableCell className="text-center">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 text-[11px]"
                                onClick={() => setDrillStudent(st)}
                              >
                                <Eye className="h-3 w-3" />
                                Drill-Down
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* 3. Training Programmes, Sessions & Attendance */}
          <TabsContent value="training" className="space-y-5">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <PlusCircle className="h-4 w-4 text-primary" />
                    Create Training Programme
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleCreateProgramme} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <div className="sm:col-span-2">
                      <Label className="text-[11px] text-muted-foreground">Programme Title *</Label>
                      <Input
                        value={progTitle}
                        onChange={(e) => setProgTitle(e.target.value)}
                        placeholder="e.g. Dynamic Programming Sprint"
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground">Category *</Label>
                      <select
                        aria-label="Preview Programme Category"
                        value={progCategory}
                        onChange={(e) => setProgCategory(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="Technical">Technical</option>
                        <option value="Aptitude">Aptitude</option>
                        <option value="Soft Skills">Soft Skills</option>
                      </select>
                    </div>
                    <div className="flex items-end">
                      <Button type="submit" size="sm" disabled={!canMutate} className="h-9 w-full text-xs">
                        Create Track
                      </Button>
                    </div>
                    <div className="sm:col-span-4">
                      <Label className="text-[11px] text-muted-foreground">
                        Link to Activity / Event (Optional — restricts session dates to activity dates)
                      </Label>
                      <select
                        aria-label="Preview Link Programme to Activity"
                        value={progActivityId}
                        onChange={(e) => setProgActivityId(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="">No activity linked</option>
                        {(govSnap?.activities ?? []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.title} ({formatDatesInTextDDMMYYYY(a.dateLabel)})
                          </option>
                        ))}
                      </select>
                    </div>
                  </form>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <CalendarPlus className="h-4 w-4 text-primary" />
                    Schedule Training Session
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {(() => {
                    const effectivePreviewProgId =
                      previewSessionProgId ||
                      (previewSelectedProgFilter !== "ALL"
                        ? previewSelectedProgFilter
                        : programmes[0]?.id ?? "__custom");
                    const selectedPreviewProg =
                      effectivePreviewProgId !== "__custom"
                        ? programmes.find((p) => p.id === effectivePreviewProgId)
                        : undefined;
                    const linkedPreviewAct = selectedPreviewProg?.activityId
                      ? (govSnap?.activities ?? []).find(
                          (a) => a.id === selectedPreviewProg.activityId
                        )
                      : undefined;
                    return (
                  <form onSubmit={handleCreateSession} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                    <div className="col-span-2 sm:col-span-3">
                      <Label className="text-[11px] text-muted-foreground">Select Programme *</Label>
                      <select
                        aria-label="Select Preview Programme"
                        value={effectivePreviewProgId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setPreviewSessionProgId(nextId);
                          const picked = programmes.find((p) => p.id === nextId);
                          if (picked) {
                            setSessTrack(picked.title);
                            setPreviewSelectedProgFilter(picked.id);
                            const linkedAct = picked.activityId
                              ? (govSnap?.activities ?? []).find((a) => a.id === picked.activityId)
                              : undefined;
                            if (linkedAct?.startDate) {
                              setSessDate(linkedAct.startDate);
                            }
                          }
                        }}
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        {programmes.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({p.category})
                          </option>
                        ))}
                        <option value="__custom">Custom Track</option>
                      </select>
                    </div>
                    <div className="col-span-2 sm:col-span-3">
                      <Label className="text-[11px] text-muted-foreground">Session Topic Title *</Label>
                      <Input
                        value={sessTitle}
                        onChange={(e) => setSessTitle(e.target.value)}
                        placeholder="e.g. Arrays & Two Pointers"
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-3">
                      <Label className="text-[11px] text-muted-foreground">
                        Session Date *{linkedPreviewAct?.startDate ? " (Activity Window)" : ""}
                      </Label>
                      <Input
                        type="date"
                        aria-label="Preview Session Date"
                        value={sessDate}
                        min={linkedPreviewAct?.startDate ?? undefined}
                        max={linkedPreviewAct?.endDate ?? linkedPreviewAct?.startDate ?? undefined}
                        onChange={(e) => setSessDate(e.target.value)}
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-3">
                      <Label className="text-[11px] text-muted-foreground">Time Slot</Label>
                      <Input
                        value={sessTime}
                        onChange={(e) => setSessTime(e.target.value)}
                        placeholder="e.g. 03:30 PM"
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                    {linkedPreviewAct && (
                      <div className="col-span-2 sm:col-span-6 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-[11px] text-foreground">
                        Linked Activity: <strong>{linkedPreviewAct.title}</strong> ({formatDatesInTextDDMMYYYY(linkedPreviewAct.dateLabel)})
                      </div>
                    )}
                    <Button type="submit" size="sm" disabled={!canMutate} className="col-span-2 sm:col-span-6 h-9 text-xs">
                      Add Session Under Programme
                    </Button>
                  </form>
                    );
                  })()}
                </CardContent>
              </Card>
            </div>

            {(() => {
              const { groups, unlinkedSessions } = groupLeapSessionsByProgramme(programmes, sessions);
              const visiblePreviewGroups =
                previewSelectedProgFilter === "ALL"
                  ? groups
                  : groups.filter((g) => g.programme.id === previewSelectedProgFilter);
              const previewSessionsToShow =
                previewSelectedProgFilter === "ALL"
                  ? [...visiblePreviewGroups.flatMap((g) => g.sessions), ...unlinkedSessions]
                  : visiblePreviewGroups.flatMap((g) => g.sessions);

              return (
                <>
                  {programmes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={previewSelectedProgFilter === "ALL" ? "default" : "outline"}
                        className="h-7 text-[11px]"
                        onClick={() => setPreviewSelectedProgFilter("ALL")}
                      >
                        All Programmes ({programmes.length})
                      </Button>
                      {programmes.map((p) => (
                        <Button
                          key={`preview-prog-${p.id}`}
                          type="button"
                          size="sm"
                          variant={previewSelectedProgFilter === p.id ? "default" : "outline"}
                          className="h-7 text-[11px]"
                          onClick={() => {
                            setPreviewSelectedProgFilter(p.id);
                            setPreviewSessionProgId(p.id);
                            setSessTrack(p.title);
                          }}
                        >
                          {p.title} ({groups.find((g) => g.programme.id === p.id)?.sessions.length ?? 0})
                        </Button>
                      ))}
                    </div>
                  )}

                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">
                        Sessions &amp; Attendance Controls (Conducted / Suspend / Mark Roster)
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="px-0 pb-2">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Session</TableHead>
                            <TableHead>Track / Programme</TableHead>
                            <TableHead>Title</TableHead>
                            <TableHead>Schedule</TableHead>
                            <TableHead className="text-center">Status</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {previewSessionsToShow.map((s) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono text-xs font-semibold">
                          #{s.sessionNumber}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{s.track}</TableCell>
                        <TableCell className="text-xs font-medium">{s.title}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDatesInTextDDMMYYYY(s.dateLabel)} · {s.timeLabel}
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge
                            variant={
                              s.status === "CONDUCTED"
                                ? "success"
                                : s.status === "SUSPENDED"
                                  ? "outline"
                                  : "warning"
                            }
                          >
                            {s.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex gap-1.5">
                            {s.status !== "SUSPENDED" && s.status !== "CANCELLED" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canMutate}
                                className="h-7 text-[11px]"
                                onClick={() => openAttendanceDialog(s)}
                              >
                                Mark Attendance
                              </Button>
                            )}
                            {s.status !== "SUSPENDED" &&
                              s.status !== "CANCELLED" &&
                              s.status !== "CONDUCTED" && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={!canMutate}
                                    className="h-7 text-[11px] text-amber-600"
                                    onClick={() => {
                                      setSuspendMode("SUSPENDED");
                                      setSuspendSessId(s.id);
                                    }}
                                  >
                                    Suspend
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={!canMutate}
                                    className="h-7 text-[11px] text-destructive"
                                    onClick={() => {
                                      setSuspendMode("CANCELLED");
                                      setSuspendSessId(s.id);
                                    }}
                                  >
                                    Cancel Session
                                  </Button>
                                </>
                              )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
                </>
              );
            })()}
          </TabsContent>

          {/* 4. Activities & Registrations */}
          <TabsContent value="activities" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Create LEAP Activity</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateActivity} className="space-y-3">
                  <div>
                    <Label className="text-xs">Activity Title</Label>
                    <Input
                      value={actTitle}
                      onChange={(e) => setActTitle(e.target.value)}
                      placeholder="e.g. Cloud Architecture Bootcamp"
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Activity Type</Label>
                      <select
                        value={actType}
                        onChange={(e) =>
                          setActType(e.target.value as LeapActivityCatalogItem["type"])
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="TRAINING">TRAINING</option>
                        <option value="MEETING">MEETING</option>
                        <option value="WORKSHOP">WORKSHOP</option>
                        <option value="OTHER">OTHER</option>
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Venue</Label>
                      <Input
                        value={actVenue}
                        onChange={(e) => setActVenue(e.target.value)}
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Opening Date &amp; Time *</Label>
                      <Input
                        type="datetime-local"
                        value={actOpenAt}
                        onChange={(e) => setActOpenAt(e.target.value)}
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Closing Deadline *</Label>
                      <Input
                        type="datetime-local"
                        value={actCloseAt}
                        onChange={(e) => setActCloseAt(e.target.value)}
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                  </div>
                  <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-foreground">
                        Event Duration
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-foreground">
                        <input
                          type="checkbox"
                          checked={actIsMultiDay}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setActIsMultiDay(checked);
                            if (!checked || actEndDate < actStartDate) {
                              setActEndDate(actStartDate);
                            }
                          }}
                          className="h-3.5 w-3.5 rounded border-input accent-primary"
                        />
                        <span>Multiple Days</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <Label className="text-xs">
                          {actIsMultiDay ? "Start Date *" : "Event Date *"}
                        </Label>
                        <Input
                          type="date"
                          value={actStartDate}
                          onChange={(e) => {
                            const nextStart = e.target.value;
                            setActStartDate(nextStart);
                            if (!actIsMultiDay || actEndDate < nextStart) {
                              setActEndDate(nextStart);
                            }
                          }}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-xs">
                          {actIsMultiDay ? "End Date *" : "End Date"}
                        </Label>
                        <Input
                          type="date"
                          value={actIsMultiDay ? actEndDate : actStartDate}
                          min={actStartDate}
                          disabled={!actIsMultiDay}
                          onChange={(e) => setActEndDate(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required={actIsMultiDay}
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Time (optional)</Label>
                        <Input
                          value={actTimeLabel}
                          onChange={(e) => setActTimeLabel(e.target.value)}
                          placeholder="11:00 AM"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Schedule label:{" "}
                      <strong className="font-mono text-foreground">
                        {buildActivityDateLabel()}
                      </strong>
                    </div>
                  </div>
                  <div>
                    <Label className="text-xs">Description</Label>
                    <Textarea
                      value={actDescription}
                      onChange={(e) => setActDescription(e.target.value)}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                    Publish Activity &amp; Deadline
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Scheduled LEAP Activities</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(govSnap?.activities ?? []).map((a) => {
                  const win = (govSnap?.windows ?? []).find((w) => w.id === a.windowId);
                  return (
                    <div
                      key={a.id}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border/80 bg-muted/20 p-3.5"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {a.type}
                          </Badge>
                          <span className="text-sm font-semibold">{a.title}</span>
                          {win && (
                            <LeapWindowStatusBadge windowItem={win} nowMs={nowMs} />
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {formatDatesInTextDDMMYYYY(a.dateLabel)} · {a.venue}
                        </p>
                        {win && <LeapWindowTimingSummary windowItem={win} nowMs={nowMs} />}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={() => setViewRegActivity(a)}
                      >
                        Registrations ({a.registeredRolls.length})
                      </Button>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 5. Mock Tests & Results Entry */}
          <TabsContent value="tests" className="space-y-5">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Create Mock Assessment</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateTest} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <Input
                    value={testTitle}
                    onChange={(e) => setTestTitle(e.target.value)}
                    placeholder="Test title (e.g. System Design Mock #5)"
                    className="sm:col-span-2 h-9 text-xs"
                    required
                  />
                  <Input
                    type="date"
                    value={testDate}
                    onChange={(e) => setTestDate(e.target.value)}
                    className="h-9 text-xs"
                  />
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={10}
                      max={200}
                      value={testMaxMarks}
                      onChange={(e) => setTestMaxMarks(e.target.value)}
                      placeholder="Max"
                      className="h-9 w-20 text-xs"
                    />
                    <Button type="submit" size="sm" disabled={!canMutate} className="h-9 flex-1 text-xs">
                      Create Test
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {tests.map((t) => (
                <Card key={t.id} className="flex flex-col justify-between">
                  <CardContent className="space-y-3 p-5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-muted-foreground">{t.id}</span>
                      <Badge
                        variant={
                          t.status === "PUBLISHED" || t.status === "COMPLETED"
                            ? "success"
                            : "warning"
                        }
                        className="text-[10px]"
                      >
                        {draftTestIds.includes(t.id) ? "DRAFT" : t.status}
                      </Badge>
                    </div>
                    <h3 className="font-display text-sm font-bold text-foreground">{t.title}</h3>
                    <p className="text-xs text-muted-foreground">
                      {formatDatesInTextDDMMYYYY(t.dateLabel)} · {t.duration} · Max {t.maxMarks} marks
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!canMutate}
                      className="w-full text-xs"
                      onClick={() => openGradingDialog(t)}
                    >
                      Enter Marks / Publish Results
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* 6. LEAP Announcements */}
          <TabsContent value="notices" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Bell className="h-4 w-4 text-primary" />
                  Post LEAP Announcement
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handlePostLeapNotice} className="space-y-3">
                  <div>
                    <Label className="text-xs">Title</Label>
                    <Input
                      value={annTitle}
                      onChange={(e) => setAnnTitle(e.target.value)}
                      placeholder="LEAP announcement title..."
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Category</Label>
                    <select
                      value={annCat}
                      onChange={(e) =>
                        setAnnCat(e.target.value as MentorLeapNoticeItem["category"])
                      }
                      className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                    >
                      <option value="GENERAL">GENERAL</option>
                      <option value="TRAINING">TRAINING</option>
                      <option value="TEST">TEST</option>
                      <option value="ACTIVITY">ACTIVITY</option>
                    </select>
                  </div>
                  <div>
                    <Label className="text-xs">Message</Label>
                    <Textarea
                      value={annBody}
                      onChange={(e) => setAnnBody(e.target.value)}
                      placeholder="Placement notice details..."
                      className="mt-1 text-xs"
                      required
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                    Broadcast LEAP Notice
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Published LEAP Announcements</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {leapNotices.map((n) => (
                  <div key={n.id} className="rounded-xl border border-border bg-muted/20 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{n.title}</span>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {n.category}
                        </Badge>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {n.postedAt}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{n.body}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Reject Reason Dialog */}
        <Dialog
          open={Boolean(rejectAppId)}
          onOpenChange={(o) => !o && setRejectAppId(null)}
          title="Reject LEAP Application"
          description="Provide clear reason so the student can update coding profiles and reapply."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setRejectAppId(null)}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" size="sm" disabled={!canMutate} onClick={confirmRejectApp}>
                Confirm Reject
              </Button>
            </>
          }
        >
          <Textarea
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="e.g. Invalid HackerRank profile URL or insufficient prerequisites..."
            className="text-xs"
          />
        </Dialog>

        {/* Student LEAP Drill-Down Modal (mentor_leap_student_modal.php) */}
        <Dialog
          open={Boolean(drillStudent)}
          onOpenChange={(o) => !o && setDrillStudent(null)}
          maxWidthClass="max-w-xl"
          title={
            drillStudent
              ? `${drillStudent.name} (${drillStudent.rollNo}) — LEAP Drill-Down`
              : "Student Detail"
          }
          description="Live LEAP attendance, SGI standing & coding profile verification."
          footer={
            <Button type="button" size="sm" onClick={() => setDrillStudent(null)}>
              Close
            </Button>
          }
        >
          {drillStudent && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                  <div className="text-muted-foreground">SGI</div>
                  <div className="font-mono text-base font-bold text-primary">
                    {drillStudent.latestSgi.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                  <div className="text-muted-foreground">CGPA</div>
                  <div className="font-mono text-base font-bold">
                    {drillStudent.latestCgpa.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                  <div className="text-muted-foreground">Attendance</div>
                  <div className="font-mono text-base font-bold">
                    {drillStudent.attendancePct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-center">
                  <div className="text-muted-foreground">PACC Tier</div>
                  <div className="font-mono text-base font-bold text-primary">
                    {drillStudent.leapTier ?? "None"}
                  </div>
                </div>
              </div>
              <div className="rounded-xl border border-border p-3">
                <div className="font-semibold text-foreground">Cohort Contact &amp; Section</div>
                <p className="mt-1 text-muted-foreground">
                  {drillStudent.classSection} · Batch {drillStudent.batchNo} ·{" "}
                  {drillStudent.email}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-border p-3">
                  <div className="mb-1.5 font-semibold text-foreground">
                    Recent Conducted Sessions
                  </div>
                  <div className="space-y-1">
                    {sessions.slice(0, 4).map((sess) => (
                      <div key={sess.id} className="flex justify-between gap-2 text-[11px]">
                        <span className="truncate">{sess.title}</span>
                        <Badge
                          variant={sess.status === "SUSPENDED" ? "outline" : "success"}
                          className="text-[9px]"
                        >
                          {sess.status === "SUSPENDED" ? "SUSPENDED" : sess.attendance ?? "PRESENT"}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <div className="mb-1.5 font-semibold text-foreground">
                    Published Mock Test Results
                  </div>
                  <div className="space-y-1">
                    {tests.slice(0, 4).map((t) => (
                      <div key={t.id} className="flex justify-between gap-2 text-[11px]">
                        <span className="truncate">{t.title}</span>
                        <span className="font-mono font-bold text-primary">
                          {t.scoredMarks !== null ? `${t.scoredMarks}/${t.maxMarks}` : t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </Dialog>

        {/* Mark Session Attendance Dialog (Mark All Present + Toggle) */}
        <Dialog
          open={Boolean(attendanceSess)}
          onOpenChange={(o) => !o && setAttendanceSess(null)}
          maxWidthClass="max-w-xl"
          title={
            attendanceSess
              ? `Attendance — Session #${attendanceSess.sessionNumber}: ${attendanceSess.title}`
              : "Mark Attendance"
          }
          description="Toggle per-student PRESENT / ABSENT status and finalize conducted state."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAttendanceSess(null)}
              >
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={!canMutate} onClick={saveSessionAttendance}>
                Save Session Attendance
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-[11px]"
                onClick={() => {
                  const allPresent: Record<string, "PRESENT" | "ABSENT"> = {};
                  getPreviewEnrolledStudents().forEach((s) => {
                    allPresent[s.rollNo] = "PRESENT";
                  });
                  setAttendanceRoster(allPresent);
                }}
              >
                Mark All Present
              </Button>
            </div>
            <div className="space-y-2">
              {getPreviewEnrolledStudents().map((st) => {
                const state = attendanceRoster[st.rollNo] ?? "PRESENT";
                return (
                  <div
                    key={st.id}
                    className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                  >
                    <div>
                      <span className="font-mono font-bold text-primary">{st.rollNo}</span>{" "}
                      <span className="font-medium text-foreground">{st.name}</span>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={state === "PRESENT" ? "default" : "outline"}
                        className="h-7 px-2.5 text-[11px]"
                        onClick={() =>
                          setAttendanceRoster((p) => ({ ...p, [st.rollNo]: "PRESENT" }))
                        }
                      >
                        PRESENT
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={state === "ABSENT" ? "destructive" : "outline"}
                        className="h-7 px-2.5 text-[11px]"
                        onClick={() =>
                          setAttendanceRoster((p) => ({ ...p, [st.rollNo]: "ABSENT" }))
                        }
                      >
                        ABSENT
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Dialog>

        {/* Suspend / Cancel Session Dialog */}
        <Dialog
          open={Boolean(suspendSessId)}
          onOpenChange={(o) => !o && setSuspendSessId(null)}
          title={
            suspendMode === "CANCELLED"
              ? "Cancel Training Session"
              : "Suspend Training Session"
          }
          description="Cancelled or suspended sessions are excluded from student attendance percentage denominators."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSuspendSessId(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!canMutate}
                onClick={confirmSuspendSession}
              >
                {suspendMode === "CANCELLED" ? "Confirm Cancel Session" : "Confirm Suspend"}
              </Button>
            </>
          }
        >
          <Textarea
            value={suspendReason}
            onChange={(e) => setSuspendReason(e.target.value)}
            placeholder="Reason (e.g. Lab unavailable due to university exam)..."
            className="text-xs"
          />
        </Dialog>

        {/* Modification Request Decision Dialog */}
        <Dialog
          open={Boolean(modDecisionTarget)}
          onOpenChange={(o) => !o && setModDecisionTarget(null)}
          title={
            modDecisionTarget
              ? `${modDecisionTarget.decision === "APPROVED" ? "Approve" : "Reject"} Modification Request (${modDecisionTarget.req.id})`
              : "Modification Decision"
          }
          description={
            modDecisionTarget?.decision === "REJECTED"
              ? "Original application remains unchanged and locked. Rejection remarks are mandatory."
              : "Unlocks only the requested permitted fields for this student."
          }
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setModDecisionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!canMutate}
                variant={
                  modDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"
                }
                onClick={submitModDecision}
              >
                Confirm {modDecisionTarget?.decision}
              </Button>
            </>
          }
        >
          <Textarea
            value={modDecisionRemarks}
            onChange={(e) => setModDecisionRemarks(e.target.value)}
            placeholder={
              modDecisionTarget?.decision === "REJECTED"
                ? "Enter mandatory reason for rejecting modification..."
                : "Optional approval note recorded in audit log..."
            }
            className="text-xs"
          />
        </Dialog>

        {/* Application Immutable History Dialog */}
        <Dialog
          open={Boolean(historyApp)}
          onOpenChange={(o) => !o && setHistoryApp(null)}
          maxWidthClass="max-w-xl"
          title={
            historyApp
              ? `Application Audit Trail — ${historyApp.studentName} (${historyApp.studentRoll})`
              : "Application History"
          }
          footer={
            <Button type="button" size="sm" onClick={() => setHistoryApp(null)}>
              Close
            </Button>
          }
        >
          {historyApp && <LeapApplicationHistoryList history={historyApp.history} />}
        </Dialog>

        {/* Reopen Registration Window Dialog */}
        <Dialog
          open={Boolean(reopenTarget)}
          onOpenChange={(o) => !o && setReopenTarget(null)}
          title={reopenTarget ? `Reopen Window: ${reopenTarget.title}` : "Reopen Window"}
          description="Closed registrations cannot silently reopen. Provide a future closing deadline and mandatory audit reason."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReopenTarget(null)}
              >
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={!canMutate} onClick={handleConfirmReopenWindow}>
                Authorize &amp; Reopen
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <div>
              <Label className="text-xs">New Closing Deadline *</Label>
              <Input
                type="datetime-local"
                value={reopenNewCloseAt}
                onChange={(e) => setReopenNewCloseAt(e.target.value)}
                className="mt-1 h-9 text-xs"
                required
              />
            </div>
            <div>
              <Label className="text-xs">Audit Reason *</Label>
              <Textarea
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                placeholder="Reason for extending registration window..."
                className="mt-1 text-xs"
                required
              />
            </div>
          </div>
        </Dialog>

        {/* Manual Close Window Dialog */}
        <Dialog
          open={Boolean(closeTarget)}
          onOpenChange={(o) => !o && setCloseTarget(null)}
          title={closeTarget ? `Close Window: ${closeTarget.title}` : "Close Window"}
          description="All student registrations and status updates will stop immediately."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCloseTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!canMutate}
                onClick={handleConfirmCloseWindow}
              >
                Confirm Early Closure
              </Button>
            </>
          }
        >
          <Textarea
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value)}
            placeholder="Mandatory reason for early closure..."
            className="text-xs"
          />
        </Dialog>

        {/* Window Audit Log Dialog */}
        <Dialog
          open={Boolean(auditWindow)}
          onOpenChange={(o) => !o && setAuditWindow(null)}
          maxWidthClass="max-w-xl"
          title={auditWindow ? `Registration Audit History — ${auditWindow.title}` : "Audit Log"}
          footer={
            <Button type="button" size="sm" onClick={() => setAuditWindow(null)}>
              Close
            </Button>
          }
        >
          {auditWindow && <LeapWindowAuditList auditHistory={auditWindow.auditHistory} />}
        </Dialog>

        {/* View Activity Registrations Modal */}
        <Dialog
          open={Boolean(viewRegActivity)}
          onOpenChange={(o) => !o && setViewRegActivity(null)}
          title={
            viewRegActivity
              ? `${viewRegActivity.title} — Registrations (${viewRegActivity.registeredRolls.length})`
              : "Registrations"
          }
          footer={
            <Button type="button" size="sm" onClick={() => setViewRegActivity(null)}>
              Close
            </Button>
          }
        >
          {viewRegActivity && (
            <div className="space-y-2 text-xs">
              {viewRegActivity.registeredRolls.length === 0 ? (
                <p className="text-muted-foreground">No student registrations recorded yet.</p>
              ) : (
                viewRegActivity.registeredRolls.map((roll) => {
                  const stu = students.find((s) => s.rollNo === roll);
                  return (
                    <div
                      key={roll}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                    >
                      <span className="font-medium text-foreground">
                        {stu?.name ?? "Registered Student"}
                      </span>
                      <span className="font-mono text-primary">{roll}</span>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </Dialog>

        {/* Test Results Entry Modal (DRAFT / PUBLISHED / ABSENT) */}
        <Dialog
          open={Boolean(gradingTest)}
          onOpenChange={(o) => !o && setGradingTest(null)}
          maxWidthClass="max-w-2xl"
          title={gradingTest ? `Enter Marks — ${gradingTest.title}` : "Results"}
          description="Enter marks out of maxMarks, mark ABSENT where applicable, save Draft or Publish."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canMutate}
                onClick={() => finalizeTestMarks("DRAFT")}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!canMutate}
                onClick={() => finalizeTestMarks("PUBLISHED")}
              >
                Publish Results
              </Button>
            </>
          }
        >
          {gradingTest && (
            <div className="space-y-2.5 text-xs">
              {students.map((st) => {
                const entry = marksDraft[st.rollNo] ?? {
                  score: "0",
                  absent: false,
                  remarks: "",
                };
                return (
                  <div
                    key={st.id}
                    className="grid grid-cols-1 items-center gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-12"
                  >
                    <div className="sm:col-span-4">
                      <span className="font-mono font-bold text-primary">{st.rollNo}</span>{" "}
                      <span>{st.name}</span>
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        type="number"
                        min={0}
                        max={gradingTest.maxMarks}
                        disabled={entry.absent}
                        value={entry.score}
                        onChange={(e) =>
                          setMarksDraft((p) => ({
                            ...p,
                            [st.rollNo]: { ...entry, score: e.target.value },
                          }))
                        }
                        className="h-8 text-xs"
                      />
                    </div>
                    <label className="flex items-center gap-1.5 sm:col-span-2">
                      <input
                        type="checkbox"
                        checked={entry.absent}
                        onChange={(e) =>
                          setMarksDraft((p) => ({
                            ...p,
                            [st.rollNo]: { ...entry, absent: e.target.checked },
                          }))
                        }
                      />
                      <span>ABSENT</span>
                    </label>
                    <div className="sm:col-span-3">
                      <Input
                        placeholder="Remarks..."
                        value={entry.remarks}
                        onChange={(e) =>
                          setMarksDraft((p) => ({
                            ...p,
                            [st.rollNo]: { ...entry, remarks: e.target.value },
                          }))
                        }
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Dialog>
      </div>
    </AppShell>
  );
}
