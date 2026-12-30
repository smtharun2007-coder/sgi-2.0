/**
 * Verified SGI 1.0 Business Logic & Scoring Formulas.
 *
 * Extracted directly from SGI-OLD-REFERENCE (`calculate_sgi.php`, `cat1_marks.php`,
 * `cat2_marks.php`, `cat3_marks.php`, `final_ca_marks.php`, `analytics.php`, `about.php`,
 * `leap_apply.php`) and separated from UI components for independent verification.
 */

export type CatRawMark = number | "nil" | "NIL" | null | undefined;

export interface CatMaxMarksConfig {
  cat1Max?: number;
  cat2Max?: number;
  cat3Max?: number;
}

export interface CatSubjectInput {
  credits: number;
  isInternal: boolean;
  cat1: CatRawMark;
  cat2: CatRawMark;
  cat3: CatRawMark;
  cat1Max?: number;
  cat2Max?: number;
  cat3Max?: number;
}

export interface SgiRuleConfig {
  /** Pillar weights as percentages (0–100, summing to 100). Defaults to 40/20/10/20/10. */
  academicWeightPct?: number;
  skillsWeightPct?: number;
  projectsWeightPct?: number;
  activitiesWeightPct?: number;
  disciplineWeightPct?: number;
  /** Legacy compatibility flag (Projects is always mandatory at 10% and cannot be disabled). */
  projectsEnabled?: boolean;
}

export interface CatExamTotals {
  cat1Total: number;
  cat1Max: number;
  cat1OutOf10: number;
  cat2Total: number;
  cat2Max: number;
  cat2OutOf10: number;
  cat3Total: number;
  cat3Max: number;
  cat3OutOf10: number;
}

export interface SgiCalculationInputs {
  cat1OutOf10: number;
  cat2OutOf10: number;
  cat3OutOf10: number;
  gpa: number;
  cgpa: number;
  prevGpa: number;
  attendancePct: number;
  // Skills pillar
  creditCourses: number;
  codingPlatforms: number;
  normalCourses: number;
  // Projects pillar
  miniProjects: number;
  mainProjects: number;
  otherProjects: Array<{ name: string; count: number; points: number }>;
  // Activities pillar
  leaderWin: number;
  memberWin: number;
  leaderPlace: number;
  memberPlace: number;
  participation: number;
  workshop: number;
}

export interface SgiCalculationBreakdown {
  academicScore: number;
  skillsScore: number;
  projectsScore: number;
  activitiesScore: number;
  disciplineScore: number;
  finalSgi: number;
  gradeLabel: string;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  // Offset binary float edge cases (e.g. 1.005 * 100 === 100.49999999999999) for half-up parity with SQL ROUND(..., 2)
  const rounded = Math.round((n + Math.sign(n) * 1e-12) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function clampScore10(n: number): number {
  return Math.max(0, Math.min(10, n));
}

function resolvePositiveMax(
  candidate: number | undefined,
  fallback: number,
  label: string
): number {
  const resolved = candidate ?? fallback;
  if (!Number.isFinite(resolved) || resolved <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
  return resolved;
}

function assertBoundedFinite(
  value: number,
  min: number,
  max: number,
  label: string
): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function isNilMark(v: CatRawMark): boolean {
  return typeof v === "string" && v.trim().toLowerCase() === "nil";
}

function readValidCatMark(
  raw: CatRawMark,
  maxMarks: number,
  slotLabel: string
): number | "nil" | null {
  if (raw === null || raw === undefined) return null;
  if (isNilMark(raw)) return "nil";
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > maxMarks) {
    throw new RangeError(`${slotLabel} mark (${raw}) must be between 0 and ${maxMarks}.`);
  }
  return num;
}

/**
 * Parses a CAT input text value (`0-maxMarks`, `AB` -> 0, `NIL` -> "nil").
 */
export function parseCatToken(raw: string, maxMarks = 100): number | "nil" | null {
  resolvePositiveMax(maxMarks, 100, "CAT maximum marks");
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return null;
  if (cleaned === "NIL") return "nil";
  if (cleaned === "AB") return 0;
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0 || num > maxMarks) return null;
  return round2(num);
}

/**
 * Mirrors calculate_sgi.php lines 20-34 with configurable per-exam max marks:
 * - Excludes zero-credit subjects (`credits === 0`) and non-internal subjects.
 * - Excludes 'nil' per CAT exam independently from numerator & denominator.
 */
export function calculateCatTotals(
  subjects: CatSubjectInput[],
  maxConfig?: CatMaxMarksConfig
): CatExamTotals {
  const defaultCat1Max = resolvePositiveMax(maxConfig?.cat1Max, 100, "CAT 1 maximum marks");
  const defaultCat2Max = resolvePositiveMax(maxConfig?.cat2Max, 100, "CAT 2 maximum marks");
  const defaultCat3Max = resolvePositiveMax(maxConfig?.cat3Max, 100, "CAT 3 maximum marks");

  let cat1Total = 0;
  let cat1Max = 0;
  let cat2Total = 0;
  let cat2Max = 0;
  let cat3Total = 0;
  let cat3Max = 0;

  for (const sub of subjects) {
    if (!Number.isFinite(sub.credits) || sub.credits < 0) {
      throw new RangeError("Subject credits cannot be negative.");
    }
    if (!sub.isInternal || sub.credits === 0) continue;

    const slot1Max = resolvePositiveMax(sub.cat1Max, defaultCat1Max, "CAT 1 maximum marks");
    const slot2Max = resolvePositiveMax(sub.cat2Max, defaultCat2Max, "CAT 2 maximum marks");
    const slot3Max = resolvePositiveMax(sub.cat3Max, defaultCat3Max, "CAT 3 maximum marks");

    const v1 = readValidCatMark(sub.cat1, slot1Max, "CAT 1");
    if (v1 !== null && v1 !== "nil") {
      cat1Max += slot1Max;
      cat1Total += v1;
    }

    const v2 = readValidCatMark(sub.cat2, slot2Max, "CAT 2");
    if (v2 !== null && v2 !== "nil") {
      cat2Max += slot2Max;
      cat2Total += v2;
    }

    const v3 = readValidCatMark(sub.cat3, slot3Max, "CAT 3");
    if (v3 !== null && v3 !== "nil") {
      cat3Max += slot3Max;
      cat3Total += v3;
    }
  }

  return {
    cat1Total: round2(cat1Total),
    cat1Max,
    cat1OutOf10: cat1Max > 0 ? round2((cat1Total / cat1Max) * 10) : 0,
    cat2Total: round2(cat2Total),
    cat2Max,
    cat2OutOf10: cat2Max > 0 ? round2((cat2Total / cat2Max) * 10) : 0,
    cat3Total: round2(cat3Total),
    cat3Max,
    cat3OutOf10: cat3Max > 0 ? round2((cat3Total / cat3Max) * 10) : 0,
  };
}

/**
 * Canonical per-subject CAT summary (fixes legacy cat3_marks-only trigger bug).
 */
export function calculateSubjectCatSummary(
  cat1: CatRawMark,
  cat2: CatRawMark,
  cat3: CatRawMark,
  maxConfig?: CatMaxMarksConfig
): { conducted: number; total: number; percentage: number | null } {
  const slots: Array<{ raw: CatRawMark; max: number; label: string }> = [
    { raw: cat1, max: resolvePositiveMax(maxConfig?.cat1Max, 100, "CAT 1 maximum marks"), label: "CAT 1" },
    { raw: cat2, max: resolvePositiveMax(maxConfig?.cat2Max, 100, "CAT 2 maximum marks"), label: "CAT 2" },
    { raw: cat3, max: resolvePositiveMax(maxConfig?.cat3Max, 100, "CAT 3 maximum marks"), label: "CAT 3" },
  ];
  let conducted = 0;
  let total = 0;
  let maxMark = 0;
  for (const slot of slots) {
    const val = readValidCatMark(slot.raw, slot.max, slot.label);
    if (val !== null && val !== "nil") {
      conducted += 1;
      maxMark += slot.max;
      total += val;
    }
  }
  return {
    conducted,
    total: round2(total),
    percentage: maxMark > 0 ? round2((total / maxMark) * 100) : null,
  };
}

export interface MarkCellLike {
  state: string;
  score?: number;
  maxScore?: number;
}

/**
 * Extracts normalized mark value and maxScore from a MarkCellValue-shaped object.
 */
export function extractCatCellValue(
  cell: MarkCellLike,
  fallbackMax = 100
): { mark: CatRawMark; maxScore: number } {
  const maxScore =
    cell.state === "published" && Number.isFinite(cell.maxScore) && (cell.maxScore ?? 0) > 0
      ? Number(cell.maxScore)
      : fallbackMax;

  if (cell.state === "published") {
    return { mark: cell.score ?? null, maxScore };
  }
  if (cell.state === "absent") {
    return { mark: 0, maxScore };
  }
  if (cell.state === "nil") {
    return { mark: "nil", maxScore };
  }
  return { mark: null, maxScore };
}

/**
 * Converts a raw CAT score from its backend rule maximum (e.g. 50) onto a 0–100 display scale.
 * Keeps backend SGI/CA calculation formulas completely untouched.
 */
export function normalizeCatScoreTo100(score: number, maxScore = 100): number {
  if (!Number.isFinite(score)) return 0;
  if (!Number.isFinite(maxScore) || maxScore <= 0) return round2(score);
  return round2((score / maxScore) * 100);
}

/**
 * Converts a multi-subject CAT exam total & max denominator onto a single 0–100 display total.
 */
export function formatCatOutOf100Total(total: number, maxTotal: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(maxTotal) || maxTotal <= 0) return 0;
  return round2((total / maxTotal) * 100);
}

/**
 * Parses a numeric input while preserving valid 0 values and clamping out-of-range
 * UI draft keystrokes safely for live previews.
 */
export function parseSafeBoundedNumber(
  raw: string | number | null | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (raw === null || raw === undefined) return Math.max(min, Math.min(max, fallback));
  const parsed = typeof raw === "number" ? raw : Number.parseFloat(raw.trim());
  if (!Number.isFinite(parsed)) {
    return Math.max(min, Math.min(max, fallback));
  }
  return Math.max(min, Math.min(max, parsed));
}

/**
 * Mirrors final_ca_marks.php line 45.
 */
export function calculateCaPercent(scored: number, max: number): number {
  if (!Number.isFinite(max) || max <= 0) return 0;
  assertBoundedFinite(scored, 0, max, "Final CA scored marks");
  return round2((scored / max) * 100);
}

/**
 * Exact implementation of calculate_sgi.php lines 60-97 & 123-128 with bounded 0-10 validation
 * and optional rule-version pillar weights / projectsEnabled parity with submit_sgi_calculation.
 */
export function calculateSgiBreakdown(
  input: SgiCalculationInputs,
  ruleConfig?: SgiRuleConfig
): SgiCalculationBreakdown {
  const cat1 = assertBoundedFinite(input.cat1OutOf10, 0, 10, "CAT 1 (out of 10)");
  const cat2 = assertBoundedFinite(input.cat2OutOf10, 0, 10, "CAT 2 (out of 10)");
  const cat3 = assertBoundedFinite(input.cat3OutOf10, 0, 10, "CAT 3 (out of 10)");
  const gpa = round2(assertBoundedFinite(input.gpa, 0, 10, "Semester GPA"));
  const cgpa = round2(assertBoundedFinite(input.cgpa, 0, 10, "CGPA"));
  const prevGpa = round2(assertBoundedFinite(input.prevGpa, 0, 10, "Previous GPA"));
  const attendancePct = round2(
    assertBoundedFinite(input.attendancePct, 0, 100, "Attendance %")
  );

  const nonNegCount = (val: number, label: string): number => {
    if (!Number.isFinite(val) || val < 0) {
      throw new RangeError(`${label} must be a non-negative finite number.`);
    }
    return val;
  };

  const creditCourses = nonNegCount(input.creditCourses, "Credit courses");
  const codingPlatforms = nonNegCount(input.codingPlatforms, "Coding platforms");
  const normalCourses = nonNegCount(input.normalCourses, "Normal courses");
  const miniProjects = nonNegCount(input.miniProjects, "Mini projects");
  const mainProjects = nonNegCount(input.mainProjects, "Main projects");
  const leaderWin = nonNegCount(input.leaderWin, "Leader win count");
  const memberWin = nonNegCount(input.memberWin, "Member win count");
  const leaderPlace = nonNegCount(input.leaderPlace, "Leader place count");
  const memberPlace = nonNegCount(input.memberPlace, "Member place count");
  const participation = nonNegCount(input.participation, "Participation count");
  const workshop = nonNegCount(input.workshop, "Workshop count");

  const academicWeightPct = ruleConfig?.academicWeightPct ?? 40;
  const skillsWeightPct = ruleConfig?.skillsWeightPct ?? 20;
  const projectsWeightPct = ruleConfig?.projectsWeightPct ?? 10;
  const activitiesWeightPct = ruleConfig?.activitiesWeightPct ?? 20;
  const disciplineWeightPct = ruleConfig?.disciplineWeightPct ?? 10;

  const weightList = [
    academicWeightPct,
    skillsWeightPct,
    projectsWeightPct,
    activitiesWeightPct,
    disciplineWeightPct,
  ];
  if (weightList.some((w) => !Number.isFinite(w) || w < 0)) {
    throw new RangeError("SGI pillar weights cannot be negative.");
  }
  const weightSum = weightList.reduce((acc, w) => acc + w, 0);
  if (Math.abs(weightSum - 100) > 0.001) {
    throw new RangeError(`SGI pillar weights must total exactly 100% (got ${weightSum}%).`);
  }
  if (ruleConfig?.projectsEnabled === false) {
    throw new RangeError("Projects is a mandatory 10% SGI pillar and cannot be disabled.");
  }
  if (Math.abs(projectsWeightPct - 10) > 0.001) {
    throw new RangeError(
      "Projects pillar weight is mandatory at 10% and cannot be zeroed or redistributed."
    );
  }
  if (
    Math.abs(academicWeightPct - 40) > 0.001 ||
    Math.abs(skillsWeightPct - 20) > 0.001 ||
    Math.abs(activitiesWeightPct - 20) > 0.001 ||
    Math.abs(disciplineWeightPct - 10) > 0.001
  ) {
    throw new RangeError(
      "SGI pillar weights must preserve the mandatory 40/20/10/20/10 institutional distribution."
    );
  }

  const academic = clampScore10(
    0.15 * cat1 + 0.15 * cat2 + 0.2 * cat3 + 0.25 * gpa + 0.25 * cgpa
  );

  const skills = clampScore10(
    3 * creditCourses + 3 * codingPlatforms + 1 * normalCourses
  );

  const otherSum = input.otherProjects.reduce((sum, item) => {
    const count = nonNegCount(item.count, "Custom project count");
    const points = nonNegCount(item.points, "Custom project points");
    return sum + (item.name.trim() ? count * points : 0);
  }, 0);
  const projects = clampScore10(2 * miniProjects + 3 * mainProjects + otherSum);

  const activities = clampScore10(
    3 * leaderWin +
      2.5 * memberWin +
      2.5 * leaderPlace +
      2.0 * memberPlace +
      1 * participation +
      1 * workshop
  );

  const attScore = attendancePct / 20;
  let gpaScore = 1;
  if (gpa > prevGpa) gpaScore = 5;
  else if (gpa === prevGpa) gpaScore = 3;

  const discipline = clampScore10(attScore + gpaScore);

  const finalSgi = clampScore10(
    (academic * academicWeightPct +
      skills * skillsWeightPct +
      projects * projectsWeightPct +
      activities * activitiesWeightPct +
      discipline * disciplineWeightPct) /
      100
  );

  const roundedFinal = round2(finalSgi);
  return {
    academicScore: round2(academic),
    skillsScore: round2(skills),
    projectsScore: round2(projects),
    activitiesScore: round2(activities),
    disciplineScore: round2(discipline),
    finalSgi: roundedFinal,
    gradeLabel: getSgiGradeLabel(roundedFinal),
  };
}

/**
 * Mirrors about.php & academics.php grade scale.
 */
export function getSgiGradeLabel(sgi: number): string {
  if (sgi >= 9.0) return "O (Excellent)";
  if (sgi >= 8.0) return "A (Very Good)";
  if (sgi >= 7.0) return "B (Good)";
  if (sgi >= 6.0) return "C (Average)";
  return "D (Needs Improvement)";
}

/**
 * Mirrors analytics.php composite score: 0.4 * avg_cat + 0.6 * ca_percent.
 */
export function calculateAnalyticsCompositeScore(
  catAvg: number,
  caPercent: number
): number {
  return round2(0.4 * catAvg + 0.6 * caPercent);
}

/**
 * Best / Worst subject ranking composite (out of 100):
 * - Grade Point (0–10 scale -> 0–100 via * 10): 50% weight (= gradePoint * 5)
 * - Avg CAT Marks (% out of 100): 25% weight
 * - Final CA Marks (% out of 100): 25% weight
 */
export function calculateSubjectRankingScore(
  gradePoint: number,
  avgCatPct: number,
  caPercent: number
): number {
  if (
    !Number.isFinite(gradePoint) ||
    !Number.isFinite(avgCatPct) ||
    !Number.isFinite(caPercent)
  ) {
    return 0;
  }
  return round2(gradePoint * 5 + 0.25 * avgCatPct + 0.25 * caPercent);
}

/**
 * Mirrors leap_apply.php validateProfileUrl().
 */
export function isValidCodingProfileUrl(
  url: string,
  expectedDomain: "leetcode.com" | "hackerrank.com"
): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return host === expectedDomain || host.endsWith("." + expectedDomain);
  } catch {
    return false;
  }
}

export interface SgiRuleValidationInput {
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
}

/**
 * Validates SGI pillar weights (must total 100%), exam maximum marks, and attendance thresholds.
 */
export function validateSgiRuleInput(candidate: SgiRuleValidationInput): void {
  const weights = [
    candidate.academicWeightPct,
    candidate.skillsWeightPct,
    candidate.projectsWeightPct,
    candidate.activitiesWeightPct,
    candidate.disciplineWeightPct,
  ];
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    throw new Error("SGI pillar weights cannot be negative.");
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.001) {
    throw new Error(`SGI pillar weights must total exactly 100% (currently ${sum}%).`);
  }
  if (!candidate.projectsEnabled) {
    throw new Error("Projects is a mandatory 10% SGI pillar and cannot be disabled.");
  }
  if (Math.abs(candidate.projectsWeightPct - 10) > 0.001) {
    throw new Error(
      "Projects weight is fixed at 10% and cannot be zeroed or redistributed."
    );
  }
  if (
    Math.abs(candidate.academicWeightPct - 40) > 0.001 ||
    Math.abs(candidate.skillsWeightPct - 20) > 0.001 ||
    Math.abs(candidate.activitiesWeightPct - 20) > 0.001 ||
    Math.abs(candidate.disciplineWeightPct - 10) > 0.001
  ) {
    throw new Error(
      "SGI pillar weights must remain fixed at Academic 40% / Skills 20% / Projects 10% / Activities 20% / Discipline 10%."
    );
  }
  if (
    !Number.isFinite(candidate.cat1MaxMarks) ||
    !Number.isFinite(candidate.cat2MaxMarks) ||
    !Number.isFinite(candidate.cat3MaxMarks) ||
    !Number.isFinite(candidate.caMaxMarks) ||
    candidate.cat1MaxMarks <= 0 ||
    candidate.cat2MaxMarks <= 0 ||
    candidate.cat3MaxMarks <= 0 ||
    candidate.caMaxMarks <= 0
  ) {
    throw new Error("CAT and CA maximum marks must be strictly positive.");
  }
  if (
    !Number.isFinite(candidate.attendanceWarningPct) ||
    !Number.isFinite(candidate.attendanceExcellentPct) ||
    candidate.attendanceWarningPct < 0 ||
    candidate.attendanceWarningPct >= candidate.attendanceExcellentPct ||
    candidate.attendanceExcellentPct > 100
  ) {
    throw new Error("Attendance thresholds must satisfy 0 <= Warning < Excellent <= 100.");
  }
}

export type WorkflowMarkState =
  | "published"
  | "absent"
  | "nil"
  | "not_attempted"
  | "not_applicable"
  | "not_published";

export interface WorkflowSubjectSnapshot {
  isInternal: boolean;
  cat1State: WorkflowMarkState;
  cat2State: WorkflowMarkState;
  cat3State: WorkflowMarkState;
}

export interface SemesterWorkflowInput {
  semesterStatus: "Upcoming" | "In Progress" | "Completed" | "Finalized";
  adminSemesterStatus?: "OPEN" | "CLOSED" | "LOCKED" | null;
  subjects: WorkflowSubjectSnapshot[];
  /** Explicit per-CAT submission locks. When omitted, falls back to legacy cell-fill behavior. */
  cat1Saved?: boolean;
  cat2Saved?: boolean;
  cat3Saved?: boolean;
  creditsSubmitted?: boolean;
  creditsDone: boolean;
  verificationSubmitted?: boolean;
  verified: boolean;
  caSubmitted?: boolean;
  caDone: boolean;
  sgiSubmitted?: boolean;
  sgiDone: boolean;
}

export interface SemesterWorkflowEvaluation {
  isUpcoming: boolean;
  isReadOnly: boolean;
  hasRegisteredSubjects: boolean;
  cat1Submitted: boolean;
  cat1Done: boolean;
  cat2Done: boolean;
  cat3Done: boolean;
  cat1Locked: boolean;
  cat2Locked: boolean;
  cat3Locked: boolean;
  allCatsFilled: boolean;
  canEditSubjects: boolean;
  catLocked: boolean;
  canAccessCat: boolean;
  canAccessCat1: boolean;
  canAccessCat2: boolean;
  canAccessCat3: boolean;
  canSubmitCat1: boolean;
  canSubmitCat2: boolean;
  canSubmitCat3: boolean;
  canAccessCredits: boolean;
  canSubmitCredits: boolean;
  canAccessVerify: boolean;
  canSubmitVerify: boolean;
  canAccessFinalCa: boolean;
  canSubmitFinalCa: boolean;
  canAccessCalculateSgi: boolean;
  canSubmitCalculateSgi: boolean;
  canPrintReport: boolean;
}

export function isCatMarkFilled(state: WorkflowMarkState): boolean {
  return state === "published" || state === "absent" || state === "nil";
}

/**
 * Sequential semester workflow step restrictions:
 *  1. Edit Subjects locks once CAT 1 entry begins or Credits are submitted/approved.
 *  2. CAT 1, CAT 2, and CAT 3 marks execute in strict sequence (`CAT1 -> CAT2 -> CAT3`);
 *     each slot locks upon submission until authorized Mentor/Admin reopen.
 *  3. Credit Subjects unlocks only after all internal CAT 1-3 marks are submitted & locked.
 *  4. Credit Subjects submission freezes pending Mentor approval; Verification unlocks only
 *     after Credit Subjects is approved.
 *  5. Final CA & Docs unlocks only after Verification is approved by Mentor.
 *  6. Calculate SGI unlocks only after Final CA & Grades is approved by Mentor.
 *  7. Print Report unlocks only after SGI Calculation is approved by Mentor.
 */
export function evaluateSemesterWorkflowStage(
  input: SemesterWorkflowInput
): SemesterWorkflowEvaluation {
  const isUpcoming = input.semesterStatus === "Upcoming";
  const isReadOnly =
    input.semesterStatus === "Finalized" ||
    input.semesterStatus === "Completed" ||
    (input.adminSemesterStatus !== undefined &&
      input.adminSemesterStatus !== null &&
      input.adminSemesterStatus !== "OPEN");
  const hasRegisteredSubjects = !isUpcoming && input.subjects.length > 0;
  const internalSubs = input.subjects.filter((s) => s.isInternal);

  const cat1Submitted = internalSubs.some((s) => isCatMarkFilled(s.cat1State));
  const cat1Done =
    hasRegisteredSubjects && internalSubs.every((s) => isCatMarkFilled(s.cat1State));
  const cat2Done =
    hasRegisteredSubjects && internalSubs.every((s) => isCatMarkFilled(s.cat2State));
  const cat3Done =
    hasRegisteredSubjects && internalSubs.every((s) => isCatMarkFilled(s.cat3State));
  const allCatsFilled = cat1Done && cat2Done && cat3Done;

  const hasPerCatLocks =
    input.cat1Saved !== undefined ||
    input.cat2Saved !== undefined ||
    input.cat3Saved !== undefined;
  const cat1Saved = isReadOnly || (hasPerCatLocks ? Boolean(input.cat1Saved) : cat1Done);
  const cat2Saved = isReadOnly || (hasPerCatLocks ? Boolean(input.cat2Saved) : cat2Done);
  const cat3Saved = isReadOnly || (hasPerCatLocks ? Boolean(input.cat3Saved) : cat3Done);

  const creditsSubmitted = Boolean(input.creditsSubmitted);
  const creditsDone = isReadOnly || input.creditsDone;
  const verificationSubmitted = Boolean(input.verificationSubmitted);
  const verified = isReadOnly || input.verified;
  const caSubmitted = Boolean(input.caSubmitted);
  const caDone = isReadOnly || input.caDone;
  const sgiSubmitted = Boolean(input.sgiSubmitted);
  const sgiDone = isReadOnly || input.sgiDone;

  const canEditSubjects =
    hasRegisteredSubjects &&
    !isReadOnly &&
    !cat1Submitted &&
    !Boolean(input.cat1Saved) &&
    !creditsSubmitted &&
    !creditsDone &&
    !verified &&
    !sgiDone;

  const catLocked =
    isReadOnly || creditsSubmitted || creditsDone || verified || sgiDone;

  const canAccessCat = hasRegisteredSubjects;
  const canAccessCat1 = hasRegisteredSubjects;
  const canAccessCat2 =
    hasRegisteredSubjects &&
    (hasPerCatLocks ? cat1Saved || cat2Saved || isReadOnly : true);
  const canAccessCat3 =
    hasRegisteredSubjects &&
    (hasPerCatLocks ? (cat1Saved && cat2Saved) || cat3Saved || isReadOnly : true);

  const cat1Locked = catLocked || (hasPerCatLocks && Boolean(input.cat1Saved));
  const cat2Locked =
    catLocked ||
    (hasPerCatLocks && (!Boolean(input.cat1Saved) || Boolean(input.cat2Saved)));
  const cat3Locked =
    catLocked ||
    (hasPerCatLocks &&
      (!Boolean(input.cat1Saved) || !Boolean(input.cat2Saved) || Boolean(input.cat3Saved)));

  const canSubmitCat1 =
    hasRegisteredSubjects && !cat1Locked && cat1Done;
  const canSubmitCat2 =
    hasRegisteredSubjects && !cat2Locked && cat1Saved && cat2Done;
  const canSubmitCat3 =
    hasRegisteredSubjects && !cat3Locked && cat1Saved && cat2Saved && cat3Done;

  const allCatsLockedOrComplete = hasPerCatLocks
    ? allCatsFilled && Boolean(input.cat1Saved) && Boolean(input.cat2Saved) && Boolean(input.cat3Saved)
    : allCatsFilled;

  const canAccessCredits =
    hasRegisteredSubjects &&
    (allCatsLockedOrComplete || creditsSubmitted || creditsDone || isReadOnly);
  const canSubmitCredits =
    hasRegisteredSubjects &&
    !isReadOnly &&
    allCatsLockedOrComplete &&
    !creditsSubmitted &&
    !creditsDone;

  const canAccessVerify =
    hasRegisteredSubjects && (creditsDone || verified || isReadOnly);
  const canSubmitVerify =
    hasRegisteredSubjects &&
    !isReadOnly &&
    creditsDone &&
    !verificationSubmitted &&
    !verified;

  const canAccessFinalCa =
    hasRegisteredSubjects && (verified || caDone || isReadOnly);
  const canSubmitFinalCa =
    hasRegisteredSubjects &&
    !isReadOnly &&
    verified &&
    !caSubmitted &&
    !caDone;

  const canAccessCalculateSgi =
    hasRegisteredSubjects && ((verified && caDone) || sgiDone || isReadOnly);
  const canSubmitCalculateSgi =
    hasRegisteredSubjects &&
    !isReadOnly &&
    verified &&
    caDone &&
    !sgiSubmitted &&
    !sgiDone;

  const canPrintReport = sgiDone;

  return {
    isUpcoming,
    isReadOnly,
    hasRegisteredSubjects,
    cat1Submitted,
    cat1Done,
    cat2Done,
    cat3Done,
    cat1Locked,
    cat2Locked,
    cat3Locked,
    allCatsFilled,
    canEditSubjects,
    catLocked,
    canAccessCat,
    canAccessCat1,
    canAccessCat2,
    canAccessCat3,
    canSubmitCat1,
    canSubmitCat2,
    canSubmitCat3,
    canAccessCredits,
    canSubmitCredits,
    canAccessVerify,
    canSubmitVerify,
    canAccessFinalCa,
    canSubmitFinalCa,
    canAccessCalculateSgi,
    canSubmitCalculateSgi,
    canPrintReport,
  };
}

export const SUBJECT_GRADE_OPTIONS = [
  "S",
  "A+",
  "A",
  "B+",
  "B",
  "C+",
  "C",
  "U",
  "SC",
  "AB",
  "WH",
  "WC",
] as const;

export type SubjectGradeOption = (typeof SUBJECT_GRADE_OPTIONS)[number];

/**
 * Official institutional Grade Point mapping:
 * S=10, A+=9, A=8, B+=7, B=6.5, C+=6, C=5, U=0, SC=0; AB/WH/WC have no numeric grade point (---).
 */
export const SUBJECT_GRADE_POINTS: Record<SubjectGradeOption, number | null> = {
  S: 10,
  "A+": 9,
  A: 8,
  "B+": 7,
  B: 6.5,
  "C+": 6,
  C: 5,
  U: 0,
  SC: 0,
  AB: null,
  WH: null,
  WC: null,
};

/**
 * Returns the numeric Grade Point for a letter grade, or null when ungraded / AB / WH / WC.
 */
export function getSubjectGradePoint(grade: string | null | undefined): number | null {
  if (!grade) return null;
  const normalized = grade.trim().toUpperCase();
  if (!normalized) return null;
  if (Object.prototype.hasOwnProperty.call(SUBJECT_GRADE_POINTS, normalized)) {
    return SUBJECT_GRADE_POINTS[normalized as SubjectGradeOption];
  }
  return null;
}

export interface CreditPointTotalSummary {
  totalCredits: number;
  gradedCredits: number;
  totalCreditPoints: number;
  gpa: number | null;
}

/**
 * Computes total credits, total (credit * gradePoint), and weighted GPA/CGPA
 * across subjects with numeric grade points.
 */
export function calculateCreditPointTotalSummary(
  rows: ReadonlyArray<{ credits: number; grade: string | null | undefined }>
): CreditPointTotalSummary {
  let totalCredits = 0;
  let gradedCredits = 0;
  let totalCreditPoints = 0;

  for (const row of rows) {
    const cr = Number.isFinite(row.credits) && row.credits >= 0 ? row.credits : 0;
    totalCredits += cr;
    const gp = getSubjectGradePoint(row.grade);
    if (gp !== null) {
      gradedCredits += cr;
      totalCreditPoints += cr * gp;
    }
  }

  const roundedTotalCredits = round2(totalCredits);
  const roundedGradedCredits = round2(gradedCredits);
  const roundedTotalCreditPoints = round2(totalCreditPoints);
  const gpa =
    roundedGradedCredits > 0
      ? round2(roundedTotalCreditPoints / roundedGradedCredits)
      : null;

  return {
    totalCredits: roundedTotalCredits,
    gradedCredits: roundedGradedCredits,
    totalCreditPoints: roundedTotalCreditPoints,
    gpa,
  };
}

export interface FinalCaSubjectEntryInput {
  id: string;
  code: string;
  name: string;
  scored: string;
  max: string;
  grade: string;
}

export interface ValidatedFinalCaSubjectEntry {
  id: string;
  scored: number;
  max: number;
  grade: string;
}

/**
 * Validates that every subject in a semester has valid manual Final CA marks
 * (0 <= scored <= max, max > 0) AND a non-empty valid subject grade entry.
 */
export function validateFinalCaSubjectEntries(
  entries: FinalCaSubjectEntryInput[]
):
  | { ok: true; validated: Record<string, ValidatedFinalCaSubjectEntry> }
  | { ok: false; error: string } {
  const allowedGrades = new Set<string>(SUBJECT_GRADE_OPTIONS);
  const validated: Record<string, ValidatedFinalCaSubjectEntry> = {};

  for (const entry of entries) {
    const scored = Number.parseFloat(entry.scored);
    const max = Number.parseFloat(entry.max);
    if (
      !Number.isFinite(max) ||
      max <= 0 ||
      !Number.isFinite(scored) ||
      scored < 0 ||
      scored > max
    ) {
      return {
        ok: false,
        error: `Enter valid CA marks (0 to Max) for ${entry.code} — ${entry.name}.`,
      };
    }

    const normalizedGrade = entry.grade.trim().toUpperCase();
    if (!normalizedGrade || !allowedGrades.has(normalizedGrade)) {
      return {
        ok: false,
        error: `Select a valid Grade for ${entry.code} — ${entry.name}.`,
      };
    }

    validated[entry.id] = {
      id: entry.id,
      scored,
      max,
      grade: normalizedGrade,
    };
  }

  return { ok: true, validated };
}

export interface SortableSubjectItem {
  isInternal?: boolean | null;
  is_internal?: boolean | null;
  credits?: number | null;
  code?: string | null;
  name?: string | null;
  fullName?: string | null;
  full_name?: string | null;
}

/**
 * Canonical display order for subjects across all portals, modals, attendance summaries, and reports:
 * 1) Internal subjects first (isInternal !== false)
 * 2) Highest credits to lowest credits
 * 3) Subject code A-Z, then subject name A-Z
 */
export function compareSubjectsDefaultOrder(
  a: SortableSubjectItem,
  b: SortableSubjectItem
): number {
  const aRawInt = a.isInternal !== undefined && a.isInternal !== null ? a.isInternal : a.is_internal;
  const bRawInt = b.isInternal !== undefined && b.isInternal !== null ? b.isInternal : b.is_internal;
  const aInt = aRawInt !== false ? 1 : 0;
  const bInt = bRawInt !== false ? 1 : 0;
  if (aInt !== bInt) return bInt - aInt;

  const aCr = Number.isFinite(Number(a.credits)) ? Number(a.credits) : 0;
  const bCr = Number.isFinite(Number(b.credits)) ? Number(b.credits) : 0;
  if (aCr !== bCr) return bCr - aCr;

  const aCode = String(a.code ?? "").trim().toUpperCase();
  const bCode = String(b.code ?? "").trim().toUpperCase();
  const codeCmp = aCode.localeCompare(bCode);
  if (codeCmp !== 0) return codeCmp;

  const aName = String(a.fullName ?? a.full_name ?? a.name ?? "").trim();
  const bName = String(b.fullName ?? b.full_name ?? b.name ?? "").trim();
  return aName.localeCompare(bName);
}

export function sortSubjectsDefaultOrder<T extends SortableSubjectItem>(items: readonly T[]): T[] {
  return [...items].sort(compareSubjectsDefaultOrder);
}
