import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { calculateCaPercent, calculateCatTotals, evaluateSemesterWorkflowStage, parseCatToken, validateFinalCaSubjectEntries } from "./sgiRules";
import {
  createSemesterWorkflowEngine,
  isIsolatedWorkflowPreview,
  mapLiveApprovalQueueRow,
  mapLiveStudentWorkflowBundle,
  type WorkflowSubjectState,
} from "@/services/semesterWorkflowService";

const ROOT_DIR = process.cwd();
const MIGRATION_0014_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060014_academic_calculation_reconciliation.sql"
);
const SEMESTER_DETAIL_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/SemesterDetailPage.tsx"
);
const MENTOR_APPROVALS_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/mentor/approvals/MentorApprovalsPage.tsx"
);
const SGI_GROWTH_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/sgi-growth/SgiGrowthPage.tsx"
);

function buildInitialSubjects(): WorkflowSubjectState[] {
  return [
    {
      id: "sub-1",
      code: "CS3501",
      fullName: "Compiler Design",
      shortName: "Compiler Design",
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
    {
      id: "sub-2",
      code: "CS3502",
      fullName: "Distributed Systems",
      shortName: "Dist Systems",
      subjectType: "Theory",
      credits: 3,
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
    {
      id: "sub-del",
      code: "OE3509",
      fullName: "Legacy Drop Elective",
      shortName: "Legacy Drop",
      subjectType: "Elective",
      credits: 2,
      category: "CORE",
      isInternal: false,
      creditStatus: "ACTIVE",
      cat1State: "not_applicable",
      cat1Marks: null,
      cat2State: "not_applicable",
      cat2Marks: null,
      cat3State: "not_applicable",
      cat3Marks: null,
      finalCaMarks: null,
      grade: null,
    },
  ];
}

function buildEngine() {
  return createSemesterWorkflowEngine({
    workflow: {
      id: "wf-5",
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
        ruleVersion: 2,
        cat1Max: 50,
        cat2Max: 50,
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
    subjects: buildInitialSubjects(),
  });
}

describe("Stage 5.1B — Sequential Semester Workflow & Mentor Approval Gating", () => {
  it("enforces strict CAT1 -> CAT2 -> CAT3 sequence, locks submitted CATs, and blocks skipping Credit Papers or Verification", () => {
    const engine = buildEngine();

    // Skipping CAT1 to submit CAT2 or CAT3 directly fails
    expect(() =>
      engine.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT2",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 40 },
          { subjectRecordId: "sub-2", state: "published", marks: 35 },
        ],
      })
    ).toThrow(/CAT 1 must be submitted and locked/i);

    expect(() =>
      engine.submitCreditSubjects({ actorId: "stu-1", additions: [], deletionIds: [] })
    ).toThrow(/CAT 1, CAT 2, and CAT 3 must all be submitted/i);

    // 1. Submit CAT 1 -> locks CAT 1, unlocks CAT 2
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT1",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 45 },
        { subjectRecordId: "sub-2", state: "absent", marks: 0 },
      ],
    });
    expect(engine.getState().evaluation.cat1Locked).toBe(true);
    expect(engine.getState().evaluation.canAccessCat2).toBe(true);
    expect(engine.getState().evaluation.canAccessCat3).toBe(false);

    // Direct attempt to overwrite locked CAT 1 is rejected
    expect(() =>
      engine.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT1",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 50 },
          { subjectRecordId: "sub-2", state: "published", marks: 45 },
        ],
      })
    ).toThrow(/CAT1 marks are locked after submission/i);

    // Cannot skip CAT 2 -> CAT 3 or Credit Papers
    expect(() =>
      engine.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT3",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 88 },
          { subjectRecordId: "sub-2", state: "published", marks: 76 },
        ],
      })
    ).toThrow(/CAT 1 and CAT 2 must be submitted and locked/i);

    // 2. Submit CAT 2 -> locks CAT 2, unlocks CAT 3
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT2",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 42 },
        { subjectRecordId: "sub-2", state: "nil", marks: null },
      ],
    });
    expect(engine.getState().evaluation.cat2Locked).toBe(true);
    expect(engine.getState().evaluation.canAccessCat3).toBe(true);
    expect(engine.getState().evaluation.canAccessCredits).toBe(false);

    // 3. Submit CAT 3 -> locks CAT 3, unlocks Credit Papers
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT3",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 90 },
        { subjectRecordId: "sub-2", state: "published", marks: 80 },
      ],
    });
    const afterCats = engine.getState();
    expect(afterCats.evaluation.cat3Locked).toBe(true);
    expect(afterCats.evaluation.canAccessCredits).toBe(true);
    expect(afterCats.evaluation.canSubmitCredits).toBe(true);
    expect(afterCats.evaluation.canAccessVerify).toBe(false);

    // Cannot skip Credit Papers to submit Verification or Final CA or SGI
    expect(() => engine.submitVerification({ actorId: "stu-1" })).toThrow(/Credit Papers must be approved/i);
    expect(() =>
      engine.submitFinalCaAndGrades({ actorId: "stu-1", entries: [] })
    ).toThrow(/Verification must be approved/i);
    expect(() =>
      engine.submitSgiCalculation({
        actorId: "stu-1",
        gpa: 8.5,
        prevGpa: 8.2,
        cgpa: 8.4,
        attendancePct: 90,
      })
    ).toThrow(/Verification and Final CA Marks must both be approved/i);
  });

  it("gates Verification until Credit Papers approval, gives Mentor full CAT + credit-paper inspection payload, and rejects stale approvals", () => {
    const engine = buildEngine();
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT1",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 44 },
        { subjectRecordId: "sub-2", state: "published", marks: 39 },
      ],
    });
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT2",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 41 },
        { subjectRecordId: "sub-2", state: "published", marks: 36 },
      ],
    });
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT3",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 88 },
        { subjectRecordId: "sub-2", state: "published", marks: 82 },
      ],
    });

    // Submit Credit Papers (+CS3591 added, -sub-del removed)
    const creditReq = engine.submitCreditSubjects({
      actorId: "stu-1",
      additions: [
        {
          code: "CS3591",
          fullName: "NPTEL Cloud Computing",
          subjectType: "Elective",
          credits: 2,
        },
      ],
      deletionIds: ["sub-del"],
      remarks: "Add NPTEL credit paper and drop elective",
    });

    // Pending credit change MUST NOT be treated as active yet and MUST keep Verification locked
    let state = engine.getState();
    expect(state.evaluation.canAccessVerify).toBe(false);
    expect(state.subjects.find((s) => s.code === "CS3591")?.creditStatus).toBe("PENDING_ADDITION");
    expect(state.subjects.find((s) => s.id === "sub-del")?.creditStatus).toBe("PENDING_DELETION");
    expect(() => engine.submitVerification({ actorId: "stu-1" })).toThrow(/Credit Papers must be approved/i);

    // Student self-approval blocked
    expect(() =>
      engine.decideApproval({
        actorId: "stu-1",
        actorRole: "student",
        requestId: creditReq.id,
        decision: "APPROVE",
      })
    ).toThrow(/Students cannot approve/i);

    // Mentor approves Credit Papers
    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: creditReq.id,
      decision: "APPROVE",
    });

    // Duplicate/concurrent second decision on same request is rejected cleanly
    expect(() =>
      engine.decideApproval({
        actorId: "men-1",
        actorRole: "mentor",
        requestId: creditReq.id,
        decision: "APPROVE",
      })
    ).toThrow(/already been decided/i);

    // Now Verification unlocks; Final CA stays locked
    state = engine.getState();
    expect(state.evaluation.canAccessVerify).toBe(true);
    expect(state.evaluation.canAccessFinalCa).toBe(false);

    const verifReq = engine.submitVerification({ actorId: "stu-1", remarks: "Verify CAT + credits" });
    const payload = verifReq.payload as {
      catMarks: Array<{ code: string; cat1Marks: number | null; cat2Marks: number | null; cat3Marks: number | null }>;
      currentPapers: Array<{ code: string }>;
      requestedAddedPapers: Array<{ code: string }>;
      requestedDeletedPapers: Array<{ code: string }>;
      approvalHistory: Array<{ approvalType: string; status: string }>;
    };

    // Mentor sees complete CAT1-3, current papers, added papers, deleted papers, and history
    expect(payload.catMarks.map((c) => c.code)).toEqual(["CS3501", "CS3502"]);
    expect(payload.catMarks[0].cat1Marks).toBe(44);
    expect(payload.catMarks[0].cat2Marks).toBe(41);
    expect(payload.catMarks[0].cat3Marks).toBe(88);
    expect(payload.currentPapers.map((p) => p.code)).toEqual(["CS3501", "CS3502", "CS3591"]);
    expect(payload.requestedAddedPapers.map((p) => p.code)).toEqual(["CS3591"]);
    expect(payload.requestedDeletedPapers.map((p) => p.code)).toEqual(["OE3509"]);
    expect(payload.approvalHistory.some((h) => h.approvalType === "CREDIT_SUBJECTS" && h.status === "APPROVED")).toBe(true);

    // Stale Verification binding: if underlying data drifts after submission, approval is rejected!
    engine.__unsafeMutateSubjectForTamperTest("sub-1", 49);
    expect(() =>
      engine.decideApproval({
        actorId: "men-1",
        actorRole: "mentor",
        requestId: verifReq.id,
        decision: "APPROVE",
      })
    ).toThrow(/Stale Verification request/i);
  });

  it("enforces Rejection locking, CA -> SGI -> Mentor final approval, SGI approved-inputs-only rule, and Reopen invalidation audit trail", () => {
    const engine = buildEngine();
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT1",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 45 },
        { subjectRecordId: "sub-2", state: "published", marks: 40 },
      ],
    });
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT2",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 40 },
        { subjectRecordId: "sub-2", state: "published", marks: 35 },
      ],
    });
    engine.submitCatMarks({
      actorId: "stu-1",
      slot: "CAT3",
      entries: [
        { subjectRecordId: "sub-1", state: "published", marks: 90 },
        { subjectRecordId: "sub-2", state: "published", marks: 80 },
      ],
    });

    const credReq = engine.submitCreditSubjects({
      actorId: "stu-1",
      additions: [{ code: "CS3599", fullName: "Audit Credit Course", subjectType: "Elective", credits: 2 }],
      deletionIds: ["sub-del"],
    });
    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: credReq.id,
      decision: "APPROVE",
    });

    // Reject Verification once -> must keep Final CA locked, preserve history, allow traceable resubmission
    const verif1 = engine.submitVerification({ actorId: "stu-1" });
    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: verif1.id,
      decision: "REJECT",
      remarks: "Confirm attendance record before approval.",
    });
    expect(engine.getState().evaluation.canAccessFinalCa).toBe(false);
    expect(engine.getState().workflow.lastRejectionReason).toContain("Confirm attendance");

    const verif2 = engine.submitVerification({ actorId: "stu-1", remarks: "Resubmitted after check" });
    expect(verif2.submissionVersion).toBeGreaterThan(verif1.submissionVersion);
    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: verif2.id,
      decision: "APPROVE",
    });

    // CA Marks unlocks after Verification approval; SGI stays locked until CA approval
    expect(engine.getState().evaluation.canAccessFinalCa).toBe(true);
    expect(engine.getState().evaluation.canAccessCalculateSgi).toBe(false);

    const activeSubs = engine.getState().subjects.filter((s) => s.creditStatus === "ACTIVE");
    const caReq = engine.submitFinalCaAndGrades({
      actorId: "stu-1",
      entries: activeSubs.map((s) => ({
        subjectRecordId: s.id,
        finalCaMarks: 88,
        grade: "A+",
      })),
    });
    expect(engine.getState().evaluation.canAccessCalculateSgi).toBe(false); // Still pending Mentor CA approval

    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: caReq.id,
      decision: "APPROVE",
    });
    expect(engine.getState().evaluation.canAccessCalculateSgi).toBe(true);

    // Student submits SGI Calculation -> semester stays ACTIVE until Mentor explicitly approves SGI!
    const sgiReq = engine.submitSgiCalculation({
      actorId: "stu-1",
      gpa: 8.6,
      prevGpa: 8.2,
      cgpa: 8.5,
      attendancePct: 90,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 1,
      leaderWin: 1,
      participation: 2,
    });
    expect(engine.getState().workflow.status).toBe("ACTIVE");
    expect(engine.getState().workflow.approvedSgiRecord?.approvalStatus).toBe("PENDING");
    expect(engine.getState().evaluation.canPrintReport).toBe(false);

    engine.decideApproval({
      actorId: "men-1",
      actorRole: "mentor",
      requestId: sgiReq.id,
      decision: "APPROVE",
    });
    expect(engine.getState().workflow.status).toBe("FINALIZED");
    expect(engine.getState().workflow.approvedSgiRecord?.approvalStatus).toBe("VERIFIED");
    expect(engine.getState().evaluation.canPrintReport).toBe(true);

    // Authorized Reopen of CAT2 unlocks CAT2 & CAT3, keeps CAT1 locked, invalidates downstream approvals & hashes cleanly!
    engine.reopenStep({
      actorId: "men-1",
      actorRole: "mentor",
      step: "CAT2",
      reason: "Official mark re-totaling approved by HOD.",
    });
    const reopened = engine.getState();
    expect(reopened.workflow.status).toBe("ACTIVE");
    expect(reopened.workflow.reopenedCount).toBe(1);
    expect(reopened.workflow.cat1Saved).toBe(true);
    expect(reopened.workflow.cat2Saved).toBe(false);
    expect(reopened.workflow.cat3Saved).toBe(false);
    expect(reopened.workflow.verificationApproved).toBe(false);
    expect(reopened.workflow.finalCaApproved).toBe(false);
    expect(reopened.workflow.sgiApproved).toBe(false);
    expect(reopened.workflow.verifiedSnapshotHash).toBeNull();
    expect(reopened.workflow.finalCaSnapshotHash).toBeNull();
    expect(reopened.workflow.sgiSnapshotHash).toBeNull();
    // Stale academic results MUST NOT remain current after reopen, while historical records remain preserved
    expect(reopened.workflow.approvedSgiRecord?.approvalStatus).toBe("REJECTED");
    expect(reopened.workflow.approvedSgiRecord?.isCurrent).toBe(false);
    expect(reopened.workflow.approvedSgiRecord?.finalSgi).toBe(0);
    expect(reopened.workflow.historicalAcademics?.length).toBeGreaterThan(0);
    expect(reopened.workflow.historicalAcademics?.[0].finalSgi).toBeGreaterThan(0);
    expect(reopened.requests.some((r) => r.id === sgiReq.id && r.status === "APPROVED")).toBe(true);
    expect(reopened.auditLogs.some((a) => a.action === "REOPEN_SEMESTER_WORKFLOW")).toBe(true);
  });

  it("hashes every itemized SGI input, rule/max configuration, handles withdraw & credit reopen cleanup cleanly", () => {
    const engineA = buildEngine();
    for (const eng of [engineA]) {
      eng.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT1",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 0 },
          { subjectRecordId: "sub-2", state: "published", marks: 40 },
        ],
      });
      eng.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT2",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 42 },
          { subjectRecordId: "sub-2", state: "published", marks: 38 },
        ],
      });
      eng.submitCatMarks({
        actorId: "stu-1",
        slot: "CAT3",
        entries: [
          { subjectRecordId: "sub-1", state: "published", marks: 90 },
          { subjectRecordId: "sub-2", state: "published", marks: 85 },
        ],
      });
    }

    // Valid zero CAT1 mark is preserved cleanly
    expect(engineA.getState().subjects.find((s) => s.id === "sub-1")?.cat1Marks).toBe(0);

    const credReq = engineA.submitCreditSubjects({
      actorId: "stu-1",
      additions: [{ code: "CS3592", fullName: "Deep Learning Credit", subjectType: "Elective", credits: 3 }],
      deletionIds: ["sub-del"],
    });
    engineA.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: credReq.id, decision: "APPROVE" });

    const verReq = engineA.submitVerification({ actorId: "stu-1" });
    const verHashRule2 = (verReq.payload as { snapshotHash: string }).snapshotHash;

    // Rule / CAT max / CA max variation changes Verification snapshot hash
    const diffRuleEngine = createSemesterWorkflowEngine({
      workflow: {
        ...buildEngine().getState().workflow,
        cat1Saved: true,
        cat2Saved: true,
        cat3Saved: true,
        creditSubjectsSubmitted: true,
        creditSubjectsApproved: true,
        rule: {
          ruleVersion: 3,
          cat1Max: 100,
          cat2Max: 50,
          cat3Max: 100,
          caMax: 200,
          ruleConfig: {
            academicWeightPct: 40,
            skillsWeightPct: 20,
            projectsWeightPct: 10,
            activitiesWeightPct: 20,
            disciplineWeightPct: 10,
            projectsEnabled: true,
          },
        },
      },
      subjects: engineA.getState().subjects,
    });
    const verReqDiffRule = diffRuleEngine.submitVerification({ actorId: "stu-1" });
    expect((verReqDiffRule.payload as { snapshotHash: string }).snapshotHash).not.toBe(verHashRule2);

    engineA.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: verReq.id, decision: "APPROVE" });

    const activeSubs = engineA.getState().subjects.filter((s) => s.creditStatus === "ACTIVE");
    const caReq = engineA.submitFinalCaAndGrades({
      actorId: "stu-1",
      entries: activeSubs.map((s) => ({ subjectRecordId: s.id, finalCaMarks: 0, grade: "U" })),
    });
    engineA.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: caReq.id, decision: "APPROVE" });

    // Submit SGI, withdraw, resubmit with modified activity count -> hash MUST change & withdraw must clear hash
    const sgi1 = engineA.submitSgiCalculation({
      actorId: "stu-1",
      gpa: 8.5,
      prevGpa: 8.0,
      cgpa: 8.4,
      attendancePct: 88,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 0,
      otherProjects: [{ name: "IEEE Paper", count: 1, points: 2 }],
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 2,
      workshop: 1,
    });
    const payload1 = sgi1.payload as {
      sgiSnapshotHash: string;
      inputs: Record<string, unknown>;
    };
    expect(payload1.inputs.creditCourses).toBe(1);
    expect(payload1.inputs.workshop).toBe(1);
    expect(payload1.inputs.projectsEnabled).toBe(true);

    engineA.withdrawApproval({ actorId: "stu-1", requestId: sgi1.id, reason: "Adjusting workshop count" });
    expect(engineA.getState().workflow.sgiSnapshotHash).toBeNull();
    expect(engineA.getState().workflow.approvedSgiRecord?.isCurrent).toBe(false);

    const sgi2 = engineA.submitSgiCalculation({
      actorId: "stu-1",
      gpa: 8.5,
      prevGpa: 8.0,
      cgpa: 8.4,
      attendancePct: 88,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 0,
      otherProjects: [{ name: "IEEE Paper", count: 1, points: 2 }],
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 2,
      workshop: 2, // Changed activity count!
    });
    expect((sgi2.payload as { sgiSnapshotHash: string }).sgiSnapshotHash).not.toBe(payload1.sgiSnapshotHash);

    // Approve SGI then reopen CREDIT_SUBJECTS -> approved addition removed, deleted core restored, history kept
    engineA.decideApproval({ actorId: "men-1", actorRole: "mentor", requestId: sgi2.id, decision: "APPROVE" });
    engineA.reopenStep({ actorId: "men-1", actorRole: "mentor", step: "CREDIT_SUBJECTS", reason: "Re-evaluating elective credits" });

    const afterCreditReopen = engineA.getState();
    expect(afterCreditReopen.subjects.find((s) => s.code === "CS3592")?.creditStatus).toBe("REMOVED");
    expect(afterCreditReopen.subjects.find((s) => s.id === "sub-del")?.creditStatus).toBe("ACTIVE");
    expect(afterCreditReopen.workflow.creditSubjectsApproved).toBe(false);
    expect(afterCreditReopen.requests.some((r) => r.id === credReq.id && r.status === "APPROVED")).toBe(true);
  });

  it("isolates Mock Preview away from live Supabase & production builds, maps live RPC payloads, and checks numeric edge cases", () => {
    // 1. Production build or live Supabase session MUST disable isolated local preview controls
    expect(isIsolatedWorkflowPreview({ authMode: "supabase" }, true)).toBe(false);
    expect(isIsolatedWorkflowPreview({ authMode: "local_preview" }, false)).toBe(false);
    expect(isIsolatedWorkflowPreview(null, true)).toBe(false);
    expect(isIsolatedWorkflowPreview({ authMode: "local_preview" }, true)).toBe(true);

    // 2. Live Supabase bundle & Mentor queue mapping preserve complete itemized SGI inputs and reopened state
    const bundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: {
        id: "wf-live-5",
        student_id: "stu-live",
        roll_no: "22CS048",
        academic_year_label: "2026-2027",
        semester_no: 5,
        workflow_status: "ACTIVE",
        registration_approved: true,
        credit_subjects_submitted: true,
        credit_subjects_approved: true,
        cat1_saved: true,
        cat2_saved: true,
        cat3_saved: true,
        verification_submitted: true,
        verification_approved: true,
        final_ca_submitted: true,
        final_ca_approved: true,
        sgi_submitted: true,
        sgi_approved: false,
        reopened_count: 1,
        last_reopened_reason: "Check CA scaling",
        rule_version: 2,
        cat1_max_marks: 1500,
        cat2_max_marks: 50,
        cat3_max_marks: 100,
        ca_max_marks: 2500,
      },
      subjectRows: [
        {
          id: "sr-1",
          semester_no: 5,
          code: "CS3501",
          full_name: "Compiler Design",
          subject_type: "Theory",
          credits: 4,
          category: "CORE",
          is_internal: true,
          credit_status: "ACTIVE",
          cat1_state: "published",
          cat1_marks: 1200,
          cat2_state: "published",
          cat2_marks: 45,
          cat3_state: "published",
          cat3_marks: 90,
          final_ca_marks: 2000,
          grade: "A+",
        },
      ],
      requestRows: [],
      ruleRow: null,
      academicRow: {
        cat1_avg: 80,
        cat2_avg: 90,
        cat3_avg: 90,
        ca_percent: 80,
        prev_gpa: 8.2,
        gpa: 8.6,
        cgpa: 8.5,
        attendance_pct: 91,
        academic_score: 8.6,
        skills_score: 7.0,
        projects_score: 5.0,
        activities_score: 6.0,
        discipline_score: 9.55,
        final_sgi: 7.62,
        sgi_grade: "B (Good)",
        approval_status: "PENDING",
        is_current: true,
      },
    });
    expect(bundle.rule.cat1Max).toBe(1500);
    expect(bundle.rule.caMax).toBe(2500);
    expect(bundle.subjects[0].finalCa).toEqual({ state: "published", score: 2000, maxScore: 2500 });

    const profiles = new Map<string, Record<string, unknown>>([
      ["stu-live", { id: "stu-live", identifier: "22CS048", name: "Aarav", department: "CSE", batch_no: "2022" }],
    ]);
    const queueItem = mapLiveApprovalQueueRow(
      {
        id: "req-live-1",
        workflow_id: "wf-live-5",
        student_id: "stu-live",
        semester_no: 5,
        approval_type: "SGI_CALCULATION",
        status: "PENDING",
        created_at: "2026-12-08T10:00:00Z",
        payload: {
          final_sgi: 8.4,
          inputs: { credit_courses: 2, workshop: 3 },
        },
      },
      profiles
    );
    expect(queueItem.typeLabel).toBe("SGI Calculation");
    expect((queueItem.payload.inputs as Record<string, unknown>).credit_courses).toBe(2);

    // 3. Configurable high max marks (> 999.99) & numeric rejections + valid zero in domain helpers
    expect(calculateCaPercent(2000, 2500)).toBe(80);
    expect(
      calculateCatTotals(
        [{ credits: 4, isInternal: true, cat1: 1200, cat2: 0, cat3: 100 }],
        { cat1Max: 1500, cat2Max: 50, cat3Max: 100 }
      ).cat1OutOf10
    ).toBe(8);
    expect(parseCatToken("0", 1500)).toBe(0);
    expect(parseCatToken("NaN", 100)).toBeNull();
    expect(parseCatToken("Infinity", 100)).toBeNull();
    expect(
      validateFinalCaSubjectEntries([
        { id: "1", code: "CS1", name: "Sub", scored: "NaN", max: "100", grade: "A" },
      ]).ok
    ).toBe(false);
    expect(
      validateFinalCaSubjectEntries([
        { id: "1", code: "CS1", name: "Sub", scored: "0", max: "2500", grade: "U" },
      ]).ok
    ).toBe(true);
  });

  it("verifies Migration 0014 hardened SQL helpers, frontend live RPC wiring, and unified SGI branding", () => {
    const sql0014 = fs.readFileSync(MIGRATION_0014_PATH, "utf8");
    const semDetailTsx = fs.readFileSync(SEMESTER_DETAIL_PAGE_PATH, "utf8");
    const mentorApprovalsTsx = fs.readFileSync(MENTOR_APPROVALS_PAGE_PATH, "utf8");
    const sgiGrowthTsx = fs.readFileSync(SGI_GROWTH_PAGE_PATH, "utf8");
    const brandLogoTsx = fs.readFileSync(path.join(ROOT_DIR, "src/components/common/BrandLogo.tsx"), "utf8");
    const loginTsx = fs.readFileSync(path.join(ROOT_DIR, "src/features/auth/LoginPage.tsx"), "utf8");
    const resetTsx = fs.readFileSync(path.join(ROOT_DIR, "src/features/auth/ResetPasswordPage.tsx"), "utf8");

    // Backend SQL checks (static SQL contract verification; live psql unavailable in environment)
    expect(sql0014).toContain("CREATE OR REPLACE FUNCTION public.parse_safe_json_numeric");
    expect(sql0014).toContain("CREATE OR REPLACE FUNCTION public.parse_safe_json_uuid");
    expect(sql0014).toContain("ALTER COLUMN final_ca_marks TYPE numeric(8,2)");
    expect(sql0014).toContain("CREATE OR REPLACE FUNCTION public.withdraw_academic_approval");
    expect(sql0014).toContain("'credit_courses', v_credit_courses");
    expect(sql0014).toContain("'rule_version', v_cfg.rule_version");
    expect(sql0014).toContain("'ca_max_marks', v_cfg.ca_max");
    expect(sql0014).toContain("historical_snapshots = COALESCE(historical_snapshots");

    // Frontend SemesterDetailPage & MentorApprovalsPage strictly isolate local preview and invoke live RPC API
    expect(semDetailTsx).not.toContain("[Mock Preview]");
    expect(semDetailTsx).toContain("isIsolatedWorkflowPreview(session)");
    expect(semDetailTsx).toContain("supabaseSemesterWorkflowApi.fetchStudentSemesterState");
    expect(semDetailTsx).toContain("supabaseSemesterWorkflowApi.saveCatMarks");
    expect(semDetailTsx).toContain("supabaseSemesterWorkflowApi.submitSgiCalculation");
    expect(mentorApprovalsTsx).toContain("isIsolatedWorkflowPreview(session)");
    expect(mentorApprovalsTsx).toContain("supabaseSemesterWorkflowApi.fetchMentorApprovalQueue");
    expect(mentorApprovalsTsx).toContain("supabaseSemesterWorkflowApi.decideApproval");

    // Dashboard, Login & Reset pages use unified /assets/branding/sgi_icon.png
    expect(brandLogoTsx).toContain("/assets/branding/sgi_icon.png");
    expect(loginTsx).toContain("/assets/branding/sgi_icon.png");
    expect(resetTsx).toContain("/assets/branding/sgi_icon.png");
    expect(loginTsx).not.toContain("th-logo-1.jpeg");
    expect(resetTsx).not.toContain("th-logo-1.jpeg");

    // SGI Growth page remains clean of Hackathon / Project contribution containers
    expect(sgiGrowthTsx).not.toContain("Verified Contributions");
    expect(sgiGrowthTsx).not.toContain("data.contributions");
    expect(sgiGrowthTsx).not.toContain("Hackathon");

    // Sequential helper gates CAT2/CAT3 & Credit Papers until prior CAT slots are locked
    const strictPreCat1 = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [{ isInternal: true, cat1State: "not_published", cat2State: "not_published", cat3State: "not_published" }],
      cat1Saved: false,
      cat2Saved: false,
      cat3Saved: false,
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(strictPreCat1.cat1Locked).toBe(false);
    expect(strictPreCat1.cat2Locked).toBe(true);
    expect(strictPreCat1.cat3Locked).toBe(true);
    expect(strictPreCat1.canAccessCredits).toBe(false);
  });

  it("fetchLiveStudentAcademicsOverview queries production student_subject_records schema and mirrors mapLiveStudentWorkflowBundle subject mapping", async () => {
    vi.resetModules();

    let capturedSelect = "";
    let capturedReqSelect = "";
    let capturedReqOrderCol = "";
    const subjectEqCalls: Array<[string, unknown]> = [];
    const subjectNeqCalls: Array<[string, unknown]> = [];

    const subjectRows = [
      {
        id: "sub-core",
        workflow_id: "wf-5",
        semester_no: 5,
        code: "CS3501",
        full_name: "Compiler Design",
        subject_type: "Theory",
        credits: 4,
        category: "CORE",
        is_internal: true,
        credit_status: "ACTIVE",
        cat1_state: "published",
        cat1_marks: 42,
        cat2_state: "absent",
        cat2_marks: null,
        cat3_state: "published",
        cat3_marks: 86,
        final_ca_marks: 88.5,
        grade: "A+",
      },
      {
        id: "sub-lab",
        workflow_id: "wf-5",
        semester_no: 5,
        code: "CS3511",
        full_name: "Compiler Lab",
        subject_type: "Lab",
        credits: 2,
        category: "CORE",
        is_internal: false,
        credit_status: "PENDING_DELETION",
        cat1_state: "not_published",
        cat1_marks: null,
        cat2_state: "not_published",
        cat2_marks: null,
        cat3_state: "not_published",
        cat3_marks: null,
        final_ca_marks: null,
        grade: null,
      },
      {
        id: "sub-credit",
        workflow_id: "wf-5",
        semester_no: 5,
        code: "OE3591",
        full_name: "Cloud Architecture",
        subject_type: "Elective",
        credits: 3,
        category: "CREDIT_ADDITION",
        is_internal: true,
        credit_status: "PENDING_ADDITION",
        cat1_state: "published",
        cat1_marks: 40,
        cat2_state: "nil",
        cat2_marks: null,
        cat3_state: "not_published",
        cat3_marks: null,
        final_ca_marks: "",
        grade: null,
      },
      {
        id: "sub-elective",
        workflow_id: "wf-5",
        semester_no: 5,
        code: "CS3551",
        full_name: "Distributed Systems",
        subject_type: "Elective",
        credits: 3,
        category: "CORE",
        is_internal: true,
        credit_status: "ACTIVE",
        cat1_state: "not_published",
        cat1_marks: null,
        cat2_state: "not_published",
        cat2_marks: null,
        cat3_state: "not_published",
        cat3_marks: null,
        final_ca_marks: 0,
        grade: "B+",
      },
      {
        id: "sub-removed",
        workflow_id: "wf-5",
        semester_no: 5,
        code: "CS3599",
        full_name: "Dropped Subject",
        subject_type: "Theory",
        credits: 3,
        category: "CREDIT_ADDITION",
        is_internal: true,
        credit_status: "REMOVED",
        cat1_state: "published",
        cat1_marks: 20,
        cat2_state: "not_published",
        cat2_marks: null,
        cat3_state: "not_published",
        cat3_marks: null,
        final_ca_marks: 50,
        grade: null,
      },
    ];

    const tableRows: Record<string, any[]> = {
      student_semester_workflows: [
        {
          id: "wf-5",
          academic_year_label: "2026-2027",
          semester_no: 5,
          workflow_status: "ACTIVE",
          registration_approved: true,
          credit_subjects_approved: true,
          verification_approved: true,
          final_ca_approved: true,
          sgi_submitted: false,
          sgi_approved: false,
          cat1_max_marks: 50,
          cat2_max_marks: 50,
          cat3_max_marks: 100,
          ca_max_marks: 100,
          last_reopened_reason: null,
        },
      ],
      student_academics: [
        {
          id: "acad-5",
          semester_no: 5,
          academic_year_label: "2026-2027",
          cat1_avg: 84,
          cat2_avg: 0,
          cat3_avg: 86,
          gpa: 8.8,
          cgpa: 8.7,
          attendance_pct: 92,
          academic_score: 8.6,
          skills_score: 7.5,
          projects_score: 8.0,
          activities_score: 7.0,
          discipline_score: 9.0,
          final_sgi: 8.2,
          sgi_grade: "A+",
          approval_status: "VERIFIED",
          projects_approval_status: "APPROVED",
          is_current: true,
          invalidated_at: null,
          historical_snapshots: [],
        },
      ],
      academic_approval_requests: [
        {
          id: "req-ca-5",
          workflow_id: "wf-5",
          semester_no: 5,
          approval_type: "FINAL_CA_GRADES",
          status: "APPROVED",
          student_remarks: "Final CA submitted",
          reviewer_remarks: "Verified by mentor",
          created_at: "2026-12-08T10:00:00.000Z",
          reviewed_at: "2026-12-08T12:00:00.000Z",
        },
      ],
      sgi_rule_versions: [
        { cat1_max_marks: 50, cat2_max_marks: 50, cat3_max_marks: 100, ca_max_marks: 100 },
      ],
    };

    const makeBuilder = (table: string) => {
      let rows =
        table === "student_subject_records"
          ? [...subjectRows]
          : [...(tableRows[table] ?? [])];
      const builder: any = {
        select: (cols: string) => {
          if (table === "student_subject_records") capturedSelect = cols;
          if (table === "academic_approval_requests") capturedReqSelect = cols;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          if (table === "student_subject_records") {
            subjectEqCalls.push([col, val]);
          }
          return builder;
        },
        neq: (col: string, val: unknown) => {
          if (table === "student_subject_records") {
            subjectNeqCalls.push([col, val]);
            rows = rows.filter((r) => r[col] !== val);
          }
          return builder;
        },
        order: (col: string) => {
          if (table === "academic_approval_requests") capturedReqOrderCol = col;
          return builder;
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (val: { data: any[]; error: null }) => void) =>
          resolve({ data: rows, error: null }),
      };
      return builder;
    };

    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => ({ from: (table: string) => makeBuilder(table) }),
    }));
    vi.doMock("@/services/profileMediaService", () => ({
      fetchLiveStudentAndMentorIdentity: async () => ({
        student: null,
        mentor: { name: "Dr. Karthik", mentorCode: "MTG000" },
      }),
    }));

    try {
      const { fetchLiveStudentAcademicsOverview } = await import("@/services/liveStudentPortalService");
      const overview = await fetchLiveStudentAcademicsOverview({
        userId: "stu-uuid-1",
        role: "student",
        identifier: "25CSR000",
        name: "Student One",
        department: "CSE",
        batch: "2026-2030",
        authMode: "supabase",
      });

      expect(capturedSelect).toBe(
        "id, workflow_id, semester_no, code, full_name, short_name, subject_type, credits, category, is_internal, credit_status, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks, grade"
      );
      expect(capturedReqSelect).toBe(
        "id, workflow_id, semester_no, approval_type, status, student_remarks, reviewer_remarks, created_at, reviewed_at"
      );
      expect(capturedReqOrderCol).toBe("created_at");
      expect(subjectEqCalls).toEqual([["student_id", "stu-uuid-1"]]);
      expect(subjectNeqCalls).toEqual([["credit_status", "REMOVED"]]);

      expect(overview.approvals).toHaveLength(1);
      expect(overview.approvals[0]).toMatchObject({
        type: "FINAL CA GRADES",
        semester: 5,
        status: "approved",
        remarks: "Verified by mentor",
      });
      expect(overview.approvals[0].submittedAt).not.toBe("");

      expect(overview.semesters).toHaveLength(1);
      const subjects = overview.semesters[0].subjects;
      expect(subjects.map((s) => s.code)).toEqual(["CS3501", "CS3551", "OE3591", "CS3511"]);

      expect(subjects[0]).toMatchObject({
        code: "CS3501",
        name: "Compiler Design",
        category: "Core Theory",
        facultyName: "Faculty Assigned",
        cat1: { state: "published", score: 42, maxScore: 50 },
        cat2: { state: "absent" },
        cat3: { state: "published", score: 86, maxScore: 100 },
        finalCa: { state: "published", score: 88.5, maxScore: 100 },
        grade: "A+",
      });
      expect(subjects[1]).toMatchObject({
        code: "CS3551",
        name: "Distributed Systems",
        category: "Professional Elective",
        facultyName: "Faculty Assigned",
        finalCa: { state: "published", score: 0, maxScore: 100 },
        grade: "B+",
      });
      expect(subjects[2]).toMatchObject({
        code: "OE3591",
        name: "Cloud Architecture",
        category: "Open Elective",
        facultyName: "Pending Addition Approval",
        cat2: { state: "nil" },
        finalCa: { state: "not_published" },
        grade: null,
      });
      expect(subjects[3]).toMatchObject({
        code: "CS3511",
        name: "Compiler Lab",
        category: "Lab / Practical",
        facultyName: "Pending Removal Approval",
        finalCa: { state: "not_published" },
        grade: null,
      });
    } finally {
      vi.doUnmock("@/lib/supabase");
      vi.doUnmock("@/services/profileMediaService");
      vi.resetModules();
    }
  });

  it("freezes student workflow edits and includes Migration 0050 DB trigger guards when Admin marks a semester CLOSED or LOCKED", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { evaluateSemesterWorkflowStage } = await import("@/domain/sgiRules");

    for (const lockedStatus of ["CLOSED", "LOCKED"] as const) {
      const stage = evaluateSemesterWorkflowStage({
        semesterStatus: "In Progress",
        adminSemesterStatus: lockedStatus,
        subjects: [
          { isInternal: true, cat1State: "published", cat2State: "not_published", cat3State: "not_published" },
        ],
        cat1Saved: false,
        cat2Saved: false,
        cat3Saved: false,
        creditsDone: false,
        verified: false,
        caDone: false,
        sgiDone: false,
      });

      expect(stage.isReadOnly).toBe(true);
      expect(stage.cat1Locked).toBe(true);
      expect(stage.cat2Locked).toBe(true);
      expect(stage.cat3Locked).toBe(true);
      expect(stage.canEditSubjects).toBe(false);
      expect(stage.canSubmitCat1).toBe(false);
      expect(stage.canSubmitCredits).toBe(false);
      expect(stage.canSubmitVerify).toBe(false);
      expect(stage.canSubmitFinalCa).toBe(false);
      expect(stage.canSubmitCalculateSgi).toBe(false);
    }

    const sql0050 = fs.readFileSync(
      path.resolve("supabase/migrations/202612060050_freeze_closed_locked_semester_workflows.sql"),
      "utf8"
    );
    expect(sql0050).toContain("CREATE OR REPLACE FUNCTION public.assert_sgi_semester_open_for_workflow");
    expect(sql0050).toContain("CREATE OR REPLACE FUNCTION public.lock_own_student_workflow");
    expect(sql0050).toContain("ON public.student_semester_workflows");
    expect(sql0050).toContain("ON public.academic_approval_requests");
    expect(sql0050).toContain("ON public.student_subject_records");
    expect(sql0050).toContain("ON public.student_semester_documents");
  });
});
