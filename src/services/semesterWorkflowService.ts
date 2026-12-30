import {
  calculateCatTotals,
  calculateSgiBreakdown,
  evaluateSemesterWorkflowStage,
  isCatMarkFilled,
  normalizeCatScoreTo100,
  sortSubjectsDefaultOrder,
  SUBJECT_GRADE_OPTIONS,
  type SgiRuleConfig,
  type WorkflowMarkState,
} from "@/domain/sgiRules";
import { computeLiveHalfDayStudentAttendance } from "@/domain/attendanceRules";
import {
  mapStudentSemesterDocumentRow,
  type StudentSemesterDocumentRecord,
} from "@/services/academicDocumentService";
import { resolveActiveBatchSemester } from "@/services/profileMediaService";
import { getSupabaseClient, isPreviewAuthEnabled } from "@/lib/supabase";
import type { MockUserSession, SemesterSubjectRecord } from "@/types/sgi";

/**
 * Isolated local-preview check:
 * Returns true ONLY in development builds AND when the active session is explicitly `local_preview`.
 * Always returns false in production builds and in live authenticated `"supabase"` sessions.
 */
export function isIsolatedWorkflowPreview(
  session: Pick<MockUserSession, "authMode"> | null | undefined,
  previewEnabled: boolean = isPreviewAuthEnabled()
): boolean {
  return previewEnabled === true && session?.authMode === "local_preview";
}

export type CatSlot = "CAT1" | "CAT2" | "CAT3";
export type AcademicApprovalStepType =
  | "SEMESTER_REGISTRATION"
  | "CREDIT_SUBJECTS"
  | "VERIFICATION"
  | "FINAL_CA_GRADES"
  | "SGI_CALCULATION";

export type ReopenWorkflowStep =
  | "CAT1"
  | "CAT2"
  | "CAT3"
  | "CAT_MARKS"
  | "CREDIT_SUBJECTS"
  | "VERIFICATION"
  | "FINAL_CA_GRADES"
  | "SGI_CALCULATION";

export type SelectableReopenWorkflowStep =
  | "CAT1"
  | "CAT2"
  | "CAT3"
  | "CREDIT_SUBJECTS"
  | "VERIFICATION"
  | "FINAL_CA_GRADES"
  | "SGI_CALCULATION";

export interface ReopenStepDescriptor {
  step: SelectableReopenWorkflowStep;
  label: string;
  order: number;
  downstreamSummary: string;
}

export const REOPEN_WORKFLOW_STEPS: ReopenStepDescriptor[] = [
  {
    step: "CAT1",
    label: "CAT 1 Marks",
    order: 1,
    downstreamSummary:
      "Unlocks CAT 1 and clears CAT 1, CAT 2, CAT 3 marks, reverts Credit Subjects approvals, invalidates Verification, clears Final CA & Grades, and invalidates any existing SGI result.",
  },
  {
    step: "CAT2",
    label: "CAT 2 Marks",
    order: 2,
    downstreamSummary:
      "Keeps CAT 1 locked; unlocks CAT 2 and clears CAT 2 & CAT 3 marks, reverts Credit Subjects approvals, invalidates Verification, clears Final CA & Grades, and invalidates any existing SGI result.",
  },
  {
    step: "CAT3",
    label: "CAT 3 Marks",
    order: 3,
    downstreamSummary:
      "Keeps CAT 1 & CAT 2 locked; unlocks CAT 3 and clears CAT 3 marks, reverts Credit Subjects approvals, invalidates Verification, clears Final CA & Grades, and invalidates any existing SGI result.",
  },
  {
    step: "CREDIT_SUBJECTS",
    label: "Credit Subjects",
    order: 4,
    downstreamSummary:
      "Keeps active CAT 1–3 marks locked; reverts Credit Subjects approval (removes added credit papers & restores removed core papers), invalidates Verification, clears Final CA & Grades, and invalidates SGI.",
  },
  {
    step: "VERIFICATION",
    label: "Verification",
    order: 5,
    downstreamSummary:
      "Keeps CAT 1–3 marks & approved Credit Subjects locked; invalidates Verification snapshot, clears Final CA & Grades, and invalidates any existing SGI calculation.",
  },
  {
    step: "FINAL_CA_GRADES",
    label: "Final CA & Grades",
    order: 6,
    downstreamSummary:
      "Keeps CAT 1–3, Credit Subjects, and Verification locked; clears Final CA marks & subject grades and invalidates any existing SGI calculation.",
  },
  {
    step: "SGI_CALCULATION",
    label: "SGI Calculation",
    order: 7,
    downstreamSummary:
      "Keeps CAT 1–3, Credit Subjects, Verification, and Final CA & Grades locked; invalidates the current SGI score & grade and archives the prior SGI record for audit history.",
  },
];

export interface HistoricalAcademicArchiveItem {
  archivedAt: string;
  reopenedStep: string;
  reopenedCount: number;
  reason: string;
  approvalStatus: string;
  finalizedAt: string | null;
  ruleVersion: number | null;
  cat1Avg: number | null;
  cat2Avg: number | null;
  cat3Avg: number | null;
  caPercent: number | null;
  prevGpa: number | null;
  gpa: number | null;
  cgpa: number | null;
  attendancePct: number | null;
  academicScore: number | null;
  skillsScore: number | null;
  projectsScore: number | null;
  activitiesScore: number | null;
  disciplineScore: number | null;
  finalSgi: number | null;
  sgiGrade: string;
  wasVerifiedAtArchive: boolean;
  projectsApprovalStatus?: string;
  projectsReviewedAt?: string | null;
  projectsReviewedBy?: string | null;
  projectsReviewRemarks?: string | null;
  approvedProjectsPayload?: StudentProjectsSubmissionSummary | null;
}

export type AcademicResultKind =
  | "VERIFIED_CURRENT"
  | "INVALIDATED"
  | "PENDING"
  | "RETURNED"
  | "NOT_CALCULATED";

export interface ResolvedAcademicResultState {
  kind: AcademicResultKind;
  isCurrentVerified: boolean;
  verifiedSgi: number | null;
  sgiGrade: string | null;
  badgeLabel: string;
  badgeVariant: "success" | "warning" | "destructive" | "outline";
}

/**
 * Resolves whether an academic result is genuinely current and VERIFIED.
 * Never treats `is_current = false`, `sgi_grade = 'INVALIDATED'`, non-VERIFIED statuses,
 * or missing records as current, while preserving authentic verified `0.00` scores.
 */
export function resolveAcademicResultState(
  acad: {
    finalSgi?: number | null;
    final_sgi?: number | null;
    verifiedFinalSgi?: number | null;
    rawFinalSgi?: number | null;
    sgiGrade?: string | null;
    sgi_grade?: string | null;
    approvalStatus?: string | null;
    approval_status?: string | null;
    projectsApprovalStatus?: string | null;
    projects_approval_status?: string | null;
    isCurrent?: boolean | null;
    is_current?: boolean | null;
    invalidatedAt?: string | null;
    invalidated_at?: string | null;
  } | null | undefined
): ResolvedAcademicResultState {
  if (!acad) {
    return {
      kind: "NOT_CALCULATED",
      isCurrentVerified: false,
      verifiedSgi: null,
      sgiGrade: null,
      badgeLabel: "Not Finalized",
      badgeVariant: "outline",
    };
  }
  const approvalStatus = String(acad.approvalStatus ?? acad.approval_status ?? "").toUpperCase();
  const rawProjStatus = acad.projectsApprovalStatus ?? acad.projects_approval_status;
  const projectsStatus =
    rawProjStatus !== undefined && rawProjStatus !== null && String(rawProjStatus).trim() !== ""
      ? String(rawProjStatus).trim().toUpperCase()
      : "APPROVED";
  const sgiGradeRaw = acad.sgiGrade ?? acad.sgi_grade ?? null;
  const sgiGrade = sgiGradeRaw !== null && sgiGradeRaw !== undefined ? String(sgiGradeRaw) : null;
  const isCurrent = (acad.isCurrent ?? acad.is_current) !== false;
  const invalidatedAt = acad.invalidatedAt ?? acad.invalidated_at ?? null;
  const rawScore =
    acad.finalSgi ?? acad.final_sgi ?? acad.verifiedFinalSgi ?? acad.rawFinalSgi ?? null;
  const numericScore =
    rawScore !== null && rawScore !== undefined && Number.isFinite(Number(rawScore))
      ? Number(rawScore)
      : null;

  if (
    sgiGrade === "INVALIDATED" ||
    Boolean(invalidatedAt) ||
    (approvalStatus === "VERIFIED" && !isCurrent)
  ) {
    return {
      kind: "INVALIDATED",
      isCurrentVerified: false,
      verifiedSgi: null,
      sgiGrade: sgiGrade ?? "INVALIDATED",
      badgeLabel: "Invalidated",
      badgeVariant: "destructive",
    };
  }
  if (approvalStatus === "VERIFIED" && projectsStatus === "APPROVED" && numericScore !== null) {
    return {
      kind: "VERIFIED_CURRENT",
      isCurrentVerified: true,
      verifiedSgi: numericScore,
      sgiGrade,
      badgeLabel: "Verified Current",
      badgeVariant: "success",
    };
  }
  if (approvalStatus === "VERIFIED" && projectsStatus === "REJECTED") {
    return {
      kind: "RETURNED",
      isCurrentVerified: false,
      verifiedSgi: null,
      sgiGrade,
      badgeLabel: "Projects Rejected",
      badgeVariant: "warning",
    };
  }
  if (approvalStatus === "PENDING" || (approvalStatus === "VERIFIED" && projectsStatus !== "APPROVED")) {
    return {
      kind: "PENDING",
      isCurrentVerified: false,
      verifiedSgi: null,
      sgiGrade,
      badgeLabel: "Pending Verification",
      badgeVariant: "warning",
    };
  }
  if (approvalStatus === "REJECTED") {
    return {
      kind: "RETURNED",
      isCurrentVerified: false,
      verifiedSgi: null,
      sgiGrade,
      badgeLabel: "Returned / Rejected",
      badgeVariant: "destructive",
    };
  }
  return {
    kind: "NOT_CALCULATED",
    isCurrentVerified: false,
    verifiedSgi: null,
    sgiGrade,
    badgeLabel: "Not Finalized",
    badgeVariant: "outline",
  };
}

export interface LiveManageableWorkflowItem {
  workflowId: string;
  studentId: string;
  studentName: string;
  rollNo: string;
  regNo: string | null;
  department: string;
  batchNo: string;
  yearLabel: string;
  section: string;
  semesterNo: number;
  batchSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  academicYearLabel: string;
  assignedMentorId: string;
  assignedMentorCode: string;
  workflowStatus: "NOT_REGISTERED" | "PENDING_REGISTRATION_APPROVAL" | "ACTIVE" | "REJECTED" | "FINALIZED";
  registrationApproved: boolean;
  cat1Saved: boolean;
  cat2Saved: boolean;
  cat3Saved: boolean;
  creditSubjectsSubmitted: boolean;
  creditSubjectsApproved: boolean;
  verificationSubmitted: boolean;
  verificationApproved: boolean;
  finalCaSubmitted: boolean;
  finalCaApproved: boolean;
  sgiSubmitted: boolean;
  sgiApproved: boolean;
  reopenedCount: number;
  lastReopenedReason: string | null;
  lastReopenedAt: string | null;
  hasPendingRequest: boolean;
  pendingRequestType: AcademicApprovalStepType | null;
  updatedAt: string;
  academics: {
    verifiedFinalSgi: number | null;
    rawFinalSgi: number | null;
    sgiGrade: string;
    approvalStatus: "PENDING" | "VERIFIED" | "REJECTED";
    isCurrent: boolean;
    invalidatedAt: string | null;
    historicalSnapshots: HistoricalAcademicArchiveItem[];
  } | null;
  approvalHistory: WorkflowApprovalRequestRecord[];
  documents?: StudentSemesterDocumentRecord[];
}

export interface WorkflowSubjectState {
  id: string;
  code: string;
  fullName: string;
  shortName: string;
  subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
  credits: number;
  category: "CORE" | "CREDIT_ADDITION";
  isInternal: boolean;
  creditStatus: "ACTIVE" | "PENDING_ADDITION" | "PENDING_DELETION" | "REMOVED";
  cat1State: WorkflowMarkState;
  cat1Marks: number | null;
  cat2State: WorkflowMarkState;
  cat2Marks: number | null;
  cat3State: WorkflowMarkState;
  cat3Marks: number | null;
  finalCaMarks: number | null;
  grade: string | null;
}

export interface VerificationSnapshotPayload {
  cat1Saved: boolean;
  cat2Saved: boolean;
  cat3Saved: boolean;
  catMarks: Array<{
    subjectRecordId: string;
    code: string;
    fullName: string;
    credits: number;
    cat1State: WorkflowMarkState;
    cat1Marks: number | null;
    cat2State: WorkflowMarkState;
    cat2Marks: number | null;
    cat3State: WorkflowMarkState;
    cat3Marks: number | null;
  }>;
  currentPapers: Array<{
    subjectRecordId: string;
    code: string;
    fullName: string;
    credits: number;
    category: "CORE" | "CREDIT_ADDITION";
    isInternal: boolean;
  }>;
  requestedAddedPapers: Array<{
    subjectRecordId: string;
    code: string;
    fullName: string;
    credits: number;
  }>;
  requestedDeletedPapers: Array<{
    subjectRecordId: string;
    code: string;
    fullName: string;
    credits: number;
  }>;
  approvalHistory: Array<{
    requestId: string;
    approvalType: AcademicApprovalStepType;
    status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
    studentRemarks?: string;
    reviewerRemarks?: string;
    submissionVersion: number;
  }>;
  reopenedCount: number;
  snapshotHash: string;
}

export interface WorkflowApprovalRequestRecord {
  id: string;
  workflowId: string;
  studentId: string;
  semesterNo: number;
  batchSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  approvalType: AcademicApprovalStepType;
  status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  submissionVersion: number;
  studentRemarks?: string;
  reviewerId?: string;
  reviewerRole?: "mentor" | "admin";
  reviewerRemarks?: string;
  createdAt: string;
  reviewedAt?: string;
  payload: Record<string, unknown>;
}

export interface WorkflowAuditEntry {
  id: string;
  actorId: string;
  actorRole: "student" | "mentor" | "admin";
  action: string;
  reason: string;
  timestamp: string;
  details?: Record<string, unknown>;
}

export interface WorkflowRuleSnapshot {
  ruleVersion: number;
  cat1Max: number;
  cat2Max: number;
  cat3Max: number;
  caMax: number;
  ruleConfig: Required<SgiRuleConfig>;
}

export interface WorkflowRecord {
  id: string;
  studentId: string;
  assignedMentorId: string;
  semesterNo: number;
  status: "ACTIVE" | "FINALIZED";
  registrationApproved: boolean;
  cat1Saved: boolean;
  cat2Saved: boolean;
  cat3Saved: boolean;
  creditSubjectsSubmitted: boolean;
  creditSubjectsApproved: boolean;
  verificationSubmitted: boolean;
  verificationApproved: boolean;
  finalCaSubmitted: boolean;
  finalCaApproved: boolean;
  sgiSubmitted: boolean;
  sgiApproved: boolean;
  reopenedCount: number;
  submissionVersion: number;
  verifiedSnapshotHash: string | null;
  finalCaSnapshotHash: string | null;
  sgiSnapshotHash: string | null;
  lastRejectionReason: string | null;
  rule: WorkflowRuleSnapshot;
  approvedSgiRecord: {
    academicScore: number;
    skillsScore: number;
    projectsScore: number;
    activitiesScore: number;
    disciplineScore: number;
    finalSgi: number;
    gradeLabel: string;
    ruleVersion: number;
    approvalStatus: "PENDING" | "VERIFIED" | "REJECTED";
    isCurrent?: boolean;
  } | null;
  historicalAcademics?: Array<{
    archivedAt: string;
    reason: string;
    reopenedStep: string;
    finalSgi: number;
    approvalStatus: string;
  }>;
}

function stableDigest(value: unknown): string {
  const json = JSON.stringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Stateful deterministic implementation of Migration 0014 semester workflow & Mentor approval rules.
 * Mirrors PostgreSQL RPC invariants and allows end-to-end verification in tests and local previews.
 */
export function createSemesterWorkflowEngine(initial: {
  workflow: WorkflowRecord;
  subjects: WorkflowSubjectState[];
}) {
  const wf: WorkflowRecord = structuredClone(initial.workflow);
  let subjects: WorkflowSubjectState[] = structuredClone(initial.subjects);
  const requests: WorkflowApprovalRequestRecord[] = [];
  const auditLogs: WorkflowAuditEntry[] = [];
  let seq = 0;

  const nextId = (prefix: string) => `${prefix}-${++seq}`;
  const hasPendingRequest = () => requests.some((r) => r.status === "PENDING");
  const allowedGrades = new Set<string>(SUBJECT_GRADE_OPTIONS);

  const requireStudentActor = (actorId: string) => {
    if (actorId !== wf.studentId) {
      throw new Error("Forbidden: Only the owning student can perform this workflow step.");
    }
  };

  const requireReviewerActor = (actorId: string, actorRole: "mentor" | "admin" | "student") => {
    if (actorRole === "student" || actorId === wf.studentId) {
      throw new Error("Forbidden: Students cannot approve, reject, or reopen their own submissions.");
    }
    if (actorRole === "mentor" && actorId !== wf.assignedMentorId) {
      throw new Error("Forbidden: Mentors may only review submissions for their assigned students.");
    }
  };

  const buildVerificationSnapshot = (): VerificationSnapshotPayload => {
    const catMarks = subjects
      .filter((s) => s.creditStatus === "ACTIVE" && s.isInternal)
      .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
      .map((s) => ({
        subjectRecordId: s.id,
        code: s.code,
        fullName: s.fullName,
        credits: s.credits,
        cat1State: s.cat1State,
        cat1Marks: s.cat1Marks,
        cat2State: s.cat2State,
        cat2Marks: s.cat2Marks,
        cat3State: s.cat3State,
        cat3Marks: s.cat3Marks,
      }));

    const currentPapers = subjects
      .filter((s) => s.creditStatus === "ACTIVE")
      .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
      .map((s) => ({
        subjectRecordId: s.id,
        code: s.code,
        fullName: s.fullName,
        credits: s.credits,
        category: s.category,
        isInternal: s.isInternal,
      }));

    const requestedAddedPapers = subjects
      .filter((s) => s.creditStatus === "ACTIVE" && s.category === "CREDIT_ADDITION")
      .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
      .map((s) => ({
        subjectRecordId: s.id,
        code: s.code,
        fullName: s.fullName,
        credits: s.credits,
      }));

    const requestedDeletedPapers = subjects
      .filter((s) => s.creditStatus === "REMOVED")
      .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
      .map((s) => ({
        subjectRecordId: s.id,
        code: s.code,
        fullName: s.fullName,
        credits: s.credits,
      }));

    const approvalHistory = requests.map((r) => ({
      requestId: r.id,
      approvalType: r.approvalType,
      status: r.status,
      studentRemarks: r.studentRemarks,
      reviewerRemarks: r.reviewerRemarks,
      submissionVersion: r.submissionVersion,
    }));

    const coreApprovalHistory = requests
      .filter(
        (r) =>
          (r.approvalType === "SEMESTER_REGISTRATION" || r.approvalType === "CREDIT_SUBJECTS") &&
          r.status === "APPROVED"
      )
      .map((r) => ({
        requestId: r.id,
        approvalType: r.approvalType,
        status: r.status,
        reviewedAt: r.reviewedAt ?? null,
      }));

    const snapshotHash = stableDigest({
      ruleVersion: wf.rule.ruleVersion,
      cat1MaxMarks: wf.rule.cat1Max,
      cat2MaxMarks: wf.rule.cat2Max,
      cat3MaxMarks: wf.rule.cat3Max,
      caMaxMarks: wf.rule.caMax,
      catMarks,
      currentPapers,
      requestedAddedPapers,
      requestedDeletedPapers,
      approvalHistory: coreApprovalHistory,
      reopenedCount: wf.reopenedCount,
    });

    return {
      cat1Saved: wf.cat1Saved,
      cat2Saved: wf.cat2Saved,
      cat3Saved: wf.cat3Saved,
      catMarks,
      currentPapers,
      requestedAddedPapers,
      requestedDeletedPapers,
      approvalHistory,
      reopenedCount: wf.reopenedCount,
      snapshotHash,
    };
  };

  const buildFinalCaHash = (): string => {
    const entries = subjects
      .filter((s) => s.creditStatus === "ACTIVE")
      .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
      .map((s) => ({
        subjectRecordId: s.id,
        code: s.code,
        finalCaMarks: s.finalCaMarks,
        grade: s.grade,
      }));
    return stableDigest({
      ruleVersion: wf.rule.ruleVersion,
      caMaxMarks: wf.rule.caMax,
      verifiedSnapshotHash: wf.verifiedSnapshotHash ?? "",
      reopenedCount: wf.reopenedCount,
      entries,
    });
  };

  const evaluateStage = () =>
    evaluateSemesterWorkflowStage({
      semesterStatus: wf.status === "FINALIZED" ? "Finalized" : "In Progress",
      subjects: subjects
        .filter((s) => s.creditStatus === "ACTIVE")
        .map((s) => ({
          isInternal: s.isInternal,
          cat1State: s.cat1State,
          cat2State: s.cat2State,
          cat3State: s.cat3State,
        })),
      cat1Saved: wf.cat1Saved,
      cat2Saved: wf.cat2Saved,
      cat3Saved: wf.cat3Saved,
      creditsSubmitted: wf.creditSubjectsSubmitted && !wf.creditSubjectsApproved,
      creditsDone: wf.creditSubjectsApproved,
      verificationSubmitted: wf.verificationSubmitted && !wf.verificationApproved,
      verified: wf.verificationApproved,
      caSubmitted: wf.finalCaSubmitted && !wf.finalCaApproved,
      caDone: wf.finalCaApproved,
      sgiSubmitted: wf.sgiSubmitted && !wf.sgiApproved,
      sgiDone: wf.sgiApproved,
    });

  return {
    getState: () => ({
      workflow: structuredClone(wf),
      subjects: structuredClone(subjects),
      requests: structuredClone(requests),
      auditLogs: structuredClone(auditLogs),
      evaluation: evaluateStage(),
    }),

    /**
     * Direct data-layer mutation helper strictly reserved for simulating stale-data / tampering checks in tests.
     */
    __unsafeMutateSubjectForTamperTest(subjectId: string, cat1Marks: number) {
      const target = subjects.find((s) => s.id === subjectId);
      if (target) {
        target.cat1Marks = cat1Marks;
      }
    },

    submitCatMarks(params: {
      actorId: string;
      slot: CatSlot;
      entries: Array<{ subjectRecordId: string; state: "published" | "absent" | "nil"; marks: number | null }>;
    }) {
      requireStudentActor(params.actorId);
      if (wf.status !== "ACTIVE" || !wf.registrationApproved) {
        throw new Error("Semester registration must be approved before submitting CAT marks.");
      }
      if (wf.creditSubjectsSubmitted || wf.creditSubjectsApproved || hasPendingRequest()) {
        throw new Error("CAT marks are locked while Credit Subjects or another approval is active.");
      }

      const slot = params.slot;
      if (slot === "CAT1" && wf.cat1Saved) {
        throw new Error("CAT1 marks are locked after submission.");
      }
      if (slot === "CAT2") {
        if (!wf.cat1Saved) {
          throw new Error("CAT 1 must be submitted and locked before CAT 2.");
        }
        if (wf.cat2Saved) {
          throw new Error("CAT2 marks are locked after submission.");
        }
      }
      if (slot === "CAT3") {
        if (!wf.cat1Saved || !wf.cat2Saved) {
          throw new Error("CAT 1 and CAT 2 must be submitted and locked before CAT 3.");
        }
        if (wf.cat3Saved) {
          throw new Error("CAT3 marks are locked after submission.");
        }
      }

      const activeInternal = subjects.filter((s) => s.creditStatus === "ACTIVE" && s.isInternal);
      if (params.entries.length !== activeInternal.length) {
        throw new Error("Must provide entries for every active internal subject.");
      }
      const seen = new Set(params.entries.map((e) => e.subjectRecordId));
      if (seen.size !== activeInternal.length) {
        throw new Error("Duplicate or missing active internal subject IDs.");
      }

      const maxMarks =
        slot === "CAT1" ? wf.rule.cat1Max : slot === "CAT2" ? wf.rule.cat2Max : wf.rule.cat3Max;

      for (const entry of params.entries) {
        const subj = activeInternal.find((s) => s.id === entry.subjectRecordId);
        if (!subj) throw new Error("Unknown or non-internal subject ID in CAT submission.");
        const marks =
          entry.state === "nil"
            ? null
            : entry.state === "absent"
              ? 0
              : entry.marks;
        if (entry.state === "published") {
          if (marks === null || !Number.isFinite(marks) || marks < 0 || marks > maxMarks) {
            throw new Error(`${slot} marks must be between 0 and ${maxMarks}.`);
          }
        }
        if (slot === "CAT1") {
          subj.cat1State = entry.state;
          subj.cat1Marks = marks;
        } else if (slot === "CAT2") {
          subj.cat2State = entry.state;
          subj.cat2Marks = marks;
        } else {
          subj.cat3State = entry.state;
          subj.cat3Marks = marks;
        }
      }

      if (slot === "CAT1") wf.cat1Saved = true;
      if (slot === "CAT2") wf.cat2Saved = true;
      if (slot === "CAT3") wf.cat3Saved = true;
      wf.submissionVersion += 1;
      wf.verifiedSnapshotHash = null;
      wf.finalCaSnapshotHash = null;
      wf.sgiSnapshotHash = null;

      auditLogs.push({
        id: nextId("AUDIT"),
        actorId: params.actorId,
        actorRole: "student",
        action: `SUBMIT_${slot}`,
        reason: `${slot} marks submitted and locked`,
        timestamp: new Date().toISOString(),
        details: { submissionVersion: wf.submissionVersion, entries: params.entries },
      });

      return { locked: true, submissionVersion: wf.submissionVersion };
    },

    submitCreditSubjects(params: {
      actorId: string;
      additions: Array<{
        code: string;
        fullName: string;
        shortName?: string;
        subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
        credits: number;
      }>;
      deletionIds: string[];
      remarks?: string;
    }) {
      requireStudentActor(params.actorId);
      if (wf.status !== "ACTIVE" || !wf.registrationApproved) {
        throw new Error("Semester registration must be approved first.");
      }
      if (!wf.cat1Saved || !wf.cat2Saved || !wf.cat3Saved) {
        throw new Error("CAT 1, CAT 2, and CAT 3 must all be submitted and locked before Credit Papers.");
      }
      const unfilled = subjects.some(
        (s) =>
          s.creditStatus === "ACTIVE" &&
          s.isInternal &&
          (!isCatMarkFilled(s.cat1State) ||
            !isCatMarkFilled(s.cat2State) ||
            !isCatMarkFilled(s.cat3State))
      );
      if (unfilled) {
        throw new Error("All active internal subjects must have CAT 1-3 filled.");
      }
      if (wf.creditSubjectsApproved) {
        throw new Error("Credit Papers step is already approved.");
      }
      if (hasPendingRequest()) {
        throw new Error("Another approval request is already pending.");
      }

      const deletionPapers: Array<{ subjectRecordId: string; code: string; fullName: string; credits: number }> = [];
      for (const delId of params.deletionIds) {
        const sub = subjects.find((s) => s.id === delId && s.creditStatus === "ACTIVE");
        if (!sub) throw new Error("Invalid deletion subject ID.");
        sub.creditStatus = "PENDING_DELETION";
        deletionPapers.push({
          subjectRecordId: sub.id,
          code: sub.code,
          fullName: sub.fullName,
          credits: sub.credits,
        });
      }

      const addedIds: string[] = [];
      const addedPapers: Array<{ subjectRecordId: string; code: string; fullName: string; credits: number }> = [];
      for (const add of params.additions) {
        const code = add.code.trim().toUpperCase();
        if (!code || !add.fullName.trim() || add.credits < 0 || add.credits > 10) {
          throw new Error("Invalid credit paper addition payload.");
        }
        const conflict = subjects.some(
          (s) => s.creditStatus !== "REMOVED" && s.creditStatus !== "PENDING_DELETION" && s.code.toUpperCase() === code
        );
        if (conflict) throw new Error(`Subject code ${code} already exists in workflow.`);
        const id = nextId("SUBJ");
        addedIds.push(id);
        subjects.push({
          id,
          code,
          fullName: add.fullName.trim(),
          shortName: (add.shortName || add.fullName).trim().slice(0, 16),
          subjectType: add.subjectType,
          credits: add.credits,
          category: "CREDIT_ADDITION",
          isInternal: false,
          creditStatus: "PENDING_ADDITION",
          cat1State: "not_applicable",
          cat1Marks: null,
          cat2State: "not_applicable",
          cat2Marks: null,
          cat3State: "not_applicable",
          cat3Marks: null,
          finalCaMarks: null,
          grade: null,
        });
        addedPapers.push({
          subjectRecordId: id,
          code,
          fullName: add.fullName.trim(),
          credits: add.credits,
        });
      }

      wf.creditSubjectsSubmitted = true;
      wf.submissionVersion += 1;

      const req: WorkflowApprovalRequestRecord = {
        id: nextId("REQ"),
        workflowId: wf.id,
        studentId: wf.studentId,
        semesterNo: wf.semesterNo,
        approvalType: "CREDIT_SUBJECTS",
        status: "PENDING",
        submissionVersion: wf.submissionVersion,
        studentRemarks: params.remarks,
        createdAt: new Date().toISOString(),
        payload: {
          additionIds: addedIds,
          deletionIds: [...params.deletionIds],
          additions: addedPapers,
          deletions: deletionPapers,
          submissionVersion: wf.submissionVersion,
        },
      };
      requests.push(req);
      return structuredClone(req);
    },

    submitVerification(params: { actorId: string; remarks?: string }) {
      requireStudentActor(params.actorId);
      if (wf.status !== "ACTIVE" || !wf.creditSubjectsApproved) {
        throw new Error("Credit Papers must be approved before Verification.");
      }
      if (!wf.cat1Saved || !wf.cat2Saved || !wf.cat3Saved) {
        throw new Error("All three CAT marks steps must be saved and locked before Verification.");
      }
      if (wf.verificationApproved) {
        throw new Error("Verification is already approved.");
      }
      if (hasPendingRequest()) {
        throw new Error("Another approval request is already pending.");
      }
      if (subjects.some((s) => s.creditStatus === "PENDING_ADDITION" || s.creditStatus === "PENDING_DELETION")) {
        throw new Error("Unapproved credit paper changes remain pending.");
      }

      wf.verificationSubmitted = true;
      wf.submissionVersion += 1;
      const snapshot = buildVerificationSnapshot();

      const req: WorkflowApprovalRequestRecord = {
        id: nextId("REQ"),
        workflowId: wf.id,
        studentId: wf.studentId,
        semesterNo: wf.semesterNo,
        approvalType: "VERIFICATION",
        status: "PENDING",
        submissionVersion: wf.submissionVersion,
        studentRemarks: params.remarks,
        createdAt: new Date().toISOString(),
        payload: {
          ...snapshot,
          submissionVersion: wf.submissionVersion,
        },
      };
      requests.push(req);
      return structuredClone(req);
    },

    submitFinalCaAndGrades(params: {
      actorId: string;
      entries: Array<{ subjectRecordId: string; finalCaMarks: number; finalCaMaxMarks?: number; grade: string }>;
      remarks?: string;
    }) {
      requireStudentActor(params.actorId);
      if (wf.status !== "ACTIVE" || !wf.verificationApproved) {
        throw new Error("Verification must be approved before submitting CA Marks.");
      }
      const liveSnapshot = buildVerificationSnapshot();
      if (!wf.verifiedSnapshotHash || liveSnapshot.snapshotHash !== wf.verifiedSnapshotHash) {
        throw new Error("Upstream Verification snapshot is stale.");
      }
      if (wf.finalCaApproved) {
        throw new Error("Final CA & Grades step is already approved.");
      }
      if (hasPendingRequest()) {
        throw new Error("Another approval request is already pending.");
      }

      const activeSubjects = subjects.filter((s) => s.creditStatus === "ACTIVE");
      if (params.entries.length !== activeSubjects.length) {
        throw new Error("Must provide CA marks and grades for all active subjects.");
      }
      const seen = new Set(params.entries.map((e) => e.subjectRecordId));
      if (seen.size !== activeSubjects.length) {
        throw new Error("Duplicate or missing subject IDs in CA submission.");
      }

      for (const entry of params.entries) {
        const subj = activeSubjects.find((s) => s.id === entry.subjectRecordId);
        if (!subj) throw new Error("Unknown active subject in Final CA submission.");
        const entryMax =
          entry.finalCaMaxMarks !== undefined && Number.isFinite(entry.finalCaMaxMarks)
            ? entry.finalCaMaxMarks
            : wf.rule.caMax;
        if (!Number.isFinite(entryMax) || entryMax <= 0 || entryMax > 500) {
          throw new Error(`Final CA max marks (${entryMax}) must be between 1 and 500.`);
        }
        if (!Number.isFinite(entry.finalCaMarks) || entry.finalCaMarks < 0 || entry.finalCaMarks > entryMax) {
          throw new Error(`Final CA marks must be between 0 and ${entryMax}.`);
        }
        const normalizedGrade = entry.grade.trim().toUpperCase();
        if (!allowedGrades.has(normalizedGrade)) {
          throw new Error(`Invalid grade ${entry.grade}.`);
        }
        subj.finalCaMarks = entry.finalCaMarks;
        subj.grade = normalizedGrade;
      }

      wf.finalCaSubmitted = true;
      wf.submissionVersion += 1;
      const caSnapshotHash = buildFinalCaHash();

      const req: WorkflowApprovalRequestRecord = {
        id: nextId("REQ"),
        workflowId: wf.id,
        studentId: wf.studentId,
        semesterNo: wf.semesterNo,
        approvalType: "FINAL_CA_GRADES",
        status: "PENDING",
        submissionVersion: wf.submissionVersion,
        studentRemarks: params.remarks,
        createdAt: new Date().toISOString(),
        payload: {
          entries: structuredClone(params.entries),
          caMaxMarks: wf.rule.caMax,
          verifiedSnapshotHash: wf.verifiedSnapshotHash,
          caSnapshotHash,
          submissionVersion: wf.submissionVersion,
        },
      };
      requests.push(req);
      return structuredClone(req);
    },

    submitSgiCalculation(params: {
      actorId: string;
      gpa: number;
      prevGpa: number;
      cgpa: number;
      attendancePct: number;
      creditCourses?: number;
      codingPlatforms?: number;
      normalCourses?: number;
      miniProjects?: number;
      mainProjects?: number;
      otherProjects?: Array<{ name: string; count: number; points: number }>;
      leaderWin?: number;
      memberWin?: number;
      leaderPlace?: number;
      memberPlace?: number;
      participation?: number;
      workshop?: number;
      remarks?: string;
    }) {
      requireStudentActor(params.actorId);
      if (wf.status !== "ACTIVE" || !wf.verificationApproved || !wf.finalCaApproved) {
        throw new Error("Verification and Final CA Marks must both be approved before calculating SGI.");
      }
      const liveVerifHash = buildVerificationSnapshot().snapshotHash;
      if (!wf.verifiedSnapshotHash || liveVerifHash !== wf.verifiedSnapshotHash) {
        throw new Error("Upstream Verification snapshot is stale.");
      }
      const liveCaHash = buildFinalCaHash();
      if (!wf.finalCaSnapshotHash || liveCaHash !== wf.finalCaSnapshotHash) {
        throw new Error("Upstream Final CA snapshot is stale.");
      }
      if (wf.sgiApproved) {
        throw new Error("SGI calculation is already approved.");
      }
      if (hasPendingRequest()) {
        throw new Error("Another approval request is already pending.");
      }

      // Uses ONLY approved ACTIVE DB subjects from the workflow (ignoring any deleted/unapproved items)
      const catTotals = calculateCatTotals(
        subjects
          .filter((s) => s.creditStatus === "ACTIVE")
          .map((s) => ({
            credits: s.credits,
            isInternal: s.isInternal,
            cat1: s.cat1State === "nil" ? "nil" : s.cat1Marks,
            cat2: s.cat2State === "nil" ? "nil" : s.cat2Marks,
            cat3: s.cat3State === "nil" ? "nil" : s.cat3Marks,
          })),
        {
          cat1Max: wf.rule.cat1Max,
          cat2Max: wf.rule.cat2Max,
          cat3Max: wf.rule.cat3Max,
        }
      );

      const creditCourses = params.creditCourses ?? 0;
      const codingPlatforms = params.codingPlatforms ?? 0;
      const normalCourses = params.normalCourses ?? 0;
      const miniProjects = params.miniProjects ?? 0;
      const mainProjects = params.mainProjects ?? 0;
      const normalizedOtherProjects = (params.otherProjects ?? [])
        .map((item) => ({
          name: item.name.trim(),
          count: item.count,
          points: item.points,
        }))
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name) || a.count - b.count || a.points - b.points
        );
      const leaderWin = params.leaderWin ?? 0;
      const memberWin = params.memberWin ?? 0;
      const leaderPlace = params.leaderPlace ?? 0;
      const memberPlace = params.memberPlace ?? 0;
      const participation = params.participation ?? 0;
      const workshop = params.workshop ?? 0;

      const breakdown = calculateSgiBreakdown(
        {
          cat1OutOf10: catTotals.cat1OutOf10,
          cat2OutOf10: catTotals.cat2OutOf10,
          cat3OutOf10: catTotals.cat3OutOf10,
          gpa: params.gpa,
          prevGpa: params.prevGpa,
          cgpa: params.cgpa,
          attendancePct: params.attendancePct,
          creditCourses,
          codingPlatforms,
          normalCourses,
          miniProjects,
          mainProjects,
          otherProjects: normalizedOtherProjects,
          leaderWin,
          memberWin,
          leaderPlace,
          memberPlace,
          participation,
          workshop,
        },
        wf.rule.ruleConfig
      );

      const sgiSnapshotHash = stableDigest({
        ruleVersion: wf.rule.ruleVersion,
        weights: wf.rule.ruleConfig,
        verifiedSnapshotHash: wf.verifiedSnapshotHash,
        finalCaSnapshotHash: wf.finalCaSnapshotHash,
        reopenedCount: wf.reopenedCount,
        cat1OutOf10: catTotals.cat1OutOf10,
        cat2OutOf10: catTotals.cat2OutOf10,
        cat3OutOf10: catTotals.cat3OutOf10,
        finalSgi: breakdown.finalSgi,
        gpa: params.gpa,
        prevGpa: params.prevGpa,
        cgpa: params.cgpa,
        attendancePct: params.attendancePct,
        creditCourses,
        codingPlatforms,
        normalCourses,
        miniProjects,
        mainProjects,
        otherProjects: normalizedOtherProjects,
        leaderWin,
        memberWin,
        leaderPlace,
        memberPlace,
        participation,
        workshop,
      });

      wf.sgiSubmitted = true;
      wf.sgiSnapshotHash = sgiSnapshotHash;
      wf.submissionVersion += 1;
      wf.approvedSgiRecord = {
        ...breakdown,
        ruleVersion: wf.rule.ruleVersion,
        approvalStatus: "PENDING",
        isCurrent: true,
      };

      const req: WorkflowApprovalRequestRecord = {
        id: nextId("REQ"),
        workflowId: wf.id,
        studentId: wf.studentId,
        semesterNo: wf.semesterNo,
        approvalType: "SGI_CALCULATION",
        status: "PENDING",
        submissionVersion: wf.submissionVersion,
        studentRemarks: params.remarks,
        createdAt: new Date().toISOString(),
        payload: {
          ...breakdown,
          ruleVersion: wf.rule.ruleVersion,
          projectsEnabled: wf.rule.ruleConfig.projectsEnabled,
          weights: wf.rule.ruleConfig,
          inputs: {
            cat1OutOf10: catTotals.cat1OutOf10,
            cat2OutOf10: catTotals.cat2OutOf10,
            cat3OutOf10: catTotals.cat3OutOf10,
            gpa: params.gpa,
            prevGpa: params.prevGpa,
            cgpa: params.cgpa,
            attendancePct: params.attendancePct,
            creditCourses,
            codingPlatforms,
            normalCourses,
            miniProjects,
            mainProjects,
            otherProjects: normalizedOtherProjects,
            leaderWin,
            memberWin,
            leaderPlace,
            memberPlace,
            participation,
            workshop,
            projectsEnabled: wf.rule.ruleConfig.projectsEnabled,
          },
          verifiedSnapshotHash: wf.verifiedSnapshotHash,
          finalCaSnapshotHash: wf.finalCaSnapshotHash,
          sgiSnapshotHash,
          submissionVersion: wf.submissionVersion,
        },
      };
      requests.push(req);
      return structuredClone(req);
    },

    decideApproval(params: {
      actorId: string;
      actorRole: "mentor" | "admin" | "student";
      requestId: string;
      decision: "APPROVE" | "REJECT";
      remarks?: string;
    }) {
      requireReviewerActor(params.actorId, params.actorRole);
      const req = requests.find((r) => r.id === params.requestId);
      if (!req) throw new Error("Academic approval request not found.");
      if (req.status !== "PENDING") {
        throw new Error(`Approval request has already been decided (${req.status}).`);
      }

      const remarks = (params.remarks ?? "").trim();
      if (params.decision === "REJECT" && remarks.length < 3) {
        throw new Error("Rejection remarks (minimum 3 characters) are required.");
      }

      if (req.approvalType === "CREDIT_SUBJECTS") {
        if (params.decision === "APPROVE") {
          if (!wf.cat1Saved || !wf.cat2Saved || !wf.cat3Saved) {
            throw new Error("Cannot approve Credit Papers before CAT 1-3 are submitted and locked.");
          }
          const delIds = (req.payload.deletionIds as string[]) ?? [];
          const addIds = (req.payload.additionIds as string[]) ?? [];
          for (const id of delIds) {
            const sub = subjects.find((s) => s.id === id && s.creditStatus === "PENDING_DELETION");
            if (!sub) throw new Error("Credit deletion target mismatch.");
            sub.creditStatus = "REMOVED";
          }
          for (const id of addIds) {
            const sub = subjects.find((s) => s.id === id && s.creditStatus === "PENDING_ADDITION");
            if (!sub) throw new Error("Credit addition target mismatch.");
            sub.creditStatus = "ACTIVE";
          }
          wf.creditSubjectsApproved = true;
          wf.verifiedSnapshotHash = null;
          wf.finalCaSnapshotHash = null;
          wf.sgiSnapshotHash = null;
        } else {
          subjects = subjects.filter((s) => s.creditStatus !== "PENDING_ADDITION");
          for (const sub of subjects) {
            if (sub.creditStatus === "PENDING_DELETION") sub.creditStatus = "ACTIVE";
          }
          wf.creditSubjectsSubmitted = false;
          wf.creditSubjectsApproved = false;
          wf.verificationSubmitted = false;
          wf.verificationApproved = false;
          wf.finalCaSubmitted = false;
          wf.finalCaApproved = false;
          wf.sgiSubmitted = false;
          wf.sgiApproved = false;
          wf.verifiedSnapshotHash = null;
          wf.finalCaSnapshotHash = null;
          wf.sgiSnapshotHash = null;
          wf.lastRejectionReason = remarks;
        }
      } else if (req.approvalType === "VERIFICATION") {
        if (params.decision === "APPROVE") {
          if (!wf.cat1Saved || !wf.cat2Saved || !wf.cat3Saved || !wf.creditSubjectsApproved) {
            throw new Error("Cannot approve Verification before CAT 1-3 and Credit Papers are completed.");
          }
          if (subjects.some((s) => s.creditStatus === "PENDING_ADDITION" || s.creditStatus === "PENDING_DELETION")) {
            throw new Error("Cannot approve Verification while unapproved credit paper changes remain.");
          }
          const liveSnapshot = buildVerificationSnapshot();
          if (liveSnapshot.snapshotHash !== req.payload.snapshotHash) {
            throw new Error("Stale Verification request: CAT marks or credit papers changed since submission.");
          }
          wf.verificationApproved = true;
          wf.verifiedSnapshotHash = liveSnapshot.snapshotHash;
          wf.finalCaSnapshotHash = null;
          wf.sgiSnapshotHash = null;
        } else {
          wf.verificationSubmitted = false;
          wf.verificationApproved = false;
          wf.finalCaSubmitted = false;
          wf.finalCaApproved = false;
          wf.sgiSubmitted = false;
          wf.sgiApproved = false;
          wf.verifiedSnapshotHash = null;
          wf.finalCaSnapshotHash = null;
          wf.sgiSnapshotHash = null;
          wf.lastRejectionReason = remarks;
        }
      } else if (req.approvalType === "FINAL_CA_GRADES") {
        if (params.decision === "APPROVE") {
          if (!wf.verificationApproved || buildVerificationSnapshot().snapshotHash !== wf.verifiedSnapshotHash) {
            throw new Error("Upstream Verification snapshot is stale.");
          }
          const liveCaHash = buildFinalCaHash();
          if (liveCaHash !== req.payload.caSnapshotHash) {
            throw new Error("Stale Final CA request: CA marks or grades changed after submission.");
          }
          wf.finalCaApproved = true;
          wf.finalCaSnapshotHash = liveCaHash;
          wf.sgiSnapshotHash = null;
        } else {
          wf.finalCaSubmitted = false;
          wf.finalCaApproved = false;
          wf.sgiSubmitted = false;
          wf.sgiApproved = false;
          wf.finalCaSnapshotHash = null;
          wf.sgiSnapshotHash = null;
          wf.lastRejectionReason = remarks;
        }
      } else if (req.approvalType === "SGI_CALCULATION") {
        if (params.decision === "APPROVE") {
          if (!wf.verificationApproved || !wf.finalCaApproved) {
            throw new Error("Verification and Final CA must be approved before approving SGI.");
          }
          if (
            buildVerificationSnapshot().snapshotHash !== wf.verifiedSnapshotHash ||
            buildFinalCaHash() !== wf.finalCaSnapshotHash ||
            !wf.sgiSnapshotHash ||
            wf.sgiSnapshotHash !== req.payload.sgiSnapshotHash ||
            !wf.approvedSgiRecord
          ) {
            throw new Error("Stale SGI calculation snapshot.");
          }
          wf.approvedSgiRecord.approvalStatus = "VERIFIED";
          wf.sgiApproved = true;
          wf.status = "FINALIZED";
        } else {
          if (wf.approvedSgiRecord) wf.approvedSgiRecord.approvalStatus = "REJECTED";
          wf.sgiSubmitted = false;
          wf.sgiApproved = false;
          wf.sgiSnapshotHash = null;
          wf.lastRejectionReason = remarks;
        }
      }

      req.status = params.decision === "APPROVE" ? "APPROVED" : "REJECTED";
      req.reviewerId = params.actorId;
      req.reviewerRole = params.actorRole === "admin" ? "admin" : "mentor";
      req.reviewerRemarks = remarks || undefined;
      req.reviewedAt = new Date().toISOString();

      auditLogs.push({
        id: nextId("AUDIT"),
        actorId: params.actorId,
        actorRole: params.actorRole === "admin" ? "admin" : "mentor",
        action: `${params.decision}_${req.approvalType}`,
        reason: remarks || `${params.decision} ${req.approvalType}`,
        timestamp: req.reviewedAt,
        details: { requestId: req.id, submissionVersion: req.submissionVersion },
      });

      return structuredClone(req);
    },

    withdrawApproval(params: { actorId: string; requestId: string; reason?: string }) {
      requireStudentActor(params.actorId);
      const req = requests.find((r) => r.id === params.requestId);
      if (!req) throw new Error("Academic approval request not found.");
      if (req.status !== "PENDING") {
        throw new Error("Only PENDING approval requests can be withdrawn.");
      }

      req.status = "WITHDRAWN";
      req.reviewerRemarks = params.reason?.trim() || undefined;
      req.reviewedAt = new Date().toISOString();

      if (req.approvalType === "CREDIT_SUBJECTS") {
        subjects = subjects.filter((s) => s.creditStatus !== "PENDING_ADDITION");
        for (const sub of subjects) {
          if (sub.creditStatus === "PENDING_DELETION") sub.creditStatus = "ACTIVE";
        }
        wf.creditSubjectsSubmitted = false;
        wf.verifiedSnapshotHash = null;
        wf.finalCaSnapshotHash = null;
        wf.sgiSnapshotHash = null;
      } else if (req.approvalType === "VERIFICATION") {
        wf.verificationSubmitted = false;
        wf.verifiedSnapshotHash = null;
        wf.finalCaSnapshotHash = null;
        wf.sgiSnapshotHash = null;
      } else if (req.approvalType === "FINAL_CA_GRADES") {
        wf.finalCaSubmitted = false;
        wf.finalCaSnapshotHash = null;
        wf.sgiSnapshotHash = null;
      } else if (req.approvalType === "SGI_CALCULATION") {
        wf.sgiSubmitted = false;
        wf.sgiSnapshotHash = null;
        if (wf.approvedSgiRecord && wf.approvedSgiRecord.approvalStatus === "PENDING") {
          wf.approvedSgiRecord = {
            ...wf.approvedSgiRecord,
            approvalStatus: "REJECTED",
            isCurrent: false,
            finalSgi: 0,
            gradeLabel: "WITHDRAWN",
          };
        }
      }

      return structuredClone(req);
    },

    reopenStep(params: {
      actorId: string;
      actorRole: "mentor" | "admin" | "student";
      step: ReopenWorkflowStep;
      reason: string;
    }) {
      requireReviewerActor(params.actorId, params.actorRole);
      const reason = params.reason.trim();
      if (reason.length < 5) {
        throw new Error("Reopen reason of at least 5 characters is required.");
      }
      if (hasPendingRequest()) {
        throw new Error("Decide or withdraw pending approval requests before reopening.");
      }

      const step = params.step;
      wf.status = "ACTIVE";
      wf.reopenedCount += 1;
      if (step === "CAT1" || step === "CAT_MARKS") wf.cat1Saved = false;
      if (step === "CAT1" || step === "CAT2" || step === "CAT_MARKS") wf.cat2Saved = false;
      if (step === "CAT1" || step === "CAT2" || step === "CAT3" || step === "CAT_MARKS") {
        wf.cat3Saved = false;
      }
      if (
        step === "CAT1" ||
        step === "CAT2" ||
        step === "CAT3" ||
        step === "CAT_MARKS" ||
        step === "CREDIT_SUBJECTS"
      ) {
        wf.creditSubjectsSubmitted = false;
        wf.creditSubjectsApproved = false;
        for (const sub of subjects) {
          if (
            sub.category === "CREDIT_ADDITION" &&
            (sub.creditStatus === "ACTIVE" || sub.creditStatus === "PENDING_ADDITION")
          ) {
            sub.creditStatus = "REMOVED";
            sub.finalCaMarks = null;
            sub.grade = null;
          } else if (
            sub.category === "CORE" &&
            (sub.creditStatus === "REMOVED" || sub.creditStatus === "PENDING_DELETION")
          ) {
            sub.creditStatus = "ACTIVE";
          }
        }
      }
      for (const sub of subjects) {
        if (sub.creditStatus !== "ACTIVE") continue;
        if ((step === "CAT1" || step === "CAT_MARKS") && sub.isInternal) {
          sub.cat1State = "not_published";
          sub.cat1Marks = null;
        }
        if ((step === "CAT1" || step === "CAT2" || step === "CAT_MARKS") && sub.isInternal) {
          sub.cat2State = "not_published";
          sub.cat2Marks = null;
        }
        if ((step === "CAT1" || step === "CAT2" || step === "CAT3" || step === "CAT_MARKS") && sub.isInternal) {
          sub.cat3State = "not_published";
          sub.cat3Marks = null;
        }
        if (step !== "SGI_CALCULATION") {
          sub.finalCaMarks = null;
          sub.grade = null;
        }
      }
      if (
        step === "CAT1" ||
        step === "CAT2" ||
        step === "CAT3" ||
        step === "CAT_MARKS" ||
        step === "CREDIT_SUBJECTS" ||
        step === "VERIFICATION"
      ) {
        wf.verificationSubmitted = false;
        wf.verificationApproved = false;
        wf.verifiedSnapshotHash = null;
      }
      if (step !== "SGI_CALCULATION") {
        wf.finalCaSubmitted = false;
        wf.finalCaApproved = false;
        wf.finalCaSnapshotHash = null;
      }
      if ((step === "FINAL_CA_GRADES" || step === "SGI_CALCULATION") && wf.verificationApproved) {
        wf.verifiedSnapshotHash = buildVerificationSnapshot().snapshotHash;
      }
      if (step === "SGI_CALCULATION" && wf.finalCaApproved) {
        wf.finalCaSnapshotHash = buildFinalCaHash();
      }
      wf.sgiSubmitted = false;
      wf.sgiApproved = false;
      wf.sgiSnapshotHash = null;
      if (wf.approvedSgiRecord) {
        wf.historicalAcademics = [
          ...(wf.historicalAcademics ?? []),
          {
            archivedAt: new Date().toISOString(),
            reason,
            reopenedStep: step,
            finalSgi: wf.approvedSgiRecord.finalSgi,
            approvalStatus: wf.approvedSgiRecord.approvalStatus,
          },
        ];
        wf.approvedSgiRecord = {
          academicScore: 0,
          skillsScore: 0,
          projectsScore: 0,
          activitiesScore: 0,
          disciplineScore: 0,
          finalSgi: 0,
          gradeLabel: "INVALIDATED",
          ruleVersion: wf.rule.ruleVersion,
          approvalStatus: "REJECTED",
          isCurrent: false,
        };
      }

      auditLogs.push({
        id: nextId("AUDIT"),
        actorId: params.actorId,
        actorRole: params.actorRole === "admin" ? "admin" : "mentor",
        action: "REOPEN_SEMESTER_WORKFLOW",
        reason,
        timestamp: new Date().toISOString(),
        details: { reopenedStep: step, reopenedCount: wf.reopenedCount },
      });

      return { reopenedStep: step, reopenedCount: wf.reopenedCount };
    },
  };
}

export interface LiveWorkflowRuleConfig {
  ruleVersion: number;
  cat1Max: number;
  cat2Max: number;
  cat3Max: number;
  caMax: number;
  ruleConfig: Required<SgiRuleConfig>;
}

export type ProjectsApprovalStatus =
  | "NOT_SUBMITTED"
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "WITHDRAWN"
  | "INVALIDATED";

export interface StudentProjectsSubmissionSummary {
  miniProjects: number;
  mainProjects: number;
  otherProjects: Array<{ name: string; count: number; points: number }>;
  proposedProjectsScore: number | null;
  projectsScore: number | null;
  approvedBy: string | null;
  approvedAt: string | null;
  decisionRemarks: string | null;
}

export interface LiveSemesterWorkflowBundle {
  exists: boolean;
  semesterNo: number;
  workflowId: string | null;
  academicYearLabel: string;
  batchSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  batchAcademicYearLabel?: string | null;
  linkAttendanceWithSgi?: boolean;
  linkedAttendancePct?: number | null;
  linkedAttendanceHalfDays?: number;
  workflowStatus: "NOT_REGISTERED" | "PENDING_REGISTRATION_APPROVAL" | "ACTIVE" | "REJECTED" | "FINALIZED";
  registrationApproved: boolean;
  registrationRejectedReason: string | null;
  cat1Saved: boolean;
  cat2Saved: boolean;
  cat3Saved: boolean;
  creditSubjectsSubmitted: boolean;
  creditSubjectsApproved: boolean;
  verificationSubmitted: boolean;
  verificationApproved: boolean;
  finalCaSubmitted: boolean;
  finalCaApproved: boolean;
  sgiSubmitted: boolean;
  sgiApproved: boolean;
  reopenedCount: number;
  lastReopenedReason: string | null;
  lastReopenedAt: string | null;
  rule: LiveWorkflowRuleConfig;
  subjects: SemesterSubjectRecord[];
  creditAddedSubjectIds?: string[];
  removedSubjects?: Array<{
    id: string;
    code: string;
    name: string;
    credits: number;
    subjectType: string;
  }>;
  requests: WorkflowApprovalRequestRecord[];
  documents: StudentSemesterDocumentRecord[];
  latestRejection: { step: AcademicApprovalStepType; reason: string; reviewedAt: string | null } | null;
  academics: {
    cat1Avg: number | null;
    cat2Avg: number | null;
    cat3Avg: number | null;
    caPercent: number | null;
    prevGpa: number | null;
    gpa: number | null;
    cgpa: number | null;
    attendancePct: number | null;
    academicScore: number | null;
    skillsScore: number | null;
    projectsScore: number | null;
    activitiesScore: number | null;
    disciplineScore: number | null;
    finalSgi: number | null;
    verifiedFinalSgi: number | null;
    sgiGrade: string;
    approvalStatus: "PENDING" | "VERIFIED" | "REJECTED";
    projectsApprovalStatus: ProjectsApprovalStatus;
    submittedProjectsPayload: StudentProjectsSubmissionSummary | null;
    approvedProjectsPayload: StudentProjectsSubmissionSummary | null;
    projectsReviewedBy: string | null;
    projectsReviewedAt: string | null;
    projectsReviewRemarks: string | null;
    isCurrent: boolean;
    isInvalidated: boolean;
    invalidatedAt: string | null;
    finalizedAt: string | null;
    historicalSnapshots: HistoricalAcademicArchiveItem[];
  } | null;
}

export interface LiveApprovalQueueItem {
  id: string;
  workflowId: string;
  studentId: string;
  studentName: string;
  rollNo: string;
  department: string;
  batchNo: string;
  semesterNo: number;
  batchSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  approvalType: AcademicApprovalStepType;
  typeLabel: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  submittedAt: string;
  reviewedAt: string | null;
  studentRemarks: string | null;
  reviewerRemarks: string | null;
  reviewerRole: string | null;
  payload: Record<string, unknown>;
}

const APPROVAL_TYPE_LABELS: Record<AcademicApprovalStepType, string> = {
  SEMESTER_REGISTRATION: "Semester Registration",
  CREDIT_SUBJECTS: "Credit Subjects",
  VERIFICATION: "Verification",
  FINAL_CA_GRADES: "Final CA Marks",
  SGI_CALCULATION: "SGI Calculation",
};

function toMarkCell(
  state: string | null | undefined,
  marks: number | string | null | undefined,
  maxScore: number
): SemesterSubjectRecord["cat1"] {
  if (state === "published") {
    const score = typeof marks === "number" ? marks : Number.parseFloat(String(marks ?? "0"));
    return { state: "published", score: Number.isFinite(score) ? score : 0, maxScore };
  }
  if (state === "absent") return { state: "absent" };
  if (state === "nil") return { state: "nil" };
  return { state: "not_published" };
}

function mapSubjectCategory(
  category: unknown,
  subjectType: unknown
): SemesterSubjectRecord["category"] {
  if (category === "CREDIT_ADDITION") return "Open Elective";
  if (subjectType === "Lab") return "Lab / Practical";
  if (subjectType === "Elective") return "Professional Elective";
  return "Core Theory";
}

function mapSubjectResultStatus(
  creditStatus: unknown,
  grade: unknown
): SemesterSubjectRecord["resultStatus"] {
  if (creditStatus === "PENDING_ADDITION" || creditStatus === "PENDING_DELETION") {
    return "Pending Approval";
  }
  if (grade) return "Approved";
  return "Not Published";
}

export function mapLiveStudentWorkflowBundle(params: {
  semesterNo: number;
  wfRow: Record<string, any> | null;
  subjectRows: Array<Record<string, any>>;
  requestRows: Array<Record<string, any>>;
  documentRows?: Array<Record<string, any>>;
  ruleRow: Record<string, any> | null;
  academicRow: Record<string, any> | null;
}): LiveSemesterWorkflowBundle {
  const wf = params.wfRow;
  const r = params.ruleRow;
  const cat1Max = Number(wf?.cat1_max_marks ?? r?.cat1_max_marks ?? 100) || 100;
  const cat2Max = Number(wf?.cat2_max_marks ?? r?.cat2_max_marks ?? 100) || 100;
  const cat3Max = Number(wf?.cat3_max_marks ?? r?.cat3_max_marks ?? 100) || 100;
  const caMax = Number(wf?.ca_max_marks ?? r?.ca_max_marks ?? 100) || 100;

  const rule: LiveWorkflowRuleConfig = {
    ruleVersion: Number(wf?.rule_version ?? r?.version_number ?? 1) || 1,
    cat1Max,
    cat2Max,
    cat3Max,
    caMax,
    ruleConfig: {
      academicWeightPct: 40,
      skillsWeightPct: 20,
      projectsWeightPct: 10,
      activitiesWeightPct: 20,
      disciplineWeightPct: 10,
      projectsEnabled: true,
    },
  };

  if (!wf) {
    return {
      exists: false,
      semesterNo: params.semesterNo,
      workflowId: null,
      academicYearLabel: "2026–2027",
      workflowStatus: "NOT_REGISTERED",
      registrationApproved: false,
      registrationRejectedReason: null,
      cat1Saved: false,
      cat2Saved: false,
      cat3Saved: false,
      creditSubjectsSubmitted: false,
      creditSubjectsApproved: false,
      verificationSubmitted: false,
      verificationApproved: false,
      finalCaSubmitted: false,
      finalCaApproved: false,
      sgiSubmitted: false,
      sgiApproved: false,
      reopenedCount: 0,
      lastReopenedReason: null,
      lastReopenedAt: null,
      rule,
      subjects: [],
      creditAddedSubjectIds: [],
      removedSubjects: [],
      requests: [],
      documents: [],
      latestRejection: null,
      academics: null,
    };
  }

  const creditAddedSubjectIds = params.subjectRows
    .filter((s) => s.credit_status !== "REMOVED" && s.category === "CREDIT_ADDITION")
    .map((s) => String(s.id));

  const removedSubjects = params.subjectRows
    .filter((s) => s.credit_status === "REMOVED")
    .map((s) => ({
      id: String(s.id),
      code: String(s.code),
      name: String(s.full_name),
      credits: Number(s.credits ?? 0),
      subjectType: String(s.subject_type ?? "Theory"),
    }));

  const subjects: SemesterSubjectRecord[] = sortSubjectsDefaultOrder(
    params.subjectRows
      .filter((s) => s.credit_status !== "REMOVED")
      .map((s) => {
        const caVal =
          s.final_ca_marks !== null && s.final_ca_marks !== undefined
            ? Number.parseFloat(String(s.final_ca_marks))
            : null;
        const caMaxRaw =
          s.final_ca_max_marks !== null && s.final_ca_max_marks !== undefined
            ? Number.parseFloat(String(s.final_ca_max_marks))
            : null;
        const subCaMax =
          caMaxRaw !== null && Number.isFinite(caMaxRaw) && caMaxRaw > 0 ? caMaxRaw : caMax;
        return {
          id: String(s.id),
          semesterNumber: Number(s.semester_no ?? params.semesterNo),
          code: String(s.code),
          name: String(s.full_name),
          category: mapSubjectCategory(s.category, s.subject_type),
          credits: Number(s.credits ?? 0),
          isInternal: Boolean(s.is_internal),
          facultyName:
            s.credit_status === "PENDING_ADDITION"
              ? "Pending Addition Approval"
              : s.credit_status === "PENDING_DELETION"
                ? "Pending Removal Approval"
                : "Faculty Assigned",
          cat1: s.is_internal ? toMarkCell(s.cat1_state, s.cat1_marks, cat1Max) : { state: "not_applicable" },
          cat2: s.is_internal ? toMarkCell(s.cat2_state, s.cat2_marks, cat2Max) : { state: "not_applicable" },
          cat3: s.is_internal ? toMarkCell(s.cat3_state, s.cat3_marks, cat3Max) : { state: "not_applicable" },
          assignmentOrPractical: { state: "not_published" },
          finalCa:
            caVal !== null && Number.isFinite(caVal)
              ? { state: "published", score: caVal, maxScore: subCaMax }
              : { state: "not_published" },
          endSemExam: { state: "not_published" },
          grade: s.grade ? String(s.grade) : null,
          resultStatus: mapSubjectResultStatus(s.credit_status, s.grade),
        };
      })
  );

  const requests: WorkflowApprovalRequestRecord[] = params.requestRows.map((row) => ({
    id: String(row.id),
    workflowId: String(row.workflow_id),
    studentId: String(row.student_id),
    semesterNo: Number(row.semester_no),
    approvalType: row.approval_type as AcademicApprovalStepType,
    status: row.status as WorkflowApprovalRequestRecord["status"],
    submissionVersion: Number(row.payload?.submission_version ?? 0),
    studentRemarks: row.student_remarks ? String(row.student_remarks) : undefined,
    reviewerId: row.reviewed_by_id ? String(row.reviewed_by_id) : undefined,
    reviewerRole: row.reviewer_role === "admin" ? "admin" : row.reviewer_role === "mentor" ? "mentor" : undefined,
    reviewerRemarks: row.reviewer_remarks ? String(row.reviewer_remarks) : undefined,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : undefined,
    payload: (row.payload ?? {}) as Record<string, unknown>,
  }));

  const rejectedReq = requests.find((rItem) => rItem.status === "REJECTED");
  const latestRejection =
    rejectedReq && rejectedReq.reviewerRemarks
      ? {
          step: rejectedReq.approvalType,
          reason: rejectedReq.reviewerRemarks,
          reviewedAt: rejectedReq.reviewedAt ?? null,
        }
      : null;

  const ac = params.academicRow;
  const academics = ac
    ? (() => {
        const resolved = resolveAcademicResultState({
          final_sgi: ac.final_sgi,
          sgi_grade: ac.sgi_grade,
          approval_status: ac.approval_status,
          is_current: ac.is_current,
          invalidated_at: ac.invalidated_at,
        });
        const rawProjStatus = String(ac.projects_approval_status ?? "").toUpperCase();
        const projectsApprovalStatus: ProjectsApprovalStatus =
          rawProjStatus === "PENDING" ||
          rawProjStatus === "APPROVED" ||
          rawProjStatus === "REJECTED" ||
          rawProjStatus === "WITHDRAWN" ||
          rawProjStatus === "INVALIDATED"
            ? (rawProjStatus as ProjectsApprovalStatus)
            : resolved.isCurrentVerified
              ? "APPROVED"
              : resolved.kind === "PENDING"
                ? "PENDING"
                : resolved.kind === "INVALIDATED"
                  ? "INVALIDATED"
                  : resolved.kind === "RETURNED"
                    ? "REJECTED"
                    : "NOT_SUBMITTED";
        const isFinalizedAndApproved = resolved.isCurrentVerified && projectsApprovalStatus === "APPROVED";
        return {
          cat1Avg: toFiniteNullable(ac.cat1_avg),
          cat2Avg: toFiniteNullable(ac.cat2_avg),
          cat3Avg: toFiniteNullable(ac.cat3_avg),
          caPercent: toFiniteNullable(ac.ca_percent),
          prevGpa: toFiniteNullable(ac.prev_gpa),
          gpa: toFiniteNullable(ac.gpa),
          cgpa: toFiniteNullable(ac.cgpa),
          attendancePct: toFiniteNullable(ac.attendance_pct),
          academicScore: isFinalizedAndApproved ? toFiniteNullable(ac.academic_score) : null,
          skillsScore: isFinalizedAndApproved ? toFiniteNullable(ac.skills_score) : null,
          projectsScore: isFinalizedAndApproved ? toFiniteNullable(ac.projects_score) : null,
          activitiesScore: isFinalizedAndApproved ? toFiniteNullable(ac.activities_score) : null,
          disciplineScore: isFinalizedAndApproved ? toFiniteNullable(ac.discipline_score) : null,
          finalSgi: isFinalizedAndApproved ? resolved.verifiedSgi : null,
          verifiedFinalSgi: isFinalizedAndApproved ? resolved.verifiedSgi : null,
          sgiGrade: String(ac.sgi_grade ?? ""),
          approvalStatus: ac.approval_status as "PENDING" | "VERIFIED" | "REJECTED",
          projectsApprovalStatus,
          submittedProjectsPayload: parseProjectsSummary(ac.submitted_projects_payload),
          approvedProjectsPayload: parseProjectsSummary(ac.approved_projects_payload),
          projectsReviewedBy: ac.projects_reviewed_by ? String(ac.projects_reviewed_by) : null,
          projectsReviewedAt: ac.projects_reviewed_at ? String(ac.projects_reviewed_at) : null,
          projectsReviewRemarks: ac.projects_review_remarks ? String(ac.projects_review_remarks) : null,
          isCurrent: ac.is_current !== false,
          isInvalidated: resolved.kind === "INVALIDATED",
          invalidatedAt: ac.invalidated_at ? String(ac.invalidated_at) : null,
          finalizedAt: ac.finalized_at ? String(ac.finalized_at) : null,
          historicalSnapshots: mapHistoricalAcademicSnapshots(ac.historical_snapshots),
        };
      })()
    : null;

  return {
    exists: true,
    semesterNo: Number(wf.semester_no ?? params.semesterNo),
    workflowId: String(wf.id),
    academicYearLabel: String(wf.academic_year_label ?? "2026–2027"),
    workflowStatus: wf.workflow_status as LiveSemesterWorkflowBundle["workflowStatus"],
    registrationApproved: Boolean(wf.registration_approved),
    registrationRejectedReason: wf.registration_rejected_reason ? String(wf.registration_rejected_reason) : null,
    cat1Saved: Boolean(wf.cat1_saved),
    cat2Saved: Boolean(wf.cat2_saved),
    cat3Saved: Boolean(wf.cat3_saved),
    creditSubjectsSubmitted: Boolean(wf.credit_subjects_submitted),
    creditSubjectsApproved: Boolean(wf.credit_subjects_approved),
    verificationSubmitted: Boolean(wf.verification_submitted),
    verificationApproved: Boolean(wf.verification_approved),
    finalCaSubmitted: Boolean(wf.final_ca_submitted),
    finalCaApproved: Boolean(wf.final_ca_approved),
    sgiSubmitted: Boolean(wf.sgi_submitted),
    sgiApproved: Boolean(wf.sgi_approved),
    reopenedCount: Number(wf.reopened_count ?? 0),
    lastReopenedReason: wf.last_reopened_reason ? String(wf.last_reopened_reason) : null,
    lastReopenedAt: wf.last_reopened_at ? String(wf.last_reopened_at) : null,
    rule,
    subjects,
    creditAddedSubjectIds,
    removedSubjects,
    requests,
    documents: (params.documentRows ?? []).map((row) => mapStudentSemesterDocumentRow(row)),
    latestRejection,
    academics,
  };
}

export function mapLiveApprovalQueueRow(
  row: Record<string, any>,
  profileMap: Map<string, Record<string, any>>
): LiveApprovalQueueItem {
  const approvalType = String(row.approval_type) as AcademicApprovalStepType;
  const prof = profileMap.get(String(row.student_id));
  const rawStatus = String(row.status ?? "PENDING").toUpperCase();
  const status: LiveApprovalQueueItem["status"] =
    rawStatus === "APPROVED"
      ? "approved"
      : rawStatus === "REJECTED"
        ? "rejected"
        : rawStatus === "WITHDRAWN"
          ? "withdrawn"
          : "pending";
  return {
    id: String(row.id),
    workflowId: String(row.workflow_id),
    studentId: String(row.student_id),
    studentName: String(prof?.name ?? "Student"),
    rollNo: String(prof?.identifier ?? "—"),
    department: String(prof?.department ?? "—"),
    batchNo: String(prof?.batch_no ?? "—"),
    semesterNo: Number(row.semester_no),
    approvalType,
    typeLabel: APPROVAL_TYPE_LABELS[approvalType] ?? approvalType,
    status,
    submittedAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    studentRemarks: row.student_remarks ? String(row.student_remarks) : null,
    reviewerRemarks: row.reviewer_remarks ? String(row.reviewer_remarks) : null,
    reviewerRole: row.reviewer_role ? String(row.reviewer_role) : null,
    payload: (row.payload ?? {}) as Record<string, unknown>,
  };
}

function toFiniteNullable(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseProjectsSummary(raw: unknown): StudentProjectsSubmissionSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const mini = Number(p.mini_projects ?? p.miniProjects);
  const main = Number(p.main_projects ?? p.mainProjects);
  if (!Number.isFinite(mini) || !Number.isFinite(main)) return null;
  const otherRaw = Array.isArray(p.other_projects)
    ? p.other_projects
    : Array.isArray(p.otherProjects)
      ? p.otherProjects
      : [];
  const otherProjects = otherRaw
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const o = item as Record<string, unknown>;
      return {
        name: String(o.name ?? ""),
        count: Number(o.count ?? 0) || 0,
        points: Number(o.points ?? 0) || 0,
      };
    });
  return {
    miniProjects: mini,
    mainProjects: main,
    otherProjects,
    proposedProjectsScore: toFiniteNullable(p.proposed_projects_score ?? p.proposedProjectsScore),
    projectsScore: toFiniteNullable(p.projects_score ?? p.projectsScore),
    approvedBy: p.approved_by ? String(p.approved_by) : null,
    approvedAt: p.approved_at ? String(p.approved_at) : null,
    decisionRemarks: p.decision_remarks ? String(p.decision_remarks) : null,
  };
}

export function mapHistoricalAcademicSnapshots(raw: unknown): HistoricalAcademicArchiveItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map((entry) => {
      const e = entry as Record<string, unknown>;
      const finalSgi = toFiniteNullable(e.final_sgi);
      const reopenedCountRaw = Number(e.reopened_count ?? 0);
      const approvalStatus = String(e.approval_status ?? "VERIFIED");
      const sgiGrade = String(e.sgi_grade ?? "—");
      return {
        archivedAt: String(e.archived_at ?? ""),
        reopenedStep: String(e.reopened_step ?? ""),
        reopenedCount: Number.isFinite(reopenedCountRaw) ? reopenedCountRaw : 0,
        reason: String(e.reason ?? ""),
        approvalStatus,
        finalizedAt: e.finalized_at ? String(e.finalized_at) : null,
        ruleVersion: toFiniteNullable(e.rule_version),
        cat1Avg: toFiniteNullable(e.cat1_avg),
        cat2Avg: toFiniteNullable(e.cat2_avg),
        cat3Avg: toFiniteNullable(e.cat3_avg),
        caPercent: toFiniteNullable(e.ca_percent),
        prevGpa: toFiniteNullable(e.prev_gpa),
        gpa: toFiniteNullable(e.gpa),
        cgpa: toFiniteNullable(e.cgpa),
        attendancePct: toFiniteNullable(e.attendance_pct),
        academicScore: toFiniteNullable(e.academic_score),
        skillsScore: toFiniteNullable(e.skills_score),
        projectsScore: toFiniteNullable(e.projects_score),
        activitiesScore: toFiniteNullable(e.activities_score),
        disciplineScore: toFiniteNullable(e.discipline_score),
        finalSgi,
        sgiGrade,
        wasVerifiedAtArchive:
          approvalStatus.toUpperCase() === "VERIFIED" && sgiGrade !== "INVALIDATED",
        projectsApprovalStatus: e.projects_approval_status
          ? String(e.projects_approval_status)
          : undefined,
        projectsReviewedAt: e.projects_reviewed_at ? String(e.projects_reviewed_at) : null,
        projectsReviewedBy: e.projects_reviewed_by ? String(e.projects_reviewed_by) : null,
        projectsReviewRemarks: e.projects_review_remarks
          ? String(e.projects_review_remarks)
          : null,
        approvedProjectsPayload: parseProjectsSummary(
          e.approved_projects_payload ?? e.submitted_projects_payload
        ),
      };
    });
}

export function mapManageableWorkflowRow(params: {
  wfRow: Record<string, any>;
  profile: Record<string, any> | undefined;
  requestRows: Array<Record<string, any>>;
  academicRow: Record<string, any> | null;
  documentRows?: Array<Record<string, any>>;
}): LiveManageableWorkflowItem {
  const { wfRow, profile, requestRows, academicRow, documentRows } = params;
  const approvalHistory: WorkflowApprovalRequestRecord[] = requestRows.map((row) => ({
    id: String(row.id),
    workflowId: String(row.workflow_id),
    studentId: String(row.student_id),
    semesterNo: Number(row.semester_no),
    approvalType: row.approval_type as AcademicApprovalStepType,
    status: row.status as WorkflowApprovalRequestRecord["status"],
    submissionVersion: Number(row.payload?.submission_version ?? 0),
    studentRemarks: row.student_remarks ? String(row.student_remarks) : undefined,
    reviewerId: row.reviewed_by_id ? String(row.reviewed_by_id) : undefined,
    reviewerRole:
      row.reviewer_role === "admin"
        ? "admin"
        : row.reviewer_role === "mentor"
          ? "mentor"
          : undefined,
    reviewerRemarks: row.reviewer_remarks ? String(row.reviewer_remarks) : undefined,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : undefined,
    payload: (row.payload ?? {}) as Record<string, unknown>,
  }));

  const pendingReq = approvalHistory.find((r) => r.status === "PENDING") ?? null;
  const academics = academicRow
    ? (() => {
        const approvalStatus = String(academicRow.approval_status ?? "PENDING") as
          | "PENDING"
          | "VERIFIED"
          | "REJECTED";
        const isCurrent = academicRow.is_current !== false;
        const invalidatedAt = academicRow.invalidated_at ? String(academicRow.invalidated_at) : null;
        const rawFinalSgiNum = toFiniteNullable(academicRow.final_sgi);
        const sgiGrade = String(academicRow.sgi_grade ?? "");
        const verifiedCurrent =
          approvalStatus === "VERIFIED" &&
          isCurrent &&
          !invalidatedAt &&
          sgiGrade !== "INVALIDATED";
        return {
          verifiedFinalSgi: verifiedCurrent ? rawFinalSgiNum : null,
          rawFinalSgi: rawFinalSgiNum,
          sgiGrade,
          approvalStatus,
          isCurrent,
          invalidatedAt,
          historicalSnapshots: mapHistoricalAcademicSnapshots(academicRow.historical_snapshots),
        };
      })()
    : null;

  return {
    workflowId: String(wfRow.id),
    studentId: String(wfRow.student_id),
    studentName: String(profile?.name ?? "Student"),
    rollNo: String(profile?.identifier ?? wfRow.roll_no ?? "—"),
    regNo: profile?.reg_no ? String(profile.reg_no) : null,
    department: String(profile?.department ?? wfRow.department ?? "—"),
    batchNo: String(profile?.batch_no ?? wfRow.batch_no ?? "—"),
    yearLabel: String(wfRow.year_label ?? ""),
    section: String(wfRow.section ?? "A"),
    semesterNo: Number(wfRow.semester_no ?? 0),
    academicYearLabel: String(wfRow.academic_year_label ?? "2026–2027"),
    assignedMentorId: String(wfRow.assigned_mentor_id ?? ""),
    assignedMentorCode: String(profile?.assigned_mentor_code ?? wfRow.assigned_mentor_code ?? "—"),
    workflowStatus: wfRow.workflow_status as LiveManageableWorkflowItem["workflowStatus"],
    registrationApproved: Boolean(wfRow.registration_approved),
    cat1Saved: Boolean(wfRow.cat1_saved),
    cat2Saved: Boolean(wfRow.cat2_saved),
    cat3Saved: Boolean(wfRow.cat3_saved),
    creditSubjectsSubmitted: Boolean(wfRow.credit_subjects_submitted),
    creditSubjectsApproved: Boolean(wfRow.credit_subjects_approved),
    verificationSubmitted: Boolean(wfRow.verification_submitted),
    verificationApproved: Boolean(wfRow.verification_approved),
    finalCaSubmitted: Boolean(wfRow.final_ca_submitted),
    finalCaApproved: Boolean(wfRow.final_ca_approved),
    sgiSubmitted: Boolean(wfRow.sgi_submitted),
    sgiApproved: Boolean(wfRow.sgi_approved),
    reopenedCount: Number(wfRow.reopened_count ?? 0),
    lastReopenedReason: wfRow.last_reopened_reason ? String(wfRow.last_reopened_reason) : null,
    lastReopenedAt: wfRow.last_reopened_at ? String(wfRow.last_reopened_at) : null,
    hasPendingRequest: Boolean(pendingReq),
    pendingRequestType: pendingReq?.approvalType ?? null,
    updatedAt: String(wfRow.updated_at ?? ""),
    academics,
    approvalHistory,
    documents: (documentRows ?? []).map((row) => mapStudentSemesterDocumentRow(row)),
  };
}

export function getWorkflowDisplayState(item: Pick<
  LiveManageableWorkflowItem,
  | "workflowStatus"
  | "registrationApproved"
  | "reopenedCount"
  | "hasPendingRequest"
  | "pendingRequestType"
  | "sgiApproved"
>): {
  key: "finalized" | "pending" | "reopened" | "active" | "unregistered";
  label: string;
  variant: "success" | "warning" | "destructive" | "default" | "outline";
} {
  if (item.workflowStatus === "FINALIZED" || item.sgiApproved) {
    return { key: "finalized", label: "Finalized", variant: "success" };
  }
  if (!item.registrationApproved || item.workflowStatus === "PENDING_REGISTRATION_APPROVAL") {
    return { key: "pending", label: "Pending Registration", variant: "warning" };
  }
  if (item.workflowStatus === "REJECTED") {
    return { key: "unregistered", label: "Registration Rejected", variant: "destructive" };
  }
  if (item.hasPendingRequest) {
    const typeLabel = item.pendingRequestType
      ? APPROVAL_TYPE_LABELS[item.pendingRequestType] ?? item.pendingRequestType
      : "Approval";
    return { key: "pending", label: `Pending · ${typeLabel}`, variant: "warning" };
  }
  if (item.reopenedCount > 0) {
    return { key: "reopened", label: `Reopened (${item.reopenedCount})`, variant: "destructive" };
  }
  return { key: "active", label: "Active · In Progress", variant: "default" };
}

export function isReopenStepCompletedOnWorkflow(
  item: Pick<
    LiveManageableWorkflowItem,
    | "cat1Saved"
    | "cat2Saved"
    | "cat3Saved"
    | "creditSubjectsApproved"
    | "verificationApproved"
    | "finalCaApproved"
    | "sgiApproved"
  >,
  step: SelectableReopenWorkflowStep
): boolean {
  switch (step) {
    case "CAT1":
      return item.cat1Saved;
    case "CAT2":
      return item.cat2Saved;
    case "CAT3":
      return item.cat3Saved;
    case "CREDIT_SUBJECTS":
      return item.creditSubjectsApproved;
    case "VERIFICATION":
      return item.verificationApproved;
    case "FINAL_CA_GRADES":
      return item.finalCaApproved;
    case "SGI_CALCULATION":
      return item.sgiApproved;
  }
}

export function validateReopenWorkflowInput(params: {
  actorRole: "mentor" | "admin" | "student" | undefined;
  registrationApproved: boolean;
  hasPendingRequest: boolean;
  step: string;
  reason: string;
}): { ok: true; step: SelectableReopenWorkflowStep; reason: string } | { ok: false; error: string } {
  if (params.actorRole !== "mentor" && params.actorRole !== "admin") {
    return {
      ok: false,
      error: "Forbidden: Only an active assigned Mentor or Admin may reopen workflow steps.",
    };
  }
  if (!params.registrationApproved) {
    return {
      ok: false,
      error: "Semester registration must be approved before reopening workflow steps.",
    };
  }
  if (params.hasPendingRequest) {
    return {
      ok: false,
      error: "Decide or withdraw pending approval requests before reopening workflow steps.",
    };
  }
  const normalizedStep = params.step.trim().toUpperCase() as SelectableReopenWorkflowStep;
  if (!REOPEN_WORKFLOW_STEPS.some((s) => s.step === normalizedStep)) {
    return {
      ok: false,
      error: "Select a valid academic workflow step to reopen.",
    };
  }
  const reason = params.reason.trim();
  if (reason.length < 5) {
    return {
      ok: false,
      error: "Reopen reason must be at least 5 characters.",
    };
  }
  return { ok: true, step: normalizedStep, reason };
}

/**
 * Direct Supabase RPC workflow client when backend authentication is active.
 */
function resolveMatchedSemesterRow(
  semRows: Array<Record<string, any>>,
  batchNo: string,
  department: string,
  semesterNo: number
): Record<string, any> | null {
  const normBatch = batchNo.trim().toUpperCase();
  const normDept = department.trim().toUpperCase();
  if (!normBatch || normBatch === "ALL") return null;
  const matching = semRows
    .filter(
      (s) =>
        Number(s.semester_no ?? 0) === semesterNo &&
        String(s.batch_no ?? "").trim().toUpperCase() === normBatch &&
        (!normDept || ["ALL", normDept].includes(String(s.department ?? "").trim().toUpperCase()))
    )
    .sort((a, b) => {
      const aExact = String(a.department ?? "").trim().toUpperCase() === normDept ? 1 : 0;
      const bExact = String(b.department ?? "").trim().toUpperCase() === normDept ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""));
    });
  return matching[0] ?? null;
}

function normalizeSemesterStatusValue(raw: unknown): "OPEN" | "CLOSED" | "LOCKED" | null {
  const up = String(raw ?? "").trim().toUpperCase();
  return up === "OPEN" || up === "CLOSED" || up === "LOCKED" ? up : null;
}

export const supabaseSemesterWorkflowApi = {
  async fetchStudentSemesterState(
    studentId: string,
    semesterNo: number
  ): Promise<LiveSemesterWorkflowBundle> {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");

    const { data: wfRow, error: wfErr } = await client
      .from("student_semester_workflows")
      .select(
        "id, student_id, roll_no, academic_year_label, semester_no, workflow_status, registration_approved, registration_rejected_reason, credit_subjects_submitted, credit_subjects_approved, cat1_saved, cat2_saved, cat3_saved, verification_submitted, verification_approved, final_ca_submitted, final_ca_approved, sgi_submitted, sgi_approved, reopened_count, last_reopened_reason, last_reopened_at, rule_version, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks"
      )
      .eq("student_id", studentId)
      .eq("semester_no", semesterNo)
      .maybeSingle();

    if (wfErr) throw new Error(wfErr.message);

    let batchSemesterStatus: "OPEN" | "CLOSED" | "LOCKED" | null | undefined = undefined;
    let batchAcademicYearLabel: string | null = null;
    let linkAttendanceWithSgi = false;
    let linkedAttendancePct: number | null = null;
    let linkedAttendanceHalfDays = 0;
    try {
      const { data: profRow } = await client
        .from("profiles")
        .select("batch_no, department")
        .eq("id", studentId)
        .maybeSingle();
      const batchNo = String(profRow?.batch_no ?? "").trim();
      const dept = String(profRow?.department ?? "").trim();
      if (batchNo && batchNo.toUpperCase() !== "ALL") {
        const { data: semRows, error: semErr } = await client
          .from("semesters")
          .select("semester_no, academic_year_label, batch_no, department, status, link_attendance_with_sgi, updated_at")
          .eq("semester_no", semesterNo)
          .order("updated_at", { ascending: false });
        if (!semErr && Array.isArray(semRows)) {
          const picked = resolveMatchedSemesterRow(
            semRows as Array<Record<string, any>>,
            batchNo,
            dept,
            semesterNo
          );
          if (picked) {
            batchSemesterStatus = normalizeSemesterStatusValue(picked.status);
            batchAcademicYearLabel = picked.academic_year_label
              ? String(picked.academic_year_label)
              : null;
            linkAttendanceWithSgi = Boolean(picked.link_attendance_with_sgi);
          } else {
            batchSemesterStatus = null;
          }
        }
        try {
          const [attSessRes, attRecRes] = await Promise.all([
            client
              .from("attendance_sessions")
              .select("id, session_date, period_no, half_day_slot, subject_code, status")
              .eq("batch_no", batchNo)
              .eq("semester_no", semesterNo),
            client
              .from("attendance_records")
              .select("id, session_id, mark_status")
              .eq("student_id", studentId),
          ]);
          if (
            !attSessRes?.error &&
            !attRecRes?.error &&
            Array.isArray(attSessRes?.data) &&
            Array.isArray(attRecRes?.data)
          ) {
            const halfDay = computeLiveHalfDayStudentAttendance({
              sessions: (attSessRes.data as Array<Record<string, any>>).map((s) => ({
                id: String(s.id ?? ""),
                session_date: String(s.session_date ?? ""),
                period_no: s.period_no != null ? Number(s.period_no) : null,
                half_day_slot: s.half_day_slot ? String(s.half_day_slot) : null,
                subject_code: s.subject_code ? String(s.subject_code) : null,
                status: s.status ? String(s.status) : null,
              })),
              records: (attRecRes.data as Array<Record<string, any>>).map((r) => ({
                session_id: String(r.session_id ?? ""),
                mark_status: r.mark_status ? String(r.mark_status) : null,
              })),
            });
            if (halfDay.halfDayConducted > 0) {
              linkedAttendanceHalfDays = halfDay.halfDayConducted;
              linkedAttendancePct = halfDay.overallHalfDayPct;
            }
          }
        } catch {
          // Graceful fallback if attendance tables are unavailable in minimal test mocks
        }
      }
    } catch {
      // Non-fatal in minimal mocked test clients
    }

    let ruleRow: Record<string, any> | null = null;
    if (wfRow?.rule_version) {
      const { data: rr } = await client
        .from("sgi_rule_versions")
        .select(
          "version_number, academic_weight, skills_weight, projects_weight, activities_weight, discipline_weight, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks, projects_enabled"
        )
        .eq("version_number", wfRow.rule_version)
        .maybeSingle();
      ruleRow = (rr as Record<string, any> | null) ?? null;
    } else {
      const { data: rr } = await client
        .from("sgi_rule_versions")
        .select(
          "version_number, academic_weight, skills_weight, projects_weight, activities_weight, discipline_weight, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks, projects_enabled"
        )
        .eq("is_active", true)
        .order("version_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      ruleRow = (rr as Record<string, any> | null) ?? null;
    }

    if (!wfRow) {
      const base = mapLiveStudentWorkflowBundle({
        semesterNo,
        wfRow: null,
        subjectRows: [],
        requestRows: [],
        ruleRow,
        academicRow: null,
      });
      return {
        ...base,
        academicYearLabel: batchAcademicYearLabel || base.academicYearLabel,
        batchSemesterStatus,
        batchAcademicYearLabel,
        linkAttendanceWithSgi,
        linkedAttendancePct,
        linkedAttendanceHalfDays,
      };
    }

    const [subjRes, reqRes, acadRes, docRes] = await Promise.all([
      client
        .from("student_subject_records")
        .select(
          "id, semester_no, code, full_name, short_name, subject_type, credits, category, is_internal, credit_status, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks, grade"
        )
        .eq("workflow_id", wfRow.id)
        .order("code", { ascending: true }),
      client
        .from("academic_approval_requests")
        .select(
          "id, workflow_id, student_id, semester_no, approval_type, payload, status, student_remarks, reviewed_by_id, reviewer_role, reviewer_remarks, created_at, reviewed_at"
        )
        .eq("workflow_id", wfRow.id)
        .order("created_at", { ascending: false }),
      client
        .from("student_academics")
        .select(
          "cat1_avg, cat2_avg, cat3_avg, ca_percent, prev_gpa, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, sgi_grade, approval_status, projects_approval_status, submitted_projects_payload, approved_projects_payload, projects_reviewed_by, projects_reviewed_at, projects_review_remarks, is_current, invalidated_at, finalized_at, historical_snapshots"
        )
        .eq("student_id", studentId)
        .eq("semester_no", semesterNo)
        .maybeSingle(),
      client
        .from("student_semester_documents")
        .select(
          "id, workflow_id, student_id, semester_no, academic_year_label, document_type, storage_bucket, storage_path, file_name, mime_type, file_size_bytes, sha256_digest, reopen_cycle, submission_version, approval_request_id, status, is_current, archived_at, created_at"
        )
        .eq("workflow_id", wfRow.id)
        .order("created_at", { ascending: false }),
    ]);

    if (subjRes.error) throw new Error(subjRes.error.message);
    if (reqRes.error) throw new Error(reqRes.error.message);
    if (acadRes.error) throw new Error(acadRes.error.message);
    if (docRes.error) throw new Error(docRes.error.message);

    const mapped = mapLiveStudentWorkflowBundle({
      semesterNo,
      wfRow: wfRow as Record<string, any>,
      subjectRows: (subjRes.data ?? []) as Array<Record<string, any>>,
      requestRows: (reqRes.data ?? []) as Array<Record<string, any>>,
      documentRows: (docRes.data ?? []) as Array<Record<string, any>>,
      ruleRow,
      academicRow: (acadRes.data as Record<string, any> | null) ?? null,
    });
    return {
      ...mapped,
      batchSemesterStatus,
      batchAcademicYearLabel,
      linkAttendanceWithSgi,
      linkedAttendancePct,
      linkedAttendanceHalfDays,
    };
  },

  async fetchCatalogSubjectsForStudent(params: {
    department?: string;
    batchNo?: string;
    semesterNo: number;
  }): Promise<
    Array<{
      code: string;
      fullName: string;
      shortName: string;
      subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
      credits: number;
      isInternal: boolean;
    }>
  > {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");

    const { data, error } = await client
      .from("subjects")
      .select("code, full_name, short_name, subject_type, credits, is_internal, department, batch_no, attendance_only")
      .eq("is_active", true)
      .eq("semester_no", params.semesterNo)
      .order("code", { ascending: true });

    if (error) throw new Error(error.message);

    const targetDept = (params.department ?? "").trim().toUpperCase();
    const targetBatch = (params.batchNo ?? "").trim().toUpperCase();
    const byCode = new Map<
      string,
      {
        priority: number;
        code: string;
        fullName: string;
        shortName: string;
        subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
        credits: number;
        isInternal: boolean;
      }
    >();

    for (const row of (data ?? []) as Array<Record<string, any>>) {
      if (row.attendance_only === true) continue;
      const rowDept = String(row.department ?? "").trim().toUpperCase();
      if (targetDept && rowDept !== targetDept && rowDept !== "ALL") continue;
      const rowBatch = String(row.batch_no ?? "").trim().toUpperCase();
      if (targetBatch && rowBatch !== targetBatch && rowBatch !== "ALL") continue;

      const code = String(row.code ?? "").trim().toUpperCase();
      if (!code) continue;
      const priority = targetBatch && rowBatch === targetBatch ? 0 : 1;
      const existing = byCode.get(code);
      if (existing && existing.priority <= priority) continue;

      const rawType = String(row.subject_type ?? "Theory");
      const subjectType: "Theory" | "Lab" | "Integrated" | "Elective" =
        rawType === "Lab" || rawType === "Integrated" || rawType === "Elective"
          ? rawType
          : "Theory";

      byCode.set(code, {
        priority,
        code,
        fullName: String(row.full_name ?? code),
        shortName: String(row.short_name ?? row.full_name ?? code).slice(0, 16),
        subjectType,
        credits: Number(row.credits ?? 0),
        isInternal:
          typeof row.is_internal === "boolean"
            ? row.is_internal
            : subjectType !== "Lab",
      });
    }

    return sortSubjectsDefaultOrder(
      Array.from(byCode.values()).map(({ priority: _p, ...item }) => item)
    );
  },

  async registerSemester(
    semesterNo: number,
    academicYearLabel?: string,
    remarks?: string,
    subjects?: Array<{
      code: string;
      fullName: string;
      shortName?: string;
      subjectType?: "Theory" | "Lab" | "Integrated" | "Elective";
      credits: number;
      isInternal: boolean;
    }>
  ) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const formattedSubjects =
      subjects && subjects.length > 0
        ? subjects.map((s) => ({
            code: s.code.trim().toUpperCase(),
            full_name: s.fullName.trim(),
            short_name: (s.shortName || s.fullName).trim().slice(0, 16),
            subject_type: s.subjectType ?? (s.isInternal ? "Theory" : "Lab"),
            credits: s.credits,
            is_internal: s.isInternal,
          }))
        : null;
    const { data, error } = await client.rpc("register_student_semester", {
      p_semester_no: semesterNo,
      p_academic_year_label: academicYearLabel ?? null,
      p_remarks: remarks ?? null,
      p_subjects: formattedSubjects,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async deleteUnapprovedSemesterWorkflow(workflowId: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("delete_unapproved_semester_workflow", {
      p_workflow_id: workflowId,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async fetchMentorApprovalQueue(): Promise<LiveApprovalQueueItem[]> {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data: rows, error } = await client
      .from("academic_approval_requests")
      .select(
        "id, workflow_id, student_id, semester_no, approval_type, payload, status, student_remarks, reviewed_by_id, reviewer_role, reviewer_remarks, created_at, reviewed_at"
      )
      .order("created_at", { ascending: false });

    if (error) throw new Error(error.message);
    const reqList = (rows ?? []) as Array<Record<string, any>>;
    const studentIds = Array.from(new Set(reqList.map((r) => String(r.student_id)).filter(Boolean)));
    const finalCaWorkflowIds = Array.from(
      new Set(
        reqList
          .filter((r) => String(r.approval_type) === "FINAL_CA_GRADES")
          .map((r) => String(r.workflow_id))
          .filter(Boolean)
      )
    );
    const profileMap = new Map<string, Record<string, any>>();
    const subjectRecordMap = new Map<string, Record<string, any>>();

    const [profRes, subjRes, semRes] = await Promise.all([
      studentIds.length > 0
        ? client
            .from("profiles")
            .select("id, identifier, name, department, batch_no")
            .in("id", studentIds)
        : Promise.resolve({ data: [], error: null }),
      finalCaWorkflowIds.length > 0
        ? client
            .from("student_subject_records")
            .select("id, workflow_id, code, full_name, short_name, final_ca_max_marks")
            .in("workflow_id", finalCaWorkflowIds)
        : Promise.resolve({ data: [], error: null }),
      Promise.resolve(
        client
          .from("semesters")
          .select("semester_no, batch_no, department, status, updated_at")
      ).catch(() => ({ data: [], error: null })),
    ]);

    if (profRes.error) throw new Error(profRes.error.message);
    for (const p of (profRes.data ?? []) as Array<Record<string, any>>) {
      profileMap.set(String(p.id), p);
    }
    if (!subjRes.error) {
      for (const s of (subjRes.data ?? []) as Array<Record<string, any>>) {
        subjectRecordMap.set(String(s.id), s);
      }
    }
    const semRowsList =
      !semRes?.error && Array.isArray(semRes?.data)
        ? (semRes.data as Array<Record<string, any>>)
        : [];

    return reqList.map((row) => {
      const prof = profileMap.get(String(row.student_id));
      const matchedSem =
        prof && semRowsList.length > 0
          ? resolveMatchedSemesterRow(
              semRowsList,
              String(prof.batch_no ?? ""),
              String(prof.department ?? ""),
              Number(row.semester_no)
            )
          : null;
      const batchSemesterStatus = matchedSem ? normalizeSemesterStatusValue(matchedSem.status) : null;

      if (String(row.approval_type) === "FINAL_CA_GRADES" && subjectRecordMap.size > 0) {
        const rawPayload = (row.payload ?? {}) as Record<string, any>;
        const rawEntries = Array.isArray(rawPayload.entries) ? rawPayload.entries : [];
        const enrichedEntries = rawEntries.map((entry: Record<string, any>) => {
          const rec = subjectRecordMap.get(String(entry?.subject_record_id ?? ""));
          if (!rec) return entry;
          return {
            ...entry,
            subject_code: entry.subject_code ?? rec.code ?? null,
            subject_name: entry.subject_name ?? rec.short_name ?? rec.full_name ?? null,
            final_ca_max_marks:
              entry.final_ca_max_marks ?? rec.final_ca_max_marks ?? rawPayload.ca_max_marks ?? 100,
          };
        });
        return {
          ...mapLiveApprovalQueueRow(
            { ...row, payload: { ...rawPayload, entries: enrichedEntries } },
            profileMap
          ),
          batchSemesterStatus,
        };
      }
      return {
        ...mapLiveApprovalQueueRow(row, profileMap),
        batchSemesterStatus,
      };
    });
  },

  async fetchManageableWorkflows(options?: {
    studentId?: string;
  }): Promise<LiveManageableWorkflowItem[]> {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");

    let wfQuery = client
      .from("student_semester_workflows")
      .select(
        "id, student_id, roll_no, academic_year_label, semester_no, department, batch_no, year_label, section, assigned_mentor_id, assigned_mentor_code, workflow_status, registration_approved, credit_subjects_submitted, credit_subjects_approved, cat1_saved, cat2_saved, cat3_saved, verification_submitted, verification_approved, final_ca_submitted, final_ca_approved, sgi_submitted, sgi_approved, reopened_count, last_reopened_reason, last_reopened_at, updated_at"
      )
      .order("updated_at", { ascending: false });

    if (options?.studentId) {
      wfQuery = wfQuery.eq("student_id", options.studentId);
    }

    const { data: wfRows, error: wfErr } = await wfQuery;
    if (wfErr) throw new Error(wfErr.message);

    const workflows = (wfRows ?? []) as Array<Record<string, any>>;
    if (workflows.length === 0) return [];

    const studentIds = Array.from(new Set(workflows.map((w) => String(w.student_id)).filter(Boolean)));
    const workflowIds = workflows.map((w) => String(w.id));

    const [profRes, reqRes, acadRes, docRes, semRes] = await Promise.all([
      client
        .from("profiles")
        .select("id, identifier, reg_no, name, department, batch_no, assigned_mentor_id, assigned_mentor_code")
        .in("id", studentIds),
      client
        .from("academic_approval_requests")
        .select(
          "id, workflow_id, student_id, semester_no, approval_type, payload, status, student_remarks, reviewed_by_id, reviewer_role, reviewer_remarks, created_at, reviewed_at"
        )
        .in("workflow_id", workflowIds)
        .order("created_at", { ascending: false }),
      client
        .from("student_academics")
        .select(
          "student_id, semester_no, final_sgi, sgi_grade, approval_status, is_current, invalidated_at, historical_snapshots"
        )
        .in("student_id", studentIds),
      client
        .from("student_semester_documents")
        .select(
          "id, workflow_id, student_id, semester_no, academic_year_label, document_type, storage_bucket, storage_path, file_name, mime_type, file_size_bytes, sha256_digest, reopen_cycle, submission_version, approval_request_id, status, is_current, archived_at, created_at"
        )
        .in("workflow_id", workflowIds)
        .order("created_at", { ascending: false }),
      Promise.resolve(
        client
          .from("semesters")
          .select("semester_no, batch_no, department, status, updated_at")
      ).catch(() => ({ data: [], error: null })),
    ]);

    if (profRes.error) throw new Error(profRes.error.message);
    if (reqRes.error) throw new Error(reqRes.error.message);
    if (acadRes.error) throw new Error(acadRes.error.message);
    if (docRes.error) throw new Error(docRes.error.message);

    const semRowsList =
      !semRes?.error && Array.isArray(semRes?.data)
        ? (semRes.data as Array<Record<string, any>>)
        : [];

    const profileMap = new Map<string, Record<string, any>>();
    for (const p of (profRes.data ?? []) as Array<Record<string, any>>) {
      profileMap.set(String(p.id), p);
    }

    const requestsByWf = new Map<string, Array<Record<string, any>>>();
    for (const r of (reqRes.data ?? []) as Array<Record<string, any>>) {
      const wfId = String(r.workflow_id);
      const list = requestsByWf.get(wfId) ?? [];
      list.push(r);
      requestsByWf.set(wfId, list);
    }

    const docsByWf = new Map<string, Array<Record<string, any>>>();
    for (const d of (docRes.data ?? []) as Array<Record<string, any>>) {
      const wfId = String(d.workflow_id);
      const list = docsByWf.get(wfId) ?? [];
      list.push(d);
      docsByWf.set(wfId, list);
    }

    const acadByKey = new Map<string, Record<string, any>>();
    for (const a of (acadRes.data ?? []) as Array<Record<string, any>>) {
      acadByKey.set(`${String(a.student_id)}:${Number(a.semester_no)}`, a);
    }

    return workflows.map((wfRow) => {
      const prof = profileMap.get(String(wfRow.student_id));
      const matchedSem =
        semRowsList.length > 0
          ? resolveMatchedSemesterRow(
              semRowsList,
              String(prof?.batch_no ?? wfRow.batch_no ?? ""),
              String(prof?.department ?? wfRow.department ?? ""),
              Number(wfRow.semester_no ?? 0)
            )
          : null;
      return {
        ...mapManageableWorkflowRow({
          wfRow,
          profile: prof,
          requestRows: requestsByWf.get(String(wfRow.id)) ?? [],
          academicRow: acadByKey.get(`${String(wfRow.student_id)}:${Number(wfRow.semester_no)}`) ?? null,
          documentRows: docsByWf.get(String(wfRow.id)) ?? [],
        }),
        batchSemesterStatus: matchedSem ? normalizeSemesterStatusValue(matchedSem.status) : null,
      };
    });
  },

  async fetchStudentInspectionBundle(studentId: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    if (!studentId.trim()) throw new Error("Student ID is required.");

    const [
      profRes,
      wfRes,
      subjRes,
      acadRes,
      reqRes,
      docRes,
      codingRes,
      sapRes,
      leapRes,
    ] = await Promise.all([
      client
        .from("profiles")
        .select(
          "id, identifier, roll_no, reg_no, name, department, year_label, section, class_section, batch_no, academic_years, current_semester, email, phone, assigned_mentor_code, account_status"
        )
        .eq("id", studentId)
        .maybeSingle(),
      client
        .from("student_semester_workflows")
        .select(
          "id, student_id, roll_no, academic_year_label, semester_no, workflow_status, registration_approved, registration_rejected_reason, credit_subjects_submitted, credit_subjects_approved, cat1_saved, cat2_saved, cat3_saved, verification_submitted, verification_approved, final_ca_submitted, final_ca_approved, sgi_submitted, sgi_approved, reopened_count, last_reopened_reason, last_reopened_at, rule_version, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks, updated_at"
        )
        .eq("student_id", studentId)
        .order("semester_no", { ascending: false }),
      client
        .from("student_subject_records")
        .select(
          "id, workflow_id, semester_no, code, full_name, short_name, subject_type, credits, category, is_internal, credit_status, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks, grade"
        )
        .eq("student_id", studentId)
        .order("semester_no", { ascending: true })
        .order("code", { ascending: true }),
      client
        .from("student_academics")
        .select(
          "id, academic_year_label, semester_no, cat1_avg, cat2_avg, cat3_avg, ca_percent, prev_gpa, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, sgi_grade, approval_status, projects_approval_status, submitted_projects_payload, approved_projects_payload, projects_reviewed_by, projects_reviewed_at, projects_review_remarks, is_current, invalidated_at, finalized_at, historical_snapshots"
        )
        .eq("student_id", studentId)
        .order("semester_no", { ascending: false }),
      client
        .from("academic_approval_requests")
        .select(
          "id, workflow_id, student_id, semester_no, approval_type, payload, status, student_remarks, reviewed_by_id, reviewer_role, reviewer_remarks, created_at, reviewed_at"
        )
        .eq("student_id", studentId)
        .order("created_at", { ascending: false }),
      client
        .from("student_semester_documents")
        .select(
          "id, workflow_id, student_id, semester_no, academic_year_label, document_type, storage_bucket, storage_path, file_name, mime_type, file_size_bytes, sha256_digest, reopen_cycle, submission_version, approval_request_id, status, is_current, archived_at, created_at"
        )
        .eq("student_id", studentId)
        .order("created_at", { ascending: false }),
      client
        .from("coding_profiles")
        .select("platform, username, sync_status, snapshot_data, last_successful_sync_at")
        .eq("student_id", studentId)
        .order("platform", { ascending: true }),
      client
        .from("sap_submissions")
        .select("status, awarded_points")
        .eq("student_id", studentId),
      client
        .from("leap_applications")
        .select("enrollment_decision, lifecycle_state, willing, is_locked, submitted_at")
        .eq("student_id", studentId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (profRes.error) throw new Error(profRes.error.message);
    if (wfRes.error) throw new Error(wfRes.error.message);
    if (subjRes.error) throw new Error(subjRes.error.message);
    if (acadRes.error) throw new Error(acadRes.error.message);
    if (reqRes.error) throw new Error(reqRes.error.message);
    if (docRes.error) throw new Error(docRes.error.message);

    const profileRow = (profRes.data as Record<string, any> | null) ?? null;
    if (!profileRow) {
      throw new Error("Student profile not found or not authorized.");
    }

    const wfRows = (wfRes.data ?? []) as Array<Record<string, any>>;
    const subjectRows = (subjRes.data ?? []) as Array<Record<string, any>>;
    const acadRows = (acadRes.data ?? []) as Array<Record<string, any>>;
    const reqRows = (reqRes.data ?? []) as Array<Record<string, any>>;
    const docRows = (docRes.data ?? []) as Array<Record<string, any>>;

    const semesterNumbers = new Set<number>();
    for (const w of wfRows) semesterNumbers.add(Number(w.semester_no ?? 0));
    for (const a of acadRows) semesterNumbers.add(Number(a.semester_no ?? 0));
    const sortedSemesters = Array.from(semesterNumbers)
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => b - a);

    const semesters = sortedSemesters.map((semNo) => {
      const wfRow = wfRows.find((w) => Number(w.semester_no) === semNo) ?? null;
      const academicRow = acadRows.find((a) => Number(a.semester_no) === semNo) ?? null;
      const semSubjects = wfRow
        ? subjectRows.filter((s) => String(s.workflow_id) === String(wfRow.id))
        : subjectRows.filter((s) => Number(s.semester_no) === semNo);
      const semRequests = wfRow
        ? reqRows.filter((r) => String(r.workflow_id) === String(wfRow.id))
        : reqRows.filter((r) => Number(r.semester_no) === semNo);
      const semDocs = wfRow
        ? docRows.filter((d) => String(d.workflow_id) === String(wfRow.id))
        : docRows.filter((d) => Number(d.semester_no) === semNo);

      const bundle = mapLiveStudentWorkflowBundle({
        semesterNo: semNo,
        wfRow:
          wfRow ??
          (academicRow
            ? {
                id: `acad-only-${semNo}`,
                semester_no: semNo,
                academic_year_label: academicRow.academic_year_label ?? "—",
                workflow_status:
                  String(academicRow.approval_status ?? "").toUpperCase() === "VERIFIED" &&
                  academicRow.is_current !== false
                    ? "FINALIZED"
                    : "ACTIVE",
                registration_approved: true,
              }
            : null),
        subjectRows: semSubjects,
        requestRows: semRequests,
        documentRows: semDocs,
        ruleRow: wfRow
          ? {
              version_number: wfRow.rule_version ?? 1,
              cat1_max_marks: wfRow.cat1_max_marks ?? 50,
              cat2_max_marks: wfRow.cat2_max_marks ?? 50,
              cat3_max_marks: wfRow.cat3_max_marks ?? 100,
              ca_max_marks: wfRow.ca_max_marks ?? 100,
            }
          : null,
        academicRow,
      });

      const activeCredits = semSubjects
        .filter((s) => s.credit_status === "ACTIVE")
        .reduce((acc, s) => acc + (Number(s.credits ?? 0) || 0), 0);

      return {
        ...bundle,
        plannedCredits: activeCredits,
        earnedCredits: bundle.sgiApproved || bundle.academics?.approvalStatus === "VERIFIED" ? activeCredits : 0,
      };
    });

    const sapRows = sapRes.error ? [] : ((sapRes.data ?? []) as Array<Record<string, any>>);
    const approvedSap = sapRows.filter((r) => r.status === "APPROVED");
    const codingProfiles = codingRes.error
      ? []
      : ((codingRes.data ?? []) as Array<Record<string, any>>).map((c) => {
          const snap =
            c.snapshot_data && typeof c.snapshot_data === "object"
              ? (c.snapshot_data as Record<string, unknown>)
              : null;
          return {
            platform: String(c.platform ?? ""),
            username: String(c.username ?? ""),
            syncStatus: String(c.sync_status ?? ""),
            totalSolved:
              typeof snap?.totalSolved === "number" && Number.isFinite(snap.totalSolved)
                ? snap.totalSolved
                : null,
            publicRepoCount:
              typeof snap?.publicRepoCount === "number" && Number.isFinite(snap.publicRepoCount)
                ? snap.publicRepoCount
                : null,
          };
        });
    const leapRow = !leapRes.error ? ((leapRes.data as Record<string, any> | null) ?? null) : null;

    const activeBatchSem = await resolveActiveBatchSemester(client, {
      batchNo: String(profileRow.batch_no ?? ""),
      department: String(profileRow.department ?? ""),
      fallbackSemester: Number(profileRow.current_semester ?? 1),
      fallbackAcademicYear: String(profileRow.academic_years ?? ""),
    });

    return {
      student: {
        id: String(profileRow.id),
        rollNo: String(profileRow.roll_no || profileRow.identifier || "—"),
        regNo: String(profileRow.reg_no ?? "—"),
        name: String(profileRow.name ?? "Student"),
        department: String(profileRow.department ?? "—"),
        classSection: String(
          profileRow.class_section ||
            `${profileRow.year_label ?? ""} ${profileRow.section ?? ""}`.trim() ||
            "—"
        ),
        batchNo: String(profileRow.batch_no ?? "—"),
        academicYears: String(profileRow.academic_years ?? "—"),
        currentSemester: activeBatchSem.semesterNo,
        email: String(profileRow.email ?? ""),
        phone: String(profileRow.phone ?? ""),
        assignedMentorCode: String(profileRow.assigned_mentor_code ?? "—"),
        accountStatus: String(profileRow.account_status ?? "Active"),
      },
      semesters,
      codingProfiles,
      sapSummary: {
        totalSubmissions: sapRows.length,
        approvedCount: approvedSap.length,
        approvedPoints: approvedSap.reduce((sum, r) => {
          const pts = Number(r.awarded_points ?? 0);
          return sum + (Number.isFinite(pts) ? pts : 0);
        }, 0),
      },
      leapApplication: leapRow
        ? {
            enrollmentDecision: String(leapRow.enrollment_decision ?? "PENDING"),
            lifecycleState: String(leapRow.lifecycle_state ?? "ACTIVE"),
            willing: String(leapRow.willing ?? "—"),
          }
        : null,
    };
  },

  async saveCatMarks(
    workflowId: string,
    catSlot: CatSlot,
    entries: Array<{ subject_record_id: string; state: "published" | "absent" | "nil"; marks: number | null }>
  ) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("save_student_cat_marks", {
      p_workflow_id: workflowId,
      p_cat_slot: catSlot,
      p_entries: entries,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async submitCreditSubjects(
    workflowId: string,
    additions: Array<{
      code: string;
      full_name: string;
      short_name?: string;
      subject_type: "Theory" | "Lab" | "Integrated" | "Elective";
      credits: number;
    }>,
    deletionIds: string[],
    remarks?: string
  ) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("submit_credit_subjects_step", {
      p_workflow_id: workflowId,
      p_additions: additions,
      p_deletion_ids: deletionIds,
      p_remarks: remarks ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async submitVerification(workflowId: string, remarks?: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("submit_verification_step", {
      p_workflow_id: workflowId,
      p_remarks: remarks ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async submitFinalCaAndGrades(
    workflowId: string,
    entries: Array<{
      subject_record_id: string;
      final_ca_marks: number;
      final_ca_max_marks?: number;
      grade: string;
    }>,
    remarks?: string
  ) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("submit_final_ca_and_grades", {
      p_workflow_id: workflowId,
      p_entries: entries,
      p_remarks: remarks ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async submitSgiCalculation(params: {
    workflowId: string;
    gpa: number;
    prevGpa: number;
    cgpa: number;
    attendancePct: number | null;
    creditCourses: number;
    codingPlatforms: number;
    normalCourses: number;
    miniProjects: number;
    mainProjects: number;
    otherProjects: Array<{ name: string; count: number; points: number }>;
    leaderWin: number;
    memberWin: number;
    leaderPlace: number;
    memberPlace: number;
    participation: number;
    workshop: number;
    remarks?: string;
  }) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("submit_sgi_calculation", {
      p_workflow_id: params.workflowId,
      p_gpa: params.gpa,
      p_prev_gpa: params.prevGpa,
      p_cgpa: params.cgpa,
      p_attendance_pct: params.attendancePct,
      p_credit_courses: params.creditCourses,
      p_coding_platforms: params.codingPlatforms,
      p_normal_courses: params.normalCourses,
      p_mini_projects: params.miniProjects,
      p_main_projects: params.mainProjects,
      p_other_projects: params.otherProjects,
      p_leader_win: params.leaderWin,
      p_member_win: params.memberWin,
      p_leader_place: params.leaderPlace,
      p_member_place: params.memberPlace,
      p_participation: params.participation,
      p_workshop: params.workshop,
      p_remarks: params.remarks ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async withdrawApproval(requestId: string, reason?: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("withdraw_academic_approval", {
      p_request_id: requestId,
      p_reason: reason ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async decideApproval(requestId: string, decision: "APPROVE" | "REJECT", remarks?: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("decide_academic_approval", {
      p_request_id: requestId,
      p_decision: decision,
      p_remarks: remarks ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async fetchStudentSemesterDocuments(
    studentId: string
  ): Promise<StudentSemesterDocumentRecord[]> {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client
      .from("student_semester_documents")
      .select(
        "id, workflow_id, student_id, semester_no, academic_year_label, document_type, storage_bucket, storage_path, file_name, mime_type, file_size_bytes, sha256_digest, reopen_cycle, submission_version, approval_request_id, status, is_current, archived_at, created_at"
      )
      .eq("student_id", studentId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return ((data ?? []) as Array<Record<string, any>>).map(mapStudentSemesterDocumentRow);
  },

  async reopenStep(workflowId: string, step: ReopenWorkflowStep, reason: string) {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");
    const { data, error } = await client.rpc("reopen_student_semester_step", {
      p_workflow_id: workflowId,
      p_step: step,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  async fetchStudentDashboardSummary(studentId: string): Promise<{
    activeSemesterNo: number | null;
    activeAcademicYear: string | null;
    workflowStatus: string | null;
    resultState: ResolvedAcademicResultState;
    gpa: number | null;
    lastSemGpa: number | null;
    lastSemNo: number | null;
    cgpa: number | null;
    overallSgi: number | null;
    attendancePct: number | null;
    attendanceHalfDayCount: number;
    cat1Avg: number | null;
    cat2Avg: number | null;
    cat3Avg: number | null;
    totalCredits: number | null;
    verifiedSemestersCount: number;
    sgiPillarsSemesterNo: number | null;
    sgiPillars: Array<{
      pillar: string;
      weightLabel: string;
      weightPercent: number;
      score: number;
      maxScore: number;
    }>;
    semesterTrends: Array<{
      semester: string;
      semesterNumber: number;
      sgi: number;
      gpa: number;
      cgpa: number;
      attendancePct: number;
      credits: number;
    }>;
    subjects: Array<{
      code: string;
      name: string;
      isInternal: boolean;
      credits: number;
      cat1: number | "AB" | "NIL" | null;
      cat2: number | "AB" | "NIL" | null;
      cat3: number | "AB" | "NIL" | null;
      finalCaPercent: number | null;
      status: "Verified" | "CA Submitted" | "In Progress";
    }>;
    approvals: Array<{
      id: string;
      type: string;
      status: "approved" | "pending" | "rejected";
      semester: number;
      submittedAt: string;
      remarks?: string;
    }>;
  }> {
    const client = getSupabaseClient();
    if (!client) throw new Error("Supabase client is not configured.");

    const [wfRes, acadRes, reqRes] = await Promise.all([
      client
        .from("student_semester_workflows")
        .select("id, semester_no, academic_year_label, workflow_status, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks, updated_at")
        .eq("student_id", studentId)
        .order("semester_no", { ascending: false }),
      client
        .from("student_academics")
        .select(
          "semester_no, cat1_avg, cat2_avg, cat3_avg, ca_percent, prev_gpa, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, sgi_grade, approval_status, is_current, invalidated_at, projects_approval_status"
        )
        .eq("student_id", studentId)
        .order("semester_no", { ascending: true }),
      client
        .from("academic_approval_requests")
        .select("id, semester_no, approval_type, status, reviewer_remarks, created_at")
        .eq("student_id", studentId)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);

    if (wfRes.error) throw new Error(wfRes.error.message);
    if (acadRes.error) throw new Error(acadRes.error.message);
    if (reqRes.error) throw new Error(reqRes.error.message);

    const workflows = (wfRes.data ?? []) as Array<Record<string, any>>;
    let resolvedBatchNo = "";
    let resolvedOpenBatchSem: {
      semesterNo: number;
      academicYearLabel: string;
      fromOpenSemester: boolean;
    } | null = null;
    try {
      const { data: stuProf } = await client
        .from("profiles")
        .select("batch_no, department, current_semester")
        .eq("id", studentId)
        .maybeSingle();
      if (stuProf?.batch_no) {
        resolvedBatchNo = String(stuProf.batch_no);
        resolvedOpenBatchSem = await resolveActiveBatchSemester(client, {
          batchNo: resolvedBatchNo,
          department: stuProf.department ? String(stuProf.department) : null,
          fallbackSemester: Number(stuProf.current_semester ?? 1),
          fallbackAcademicYear: "",
        });
      }
    } catch {
      resolvedOpenBatchSem = null;
    }

    const latestWf = resolvedOpenBatchSem?.fromOpenSemester
      ? workflows.find((w) => Number(w.semester_no) === resolvedOpenBatchSem!.semesterNo) ?? null
      : workflows[0] ?? null;
    const academicRows = (acadRes.data ?? []) as Array<Record<string, any>>;

    const latestAcad = resolvedOpenBatchSem?.fromOpenSemester
      ? academicRows.find((a) => Number(a.semester_no) === resolvedOpenBatchSem!.semesterNo) ?? null
      : (latestWf
          ? academicRows.find((a) => Number(a.semester_no) === Number(latestWf.semester_no))
          : null) ??
        academicRows[academicRows.length - 1] ??
        null;

    const resultState = resolveAcademicResultState(
      latestAcad
        ? {
            final_sgi: toFiniteNullable(latestAcad.final_sgi),
            sgi_grade: latestAcad.sgi_grade ? String(latestAcad.sgi_grade) : null,
            approval_status: latestAcad.approval_status
              ? String(latestAcad.approval_status)
              : null,
            projects_approval_status: latestAcad.projects_approval_status
              ? String(latestAcad.projects_approval_status)
              : null,
            is_current: latestAcad.is_current !== false,
            invalidated_at: latestAcad.invalidated_at
              ? String(latestAcad.invalidated_at)
              : null,
          }
        : null
    );

    const verifiedRows = academicRows.filter(
      (a) =>
        resolveAcademicResultState({
          final_sgi: toFiniteNullable(a.final_sgi),
          sgi_grade: a.sgi_grade ? String(a.sgi_grade) : null,
          approval_status: a.approval_status ? String(a.approval_status) : null,
          projects_approval_status: a.projects_approval_status
            ? String(a.projects_approval_status)
            : null,
          is_current: a.is_current !== false,
          invalidated_at: a.invalidated_at ? String(a.invalidated_at) : null,
        }).isCurrentVerified
    );

    const activeSemNoResolved = resolvedOpenBatchSem?.fromOpenSemester
      ? resolvedOpenBatchSem.semesterNo
      : latestWf
        ? Number(latestWf.semester_no)
        : latestAcad
          ? Number(latestAcad.semester_no)
          : null;

    const verifiedSgiScores = verifiedRows
      .map((a) => toFiniteNullable(a.final_sgi))
      .filter((n): n is number => n !== null);
    const overallSgi =
      verifiedSgiScores.length > 0
        ? Math.round(
            (verifiedSgiScores.reduce((acc, v) => acc + v, 0) / verifiedSgiScores.length) * 100
          ) / 100
        : null;

    const prevCandidates = academicRows.filter(
      (a) =>
        !a.invalidated_at &&
        (activeSemNoResolved !== null ? Number(a.semester_no) < activeSemNoResolved : true) &&
        toFiniteNullable(a.gpa) !== null
    );
    const prevPosCandidates = prevCandidates.filter(
      (a) => (toFiniteNullable(a.gpa) ?? 0) > 0
    );
    const prevSemRow =
      prevPosCandidates.length > 0
        ? prevPosCandidates[prevPosCandidates.length - 1]
        : prevCandidates.length > 0
          ? prevCandidates[prevCandidates.length - 1]
          : null;
    const fallbackPrevGpa =
      latestAcad &&
      resultState.kind !== "INVALIDATED" &&
      activeSemNoResolved !== null &&
      activeSemNoResolved > 1
        ? toFiniteNullable(latestAcad.prev_gpa)
        : null;
    const lastSemGpa = prevSemRow
      ? toFiniteNullable(prevSemRow.gpa)
      : fallbackPrevGpa !== null && fallbackPrevGpa > 0
        ? fallbackPrevGpa
        : null;
    const lastSemNo = prevSemRow
      ? Number(prevSemRow.semester_no)
      : lastSemGpa !== null && activeSemNoResolved !== null && activeSemNoResolved > 1
        ? activeSemNoResolved - 1
        : null;

    const latestAcadCgpa =
      latestAcad && resultState.kind !== "INVALIDATED"
        ? toFiniteNullable(latestAcad.cgpa)
        : null;
    const cgpaCandidates = academicRows.filter(
      (a) =>
        !a.invalidated_at &&
        (activeSemNoResolved !== null ? Number(a.semester_no) <= activeSemNoResolved : true) &&
        toFiniteNullable(a.cgpa) !== null
    );
    const posCgpaCandidates = cgpaCandidates.filter(
      (a) => (toFiniteNullable(a.cgpa) ?? 0) > 0
    );
    const resolvedCgpa =
      latestAcadCgpa !== null && latestAcadCgpa > 0
        ? latestAcadCgpa
        : posCgpaCandidates.length > 0
          ? toFiniteNullable(posCgpaCandidates[posCgpaCandidates.length - 1].cgpa)
          : latestAcadCgpa !== null
            ? latestAcadCgpa
            : cgpaCandidates.length > 0
              ? toFiniteNullable(cgpaCandidates[cgpaCandidates.length - 1].cgpa)
              : null;

    let liveAttendancePct: number | null = null;
    let attendanceHalfDayCount = 0;
    if (resolvedBatchNo && activeSemNoResolved !== null && activeSemNoResolved > 0) {
      try {
        const [attSessRes, attRecRes] = await Promise.all([
          client
            .from("attendance_sessions")
            .select("id, session_date, period_no, half_day_slot, subject_code, status")
            .eq("batch_no", resolvedBatchNo)
            .eq("semester_no", activeSemNoResolved),
          client
            .from("attendance_records")
            .select("id, session_id, mark_status")
            .eq("student_id", studentId),
        ]);
        if (
          !attSessRes?.error &&
          !attRecRes?.error &&
          Array.isArray(attSessRes?.data) &&
          Array.isArray(attRecRes?.data)
        ) {
          const halfDay = computeLiveHalfDayStudentAttendance({
            sessions: (attSessRes.data as Array<Record<string, any>>).map((s) => ({
              id: String(s.id ?? ""),
              session_date: String(s.session_date ?? ""),
              period_no: s.period_no != null ? Number(s.period_no) : null,
              half_day_slot: s.half_day_slot ? String(s.half_day_slot) : null,
              subject_code: s.subject_code ? String(s.subject_code) : null,
              status: s.status ? String(s.status) : null,
            })),
            records: (attRecRes.data as Array<Record<string, any>>).map((r) => ({
              session_id: String(r.session_id ?? ""),
              mark_status: r.mark_status ? String(r.mark_status) : null,
            })),
          });
          if (halfDay.halfDayConducted > 0) {
            attendanceHalfDayCount = halfDay.halfDayConducted;
            liveAttendancePct = halfDay.overallHalfDayPct;
          }
        }
      } catch {
        // Keep academic attendance_pct fallback if attendance tables are unavailable in minimal mocks
      }
    }

    let subjects: Array<{
      code: string;
      name: string;
      isInternal: boolean;
      credits: number;
      cat1: number | "AB" | "NIL" | null;
      cat2: number | "AB" | "NIL" | null;
      cat3: number | "AB" | "NIL" | null;
      finalCaPercent: number | null;
      status: "Verified" | "CA Submitted" | "In Progress";
    }> = [];
    if (latestWf?.id) {
      const { data: subjRows, error: subjErr } = await client
        .from("student_subject_records")
        .select(
          "code, full_name, is_internal, credits, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks"
        )
        .eq("workflow_id", latestWf.id)
        .neq("credit_status", "REMOVED")
        .order("code", { ascending: true });
      if (subjErr) throw new Error(subjErr.message);

      const mapSubjectCatCell = (
        stateRaw: unknown,
        marksRaw: unknown,
        explicitMax: unknown,
        defaultMax: number
      ): number | "AB" | "NIL" | null => {
        const state = String(stateRaw ?? "").trim().toLowerCase();
        if (state === "nil") return "NIL";
        if (state === "absent") return "AB";
        if (state === "published") {
          const n = toFiniteNullable(marksRaw);
          if (n === null) return null;
          const parsedMax = Number(explicitMax);
          const slotMax =
            Number.isFinite(parsedMax) && parsedMax > 0
              ? parsedMax
              : n > defaultMax
                ? 100
                : defaultMax;
          return normalizeCatScoreTo100(n, slotMax);
        }
        return null;
      };

      const latestWfCaMax = toFiniteNullable(latestWf.ca_max_marks);
      const fallbackCaMax =
        latestWfCaMax !== null && latestWfCaMax > 0 ? latestWfCaMax : 100;

      subjects = sortSubjectsDefaultOrder(
        ((subjRows ?? []) as Array<Record<string, any>>).map((s) => {
          const caScored = toFiniteNullable(s.final_ca_marks);
          const caMaxRaw = toFiniteNullable(s.final_ca_max_marks);
          const caMaxVal = caMaxRaw !== null && caMaxRaw > 0 ? caMaxRaw : fallbackCaMax;
          const finalCaPercent =
            caScored !== null && caScored >= 0 && caScored <= caMaxVal
              ? Math.round((caScored / caMaxVal) * 10000) / 100
              : null;
          return {
            code: String(s.code ?? ""),
            name: String(s.full_name ?? s.code ?? ""),
            isInternal: Boolean(s.is_internal),
            credits: Number(s.credits ?? 0),
            cat1: mapSubjectCatCell(s.cat1_state, s.cat1_marks, latestWf.cat1_max_marks, 50),
            cat2: mapSubjectCatCell(s.cat2_state, s.cat2_marks, latestWf.cat2_max_marks, 50),
            cat3: mapSubjectCatCell(s.cat3_state, s.cat3_marks, latestWf.cat3_max_marks, 100),
            finalCaPercent,
            status: (
              resultState.isCurrentVerified
                ? "Verified"
                : finalCaPercent !== null
                  ? "CA Submitted"
                  : "In Progress"
            ) as "Verified" | "CA Submitted" | "In Progress",
          };
        })
      );
    }

    const totalCredits =
      subjects.length > 0
        ? subjects.reduce((acc, s) => acc + (Number.isFinite(s.credits) ? s.credits : 0), 0)
        : null;

    const sortedVerifiedRows = [...verifiedRows].sort(
      (a, b) => Number(a.semester_no) - Number(b.semester_no)
    );
    const latestVerifiedAcad =
      resultState.isCurrentVerified && latestAcad
        ? latestAcad
        : sortedVerifiedRows.length > 0
          ? sortedVerifiedRows[sortedVerifiedRows.length - 1]
          : null;
    const sgiPillarsSemesterNo = latestVerifiedAcad
      ? Number(latestVerifiedAcad.semester_no)
      : null;

    const sgiPillars = latestVerifiedAcad
      ? [
          {
            pillar: "Academic",
            weightLabel: "40%",
            weightPercent: 40,
            score: Number(latestVerifiedAcad.academic_score ?? 0),
            maxScore: 10,
          },
          {
            pillar: "Skills",
            weightLabel: "20%",
            weightPercent: 20,
            score: Number(latestVerifiedAcad.skills_score ?? 0),
            maxScore: 10,
          },
          {
            pillar: "Projects",
            weightLabel: "10%",
            weightPercent: 10,
            score: Number(latestVerifiedAcad.projects_score ?? 0),
            maxScore: 10,
          },
          {
            pillar: "Activities",
            weightLabel: "20%",
            weightPercent: 20,
            score: Number(latestVerifiedAcad.activities_score ?? 0),
            maxScore: 10,
          },
          {
            pillar: "Discipline",
            weightLabel: "10%",
            weightPercent: 10,
            score: Number(latestVerifiedAcad.discipline_score ?? 0),
            maxScore: 10,
          },
        ]
      : [];

    const semesterTrends = verifiedRows
      .filter(
        (a) =>
          toFiniteNullable(a.final_sgi) !== null &&
          toFiniteNullable(a.gpa) !== null &&
          toFiniteNullable(a.cgpa) !== null
      )
      .map((a) => ({
        semester: `Sem ${Number(a.semester_no)}`,
        semesterNumber: Number(a.semester_no),
        sgi: Number(a.final_sgi),
        gpa: Number(a.gpa),
        cgpa: Number(a.cgpa),
        attendancePct: Number(a.attendance_pct ?? 0),
        credits:
          Number(a.semester_no) === Number(latestWf?.semester_no) && totalCredits !== null
            ? totalCredits
            : 0,
      }));

    const approvals = ((reqRes.data ?? []) as Array<Record<string, any>>).map((r) => ({
      id: String(r.id),
      type: String(r.approval_type ?? "WORKFLOW"),
      status: (
        String(r.status).toUpperCase() === "APPROVED"
          ? "approved"
          : String(r.status).toUpperCase() === "REJECTED"
            ? "rejected"
            : "pending"
      ) as "approved" | "pending" | "rejected",
      semester: Number(r.semester_no ?? 0),
      submittedAt: r.created_at ? String(r.created_at).slice(0, 10) : "",
      remarks: r.reviewer_remarks ? String(r.reviewer_remarks) : undefined,
    }));

    return {
      activeSemesterNo: resolvedOpenBatchSem?.fromOpenSemester
        ? resolvedOpenBatchSem.semesterNo
        : latestWf
          ? Number(latestWf.semester_no)
          : null,
      activeAcademicYear: resolvedOpenBatchSem?.fromOpenSemester && resolvedOpenBatchSem.academicYearLabel
        ? resolvedOpenBatchSem.academicYearLabel
        : latestWf?.academic_year_label
          ? String(latestWf.academic_year_label)
          : null,
      workflowStatus: latestWf?.workflow_status ? String(latestWf.workflow_status) : null,
      resultState,
      gpa:
        latestAcad && resultState.kind !== "INVALIDATED"
          ? toFiniteNullable(latestAcad.gpa)
          : null,
      lastSemGpa,
      lastSemNo,
      cgpa: resolvedCgpa,
      overallSgi,
      attendancePct:
        liveAttendancePct !== null
          ? liveAttendancePct
          : latestAcad && resultState.kind !== "INVALIDATED"
            ? toFiniteNullable(latestAcad.attendance_pct)
            : null,
      attendanceHalfDayCount,
      cat1Avg:
        latestAcad && resultState.kind !== "INVALIDATED"
          ? toFiniteNullable(latestAcad.cat1_avg)
          : null,
      cat2Avg:
        latestAcad && resultState.kind !== "INVALIDATED"
          ? toFiniteNullable(latestAcad.cat2_avg)
          : null,
      cat3Avg:
        latestAcad && resultState.kind !== "INVALIDATED"
          ? toFiniteNullable(latestAcad.cat3_avg)
          : null,
      totalCredits,
      verifiedSemestersCount: verifiedRows.length,
      sgiPillarsSemesterNo,
      sgiPillars,
      semesterTrends,
      subjects,
      approvals,
    };
  },
};
