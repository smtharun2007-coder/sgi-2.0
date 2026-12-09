import { computeStudentSubjectAttendance } from "@/domain/attendanceRules";
import type {
  AttendanceSessionRecord,
  TimeSlotMaster,
  WorkingCalendarConfig,
} from "@/types/attendance";

export const OVERALL_ATTENDANCE_THRESHOLD_PCT = 80;
export const SUBJECT_ATTENDANCE_THRESHOLD_PCT = 60;

export interface AttendanceThresholdAlertState {
  studentRoll: string;
  semesterNumber: number;
  metricScope: string; // "OVERALL_80" | "SUBJECT_60:<CODE>"
  subjectCode?: string;
  subjectName?: string;
  thresholdPct: number;
  lastPct: number;
  attendedCount: number;
  conductedCount: number;
  isActiveBreach: boolean;
  breachEpoch: number;
  lastNotifiedAt?: string;
  resolvedAt?: string;
}

export interface GeneratedAttendanceAlert {
  dedupeKey: string;
  studentRoll: string;
  scope: "OVERALL" | "SUBJECT";
  subjectCode?: string;
  subjectName?: string;
  semesterNumber: number;
  currentPct: number;
  thresholdPct: number;
  attendedCount: number;
  conductedCount: number;
  title: string;
  message: string;
}

export interface MonthlySubjectAttendanceRow {
  si: number;
  subjectCode: string;
  subjectName: string;
  conducted: number;
  attended: number;
  percentage: number;
  status: "Eligible" | "Below 60%";
}

export interface PrivateMonthlyAttendanceReport {
  id: string;
  studentRoll: string;
  studentName: string;
  academicYear: string;
  semesterNumber: number;
  reportingMonth: string; // YYYY-MM in Asia/Kolkata
  totalConducted: number;
  totalAttended: number;
  overallPct: number;
  requirementPct: number;
  subjects: MonthlySubjectAttendanceRow[];
  warnings: string[];
  meetsRequirements: boolean;
  isPrivateToStudent: true;
  generatedAt: string;
  deliveryStatus: "DELIVERED" | "FAILED";
}

export function getInstitutionDateParts(nowMs: number = Date.now()): {
  year: number;
  month: number;
  day: number;
  monthKey: string;
  dateIso: string;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dateIso = formatter.format(new Date(nowMs)); // YYYY-MM-DD
  const [y, m, d] = dateIso.split("-").map(Number);
  return {
    year: y,
    month: m,
    day: d,
    monthKey: `${y}-${String(m).padStart(2, "0")}`,
    dateIso,
  };
}

/**
 * Evaluates cumulative semester overall (< 80%) and subject-wise (< 60%) attendance
 * strictly using SGI's approved half-day + OD attendance calculation rules.
 *
 * Stateful breach handling prevents duplicate alerts while an unresolved breach persists,
 * and re-arms automatically if the student's attendance recovers >= threshold and drops again.
 */
export function evaluateStudentAttendanceThresholds(params: {
  studentRoll: string;
  semesterNumber: number;
  hasActiveSemester: boolean;
  sessions: AttendanceSessionRecord[];
  catalog: Array<{ code: string; name: string; facultyName: string }>;
  existingStates: AttendanceThresholdAlertState[];
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
  batchCode?: string;
  nowIso?: string;
}): {
  newAlerts: GeneratedAttendanceAlert[];
  nextStates: AttendanceThresholdAlertState[];
} {
  const {
    studentRoll,
    semesterNumber,
    hasActiveSemester,
    sessions,
    catalog,
    existingStates,
    timeSlots,
    calendar,
    batchCode,
    nowIso = new Date().toISOString(),
  } = params;

  const normRoll = studentRoll.trim().toUpperCase();
  const stateMap = new Map<string, AttendanceThresholdAlertState>();
  existingStates.forEach((s) => {
    const key = `${s.studentRoll.trim().toUpperCase()}|${s.semesterNumber}|${s.metricScope}`;
    stateMap.set(key, s);
  });

  if (!hasActiveSemester) {
    return { newAlerts: [], nextStates: Array.from(stateMap.values()) };
  }

  const semSessions = sessions.filter((s) => s.semesterNumber === semesterNumber);
  const summary = computeStudentSubjectAttendance(semSessions, studentRoll, catalog, {
    timeSlots,
    calendar,
    batchCode,
  });

  const newAlerts: GeneratedAttendanceAlert[] = [];

  // 1. Evaluate Cumulative Overall (< 80%)
  if (summary.conducted > 0) {
    const overallAttended = summary.present + summary.od;
    const overallKey = `${normRoll}|${semesterNumber}|OVERALL_80`;
    const prevOverall = stateMap.get(overallKey);

    if (summary.overallPct < OVERALL_ATTENDANCE_THRESHOLD_PCT) {
      if (!prevOverall || !prevOverall.isActiveBreach) {
        const nextEpoch = (prevOverall?.breachEpoch ?? 0) + 1;
        stateMap.set(overallKey, {
          studentRoll,
          semesterNumber,
          metricScope: "OVERALL_80",
          thresholdPct: OVERALL_ATTENDANCE_THRESHOLD_PCT,
          lastPct: summary.overallPct,
          attendedCount: overallAttended,
          conductedCount: summary.conducted,
          isActiveBreach: true,
          breachEpoch: nextEpoch,
          lastNotifiedAt: nowIso,
        });
        newAlerts.push({
          dedupeKey: `ATT_WARN:${normRoll}:SEM${semesterNumber}:OVERALL_80:E${nextEpoch}`,
          studentRoll,
          scope: "OVERALL",
          semesterNumber,
          currentPct: summary.overallPct,
          thresholdPct: OVERALL_ATTENDANCE_THRESHOLD_PCT,
          attendedCount: overallAttended,
          conductedCount: summary.conducted,
          title: `Overall Attendance Alert (${summary.overallPct.toFixed(1)}% < 80%)`,
          message: `Semester ${semesterNumber} cumulative overall attendance is ${summary.overallPct.toFixed(
            1
          )}% (${overallAttended}/${summary.conducted} half-day units). Minimum requirement is 80%.`,
        });
      } else {
        stateMap.set(overallKey, {
          ...prevOverall,
          lastPct: summary.overallPct,
          attendedCount: overallAttended,
          conductedCount: summary.conducted,
        });
      }
    } else if (prevOverall && prevOverall.isActiveBreach) {
      // Recovered above 80% -> disarm breach so future drops trigger cleanly
      stateMap.set(overallKey, {
        ...prevOverall,
        isActiveBreach: false,
        lastPct: summary.overallPct,
        attendedCount: overallAttended,
        conductedCount: summary.conducted,
        resolvedAt: nowIso,
      });
    }
  }

  // 2. Independently evaluate every Subject with conducted periods (< 60%)
  for (const sub of summary.subjects) {
    if (sub.conducted <= 0) continue;
    const attendedSub = sub.present + sub.od;
    const scopeId = `SUBJECT_60:${sub.code.toUpperCase()}`;
    const stateKey = `${normRoll}|${semesterNumber}|${scopeId}`;
    const prevSub = stateMap.get(stateKey);

    if (sub.percentage < SUBJECT_ATTENDANCE_THRESHOLD_PCT) {
      if (!prevSub || !prevSub.isActiveBreach) {
        const nextEpoch = (prevSub?.breachEpoch ?? 0) + 1;
        stateMap.set(stateKey, {
          studentRoll,
          semesterNumber,
          metricScope: scopeId,
          subjectCode: sub.code,
          subjectName: sub.subjectName,
          thresholdPct: SUBJECT_ATTENDANCE_THRESHOLD_PCT,
          lastPct: sub.percentage,
          attendedCount: attendedSub,
          conductedCount: sub.conducted,
          isActiveBreach: true,
          breachEpoch: nextEpoch,
          lastNotifiedAt: nowIso,
        });
        newAlerts.push({
          dedupeKey: `ATT_WARN:${normRoll}:SEM${semesterNumber}:${scopeId}:E${nextEpoch}`,
          studentRoll,
          scope: "SUBJECT",
          subjectCode: sub.code,
          subjectName: sub.subjectName,
          semesterNumber,
          currentPct: sub.percentage,
          thresholdPct: SUBJECT_ATTENDANCE_THRESHOLD_PCT,
          attendedCount: attendedSub,
          conductedCount: sub.conducted,
          title: `Subject Attendance Alert: ${sub.code} (${sub.percentage.toFixed(1)}% < 60%)`,
          message: `Semester ${semesterNumber} attendance for ${sub.code} (${sub.subjectName}) is ${sub.percentage.toFixed(
            1
          )}% (${attendedSub}/${sub.conducted} classes). Minimum subject threshold is 60%.`,
        });
      } else {
        stateMap.set(stateKey, {
          ...prevSub,
          lastPct: sub.percentage,
          attendedCount: attendedSub,
          conductedCount: sub.conducted,
        });
      }
    } else if (prevSub && prevSub.isActiveBreach) {
      stateMap.set(stateKey, {
        ...prevSub,
        isActiveBreach: false,
        lastPct: sub.percentage,
        attendedCount: attendedSub,
        conductedCount: sub.conducted,
        resolvedAt: nowIso,
      });
    }
  }

  return {
    newAlerts,
    nextStates: Array.from(stateMap.values()),
  };
}

/**
 * Generates an idempotent private cumulative semester-to-date attendance report
 * on the 1st day of the month (in Asia/Kolkata time, or when forced in scheduled admin tests).
 */
export function generateMonthlyCumulativeAttendanceReport(params: {
  studentRoll: string;
  studentName: string;
  academicYear: string;
  semesterNumber: number;
  hasActiveSemester: boolean;
  sessions: AttendanceSessionRecord[];
  catalog: Array<{ code: string; name: string; facultyName: string }>;
  existingReports: PrivateMonthlyAttendanceReport[];
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
  batchCode?: string;
  nowMs?: number;
  requireFirstDayOfMonth?: boolean;
}): PrivateMonthlyAttendanceReport | null {
  const {
    studentRoll,
    studentName,
    academicYear,
    semesterNumber,
    hasActiveSemester,
    sessions,
    catalog,
    existingReports,
    timeSlots,
    calendar,
    batchCode,
    nowMs = Date.now(),
    requireFirstDayOfMonth = true,
  } = params;

  if (!hasActiveSemester) return null;

  const ist = getInstitutionDateParts(nowMs);
  if (requireFirstDayOfMonth && ist.day !== 1) {
    return null;
  }

  // Prevent duplicate reports for same student + semester + reporting month
  const alreadyGenerated = existingReports.some(
    (r) =>
      r.studentRoll.trim().toUpperCase() === studentRoll.trim().toUpperCase() &&
      r.semesterNumber === semesterNumber &&
      r.reportingMonth === ist.monthKey
  );
  if (alreadyGenerated) {
    return null;
  }

  const semSessions = sessions.filter((s) => s.semesterNumber === semesterNumber);
  const summary = computeStudentSubjectAttendance(semSessions, studentRoll, catalog, {
    timeSlots,
    calendar,
    batchCode,
  });

  if (summary.conducted === 0 && summary.subjects.every((s) => s.conducted === 0)) {
    // Do not generate misleading 0/0 report when no classes have been conducted
    return null;
  }

  const totalAttended = summary.present + summary.od;
  const subjects: MonthlySubjectAttendanceRow[] = summary.subjects.map((sub, idx) => {
    const attended = sub.present + sub.od;
    return {
      si: idx + 1,
      subjectCode: sub.code,
      subjectName: sub.subjectName,
      conducted: sub.conducted,
      attended,
      percentage: sub.percentage,
      status:
        sub.conducted > 0 && sub.percentage < SUBJECT_ATTENDANCE_THRESHOLD_PCT
          ? "Below 60%"
          : "Eligible",
    };
  });

  const warnings: string[] = [];
  if (summary.conducted > 0 && summary.overallPct < OVERALL_ATTENDANCE_THRESHOLD_PCT) {
    warnings.push(
      `Overall cumulative attendance is ${summary.overallPct.toFixed(
        1
      )}%, which is below the required 80% standing.`
    );
  }
  subjects
    .filter((sub) => sub.status === "Below 60%")
    .forEach((sub) => {
      warnings.push(
        `${sub.subjectCode} (${sub.subjectName}) is at ${sub.percentage.toFixed(
          1
        )}% (${sub.attended}/${sub.conducted}), below the 60% subject requirement.`
      );
    });

  return {
    id: `MREP-${studentRoll.trim().toUpperCase()}-SEM${semesterNumber}-${ist.monthKey}`,
    studentRoll: studentRoll.trim().toUpperCase(),
    studentName,
    academicYear,
    semesterNumber,
    reportingMonth: ist.monthKey,
    totalConducted: summary.conducted,
    totalAttended,
    overallPct: summary.overallPct,
    requirementPct: OVERALL_ATTENDANCE_THRESHOLD_PCT,
    subjects,
    warnings,
    meetsRequirements: warnings.length === 0,
    isPrivateToStudent: true,
    generatedAt: new Date(nowMs).toISOString(),
    deliveryStatus: "DELIVERED",
  };
}
