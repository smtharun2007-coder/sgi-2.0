import * as React from "react";
import {
  Ban,
  CalendarCheck2,
  CalendarPlus,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FilePenLine,
  Lock,
  Search,
  Sparkles,
  Users,
  XCircle,
  AlertTriangle,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateDDMMYYYY, formatDateTime12h, formatLocalIsoDate } from "@/lib/dateTimeFormat";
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
  createLiveAttendanceOnlySubjectRpc,
  decideLiveOdRequest,
  deleteLiveAttendanceAlterationRpc,
  deleteLiveWeeklyTimetableSlotRpc,
  fetchLiveRoleAttendanceBundle,
  fetchLiveRoleDateLogsByFilter,
  finalizeLiveWeeklyTimetableRpc,
  markLiveAttendanceSessionRpc,
  mentorOrAdminDeleteCalendarRuleRpc,
  mentorOrAdminSaveCalendarRuleRpc,
  mentorRequestWeeklyTimetableChangeRpc,
  publishLiveAttendanceAlterationRpc,
  saveHolidayDatesBatchRpc,
  submitLiveAttendanceCorrectionRpc,
  upsertLiveWeeklyTimetableSlotRpc,
  type LiveRoleAttendanceBundle,
} from "@/services/liveRolePortalService";
import { resolveLiveAttachmentSignedUrl } from "@/services/liveStudentPortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  DEFAULT_ATTENDANCE_TIME_SLOTS,
  EXTRA_ATTENDANCE_TIME_SLOTS,
  OD_ACTIVITY_CATEGORIES,
  OD_ACTIVITY_LEVELS,
  WEEKLY_ATTENDANCE_TIME_SLOTS,
  buildAttendanceSessionId,
  computeBatchHalfDayReport,
  formatTimeRange12Hour,
  getAuthorizedBatchesForUser,
  getDefaultSingleDateFilter,
  matchesAttendanceDateFilter,
  resolveDailyTimetable,
  resolveEffectiveAttendanceSessionLock,
  summarizeSessionCounts,
  type AttendanceDateFilterConfig,
} from "@/domain/attendanceRules";
import {
  AttendanceDateFilterBar,
  HolidayMultiDateCalendarPicker,
  TimetableMonthlyCalendar,
  TimetableWeeklyGridCalendar,
} from "@/features/shared/AttendanceCalendarWidgets";
import { SessionStatusBadge } from "@/features/shared/AttendanceWidgets";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  OdDetailDialog,
  OdModificationDiffCard,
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
import { MOCK_MENTOR_PROFILE } from "@/services/mockRoleDatabase";
import type {
  AttendanceMarkStatus,
  AttendanceOdApplication,
  AttendanceSessionRecord,
  DailyAlterationType,
  OdActivityCategory,
  OdActivityLevel,
  ResolvedDailyPeriod,
} from "@/types/attendance";

function sortPeriodCodes(codes: Iterable<string>): string[] {
  return Array.from(new Set(codes)).sort((a, b) => {
    const na = Number.parseInt(a.replace(/\D/g, ""), 10) || 999;
    const nb = Number.parseInt(b.replace(/\D/g, ""), 10) || 999;
    return na - nb;
  });
}

function AlterationMultiPeriodSelector({
  slots,
  selectedPeriods,
  onChange,
  singleSelect = false,
}: {
  slots: ReadonlyArray<{ periodCode: string; startTime: string; endTime: string }>;
  selectedPeriods: string[];
  onChange: (next: string[]) => void;
  singleSelect?: boolean;
}) {
  const availableSet = new Set(slots.map((s) => s.periodCode));
  const pickPreset = (codes: string[]) =>
    onChange(sortPeriodCodes(codes.filter((c) => availableSet.has(c))));

  return (
    <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs">
          {singleSelect
            ? "Period Slot *"
            : `Period Slots / Hours * (${selectedPeriods.length} selected)`}
        </Label>
        {!singleSelect && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => pickPreset(["H1", "H2", "H3", "H4"])}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium hover:border-primary/60"
            >
              Morning (H1–H4)
            </button>
            <button
              type="button"
              onClick={() => pickPreset(["H5", "H6", "H7"])}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium hover:border-primary/60"
            >
              Afternoon (H5–H7)
            </button>
            <button
              type="button"
              onClick={() => pickPreset(["H1", "H2", "H3", "H4", "H5", "H6", "H7"])}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium hover:border-primary/60"
            >
              All H1–H7
            </button>
            <button
              type="button"
              onClick={() => onChange([])}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-destructive"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
        {slots.map((t) => {
          const isSelected = selectedPeriods.includes(t.periodCode);
          return (
            <button
              key={t.periodCode}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                if (singleSelect) {
                  onChange([t.periodCode]);
                  return;
                }
                const next = isSelected
                  ? selectedPeriods.filter((p) => p !== t.periodCode)
                  : sortPeriodCodes([...selectedPeriods, t.periodCode]);
                onChange(next);
              }}
              className={`flex flex-col items-start rounded-md border px-2 py-1.5 text-left transition ${
                isSelected
                  ? "border-primary bg-primary text-primary-foreground shadow-xs"
                  : "border-border bg-card text-foreground hover:border-primary/50"
              }`}
            >
              <span className="font-mono text-[11px] font-semibold">{t.periodCode}</span>
              <span
                className={`text-[9px] leading-tight ${
                  isSelected ? "text-primary-foreground/85" : "text-muted-foreground"
                }`}
              >
                {formatTimeRange12Hour(t.startTime, t.endTime)}
              </span>
            </button>
          );
        })}
      </div>
      {!singleSelect && selectedPeriods.length === 0 && (
        <p className="text-[11px] font-medium text-destructive">
          Select at least one period hour to apply this alteration.
        </p>
      )}
    </div>
  );
}

function AlterationSubjectDropdown({
  subjects,
  subCode,
  subName,
  onSelectSubject,
  onSubCodeChange,
  onSubNameChange,
  onCreateAttendanceOnlySubject,
}: {
  subjects: ReadonlyArray<{
    code: string;
    name: string;
    facultyName?: string;
    attendanceOnly?: boolean;
  }>;
  subCode: string;
  subName: string;
  onSelectSubject: (next: { code: string; name: string; facultyName?: string }) => void;
  onSubCodeChange: (code: string) => void;
  onSubNameChange: (name: string) => void;
  onCreateAttendanceOnlySubject?: () => void;
}) {
  const normalizedCode = subCode.trim().toUpperCase();
  const matchedSubject = subjects.find(
    (s) => s.code.trim().toUpperCase() === normalizedCode
  );
  const [customMode, setCustomMode] = React.useState(false);
  const showCustomInputs = customMode || subjects.length === 0 || (normalizedCode !== "" && !matchedSubject);
  const selectValue = customMode
    ? "__custom"
    : matchedSubject
      ? matchedSubject.code
      : normalizedCode
        ? "__custom"
        : "";

  return (
    <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs">Select Subject *</Label>
        {onCreateAttendanceOnlySubject && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[10px]"
            onClick={onCreateAttendanceOnlySubject}
          >
            + Create Attendance-Only Subject
          </Button>
        )}
      </div>

      <select
        aria-label="Select Alteration Subject"
        value={selectValue}
        onChange={(e) => {
          const val = e.target.value;
          if (val === "__custom") {
            setCustomMode(true);
            onSubCodeChange("");
            onSubNameChange("");
            return;
          }
          setCustomMode(false);
          if (!val) {
            onSubCodeChange("");
            onSubNameChange("");
            return;
          }
          const picked = subjects.find(
            (s) => s.code.trim().toUpperCase() === val.trim().toUpperCase()
          );
          if (picked) {
            onSelectSubject({
              code: picked.code,
              name: picked.name,
              facultyName: picked.facultyName,
            });
          }
        }}
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
      >
        <option value="">
          {subjects.length > 0
            ? "Choose subject from semester catalog..."
            : "No semester subjects found — enter custom below"}
        </option>
        {subjects.map((s) => (
          <option key={s.code} value={s.code}>
            {s.code} · {s.name}
            {s.attendanceOnly ? " [Attendance-Only]" : ""}
          </option>
        ))}
        <option value="__custom">Other / Enter Custom Subject...</option>
      </select>

      {showCustomInputs ? (
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <Label className="text-[11px] text-muted-foreground">Subject Code *</Label>
            <Input
              value={subCode}
              onChange={(e) => onSubCodeChange(e.target.value)}
              placeholder="e.g. CS3509"
              className="mt-1 h-8 font-mono text-xs"
            />
          </div>
          <div>
            <Label className="text-[11px] text-muted-foreground">Subject Name *</Label>
            <Input
              value={subName}
              onChange={(e) => onSubNameChange(e.target.value)}
              placeholder="e.g. Remedial / Extra Session"
              className="mt-1 h-8 text-xs"
            />
          </div>
        </div>
      ) : matchedSubject ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-[11px]">
          <span>
            Selected:{" "}
            <strong className="font-mono text-primary">{matchedSubject.code}</strong> ·{" "}
            <span className="font-medium text-foreground">{matchedSubject.name}</span>
          </span>
          {matchedSubject.facultyName && (
            <span className="text-muted-foreground">Default: {matchedSubject.facultyName}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function MentorAttendancePage() {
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
        ? fetchLiveRoleAttendanceBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [liveSubjectCode, setLiveSubjectCode] = React.useState("CS3501");
  const [livePeriodNo, setLivePeriodNo] = React.useState(1);
  const [liveHalfDaySlot, setLiveHalfDaySlot] = React.useState<
    "AM_H1" | "AM_OTHER" | "PM_H5" | "PM_OTHER"
  >("AM_H1");
  const [liveLockSession, setLiveLockSession] = React.useState(false);
  const [liveMarksByStudentId, setLiveMarksByStudentId] = React.useState<
    Record<string, "PRESENT" | "ABSENT" | "OD">
  >({});
  const [liveBusy, setLiveBusy] = React.useState(false);
  const [liveActionNotice, setLiveActionNotice] = React.useState<{
    text: string;
    tone: "ok" | "err";
  } | null>(null);
  const [liveOdRemarks, setLiveOdRemarks] = React.useState<Record<string, string>>({});
  const [liveOdStatusFilter, setLiveOdStatusFilter] = React.useState<"ALL" | "PENDING" | "APPROVED" | "REJECTED">("ALL");

  // Live Weekly Timetable, Daily Alteration & Exceptional Correction state
  const [liveTab, setLiveTab] = React.useState("mark");
  const [mentorLogFilter, setMentorLogFilter] = React.useState<AttendanceDateFilterConfig>(() =>
    getDefaultSingleDateFilter()
  );
  const [liveQueriedSessions, setLiveQueriedSessions] = React.useState<
    LiveRoleAttendanceBundle["sessions"] | null
  >(null);
  const [liveSessionsQueryLoading, setLiveSessionsQueryLoading] = React.useState(false);
  const hasAutoSelectedMentorDate = React.useRef(false);
  const [liveTtEditReason, setLiveTtEditReason] = React.useState("");
  const [liveTtDeleteTarget, setLiveTtDeleteTarget] = React.useState<{
    id: string;
    dayOfWeek: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
    periodNo: number;
    subjectCode: string;
    subjectName: string;
    startTime: string;
    endTime: string;
  } | null>(null);
  const [liveTtDeleteReason, setLiveTtDeleteReason] = React.useState("");
  const [liveCalRuleKind, setLiveCalRuleKind] = React.useState<"HOLIDAY" | "SPECIAL_WORKING">("HOLIDAY");
  const [liveCalDate, setLiveCalDate] = React.useState(() => formatLocalIsoDate());
  const [liveCalHolidayDates, setLiveCalHolidayDates] = React.useState<string[]>([]);
  const [liveCalHolidayType, setLiveCalHolidayType] = React.useState<"PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY">("PLANNED_HOLIDAY");
  const [liveCalTemplateDay, setLiveCalTemplateDay] = React.useState<"Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat">("Mon");
  const [liveCalReason, setLiveCalReason] = React.useState("");
  const [liveConfirmNoHolidays, setLiveConfirmNoHolidays] = React.useState(false);
  const [mentorMonthCursor, setMentorMonthCursor] = React.useState(() =>
    formatLocalIsoDate().slice(0, 7)
  );
  const [mentorTtViewMode, setMentorTtViewMode] = React.useState<"weekly" | "monthly">("weekly");
  const [liveSlotDialogOpen, setLiveSlotDialogOpen] = React.useState(false);

  const [liveTtDay, setLiveTtDay] = React.useState<"Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat">("Mon");
  const [liveTtPeriodNo, setLiveTtPeriodNo] = React.useState(1);
  const [liveTtSubCode, setLiveTtSubCode] = React.useState("");
  const [liveTtSubName, setLiveTtSubName] = React.useState("");
  const [liveTtFaculty, setLiveTtFaculty] = React.useState("");
  const [liveTtRoom, setLiveTtRoom] = React.useState("");

  const [liveAltType, setLiveAltType] = React.useState<DailyAlterationType>("FACULTY_SUBSTITUTION");
  const [liveAltDate, setLiveAltDate] = React.useState(() => formatLocalIsoDate());
  const [liveAltPeriods, setLiveAltPeriods] = React.useState<string[]>(["H1"]);
  const [liveAltCollegeFullDay, setLiveAltCollegeFullDay] = React.useState(false);
  const [liveAltExchangePeriod, setLiveAltExchangePeriod] = React.useState("H5");
  const [liveAltSubCode, setLiveAltSubCode] = React.useState("");
  const [liveAltSubName, setLiveAltSubName] = React.useState("");
  const [liveAltFaculty, setLiveAltFaculty] = React.useState("");
  const [liveAltStartTime, setLiveAltStartTime] = React.useState("");
  const [liveAltEndTime, setLiveAltEndTime] = React.useState("");
  const [liveAltEventTitle, setLiveAltEventTitle] = React.useState("");
  const [liveAltReason, setLiveAltReason] = React.useState("");

  const [liveCorrModal, setLiveCorrModal] = React.useState<{
    sessionId: string;
    batchNo: string;
    sessionDate: string;
    periodNo: number;
    subjectCode: string;
  } | null>(null);
  const [liveCorrStudentId, setLiveCorrStudentId] = React.useState("");
  const [liveCorrRequestedStatus, setLiveCorrRequestedStatus] = React.useState<"PRESENT" | "ABSENT" | "OD">("PRESENT");
  const [liveCorrReason, setLiveCorrReason] = React.useState("");

  // Create Attendance-Only Subject Modal state
  const [liveAttSubOpen, setLiveAttSubOpen] = React.useState(false);
  const [liveAttSubCode, setLiveAttSubCode] = React.useState("");
  const [liveAttSubFullName, setLiveAttSubFullName] = React.useState("");
  const [liveAttSubShortName, setLiveAttSubShortName] = React.useState("");
  const [liveAttSubType, setLiveAttSubType] = React.useState<"Theory" | "Lab" | "Integrated" | "Elective">("Theory");
  const [liveAttSubCredits, setLiveAttSubCredits] = React.useState(0);
  const [liveAttSubFaculty, setLiveAttSubFaculty] = React.useState("");

  // Date-Specific Extra Hour (H8-H10) / Sunday One-Off Timetable Modal state
  const [liveDatePeriodOpen, setLiveDatePeriodOpen] = React.useState(false);
  const [liveDatePeriodCode, setLiveDatePeriodCode] = React.useState("H8");
  const [liveDateSubCode, setLiveDateSubCode] = React.useState("");
  const [liveDateFaculty, setLiveDateFaculty] = React.useState("");
  const [liveDateStartTime, setLiveDateStartTime] = React.useState("16:15");
  const [liveDateEndTime, setLiveDateEndTime] = React.useState("17:05");
  const [liveDateReason, setLiveDateReason] = React.useState("");

  const [attState, setAttState] = React.useState(() =>
    isLiveSupabase ? createEmptyAttendanceState() : loadAttendanceState()
  );

  React.useEffect(() => {
    if (isLiveSupabase) return;
    setAttState(loadAttendanceState());
    return subscribeAttendanceStore(() => setAttState(loadAttendanceState()));
  }, [isLiveSupabase]);

  const mentorId =
    session?.role === "mentor" ? session.identifier : isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.mentorId;
  const mentorName =
    session?.role === "mentor" ? session.name : isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.name;

  // Strictly retrieve ONLY batches assigned to the authenticated Mentor
  const authorizedBatches = React.useMemo(
    () => getAuthorizedBatchesForUser(attState.batches, mentorId, "mentor"),
    [attState.batches, mentorId]
  );

  // Selection sequence (1. Academic Year -> 2. Semester -> 3. Assigned Batch -> 4. Date -> 5. Timetable -> 6. Period)
  const [selectedYear, setSelectedYear] = React.useState(attState.academicYears[0]);
  const [selectedSem, setSelectedSem] = React.useState<number>(attState.semesters[0]);
  const [selectedBatchCode, setSelectedBatchCode] = React.useState<string>(
    authorizedBatches[0]?.batchCode ?? ""
  );
  const [selectedDate, setSelectedDate] = React.useState<string>(() =>
    isLiveSupabase ? formatLocalIsoDate() : attState.referenceDateIso
  );

  React.useEffect(() => {
    if (
      authorizedBatches.length > 0 &&
      !authorizedBatches.some((b) => b.batchCode === selectedBatchCode)
    ) {
      setSelectedBatchCode(authorizedBatches[0].batchCode);
    }
  }, [authorizedBatches, selectedBatchCode]);

  React.useEffect(() => {
    if (!isLiveSupabase || !liveBundle) return;
    if (!hasAutoSelectedMentorDate.current && liveBundle.sessions.length > 0) {
      hasAutoSelectedMentorDate.current = true;
      setMentorLogFilter(getDefaultSingleDateFilter(liveBundle.sessions[0].sessionDate));
    }
  }, [isLiveSupabase, liveBundle]);

  React.useEffect(() => {
    if (!isLiveSupabase || (liveTab !== "sessions" && liveTab !== "history") || !liveBundle) {
      return;
    }
    const effBatch =
      liveBundle.batches.find((b) => b.batchNo === selectedBatchCode)?.batchNo ??
      liveBundle.batches[0]?.batchNo ??
      session?.batch ??
      "";
    const effSem = liveBundle.semesters.find(
      (s) => s.batchNo.trim().toUpperCase() === effBatch.trim().toUpperCase() && s.status === "OPEN"
    )?.semesterNo;
    let cancelled = false;
    setLiveSessionsQueryLoading(true);
    fetchLiveRoleDateLogsByFilter({
      batchNo: effBatch || undefined,
      semesterNo: effSem,
      filter: mentorLogFilter,
    })
      .then((res) => {
        if (!cancelled) setLiveQueriedSessions(res.sessions);
      })
      .catch(() => {
        if (!cancelled) setLiveQueriedSessions(null);
      })
      .finally(() => {
        if (!cancelled) setLiveSessionsQueryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLiveSupabase, liveTab, liveBundle, selectedBatchCode, session?.batch, mentorLogFilter]);

  const [selectedPeriodCode, setSelectedPeriodCode] = React.useState<string>("");
  const [marksDraft, setMarksDraft] = React.useState<Record<string, AttendanceMarkStatus>>({});
  const [studentQuery, setStudentQuery] = React.useState("");
  const [confirmSubmitOpen, setConfirmSubmitOpen] = React.useState(false);

  // Daily Timetable Alteration form state
  const [altBatches, setAltBatches] = React.useState<string[]>([]);
  const [altType, setAltType] = React.useState<DailyAlterationType>("FACULTY_SUBSTITUTION");
  const [altDate, setAltDate] = React.useState(attState.referenceDateIso);
  const [altPeriods, setAltPeriods] = React.useState<string[]>(["H3"]);
  const [altCollegeFullDay, setAltCollegeFullDay] = React.useState(false);
  const [altExchangePeriod, setAltExchangePeriod] = React.useState("H5");
  const [altSubCode, setAltSubCode] = React.useState("");
  const [altSubName, setAltSubName] = React.useState("");
  const [altFaculty, setAltFaculty] = React.useState("");
  const [altStartTime, setAltStartTime] = React.useState("");
  const [altEndTime, setAltEndTime] = React.useState("");
  const [altEventTitle, setAltEventTitle] = React.useState("");
  const [altReason, setAltReason] = React.useState("");

  React.useEffect(() => {
    if (selectedBatchCode && altBatches.length === 0) {
      setAltBatches([selectedBatchCode]);
    }
  }, [selectedBatchCode, altBatches.length]);

  // OD Decision, Filter, Modification Review & Cancellation Dialog state
  const [odViewSubTab, setOdViewSubTab] = React.useState<
    "ALL" | "PENDING" | "MOD_REQUESTS" | "APPROVED" | "REJECTED" | "CANCELLED"
  >("ALL");
  const [odFilterStudent, setOdFilterStudent] = React.useState("");
  const [odFilterBatch, setOdFilterBatch] = React.useState("All");
  const [odFilterDept, setOdFilterDept] = React.useState("All");
  const [odFilterDateFrom, setOdFilterDateFrom] = React.useState("");
  const [odFilterDateTo, setOdFilterDateTo] = React.useState("");
  const [odFilterLevel, setOdFilterLevel] = React.useState<"All" | OdActivityLevel>("All");
  const [odFilterCategory, setOdFilterCategory] = React.useState<"All" | OdActivityCategory>(
    "All"
  );
  const [odFilterStatus, setOdFilterStatus] = React.useState<
    "All" | AttendanceOdApplication["status"]
  >("All");

  const [odDetailTarget, setOdDetailTarget] =
    React.useState<AttendanceOdApplication | null>(null);
  const [odDecisionTarget, setOdDecisionTarget] = React.useState<{
    od: AttendanceOdApplication;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [odRemarks, setOdRemarks] = React.useState("");
  const [odModDecisionTarget, setOdModDecisionTarget] = React.useState<{
    od: AttendanceOdApplication;
    modId: string;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [odModRemarks, setOdModRemarks] = React.useState("");
  const [odCancelTarget, setOdCancelTarget] =
    React.useState<AttendanceOdApplication | null>(null);
  const [odCancelReason, setOdCancelReason] = React.useState("");

  const [corrTarget, setCorrTarget] = React.useState<AttendanceSessionRecord | null>(null);
  const [corrRoll, setCorrRoll] = React.useState("");
  const [corrStatus, setCorrStatus] = React.useState<AttendanceMarkStatus>("PRESENT");
  const [corrReason, setCorrReason] = React.useState("");

  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4500);
  };

  const resolvedSchedule = React.useMemo(() => {
    if (!selectedBatchCode) return null;
    return resolveDailyTimetable({
      date: selectedDate,
      batchCode: selectedBatchCode,
      academicYear: selectedYear,
      semesterNumber: selectedSem,
      timeSlots: attState.timeSlots,
      weeklyTemplate: attState.weeklyTemplate,
      alterations: attState.alterations,
      calendar: attState.calendar,
    });
  }, [attState, selectedBatchCode, selectedYear, selectedSem, selectedDate]);

  const batchStudents = React.useMemo(
    () => attState.students.filter((s) => s.batchCode === selectedBatchCode),
    [attState.students, selectedBatchCode]
  );

  const activePeriod: ResolvedDailyPeriod | undefined = resolvedSchedule?.periods.find(
    (p) => p.periodCode === selectedPeriodCode
  );

  const activeSessionId = selectedBatchCode && selectedPeriodCode
    ? buildAttendanceSessionId(
        selectedBatchCode,
        selectedSem,
        selectedDate,
        selectedPeriodCode
      )
    : "";

  const existingSession = attState.sessions.find((s) => s.id === activeSessionId);

  const openPeriodRoster = (p: ResolvedDailyPeriod) => {
    setSelectedPeriodCode(p.periodCode);
    const sid = buildAttendanceSessionId(
      selectedBatchCode,
      selectedSem,
      selectedDate,
      p.periodCode
    );
    const existing = attState.sessions.find((s) => s.id === sid);
    const initialDraft: Record<string, AttendanceMarkStatus> = {};
    for (const stu of batchStudents) {
      const approvedOdMatch = attState.odRequests.find(
        (od) =>
          od.studentRoll === stu.rollNo &&
          od.status === "APPROVED" &&
          selectedDate >= od.dateFrom &&
          selectedDate <= od.dateTo &&
          od.periodCodes.includes(p.periodCode)
      );
      if (existing?.records[stu.rollNo]) {
        initialDraft[stu.rollNo] = existing.records[stu.rollNo].status;
      } else if (approvedOdMatch && !p.isNonTeachingEvent) {
        initialDraft[stu.rollNo] = "OD";
      } else {
        // Never silently mark unselected students Present or Absent!
        initialDraft[stu.rollNo] = "UNMARKED";
      }
    }
    setMarksDraft(initialDraft);
  };

  const counts = React.useMemo(() => {
    const recMap: Record<string, { studentRoll: string; status: AttendanceMarkStatus; markedBy: string; markedAt: string }> = {};
    for (const stu of batchStudents) {
      recMap[stu.rollNo] = {
        studentRoll: stu.rollNo,
        status: marksDraft[stu.rollNo] ?? "UNMARKED",
        markedBy: mentorId,
        markedAt: "",
      };
    }
    return summarizeSessionCounts(batchStudents, recMap);
  }, [batchStudents, marksDraft, mentorId]);

  const markAllPresent = () => {
    const next: Record<string, AttendanceMarkStatus> = {};
    for (const stu of batchStudents) {
      next[stu.rollNo] = activePeriod?.isNonTeachingEvent ? "EVENT_PARTICIPATED" : "PRESENT";
    }
    setMarksDraft(next);
  };

  const handleSaveMarks = (mode: "DRAFT" | "SUBMIT") => {
    if (!canMutate) {
      showToast("Mentor attendance marking is disabled in Read-only Preview until live Attendance RPC wiring is active.", "err");
      return;
    }
    try {
      const saved = attendanceStore.markSessionAttendance({
        actorId: mentorId,
        actorRole: "mentor",
        batchCode: selectedBatchCode,
        academicYear: selectedYear,
        semesterNumber: selectedSem,
        date: selectedDate,
        periodCode: selectedPeriodCode,
        marksByRoll: marksDraft,
        mode,
      });
      setConfirmSubmitOpen(false);
      showToast(
        mode === "SUBMIT"
          ? `Submitted attendance for ${saved.batchCode} ${saved.periodCode} (${saved.subjectCode}).`
          : `Saved draft progress for ${saved.batchCode} ${saved.periodCode}.`
      );
    } catch (err) {
      setConfirmSubmitOpen(false);
      showToast(err instanceof Error ? err.message : "Could not save attendance.", "err");
    }
  };

  const handlePublishAlteration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Timetable alterations are disabled in Read-only Preview.", "err");
      return;
    }
    const targetPeriods =
      altType === "FULL_DAY_CANCELLED" || (altType === "COLLEGE_EVENT" && altCollegeFullDay)
        ? ["ALL"]
        : altType === "PERIOD_EXCHANGE"
          ? [altPeriods[0] || "H1"]
          : altPeriods;

    if (targetPeriods.length === 0) {
      showToast("Select at least one hour/period slot for this alteration.", "err");
      return;
    }
    if (
      (altType === "SUBJECT_REPLACEMENT" || altType === "EXTRA_CLASS") &&
      !altSubCode.trim()
    ) {
      showToast("Select or enter a subject before publishing this alteration.", "err");
      return;
    }
    try {
      for (const periodCode of targetPeriods) {
        attendanceStore.publishDailyAlteration({
          actorId: mentorId,
          actorIdName: mentorName,
          actorRole: "mentor",
          batchCodes: altBatches,
          academicYear: selectedYear,
          semesterNumber: selectedSem,
          effectiveDate: altDate,
          type: altType,
          periodCode,
          exchangeWithPeriodCode: altType === "PERIOD_EXCHANGE" ? altExchangePeriod : undefined,
          revisedSubjectCode: altSubCode,
          revisedSubjectName: altSubName,
          revisedFacultyName: altFaculty,
          revisedStartTime: altStartTime,
          revisedEndTime: altEndTime,
          eventTitle: altEventTitle,
          reason: altReason,
        });
      }
      setAltReason("");
      showToast(
        `Published ${altType.replace(/_/g, " ")} across ${targetPeriods.length} hour(s) (${targetPeriods.join(", ")}) for ${altBatches.join(", ")} on ${formatDateDDMMYYYY(altDate)}. Affected students notified.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Alteration failed.", "err");
    }
  };

  const handleConfirmOdDecision = () => {
    if (!odDecisionTarget) return;
    if (!canMutate) {
      showToast("OD decisions are disabled in Read-only Preview.", "err");
      return;
    }
    if (!odRemarks.trim()) {
      showToast("Mandatory decision remarks are required before confirming.", "err");
      return;
    }
    try {
      attendanceStore.decideOdApplication({
        odRequestId: odDecisionTarget.od.id,
        decision: odDecisionTarget.decision,
        actorId: mentorId,
        actorRole: "mentor",
        remarks: odRemarks,
      });
      showToast(
        odDecisionTarget.decision === "APPROVED"
          ? `Approved ${odDecisionTarget.od.id}: matching Absent records updated to Present (OD) with audit trail.`
          : `Rejected ${odDecisionTarget.od.id}. Student attendance unchanged.`
      );
      setOdDecisionTarget(null);
      setOdRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "OD decision failed.", "err");
    }
  };

  const handleConfirmOdModDecision = () => {
    if (!odModDecisionTarget) return;
    if (!canMutate) {
      showToast("OD modification decisions are disabled in Read-only Preview.", "err");
      return;
    }
    if (!odModRemarks.trim()) {
      showToast("Mandatory remarks are required to approve or reject a modification.", "err");
      return;
    }
    try {
      attendanceStore.decideOdModification({
        odRequestId: odModDecisionTarget.od.id,
        modId: odModDecisionTarget.modId,
        decision: odModDecisionTarget.decision,
        actorId: mentorId,
        actorRole: "mentor",
        remarks: odModRemarks,
      });
      showToast(
        `Modification ${odModDecisionTarget.decision.toLowerCase()} for ${odModDecisionTarget.od.id}.`
      );
      setOdModDecisionTarget(null);
      setOdModRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Modification decision failed.", "err");
    }
  };

  const handleConfirmOdCancel = () => {
    if (!odCancelTarget) return;
    if (!canMutate) {
      showToast("OD cancellation is disabled in Read-only Preview.", "err");
      return;
    }
    if (!odCancelReason.trim()) {
      showToast("Mandatory cancellation reason is required.", "err");
      return;
    }
    try {
      attendanceStore.cancelOrDeleteOdApplication({
        odRequestId: odCancelTarget.id,
        actorId: mentorId,
        actorRole: "mentor",
        reason: odCancelReason,
      });
      showToast(
        `Cancelled OD ${odCancelTarget.id}. Any linked OD attendance records have queued an audited correction.`
      );
      setOdCancelTarget(null);
      setOdCancelReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "OD cancellation failed.", "err");
    }
  };

  const handleSubmitCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrTarget) return;
    if (!canMutate) {
      showToast("Attendance correction requests are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      const created = attendanceStore.submitCorrectionRequest({
        sessionId: corrTarget.id,
        studentRoll: corrRoll,
        requestedStatus: corrStatus,
        reason: corrReason,
        actorId: mentorId,
        actorRole: "mentor",
      });
      setCorrTarget(null);
      setCorrReason("");
      showToast(`Correction request ${created.id} queued for Admin review.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Correction submission failed.", "err");
    }
  };

  const authorizedBatchCodes = new Set(authorizedBatches.map((b) => b.batchCode));
  const authorizedSessions = attState.sessions.filter((s) =>
    authorizedBatchCodes.has(s.batchCode)
  );
  const authorizedOds = attState.odRequests.filter((o) =>
    authorizedBatchCodes.has(o.batchCode)
  );
  const pendingOdCount = authorizedOds.filter((o) => o.status === "PENDING").length;
  const awaitingCount = authorizedSessions.filter(
    (s) => s.status === "Awaiting Attendance" || s.status === "In Progress"
  ).length;
  const submittedOrClosedCount = authorizedSessions.filter(
    (s) => s.status === "Submitted" || s.status === "Closed"
  ).length;

  const selectedBatchCatalog = React.useMemo(
    () => attState.subjectCatalog.filter((c) => c.batchCode === selectedBatchCode),
    [attState.subjectCatalog, selectedBatchCode]
  );

  const selectedBatchHalfDayReport = React.useMemo(
    () =>
      computeBatchHalfDayReport({
        batchCode: selectedBatchCode,
        students: attState.students,
        sessions: authorizedSessions,
        catalog: selectedBatchCatalog,
        timeSlots: attState.timeSlots,
        calendar: attState.calendar,
      }),
    [
      selectedBatchCode,
      attState.students,
      authorizedSessions,
      selectedBatchCatalog,
      attState.timeSlots,
      attState.calendar,
    ]
  );

  const [reportInspectRoll, setReportInspectRoll] = React.useState("");
  const inspectedStudentReport =
    selectedBatchHalfDayReport.studentSummaries.find(
      (s) => s.rollNo === reportInspectRoll
    ) ?? selectedBatchHalfDayReport.studentSummaries[0];

  const filteredBatchStudents = batchStudents.filter((s) => {
    const q = studentQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.rollNo.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)
    );
  });

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell portal="mentor" title="Mentor Attendance Management">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="mentor" title="Mentor Attendance Management">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const liveBatches = liveBundle?.batches ?? [];
    const liveSemesters = liveBundle?.semesters ?? [];
    const liveStudents = liveBundle?.students ?? [];
    const liveSessions = liveBundle?.sessions ?? [];
    const liveRecords = liveBundle?.records ?? [];
    const liveOds = liveBundle?.odRequests ?? [];
    const liveSubjects = liveBundle?.subjects ?? [];
    const liveWeeklyTimetable = liveBundle?.weeklyTimetable ?? [];
    const liveTimetableLocks = liveBundle?.timetableLocks ?? [];
    const liveTimetableChangeRequests = liveBundle?.timetableChangeRequests ?? [];
    const liveAlterations = liveBundle?.alterations ?? [];
    const liveCalendar = liveBundle?.calendar ?? {
      sundayHoliday: true,
      saturdayMode: "HOLIDAY" as const,
      holidays: [],
      specialWorkingDays: [],
    };
    const liveCorrections = liveBundle?.corrections ?? [];
    const activeBatch =
      liveBatches.find((b) => b.batchNo === selectedBatchCode) ?? liveBatches[0] ?? null;
    const activeBatchNo = activeBatch?.batchNo ?? session?.batch ?? "";
    const activeOpenSemester =
      liveSemesters.find(
        (s) =>
          s.batchNo.trim().toUpperCase() === activeBatchNo.trim().toUpperCase() &&
          s.status === "OPEN"
      ) ?? null;
    const activeTimetableLock = activeOpenSemester
      ? liveTimetableLocks.find(
          (l) =>
            l.batchNo.trim().toUpperCase() === activeBatchNo.trim().toUpperCase() &&
            l.semesterNo === activeOpenSemester.semesterNo
        ) ?? null
      : null;
    const isWeeklyTimetableLocked = Boolean(activeTimetableLock?.isLocked);
    const scopedTimetableRequests = liveTimetableChangeRequests.filter(
      (r) =>
        (!activeBatchNo || r.batchNo.trim().toUpperCase() === activeBatchNo.trim().toUpperCase()) &&
        (!activeOpenSemester || r.semesterNo === activeOpenSemester.semesterNo)
    );
    const scopedWeeklySlots = liveWeeklyTimetable.filter(
      (w) => !activeBatchNo || w.batchCode === activeBatchNo
    );
    const hasWeeklySlots = scopedWeeklySlots.length > 0;
    const isAttendanceSetupComplete = Boolean(
      activeOpenSemester &&
        hasWeeklySlots &&
        isWeeklyTimetableLocked &&
        (activeTimetableLock?.holidaysConfigured ?? true)
    );
    const activeBatchHolidays = liveCalendar.holidays.filter(
      (h) =>
        !h.batchCodes ||
        h.batchCodes.length === 0 ||
        (activeBatchNo && h.batchCodes.some((b) => b.toUpperCase() === activeBatchNo.toUpperCase()))
    );
    const scopedStudents = activeBatchNo
      ? liveStudents.filter((s) => s.batchNo === activeBatchNo)
      : liveStudents;
    const batchSemesterSubjects = liveSubjects.filter((s) => {
      const sBatch = s.batchNo.trim().toUpperCase();
      const targetBatch = activeBatchNo.trim().toUpperCase();
      const batchMatches = !targetBatch || sBatch === targetBatch || sBatch === "ALL";
      const semMatches = !activeOpenSemester || s.semesterNo === activeOpenSemester.semesterNo;
      return batchMatches && semMatches;
    });
    const effectiveLiveDate = selectedDate || new Date().toISOString().slice(0, 10);
    const isSelectedDateSunday =
      new Date(`${effectiveLiveDate}T00:00:00Z`).getUTCDay() === 0;
    const periodNoToHalfDay = (pNo: number): "AM_H1" | "AM_OTHER" | "PM_H5" | "PM_OTHER" => {
      if (pNo === 1) return "AM_H1";
      if (pNo >= 2 && pNo <= 4) return "AM_OTHER";
      if (pNo === 5) return "PM_H5";
      return "PM_OTHER";
    };
    const liveResolvedSchedule = activeBatchNo && activeOpenSemester
      ? resolveDailyTimetable({
          date: effectiveLiveDate,
          batchCode: activeBatchNo,
          academicYear: activeOpenSemester.academicYearLabel || "",
          semesterNumber: activeOpenSemester.semesterNo,
          timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
          weeklyTemplate: liveWeeklyTimetable,
          alterations: liveAlterations,
          calendar: liveCalendar,
        })
      : null;
    const scopedBatchSessions = liveSessions.filter(
      (s) => !activeBatchNo || s.batchNo === activeBatchNo
    );
    const filteredLiveSessions =
      liveQueriedSessions !== null
        ? liveQueriedSessions
        : liveSessions.filter((s) => matchesAttendanceDateFilter(s.sessionDate, mentorLogFilter));
    const filteredScopedSessions =
      liveQueriedSessions !== null
        ? liveQueriedSessions.filter((s) => !activeBatchNo || s.batchNo === activeBatchNo)
        : scopedBatchSessions.filter((s) => matchesAttendanceDateFilter(s.sessionDate, mentorLogFilter));
    const liveSessionCountByDate = new Map<string, number>();
    for (const s of scopedBatchSessions) {
      liveSessionCountByDate.set(s.sessionDate, (liveSessionCountByDate.get(s.sessionDate) ?? 0) + 1);
    }
    const mentorCalendarBadgeByDate = new Map<
      string,
      { label: string; tone?: "positive" | "warning" | "destructive" | "neutral" }
    >();
    for (const [dt, count] of liveSessionCountByDate.entries()) {
      mentorCalendarBadgeByDate.set(dt, {
        label: `${count} marked`,
        tone: "positive",
      });
    }
    const scopedSessionIds = new Set(
      scopedBatchSessions.filter((s) => s.status === "CONDUCTED").map((s) => s.id)
    );
    const liveStudentSummaries = scopedStudents.map((stu) => {
      const stuRecords = liveRecords.filter(
        (r) => r.studentId === stu.id && scopedSessionIds.has(r.sessionId)
      );
      const conducted = stuRecords.length;
      const present = stuRecords.filter((r) => r.markStatus === "PRESENT").length;
      const absent = stuRecords.filter((r) => r.markStatus === "ABSENT").length;
      const od = stuRecords.filter((r) => r.markStatus === "OD").length;
      const pct = conducted > 0 ? Math.round(((present + od) / conducted) * 1000) / 10 : 0;
      return { ...stu, conducted, present, absent, od, pct };
    });
    const filteredLiveOds =
      liveOdStatusFilter === "ALL"
        ? liveOds
        : liveOds.filter((o) => o.status === liveOdStatusFilter);

    const handleLiveSaveTimetableSlot = async (e: React.FormEvent) => {
      e.preventDefault();
      setLiveActionNotice(null);
      if (!activeBatchNo || !activeOpenSemester) {
        setLiveActionNotice({
          text: "An active batch and OPEN semester are required to save weekly timetable slots.",
          tone: "err",
        });
        return;
      }
      const matchedSub = liveSubjects.find(
        (s) => s.code.trim().toUpperCase() === liveTtSubCode.trim().toUpperCase()
      );
      const subCode = liveTtSubCode.trim().toUpperCase();
      const subName = (liveTtSubName.trim() || matchedSub?.fullName || "").trim();
      if (!subCode || !subName) {
        setLiveActionNotice({ text: "Subject code and full name are required.", tone: "err" });
        return;
      }
      const slot =
        DEFAULT_ATTENDANCE_TIME_SLOTS.find((t) => t.periodNumber === liveTtPeriodNo) ??
        DEFAULT_ATTENDANCE_TIME_SLOTS[0];
      if (isWeeklyTimetableLocked && liveTtEditReason.trim().length < 5) {
        setLiveActionNotice({
          text: "Weekly timetable is locked for this semester. Enter a brief reason (min 5 characters) to submit this edit for Admin approval.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      try {
        if (isWeeklyTimetableLocked) {
          await mentorRequestWeeklyTimetableChangeRpc({
            batchNo: activeBatchNo,
            department: activeOpenSemester.department || activeBatch?.department || "CSE",
            academicYear: activeOpenSemester.academicYearLabel || "",
            semesterNo: activeOpenSemester.semesterNo,
            actionType: "UPSERT",
            dayOfWeek: liveTtDay,
            periodNo: liveTtPeriodNo,
            startTime: slot.startTime,
            endTime: slot.endTime,
            subjectCode: subCode,
            subjectName: subName,
            facultyName: liveTtFaculty.trim() || session?.name || "",
            room: liveTtRoom.trim(),
            reason: liveTtEditReason.trim(),
          });
          setLiveTtEditReason("");
          setLiveSlotDialogOpen(false);
          await reloadLive();
          setLiveActionNotice({
            text: `Timetable edit request (${liveTtDay} ${slot.periodCode} → ${subCode}) sent to Admin for approval.`,
            tone: "ok",
          });
        } else {
          await upsertLiveWeeklyTimetableSlotRpc({
            batchNo: activeBatchNo,
            department: activeOpenSemester.department || activeBatch?.department || "CSE",
            academicYear: activeOpenSemester.academicYearLabel || "",
            semesterNo: activeOpenSemester.semesterNo,
            dayOfWeek: liveTtDay,
            periodNo: liveTtPeriodNo,
            startTime: slot.startTime,
            endTime: slot.endTime,
            subjectCode: subCode,
            subjectName: subName,
            facultyName: liveTtFaculty.trim() || session?.name || "",
            room: liveTtRoom.trim(),
          });
          setLiveTtSubCode("");
          setLiveTtSubName("");
          setLiveTtRoom("");
          setLiveSlotDialogOpen(false);
          await reloadLive();
          setLiveActionNotice({
            text: `Saved ${activeBatchNo} ${liveTtDay} ${slot.periodCode} (${subCode}) in Supabase.`,
            tone: "ok",
          });
        }
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to save timetable slot.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveDeleteTimetableSlot = async (slotId: string) => {
      if (isWeeklyTimetableLocked) {
        const target = liveWeeklyTimetable.find((w) => w.id === slotId);
        if (target) {
          const matchedSlot = DEFAULT_ATTENDANCE_TIME_SLOTS.find(
            (t) => t.periodCode === target.periodCode
          );
          const periodNo =
            matchedSlot?.periodNumber ?? (Number(target.periodCode.replace(/^H/i, "")) || 1);
          setLiveTtDeleteReason("");
          setLiveTtDeleteTarget({
            id: target.id,
            dayOfWeek: target.dayOfWeek as "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat",
            periodNo,
            subjectCode: target.subjectCode,
            subjectName: target.subjectName,
            startTime: matchedSlot?.startTime ?? "08:45",
            endTime: matchedSlot?.endTime ?? "09:35",
          });
        }
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await deleteLiveWeeklyTimetableSlotRpc(slotId);
        await reloadLive();
        setLiveActionNotice({ text: "Timetable slot removed.", tone: "ok" });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to delete timetable slot.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSubmitDeleteRequest = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!liveTtDeleteTarget || !activeBatchNo || !activeOpenSemester) return;
      if (liveTtDeleteReason.trim().length < 5) {
        setLiveActionNotice({
          text: "Provide a reason (min 5 characters) for removing a locked timetable slot.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await mentorRequestWeeklyTimetableChangeRpc({
          batchNo: activeBatchNo,
          department: activeOpenSemester.department || activeBatch?.department || "CSE",
          academicYear: activeOpenSemester.academicYearLabel || "",
          semesterNo: activeOpenSemester.semesterNo,
          actionType: "DELETE",
          targetSlotId: liveTtDeleteTarget.id,
          dayOfWeek: liveTtDeleteTarget.dayOfWeek,
          periodNo: liveTtDeleteTarget.periodNo,
          startTime: liveTtDeleteTarget.startTime,
          endTime: liveTtDeleteTarget.endTime,
          subjectCode: liveTtDeleteTarget.subjectCode,
          subjectName: liveTtDeleteTarget.subjectName,
          reason: liveTtDeleteReason.trim(),
        });
        setLiveTtDeleteTarget(null);
        setLiveTtDeleteReason("");
        await reloadLive();
        setLiveActionNotice({
          text: "Weekly timetable removal request sent to Admin for approval.",
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to submit removal request.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveFinalizeWeeklyTimetable = async () => {
      if (!activeBatchNo || !activeOpenSemester) return;
      if (scopedWeeklySlots.length === 0) {
        setLiveActionNotice({
          text: "Add at least one Mon–Sat weekly timetable slot before finalizing this semester.",
          tone: "err",
        });
        return;
      }
      if (activeBatchHolidays.length === 0 && !liveConfirmNoHolidays) {
        setLiveActionNotice({
          text: "Record planned holiday dates for this semester (or check 'Confirm 0 planned holidays') before finalizing.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await finalizeLiveWeeklyTimetableRpc({
          batchNo: activeBatchNo,
          semesterNo: activeOpenSemester.semesterNo,
          confirmNoHolidays: liveConfirmNoHolidays,
        });
        await reloadLive();
        setLiveActionNotice({
          text: `Weekly timetable & holiday setup finalized for ${activeBatchNo} Sem ${activeOpenSemester.semesterNo}. Attendance marking is now unlocked.`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to finalize weekly timetable.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSaveCalendarRule = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!activeBatchNo) {
        setLiveActionNotice({ text: "Select an assigned batch first.", tone: "err" });
        return;
      }
      if (liveCalReason.trim().length < 3) {
        setLiveActionNotice({
          text: "Enter a holiday name or day-order override reason.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        if (liveCalRuleKind === "HOLIDAY") {
          const targets =
            liveCalHolidayDates.length > 0 ? liveCalHolidayDates : liveCalDate ? [liveCalDate] : [];
          const savedCount = await saveHolidayDatesBatchRpc({
            dates: targets,
            nameReason: liveCalReason.trim(),
            holidayType: liveCalHolidayType,
            batchNo: activeBatchNo,
            asAdmin: false,
          });
          setLiveCalHolidayDates([]);
          setLiveCalReason("");
          await reloadLive();
          setLiveActionNotice({
            text: `Saved ${savedCount} holiday date(s) for ${activeBatchNo}. If any holiday becomes working later, use Convert to Working Day / Day-Order Override.`,
            tone: "ok",
          });
        } else {
          await mentorOrAdminSaveCalendarRuleRpc({
            ruleKind: "SPECIAL_WORKING",
            ruleDate: liveCalDate,
            nameReason: liveCalReason.trim(),
            holidayType: liveCalHolidayType,
            templateDay: liveCalTemplateDay,
            batchNo: activeBatchNo,
          });
          setLiveCalReason("");
          await reloadLive();
          setLiveActionNotice({
            text: `Day-Order Override saved: ${liveCalDate} now follows ${liveCalTemplateDay}'s weekly timetable (${activeBatchNo}).`,
            tone: "ok",
          });
        }
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to save calendar rule.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveDeleteCalendarRule = async (ruleId: string) => {
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await mentorOrAdminDeleteCalendarRuleRpc(ruleId);
        await reloadLive();
        setLiveActionNotice({ text: "Batch calendar rule removed.", tone: "ok" });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to delete calendar rule.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLivePublishAlteration = async (e: React.FormEvent) => {
      e.preventDefault();
      setLiveActionNotice(null);
      if (!activeBatchNo || !activeOpenSemester) {
        setLiveActionNotice({
          text: "An active batch and OPEN semester are required to publish daily alterations.",
          tone: "err",
        });
        return;
      }
      const targetPeriods =
        liveAltType === "FULL_DAY_CANCELLED" ||
        (liveAltType === "COLLEGE_EVENT" && liveAltCollegeFullDay)
          ? ["ALL"]
          : liveAltType === "PERIOD_EXCHANGE"
            ? [liveAltPeriods[0] || "H1"]
            : liveAltPeriods;

      if (targetPeriods.length === 0) {
        setLiveActionNotice({
          text: "Select at least one period hour before publishing this alteration.",
          tone: "err",
        });
        return;
      }
      if (
        (liveAltType === "SUBJECT_REPLACEMENT" || liveAltType === "EXTRA_CLASS") &&
        !liveAltSubCode.trim()
      ) {
        setLiveActionNotice({
          text: "Select a subject from the dropdown (or enter a custom subject) before publishing.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      try {
        for (const periodCode of targetPeriods) {
          await publishLiveAttendanceAlterationRpc({
            batchNo: activeBatchNo,
            academicYear: activeOpenSemester.academicYearLabel || "",
            semesterNo: activeOpenSemester.semesterNo,
            effectiveDate: liveAltDate,
            alterationType: liveAltType,
            periodCode,
            reason: liveAltReason,
            exchangeWithPeriodCode:
              liveAltType === "PERIOD_EXCHANGE" ? liveAltExchangePeriod : undefined,
            revisedSubjectCode:
              liveAltType === "COLLEGE_EVENT"
                ? "COLLEGE_FUNCTION"
                : liveAltSubCode.trim() || undefined,
            revisedSubjectName:
              liveAltType === "COLLEGE_EVENT"
                ? "College Function"
                : liveAltSubName.trim() || undefined,
            revisedFacultyName: liveAltFaculty.trim() || undefined,
            revisedStartTime:
              liveAltType === "TIMING_ALTERATION" || liveAltType === "EXTRA_CLASS"
                ? liveAltStartTime.trim() || undefined
                : undefined,
            revisedEndTime:
              liveAltType === "TIMING_ALTERATION" || liveAltType === "EXTRA_CLASS"
                ? liveAltEndTime.trim() || undefined
                : undefined,
            eventTitle: liveAltEventTitle.trim() || undefined,
          });
        }
        setLiveAltReason("");
        setLiveAltSubCode("");
        setLiveAltSubName("");
        setLiveAltFaculty("");
        setLiveAltStartTime("");
        setLiveAltEndTime("");
        setLiveAltEventTitle("");
        await reloadLive();
        setLiveActionNotice({
          text: `Published ${liveAltType.replace(/_/g, " ")} for ${targetPeriods.join(", ")} (${activeBatchNo} on ${formatDateDDMMYYYY(liveAltDate)}).`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to publish alteration.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveDeleteAlteration = async (altId: string) => {
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await deleteLiveAttendanceAlterationRpc(altId);
        await reloadLive();
        setLiveActionNotice({ text: "Daily alteration removed.", tone: "ok" });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to delete alteration.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSubmitCorrection = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!liveCorrModal) return;
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await submitLiveAttendanceCorrectionRpc({
          sessionId: liveCorrModal.sessionId,
          studentId: liveCorrStudentId,
          requestedStatus: liveCorrRequestedStatus,
          reason: liveCorrReason,
        });
        setLiveCorrModal(null);
        setLiveCorrReason("");
        await reloadLive();
        setLiveActionNotice({
          text: "Attendance correction request submitted to Admin with full audit trail.",
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to submit correction request.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveCreateAttendanceOnlySubject = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!activeBatchNo || !activeOpenSemester) {
        setLiveActionNotice({
          text: "An active batch and OPEN semester are required before creating an attendance-only subject.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        const created = await createLiveAttendanceOnlySubjectRpc({
          code: liveAttSubCode,
          fullName: liveAttSubFullName,
          shortName: liveAttSubShortName,
          subjectType: liveAttSubType,
          credits: liveAttSubCredits,
          semesterNo: activeOpenSemester.semesterNo,
          department: activeOpenSemester.department || activeBatch?.department || "CSE",
          batchNo: activeBatchNo,
          facultyName: liveAttSubFaculty || session?.name || "",
        });
        setLiveTtSubCode(created.code);
        setLiveTtSubName(created.fullName);
        setLiveSubjectCode(created.code);
        setLiveDateSubCode(created.code);
        setLiveAttSubOpen(false);
        setLiveAttSubCode("");
        setLiveAttSubFullName("");
        setLiveAttSubShortName("");
        setLiveAttSubCredits(0);
        await reloadLive();
        setLiveActionNotice({
          text: `Created Attendance-Only Subject ${created.code} (${created.fullName}). Reusable across any day in Semester ${activeOpenSemester.semesterNo} without affecting marks/SGI.`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to create attendance-only subject.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveAddDateSpecificPeriod = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!activeBatchNo || !activeOpenSemester) {
        setLiveActionNotice({
          text: "An active batch and OPEN semester are required to add a date-specific class.",
          tone: "err",
        });
        return;
      }
      const chosenCode = liveDateSubCode.trim().toUpperCase();
      const matched = batchSemesterSubjects.find(
        (s) => s.code.trim().toUpperCase() === chosenCode
      );
      if (!chosenCode) {
        setLiveActionNotice({ text: "Select or enter a subject for this hour.", tone: "err" });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await publishLiveAttendanceAlterationRpc({
          batchNo: activeBatchNo,
          academicYear: activeOpenSemester.academicYearLabel || "",
          semesterNo: activeOpenSemester.semesterNo,
          effectiveDate: effectiveLiveDate,
          alterationType: "EXTRA_CLASS",
          periodCode: liveDatePeriodCode,
          reason:
            liveDateReason.trim() ||
            (isSelectedDateSunday
              ? `One-off Sunday schedule for ${formatDateDDMMYYYY(effectiveLiveDate)}`
              : `Extra hour ${liveDatePeriodCode} on ${formatDateDDMMYYYY(effectiveLiveDate)}`),
          revisedSubjectCode: chosenCode,
          revisedSubjectName: matched?.fullName || chosenCode,
          revisedFacultyName: liveDateFaculty.trim() || matched?.facultyName || session?.name || "",
          revisedStartTime: liveDateStartTime,
          revisedEndTime: liveDateEndTime,
        });
        const pNum = Number.parseInt(liveDatePeriodCode.replace(/\D/g, ""), 10) || 8;
        setLivePeriodNo(pNum);
        setLiveSubjectCode(chosenCode);
        setLiveHalfDaySlot(periodNoToHalfDay(pNum));
        setLiveDatePeriodOpen(false);
        setLiveDateReason("");
        await reloadLive();
        setLiveActionNotice({
          text: `Added ${liveDatePeriodCode} (${chosenCode}) strictly for ${formatDateDDMMYYYY(effectiveLiveDate)}. Weekly timetable for next week stays unchanged.`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to add date-specific period.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const selectLivePeriodFromDateSchedule = (p: {
      periodNumber: number;
      subjectCode: string;
    }) => {
      setLivePeriodNo(p.periodNumber);
      setLiveSubjectCode(p.subjectCode);
      setLiveHalfDaySlot(periodNoToHalfDay(p.periodNumber));
      const existingSess = activeOpenSemester
        ? liveSessions.find(
            (s) =>
              s.batchNo === activeBatchNo &&
              s.semesterNo === activeOpenSemester.semesterNo &&
              s.sessionDate === effectiveLiveDate &&
              s.periodNo === p.periodNumber
          )
        : null;
      if (existingSess) {
        const nextMarks: Record<string, "PRESENT" | "ABSENT" | "OD"> = {};
        for (const r of liveRecords) {
          if (r.sessionId === existingSess.id) {
            nextMarks[r.studentId] = r.markStatus;
          }
        }
        setLiveMarksByStudentId(nextMarks);
      } else {
        setLiveMarksByStudentId({});
      }
    };
    const matchingLiveSession = activeOpenSemester
      ? liveSessions.find(
          (s) =>
            s.batchNo === activeBatchNo &&
            s.semesterNo === activeOpenSemester.semesterNo &&
            s.sessionDate === effectiveLiveDate &&
            s.periodNo === livePeriodNo
        ) ?? null
      : null;
    const matchingLiveLock = matchingLiveSession
      ? resolveEffectiveAttendanceSessionLock(matchingLiveSession)
      : null;

    const handleLiveSaveSession = async (e: React.FormEvent) => {
      e.preventDefault();
      setLiveActionNotice(null);
      if (!activeBatchNo) {
        setLiveActionNotice({ text: "Select an assigned batch before marking attendance.", tone: "err" });
        return;
      }
      if (!activeOpenSemester) {
        setLiveActionNotice({
          text: `Attendance blocked: No OPEN semester has been created by Admin for batch "${activeBatchNo}".`,
          tone: "err",
        });
        return;
      }
      if (!isAttendanceSetupComplete) {
        setLiveActionNotice({
          text: "Attendance blocked: Create & finalize both the Weekly Timetable and Holiday Dates for this semester first in Timetable & Alterations.",
          tone: "err",
        });
        return;
      }
      if (matchingLiveLock?.effectiveLocked) {
        setLiveActionNotice({
          text: "Attendance session is locked and cannot be modified by Mentors. Contact Admin to unlock.",
          tone: "err",
        });
        return;
      }
      if (!liveSubjectCode.trim()) {
        setLiveActionNotice({ text: "Enter or select a subject code.", tone: "err" });
        return;
      }
      if (scopedStudents.length === 0) {
        setLiveActionNotice({ text: "No students assigned in this batch.", tone: "err" });
        return;
      }
      setLiveBusy(true);
      try {
        const saved = await markLiveAttendanceSessionRpc({
          batchNo: activeBatchNo,
          department: activeOpenSemester.department || activeBatch?.department || session?.department || "CSE",
          academicYear: activeOpenSemester.academicYearLabel || activeBatch?.academicYear || "2026-2027",
          semesterNo: activeOpenSemester.semesterNo,
          sessionDate: effectiveLiveDate,
          periodNo: livePeriodNo,
          halfDaySlot: liveHalfDaySlot,
          subjectCode: liveSubjectCode.trim().toUpperCase(),
          entries: scopedStudents.map((stu) => ({
            student_id: stu.id,
            mark_status: liveMarksByStudentId[stu.id] ?? "PRESENT",
          })),
          lockSession: liveLockSession,
        });
        await reloadLive();
        const subCode = liveSubjectCode.trim().toUpperCase();
        setLiveActionNotice({
          text: saved.locked
            ? `Saved and locked attendance for ${activeBatchNo} · ${subCode} (${formatDateDDMMYYYY(effectiveLiveDate)}). Only Admin can unlock it.`
            : `Saved attendance for ${activeBatchNo} · ${subCode} (${formatDateDDMMYYYY(effectiveLiveDate)}). Session will automatically lock in 14 hours${
                saved.autoLockAt ? ` (${formatDateTime12h(saved.autoLockAt)})` : ""
              }.`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Failed to mark attendance session.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveOdDecision = async (odId: string, decision: "APPROVED" | "REJECTED") => {
      const rem = (liveOdRemarks[odId] ?? "").trim();
      if (decision === "REJECTED" && rem.length < 3) {
        setLiveActionNotice({
          text: "Provide mentor remarks (min 3 characters) when rejecting an OD application.",
          tone: "err",
        });
        return;
      }
      setLiveBusy(true);
      setLiveActionNotice(null);
      try {
        await decideLiveOdRequest({
          odId,
          decision,
          remarks: rem || (decision === "APPROVED" ? "Approved by Mentor" : "Rejected by Mentor"),
          reviewerIdentifier: session?.identifier ?? "MENTOR",
        });
        await reloadLive();
        setLiveActionNotice({
          text: `OD request ${decision.toLowerCase()} and persisted to Supabase.`,
          tone: "ok",
        });
      } catch (err) {
        setLiveActionNotice({
          text: err instanceof Error ? err.message : "Unable to update OD decision.",
          tone: "err",
        });
      } finally {
        setLiveBusy(false);
      }
    };

    const openLiveOdProof = async (odId: string, proofUrl: string | null) => {
      if (!proofUrl) return;
      const signed = await resolveLiveAttachmentSignedUrl(proofUrl, "sgi-attachments");
      if (!signed) {
        setLiveActionNotice({ text: "Unable to resolve signed URL for OD proof.", tone: "err" });
        return;
      }
      setPreviewDoc({
        name: proofUrl.split("/").pop() || `OD_${odId}_Proof`,
        url: signed,
        subtitle: `OD Request ${odId.slice(0, 8)}`,
      });
    };

    return (
      <AppShell
        portal="mentor"
        title="Mentor Attendance & OD Console"
        subtitle={`${session?.name ?? ""} (${session?.identifier ?? ""}) · Live Supabase Attendance`}
        breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Attendance" }]}
      >
        <div className="space-y-6">
          {liveActionNotice && (
            <div
              role={liveActionNotice.tone === "err" ? "alert" : "status"}
              className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
                liveActionNotice.tone === "err"
                  ? "border-destructive/30 bg-destructive/10 text-destructive"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {liveActionNotice.text}
            </div>
          )}

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="Assigned Students" value={`${liveStudents.length}`} subtext="Scoped to your cohort" icon={Users} />
            <KpiCard label="Configured Batches" value={`${liveBatches.length}`} subtext={liveBatches.map((b) => b.batchNo).join(" · ") || "—"} icon={CalendarPlus} />
            <KpiCard label="Sessions Logged" value={`${liveSessions.length}`} subtext="Marked attendance periods" icon={ClipboardCheck} />
            <KpiCard
              label="Pending OD Requests"
              value={`${liveOds.filter((o) => o.status === "PENDING").length}`}
              subtext={`${liveOds.length} total student OD requests`}
              badgeTone={liveOds.some((o) => o.status === "PENDING") ? "warning" : "positive"}
              icon={CalendarCheck2}
            />
          </section>

          <Tabs value={liveTab} onValueChange={setLiveTab}>
            <TabsList className="flex-wrap">
              <TabsTrigger value="mark">Mark Period Attendance</TabsTrigger>
              <TabsTrigger value="sessions">Marked Sessions ({liveSessions.length})</TabsTrigger>
              <TabsTrigger value="alterations">Timetable &amp; Alterations</TabsTrigger>
              <TabsTrigger value="od">
                OD Requests ({liveOds.filter((o) => o.status === "PENDING").length} pending)
              </TabsTrigger>
              <TabsTrigger value="history">Batch History &amp; Corrections</TabsTrigger>
            </TabsList>

            <TabsContent value="mark" className="mt-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Mark Cohort Attendance Session</CardTitle>
                </CardHeader>
                <CardContent>
                  {!activeOpenSemester && activeBatchNo && (
                    <div
                      role="alert"
                      className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200"
                    >
                      <strong>Semester Prerequisite Required:</strong> Admin has not created and opened a semester for batch{" "}
                      <span className="font-mono font-semibold">{activeBatchNo}</span> yet. Attendance marking is blocked until a semester is created and marked <strong>OPEN</strong>.
                    </div>
                  )}
                  {activeOpenSemester && !isAttendanceSetupComplete && (
                    <div
                      role="alert"
                      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive"
                    >
                      <div>
                        <strong>Weekly Timetable &amp; Holiday Setup Required:</strong> Attendance cannot be marked for any date in{" "}
                        <span className="font-mono font-semibold">{activeBatchNo} · Sem {activeOpenSemester.semesterNo}</span>{" "}
                        until you create the Mon–Sat Weekly Timetable, add Planned Holidays (or confirm 0 holidays), and click{" "}
                        <strong>Finalize &amp; Lock Weekly Timetable</strong>.
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setLiveTab("alterations")}
                      >
                        Go to Timetable &amp; Holidays Setup
                      </Button>
                    </div>
                  )}
                  {matchingLiveSession && matchingLiveLock?.effectiveLocked && (
                    <div
                      role="alert"
                      className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-xs text-destructive"
                    >
                      <strong>Session Locked:</strong> Attendance for <span className="font-mono">{activeBatchNo} · {formatDateDDMMYYYY(effectiveLiveDate)} · P{livePeriodNo}</span>{" "}
                      ({matchingLiveLock.lockLabel}). Mentors cannot edit locked sessions — only an Admin can unlock it.
                    </div>
                  )}
                  {matchingLiveSession && matchingLiveLock && !matchingLiveLock.effectiveLocked && (
                    <div
                      role="status"
                      className="mb-4 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs text-foreground"
                    >
                      <strong>Existing Editable Session:</strong> Saving updates this session. {matchingLiveLock.lockLabel}
                      {matchingLiveSession.autoLockAt ? ` (${formatDateTime12h(matchingLiveSession.autoLockAt)})` : ""} unless you check{" "}
                      <em>Lock session immediately after saving</em>.
                    </div>
                  )}
                  <form onSubmit={handleLiveSaveSession} className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                      <div>
                        <Label className="text-xs">Batch *</Label>
                        <select
                          value={activeBatchNo}
                          onChange={(e) => setSelectedBatchCode(e.target.value)}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                        >
                          {liveBatches.length === 0 ? (
                            <option value={activeBatchNo}>{activeBatchNo || "No batch"}</option>
                          ) : (
                            liveBatches.map((b) => (
                              <option key={`${b.batchNo}-${b.semesterNo}`} value={b.batchNo}>
                                {b.batchNo} (Sem {b.semesterNo})
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Subject *</Label>
                        <select
                          value={liveSubjectCode}
                          onChange={(e) => setLiveSubjectCode(e.target.value)}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                        >
                          {batchSemesterSubjects.length === 0 ? (
                            <option value={liveSubjectCode || ""}>
                              {liveSubjectCode || "No subjects yet"}
                            </option>
                          ) : (
                            <>
                              {!batchSemesterSubjects.some(
                                (s) => s.code.toUpperCase() === liveSubjectCode.toUpperCase()
                              ) &&
                                liveSubjectCode && (
                                  <option value={liveSubjectCode}>
                                    {liveSubjectCode === "COLLEGE_FUNCTION"
                                      ? "COLLEGE_FUNCTION · College Function"
                                      : liveSubjectCode}
                                  </option>
                                )}
                              {batchSemesterSubjects.map((s) => (
                                <option key={`${s.code}-${s.semesterNo}`} value={s.code}>
                                  {s.code} · {s.fullName}{s.attendanceOnly ? " (Attendance-Only)" : ""}
                                </option>
                              ))}
                            </>
                          )}
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Date (Mon–Sat or Sunday Date) *</Label>
                        <Input
                          type="date"
                          value={effectiveLiveDate}
                          onChange={(e) => setSelectedDate(e.target.value)}
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Hour / Period (H1–H10)</Label>
                        <select
                          value={livePeriodNo}
                          onChange={(e) => {
                            const pNo = Number(e.target.value) || 1;
                            setLivePeriodNo(pNo);
                            setLiveHalfDaySlot(periodNoToHalfDay(pNo));
                          }}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                        >
                          {DEFAULT_ATTENDANCE_TIME_SLOTS.map((t) => (
                            <option key={t.periodNumber} value={t.periodNumber}>
                              {t.periodCode} ({formatTimeRange12Hour(t.startTime, t.endTime)})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Half-Day Slot</Label>
                        <select
                          value={liveHalfDaySlot}
                          onChange={(e) => setLiveHalfDaySlot(e.target.value as any)}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                        >
                          <option value="AM_H1">AM_H1 (Morning P1)</option>
                          <option value="AM_OTHER">AM_OTHER (Morning)</option>
                          <option value="PM_H5">PM_H5 (Afternoon P5)</option>
                          <option value="PM_OTHER">PM_OTHER (Afternoon / Extra Hr)</option>
                        </select>
                      </div>
                    </div>

                    {/* Step 3 & Step 4: Date Periods Picker + Extra Hour / Sunday One-Off Timetable Builder */}
                    <div className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-foreground">
                            Hours for {formatDateDDMMYYYY(effectiveLiveDate)}{" "}
                            {isSelectedDateSunday
                              ? "(Sunday — Date-Only Timetable)"
                              : "(Mon–Sat Weekly H1–H7 + Date Extra Hours)"}
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Click any hour below to mark its attendance separately. Extra hours &amp; Sunday schedules apply only to this date.
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!activeOpenSemester}
                            className="h-7 gap-1 text-[11px]"
                            onClick={() => {
                              const nextSlot = isSelectedDateSunday
                                ? WEEKLY_ATTENDANCE_TIME_SLOTS[0]
                                : EXTRA_ATTENDANCE_TIME_SLOTS[0];
                              setLiveDatePeriodCode(nextSlot.periodCode);
                              setLiveDateStartTime(nextSlot.startTime);
                              setLiveDateEndTime(nextSlot.endTime);
                              setLiveDateSubCode(
                                batchSemesterSubjects[0]?.code ?? liveSubjectCode ?? ""
                              );
                              setLiveDateFaculty(session?.name ?? "");
                              setLiveDateReason("");
                              setLiveDatePeriodOpen(true);
                            }}
                          >
                            <CalendarPlus className="h-3 w-3" />
                            {isSelectedDateSunday
                              ? "Create Sunday Timetable Hour"
                              : "Add Extra Hour (After H7)"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!activeOpenSemester}
                            className="h-7 text-[11px]"
                            onClick={() => {
                              setLiveAttSubFaculty(session?.name ?? "");
                              setLiveAttSubOpen(true);
                            }}
                          >
                            + Attendance-Only Subject
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!activeOpenSemester}
                            className="h-7 text-[11px] text-amber-700 dark:text-amber-300"
                            onClick={() => {
                              setLiveAltType("PERIOD_CANCELLED");
                              setLiveAltDate(effectiveLiveDate);
                              setLiveAltCollegeFullDay(false);
                              setLiveAltPeriods([`H${livePeriodNo}`]);
                              setLiveTab("alterations");
                            }}
                          >
                            Suspend Period / Date
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!activeOpenSemester}
                            className="h-7 text-[11px] text-primary"
                            onClick={() => {
                              setLiveAltType("COLLEGE_EVENT");
                              setLiveAltDate(effectiveLiveDate);
                              setLiveAltCollegeFullDay(true);
                              setLiveTab("alterations");
                            }}
                          >
                            Mark College Function
                          </Button>
                        </div>
                      </div>

                      {liveResolvedSchedule?.isHoliday ? (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                          {liveResolvedSchedule.holidayReason || "Configured holiday."}
                          {isSelectedDateSunday &&
                            " Use 'Create Sunday Timetable Hour' above if special classes are conducted on this Sunday only."}
                        </div>
                      ) : !liveResolvedSchedule || liveResolvedSchedule.periods.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-[11px] text-muted-foreground">
                          No weekly timetable hours configured for this day yet. Initialize Mon–Sat H1–H7 in the{" "}
                          <strong>Timetable &amp; Alterations</strong> tab or add a date-specific hour above.
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          {liveResolvedSchedule.periods.map((p) => {
                            const existingSess = activeOpenSemester
                              ? liveSessions.find(
                                  (s) =>
                                    s.batchNo === activeBatchNo &&
                                    s.semesterNo === activeOpenSemester.semesterNo &&
                                    s.sessionDate === effectiveLiveDate &&
                                    s.periodNo === p.periodNumber
                                )
                              : null;
                            const sessLock = existingSess
                              ? resolveEffectiveAttendanceSessionLock(existingSess)
                              : null;
                            const isSelected = livePeriodNo === p.periodNumber;
                            return (
                              <button
                                key={p.periodCode}
                                type="button"
                                disabled={p.isCancelled}
                                onClick={() => selectLivePeriodFromDateSchedule(p)}
                                className={`rounded-lg border p-2.5 text-left transition ${
                                  p.isCancelled
                                    ? "cursor-not-allowed border-destructive/30 bg-destructive/5 opacity-70"
                                    : isSelected
                                      ? "border-primary bg-primary/10 ring-1 ring-primary"
                                      : "border-border bg-card hover:border-primary/50"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-mono font-bold text-primary">
                                    {p.periodCode}
                                    {p.isExtraClass ? " (Extra)" : ""}
                                  </span>
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {formatTimeRange12Hour(p.startTime, p.endTime)}
                                  </span>
                                </div>
                                <div className="mt-1 truncate font-semibold text-foreground">
                                  {p.subjectCode} · {p.subjectName}
                                </div>
                                <div className="mt-1 flex items-center justify-between">
                                  {p.isCancelled ? (
                                    <Badge variant="destructive" className="text-[10px]">
                                      Suspended (Not Held)
                                    </Badge>
                                  ) : p.subjectCode === "COLLEGE_FUNCTION" ? (
                                    <Badge variant="secondary" className="text-[10px]">
                                      College Function
                                    </Badge>
                                  ) : existingSess ? (
                                    <Badge
                                      variant={sessLock?.effectiveLocked ? "success" : "secondary"}
                                      className="text-[10px]"
                                    >
                                      {sessLock?.effectiveLocked ? "LOCKED" : sessLock?.lockLabel || "Marked"}
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-[10px]">
                                      Unmarked
                                    </Badge>
                                  )}
                                  {isSelected && (
                                    <span className="text-[10px] font-semibold text-primary">
                                      Selected
                                    </span>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {liveResolvedSchedule &&
                        (liveResolvedSchedule.periods.some((p) => p.periodCode === "H1" && p.isCancelled) ||
                          liveResolvedSchedule.periods.some((p) => p.periodCode === "H5" && p.isCancelled)) && (
                          <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-[11px] text-foreground">
                            <strong>Suspended Anchor Fallback Active:</strong>{" "}
                            {liveResolvedSchedule.periods.some((p) => p.periodCode === "H1" && p.isCancelled) &&
                              "H1 is suspended (not held), so H2 will count for Morning half-day calculation. "}
                            {liveResolvedSchedule.periods.some((p) => p.periodCode === "H5" && p.isCancelled) &&
                              "H5 is suspended (not held), so H6 will count for Afternoon half-day calculation."}
                          </div>
                        )}
                    </div>

                    {scopedStudents.length === 0 ? (
                      <EmptyState
                        title="No students available in batch"
                        description="Assigned students for the chosen batch will appear here for marking."
                      />
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Roll No</TableHead>
                            <TableHead>Student</TableHead>
                            <TableHead className="text-right">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {scopedStudents.map((stu) => {
                            const status = liveMarksByStudentId[stu.id] ?? "PRESENT";
                            return (
                              <TableRow key={stu.id}>
                                <TableCell className="font-mono text-xs font-semibold">
                                  {stu.rollNo}
                                </TableCell>
                                <TableCell className="text-xs">{stu.name}</TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex gap-1">
                                    {(["PRESENT", "ABSENT", "OD"] as const).map((m) => (
                                      <button
                                        key={m}
                                        type="button"
                                        onClick={() =>
                                          setLiveMarksByStudentId((prev) => ({
                                            ...prev,
                                            [stu.id]: m,
                                          }))
                                        }
                                        className={`rounded border px-2 py-1 text-[11px] font-medium ${
                                          status === m
                                            ? m === "PRESENT"
                                              ? "border-emerald-600 bg-emerald-600 text-white"
                                              : m === "OD"
                                                ? "border-primary bg-primary text-primary-foreground"
                                                : "border-destructive bg-destructive text-destructive-foreground"
                                            : "border-border bg-background text-muted-foreground"
                                        }`}
                                      >
                                        {m}
                                      </button>
                                    ))}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1">
                        <label className="inline-flex items-center gap-2 text-xs font-medium">
                          <input
                            type="checkbox"
                            checked={liveLockSession}
                            disabled={Boolean(matchingLiveLock?.effectiveLocked)}
                            onChange={(e) => setLiveLockSession(e.target.checked)}
                          />
                          <span>Lock session immediately after saving</span>
                        </label>
                        <p className="text-[11px] text-muted-foreground">
                          If left unchecked, marked attendance locks automatically after 14 hours. Once locked, only an Admin can unlock it.
                        </p>
                      </div>
                      <Button
                        type="submit"
                        disabled={
                          liveBusy ||
                          scopedStudents.length === 0 ||
                          !activeOpenSemester ||
                          !isAttendanceSetupComplete ||
                          Boolean(matchingLiveLock?.effectiveLocked)
                        }
                        className="text-xs"
                      >
                        {liveBusy ? "Saving Session..." : "Save Attendance Session"}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="sessions" className="mt-4 space-y-4">
              {liveSessions.length === 0 ? (
                <EmptyState
                  title="No attendance sessions logged yet"
                  description="Marked cohort sessions stored in Supabase will appear here."
                />
              ) : (
                <>
                  <AttendanceDateFilterBar
                    value={mentorLogFilter}
                    onChange={setMentorLogFilter}
                    availableDates={liveSessions.map((s) => s.sessionDate)}
                    matchedCount={filteredLiveSessions.length}
                    totalCount={liveSessions.length}
                    itemLabel="sessions"
                  />
                  {liveSessionsQueryLoading && (
                    <p className="text-xs text-muted-foreground">
                      Querying selected date(s) from Supabase...
                    </p>
                  )}
                  {filteredLiveSessions.length === 0 ? (
                    <EmptyState
                      title="No marked sessions match your date filter"
                      description="Select a single date, multiple dates, or a date range above to inspect logged sessions."
                    />
                  ) : (
                    <Card>
                      <CardContent className="pt-4">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Date</TableHead>
                              <TableHead>Batch / Sem</TableHead>
                              <TableHead>Period / Slot</TableHead>
                              <TableHead>Subject</TableHead>
                              <TableHead>Status</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredLiveSessions.map((s) => {
                              const lockState = resolveEffectiveAttendanceSessionLock(s);
                              return (
                                <TableRow
                                  key={s.id}
                                  className="cursor-pointer hover:bg-muted/30"
                                  onClick={() => {
                                    setSelectedDate(s.sessionDate);
                                    setMentorMonthCursor(s.sessionDate.slice(0, 7));
                                  }}
                                >
                                  <TableCell className="font-mono text-xs">{formatDateDDMMYYYY(s.sessionDate)}</TableCell>
                                  <TableCell className="text-xs">{s.batchNo} · Sem {s.semesterNo}</TableCell>
                                  <TableCell className="font-mono text-xs">P{s.periodNo} ({s.halfDaySlot})</TableCell>
                                  <TableCell className="font-mono text-xs">{s.subjectCode}</TableCell>
                                  <TableCell>
                                    <div className="space-y-0.5">
                                      <Badge variant={lockState.effectiveLocked ? "success" : "outline"} className="text-[10px]">
                                        {s.status}{" "}
                                        {lockState.effectiveLocked
                                          ? lockState.autoLockedExpired && !s.locked
                                            ? "· LOCKED (Auto 14h)"
                                            : "· LOCKED"
                                          : "· UNLOCKED"}
                                      </Badge>
                                      <p className="text-[10px] text-muted-foreground">
                                        {lockState.effectiveLocked
                                          ? "Only Admin can unlock"
                                          : s.unlockedBy
                                            ? `${lockState.lockLabel} · Unlocked by ${s.unlockedBy}`
                                            : lockState.lockLabel}
                                      </p>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  )}
                </>
              )}
            </TabsContent>

            <TabsContent value="od" className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(["ALL", "PENDING", "APPROVED", "REJECTED"] as const).map((st) => (
                  <Button
                    key={st}
                    type="button"
                    size="sm"
                    variant={liveOdStatusFilter === st ? "default" : "outline"}
                    className="h-7 text-[11px]"
                    onClick={() => setLiveOdStatusFilter(st)}
                  >
                    {st}
                  </Button>
                ))}
              </div>
              {filteredLiveOds.length === 0 ? (
                <EmptyState
                  title="No OD requests matching filter"
                  description="Student On-Duty submissions will appear here for verification."
                />
              ) : (
                filteredLiveOds.map((od) => (
                  <Card key={od.id}>
                    <CardContent className="space-y-3 p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-primary">{od.rollNo}</span>
                          <span className="font-semibold text-foreground">{od.studentName}</span>
                          <Badge
                            variant={
                              od.status === "APPROVED"
                                ? "success"
                                : od.status === "REJECTED"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {od.status}
                          </Badge>
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatDateDDMMYYYY(od.fromDate)} → {formatDateDDMMYYYY(od.toDate)} · {od.sessionScope}
                        </span>
                      </div>
                      <p className="text-foreground">
                        <strong>{od.category}:</strong> {od.reason}
                      </p>
                      {od.proofUrl && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-[11px]"
                          onClick={() => void openLiveOdProof(od.id, od.proofUrl)}
                        >
                          Preview / Download Proof
                        </Button>
                      )}
                      {od.status === "PENDING" ? (
                        <div className="flex flex-col gap-2 border-t border-border pt-2.5 sm:flex-row sm:items-center">
                          <Input
                            value={liveOdRemarks[od.id] ?? ""}
                            onChange={(e) =>
                              setLiveOdRemarks((prev) => ({ ...prev, [od.id]: e.target.value }))
                            }
                            placeholder="Mentor remarks (required if rejecting)..."
                            className="h-8 flex-1 text-xs"
                          />
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={liveBusy}
                              onClick={() => void handleLiveOdDecision(od.id, "APPROVED")}
                              className="h-8 gap-1 text-xs"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={liveBusy}
                              onClick={() => void handleLiveOdDecision(od.id, "REJECTED")}
                              className="h-8 gap-1 text-xs"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      ) : (
                        od.mentorRemarks && (
                          <p className="text-[11px] text-muted-foreground">
                            Remarks: <strong className="text-foreground">{od.mentorRemarks}</strong>
                          </p>
                        )
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            <TabsContent value="alterations" className="mt-4 space-y-6">
              <Card className="border-primary/25 bg-primary/5">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">
                        Weekly Timetable One-Time Setup &amp; Lock ({activeBatchNo || "No Batch"}{" "}
                        {activeOpenSemester ? `· Sem ${activeOpenSemester.semesterNo}` : ""})
                      </span>
                      {isWeeklyTimetableLocked ? (
                        <Badge variant="warning" className="text-[10px]">
                          Locked for Semester · Admin Approval Needed to Edit
                        </Badge>
                      ) : (
                        <Badge variant="success" className="text-[10px]">
                          Initial Setup Open (One-Time Configuration)
                        </Badge>
                      )}
                    </div>
                    <p className="text-muted-foreground">
                      {isWeeklyTimetableLocked
                        ? `Finalized on ${
                            activeTimetableLock?.lockedAt
                              ? new Date(activeTimetableLock.lockedAt).toLocaleDateString()
                              : "setup"
                          } by ${activeTimetableLock?.lockedByIdentifier || "Mentor"}. Any Mon–Sat slot update or removal submits a request for Admin approval.`
                        : "Build the Mon–Sat H1–H7 timetable once for this semester and record planned holidays below. Finalize & Lock once ready."}
                    </p>
                  </div>
                  {!isWeeklyTimetableLocked && activeOpenSemester && (
                    <div className="flex flex-wrap items-center gap-3">
                      {activeBatchHolidays.length === 0 && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                          <input
                            type="checkbox"
                            checked={liveConfirmNoHolidays}
                            onChange={(e) => setLiveConfirmNoHolidays(e.target.checked)}
                          />
                          Confirm 0 planned holidays for this semester
                        </label>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          liveBusy ||
                          scopedWeeklySlots.length === 0 ||
                          (activeBatchHolidays.length === 0 && !liveConfirmNoHolidays)
                        }
                        onClick={() => void handleLiveFinalizeWeeklyTimetable()}
                        className="h-8 text-xs"
                      >
                        Finalize &amp; Lock Weekly Timetable
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3 pb-3">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <CalendarPlus className="h-4 w-4 text-primary" />
                      Calendar Timetable Builder &amp; Schedule ({activeBatchNo || "No Batch"})
                    </CardTitle>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Click any Mon–Sat period cell to assign or edit H1–H7 hours directly like a calendar, or switch to Monthly Calendar to click dates and schedule Extra Hours / Sunday classes.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-lg border border-border bg-card p-1">
                    <button
                      type="button"
                      onClick={() => setMentorTtViewMode("weekly")}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                        mentorTtViewMode === "weekly"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      Weekly Calendar Builder
                    </button>
                    <button
                      type="button"
                      onClick={() => setMentorTtViewMode("monthly")}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                        mentorTtViewMode === "monthly"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      Monthly Calendar
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {mentorTtViewMode === "weekly" ? (
                    <TimetableWeeklyGridCalendar
                      entries={liveWeeklyTimetable.filter(
                        (w) => !activeBatchNo || w.batchCode === activeBatchNo
                      )}
                      timeSlots={WEEKLY_ATTENDANCE_TIME_SLOTS}
                      saturdayHoliday={liveCalendar.saturdayMode === "HOLIDAY"}
                      editable={Boolean(activeOpenSemester && activeBatchNo)}
                      onSelectCell={(day, periodNumber, existing) => {
                        setLiveTtDay(day);
                        setLiveTtPeriodNo(periodNumber);
                        if (existing) {
                          setLiveTtSubCode(existing.subjectCode);
                          setLiveTtSubName(existing.subjectName);
                          setLiveTtFaculty(existing.facultyName || session?.name || "");
                          setLiveTtRoom(existing.room || "");
                        } else {
                          setLiveTtSubCode("");
                          setLiveTtSubName("");
                          setLiveTtFaculty(session?.name || "");
                          setLiveTtRoom("");
                        }
                        setLiveSlotDialogOpen(true);
                      }}
                      onDeleteEntry={(entryId) => void handleLiveDeleteTimetableSlot(entryId)}
                    />
                  ) : (
                    <div className="space-y-4">
                      <TimetableMonthlyCalendar
                        monthCursor={mentorMonthCursor}
                        onMonthChange={setMentorMonthCursor}
                        selectedDate={effectiveLiveDate}
                        onSelectDate={(dt) => {
                          setSelectedDate(dt);
                          setLiveAltDate(dt);
                        }}
                        batchCode={activeBatchNo}
                        academicYear={activeOpenSemester?.academicYearLabel || ""}
                        semesterNumber={activeOpenSemester?.semesterNo ?? 1}
                        timeSlots={DEFAULT_ATTENDANCE_TIME_SLOTS}
                        weeklyTemplate={liveWeeklyTimetable}
                        alterations={liveAlterations}
                        calendar={liveCalendar}
                        badgeByDate={mentorCalendarBadgeByDate}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2.5 text-xs">
                        <div>
                          Selected Calendar Date:{" "}
                          <strong className="font-mono text-primary">{formatDateDDMMYYYY(effectiveLiveDate)}</strong>
                          {isSelectedDateSunday ? " (Sunday)" : ""}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setLiveTab("mark")}
                            className="h-7 text-xs"
                          >
                            Mark Attendance for Date
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={!activeOpenSemester}
                            onClick={() => {
                              const nextSlot = isSelectedDateSunday
                                ? WEEKLY_ATTENDANCE_TIME_SLOTS[0]
                                : EXTRA_ATTENDANCE_TIME_SLOTS[0];
                              setLiveDatePeriodCode(nextSlot.periodCode);
                              setLiveDateStartTime(nextSlot.startTime);
                              setLiveDateEndTime(nextSlot.endTime);
                              setLiveDateSubCode("");
                              setLiveDateFaculty(session?.name ?? "");
                              setLiveDateReason("");
                              setLiveDatePeriodOpen(true);
                            }}
                            className="h-7 text-xs"
                          >
                            {isSelectedDateSunday
                              ? "+ Add Sunday Class Hour"
                              : "+ Add Extra Hour (After H7)"}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {liveResolvedSchedule && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between gap-2 text-base">
                      <span>
                        Effective Resolved Schedule — {activeBatchNo} on {formatDateDDMMYYYY(effectiveLiveDate)}
                      </span>
                      {liveResolvedSchedule.isHoliday ? (
                        <Badge variant="warning" className="text-[10px]">
                          Holiday · {liveResolvedSchedule.holidayReason}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px]">
                          {liveResolvedSchedule.periods.length} Periods
                        </Badge>
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {liveResolvedSchedule.periods.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {liveResolvedSchedule.isHoliday
                          ? liveResolvedSchedule.holidayReason || "Configured holiday — no classes scheduled."
                          : "No regular classes configured for this day yet. Add weekly slots below."}
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                        {liveResolvedSchedule.periods.map((p) => (
                          <div key={p.periodCode} className="rounded-lg border border-border bg-muted/20 p-2.5">
                            <div className="flex items-center justify-between font-mono">
                              <strong className="text-primary">{p.periodCode}</strong>
                              <span className="text-[10px] text-muted-foreground">
                                {formatTimeRange12Hour(p.startTime, p.endTime)}
                              </span>
                            </div>
                            <div className="mt-1 font-semibold">
                              {p.subjectCode} · {p.subjectName}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {p.substitutedFacultyName || p.assignedFacultyName || "Faculty"}
                              {p.room ? ` · ${p.room}` : ""}
                            </div>
                            {!p.isCancelled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="mt-1.5 h-6 px-2 text-[10px]"
                                onClick={() => {
                                  setLiveSubjectCode(p.subjectCode);
                                  setLivePeriodNo(p.periodNumber);
                                  setLiveHalfDaySlot(
                                    p.periodNumber === 1
                                      ? "AM_H1"
                                      : p.periodNumber < 5
                                        ? "AM_OTHER"
                                        : p.periodNumber === 5
                                          ? "PM_H5"
                                          : "PM_OTHER"
                                  );
                                  setLiveActionNotice({
                                    text: `Loaded ${p.periodCode} (${p.subjectCode}) into Mark Period Attendance.`,
                                    tone: "ok",
                                  });
                                }}
                              >
                                Use in Mark Tab
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              <div className="space-y-6">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">Publish Daily Timetable Alteration</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4 text-xs">
                    <form onSubmit={handleLivePublishAlteration} className="space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Alteration Type *</Label>
                          <select
                            value={liveAltType}
                            onChange={(e) => setLiveAltType(e.target.value as DailyAlterationType)}
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="FACULTY_SUBSTITUTION">Faculty Substitution</option>
                            <option value="SUBJECT_REPLACEMENT">Subject Replacement</option>
                            <option value="PERIOD_CANCELLED">Period Suspended (Class Not Held — Excluded)</option>
                            <option value="PERIOD_EXCHANGE">Period Exchange</option>
                            <option value="TIMING_ALTERATION">Timing Alteration</option>
                            <option value="EXTRA_CLASS">Extra Teaching Class</option>
                            <option value="COLLEGE_EVENT">College Function (Included · Subject → College Function)</option>
                            <option value="FULL_DAY_CANCELLED">Full Date Suspended (Classes Not Held — Excluded)</option>
                          </select>
                        </div>
                        <div>
                          <Label className="text-xs">Effective Date *</Label>
                          <Input
                            type="date"
                            value={liveAltDate}
                            onChange={(e) => {
                              setLiveAltDate(e.target.value);
                              if (e.target.value) setSelectedDate(e.target.value);
                            }}
                            className="mt-1 h-9 text-xs"
                            required
                          />
                        </div>
                      </div>

                      {liveAltType === "COLLEGE_EVENT" && (
                        <div className="space-y-1.5 rounded-lg border border-primary/25 bg-primary/5 p-2.5">
                          <Label className="text-xs">College Function Scope *</Label>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setLiveAltCollegeFullDay(false);
                                if (liveAltPeriods.length === 0) {
                                  setLiveAltPeriods([`H${livePeriodNo || 1}`]);
                                }
                              }}
                              className={`rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition ${
                                !liveAltCollegeFullDay
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-card text-foreground hover:border-primary/50"
                              }`}
                            >
                              Specific Period(s) (H1–H10)
                            </button>
                            <button
                              type="button"
                              onClick={() => setLiveAltCollegeFullDay(true)}
                              className={`rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition ${
                                liveAltCollegeFullDay
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-card text-foreground hover:border-primary/50"
                              }`}
                            >
                              Full Day (All Periods)
                            </button>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {liveAltCollegeFullDay
                              ? "All periods on this date change subject to College Function and count in day-wise attendance."
                              : "Only the selected period hour(s) change subject to College Function and count in day-wise attendance."}
                          </p>
                        </div>
                      )}

                      {liveAltType !== "FULL_DAY_CANCELLED" &&
                        !(liveAltType === "COLLEGE_EVENT" && liveAltCollegeFullDay) && (
                        <div className="space-y-3">
                          <AlterationMultiPeriodSelector
                            slots={DEFAULT_ATTENDANCE_TIME_SLOTS}
                            selectedPeriods={liveAltPeriods}
                            onChange={setLiveAltPeriods}
                            singleSelect={liveAltType === "PERIOD_EXCHANGE"}
                          />
                          {liveAltType === "PERIOD_EXCHANGE" && (
                            <div>
                              <Label className="text-xs">Exchange With</Label>
                              <select
                                value={liveAltExchangePeriod}
                                onChange={(e) => setLiveAltExchangePeriod(e.target.value)}
                                className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                              >
                                {DEFAULT_ATTENDANCE_TIME_SLOTS.map((t) => (
                                  <option key={t.periodCode} value={t.periodCode}>
                                    {t.periodCode} ({formatTimeRange12Hour(t.startTime, t.endTime)})
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      )}

                      {(liveAltType === "SUBJECT_REPLACEMENT" || liveAltType === "EXTRA_CLASS") && (
                        <AlterationSubjectDropdown
                          subjects={batchSemesterSubjects.map((s) => ({
                            code: s.code,
                            name: s.fullName,
                            facultyName: s.facultyName,
                            attendanceOnly: s.attendanceOnly,
                          }))}
                          subCode={liveAltSubCode}
                          subName={liveAltSubName}
                          onSelectSubject={(picked) => {
                            setLiveAltSubCode(picked.code);
                            setLiveAltSubName(picked.name);
                            if (picked.facultyName) setLiveAltFaculty(picked.facultyName);
                          }}
                          onSubCodeChange={setLiveAltSubCode}
                          onSubNameChange={setLiveAltSubName}
                          onCreateAttendanceOnlySubject={() => {
                            setLiveAttSubFaculty(session?.name ?? "");
                            setLiveAttSubOpen(true);
                          }}
                        />
                      )}

                      {(liveAltType === "TIMING_ALTERATION" || liveAltType === "EXTRA_CLASS") && (
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label className="text-xs">Revised Start Time</Label>
                            <Input
                              value={liveAltStartTime}
                              onChange={(e) => setLiveAltStartTime(e.target.value)}
                              placeholder="e.g. 15:45"
                              className="mt-1 h-9 font-mono text-xs"
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Revised End Time</Label>
                            <Input
                              value={liveAltEndTime}
                              onChange={(e) => setLiveAltEndTime(e.target.value)}
                              placeholder="e.g. 16:35"
                              className="mt-1 h-9 font-mono text-xs"
                            />
                          </div>
                        </div>
                      )}

                      {(liveAltType === "FACULTY_SUBSTITUTION" ||
                        liveAltType === "SUBJECT_REPLACEMENT" ||
                        liveAltType === "EXTRA_CLASS") && (
                        <div>
                          <Label className="text-xs">Assigned / Substitute Faculty Name</Label>
                          <Input
                            value={liveAltFaculty}
                            onChange={(e) => setLiveAltFaculty(e.target.value)}
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                      )}

                      {liveAltType === "COLLEGE_EVENT" && (
                        <div>
                          <Label className="text-xs">Event Title</Label>
                          <Input
                            value={liveAltEventTitle}
                            onChange={(e) => setLiveAltEventTitle(e.target.value)}
                            placeholder="Symposium / Placement Drive..."
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                      )}

                      <div>
                        <Label className="text-xs">Reason (min 5 characters) *</Label>
                        <Input
                          value={liveAltReason}
                          onChange={(e) => setLiveAltReason(e.target.value)}
                          placeholder="Explain schedule change..."
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={liveBusy || !activeOpenSemester}
                        className="w-full text-xs"
                      >
                        {liveBusy ? "Publishing..." : "Publish Daily Alteration"}
                      </Button>
                    </form>

                    {(() => {
                      const selectedDateLiveAlterations = liveAlterations.filter(
                        (alt) => alt.effectiveDate === effectiveLiveDate
                      );
                      return (
                        <div className="space-y-1.5 border-t border-border pt-3">
                          <div className="font-semibold text-foreground">
                            Published Daily Alterations — {formatDateDDMMYYYY(effectiveLiveDate)} (
                            {selectedDateLiveAlterations.length})
                          </div>
                          {selectedDateLiveAlterations.length === 0 ? (
                            <p className="text-muted-foreground">
                              No daily alterations published for {formatDateDDMMYYYY(effectiveLiveDate)}. Select another date in the calendar or Effective Date field.
                            </p>
                          ) : (
                            <div className="max-h-56 space-y-1.5 overflow-y-auto">
                              {selectedDateLiveAlterations.map((alt) => (
                                <div
                                  key={alt.id}
                                  className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5"
                                >
                                  <div>
                                    <div className="font-mono font-semibold text-primary">
                                      {formatDateDDMMYYYY(alt.effectiveDate)} · {alt.periodCode} · {alt.type.replace(/_/g, " ")}
                                    </div>
                                    <div className="text-muted-foreground">{alt.reason}</div>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={liveBusy}
                                    onClick={() => void handleLiveDeleteAlteration(alt.id)}
                                    className="h-6 px-2 text-[10px] text-destructive"
                                  >
                                    Remove
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">
                      {isWeeklyTimetableLocked
                        ? `Request Weekly Timetable Edit Approval (${activeBatchNo || "No Batch"})`
                        : `Configure Weekly Timetable Slot (${activeBatchNo || "No Batch"})`}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4 text-xs">
                    <form onSubmit={handleLiveSaveTimetableSlot} className="space-y-3">
                      {isWeeklyTimetableLocked && (
                        <div>
                          <Label className="text-xs">Reason for Admin Edit Approval *</Label>
                          <Input
                            value={liveTtEditReason}
                            onChange={(e) => setLiveTtEditReason(e.target.value)}
                            placeholder="Explain why this locked weekly period needs revision..."
                            className="mt-1 h-9 text-xs"
                            required
                          />
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Day *</Label>
                          <select
                            value={liveTtDay}
                            onChange={(e) => setLiveTtDay(e.target.value as any)}
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            {(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <Label className="text-xs">Period Slot (H1–H7 Weekly) *</Label>
                          <select
                            value={liveTtPeriodNo}
                            onChange={(e) => setLiveTtPeriodNo(Number(e.target.value))}
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                          >
                            {WEEKLY_ATTENDANCE_TIME_SLOTS.map((t) => (
                              <option key={t.periodNumber} value={t.periodNumber}>
                                {t.periodCode} ({formatTimeRange12Hour(t.startTime, t.endTime)})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-xs">Select Batch / Semester Subject *</Label>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!activeOpenSemester}
                            className="h-6 px-2 text-[10px]"
                            onClick={() => {
                              setLiveAttSubFaculty(session?.name ?? "");
                              setLiveAttSubOpen(true);
                            }}
                          >
                            + Create Attendance-Only Subject
                          </Button>
                        </div>
                        <select
                          value={liveTtSubCode}
                          onChange={(e) => {
                            const code = e.target.value;
                            setLiveTtSubCode(code);
                            const match = batchSemesterSubjects.find(
                              (s) => s.code.trim().toUpperCase() === code.trim().toUpperCase()
                            );
                            if (match) {
                              setLiveTtSubName(match.fullName);
                              if (match.facultyName) setLiveTtFaculty(match.facultyName);
                            }
                          }}
                          className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          required
                        >
                          <option value="">Select subject for this hour...</option>
                          {batchSemesterSubjects.map((s) => (
                            <option key={`${s.code}-${s.semesterNo}`} value={s.code}>
                              {s.code} · {s.fullName}{s.attendanceOnly ? " [Attendance-Only]" : " [Academic]"}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <Label className="text-xs">Selected Subject Display Name *</Label>
                        <Input
                          value={liveTtSubName}
                          onChange={(e) => setLiveTtSubName(e.target.value)}
                          placeholder="Auto-filled from selected subject"
                          className="mt-1 h-9 text-xs"
                          required
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Faculty Name</Label>
                          <Input
                            value={liveTtFaculty}
                            onChange={(e) => setLiveTtFaculty(e.target.value)}
                            placeholder={session?.name || "Faculty"}
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Room / Lab</Label>
                          <Input
                            value={liveTtRoom}
                            onChange={(e) => setLiveTtRoom(e.target.value)}
                            placeholder="CSE-301"
                            className="mt-1 h-9 text-xs"
                          />
                        </div>
                      </div>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={liveBusy || !activeOpenSemester}
                        className="w-full text-xs"
                      >
                        {liveBusy
                          ? "Submitting..."
                          : isWeeklyTimetableLocked
                            ? "Request Admin Approval for Slot Edit"
                            : "Save Timetable Slot"}
                      </Button>
                    </form>

                    {scopedTimetableRequests.length > 0 && (
                      <div className="space-y-1.5 border-t border-border pt-3">
                        <div className="font-semibold text-foreground">
                          Weekly Timetable Edit Requests ({scopedTimetableRequests.length})
                        </div>
                        <div className="max-h-48 space-y-1.5 overflow-y-auto">
                          {scopedTimetableRequests.map((req) => (
                            <div
                              key={req.id}
                              className="rounded-lg border border-border/70 bg-muted/20 p-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-primary">
                                  {req.actionType} · {req.dayOfWeek} H{req.periodNo} ({req.subjectCode})
                                </span>
                                <Badge
                                  variant={
                                    req.status === "APPROVED"
                                      ? "success"
                                      : req.status === "REJECTED"
                                        ? "destructive"
                                        : "warning"
                                  }
                                  className="text-[10px]"
                                >
                                  {req.status}
                                </Badge>
                              </div>
                              <div className="mt-0.5 text-muted-foreground">{req.reason}</div>
                              {req.adminRemarks && (
                                <div className="mt-0.5 text-[11px] text-muted-foreground">
                                  Admin ({req.reviewedByIdentifier}): {req.adminRemarks}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {liveWeeklyTimetable.filter((w) => !activeBatchNo || w.batchCode === activeBatchNo).length > 0 && (
                      <div className="space-y-1.5 border-t border-border pt-3">
                        <div className="font-semibold text-foreground">Saved Batch Slots</div>
                        <div className="max-h-64 space-y-1.5 overflow-y-auto">
                          {liveWeeklyTimetable
                            .filter((w) => !activeBatchNo || w.batchCode === activeBatchNo)
                            .map((w) => (
                              <div
                                key={w.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5"
                              >
                                <div>
                                  <span className="font-mono font-semibold text-primary">
                                    {w.dayOfWeek} · {w.periodCode}
                                  </span>{" "}
                                  — {w.subjectCode} ({w.subjectName})
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={liveBusy}
                                  onClick={() => void handleLiveDeleteTimetableSlot(w.id)}
                                  className="h-6 px-2 text-[10px] text-destructive"
                                >
                                  Remove
                                </Button>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <CalendarPlus className="h-4 w-4 text-primary" />
                    Semester Holidays &amp; Day-Order Override ({activeBatchNo || "No Batch"})
                  </CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Record planned holidays during weekly timetable creation. If any holiday or special date becomes a working day, or if a date needs to follow another day&apos;s timetable (e.g. Wednesday running Monday&apos;s order), set a Day-Order Override to generate classes directly from the semester weekly timetable.
                  </p>
                </CardHeader>
                <CardContent className="grid grid-cols-1 gap-6 text-xs lg:grid-cols-12">
                  <form onSubmit={handleLiveSaveCalendarRule} className="space-y-3 lg:col-span-5">
                    <div>
                      <Label className="text-xs">Calendar Action *</Label>
                      <select
                        value={liveCalRuleKind}
                        onChange={(e) => setLiveCalRuleKind(e.target.value as "HOLIDAY" | "SPECIAL_WORKING")}
                        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                      >
                        <option value="HOLIDAY">Planned / Special Holiday (Blocks regular classes)</option>
                        <option value="SPECIAL_WORKING">Working Day / Day-Order Override (Use Mon–Sat timetable)</option>
                      </select>
                    </div>
                    {liveCalRuleKind === "HOLIDAY" ? (
                      <div className="space-y-3">
                        <div>
                          <Label className="text-xs">Select Holiday Date(s) on Calendar *</Label>
                          <div className="mt-1">
                            <HolidayMultiDateCalendarPicker
                              selectedDates={liveCalHolidayDates}
                              onChangeSelectedDates={setLiveCalHolidayDates}
                              existingHolidays={liveCalendar.holidays}
                              defaultMonthCursor={mentorMonthCursor}
                            />
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs">Holiday Type</Label>
                          <select
                            value={liveCalHolidayType}
                            onChange={(e) =>
                              setLiveCalHolidayType(e.target.value as "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY")
                            }
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="PLANNED_HOLIDAY">Planned Holiday</option>
                            <option value="SPECIAL_HOLIDAY">Special Holiday</option>
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Date *</Label>
                          <Input
                            type="date"
                            value={liveCalDate}
                            onChange={(e) => setLiveCalDate(e.target.value)}
                            className="mt-1 h-9 text-xs"
                            required
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Follow Timetable Day Order *</Label>
                          <select
                            value={liveCalTemplateDay}
                            onChange={(e) =>
                              setLiveCalTemplateDay(
                                e.target.value as "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat"
                              )
                            }
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            {(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d) => (
                              <option key={d} value={d}>
                                {d} Timetable
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                    <div>
                      <Label className="text-xs">Holiday Name / Day-Order Reason *</Label>
                      <Input
                        value={liveCalReason}
                        onChange={(e) => setLiveCalReason(e.target.value)}
                        placeholder={
                          liveCalRuleKind === "HOLIDAY"
                            ? "e.g. Semester Planned Holidays / Pongal Break"
                            : "e.g. Holiday declared working with Monday timetable"
                        }
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        liveBusy ||
                        !activeBatchNo ||
                        (liveCalRuleKind === "HOLIDAY" && liveCalHolidayDates.length === 0)
                      }
                      className="w-full text-xs"
                    >
                      {liveBusy
                        ? "Saving..."
                        : liveCalRuleKind === "HOLIDAY"
                          ? `Save Selected Holiday Dates (${liveCalHolidayDates.length})`
                          : `Apply ${liveCalTemplateDay} Day-Order to ${liveCalDate}`}
                    </Button>
                  </form>

                  <div className="space-y-3 lg:col-span-7">
                    <div>
                      <div className="mb-1.5 font-semibold text-foreground">
                        Configured Holidays ({liveCalendar.holidays.length})
                      </div>
                      {liveCalendar.holidays.length === 0 ? (
                        <p className="text-muted-foreground">No planned holidays recorded yet.</p>
                      ) : (
                        <div className="max-h-40 space-y-1.5 overflow-y-auto">
                          {liveCalendar.holidays.map((h) => (
                            <div
                              key={h.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 p-2"
                            >
                              <div>
                                <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(h.date)}</span>{" "}
                                — {h.name}
                                {h.batchCodes && h.batchCodes.length > 0 ? ` (${h.batchCodes.join(", ")})` : " (All Batches)"}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[10px]"
                                  onClick={() => {
                                    setLiveCalRuleKind("SPECIAL_WORKING");
                                    setLiveCalDate(h.date);
                                    setLiveCalReason(`Converted ${h.name} to working day`);
                                  }}
                                >
                                  Convert to Working Day
                                </Button>
                                {h.batchCodes && h.batchCodes.length > 0 && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={liveBusy}
                                    onClick={() => void handleLiveDeleteCalendarRule(h.id)}
                                    className="h-6 px-2 text-[10px] text-destructive"
                                  >
                                    Remove
                                  </Button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="border-t border-border pt-2">
                      <div className="mb-1.5 font-semibold text-foreground">
                        Day-Order Overrides &amp; Special Working Days ({liveCalendar.specialWorkingDays.length})
                      </div>
                      {liveCalendar.specialWorkingDays.length === 0 ? (
                        <p className="text-muted-foreground">No day-order overrides configured yet.</p>
                      ) : (
                        <div className="max-h-40 space-y-1.5 overflow-y-auto">
                          {liveCalendar.specialWorkingDays.map((sw) => (
                            <div
                              key={sw.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2"
                            >
                              <div>
                                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                                  {formatDateDDMMYYYY(sw.date)} → Follows {sw.templateDayOfWeek}
                                </span>{" "}
                                — {sw.reason}
                              </div>
                              {sw.batchCodes && sw.batchCodes.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={liveBusy}
                                  onClick={() => void handleLiveDeleteCalendarRule(sw.id)}
                                  className="h-6 px-2 text-[10px] text-destructive"
                                >
                                  Remove
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="history" className="mt-4 space-y-6">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Batch Student Attendance Standing — {activeBatchNo || "Cohort"}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-0 pb-2">
                  {liveStudentSummaries.length === 0 ? (
                    <p className="px-4 py-4 text-xs text-muted-foreground">
                      No assigned students in this batch yet.
                    </p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Student</TableHead>
                          <TableHead className="text-center">Conducted</TableHead>
                          <TableHead className="text-center">Present</TableHead>
                          <TableHead className="text-center">OD</TableHead>
                          <TableHead className="text-center">Absent</TableHead>
                          <TableHead className="text-center">Attendance %</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {liveStudentSummaries.map((stu) => (
                          <TableRow key={stu.id}>
                            <TableCell className="text-xs">
                              <span className="font-mono font-semibold text-primary">
                                {stu.rollNo}
                              </span>{" "}
                              · {stu.name}
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">{stu.conducted}</TableCell>
                            <TableCell className="text-center font-mono text-xs text-emerald-600">{stu.present}</TableCell>
                            <TableCell className="text-center font-mono text-xs text-primary">{stu.od}</TableCell>
                            <TableCell className="text-center font-mono text-xs text-destructive">{stu.absent}</TableCell>
                            <TableCell className="text-center">
                              <Badge
                                variant={
                                  stu.conducted === 0
                                    ? "outline"
                                    : stu.pct >= 75
                                      ? "success"
                                      : "warning"
                                }
                                className="font-mono text-[10px]"
                              >
                                {stu.conducted > 0 ? `${stu.pct.toFixed(1)}%` : "Pending"}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Session Correction Requests ({liveCorrections.length})
                  </CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Submit exceptional record corrections for Admin review when a session is locked.
                  </p>
                </CardHeader>
                <CardContent className="space-y-4">
                  {scopedBatchSessions.length > 0 && (
                    <div className="space-y-3">
                      <AttendanceDateFilterBar
                        value={mentorLogFilter}
                        onChange={setMentorLogFilter}
                        availableDates={scopedBatchSessions.map((s) => s.sessionDate)}
                        matchedCount={filteredScopedSessions.length}
                        totalCount={scopedBatchSessions.length}
                        itemLabel="sessions"
                      />
                      {filteredScopedSessions.length === 0 ? (
                        <EmptyState
                          title="No batch sessions match this date filter"
                          description="Select a single date, multiple dates, or a date range above to view session correction targets."
                        />
                      ) : (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Date / Period</TableHead>
                              <TableHead>Subject</TableHead>
                              <TableHead>Status</TableHead>
                              <TableHead className="text-right">Action</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredScopedSessions.map((sess) => (
                          <TableRow key={sess.id}>
                            <TableCell className="font-mono text-xs">
                              {sess.batchNo} · {formatDateDDMMYYYY(sess.sessionDate)} · P{sess.periodNo}
                            </TableCell>
                            <TableCell className="font-mono text-xs">{sess.subjectCode}</TableCell>
                            <TableCell>
                              <Badge variant={sess.locked ? "success" : "outline"} className="text-[10px]">
                                {sess.status} {sess.locked ? "· LOCKED" : ""}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 text-[11px]"
                                disabled={scopedStudents.length === 0}
                                onClick={() => {
                                  setLiveCorrModal({
                                    sessionId: sess.id,
                                    batchNo: sess.batchNo,
                                    sessionDate: sess.sessionDate,
                                    periodNo: sess.periodNo,
                                    subjectCode: sess.subjectCode,
                                  });
                                  setLiveCorrStudentId(scopedStudents[0]?.id ?? "");
                                  setLiveCorrRequestedStatus("PRESENT");
                                  setLiveCorrReason("");
                                }}
                              >
                                <FilePenLine className="h-3 w-3" />
                                Request Correction
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                          </TableBody>
                        </Table>
                      )}
                    </div>
                  )}

                  {liveCorrections.length > 0 && (
                    <div className="space-y-2 border-t border-border pt-3 text-xs">
                      <div className="font-semibold text-foreground">Submitted Requests</div>
                      {liveCorrections.map((c) => (
                        <div key={c.id} className="rounded-lg border border-border bg-muted/20 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                              <strong className="font-mono text-primary">{c.studentRoll}</strong> ({c.studentName}) · {formatDateDDMMYYYY(c.sessionDate)} P{c.periodNo}:{" "}
                              <strong>{c.previousStatus} → {c.requestedStatus}</strong>
                            </span>
                            <Badge
                              variant={
                                c.status === "APPROVED"
                                  ? "success"
                                  : c.status === "REJECTED"
                                    ? "destructive"
                                    : "warning"
                              }
                              className="text-[10px]"
                            >
                              {c.status}
                            </Badge>
                          </div>
                          <p className="mt-1 text-muted-foreground">Reason: {c.reason}</p>
                          {c.adminRemarks && (
                            <p className="mt-0.5 text-foreground">Admin Remarks: {c.adminRemarks}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>

          <Dialog
            open={Boolean(liveCorrModal)}
            onOpenChange={(open) => !open && setLiveCorrModal(null)}
            title="Request Attendance Correction"
            description={
              liveCorrModal
                ? `${liveCorrModal.batchNo} · ${formatDateDDMMYYYY(liveCorrModal.sessionDate)} · P${liveCorrModal.periodNo} (${liveCorrModal.subjectCode})`
                : undefined
            }
          >
            <form onSubmit={handleLiveSubmitCorrection} className="space-y-3 text-xs">
              <div>
                <Label className="text-xs">Student *</Label>
                <select
                  value={liveCorrStudentId}
                  onChange={(e) => setLiveCorrStudentId(e.target.value)}
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {scopedStudents.map((stu) => (
                    <option key={stu.id} value={stu.id}>
                      {stu.rollNo} · {stu.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Requested Corrected Status *</Label>
                <select
                  value={liveCorrRequestedStatus}
                  onChange={(e) =>
                    setLiveCorrRequestedStatus(e.target.value as "PRESENT" | "ABSENT" | "OD")
                  }
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="PRESENT">PRESENT</option>
                  <option value="OD">OD</option>
                  <option value="ABSENT">ABSENT</option>
                </select>
              </div>
              <div>
                <Label className="text-xs">Mandatory Justification (min 5 characters) *</Label>
                <Textarea
                  value={liveCorrReason}
                  onChange={(e) => setLiveCorrReason(e.target.value)}
                  placeholder="Explain why an Admin correction is needed..."
                  className="mt-1 text-xs"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={liveBusy}
                  onClick={() => setLiveCorrModal(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={liveBusy}>
                  {liveBusy ? "Submitting..." : "Submit Correction Request"}
                </Button>
              </div>
            </form>
          </Dialog>

          {/* Create Attendance-Only Subject Dialog (Reusable across semester, excluded from marks/SGI) */}
          <Dialog
            open={liveAttSubOpen}
            onOpenChange={setLiveAttSubOpen}
            title="Create Attendance-Only Subject"
            description={`Batch ${activeBatchNo} · Semester ${activeOpenSemester?.semesterNo ?? "—"} · Tracked in Attendance & Timetable only (excluded from CAT/GPA/SGI calculations).`}
          >
            <form onSubmit={handleLiveCreateAttendanceOnlySubject} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Subject Code *</Label>
                  <Input
                    value={liveAttSubCode}
                    onChange={(e) => setLiveAttSubCode(e.target.value)}
                    placeholder="ATT301"
                    className="mt-1 h-9 font-mono text-xs"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs">Short Name</Label>
                  <Input
                    value={liveAttSubShortName}
                    onChange={(e) => setLiveAttSubShortName(e.target.value)}
                    placeholder="PLACEMENT"
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Full Subject Name *</Label>
                <Input
                  value={liveAttSubFullName}
                  onChange={(e) => setLiveAttSubFullName(e.target.value)}
                  placeholder="Placement Readiness / Mentoring Hour"
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <Label className="text-xs">Type</Label>
                  <select
                    value={liveAttSubType}
                    onChange={(e) => setLiveAttSubType(e.target.value as any)}
                    className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="Theory">Theory</option>
                    <option value="Lab">Lab</option>
                    <option value="Integrated">Integrated</option>
                    <option value="Elective">Elective</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Credits (0–10)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={10}
                    value={liveAttSubCredits}
                    onChange={(e) => setLiveAttSubCredits(Number(e.target.value) || 0)}
                    className="mt-1 h-9 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">Faculty Name</Label>
                  <Input
                    value={liveAttSubFaculty}
                    onChange={(e) => setLiveAttSubFaculty(e.target.value)}
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveAttSubOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={liveBusy}>
                  {liveBusy ? "Creating..." : "Create Subject"}
                </Button>
              </div>
            </form>
          </Dialog>

          {/* Assign Weekly Timetable Cell Dialog (Calendar Grid Creation) */}
          <Dialog
            open={liveSlotDialogOpen}
            onOpenChange={setLiveSlotDialogOpen}
            title={`Assign Weekly Timetable Cell (${liveTtDay} · H${liveTtPeriodNo})`}
            description={`Sets ${liveTtDay} H${liveTtPeriodNo} (${formatTimeRange12Hour(
              DEFAULT_ATTENDANCE_TIME_SLOTS.find((t) => t.periodNumber === liveTtPeriodNo)?.startTime,
              DEFAULT_ATTENDANCE_TIME_SLOTS.find((t) => t.periodNumber === liveTtPeriodNo)?.endTime
            )}) for batch ${activeBatchNo || "Cohort"}.`}
          >
            <form onSubmit={handleLiveSaveTimetableSlot} className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">Select Subject *</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10px]"
                  onClick={() => {
                    setLiveAttSubFaculty(session?.name ?? "");
                    setLiveAttSubOpen(true);
                  }}
                >
                  + Create Attendance-Only Subject
                </Button>
              </div>
              <select
                value={liveTtSubCode}
                onChange={(e) => {
                  const code = e.target.value;
                  setLiveTtSubCode(code);
                  const match = batchSemesterSubjects.find(
                    (s) => s.code.trim().toUpperCase() === code.trim().toUpperCase()
                  );
                  if (match) {
                    setLiveTtSubName(match.fullName);
                    if (match.facultyName) setLiveTtFaculty(match.facultyName);
                  }
                }}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                required
              >
                <option value="">Select subject for {liveTtDay} H{liveTtPeriodNo}...</option>
                {batchSemesterSubjects.map((s) => (
                  <option key={`${s.code}-${s.semesterNo}`} value={s.code}>
                    {s.code} · {s.fullName}{s.attendanceOnly ? " [Attendance-Only]" : " [Academic]"}
                  </option>
                ))}
              </select>
              <div>
                <Label className="text-xs">Display Subject Name *</Label>
                <Input
                  value={liveTtSubName}
                  onChange={(e) => setLiveTtSubName(e.target.value)}
                  placeholder="Auto-filled from selected subject"
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Faculty Name</Label>
                  <Input
                    value={liveTtFaculty}
                    onChange={(e) => setLiveTtFaculty(e.target.value)}
                    placeholder={session?.name || "Faculty"}
                    className="mt-1 h-9 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">Room / Lab</Label>
                  <Input
                    value={liveTtRoom}
                    onChange={(e) => setLiveTtRoom(e.target.value)}
                    placeholder="CSE-301"
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              </div>
              {isWeeklyTimetableLocked && (
                <div>
                  <Label className="text-xs">Reason for Admin Edit Approval *</Label>
                  <Input
                    value={liveTtEditReason}
                    onChange={(e) => setLiveTtEditReason(e.target.value)}
                    placeholder="Explain why this locked slot needs editing..."
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={liveBusy}
                  onClick={() => setLiveSlotDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={liveBusy || !activeOpenSemester}>
                  {liveBusy
                    ? "Submitting..."
                    : isWeeklyTimetableLocked
                      ? `Request Edit (${liveTtDay} H${liveTtPeriodNo})`
                      : `Save ${liveTtDay} H${liveTtPeriodNo}`}
                </Button>
              </div>
            </form>
          </Dialog>

          {/* Request Admin Approval to Remove Locked Weekly Slot */}
          <Dialog
            open={Boolean(liveTtDeleteTarget)}
            onOpenChange={(o) => !o && setLiveTtDeleteTarget(null)}
            title="Request Admin Approval to Remove Weekly Slot"
            description={
              liveTtDeleteTarget
                ? `The weekly timetable for ${activeBatchNo} Sem ${activeOpenSemester?.semesterNo ?? ""} is locked. Submitting removes ${liveTtDeleteTarget.dayOfWeek} H${liveTtDeleteTarget.periodNo} (${liveTtDeleteTarget.subjectCode}) once Admin approves.`
                : undefined
            }
          >
            <form onSubmit={handleLiveSubmitDeleteRequest} className="space-y-3 text-xs">
              <div>
                <Label className="text-xs">Removal Reason (min 5 characters) *</Label>
                <Input
                  value={liveTtDeleteReason}
                  onChange={(e) => setLiveTtDeleteReason(e.target.value)}
                  placeholder="Why should this period be removed from the weekly timetable?"
                  className="mt-1 h-9 text-xs"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={liveBusy}
                  onClick={() => setLiveTtDeleteTarget(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" variant="destructive" disabled={liveBusy}>
                  {liveBusy ? "Sending..." : "Send Removal Request to Admin"}
                </Button>
              </div>
            </form>
          </Dialog>

          {/* Date-Specific Extra Hour (After H7) / Sunday Timetable Dialog */}
          <Dialog
            open={liveDatePeriodOpen}
            onOpenChange={setLiveDatePeriodOpen}
            title={
              isSelectedDateSunday
                ? `Add Sunday Class Hour (${formatDateDDMMYYYY(effectiveLiveDate)})`
                : `Add Extra Hour After H7 (${formatDateDDMMYYYY(effectiveLiveDate)})`
            }
            description="Applies ONLY to this selected date. Next week reverts automatically to your Mon–Sat H1–H7 timetable."
          >
            <form onSubmit={handleLiveAddDateSpecificPeriod} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Hour Slot *</Label>
                  <select
                    value={liveDatePeriodCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      setLiveDatePeriodCode(code);
                      const slot = DEFAULT_ATTENDANCE_TIME_SLOTS.find((t) => t.periodCode === code);
                      if (slot) {
                        setLiveDateStartTime(slot.startTime);
                        setLiveDateEndTime(slot.endTime);
                      }
                    }}
                    className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                  >
                    {(isSelectedDateSunday
                      ? DEFAULT_ATTENDANCE_TIME_SLOTS
                      : EXTRA_ATTENDANCE_TIME_SLOTS
                    ).map((t) => (
                      <option key={t.periodCode} value={t.periodCode}>
                        {t.periodCode} ({formatTimeRange12Hour(t.startTime, t.endTime)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Subject *</Label>
                  <select
                    value={liveDateSubCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      setLiveDateSubCode(code);
                      const m = batchSemesterSubjects.find((s) => s.code === code);
                      if (m?.facultyName) setLiveDateFaculty(m.facultyName);
                    }}
                    className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                    required
                  >
                    <option value="">Select subject...</option>
                    {batchSemesterSubjects.map((s) => (
                      <option key={`${s.code}-${s.semesterNo}`} value={s.code}>
                        {s.code} · {s.fullName}{s.attendanceOnly ? " [Att-Only]" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <Label className="text-xs">Custom Start Time *</Label>
                  <Input
                    type="time"
                    required
                    value={liveDateStartTime}
                    onChange={(e) => setLiveDateStartTime(e.target.value)}
                    className="mt-1 h-9 font-mono text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">Custom End Time *</Label>
                  <Input
                    type="time"
                    required
                    value={liveDateEndTime}
                    onChange={(e) => setLiveDateEndTime(e.target.value)}
                    className="mt-1 h-9 font-mono text-xs"
                  />
                  <span className="mt-0.5 block text-[10px] text-muted-foreground">
                    {formatTimeRange12Hour(liveDateStartTime, liveDateEndTime)}
                  </span>
                </div>
                <div>
                  <Label className="text-xs">Faculty</Label>
                  <Input
                    value={liveDateFaculty}
                    onChange={(e) => setLiveDateFaculty(e.target.value)}
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Reason (optional)</Label>
                <Input
                  value={liveDateReason}
                  onChange={(e) => setLiveDateReason(e.target.value)}
                  placeholder={
                    isSelectedDateSunday
                      ? "Special Sunday class for syllabus completion..."
                      : "Extra hour after H7..."
                  }
                  className="mt-1 h-9 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveDatePeriodOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={liveBusy}>
                  {liveBusy ? "Adding..." : "Save For This Date"}
                </Button>
              </div>
            </form>
          </Dialog>
          <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
        </div>
      </AppShell>
    );
  }

  if (authorizedBatches.length === 0) {
    return (
      <AppShell portal="mentor" title="Mentor Attendance Management">
        <EmptyState
          title="No Batches Assigned"
          description={`Mentor ${mentorId} has no assigned attendance batches.`}
        />
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="mentor"
      title="Mentor Attendance Management"
      subtitle={`${mentorName} (${mentorId}) · Authorized Batches: ${authorizedBatches.map((b) => b.batchCode).join(", ")}`}
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Attendance" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Mentor Attendance & OD Console" />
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

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Assigned Batches"
            value={`${authorizedBatches.length}`}
            subtext={authorizedBatches.map((b) => b.batchCode).join(" · ")}
            icon={Users}
          />
          <KpiCard
            label="Today's Schedule"
            value={`${resolvedSchedule?.periods.length ?? 0} Periods`}
            subtext={resolvedSchedule?.isHoliday ? "Holiday" : formatDateDDMMYYYY(selectedDate)}
            icon={Clock}
          />
          <KpiCard
            label="Awaiting / Submitted"
            value={`${awaitingCount} / ${submittedOrClosedCount}`}
            subtext="Pending mark / Finalized"
            badgeTone={awaitingCount > 0 ? "warning" : "positive"}
            icon={ClipboardCheck}
          />
          <KpiCard
            label="Pending OD Queue"
            value={`${pendingOdCount}`}
            subtext={`${authorizedOds.length} total batch OD requests`}
            badgeTone={pendingOdCount > 0 ? "warning" : "neutral"}
            icon={CalendarCheck2}
          />
        </section>

        <Tabs defaultValue="mark">
          <TabsList className="flex-wrap">
            <TabsTrigger value="mark">Mark Period Attendance</TabsTrigger>
            <TabsTrigger value="alterations">Daily Timetable Alterations</TabsTrigger>
            <TabsTrigger value="od">OD Queue ({pendingOdCount})</TabsTrigger>
            <TabsTrigger value="history">Batch History &amp; Corrections</TabsTrigger>
          </TabsList>

          {/* TAB 1: Exact 6-step Attendance Marking Sequence */}
          <TabsContent value="mark" className="space-y-5">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  1–4. Select Academic Year, Semester, Assigned Batch &amp; Date
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <Label className="text-xs">1. Academic Year</Label>
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    {attState.academicYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">2. Semester</Label>
                  <select
                    value={selectedSem}
                    onChange={(e) => setSelectedSem(Number(e.target.value))}
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    {attState.semesters.map((s) => (
                      <option key={s} value={s}>
                        Semester {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">3. Assigned Batch (Authorized Only)</Label>
                  <select
                    value={selectedBatchCode}
                    onChange={(e) => {
                      setSelectedBatchCode(e.target.value);
                      setSelectedPeriodCode("");
                    }}
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-xs"
                  >
                    {authorizedBatches.map((b) => (
                      <option key={b.batchCode} value={b.batchCode}>
                        {b.batchCode} · {b.department} ({b.sectionLabel})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">4. Date</Label>
                  <Input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => {
                      setSelectedDate(e.target.value);
                      setSelectedPeriodCode("");
                    }}
                    className="mt-1 h-9 text-xs"
                  />
                </div>
              </CardContent>
            </Card>

            {/* Step 5: Resolved Daily Timetable for Selected Batch & Date */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-3">
                <CardTitle className="text-base">
                  5. Timetable for {selectedBatchCode} on {formatDateDDMMYYYY(selectedDate)}
                </CardTitle>
                {resolvedSchedule?.isSpecialWorkingDay && (
                  <Badge variant="warning" className="text-[10px]">
                    Special Working Day
                  </Badge>
                )}
              </CardHeader>
              <CardContent>
                {resolvedSchedule?.isHoliday ? (
                  <div className="rounded-xl border border-border bg-muted/30 p-5 text-center text-xs">
                    <Badge variant="outline">HOLIDAY</Badge>
                    <p className="mt-2 font-semibold text-foreground">
                      {resolvedSchedule.holidayReason}
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Regular attendance sessions cannot be created or marked on a holiday.
                    </p>
                  </div>
                ) : !resolvedSchedule || resolvedSchedule.periods.length === 0 ? (
                  <EmptyState
                    title="No Scheduled Periods"
                    description="Configure weekly timetable entries or add an Extra Teaching Session under Daily Timetable Alterations."
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                    {resolvedSchedule.periods.map((p) => {
                      const sid = buildAttendanceSessionId(
                        selectedBatchCode,
                        selectedSem,
                        selectedDate,
                        p.periodCode
                      );
                      const existing = attState.sessions.find((s) => s.id === sid);
                      const status = p.isCancelled
                        ? "Cancelled"
                        : existing?.status ?? "Awaiting Attendance";
                      const isSelected = selectedPeriodCode === p.periodCode;
                      return (
                        <button
                          key={p.periodCode}
                          type="button"
                          onClick={() => openPeriodRoster(p)}
                          className={`rounded-xl border p-3.5 text-left text-xs transition-all ${
                            isSelected
                              ? "border-primary bg-primary/8 ring-1 ring-primary"
                              : "border-border bg-card hover:border-primary/40"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-sm font-bold text-primary">
                              {p.periodCode}
                            </span>
                            <SessionStatusBadge status={status} />
                          </div>
                          <div className="mt-1.5 font-semibold text-foreground">
                            {p.subjectCode} · {p.subjectName}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                            {formatTimeRange12Hour(p.startTime, p.endTime)} · {p.room}
                          </div>
                          <div className="mt-1 text-[11px] text-muted-foreground">
                            {p.substitutedFacultyName ? (
                              <>
                                Sub: <strong className="text-foreground">{p.substitutedFacultyName}</strong>{" "}
                                (was {p.assignedFacultyName})
                              </>
                            ) : (
                              p.assignedFacultyName
                            )}
                          </div>
                          {p.isExtraClass && (
                            <Badge variant="warning" className="mt-1.5 text-[9px]">
                              Extra Class
                            </Badge>
                          )}
                          {p.isNonTeachingEvent && (
                            <Badge variant="outline" className="mt-1.5 text-[9px]">
                              College Event
                            </Badge>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Step 6: Student Attendance Roster for Selected Period */}
            {activePeriod && (
              <Card>
                <CardHeader className="flex flex-col gap-3 pb-3 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                      <span>
                        6. Mark {activePeriod.periodCode} — {activePeriod.subjectCode}{" "}
                        {activePeriod.subjectName}
                      </span>
                      <SessionStatusBadge
                        status={
                          activePeriod.isCancelled
                            ? "Cancelled"
                            : existingSession?.status ?? "Awaiting Attendance"
                        }
                      />
                    </CardTitle>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Batch {selectedBatchCode} ({batchStudents.length} students) ·{" "}
                      {formatTimeRange12Hour(activePeriod.startTime, activePeriod.endTime)} · Teaching Faculty:{" "}
                      {activePeriod.substitutedFacultyName || activePeriod.assignedFacultyName}
                    </p>
                  </div>

                  {!activePeriod.isCancelled && existingSession?.status !== "Closed" && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={markAllPresent}
                      >
                        {activePeriod.isNonTeachingEvent
                          ? "Mark All Participated"
                          : "Mark All Present"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={() => handleSaveMarks("DRAFT")}
                      >
                        Save Progress
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => setConfirmSubmitOpen(true)}
                      >
                        Submit Session Attendance
                      </Button>
                    </div>
                  )}
                </CardHeader>

                <CardContent className="space-y-4">
                  {activePeriod.isCancelled ? (
                    <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive">
                      Cancelled Period: Normal attendance cannot be marked ({activePeriod.cancelReason}).
                    </div>
                  ) : existingSession?.status === "Closed" ? (
                    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
                      <Lock className="mr-1.5 inline h-4 w-4 text-amber-600" />
                      This session is <strong>Closed</strong>. Mentors cannot edit closed sessions;
                      request an Admin reopen or submit a Correction Request in Batch History.
                    </div>
                  ) : null}

                  {/* Summary Strip + Search */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-2 text-xs font-mono">
                      <Badge variant="success">Present: {counts.present}</Badge>
                      <Badge variant="destructive">Absent: {counts.absent}</Badge>
                      <Badge variant="default">Approved OD: {counts.od}</Badge>
                      {activePeriod.isNonTeachingEvent && (
                        <Badge variant="outline">Event: {counts.eventParticipated}</Badge>
                      )}
                      <Badge variant={counts.unmarked > 0 ? "warning" : "outline"}>
                        Unmarked: {counts.unmarked}
                      </Badge>
                    </div>
                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={studentQuery}
                        onChange={(e) => setStudentQuery(e.target.value)}
                        placeholder="Search roll no or name..."
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                  </div>

                  {/* Batch-filtered Student Marking Rows */}
                  <div className="space-y-2">
                    {filteredBatchStudents.map((stu) => {
                      const st = marksDraft[stu.rollNo] ?? "UNMARKED";
                      const disabled =
                        activePeriod.isCancelled || existingSession?.status === "Closed";
                      const approvedOd = attState.odRequests.find(
                        (od) =>
                          od.studentRoll === stu.rollNo &&
                          od.status === "APPROVED" &&
                          selectedDate >= od.dateFrom &&
                          selectedDate <= od.dateTo &&
                          od.periodCodes.includes(activePeriod.periodCode)
                      );
                      const initials = stu.name
                        .split(" ")
                        .slice(0, 2)
                        .map((x) => x[0])
                        .join("")
                        .toUpperCase();

                      return (
                        <div
                          key={stu.rollNo}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/20 px-3.5 py-2.5 sm:flex-row sm:items-center"
                        >
                          <div className="flex items-center gap-3">
                            {stu.photoUrl ? (
                              <img
                                src={stu.photoUrl}
                                alt={stu.name}
                                className="h-9 w-9 rounded-full border border-border object-cover"
                              />
                            ) : (
                              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/15 font-mono text-xs font-bold text-primary">
                                {initials}
                              </div>
                            )}
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-bold text-primary">
                                  {stu.rollNo}
                                </span>
                                <span className="text-xs font-semibold text-foreground">
                                  {stu.name}
                                </span>
                                {approvedOd && (
                                  <Badge variant="success" className="text-[9px]">
                                    Approved {approvedOd.id}
                                  </Badge>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-muted-foreground">
                                {stu.classSection} · Current: {st}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {activePeriod.isNonTeachingEvent ? (
                              <Button
                                type="button"
                                size="sm"
                                disabled={disabled}
                                variant={st === "EVENT_PARTICIPATED" ? "default" : "outline"}
                                className="h-7 text-[11px]"
                                onClick={() =>
                                  setMarksDraft((p) => ({
                                    ...p,
                                    [stu.rollNo]: "EVENT_PARTICIPATED",
                                  }))
                                }
                              >
                                Participated
                              </Button>
                            ) : (
                              (["PRESENT", "ABSENT", "OD"] as AttendanceMarkStatus[]).map(
                                (choice) => (
                                  <Button
                                    key={choice}
                                    type="button"
                                    size="sm"
                                    disabled={disabled}
                                    variant={
                                      st === choice
                                        ? choice === "ABSENT"
                                          ? "destructive"
                                          : "default"
                                        : "outline"
                                    }
                                    className="h-7 px-2.5 text-[11px]"
                                    onClick={() =>
                                      setMarksDraft((p) => ({
                                        ...p,
                                        [stu.rollNo]: choice,
                                      }))
                                    }
                                  >
                                    {choice === "OD" ? "Approved OD" : choice}
                                  </Button>
                                )
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* TAB 2: Daily Timetable Alterations & Extra Classes */}
          <TabsContent value="alterations" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="xl:col-span-12">
              <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2 pb-3">
                <CardTitle className="text-base">
                  Timetable Calendar View — Batch {selectedBatchCode || "Cohort"}
                </CardTitle>
                <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
                  <button
                    type="button"
                    onClick={() => setMentorTtViewMode("weekly")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      mentorTtViewMode === "weekly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Weekly Grid
                  </button>
                  <button
                    type="button"
                    onClick={() => setMentorTtViewMode("monthly")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      mentorTtViewMode === "monthly"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Monthly Calendar
                  </button>
                </div>
              </CardHeader>
              <CardContent>
                {mentorTtViewMode === "weekly" ? (
                  <TimetableWeeklyGridCalendar
                    entries={attState.weeklyTemplate.filter(
                      (w) => !selectedBatchCode || w.batchCode === selectedBatchCode
                    )}
                    timeSlots={attState.timeSlots}
                    saturdayHoliday={attState.calendar.saturdayMode === "HOLIDAY"}
                  />
                ) : (
                  <TimetableMonthlyCalendar
                    monthCursor={mentorMonthCursor}
                    onMonthChange={setMentorMonthCursor}
                    selectedDate={selectedDate}
                    onSelectDate={(dt) => {
                      setSelectedDate(dt);
                      setAltDate(dt);
                    }}
                    batchCode={selectedBatchCode}
                    academicYear={selectedYear}
                    semesterNumber={selectedSem}
                    timeSlots={attState.timeSlots}
                    weeklyTemplate={attState.weeklyTemplate}
                    alterations={attState.alterations}
                    calendar={attState.calendar}
                  />
                )}
              </CardContent>
            </Card>
            <Card className="xl:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarPlus className="h-4 w-4 text-primary" />
                  Publish Daily Timetable Alteration
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handlePublishAlteration} className="space-y-3 text-xs">
                  <div>
                    <Label className="text-xs">Target Assigned Batch(es) *</Label>
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      {authorizedBatches.map((b) => {
                        const checked = altBatches.includes(b.batchCode);
                        return (
                          <label
                            key={b.batchCode}
                            className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setAltBatches((prev) =>
                                  checked
                                    ? prev.filter((x) => x !== b.batchCode)
                                    : [...prev, b.batchCode]
                                )
                              }
                            />
                            <span className="font-mono font-semibold">{b.batchCode}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Alteration Type *</Label>
                      <select
                        value={altType}
                        onChange={(e) =>
                          setAltType(e.target.value as DailyAlterationType)
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-xs"
                      >
                        <option value="FACULTY_SUBSTITUTION">Faculty Substitution</option>
                        <option value="SUBJECT_REPLACEMENT">Subject Replacement</option>
                        <option value="PERIOD_CANCELLED">Period Suspended (Class Not Held — Excluded)</option>
                        <option value="PERIOD_EXCHANGE">Period Exchange</option>
                        <option value="TIMING_ALTERATION">Timing Alteration</option>
                        <option value="EXTRA_CLASS">Extra Teaching Class</option>
                        <option value="COLLEGE_EVENT">College Function (Included · Subject → College Function)</option>
                        <option value="FULL_DAY_CANCELLED">Full Date Suspended (Classes Not Held — Excluded)</option>
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Effective Date *</Label>
                      <Input
                        type="date"
                        value={altDate}
                        onChange={(e) => setAltDate(e.target.value)}
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                  </div>

                  {altType === "COLLEGE_EVENT" && (
                    <div className="space-y-1.5 rounded-lg border border-primary/25 bg-primary/5 p-2.5">
                      <Label className="text-xs">College Function Scope *</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setAltCollegeFullDay(false);
                            if (altPeriods.length === 0) setAltPeriods(["H1"]);
                          }}
                          className={`rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            !altCollegeFullDay
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-card text-foreground hover:border-primary/50"
                          }`}
                        >
                          Specific Period(s)
                        </button>
                        <button
                          type="button"
                          onClick={() => setAltCollegeFullDay(true)}
                          className={`rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            altCollegeFullDay
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-card text-foreground hover:border-primary/50"
                          }`}
                        >
                          Full Day (All Periods)
                        </button>
                      </div>
                    </div>
                  )}

                  {altType !== "FULL_DAY_CANCELLED" &&
                    !(altType === "COLLEGE_EVENT" && altCollegeFullDay) && (
                    <div className="space-y-3">
                      <AlterationMultiPeriodSelector
                        slots={attState.timeSlots}
                        selectedPeriods={altPeriods}
                        onChange={setAltPeriods}
                        singleSelect={altType === "PERIOD_EXCHANGE"}
                      />
                      {altType === "PERIOD_EXCHANGE" && (
                        <div>
                          <Label className="text-xs">Exchange With</Label>
                          <select
                            value={altExchangePeriod}
                            onChange={(e) => setAltExchangePeriod(e.target.value)}
                            className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-mono"
                          >
                            {attState.timeSlots.map((t) => (
                              <option key={t.periodCode} value={t.periodCode}>
                                {t.periodCode} ({formatTimeRange12Hour(t.startTime, t.endTime)})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {(altType === "SUBJECT_REPLACEMENT" || altType === "EXTRA_CLASS") && (
                    <AlterationSubjectDropdown
                      subjects={attState.subjectCatalog
                        .filter((c) => c.batchCode === selectedBatchCode)
                        .map((s) => ({
                          code: s.code,
                          name: s.name,
                          facultyName: s.facultyName,
                        }))}
                      subCode={altSubCode}
                      subName={altSubName}
                      onSelectSubject={(picked) => {
                        setAltSubCode(picked.code);
                        setAltSubName(picked.name);
                        if (picked.facultyName) setAltFaculty(picked.facultyName);
                      }}
                      onSubCodeChange={setAltSubCode}
                      onSubNameChange={setAltSubName}
                    />
                  )}

                  {(altType === "FACULTY_SUBSTITUTION" ||
                    altType === "EXTRA_CLASS" ||
                    altType === "SUBJECT_REPLACEMENT") && (
                    <div>
                      <Label className="text-xs">Assigned / Substituted Faculty</Label>
                      <Input
                        value={altFaculty}
                        onChange={(e) => setAltFaculty(e.target.value)}
                        placeholder="e.g. Dr. Ananya Natarajan"
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  )}

                  {(altType === "TIMING_ALTERATION" || altType === "EXTRA_CLASS") && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Start Time</Label>
                        <Input
                          value={altStartTime}
                          onChange={(e) => setAltStartTime(e.target.value)}
                          placeholder="15:45"
                          className="mt-1 h-9 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">End Time</Label>
                        <Input
                          value={altEndTime}
                          onChange={(e) => setAltEndTime(e.target.value)}
                          placeholder="16:35"
                          className="mt-1 h-9 font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}

                  {altType === "COLLEGE_EVENT" && (
                    <div>
                      <Label className="text-xs">College Function / Event Title *</Label>
                      <Input
                        value={altEventTitle}
                        onChange={(e) => setAltEventTitle(e.target.value)}
                        placeholder="e.g. Placement Pre-Talk Symposium"
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                  )}

                  <div>
                    <Label className="text-xs">Reason *</Label>
                    <Textarea
                      value={altReason}
                      onChange={(e) => setAltReason(e.target.value)}
                      placeholder="Permanent weekly schedule remains preserved..."
                      className="mt-1 text-xs"
                      required
                    />
                  </div>

                  <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                    Publish One-Day Alteration
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="xl:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Published Daily Alterations — {formatDateDDMMYYYY(selectedDate)}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(() => {
                  const dateScopedAlts = attState.alterations.filter(
                    (a) =>
                      a.batchCodes.some((bc) => authorizedBatchCodes.has(bc)) &&
                      a.effectiveDate === selectedDate
                  );
                  if (dateScopedAlts.length === 0) {
                    return (
                      <p className="text-xs text-muted-foreground">
                        No daily alterations published for {formatDateDDMMYYYY(selectedDate)}. Select another date in the calendar above.
                      </p>
                    );
                  }
                  return dateScopedAlts.map((alt) => (
                    <div
                      key={alt.id}
                      className="rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="default" className="font-mono text-[10px]">
                            {alt.type}
                          </Badge>
                          <span className="font-mono font-semibold text-primary">
                            {formatDateDDMMYYYY(alt.effectiveDate)} · {alt.periodCode}
                          </span>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {alt.batchCodes.join(", ")}
                          </Badge>
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          By {alt.publishedBy}
                        </span>
                      </div>
                      <p className="mt-1.5 text-foreground">{alt.reason}</p>
                    </div>
                  ));
                })()}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: Complete Mentor OD Management Queue, Filters, Mod Requests & History */}
          <TabsContent value="od" className="space-y-4">
            {(() => {
              const depts = Array.from(new Set(authorizedBatches.map((b) => b.department)));
              const batchDeptMap = new Map(
                authorizedBatches.map((b) => [b.batchCode, b.department])
              );
              const pendingModOdsCount = authorizedOds.filter((o) =>
                o.modificationRequests.some((m) => m.decision === "PENDING")
              ).length;
              const approvedOdsCount = authorizedOds.filter(
                (o) => o.status === "APPROVED"
              ).length;
              const rejectedOdsCount = authorizedOds.filter(
                (o) => o.status === "REJECTED"
              ).length;
              const cancelledOdsCount = authorizedOds.filter(
                (o) => o.status === "CANCELLED"
              ).length;

              const levelCounts = OD_ACTIVITY_LEVELS.map((lvl) => ({
                lvl,
                count: authorizedOds.filter((o) => o.activityLevel === lvl).length,
              }));
              const topCategories = Array.from(
                authorizedOds.reduce((acc, o) => {
                  const key =
                    o.activityCategory === "Other" && o.customCategory
                      ? `Other: ${o.customCategory}`
                      : o.activityCategory;
                  acc.set(key, (acc.get(key) ?? 0) + 1);
                  return acc;
                }, new Map<string, number>())
              );

              const filteredMentorOds = authorizedOds.filter((od) => {
                if (odViewSubTab === "PENDING" && od.status !== "PENDING") return false;
                if (
                  odViewSubTab === "MOD_REQUESTS" &&
                  !od.modificationRequests.some((m) => m.decision === "PENDING")
                ) {
                  return false;
                }
                if (odViewSubTab === "APPROVED" && od.status !== "APPROVED") return false;
                if (odViewSubTab === "REJECTED" && od.status !== "REJECTED") return false;
                if (odViewSubTab === "CANCELLED" && od.status !== "CANCELLED") return false;

                if (odFilterBatch !== "All" && od.batchCode !== odFilterBatch) return false;
                if (
                  odFilterDept !== "All" &&
                  batchDeptMap.get(od.batchCode) !== odFilterDept
                ) {
                  return false;
                }
                if (odFilterLevel !== "All" && od.activityLevel !== odFilterLevel) {
                  return false;
                }
                if (
                  odFilterCategory !== "All" &&
                  od.activityCategory !== odFilterCategory
                ) {
                  return false;
                }
                if (odFilterStatus !== "All" && od.status !== odFilterStatus) return false;
                if (odFilterDateFrom && od.dateTo < odFilterDateFrom) return false;
                if (odFilterDateTo && od.dateFrom > odFilterDateTo) return false;
                if (odFilterStudent.trim()) {
                  const q = odFilterStudent.trim().toLowerCase();
                  const hit =
                    od.studentName.toLowerCase().includes(q) ||
                    od.studentRoll.toLowerCase().includes(q) ||
                    od.eventTitle.toLowerCase().includes(q) ||
                    od.id.toLowerCase().includes(q);
                  if (!hit) return false;
                }
                return true;
              });

              return (
                <>
                  {/* Level & Category Summary Strip */}
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <Card>
                      <CardContent className="p-3.5 text-xs">
                        <div className="mb-2 font-semibold text-foreground">
                          Activity Level Breakdown (Assigned Batches)
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {levelCounts.map(({ lvl, count }) => (
                            <Badge key={lvl} variant="outline" className="text-[11px]">
                              {lvl}: <strong className="ml-1 font-mono">{count}</strong>
                            </Badge>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                    <Card>
                      <CardContent className="p-3.5 text-xs">
                        <div className="mb-2 font-semibold text-foreground">
                          Activity Category Distribution
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {topCategories.length === 0 ? (
                            <span className="text-muted-foreground">No OD records yet.</span>
                          ) : (
                            topCategories.map(([cat, count]) => (
                              <Badge key={cat} variant="secondary" className="text-[11px]">
                                {cat}: <strong className="ml-1 font-mono">{count}</strong>
                              </Badge>
                            ))
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  </div>

                  <Card>
                    <CardHeader className="space-y-3 pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="text-base">
                          Authorized Cohort OD Management ({filteredMentorOds.length})
                        </CardTitle>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ["ALL", `All (${authorizedOds.length})`],
                              ["PENDING", `Pending (${pendingOdCount})`],
                              ["MOD_REQUESTS", `Mod Requests (${pendingModOdsCount})`],
                              ["APPROVED", `Approved (${approvedOdsCount})`],
                              ["REJECTED", `Rejected (${rejectedOdsCount})`],
                              ["CANCELLED", `Cancelled (${cancelledOdsCount})`],
                            ] as const
                          ).map(([key, label]) => (
                            <Button
                              key={key}
                              type="button"
                              size="sm"
                              variant={odViewSubTab === key ? "default" : "outline"}
                              onClick={() => setOdViewSubTab(key)}
                              className="h-7 px-2.5 text-[11px]"
                            >
                              {label}
                            </Button>
                          ))}
                        </div>
                      </div>

                      {/* Multi-Dimension Mentor OD Filters */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        <Input
                          value={odFilterStudent}
                          onChange={(e) => setOdFilterStudent(e.target.value)}
                          placeholder="Search student, roll, event, ID..."
                          className="h-8 text-xs"
                        />
                        <select
                          value={odFilterBatch}
                          onChange={(e) => setOdFilterBatch(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Assigned Batches</option>
                          {authorizedBatches.map((b) => (
                            <option key={b.batchCode} value={b.batchCode}>
                              {b.batchCode}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odFilterDept}
                          onChange={(e) => setOdFilterDept(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Departments</option>
                          {depts.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odFilterStatus}
                          onChange={(e) =>
                            setOdFilterStatus(
                              e.target.value as "All" | AttendanceOdApplication["status"]
                            )
                          }
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Statuses</option>
                          <option value="PENDING">Pending</option>
                          <option value="APPROVED">Approved</option>
                          <option value="REJECTED">Rejected</option>
                          <option value="CANCELLED">Cancelled</option>
                        </select>
                        <select
                          value={odFilterLevel}
                          onChange={(e) =>
                            setOdFilterLevel(e.target.value as "All" | OdActivityLevel)
                          }
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Activity Levels</option>
                          {OD_ACTIVITY_LEVELS.map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {lvl}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odFilterCategory}
                          onChange={(e) =>
                            setOdFilterCategory(
                              e.target.value as "All" | OdActivityCategory
                            )
                          }
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Categories</option>
                          {OD_ACTIVITY_CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <Input
                          type="date"
                          value={odFilterDateFrom}
                          onChange={(e) => setOdFilterDateFrom(e.target.value)}
                          aria-label="Filter OD From Date"
                          className="h-8 text-xs"
                        />
                        <Input
                          type="date"
                          value={odFilterDateTo}
                          onChange={(e) => setOdFilterDateTo(e.target.value)}
                          aria-label="Filter OD To Date"
                          className="h-8 text-xs"
                        />
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-3">
                      {filteredMentorOds.length === 0 ? (
                        <EmptyState
                          title="No matching OD applications"
                          description="Adjust filters above or switch OD queue sub-tabs."
                        />
                      ) : (
                        filteredMentorOds.map((od) => {
                          const catLabel =
                            od.activityCategory === "Other" && od.customCategory
                              ? `Other (${od.customCategory})`
                              : od.activityCategory;

                          return (
                            <div
                              key={od.id}
                              className="space-y-3 rounded-xl border border-border/80 bg-muted/25 p-4 text-xs"
                            >
                              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-bold text-primary">
                                      {od.id}
                                    </span>
                                    <span className="font-semibold text-foreground">
                                      {od.eventTitle}
                                    </span>
                                    <Badge variant="outline" className="font-mono text-[10px]">
                                      {od.studentName} ({od.studentRoll}) · {od.batchCode}
                                    </Badge>
                                    <OdStatusBadge status={od.status} />
                                  </div>
                                  <p className="mt-1 text-[11px] text-muted-foreground">
                                    {od.activityLevel} &middot; {catLabel} &middot;{" "}
                                    {od.organizerType}: {od.organizerName}
                                    {od.venue ? ` · Venue: ${od.venue}` : ""}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                                    {od.type} · {od.dateFrom}
                                    {od.dateTo !== od.dateFrom ? ` → ${od.dateTo}` : ""} ·{" "}
                                    {od.hoursLabel}
                                  </p>
                                  <p className="mt-1.5 text-foreground">{od.reason}</p>
                                </div>

                                <div className="flex shrink-0 flex-wrap gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-8 gap-1 text-xs"
                                    onClick={() => setOdDetailTarget(od)}
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    Details
                                  </Button>
                                  {od.status === "PENDING" && (
                                    <>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="destructive"
                                        className="h-8 gap-1 text-xs"
                                        onClick={() => {
                                          setOdRemarks("");
                                          setOdDecisionTarget({ od, decision: "REJECTED" });
                                        }}
                                      >
                                        <XCircle className="h-3.5 w-3.5" />
                                        Reject
                                      </Button>
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-8 gap-1 text-xs"
                                        onClick={() => {
                                          setOdRemarks("");
                                          setOdDecisionTarget({ od, decision: "APPROVED" });
                                        }}
                                      >
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Approve
                                      </Button>
                                    </>
                                  )}
                                  {od.status !== "CANCELLED" && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-8 gap-1 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
                                      onClick={() => {
                                        setOdCancelReason("");
                                        setOdCancelTarget(od);
                                      }}
                                    >
                                      <Ban className="h-3.5 w-3.5" />
                                      Cancel OD
                                    </Button>
                                  )}
                                </div>
                              </div>

                              {!od.proofDeletedAt && od.attachmentName && (
                                <DocumentInlineDownloadTrigger
                                  doc={{
                                    name: od.attachmentName,
                                    url: od.attachmentUrl ?? null,
                                    subtitle: `${od.id} · ${od.studentRoll} Supporting Document`,
                                  }}
                                  onPreview={setPreviewDoc}
                                />
                              )}

                              <OdRetentionNotice od={od} compact />

                              {od.mentorRemarks && (
                                <div className="rounded-lg bg-card px-3 py-2 text-[11px] text-muted-foreground">
                                  <strong className="text-foreground">
                                    Mentor Remarks ({od.reviewedBy}):
                                  </strong>{" "}
                                  {od.mentorRemarks}
                                </div>
                              )}

                              {od.modificationRequests.map((mod) => (
                                <OdModificationDiffCard
                                  key={mod.id}
                                  mod={mod}
                                  actions={
                                    mod.decision === "PENDING" ? (
                                      <div className="flex gap-1.5">
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="destructive"
                                          className="h-7 text-[11px]"
                                          onClick={() => {
                                            setOdModRemarks("");
                                            setOdModDecisionTarget({
                                              od,
                                              modId: mod.id,
                                              decision: "REJECTED",
                                            });
                                          }}
                                        >
                                          Reject Mod
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          className="h-7 text-[11px]"
                                          onClick={() => {
                                            setOdModRemarks("");
                                            setOdModDecisionTarget({
                                              od,
                                              modId: mod.id,
                                              decision: "APPROVED",
                                            });
                                          }}
                                        >
                                          Approve Mod
                                        </Button>
                                      </div>
                                    ) : undefined
                                  }
                                />
                              ))}
                            </div>
                          );
                        })
                      )}
                    </CardContent>
                  </Card>
                </>
              );
            })()}
          </TabsContent>

          {/* TAB 4: Authorized Batch History, Half-Day Reports & Correction Requests */}
          <TabsContent value="history" className="space-y-6">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      Half-Day Attendance Report — Batch {selectedBatchCode} (Avg{" "}
                      {selectedBatchHalfDayReport.avgPct.toFixed(1)}%)
                    </CardTitle>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Uses Morning (H1) &amp; Afternoon (H5) half-day units consistently with
                      Student and Admin reports. Raw period counts stay preserved and separate.
                    </p>
                  </div>
                  {selectedBatchHalfDayReport.studentSummaries.length > 0 && (
                    <select
                      value={inspectedStudentReport?.rollNo ?? ""}
                      onChange={(e) => setReportInspectRoll(e.target.value)}
                      className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      {selectedBatchHalfDayReport.studentSummaries.map((st) => (
                        <option key={st.rollNo} value={st.rollNo}>
                          Subject Breakdown: {st.rollNo} · {st.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4 px-0 pb-3">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Student</TableHead>
                      <TableHead className="text-center">Half-Day Units</TableHead>
                      <TableHead className="text-center">AM (H1)</TableHead>
                      <TableHead className="text-center">PM (H5)</TableHead>
                      <TableHead className="text-center">Raw Periods (P/A/OD)</TableHead>
                      <TableHead className="text-center">Half-Day %</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedBatchHalfDayReport.studentSummaries.map(({ rollNo, name, summary }) => (
                      <TableRow key={rollNo}>
                        <TableCell className="text-xs">
                          <span className="font-mono font-semibold text-primary">{rollNo}</span>{" "}
                          · {name}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.present + summary.od}/{summary.conducted}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.morningPresentOrOd}/{summary.morningUnits}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {summary.afternoonPresentOrOd}/{summary.afternoonUnits}
                        </TableCell>
                        <TableCell className="text-center font-mono text-[11px] text-muted-foreground">
                          {summary.rawPeriods.present}/{summary.rawPeriods.absent}/
                          {summary.rawPeriods.od} (of {summary.rawPeriods.conducted})
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge
                            variant={summary.overallPct >= 80 ? "success" : "warning"}
                            className="font-mono text-[11px]"
                          >
                            {summary.conducted > 0
                              ? `${summary.overallPct.toFixed(1)}%`
                              : "Pending"}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {inspectedStudentReport && (
                  <div className="px-4">
                    <div className="mb-2 text-xs font-semibold text-foreground">
                      Subject-Wise Half-Day Breakdown — {inspectedStudentReport.name} (
                      {inspectedStudentReport.rollNo})
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {inspectedStudentReport.summary.subjects.map((sub) => (
                        <div
                          key={sub.code}
                          className="rounded-lg border border-border/70 bg-muted/25 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between font-semibold">
                            <span className="font-mono text-primary">{sub.code}</span>
                            <Badge
                              variant={
                                sub.conducted === 0
                                  ? "outline"
                                  : sub.percentage >= 80
                                    ? "success"
                                    : "warning"
                              }
                              className="font-mono text-[10px]"
                            >
                              {sub.conducted > 0 ? `${sub.percentage.toFixed(1)}%` : "Pending"}
                            </Badge>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-foreground">
                            {sub.subjectName}
                          </div>
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            Half-day: {sub.present + sub.od}/{sub.conducted} · Raw:{" "}
                            {sub.rawPresent ?? 0}P/{sub.rawAbsent ?? 0}A/{sub.rawOd ?? 0}OD
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Batch Session History &amp; Correction Requests
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 px-4 pb-4">
                {(() => {
                  const filteredMockHistory = authorizedSessions.filter((s) =>
                    matchesAttendanceDateFilter(s.date, mentorLogFilter)
                  );
                  return (
                    <>
                      <AttendanceDateFilterBar
                        value={mentorLogFilter}
                        onChange={setMentorLogFilter}
                        availableDates={authorizedSessions.map((s) => s.date)}
                        matchedCount={filteredMockHistory.length}
                        totalCount={authorizedSessions.length}
                        itemLabel="sessions"
                      />
                      {filteredMockHistory.length === 0 ? (
                        <EmptyState
                          title="No session logs match your date filter"
                          description="Select a single date, multiple dates, or a date range above to inspect batch sessions."
                        />
                      ) : (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Session ID</TableHead>
                                <TableHead>Batch / Date / Period</TableHead>
                                <TableHead>Subject</TableHead>
                                <TableHead className="text-center">State</TableHead>
                                <TableHead className="text-right">Correction</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {filteredMockHistory.map((sess) => (
                                <TableRow key={sess.id}>
                                  <TableCell className="font-mono text-[11px] text-primary">
                                    {sess.id}
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    <span className="font-mono font-semibold">{sess.batchCode}</span> ·{" "}
                                    {sess.date} · <strong>{sess.periodCode}</strong>
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    {sess.subjectCode} · {sess.subjectName}
                                  </TableCell>
                                  <TableCell className="text-center">
                                    <SessionStatusBadge status={sess.status} />
                                  </TableCell>
                                  <TableCell className="text-right">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 gap-1 text-[11px]"
                                      onClick={() => {
                                        const firstRoll = Object.keys(sess.records)[0] ?? "";
                                        setCorrTarget(sess);
                                        setCorrRoll(firstRoll);
                                        setCorrStatus("PRESENT");
                                        setCorrReason("");
                                      }}
                                    >
                                      <FilePenLine className="h-3 w-3" />
                                      Request Correction
                                    </Button>
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </>
                  );
                })()}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Submit Confirmation Summary Dialog */}
        <Dialog
          open={confirmSubmitOpen}
          onOpenChange={setConfirmSubmitOpen}
          title="Confirm Final Attendance Submission"
          description={`${selectedBatchCode} · ${selectedDate} · ${activePeriod?.periodCode} (${activePeriod?.subjectCode})`}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmSubmitOpen(false)}
              >
                Review Roster
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!canMutate || counts.unmarked > 0}
                onClick={() => handleSaveMarks("SUBMIT")}
              >
                Confirm &amp; Submit
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-border p-2.5 text-center">
                <div className="text-muted-foreground">Present</div>
                <div className="font-mono text-base font-bold text-emerald-600">
                  {counts.present}
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5 text-center">
                <div className="text-muted-foreground">Absent</div>
                <div className="font-mono text-base font-bold text-destructive">
                  {counts.absent}
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5 text-center">
                <div className="text-muted-foreground">Approved OD</div>
                <div className="font-mono text-base font-bold text-primary">
                  {counts.od}
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5 text-center">
                <div className="text-muted-foreground">Unmarked</div>
                <div className="font-mono text-base font-bold text-amber-600">
                  {counts.unmarked}
                </div>
              </div>
            </div>
            {counts.unmarked > 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {counts.unmarked} student(s) remain UNMARKED. You must mark every student before
                  submitting.
                </span>
              </div>
            )}
          </div>
        </Dialog>

        {/* OD Decision Dialog (Mandatory Remarks for BOTH Approve and Reject) */}
        <Dialog
          open={Boolean(odDecisionTarget)}
          onOpenChange={(o) => !o && setOdDecisionTarget(null)}
          title={
            odDecisionTarget
              ? `${odDecisionTarget.decision === "APPROVED" ? "Approve" : "Reject"} OD ${odDecisionTarget.od.id}`
              : "Review OD"
          }
          description={
            odDecisionTarget?.decision === "APPROVED"
              ? "Mandatory remarks required. Approving automatically updates eligible Absent sessions to Present (OD) and sets 4-day proof deletion."
              : "Mandatory rejection remarks required. Student attendance remains unchanged."
          }
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOdDecisionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant={
                  odDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"
                }
                onClick={handleConfirmOdDecision}
              >
                Confirm {odDecisionTarget?.decision}
              </Button>
            </>
          }
        >
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Mandatory Review Remarks *</Label>
            <Textarea
              value={odRemarks}
              onChange={(e) => setOdRemarks(e.target.value)}
              placeholder="Enter verification / decision remarks (mandatory)..."
              className="text-xs"
              required
            />
          </div>
        </Dialog>

        {/* OD Modification Request Decision Dialog */}
        <Dialog
          open={Boolean(odModDecisionTarget)}
          onOpenChange={(o) => !o && setOdModDecisionTarget(null)}
          title={
            odModDecisionTarget
              ? `${odModDecisionTarget.decision === "APPROVED" ? "Approve" : "Reject"} OD Modification (${odModDecisionTarget.od.id})`
              : "Review Modification"
          }
          description="Mandatory remarks required. Approved changes are re-validated before updating the OD record."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOdModDecisionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant={
                  odModDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"
                }
                onClick={handleConfirmOdModDecision}
              >
                Confirm {odModDecisionTarget?.decision}
              </Button>
            </>
          }
        >
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Mandatory Modification Review Remarks *</Label>
            <Textarea
              value={odModRemarks}
              onChange={(e) => setOdModRemarks(e.target.value)}
              placeholder="Enter remarks explaining approval/rejection of requested OD changes..."
              className="text-xs"
              required
            />
          </div>
        </Dialog>

        {/* Controlled OD Cancellation Dialog */}
        <Dialog
          open={Boolean(odCancelTarget)}
          onOpenChange={(o) => !o && setOdCancelTarget(null)}
          title={odCancelTarget ? `Cancel OD ${odCancelTarget.id}` : "Cancel OD"}
          description="History and remarks are preserved. If attendance was updated to Present (OD), cancelling initiates an audited correction request."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOdCancelTarget(null)}
              >
                Keep OD
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={handleConfirmOdCancel}
              >
                Confirm OD Cancellation
              </Button>
            </>
          }
        >
          <div className="space-y-2 text-xs">
            <Label className="text-xs">Mandatory Cancellation Reason *</Label>
            <Textarea
              value={odCancelReason}
              onChange={(e) => setOdCancelReason(e.target.value)}
              placeholder="Explain why this OD application is being cancelled..."
              className="text-xs"
              required
            />
          </div>
        </Dialog>

        <OdDetailDialog
          od={odDetailTarget}
          open={Boolean(odDetailTarget)}
          onOpenChange={(o) => !o && setOdDetailTarget(null)}
          onPreviewDoc={setPreviewDoc}
        />

        {/* Correction Request Dialog */}
        <Dialog
          open={Boolean(corrTarget)}
          onOpenChange={(o) => !o && setCorrTarget(null)}
          title={
            corrTarget
              ? `Request Correction — ${corrTarget.date} ${corrTarget.periodCode}`
              : "Request Correction"
          }
          description="All corrections require mandatory reason and are audited by Admin."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCorrTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" form="corr-form" size="sm" disabled={!canMutate}>
                Submit Correction Request
              </Button>
            </>
          }
        >
          {corrTarget && (
            <form id="corr-form" onSubmit={handleSubmitCorrection} className="space-y-3 text-xs">
              <div>
                <Label className="text-xs">Student *</Label>
                <select
                  value={corrRoll}
                  onChange={(e) => setCorrRoll(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-mono"
                >
                  {Object.values(corrTarget.records).map((r) => (
                    <option key={r.studentRoll} value={r.studentRoll}>
                      {r.studentRoll} (Current: {r.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Requested Status *</Label>
                <select
                  value={corrStatus}
                  onChange={(e) => setCorrStatus(e.target.value as AttendanceMarkStatus)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-mono"
                >
                  <option value="PRESENT">PRESENT</option>
                  <option value="ABSENT">ABSENT</option>
                  <option value="OD">Present (OD)</option>
                </select>
              </div>
              <div>
                <Label className="text-xs">Mandatory Reason *</Label>
                <Textarea
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder="Provide reason for correction..."
                  className="mt-1 text-xs"
                  required
                />
              </div>
            </form>
          )}
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
