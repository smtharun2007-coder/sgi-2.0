import type { UserRole } from "@/types/sgi";

export type AccountLifecycleStatus = "Active" | "Inactive" | "Suspended";

export interface AdminManagedUser {
  id: string;
  role: UserRole;
  identifier: string;
  regNo?: string;
  name: string;
  email: string;
  phone: string;
  department: string;
  yearLabel: string;
  section: string;
  batchNo: string;
  currentSemester: number;
  assignedMentorCode?: string;
  accountStatus: AccountLifecycleStatus;
  avatarUrl?: string | null;
  profileCompleted: boolean;
  latestGpa?: number;
  prevGpa?: number;
  latestCgpa?: number;
  latestSgi?: number;
  sgiApprovalStatus?: string;
  isSgiCurrent?: boolean;
  sgiGrade?: string | null;
  attendancePct?: number;
  catAvgPct?: number;
  leapTier?: "ELITE" | "SUPER" | "ADVANCE" | null;
  createdAt: string;
}

export interface AcademicYearConfig {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: "UPCOMING" | "ACTIVE" | "CLOSED";
  createdAt: string;
}

export interface InstitutionalBatchConfig {
  id: string;
  batchNo: string;
  academicYearId: string;
  academicYearLabel: string;
  department: string;
  yearLabel: string;
  section: string;
  semesterNo: number;
  assignedMentorCode: string;
  status: "ACTIVE" | "ARCHIVED";
  createdAt: string;
}

export interface InstitutionalSemesterConfig {
  id: string;
  academicYearLabel: string;
  semesterNo: number;
  department: string;
  batchNo: string;
  startDate: string;
  endDate: string;
  status: "OPEN" | "CLOSED" | "LOCKED";
  linkAttendanceWithSgi?: boolean;
  reopenCount: number;
  updatedBy: string;
  updatedAt: string;
}

export interface InstitutionalSubjectConfig {
  id: string;
  code: string;
  fullName: string;
  shortName: string;
  subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
  credits: number;
  isInternal: boolean;
  semesterNo: number;
  department: string;
  batchNo: string;
  facultyName: string;
  isActive: boolean;
}

export interface SgiRuleVersion {
  id: string;
  versionNumber: number;
  effectiveFrom: string;
  academicWeightPct: number;
  skillsWeightPct: number;
  projectsWeightPct: number;
  activitiesWeightPct: number;
  disciplineWeightPct: number;
  cat1MaxMarks: number;
  cat2MaxMarks: number;
  cat3MaxMarks: number;
  caMaxMarks: number;
  attendanceWarningPct: number;
  attendanceExcellentPct: number;
  projectsEnabled: boolean;
  notes: string;
  updatedBy: string;
  isActive: boolean;
}

export interface SystemHolidayItem {
  id: string;
  date: string;
  name: string;
}

export interface SystemGovernanceSettings {
  institutionName: string;
  contactEmail: string;
  contactPhone: string;
  timezone: string;
  holidays: SystemHolidayItem[];
  sessionTimeoutMinutes: number;
  allowStudentSignup: boolean;
  requireMentorApprovalForRegistration?: boolean;
  requireTurnstileForRegistration?: boolean;
  preservedGovernanceKeys?: Record<string, unknown>;
  notifyAnnouncements: boolean;
  notifyApprovals: boolean;
  emailNotificationsEnabled: boolean;
  avatarMaxMb: number;
  attachmentMaxMb: number;
  updatedBy: string;
  updatedAt: string;
}

export interface AdminAuditLogEntry {
  id: string;
  action: string;
  entityType:
    | "USER"
    | "BATCH"
    | "ACADEMIC_YEAR"
    | "SEMESTER"
    | "SEMESTER_WORKFLOW"
    | "SUBJECT"
    | "SGI_RULE"
    | "ATTENDANCE"
    | "SAP"
    | "LEAP"
    | "ANNOUNCEMENT"
    | "SETTINGS"
    | "PROFILE";
  entityId: string;
  actorIdentifier: string;
  actorRole: "admin" | "mentor" | "system";
  previousValue?: string;
  updatedValue?: string;
  reason?: string;
  createdAt: string;
}

export interface AdminGovernanceState {
  users: AdminManagedUser[];
  academicYears: AcademicYearConfig[];
  batches: InstitutionalBatchConfig[];
  semesters: InstitutionalSemesterConfig[];
  subjects: InstitutionalSubjectConfig[];
  sgiRuleVersions: SgiRuleVersion[];
  settings: SystemGovernanceSettings;
  auditLogs: AdminAuditLogEntry[];
}
