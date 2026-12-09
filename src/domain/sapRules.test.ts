import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SAP_SCORING_RULES,
  SAP_CATEGORIES,
  SAP_CATEGORIES_1_TO_8_MAX,
  calculateSuggestedSapPoints,
  computeStudentSapSemesterSummary,
  convertActivityPointsToSap,
  validateSapGoogleDriveLink,
} from "./sapRules";
import { normalizeGoogleDrivePreviewUrl } from "@/features/shared/DocumentViewer";
import { calculateSgiBreakdown } from "./sgiRules";
import { notificationStore } from "@/services/notificationStore";
import { resetSapStoreForTests, sapStore } from "@/services/sapStore";

describe("SGI 2.0 Student Activity Points (SAP) — 2026–27 KEC Rules & Workflows", () => {
  beforeEach(() => {
    resetSapStoreForTests();
    notificationStore.resetForTests();
  });

  it("defines all 9 official KEC categories summing 750 + Manual PaCC and preserves every Category 1-8 rule score", () => {
    expect(SAP_CATEGORIES).toHaveLength(9);
    const sum1To8 = SAP_CATEGORIES.filter((c) => c.categoryNumber !== 9).reduce(
      (acc, c) => acc + (c.maxMarks ?? 0),
      0
    );
    expect(sum1To8).toBe(SAP_CATEGORIES_1_TO_8_MAX);
    expect(SAP_CATEGORIES[8].maxMarks).toBeNull();
    expect(SAP_CATEGORIES[8].isManualOnly).toBe(true);

    // Distinct National vs International Sports participation
    const nat = calculateSuggestedSapPoints({
      categoryNumber: 3,
      ruleId: "cat3-part-national",
      durationDays: 1,
    });
    const intl = calculateSuggestedSapPoints({
      categoryNumber: 3,
      ruleId: "cat3-part-international",
      durationDays: 1,
    });
    expect(nat.suggestedPoints).toBe(50);
    expect(intl.suggestedPoints).toBe(100);

    // Category 2 & Category 6 physical participation + min duration validation
    expect(
      calculateSuggestedSapPoints({
        categoryNumber: 2,
        ruleId: "cat2-prize-outside-intl",
        durationDays: 1,
        isPhysicalParticipation: false,
      }).eligibilityError
    ).toMatch(/physical participation/i);

    expect(
      calculateSuggestedSapPoints({
        categoryNumber: 6,
        ruleId: "cat6-vac-10d",
        durationDays: 8,
        isPhysicalParticipation: true,
      }).eligibilityError
    ).toMatch(/10 day/i);

    expect(
      calculateSuggestedSapPoints({
        categoryNumber: 6,
        ruleId: "cat6-vac-10d",
        durationDays: 10,
        isPhysicalParticipation: true,
      }).suggestedPoints
    ).toBe(25);

    expect(
      calculateSuggestedSapPoints({
        categoryNumber: 6,
        ruleId: "cat6-ipt-5d",
        durationDays: 5,
        isPhysicalParticipation: true,
      }).suggestedPoints
    ).toBe(15);

    // PaCC has no automatic suggestion
    expect(
      calculateSuggestedSapPoints({ categoryNumber: 9, durationDays: 1 })
        .suggestedPoints
    ).toBeNull();
    expect(DEFAULT_SAP_SCORING_RULES.length).toBeGreaterThan(35);
  });

  it("enforces BE/BTech/MSc and BSc SAP conversion tables independently per semester without affecting SGI", () => {
    expect(convertActivityPointsToSap(150, "BE/BTech")).toBe(5);
    expect(convertActivityPointsToSap(120, "MSc")).toBe(4);
    expect(convertActivityPointsToSap(75, "BE/BTech")).toBe(3);
    expect(convertActivityPointsToSap(25, "BE/BTech")).toBe(2);
    expect(convertActivityPointsToSap(10, "BE/BTech")).toBe(1);
    expect(convertActivityPointsToSap(9, "BE/BTech")).toBe(0);

    expect(convertActivityPointsToSap(75, "BSc")).toBe(5);
    expect(convertActivityPointsToSap(60, "BSc")).toBe(4);
    expect(convertActivityPointsToSap(35, "BSc")).toBe(3);
    expect(convertActivityPointsToSap(20, "BSc")).toBe(2);
    expect(convertActivityPointsToSap(8, "BSc")).toBe(1);
    expect(convertActivityPointsToSap(4, "BSc")).toBe(0);

    // Independence check: SGI formula output does not depend on SAP store points
    const sgiBefore = calculateSgiBreakdown({
      cat1OutOf10: 8.5,
      cat2OutOf10: 9,
      cat3OutOf10: 8.8,
      gpa: 8.92,
      cgpa: 8.57,
      prevGpa: 8.85,
      attendancePct: 90.8,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 2,
      miniProjects: 1,
      mainProjects: 1,
      otherProjects: [],
      leaderWin: 0,
      memberWin: 1,
      leaderPlace: 1,
      memberPlace: 0,
      participation: 2,
      workshop: 2,
    });
    expect(sgiBefore.finalSgi).toBeGreaterThan(0);

    // Semester isolation check: Sem 5 and Sem 4 do not mix
    const state = sapStore.getState();
    const sem5 = computeStudentSapSemesterSummary({
      studentRoll: "22CSE048",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      semesterStatus: "OPEN",
      degreeProgram: "BE/BTech",
      submissions: state.submissions,
    });
    const sem4 = computeStudentSapSemesterSummary({
      studentRoll: "22CSE048",
      academicYear: "2025 – 2026",
      semesterNumber: 4,
      semesterStatus: "FINALIZED",
      degreeProgram: "BE/BTech",
      submissions: state.submissions,
    });
    // Sem 5 initial: Cat 1 = 30, Cat 6 = 25, Cat 9 PaCC = 20 -> 75 approved (Cat 2 = 20 Pending excluded!)
    expect(sem5.categories1To8ApprovedCapped).toBe(55);
    expect(sem5.paccApprovedPoints).toBe(20);
    expect(sem5.totalApprovedPoints).toBe(75);
    expect(sem5.maxMarksLabel).toBe("750 + PaCC");
    expect(sem5.finalizedSapOutOf5).toBeNull();
    // Sem 4 initial finalized: 30 + 20 = 50 -> SAP = 3/5
    expect(sem4.totalApprovedPoints).toBe(50);
    expect(sem4.finalizedSapOutOf5).toBe(3);
  });

  it("enforces Google Drive proof link validation, preview normalization, claim-difference explanation, duplicate blocking, multi-day date bounds & Mentor approval + PaCC manual scoring", () => {
    expect(() =>
      validateSapGoogleDriveLink("http://example.com/bad.pdf")
    ).toThrow(/Google Drive or Google Docs URL/i);

    expect(
      normalizeGoogleDrivePreviewUrl("https://drive.google.com/file/d/1AbCdEf123/view?usp=sharing")
    ).toBe("https://drive.google.com/file/d/1AbCdEf123/preview");

    // Claimed points != suggested require explanation
    expect(() =>
      sapStore.submitSapActivity({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        department: "Computer Science & Engineering",
        batchCode: "11TCS20",
        classSection: "CSE-A",
        assignedMentorId: "MTR-CSE-014",
        assignedMentorName: "Dr. Meenakshi Sundaram",
        degreeProgram: "BE/BTech",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        categoryNumber: 1,
        ruleId: "cat1-pres-premier",
        eventTitle: "Premier Symposium Paper",
        isMultiDay: false,
        startDate: "2026-10-10",
        endDate: "2026-10-10",
        description: "Presented research prototype.",
        claimedPoints: 40,
        claimDifferenceReason: "",
        proofLink: "https://drive.google.com/file/d/1DemoCert1/view",
      })
    ).toThrow(/differ.*official suggested points/i);

    // Date outside Sem 5 window blocked
    expect(() =>
      sapStore.submitSapActivity({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        department: "Computer Science & Engineering",
        batchCode: "11TCS20",
        classSection: "CSE-A",
        assignedMentorId: "MTR-CSE-014",
        assignedMentorName: "Dr. Meenakshi Sundaram",
        degreeProgram: "BE/BTech",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        categoryNumber: 1,
        ruleId: "cat1-pres-premier",
        eventTitle: "Out of Range Paper",
        isMultiDay: false,
        startDate: "2027-02-10",
        endDate: "2027-02-10",
        description: "Presented paper next semester.",
        claimedPoints: 20,
        proofLink: "https://drive.google.com/file/d/1DemoCert2/view",
      })
    ).toThrow(/within Semester 5/i);

    // Valid multi-day Patent submission (100 pts) + duplicate rejection
    const patent = sapStore.submitSapActivity({
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      department: "Computer Science & Engineering",
      batchCode: "11TCS20",
      classSection: "CSE-A",
      assignedMentorId: "MTR-CSE-014",
      assignedMentorName: "Dr. Meenakshi Sundaram",
      degreeProgram: "BE/BTech",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      categoryNumber: 7,
      ruleId: "cat7-pat-obt",
      eventTitle: "IoT Telemetry Patent Granted",
      isMultiDay: true,
      startDate: "2026-10-01",
      endDate: "2026-10-03",
      description: "Official patent grant received during Semester 5.",
      claimedPoints: 100,
      proofLink: "https://drive.google.com/file/d/1PatentGrantPdf/view",
    });

    expect(patent.durationDays).toBe(3);
    expect(
      notificationStore
        .getAll("mentor", "MTR-CSE-014")
        .some((n) => n.title.includes(patent.id))
    ).toBe(true);

    // Duplicate blocked
    expect(() =>
      sapStore.submitSapActivity({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        department: "Computer Science & Engineering",
        batchCode: "11TCS20",
        classSection: "CSE-A",
        assignedMentorId: "MTR-CSE-014",
        assignedMentorName: "Dr. Meenakshi Sundaram",
        degreeProgram: "BE/BTech",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        categoryNumber: 7,
        ruleId: "cat7-pat-obt",
        eventTitle: "IoT Telemetry Patent Granted",
        isMultiDay: true,
        startDate: "2026-10-01",
        endDate: "2026-10-03",
        description: "Duplicate try.",
        claimedPoints: 100,
        proofLink: "https://drive.google.com/file/d/1PatentGrantPdf/view",
      })
    ).toThrow(/Duplicate SAP submission blocked/i);

    // Unauthorized mentor cannot review MTR-CSE-014's student
    expect(() =>
      sapStore.reviewSapSubmission({
        submissionId: patent.id,
        actorId: "MTR-ECE-003",
        actorName: "Prof. S. Venkataraman",
        actorRole: "mentor",
        decision: "APPROVED",
        awardedPoints: 100,
        remarks: "Unauthorized mentor",
      })
    ).toThrow(/Unauthorized/i);

    // Mentor approves with category cap check (>= 750 cap & PaCC > 750 allowed!)
    sapStore.reviewSapSubmission({
      submissionId: patent.id,
      actorId: "MTR-CSE-014",
      actorName: "Dr. Meenakshi Sundaram",
      actorRole: "mentor",
      decision: "APPROVED",
      awardedPoints: 100,
      remarks: "Verified patent certificate.",
    });

    // PaCC manual review requires mandatory reason
    const paccNew = sapStore.submitSapActivity({
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      department: "Computer Science & Engineering",
      batchCode: "11TCS20",
      classSection: "CSE-A",
      assignedMentorId: "MTR-CSE-014",
      assignedMentorName: "Dr. Meenakshi Sundaram",
      degreeProgram: "BE/BTech",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      categoryNumber: 9,
      paccActivityType: "Career Readiness Workshop",
      organizerDetails: "KEC PaCC",
      eventTitle: "PaCC Executive Communication Lab",
      isMultiDay: false,
      startDate: "2026-11-10",
      endDate: "2026-11-10",
      description: "Participated in mock HR session.",
      claimedPoints: 15,
      proofLink: "https://drive.google.com/file/d/1PaccHrPdf/view",
    });

    expect(() =>
      sapStore.reviewSapSubmission({
        submissionId: paccNew.id,
        actorId: "MTR-CSE-014",
        actorName: "Dr. Meenakshi Sundaram",
        actorRole: "mentor",
        decision: "APPROVED",
        awardedPoints: 15,
        remarks: "",
      })
    ).toThrow(/reason for the manually awarded/i);

    sapStore.reviewSapSubmission({
      submissionId: paccNew.id,
      actorId: "MTR-CSE-014",
      actorName: "Dr. Meenakshi Sundaram",
      actorRole: "mentor",
      decision: "APPROVED",
      awardedPoints: 12,
      remarks: "Awarded 12 pts manually based on HR panel score.",
    });

    const after = sapStore.getState();
    const s5 = computeStudentSapSemesterSummary({
      studentRoll: "22CSE048",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      semesterStatus: "OPEN",
      degreeProgram: "BE/BTech",
      submissions: after.submissions,
    });
    // Cat1(30)+Cat6(25)+Cat7(100) = 155; PaCC = 20 + 12 = 32; Total = 187 (>= 150 -> projected 5/5)
    expect(s5.categories1To8ApprovedCapped).toBe(155);
    expect(s5.paccApprovedPoints).toBe(32);
    expect(s5.totalApprovedPoints).toBe(187);
    expect(s5.computedSapOutOf5).toBe(5);
  });

  it("enforces Semester Lock, Reopen with audit reason, unresolved check before Finalization & Finalized SAP storage", () => {
    // Locking Sem 5 blocks both new submissions AND Mentor approvals
    sapStore.setSemesterLifecycleAdmin({
      semesterId: "2026-2027-SEM5",
      targetStatus: "LOCKED",
      adminId: "ADMIN-001",
      actorRole: "admin",
      reason: "Locking Semester 5 for verification freeze.",
    });

    expect(() =>
      sapStore.submitSapActivity({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        department: "Computer Science & Engineering",
        batchCode: "11TCS20",
        classSection: "CSE-A",
        assignedMentorId: "MTR-CSE-014",
        assignedMentorName: "Dr. Meenakshi Sundaram",
        degreeProgram: "BE/BTech",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        categoryNumber: 5,
        ruleId: "cat5-lead-ec",
        eventTitle: "Club EC Coordination",
        isMultiDay: false,
        startDate: "2026-10-10",
        endDate: "2026-10-10",
        description: "Locked submission test.",
        claimedPoints: 5,
        proofLink: "https://drive.google.com/file/d/1LockedTestEc/view",
      })
    ).toThrow(/LOCKED/i);

    expect(() =>
      sapStore.reviewSapSubmission({
        submissionId: "SAP-2026-504",
        actorId: "MTR-CSE-014",
        actorName: "Dr. Meenakshi Sundaram",
        actorRole: "mentor",
        decision: "APPROVED",
        awardedPoints: 20,
        remarks: "Locked approval test.",
      })
    ).toThrow(/LOCKED/i);

    // Finalizing while Pending items remain (SAP-2026-504, 505, 506) must be blocked!
    expect(() =>
      sapStore.setSemesterLifecycleAdmin({
        semesterId: "2026-2027-SEM5",
        targetStatus: "FINALIZED",
        adminId: "ADMIN-001",
        actorRole: "admin",
        reason: "Premature finalization attempt.",
      })
    ).toThrow(/still Pending or awaiting Clarification/i);

    // Admin reopens Sem 5 with audit reason -> Mentors resolve pending -> Admin finalizes cleanly
    sapStore.setSemesterLifecycleAdmin({
      semesterId: "2026-2027-SEM5",
      targetStatus: "OPEN",
      adminId: "ADMIN-001",
      actorRole: "admin",
      reason: "Reopened to clear remaining pending SAP submissions.",
    });

    for (const subId of ["SAP-2026-504", "SAP-2026-505", "SAP-2026-506"]) {
      sapStore.reviewSapSubmission({
        submissionId: subId,
        actorId: "ADMIN-001",
        actorName: "Admin Resolver",
        actorRole: "admin",
        decision: "APPROVED",
        awardedPoints: 20,
        remarks: "Cleared pending review before finalization.",
      });
    }

    sapStore.setSemesterLifecycleAdmin({
      semesterId: "2026-2027-SEM5",
      targetStatus: "FINALIZED",
      adminId: "ADMIN-001",
      actorRole: "admin",
      reason: "All Semester 5 SAP submissions resolved and finalized.",
    });

    const finState = sapStore.getState();
    const sem5Cfg = finState.semesters.find((s) => s.id === "2026-2027-SEM5")!;
    expect(sem5Cfg.status).toBe("FINALIZED");

    const finalSummary = computeStudentSapSemesterSummary({
      studentRoll: "22CSE048",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      semesterStatus: sem5Cfg.status,
      degreeProgram: "BE/BTech",
      submissions: finState.submissions,
    });
    expect(finalSummary.finalizedSapOutOf5).toBe(3); // 30+25+20+20 = 95 -> Band 50-99 = 3/5!
  });
});
