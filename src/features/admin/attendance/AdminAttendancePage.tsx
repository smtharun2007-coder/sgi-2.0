import * as React from "react";
import {
  AlertTriangle,
  Ban,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Eye,
  History,
  Lock,
  LockOpen,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateDDMMYYYY, formatDateTime12h } from "@/lib/dateTimeFormat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { updateSemesterStatusInDb } from "@/services/adminSupabaseService";
import {
  adminDecideWeeklyTimetableChangeRpc,
  adminDeleteLiveCalendarRuleRpc,
  adminSetLiveAttendanceSessionLockRpc,
  adminUpsertLiveCalendarRuleRpc,
  adminUpsertLiveCalendarSettingsRpc,
  decideLiveAttendanceCorrectionRpc,
  decideLiveOdRequest,
  fetchLiveRoleAttendanceBundle,
  saveHolidayDatesBatchRpc,
} from "@/services/liveRolePortalService";
import { resolveLiveAttachmentSignedUrl } from "@/services/liveStudentPortalService";
import type { InstitutionalSemesterConfig } from "@/types/admin";
import { HolidayMultiDateCalendarPicker } from "@/features/shared/AttendanceCalendarWidgets";
import { MarkStatusBadge, SessionStatusBadge } from "@/features/shared/AttendanceWidgets";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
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
import {
  OD_ACTIVITY_CATEGORIES,
  OD_ACTIVITY_LEVELS,
  computeBatchHalfDayReport,
  resolveEffectiveAttendanceSessionLock,
} from "@/domain/attendanceRules";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import {
  attendanceStore,
  createEmptyAttendanceState,
  loadAttendanceState,
  subscribeAttendanceStore,
} from "@/services/attendanceStore";
import { MOCK_BATCH_SEMESTER_LIFECYCLE } from "@/services/mockRoleDatabase";
import type {
  AttendanceOdApplication,
  AttendanceSessionRecord,
  OdActivityCategory,
  OdActivityLevel,
} from "@/types/attendance";
import type { BatchSemesterLifecycleRow } from "@/types/sgi";

export function AdminAttendancePage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);
  const adminId = session?.role === "admin" ? session.identifier : isLiveSupabase ? "" : "ADMIN-001";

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

  const [liveOdRemarks, setLiveOdRemarks] = React.useState<Record<string, string>>({});
  const [liveBusy, setLiveBusy] = React.useState(false);

  const [attState, setAttState] = React.useState(() =>
    isLiveSupabase ? createEmptyAttendanceState() : loadAttendanceState()
  );
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setAttState(loadAttendanceState());
    return subscribeAttendanceStore(() => setAttState(loadAttendanceState()));
  }, [isLiveSupabase]);

  // Multi-dimension Institutional Filters
  const [deptFilter, setDeptFilter] = React.useState("All");
  const [batchFilter, setBatchFilter] = React.useState("All");
  const [mentorFilter, setMentorFilter] = React.useState("All");
  const [subjectFilter, setSubjectFilter] = React.useState("All");
  const [statusFilter, setStatusFilter] = React.useState("All");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");
  const [sessionsPage, setSessionsPage] = React.useState(1);
  const [auditPage, setAuditPage] = React.useState(1);

  // Batch Semester Lifecycle state (preserved + upgraded)
  const [semRows, setSemRows] = React.useState<BatchSemesterLifecycleRow[]>(() =>
    isLiveSupabase ? [] : MOCK_BATCH_SEMESTER_LIFECYCLE
  );
  const [semReopenTarget, setSemReopenTarget] =
    React.useState<BatchSemesterLifecycleRow | null>(null);
  const [semReopenReason, setSemReopenReason] = React.useState("");
  const [liveSemModal, setLiveSemModal] = React.useState<{
    sem: InstitutionalSemesterConfig;
    nextStatus: InstitutionalSemesterConfig["status"];
  } | null>(null);
  const [liveSemReason, setLiveSemReason] = React.useState("");
  const [liveLockModal, setLiveLockModal] = React.useState<{
    sessionId: string;
    batchNo: string;
    semesterNo: number;
    sessionDate: string;
    periodNo: number;
    subjectCode: string;
    nextLocked: boolean;
  } | null>(null);
  const [liveLockReason, setLiveLockReason] = React.useState("");
  const [liveOdStatusFilter, setLiveOdStatusFilter] = React.useState<
    "ALL" | "PENDING" | "APPROVED" | "REJECTED"
  >("ALL");
  const [liveCalBatch, setLiveCalBatch] = React.useState("ALL");
  const [liveSatMode, setLiveSatMode] = React.useState<"HOLIDAY" | "WORKING">("WORKING");
  const [liveSettingsReason, setLiveSettingsReason] = React.useState("");
  const [liveCorrDecisionTarget, setLiveCorrDecisionTarget] = React.useState<{
    id: string;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [liveCorrRemarks, setLiveCorrRemarks] = React.useState("");

  // Session Lock / Reopen modal
  const [sessionLockTarget, setSessionLockTarget] = React.useState<{
    sess: AttendanceSessionRecord;
    targetStatus: "Closed" | "Submitted";
  } | null>(null);
  const [sessionLockReason, setSessionLockReason] = React.useState("");

  // Correction review modal
  const [corrDecisionTarget, setCorrDecisionTarget] = React.useState<{
    id: string;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [corrRemarks, setCorrRemarks] = React.useState("");
  const [liveTtDecisionTarget, setLiveTtDecisionTarget] = React.useState<{
    id: string;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [liveTtRemarks, setLiveTtRemarks] = React.useState("");

  // Calendar holiday / special day form
  const [calKind, setCalKind] = React.useState<"HOLIDAY" | "SPECIAL_WORKING">("HOLIDAY");
  const [calDate, setCalDate] = React.useState("2026-12-09");
  const [liveCalHolidayDates, setLiveCalHolidayDates] = React.useState<string[]>([]);
  const [calTitle, setCalTitle] = React.useState("");
  const [calTemplateDay, setCalTemplateDay] = React.useState<
    "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat"
  >("Fri");

  // OD Oversight filter & modal state
  const [odAdminYear, setOdAdminYear] = React.useState("All");
  const [odAdminSem, setOdAdminSem] = React.useState("All");
  const [odAdminDept, setOdAdminDept] = React.useState("All");
  const [odAdminBatch, setOdAdminBatch] = React.useState("All");
  const [odAdminLevel, setOdAdminLevel] = React.useState<"All" | OdActivityLevel>("All");
  const [odAdminCategory, setOdAdminCategory] = React.useState<"All" | OdActivityCategory>("All");
  const [odAdminStatus, setOdAdminStatus] = React.useState<
    "All" | AttendanceOdApplication["status"]
  >("All");
  const [odAdminDateFrom, setOdAdminDateFrom] = React.useState("");
  const [odAdminDateTo, setOdAdminDateTo] = React.useState("");
  const [odAdminQuery, setOdAdminQuery] = React.useState("");
  const [odDetailTarget, setOdDetailTarget] =
    React.useState<AttendanceOdApplication | null>(null);
  const [odCancelTarget, setOdCancelTarget] =
    React.useState<AttendanceOdApplication | null>(null);
  const [odCancelReason, setOdCancelReason] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  const [notice, setNotice] = React.useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const showToast = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => setNotice(null), 4500);
  };

  const confirmAdminOdCancel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!odCancelTarget) return;
    if (!canMutate) {
      showToast("Admin attendance/OD mutations are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      attendanceStore.cancelOrDeleteOdApplication({
        odRequestId: odCancelTarget.id,
        actorId: adminId,
        actorRole: "admin",
        reason: odCancelReason,
      });
      showToast(
        `Admin cancelled OD ${odCancelTarget.id}. Linked OD attendance updates now require approved correction.`
      );
      setOdCancelTarget(null);
      setOdCancelReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not cancel OD.", "err");
    }
  };

  // Filtered sessions & derived analytics (never blindly scans UI-only mock totals)
  const filteredSessions = React.useMemo(() => {
    return attState.sessions.filter((s) => {
      if (deptFilter !== "All" && s.department !== deptFilter) return false;
      if (batchFilter !== "All" && s.batchCode !== batchFilter) return false;
      if (statusFilter !== "All" && s.status !== statusFilter) return false;
      if (subjectFilter !== "All" && s.subjectCode !== subjectFilter) return false;
      if (dateFrom && s.date < dateFrom) return false;
      if (dateTo && s.date > dateTo) return false;
      if (mentorFilter !== "All") {
        const batch = attState.batches.find((b) => b.batchCode === s.batchCode);
        if (batch?.mentorId !== mentorFilter) return false;
      }
      return true;
    });
  }, [
    attState.sessions,
    attState.batches,
    deptFilter,
    batchFilter,
    mentorFilter,
    subjectFilter,
    statusFilter,
    dateFrom,
    dateTo,
  ]);

  const batchSummary = React.useMemo(() => {
    return attState.batches
      .filter(
        (b) =>
          (deptFilter === "All" || b.department === deptFilter) &&
          (batchFilter === "All" || b.batchCode === batchFilter) &&
          (mentorFilter === "All" || b.mentorId === mentorFilter)
      )
      .map((b) => {
        const stuCount = attState.students.filter(
          (s) => s.batchCode === b.batchCode
        ).length;
        const bSessions = filteredSessions.filter(
          (s) => s.batchCode === b.batchCode && !s.isNonTeachingEvent && s.status !== "Cancelled"
        );
        const completedSessions = bSessions.filter(
          (s) => s.status === "Submitted" || s.status === "Closed"
        );
        const halfDayReport = computeBatchHalfDayReport({
          batchCode: b.batchCode,
          students: attState.students,
          sessions: filteredSessions,
          catalog: attState.subjectCatalog.filter((c) => c.batchCode === b.batchCode),
          timeSlots: attState.timeSlots,
          calendar: attState.calendar,
        });
        const completionPct =
          bSessions.length > 0
            ? Math.round((completedSessions.length / bSessions.length) * 100)
            : 100;
        return {
          batchCode: b.batchCode,
          department: b.department,
          mentorId: b.mentorId,
          mentorName: b.mentorName,
          studentsCount: stuCount,
          totalSessions: bSessions.length,
          completedCount: completedSessions.length,
          completionPct,
          halfDayUnits: halfDayReport.conductedHalfDayUnits,
          odCredits: halfDayReport.odUnits,
          avgPct: halfDayReport.avgPct,
        };
      });
  }, [
    attState.batches,
    attState.students,
    attState.subjectCatalog,
    attState.timeSlots,
    attState.calendar,
    filteredSessions,
    deptFilter,
    batchFilter,
    mentorFilter,
  ]);

  const missingSessions = filteredSessions.filter(
    (s) => s.status === "Awaiting Attendance" || s.status === "In Progress"
  );
  const closedCount = filteredSessions.filter((s) => s.status === "Closed").length;
  const reopenedCount = filteredSessions.filter((s) => Boolean(s.reopenedBy)).length;
  const pendingCorrections = attState.corrections.filter((c) => c.status === "PENDING");
  const totalApprovedOds = attState.odRequests.filter((o) => o.status === "APPROVED").length;

  const overallCompletionPct = React.useMemo(() => {
    const eligible = filteredSessions.filter((s) => s.status !== "Cancelled");
    if (eligible.length === 0) return 100;
    const done = eligible.filter(
      (s) => s.status === "Submitted" || s.status === "Closed"
    ).length;
    return Math.round((done / eligible.length) * 100);
  }, [filteredSessions]);

  const distinctSubjects = Array.from(
    new Map(attState.subjectCatalog.map((c) => [c.code, c.name])).entries()
  );
  const distinctMentors = Array.from(
    new Map(attState.batches.map((b) => [b.mentorId, b.mentorName])).entries()
  );

  const pageSize = 6;
  const pagedSessions = filteredSessions.slice(
    (sessionsPage - 1) * pageSize,
    sessionsPage * pageSize
  );
  const pagedAudits = attState.auditLogs.slice(
    (auditPage - 1) * pageSize,
    auditPage * pageSize
  );

  const exportCsvReport = () => {
    const header =
      "Batch,Department,Mentor,Students,TotalSessions,Completed,CompletionPct,HalfDayUnits,ApprovedODHalfDayUnits,HalfDayAvgAttendancePct";
    const lines = batchSummary.map(
      (r) =>
        `${r.batchCode},${r.department},"${r.mentorName}",${r.studentsCount},${r.totalSessions},${r.completedCount},${r.completionPct}%,${r.halfDayUnits},${r.odCredits},${r.avgPct}%`
    );
    const csv = [header, ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sgi-institutional-attendance-report.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("Exported institutional attendance CSV report.");
  };

  const confirmSessionLockChange = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionLockTarget) return;
    if (!canMutate) {
      showToast("Admin attendance lock changes are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      attendanceStore.setSessionLockAdmin({
        sessionId: sessionLockTarget.sess.id,
        targetStatus: sessionLockTarget.targetStatus,
        adminId,
        actorRole: "admin",
        reason: sessionLockReason,
      });
      showToast(
        `${sessionLockTarget.sess.id} set to ${sessionLockTarget.targetStatus} with audit entry.`
      );
      setSessionLockTarget(null);
      setSessionLockReason("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Operation failed.", "err");
    }
  };

  const confirmCorrectionDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrDecisionTarget) return;
    if (!canMutate) {
      showToast("Admin correction reviews are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      attendanceStore.decideCorrectionAdmin({
        correctionId: corrDecisionTarget.id,
        decision: corrDecisionTarget.decision,
        adminId,
        actorRole: "admin",
        remarks: corrRemarks,
      });
      showToast(
        `Correction ${corrDecisionTarget.id} ${corrDecisionTarget.decision}. Audit log updated.`
      );
      setCorrDecisionTarget(null);
      setCorrRemarks("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to review correction.", "err");
    }
  };

  const handleSemClose = (id: string) => {
    if (!canMutate) {
      showToast("Semester lifecycle mutations are disabled in Read-only Preview.", "err");
      return;
    }
    setSemRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, status: "CLOSED", lastUpdatedBy: adminId } : r))
    );
    showToast("Semester closed cleanly.");
  };

  const confirmSemReopen = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Semester reopen mutations are disabled in Read-only Preview.", "err");
      return;
    }
    if (!semReopenTarget || semReopenReason.trim().length < 5) return;
    setSemRows((prev) =>
      prev.map((r) =>
        r.id === semReopenTarget.id
          ? { ...r, status: "OPEN", lastUpdatedBy: adminId, reason: semReopenReason.trim() }
          : r
      )
    );
    setSemReopenTarget(null);
    setSemReopenReason("");
    showToast("Closed semester reopened with mandatory audit reason.");
  };

  const handleAddCalendarRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      showToast("Academic calendar overrides are disabled in Read-only Preview.", "err");
      return;
    }
    try {
      attendanceStore.addHolidayOrSpecialDay({
        adminId,
        actorRole: "admin",
        kind: calKind,
        date: calDate,
        title: calTitle,
        templateDayOfWeek: calTemplateDay,
      });
      setCalTitle("");
      showToast(
        `Added ${calKind === "HOLIDAY" ? "Holiday" : "Special Working Day"} on ${calDate}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Calendar update failed.", "err");
    }
  };

  if (isLiveSupabase) {
    if (liveLoading && !liveBundle) {
      return (
        <AppShell portal="admin" title="Admin Attendance Governance">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="admin" title="Admin Attendance Governance">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const liveSessions = liveBundle?.sessions ?? [];
    const liveRecords = liveBundle?.records ?? [];
    const liveBatches = liveBundle?.batches ?? [];
    const liveSemesters = liveBundle?.semesters ?? [];
    const liveOds = liveBundle?.odRequests ?? [];
    const liveStudents = liveBundle?.students ?? [];
    const liveCalendar = liveBundle?.calendar ?? {
      sundayHoliday: true,
      saturdayMode: "HOLIDAY" as const,
      holidays: [],
      specialWorkingDays: [],
    };
    const liveCorrections = liveBundle?.corrections ?? [];
    const liveTimetableRequests = liveBundle?.timetableChangeRequests ?? [];
    const liveTimetableLocks = liveBundle?.timetableLocks ?? [];
    const liveAuditLogs = liveBundle?.auditLogs ?? [];
    const pendingOds = liveOds.filter((o) => o.status === "PENDING");
    const pendingCorrections = liveCorrections.filter((c) => c.status === "PENDING");
    const pendingTimetableRequests = liveTimetableRequests.filter((r) => r.status === "PENDING");

    const liveDepts = Array.from(new Set(liveBatches.map((b) => b.department).filter(Boolean)));
    const liveSubjectCodes = Array.from(new Set(liveSessions.map((s) => s.subjectCode).filter(Boolean)));
    const filteredLiveSessions = liveSessions.filter((s) => {
      if (deptFilter !== "All" && s.department !== deptFilter) return false;
      if (batchFilter !== "All" && s.batchNo !== batchFilter) return false;
      if (subjectFilter !== "All" && s.subjectCode !== subjectFilter) return false;
      const lockState = resolveEffectiveAttendanceSessionLock(s);
      if (statusFilter === "LOCKED" && !lockState.effectiveLocked) return false;
      if (statusFilter === "UNLOCKED" && lockState.effectiveLocked) return false;
      if (dateFrom && s.sessionDate < dateFrom) return false;
      if (dateTo && s.sessionDate > dateTo) return false;
      return true;
    });
    const livePageSize = 15;
    const pagedLiveSessions = filteredLiveSessions.slice(
      (sessionsPage - 1) * livePageSize,
      sessionsPage * livePageSize
    );
    const pagedLiveAudits = liveAuditLogs.slice(
      (auditPage - 1) * livePageSize,
      auditPage * livePageSize
    );

    const liveBatchAnalytics = liveBatches.map((b) => {
      const bStudents = liveStudents.filter((st) => st.batchNo === b.batchNo);
      const bSessions = liveSessions.filter(
        (se) => se.batchNo === b.batchNo && se.status === "CONDUCTED"
      );
      const bSessionIds = new Set(bSessions.map((se) => se.id));
      const bRecords = liveRecords.filter((r) => bSessionIds.has(r.sessionId));
      const totalMarks = bRecords.length;
      const presentOrOd = bRecords.filter(
        (r) => r.markStatus === "PRESENT" || r.markStatus === "OD"
      ).length;
      const lockedCount = bSessions.filter(
        (se) => resolveEffectiveAttendanceSessionLock(se).effectiveLocked
      ).length;
      const avgPct = totalMarks > 0 ? Math.round((presentOrOd / totalMarks) * 1000) / 10 : 0;
      const lockPct =
        bSessions.length > 0 ? Math.round((lockedCount / bSessions.length) * 100) : 0;
      return {
        batchNo: b.batchNo,
        department: b.department,
        mentorCode: b.assignedMentorCode,
        studentsCount: bStudents.length,
        sessionsCount: bSessions.length,
        lockedCount,
        lockPct,
        avgPct,
      };
    });

    const filteredLiveOds =
      liveOdStatusFilter === "ALL"
        ? liveOds
        : liveOds.filter((o) => o.status === liveOdStatusFilter);

    const exportLiveCsvReport = () => {
      const header =
        "Batch,Department,Mentor,Students,ConductedSessions,LockedSessions,LockPct,AvgAttendancePct";
      const rows = liveBatchAnalytics.map(
        (r) =>
          `${r.batchNo},${r.department},${r.mentorCode},${r.studentsCount},${r.sessionsCount},${r.lockedCount},${r.lockPct}%,${r.avgPct}%`
      );
      const csv = [header, ...rows].join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "sgi-live-attendance-report.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast("Exported live attendance CSV report.");
    };

    const handleLiveAddCalendarRule = async (e: React.FormEvent) => {
      e.preventDefault();
      setLiveBusy(true);
      try {
        if (calKind === "HOLIDAY") {
          const targets = liveCalHolidayDates.length > 0 ? liveCalHolidayDates : calDate ? [calDate] : [];
          const count = await saveHolidayDatesBatchRpc({
            dates: targets,
            nameReason: calTitle,
            holidayType: "PLANNED_HOLIDAY",
            batchNo: liveCalBatch === "ALL" ? null : liveCalBatch,
            asAdmin: true,
          });
          setLiveCalHolidayDates([]);
          setCalTitle("");
          await reloadLive();
          showToast(`Saved ${count} holiday date(s) and audited in Supabase.`);
        } else {
          await adminUpsertLiveCalendarRuleRpc({
            ruleKind: "SPECIAL_WORKING",
            ruleDate: calDate,
            nameReason: calTitle,
            templateDay: calTemplateDay,
            batchNo: liveCalBatch === "ALL" ? null : liveCalBatch,
          });
          setCalTitle("");
          await reloadLive();
          showToast("Calendar day-order override saved and audited in Supabase.");
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to save calendar rule.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveDeleteCalendarRule = async (ruleId: string) => {
      setLiveBusy(true);
      try {
        await adminDeleteLiveCalendarRuleRpc(ruleId);
        await reloadLive();
        showToast("Calendar rule deleted and audited.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to remove calendar rule.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSaveCalendarSettings = async (e: React.FormEvent) => {
      e.preventDefault();
      setLiveBusy(true);
      try {
        await adminUpsertLiveCalendarSettingsRpc({
          sundayHoliday: liveCalendar.sundayHoliday,
          saturdayMode: liveSatMode,
          reason: liveSettingsReason || `Updated Saturday mode to ${liveSatMode}`,
        });
        setLiveSettingsReason("");
        await reloadLive();
        showToast("Updated Saturday working configuration in Supabase.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update calendar settings.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveCorrectionConfirm = async () => {
      if (!liveCorrDecisionTarget) return;
      if (liveCorrRemarks.trim().length < 5) {
        showToast("Provide mandatory Admin remarks (min 5 characters).", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await decideLiveAttendanceCorrectionRpc({
          correctionId: liveCorrDecisionTarget.id,
          decision: liveCorrDecisionTarget.decision,
          remarks: liveCorrRemarks.trim(),
        });
        const decision = liveCorrDecisionTarget.decision;
        setLiveCorrDecisionTarget(null);
        setLiveCorrRemarks("");
        await reloadLive();
        showToast(`Correction request ${decision.toLowerCase()} and audited in Supabase.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to decide correction.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveTimetableRequestConfirm = async () => {
      if (!liveTtDecisionTarget) return;
      if (liveTtRemarks.trim().length < 3) {
        showToast("Provide Admin review remarks (min 3 characters).", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await adminDecideWeeklyTimetableChangeRpc({
          requestId: liveTtDecisionTarget.id,
          decision: liveTtDecisionTarget.decision,
          remarks: liveTtRemarks.trim(),
        });
        const decision = liveTtDecisionTarget.decision;
        setLiveTtDecisionTarget(null);
        setLiveTtRemarks("");
        await reloadLive();
        showToast(`Weekly timetable edit request ${decision.toLowerCase()} and applied.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to decide timetable request.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSemStatusConfirm = async () => {
      if (!liveSemModal) return;
      if (liveSemReason.trim().length < 3) {
        showToast("Provide an audit reason (minimum 3 characters).", "err");
        return;
      }
      setLiveBusy(true);
      try {
        const updated = await updateSemesterStatusInDb(
          liveSemModal.sem,
          liveSemModal.nextStatus,
          liveSemReason.trim()
        );
        setLiveSemModal(null);
        setLiveSemReason("");
        await reloadLive();
        showToast(`Semester ${updated.semesterNo} (${updated.batchNo}) marked ${updated.status} manually.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update semester status.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveSessionLockConfirm = async () => {
      if (!liveLockModal) return;
      if (liveLockReason.trim().length < 5) {
        showToast("Provide an audit reason (minimum 5 characters) to lock or unlock this session.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        const updated = await adminSetLiveAttendanceSessionLockRpc({
          sessionId: liveLockModal.sessionId,
          locked: liveLockModal.nextLocked,
          reason: liveLockReason.trim(),
        });
        const target = liveLockModal;
        setLiveLockModal(null);
        setLiveLockReason("");
        await reloadLive();
        showToast(
          updated.locked
            ? `Session ${target.batchNo} ${formatDateDDMMYYYY(target.sessionDate)} P${target.periodNo} locked immediately by Admin.`
            : `Session ${target.batchNo} ${formatDateDDMMYYYY(target.sessionDate)} P${target.periodNo} unlocked by Admin (14-hour editing window opened).`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update session lock state.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const handleLiveOdDecision = async (odId: string, decision: "APPROVED" | "REJECTED") => {
      const rem = (liveOdRemarks[odId] ?? "").trim();
      if (decision === "REJECTED" && rem.length < 3) {
        showToast("Provide remarks (min 3 characters) when rejecting an OD request.", "err");
        return;
      }
      setLiveBusy(true);
      try {
        await decideLiveOdRequest({
          odId,
          decision,
          remarks: rem || (decision === "APPROVED" ? "Approved by Admin" : "Rejected by Admin"),
          reviewerIdentifier: session?.identifier ?? "ADMIN",
        });
        await reloadLive();
        showToast(`OD request ${decision.toLowerCase()} in Supabase.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to update OD request.", "err");
      } finally {
        setLiveBusy(false);
      }
    };

    const openLiveOdProof = async (odId: string, proofUrl: string | null) => {
      if (!proofUrl) return;
      const signed = await resolveLiveAttachmentSignedUrl(proofUrl, "sgi-attachments");
      if (!signed) {
        showToast("Unable to generate signed proof URL.", "err");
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
        portal="admin"
        title="Admin Attendance Governance"
        subtitle="Live Institutional Attendance Sessions, Batches & OD Oversight"
        breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Attendance" }]}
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
            <KpiCard label="Institutional Students" value={`${liveStudents.length}`} subtext="Active profiles" icon={CalendarDays} />
            <KpiCard label="Active Batches" value={`${liveBatches.length}`} subtext="Configured cohorts" icon={ClipboardCheck} />
            <KpiCard
              label="Attendance Sessions"
              value={`${liveSessions.length}`}
              subtext={`${liveSessions.filter((s) => resolveEffectiveAttendanceSessionLock(s).effectiveLocked).length} locked`}
              icon={Lock}
            />
            <KpiCard label="Pending OD Requests" value={`${pendingOds.length}`} subtext={`${liveOds.length} total OD requests`} badgeTone={pendingOds.length > 0 ? "warning" : "positive"} icon={CheckCircle2} />
          </section>

          <Card>
            <CardContent className="grid grid-cols-1 gap-2.5 p-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <select
                value={deptFilter}
                onChange={(e) => {
                  setDeptFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Departments</option>
                {liveDepts.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <select
                value={batchFilter}
                onChange={(e) => {
                  setBatchFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Batches</option>
                {liveBatches.map((b) => (
                  <option key={b.batchNo} value={b.batchNo}>{b.batchNo}</option>
                ))}
              </select>
              <select
                value={subjectFilter}
                onChange={(e) => {
                  setSubjectFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
              >
                <option value="All">All Subjects</option>
                {liveSubjectCodes.map((sc) => (
                  <option key={sc} value={sc}>{sc}</option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Lock States</option>
                <option value="LOCKED">Locked (Immediate / 14h)</option>
                <option value="UNLOCKED">Unlocked (&lt;14h)</option>
              </select>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setSessionsPage(1);
                }}
                className="h-8 text-xs"
                title="From Date"
              />
              <div className="flex gap-1.5">
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => {
                    setDateTo(e.target.value);
                    setSessionsPage(1);
                  }}
                  className="h-8 flex-1 text-xs"
                  title="To Date"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2 text-[11px]"
                  onClick={() => {
                    setDeptFilter("All");
                    setBatchFilter("All");
                    setSubjectFilter("All");
                    setStatusFilter("All");
                    setDateFrom("");
                    setDateTo("");
                    setSessionsPage(1);
                  }}
                >
                  Reset
                </Button>
              </div>
            </CardContent>
          </Card>

          <Tabs defaultValue="analytics">
            <TabsList className="flex-wrap">
              <TabsTrigger value="analytics">Overview &amp; Reports</TabsTrigger>
              <TabsTrigger value="sessions">Marked Sessions ({filteredLiveSessions.length})</TabsTrigger>
              <TabsTrigger value="od">OD Queue ({pendingOds.length} pending)</TabsTrigger>
              <TabsTrigger value="semesters">Semesters &amp; Manual Close ({liveSemesters.length})</TabsTrigger>
              <TabsTrigger value="corrections">
                Approvals &amp; Audit ({pendingCorrections.length + pendingTimetableRequests.length} pending)
              </TabsTrigger>
              <TabsTrigger value="calendar">Holidays &amp; Calendar</TabsTrigger>
              <TabsTrigger value="batches">Configured Batches ({liveBatches.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="analytics" className="mt-4 space-y-6">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                  <CardTitle className="text-base">
                    Batch Attendance Standing &amp; CSV Report
                  </CardTitle>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    onClick={exportLiveCsvReport}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV Report
                  </Button>
                </CardHeader>
                <CardContent className="space-y-5">
                  {liveBatchAnalytics.length === 0 ? (
                    <EmptyState
                      title="No active batches configured"
                      description="Create batches and record attendance sessions to view live institutional charts."
                    />
                  ) : (
                    <>
                      <div className="h-64 w-full min-w-0">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={liveBatchAnalytics} margin={{ top: 10, right: 20, left: -10, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                            <XAxis dataKey="batchNo" tick={{ fontSize: 12 }} />
                            <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                            <Tooltip />
                            <Bar dataKey="avgPct" name="Avg Attendance %" fill="var(--chart-1)" radius={[6, 6, 0, 0]} barSize={36} />
                            <Bar dataKey="lockPct" name="Locked Sessions %" fill="var(--primary)" radius={[6, 6, 0, 0]} barSize={36} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Batch</TableHead>
                            <TableHead>Dept</TableHead>
                            <TableHead>Mentor</TableHead>
                            <TableHead className="text-center">Students</TableHead>
                            <TableHead className="text-center">Conducted / Locked</TableHead>
                            <TableHead className="text-center">Avg Attendance %</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {liveBatchAnalytics.map((r) => (
                            <TableRow key={r.batchNo}>
                              <TableCell className="font-mono text-xs font-semibold text-primary">
                                {r.batchNo}
                              </TableCell>
                              <TableCell className="text-xs">{r.department}</TableCell>
                              <TableCell className="font-mono text-xs">{r.mentorCode}</TableCell>
                              <TableCell className="text-center font-mono text-xs">{r.studentsCount}</TableCell>
                              <TableCell className="text-center font-mono text-xs">
                                {r.sessionsCount} ({r.lockedCount} locked)
                              </TableCell>
                              <TableCell className="text-center">
                                <Badge variant={r.avgPct >= 75 ? "success" : "warning"} className="font-mono text-[10px]">
                                  {r.sessionsCount > 0 ? `${r.avgPct.toFixed(1)}%` : "Pending"}
                                </Badge>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="sessions" className="mt-4">
              {filteredLiveSessions.length === 0 ? (
                <EmptyState title="No attendance sessions match filters" description="Adjust filters or mark attendance sessions." />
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
                          <TableHead>Status &amp; 14h Auto-Lock</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedLiveSessions.map((s) => {
                          const lockState = resolveEffectiveAttendanceSessionLock(s);
                          const isSpecialDay =
                            s.status === "CANCELLED" || s.status === "HOLIDAY";
                          return (
                            <TableRow key={s.id}>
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
                                      ? s.unlockedBy
                                        ? `Re-locked · Previously unlocked by ${s.unlockedBy}`
                                        : "Admin unlock required for Mentor edits"
                                      : s.unlockedBy
                                        ? `${lockState.lockLabel} · Unlocked by ${s.unlockedBy}`
                                        : lockState.lockLabel}
                                  </p>
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                {!isSpecialDay &&
                                  (lockState.effectiveLocked ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-7 gap-1 text-[11px]"
                                      disabled={liveBusy}
                                      onClick={() => {
                                        setLiveLockReason("");
                                        setLiveLockModal({
                                          sessionId: s.id,
                                          batchNo: s.batchNo,
                                          semesterNo: s.semesterNo,
                                          sessionDate: s.sessionDate,
                                          periodNo: s.periodNo,
                                          subjectCode: s.subjectCode,
                                          nextLocked: false,
                                        });
                                      }}
                                    >
                                      <LockOpen className="h-3 w-3" />
                                      Unlock
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-7 gap-1 text-[11px]"
                                      disabled={liveBusy}
                                      onClick={() => {
                                        setLiveLockReason("");
                                        setLiveLockModal({
                                          sessionId: s.id,
                                          batchNo: s.batchNo,
                                          semesterNo: s.semesterNo,
                                          sessionDate: s.sessionDate,
                                          periodNo: s.periodNo,
                                          subjectCode: s.subjectCode,
                                          nextLocked: true,
                                        });
                                      }}
                                    >
                                      <Lock className="h-3 w-3" />
                                      Lock Now
                                    </Button>
                                  ))}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                    <Pagination
                      page={sessionsPage}
                      pageSize={livePageSize}
                      totalItems={filteredLiveSessions.length}
                      onPageChange={setSessionsPage}
                    />
                  </CardContent>
                </Card>
              )}
            </TabsContent>

            <TabsContent value="od" className="mt-4 space-y-3">
              <div className="flex flex-wrap gap-1.5">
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
                <EmptyState title="No OD requests matching filter" description="Institutional OD applications appear here for review." />
              ) : (
                filteredLiveOds.map((od) => (
                  <Card key={od.id}>
                    <CardContent className="space-y-2.5 p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-primary">{od.rollNo}</span>
                          <span className="font-semibold">{od.studentName}</span>
                          <Badge variant={od.status === "APPROVED" ? "success" : od.status === "REJECTED" ? "destructive" : "warning"}>
                            {od.status}
                          </Badge>
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatDateDDMMYYYY(od.fromDate)} → {formatDateDDMMYYYY(od.toDate)} · {od.sessionScope}
                        </span>
                      </div>
                      <p><strong>{od.category}:</strong> {od.reason}</p>
                      {od.proofUrl && (
                        <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => void openLiveOdProof(od.id, od.proofUrl)}>
                          Preview / Download Proof
                        </Button>
                      )}
                      {od.status === "PENDING" && (
                        <div className="flex flex-col gap-2 border-t border-border pt-2 sm:flex-row">
                          <Input
                            value={liveOdRemarks[od.id] ?? ""}
                            onChange={(e) => setLiveOdRemarks((p) => ({ ...p, [od.id]: e.target.value }))}
                            placeholder="Admin review remarks..."
                            className="h-8 flex-1 text-xs"
                          />
                          <Button type="button" size="sm" disabled={liveBusy} onClick={() => void handleLiveOdDecision(od.id, "APPROVED")} className="h-8 text-xs">Approve</Button>
                          <Button type="button" size="sm" variant="destructive" disabled={liveBusy} onClick={() => void handleLiveOdDecision(od.id, "REJECTED")} className="h-8 text-xs">Reject</Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            <TabsContent value="semesters" className="mt-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Manual Semester Lifecycle Controls ({liveSemesters.length})
                  </CardTitle>
                  <p className="text-[11px] text-muted-foreground">
                    Tentative end dates are informational only — semesters stay OPEN until Admin manually closes or locks them. Opening a semester sets it as that batch&apos;s active displayed semester.
                  </p>
                </CardHeader>
                <CardContent className="pt-2">
                  {liveSemesters.length === 0 ? (
                    <EmptyState
                      title="No semesters provisioned"
                      description="Provision semesters under Admin Academics & Rules to manage manual open/close lifecycle here."
                    />
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Academic Year</TableHead>
                          <TableHead>Batch &amp; Semester</TableHead>
                          <TableHead>Start → Tentative End</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Manual Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {liveSemesters.map((s) => (
                          <TableRow key={s.id}>
                            <TableCell className="text-xs">{s.academicYearLabel}</TableCell>
                            <TableCell className="font-mono text-xs font-semibold">
                              {s.batchNo} · Sem {s.semesterNo} ({s.department})
                            </TableCell>
                            <TableCell className="font-mono text-[11px] text-muted-foreground">
                              {formatDateDDMMYYYY(s.startDate)} → {formatDateDDMMYYYY(s.endDate)} (Tentative)
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  s.status === "OPEN"
                                    ? "success"
                                    : s.status === "CLOSED"
                                      ? "secondary"
                                      : "destructive"
                                }
                                className="text-[10px]"
                              >
                                {s.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="space-x-1 text-right">
                              {s.status !== "OPEN" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={liveBusy}
                                  className="h-7 gap-1 px-2 text-xs"
                                  onClick={() => {
                                    setLiveSemReason("");
                                    setLiveSemModal({ sem: s, nextStatus: "OPEN" });
                                  }}
                                >
                                  <LockOpen className="h-3 w-3" />
                                  Open / Reopen
                                </Button>
                              )}
                              {s.status === "OPEN" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  disabled={liveBusy}
                                  className="h-7 px-2 text-xs"
                                  onClick={() => {
                                    setLiveSemReason("");
                                    setLiveSemModal({ sem: s, nextStatus: "CLOSED" });
                                  }}
                                >
                                  Close Semester
                                </Button>
                              )}
                              {s.status !== "LOCKED" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={liveBusy}
                                  className="h-7 gap-1 px-2 text-xs"
                                  onClick={() => {
                                    setLiveSemReason("");
                                    setLiveSemModal({ sem: s, nextStatus: "LOCKED" });
                                  }}
                                >
                                  <Lock className="h-3 w-3" />
                                  Lock
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="corrections" className="mt-4 space-y-6">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Weekly Timetable Edit Requests ({liveTimetableRequests.length} total · {pendingTimetableRequests.length} pending)
                  </CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Weekly timetables are finalized once per semester ({liveTimetableLocks.filter((l) => l.isLocked).length} locked). Subsequent Mentor slot changes require Admin approval here.
                  </p>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  {liveTimetableRequests.length === 0 ? (
                    <p className="text-muted-foreground">No weekly timetable change requests submitted yet.</p>
                  ) : (
                    liveTimetableRequests.map((req) => (
                      <div
                        key={req.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5 sm:flex-row sm:items-center"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-primary">
                              {req.batchNo} · Sem {req.semesterNo} · {req.dayOfWeek} H{req.periodNo}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {req.actionType}
                            </Badge>
                            <Badge
                              variant={
                                req.status === "APPROVED"
                                  ? "success"
                                  : req.status === "PENDING"
                                    ? "warning"
                                    : "destructive"
                              }
                              className="text-[10px]"
                            >
                              {req.status}
                            </Badge>
                          </div>
                          <div className="text-muted-foreground">
                            {req.subjectCode} ({req.subjectName || "Slot Removal"})
                            {req.facultyName ? ` · Faculty: ${req.facultyName}` : ""}
                            {req.room ? ` · Room: ${req.room}` : ""}
                          </div>
                          <div>
                            <strong>Mentor Reason ({req.requestedByIdentifier}):</strong> {req.reason}
                          </div>
                          {req.adminRemarks && (
                            <div className="text-muted-foreground">
                              <strong>Admin Decision ({req.reviewedByIdentifier}):</strong> {req.adminRemarks}
                            </div>
                          )}
                        </div>
                        {req.status === "PENDING" && (
                          <div className="flex shrink-0 gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              className="h-8 text-xs"
                              disabled={liveBusy}
                              onClick={() => {
                                setLiveTtRemarks("");
                                setLiveTtDecisionTarget({ id: req.id, decision: "REJECTED" });
                              }}
                            >
                              Reject
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={liveBusy}
                              onClick={() => {
                                setLiveTtRemarks("Verified and approved weekly timetable update.");
                                setLiveTtDecisionTarget({ id: req.id, decision: "APPROVED" });
                              }}
                            >
                              Approve &amp; Apply
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Attendance Correction Requests ({liveCorrections.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  {liveCorrections.length === 0 ? (
                    <p className="text-muted-foreground">No attendance correction requests submitted yet.</p>
                  ) : (
                    liveCorrections.map((corr) => (
                      <div
                        key={corr.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5 sm:flex-row sm:items-center"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-primary">{corr.studentRoll}</span>
                            <span className="font-semibold text-foreground">{corr.studentName}</span>
                            <Badge
                              variant={
                                corr.status === "APPROVED"
                                  ? "success"
                                  : corr.status === "PENDING"
                                    ? "warning"
                                    : "destructive"
                              }
                              className="text-[10px]"
                            >
                              {corr.status}
                            </Badge>
                          </div>
                          <div className="text-muted-foreground">
                            {corr.batchNo} · {formatDateDDMMYYYY(corr.sessionDate)} · P{corr.periodNo} ({corr.subjectCode}):{" "}
                            <strong>{corr.previousStatus} → {corr.requestedStatus}</strong>
                          </div>
                          <div>
                            <strong>Mentor Reason ({corr.requestedByIdentifier}):</strong> {corr.reason}
                          </div>
                          {corr.adminRemarks && (
                            <div className="text-muted-foreground">
                              <strong>Admin Decision ({corr.reviewedByIdentifier}):</strong> {corr.adminRemarks}
                            </div>
                          )}
                        </div>
                        {corr.status === "PENDING" && (
                          <div className="flex shrink-0 gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              className="h-8 text-xs"
                              disabled={liveBusy}
                              onClick={() => {
                                setLiveCorrRemarks("");
                                setLiveCorrDecisionTarget({ id: corr.id, decision: "REJECTED" });
                              }}
                            >
                              Reject
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={liveBusy}
                              onClick={() => {
                                setLiveCorrRemarks("Verified and approved attendance correction.");
                                setLiveCorrDecisionTarget({ id: corr.id, decision: "APPROVED" });
                              }}
                            >
                              Approve &amp; Apply
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Institutional Attendance Audit Trail ({liveAuditLogs.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  {pagedLiveAudits.length === 0 ? (
                    <p className="text-muted-foreground">No attendance audit entries recorded yet.</p>
                  ) : (
                    <>
                      {pagedLiveAudits.map((a) => (
                        <div key={a.id} className="rounded-lg border border-border bg-muted/20 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-primary">
                              {a.action} · {a.actorIdentifier} ({a.actorRole})
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {formatDateTime12h(a.createdAt)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-muted-foreground">
                            {a.entityType} ({a.entityId}) — {a.reason}
                          </div>
                        </div>
                      ))}
                      <Pagination
                        page={auditPage}
                        pageSize={livePageSize}
                        totalItems={liveAuditLogs.length}
                        onPageChange={setAuditPage}
                      />
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="calendar" className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
              <Card className="lg:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Configure Holiday / Special Working Day
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-xs">
                  <form onSubmit={handleLiveAddCalendarRule} className="space-y-3">
                    <div>
                      <Label className="text-xs">Rule Type</Label>
                      <select
                        value={calKind}
                        onChange={(e) => setCalKind(e.target.value as "HOLIDAY" | "SPECIAL_WORKING")}
                        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                      >
                        <option value="HOLIDAY">Planned / Special Holiday (Blocks marking)</option>
                        <option value="SPECIAL_WORKING">Working Day / Day-Order Override (Follow Mon–Sat timetable)</option>
                      </select>
                    </div>
                    {calKind === "HOLIDAY" ? (
                      <div className="space-y-3">
                        <div>
                          <Label className="text-xs">Select Holiday Date(s) on Calendar *</Label>
                          <div className="mt-1">
                            <HolidayMultiDateCalendarPicker
                              selectedDates={liveCalHolidayDates}
                              onChangeSelectedDates={setLiveCalHolidayDates}
                              existingHolidays={liveCalendar.holidays}
                            />
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs">Scope Batch</Label>
                          <select
                            value={liveCalBatch}
                            onChange={(e) => setLiveCalBatch(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="ALL">All Batches</option>
                            {liveBatches.map((b) => (
                              <option key={b.batchNo} value={b.batchNo}>
                                {b.batchNo}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Date *</Label>
                          <Input
                            type="date"
                            value={calDate}
                            onChange={(e) => setCalDate(e.target.value)}
                            className="mt-1 h-9 text-xs"
                            required
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Scope Batch</Label>
                          <select
                            value={liveCalBatch}
                            onChange={(e) => setLiveCalBatch(e.target.value)}
                            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="ALL">All Batches</option>
                            {liveBatches.map((b) => (
                              <option key={b.batchNo} value={b.batchNo}>
                                {b.batchNo}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                    {calKind === "SPECIAL_WORKING" && (
                      <div>
                        <Label className="text-xs">Timetable Day Order</Label>
                        <select
                          value={calTemplateDay}
                          onChange={(e) => setCalTemplateDay(e.target.value as any)}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                        >
                          {(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const).map((d) => (
                            <option key={d} value={d}>{d} Order</option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <Label className="text-xs">Holiday / Special Day Description *</Label>
                      <Input
                        value={calTitle}
                        onChange={(e) => setCalTitle(e.target.value)}
                        placeholder="e.g. Pongal Holiday / Compensatory Day"
                        className="mt-1 h-9 text-xs"
                        required
                      />
                    </div>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={liveBusy || (calKind === "HOLIDAY" && liveCalHolidayDates.length === 0)}
                      className="w-full text-xs"
                    >
                      {liveBusy
                        ? "Saving..."
                        : calKind === "HOLIDAY"
                          ? `Save Selected Holidays (${liveCalHolidayDates.length})`
                          : "Save Calendar Rule"}
                    </Button>
                  </form>

                  <form onSubmit={handleLiveSaveCalendarSettings} className="space-y-2.5 border-t border-border pt-3">
                    <div className="font-semibold text-foreground">
                      Weekend Configuration (Current Saturday: {liveCalendar.saturdayMode})
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={liveSatMode}
                        onChange={(e) => setLiveSatMode(e.target.value as "HOLIDAY" | "WORKING")}
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                      >
                        <option value="HOLIDAY">Saturday: HOLIDAY</option>
                        <option value="WORKING">Saturday: WORKING</option>
                      </select>
                      <Input
                        value={liveSettingsReason}
                        onChange={(e) => setLiveSettingsReason(e.target.value)}
                        placeholder="Audit reason..."
                        className="h-8 text-xs"
                      />
                    </div>
                    <Button type="submit" size="sm" variant="outline" disabled={liveBusy} className="w-full text-xs">
                      Save Weekend Policy
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="lg:col-span-7">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Configured Holidays ({liveCalendar.holidays.length}) &amp; Special Working Days ({liveCalendar.specialWorkingDays.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-xs">
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">Holidays</div>
                    {liveCalendar.holidays.length === 0 ? (
                      <p className="text-muted-foreground">No holidays configured yet.</p>
                    ) : (
                      liveCalendar.holidays.map((h) => (
                        <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                          <div>
                            <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(h.date)}</span> — {h.name}{" "}
                            <span className="text-[11px] text-muted-foreground">
                              ({h.batchCodes?.[0] ?? "All Batches"})
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={liveBusy}
                              onClick={() => {
                                setCalKind("SPECIAL_WORKING");
                                setCalDate(h.date);
                                setLiveCalBatch(h.batchCodes?.[0] ?? "ALL");
                                setCalTitle(`Converted ${h.name} to working day`);
                              }}
                              className="h-6 px-2 text-[10px]"
                            >
                              Convert to Working Day
                            </Button>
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
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">Special Working Days</div>
                    {liveCalendar.specialWorkingDays.length === 0 ? (
                      <p className="text-muted-foreground">No special working days configured yet.</p>
                    ) : (
                      liveCalendar.specialWorkingDays.map((sw) => (
                        <div key={sw.id} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                          <div>
                            <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(sw.date)}</span> — {sw.reason}{" "}
                            <Badge variant="secondary" className="ml-1 text-[10px]">
                              {sw.templateDayOfWeek} Order
                            </Badge>
                          </div>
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
                        </div>
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="batches" className="mt-4">
              {liveBatches.length === 0 ? (
                <EmptyState title="No batches configured" description="Batches created under Admin Users will appear here." />
              ) : (
                <Card>
                  <CardContent className="pt-4">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Batch</TableHead>
                          <TableHead>Department</TableHead>
                          <TableHead>AY / Semester</TableHead>
                          <TableHead>Mentor</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {liveBatches.map((b) => (
                          <TableRow key={`${b.batchNo}-${b.semesterNo}`}>
                            <TableCell className="font-mono text-xs font-semibold">{b.batchNo}</TableCell>
                            <TableCell className="text-xs">{b.department}</TableCell>
                            <TableCell className="text-xs">{b.academicYear} · Sem {b.semesterNo}</TableCell>
                            <TableCell className="font-mono text-xs">{b.assignedMentorCode}</TableCell>
                            <TableCell><Badge variant="outline" className="text-[10px]">{b.status}</Badge></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          </Tabs>
          <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
          <Dialog
            open={Boolean(liveSemModal)}
            onOpenChange={(open) => !open && setLiveSemModal(null)}
            title={
              liveSemModal
                ? `Confirm Manual Semester ${liveSemModal.nextStatus}`
                : "Update Semester"
            }
            footer={
              <>
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveSemModal(null)}>
                  Cancel
                </Button>
                <Button type="button" size="sm" disabled={liveBusy} onClick={() => void handleLiveSemStatusConfirm()}>
                  {liveBusy ? "Updating..." : "Confirm Change"}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                Change <strong className="font-mono text-foreground">{liveSemModal?.sem.batchNo} Sem {liveSemModal?.sem.semesterNo}</strong> from {liveSemModal?.sem.status} to{" "}
                <strong className="text-foreground">{liveSemModal?.nextStatus}</strong>.
              </p>
              <p className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-[11px] text-muted-foreground">
                Tentative End Date: <strong className="font-mono text-foreground">{formatDateDDMMYYYY(liveSemModal?.sem.endDate)}</strong>. Manual closure takes effect immediately without waiting for the tentative end date.
              </p>
              <div className="space-y-1">
                <Label htmlFor="live-sem-reason" className="text-xs">
                  Mandatory Governance Reason *
                </Label>
                <Input
                  id="live-sem-reason"
                  value={liveSemReason}
                  onChange={(e) => setLiveSemReason(e.target.value)}
                  placeholder="e.g. Semester completed after end-sem exams..."
                />
              </div>
            </div>
          </Dialog>
          <Dialog
            open={Boolean(liveLockModal)}
            onOpenChange={(open) => !open && setLiveLockModal(null)}
            title={
              liveLockModal
                ? liveLockModal.nextLocked
                  ? "Lock Attendance Session Immediately"
                  : "Unlock Attendance Session (Admin Only)"
                : "Update Session Lock"
            }
            footer={
              <>
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveLockModal(null)}>
                  Cancel
                </Button>
                <Button type="button" size="sm" disabled={liveBusy} onClick={() => void handleLiveSessionLockConfirm()}>
                  {liveBusy ? "Updating..." : liveLockModal?.nextLocked ? "Confirm Lock" : "Confirm Unlock"}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                {liveLockModal?.nextLocked ? "Immediately lock" : "Unlock"}{" "}
                <strong className="font-mono text-foreground">
                  {liveLockModal?.batchNo} · Sem {liveLockModal?.semesterNo} · {formatDateDDMMYYYY(liveLockModal?.sessionDate)} · P{liveLockModal?.periodNo} ({liveLockModal?.subjectCode})
                </strong>
                .
              </p>
              <p className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-[11px] text-muted-foreground">
                {liveLockModal?.nextLocked
                  ? "Once locked, Mentors can no longer edit this session until an Admin unlocks it."
                  : "Unlocking re-opens this session for the assigned Mentor and starts a fresh 14-hour auto-lock timer."}
              </p>
              <div className="space-y-1">
                <Label htmlFor="live-att-lock-reason" className="text-xs">
                  Mandatory Governance Reason (min 5 characters) *
                </Label>
                <Input
                  id="live-att-lock-reason"
                  value={liveLockReason}
                  onChange={(e) => setLiveLockReason(e.target.value)}
                  placeholder="e.g. Mentor requested correction for late OD verification..."
                />
              </div>
            </div>
          </Dialog>
          <Dialog
            open={Boolean(liveTtDecisionTarget)}
            onOpenChange={(open) => !open && setLiveTtDecisionTarget(null)}
            title={
              liveTtDecisionTarget
                ? `Confirm Weekly Timetable Request (${liveTtDecisionTarget.decision})`
                : "Review Weekly Timetable Edit Request"
            }
            footer={
              <>
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveTtDecisionTarget(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={liveTtDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"}
                  disabled={liveBusy}
                  onClick={() => void handleLiveTimetableRequestConfirm()}
                >
                  {liveBusy ? "Applying..." : "Confirm Decision"}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                Approving updates the locked semester weekly timetable in Supabase atomically and records an immutable audit trail entry.
              </p>
              <div className="space-y-1">
                <Label htmlFor="live-tt-remarks" className="text-xs">
                  Admin Remarks *
                </Label>
                <Input
                  id="live-tt-remarks"
                  value={liveTtRemarks}
                  onChange={(e) => setLiveTtRemarks(e.target.value)}
                  placeholder="Verified and approved weekly timetable update..."
                  className="h-9 text-xs"
                />
              </div>
            </div>
          </Dialog>
          <Dialog
            open={Boolean(liveCorrDecisionTarget)}
            onOpenChange={(open) => !open && setLiveCorrDecisionTarget(null)}
            title={
              liveCorrDecisionTarget
                ? `Confirm Correction ${liveCorrDecisionTarget.decision}`
                : "Review Attendance Correction"
            }
            footer={
              <>
                <Button type="button" variant="outline" size="sm" disabled={liveBusy} onClick={() => setLiveCorrDecisionTarget(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={liveCorrDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"}
                  disabled={liveBusy}
                  onClick={() => void handleLiveCorrectionConfirm()}
                >
                  {liveBusy ? "Applying..." : "Confirm Decision"}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                Approving updates the attendance record while preserving the original marked status in{" "}
                <code>attendance_records.original_status</code> and recording an immutable audit entry.
              </p>
              <div className="space-y-1">
                <Label htmlFor="live-corr-remarks" className="text-xs">
                  Mandatory Admin Remarks (min 5 characters) *
                </Label>
                <Input
                  id="live-corr-remarks"
                  value={liveCorrRemarks}
                  onChange={(e) => setLiveCorrRemarks(e.target.value)}
                  placeholder="Enter verified justification..."
                />
              </div>
            </div>
          </Dialog>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="admin"
      title="Admin Attendance Governance"
      subtitle="Institutional Monitoring, Missing Sessions, Corrections, Audited Reopens & CSV Reports"
      breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Attendance" }]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Admin Attendance Governance" />
        )}
        <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/8 px-4 py-3 text-xs text-foreground">
          <ShieldAlert className="h-4 w-4 shrink-0 text-primary" />
          <span>
            Admin attendance controls enforce mandatory audit reasons on session reopening and
            exceptional corrections without overwriting history.
          </span>
        </div>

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

        {/* Institutional Filter Bar */}
        <Card>
          <CardContent className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
            <div>
              <Label className="text-[11px]">Department</Label>
              <select
                value={deptFilter}
                onChange={(e) => {
                  setDeptFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Departments</option>
                <option value="CSE">CSE</option>
                <option value="ECE">ECE</option>
              </select>
            </div>
            <div>
              <Label className="text-[11px]">Batch</Label>
              <select
                value={batchFilter}
                onChange={(e) => {
                  setBatchFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                <option value="All">All Batches</option>
                {attState.batches.map((b) => (
                  <option key={b.batchCode} value={b.batchCode}>
                    {b.batchCode}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-[11px]">Mentor</Label>
              <select
                value={mentorFilter}
                onChange={(e) => {
                  setMentorFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Mentors</option>
                {distinctMentors.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name} ({id})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-[11px]">Subject</Label>
              <select
                value={subjectFilter}
                onChange={(e) => {
                  setSubjectFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All Subjects</option>
                {distinctSubjects.map(([code, name]) => (
                  <option key={code} value={code}>
                    {code} · {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-[11px]">Session Status</Label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setSessionsPage(1);
                }}
                className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="All">All States</option>
                <option value="Awaiting Attendance">Awaiting Attendance</option>
                <option value="In Progress">In Progress</option>
                <option value="Submitted">Submitted</option>
                <option value="Closed">Closed</option>
                <option value="Cancelled">Cancelled</option>
              </select>
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <Label className="text-[11px]">From</Label>
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="mt-1 h-8 text-[11px]"
                />
              </div>
              <div className="flex-1">
                <Label className="text-[11px]">To</Label>
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="mt-1 h-8 text-[11px]"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard
            label="Marking Completion"
            value={`${overallCompletionPct}%`}
            subtext={`${filteredSessions.length} tracked sessions`}
            badgeTone="positive"
            icon={ClipboardCheck}
          />
          <KpiCard
            label="Missing / Awaiting"
            value={`${missingSessions.length}`}
            subtext="Requires mentor submission"
            badgeTone={missingSessions.length > 0 ? "warning" : "positive"}
            icon={AlertTriangle}
          />
          <KpiCard
            label="Closed / Reopened"
            value={`${closedCount} / ${reopenedCount}`}
            subtext="Locked & audited sessions"
            icon={Lock}
          />
          <KpiCard
            label="Approved OD Credits"
            value={`${totalApprovedOds}`}
            subtext="Institutional verified ODs"
            icon={CheckCircle2}
          />
          <KpiCard
            label="Pending Corrections"
            value={`${pendingCorrections.length}`}
            subtext="Awaiting admin approval"
            badgeTone={pendingCorrections.length > 0 ? "warning" : "neutral"}
            icon={History}
          />
        </section>

        <Tabs defaultValue="analytics">
          <TabsList className="flex-wrap">
            <TabsTrigger value="analytics">Overview &amp; Reports</TabsTrigger>
            <TabsTrigger value="sessions">Sessions &amp; Lifecycle</TabsTrigger>
            <TabsTrigger value="od-oversight">
              OD Oversight ({attState.odRequests.length})
            </TabsTrigger>
            <TabsTrigger value="corrections">
              Corrections &amp; Audit ({pendingCorrections.length})
            </TabsTrigger>
            <TabsTrigger value="calendar">Holidays &amp; Special Days</TabsTrigger>
          </TabsList>

          {/* TAB 1: Department / Batch Overview & CSV Report */}
          <TabsContent value="analytics" className="space-y-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-base">
                  Department &amp; Batch Attendance Standing
                </CardTitle>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs"
                  onClick={exportCsvReport}
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV Report
                </Button>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={batchSummary} margin={{ top: 10, right: 20, left: -10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="batchCode" tick={{ fontSize: 12 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Bar dataKey="avgPct" name="Avg Attendance %" fill="var(--chart-1)" radius={[6, 6, 0, 0]} barSize={42} />
                      <Bar dataKey="completionPct" name="Marking Completion %" fill="var(--primary)" radius={[6, 6, 0, 0]} barSize={42} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Batch</TableHead>
                      <TableHead>Dept</TableHead>
                      <TableHead>Mentor</TableHead>
                      <TableHead className="text-center">Students</TableHead>
                      <TableHead className="text-center">Completion</TableHead>
                      <TableHead className="text-center">Half-Day Units</TableHead>
                      <TableHead className="text-center">OD Half-Days</TableHead>
                      <TableHead className="text-center">Half-Day Avg %</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {batchSummary.map((r) => (
                      <TableRow key={r.batchCode}>
                        <TableCell className="font-mono text-xs font-semibold text-primary">
                          {r.batchCode}
                        </TableCell>
                        <TableCell className="text-xs">{r.department}</TableCell>
                        <TableCell className="text-xs">{r.mentorName}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{r.studentsCount}</TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          {r.completedCount}/{r.totalSessions} ({r.completionPct}%)
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs">{r.halfDayUnits}</TableCell>
                        <TableCell className="text-center font-mono text-xs">{r.odCredits}</TableCell>
                        <TableCell className="text-center">
                          <Badge variant={r.avgPct >= 80 ? "success" : "warning"} className="font-mono">
                            {r.avgPct.toFixed(1)}%
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            {missingSessions.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-base text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-4 w-4" />
                    Missing / Incomplete Attendance Sessions ({missingSessions.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-0 pb-2">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Batch</TableHead>
                        <TableHead>Date &amp; Period</TableHead>
                        <TableHead>Subject</TableHead>
                        <TableHead className="text-center">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {missingSessions.map((ms) => (
                        <TableRow key={ms.id}>
                          <TableCell className="font-mono text-xs font-semibold">
                            {ms.batchCode}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {formatDateDDMMYYYY(ms.date)} · {ms.periodCode}
                          </TableCell>
                          <TableCell className="text-xs">
                            {ms.subjectCode} · {ms.subjectName}
                          </TableCell>
                          <TableCell className="text-center">
                            <SessionStatusBadge status={ms.status} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* TAB 2: Session Lock Governance & Batch Semester Lifecycle */}
          <TabsContent value="sessions" className="space-y-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Attendance Sessions Management (Paginated — {filteredSessions.length} Total)
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Session ID</TableHead>
                      <TableHead>Batch / Date / Period</TableHead>
                      <TableHead>Subject</TableHead>
                      <TableHead className="text-center">Status</TableHead>
                      <TableHead className="text-center">Admin Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pagedSessions.map((sess) => (
                      <TableRow key={sess.id}>
                        <TableCell className="font-mono text-[11px] text-primary">
                          {sess.id}
                        </TableCell>
                        <TableCell className="text-xs">
                          <span className="font-mono font-semibold">{sess.batchCode}</span> ·{" "}
                          {formatDateDDMMYYYY(sess.date)} · <strong>{sess.periodCode}</strong>
                        </TableCell>
                        <TableCell className="text-xs">
                          {sess.subjectCode} · {sess.subjectName}
                        </TableCell>
                        <TableCell className="text-center">
                          <SessionStatusBadge status={sess.status} />
                        </TableCell>
                        <TableCell className="text-center">
                          {sess.status === "Closed" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 gap-1 text-[11px]"
                              onClick={() => {
                                setSessionLockReason("");
                                setSessionLockTarget({ sess, targetStatus: "Submitted" });
                              }}
                            >
                              <LockOpen className="h-3 w-3" />
                              Reopen Session
                            </Button>
                          ) : sess.status === "Submitted" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 text-[11px]"
                              onClick={() => {
                                setSessionLockReason("");
                                setSessionLockTarget({ sess, targetStatus: "Closed" });
                              }}
                            >
                              Close Session
                            </Button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Pagination
                  page={sessionsPage}
                  pageSize={pageSize}
                  totalItems={filteredSessions.length}
                  onPageChange={setSessionsPage}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Batch Semester Attendance Status (OPEN / CLOSED / LOCKED)
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Batch</TableHead>
                      <TableHead>Dept</TableHead>
                      <TableHead className="text-center">Semester</TableHead>
                      <TableHead className="text-center">State</TableHead>
                      <TableHead>Updated By</TableHead>
                      <TableHead className="text-center">Governance Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {semRows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-mono text-xs font-semibold">
                          {row.batchCode}
                        </TableCell>
                        <TableCell className="text-xs">{row.department}</TableCell>
                        <TableCell className="text-center font-mono text-xs">
                          Sem {row.semesterNumber}
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge
                            variant={
                              row.status === "OPEN"
                                ? "success"
                                : row.status === "CLOSED"
                                  ? "default"
                                  : "outline"
                            }
                          >
                            {row.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {row.lastUpdatedBy}
                        </TableCell>
                        <TableCell className="text-center">
                          {row.status === "CLOSED" && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 gap-1 text-xs"
                              onClick={() => setSemReopenTarget(row)}
                            >
                              <LockOpen className="h-3 w-3" />
                              Reopen
                            </Button>
                          )}
                          {row.status === "OPEN" && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => handleSemClose(row.id)}
                            >
                              Close Semester
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB: Institutional OD Oversight & Proof Retention Monitor */}
          <TabsContent value="od-oversight" className="space-y-4">
            {(() => {
              const batchLookup = new Map(
                attState.batches.map((b) => [b.batchCode, b])
              );
              const filteredAdminOds = attState.odRequests.filter((od) => {
                const batch = batchLookup.get(od.batchCode);
                if (odAdminYear !== "All" && batch?.academicYear !== odAdminYear) return false;
                if (
                  odAdminSem !== "All" &&
                  String(batch?.semesterNumber ?? "") !== odAdminSem
                ) {
                  return false;
                }
                if (odAdminDept !== "All" && batch?.department !== odAdminDept) return false;
                if (odAdminBatch !== "All" && od.batchCode !== odAdminBatch) return false;
                if (odAdminLevel !== "All" && od.activityLevel !== odAdminLevel) return false;
                if (
                  odAdminCategory !== "All" &&
                  od.activityCategory !== odAdminCategory
                ) {
                  return false;
                }
                if (odAdminStatus !== "All" && od.status !== odAdminStatus) return false;
                if (odAdminDateFrom && od.dateTo < odAdminDateFrom) return false;
                if (odAdminDateTo && od.dateFrom > odAdminDateTo) return false;
                if (odAdminQuery.trim()) {
                  const q = odAdminQuery.trim().toLowerCase();
                  const hit =
                    od.id.toLowerCase().includes(q) ||
                    od.studentName.toLowerCase().includes(q) ||
                    od.studentRoll.toLowerCase().includes(q) ||
                    od.eventTitle.toLowerCase().includes(q) ||
                    od.organizerName.toLowerCase().includes(q);
                  if (!hit) return false;
                }
                return true;
              });

              const purgedCount = attState.odRequests.filter((o) => o.proofDeletedAt).length;
              const pendingOdsCount = attState.odRequests.filter(
                (o) => o.status === "PENDING"
              ).length;
              const cancelledOdsCount = attState.odRequests.filter(
                (o) => o.status === "CANCELLED"
              ).length;

              return (
                <>
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <div className="rounded-xl border border-border bg-card p-3 text-xs">
                      <div className="text-muted-foreground">Pending Mentor Review</div>
                      <div className="mt-1 font-mono text-lg font-bold text-foreground">
                        {pendingOdsCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-3 text-xs">
                      <div className="text-muted-foreground">Approved ODs</div>
                      <div className="mt-1 font-mono text-lg font-bold text-emerald-600 dark:text-emerald-400">
                        {totalApprovedOds}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-3 text-xs">
                      <div className="text-muted-foreground">Cancelled / Audited</div>
                      <div className="mt-1 font-mono text-lg font-bold text-destructive">
                        {cancelledOdsCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-3 text-xs">
                      <div className="text-muted-foreground">Proofs Purged (4-Day Rule)</div>
                      <div className="mt-1 font-mono text-lg font-bold text-foreground">
                        {purgedCount}
                      </div>
                    </div>
                  </div>

                  <Card>
                    <CardHeader className="space-y-3 pb-3">
                      <CardTitle className="text-base">
                        Institutional OD Oversight ({filteredAdminOds.length})
                      </CardTitle>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                        <Input
                          value={odAdminQuery}
                          onChange={(e) => setOdAdminQuery(e.target.value)}
                          placeholder="Search OD ID, roll, event, organizer..."
                          className="h-8 text-xs"
                        />
                        <select
                          value={odAdminYear}
                          onChange={(e) => setOdAdminYear(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Academic Years</option>
                          {attState.academicYears.map((y) => (
                            <option key={y} value={y}>
                              {y}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odAdminSem}
                          onChange={(e) => setOdAdminSem(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Semesters</option>
                          {attState.semesters.map((s) => (
                            <option key={s} value={String(s)}>
                              Semester {s}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odAdminDept}
                          onChange={(e) => setOdAdminDept(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Departments</option>
                          {Array.from(new Set(attState.batches.map((b) => b.department))).map(
                            (d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            )
                          )}
                        </select>
                        <select
                          value={odAdminBatch}
                          onChange={(e) => setOdAdminBatch(e.target.value)}
                          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                        >
                          <option value="All">All Batches</option>
                          {attState.batches.map((b) => (
                            <option key={b.batchCode} value={b.batchCode}>
                              {b.batchCode}
                            </option>
                          ))}
                        </select>
                        <select
                          value={odAdminLevel}
                          onChange={(e) =>
                            setOdAdminLevel(e.target.value as "All" | OdActivityLevel)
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
                          value={odAdminCategory}
                          onChange={(e) =>
                            setOdAdminCategory(e.target.value as "All" | OdActivityCategory)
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
                        <select
                          value={odAdminStatus}
                          onChange={(e) =>
                            setOdAdminStatus(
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
                        <Input
                          type="date"
                          value={odAdminDateFrom}
                          onChange={(e) => setOdAdminDateFrom(e.target.value)}
                          aria-label="Admin OD Filter From Date"
                          className="h-8 text-xs"
                        />
                        <Input
                          type="date"
                          value={odAdminDateTo}
                          onChange={(e) => setOdAdminDateTo(e.target.value)}
                          aria-label="Admin OD Filter To Date"
                          className="h-8 text-xs"
                        />
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {filteredAdminOds.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          No OD applications match the current filters.
                        </p>
                      ) : (
                        filteredAdminOds.map((od) => {
                          const catLabel =
                            od.activityCategory === "Other" && od.customCategory
                              ? `Other (${od.customCategory})`
                              : od.activityCategory;

                          return (
                            <div
                              key={od.id}
                              className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-3.5 text-xs"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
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
                                  <div className="mt-1 text-[11px] text-muted-foreground">
                                    {od.activityLevel} · {catLabel} · {od.organizerType}:{" "}
                                    {od.organizerName}
                                    {od.venue ? ` · Venue: ${od.venue}` : ""} · Mentor:{" "}
                                    {od.assignedMentorId}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                                    {formatDateDDMMYYYY(od.dateFrom)}
                                    {od.dateTo !== od.dateFrom ? ` → ${formatDateDDMMYYYY(od.dateTo)}` : ""} ·{" "}
                                    {od.hoursLabel} · Mods: {od.modificationRequests.length}
                                  </div>
                                </div>

                                <div className="flex flex-wrap gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setOdDetailTarget(od)}
                                    className="h-7 gap-1 text-[11px]"
                                  >
                                    <Eye className="h-3 w-3" />
                                    Inspect Audit &amp; History
                                  </Button>
                                  {od.status !== "CANCELLED" && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        setOdCancelReason("");
                                        setOdCancelTarget(od);
                                      }}
                                      className="h-7 gap-1 border-destructive/40 text-[11px] text-destructive hover:bg-destructive/10"
                                    >
                                      <Ban className="h-3 w-3" />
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
                                    subtitle: `${od.id} · ${od.studentRoll} Supporting Proof`,
                                  }}
                                  onPreview={setPreviewDoc}
                                />
                              )}

                              <OdRetentionNotice od={od} compact />

                              {od.mentorRemarks && (
                                <div className="rounded-lg bg-card px-2.5 py-1.5 text-[11px] text-muted-foreground">
                                  <strong className="text-foreground">
                                    Mentor Action ({od.reviewedBy}):
                                  </strong>{" "}
                                  {od.mentorRemarks}
                                </div>
                              )}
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

          {/* TAB 3: Corrections Review & Immutable Institutional Audit Trail */}
          <TabsContent value="corrections" className="space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Attendance Correction Requests Queue ({attState.corrections.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {attState.corrections.map((corr) => (
                  <div
                    key={corr.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/20 p-4 text-xs sm:flex-row sm:items-center"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-primary">{corr.id}</span>
                        <span className="font-semibold text-foreground">
                          {corr.studentName} ({corr.studentRoll})
                        </span>
                        <Badge
                          variant={
                            corr.status === "APPROVED"
                              ? "success"
                              : corr.status === "PENDING"
                                ? "warning"
                                : "destructive"
                          }
                          className="text-[10px]"
                        >
                          {corr.status}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                        <span>
                          {corr.batchCode} · {formatDateDDMMYYYY(corr.date)} · <strong>{corr.periodCode}</strong>:
                        </span>
                        <MarkStatusBadge status={corr.previousStatus} />
                        <span>→</span>
                        <MarkStatusBadge status={corr.requestedStatus} />
                      </div>
                      <p className="text-foreground">
                        <strong>Mentor Reason ({corr.requestedByMentorId}):</strong> {corr.reason}
                      </p>
                      {corr.adminRemarks && (
                        <p className="text-muted-foreground">
                          <strong>Admin Decision ({corr.reviewedByAdminId}):</strong>{" "}
                          {corr.adminRemarks}
                        </p>
                      )}
                    </div>

                    {corr.status === "PENDING" && (
                      <div className="flex shrink-0 gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-8 gap-1 text-xs"
                          onClick={() => {
                            setCorrRemarks("");
                            setCorrDecisionTarget({ id: corr.id, decision: "REJECTED" });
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
                            setCorrRemarks("Verified supporting proof and approved exception.");
                            setCorrDecisionTarget({ id: corr.id, decision: "APPROVED" });
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve &amp; Apply
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  Immutable Institutional Attendance Audit Trail ({attState.auditLogs.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {pagedAudits.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {entry.action}
                        </Badge>
                        <span className="font-mono font-semibold text-primary">
                          {entry.batchCode}
                        </span>
                        {entry.studentRoll && (
                          <span className="font-mono text-foreground">{entry.studentRoll}</span>
                        )}
                        {entry.previousStatus && entry.newStatus && (
                          <span className="font-mono text-muted-foreground">
                            ({entry.previousStatus} → {entry.newStatus})
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {entry.actorRole.toUpperCase()} ({entry.actorId}) ·{" "}
                        {formatDateTime12h(entry.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1 text-muted-foreground">{entry.reason}</p>
                  </div>
                ))}
                <Pagination
                  page={auditPage}
                  pageSize={pageSize}
                  totalItems={attState.auditLogs.length}
                  onPageChange={setAuditPage}
                />
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 4: Working Calendar, Holidays & Special Working Days */}
          <TabsContent value="calendar" className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarDays className="h-4 w-4 text-primary" />
                  Configure Holiday / Special Working Day
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleAddCalendarRule} className="space-y-3 text-xs">
                  <div>
                    <Label className="text-xs">Calendar Entry Type</Label>
                    <select
                      value={calKind}
                      onChange={(e) =>
                        setCalKind(e.target.value as "HOLIDAY" | "SPECIAL_WORKING")
                      }
                      className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="HOLIDAY">Planned / Special Holiday (No classes)</option>
                      <option value="SPECIAL_WORKING">Special Working Day (Follow selected day)</option>
                    </select>
                  </div>
                  <div>
                    <Label className="text-xs">Date *</Label>
                    <Input
                      type="date"
                      value={calDate}
                      onChange={(e) => setCalDate(e.target.value)}
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  {calKind === "SPECIAL_WORKING" && (
                    <div>
                      <Label className="text-xs">Timetable Day Order to Follow</Label>
                      <select
                        value={calTemplateDay}
                        onChange={(e) =>
                          setCalTemplateDay(
                            e.target.value as "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat"
                          )
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="Mon">Monday Order</option>
                        <option value="Tue">Tuesday Order</option>
                        <option value="Wed">Wednesday Order</option>
                        <option value="Thu">Thursday Order</option>
                        <option value="Fri">Friday Order</option>
                      </select>
                    </div>
                  )}
                  <div>
                    <Label className="text-xs">Name / Reason *</Label>
                    <Input
                      value={calTitle}
                      onChange={(e) => setCalTitle(e.target.value)}
                      placeholder="e.g. Pongal Holiday / Compensatory Day"
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                    Save Calendar Rule
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Active Calendar Rules (Sunday Holiday:{" "}
                  {attState.calendar.sundayHoliday ? "ON" : "OFF"} · Saturday:{" "}
                  {attState.calendar.saturdayMode})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div>
                  <div className="mb-1.5 font-semibold text-foreground">
                    Planned &amp; Special Holidays ({attState.calendar.holidays.length})
                  </div>
                  <div className="space-y-1.5">
                    {attState.calendar.holidays.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/20 px-3 py-2"
                      >
                        <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(h.date)}</span>
                        <span>{h.name}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {h.type}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 font-semibold text-foreground">
                    Special Working Days ({attState.calendar.specialWorkingDays.length})
                  </div>
                  <div className="space-y-1.5">
                    {attState.calendar.specialWorkingDays.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/20 px-3 py-2"
                      >
                        <span className="font-mono font-semibold text-primary">{formatDateDDMMYYYY(s.date)}</span>
                        <span>{s.reason}</span>
                        <Badge variant="warning" className="text-[10px]">
                          Follows {s.templateDayOfWeek}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Admin Session Close / Reopen Dialog */}
        <Dialog
          open={Boolean(sessionLockTarget)}
          onOpenChange={(o) => !o && setSessionLockTarget(null)}
          title={
            sessionLockTarget
              ? `${sessionLockTarget.targetStatus === "Submitted" ? "Reopen" : "Close"} Session (${sessionLockTarget.sess.id})`
              : "Session Lock"
          }
          description="Mandatory audit reason is preserved in the institutional audit log."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSessionLockTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" form="sess-lock-form" size="sm" disabled={!canMutate}>
                Confirm
              </Button>
            </>
          }
        >
          <form id="sess-lock-form" onSubmit={confirmSessionLockChange} className="space-y-3">
            <Textarea
              value={sessionLockReason}
              onChange={(e) => setSessionLockReason(e.target.value)}
              placeholder="Audit reason..."
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        {/* Admin Correction Approval Dialog */}
        <Dialog
          open={Boolean(corrDecisionTarget)}
          onOpenChange={(o) => !o && setCorrDecisionTarget(null)}
          title={
            corrDecisionTarget
              ? `${corrDecisionTarget.decision} Correction (${corrDecisionTarget.id})`
              : "Review Correction"
          }
          description="Provide mandatory institutional audit remarks."
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCorrDecisionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="corr-decision-form"
                size="sm"
                disabled={!canMutate}
                variant={corrDecisionTarget?.decision === "REJECTED" ? "destructive" : "default"}
              >
                Confirm
              </Button>
            </>
          }
        >
          <form id="corr-decision-form" onSubmit={confirmCorrectionDecision} className="space-y-3">
            <Textarea
              value={corrRemarks}
              onChange={(e) => setCorrRemarks(e.target.value)}
              placeholder="Audit remarks..."
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        {/* Batch Semester Lifecycle Reopen Dialog */}
        <Dialog
          open={Boolean(semReopenTarget)}
          onOpenChange={(o) => !o && setSemReopenTarget(null)}
          title={`Reopen Closed Semester (${semReopenTarget?.batchCode} Sem ${semReopenTarget?.semesterNumber})`}
          description="Provide a mandatory institutional audit reason before reopening."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setSemReopenTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" form="reopen-form" size="sm" disabled={!canMutate}>
                Confirm Reopen
              </Button>
            </>
          }
        >
          <form id="reopen-form" onSubmit={confirmSemReopen} className="space-y-3">
            <Label htmlFor="reopenReason" className="text-xs">
              Audit Reason (min 5 characters)
            </Label>
            <Textarea
              id="reopenReason"
              value={semReopenReason}
              onChange={(e) => setSemReopenReason(e.target.value)}
              placeholder="e.g. Late university OD regularization batch update..."
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        <OdDetailDialog
          od={odDetailTarget}
          open={Boolean(odDetailTarget)}
          onOpenChange={(o) => !o && setOdDetailTarget(null)}
          onPreviewDoc={setPreviewDoc}
          academicYear={
            attState.batches.find((b) => b.batchCode === odDetailTarget?.batchCode)
              ?.academicYear
          }
          semesterNumber={
            attState.batches.find((b) => b.batchCode === odDetailTarget?.batchCode)
              ?.semesterNumber
          }
        />

        <Dialog
          open={Boolean(odCancelTarget)}
          onOpenChange={(o) => !o && setOdCancelTarget(null)}
          title={
            odCancelTarget ? `Admin Cancel OD (${odCancelTarget.id})` : "Admin Cancel OD"
          }
          description="Mandatory institutional reason required. Cancelling preserves audit history and queues an audited correction if attendance was updated."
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
                type="submit"
                form="admin-od-cancel-form"
                size="sm"
                disabled={!canMutate}
                variant="destructive"
              >
                Confirm OD Cancellation
              </Button>
            </>
          }
        >
          <form
            id="admin-od-cancel-form"
            onSubmit={confirmAdminOdCancel}
            className="space-y-3"
          >
            <Label className="text-xs">Mandatory Institutional Audit Reason *</Label>
            <Textarea
              value={odCancelReason}
              onChange={(e) => setOdCancelReason(e.target.value)}
              placeholder="Explain why this OD is being revoked/cancelled..."
              required
              className="text-xs"
            />
          </form>
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
