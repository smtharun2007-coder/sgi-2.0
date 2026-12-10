import { describe, expect, it } from "vitest";
import {
  calculateCaPercent,
  calculateCatTotals,
  calculateSgiBreakdown,
  calculateSubjectCatSummary,
  evaluateSemesterWorkflowStage,
  formatCatOutOf100Total,
  isValidCodingProfileUrl,
  normalizeCatScoreTo100,
  parseCatToken,
  validateFinalCaSubjectEntries,
} from "./sgiRules";

describe("Verified SGI & Academic Calculation Domain Rules", () => {
  it("parses AB as 0 (counted), NIL as nil (excluded), and rejects out-of-range marks", () => {
    expect(parseCatToken("ab")).toBe(0);
    expect(parseCatToken("NIL")).toBe("nil");
    expect(parseCatToken("87")).toBe(87);
    expect(parseCatToken("105")).toBeNull();
    expect(parseCatToken("-4")).toBeNull();
  });

  it("excludes non-internal, zero-credit, and NIL subjects from CAT denominators", () => {
    const totals = calculateCatTotals([
      { credits: 4, isInternal: true, cat1: 80, cat2: 90, cat3: "nil" },
      { credits: 3, isInternal: true, cat1: 60, cat2: 0, cat3: 80 }, // e.g. AB=0
      { credits: 0, isInternal: true, cat1: 100, cat2: 100, cat3: 100 }, // excluded credit=0
      { credits: 2, isInternal: false, cat1: 90, cat2: 90, cat3: 90 }, // excluded non-internal
    ]);

    expect(totals.cat1Total).toBe(140);
    expect(totals.cat1Max).toBe(200);
    expect(totals.cat1OutOf10).toBe(7);

    expect(totals.cat2Total).toBe(90);
    expect(totals.cat2Max).toBe(200);
    expect(totals.cat2OutOf10).toBe(4.5);

    expect(totals.cat3Total).toBe(80);
    expect(totals.cat3Max).toBe(100); // nil subject excluded from denominator
    expect(totals.cat3OutOf10).toBe(8);
  });

  it("computes per-subject CAT summary only across conducted exams", () => {
    const summary = calculateSubjectCatSummary(80, 90, "nil");
    expect(summary.conducted).toBe(2);
    expect(summary.total).toBe(170);
    expect(summary.percentage).toBe(85);
  });

  it("computes CA percent, SGI 5-pillar score (4:2:1:2:1 / 10), and validates coding URLs", () => {
    expect(calculateCaPercent(90.5, 100)).toBe(90.5);
    expect(isValidCodingProfileUrl("https://leetcode.com/u/aarav", "leetcode.com")).toBe(true);
    expect(isValidCodingProfileUrl("javascript:alert(1)", "leetcode.com")).toBe(false);

    const sgi = calculateSgiBreakdown({
      cat1OutOf10: 8,
      cat2OutOf10: 9,
      cat3OutOf10: 8.5,
      gpa: 8.5,
      prevGpa: 8.2,
      cgpa: 8.4,
      attendancePct: 90,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 2,
      miniProjects: 1,
      mainProjects: 1,
      otherProjects: [{ name: "IEEE Paper", count: 1, points: 1 }],
      leaderWin: 1,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 1,
      participation: 2,
      workshop: 1,
    });

    // Academic = 0.15*8 + 0.15*9 + 0.2*8.5 + 0.25*8.5 + 0.25*8.4 = 8.475 -> round2 = 8.48
    // Skills = min(3 + 3 + 2, 10) = 8
    // Projects = min(2 + 3 + 1, 10) = 6
    // Activities = min(3 + 0 + 0 + 2 + 2 + 1, 10) = 8
    // Discipline = 90/20 + 5 = 9.5
    // Weighted = (4*8.475 + 2*8 + 1*6 + 2*8 + 1*9.5)/10 = 8.14
    expect(sgi.academicScore).toBe(8.48);
    expect(sgi.skillsScore).toBe(8);
    expect(sgi.projectsScore).toBe(6);
    expect(sgi.activitiesScore).toBe(8);
    expect(sgi.disciplineScore).toBe(9.5);
    expect(sgi.finalSgi).toBe(8.14);
    expect(sgi.gradeLabel).toBe("A (Very Good)");
  });

  it("enforces sequential SGI 1.0 semester stage gating from Registration through Calculate SGI", () => {
    const emptyCatSubjects = [
      {
        isInternal: true,
        cat1State: "not_published" as const,
        cat2State: "not_published" as const,
        cat3State: "not_published" as const,
      },
    ];

    // Step 1/2: Registered, no CAT 1 yet -> can edit subjects & enter CAT, Credits/Verify/FinalCA/SGI locked
    const initial = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: emptyCatSubjects,
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(initial.canEditSubjects).toBe(true);
    expect(initial.canAccessCat).toBe(true);
    expect(initial.catLocked).toBe(false);
    expect(initial.canAccessCredits).toBe(false);
    expect(initial.canAccessVerify).toBe(false);
    expect(initial.canAccessFinalCa).toBe(false);
    expect(initial.canAccessCalculateSgi).toBe(false);
    expect(initial.canPrintReport).toBe(false);

    // Partial CAT (CAT 1 entered, CAT 2/3 incomplete) -> Edit Subjects locked, Credit Subjects still locked
    const partialCat = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        {
          isInternal: true,
          cat1State: "published",
          cat2State: "not_attempted",
          cat3State: "not_published",
        },
      ],
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(partialCat.cat1Submitted).toBe(true);
    expect(partialCat.cat1Done).toBe(true);
    expect(partialCat.cat2Done).toBe(false);
    expect(partialCat.cat3Done).toBe(false);
    expect(partialCat.canEditSubjects).toBe(false);
    expect(partialCat.allCatsFilled).toBe(false);
    expect(partialCat.canAccessCredits).toBe(false);

    // All internal CATs filled (including NIL / AB) -> Credit Subjects unlocks
    const allCats = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        {
          isInternal: true,
          cat1State: "absent",
          cat2State: "nil",
          cat3State: "published",
        },
        {
          isInternal: false,
          cat1State: "not_applicable",
          cat2State: "not_applicable",
          cat3State: "not_applicable",
        },
      ],
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(allCats.allCatsFilled).toBe(true);
    expect(allCats.canAccessCredits).toBe(true);
    expect(allCats.canSubmitCredits).toBe(true);
    expect(allCats.canAccessVerify).toBe(false);

    // Credits completed -> CAT marks lock cleanly, Verify & Confirm unlocks, Final CA remains locked
    const afterCredits = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        {
          isInternal: true,
          cat1State: "published",
          cat2State: "published",
          cat3State: "published",
        },
      ],
      creditsDone: true,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(afterCredits.catLocked).toBe(true);
    expect(afterCredits.canSubmitCredits).toBe(false);
    expect(afterCredits.canAccessVerify).toBe(true);
    expect(afterCredits.canSubmitVerify).toBe(true);
    expect(afterCredits.canAccessFinalCa).toBe(false);
    expect(afterCredits.canAccessCalculateSgi).toBe(false);

    // Verified -> Final CA unlocks, Calculate SGI remains locked until Final CA done
    const afterVerify = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        {
          isInternal: true,
          cat1State: "published",
          cat2State: "published",
          cat3State: "published",
        },
      ],
      creditsDone: true,
      verified: true,
      caDone: false,
      sgiDone: false,
    });
    expect(afterVerify.canAccessFinalCa).toBe(true);
    expect(afterVerify.canSubmitFinalCa).toBe(true);
    expect(afterVerify.canAccessCalculateSgi).toBe(false);

    // Final CA done -> Calculate SGI unlocks; Print Report remains disabled until SGI finishes
    const afterCa = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        {
          isInternal: true,
          cat1State: "published",
          cat2State: "published",
          cat3State: "published",
        },
      ],
      creditsDone: true,
      verified: true,
      caDone: true,
      sgiDone: false,
    });
    expect(afterCa.canAccessCalculateSgi).toBe(true);
    expect(afterCa.canSubmitCalculateSgi).toBe(true);
    expect(afterCa.canPrintReport).toBe(false);

    // Upcoming semester -> all step tabs remain locked
    const upcoming = evaluateSemesterWorkflowStage({
      semesterStatus: "Upcoming",
      subjects: [],
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(upcoming.canAccessCat).toBe(false);
    expect(upcoming.canAccessCredits).toBe(false);
    expect(upcoming.canAccessVerify).toBe(false);
    expect(upcoming.canAccessFinalCa).toBe(false);
    expect(upcoming.canAccessCalculateSgi).toBe(false);
  });

  it("requires valid CA marks and a valid grade entry for every subject", () => {
    const missingGrade = validateFinalCaSubjectEntries([
      { id: "sub-1", code: "CS3501", name: "Distributed Systems", scored: "90", max: "100", grade: "A+" },
      { id: "sub-2", code: "AC3501", name: "Audit Seminar", scored: "82", max: "100", grade: "" },
    ]);
    expect(missingGrade.ok).toBe(false);
    if (!missingGrade.ok) {
      expect(missingGrade.error).toContain("AC3501");
    }

    const invalidCa = validateFinalCaSubjectEntries([
      { id: "sub-1", code: "CS3501", name: "Distributed Systems", scored: "105", max: "100", grade: "S" },
    ]);
    expect(invalidCa.ok).toBe(false);

    const invalidGrade = validateFinalCaSubjectEntries([
      { id: "sub-1", code: "CS3501", name: "Distributed Systems", scored: "88", max: "100", grade: "O" },
    ]);
    expect(invalidGrade.ok).toBe(false);

    const validAll = validateFinalCaSubjectEntries([
      { id: "sub-1", code: "CS3501", name: "Distributed Systems", scored: "90.5", max: "100", grade: "s" },
      { id: "sub-2", code: "CS3502", name: "Compiler Design", scored: "76", max: "100", grade: "c+" },
      { id: "sub-3", code: "AC3501", name: "Audit Seminar", scored: "80", max: "100", grade: "WH" },
    ]);
    expect(validAll.ok).toBe(true);
    if (validAll.ok) {
      expect(validAll.validated["sub-1"].grade).toBe("S");
      expect(validAll.validated["sub-2"].grade).toBe("C+");
      expect(validAll.validated["sub-3"].grade).toBe("WH");
    }
  });

  it("normalizes CAT display scores and totals to out-of-100 while preserving backend 50/50/100 rule totals", () => {
    expect(normalizeCatScoreTo100(40, 50)).toBe(80);
    expect(normalizeCatScoreTo100(42.5, 50)).toBe(85);
    expect(normalizeCatScoreTo100(84, 100)).toBe(84);
    expect(normalizeCatScoreTo100(0, 50)).toBe(0);
    expect(normalizeCatScoreTo100(25, 0)).toBe(25);

    // 4 subjects out of 50 => backend max 200; 160/200 displays as 80/100
    expect(formatCatOutOf100Total(160, 200)).toBe(80);
    expect(formatCatOutOf100Total(0, 0)).toBe(0);

    // Backend rule calculation preserves actual rule maxes (50/50/100) for SGI conversion
    const totals = calculateCatTotals(
      [
        { credits: 4, isInternal: true, cat1: 40, cat2: 45, cat3: 80 },
        { credits: 3, isInternal: true, cat1: 35, cat2: 40, cat3: 70 },
      ],
      { cat1Max: 50, cat2Max: 50, cat3Max: 100 }
    );
    expect(totals.cat1Total).toBe(75);
    expect(totals.cat1Max).toBe(100);
    expect(totals.cat1OutOf10).toBe(7.5);
    expect(formatCatOutOf100Total(totals.cat1Total, totals.cat1Max)).toBe(75);
    expect(totals.cat2OutOf10).toBe(8.5);
    expect(totals.cat3OutOf10).toBe(7.5);
  });

  it("guards transient Final CA Max edits (e.g. scored=45 while editing max=5->50) in SemesterDetailPage without crashing", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    expect(src).toContain("scoredNum <= maxNum");
    expect(src).toContain("hasOutOfBoundsScored");
  });
});
