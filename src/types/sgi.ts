export type UserRole = "student" | "mentor" | "admin";

export interface MockUserSession {
  role: UserRole;
  identifier: string;
  name: string;
  department: string;
  batch: string;
  mentorName?: string;
  mentorCode?: string;
  authMode?: "supabase" | "local_preview";
  userId?: string;
  accountStatus?: "Pending" | "Active" | "Inactive" | "Suspended";
  email?: string;
  lastLoginAt?: string;
  avatarUrl?: string | null;
}

export interface StudentProfileSummary {
  id: string;
  name: string;
  rollNo: string;
  regNo: string;
  email: string;
  phone: string;
  department: string;
  programme: string;
  classSection: string;
  batchNo: string;
  academicYears: string;
  currentAcademicYear: string;
  currentSemester: number;
  totalSemesters: number;
  dob: string;
  fatherName: string;
  motherName: string;
  mentorName: string;
  mentorId: string;
  mentorEmail: string;
  mentorPhotoUrl?: string | null;
  leapTier: "ELITE" | "SUPER" | "ADVANCE";
  photoUrl: string | null;
  signatureUrl: string | null;
}

export type SemesterStatus = "Upcoming" | "In Progress" | "Completed" | "Finalized";

export type MarkCellValue =
  | { state: "published"; score: number; maxScore: number }
  | { state: "absent" }
  | { state: "nil" }
  | { state: "not_attempted" }
  | { state: "not_applicable" }
  | { state: "not_published" };

export interface SemesterSubjectRecord {
  id: string;
  semesterNumber: number;
  code: string;
  name: string;
  shortName?: string | null;
  category: "Core Theory" | "Lab / Practical" | "Open Elective" | "Professional Elective" | "Audit / Seminar";
  credits: number;
  isInternal: boolean;
  facultyName: string;
  cat1: MarkCellValue;
  cat2: MarkCellValue;
  cat3: MarkCellValue;
  assignmentOrPractical: MarkCellValue;
  finalCa: MarkCellValue;
  endSemExam: MarkCellValue;
  grade: string | null;
  resultStatus: "Approved" | "Published" | "Pending Approval" | "Not Published" | "Upcoming";
}

export interface SemesterRecord {
  id: string;
  semesterNumber: number;
  academicYear: string;
  status: SemesterStatus;
  startDate: string;
  endDate: string;
  gpa: number | null;
  cgpa: number | null;
  sgiScore: number | null;
  attendancePct: number | null;
  earnedCredits: number;
  plannedCredits: number;
  approvalStatus: "Approved" | "Pending Review" | "Returned" | "Not Started";
  mentorRemarks: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  verificationCode?: string | null;
  sgiPillars?: SgiPillarBreakdown[];
  subjects: SemesterSubjectRecord[];
}

export interface SemesterTrendPoint {
  semester: string;
  semesterNumber: number;
  sgi: number;
  gpa: number;
  cgpa: number;
  attendancePct: number;
  credits: number;
}

export interface SgiPillarBreakdown {
  pillar: string;
  weightLabel: string;
  weightPercent: number;
  score: number;
  maxScore: number;
}

export interface SubjectMarkRow {
  code: string;
  name: string;
  shortName?: string | null;
  credits: number;
  isInternal: boolean;
  cat1: number | "NIL" | null;
  cat2: number | "NIL" | null;
  cat3: number | "NIL" | null;
  finalCaPercent: number | null;
  status: "Verified" | "CA Submitted" | "In Progress";
}

export interface CatExamSummary {
  exam: "CAT 1" | "CAT 2" | "CAT 3";
  averageScore: number;
  conductedCount: number;
  totalInternalCount: number;
  highestScore: number;
  note: string;
}

export interface ApprovalItem {
  id: string;
  type: string;
  semester: number;
  submittedAt: string;
  status: "approved" | "pending" | "rejected" | "withdrawn";
  reviewer: string;
  remarks?: string;
  workflowId?: string;
}

export interface UpcomingMilestone {
  id: string;
  title: string;
  category: "Academic" | "LEAP" | "Attendance" | "Announcement" | (string & {});
  dateLabel: string;
  detail: string;
  targetPath: string;
}

export type NotificationCategory =
  | "Academic Updates"
  | "CAT & Exams"
  | "Attendance Alerts"
  | "Mentor Feedback"
  | "LEAP Updates"
  | "Events & Deadlines"
  | "General Announcements";

export interface PortalNotification {
  id: string;
  title: string;
  message: string;
  timeLabel: string;
  category: NotificationCategory;
  read: boolean;
  targetPath: string;
  attachmentName?: string;
}

export interface CodingProfileStat {
  id: string;
  platform: "LeetCode" | "HackerRank" | "CodeChef" | "GitHub";
  handle: string;
  profileUrl: string;
  totalSolvedOrRepos: number;
  metricUnit: string;
  easyCount?: number;
  mediumCount?: number;
  hardCount?: number;
  streakLabel: string;
  ratingOrBadgeLabel: string;
  certificateNote?: string;
  recentLogs: string[];
}

export interface ProjectEntry {
  id: string;
  title: string;
  category: "Main Project" | "Mini Project" | "Open Source" | "Research Prototype";
  description: string;
  techStack: string[];
  githubUrl: string;
  demoUrl?: string;
  attachmentName?: string;
  status: "Verified" | "Pending Verification" | "Needs Revision";
  mentorFeedback?: string;
  dateLabel: string;
}

export interface HackathonEntry {
  id: string;
  name: string;
  organizer: string;
  date: string;
  teamInfo: string;
  problemStatement: string;
  participationStatus: "Winner" | "Finalist" | "Participant";
  achievementLabel: string;
  evidenceName?: string;
  verificationStatus: "Verified" | "Pending Verification";
}

export interface CertificationEntry {
  id: string;
  courseName: string;
  provider: string;
  completionDate: string;
  duration: string;
  certificateUrl?: string;
  verificationStatus: "Verified" | "Pending Verification";
}

export interface TechnicalActivityEntry {
  id: string;
  title: string;
  activityType: "Workshop" | "Technical Event" | "Paper Presentation" | "Guest Lecture" | "Competition" | "Club Activity";
  organizer: string;
  dateLabel: string;
  roleLabel: string;
  evidenceName?: string;
  verificationStatus: "Verified" | "Pending Verification";
}

export interface AttendanceSubjectSummary {
  id: string;
  code: string;
  subject: string;
  credits?: number;
  isInternal?: boolean;
  conducted: number;
  present: number;
  absent: number;
  odApproved: number;
  percentage: number;
  publishState: "Published" | "Pending Sync";
}

export type DailyPeriodStatus = "PRESENT" | "ABSENT" | "OD" | "HOLIDAY" | "NOT_MARKED";

export interface DailyAttendanceRecord {
  id: string;
  date: string; // YYYY-MM-DD
  dateLabel: string;
  dayLabel: string;
  morningH1: DailyPeriodStatus;
  afternoonH5: DailyPeriodStatus;
  summaryStatus: "Present" | "Half Day" | "Absent" | "OD" | "Holiday" | "Not Marked";
  unitCredit: string;
  subjectBreakdown: string;
}

export interface OdRequestRecord {
  id: string;
  type: "OD Request" | "Attendance Regularization" | "Medical Leave";
  dateFrom: string;
  dateTo: string;
  hoursLabel: string;
  reason: string;
  attachmentName?: string;
  status: "approved" | "pending" | "rejected";
  mentorRemarks?: string;
  submittedAt: string;
}

export interface TimetableSlot {
  day: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  hour: string;
  timeRange: string;
  code: string;
  subject: string;
  faculty: string;
  room: string;
}

export interface LeapProgramme {
  id: string;
  title: string;
  category: string;
  batchNo?: string;
  activityId?: string | null;
  coordinator: string;
  sessionsCount: number;
  status: "Enrolled" | "Available" | "Completed";
  eligibility: string;
}

export interface LeapTrainingSessionItem {
  id: string;
  programmeId?: string | null;
  batchNo?: string;
  sessionNumber: number;
  track: string;
  title: string;
  dateLabel: string;
  timeLabel: string;
  venue?: string;
  status: "CONDUCTED" | "SCHEDULED" | "SUSPENDED" | "CANCELLED";
  attendance?: "PRESENT" | "ABSENT";
}

export interface LeapMockTestItem {
  id: string;
  title: string;
  dateLabel: string;
  duration: string;
  maxMarks: number;
  scoredMarks: number | null;
  status: "PUBLISHED" | "UPCOMING" | "COMPLETED" | "ABSENT";
  remarks?: string;
}

export interface LeapResourceItem {
  id: string;
  title: string;
  topic: string;
  format: "PDF Guide" | "Problem Sheet" | "Recorded Briefing";
  updatedAt: string;
}

export type CalendarEventCategory =
  | "Academic Event"
  | "CAT & Exam"
  | "Assignment Deadline"
  | "Timetable Session"
  | "Holiday"
  | "LEAP Training"
  | "Workshop & Hackathon"
  | "Announcement";

export interface StudentCalendarEvent {
  id: string;
  date: string; // YYYY-MM-DD
  timeLabel: string;
  title: string;
  category: CalendarEventCategory | (string & {});
  badgeColor?: string;
  locationOrMode: string;
  description: string;
  targetPath?: string;
}

export interface SgiContributionCategory {
  id: string;
  name: string;
  verifiedItemsCount: number;
  pendingItemsCount: number;
  summaryLabel: string;
  status: "Backend Formula Sync Pending" | "Verified Records Available";
  targetPath: string;
}

export interface MentorProfileSummary {
  id: string;
  mentorId: string;
  name: string;
  email: string;
  department: string;
  batchNo: string;
  phone: string;
  photoUrl: string | null;
}

export interface MentorAssignedStudent {
  id: string;
  rollNo: string;
  regNo: string;
  name: string;
  department: string;
  classSection: string;
  batchNo: string;
  academicYears: string;
  currentSemester: number;
  email: string;
  phone: string;
  latestGpa: number;
  latestCgpa: number;
  latestSgi: number;
  attendancePct: number;
  leapTier: "ELITE" | "SUPER" | "ADVANCE" | null;
}

export type AnnouncementPriority = "Normal" | "Important" | "Urgent";
export type AnnouncementStatus = "DRAFT" | "PUBLISHED";
export type AnnouncementTargetRole = "All" | "Students" | "Mentors";

export interface AnnouncementAttachment {
  id?: string;
  name: string;
  type: "image" | "document";
  previewUrl: string;
  storagePath?: string;
  sizeBytes?: number;
  mimeType?: string;
}

export interface MentorAnnouncementItem {
  id: string;
  title: string;
  body: string;
  type: string;
  color: string;
  recipientScope: "All Assigned Students" | "Selected Cohort" | "Institutional" | "Mentors Only" | "Students";
  attachmentsCount: number;
  createdAtLabel: string;
  status?: AnnouncementStatus;
  priority?: AnnouncementPriority;
  targetRole?: AnnouncementTargetRole;
  targetDepartment?: string;
  targetBatch?: string;
  targetYear?: string;
  targetSection?: string;
  recipientRolls?: string[];
  publishAt?: string;
  expiresAt?: string;
  attachments?: AnnouncementAttachment[];
  authorId?: string;
  authorName?: string;
  authorRole?: "admin" | "mentor";
  updatedAt?: string;
}

export interface AdminUserRow {
  id: string;
  name: string;
  identifier: string;
  role: "student" | "mentor" | "admin";
  department: string;
  batchNo: string;
  mentorAssigned?: string;
  accountStatus: "Active" | "Suspended";
}

export interface BatchSemesterLifecycleRow {
  id: string;
  batchCode: string;
  department: string;
  semesterNumber: number;
  status: "OPEN" | "CLOSED" | "LOCKED";
  studentsCount: number;
  avgAttendancePct: number;
  lastUpdatedBy: string;
  reason?: string;
}

export type LeapRegistrationWindowStatus = "UPCOMING" | "OPEN" | "CLOSED";

export interface LeapRegistrationAuditEntry {
  id: string;
  windowId: string;
  action: "CREATED" | "AUTO_CLOSED" | "MANUALLY_CLOSED" | "REOPENED";
  actorId: string;
  actorRole: "mentor" | "admin" | "system";
  timestamp: string;
  previousClosingAt?: string;
  newClosingAt?: string;
  reason: string;
}

export interface LeapRegistrationWindow {
  id: string;
  title: string;
  targetType: "ENROLLMENT" | "ACTIVITY";
  activityId?: string;
  batchNo: string;
  openingAt: string;
  closingAt: string;
  manuallyClosedAt?: string;
  manuallyClosedBy?: string;
  createdBy: string;
  createdRole: "mentor" | "admin";
  createdAt: string;
  reopenedCount: number;
  lastReopenedBy?: string;
  lastReopenedAt?: string;
  lastReopenReason?: string;
  auditHistory: LeapRegistrationAuditEntry[];
}

export type LeapApplicationLifecycleState =
  | "DRAFT"
  | "SUBMITTED"
  | "LOCKED"
  | "MODIFICATION_REQUESTED"
  | "APPROVED"
  | "REJECTED";

export type LeapEditableField =
  | "willing"
  | "mentorId"
  | "leetcodeUrl"
  | "hackerrankUrl";

export interface LeapApplicationFieldsSnapshot {
  willing: "YES" | "NO";
  mentorId: string;
  mentorName: string;
  leetcodeUrl: string;
  hackerrankUrl: string;
}

export interface LeapModificationRequest {
  id: string;
  applicationId: string;
  studentRoll: string;
  studentName: string;
  requestDate: string;
  reason: string;
  originalValues: LeapApplicationFieldsSnapshot;
  requestedChanges: Partial<LeapApplicationFieldsSnapshot>;
  allowedFields: LeapEditableField[];
  decision: "PENDING" | "APPROVED" | "REJECTED";
  mentorId?: string;
  mentorName?: string;
  decisionDate?: string;
  remarks?: string;
}

export interface LeapApplicationHistoryEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorRole: "student" | "mentor" | "admin" | "system";
  action:
    | "SAVED_DRAFT"
    | "SUBMITTED_LOCKED"
    | "ENROLLMENT_ACCEPTED"
    | "ENROLLMENT_REJECTED"
    | "MOD_REQUESTED"
    | "MOD_APPROVED"
    | "MOD_REJECTED"
    | "MODIFIED_AND_RELOCKED";
  stateAfter: LeapApplicationLifecycleState;
  snapshot: LeapApplicationFieldsSnapshot;
  remarks?: string;
}

export interface LeapStudentApplicationRecord {
  id: string;
  studentRoll: string;
  studentName: string;
  batchNo: string;
  windowId: string;
  enrollmentDecision:
    | "NOT_SUBMITTED"
    | "PENDING"
    | "ACCEPTED"
    | "REJECTED"
    | "NOT_WILLING";
  lifecycleState: LeapApplicationLifecycleState;
  isLocked: boolean;
  editableFieldsUnlocked: LeapEditableField[];
  fields: LeapApplicationFieldsSnapshot;
  declarationAccepted: boolean;
  submittedAt?: string;
  reviewedByMentorId?: string;
  reviewedAt?: string;
  mentorRemarks?: string;
  modificationRequests: LeapModificationRequest[];
  history: LeapApplicationHistoryEntry[];
}


