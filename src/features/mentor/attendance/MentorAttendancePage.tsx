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
  decideLiveOdRequest,
  fetchLiveRoleAttendanceBundle,
  markLiveAttendanceSessionRpc,
} from "@/services/liveRolePortalService";
import { resolveLiveAttachmentSignedUrl } from "@/services/liveStudentPortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  OD_ACTIVITY_CATEGORIES,
  OD_ACTIVITY_LEVELS,
  buildAttendanceSessionId,
  computeBatchHalfDayReport,
  getAuthorizedBatchesForUser,
  resolveDailyTimetable,
  summarizeSessionCounts,
} from "@/domain/attendanceRules";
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

  const [attState, setAttState] = React.useState(() => loadAttendanceState());

  React.useEffect(() => {
    if (isLiveSupabase) return;
    return subscribeAttendanceStore(() => setAttState(loadAttendanceState()));
  }, [isLiveSupabase]);

  const mentorId =
    session?.role === "mentor" ? session.identifier : MOCK_MENTOR_PROFILE.mentorId;
  const mentorName =
    session?.role === "mentor" ? session.name : MOCK_MENTOR_PROFILE.name;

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
  const [selectedDate, setSelectedDate] = React.useState<string>(attState.referenceDateIso);

  React.useEffect(() => {
    if (
      authorizedBatches.length > 0 &&
      !authorizedBatches.some((b) => b.batchCode === selectedBatchCode)
    ) {
      setSelectedBatchCode(authorizedBatches[0].batchCode);
    }
  }, [authorizedBatches, selectedBatchCode]);

  const [selectedPeriodCode, setSelectedPeriodCode] = React.useState<string>("");
  const [marksDraft, setMarksDraft] = React.useState<Record<string, AttendanceMarkStatus>>({});
  const [studentQuery, setStudentQuery] = React.useState("");
  const [confirmSubmitOpen, setConfirmSubmitOpen] = React.useState(false);

  // Daily Timetable Alteration form state
  const [altBatches, setAltBatches] = React.useState<string[]>([]);
  const [altType, setAltType] = React.useState<DailyAlterationType>("FACULTY_SUBSTITUTION");
  const [altDate, setAltDate] = React.useState(attState.referenceDateIso);
  const [altPeriod, setAltPeriod] = React.useState("H3");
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
    try {
      const created = attendanceStore.publishDailyAlteration({
        actorId: mentorId,
        actorIdName: mentorName,
        actorRole: "mentor",
        batchCodes: altBatches,
        academicYear: selectedYear,
        semesterNumber: selectedSem,
        effectiveDate: altDate,
        type: altType,
        periodCode: altType === "FULL_DAY_CANCELLED" ? "ALL" : altPeriod,
        exchangeWithPeriodCode: altType === "PERIOD_EXCHANGE" ? altExchangePeriod : undefined,
        revisedSubjectCode: altSubCode,
        revisedSubjectName: altSubName,
        revisedFacultyName: altFaculty,
        revisedStartTime: altStartTime,
        revisedEndTime: altEndTime,
        eventTitle: altEventTitle,
        reason: altReason,
      });
      setAltReason("");
      showToast(
        `Published ${created.type.replace(/_/g, " ")} for ${created.batchCodes.join(", ")} on ${created.effectiveDate}. Affected students notified.`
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
    const liveOds = liveBundle?.odRequests ?? [];
    const liveSubjects = liveBundle?.subjects ?? [];
    const activeBatch =
      liveBatches.find((b) => b.batchNo === selectedBatchCode) ?? liveBatches[0] ?? null;
    const activeBatchNo = activeBatch?.batchNo ?? session?.batch ?? "";
    const activeOpenSemester =
      liveSemesters.find(
        (s) =>
          s.batchNo.trim().toUpperCase() === activeBatchNo.trim().toUpperCase() &&
          s.status === "OPEN"
      ) ?? null;
    const scopedStudents = activeBatchNo
      ? liveStudents.filter((s) => s.batchNo === activeBatchNo)
      : liveStudents;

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
        await markLiveAttendanceSessionRpc({
          batchNo: activeBatchNo,
          department: activeOpenSemester.department || activeBatch?.department || session?.department || "CSE",
          academicYear: activeOpenSemester.academicYearLabel || activeBatch?.academicYear || "2026-2027",
          semesterNo: activeOpenSemester.semesterNo,
          sessionDate: selectedDate || new Date().toISOString().slice(0, 10),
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
        setLiveActionNotice({
          text: `Saved attendance for ${activeBatchNo} · ${liveSubjectCode.trim().toUpperCase()} (${selectedDate}).`,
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

          <Tabs defaultValue="mark">
            <TabsList className="flex-wrap">
              <TabsTrigger value="mark">Mark Period Attendance</TabsTrigger>
              <TabsTrigger value="sessions">Marked Sessions ({liveSessions.length})</TabsTrigger>
              <TabsTrigger value="od">
                OD Requests ({liveOds.filter((o) => o.status === "PENDING").length} pending)
              </TabsTrigger>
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
                        <Label className="text-xs">Subject Code *</Label>
                        <Input
                          list="live-att-subjects"
                          value={liveSubjectCode}
                          onChange={(e) => setLiveSubjectCode(e.target.value)}
                          placeholder="CS3501"
                          className="mt-1 h-9 font-mono text-xs"
                        />
                        <datalist id="live-att-subjects">
                          {liveSubjects.map((s) => (
                            <option key={`${s.code}-${s.semesterNo}`} value={s.code}>
                              {s.fullName}
                            </option>
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <Label className="text-xs">Date *</Label>
                        <Input
                          type="date"
                          value={selectedDate}
                          onChange={(e) => setSelectedDate(e.target.value)}
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Period (1-8)</Label>
                        <Input
                          type="number"
                          min={1}
                          max={8}
                          value={livePeriodNo}
                          onChange={(e) => setLivePeriodNo(Number(e.target.value) || 1)}
                          className="mt-1 h-9 text-xs"
                        />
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
                          <option value="PM_OTHER">PM_OTHER (Afternoon)</option>
                        </select>
                      </div>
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
                      <label className="inline-flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={liveLockSession}
                          onChange={(e) => setLiveLockSession(e.target.checked)}
                        />
                        <span>Lock session immediately after saving</span>
                      </label>
                      <Button type="submit" disabled={liveBusy || scopedStudents.length === 0 || !activeOpenSemester} className="text-xs">
                        {liveBusy ? "Saving Session..." : "Save Attendance Session"}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="sessions" className="mt-4">
              {liveSessions.length === 0 ? (
                <EmptyState
                  title="No attendance sessions logged yet"
                  description="Marked cohort sessions stored in Supabase will appear here."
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
                        {liveSessions.map((s) => (
                          <TableRow key={s.id}>
                            <TableCell className="font-mono text-xs">{s.sessionDate}</TableCell>
                            <TableCell className="text-xs">{s.batchNo} · Sem {s.semesterNo}</TableCell>
                            <TableCell className="font-mono text-xs">P{s.periodNo} ({s.halfDaySlot})</TableCell>
                            <TableCell className="font-mono text-xs">{s.subjectCode}</TableCell>
                            <TableCell>
                              <Badge variant={s.locked ? "success" : "outline"} className="text-[10px]">
                                {s.status} {s.locked ? "· LOCKED" : ""}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              )}
            </TabsContent>

            <TabsContent value="od" className="mt-4 space-y-3">
              {liveOds.length === 0 ? (
                <EmptyState
                  title="No OD requests from assigned students"
                  description="Student On-Duty submissions will appear here for verification."
                />
              ) : (
                liveOds.map((od) => (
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
                          {od.fromDate} → {od.toDate} · {od.sessionScope}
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
          </Tabs>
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
            subtext={resolvedSchedule?.isHoliday ? "Holiday" : selectedDate}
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
                  5. Timetable for {selectedBatchCode} on {selectedDate}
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
                            {p.startTime} – {p.endTime} · {p.room}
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
                      {activePeriod.startTime}–{activePeriod.endTime} · Teaching Faculty:{" "}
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
                        <option value="PERIOD_CANCELLED">Period Cancellation</option>
                        <option value="PERIOD_EXCHANGE">Period Exchange</option>
                        <option value="TIMING_ALTERATION">Timing Alteration</option>
                        <option value="EXTRA_CLASS">Extra Teaching Class</option>
                        <option value="COLLEGE_EVENT">College Event (Non-Teaching)</option>
                        <option value="FULL_DAY_CANCELLED">Entire Day Cancellation</option>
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

                  {altType !== "FULL_DAY_CANCELLED" && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Period Slot</Label>
                        <select
                          value={altPeriod}
                          onChange={(e) => setAltPeriod(e.target.value)}
                          className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-mono"
                        >
                          {attState.timeSlots.map((t) => (
                            <option key={t.periodCode} value={t.periodCode}>
                              {t.periodCode} ({t.startTime}–{t.endTime})
                            </option>
                          ))}
                        </select>
                      </div>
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
                                {t.periodCode}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {(altType === "SUBJECT_REPLACEMENT" || altType === "EXTRA_CLASS") && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Subject Code</Label>
                        <Input
                          value={altSubCode}
                          onChange={(e) => setAltSubCode(e.target.value)}
                          placeholder="CS3509"
                          className="mt-1 h-9 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Subject Name</Label>
                        <Input
                          value={altSubName}
                          onChange={(e) => setAltSubName(e.target.value)}
                          placeholder="Remedial / Extra Session"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                    </div>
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
                  Published Daily Timetable Alterations
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {attState.alterations
                  .filter((a) => a.batchCodes.some((bc) => authorizedBatchCodes.has(bc)))
                  .map((alt) => (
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
                            {alt.effectiveDate} · {alt.periodCode}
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
                  ))}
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
              <CardContent className="px-0 pb-2">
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
                    {authorizedSessions.map((sess) => (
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
