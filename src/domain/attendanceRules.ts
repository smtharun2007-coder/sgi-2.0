import type {
  AttendanceBatchStudent,
  AttendanceMarkStatus,
  AttendanceOdApplication,
  AttendanceSessionRecord,
  BatchAssignment,
  DailyAlterationType,
  DailyTimetableAlteration,
  DayOfWeek,
  HalfDaySessionSlot,
  OdActivityCategory,
  OdActivityLevel,
  OdOrganizerType,
  ResolvedDailyPeriod,
  ResolvedDailySchedule,
  StudentPeriodAttendanceMark,
  StudentSubjectAttendanceMetric,
  TimeSlotMaster,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";

export const OD_ACTIVITY_LEVELS: readonly OdActivityLevel[] = [
  "Institution Level",
  "Department Level",
  "Outside Institution",
] as const;

export const OD_ACTIVITY_CATEGORIES: readonly OdActivityCategory[] = [
  "Hackathon",
  "Sports",
  "Internship",
  "Workshop",
  "Seminar",
  "Conference",
  "Paper Presentation",
  "Project Competition",
  "Technical Symposium",
  "Cultural Event",
  "Placement Activity",
  "Industrial Visit",
  "Other",
] as const;

export function resolveOrganizerType(level: OdActivityLevel): OdOrganizerType {
  if (level === "Institution Level") return "Institution";
  if (level === "Department Level") return "Department";
  return "External Organization";
}

export function validateOdSupportingDocument(
  fileName: string,
  mimeType?: string,
  sizeBytes?: number
): void {
  if (!fileName.trim()) {
    throw new Error("Supporting proof document is compulsory for OD requests.");
  }
  const allowedExt = /\.(pdf|jpg|jpeg|png)$/i.test(fileName.trim());
  const allowedMime =
    !mimeType ||
    ["application/pdf", "image/jpeg", "image/jpg", "image/png"].includes(
      mimeType.toLowerCase()
    );
  if (!allowedExt || !allowedMime) {
    throw new Error("Supporting document must be a PDF, JPG, or PNG file.");
  }
  if (sizeBytes !== undefined && sizeBytes > 5 * 1024 * 1024) {
    throw new Error("Supporting document must be 5 MB or smaller.");
  }
}

/**
 * Computes the last eligible working date (Day 3 inclusive of OD date, skipping holidays).
 */
export function getOdDeadlineDateIso(
  odStartDate: string,
  batchCode: string,
  calendar: WorkingCalendarConfig
): string {
  if (!odStartDate) return "";
  let cursor = odStartDate;
  let workingDaysCounted = 0;
  let safety = 0;
  let lastEligible = odStartDate;
  while (workingDaysCounted < 3 && safety < 60) {
    const info = checkDayWorkingStatus(cursor, batchCode, calendar);
    if (info.isWorking) {
      workingDaysCounted += 1;
      lastEligible = cursor;
    }
    cursor = addDaysIso(cursor, 1);
    safety += 1;
  }
  return lastEligible;
}

/**
 * Pure Attendance Management Business Logic Engine.
 * Enforces batch authorization, dynamic timetable resolution, daily alterations,
 * period-wise rules, OD eligibility (3-working-day deadline, holiday exclusion),
 * percentage calculation, and 4-day OD proof cleanup without mutating permanent templates.
 */

export function buildAttendanceSessionId(
  batchCode: string,
  semesterNumber: number,
  date: string,
  periodCode: string
): string {
  return `ATT-${batchCode.trim().toUpperCase()}-${semesterNumber}-${date}-${periodCode.trim().toUpperCase()}`;
}

export function getDayOfWeekFromIsoDate(dateStr: string): DayOfWeek {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const map: DayOfWeek[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return map[dt.getUTCDay()] ?? "Mon";
}

export function addDaysIso(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function getAuthorizedBatchesForUser(
  allBatches: BatchAssignment[],
  userId: string,
  role: "student" | "mentor" | "admin",
  studentBatchCode?: string
): BatchAssignment[] {
  if (role === "admin") return allBatches;
  if (role === "mentor") {
    const norm = userId.trim().toUpperCase();
    return allBatches.filter((b) => b.mentorId.toUpperCase() === norm);
  }
  if (role === "student" && studentBatchCode) {
    return allBatches.filter(
      (b) => b.batchCode.toUpperCase() === studentBatchCode.trim().toUpperCase()
    );
  }
  return [];
}

export function assertMentorAuthorizedForBatch(
  allBatches: BatchAssignment[],
  actorId: string,
  actorRole: string,
  batchCode: string
): BatchAssignment {
  const target = allBatches.find(
    (b) => b.batchCode.toUpperCase() === batchCode.trim().toUpperCase()
  );
  if (!target) {
    throw new Error(`Batch "${batchCode}" not found.`);
  }
  if (actorRole === "admin") return target;
  if (
    actorRole !== "mentor" ||
    target.mentorId.toUpperCase() !== actorId.trim().toUpperCase()
  ) {
    throw new Error(
      `Unauthorized: Mentor ${actorId} is not assigned to batch ${batchCode}.`
    );
  }
  return target;
}

export function checkDayWorkingStatus(
  dateStr: string,
  batchCode: string,
  calendar: WorkingCalendarConfig
): {
  isWorking: boolean;
  isHoliday: boolean;
  holidayReason?: string;
  isSpecialWorkingDay: boolean;
  effectiveDayOfWeek: DayOfWeek;
} {
  const special = calendar.specialWorkingDays.find(
    (sw) =>
      sw.date === dateStr &&
      (!sw.batchCodes ||
        sw.batchCodes.length === 0 ||
        sw.batchCodes.includes(batchCode))
  );
  const holiday = calendar.holidays.find(
    (h) =>
      h.date === dateStr &&
      (!h.batchCodes ||
        h.batchCodes.length === 0 ||
        h.batchCodes.includes(batchCode))
  );

  if (special) {
    return {
      isWorking: true,
      isHoliday: false,
      isSpecialWorkingDay: true,
      effectiveDayOfWeek: special.templateDayOfWeek,
    };
  }

  if (holiday) {
    return {
      isWorking: false,
      isHoliday: true,
      holidayReason: `${holiday.name} (${holiday.type === "SPECIAL_HOLIDAY" ? "Special Holiday" : "Planned Holiday"})`,
      isSpecialWorkingDay: false,
      effectiveDayOfWeek: getDayOfWeekFromIsoDate(dateStr),
    };
  }

  const dow = getDayOfWeekFromIsoDate(dateStr);
  if (dow === "Sun" && calendar.sundayHoliday) {
    return {
      isWorking: false,
      isHoliday: true,
      holidayReason: "Sunday Weekly Holiday",
      isSpecialWorkingDay: false,
      effectiveDayOfWeek: dow,
    };
  }
  if (dow === "Sat" && calendar.saturdayMode === "HOLIDAY") {
    return {
      isWorking: false,
      isHoliday: true,
      holidayReason: "Saturday Institutional Holiday",
      isSpecialWorkingDay: false,
      effectiveDayOfWeek: dow,
    };
  }

  return {
    isWorking: true,
    isHoliday: false,
    isSpecialWorkingDay: false,
    effectiveDayOfWeek: dow,
  };
}

/**
 * Resolves the effective daily timetable for (batchCode, semester, date) by overlaying
 * approved DailyTimetableAlterations on top of permanent WeeklyTimetableEntries
 * without mutating the base weekly template.
 */
export function resolveDailyTimetable(params: {
  date: string;
  batchCode: string;
  academicYear: string;
  semesterNumber: number;
  timeSlots: TimeSlotMaster[];
  weeklyTemplate: WeeklyTimetableEntry[];
  alterations: DailyTimetableAlteration[];
  calendar: WorkingCalendarConfig;
}): ResolvedDailySchedule {
  const dayStatus = checkDayWorkingStatus(
    params.date,
    params.batchCode,
    params.calendar
  );

  const dayAlts = params.alterations.filter(
    (a) =>
      a.effectiveDate === params.date &&
      a.semesterNumber === params.semesterNumber &&
      a.batchCodes.includes(params.batchCode)
  );

  const fullDayCancel = dayAlts.find((a) => a.type === "FULL_DAY_CANCELLED");
  const slotByCode = new Map(params.timeSlots.map((t) => [t.periodCode, t]));
  const hasSundayDateSchedule =
    dayStatus.holidayReason === "Sunday Weekly Holiday" &&
    dayAlts.some((a) => a.type === "EXTRA_CLASS" || a.type === "COLLEGE_EVENT");

  // Holidays generate NO normal classes; however a Sunday with explicit date-specific extra/Sunday classes renders ONLY those classes for that date
  if (dayStatus.isHoliday && !hasSundayDateSchedule) {
    return {
      date: params.date,
      batchCode: params.batchCode,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      isHoliday: true,
      holidayReason: dayStatus.holidayReason,
      isFullDayCancelled: false,
      isSpecialWorkingDay: false,
      periods: [],
    };
  }

  const dow = dayStatus.effectiveDayOfWeek;
  const baseRows =
    dow === "Sun" || hasSundayDateSchedule
      ? []
      : params.weeklyTemplate.filter(
        (w) =>
          w.batchCode === params.batchCode &&
          w.semesterNumber === params.semesterNumber &&
          w.dayOfWeek === dow
      );

  const periodsMap = new Map<string, ResolvedDailyPeriod>();

  for (const row of baseRows) {
    const slot = slotByCode.get(row.periodCode);
    periodsMap.set(row.periodCode, {
      periodCode: row.periodCode,
      periodNumber: slot?.periodNumber ?? (Number.parseInt(row.periodCode.replace(/\D/g, ""), 10) || 1),
      startTime: slot?.startTime ?? "09:00",
      endTime: slot?.endTime ?? "09:50",
      subjectCode: row.subjectCode,
      subjectName: row.subjectName,
      assignedFacultyName: row.facultyName,
      room: row.room,
      isCancelled: Boolean(fullDayCancel),
      cancelReason: fullDayCancel?.reason,
      isExtraClass: false,
      isNonTeachingEvent: false,
      originalScheduleLabel: `${row.subjectCode} ${row.subjectName} (${row.facultyName})`,
    });
  }

  // Apply daily alterations deterministically in order
  for (const alt of dayAlts) {
    if (alt.type === "FULL_DAY_CANCELLED") {
      for (const p of periodsMap.values()) {
        p.isCancelled = true;
        p.cancelReason = alt.reason;
        p.alterationNotes = `Full day cancelled: ${alt.reason}`;
      }
      continue;
    }

    if (alt.type === "PERIOD_EXCHANGE" && alt.exchangeWithPeriodCode) {
      const p1 = periodsMap.get(alt.periodCode);
      const p2 = periodsMap.get(alt.exchangeWithPeriodCode);
      if (p1 && p2) {
        const snapshot1 = {
          subjectCode: p1.subjectCode,
          subjectName: p1.subjectName,
          assignedFacultyName: p1.assignedFacultyName,
          room: p1.room,
        };
        p1.subjectCode = p2.subjectCode;
        p1.subjectName = p2.subjectName;
        p1.assignedFacultyName = p2.assignedFacultyName;
        p1.room = p2.room;
        p1.alterationNotes = `Exchanged with ${p2.periodCode}: ${alt.reason}`;

        p2.subjectCode = snapshot1.subjectCode;
        p2.subjectName = snapshot1.subjectName;
        p2.assignedFacultyName = snapshot1.assignedFacultyName;
        p2.room = snapshot1.room;
        p2.alterationNotes = `Exchanged with ${p1.periodCode}: ${alt.reason}`;
      }
      continue;
    }

    if (alt.type === "EXTRA_CLASS") {
      const slot = slotByCode.get(alt.periodCode);
      periodsMap.set(alt.periodCode, {
        periodCode: alt.periodCode,
        periodNumber:
          slot?.periodNumber ??
          (Number.parseInt(alt.periodCode.replace(/\D/g, ""), 10) ||
            periodsMap.size + 1),
        startTime: alt.revisedStartTime || slot?.startTime || "15:40",
        endTime: alt.revisedEndTime || slot?.endTime || "16:30",
        subjectCode: alt.revisedSubjectCode || "EXTRA",
        subjectName: alt.revisedSubjectName || "Extra Teaching Session",
        assignedFacultyName: alt.revisedFacultyName || "Assigned Faculty",
        room: "Assigned Hall",
        isCancelled: false,
        isExtraClass: true,
        isNonTeachingEvent: false,
        alterationNotes: `Extra Teaching Class: ${alt.reason}`,
      });
      continue;
    }

    const target = periodsMap.get(alt.periodCode);
    if (!target && alt.type !== "COLLEGE_EVENT") continue;

    if (alt.type === "PERIOD_CANCELLED" && target) {
      target.isCancelled = true;
      target.cancelReason = alt.reason;
      target.alterationNotes = `Suspended (Class Not Held): ${alt.reason}`;
    } else if (alt.type === "SUBJECT_REPLACEMENT" && target) {
      target.subjectCode = alt.revisedSubjectCode || target.subjectCode;
      target.subjectName = alt.revisedSubjectName || target.subjectName;
      if (alt.revisedFacultyName) {
        target.substitutedFacultyName = alt.revisedFacultyName;
      }
      target.alterationNotes = `Subject replaced: ${alt.reason}`;
    } else if (alt.type === "FACULTY_SUBSTITUTION" && target) {
      target.substitutedFacultyName = alt.revisedFacultyName;
      target.alterationNotes = `Faculty substituted (${alt.revisedFacultyName}): ${alt.reason}`;
    } else if (alt.type === "TIMING_ALTERATION" && target) {
      if (alt.revisedStartTime) target.startTime = alt.revisedStartTime;
      if (alt.revisedEndTime) target.endTime = alt.revisedEndTime;
      target.alterationNotes = `Timing altered (${formatTimeRange12Hour(target.startTime, target.endTime)}): ${alt.reason}`;
    } else if (alt.type === "COLLEGE_EVENT") {
      if (alt.periodCode.trim().toUpperCase() === "ALL") {
        const applySlots =
          periodsMap.size > 0
            ? Array.from(periodsMap.values())
            : WEEKLY_ATTENDANCE_TIME_SLOTS.map((slot) => ({
                periodCode: slot.periodCode,
                periodNumber: slot.periodNumber,
                startTime: slot.startTime,
                endTime: slot.endTime,
                subjectCode: "COLLEGE_FUNCTION",
                subjectName: "College Function",
                assignedFacultyName: alt.publishedByName,
                room: "Main Auditorium",
                isCancelled: false,
                isExtraClass: false,
                isNonTeachingEvent: true,
              }));
        for (const p of applySlots) {
          periodsMap.set(p.periodCode, {
            ...p,
            isCancelled: false,
            isNonTeachingEvent: true,
            eventTitle: alt.eventTitle || "College Function",
            subjectCode: "COLLEGE_FUNCTION",
            subjectName: "College Function",
            alterationNotes: `College Function (${alt.eventTitle || alt.reason}): Included in day-wise attendance`,
          });
        }
      } else {
        const slot = slotByCode.get(alt.periodCode);
        const baseExisting = target ?? {
          periodCode: alt.periodCode,
          periodNumber:
            slot?.periodNumber ??
            (Number.parseInt(alt.periodCode.replace(/\D/g, ""), 10) || 1),
          startTime: alt.revisedStartTime || slot?.startTime || "10:45",
          endTime: alt.revisedEndTime || slot?.endTime || "12:25",
          subjectCode: "COLLEGE_FUNCTION",
          subjectName: "College Function",
          assignedFacultyName: alt.publishedByName,
          room: "Main Auditorium",
          isCancelled: false,
          isExtraClass: false,
          isNonTeachingEvent: true,
        };
        periodsMap.set(alt.periodCode, {
          ...baseExisting,
          isCancelled: false,
          isNonTeachingEvent: true,
          eventTitle: alt.eventTitle || "College Function",
          subjectCode: "COLLEGE_FUNCTION",
          subjectName: "College Function",
          alterationNotes: `College Function (${alt.eventTitle || alt.reason}): Included in day-wise attendance`,
        });
      }
    }
  }

  return {
    date: params.date,
    batchCode: params.batchCode,
    academicYear: params.academicYear,
    semesterNumber: params.semesterNumber,
    isHoliday: false,
    isFullDayCancelled: Boolean(fullDayCancel),
    isSpecialWorkingDay: dayStatus.isSpecialWorkingDay,
    periods: Array.from(periodsMap.values()).sort(
      (a, b) => a.periodNumber - b.periodNumber
    ),
  };
}

/**
 * Counts working days inclusively between two ISO dates [fromDate, toDate], excluding holidays.
 */
export function countWorkingDaysInclusive(
  fromDate: string,
  toDate: string,
  batchCode: string,
  calendar: WorkingCalendarConfig
): number {
  if (toDate < fromDate) return 0;
  let cursor = fromDate;
  let count = 0;
  let safety = 0;
  while (cursor <= toDate && safety < 180) {
    const info = checkDayWorkingStatus(cursor, batchCode, calendar);
    if (info.isWorking) count += 1;
    cursor = addDaysIso(cursor, 1);
    safety += 1;
  }
  return count;
}

export function validateSessionSave(params: {
  session: AttendanceSessionRecord;
  resolvedPeriod: ResolvedDailyPeriod | undefined;
  batchStudents: AttendanceBatchStudent[];
  mode: "DRAFT" | "SUBMIT";
  actorId: string;
  actorRole: string;
}): void {
  if (!params.resolvedPeriod) {
    throw new Error(
      `Period ${params.session.periodCode} does not exist in the approved schedule for ${params.session.date}.`
    );
  }
  if (params.resolvedPeriod.isCancelled) {
    throw new Error(
      `Cannot mark attendance: period ${params.session.periodCode} is Cancelled (${params.resolvedPeriod.cancelReason ?? "cancelled"}).`
    );
  }
  if (params.session.status === "Closed" && params.actorRole !== "admin") {
    throw new Error(
      "Attendance session is Closed. An Admin must reopen it with an audit reason before modifications."
    );
  }
  if (params.mode === "SUBMIT") {
    const unmarked = params.batchStudents.filter((s) => {
      const rec = params.session.records[s.rollNo];
      return !rec || rec.status === "UNMARKED";
    });
    if (unmarked.length > 0) {
      throw new Error(
        `${unmarked.length} student(s) remain UNMARKED. Mark every student in ${params.session.batchCode} before submitting.`
      );
    }
  }
}

export function summarizeSessionCounts(
  batchStudents: AttendanceBatchStudent[],
  records: Record<string, StudentPeriodAttendanceMark>
) {
  let present = 0;
  let absent = 0;
  let od = 0;
  let eventParticipated = 0;
  let unmarked = 0;

  for (const stu of batchStudents) {
    const st: AttendanceMarkStatus = records[stu.rollNo]?.status ?? "UNMARKED";
    if (st === "PRESENT") present += 1;
    else if (st === "ABSENT") absent += 1;
    else if (st === "OD") od += 1;
    else if (st === "EVENT_PARTICIPATED") eventParticipated += 1;
    else unmarked += 1;
  }

  return {
    total: batchStudents.length,
    present,
    absent,
    od,
    eventParticipated,
    unmarked,
  };
}

/**
 * Validates all OD submission & re-approval eligibility rules (Sections 1, 2, 3, 5).
 */
export function validateOdApplicationSubmission(params: {
  studentRoll: string;
  batchCode: string;
  activityLevel?: OdActivityLevel;
  eventTitle?: string;
  activityCategory?: OdActivityCategory;
  customCategory?: string;
  organizerName?: string;
  dateFrom: string;
  dateTo: string;
  periodCodes: string[];
  selectedDatesPeriods?: Record<string, string[]>;
  reason: string;
  attachmentName: string;
  attachmentMimeType?: string;
  attachmentSizeBytes?: number;
  applyDateIso: string;
  calendar: WorkingCalendarConfig;
  existingOds: AttendanceOdApplication[];
  sessions: AttendanceSessionRecord[];
  ignoreOdId?: string;
  skipDeadlineCheck?: boolean;
}): { matchingSessions: AttendanceSessionRecord[] } {
  validateOdSupportingDocument(
    params.attachmentName,
    params.attachmentMimeType,
    params.attachmentSizeBytes
  );
  if (params.eventTitle !== undefined && !params.eventTitle.trim()) {
    throw new Error("Title of the Event is mandatory.");
  }
  if (
    params.activityCategory === "Other" &&
    params.customCategory !== undefined &&
    !params.customCategory.trim()
  ) {
    throw new Error("Specify the custom activity category when 'Other' is selected.");
  }
  if (params.organizerName !== undefined && !params.organizerName.trim()) {
    throw new Error("Organizing institution or department name is mandatory.");
  }
  if (params.reason.trim().length < 8) {
    throw new Error("Provide a clear reason (minimum 8 characters).");
  }
  if (!params.dateFrom || !params.dateTo || params.dateTo < params.dateFrom) {
    throw new Error("Select a valid date range for the OD request.");
  }
  if (params.periodCodes.length === 0) {
    throw new Error("Select at least one scheduled period for the OD application.");
  }

  // 3-working-days deadline rule including OD date itself, excluding holidays!
  if (!params.skipDeadlineCheck) {
    const workingDaysElapsed = countWorkingDaysInclusive(
      params.dateFrom,
      params.applyDateIso,
      params.batchCode,
      params.calendar
    );
    if (params.applyDateIso < params.dateFrom) {
      throw new Error(
        "OD application is unavailable because attendance has not yet been marked for the selected session."
      );
    }
    if (workingDaysElapsed > 3) {
      throw new Error(
        `OD application window closed: ${workingDaysElapsed} working days elapsed since ${params.dateFrom} (maximum 3 working days inclusive, excluding holidays).`
      );
    }
  }

  // Prevent duplicate or overlapping OD requests
  for (const existing of params.existingOds) {
    if (params.ignoreOdId && existing.id === params.ignoreOdId) continue;
    if (existing.studentRoll !== params.studentRoll) continue;
    if (existing.status === "REJECTED" || existing.status === "CANCELLED") continue;
    const datesOverlap =
      params.dateFrom <= existing.dateTo && params.dateTo >= existing.dateFrom;
    if (!datesOverlap) continue;
    const periodOverlap = params.periodCodes.some((p) =>
      existing.periodCodes.includes(p)
    );
    if (periodOverlap) {
      throw new Error(
        `Duplicate or overlapping OD request (${existing.id}) already exists for the selected period(s) and date range.`
      );
    }
  }

  // Filter sessions in batch matching requested dates & periods (supporting per-date period map if provided)
  const matchingSessions = params.sessions.filter((s) => {
    if (
      s.batchCode !== params.batchCode ||
      s.date < params.dateFrom ||
      s.date > params.dateTo ||
      s.isNonTeachingEvent ||
      s.status === "Cancelled"
    ) {
      return false;
    }
    const dayPeriods = params.selectedDatesPeriods?.[s.date] ?? params.periodCodes;
    return dayPeriods.includes(s.periodCode);
  });

  if (matchingSessions.length === 0) {
    throw new Error(
      "OD application is unavailable because attendance has not yet been marked for the selected session."
    );
  }

  for (const sess of matchingSessions) {
    if (sess.status === "Awaiting Attendance" || sess.status === "Scheduled") {
      throw new Error(
        "OD application is unavailable because attendance has not yet been marked for the selected session."
      );
    }
    const rec = sess.records[params.studentRoll];
    if (!rec || rec.status === "UNMARKED") {
      throw new Error(
        "OD application is unavailable because attendance has not yet been marked for the selected session."
      );
    }
    if (rec.status === "PRESENT") {
      throw new Error(
        "OD application cannot be submitted for a session already marked Present."
      );
    }
    if (rec.status === "OD") {
      throw new Error(
        "Approved OD already exists for the selected session and cannot be submitted again."
      );
    }
  }

  return { matchingSessions };
}

function parseTimeToMinutes(timeStr?: string): number | null {
  if (!timeStr) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Classifies a period into Morning (ending <= 12:25 PM) or Afternoon (starting >= 1:25 PM / afternoon),
 * respecting configured semester timetable slots and supporting >7 periods dynamically.
 */
export function classifyPeriodHalfDay(
  period: {
    periodCode: string;
    periodNumber?: number;
    startTime?: string;
    endTime?: string;
  },
  timeSlots?: TimeSlotMaster[]
): HalfDaySessionSlot {
  const configured = timeSlots?.find(
    (s) => s.periodCode.toUpperCase() === period.periodCode.trim().toUpperCase()
  );
  const startMin = parseTimeToMinutes(configured?.startTime ?? period.startTime);
  const endMin = parseTimeToMinutes(configured?.endTime ?? period.endTime);

  const morningEndCutoff = 12 * 60 + 25; // 12:25 PM
  const afternoonStartCutoff = 13 * 60; // 1:00 PM+ (covers 1:20 PM & 1:25 PM onwards)

  if (startMin !== null && startMin >= afternoonStartCutoff) {
    return "AFTERNOON";
  }
  if (endMin !== null && endMin <= morningEndCutoff) {
    return "MORNING";
  }

  const pNum =
    configured?.periodNumber ??
    period.periodNumber ??
    (Number.parseInt(period.periodCode.replace(/\D/g, ""), 10) || 1);
  return pNum <= 4 ? "MORNING" : "AFTERNOON";
}

/**
 * Resolves anchor periods for Morning (H1) and Afternoon (H5) from configured timetable slots.
 */
export function resolveHalfDayAnchors(timeSlots?: TimeSlotMaster[]): {
  morningAnchorCode: string;
  afternoonAnchorCode: string;
} {
  if (!timeSlots || timeSlots.length === 0) {
    return { morningAnchorCode: "H1", afternoonAnchorCode: "H5" };
  }
  const sorted = [...timeSlots].sort((a, b) => a.periodNumber - b.periodNumber);
  const morningFirst = sorted.find(
    (s) => classifyPeriodHalfDay(s, sorted) === "MORNING"
  );
  const afternoonFirst = sorted.find(
    (s) => classifyPeriodHalfDay(s, sorted) === "AFTERNOON"
  );
  return {
    morningAnchorCode: morningFirst?.periodCode ?? "H1",
    afternoonAnchorCode: afternoonFirst?.periodCode ?? "H5",
  };
}

export interface HalfDayUnitBreakdown {
  date: string;
  session: HalfDaySessionSlot;
  anchorPeriodCode: string;
  anchorSubjectCode: string;
  effectiveStatus: "PRESENT" | "OD" | "ABSENT";
  coveredPeriodCodes: string[];
}

export interface StudentHalfDayAttendanceSummary {
  subjects: StudentSubjectAttendanceMetric[];
  /** Calculated half-day attendance units (Morning + Afternoon) — no period double-counting */
  conducted: number;
  present: number;
  absent: number;
  od: number;
  overallPct: number;
  morningUnits: number;
  morningPresentOrOd: number;
  afternoonUnits: number;
  afternoonPresentOrOd: number;
  halfDayUnits: HalfDayUnitBreakdown[];
  /** Preserved raw period-level tallies kept separate from half-day units */
  rawPeriods: {
    conducted: number;
    present: number;
    absent: number;
    od: number;
    percentage: number;
  };
  pendingSessionsExcluded: number;
}

export interface BatchHalfDayReportSummary {
  batchCode: string;
  conductedHalfDayUnits: number;
  effectivePresentUnits: number;
  absentUnits: number;
  odUnits: number;
  avgPct: number;
  studentSummaries: Array<{
    rollNo: string;
    name: string;
    summary: StudentHalfDayAttendanceSummary;
  }>;
}

/**
 * Computes Student overall and subject-wise attendance using the Morning (H1) / Afternoon (H5)
 * Half-Day Attendance rule:
 * - Morning (H1..H4, <=12:25 PM): H1 Absent -> entire Morning Absent; H1 Present/OD -> entire Morning Present.
 * - Afternoon (H5 onwards, >=1:25 PM): H5 Absent -> entire Afternoon Absent; H5 Present/OD -> entire Afternoon Present.
 * - Applies half-day results to both overall half-day units and subject-wise percentages without overwriting raw marks.
 * - Excludes holidays, cancelled periods, non-teaching events, and incomplete/unmarked sessions.
 */
export function computeStudentSubjectAttendance(
  sessions: AttendanceSessionRecord[],
  studentRoll: string,
  catalog: Array<{ code: string; name: string; facultyName: string }>,
  options?: {
    timeSlots?: TimeSlotMaster[];
    calendar?: WorkingCalendarConfig;
    batchCode?: string;
  }
): StudentHalfDayAttendanceSummary {
  const { morningAnchorCode, afternoonAnchorCode } = resolveHalfDayAnchors(
    options?.timeSlots
  );

  const byCode = new Map<
    string,
    {
      name: string;
      facultyName: string;
      conducted: number;
      present: number;
      absent: number;
      od: number;
      rawConducted: number;
      rawPresent: number;
      rawAbsent: number;
      rawOd: number;
    }
  >();

  for (const item of catalog) {
    byCode.set(item.code, {
      name: item.name,
      facultyName: item.facultyName,
      conducted: 0,
      present: 0,
      absent: 0,
      od: 0,
      rawConducted: 0,
      rawPresent: 0,
      rawAbsent: 0,
      rawOd: 0,
    });
  }

  let rawConducted = 0;
  let rawPresent = 0;
  let rawAbsent = 0;
  let rawOd = 0;
  let pendingSessionsExcluded = 0;

  // Group eligible completed sessions by date + half-day block
  const halfDayGroups = new Map<
    string,
    {
      date: string;
      slot: HalfDaySessionSlot;
      sessions: AttendanceSessionRecord[];
    }
  >();
  const pendingNonSuspendedAnchors = new Set<string>();

  for (const sess of sessions) {
    // Suspended / Cancelled classes were not held and are excluded; College Function periods ARE counted.
    if (sess.status === "Cancelled") continue;

    // Rule 7: Holidays must not contribute to attendance calculations
    if (options?.calendar) {
      const targetBatch = options.batchCode ?? sess.batchCode;
      if (!checkDayWorkingStatus(sess.date, targetBatch, options.calendar).isWorking) {
        continue;
      }
    }

    const slot = classifyPeriodHalfDay(sess, options?.timeSlots);
    const key = `${sess.date}__${slot}`;
    const expectedAnchorCode =
      slot === "MORNING" ? morningAnchorCode : afternoonAnchorCode;

    // Rule 8: Apply calculation only after relevant attendance marking is completed
    const isCompleted = sess.status === "Submitted" || sess.status === "Closed";
    const mark = sess.records[studentRoll];
    if (
      !isCompleted ||
      !mark ||
      mark.status === "UNMARKED"
    ) {
      if (sess.periodCode.toUpperCase() === expectedAnchorCode.toUpperCase()) {
        pendingNonSuspendedAnchors.add(key);
      }
      if (mark?.status !== "EVENT_PARTICIPATED") {
        pendingSessionsExcluded += 1;
      }
      continue;
    }
    if (mark.status === "EVENT_PARTICIPATED") continue;

    // Accumulate preserved raw period tallies (completely separated from half-day units)
    rawConducted += 1;
    if (mark.status === "PRESENT") rawPresent += 1;
    else if (mark.status === "OD") rawOd += 1;
    else if (mark.status === "ABSENT") rawAbsent += 1;

    const rawRow = byCode.get(sess.subjectCode) ?? {
      name: sess.subjectName,
      facultyName: sess.substitutedFacultyName || sess.assignedFacultyName,
      conducted: 0,
      present: 0,
      absent: 0,
      od: 0,
      rawConducted: 0,
      rawPresent: 0,
      rawAbsent: 0,
      rawOd: 0,
    };
    rawRow.rawConducted += 1;
    if (mark.status === "PRESENT") rawRow.rawPresent += 1;
    else if (mark.status === "OD") rawRow.rawOd += 1;
    else if (mark.status === "ABSENT") rawRow.rawAbsent += 1;
    byCode.set(sess.subjectCode, rawRow);

    const grp = halfDayGroups.get(key) ?? {
      date: sess.date,
      slot,
      sessions: [],
    };
    grp.sessions.push(sess);
    halfDayGroups.set(key, grp);
  }

  // Evaluate each completed half-day group strictly from anchor period (H1 for Morning, H5 for Afternoon)
  const halfDayUnits: HalfDayUnitBreakdown[] = [];
  let conductedHalfDays = 0;
  let presentHalfDays = 0;
  let absentHalfDays = 0;
  let odHalfDays = 0;
  let morningUnits = 0;
  let morningPresentOrOd = 0;
  let afternoonUnits = 0;
  let afternoonPresentOrOd = 0;

  const sortedGroupKeys = Array.from(halfDayGroups.keys()).sort();
  for (const key of sortedGroupKeys) {
    const grp = halfDayGroups.get(key)!;
    const orderedSessions = grp.sessions
      .slice()
      .sort((a, b) => a.periodNumber - b.periodNumber);
    const expectedAnchorCode =
      grp.slot === "MORNING" ? morningAnchorCode : afternoonAnchorCode;
    // Prefer H1 (Morning) / H5 (Afternoon).
    // If H1/H5 is held normally but still awaiting attendance, wait for H1/H5 rather than jumping to H2/H6.
    // Only when H1/H5 is Suspended (Cancelled / not held), fall back to H2 (Morning) / H6 (Afternoon).
    const primaryAnchor = orderedSessions.find(
      (s) => s.periodCode.toUpperCase() === expectedAnchorCode.toUpperCase()
    );
    if (!primaryAnchor && pendingNonSuspendedAnchors.has(key)) {
      continue;
    }
    const fallbackAnchor = orderedSessions.find((s) => {
      const m = s.records[studentRoll];
      return (
        m &&
        (m.status === "PRESENT" || m.status === "OD" || m.status === "ABSENT")
      );
    });
    const anchorSess = primaryAnchor ?? fallbackAnchor;

    // Anchor session must exist, be completed, and have Present/OD/Absent mark
    if (!anchorSess) continue;
    const anchorMark = anchorSess.records[studentRoll];
    if (
      !anchorMark ||
      (anchorMark.status !== "PRESENT" &&
        anchorMark.status !== "OD" &&
        anchorMark.status !== "ABSENT")
    ) {
      continue;
    }

    const effectiveHalfDayStatus: "PRESENT" | "OD" | "ABSENT" = anchorMark.status;

    conductedHalfDays += 1;
    if (effectiveHalfDayStatus === "PRESENT") presentHalfDays += 1;
    else if (effectiveHalfDayStatus === "OD") odHalfDays += 1;
    else absentHalfDays += 1;

    if (grp.slot === "MORNING") {
      morningUnits += 1;
      if (effectiveHalfDayStatus !== "ABSENT") morningPresentOrOd += 1;
    } else {
      afternoonUnits += 1;
      if (effectiveHalfDayStatus !== "ABSENT") afternoonPresentOrOd += 1;
    }

    halfDayUnits.push({
      date: grp.date,
      session: grp.slot,
      anchorPeriodCode: anchorSess.periodCode,
      anchorSubjectCode: anchorSess.subjectCode,
      effectiveStatus: effectiveHalfDayStatus,
      coveredPeriodCodes: grp.sessions
        .slice()
        .sort((a, b) => a.periodNumber - b.periodNumber)
        .map((s) => s.periodCode),
    });

    // Rule 5: Apply this half-day result to subject-wise attendance percentage across all active periods in this half-day
    for (const sess of grp.sessions) {
      const row = byCode.get(sess.subjectCode) ?? {
        name: sess.subjectName,
        facultyName: sess.substitutedFacultyName || sess.assignedFacultyName,
        conducted: 0,
        present: 0,
        absent: 0,
        od: 0,
        rawConducted: 0,
        rawPresent: 0,
        rawAbsent: 0,
        rawOd: 0,
      };
      row.conducted += 1;
      if (effectiveHalfDayStatus === "PRESENT") row.present += 1;
      else if (effectiveHalfDayStatus === "OD") row.od += 1;
      else row.absent += 1;
      byCode.set(sess.subjectCode, row);
    }
  }

  const subjects: StudentSubjectAttendanceMetric[] = [];
  for (const [code, row] of byCode.entries()) {
    const effectivePresent = row.present + row.od;
    subjects.push({
      code,
      subjectName: row.name,
      facultyName: row.facultyName,
      conducted: row.conducted,
      present: row.present,
      absent: row.absent,
      od: row.od,
      percentage:
        row.conducted > 0
          ? Math.round((effectivePresent / row.conducted) * 1000) / 10
          : 0,
      rawConducted: row.rawConducted,
      rawPresent: row.rawPresent,
      rawAbsent: row.rawAbsent,
      rawOd: row.rawOd,
    });
  }

  const overallPct =
    conductedHalfDays > 0
      ? Math.round(((presentHalfDays + odHalfDays) / conductedHalfDays) * 1000) / 10
      : 0;

  return {
    subjects,
    conducted: conductedHalfDays,
    present: presentHalfDays,
    absent: absentHalfDays,
    od: odHalfDays,
    overallPct,
    morningUnits,
    morningPresentOrOd,
    afternoonUnits,
    afternoonPresentOrOd,
    halfDayUnits,
    rawPeriods: {
      conducted: rawConducted,
      present: rawPresent,
      absent: rawAbsent,
      od: rawOd,
      percentage:
        rawConducted > 0
          ? Math.round(((rawPresent + rawOd) / rawConducted) * 1000) / 10
          : 0,
    },
    pendingSessionsExcluded,
  };
}

/**
 * Shared cohort/batch half-day attendance calculation for Mentor & Admin reports,
 * matching Student calculations strictly with zero double-counting.
 */
export function computeBatchHalfDayReport(params: {
  batchCode: string;
  students: AttendanceBatchStudent[];
  sessions: AttendanceSessionRecord[];
  catalog: Array<{ code: string; name: string; facultyName: string }>;
  timeSlots?: TimeSlotMaster[];
  calendar?: WorkingCalendarConfig;
}): BatchHalfDayReportSummary {
  const batchSessions = params.sessions.filter(
    (s) => s.batchCode === params.batchCode
  );
  const batchStudents = params.students.filter(
    (s) => s.batchCode === params.batchCode
  );

  let conductedHalfDayUnits = 0;
  let effectivePresentUnits = 0;
  let absentUnits = 0;
  let odUnits = 0;

  const studentSummaries = batchStudents.map((stu) => {
    const summary = computeStudentSubjectAttendance(
      batchSessions,
      stu.rollNo,
      params.catalog,
      {
        timeSlots: params.timeSlots,
        calendar: params.calendar,
        batchCode: params.batchCode,
      }
    );
    conductedHalfDayUnits += summary.conducted;
    effectivePresentUnits += summary.present + summary.od;
    absentUnits += summary.absent;
    odUnits += summary.od;
    return {
      rollNo: stu.rollNo,
      name: stu.name,
      summary,
    };
  });

  const avgPct =
    conductedHalfDayUnits > 0
      ? Math.round((effectivePresentUnits / conductedHalfDayUnits) * 1000) / 10
      : 0;

  return {
    batchCode: params.batchCode,
    conductedHalfDayUnits,
    effectivePresentUnits,
    absentUnits,
    odUnits,
    avgPct,
    studentSummaries,
  };
}

/**
 * Automatically removes OD proof binary URLs 4 days after Mentor approval
 * while retaining application metadata, approval remarks & audit history.
 */
export function applyOdProofRetentionCleanup(
  ods: AttendanceOdApplication[],
  nowMs: number
): { cleaned: AttendanceOdApplication[]; purgedIds: string[] } {
  const purgedIds: string[] = [];
  const cleaned = ods.map((od) => {
    if (
      od.status === "APPROVED" &&
      od.proofExpiresAt &&
      !od.proofDeletedAt &&
      nowMs >= Date.parse(od.proofExpiresAt)
    ) {
      purgedIds.push(od.id);
      return {
        ...od,
        attachmentUrl: null,
        proofDeletedAt: new Date(nowMs).toISOString(),
      };
    }
    return od;
  });
  return { cleaned, purgedIds };
}

export const ATTENDANCE_AUTO_LOCK_HOURS = 14;
export const ATTENDANCE_AUTO_LOCK_MS = ATTENDANCE_AUTO_LOCK_HOURS * 60 * 60 * 1000;

/**
 * Evaluates effective attendance session lock state combining explicit lock (`locked = true`)
 * with the automatic 14-hour server deadline (`auto_lock_at`).
 */
export function resolveEffectiveAttendanceSessionLock(
  session: {
    locked: boolean;
    autoLockAt?: string | null;
    status?: string | null;
  },
  nowMs: number = Date.now()
): {
  effectiveLocked: boolean;
  autoLockedExpired: boolean;
  remainingMs: number;
  lockLabel: string;
} {
  if (session.locked) {
    return {
      effectiveLocked: true,
      autoLockedExpired: false,
      remainingMs: 0,
      lockLabel: "Locked (Admin unlock required)",
    };
  }

  if (session.autoLockAt) {
    const deadlineMs = Date.parse(session.autoLockAt);
    if (Number.isFinite(deadlineMs)) {
      const remainingMs = Math.max(0, deadlineMs - nowMs);
      if (remainingMs === 0) {
        return {
          effectiveLocked: true,
          autoLockedExpired: true,
          remainingMs: 0,
          lockLabel: "Auto-locked (14h elapsed)",
        };
      }
      const totalMins = Math.max(1, Math.ceil(remainingMs / 60_000));
      const hrs = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      const countdown = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
      return {
        effectiveLocked: false,
        autoLockedExpired: false,
        remainingMs,
        lockLabel: `Auto-locks in ${countdown}`,
      };
    }
  }

  return {
    effectiveLocked: false,
    autoLockedExpired: false,
    remainingMs: 0,
    lockLabel: "Unlocked",
  };
}

export const DEFAULT_ATTENDANCE_TIME_SLOTS: TimeSlotMaster[] = [
  { periodNumber: 1, periodCode: "H1", startTime: "08:45", endTime: "09:35" },
  { periodNumber: 2, periodCode: "H2", startTime: "09:35", endTime: "10:25" },
  { periodNumber: 3, periodCode: "H3", startTime: "10:45", endTime: "11:35" },
  { periodNumber: 4, periodCode: "H4", startTime: "11:35", endTime: "12:25" },
  { periodNumber: 5, periodCode: "H5", startTime: "13:25", endTime: "14:15" },
  { periodNumber: 6, periodCode: "H6", startTime: "14:15", endTime: "15:05" },
  { periodNumber: 7, periodCode: "H7", startTime: "15:25", endTime: "16:15" },
  { periodNumber: 8, periodCode: "H8", startTime: "16:15", endTime: "17:05" },
  { periodNumber: 9, periodCode: "H9", startTime: "17:05", endTime: "17:55" },
  { periodNumber: 10, periodCode: "H10", startTime: "17:55", endTime: "18:45" },
];

export function formatTime12Hour(timeStr: string | null | undefined): string {
  const raw = String(timeStr ?? "").trim();
  if (!raw) return "";
  if (/[ap]\.?m\.?/i.test(raw)) return raw;
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw);
  if (!match) return raw;
  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour24) || !Number.isFinite(minute) || hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) {
    return raw;
  }
  const period = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${String(hour12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${period}`;
}

export function formatTimeRange12Hour(
  startTime: string | null | undefined,
  endTime: string | null | undefined
): string {
  const start = formatTime12Hour(startTime);
  const end = formatTime12Hour(endTime);
  if (start && end) return `${start} – ${end}`;
  return start || end || "";
}

export const WEEKLY_ATTENDANCE_TIME_SLOTS: TimeSlotMaster[] =
  DEFAULT_ATTENDANCE_TIME_SLOTS.slice(0, 7);

export const EXTRA_ATTENDANCE_TIME_SLOTS: TimeSlotMaster[] =
  DEFAULT_ATTENDANCE_TIME_SLOTS.slice(7);

export function mapLiveWeeklyTimetableRow(row: Record<string, any>): WeeklyTimetableEntry {
  return {
    id: String(row.id ?? ""),
    batchCode: String(row.batch_no ?? ""),
    academicYear: String(row.academic_year ?? ""),
    semesterNumber: Number(row.semester_no ?? 1),
    dayOfWeek: String(row.day_of_week ?? "Mon") as Exclude<DayOfWeek, "Sun">,
    periodCode: String(row.period_code ?? `H${Number(row.period_no ?? 1)}`),
    subjectCode: String(row.subject_code ?? ""),
    subjectName: String(row.subject_name ?? ""),
    facultyId: String(row.created_by ?? ""),
    facultyName: String(row.faculty_name ?? ""),
    room: String(row.room ?? ""),
  };
}

export function mapLiveAlterationRow(row: Record<string, any>): DailyTimetableAlteration {
  return {
    id: String(row.id ?? ""),
    effectiveDate: String(row.effective_date ?? ""),
    academicYear: String(row.academic_year ?? ""),
    semesterNumber: Number(row.semester_no ?? 1),
    batchCodes: [String(row.batch_no ?? "")].filter(Boolean),
    type: String(row.alteration_type ?? "FACULTY_SUBSTITUTION") as DailyAlterationType,
    periodCode: String(row.period_code ?? "H1"),
    exchangeWithPeriodCode: row.exchange_with_period_code
      ? String(row.exchange_with_period_code)
      : undefined,
    revisedSubjectCode: row.revised_subject_code ? String(row.revised_subject_code) : undefined,
    revisedSubjectName: row.revised_subject_name ? String(row.revised_subject_name) : undefined,
    revisedFacultyName: row.revised_faculty_name ? String(row.revised_faculty_name) : undefined,
    revisedStartTime: row.revised_start_time ? String(row.revised_start_time) : undefined,
    revisedEndTime: row.revised_end_time ? String(row.revised_end_time) : undefined,
    eventTitle: row.event_title ? String(row.event_title) : undefined,
    isNonTeachingEvent: Boolean(row.is_non_teaching_event),
    reason: String(row.reason ?? ""),
    publishedBy: String(row.published_by ?? ""),
    publishedByName: String(row.published_by_name ?? ""),
    publishedAt: String(row.created_at ?? ""),
  };
}

export function buildLiveWorkingCalendarConfig(
  rulesRows: Array<Record<string, any>>,
  settingValue?: Record<string, any> | null
): WorkingCalendarConfig {
  const holidays = rulesRows
    .filter((r) => String(r.rule_kind ?? "") === "HOLIDAY")
    .map((r) => ({
      id: String(r.id ?? ""),
      date: String(r.rule_date ?? ""),
      name: String(r.name_reason ?? ""),
      type: (String(r.holiday_type ?? "PLANNED_HOLIDAY") === "SPECIAL_HOLIDAY"
        ? "SPECIAL_HOLIDAY"
        : "PLANNED_HOLIDAY") as "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY",
      batchCodes: r.batch_no ? [String(r.batch_no)] : undefined,
    }));
  const specialWorkingDays = rulesRows
    .filter((r) => String(r.rule_kind ?? "") === "SPECIAL_WORKING")
    .map((r) => ({
      id: String(r.id ?? ""),
      date: String(r.rule_date ?? ""),
      templateDayOfWeek: String(r.template_day ?? "Fri") as Exclude<DayOfWeek, "Sun">,
      reason: String(r.name_reason ?? ""),
      batchCodes: r.batch_no ? [String(r.batch_no)] : undefined,
    }));
  return {
    sundayHoliday: settingValue?.sundayHoliday !== false,
    saturdayMode: settingValue?.saturdayMode === "HOLIDAY" ? "HOLIDAY" : "WORKING",
    holidays,
    specialWorkingDays,
  };
}

export type LiveHalfDayMark = "PRESENT" | "OD" | "ABSENT";

export interface LiveHalfDayAttendanceSessionRow {
  id: string;
  session_date: string;
  period_no?: number | null;
  half_day_slot?: string | null;
  subject_code?: string | null;
  status?: string | null;
}

export interface LiveHalfDayAttendanceRecordRow {
  session_id: string;
  mark_status?: string | null;
}

export interface LiveHalfDaySubjectSummary {
  code: string;
  name: string;
  conducted: number;
  present: number;
  odApproved: number;
  absent: number;
  pct: number;
}

export interface LiveHalfDayDailyRecord {
  date: string;
  am: LiveHalfDayMark | "UNMARKED";
  pm: LiveHalfDayMark | "UNMARKED";
  subjects: string[];
}

export interface LiveHalfDayAttendanceResult {
  halfDayConducted: number;
  halfDayAttended: number;
  presentHalfDays: number;
  odHalfDays: number;
  absentHalfDays: number;
  morningUnits: number;
  morningPresentOrOd: number;
  afternoonUnits: number;
  afternoonPresentOrOd: number;
  overallHalfDayPct: number | null;
  subjects: LiveHalfDaySubjectSummary[];
  dailyRecords: LiveHalfDayDailyRecord[];
}

function normalizeLiveAttendanceMark(raw: unknown): LiveHalfDayMark | null {
  const upper = String(raw ?? "").trim().toUpperCase();
  if (upper === "PRESENT" || upper === "OD" || upper === "ABSENT") {
    return upper;
  }
  return null;
}

export function computeLiveHalfDayStudentAttendance(params: {
  sessions: LiveHalfDayAttendanceSessionRow[];
  records: LiveHalfDayAttendanceRecordRow[];
  subjectNamesByCode?: Map<string, string> | Record<string, string>;
}): LiveHalfDayAttendanceResult {
  const { sessions, records, subjectNamesByCode } = params;

  const getSubjectName = (code: string): string => {
    if (code.trim().toUpperCase() === "COLLEGE_FUNCTION") {
      return "College Function";
    }
    if (!subjectNamesByCode) return code;
    if (subjectNamesByCode instanceof Map) {
      return subjectNamesByCode.get(code) ?? code;
    }
    return subjectNamesByCode[code] ?? code;
  };

  const markBySession = new Map<string, LiveHalfDayMark>();
  for (const r of records) {
    const sid = String(r.session_id ?? "");
    const mark = normalizeLiveAttendanceMark(r.mark_status);
    if (sid && mark) {
      markBySession.set(sid, mark);
    }
  }

  const bySubject = new Map<
    string,
    { code: string; name: string; conducted: number; present: number; odApproved: number; absent: number }
  >();

  if (subjectNamesByCode instanceof Map) {
    for (const [code, name] of subjectNamesByCode.entries()) {
      bySubject.set(code, { code, name: name || code, conducted: 0, present: 0, odApproved: 0, absent: 0 });
    }
  } else if (subjectNamesByCode) {
    for (const [code, name] of Object.entries(subjectNamesByCode)) {
      bySubject.set(code, { code, name: name || code, conducted: 0, present: 0, odApproved: 0, absent: 0 });
    }
  }

  const byDate = new Map<
    string,
    {
      morning: LiveHalfDayAttendanceSessionRow[];
      afternoon: LiveHalfDayAttendanceSessionRow[];
      subjectTags: string[];
    }
  >();

  for (const sess of sessions) {
    if (String(sess.status ?? "").trim().toUpperCase() !== "CONDUCTED") continue;
    const dateIso = String(sess.session_date ?? "").trim();
    if (!dateIso) continue;

    const bucket = byDate.get(dateIso) ?? { morning: [], afternoon: [], subjectTags: [] };
    const slotStr = String(sess.half_day_slot ?? "").trim().toUpperCase();
    const periodNo = Number(sess.period_no ?? 1);
    const isMorning = slotStr.startsWith("AM") || (!slotStr.startsWith("PM") && periodNo <= 4);

    if (isMorning) {
      bucket.morning.push(sess);
    } else {
      bucket.afternoon.push(sess);
    }

    const mark = markBySession.get(String(sess.id ?? ""));
    const code = String(sess.subject_code ?? "GENERAL");
    if (mark) {
      bucket.subjectTags.push(`${code}:${mark}`);
    }
    byDate.set(dateIso, bucket);
  }

  let halfDayConducted = 0;
  let presentHalfDays = 0;
  let odHalfDays = 0;
  let absentHalfDays = 0;
  let morningUnits = 0;
  let morningPresentOrOd = 0;
  let afternoonUnits = 0;
  let afternoonPresentOrOd = 0;

  const dailyRecords: LiveHalfDayDailyRecord[] = [];
  const sortedDates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));

  const applyHalfDay = (
    slotSessions: LiveHalfDayAttendanceSessionRow[],
    isMorning: boolean
  ): LiveHalfDayMark | "UNMARKED" => {
    const ordered = slotSessions
      .slice()
      .sort((a, b) => Number(a.period_no ?? 99) - Number(b.period_no ?? 99));
    // Primary anchor: AM_H1 (Morning P1) / PM_H5 (Afternoon P5).
    // If H1 or H5 is suspended (not CONDUCTED), fall back cleanly to the earliest held period (H2 for Morning, H6 for Afternoon).
    const primaryAnchor = ordered.find((s) => {
      const slotStr = String(s.half_day_slot ?? "").trim().toUpperCase();
      const pNo = Number(s.period_no ?? 0);
      return isMorning
        ? slotStr === "AM_H1" || (slotStr === "" && pNo === 1)
        : slotStr === "PM_H5" || (slotStr === "" && pNo === 5);
    });
    const fallbackAnchor = ordered.find((s) =>
      Boolean(markBySession.get(String(s.id ?? "")))
    );
    const anchor = primaryAnchor ?? fallbackAnchor;
    if (!anchor) return "UNMARKED";

    const anchorMark = markBySession.get(String(anchor.id ?? ""));
    if (!anchorMark) return "UNMARKED";

    halfDayConducted += 1;
    if (anchorMark === "PRESENT") presentHalfDays += 1;
    else if (anchorMark === "OD") odHalfDays += 1;
    else absentHalfDays += 1;

    if (isMorning) {
      morningUnits += 1;
      if (anchorMark !== "ABSENT") morningPresentOrOd += 1;
    } else {
      afternoonUnits += 1;
      if (anchorMark !== "ABSENT") afternoonPresentOrOd += 1;
    }

    for (const sess of slotSessions) {
      const code = String(sess.subject_code ?? "GENERAL");
      const row = bySubject.get(code) ?? {
        code,
        name: getSubjectName(code),
        conducted: 0,
        present: 0,
        odApproved: 0,
        absent: 0,
      };
      row.conducted += 1;
      if (anchorMark === "PRESENT") row.present += 1;
      else if (anchorMark === "OD") row.odApproved += 1;
      else row.absent += 1;
      bySubject.set(code, row);
    }

    return anchorMark;
  };

  for (const dateIso of sortedDates) {
    const bucket = byDate.get(dateIso)!;
    const am = applyHalfDay(bucket.morning, true);
    const pm = applyHalfDay(bucket.afternoon, false);
    dailyRecords.push({
      date: dateIso,
      am,
      pm,
      subjects: bucket.subjectTags,
    });
  }

  const halfDayAttended = presentHalfDays + odHalfDays;
  const overallHalfDayPct =
    halfDayConducted > 0
      ? Math.round((halfDayAttended / halfDayConducted) * 1000) / 10
      : null;

  const subjects: LiveHalfDaySubjectSummary[] = Array.from(bySubject.values()).map((row) => ({
    ...row,
    pct:
      row.conducted > 0
        ? Math.round(((row.present + row.odApproved) / row.conducted) * 1000) / 10
        : 0,
  }));

  return {
    halfDayConducted,
    halfDayAttended,
    presentHalfDays,
    odHalfDays,
    absentHalfDays,
    morningUnits,
    morningPresentOrOd,
    afternoonUnits,
    afternoonPresentOrOd,
    overallHalfDayPct,
    subjects,
    dailyRecords,
  };
}

export type AttendanceDateFilterMode = "single" | "multiple" | "range";

export interface AttendanceDateFilterConfig {
  mode: AttendanceDateFilterMode;
  singleDate?: string;
  multipleDates?: string[];
  rangeStart?: string;
  rangeEnd?: string;
}

export function getDefaultSingleDateFilter(fallbackDate?: string): AttendanceDateFilterConfig {
  return {
    mode: "single",
    singleDate: (fallbackDate || new Date().toISOString().slice(0, 10)).trim(),
  };
}

export type BoundedDateQueryPlan =
  | { kind: "empty" }
  | { kind: "eq"; date: string }
  | { kind: "in"; dates: string[] }
  | { kind: "range"; startDate: string; endDate: string };

export function getBoundedDateQueryPlan(
  filter: AttendanceDateFilterConfig
): BoundedDateQueryPlan {
  if (filter.mode === "single") {
    const clean = String(filter.singleDate ?? "").trim();
    return clean ? { kind: "eq", date: clean } : { kind: "empty" };
  }
  if (filter.mode === "multiple") {
    const unique = Array.from(
      new Set((filter.multipleDates ?? []).map((d) => d.trim()).filter(Boolean))
    );
    return unique.length > 0 ? { kind: "in", dates: unique } : { kind: "empty" };
  }
  const rawStart = String(filter.rangeStart ?? "").trim();
  const rawEnd = String(filter.rangeEnd ?? "").trim();
  if (!rawStart && !rawEnd) return { kind: "empty" };
  const low = rawStart && rawEnd ? (rawStart <= rawEnd ? rawStart : rawEnd) : rawStart || rawEnd;
  const high = rawStart && rawEnd ? (rawStart <= rawEnd ? rawEnd : rawStart) : rawEnd || rawStart;
  return { kind: "range", startDate: low, endDate: high };
}

export function matchesAttendanceDateFilter(
  dateIso: string | null | undefined,
  filter: AttendanceDateFilterConfig
): boolean {
  const clean = String(dateIso ?? "").trim();
  if (!clean) return false;
  if (filter.mode === "single") {
    const target = String(filter.singleDate ?? "").trim();
    return target ? clean === target : false;
  }
  if (filter.mode === "multiple") {
    const list = (filter.multipleDates ?? []).map((d) => d.trim()).filter(Boolean);
    return list.length > 0 ? list.includes(clean) : false;
  }
  const rawStart = String(filter.rangeStart ?? "").trim();
  const rawEnd = String(filter.rangeEnd ?? "").trim();
  if (!rawStart && !rawEnd) return false;
  if (rawStart && rawEnd) {
    const low = rawStart <= rawEnd ? rawStart : rawEnd;
    const high = rawStart <= rawEnd ? rawEnd : rawStart;
    return clean >= low && clean <= high;
  }
  if (rawStart) return clean >= rawStart;
  return clean <= rawEnd;
}

export interface MonthCalendarDayCell {
  dateIso: string;
  dayNumber: number;
  inMonth: boolean;
  dayOfWeek: DayOfWeek;
}

const CALENDAR_DOW_MAP: readonly DayOfWeek[] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export function buildMonthCalendarGrid(monthCursor: string): MonthCalendarDayCell[] {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthCursor ?? "").trim());
  const now = new Date();
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const monthIdx0 = match ? Number(match[2]) - 1 : now.getUTCMonth();

  const firstOfMonth = new Date(Date.UTC(year, monthIdx0, 1));
  const lastOfMonth = new Date(Date.UTC(year, monthIdx0 + 1, 0));
  const daysInMonth = lastOfMonth.getUTCDate();

  // Monday-first grid offset: Mon=0 .. Sun=6
  const startOffset = (firstOfMonth.getUTCDay() + 6) % 7;
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const cells: MonthCalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(Date.UTC(year, monthIdx0, 1 - startOffset + i));
    const dateIso = dt.toISOString().slice(0, 10);
    cells.push({
      dateIso,
      dayNumber: dt.getUTCDate(),
      inMonth: dt.getUTCMonth() === monthIdx0 && dt.getUTCFullYear() === year,
      dayOfWeek: CALENDAR_DOW_MAP[dt.getUTCDay()] ?? "Mon",
    });
  }
  return cells;
}

export function shiftMonthCursor(monthCursor: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthCursor ?? "").trim());
  const now = new Date();
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const monthIdx0 = match ? Number(match[2]) - 1 : now.getUTCMonth();
  const shifted = new Date(Date.UTC(year, monthIdx0 + deltaMonths, 1));
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}
