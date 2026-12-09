export type SapCategoryNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type SapDegreeType = "BE/BTech" | "MSc" | "BSc";

export type SapSemesterStatus = "OPEN" | "LOCKED" | "FINALIZED";

export type SapSubmissionStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "CLARIFICATION_REQUESTED";

export interface SapCategoryDefinition {
  categoryNumber: SapCategoryNumber;
  title: string;
  shortTitle: string;
  maxMarks: number | null; // 1-8 have numeric caps (total 750); 9 PaCC is Manual (null)
  isManualOnly: boolean;
}

export interface SapScoringRuleOption {
  id: string;
  categoryNumber: Exclude<SapCategoryNumber, 9>;
  groupLabel: string;
  optionLabel: string;
  points: number;
  requiresPhysicalParticipation?: boolean;
  minDurationDays?: number;
  maxDurationDays?: number;
}

export interface SapSemesterConfig {
  id: string; // e.g. "2026-2027-SEM5"
  academicYear: string; // e.g. "2026 – 2027"
  semesterNumber: number; // 1..8
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  status: SapSemesterStatus;
  openedBy: string;
  openedAt: string;
  lockedBy?: string;
  lockedAt?: string;
  reopenedBy?: string;
  reopenedAt?: string;
  reopenReason?: string;
  finalizedBy?: string;
  finalizedAt?: string;
}

export interface SapSubmissionEvidence {
  fileName: string;
  fileUrl?: string | null;
  mimeType?: string;
  sizeBytes?: number;
  uploadedAt: string;
}

export interface SapMentorReview {
  reviewedByMentorId: string;
  reviewedByMentorName: string;
  reviewedAt: string;
  decision: "APPROVED" | "REJECTED" | "CLARIFICATION_REQUESTED";
  awardedPoints: number;
  remarks: string;
}

export interface SapCorrectionRecord {
  id: string;
  submissionId: string;
  requestedBy: string;
  requestedRole: "student" | "mentor" | "admin";
  requestedAt: string;
  reason: string;
  proposedEventTitle?: string;
  proposedClaimedPoints?: number;
  proposedDescription?: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  decidedBy?: string;
  decidedAt?: string;
  decisionRemarks?: string;
}

export interface SapSubmission {
  id: string;
  studentRoll: string;
  studentName: string;
  department: string;
  batchCode: string;
  classSection: string;
  assignedMentorId: string;
  assignedMentorName: string;
  degreeProgram: SapDegreeType;
  academicYear: string;
  semesterNumber: number;
  categoryNumber: SapCategoryNumber;
  categoryTitle: string;
  // Category 1-8 rule link (null for Cat 9 PaCC)
  ruleId?: string;
  ruleGroupLabel?: string;
  ruleOptionLabel?: string;
  // Cat 9 PaCC specific
  paccActivityType?: string;
  organizerDetails?: string;
  // Common activity fields
  eventTitle: string;
  isMultiDay: boolean;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  durationDays: number;
  isPhysicalParticipation?: boolean;
  description: string;
  suggestedPoints: number | null; // null for Cat 9 PaCC
  claimedPoints: number;
  claimDifferenceReason?: string;
  evidence: SapSubmissionEvidence;
  status: SapSubmissionStatus;
  submittedAt: string;
  mentorReview?: SapMentorReview;
  correctionHistory: SapCorrectionRecord[];
  clarificationResponse?: {
    respondedAt: string;
    message: string;
    updatedEvidence?: SapSubmissionEvidence;
  };
}

export interface SapCategorySummaryRow {
  categoryNumber: SapCategoryNumber;
  title: string;
  maxMarks: number | null;
  rawClaimedPoints: number;
  pendingClaimedPoints: number;
  rejectedClaimedPoints: number;
  rawApprovedPoints: number;
  cappedApprovedPoints: number; // Categories 1-8 capped at maxMarks; PaCC uncapped manual
  approvedCount: number;
  pendingCount: number;
}

export interface StudentSapSemesterSummary {
  studentRoll: string;
  academicYear: string;
  semesterNumber: number;
  semesterStatus: SapSemesterStatus;
  degreeProgram: SapDegreeType;
  categories: SapCategorySummaryRow[];
  totalClaimedPoints: number;
  totalPendingPoints: number;
  totalRejectedCount: number;
  categories1To8ApprovedCapped: number;
  paccApprovedPoints: number;
  totalApprovedPoints: number; // categories1To8ApprovedCapped + paccApprovedPoints
  maxMarksLabel: string; // "750 + PaCC"
  computedSapOutOf5: number;
  finalizedSapOutOf5: number | null; // populated when semester is FINALIZED
}

export interface SapAuditLogEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorRole: "student" | "mentor" | "admin";
  action:
    | "SAP_SUBMISSION_CREATED"
    | "SAP_APPROVED"
    | "SAP_REJECTED"
    | "SAP_CLARIFICATION_REQUESTED"
    | "SAP_CLARIFICATION_RESPONDED"
    | "SAP_CORRECTION_REQUESTED"
    | "SAP_CORRECTION_DECIDED"
    | "SAP_EXCEPTIONAL_CORRECTION"
    | "SAP_SEMESTER_OPENED"
    | "SAP_SEMESTER_LOCKED"
    | "SAP_SEMESTER_REOPENED"
    | "SAP_SEMESTER_FINALIZED"
    | "SAP_RULE_UPDATED";
  targetId: string;
  academicYear?: string;
  semesterNumber?: number;
  previousState?: string;
  newState?: string;
  reason: string;
}
