/**
 * Relational Frontend Domain Schema for SGI 2.0 Attendance Management Module.
 * Designed for direct 1:1 mapping to Supabase PostgreSQL + RLS + RPCs in Phase 5.
 */

export type DayOfWeek = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

export type AttendanceMarkStatus =
  | "PRESENT"
  | "ABSENT"
  | "OD"
  | "EVENT_PARTICIPATED"
  | "UNMARKED";

export type AttendanceSessionStatus =
  | "Scheduled"
  | "Awaiting Attendance"
  | "In Progress"
  | "Submitted"
  | "Closed"
  | "Cancelled";

export type DailyAlterationType =
  | "PERIOD_CANCELLED"
  | "SUBJECT_REPLACEMENT"
  | "FACULTY_SUBSTITUTION"
  | "PERIOD_EXCHANGE"
  | "TIMING_ALTERATION"
  | "COLLEGE_EVENT"
  | "FULL_DAY_CANCELLED"
  | "EXTRA_CLASS";

export interface BatchAssignment {
  batchCode: string;
  department: string;
  sectionLabel: string;
  academicYear: string;
  semesterNumber: number;
  mentorId: string;
  mentorName: string;
}

export interface AttendanceBatchStudent {
  rollNo: string;
  regNo: string;
  name: string;
  batchCode: string;
  department: string;
  classSection: string;
  photoUrl: string | null;
}

export interface TimeSlotMaster {
  periodNumber: number;
  periodCode: string; // e.g. "H1", "H2", ..., "H8"
  startTime: string;  // "08:45"
  endTime: string;    // "09:35"
}

export interface SemesterSubjectCatalogItem {
  code: string;
  name: string;
  credits: number;
  facultyId: string;
  facultyName: string;
  batchCode: string;
  academicYear: string;
  semesterNumber: number;
}

export interface WeeklyTimetableEntry {
  id: string;
  batchCode: string;
  academicYear: string;
  semesterNumber: number;
  dayOfWeek: Exclude<DayOfWeek, "Sun">;
  periodCode: string;
  subjectCode: string;
  subjectName: string;
  facultyId: string;
  facultyName: string;
  room: string;
}

export interface AttendanceHoliday {
  id: string;
  date: string; // YYYY-MM-DD
  name: string;
  type: "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY";
  batchCodes?: string[]; // empty/undefined = all batches
}

export interface SpecialWorkingDay {
  id: string;
  date: string; // YYYY-MM-DD
  templateDayOfWeek: Exclude<DayOfWeek, "Sun">;
  reason: string;
  batchCodes?: string[];
}

export interface WorkingCalendarConfig {
  sundayHoliday: boolean;
  saturdayMode: "HOLIDAY" | "WORKING";
  holidays: AttendanceHoliday[];
  specialWorkingDays: SpecialWorkingDay[];
}

export interface DailyTimetableAlteration {
  id: string;
  effectiveDate: string; // YYYY-MM-DD
  academicYear: string;
  semesterNumber: number;
  batchCodes: string[];
  type: DailyAlterationType;
  periodCode: string; // e.g. "H3", or "ALL" for full-day
  exchangeWithPeriodCode?: string;
  revisedSubjectCode?: string;
  revisedSubjectName?: string;
  revisedFacultyName?: string;
  revisedStartTime?: string;
  revisedEndTime?: string;
  eventTitle?: string;
  isNonTeachingEvent?: boolean;
  reason: string;
  publishedBy: string;
  publishedByName: string;
  publishedAt: string;
}

export interface ResolvedDailyPeriod {
  periodCode: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  assignedFacultyName: string;
  substitutedFacultyName?: string;
  room: string;
  isCancelled: boolean;
  cancelReason?: string;
  isExtraClass: boolean;
  isNonTeachingEvent: boolean;
  eventTitle?: string;
  alterationNotes?: string;
  originalScheduleLabel?: string;
}

export interface ResolvedDailySchedule {
  date: string;
  batchCode: string;
  academicYear: string;
  semesterNumber: number;
  isHoliday: boolean;
  holidayReason?: string;
  isFullDayCancelled: boolean;
  isSpecialWorkingDay: boolean;
  periods: ResolvedDailyPeriod[];
}

export interface StudentPeriodAttendanceMark {
  studentRoll: string;
  status: AttendanceMarkStatus;
  markedBy: string;
  markedAt: string;
  odRequestId?: string;
  notes?: string;
}

export interface AttendanceSessionRecord {
  id: string; // e.g. "ATT-11TCS20-5-2026-12-04-H1"
  batchCode: string;
  department: string;
  academicYear: string;
  semesterNumber: number;
  date: string; // YYYY-MM-DD
  periodCode: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  assignedFacultyName: string;
  substitutedFacultyName?: string;
  isExtraClass: boolean;
  isNonTeachingEvent: boolean;
  eventTitle?: string;
  status: AttendanceSessionStatus;
  markedByMentorId?: string;
  markedAt?: string;
  submittedAt?: string;
  closedBy?: string;
  closedAt?: string;
  reopenedBy?: string;
  reopenedAt?: string;
  reopenReason?: string;
  records: Record<string, StudentPeriodAttendanceMark>;
}

export type OdActivityLevel =
  | "Institution Level"
  | "Department Level"
  | "Outside Institution";

export type OdActivityCategory =
  | "Hackathon"
  | "Sports"
  | "Internship"
  | "Workshop"
  | "Seminar"
  | "Conference"
  | "Paper Presentation"
  | "Project Competition"
  | "Technical Symposium"
  | "Cultural Event"
  | "Placement Activity"
  | "Industrial Visit"
  | "Other";

export type OdOrganizerType =
  | "Institution"
  | "Department"
  | "External Organization";

export interface OdApplicationSnapshot {
  eventTitle: string;
  activityLevel: OdActivityLevel;
  activityCategory: OdActivityCategory;
  customCategory?: string;
  organizerType: OdOrganizerType;
  organizerName: string;
  venue?: string;
  dateFrom: string;
  dateTo: string;
  periodCodes: string[];
  selectedDatesPeriods?: Record<string, string[]>;
  hoursLabel: string;
  reason: string;
  attachmentName: string;
  attachmentUrl?: string | null;
}

export interface OdModificationRequest {
  id: string;
  odRequestId: string;
  studentRoll: string;
  requestDate: string;
  reason: string;
  originalValues?: Partial<OdApplicationSnapshot>;
  requestedChanges?: Partial<OdApplicationSnapshot>;
  allowedFields?: Array<keyof OdApplicationSnapshot>;
  proposedReason?: string;
  proposedHoursLabel?: string;
  decision: "PENDING" | "APPROVED" | "REJECTED";
  decidedBy?: string;
  decisionDate?: string;
  decisionRemarks?: string;
}

export interface OdCancellationRecord {
  cancelledBy: string;
  cancelledRole: "mentor" | "admin";
  cancelledAt: string;
  reason: string;
  initiatedCorrectionIds?: string[];
}

export interface OdAttendanceUpdateRef {
  sessionId: string;
  date: string;
  periodCode: string;
  previousStatus: AttendanceMarkStatus;
  newStatus: AttendanceMarkStatus;
  updatedBy: string;
  updatedAt: string;
}

export interface AttendanceOdApplication {
  id: string;
  studentRoll: string;
  studentName: string;
  batchCode: string;
  academicYear?: string;
  semesterNumber?: number;
  assignedMentorId: string;
  type: "OD Request" | "Attendance Regularization" | "Medical Leave";
  activityLevel: OdActivityLevel;
  eventTitle: string;
  activityCategory: OdActivityCategory;
  customCategory?: string;
  organizerType: OdOrganizerType;
  organizerName: string;
  venue?: string;
  scopeMode: "INDIVIDUAL_PERIODS" | "FULL_DAY" | "MULTI_DAY";
  dateFrom: string;
  dateTo: string;
  periodCodes: string[];
  selectedDatesPeriods?: Record<string, string[]>;
  hoursLabel: string;
  reason: string;
  attachmentName: string;
  attachmentUrl?: string | null;
  attachmentMimeType?: string;
  attachmentSizeBytes?: number;
  proofApprovedAt?: string;
  proofExpiresAt?: string;
  proofDeletedAt?: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  submittedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  mentorRemarks?: string;
  modificationRequests: OdModificationRequest[];
  cancellationRecord?: OdCancellationRecord;
  attendanceUpdateRefs?: OdAttendanceUpdateRef[];
}

export interface AttendanceCorrectionRequest {
  id: string;
  sessionId: string;
  batchCode: string;
  date: string;
  periodCode: string;
  studentRoll: string;
  studentName: string;
  previousStatus: AttendanceMarkStatus;
  requestedStatus: AttendanceMarkStatus;
  reason: string;
  requestedByMentorId: string;
  requestedAt: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewedByAdminId?: string;
  reviewedAt?: string;
  adminRemarks?: string;
}

export interface AttendanceAuditLogEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorRole: "student" | "mentor" | "admin" | "system";
  action:
    | "SESSION_MARKED"
    | "SESSION_SUBMITTED"
    | "CORRECTION_REQUESTED"
    | "CORRECTION_APPLIED"
    | "CORRECTION_REJECTED"
    | "OD_SUBMITTED"
    | "OD_APPROVED_APPLIED"
    | "OD_REJECTED"
    | "OD_MOD_REQUESTED"
    | "OD_MOD_APPROVED"
    | "OD_MOD_REJECTED"
    | "OD_CANCELLED"
    | "OD_PROOF_PURGED"
    | "SESSION_CLOSED"
    | "SESSION_REOPENED"
    | "TIMETABLE_ALTERED";
  batchCode: string;
  sessionId?: string;
  studentRoll?: string;
  previousStatus?: string;
  newStatus?: string;
  odRequestId?: string;
  reason: string;
}

export type HalfDaySessionSlot = "MORNING" | "AFTERNOON";

export interface StudentSubjectAttendanceMetric {
  code: string;
  subjectName: string;
  facultyName: string;
  conducted: number;
  present: number;
  absent: number;
  od: number;
  percentage: number;
  rawConducted?: number;
  rawPresent?: number;
  rawAbsent?: number;
  rawOd?: number;
}
