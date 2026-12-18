import {
  applyOdProofRetentionCleanup,
  assertMentorAuthorizedForBatch,
  buildAttendanceSessionId,
  resolveDailyTimetable,
  resolveOrganizerType,
  validateOdApplicationSubmission,
  validateSessionSave,
} from "@/domain/attendanceRules";
import { notificationStore } from "@/services/notificationStore";
import type {
  AttendanceAuditLogEntry,
  AttendanceBatchStudent,
  AttendanceCorrectionRequest,
  AttendanceHoliday,
  AttendanceMarkStatus,
  AttendanceOdApplication,
  AttendanceSessionRecord,
  BatchAssignment,
  DailyTimetableAlteration,
  OdActivityCategory,
  OdActivityLevel,
  OdApplicationSnapshot,
  OdAttendanceUpdateRef,
  SemesterSubjectCatalogItem,
  SpecialWorkingDay,
  TimeSlotMaster,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";

export interface AttendanceStoreState {
  referenceDateIso: string; // Authoritative current school date for deadline/session checks ("2026-12-05")
  academicYears: string[];
  semesters: number[];
  batches: BatchAssignment[];
  students: AttendanceBatchStudent[];
  timeSlots: TimeSlotMaster[];
  subjectCatalog: SemesterSubjectCatalogItem[];
  weeklyTemplate: WeeklyTimetableEntry[];
  calendar: WorkingCalendarConfig;
  alterations: DailyTimetableAlteration[];
  sessions: AttendanceSessionRecord[];
  odRequests: AttendanceOdApplication[];
  corrections: AttendanceCorrectionRequest[];
  auditLogs: AttendanceAuditLogEntry[];
  notifications: Array<{
    id: string;
    recipientScope: string;
    title: string;
    message: string;
    createdAt: string;
  }>;
}

const STORAGE_KEY = "sgi-2-attendance-module-v1";
const listeners = new Set<() => void>();

function buildInitialAttendanceState(
  referenceDateIso = "2026-12-05"
): AttendanceStoreState {
  const batches: BatchAssignment[] = [
    {
      batchCode: "11TCS20",
      department: "CSE",
      sectionLabel: "CSE-A",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
    },
    {
      batchCode: "11TCS21",
      department: "CSE",
      sectionLabel: "CSE-B",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
    },
    {
      batchCode: "11TEC20",
      department: "ECE",
      sectionLabel: "ECE-A",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      mentorId: "MTR-ECE-003",
      mentorName: "Prof. S. Venkataraman",
    },
  ];

  const students: AttendanceBatchStudent[] = [
    // Batch 11TCS20 (CSE-A — MTR-CSE-014)
    {
      rollNo: "22CSE048",
      regNo: "INT22CSE0048",
      name: "Aarav Karthik",
      batchCode: "11TCS20",
      department: "CSE",
      classSection: "CSE-A",
      photoUrl: null,
    },
    {
      rollNo: "22CSE019",
      regNo: "INT22CSE0019",
      name: "Divya Bharathi",
      batchCode: "11TCS20",
      department: "CSE",
      classSection: "CSE-A",
      photoUrl: null,
    },
    {
      rollNo: "22CSE031",
      regNo: "INT22CSE0031",
      name: "Rohan Srinivasan",
      batchCode: "11TCS20",
      department: "CSE",
      classSection: "CSE-A",
      photoUrl: null,
    },
    // Batch 11TCS21 (CSE-B — also assigned to MTR-CSE-014)
    {
      rollNo: "22CSE064",
      regNo: "INT22CSE0064",
      name: "Nithya Narayanan",
      batchCode: "11TCS21",
      department: "CSE",
      classSection: "CSE-B",
      photoUrl: null,
    },
    {
      rollNo: "22CSE072",
      regNo: "INT22CSE0072",
      name: "Karthik Raj",
      batchCode: "11TCS21",
      department: "CSE",
      classSection: "CSE-B",
      photoUrl: null,
    },
    // Batch 11TEC20 (ECE-A — MTR-ECE-003 only)
    {
      rollNo: "22ECE012",
      regNo: "INT22ECE0012",
      name: "Keerthana Raj",
      batchCode: "11TEC20",
      department: "ECE",
      classSection: "ECE-A",
      photoUrl: null,
    },
    {
      rollNo: "22ECE028",
      regNo: "INT22ECE0028",
      name: "Praveen V",
      batchCode: "11TEC20",
      department: "ECE",
      classSection: "ECE-A",
      photoUrl: null,
    },
  ];

  // 8 configurable periods per day (not hardcoded 7!)
  const timeSlots: TimeSlotMaster[] = [
    { periodNumber: 1, periodCode: "H1", startTime: "08:45", endTime: "09:35" },
    { periodNumber: 2, periodCode: "H2", startTime: "09:35", endTime: "10:25" },
    { periodNumber: 3, periodCode: "H3", startTime: "10:45", endTime: "11:35" },
    { periodNumber: 4, periodCode: "H4", startTime: "11:35", endTime: "12:25" },
    { periodNumber: 5, periodCode: "H5", startTime: "13:25", endTime: "14:15" },
    { periodNumber: 6, periodCode: "H6", startTime: "14:15", endTime: "15:05" },
    { periodNumber: 7, periodCode: "H7", startTime: "15:25", endTime: "16:15" },
    { periodNumber: 8, periodCode: "H8", startTime: "16:15", endTime: "17:05" },
  ];

  const subjectCatalog: SemesterSubjectCatalogItem[] = [
    {
      code: "CS3501",
      name: "Distributed Systems",
      credits: 4,
      facultyId: "FAC-CSE-01",
      facultyName: "Dr. Meenakshi Sundaram",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3502",
      name: "Compiler Design",
      credits: 4,
      facultyId: "FAC-CSE-02",
      facultyName: "Prof. Karthikeyan R",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3503",
      name: "Machine Learning Foundations",
      credits: 3,
      facultyId: "FAC-CSE-03",
      facultyName: "Dr. Ananya Natarajan",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3504",
      name: "Cloud Native Architecture",
      credits: 3,
      facultyId: "FAC-CSE-04",
      facultyName: "Prof. Vignesh Kumar",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3505",
      name: "Computer Networks Lab",
      credits: 2,
      facultyId: "FAC-CSE-05",
      facultyName: "Prof. Balaji S",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3501",
      name: "Distributed Systems",
      credits: 4,
      facultyId: "FAC-CSE-01",
      facultyName: "Dr. Meenakshi Sundaram",
      batchCode: "11TCS21",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "CS3502",
      name: "Compiler Design",
      credits: 4,
      facultyId: "FAC-CSE-02",
      facultyName: "Prof. Karthikeyan R",
      batchCode: "11TCS21",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "EC3501",
      name: "VLSI Circuit Design",
      credits: 4,
      facultyId: "FAC-ECE-01",
      facultyName: "Prof. S. Venkataraman",
      batchCode: "11TEC20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
    {
      code: "EC3502",
      name: "Embedded Real-Time Systems",
      credits: 3,
      facultyId: "FAC-ECE-02",
      facultyName: "Dr. Gayathri N",
      batchCode: "11TEC20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
    },
  ];

  const weeklyTemplate: WeeklyTimetableEntry[] = [
    // 11TCS20 Mon..Fri
    { id: "wt-1", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Mon", periodCode: "H1", subjectCode: "CS3501", subjectName: "Distributed Systems", facultyId: "FAC-CSE-01", facultyName: "Dr. Meenakshi Sundaram", room: "CSE-301" },
    { id: "wt-2", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Mon", periodCode: "H2", subjectCode: "CS3502", subjectName: "Compiler Design", facultyId: "FAC-CSE-02", facultyName: "Prof. Karthikeyan R", room: "CSE-301" },
    { id: "wt-3", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Mon", periodCode: "H3", subjectCode: "CS3503", subjectName: "Machine Learning Foundations", facultyId: "FAC-CSE-03", facultyName: "Dr. Ananya Natarajan", room: "CSE-302" },
    { id: "wt-4", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Mon", periodCode: "H5", subjectCode: "CS3505", subjectName: "Computer Networks Lab", facultyId: "FAC-CSE-05", facultyName: "Prof. Balaji S", room: "LAB-2" },

    { id: "wt-5", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Tue", periodCode: "H1", subjectCode: "CS3503", subjectName: "Machine Learning Foundations", facultyId: "FAC-CSE-03", facultyName: "Dr. Ananya Natarajan", room: "CSE-301" },
    { id: "wt-6", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Tue", periodCode: "H2", subjectCode: "CS3504", subjectName: "Cloud Native Architecture", facultyId: "FAC-CSE-04", facultyName: "Prof. Vignesh Kumar", room: "CSE-304" },
    { id: "wt-7", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Tue", periodCode: "H5", subjectCode: "CS3501", subjectName: "Distributed Systems", facultyId: "FAC-CSE-01", facultyName: "Dr. Meenakshi Sundaram", room: "CSE-301" },

    { id: "wt-8", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Wed", periodCode: "H1", subjectCode: "CS3502", subjectName: "Compiler Design", facultyId: "FAC-CSE-02", facultyName: "Prof. Karthikeyan R", room: "CSE-301" },
    { id: "wt-9", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Wed", periodCode: "H5", subjectCode: "CS3504", subjectName: "Cloud Native Architecture", facultyId: "FAC-CSE-04", facultyName: "Prof. Vignesh Kumar", room: "CSE-304" },

    { id: "wt-10", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Thu", periodCode: "H1", subjectCode: "CS3501", subjectName: "Distributed Systems", facultyId: "FAC-CSE-01", facultyName: "Dr. Meenakshi Sundaram", room: "CSE-301" },
    { id: "wt-11", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Thu", periodCode: "H3", subjectCode: "CS3503", subjectName: "Machine Learning Foundations", facultyId: "FAC-CSE-03", facultyName: "Dr. Ananya Natarajan", room: "CSE-301" },
    { id: "wt-12", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Thu", periodCode: "H5", subjectCode: "CS3505", subjectName: "Computer Networks Lab", facultyId: "FAC-CSE-05", facultyName: "Prof. Balaji S", room: "LAB-2" },

    { id: "wt-13", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H1", subjectCode: "CS3501", subjectName: "Distributed Systems", facultyId: "FAC-CSE-01", facultyName: "Dr. Meenakshi Sundaram", room: "CSE-301" },
    { id: "wt-14", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H2", subjectCode: "CS3504", subjectName: "Cloud Native Architecture", facultyId: "FAC-CSE-04", facultyName: "Prof. Vignesh Kumar", room: "CSE-304" },
    { id: "wt-15", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H3", subjectCode: "CS3502", subjectName: "Compiler Design", facultyId: "FAC-CSE-02", facultyName: "Prof. Karthikeyan R", room: "CSE-301" },
    { id: "wt-16", batchCode: "11TCS20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H8", subjectCode: "CS3505", subjectName: "Computer Networks Lab", facultyId: "FAC-CSE-05", facultyName: "Prof. Balaji S", room: "LAB-2" },

    // 11TCS21
    { id: "wt-20", batchCode: "11TCS21", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H1", subjectCode: "CS3502", subjectName: "Compiler Design", facultyId: "FAC-CSE-02", facultyName: "Prof. Karthikeyan R", room: "CSE-305" },
    { id: "wt-21", batchCode: "11TCS21", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H2", subjectCode: "CS3501", subjectName: "Distributed Systems", facultyId: "FAC-CSE-01", facultyName: "Dr. Meenakshi Sundaram", room: "CSE-305" },

    // 11TEC20
    { id: "wt-30", batchCode: "11TEC20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H1", subjectCode: "EC3501", subjectName: "VLSI Circuit Design", facultyId: "FAC-ECE-01", facultyName: "Prof. S. Venkataraman", room: "ECE-201" },
    { id: "wt-31", batchCode: "11TEC20", academicYear: "2026 – 2027", semesterNumber: 5, dayOfWeek: "Fri", periodCode: "H2", subjectCode: "EC3502", subjectName: "Embedded Real-Time Systems", facultyId: "FAC-ECE-02", facultyName: "Dr. Gayathri N", room: "ECE-202" },
  ];

  const calendar: WorkingCalendarConfig = {
    sundayHoliday: true,
    saturdayMode: "HOLIDAY",
    holidays: [
      {
        id: "hol-1",
        date: "2026-12-07",
        name: "Annual Academic Convocation Holiday",
        type: "PLANNED_HOLIDAY",
      },
    ],
    specialWorkingDays: [
      {
        id: "swd-1",
        date: "2026-12-05", // Today Saturday follows Friday timetable as special working day!
        templateDayOfWeek: "Fri",
        reason: "Compensatory working day following Friday timetable",
      },
    ],
  };

  const alterations: DailyTimetableAlteration[] = [
    {
      id: "ALT-1",
      effectiveDate: "2026-12-05",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      batchCodes: ["11TCS20"],
      type: "FACULTY_SUBSTITUTION",
      periodCode: "H2",
      revisedFacultyName: "Dr. Ananya Natarajan",
      reason: "Prof. Vignesh Kumar on university inspection duty.",
      publishedBy: "MTR-CSE-014",
      publishedByName: "Dr. Meenakshi Sundaram",
      publishedAt: "2026-12-05T08:15:00Z",
    },
    {
      id: "ALT-2",
      effectiveDate: "2026-12-05",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      batchCodes: ["11TCS20"],
      type: "COLLEGE_EVENT",
      periodCode: "H6",
      eventTitle: "Industry AI Keynote Assembly",
      isNonTeachingEvent: true,
      reason: "Department technical symposium assembly in Main Auditorium.",
      publishedBy: "ADMIN-001",
      publishedByName: "Academic Operations Lead",
      publishedAt: "2026-12-04T16:30:00Z",
    },
  ];

  const sessions: AttendanceSessionRecord[] = [
    {
      id: "ATT-11TCS20-5-2026-12-01-H1",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-01",
      periodCode: "H1",
      periodNumber: 1,
      startTime: "08:45",
      endTime: "09:35",
      subjectCode: "CS3503",
      subjectName: "Machine Learning Foundations",
      assignedFacultyName: "Dr. Ananya Natarajan",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Closed",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-01T09:40:00Z",
      submittedAt: "2026-12-01T09:40:00Z",
      closedBy: "ADMIN-001",
      closedAt: "2026-12-02T17:00:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-01T09:40:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-01T09:40:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "ABSENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-01T09:40:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-02-H1",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-02",
      periodCode: "H1",
      periodNumber: 1,
      startTime: "08:45",
      endTime: "09:35",
      subjectCode: "CS3502",
      subjectName: "Compiler Design",
      assignedFacultyName: "Prof. Karthikeyan R",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-02T09:45:00Z",
      submittedAt: "2026-12-02T09:45:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-02T09:45:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-02T09:45:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-02T09:45:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-03-H1",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-03",
      periodCode: "H1",
      periodNumber: 1,
      startTime: "08:45",
      endTime: "09:35",
      subjectCode: "CS3501",
      subjectName: "Distributed Systems",
      assignedFacultyName: "Dr. Meenakshi Sundaram",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-03T09:40:00Z",
      submittedAt: "2026-12-03T09:40:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T09:40:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T09:40:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "ABSENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T09:40:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-03-H5",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-03",
      periodCode: "H5",
      periodNumber: 5,
      startTime: "13:25",
      endTime: "14:15",
      subjectCode: "CS3505",
      subjectName: "Computer Networks Lab",
      assignedFacultyName: "Prof. Balaji S",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-03T14:15:00Z",
      submittedAt: "2026-12-03T14:15:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "OD", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T14:15:00Z", odRequestId: "OD-214" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T14:15:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-03T14:15:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-04-H1",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-04",
      periodCode: "H1",
      periodNumber: 1,
      startTime: "08:45",
      endTime: "09:35",
      subjectCode: "CS3501",
      subjectName: "Distributed Systems",
      assignedFacultyName: "Dr. Meenakshi Sundaram",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-04T09:42:00Z",
      submittedAt: "2026-12-04T09:42:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T09:42:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T09:42:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "ABSENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T09:42:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-04-H2",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-04",
      periodCode: "H2",
      periodNumber: 2,
      startTime: "09:35",
      endTime: "10:25",
      subjectCode: "CS3504",
      subjectName: "Cloud Native Architecture",
      assignedFacultyName: "Prof. Vignesh Kumar",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-04T10:30:00Z",
      submittedAt: "2026-12-04T10:30:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "ABSENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T10:30:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T10:30:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T10:30:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-04-H3",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-04",
      periodCode: "H3",
      periodNumber: 3,
      startTime: "10:45",
      endTime: "11:35",
      subjectCode: "CS3502",
      subjectName: "Compiler Design",
      assignedFacultyName: "Prof. Karthikeyan R",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Submitted",
      markedByMentorId: "MTR-CSE-014",
      markedAt: "2026-12-04T11:35:00Z",
      submittedAt: "2026-12-04T11:35:00Z",
      records: {
        "22CSE048": { studentRoll: "22CSE048", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T11:35:00Z" },
        "22CSE019": { studentRoll: "22CSE019", status: "ABSENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T11:35:00Z" },
        "22CSE031": { studentRoll: "22CSE031", status: "PRESENT", markedBy: "MTR-CSE-014", markedAt: "2026-12-04T11:35:00Z" },
      },
    },
    {
      id: "ATT-11TCS20-5-2026-12-05-H1",
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-05",
      periodCode: "H1",
      periodNumber: 1,
      startTime: "08:45",
      endTime: "09:35",
      subjectCode: "CS3501",
      subjectName: "Distributed Systems",
      assignedFacultyName: "Dr. Meenakshi Sundaram",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status: "Awaiting Attendance",
      records: {},
    },
  ];

  const odRequests: AttendanceOdApplication[] = [
    {
      id: "OD-214",
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      assignedMentorId: "MTR-CSE-014",
      type: "OD Request",
      activityLevel: "Institution Level",
      eventTitle: "Smart India Hackathon Screening",
      activityCategory: "Hackathon",
      organizerType: "Institution",
      organizerName: "TH GROUPS Innovation Cell",
      venue: "Main Auditorium",
      scopeMode: "INDIVIDUAL_PERIODS",
      dateFrom: "2026-12-03",
      dateTo: "2026-12-03",
      periodCodes: ["H5"],
      hoursLabel: "H5 (01:25 PM – 02:15 PM)",
      reason: "Smart India Hackathon Institutional Screening Round at Main Auditorium.",
      attachmentName: "SIH_Screening_Permit.pdf",
      attachmentMimeType: "application/pdf",
      proofApprovedAt: "2026-12-03T16:00:00Z",
      proofExpiresAt: "2026-12-07T16:00:00Z",
      status: "APPROVED",
      submittedAt: "2026-12-03T15:00:00Z",
      reviewedBy: "MTR-CSE-014",
      reviewedAt: "2026-12-03T16:00:00Z",
      mentorRemarks: "Verified with Innovation Cell coordinator.",
      modificationRequests: [],
      attendanceUpdateRefs: [
        {
          sessionId: "ATT-11TCS20-5-2026-12-03-H5",
          date: "2026-12-03",
          periodCode: "H5",
          previousStatus: "ABSENT",
          newStatus: "OD",
          updatedBy: "MTR-CSE-014",
          updatedAt: "2026-12-03T16:00:00Z",
        },
      ],
    },
    {
      id: "OD-219",
      studentRoll: "22CSE019",
      studentName: "Divya Bharathi",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      assignedMentorId: "MTR-CSE-014",
      type: "OD Request",
      activityLevel: "Outside Institution",
      eventTitle: "IEEE Student Colloquium 2026",
      activityCategory: "Paper Presentation",
      organizerType: "External Organization",
      organizerName: "IEEE Madras Section",
      venue: "IIT Madras Research Park",
      scopeMode: "INDIVIDUAL_PERIODS",
      dateFrom: "2026-12-04",
      dateTo: "2026-12-04",
      periodCodes: ["H3"],
      hoursLabel: "H3 (10:45 AM – 11:35 AM)",
      reason: "IEEE Paper Presentation Technical Symposium Registration Desk.",
      attachmentName: "IEEE_Symposium_Permit.pdf",
      attachmentMimeType: "application/pdf",
      status: "PENDING",
      submittedAt: "2026-12-04T15:10:00Z",
      modificationRequests: [],
    },
  ];

  const corrections: AttendanceCorrectionRequest[] = [
    {
      id: "ACR-101",
      sessionId: "ATT-11TCS20-5-2026-12-01-H1",
      batchCode: "11TCS20",
      date: "2026-12-01",
      periodCode: "H1",
      studentRoll: "22CSE031",
      studentName: "Rohan Srinivasan",
      previousStatus: "ABSENT",
      requestedStatus: "PRESENT",
      reason: "Biometric/medical clinic entry delay verified by department office.",
      requestedByMentorId: "MTR-CSE-014",
      requestedAt: "2026-12-04T11:20:00Z",
      status: "PENDING",
    },
  ];

  const auditLogs: AttendanceAuditLogEntry[] = [
    {
      id: "AUD-1",
      timestamp: "2026-12-03T16:00:00Z",
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      action: "OD_APPROVED_APPLIED",
      batchCode: "11TCS20",
      sessionId: "ATT-11TCS20-5-2026-12-03-H5",
      studentRoll: "22CSE048",
      previousStatus: "ABSENT",
      newStatus: "OD",
      odRequestId: "OD-214",
      reason: "Verified with Innovation Cell coordinator.",
    },
    {
      id: "AUD-2",
      timestamp: "2026-12-02T17:00:00Z",
      actorId: "ADMIN-001",
      actorRole: "admin",
      action: "SESSION_CLOSED",
      batchCode: "11TCS20",
      sessionId: "ATT-11TCS20-5-2026-12-01-H1",
      reason: "Routine end-of-day archive lock.",
    },
  ];

  return {
    referenceDateIso,
    academicYears: ["2026 – 2027"],
    semesters: [5],
    batches,
    students,
    timeSlots,
    subjectCatalog,
    weeklyTemplate,
    calendar,
    alterations,
    sessions,
    odRequests,
    corrections,
    auditLogs,
    notifications: [],
  };
}

let memoryState: AttendanceStoreState | null = null;

function notify(): void {
  listeners.forEach((cb) => cb());
}

export function subscribeAttendanceStore(cb: () => void): () => void {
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

export function createEmptyAttendanceState(): AttendanceStoreState {
  const todayIso = new Date().toISOString().slice(0, 10);
  return {
    referenceDateIso: todayIso,
    academicYears: [],
    semesters: [],
    batches: [],
    students: [],
    timeSlots: [],
    subjectCatalog: [],
    weeklyTemplate: [],
    calendar: {
      sundayHoliday: true,
      saturdayMode: "WORKING",
      holidays: [],
      specialWorkingDays: [],
    },
    alterations: [],
    sessions: [],
    odRequests: [],
    corrections: [],
    auditLogs: [],
    notifications: [],
  };
}

export function loadAttendanceState(): AttendanceStoreState {
  if (memoryState) return memoryState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as AttendanceStoreState;
        if (parsed && Array.isArray(parsed.batches) && Array.isArray(parsed.sessions)) {
          // Enforce 4-day OD proof cleanup passively on read
          const cleanup = applyOdProofRetentionCleanup(parsed.odRequests, Date.now());
          if (cleanup.purgedIds.length > 0) {
            const next: AttendanceStoreState = {
              ...parsed,
              odRequests: cleanup.cleaned,
              auditLogs: [
                ...cleanup.purgedIds.map((odId) => ({
                  id: `AUD-PURGE-${Date.now()}-${odId}`,
                  timestamp: new Date().toISOString(),
                  actorId: "SYSTEM",
                  actorRole: "system" as const,
                  action: "OD_PROOF_PURGED" as const,
                  batchCode: "ALL",
                  odRequestId: odId,
                  reason: "Automated 4-day post-approval OD proof retention policy.",
                })),
                ...parsed.auditLogs,
              ],
            };
            persistState(next);
            return next;
          }
          memoryState = parsed;
          return parsed;
        }
      }
    } catch {
      // fallback
    }
  }
  const initial = buildInitialAttendanceState();
  persistState(initial);
  return initial;
}

function persistState(next: AttendanceStoreState): void {
  memoryState = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  notify();
}

export function resetAttendanceStoreForTests(
  referenceDateIso = "2026-12-05"
): AttendanceStoreState {
  const fresh = buildInitialAttendanceState(referenceDateIso);
  persistState(fresh);
  return fresh;
}

export const attendanceStore = {
  getState(): AttendanceStoreState {
    return loadAttendanceState();
  },

  markSessionAttendance(params: {
    actorId: string;
    actorRole: "mentor" | "admin";
    batchCode: string;
    academicYear: string;
    semesterNumber: number;
    date: string;
    periodCode: string;
    marksByRoll: Record<string, AttendanceMarkStatus>;
    mode: "DRAFT" | "SUBMIT";
  }): AttendanceSessionRecord {
    const state = loadAttendanceState();
    const batch = assertMentorAuthorizedForBatch(
      state.batches,
      params.actorId,
      params.actorRole,
      params.batchCode
    );

    const schedule = resolveDailyTimetable({
      date: params.date,
      batchCode: batch.batchCode,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      timeSlots: state.timeSlots,
      weeklyTemplate: state.weeklyTemplate,
      alterations: state.alterations,
      calendar: state.calendar,
    });

    if (schedule.isHoliday) {
      throw new Error(
        `Cannot mark attendance on holiday: ${schedule.holidayReason ?? params.date}.`
      );
    }

    const period = schedule.periods.find((p) => p.periodCode === params.periodCode);
    const sessionId = buildAttendanceSessionId(
      batch.batchCode,
      params.semesterNumber,
      params.date,
      params.periodCode
    );
    const existing = state.sessions.find((s) => s.id === sessionId);

    const batchStudents = state.students.filter(
      (s) => s.batchCode === batch.batchCode
    );
    const nowIso = new Date().toISOString();

    const nextRecords: AttendanceSessionRecord["records"] = {};
    for (const stu of batchStudents) {
      const existingRec = existing?.records[stu.rollNo];
      const nextStatus = params.marksByRoll[stu.rollNo] ?? existingRec?.status ?? "UNMARKED";
      nextRecords[stu.rollNo] = {
        studentRoll: stu.rollNo,
        status: nextStatus,
        markedBy: params.actorId,
        markedAt: nowIso,
        odRequestId: nextStatus === "OD" ? existingRec?.odRequestId : undefined,
      };
    }

    const draftSession: AttendanceSessionRecord = {
      id: sessionId,
      batchCode: batch.batchCode,
      department: batch.department,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      date: params.date,
      periodCode: params.periodCode,
      periodNumber: period?.periodNumber ?? existing?.periodNumber ?? 1,
      startTime: period?.startTime ?? existing?.startTime ?? "09:00",
      endTime: period?.endTime ?? existing?.endTime ?? "09:50",
      subjectCode: period?.subjectCode ?? existing?.subjectCode ?? "",
      subjectName: period?.subjectName ?? existing?.subjectName ?? "",
      assignedFacultyName: period?.assignedFacultyName ?? existing?.assignedFacultyName ?? "",
      substitutedFacultyName: period?.substitutedFacultyName,
      isExtraClass: period?.isExtraClass ?? existing?.isExtraClass ?? false,
      isNonTeachingEvent:
        period?.isNonTeachingEvent ?? existing?.isNonTeachingEvent ?? false,
      eventTitle: period?.eventTitle,
      status:
        params.mode === "SUBMIT"
          ? "Submitted"
          : existing?.status === "Submitted"
            ? "Submitted"
            : "In Progress",
      markedByMentorId: params.actorId,
      markedAt: nowIso,
      submittedAt: params.mode === "SUBMIT" ? nowIso : existing?.submittedAt,
      closedBy: existing?.closedBy,
      closedAt: existing?.closedAt,
      reopenedBy: existing?.reopenedBy,
      reopenedAt: existing?.reopenedAt,
      reopenReason: existing?.reopenReason,
      records: nextRecords,
    };

    validateSessionSave({
      session: { ...draftSession, status: existing?.status ?? "Awaiting Attendance" },
      resolvedPeriod: period,
      batchStudents,
      mode: params.mode,
      actorId: params.actorId,
      actorRole: params.actorRole,
    });

    const auditEntry: AttendanceAuditLogEntry = {
      id: `AUD-${Date.now()}`,
      timestamp: nowIso,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: params.mode === "SUBMIT" ? "SESSION_SUBMITTED" : "SESSION_MARKED",
      batchCode: batch.batchCode,
      sessionId,
      reason:
        params.mode === "SUBMIT"
          ? `Submitted ${params.periodCode} (${draftSession.subjectCode}) attendance.`
          : `Saved draft marks for ${params.periodCode}.`,
    };

    const nextSessions = existing
      ? state.sessions.map((s) => (s.id === sessionId ? draftSession : s))
      : [draftSession, ...state.sessions];

    persistState({
      ...state,
      sessions: nextSessions,
      auditLogs: [auditEntry, ...state.auditLogs],
    });

    return draftSession;
  },

  publishDailyAlteration(params: {
    actorId: string;
    actorIdName: string;
    actorRole: "mentor" | "admin";
    batchCodes: string[];
    academicYear: string;
    semesterNumber: number;
    effectiveDate: string;
    type: DailyTimetableAlteration["type"];
    periodCode: string;
    exchangeWithPeriodCode?: string;
    revisedSubjectCode?: string;
    revisedSubjectName?: string;
    revisedFacultyName?: string;
    revisedStartTime?: string;
    revisedEndTime?: string;
    eventTitle?: string;
    reason: string;
  }): DailyTimetableAlteration {
    const state = loadAttendanceState();
    if (params.batchCodes.length === 0) {
      throw new Error("Select at least one batch for the daily timetable alteration.");
    }
    if (params.reason.trim().length < 4) {
      throw new Error("Provide a valid reason for the daily timetable alteration.");
    }
    for (const bc of params.batchCodes) {
      assertMentorAuthorizedForBatch(
        state.batches,
        params.actorId,
        params.actorRole,
        bc
      );
    }

    const nowIso = new Date().toISOString();
    const alteration: DailyTimetableAlteration = {
      id: `ALT-${Date.now()}`,
      effectiveDate: params.effectiveDate,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      batchCodes: [...params.batchCodes],
      type: params.type,
      periodCode: params.periodCode,
      exchangeWithPeriodCode: params.exchangeWithPeriodCode,
      revisedSubjectCode:
        params.type === "COLLEGE_EVENT"
          ? "COLLEGE_FUNCTION"
          : params.revisedSubjectCode?.trim(),
      revisedSubjectName:
        params.type === "COLLEGE_EVENT"
          ? "College Function"
          : params.revisedSubjectName?.trim(),
      revisedFacultyName: params.revisedFacultyName?.trim(),
      revisedStartTime: params.revisedStartTime?.trim(),
      revisedEndTime: params.revisedEndTime?.trim(),
      eventTitle: params.eventTitle?.trim(),
      isNonTeachingEvent: params.type === "COLLEGE_EVENT",
      reason: params.reason.trim(),
      publishedBy: params.actorId,
      publishedByName: params.actorIdName,
      publishedAt: nowIso,
    };

    // Cancel any open Awaiting/Scheduled session if period/day cancelled
    let nextSessions = state.sessions;
    if (params.type === "PERIOD_CANCELLED" || params.type === "FULL_DAY_CANCELLED") {
      nextSessions = state.sessions.map((s) => {
        if (
          params.batchCodes.includes(s.batchCode) &&
          s.date === params.effectiveDate &&
          (params.type === "FULL_DAY_CANCELLED" || s.periodCode === params.periodCode) &&
          s.status !== "Closed"
        ) {
          return { ...s, status: "Cancelled" };
        }
        return s;
      });
    }

    const auditEntry: AttendanceAuditLogEntry = {
      id: `AUD-${Date.now()}`,
      timestamp: nowIso,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: "TIMETABLE_ALTERED",
      batchCode: params.batchCodes.join(", "),
      reason: `${params.type} on ${params.effectiveDate} (${params.periodCode}): ${params.reason.trim()}`,
    };

    const notif = {
      id: `ATT-NOTIF-${Date.now()}`,
      recipientScope: params.batchCodes.join(", "),
      title: `Timetable Update (${params.effectiveDate} · ${params.periodCode})`,
      message: `${params.type.replace(/_/g, " ")} — ${params.reason.trim()}`,
      createdAt: nowIso,
    };

    persistState({
      ...state,
      alterations: [alteration, ...state.alterations],
      sessions: nextSessions,
      auditLogs: [auditEntry, ...state.auditLogs],
      notifications: [notif, ...state.notifications],
    });

    return alteration;
  },

  submitOdApplication(params: {
    studentRoll: string;
    studentName: string;
    batchCode: string;
    type: AttendanceOdApplication["type"];
    activityLevel?: OdActivityLevel;
    eventTitle?: string;
    activityCategory?: OdActivityCategory;
    customCategory?: string;
    organizerName?: string;
    venue?: string;
    scopeMode: AttendanceOdApplication["scopeMode"];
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
  }): AttendanceOdApplication {
    const state = loadAttendanceState();
    const batch = state.batches.find((b) => b.batchCode === params.batchCode);
    if (!batch) throw new Error("Student batch not found.");

    const activityLevel: OdActivityLevel =
      params.activityLevel ?? "Institution Level";
    const activityCategory: OdActivityCategory =
      params.activityCategory ?? "Hackathon";
    const eventTitle = params.eventTitle?.trim() || params.type;
    const organizerName =
      params.organizerName?.trim() || `${batch.department} (${batch.batchCode})`;

    validateOdApplicationSubmission({
      studentRoll: params.studentRoll,
      batchCode: params.batchCode,
      activityLevel,
      eventTitle,
      activityCategory,
      customCategory: params.customCategory,
      organizerName,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo || params.dateFrom,
      periodCodes: params.periodCodes,
      selectedDatesPeriods: params.selectedDatesPeriods,
      reason: params.reason,
      attachmentName: params.attachmentName,
      attachmentMimeType: params.attachmentMimeType,
      attachmentSizeBytes: params.attachmentSizeBytes,
      applyDateIso: state.referenceDateIso,
      calendar: state.calendar,
      existingOds: state.odRequests,
      sessions: state.sessions,
    });

    const nowIso = new Date().toISOString();
    const created: AttendanceOdApplication = {
      id: `OD-${220 + state.odRequests.length}`,
      studentRoll: params.studentRoll,
      studentName: params.studentName,
      batchCode: params.batchCode,
      academicYear: batch.academicYear,
      semesterNumber: batch.semesterNumber,
      assignedMentorId: batch.mentorId,
      type: params.type,
      activityLevel,
      eventTitle,
      activityCategory,
      customCategory:
        activityCategory === "Other" ? params.customCategory?.trim() : undefined,
      organizerType: resolveOrganizerType(activityLevel),
      organizerName,
      venue: params.venue?.trim() || undefined,
      scopeMode: params.scopeMode,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo || params.dateFrom,
      periodCodes: [...params.periodCodes],
      selectedDatesPeriods: params.selectedDatesPeriods,
      hoursLabel: params.hoursLabel,
      reason: params.reason.trim(),
      attachmentName: params.attachmentName,
      attachmentUrl: params.attachmentUrl ?? null,
      attachmentMimeType: params.attachmentMimeType,
      attachmentSizeBytes: params.attachmentSizeBytes,
      status: "PENDING",
      submittedAt: nowIso,
      modificationRequests: [],
    };

    const auditEntry: AttendanceAuditLogEntry = {
      id: `AUD-${Date.now()}`,
      timestamp: nowIso,
      actorId: params.studentRoll,
      actorRole: "student",
      action: "OD_SUBMITTED",
      batchCode: params.batchCode,
      studentRoll: params.studentRoll,
      odRequestId: created.id,
      reason: `${created.eventTitle} (${created.activityCategory} · ${params.dateFrom} ${params.periodCodes.join(", ")}) submitted.`,
    };

    persistState({
      ...state,
      odRequests: [created, ...state.odRequests],
      auditLogs: [auditEntry, ...state.auditLogs],
    });

    // Existing SGI Notification system alerts (Section 12)
    notificationStore.push({
      recipientRole: "student",
      recipientId: params.studentRoll,
      title: `OD Submitted: ${created.id}`,
      message: `${created.eventTitle} (${created.hoursLabel}) submitted to Mentor ${batch.mentorId} and locked.`,
      category: "Attendance Alerts",
      targetPath: "/attendance",
    });
    notificationStore.push({
      recipientRole: "mentor",
      recipientId: batch.mentorId,
      title: `Pending OD Review: ${created.id}`,
      message: `${created.studentName} (${created.studentRoll}) requested OD for "${created.eventTitle}" on ${created.dateFrom}.`,
      category: "Mentor Feedback",
      targetPath: "/mentor/attendance",
    });

    return created;
  },

  requestOdModification(params: {
    odRequestId: string;
    studentRoll: string;
    reason: string;
    requestedChanges?: Partial<OdApplicationSnapshot>;
    allowedFields?: Array<keyof OdApplicationSnapshot>;
    proposedReason?: string;
    proposedHoursLabel?: string;
  }): void {
    const state = loadAttendanceState();
    const od = state.odRequests.find((r) => r.id === params.odRequestId);
    if (!od || od.studentRoll !== params.studentRoll) {
      throw new Error("OD application not found or unauthorized.");
    }
    if (od.status === "CANCELLED") {
      throw new Error("Cancelled OD applications cannot be modified.");
    }
    if (od.modificationRequests.some((m) => m.decision === "PENDING")) {
      throw new Error("A modification request for this OD is already pending Mentor review.");
    }
    if (params.reason.trim().length < 5) {
      throw new Error("Provide a mandatory explanation for requesting modification.");
    }
    const nowIso = new Date().toISOString();
    const originalSnapshot: Partial<OdApplicationSnapshot> = {
      eventTitle: od.eventTitle,
      activityLevel: od.activityLevel,
      activityCategory: od.activityCategory,
      customCategory: od.customCategory,
      organizerName: od.organizerName,
      venue: od.venue,
      dateFrom: od.dateFrom,
      dateTo: od.dateTo,
      periodCodes: od.periodCodes,
      hoursLabel: od.hoursLabel,
      reason: od.reason,
      attachmentName: od.attachmentName,
    };
    const requestedChanges: Partial<OdApplicationSnapshot> = {
      ...(params.requestedChanges ?? {}),
      ...(params.proposedReason ? { reason: params.proposedReason.trim() } : {}),
      ...(params.proposedHoursLabel
        ? { hoursLabel: params.proposedHoursLabel.trim() }
        : {}),
    };
    const allowedFields =
      params.allowedFields ??
      (Object.keys(requestedChanges) as Array<keyof OdApplicationSnapshot>);

    const modEntry = {
      id: `ODMOD-${Date.now()}`,
      odRequestId: od.id,
      studentRoll: params.studentRoll,
      requestDate: nowIso,
      reason: params.reason.trim(),
      originalValues: originalSnapshot,
      requestedChanges,
      allowedFields,
      proposedReason: requestedChanges.reason,
      proposedHoursLabel: requestedChanges.hoursLabel,
      decision: "PENDING" as const,
    };

    const nextOds = state.odRequests.map((r) =>
      r.id === od.id
        ? {
            ...r,
            modificationRequests: [modEntry, ...r.modificationRequests],
          }
        : r
    );
    persistState({
      ...state,
      odRequests: nextOds,
      auditLogs: [
        {
          id: `AUD-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.studentRoll,
          actorRole: "student",
          action: "OD_MOD_REQUESTED",
          batchCode: od.batchCode,
          studentRoll: od.studentRoll,
          odRequestId: od.id,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });

    notificationStore.push({
      recipientRole: "mentor",
      recipientId: od.assignedMentorId,
      title: `OD Modification Requested: ${od.id}`,
      message: `${od.studentName} (${od.studentRoll}) requested changes to "${od.eventTitle}": ${params.reason.trim()}`,
      category: "Mentor Feedback",
      targetPath: "/mentor/attendance",
    });
  },

  decideOdModification(params: {
    odRequestId: string;
    modId: string;
    decision: "APPROVED" | "REJECTED";
    actorId: string;
    actorRole: "mentor" | "admin";
    remarks: string;
  }): void {
    const state = loadAttendanceState();
    const od = state.odRequests.find((r) => r.id === params.odRequestId);
    if (!od) throw new Error("OD request not found.");
    assertMentorAuthorizedForBatch(
      state.batches,
      params.actorId,
      params.actorRole,
      od.batchCode
    );
    if (!params.remarks.trim()) {
      throw new Error("Mandatory decision remarks are required.");
    }
    const targetMod = od.modificationRequests.find((m) => m.id === params.modId);
    if (!targetMod || targetMod.decision !== "PENDING") {
      throw new Error("Pending modification request not found.");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const changes = targetMod.requestedChanges ?? {};

    // Revalidate dates, periods & overlaps if approved
    let nextProofExpiresAt = od.proofExpiresAt;
    let nextProofDeletedAt = od.proofDeletedAt;
    if (params.decision === "APPROVED") {
      const candidateFrom = changes.dateFrom ?? od.dateFrom;
      const candidateTo = changes.dateTo ?? od.dateTo;
      const candidatePeriods = changes.periodCodes ?? od.periodCodes;
      const candidateAttach = changes.attachmentName ?? od.attachmentName;
      validateOdApplicationSubmission({
        studentRoll: od.studentRoll,
        batchCode: od.batchCode,
        eventTitle: changes.eventTitle ?? od.eventTitle,
        activityCategory: changes.activityCategory ?? od.activityCategory,
        customCategory: changes.customCategory ?? od.customCategory,
        organizerName: changes.organizerName ?? od.organizerName,
        dateFrom: candidateFrom,
        dateTo: candidateTo,
        periodCodes: candidatePeriods,
        reason: changes.reason ?? targetMod.proposedReason ?? od.reason,
        attachmentName: candidateAttach,
        applyDateIso: state.referenceDateIso,
        calendar: state.calendar,
        existingOds: state.odRequests,
        sessions: state.sessions,
        ignoreOdId: od.id,
        skipDeadlineCheck: true,
      });

      // If a replacement supporting document was uploaded & approved, retain new proof 4 days from latest approval
      if (changes.attachmentName && changes.attachmentName !== od.attachmentName) {
        nextProofExpiresAt = new Date(nowMs + 4 * 86400 * 1000).toISOString();
        nextProofDeletedAt = undefined;
      }
    }

    const nextOds = state.odRequests.map((r) => {
      if (r.id !== od.id) return r;
      const appliedChanges: Partial<AttendanceOdApplication> =
        params.decision === "APPROVED"
          ? {
              ...(changes.eventTitle ? { eventTitle: changes.eventTitle } : {}),
              ...(changes.activityLevel
                ? {
                    activityLevel: changes.activityLevel,
                    organizerType: resolveOrganizerType(changes.activityLevel),
                  }
                : {}),
              ...(changes.activityCategory
                ? { activityCategory: changes.activityCategory }
                : {}),
              ...(changes.customCategory !== undefined
                ? { customCategory: changes.customCategory }
                : {}),
              ...(changes.organizerName ? { organizerName: changes.organizerName } : {}),
              ...(changes.venue !== undefined ? { venue: changes.venue } : {}),
              ...(changes.dateFrom ? { dateFrom: changes.dateFrom } : {}),
              ...(changes.dateTo ? { dateTo: changes.dateTo } : {}),
              ...(changes.periodCodes ? { periodCodes: changes.periodCodes } : {}),
              ...(changes.reason || targetMod.proposedReason
                ? { reason: changes.reason ?? targetMod.proposedReason ?? r.reason }
                : {}),
              ...(changes.hoursLabel || targetMod.proposedHoursLabel
                ? {
                    hoursLabel:
                      changes.hoursLabel ?? targetMod.proposedHoursLabel ?? r.hoursLabel,
                  }
                : {}),
              ...(changes.attachmentName
                ? {
                    attachmentName: changes.attachmentName,
                    attachmentUrl: changes.attachmentUrl ?? r.attachmentUrl,
                    proofExpiresAt: nextProofExpiresAt,
                    proofDeletedAt: nextProofDeletedAt,
                  }
                : {}),
            }
          : {};

      return {
        ...r,
        ...appliedChanges,
        modificationRequests: r.modificationRequests.map((m) =>
          m.id === params.modId
            ? {
                ...m,
                decision: params.decision,
                decidedBy: params.actorId,
                decisionDate: nowIso,
                decisionRemarks: params.remarks.trim(),
              }
            : m
        ),
      };
    });

    persistState({
      ...state,
      odRequests: nextOds,
      auditLogs: [
        {
          id: `AUD-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.actorId,
          actorRole: params.actorRole,
          action:
            params.decision === "APPROVED" ? "OD_MOD_APPROVED" : "OD_MOD_REJECTED",
          batchCode: od.batchCode,
          studentRoll: od.studentRoll,
          odRequestId: od.id,
          reason: params.remarks.trim(),
        },
        ...state.auditLogs,
      ],
    });

    notificationStore.push({
      recipientRole: "student",
      recipientId: od.studentRoll,
      title: `OD Modification ${params.decision}: ${od.id}`,
      message: `${params.decision} by ${params.actorId} for "${od.eventTitle}": ${params.remarks.trim()}`,
      category: "Attendance Alerts",
      targetPath: "/attendance",
    });
  },

  decideOdApplication(params: {
    odRequestId: string;
    decision: "APPROVED" | "REJECTED";
    actorId: string;
    actorRole: "mentor" | "admin";
    remarks: string;
  }): void {
    const state = loadAttendanceState();
    const od = state.odRequests.find((r) => r.id === params.odRequestId);
    if (!od) throw new Error("OD application not found.");
    assertMentorAuthorizedForBatch(
      state.batches,
      params.actorId,
      params.actorRole,
      od.batchCode
    );
    if (params.actorRole === "mentor" && od.assignedMentorId !== params.actorId) {
      throw new Error(
        `Unauthorized: Only assigned Mentor ${od.assignedMentorId} can review this OD application.`
      );
    }
    if (od.status !== "PENDING") {
      throw new Error("Only PENDING OD requests can be decided.");
    }
    if (!params.remarks.trim()) {
      throw new Error("Approval and rejection remarks are mandatory.");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const proofExpiresAt =
      params.decision === "APPROVED"
        ? new Date(nowMs + 4 * 86400 * 1000).toISOString()
        : undefined;

    const newAudits: AttendanceAuditLogEntry[] = [];
    const attendanceUpdateRefs: OdAttendanceUpdateRef[] = [];
    let nextSessions = state.sessions;

    if (params.decision === "APPROVED") {
      // Revalidate eligibility, unmarked status, already-Present status & overlaps before mutating attendance!
      validateOdApplicationSubmission({
        studentRoll: od.studentRoll,
        batchCode: od.batchCode,
        eventTitle: od.eventTitle,
        activityCategory: od.activityCategory,
        customCategory: od.customCategory,
        organizerName: od.organizerName,
        dateFrom: od.dateFrom,
        dateTo: od.dateTo,
        periodCodes: od.periodCodes,
        selectedDatesPeriods: od.selectedDatesPeriods,
        reason: od.reason,
        attachmentName: od.attachmentName,
        applyDateIso: state.referenceDateIso,
        calendar: state.calendar,
        existingOds: state.odRequests,
        sessions: state.sessions,
        ignoreOdId: od.id,
        skipDeadlineCheck: true,
      });

      // Automatically change ABSENT -> OD on applicable sessions without overwriting finalized Closed records
      nextSessions = state.sessions.map((sess) => {
        const dayPeriods = od.selectedDatesPeriods?.[sess.date] ?? od.periodCodes;
        if (
          sess.batchCode !== od.batchCode ||
          sess.date < od.dateFrom ||
          sess.date > od.dateTo ||
          !dayPeriods.includes(sess.periodCode) ||
          sess.isNonTeachingEvent ||
          sess.status === "Cancelled" ||
          sess.status === "Closed"
        ) {
          return sess;
        }
        const existingRec = sess.records[od.studentRoll];
        if (!existingRec || existingRec.status !== "ABSENT") {
          return sess;
        }
        attendanceUpdateRefs.push({
          sessionId: sess.id,
          date: sess.date,
          periodCode: sess.periodCode,
          previousStatus: "ABSENT",
          newStatus: "OD",
          updatedBy: params.actorId,
          updatedAt: nowIso,
        });
        newAudits.push({
          id: `AUD-OD-${Date.now()}-${sess.periodCode}`,
          timestamp: nowIso,
          actorId: params.actorId,
          actorRole: params.actorRole,
          action: "OD_APPROVED_APPLIED",
          batchCode: od.batchCode,
          sessionId: sess.id,
          studentRoll: od.studentRoll,
          previousStatus: "ABSENT",
          newStatus: "OD",
          odRequestId: od.id,
          reason: params.remarks.trim(),
        });
        return {
          ...sess,
          records: {
            ...sess.records,
            [od.studentRoll]: {
              ...existingRec,
              status: "OD",
              odRequestId: od.id,
              markedBy: params.actorId,
              markedAt: nowIso,
              notes: `Approved OD (${od.id})`,
            },
          },
        };
      });
    } else {
      newAudits.push({
        id: `AUD-ODREJ-${Date.now()}`,
        timestamp: nowIso,
        actorId: params.actorId,
        actorRole: params.actorRole,
        action: "OD_REJECTED",
        batchCode: od.batchCode,
        studentRoll: od.studentRoll,
        odRequestId: od.id,
        reason: params.remarks.trim(),
      });
    }

    const nextOds = state.odRequests.map((r) =>
      r.id === od.id
        ? {
            ...r,
            status: params.decision,
            reviewedBy: params.actorId,
            reviewedAt: nowIso,
            mentorRemarks: params.remarks.trim(),
            proofApprovedAt: params.decision === "APPROVED" ? nowIso : undefined,
            proofExpiresAt,
            attendanceUpdateRefs:
              attendanceUpdateRefs.length > 0 ? attendanceUpdateRefs : undefined,
          }
        : r
    );

    persistState({
      ...state,
      sessions: nextSessions,
      odRequests: nextOds,
      auditLogs: [...newAudits, ...state.auditLogs],
    });

    notificationStore.push({
      recipientRole: "student",
      recipientId: od.studentRoll,
      title: `OD ${params.decision}: ${od.id}`,
      message: `${od.eventTitle} (${od.dateFrom}) was ${params.decision.toLowerCase()} by ${params.actorId}: ${params.remarks.trim()}`,
      category: "Attendance Alerts",
      targetPath: "/attendance",
    });

    if (params.decision === "APPROVED" && attendanceUpdateRefs.length > 0) {
      notificationStore.push({
        recipientRole: "student",
        recipientId: od.studentRoll,
        title: `Attendance Updated via OD (${od.id})`,
        message: `${attendanceUpdateRefs.length} Absent period(s) updated to Present (OD) for ${od.eventTitle}.`,
        category: "Attendance Alerts",
        targetPath: "/attendance",
      });
    }
  },

  cancelOrDeleteOdApplication(params: {
    odRequestId: string;
    actorId: string;
    actorRole: string;
    reason: string;
  }): void {
    const state = loadAttendanceState();
    if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
      throw new Error(
        "Students cannot directly cancel or delete submitted OD applications. Contact your assigned Mentor."
      );
    }
    const od = state.odRequests.find((r) => r.id === params.odRequestId);
    if (!od) throw new Error("OD application not found.");
    assertMentorAuthorizedForBatch(
      state.batches,
      params.actorId,
      params.actorRole,
      od.batchCode
    );
    if (!params.reason.trim()) {
      throw new Error("A mandatory reason is required to cancel an OD application.");
    }
    if (od.status === "CANCELLED") {
      throw new Error("OD application is already cancelled.");
    }

    const nowIso = new Date().toISOString();
    const initiatedCorrectionIds: string[] = [];
    const newCorrections: AttendanceCorrectionRequest[] = [];

    // Section 8: If attendance was updated through OD, initiate an authorized correction (never silently strip OD!)
    if (od.status === "APPROVED") {
      const affectedSessions = state.sessions.filter(
        (s) =>
          s.batchCode === od.batchCode &&
          s.records[od.studentRoll]?.status === "OD" &&
          s.records[od.studentRoll]?.odRequestId === od.id
      );
      for (const sess of affectedSessions) {
        const corrId = `ACR-ODC-${Date.now()}-${sess.periodCode}`;
        initiatedCorrectionIds.push(corrId);
        newCorrections.push({
          id: corrId,
          sessionId: sess.id,
          batchCode: sess.batchCode,
          date: sess.date,
          periodCode: sess.periodCode,
          studentRoll: od.studentRoll,
          studentName: od.studentName,
          previousStatus: "OD",
          requestedStatus: "ABSENT",
          reason: `OD ${od.id} cancelled (${params.actorId}): ${params.reason.trim()}`,
          requestedByMentorId: params.actorId,
          requestedAt: nowIso,
          status: "PENDING",
        });
      }
    }

    const nextOds = state.odRequests.map((r) =>
      r.id === od.id
        ? {
            ...r,
            status: "CANCELLED" as const,
            cancellationRecord: {
              cancelledBy: params.actorId,
              cancelledRole: params.actorRole as "mentor" | "admin",
              cancelledAt: nowIso,
              reason: params.reason.trim(),
              initiatedCorrectionIds:
                initiatedCorrectionIds.length > 0 ? initiatedCorrectionIds : undefined,
            },
          }
        : r
    );

    persistState({
      ...state,
      odRequests: nextOds,
      corrections: [...newCorrections, ...state.corrections],
      auditLogs: [
        {
          id: `AUD-ODC-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.actorId,
          actorRole: params.actorRole as "mentor" | "admin",
          action: "OD_CANCELLED",
          batchCode: od.batchCode,
          studentRoll: od.studentRoll,
          odRequestId: od.id,
          previousStatus: od.status,
          newStatus: "CANCELLED",
          reason: `${params.reason.trim()}${
            initiatedCorrectionIds.length > 0
              ? ` (Initiated correction(s): ${initiatedCorrectionIds.join(", ")})`
              : ""
          }`,
        },
        ...state.auditLogs,
      ],
    });

    notificationStore.push({
      recipientRole: "student",
      recipientId: od.studentRoll,
      title: `OD Cancelled: ${od.id}`,
      message: `${od.eventTitle} was cancelled by ${params.actorId}: ${params.reason.trim()}`,
      category: "Attendance Alerts",
      targetPath: "/attendance",
    });
  },

  submitCorrectionRequest(params: {
    sessionId: string;
    studentRoll: string;
    requestedStatus: AttendanceMarkStatus;
    reason: string;
    actorId: string;
    actorRole: "mentor" | "admin";
  }): AttendanceCorrectionRequest {
    const state = loadAttendanceState();
    const sess = state.sessions.find((s) => s.id === params.sessionId);
    if (!sess) throw new Error("Attendance session not found.");
    assertMentorAuthorizedForBatch(
      state.batches,
      params.actorId,
      params.actorRole,
      sess.batchCode
    );
    if (params.reason.trim().length < 5) {
      throw new Error("A mandatory reason (min 5 chars) is required for corrections.");
    }
    const stu = state.students.find((s) => s.rollNo === params.studentRoll);
    const prevStatus = sess.records[params.studentRoll]?.status ?? "UNMARKED";
    if (prevStatus === params.requestedStatus) {
      throw new Error("Requested status matches current status.");
    }

    const nowIso = new Date().toISOString();
    const req: AttendanceCorrectionRequest = {
      id: `ACR-${Date.now()}`,
      sessionId: sess.id,
      batchCode: sess.batchCode,
      date: sess.date,
      periodCode: sess.periodCode,
      studentRoll: params.studentRoll,
      studentName: stu?.name ?? params.studentRoll,
      previousStatus: prevStatus,
      requestedStatus: params.requestedStatus,
      reason: params.reason.trim(),
      requestedByMentorId: params.actorId,
      requestedAt: nowIso,
      status: "PENDING",
    };

    persistState({
      ...state,
      corrections: [req, ...state.corrections],
      auditLogs: [
        {
          id: `AUD-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.actorId,
          actorRole: params.actorRole,
          action: "CORRECTION_REQUESTED",
          batchCode: sess.batchCode,
          sessionId: sess.id,
          studentRoll: params.studentRoll,
          previousStatus: prevStatus,
          newStatus: params.requestedStatus,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });

    return req;
  },

  decideCorrectionAdmin(params: {
    correctionId: string;
    decision: "APPROVED" | "REJECTED";
    adminId: string;
    actorRole: string;
    remarks: string;
  }): void {
    const state = loadAttendanceState();
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can approve/reject attendance corrections.");
    }
    const corr = state.corrections.find((c) => c.id === params.correctionId);
    if (!corr || corr.status !== "PENDING") {
      throw new Error("Pending correction request not found.");
    }
    if (!params.remarks.trim()) {
      throw new Error("Provide audit remarks for this correction decision.");
    }

    const nowIso = new Date().toISOString();
    let nextSessions = state.sessions;
    if (params.decision === "APPROVED") {
      nextSessions = state.sessions.map((s) =>
        s.id === corr.sessionId
          ? {
              ...s,
              records: {
                ...s.records,
                [corr.studentRoll]: {
                  studentRoll: corr.studentRoll,
                  status: corr.requestedStatus,
                  markedBy: params.adminId,
                  markedAt: nowIso,
                  notes: `Correction ${corr.id}: ${params.remarks.trim()}`,
                },
              },
            }
          : s
      );
    }

    const nextCorrections = state.corrections.map((c) =>
      c.id === corr.id
        ? {
            ...c,
            status: params.decision,
            reviewedByAdminId: params.adminId,
            reviewedAt: nowIso,
            adminRemarks: params.remarks.trim(),
          }
        : c
    );

    persistState({
      ...state,
      sessions: nextSessions,
      corrections: nextCorrections,
      auditLogs: [
        {
          id: `AUD-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action:
            params.decision === "APPROVED"
              ? "CORRECTION_APPLIED"
              : "CORRECTION_REJECTED",
          batchCode: corr.batchCode,
          sessionId: corr.sessionId,
          studentRoll: corr.studentRoll,
          previousStatus: corr.previousStatus,
          newStatus:
            params.decision === "APPROVED"
              ? corr.requestedStatus
              : corr.previousStatus,
          reason: params.remarks.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  setSessionLockAdmin(params: {
    sessionId: string;
    targetStatus: "Closed" | "Submitted";
    adminId: string;
    actorRole: string;
    reason: string;
  }): void {
    const state = loadAttendanceState();
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can close or reopen attendance sessions.");
    }
    if (!params.reason.trim()) {
      throw new Error("Audit reason is mandatory when closing or reopening a session.");
    }
    const sess = state.sessions.find((s) => s.id === params.sessionId);
    if (!sess) throw new Error("Session not found.");

    const nowIso = new Date().toISOString();
    const isReopen = params.targetStatus === "Submitted";
    const nextSessions = state.sessions.map((s) =>
      s.id === sess.id
        ? {
            ...s,
            status: params.targetStatus,
            ...(isReopen
              ? { reopenedBy: params.adminId, reopenedAt: nowIso, reopenReason: params.reason.trim() }
              : { closedBy: params.adminId, closedAt: nowIso }),
          }
        : s
    );

    persistState({
      ...state,
      sessions: nextSessions,
      auditLogs: [
        {
          id: `AUD-${Date.now()}`,
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action: isReopen ? "SESSION_REOPENED" : "SESSION_CLOSED",
          batchCode: sess.batchCode,
          sessionId: sess.id,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  addHolidayOrSpecialDay(params: {
    adminId: string;
    actorRole: string;
    kind: "HOLIDAY" | "SPECIAL_WORKING";
    date: string;
    title: string;
    templateDayOfWeek?: SpecialWorkingDay["templateDayOfWeek"];
    holidayType?: AttendanceHoliday["type"];
  }): void {
    const state = loadAttendanceState();
    if (params.actorRole !== "admin" && params.actorRole !== "mentor") {
      throw new Error("Only Admin or authorized Mentor can update calendar rules.");
    }
    if (!params.date || !params.title.trim()) {
      throw new Error("Date and description are required.");
    }
    if (params.kind === "HOLIDAY") {
      persistState({
        ...state,
        calendar: {
          ...state.calendar,
          holidays: [
            {
              id: `hol-${Date.now()}`,
              date: params.date,
              name: params.title.trim(),
              type: params.holidayType ?? "SPECIAL_HOLIDAY",
            },
            ...state.calendar.holidays,
          ],
        },
      });
    } else {
      persistState({
        ...state,
        calendar: {
          ...state.calendar,
          specialWorkingDays: [
            {
              id: `swd-${Date.now()}`,
              date: params.date,
              templateDayOfWeek: params.templateDayOfWeek ?? "Fri",
              reason: params.title.trim(),
            },
            ...state.calendar.specialWorkingDays,
          ],
        },
      });
    }
  },
};
