import * as React from "react";
import {
  AlertTriangle,
  CalendarCheck2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Edit3,
  FilePlus2,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateDDMMYYYY, formatLocalIsoDate } from "@/lib/dateTimeFormat";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  fetchLiveStudentAttendanceBundle,
  fetchLiveStudentDateLogsByFilter,
  resolveLiveAttachmentSignedUrl,
  submitLiveOdRequest,
} from "@/services/liveStudentPortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  DEFAULT_ATTENDANCE_TIME_SLOTS,
  OD_ACTIVITY_CATEGORIES,
  OD_ACTIVITY_LEVELS,
  WEEKLY_ATTENDANCE_TIME_SLOTS,
  buildAttendanceSessionId,
  computeStudentSubjectAttendance,
  formatTimeRange12Hour,
  getDefaultSingleDateFilter,
  getOdDeadlineDateIso,
  matchesAttendanceDateFilter,
  resolveDailyTimetable,
  resolveOrganizerType,
  validateOdSupportingDocument,
  type AttendanceDateFilterConfig,
} from "@/domain/attendanceRules";
import {
  AttendanceDateFilterBar,
  TimetableMonthlyCalendar,
  TimetableWeeklyGridCalendar,
} from "@/features/shared/AttendanceCalendarWidgets";
import { MarkStatusBadge } from "@/features/shared/AttendanceWidgets";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  OdDetailDialog,
  OdRetentionNotice,
  OdStatusBadge,
} from "@/features/shared/OdApplicationWidgets";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import {
  attendanceStore,
  createEmptyAttendanceState,
  loadAttendanceState,
  subscribeAttendanceStore,
} from "@/services/attendanceStore";
import { MOCK_PROFILE } from "@/services/mockStudentDatabase";
import type { DailyAttendanceRecord } from "@/types/sgi";
import type {
  AttendanceOdApplication,
  OdActivityCategory,
  OdActivityLevel,
  OdApplicationSnapshot,
} from "@/types/attendance";

function enumerateDateRangeIso(fromIso: string, toIso: string): string[] {
  if (!fromIso) return [];
  const start = new Date(`${fromIso}T00:00:00Z`);
  const end = new Date(`${(toIso || fromIso)}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return [fromIso];
  }
  const dates: string[] = [];
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 31) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard++;
  }
  return dates;
}

export function AttendancePage() {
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
        ? fetchLiveStudentAttendanceBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [liveScopeMode, setLiveScopeMode] = React.useState<"MORNING" | "AFTERNOON" | "FULL_DAY">("FULL_DAY");
  const [liveProofFile, setLiveProofFile] = React.useState<File | null>(null);
  const [liveSubmittingOd, setLiveSubmittingOd] = React.useState(false);

  const [attState, setAttState] = React.useState(() =>
    isLiveSupabase ? createEmptyAttendanceState() : loadAttendanceState()
  );

  React.useEffect(() => {
    if (isLiveSupabase) return;
    setAttState(loadAttendanceState());
    return subscribeAttendanceStore(() => setAttState(loadAttendanceState()));
  }, [isLiveSupabase]);

  const studentRoll =
    session?.role === "student" ? session.identifier : isLiveSupabase ? "" : MOCK_PROFILE.rollNo;
  const studentObj =
    attState.students.find((s) => s.rollNo === studentRoll) ??
    attState.students[0] ?? {
      rollNo: studentRoll,
      name: session?.name ?? "Student",
      batchCode: "",
    };
  const studentBatch = studentObj.batchCode;

  const [tab, setTab] = React.useState("overview");
  const [thresholdPct, setThresholdPct] = React.useState<number>(80);
  const [selectedDate, setSelectedDate] = React.useState<string>(attState.referenceDateIso);
  const [dateLogFilter, setDateLogFilter] = React.useState<AttendanceDateFilterConfig>(() =>
    getDefaultSingleDateFilter(attState.referenceDateIso)
  );
  const [liveDateLogRows, setLiveDateLogRows] = React.useState<DailyAttendanceRecord[] | null>(null);
  const [liveDateLogLoading, setLiveDateLogLoading] = React.useState(false);
  const hasAutoSelectedLiveLogDate = React.useRef(false);
  const [timetableSelectedDate, setTimetableSelectedDate] = React.useState<string>(() =>
    formatLocalIsoDate()
  );
  const [timetableMonthCursor, setTimetableMonthCursor] = React.useState<string>(() =>
    formatLocalIsoDate().slice(0, 7)
  );
  const [timetableViewMode, setTimetableViewMode] = React.useState<"monthly" | "weekly">(
    "monthly"
  );

  // OD submission form state
  const [odType, setOdType] = React.useState<AttendanceOdApplication["type"]>("OD Request");
  const [activityLevel, setActivityLevel] =
    React.useState<OdActivityLevel>("Outside Institution");
  const [eventTitle, setEventTitle] = React.useState("");
  const [activityCategory, setActivityCategory] =
    React.useState<OdActivityCategory>("Hackathon");
  const [customCategory, setCustomCategory] = React.useState("");
  const [organizerName, setOrganizerName] = React.useState("");
  const [venue, setVenue] = React.useState("");
  const [scopeMode, setScopeMode] =
    React.useState<AttendanceOdApplication["scopeMode"]>("INDIVIDUAL_PERIODS");
  const [dateFrom, setDateFrom] = React.useState("2026-12-04");
  const [dateTo, setDateTo] = React.useState("2026-12-04");
  const [selectedPeriods, setSelectedPeriods] = React.useState<string[]>(["H2"]);
  const [multiDayPeriods, setMultiDayPeriods] = React.useState<Record<string, string[]>>({});
  const [reason, setReason] = React.useState("");
  const [attachmentName, setAttachmentName] = React.useState("");
  const [attachmentUrl, setAttachmentUrl] = React.useState<string | null>(null);
  const [attachmentMimeType, setAttachmentMimeType] = React.useState<string | undefined>(undefined);
  const [attachmentSizeBytes, setAttachmentSizeBytes] = React.useState<number | undefined>(undefined);
  const [formError, setFormError] = React.useState("");
  const [formSuccess, setFormSuccess] = React.useState("");

  // Student OD History filter & detail modal
  const [odHistoryFilter, setOdHistoryFilter] = React.useState<
    "ALL" | AttendanceOdApplication["status"]
  >("ALL");
  const [odHistorySearch, setOdHistorySearch] = React.useState("");
  const [detailOd, setDetailOd] = React.useState<AttendanceOdApplication | null>(null);

  // OD Modification Request modal (students cannot edit submitted ODs directly)
  const [modTarget, setModTarget] = React.useState<AttendanceOdApplication | null>(null);
  const [modReason, setModReason] = React.useState("");
  const [modEventTitle, setModEventTitle] = React.useState("");
  const [modActivityLevel, setModActivityLevel] =
    React.useState<OdActivityLevel>("Outside Institution");
  const [modActivityCategory, setModActivityCategory] =
    React.useState<OdActivityCategory>("Hackathon");
  const [modCustomCategory, setModCustomCategory] = React.useState("");
  const [modOrganizerName, setModOrganizerName] = React.useState("");
  const [modVenue, setModVenue] = React.useState("");
  const [modDateFrom, setModDateFrom] = React.useState("");
  const [modDateTo, setModDateTo] = React.useState("");
  const [modPeriods, setModPeriods] = React.useState<string[]>([]);
  const [modNewDetails, setModNewDetails] = React.useState("");
  const [modAttachmentName, setModAttachmentName] = React.useState("");
  const [modAttachmentUrl, setModAttachmentUrl] = React.useState<string | null>(null);
  const [modError, setModError] = React.useState("");

  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  React.useEffect(() => {
    if (!isLiveSupabase || !liveBundle?.hasOpenSemester || !liveBundle.batchNo) return;
    if (!hasAutoSelectedLiveLogDate.current && liveBundle.dailyRecords.length > 0) {
      hasAutoSelectedLiveLogDate.current = true;
      setDateLogFilter(getDefaultSingleDateFilter(liveBundle.dailyRecords[0].date));
    }
  }, [isLiveSupabase, liveBundle]);

  React.useEffect(() => {
    if (!isLiveSupabase || tab !== "datewise" || !liveBundle?.hasOpenSemester || !liveBundle.batchNo) {
      return;
    }
    let cancelled = false;
    setLiveDateLogLoading(true);
    fetchLiveStudentDateLogsByFilter({
      session,
      batchNo: liveBundle.batchNo,
      semesterNo: Number(liveBundle.activeSemesterNo ?? 1),
      filter: dateLogFilter,
    })
      .then((rows) => {
        if (!cancelled) setLiveDateLogRows(rows);
      })
      .catch(() => {
        if (!cancelled) setLiveDateLogRows(null);
      })
      .finally(() => {
        if (!cancelled) setLiveDateLogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLiveSupabase, tab, session, liveBundle?.hasOpenSemester, liveBundle?.batchNo, liveBundle?.activeSemesterNo, dateLogFilter]);

  const batchInfo = attState.batches.find((b) => b.batchCode === studentBatch);
  const batchSessions = React.useMemo(
    () => attState.sessions.filter((s) => s.batchCode === studentBatch),
    [attState.sessions, studentBatch]
  );

  const catalogForBatch = React.useMemo(
    () => attState.subjectCatalog.filter((c) => c.batchCode === studentBatch),
    [attState.subjectCatalog, studentBatch]
  );

  const stats = React.useMemo(
    () =>
      computeStudentSubjectAttendance(batchSessions, studentObj.rollNo, catalogForBatch, {
        timeSlots: attState.timeSlots,
        calendar: attState.calendar,
        batchCode: studentBatch,
      }),
    [batchSessions, studentObj.rollNo, catalogForBatch, attState.timeSlots, attState.calendar, studentBatch]
  );

  const studentOds = React.useMemo(
    () => attState.odRequests.filter((o) => o.studentRoll === studentObj.rollNo),
    [attState.odRequests, studentObj.rollNo]
  );

  const selectedDateAlterations = React.useMemo(
    () =>
      attState.alterations.filter(
        (a) => a.batchCodes.includes(studentBatch) && a.effectiveDate === selectedDate
      ),
    [attState.alterations, studentBatch, selectedDate]
  );

  const resolvedSelectedDay = React.useMemo(
    () =>
      resolveDailyTimetable({
        date: selectedDate,
        batchCode: studentBatch,
        academicYear: batchInfo?.academicYear ?? "2026 – 2027",
        semesterNumber: batchInfo?.semesterNumber ?? 5,
        timeSlots: attState.timeSlots,
        weeklyTemplate: attState.weeklyTemplate,
        alterations: attState.alterations,
        calendar: attState.calendar,
      }),
    [attState, selectedDate, studentBatch, batchInfo]
  );

  const distinctDates = React.useMemo(() => {
    const set = new Set<string>([attState.referenceDateIso]);
    batchSessions.forEach((s) => set.add(s.date));
    attState.alterations
      .filter((a) => a.batchCodes.includes(studentBatch))
      .forEach((a) => set.add(a.effectiveDate));
    attState.calendar.holidays.forEach((h) => set.add(h.date));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [batchSessions, attState.referenceDateIso, attState.alterations, attState.calendar.holidays, studentBatch]);

  const lowSubjects = stats.subjects.filter(
    (s) => s.conducted > 0 && s.percentage < thresholdPct
  );

  const togglePeriodSelection = (code: string) => {
    setSelectedPeriods((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code]
    );
  };

  const allSlotCodes = React.useMemo(
    () => attState.timeSlots.map((t) => t.periodCode),
    [attState.timeSlots]
  );

  const multiDayDates = React.useMemo(
    () => (scopeMode === "MULTI_DAY" ? enumerateDateRangeIso(dateFrom, dateTo) : []),
    [scopeMode, dateFrom, dateTo]
  );

  React.useEffect(() => {
    if (scopeMode !== "MULTI_DAY") return;
    setMultiDayPeriods((prev) => {
      const next: Record<string, string[]> = {};
      for (const d of multiDayDates) {
        next[d] = prev[d]?.length ? prev[d] : allSlotCodes;
      }
      return next;
    });
  }, [scopeMode, multiDayDates, allSlotCodes]);

  const toggleMultiDayPeriod = (dateIso: string, periodCode: string) => {
    setMultiDayPeriods((prev) => {
      const existing = prev[dateIso] ?? [];
      const nextForDate = existing.includes(periodCode)
        ? existing.filter((p) => p !== periodCode)
        : [...existing, periodCode];
      return { ...prev, [dateIso]: nextForDate };
    });
  };

  const setMultiDayFullDay = (dateIso: string) => {
    setMultiDayPeriods((prev) => ({ ...prev, [dateIso]: [...allSlotCodes] }));
  };

  const computedOdDeadline = React.useMemo(() => {
    if (!dateFrom) return "—";
    return getOdDeadlineDateIso(dateFrom, studentBatch, attState.calendar);
  }, [dateFrom, studentBatch, attState.calendar]);

  const filteredStudentOds = React.useMemo(() => {
    const q = odHistorySearch.trim().toLowerCase();
    return studentOds.filter((req) => {
      if (odHistoryFilter !== "ALL" && req.status !== odHistoryFilter) return false;
      if (!q) return true;
      return (
        req.id.toLowerCase().includes(q) ||
        req.eventTitle.toLowerCase().includes(q) ||
        req.activityCategory.toLowerCase().includes(q) ||
        req.organizerName.toLowerCase().includes(q) ||
        (req.venue ?? "").toLowerCase().includes(q)
      );
    });
  }, [studentOds, odHistoryFilter, odHistorySearch]);

  const openModModal = (req: AttendanceOdApplication) => {
    setModTarget(req);
    setModReason("");
    setModError("");
    setModEventTitle(req.eventTitle);
    setModActivityLevel(req.activityLevel);
    setModActivityCategory(req.activityCategory);
    setModCustomCategory(req.customCategory ?? "");
    setModOrganizerName(req.organizerName);
    setModVenue(req.venue ?? "");
    setModDateFrom(req.dateFrom);
    setModDateTo(req.dateTo);
    setModPeriods(req.periodCodes);
    setModNewDetails(req.reason);
    setModAttachmentName("");
    setModAttachmentUrl(null);
  };

  const handleSubmitOd = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");
    if (!canMutate) {
      setFormError("OD application submission is disabled in Read-only Preview until live Supabase OD Storage/RPC wiring is connected.");
      return;
    }

    if (!eventTitle.trim()) {
      setFormError("Title of the Event is required.");
      return;
    }
    if (activityCategory === "Other" && !customCategory.trim()) {
      setFormError("Specify the custom activity category when 'Other' is selected.");
      return;
    }
    if (!organizerName.trim()) {
      setFormError(
        `Organizing ${resolveOrganizerType(activityLevel)} name is mandatory.`
      );
      return;
    }
    if (!attachmentName.trim()) {
      setFormError(
        "Supporting document (PDF, JPG, or PNG) is compulsory before submission."
      );
      return;
    }

    const effectiveTo = scopeMode === "MULTI_DAY" ? dateTo || dateFrom : dateFrom;
    let effectivePeriods: string[] = [];
    let selectedDatesMap: Record<string, string[]> | undefined = undefined;
    let hoursLabel = "";

    if (scopeMode === "INDIVIDUAL_PERIODS") {
      effectivePeriods = selectedPeriods;
      hoursLabel = `Periods (${effectivePeriods.join(", ")})`;
    } else if (scopeMode === "FULL_DAY") {
      effectivePeriods = allSlotCodes;
      hoursLabel = `Full Day (${attState.timeSlots[0]?.periodCode ?? "H1"}–${attState.timeSlots[attState.timeSlots.length - 1]?.periodCode ?? "H6"})`;
    } else {
      selectedDatesMap = {};
      const union = new Set<string>();
      for (const d of multiDayDates) {
        const chosen = multiDayPeriods[d] ?? [];
        if (chosen.length === 0) {
          setFormError(`Select at least one period or Full Day for ${formatDateDDMMYYYY(d)}.`);
          return;
        }
        selectedDatesMap[d] = chosen;
        chosen.forEach((p) => union.add(p));
      }
      effectivePeriods = Array.from(union);
      hoursLabel = `Multi-Day (${formatDateDDMMYYYY(dateFrom)} → ${formatDateDDMMYYYY(effectiveTo)})`;
    }

    try {
      const created = attendanceStore.submitOdApplication({
        studentRoll: studentObj.rollNo,
        studentName: studentObj.name,
        batchCode: studentBatch,
        type: odType,
        activityLevel,
        eventTitle: eventTitle.trim(),
        activityCategory,
        customCategory:
          activityCategory === "Other" ? customCategory.trim() : undefined,
        organizerName: organizerName.trim(),
        venue: venue.trim() || undefined,
        scopeMode,
        dateFrom,
        dateTo: effectiveTo,
        periodCodes: effectivePeriods,
        selectedDatesPeriods: selectedDatesMap,
        hoursLabel,
        reason: reason.trim(),
        attachmentName,
        attachmentUrl,
        attachmentMimeType,
        attachmentSizeBytes,
      });
      setEventTitle("");
      setCustomCategory("");
      setOrganizerName("");
      setVenue("");
      setReason("");
      setAttachmentName("");
      setAttachmentUrl(null);
      setAttachmentMimeType(undefined);
      setAttachmentSizeBytes(undefined);
      setFormSuccess(
        `OD Request ${created.id} submitted to ${batchInfo?.mentorName} (${batchInfo?.mentorId}). Pending review; attendance remains unchanged until approved.`
      );
      window.setTimeout(() => setFormSuccess(""), 5000);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not submit OD request.");
    }
  };

  const handleSendOdModRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!modTarget) return;
    setModError("");
    if (!canMutate) {
      setModError("OD modification requests are disabled in Read-only Preview.");
      return;
    }
    const requestedChanges: Partial<OdApplicationSnapshot> = {};
    if (modEventTitle.trim() && modEventTitle.trim() !== modTarget.eventTitle) {
      requestedChanges.eventTitle = modEventTitle.trim();
    }
    if (modActivityLevel !== modTarget.activityLevel) {
      requestedChanges.activityLevel = modActivityLevel;
    }
    if (modActivityCategory !== modTarget.activityCategory) {
      requestedChanges.activityCategory = modActivityCategory;
    }
    if (
      modActivityCategory === "Other" &&
      modCustomCategory.trim() !== (modTarget.customCategory ?? "")
    ) {
      requestedChanges.customCategory = modCustomCategory.trim();
    }
    if (modOrganizerName.trim() && modOrganizerName.trim() !== modTarget.organizerName) {
      requestedChanges.organizerName = modOrganizerName.trim();
    }
    if (modVenue.trim() !== (modTarget.venue ?? "")) {
      requestedChanges.venue = modVenue.trim() || undefined;
    }
    if (modDateFrom && modDateFrom !== modTarget.dateFrom) {
      requestedChanges.dateFrom = modDateFrom;
    }
    if (modDateTo && modDateTo !== modTarget.dateTo) {
      requestedChanges.dateTo = modDateTo;
    }
    if (
      modPeriods.length > 0 &&
      modPeriods.join(",") !== modTarget.periodCodes.join(",")
    ) {
      requestedChanges.periodCodes = modPeriods;
      requestedChanges.hoursLabel = `Periods (${modPeriods.join(", ")})`;
    }
    if (modNewDetails.trim() && modNewDetails.trim() !== modTarget.reason) {
      requestedChanges.reason = modNewDetails.trim();
    }
    if (modAttachmentName && modAttachmentName !== modTarget.attachmentName) {
      requestedChanges.attachmentName = modAttachmentName;
      requestedChanges.attachmentUrl = modAttachmentUrl;
    }

    if (Object.keys(requestedChanges).length === 0) {
      setModError("Modify at least one field before sending the request to your Mentor.");
      return;
    }

    try {
      attendanceStore.requestOdModification({
        odRequestId: modTarget.id,
        studentRoll: studentObj.rollNo,
        reason: modReason,
        requestedChanges,
        proposedReason: requestedChanges.reason,
        proposedHoursLabel: requestedChanges.hoursLabel,
      });
      setModTarget(null);
      setModReason("");
      setFormSuccess("Modification request sent to your assigned Mentor.");
      window.setTimeout(() => setFormSuccess(""), 4000);
    } catch (err) {
      setModError(err instanceof Error ? err.message : "Could not request modification.");
    }
  };

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell
          title="Attendance"
          subtitle="Live Attendance & On-Duty Tracking"
          breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Attendance" }]}
        >
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }

    if (liveError) {
      return (
        <AppShell
          title="Attendance"
          subtitle="Live Attendance & On-Duty Tracking"
          breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Attendance" }]}
        >
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const subjects = liveBundle?.subjects ?? [];
    const dailyRecords = liveBundle?.dailyRecords ?? [];
    const odRequests = liveBundle?.odRequests ?? [];
    const hasOpenSemester = Boolean(liveBundle?.hasOpenSemester);
    const liveWeeklyTimetable = liveBundle?.weeklyTimetable ?? [];
    const liveAlterations = liveBundle?.alterations ?? [];
    const liveCalendar = liveBundle?.calendar ?? {
      sundayHoliday: true,
      saturdayMode: "HOLIDAY" as const,
      holidays: [],
      specialWorkingDays: [],
    };
    const liveStudentBatch = liveBundle?.batchNo ?? session?.batch ?? "";
    const todayIso = formatLocalIsoDate();
    const activeAlterationDate = timetableSelectedDate || todayIso;
    const selectedDateLiveAlterations = liveAlterations.filter(
      (alt) => alt.effectiveDate === activeAlterationDate
    );
    const liveDailySchedule = liveStudentBatch && hasOpenSemester
      ? resolveDailyTimetable({
          date: timetableSelectedDate || todayIso,
          batchCode: liveStudentBatch,
          academicYear: "",
          semesterNumber: Number(liveBundle?.activeSemesterNo ?? 1),
          timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
          weeklyTemplate: liveWeeklyTimetable,
          alterations: liveAlterations,
          calendar: liveCalendar,
        })
      : null;
    const filteredLiveDailyRecords =
      liveDateLogRows !== null
        ? liveDateLogRows
        : dailyRecords.filter((d) => matchesAttendanceDateFilter(d.date, dateLogFilter));
    const liveBadgeByDate = new Map<
      string,
      { label: string; tone?: "positive" | "warning" | "destructive" | "neutral" }
    >();
    for (const dr of dailyRecords) {
      liveBadgeByDate.set(dr.date, {
        label:
          dr.summaryStatus === "Present"
            ? "Present"
            : dr.summaryStatus === "OD"
              ? "OD"
              : dr.summaryStatus === "Half Day"
                ? "Half Day"
                : dr.summaryStatus === "Holiday"
                  ? "Holiday"
                  : dr.summaryStatus === "Absent"
                    ? "Absent"
                    : "Unmarked",
        tone:
          dr.summaryStatus === "Present" || dr.summaryStatus === "OD"
            ? "positive"
            : dr.summaryStatus === "Half Day"
              ? "warning"
              : dr.summaryStatus === "Absent"
                ? "destructive"
                : "neutral",
      });
    }

    const totalConducted = liveBundle?.halfDayConducted ?? 0;
    const totalAttended = liveBundle?.halfDayAttended ?? 0;
    const overallPct = liveBundle?.overallHalfDayPct ?? 0;
    const morningPresentOrOd =
      liveBundle?.morningPresentOrOd ??
      dailyRecords.filter((d) => d.morningH1 === "PRESENT" || d.morningH1 === "OD").length;
    const afternoonPresentOrOd =
      liveBundle?.afternoonPresentOrOd ??
      dailyRecords.filter((d) => d.afternoonH5 === "PRESENT" || d.afternoonH5 === "OD").length;
    const lowLiveSubjects = subjects.filter((s) => s.conducted > 0 && s.percentage < thresholdPct);

    const filteredLiveOds = odRequests.filter((req) => {
      const targetFilter = odHistoryFilter.toLowerCase();
      if (targetFilter !== "all" && req.status !== targetFilter) return false;
      const q = odHistorySearch.trim().toLowerCase();
      if (!q) return true;
      return (
        req.category.toLowerCase().includes(q) ||
        req.reason.toLowerCase().includes(q) ||
        req.dateFrom.includes(q)
      );
    });

    const handleLiveOdSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!session) return;
      setFormError("");
      setFormSuccess("");
      if (!hasOpenSemester) {
        setFormError(
          `No OPEN semester has been created by Admin for batch "${liveBundle?.batchNo || "Unassigned"}". Attendance and OD requests are disabled until Admin creates and opens the semester.`
        );
        return;
      }
      if (!dateFrom) {
        setFormError("Start date is required.");
        return;
      }
      if (!reason.trim()) {
        setFormError("Please enter a valid OD reason or description.");
        return;
      }
      setLiveSubmittingOd(true);
      try {
        await submitLiveOdRequest({
          session,
          fromDate: dateFrom,
          toDate: dateTo || dateFrom,
          sessionScope: liveScopeMode,
          category: activityCategory === "Other" ? customCategory.trim() || "Other" : activityCategory,
          reason: `${eventTitle.trim() ? `${eventTitle.trim()} — ` : ""}${reason.trim()}`,
          proofFile: liveProofFile,
        });
        setEventTitle("");
        setReason("");
        setLiveProofFile(null);
        setAttachmentName("");
        setFormSuccess("OD application saved to Supabase and routed to your Mentor.");
        await reloadLive();
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Failed to submit OD request.");
      } finally {
        setLiveSubmittingOd(false);
      }
    };

    const openLiveProof = async (reqId: string, name: string, path: string | null) => {
      if (!path) return;
      try {
        const signed = await resolveLiveAttachmentSignedUrl(path, "sgi-attachments");
        if (!signed) {
          setFormError("Unable to resolve a signed URL for this OD attachment.");
          return;
        }
        setPreviewDoc({
          name,
          url: signed,
          subtitle: `OD ${reqId} · Supporting Document`,
        });
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Unable to load signed OD attachment.");
      }
    };

    return (
      <AppShell
        title="Attendance"
        subtitle={`${session?.name ?? ""} (${session?.identifier ?? ""}) · Live Supabase Attendance`}
        breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Attendance" }]}
      >
        <div className="space-y-6">
          {!hasOpenSemester && (
            <div
              role="alert"
              className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
            >
              <strong>Semester Prerequisite Required:</strong> Admin has not created and opened any semester for batch{" "}
              <span className="font-mono font-semibold">{liveBundle?.batchNo || "Unassigned"}</span> yet. Attendance records and On-Duty (OD) applications are disabled until a semester is created and marked <strong>OPEN</strong>.
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-2.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-primary" />
              Official attendance is marked only by your authorized Mentor. Approved OD counts as Present.
            </span>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
              <span>Alert Threshold:</span>
              <select
                value={thresholdPct}
                onChange={(e) => setThresholdPct(Number(e.target.value))}
                className="h-7 rounded-md border border-input bg-card px-2 font-mono text-xs"
              >
                <option value={75}>75%</option>
                <option value={80}>80%</option>
                <option value={85}>85%</option>
              </select>
            </label>
          </div>

          {lowLiveSubjects.length > 0 && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div>
                <span className="font-semibold text-foreground">
                  Attendance Alert ({lowLiveSubjects.length} below {thresholdPct}%):
                </span>{" "}
                <span className="text-muted-foreground">
                  {lowLiveSubjects.map((s) => `${s.code} (${s.percentage.toFixed(1)}%)`).join(", ")}.
                </span>
              </div>
            </div>
          )}

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Total Sessions Conducted"
              value={`${totalConducted}`}
              subtext="Live Supabase attendance"
              icon={Clock}
            />
            <KpiCard
              label="Morning Present / OD"
              value={`${morningPresentOrOd}`}
              subtext={`Across ${dailyRecords.length} logged days`}
              badgeTone="positive"
              icon={CheckCircle2}
            />
            <KpiCard
              label="Afternoon Present / OD"
              value={`${afternoonPresentOrOd}`}
              subtext={`Across ${dailyRecords.length} logged days`}
              badgeTone="positive"
              icon={ShieldCheck}
            />
            <KpiCard
              label="Overall Percentage"
              value={totalConducted > 0 ? `${overallPct.toFixed(1)}%` : "—"}
              subtext={
                totalConducted > 0
                  ? `${totalAttended} / ${totalConducted} half-days (H1/H5 rule)`
                  : "0 / 0 half-days attended"
              }
              badgeText={
                totalConducted === 0
                  ? "No Sessions Yet"
                  : overallPct >= thresholdPct
                    ? "Good Standing"
                    : "Below Threshold"
              }
              badgeTone={
                totalConducted === 0
                  ? "neutral"
                  : overallPct >= thresholdPct
                    ? "positive"
                    : "warning"
              }
              icon={CalendarCheck2}
            />
          </section>

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="flex-wrap">
              <TabsTrigger value="overview">Subject-Wise Attendance ({subjects.length})</TabsTrigger>
              <TabsTrigger value="datewise">Date Log ({dailyRecords.length})</TabsTrigger>
              <TabsTrigger value="od">OD Applications ({odRequests.length})</TabsTrigger>
              <TabsTrigger value="timetable">Timetable &amp; Alterations</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-6">
              {subjects.length === 0 ? (
                <EmptyState
                  title="No attendance sessions recorded yet"
                  description="Once your Mentor marks sessions for your registered batch, subject-wise breakdowns will appear here."
                />
              ) : (
                <>
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">
                        Subject Attendance Comparison ({session?.identifier ?? ""})
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="h-72 w-full min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={subjects} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                            <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                            <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: "var(--card)",
                                borderColor: "var(--border)",
                                borderRadius: "10px",
                              }}
                            />
                            <ReferenceLine y={thresholdPct} stroke="#ef4444" strokeDasharray="4 4" />
                            <Bar dataKey="percentage" name="Attendance %" radius={[6, 6, 0, 0]}>
                              {subjects.map((entry) => (
                                <Cell
                                  key={entry.id}
                                  fill={entry.percentage >= thresholdPct ? "#10b981" : "#f59e0b"}
                                />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardContent className="pt-4">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Code</TableHead>
                            <TableHead>Subject</TableHead>
                            <TableHead className="text-center">Conducted</TableHead>
                            <TableHead className="text-center">Present</TableHead>
                            <TableHead className="text-center">Absent</TableHead>
                            <TableHead className="text-center">Approved OD</TableHead>
                            <TableHead className="text-center">Percentage</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {subjects.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell className="font-mono text-xs font-semibold">{row.code}</TableCell>
                              <TableCell className="text-xs">{row.subject}</TableCell>
                              <TableCell className="text-center font-mono text-xs">{row.conducted}</TableCell>
                              <TableCell className="text-center font-mono text-xs">{row.present}</TableCell>
                              <TableCell className="text-center font-mono text-xs">{row.absent}</TableCell>
                              <TableCell className="text-center font-mono text-xs">{row.odApproved}</TableCell>
                              <TableCell className="text-center">
                                <Badge
                                  variant={
                                    row.conducted === 0
                                      ? "outline"
                                      : row.percentage >= thresholdPct
                                        ? "success"
                                        : "warning"
                                  }
                                  className="font-mono"
                                >
                                  {row.conducted > 0 ? `${row.percentage.toFixed(1)}%` : "No sessions"}
                                </Badge>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                </>
              )}
            </TabsContent>

            <TabsContent value="datewise" className="space-y-4">
              {dailyRecords.length === 0 ? (
                <EmptyState
                  title="No daily attendance records found"
                  description="Daily AM/PM session statuses will appear here once attendance is marked."
                />
              ) : (
                <div className="space-y-4">
                  <AttendanceDateFilterBar
                    value={dateLogFilter}
                    onChange={setDateLogFilter}
                    availableDates={dailyRecords.map((d) => d.date)}
                    matchedCount={filteredLiveDailyRecords.length}
                    totalCount={dailyRecords.length}
                    itemLabel="days"
                  />
                  {liveDateLogLoading && (
                    <p className="text-xs text-muted-foreground">
                      Querying selected date(s) from Supabase...
                    </p>
                  )}
                  {filteredLiveDailyRecords.length === 0 ? (
                    <EmptyState
                      title="No daily attendance logs match the selected date filter"
                      description="Adjust your single date, multiple dates, or date range selection above to view logs."
                    />
                  ) : (
                    <Card>
                      <CardContent className="pt-4">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Date</TableHead>
                              <TableHead>Day</TableHead>
                              <TableHead className="text-center">AM Slot</TableHead>
                              <TableHead className="text-center">PM Slot</TableHead>
                              <TableHead>Summary</TableHead>
                              <TableHead>Subjects Marked</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredLiveDailyRecords.map((d) => (
                              <TableRow
                                key={d.id}
                                className="cursor-pointer hover:bg-muted/30"
                                onClick={() => {
                                  setTimetableSelectedDate(d.date);
                                  setTimetableMonthCursor(d.date.slice(0, 7));
                                }}
                              >
                                <TableCell className="font-mono text-xs">{d.dateLabel}</TableCell>
                                <TableCell className="text-xs">{d.dayLabel}</TableCell>
                                <TableCell className="text-center">
                                  <MarkStatusBadge
                                    status={
                                      d.morningH1 === "HOLIDAY" || d.morningH1 === "NOT_MARKED"
                                        ? "UNMARKED"
                                        : d.morningH1
                                    }
                                  />
                                </TableCell>
                                <TableCell className="text-center">
                                  <MarkStatusBadge
                                    status={
                                      d.afternoonH5 === "HOLIDAY" || d.afternoonH5 === "NOT_MARKED"
                                        ? "UNMARKED"
                                        : d.afternoonH5
                                    }
                                  />
                                </TableCell>
                                <TableCell className="text-xs font-medium">{d.summaryStatus}</TableCell>
                                <TableCell className="font-mono text-[11px] text-muted-foreground">
                                  {d.subjectBreakdown}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="od" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
              <Card className="min-w-0 xl:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FilePlus2 className="h-4 w-4 text-primary" />
                    Submit On-Duty (OD) Application
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleLiveOdSubmit} className="space-y-3.5 text-xs" noValidate>
                    {formError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
                      >
                        {formError}
                      </div>
                    )}
                    {formSuccess && (
                      <div
                        role="status"
                        className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                      >
                        {formSuccess}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Label className="text-xs">From Date *</Label>
                        <Input
                          type="date"
                          value={dateFrom}
                          onChange={(e) => setDateFrom(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <Label className="text-xs">To Date *</Label>
                        <Input
                          type="date"
                          value={dateTo}
                          onChange={(e) => setDateTo(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Label className="text-xs">Session Scope *</Label>
                        <select
                          value={liveScopeMode}
                          onChange={(e) =>
                            setLiveScopeMode(e.target.value as "MORNING" | "AFTERNOON" | "FULL_DAY")
                          }
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="FULL_DAY">Full Day</option>
                          <option value="MORNING">Morning Half-Day</option>
                          <option value="AFTERNOON">Afternoon Half-Day</option>
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Activity Category *</Label>
                        <select
                          value={activityCategory}
                          onChange={(e) => setActivityCategory(e.target.value as OdActivityCategory)}
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          {OD_ACTIVITY_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <Label className="text-xs">Event / Activity Title</Label>
                      <Input
                        value={eventTitle}
                        onChange={(e) => setEventTitle(e.target.value)}
                        placeholder="e.g., Inter-College Hackathon"
                        className="mt-1 h-9 text-xs"
                      />
                    </div>

                    <div>
                      <Label className="text-xs">Supporting Proof (PDF, JPG, PNG · max 5 MB)</Label>
                      <Input
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) {
                            setLiveProofFile(null);
                            setAttachmentName("");
                            return;
                          }
                          try {
                            validateOdSupportingDocument(f.name, f.type, f.size);
                            setFormError("");
                            setLiveProofFile(f);
                            setAttachmentName(f.name);
                          } catch (err) {
                            setLiveProofFile(null);
                            setAttachmentName("");
                            setFormError(err instanceof Error ? err.message : "Invalid file.");
                          }
                        }}
                        className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
                      />
                      {attachmentName && (
                        <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                          Ready to upload: {attachmentName}
                        </p>
                      )}
                    </div>

                    <div>
                      <Label className="text-xs">Reason / Description *</Label>
                      <Textarea
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Provide participation details and justification..."
                        className="mt-1 text-xs"
                        required
                      />
                    </div>

                    <Button type="submit" disabled={liveSubmittingOd || !hasOpenSemester} className="w-full text-xs">
                      {liveSubmittingOd ? "Uploading & Submitting..." : "Submit OD Application"}
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="min-w-0 xl:col-span-7">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">
                      OD Application History ({filteredLiveOds.length})
                    </CardTitle>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={odHistorySearch}
                        onChange={(e) => setOdHistorySearch(e.target.value)}
                        placeholder="Search category, reason, date..."
                        className="h-8 w-44 text-xs"
                      />
                      <select
                        value={odHistoryFilter}
                        onChange={(e) => setOdHistoryFilter(e.target.value as any)}
                        className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                      >
                        <option value="ALL">All Statuses</option>
                        <option value="PENDING">Pending</option>
                        <option value="APPROVED">Approved</option>
                        <option value="REJECTED">Rejected</option>
                      </select>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {filteredLiveOds.length === 0 ? (
                    <EmptyState
                      title="No OD applications found"
                      description="Submit an On-Duty request using the form on the left, or adjust your filter."
                    />
                  ) : (
                    filteredLiveOds.map((req) => (
                      <div
                        key={req.id}
                        className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge
                              variant={
                                req.status === "approved"
                                  ? "success"
                                  : req.status === "rejected"
                                    ? "destructive"
                                    : "warning"
                              }
                            >
                              {req.status.toUpperCase()}
                            </Badge>
                            <span className="font-semibold text-foreground">{req.category}</span>
                            <span className="text-[11px] text-muted-foreground">
                              {formatDateDDMMYYYY(req.dateFrom)}
                              {req.dateTo !== req.dateFrom ? ` → ${formatDateDDMMYYYY(req.dateTo)}` : ""} · {req.hoursLabel}
                            </span>
                          </div>
                          {req.submittedAt && (
                            <span className="text-[11px] text-muted-foreground">
                              Submitted {req.submittedAt}
                            </span>
                          )}
                        </div>
                        <p className="text-foreground">{req.reason}</p>
                        {req.proofPath && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1.5 text-[11px]"
                            onClick={() =>
                              void openLiveProof(
                                req.id,
                                req.attachmentName ?? "OD Supporting Proof",
                                req.proofPath
                              )
                            }
                          >
                            Preview / Download Proof
                          </Button>
                        )}
                        {req.mentorRemarks && (
                          <div className="rounded-lg bg-card px-3 py-2 text-[11px] text-muted-foreground">
                            <strong className="text-foreground">Mentor Remarks:</strong>{" "}
                            {req.mentorRemarks}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="timetable" className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-muted-foreground">
                  Switch between the interactive Monthly Calendar (click any day to inspect resolved classes) and Weekly Calendar Grid (Mon–Sat × H1–H7).
                </div>
                <div className="flex items-center gap-1.5 rounded-lg border border-border bg-card p-1">
                  <button
                    type="button"
                    onClick={() => setTimetableViewMode("monthly")}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                      timetableViewMode === "monthly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Monthly Calendar
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimetableViewMode("weekly")}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                      timetableViewMode === "weekly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Weekly Grid
                  </button>
                </div>
              </div>

              {timetableViewMode === "monthly" ? (
                <>
                  <Card>
                    <CardContent className="pt-4">
                      <TimetableMonthlyCalendar
                        monthCursor={timetableMonthCursor}
                        onMonthChange={setTimetableMonthCursor}
                        selectedDate={timetableSelectedDate}
                        onSelectDate={setTimetableSelectedDate}
                        batchCode={liveStudentBatch}
                        semesterNumber={Number(liveBundle?.activeSemesterNo ?? 1)}
                        timeSlots={DEFAULT_ATTENDANCE_TIME_SLOTS}
                        weeklyTemplate={liveWeeklyTimetable}
                        alterations={liveAlterations}
                        calendar={liveCalendar}
                        badgeByDate={liveBadgeByDate}
                      />
                    </CardContent>
                  </Card>

                  {liveDailySchedule && (
                    <Card>
                      <CardHeader className="pb-2">
                        <CardTitle className="flex items-center justify-between gap-2 text-base">
                          <span className="flex items-center gap-2">
                            <CalendarDays className="h-4 w-4 text-primary" />
                            Schedule for {formatDateDDMMYYYY(timetableSelectedDate || todayIso)}
                          </span>
                          {liveDailySchedule.isHoliday ? (
                            <Badge variant="warning" className="text-[10px]">
                              Holiday · {liveDailySchedule.holidayReason}
                            </Badge>
                          ) : liveDailySchedule.isFullDayCancelled ? (
                            <Badge variant="destructive" className="text-[10px]">
                              Full Day Cancelled
                            </Badge>
                          ) : liveDailySchedule.isSpecialWorkingDay ? (
                            <Badge variant="secondary" className="text-[10px]">
                              Special Working Day
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px]">
                              {liveDailySchedule.periods.length} Periods
                            </Badge>
                          )}
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {liveDailySchedule.periods.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            {liveDailySchedule.isHoliday
                              ? liveDailySchedule.holidayReason || "Configured holiday — no regular classes."
                              : "No timetable classes resolved for this date."}
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                            {liveDailySchedule.periods.map((p) => (
                              <div
                                key={p.periodCode}
                                className={`rounded-xl border p-3 text-xs ${
                                  p.isCancelled
                                    ? "border-destructive/40 bg-destructive/5"
                                    : p.isExtraClass || p.alterationNotes
                                      ? "border-primary/40 bg-primary/5"
                                      : "border-border bg-muted/20"
                                }`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-mono font-bold text-primary">{p.periodCode}</span>
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {formatTimeRange12Hour(p.startTime, p.endTime)}
                                  </span>
                                </div>
                                <div className="mt-1 font-semibold text-foreground">
                                  {p.subjectCode} · {p.subjectName}
                                </div>
                                <div className="mt-0.5 text-[11px] text-muted-foreground">
                                  {p.substitutedFacultyName || p.assignedFacultyName || "Faculty"}
                                  {p.room ? ` · ${p.room}` : ""}
                                </div>
                                {p.isCancelled && (
                                  <Badge variant="destructive" className="mt-1.5 text-[10px]">
                                    Cancelled{p.cancelReason ? `: ${p.cancelReason}` : ""}
                                  </Badge>
                                )}
                                {!p.isCancelled && p.alterationNotes && (
                                  <p className="mt-1 text-[10px] font-medium text-primary">
                                    {p.alterationNotes}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  )}
                </>
              ) : (
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">
                      Batch Weekly Timetable Calendar ({liveWeeklyTimetable.length} configured slots)
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {liveWeeklyTimetable.length === 0 ? (
                      <EmptyState
                        title="No weekly timetable slots configured yet"
                        description="Once your Mentor or Admin publishes your batch weekly timetable, all Monday–Saturday periods and daily alterations will appear here."
                      />
                    ) : (
                      <TimetableWeeklyGridCalendar
                        entries={liveWeeklyTimetable}
                        timeSlots={WEEKLY_ATTENDANCE_TIME_SLOTS}
                        saturdayHoliday={liveCalendar.saturdayMode === "HOLIDAY"}
                      />
                    )}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Sparkles className="h-4 w-4 text-primary" />
                    Published Daily Alterations — {formatDateDDMMYYYY(activeAlterationDate)} (
                    {selectedDateLiveAlterations.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {selectedDateLiveAlterations.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No daily alterations published for {formatDateDDMMYYYY(activeAlterationDate)}. Select another date in the calendar above to check its alterations.
                    </p>
                  ) : (
                    selectedDateLiveAlterations.map((alt) => (
                      <div
                        key={alt.id}
                        className="rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-bold text-primary">
                            {formatDateDDMMYYYY(alt.effectiveDate)} · {alt.periodCode} · {alt.type.replace(/_/g, " ")}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            Published by {alt.publishedByName}
                          </span>
                        </div>
                        <p className="mt-1 text-foreground">{alt.reason}</p>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              {(liveCalendar.holidays.length > 0 || liveCalendar.specialWorkingDays.length > 0) && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">
                      Institutional Holidays &amp; Special Working Days
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                    <div className="space-y-1.5">
                      <div className="font-semibold text-foreground">
                        Holidays ({liveCalendar.holidays.length})
                      </div>
                      {liveCalendar.holidays.map((h) => (
                        <div key={h.id} className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                          <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(h.date)}</span>
                          <span>{h.name}</span>
                          <Badge variant="outline" className="text-[10px]">{h.type}</Badge>
                        </div>
                      ))}
                    </div>
                    <div className="space-y-1.5">
                      <div className="font-semibold text-foreground">
                        Special Working Days ({liveCalendar.specialWorkingDays.length})
                      </div>
                      {liveCalendar.specialWorkingDays.map((sw) => (
                        <div key={sw.id} className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                          <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(sw.date)}</span>
                          <span>{sw.reason}</span>
                          <Badge variant="secondary" className="text-[10px]">{sw.templateDayOfWeek} Order</Badge>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          </Tabs>

          <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Attendance"
      subtitle={`${studentObj.name} (${studentObj.rollNo}) · Batch ${studentBatch} · Semester ${batchInfo?.semesterNumber ?? 5}`}
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Attendance" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Attendance & On-Duty Preview" />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-2.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 text-primary" />
            Read-only student view: official period attendance is marked only by your authorized
            Mentor/Faculty. Approved OD counts as Present.
          </span>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <span>Alert Threshold:</span>
            <select
              value={thresholdPct}
              onChange={(e) => setThresholdPct(Number(e.target.value))}
              className="h-7 rounded-md border border-input bg-card px-2 font-mono text-xs"
            >
              <option value={75}>75%</option>
              <option value={80}>80%</option>
              <option value={85}>85%</option>
            </select>
          </label>
        </div>

        {lowSubjects.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <span className="font-semibold text-foreground">
                Attendance Alert ({lowSubjects.length}{" "}
                {lowSubjects.length === 1 ? "subject" : "subjects"} below {thresholdPct}%):
              </span>{" "}
              <span className="text-muted-foreground">
                {lowSubjects
                  .map((s) => `${s.code} ${s.subjectName} (${s.percentage.toFixed(1)}%)`)
                  .join(", ")}
                .
              </span>
            </div>
          </div>
        )}

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Total Classes Conducted"
            value={`${stats.conducted}`}
            subtext="Morning & afternoon sessions"
            icon={Clock}
          />
          <KpiCard
            label="Present in Morning"
            value={`${stats.morningPresentOrOd}`}
            subtext={`Out of ${stats.morningUnits} morning`}
            badgeTone="positive"
            icon={CheckCircle2}
          />
          <KpiCard
            label="Present in Afternoon"
            value={`${stats.afternoonPresentOrOd}`}
            subtext={`Out of ${stats.afternoonUnits} afternoon`}
            badgeTone="positive"
            icon={ShieldCheck}
          />
          <KpiCard
            label="Total Percentage"
            value={`${stats.overallPct.toFixed(1)}%`}
            subtext={`${stats.present + stats.od} / ${stats.conducted} attended`}
            badgeText={stats.overallPct >= thresholdPct ? "Good Standing" : "Below Threshold"}
            badgeTone={stats.overallPct >= thresholdPct ? "positive" : "warning"}
            icon={CalendarCheck2}
          />
        </section>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="overview">Subject-Wise Attendance</TabsTrigger>
            <TabsTrigger value="datewise">Date &amp; Period Log</TabsTrigger>
            <TabsTrigger value="od">OD Applications ({studentOds.length})</TabsTrigger>
            <TabsTrigger value="timetable">Weekly Schedule &amp; Alterations</TabsTrigger>
          </TabsList>

          {/* TAB 1: Subject Breakdown + Analytics */}
          <TabsContent value="overview" className="space-y-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Subject Attendance Comparison ({studentObj.rollNo})
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-72 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={stats.subjects}
                      margin={{ top: 10, right: 16, left: -12, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "var(--card)",
                          borderColor: "var(--border)",
                          borderRadius: "10px",
                          color: "var(--foreground)",
                          fontSize: "12px",
                        }}
                        formatter={(val: number) => [`${val.toFixed(1)}%`, "Attendance"]}
                      />
                      <ReferenceLine y={thresholdPct} stroke="var(--primary)" strokeDasharray="4 4" />
                      <Bar dataKey="percentage" radius={[6, 6, 0, 0]} barSize={36}>
                        {stats.subjects.map((sub) => (
                          <Cell
                            key={sub.code}
                            fill={
                              sub.conducted > 0 && sub.percentage < thresholdPct
                                ? "var(--warning)"
                                : "var(--chart-1)"
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Subject-Wise Attendance Summary (Half-Day Rule Applied · OD Counted as Present)
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Subject &amp; Faculty</TableHead>
                      <TableHead className="text-center">Conducted</TableHead>
                      <TableHead className="text-center">Effective P</TableHead>
                      <TableHead className="text-center">Effective A</TableHead>
                      <TableHead className="text-center">Approved OD</TableHead>
                      <TableHead className="text-center">Raw Period Log (P/A/OD)</TableHead>
                      <TableHead className="text-center">Half-Day %</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stats.subjects.map((row) => (
                      <TableRow key={row.code}>
                        <TableCell className="whitespace-nowrap font-mono text-xs font-semibold">
                          {row.code}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">{row.subjectName}</div>
                          <div className="text-[11px] text-muted-foreground">{row.facultyName}</div>
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">{row.conducted}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{row.present}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{row.absent}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{row.od}</TableCell>
                        <TableCell className="text-center font-mono text-[11px] text-muted-foreground">
                          {row.rawPresent ?? 0}/{row.rawAbsent ?? 0}/{row.rawOd ?? 0} (of{" "}
                          {row.rawConducted ?? 0})
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge
                            variant={
                              row.conducted === 0
                                ? "outline"
                                : row.percentage >= thresholdPct
                                  ? "success"
                                  : "warning"
                            }
                            className="font-mono"
                          >
                            {row.conducted > 0 ? `${row.percentage.toFixed(1)}%` : "No sessions"}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 2: Date & Period-Wise Inspector */}
          <TabsContent value="datewise" className="space-y-6">
            {(() => {
              const filteredMockDates = distinctDates.filter((dt) =>
                matchesAttendanceDateFilter(dt, dateLogFilter)
              );
              return (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <CalendarDays className="h-4 w-4 text-primary" />
                      Filter Date-Wise Logs
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <AttendanceDateFilterBar
                      value={dateLogFilter}
                      onChange={setDateLogFilter}
                      availableDates={distinctDates}
                      matchedCount={filteredMockDates.length}
                      totalCount={distinctDates.length}
                      itemLabel="dates"
                    />
                    {filteredMockDates.length === 0 ? (
                      <EmptyState
                        title="No logged dates match your filter"
                        description="Select a single date, multiple dates, or a date range above to inspect batch dates."
                      />
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {filteredMockDates.map((dt) => {
                          const dayHalfUnits = stats.halfDayUnits.filter((u) => u.date === dt);
                          const am = dayHalfUnits.find((u) => u.session === "MORNING");
                          const pm = dayHalfUnits.find((u) => u.session === "AFTERNOON");
                          return (
                            <button
                              key={dt}
                              type="button"
                              onClick={() => setSelectedDate(dt)}
                              className={`rounded-lg border px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                                selectedDate === dt
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-card text-foreground hover:border-primary/50"
                              }`}
                            >
                              <div className="font-semibold">{formatDateDDMMYYYY(dt)}</div>
                              <div className="text-[10px] opacity-80">
                                AM: {am?.effectiveStatus ?? "—"} · PM: {pm?.effectiveStatus ?? "—"}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })()}
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarDays className="h-4 w-4 text-primary" />
                  Date &amp; Period Inspector
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap gap-1">
                    {distinctDates.slice(0, 6).map((dt) => (
                      <button
                        key={dt}
                        type="button"
                        onClick={() => setSelectedDate(dt)}
                        className={`rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
                          selectedDate === dt
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {dt}
                      </button>
                    ))}
                  </div>
                  <Input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="h-8 w-36 text-xs"
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {resolvedSelectedDay.isHoliday ? (
                  <div className="rounded-xl border border-border bg-muted/30 p-5 text-center text-xs">
                    <Badge variant="outline">HOLIDAY</Badge>
                    <p className="mt-2 font-semibold text-foreground">
                      {resolvedSelectedDay.holidayReason}
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Holidays do not generate attendance sessions and are excluded from calculations.
                    </p>
                  </div>
                ) : resolvedSelectedDay.periods.length === 0 ? (
                  <EmptyState
                    title="No periods scheduled for this date"
                    description="Pick a working academic date above to inspect period-by-period records."
                  />
                ) : (
                  <div className="space-y-3">
                    {selectedDateAlterations.length > 0 && (
                      <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-primary">
                        <strong>
                          {selectedDateAlterations.length} timetable change(s) on {formatDateDDMMYYYY(selectedDate)}:
                        </strong>{" "}
                        {selectedDateAlterations
                          .map((a) => `${a.periodCode} (${a.type.replace(/_/g, " ")})`)
                          .join(", ")}
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {resolvedSelectedDay.periods.map((p) => {
                      const sessionId = buildAttendanceSessionId(
                        studentBatch,
                        batchInfo?.semesterNumber ?? 5,
                        selectedDate,
                        p.periodCode
                      );
                      const sess = batchSessions.find((s) => s.id === sessionId);
                      const myMark = sess?.records[studentObj.rollNo];
                      return (
                        <div
                          key={p.periodCode}
                          className="rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-bold text-primary">
                                {p.periodCode}
                              </span>
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {formatTimeRange12Hour(p.startTime, p.endTime)}
                              </span>
                              {p.isExtraClass && (
                                <Badge variant="warning" className="text-[10px]">
                                  Extra Class
                                </Badge>
                              )}
                              {p.isNonTeachingEvent && (
                                <Badge variant="outline" className="text-[10px]">
                                  College Event
                                </Badge>
                              )}
                            </div>
                            {p.isCancelled ? (
                              <Badge variant="destructive" className="text-[10px]">
                                CANCELLED
                              </Badge>
                            ) : p.isNonTeachingEvent ? (
                              <Badge variant="outline" className="text-[10px]">
                                Event Session
                              </Badge>
                            ) : myMark ? (
                              <MarkStatusBadge status={myMark.status} />
                            ) : (
                              <Badge variant="outline" className="text-[10px]">
                                {sess?.status ?? "Scheduled"}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1.5 font-semibold text-foreground">
                            {p.subjectCode} · {p.subjectName}
                          </div>
                          <div className="mt-0.5 text-muted-foreground">
                            Faculty: {p.substitutedFacultyName ? (
                              <>
                                <span className="line-through opacity-60">
                                  {p.assignedFacultyName}
                                </span>{" "}
                                <strong className="text-foreground">
                                  {p.substitutedFacultyName} (Substituted)
                                </strong>
                              </>
                            ) : (
                              p.assignedFacultyName
                            )}{" "}
                            &middot; {p.room}
                          </div>
                          {p.alterationNotes && (
                            <p className="mt-1.5 rounded bg-primary/8 px-2 py-1 text-[11px] text-primary">
                              {p.alterationNotes}
                            </p>
                          )}
                          {myMark?.odRequestId && (
                            <p className="mt-1 font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                              Credited via Approved OD: {myMark.odRequestId}
                            </p>
                          )}
                        </div>
                      );
                    })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: OD Application Submission + Lock + History + Modification Requests */}
          <TabsContent value="od" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="min-w-0 xl:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FilePlus2 className="h-4 w-4 text-primary" />
                  Apply On-Duty (OD) Application
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSubmitOd} className="space-y-3.5 text-xs" noValidate>
                  <div className="rounded-lg border border-border bg-muted/30 p-2.5 text-[11px] text-muted-foreground">
                    <strong>Eligibility Rules:</strong> Supporting proof (PDF/JPG/PNG &le; 5 MB) is
                    compulsory · Window closes{" "}
                    <strong className="text-foreground">{computedOdDeadline}</strong> (3 working days
                    inclusive from OD date, holidays excluded) · Session must be marked and cannot
                    already be <strong>Present</strong>.
                  </div>

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
                    >
                      {formError}
                    </div>
                  )}
                  {formSuccess && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                    >
                      {formSuccess}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">Level of Activity *</Label>
                      <select
                        value={activityLevel}
                        onChange={(e) =>
                          setActivityLevel(e.target.value as OdActivityLevel)
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        {OD_ACTIVITY_LEVELS.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Application Type *</Label>
                      <select
                        value={odType}
                        onChange={(e) =>
                          setOdType(e.target.value as AttendanceOdApplication["type"])
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="OD Request">OD Request</option>
                        <option value="Attendance Regularization">Attendance Regularization</option>
                        <option value="Medical Leave">Medical Leave</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <Label className="text-xs">Title of the Event *</Label>
                    <Input
                      value={eventTitle}
                      onChange={(e) => setEventTitle(e.target.value)}
                      placeholder="e.g., HackNext 3.0"
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">Activity Category *</Label>
                      <select
                        value={activityCategory}
                        onChange={(e) =>
                          setActivityCategory(e.target.value as OdActivityCategory)
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        {OD_ACTIVITY_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                    {activityCategory === "Other" ? (
                      <div>
                        <Label className="text-xs">Specify Activity Category *</Label>
                        <Input
                          value={customCategory}
                          onChange={(e) => setCustomCategory(e.target.value)}
                          placeholder="Enter activity category..."
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                    ) : (
                      <div>
                        <Label className="text-xs">Duration Scope *</Label>
                        <select
                          value={scopeMode}
                          onChange={(e) =>
                            setScopeMode(
                              e.target.value as AttendanceOdApplication["scopeMode"]
                            )
                          }
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="INDIVIDUAL_PERIODS">Individual / Multiple Periods</option>
                          <option value="FULL_DAY">Full Day</option>
                          <option value="MULTI_DAY">Multiple Consecutive Days</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {activityCategory === "Other" && (
                    <div>
                      <Label className="text-xs">Duration Scope *</Label>
                      <select
                        value={scopeMode}
                        onChange={(e) =>
                          setScopeMode(
                            e.target.value as AttendanceOdApplication["scopeMode"]
                          )
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="INDIVIDUAL_PERIODS">Individual / Multiple Periods</option>
                        <option value="FULL_DAY">Full Day</option>
                        <option value="MULTI_DAY">Multiple Consecutive Days</option>
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">
                        {activityLevel === "Institution Level"
                          ? "Organizing Institution Name *"
                          : activityLevel === "Department Level"
                            ? "Organizing Department Name *"
                            : "External College / University / Org Name *"}
                      </Label>
                      <Input
                        value={organizerName}
                        onChange={(e) => setOrganizerName(e.target.value)}
                        placeholder={
                          activityLevel === "Institution Level"
                            ? "e.g., SGI College of Engineering"
                            : activityLevel === "Department Level"
                              ? "e.g., Dept. of Computer Science"
                              : "e.g., IIT Madras / Zoho Corp"
                        }
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Venue (Optional)</Label>
                      <Input
                        value={venue}
                        onChange={(e) => setVenue(e.target.value)}
                        placeholder="e.g., Main Auditorium / Chennai"
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">
                        {scopeMode === "MULTI_DAY" ? "Start Date *" : "OD Date *"}
                      </Label>
                      <Input
                        type="date"
                        value={dateFrom}
                        onChange={(e) => {
                          setDateFrom(e.target.value);
                          if (scopeMode !== "MULTI_DAY" || dateTo < e.target.value) {
                            setDateTo(e.target.value);
                          }
                        }}
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    {scopeMode === "MULTI_DAY" && (
                      <div>
                        <Label className="text-xs">End Date *</Label>
                        <Input
                          type="date"
                          value={dateTo}
                          min={dateFrom}
                          onChange={(e) => setDateTo(e.target.value)}
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                    )}
                  </div>

                  {scopeMode === "INDIVIDUAL_PERIODS" && (
                    <div>
                      <Label className="text-xs">Select Periods *</Label>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {attState.timeSlots.map((slot) => {
                          const picked = selectedPeriods.includes(slot.periodCode);
                          return (
                            <button
                              key={slot.periodCode}
                              type="button"
                              onClick={() => togglePeriodSelection(slot.periodCode)}
                              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                                picked
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {slot.periodCode}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {scopeMode === "MULTI_DAY" && multiDayDates.length > 0 && (
                    <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-2.5">
                      <Label className="text-xs">
                        Per-Date Duration / Periods *
                      </Label>
                      {multiDayDates.map((d) => {
                        const chosen = multiDayPeriods[d] ?? [];
                        const isFullDay = chosen.length === allSlotCodes.length;
                        return (
                          <div key={d} className="space-y-1 border-b border-border/50 pb-2 last:border-b-0 last:pb-0">
                            <div className="flex items-center justify-between">
                              <span className="font-mono text-[11px] font-semibold text-foreground">
                                {d}
                              </span>
                              <button
                                type="button"
                                onClick={() => setMultiDayFullDay(d)}
                                className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                                  isFullDay
                                    ? "bg-primary/15 text-primary"
                                    : "bg-muted text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                Full Day
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {attState.timeSlots.map((slot) => {
                                const picked = chosen.includes(slot.periodCode);
                                return (
                                  <button
                                    key={slot.periodCode}
                                    type="button"
                                    onClick={() => toggleMultiDayPeriod(d, slot.periodCode)}
                                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                                      picked
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border bg-background text-muted-foreground"
                                    }`}
                                  >
                                    {slot.periodCode}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div>
                    <Label className="text-xs">
                      Supporting Document (Compulsory · PDF, JPG, PNG · Max 5 MB) *
                    </Label>
                    <Input
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg"
                      disabled={!canMutate}
                      onChange={(e) => {
                        if (!canMutate) return;
                        const f = e.target.files?.[0];
                        if (!f) {
                          setAttachmentName("");
                          setAttachmentUrl(null);
                          setAttachmentMimeType(undefined);
                          setAttachmentSizeBytes(undefined);
                          return;
                        }
                        try {
                          validateOdSupportingDocument(f.name, f.type, f.size);
                          setFormError("");
                          setAttachmentName(f.name);
                          setAttachmentMimeType(f.type);
                          setAttachmentSizeBytes(f.size);
                          const reader = new FileReader();
                          reader.onload = () => setAttachmentUrl(String(reader.result));
                          reader.readAsDataURL(f);
                        } catch (err) {
                          setAttachmentName("");
                          setAttachmentUrl(null);
                          setAttachmentMimeType(undefined);
                          setAttachmentSizeBytes(undefined);
                          setFormError(
                            err instanceof Error ? err.message : "Invalid supporting file."
                          );
                        }
                      }}
                      className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
                    />
                    {attachmentName && (
                      <div className="mt-1.5 flex items-center justify-between rounded-md border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-1 text-[11px]">
                        <span className="truncate font-medium text-foreground">
                          Selected: {attachmentName}
                        </span>
                        <DocumentInlineDownloadTrigger
                          doc={{
                            name: attachmentName,
                            url: attachmentUrl,
                            subtitle: eventTitle || "Pending OD Upload",
                          }}
                          onPreview={setPreviewDoc}
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <Label className="text-xs">Reason / Description *</Label>
                    <Textarea
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Explain why you require OD, event participation details, or permission reference..."
                      className="mt-1 text-xs"
                      required
                    />
                  </div>

                  <Button type="submit" disabled={!canMutate} className="w-full text-xs">
                    Submit OD Application
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="min-w-0 xl:col-span-7">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    OD Application History ({filteredStudentOds.length})
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={odHistorySearch}
                      onChange={(e) => setOdHistorySearch(e.target.value)}
                      placeholder="Search event, category, ID..."
                      className="h-8 w-44 text-xs"
                    />
                    <select
                      value={odHistoryFilter}
                      onChange={(e) =>
                        setOdHistoryFilter(
                          e.target.value as "ALL" | AttendanceOdApplication["status"]
                        )
                      }
                      className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="PENDING">Pending</option>
                      <option value="APPROVED">Approved</option>
                      <option value="REJECTED">Rejected</option>
                      <option value="CANCELLED">Cancelled</option>
                    </select>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {filteredStudentOds.length === 0 ? (
                  <EmptyState
                    title="No OD applications found"
                    description="Submit an eligible OD request for Absent periods within 3 working days, or adjust your filter."
                  />
                ) : (
                  filteredStudentOds.map((req) => {
                    const pendingMod = req.modificationRequests.some(
                      (m) => m.decision === "PENDING"
                    );
                    const categoryText =
                      req.activityCategory === "Other" && req.customCategory
                        ? `Other (${req.customCategory})`
                        : req.activityCategory;

                    return (
                      <div
                        key={req.id}
                        className="space-y-2.5 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-primary">{req.id}</span>
                              <span className="font-semibold text-foreground">
                                {req.eventTitle}
                              </span>
                              <OdStatusBadge status={req.status} />
                              <Badge variant="outline" className="gap-1 text-[10px]">
                                <Lock className="h-2.5 w-2.5" />
                                Locked
                              </Badge>
                              {pendingMod && (
                                <Badge variant="warning" className="text-[10px]">
                                  Modification Requested
                                </Badge>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                              <span>{req.activityLevel}</span>
                              <span>&middot;</span>
                              <span>{categoryText}</span>
                              <span>&middot;</span>
                              <span>
                                {req.organizerType}: {req.organizerName}
                              </span>
                              {req.venue && (
                                <>
                                  <span>&middot;</span>
                                  <span>Venue: {req.venue}</span>
                                </>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {formatDateDDMMYYYY(req.dateFrom)}
                              {req.dateTo !== req.dateFrom ? ` → ${formatDateDDMMYYYY(req.dateTo)}` : ""} &middot;{" "}
                              {req.hoursLabel}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setDetailOd(req)}
                              className="h-7 text-[11px]"
                            >
                              View Details
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!canMutate || pendingMod || req.status === "CANCELLED"}
                              onClick={() => openModModal(req)}
                              className="h-7 gap-1 text-[11px]"
                            >
                              <Edit3 className="h-3 w-3" />
                              {pendingMod ? "Mod Pending" : "Request Modification"}
                            </Button>
                          </div>
                        </div>

                        <p className="text-foreground">{req.reason}</p>

                        {!req.proofDeletedAt && req.attachmentName && (
                          <DocumentInlineDownloadTrigger
                            doc={{
                              name: req.attachmentName,
                              url: req.attachmentUrl ?? null,
                              subtitle: `${req.id} · Supporting Proof`,
                            }}
                            onPreview={setPreviewDoc}
                          />
                        )}

                        <OdRetentionNotice od={req} compact />

                        {req.mentorRemarks && (
                          <div className="rounded-lg bg-card px-3 py-2 text-[11px] text-muted-foreground">
                            <strong className="text-foreground">
                              Mentor Review ({req.reviewedBy}):
                            </strong>{" "}
                            {req.mentorRemarks}
                          </div>
                        )}

                        {req.cancellationRecord && (
                          <div className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
                            <strong>Cancelled by {req.cancellationRecord.cancelledBy}:</strong>{" "}
                            {req.cancellationRecord.reason}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 4: Weekly Timetable & Approved Daily Alterations */}
          <TabsContent value="timetable" className="space-y-6">
            <Card>
              <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2 pb-3">
                <CardTitle className="text-base">
                  Timetable Calendar — Batch {studentBatch}
                </CardTitle>
                <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
                  <button
                    type="button"
                    onClick={() => setTimetableViewMode("monthly")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      timetableViewMode === "monthly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Monthly Calendar
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimetableViewMode("weekly")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      timetableViewMode === "weekly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Weekly Grid
                  </button>
                </div>
              </CardHeader>
              <CardContent>
                {timetableViewMode === "monthly" ? (
                  <TimetableMonthlyCalendar
                    monthCursor={timetableMonthCursor}
                    onMonthChange={setTimetableMonthCursor}
                    selectedDate={selectedDate}
                    onSelectDate={(dt) => {
                      setSelectedDate(dt);
                      setTimetableSelectedDate(dt);
                    }}
                    batchCode={studentBatch}
                    academicYear={batchInfo?.academicYear ?? "2026 – 2027"}
                    semesterNumber={batchInfo?.semesterNumber ?? 5}
                    timeSlots={attState.timeSlots}
                    weeklyTemplate={attState.weeklyTemplate}
                    alterations={attState.alterations}
                    calendar={attState.calendar}
                  />
                ) : (
                  <TimetableWeeklyGridCalendar
                    entries={attState.weeklyTemplate.filter((w) => w.batchCode === studentBatch)}
                    timeSlots={attState.timeSlots}
                    saturdayHoliday={attState.calendar.saturdayMode === "HOLIDAY"}
                  />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Published Daily Alterations — {formatDateDDMMYYYY(selectedDate)} (
                  {selectedDateAlterations.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {selectedDateAlterations.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No daily alterations published for {formatDateDDMMYYYY(selectedDate)}. Select another date in the calendar above to check its alterations.
                  </p>
                ) : (
                  selectedDateAlterations.map((alt) => (
                    <div
                      key={alt.id}
                      className="rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-bold text-primary">
                          {formatDateDDMMYYYY(alt.effectiveDate)} · {alt.periodCode} · {alt.type.replace(/_/g, " ")}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          Published by {alt.publishedByName}
                        </span>
                      </div>
                      <p className="mt-1 text-foreground">{alt.reason}</p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog
          open={Boolean(modTarget)}
          onOpenChange={(o) => !o && setModTarget(null)}
          title={modTarget ? `Request Modification — ${modTarget.id}` : "Request Modification"}
          description="Submitted OD applications are locked. Propose permitted field updates for assigned Mentor review."
          maxWidthClass="max-w-2xl"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setModTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" form="od-mod-form" size="sm" disabled={!canMutate}>
                Send to Mentor
              </Button>
            </>
          }
        >
          <form id="od-mod-form" onSubmit={handleSendOdModRequest} className="max-h-[70vh] space-y-3 overflow-y-auto pr-1 text-xs">
            {modError && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
              >
                {modError}
              </div>
            )}

            <div>
              <Label className="text-xs">Event Title</Label>
              <Input
                value={modEventTitle}
                onChange={(e) => setModEventTitle(e.target.value)}
                className="mt-1 h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Level of Activity</Label>
                <select
                  value={modActivityLevel}
                  onChange={(e) => setModActivityLevel(e.target.value as OdActivityLevel)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  {OD_ACTIVITY_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Activity Category</Label>
                <select
                  value={modActivityCategory}
                  onChange={(e) =>
                    setModActivityCategory(e.target.value as OdActivityCategory)
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  {OD_ACTIVITY_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {modActivityCategory === "Other" && (
              <div>
                <Label className="text-xs">Custom Activity Category</Label>
                <Input
                  value={modCustomCategory}
                  onChange={(e) => setModCustomCategory(e.target.value)}
                  className="mt-1 h-9 text-xs"
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Organizing Institution / Dept / Org</Label>
                <Input
                  value={modOrganizerName}
                  onChange={(e) => setModOrganizerName(e.target.value)}
                  className="mt-1 h-9 text-xs"
                />
              </div>
              <div>
                <Label className="text-xs">Venue (Optional)</Label>
                <Input
                  value={modVenue}
                  onChange={(e) => setModVenue(e.target.value)}
                  className="mt-1 h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">From Date</Label>
                <Input
                  type="date"
                  value={modDateFrom}
                  onChange={(e) => setModDateFrom(e.target.value)}
                  className="mt-1 h-9 text-xs"
                />
              </div>
              <div>
                <Label className="text-xs">To Date</Label>
                <Input
                  type="date"
                  value={modDateTo}
                  onChange={(e) => setModDateTo(e.target.value)}
                  className="mt-1 h-9 text-xs"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs">Periods</Label>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {attState.timeSlots.map((slot) => {
                  const picked = modPeriods.includes(slot.periodCode);
                  return (
                    <button
                      key={slot.periodCode}
                      type="button"
                      onClick={() =>
                        setModPeriods((prev) =>
                          prev.includes(slot.periodCode)
                            ? prev.filter((p) => p !== slot.periodCode)
                            : [...prev, slot.periodCode]
                        )
                      }
                      className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                        picked
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground"
                      }`}
                    >
                      {slot.periodCode}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <Label className="text-xs">Updated Reason / Description</Label>
              <Textarea
                value={modNewDetails}
                onChange={(e) => setModNewDetails(e.target.value)}
                className="mt-1 text-xs"
              />
            </div>

            <div>
              <Label className="text-xs">Replacement Supporting Proof (optional)</Label>
              <Input
                type="file"
                accept=".pdf,.png,.jpg,.jpeg"
                disabled={!canMutate}
                onChange={(e) => {
                  if (!canMutate) return;
                  const f = e.target.files?.[0];
                  if (!f) {
                    setModAttachmentName("");
                    setModAttachmentUrl(null);
                    return;
                  }
                  try {
                    validateOdSupportingDocument(f.name, f.type, f.size);
                    setModError("");
                    setModAttachmentName(f.name);
                    const reader = new FileReader();
                    reader.onload = () => setModAttachmentUrl(String(reader.result));
                    reader.readAsDataURL(f);
                  } catch (err) {
                    setModError(
                      err instanceof Error ? err.message : "Invalid supporting document."
                    );
                  }
                }}
                className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
              />
            </div>

            <div>
              <Label className="text-xs">Reason for Requesting Modification *</Label>
              <Textarea
                value={modReason}
                onChange={(e) => setModReason(e.target.value)}
                placeholder="Explain why these fields need updating..."
                className="mt-1 text-xs"
                required
              />
            </div>
          </form>
        </Dialog>

        <OdDetailDialog
          od={detailOd}
          open={Boolean(detailOd)}
          onOpenChange={(o) => !o && setDetailOd(null)}
          onPreviewDoc={setPreviewDoc}
          academicYear={batchInfo?.academicYear}
          semesterNumber={batchInfo?.semesterNumber}
        />

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
