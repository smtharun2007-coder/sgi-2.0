import {
  evaluateStudentAttendanceThresholds,
  generateMonthlyCumulativeAttendanceReport,
  getInstitutionDateParts,
  type AttendanceThresholdAlertState,
  type GeneratedAttendanceAlert,
  type PrivateMonthlyAttendanceReport,
} from "@/domain/attendanceMonitorRules";
import { loadAdminGovernanceState } from "@/services/adminGovernanceStore";
import { loadAttendanceState } from "@/services/attendanceStore";
import { notificationStore } from "@/services/notificationStore";
import type {
  AttendanceBatchStudent,
  AttendanceSessionRecord,
  TimeSlotMaster,
  WorkingCalendarConfig,
} from "@/types/attendance";
import type { UserRole } from "@/types/sgi";

export interface ScheduledMonitorJobRun {
  id: string;
  jobName: "THRESHOLD_MONITOR" | "MONTHLY_CUMULATIVE_REPORT";
  reportingMonth: string;
  processedStudents: number;
  alertsSent: number;
  reportsGenerated: number;
  skippedReason?: string;
  executedAt: string;
}

export interface AttendanceMonitorState {
  thresholdStates: AttendanceThresholdAlertState[];
  monthlyReports: PrivateMonthlyAttendanceReport[];
  jobRuns: ScheduledMonitorJobRun[];
}

const STORAGE_KEY = "sgi-2-attendance-monitor-v1";
const listeners = new Set<() => void>();

let memoryState: AttendanceMonitorState | null = null;

function notify(): void {
  listeners.forEach((cb) => cb());
}

function emptyState(): AttendanceMonitorState {
  return {
    thresholdStates: [],
    monthlyReports: [],
    jobRuns: [],
  };
}

function readState(): AttendanceMonitorState {
  if (memoryState) return memoryState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AttendanceMonitorState>;
        memoryState = {
          thresholdStates: Array.isArray(parsed.thresholdStates) ? parsed.thresholdStates : [],
          monthlyReports: Array.isArray(parsed.monthlyReports) ? parsed.monthlyReports : [],
          jobRuns: Array.isArray(parsed.jobRuns) ? parsed.jobRuns : [],
        };
        return memoryState;
      }
    } catch {
      // ignore storage failure
    }
  }
  const init = emptyState();
  persistState(init);
  return init;
}

function persistState(next: AttendanceMonitorState): void {
  memoryState = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  notify();
}

export function loadAttendanceMonitorState(): AttendanceMonitorState {
  return readState();
}

export function subscribeAttendanceMonitor(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) {
      memoryState = null;
      cb();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(cb);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function resetAttendanceMonitorForTests(): void {
  memoryState = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  notify();
}

function resolveMonitoringInputs(overrides?: {
  students?: AttendanceBatchStudent[];
  sessions?: AttendanceSessionRecord[];
  catalog?: Array<{ code: string; name: string; facultyName: string }>;
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
  activeSemesters?: Array<{ batchNo: string; semesterNo: number; academicYearLabel: string }>;
}) {
  const att = loadAttendanceState();
  const gov = loadAdminGovernanceState();

  const openSems =
    overrides?.activeSemesters ??
    gov.semesters
      .filter((s) => s.status === "OPEN")
      .map((s) => ({
        batchNo: s.batchNo,
        semesterNo: s.semesterNo,
        academicYearLabel: s.academicYearLabel,
      }));

  return {
    students: overrides?.students ?? att.students,
    sessions: overrides?.sessions ?? att.sessions,
    catalog:
      overrides?.catalog ??
      att.subjectCatalog.map((c) => ({
        code: c.code,
        name: c.name,
        facultyName: c.facultyName,
      })),
    timeSlots: overrides?.timeSlots ?? att.timeSlots,
    calendar: overrides?.calendar ?? att.calendar,
    openSems,
  };
}

/**
 * Evaluates cumulative overall (< 80%) and subject (< 60%) thresholds across active students,
 * persisting breach state to prevent duplicates while recovering automatically when >= threshold.
 */
export function runCumulativeAttendanceThresholdSweep(options?: {
  students?: AttendanceBatchStudent[];
  sessions?: AttendanceSessionRecord[];
  catalog?: Array<{ code: string; name: string; facultyName: string }>;
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
  activeSemesters?: Array<{ batchNo: string; semesterNo: number; academicYearLabel: string }>;
  nowMs?: number;
}): {
  alertsTriggered: GeneratedAttendanceAlert[];
  processedStudents: number;
} {
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ist = getInstitutionDateParts(nowMs);
  const { students, sessions, catalog, timeSlots, calendar, openSems } =
    resolveMonitoringInputs(options);

  let workingStates = [...readState().thresholdStates];
  const allNewAlerts: GeneratedAttendanceAlert[] = [];

  for (const stu of students) {
    const activeSem = openSems.find(
      (s) => s.batchNo.toUpperCase() === stu.batchCode.toUpperCase()
    );
    const hasActiveSemester = Boolean(activeSem);
    const semNo = activeSem?.semesterNo ?? 5;

    const batchSessions = sessions.filter(
      (ses) => ses.batchCode.toUpperCase() === stu.batchCode.toUpperCase()
    );

    const evalRes = evaluateStudentAttendanceThresholds({
      studentRoll: stu.rollNo,
      semesterNumber: semNo,
      hasActiveSemester,
      sessions: batchSessions,
      catalog,
      existingStates: workingStates,
      timeSlots,
      calendar,
      batchCode: stu.batchCode,
      nowIso,
    });

    workingStates = evalRes.nextStates;

    for (const alert of evalRes.newAlerts) {
      notificationStore.push({
        recipientRole: "student",
        recipientId: alert.studentRoll,
        notificationType: "Attendance",
        category: "Attendance Alerts",
        title: alert.title,
        message: alert.message,
        targetPath: "/attendance",
        relatedRecordId:
          alert.scope === "SUBJECT" ? alert.subjectCode : `SEM-${alert.semesterNumber}`,
        dedupeKey: alert.dedupeKey,
        createdAt: nowIso,
      });
      allNewAlerts.push(alert);
    }
  }

  const current = readState();
  const runEntry: ScheduledMonitorJobRun = {
    id: `MON-${nowMs}`,
    jobName: "THRESHOLD_MONITOR",
    reportingMonth: ist.monthKey,
    processedStudents: students.length,
    alertsSent: allNewAlerts.length,
    reportsGenerated: 0,
    executedAt: nowIso,
  };

  persistState({
    ...current,
    thresholdStates: workingStates,
    jobRuns: [runEntry, ...current.jobRuns].slice(0, 40),
  });

  return {
    alertsTriggered: allNewAlerts,
    processedStudents: students.length,
  };
}

/**
 * Generates individual private cumulative semester attendance reports on the 1st of every month
 * (IST) without exposing personal student attendance metrics in common public broadcasts.
 */
export function runMonthlyCumulativeAttendanceReportsJob(options?: {
  students?: AttendanceBatchStudent[];
  sessions?: AttendanceSessionRecord[];
  catalog?: Array<{ code: string; name: string; facultyName: string }>;
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
  activeSemesters?: Array<{ batchNo: string; semesterNo: number; academicYearLabel: string }>;
  nowMs?: number;
  requireFirstDayOfMonth?: boolean;
}): {
  generated: PrivateMonthlyAttendanceReport[];
  skippedReason?: string;
} {
  const nowMs = options?.nowMs ?? Date.now();
  const ist = getInstitutionDateParts(nowMs);
  const requireFirstDay = options?.requireFirstDayOfMonth ?? true;

  if (requireFirstDay && ist.day !== 1) {
    return {
      generated: [],
      skippedReason: `Monthly cumulative attendance report only runs on day 1 of the month (current IST date: ${ist.dateIso}).`,
    };
  }

  const { students, sessions, catalog, timeSlots, calendar, openSems } =
    resolveMonitoringInputs(options);

  const current = readState();
  const existingReports = [...current.monthlyReports];
  const createdReports: PrivateMonthlyAttendanceReport[] = [];

  for (const stu of students) {
    const activeSem = openSems.find(
      (s) => s.batchNo.toUpperCase() === stu.batchCode.toUpperCase()
    );
    if (!activeSem) {
      continue; // Skip students with no active OPEN semester
    }

    const batchSessions = sessions.filter(
      (ses) => ses.batchCode.toUpperCase() === stu.batchCode.toUpperCase()
    );

    const report = generateMonthlyCumulativeAttendanceReport({
      studentRoll: stu.rollNo,
      studentName: stu.name,
      academicYear: activeSem.academicYearLabel,
      semesterNumber: activeSem.semesterNo,
      hasActiveSemester: true,
      sessions: batchSessions,
      catalog,
      existingReports: [...existingReports, ...createdReports],
      timeSlots,
      calendar,
      batchCode: stu.batchCode,
      nowMs,
      requireFirstDayOfMonth: requireFirstDay,
    });

    if (!report) continue;
    createdReports.push(report);

    notificationStore.push({
      recipientRole: "student",
      recipientId: report.studentRoll,
      notificationType: "Attendance Report",
      category: "Attendance Alerts",
      title: `Monthly Attendance Report (${report.reportingMonth}) · ${report.overallPct.toFixed(1)}%`,
      message: `Semester ${report.semesterNumber} cumulative attendance: ${report.totalAttended}/${report.totalConducted} (${report.overallPct.toFixed(
        1
      )}%). ${
        report.warnings.length > 0
          ? `${report.warnings.length} threshold warning(s) flagged.`
          : "Meets >= 80% overall & >= 60% subject requirements."
      }`,
      targetPath: "/notifications",
      relatedRecordId: report.id,
      reportId: report.id,
      dedupeKey: `MREP:${report.studentRoll}:SEM${report.semesterNumber}:${report.reportingMonth}`,
      createdAt: report.generatedAt,
    });
  }

  const runEntry: ScheduledMonitorJobRun = {
    id: `MREP-JOB-${nowMs}`,
    jobName: "MONTHLY_CUMULATIVE_REPORT",
    reportingMonth: ist.monthKey,
    processedStudents: students.length,
    alertsSent: 0,
    reportsGenerated: createdReports.length,
    executedAt: new Date(nowMs).toISOString(),
  };

  persistState({
    ...current,
    monthlyReports: [...createdReports, ...existingReports].slice(0, 200),
    jobRuns: [runEntry, ...current.jobRuns].slice(0, 40),
  });

  return { generated: createdReports };
}

/**
 * Strictly enforces role & ownership boundaries when reading private monthly reports.
 */
export function getMonthlyReportsForViewer(params: {
  role: UserRole;
  identifier: string;
  assignedStudentRolls?: string[];
}): PrivateMonthlyAttendanceReport[] {
  const reports = readState().monthlyReports;
  if (params.role === "admin") {
    return reports;
  }
  if (params.role === "mentor") {
    const allowed = new Set(
      (params.assignedStudentRolls ?? []).map((r) => r.trim().toUpperCase())
    );
    return reports.filter((r) => allowed.has(r.studentRoll.trim().toUpperCase()));
  }
  const ownRoll = params.identifier.trim().toUpperCase();
  return reports.filter((r) => r.studentRoll.trim().toUpperCase() === ownRoll);
}
