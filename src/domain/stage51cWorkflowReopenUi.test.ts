import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReopenWorkflowDialog } from "@/features/shared/ReopenWorkflowDialog";
import {
  createSemesterWorkflowEngine,
  getWorkflowDisplayState,
  mapManageableWorkflowRow,
  REOPEN_WORKFLOW_STEPS,
  validateReopenWorkflowInput,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";

const ROOT_DIR = process.cwd();
const REOPEN_DIALOG_PATH = path.join(ROOT_DIR, "src/features/shared/ReopenWorkflowDialog.tsx");
const WORKFLOW_CONTROL_LIST_PATH = path.join(
  ROOT_DIR,
  "src/features/shared/StudentWorkflowControlList.tsx"
);
const MENTOR_APPROVALS_PATH = path.join(
  ROOT_DIR,
  "src/features/mentor/approvals/MentorApprovalsPage.tsx"
);
const ADMIN_ACADEMICS_PATH = path.join(
  ROOT_DIR,
  "src/features/admin/academics/AdminAcademicsPage.tsx"
);
const ADMIN_USERS_PATH = path.join(ROOT_DIR, "src/features/admin/users/AdminUsersPage.tsx");
const ADMIN_AUDIT_LOGS_PATH = path.join(
  ROOT_DIR,
  "src/features/admin/audit/AdminAuditLogsPage.tsx"
);
const STUDENT_SEM_DETAIL_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/SemesterDetailPage.tsx"
);
const APP_TSX_PATH = path.join(ROOT_DIR, "src/App.tsx");
const WORKFLOW_SERVICE_PATH = path.join(ROOT_DIR, "src/services/semesterWorkflowService.ts");
const MIGRATION_0014_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060014_academic_calculation_reconciliation.sql"
);

function createFinalizedSampleWorkflow(
  overrides: Partial<LiveManageableWorkflowItem> = {}
): LiveManageableWorkflowItem {
  return {
    workflowId: "wf-stage51c-001",
    studentId: "stu-001",
    studentName: "Aarav Karthik",
    rollNo: "22CS048",
    regNo: "221401048",
    department: "CSE",
    batchNo: "2022–2026",
    yearLabel: "III Year",
    section: "A",
    semesterNo: 5,
    academicYearLabel: "2026–2027",
    assignedMentorId: "men-001",
    assignedMentorCode: "MTR-CSE-014",
    workflowStatus: "FINALIZED",
    registrationApproved: true,
    cat1Saved: true,
    cat2Saved: true,
    cat3Saved: true,
    creditSubjectsSubmitted: true,
    creditSubjectsApproved: true,
    verificationSubmitted: true,
    verificationApproved: true,
    finalCaSubmitted: true,
    finalCaApproved: true,
    sgiSubmitted: true,
    sgiApproved: true,
    reopenedCount: 0,
    lastReopenedReason: null,
    lastReopenedAt: null,
    hasPendingRequest: false,
    pendingRequestType: null,
    updatedAt: "2026-12-08T10:30:00Z",
    academics: {
      verifiedFinalSgi: 8.94,
      rawFinalSgi: 8.94,
      sgiGrade: "A+ (Outstanding)",
      approvalStatus: "VERIFIED",
      isCurrent: true,
      invalidatedAt: null,
      historicalSnapshots: [],
    },
    approvalHistory: [
      {
        id: "req-1",
        workflowId: "wf-stage51c-001",
        studentId: "stu-001",
        semesterNo: 5,
        approvalType: "SEMESTER_REGISTRATION",
        status: "APPROVED",
        submissionVersion: 1,
        reviewerRole: "mentor",
        reviewerRemarks: "Registration verified",
        createdAt: "2026-07-02T09:00:00Z",
        reviewedAt: "2026-07-02T11:00:00Z",
        payload: {},
      },
      {
        id: "req-2",
        workflowId: "wf-stage51c-001",
        studentId: "stu-001",
        semesterNo: 5,
        approvalType: "SGI_CALCULATION",
        status: "APPROVED",
        submissionVersion: 6,
        reviewerRole: "mentor",
        reviewerRemarks: "SGI finalized",
        createdAt: "2026-12-01T14:00:00Z",
        reviewedAt: "2026-12-01T16:00:00Z",
        payload: {},
      },
    ],
    ...overrides,
  };
}

function buildFinalizedEngine() {
  const engine = createSemesterWorkflowEngine({
    workflow: {
      id: "wf-engine-5",
      studentId: "stu-1",
      assignedMentorId: "men-1",
      semesterNo: 5,
      status: "ACTIVE",
      registrationApproved: true,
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
      submissionVersion: 0,
      verifiedSnapshotHash: null,
      finalCaSnapshotHash: null,
      sgiSnapshotHash: null,
      lastRejectionReason: null,
      rule: {
        ruleVersion: 1,
        cat1Max: 100,
        cat2Max: 100,
        cat3Max: 100,
        caMax: 100,
        ruleConfig: {
          academicWeightPct: 40,
          skillsWeightPct: 20,
          projectsWeightPct: 10,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          projectsEnabled: true,
        },
      },
      approvedSgiRecord: null,
    },
    subjects: [
      {
        id: "sub-1",
        code: "CS3501",
        fullName: "Compiler Design",
        shortName: "CD",
        subjectType: "Theory",
        credits: 4,
        category: "CORE",
        isInternal: true,
        creditStatus: "ACTIVE",
        cat1State: "not_published",
        cat1Marks: null,
        cat2State: "not_published",
        cat2Marks: null,
        cat3State: "not_published",
        cat3Marks: null,
        finalCaMarks: null,
        grade: null,
      },
    ],
  });

  engine.submitCatMarks({
    actorId: "stu-1",
    slot: "CAT1",
    entries: [{ subjectRecordId: "sub-1", state: "published", marks: 82 }],
  });
  engine.submitCatMarks({
    actorId: "stu-1",
    slot: "CAT2",
    entries: [{ subjectRecordId: "sub-1", state: "published", marks: 85 }],
  });
  engine.submitCatMarks({
    actorId: "stu-1",
    slot: "CAT3",
    entries: [{ subjectRecordId: "sub-1", state: "published", marks: 88 }],
  });
  const creditReq = engine.submitCreditSubjects({
    actorId: "stu-1",
    additions: [],
    deletionIds: [],
  });
  engine.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: creditReq.id, decision: "APPROVE" });
  const verReq = engine.submitVerification({ actorId: "stu-1" });
  engine.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: verReq.id, decision: "APPROVE" });
  const caReq = engine.submitFinalCaAndGrades({
    actorId: "stu-1",
    entries: [{ subjectRecordId: "sub-1", finalCaMarks: 86, grade: "A+" }],
  });
  engine.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: caReq.id, decision: "APPROVE" });
  const sgiReq = engine.submitSgiCalculation({
    actorId: "stu-1",
    gpa: 8.7,
    prevGpa: 8.5,
    cgpa: 8.6,
    attendancePct: 92,
    creditCourses: 1,
    codingPlatforms: 1,
    normalCourses: 2,
    miniProjects: 1,
    mainProjects: 1,
    otherProjects: [],
    leaderWin: 0,
    memberWin: 1,
    leaderPlace: 0,
    memberPlace: 0,
    participation: 1,
    workshop: 2,
  });
  engine.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: sgiReq.id, decision: "APPROVE" });
  return engine;
}

describe("Stage 5.1C — Mentor & Admin Academic Workflow Reopen UI", () => {
  it("supports all 7 required reopen steps and rejects empty/short reasons (< 5 chars)", () => {
    expect(REOPEN_WORKFLOW_STEPS.map((s) => s.step)).toEqual([
      "CAT1",
      "CAT2",
      "CAT3",
      "CREDIT_SUBJECTS",
      "VERIFICATION",
      "FINAL_CA_GRADES",
      "SGI_CALCULATION",
    ]);

    expect(
      validateReopenWorkflowInput({
        actorRole: "mentor",
        registrationApproved: true,
        hasPendingRequest: false,
        step: "CAT2",
        reason: "",
      })
    ).toEqual({
      ok: false,
      error: "Reopen reason must be at least 5 characters.",
    });

    expect(
      validateReopenWorkflowInput({
        actorRole: "admin",
        registrationApproved: true,
        hasPendingRequest: false,
        step: "CAT2",
        reason: "   ab  ",
      })
    ).toEqual({
      ok: false,
      error: "Reopen reason must be at least 5 characters.",
    });

    expect(
      validateReopenWorkflowInput({
        actorRole: "mentor",
        registrationApproved: true,
        hasPendingRequest: true,
        step: "SGI_CALCULATION",
        reason: "Correcting SGI weights audit",
      }).ok
    ).toBe(false);

    expect(
      validateReopenWorkflowInput({
        actorRole: "mentor",
        registrationApproved: true,
        hasPendingRequest: false,
        step: "CAT2",
        reason: "CAT 2 revaluation approved by HOD",
      })
    ).toEqual({
      ok: true,
      step: "CAT2",
      reason: "CAT 2 revaluation approved by HOD",
    });
  });

  it("enforces role boundaries: Assigned Mentor & Admin allowed, Unassigned Mentor & Student blocked", () => {
    expect(
      validateReopenWorkflowInput({
        actorRole: "student",
        registrationApproved: true,
        hasPendingRequest: false,
        step: "CAT1",
        reason: "Student self reopen attempt",
      }).ok
    ).toBe(false);

    const engineForMentor = buildFinalizedEngine();
    expect(() =>
      engineForMentor.reopenStep({
        actorId: "stu-1",
        actorRole: "student",
        step: "CAT1",
        reason: "Student self reopen attempt",
      })
    ).toThrow(/Students cannot/i);

    expect(() =>
      engineForMentor.reopenStep({
        actorId: "men-other",
        actorRole: "mentor",
        step: "CAT1",
        reason: "Unassigned mentor attempt",
      })
    ).toThrow(/assigned students/i);

    // Assigned Mentor succeeds
    const mentorRes = engineForMentor.reopenStep({
      actorId: "men-1",
      actorRole: "mentor",
      step: "CAT2",
      reason: "CAT 2 revaluation marks update",
    });
    expect(mentorRes).toEqual({ reopenedStep: "CAT2", reopenedCount: 1 });
    const afterMentor = engineForMentor.getState();
    expect(afterMentor.workflow.cat1Saved).toBe(true);
    expect(afterMentor.workflow.cat2Saved).toBe(false);
    expect(afterMentor.workflow.cat3Saved).toBe(false);
    expect(afterMentor.workflow.approvedSgiRecord?.isCurrent).toBe(false);
    expect(afterMentor.workflow.approvedSgiRecord?.gradeLabel).toBe("INVALIDATED");
    expect(afterMentor.workflow.historicalAcademics?.length).toBe(1);
    expect(afterMentor.requests.filter((r) => r.status === "APPROVED").length).toBe(4);
    expect(afterMentor.auditLogs.some((a) => a.action === "REOPEN_SEMESTER_WORKFLOW")).toBe(true);

    // Authorized Admin succeeds even when actorId !== assignedMentorId
    const engineForAdmin = buildFinalizedEngine();
    const adminRes = engineForAdmin.reopenStep({
      actorId: "admin-1",
      actorRole: "admin",
      step: "FINAL_CA_GRADES",
      reason: "Controller of Examinations CA moderation",
    });
    expect(adminRes).toEqual({ reopenedStep: "FINAL_CA_GRADES", reopenedCount: 1 });
    const afterAdmin = engineForAdmin.getState();
    expect(afterAdmin.workflow.verificationApproved).toBe(true);
    expect(afterAdmin.workflow.finalCaApproved).toBe(false);
    expect(afterAdmin.workflow.sgiApproved).toBe(false);
  });

  it("preserves historical approvals & snapshots while hiding invalidated SGI as current verified result", () => {
    const invalidatedWorkflow = mapManageableWorkflowRow({
      wfRow: {
        id: "wf-invalidated",
        student_id: "stu-1",
        roll_no: "22CS048",
        academic_year_label: "2026–2027",
        semester_no: 5,
        department: "CSE",
        batch_no: "2022–2026",
        year_label: "III Year",
        section: "A",
        assigned_mentor_id: "men-1",
        assigned_mentor_code: "MTR-CSE-014",
        workflow_status: "ACTIVE",
        registration_approved: true,
        cat1_saved: true,
        cat2_saved: false,
        cat3_saved: false,
        credit_subjects_submitted: false,
        credit_subjects_approved: false,
        verification_submitted: false,
        verification_approved: false,
        final_ca_submitted: false,
        final_ca_approved: false,
        sgi_submitted: false,
        sgi_approved: false,
        reopened_count: 1,
        last_reopened_reason: "CAT 2 revaluation adjustment",
        last_reopened_at: "2026-12-08T12:00:00Z",
        updated_at: "2026-12-08T12:00:00Z",
      },
      profile: {
        id: "stu-1",
        identifier: "22CS048",
        reg_no: "221401048",
        name: "Aarav Karthik",
        department: "CSE",
        batch_no: "2022–2026",
        assigned_mentor_id: "men-1",
        assigned_mentor_code: "MTR-CSE-014",
      },
      requestRows: [
        {
          id: "req-prev-sgi",
          workflow_id: "wf-invalidated",
          student_id: "stu-1",
          semester_no: 5,
          approval_type: "SGI_CALCULATION",
          status: "APPROVED",
          created_at: "2026-12-01T10:00:00Z",
          reviewed_at: "2026-12-01T12:00:00Z",
          reviewed_by_id: "men-1",
          reviewer_role: "mentor",
          reviewer_remarks: "Verified prior cycle",
          payload: { submission_version: 5 },
        },
      ],
      academicRow: {
        student_id: "stu-1",
        semester_no: 5,
        final_sgi: 0,
        sgi_grade: "INVALIDATED",
        approval_status: "REJECTED",
        is_current: false,
        invalidated_at: "2026-12-08T12:00:00Z",
        historical_snapshots: [
          {
            archived_at: "2026-12-08T12:00:00Z",
            reopened_step: "CAT2",
            reopened_count: 1,
            reason: "CAT 2 revaluation adjustment",
            approval_status: "VERIFIED",
            finalized_at: "2026-12-01T12:00:00Z",
            rule_version: 1,
            final_sgi: 8.91,
            sgi_grade: "A+ (Outstanding)",
          },
        ],
      },
    });

    expect(invalidatedWorkflow.academics?.verifiedFinalSgi).toBeNull();
    expect(invalidatedWorkflow.academics?.isCurrent).toBe(false);
    expect(invalidatedWorkflow.academics?.historicalSnapshots.length).toBe(1);
    expect(invalidatedWorkflow.academics?.historicalSnapshots[0].finalSgi).toBe(8.91);
    expect(invalidatedWorkflow.approvalHistory.length).toBe(1);
    expect(getWorkflowDisplayState(invalidatedWorkflow)).toEqual({
      key: "reopened",
      label: "Reopened (1)",
      variant: "destructive",
    });
  });

  it("renders ReopenWorkflowDialog cleanly with all required metadata, step options & warning", () => {
    const wf = createFinalizedSampleWorkflow();
    const html = renderToStaticMarkup(
      React.createElement(ReopenWorkflowDialog, {
        open: true,
        onOpenChange: () => {},
        workflow: wf,
        actorRole: "mentor",
      })
    );

    expect(html).toContain("Reopen Workflow Step");
    expect(html).toContain("Aarav Karthik");
    expect(html).toContain("22CS048");
    expect(html).toContain("Sem 5");
    expect(html).toContain("2026–2027");
    expect(html).toContain("Finalized");
    expect(html).toContain("CAT1");
    expect(html).toContain("CAT2");
    expect(html).toContain("CAT3");
    expect(html).toContain("CREDIT_SUBJECTS");
    expect(html).toContain("VERIFICATION");
    expect(html).toContain("FINAL_CA_GRADES");
    expect(html).toContain("SGI_CALCULATION");
    expect(html).toContain("Downstream Invalidation Warning");
    expect(html).toContain("Mandatory Audit Reason");
    expect(html).toContain("Review &amp; Confirm Reopen");
  });

  it("verifies RPC wiring, Mentor/Admin integration, reload triggers, audit log filter & Student exclusion", () => {
    const dialogTsx = fs.readFileSync(REOPEN_DIALOG_PATH, "utf8");
    const controlListTsx = fs.readFileSync(WORKFLOW_CONTROL_LIST_PATH, "utf8");
    const mentorTsx = fs.readFileSync(MENTOR_APPROVALS_PATH, "utf8");
    const adminAcadTsx = fs.readFileSync(ADMIN_ACADEMICS_PATH, "utf8");
    const adminUsersTsx = fs.readFileSync(ADMIN_USERS_PATH, "utf8");
    const auditLogsTsx = fs.readFileSync(ADMIN_AUDIT_LOGS_PATH, "utf8");
    const studentSemTsx = fs.readFileSync(STUDENT_SEM_DETAIL_PATH, "utf8");
    const appTsx = fs.readFileSync(APP_TSX_PATH, "utf8");
    const workflowServiceTs = fs.readFileSync(WORKFLOW_SERVICE_PATH, "utf8");
    const sql0014 = fs.readFileSync(MIGRATION_0014_PATH, "utf8");

    // Reopen dialog calls live RPC only (no direct table writes & no mock reopening)
    expect(dialogTsx).toContain("supabaseSemesterWorkflowApi.reopenStep");
    expect(dialogTsx).not.toContain('.from("student_semester_workflows").update');
    expect(dialogTsx).not.toContain("[Local Preview]");
    expect(dialogTsx).not.toContain("[Mock Preview]");
    expect(dialogTsx).toContain("Confirm Reopen Execution Summary");

    // Live RPC maps strictly to reopen_student_semester_step
    expect(workflowServiceTs).toContain('client.rpc("reopen_student_semester_step"');
    expect(sql0014).toContain("CREATE OR REPLACE FUNCTION public.reopen_student_semester_step");

    // Mentor & Admin pages integrate ReopenWorkflowDialog and reload state upon success
    expect(mentorTsx).toContain("ReopenWorkflowDialog");
    expect(mentorTsx).toContain("StudentWorkflowControlList");
    expect(mentorTsx).toContain("supabaseSemesterWorkflowApi.fetchManageableWorkflows");
    expect(mentorTsx).toContain("await reload()");
    expect(adminAcadTsx).toContain("ReopenWorkflowDialog");
    expect(adminAcadTsx).toContain("StudentWorkflowControlList");
    expect(adminAcadTsx).toContain("await loadConfig()");
    expect(adminUsersTsx).toContain("ReopenWorkflowDialog");
    expect(adminUsersTsx).toContain("handleOpenInspect360(inspectStudent)");

    // Shared list shows preserved approval & snapshot history
    expect(controlListTsx).toContain("Preserved Approval Requests");
    expect(controlListTsx).toContain("Archived SGI Snapshots");

    // Audit Logs expose SEMESTER_WORKFLOW filter matching REOPEN_SEMESTER_WORKFLOW audit entries
    expect(auditLogsTsx).toContain('"SEMESTER_WORKFLOW"');

    // Students remain blocked from Mentor/Admin routes and have zero reopen controls in SemesterDetailPage
    expect(appTsx).toContain('<Route path="/mentor/approvals" element={<MentorRoute');
    expect(appTsx).toContain('<Route path="/admin/academics" element={<AdminRoute');
    expect(appTsx).toContain('<Route path="/admin/users" element={<AdminRoute');
    expect(studentSemTsx).not.toContain("ReopenWorkflowDialog");
    expect(studentSemTsx).not.toContain("reopenStep");
  });

  it("refreshes preserved verification & Final CA snapshot hashes on FINAL_CA_GRADES and SGI_CALCULATION reopens", () => {
    const engineFinalCa = buildFinalizedEngine();
    const reopenCaRes = engineFinalCa.reopenStep({
      actorId: "admin-1",
      actorRole: "admin",
      step: "FINAL_CA_GRADES",
      reason: "Legacy grade entry for old semester",
    });
    expect(reopenCaRes).toEqual({ reopenedStep: "FINAL_CA_GRADES", reopenedCount: 1 });
    expect(engineFinalCa.getState().workflow.verificationApproved).toBe(true);
    expect(engineFinalCa.getState().workflow.verifiedSnapshotHash).toBeTruthy();

    const activeSubs = engineFinalCa
      .getState()
      .subjects.filter((s) => s.creditStatus === "ACTIVE");
    const caReq = engineFinalCa.submitFinalCaAndGrades({
      actorId: "stu-1",
      entries: activeSubs.map((s) => ({
        subjectRecordId: s.id,
        finalCaMarks: 88,
        grade: "A+",
      })),
    });
    expect(caReq.approvalType).toBe("FINAL_CA_GRADES");

    engineFinalCa.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: caReq.id,
      decision: "APPROVE",
    });
    expect(engineFinalCa.getState().workflow.finalCaApproved).toBe(true);

    // Reopening SGI_CALCULATION preserves Verification & Final CA approvals with synced hashes
    const reopenSgiRes = engineFinalCa.reopenStep({
      actorId: "men-1",
      actorRole: "mentor",
      step: "SGI_CALCULATION",
      reason: "Update project counts for SGI",
    });
    expect(reopenSgiRes).toEqual({ reopenedStep: "SGI_CALCULATION", reopenedCount: 2 });
    const sgiReq = engineFinalCa.submitSgiCalculation({
      actorId: "stu-1",
      gpa: 8.6,
      prevGpa: 8.2,
      cgpa: 8.5,
      attendancePct: 92,
      miniProjects: 1,
      mainProjects: 1,
    });
    expect(sgiReq.approvalType).toBe("SGI_CALCULATION");
    engineFinalCa.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: sgiReq.id,
      decision: "APPROVE",
    });
    expect(engineFinalCa.getState().workflow.status).toBe("FINALIZED");
  });
});
