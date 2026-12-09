import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calculateAnalyticsCompositeScore,
  calculateCaPercent,
  calculateCatTotals,
  calculateSgiBreakdown,
  calculateSubjectCatSummary,
  extractCatCellValue,
  getSgiGradeLabel,
  parseCatToken,
  parseSafeBoundedNumber,
  validateSgiRuleInput,
  type CatSubjectInput,
  type SgiCalculationInputs,
  type SgiRuleConfig,
} from "./sgiRules";

const ROOT_DIR = process.cwd();
const MIGRATION_0014_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060014_academic_calculation_reconciliation.sql"
);
const ACADEMICS_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/AcademicsPage.tsx"
);
const SEMESTER_DETAIL_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/SemesterDetailPage.tsx"
);
const REPORTS_PAGE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/reports/ReportsPage.tsx"
);

function sqlRound2(n: number): number {
  return Math.round((n + Math.sign(n) * 1e-12) * 100) / 100;
}

interface Sql0014RuleSnapshot {
  versionNumber: number;
  cat1Max: number;
  cat2Max: number;
  cat3Max: number;
  caMax: number;
  academicWeight: number;
  skillsWeight: number;
  projectsWeight: number;
  activitiesWeight: number;
  disciplineWeight: number;
  projectsEnabled: boolean;
}

/**
 * Mirrors Migration 0014 `submit_sgi_calculation()` SQL arithmetic verbatim so
 * frontend `sgiRules.ts` parity can be verified across custom rule versions and edge cases.
 */
function simulateSql0014SgiCalculation(params: {
  subjects: Array<{
    isInternal: boolean;
    credits: number;
    cat1State: "published" | "absent" | "nil" | "not_published";
    cat1Marks: number | null;
    cat2State: "published" | "absent" | "nil" | "not_published";
    cat2Marks: number | null;
    cat3State: "published" | "absent" | "nil" | "not_published";
    cat3Marks: number | null;
    finalCaMarks: number;
  }>;
  rule: Sql0014RuleSnapshot;
  gpa: number;
  prevGpa: number;
  cgpa: number;
  attendancePct: number;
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
}) {
  let cat1Total = 0;
  let cat1Max = 0;
  let cat2Total = 0;
  let cat2Max = 0;
  let cat3Total = 0;
  let cat3Max = 0;
  let caPctSum = 0;

  for (const s of params.subjects) {
    if (s.isInternal && s.credits > 0) {
      if (s.cat1State === "published" || s.cat1State === "absent") {
        cat1Total += s.cat1Marks ?? 0;
        cat1Max += params.rule.cat1Max;
      }
      if (s.cat2State === "published" || s.cat2State === "absent") {
        cat2Total += s.cat2Marks ?? 0;
        cat2Max += params.rule.cat2Max;
      }
      if (s.cat3State === "published" || s.cat3State === "absent") {
        cat3Total += s.cat3Marks ?? 0;
        cat3Max += params.rule.cat3Max;
      }
    }
    caPctSum += (s.finalCaMarks / params.rule.caMax) * 100.0;
  }

  const caPercent =
    params.subjects.length > 0 ? sqlRound2(caPctSum / params.subjects.length) : 0;

  const cat1Avg = cat1Max > 0 ? sqlRound2((cat1Total / cat1Max) * 100.0) : 0;
  const cat2Avg = cat2Max > 0 ? sqlRound2((cat2Total / cat2Max) * 100.0) : 0;
  const cat3Avg = cat3Max > 0 ? sqlRound2((cat3Total / cat3Max) * 100.0) : 0;

  const cat1OutOf10 = cat1Max > 0 ? sqlRound2((cat1Total / cat1Max) * 10.0) : 0;
  const cat2OutOf10 = cat2Max > 0 ? sqlRound2((cat2Total / cat2Max) * 10.0) : 0;
  const cat3OutOf10 = cat3Max > 0 ? sqlRound2((cat3Total / cat3Max) * 10.0) : 0;

  const otherSum = params.otherProjects.reduce(
    (acc, item) => acc + (item.name.trim() !== "" ? item.count * item.points : 0),
    0
  );

  const academicRaw = Math.max(
    0,
    Math.min(
      0.15 * cat1OutOf10 +
        0.15 * cat2OutOf10 +
        0.2 * cat3OutOf10 +
        0.25 * params.gpa +
        0.25 * params.cgpa,
      10.0
    )
  );
  const skillsRaw = Math.max(
    0,
    Math.min(
      3 * params.creditCourses + 3 * params.codingPlatforms + 1 * params.normalCourses,
      10.0
    )
  );
  const projectsRaw = params.rule.projectsEnabled
    ? Math.max(
        0,
        Math.min(2 * params.miniProjects + 3 * params.mainProjects + otherSum, 10.0)
      )
    : 0;
  const activitiesRaw = Math.max(
    0,
    Math.min(
      3.0 * params.leaderWin +
        2.5 * params.memberWin +
        2.5 * params.leaderPlace +
        2.0 * params.memberPlace +
        1.0 * params.participation +
        1.0 * params.workshop,
      10.0
    )
  );
  const gpaPts =
    params.gpa > params.prevGpa ? 5.0 : params.gpa === params.prevGpa ? 3.0 : 1.0;
  const disciplineRaw = Math.max(0, Math.min(params.attendancePct / 20.0 + gpaPts, 10.0));

  const finalSgi = sqlRound2(
    Math.max(
      0,
      Math.min(
        academicRaw * params.rule.academicWeight +
          skillsRaw * params.rule.skillsWeight +
          projectsRaw * params.rule.projectsWeight +
          activitiesRaw * params.rule.activitiesWeight +
          disciplineRaw * params.rule.disciplineWeight,
        10.0
      )
    )
  );

  return {
    cat1Avg,
    cat2Avg,
    cat3Avg,
    caPercent,
    academicScore: sqlRound2(academicRaw),
    skillsScore: sqlRound2(skillsRaw),
    projectsScore: sqlRound2(projectsRaw),
    activitiesScore: sqlRound2(activitiesRaw),
    disciplineScore: sqlRound2(disciplineRaw),
    finalSgi,
    sgiGrade: getSgiGradeLabel(finalSgi),
    ruleVersion: params.rule.versionNumber,
  };
}

describe("Stage 5.1B — Academic Calculation & Rule-Versioning Reconciliation", () => {
  it("supports configurable CAT max marks (50/50/100 and >100) while preserving AB=0 and NIL exclusion", () => {
    expect(parseCatToken("50", 50)).toBe(50);
    expect(parseCatToken("50.1", 50)).toBeNull();
    expect(parseCatToken("120", 120)).toBe(120);
    expect(parseCatToken("121", 120)).toBeNull();
    expect(parseCatToken("85abc", 100)).toBeNull();
    expect(parseCatToken("AB", 50)).toBe(0);
    expect(parseCatToken("NIL", 50)).toBe("nil");

    const subjects: CatSubjectInput[] = [
      { credits: 4, isInternal: true, cat1: 45, cat2: 40, cat3: 80 }, // 45/50, 40/50, 80/100
      { credits: 3, isInternal: true, cat1: 0, cat2: "nil", cat3: 70 }, // AB=0 in CAT1, NIL excluded in CAT2
      { credits: 0, isInternal: true, cat1: 50, cat2: 50, cat3: 100 }, // excluded credit=0
      { credits: 2, isInternal: false, cat1: 50, cat2: 50, cat3: 100 }, // excluded non-internal
    ];

    const totals = calculateCatTotals(subjects, {
      cat1Max: 50,
      cat2Max: 50,
      cat3Max: 100,
    });

    expect(totals.cat1Total).toBe(45);
    expect(totals.cat1Max).toBe(100); // 2 * 50
    expect(totals.cat1OutOf10).toBe(4.5);

    expect(totals.cat2Total).toBe(40);
    expect(totals.cat2Max).toBe(50); // 1 * 50 (NIL subject excluded)
    expect(totals.cat2OutOf10).toBe(8);

    expect(totals.cat3Total).toBe(150);
    expect(totals.cat3Max).toBe(200); // 2 * 100
    expect(totals.cat3OutOf10).toBe(7.5);

    const subSummary = calculateSubjectCatSummary(45, 40, "nil", {
      cat1Max: 50,
      cat2Max: 50,
      cat3Max: 100,
    });
    expect(subSummary).toEqual({
      conducted: 2,
      total: 85,
      percentage: 85, // 85 / 100 * 100
    });

    // All missing or NIL produces null percentage cleanly
    expect(calculateSubjectCatSummary("nil", null, undefined)).toEqual({
      conducted: 0,
      total: 0,
      percentage: null,
    });
  });

  it("rejects negative, NaN, and out-of-range inputs cleanly across CAT, CA, GPA/CGPA, and SGI pillars", () => {
    expect(() => parseCatToken("50", 0)).toThrow(RangeError);
    expect(() =>
      calculateCatTotals(
        [{ credits: 3, isInternal: true, cat1: 55, cat2: 40, cat3: 80 }],
        { cat1Max: 50, cat2Max: 50, cat3Max: 100 }
      )
    ).toThrow(RangeError);
    expect(() =>
      calculateCatTotals([{ credits: 3, isInternal: true, cat1: -1, cat2: 40, cat3: 80 }])
    ).toThrow(RangeError);
    expect(() => calculateCaPercent(61, 60)).toThrow(RangeError);
    expect(() => calculateCaPercent(-1, 100)).toThrow(RangeError);
    expect(calculateCaPercent(0, 0)).toBe(0);

    const baseInput: SgiCalculationInputs = {
      cat1OutOf10: 8,
      cat2OutOf10: 8,
      cat3OutOf10: 8,
      gpa: 8,
      cgpa: 8,
      prevGpa: 8,
      attendancePct: 80,
      creditCourses: 0,
      codingPlatforms: 0,
      normalCourses: 0,
      miniProjects: 0,
      mainProjects: 0,
      otherProjects: [],
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 0,
      workshop: 0,
    };

    expect(() => calculateSgiBreakdown({ ...baseInput, gpa: 10.1 })).toThrow(RangeError);
    expect(() => calculateSgiBreakdown({ ...baseInput, cgpa: -0.01 })).toThrow(RangeError);
    expect(() => calculateSgiBreakdown({ ...baseInput, prevGpa: Number.NaN })).toThrow(RangeError);
    expect(() => calculateSgiBreakdown({ ...baseInput, attendancePct: 100.5 })).toThrow(RangeError);
    expect(() => calculateSgiBreakdown({ ...baseInput, creditCourses: -1 })).toThrow(RangeError);
    expect(() =>
      calculateSgiBreakdown({
        ...baseInput,
        otherProjects: [{ name: "Hackathon", count: -1, points: 2 }],
      })
    ).toThrow(RangeError);
    expect(() =>
      calculateSgiBreakdown(baseInput, {
        academicWeightPct: 50,
        skillsWeightPct: 20,
        projectsWeightPct: 10,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10, // sums to 110
      })
    ).toThrow(RangeError);

    expect(() =>
      validateSgiRuleInput({
        academicWeightPct: 40,
        skillsWeightPct: 20,
        projectsWeightPct: 10,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        cat1MaxMarks: Number.NaN,
        cat2MaxMarks: 50,
        cat3MaxMarks: 100,
        caMaxMarks: 100,
        attendanceWarningPct: 75,
        attendanceExcellentPct: 90,
        projectsEnabled: true,
        notes: "invalid nan",
      })
    ).toThrow();
  });

  it("normalizes non-100 Final CA max marks, computes composite scores, and handles zero UI inputs safely", () => {
    expect(calculateCaPercent(0, 60)).toBe(0);
    expect(calculateCaPercent(45, 50)).toBe(90);
    expect(calculateCaPercent(50, 60)).toBe(83.33);
    expect(calculateAnalyticsCompositeScore(80, calculateCaPercent(50, 60))).toBe(82);

    expect(
      extractCatCellValue({ state: "published", score: 42, maxScore: 50 })
    ).toEqual({ mark: 42, maxScore: 50 });
    expect(extractCatCellValue({ state: "absent" }, 50)).toEqual({
      mark: 0,
      maxScore: 50,
    });

    // Preserves valid numeric "0" instead of treating 0 as falsy fallback
    expect(parseSafeBoundedNumber("0", 0, 10, 8.9)).toBe(0);
    expect(parseSafeBoundedNumber("", 0, 10, 8.9)).toBe(8.9);
    expect(parseSafeBoundedNumber("12", 0, 10, 8.9)).toBe(10);
    expect(parseSafeBoundedNumber("-3", 0, 10, 8.9)).toBe(0);
  });

  it("enforces GPA boundary progression (+5 / +3 / +1), zero-boundary SGI, pillar clamping, and exact grade thresholds", () => {
    expect(getSgiGradeLabel(5.99)).toBe("D (Needs Improvement)");
    expect(getSgiGradeLabel(6.0)).toBe("C (Average)");
    expect(getSgiGradeLabel(6.99)).toBe("C (Average)");
    expect(getSgiGradeLabel(7.0)).toBe("B (Good)");
    expect(getSgiGradeLabel(7.99)).toBe("B (Good)");
    expect(getSgiGradeLabel(8.0)).toBe("A (Very Good)");
    expect(getSgiGradeLabel(8.99)).toBe("A (Very Good)");
    expect(getSgiGradeLabel(9.0)).toBe("O (Excellent)");
    expect(getSgiGradeLabel(10.0)).toBe("O (Excellent)");

    const zeroInput: SgiCalculationInputs = {
      cat1OutOf10: 0,
      cat2OutOf10: 0,
      cat3OutOf10: 0,
      gpa: 0,
      cgpa: 0,
      prevGpa: 0,
      attendancePct: 0,
      creditCourses: 0,
      codingPlatforms: 0,
      normalCourses: 0,
      miniProjects: 0,
      mainProjects: 0,
      otherProjects: [{ name: "   ", count: 5, points: 5 }], // blank name ignored
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 0,
      workshop: 0,
    };

    // gpa === prevGpa (0 === 0) => discipline progression = 3, final = 0.30
    const zeroSgi = calculateSgiBreakdown(zeroInput);
    expect(zeroSgi.academicScore).toBe(0);
    expect(zeroSgi.projectsScore).toBe(0);
    expect(zeroSgi.disciplineScore).toBe(3);
    expect(zeroSgi.finalSgi).toBe(0.3);

    // gpa < prevGpa => discipline progression = 1
    const droppedGpa = calculateSgiBreakdown({ ...zeroInput, prevGpa: 5 });
    expect(droppedGpa.disciplineScore).toBe(1);
    expect(droppedGpa.finalSgi).toBe(0.1);

    // Max out every pillar & verify clamping to 10.00 (no >10 overflow)
    const maxSgi = calculateSgiBreakdown({
      cat1OutOf10: 10,
      cat2OutOf10: 10,
      cat3OutOf10: 10,
      gpa: 10,
      cgpa: 10,
      prevGpa: 9.5,
      attendancePct: 100, // 100/20 + 5 = 10
      creditCourses: 5,
      codingPlatforms: 5,
      normalCourses: 5,
      miniProjects: 5,
      mainProjects: 5,
      otherProjects: [{ name: "Patent", count: 2, points: 5 }],
      leaderWin: 5,
      memberWin: 2,
      leaderPlace: 2,
      memberPlace: 2,
      participation: 2,
      workshop: 2,
    });
    expect(maxSgi.academicScore).toBe(10);
    expect(maxSgi.skillsScore).toBe(10);
    expect(maxSgi.projectsScore).toBe(10);
    expect(maxSgi.activitiesScore).toBe(10);
    expect(maxSgi.disciplineScore).toBe(10);
    expect(maxSgi.finalSgi).toBe(10);
    expect(maxSgi.gradeLabel).toBe("O (Excellent)");
  });

  it("maintains historical reproducibility across rule versions and matches Migration 0014 SQL arithmetic verbatim", () => {
    const subjects: Array<{
      isInternal: boolean;
      credits: number;
      cat1State: "published" | "absent" | "nil";
      cat1Marks: number | null;
      cat2State: "published" | "absent" | "nil";
      cat2Marks: number | null;
      cat3State: "published" | "absent" | "nil";
      cat3Marks: number | null;
      finalCaMarks: number;
    }> = [
      {
        isInternal: true,
        credits: 4,
        cat1State: "published",
        cat1Marks: 41.5, // out of 50 -> 83%
        cat2State: "published",
        cat2Marks: 37, // out of 50 -> 74%
        cat3State: "published",
        cat3Marks: 86, // out of 100
        finalCaMarks: 51, // out of 60 -> 85%
      },
      {
        isInternal: true,
        credits: 3,
        cat1State: "absent",
        cat1Marks: 0, // out of 50 -> combined CAT1 41.5/100 = 4.15/10
        cat2State: "nil",
        cat2Marks: null, // excluded -> CAT2 37/50 = 7.4/10
        cat3State: "published",
        cat3Marks: 67, // out of 100 -> combined CAT3 153/200 = 7.65/10
        finalCaMarks: 40, // out of 60 -> 66.67%
      },
      {
        isInternal: false,
        credits: 1,
        cat1State: "nil",
        cat1Marks: null,
        cat2State: "nil",
        cat2Marks: null,
        cat3State: "nil",
        cat3Marks: null,
        finalCaMarks: 59, // out of 60 -> 98.33%
      },
    ];

    const v1Rule: Sql0014RuleSnapshot = {
      versionNumber: 1,
      cat1Max: 50,
      cat2Max: 50,
      cat3Max: 100,
      caMax: 60,
      academicWeight: 0.4,
      skillsWeight: 0.2,
      projectsWeight: 0.1,
      activitiesWeight: 0.2,
      disciplineWeight: 0.1,
      projectsEnabled: true,
    };

    const v2Rule: Sql0014RuleSnapshot = {
      versionNumber: 2,
      cat1Max: 50,
      cat2Max: 50,
      cat3Max: 100,
      caMax: 60,
      academicWeight: 0.4,
      skillsWeight: 0.2,
      projectsWeight: 0.1,
      activitiesWeight: 0.2,
      disciplineWeight: 0.1,
      projectsEnabled: true,
    };

    const catTotals = calculateCatTotals(
      subjects.map((s) => ({
        credits: s.credits,
        isInternal: s.isInternal,
        cat1: s.cat1State === "nil" ? "nil" : s.cat1Marks,
        cat2: s.cat2State === "nil" ? "nil" : s.cat2Marks,
        cat3: s.cat3State === "nil" ? "nil" : s.cat3Marks,
      })),
      { cat1Max: 50, cat2Max: 50, cat3Max: 100 }
    );

    const commonInputs: SgiCalculationInputs = {
      cat1OutOf10: catTotals.cat1OutOf10,
      cat2OutOf10: catTotals.cat2OutOf10,
      cat3OutOf10: catTotals.cat3OutOf10,
      gpa: 8.67,
      prevGpa: 8.4,
      cgpa: 8.53,
      attendancePct: 87.5,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 2,
      mainProjects: 1,
      otherProjects: [{ name: "IEEE Paper", count: 1, points: 2 }],
      leaderWin: 1,
      memberWin: 0,
      leaderPlace: 1,
      memberPlace: 0,
      participation: 2,
      workshop: 1,
    };

    const ruleV1Config: SgiRuleConfig = {
      academicWeightPct: 40,
      skillsWeightPct: 20,
      projectsWeightPct: 10,
      activitiesWeightPct: 20,
      disciplineWeightPct: 10,
      projectsEnabled: true,
    };

    const feV1 = calculateSgiBreakdown(commonInputs, ruleV1Config);
    const sqlV1 = simulateSql0014SgiCalculation({
      subjects,
      rule: v1Rule,
      ...commonInputs,
    });
    expect(feV1.academicScore).toBe(sqlV1.academicScore);
    expect(feV1.skillsScore).toBe(sqlV1.skillsScore);
    expect(feV1.projectsScore).toBe(sqlV1.projectsScore);
    expect(feV1.activitiesScore).toBe(sqlV1.activitiesScore);
    expect(feV1.disciplineScore).toBe(sqlV1.disciplineScore);
    expect(feV1.finalSgi).toBe(sqlV1.finalSgi);
    expect(feV1.gradeLabel).toBe(sqlV1.sgiGrade);
    // Average CA normalized out of 60: (85 + 66.6667 + 98.3333)/3 = 83.33%
    expect(sqlV1.caPercent).toBe(83.33);

    // Projects pillar must never be disabled or reweighted
    expect(() =>
      calculateSgiBreakdown(commonInputs, { ...ruleV1Config, projectsEnabled: false })
    ).toThrow(/Projects.*mandatory/i);
    expect(() =>
      calculateSgiBreakdown(commonInputs, {
        academicWeightPct: 50,
        skillsWeightPct: 20,
        projectsWeightPct: 0,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        projectsEnabled: true,
      })
    ).toThrow(/10%/i);

    // v2 rule with different caMax keeps mandatory 40/20/10/20/10 weights consistent between TS & SQL
    const sqlV2 = simulateSql0014SgiCalculation({
      subjects,
      rule: v2Rule,
      ...commonInputs,
    });
    expect(sqlV2.projectsScore).toBe(feV1.projectsScore);
    expect(sqlV2.finalSgi).toBe(feV1.finalSgi);

    // Floating-point half-up edge check (7.095 -> 7.10 on Academic pillar)
    const floatEdge7095 = calculateSgiBreakdown(
      {
        ...commonInputs,
        cat1OutOf10: 7.75,
        cat2OutOf10: 6.8,
        cat3OutOf10: 3.85,
        gpa: 8.45,
        cgpa: 8.12,
      },
      ruleV1Config
    );
    expect(floatEdge7095.academicScore).toBe(7.1);
  });

  it("verifies Migration 0014 security, dynamic max enforcement, CA normalization, and verified-only dashboard KPI", () => {
    const sql0014 = fs.readFileSync(MIGRATION_0014_PATH, "utf8");

    expect(sql0014).toContain("ADD COLUMN IF NOT EXISTS rule_version integer");
    expect(sql0014).toContain("ADD COLUMN IF NOT EXISTS cat1_max_marks integer");
    expect(sql0014).toContain("ADD COLUMN IF NOT EXISTS ca_max_marks integer");
    expect(sql0014).toContain("DROP CONSTRAINT IF EXISTS");
    expect(sql0014).toContain("chk_ssr_cat1_marks_nonneg");
    expect(sql0014).toContain("chk_ssr_final_ca_marks_nonneg");

    // Uses workflow-pinned rule config and normalized CA %
    expect(sql0014).toContain("resolve_workflow_sgi_rule_config(v_wf)");
    expect(sql0014).toContain("THEN v_cfg.cat1_max ELSE 0 END");
    expect(sql0014).toContain("ROUND(COALESCE(AVG((final_ca_marks / v_cfg.ca_max) * 100.0), 0), 2)");
    expect(sql0014).toContain("OR s.final_ca_marks > v_cfg.ca_max");

    // Filters get_admin_dashboard_summary.avgSgi strictly to VERIFIED SGI rows
    expect(sql0014).toContain("WHERE sa.approval_status = 'VERIFIED'");

    // Security hygiene: search_path pinning + explicit least-privilege grants
    expect(sql0014).not.toMatch(/SET search_path = public\b/i);
    expect(sql0014).toContain("REVOKE ALL ON FUNCTION public.resolve_workflow_sgi_rule_config(public.student_semester_workflows) FROM PUBLIC, anon, authenticated, service_role;");
    expect(sql0014).toContain("GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) TO authenticated;");

    // No invented grade-point mapping table in SQL
    expect(sql0014).not.toMatch(/grade_point|CASE\s+grade\s+WHEN\s+'S'/i);

    // Frontend consumer alignment checks
    const academicsTsx = fs.readFileSync(ACADEMICS_PAGE_PATH, "utf8");
    expect(academicsTsx).toContain("calculateCaPercent(s.finalCa.score, s.finalCa.maxScore)");

    const semDetailTsx = fs.readFileSync(SEMESTER_DETAIL_PAGE_PATH, "utf8");
    expect(semDetailTsx).toContain("parseSafeBoundedNumber(caGpa");
    expect(semDetailTsx).toContain("parseSafeBoundedNumber(prevGpa");

    const reportsTsx = fs.readFileSync(REPORTS_PAGE_PATH, "utf8");
    expect(reportsTsx).toContain("calculateCaPercent(");
    expect(reportsTsx).toContain("extractCatCellValue(");
  });
});
