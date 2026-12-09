import type {
  SapCategoryDefinition,
  SapCategoryNumber,
  SapCategorySummaryRow,
  SapDegreeType,
  SapScoringRuleOption,
  SapSemesterConfig,
  SapSubmission,
  StudentSapSemesterSummary,
} from "@/types/sap";

/**
 * Official 2026-27 Kongu Engineering College (KEC) Student Activity Points (SAP) categories.
 * Categories 1-8 sum to 750 maximum marks; Category 9 (PaCC) is Manual without predefined cap.
 */
export const SAP_CATEGORIES: readonly SapCategoryDefinition[] = [
  {
    categoryNumber: 1,
    title: "Paper / Poster / Project Presentation",
    shortTitle: "Paper / Poster / Project",
    maxMarks: 150,
    isManualOnly: false,
  },
  {
    categoryNumber: 2,
    title: "Techno Managerial Events",
    shortTitle: "Techno Managerial",
    maxMarks: 50,
    isManualOnly: false,
  },
  {
    categoryNumber: 3,
    title: "Sports & Games",
    shortTitle: "Sports & Games",
    maxMarks: 100,
    isManualOnly: false,
  },
  {
    categoryNumber: 4,
    title: "Membership & Social Activities",
    shortTitle: "Membership & Social",
    maxMarks: 100,
    isManualOnly: false,
  },
  {
    categoryNumber: 5,
    title: "Leadership / Organizing Events",
    shortTitle: "Leadership / Organizing",
    maxMarks: 50,
    isManualOnly: false,
  },
  {
    categoryNumber: 6,
    title: "Non-Credit Value Added Courses / IPT",
    shortTitle: "Non-Credit VAC / IPT",
    maxMarks: 50,
    isManualOnly: false,
  },
  {
    categoryNumber: 7,
    title: "Project to Paper / Patent / Product / Copyright",
    shortTitle: "Paper / Patent / Product",
    maxMarks: 100,
    isManualOnly: false,
  },
  {
    categoryNumber: 8,
    title: "GATE / CAT / Govt Exams / Placement / Internship / Entrepreneurship",
    shortTitle: "GATE / Placement / Startup",
    maxMarks: 150,
    isManualOnly: false,
  },
  {
    categoryNumber: 9,
    title: "PaCC (Placement and Career Centre)",
    shortTitle: "PaCC",
    maxMarks: null,
    isManualOnly: true,
  },
] as const;

export const SAP_CATEGORIES_1_TO_8_MAX = 750;

export const PACC_ACTIVITY_TYPES: readonly string[] = [
  "Aptitude & Reasoning Bootcamp",
  "Technical Placement Training",
  "Mock Interview / GD Assessment",
  "Company Drive Preparation",
  "Coding Skill Certification Drive",
  "Career Readiness Workshop",
  "Other PaCC Programme",
] as const;

/**
 * Exact Section 4 official KEC SAP scoring options for Categories 1-8.
 */
export const DEFAULT_SAP_SCORING_RULES: readonly SapScoringRuleOption[] = [
  // Category 1: Paper / Poster / Project Presentation - Max 150
  { id: "cat1-pres-inside", categoryNumber: 1, groupLabel: "Presented", optionLabel: "Inside", points: 5 },
  { id: "cat1-pres-outside", categoryNumber: 1, groupLabel: "Presented", optionLabel: "Outside", points: 10 },
  { id: "cat1-pres-premier", categoryNumber: 1, groupLabel: "Presented", optionLabel: "Premier", points: 20 },
  { id: "cat1-prize-inside", categoryNumber: 1, groupLabel: "Prize", optionLabel: "Inside", points: 20 },
  { id: "cat1-prize-outside", categoryNumber: 1, groupLabel: "Prize", optionLabel: "Outside", points: 30 },
  { id: "cat1-prize-premier", categoryNumber: 1, groupLabel: "Prize", optionLabel: "Premier", points: 50 },

  // Category 2: Techno Managerial Events - Max 50 (Physical participation only)
  { id: "cat2-part-inside", categoryNumber: 2, groupLabel: "Participated", optionLabel: "Inside", points: 2, requiresPhysicalParticipation: true },
  { id: "cat2-part-outside-sn", categoryNumber: 2, groupLabel: "Participated", optionLabel: "Outside (State/National)", points: 5, requiresPhysicalParticipation: true },
  { id: "cat2-part-outside-intl", categoryNumber: 2, groupLabel: "Participated", optionLabel: "Outside (International)", points: 20, requiresPhysicalParticipation: true },
  { id: "cat2-prize-inside", categoryNumber: 2, groupLabel: "Prizes", optionLabel: "Inside", points: 10, requiresPhysicalParticipation: true },
  { id: "cat2-prize-outside-sn", categoryNumber: 2, groupLabel: "Prizes", optionLabel: "Outside (State/National)", points: 20, requiresPhysicalParticipation: true },
  { id: "cat2-prize-outside-intl", categoryNumber: 2, groupLabel: "Prizes", optionLabel: "Outside (International)", points: 50, requiresPhysicalParticipation: true },

  // Category 3: Sports & Games - Max 100
  { id: "cat3-part-inside", categoryNumber: 3, groupLabel: "Participated", optionLabel: "Inside", points: 2 },
  { id: "cat3-part-zone", categoryNumber: 3, groupLabel: "Participated", optionLabel: "Zone / Outside", points: 10 },
  { id: "cat3-part-state", categoryNumber: 3, groupLabel: "Participated", optionLabel: "State / Inter Zone", points: 20 },
  { id: "cat3-part-national", categoryNumber: 3, groupLabel: "Participated", optionLabel: "National", points: 50 },
  { id: "cat3-part-international", categoryNumber: 3, groupLabel: "Participated", optionLabel: "International", points: 100 },
  { id: "cat3-prize-inside", categoryNumber: 3, groupLabel: "Prizes", optionLabel: "Inside", points: 5 },
  { id: "cat3-prize-zone", categoryNumber: 3, groupLabel: "Prizes", optionLabel: "Zone / Outside", points: 20 },
  { id: "cat3-prize-state", categoryNumber: 3, groupLabel: "Prizes", optionLabel: "State / Inter Zone", points: 40 },
  { id: "cat3-prize-nat-intl", categoryNumber: 3, groupLabel: "Prizes", optionLabel: "National / International", points: 100 },

  // Category 4: Membership & Social Activities - Max 100
  { id: "cat4-mem-ncc-nss", categoryNumber: 4, groupLabel: "Membership", optionLabel: "NCC/NSS", points: 20 },
  { id: "cat4-mem-prof", categoryNumber: 4, groupLabel: "Membership", optionLabel: "Professional Society", points: 5 },
  { id: "cat4-mem-club", categoryNumber: 4, groupLabel: "Membership", optionLabel: "Cells / Clubs", points: 2 },
  { id: "cat4-soc-blood", categoryNumber: 4, groupLabel: "Social Activities", optionLabel: "Activities such as Blood Donation", points: 5 },
  { id: "cat4-soc-1-2w", categoryNumber: 4, groupLabel: "Social Activities", optionLabel: "1 to 2 Weeks (NSS/NCC Camp etc.)", points: 20, minDurationDays: 7, maxDurationDays: 14 },
  { id: "cat4-soc-gt2w", categoryNumber: 4, groupLabel: "Social Activities", optionLabel: "More than 2 Weeks", points: 30, minDurationDays: 15 },

  // Category 5: Leadership / Organizing Events - Max 50
  { id: "cat5-lead-chair", categoryNumber: 5, groupLabel: "Leadership Role", optionLabel: "Chairman / Secretary / Treasurer etc.", points: 20 },
  { id: "cat5-lead-joint", categoryNumber: 5, groupLabel: "Leadership Role", optionLabel: "Joint Secretary / Vice Chairman etc.", points: 10 },
  { id: "cat5-lead-ec", categoryNumber: 5, groupLabel: "Leadership Role", optionLabel: "EC Member", points: 5 },
  { id: "cat5-lead-rep", categoryNumber: 5, groupLabel: "Leadership Role", optionLabel: "Class Representative / Placement Coordinator / Cell Coordinator / IV or IPT Coordinator", points: 5 },

  // Category 6: Non-Credit Value Added Courses / IPT - Max 50
  { id: "cat6-vac-10d", categoryNumber: 6, groupLabel: "Physical Course / IPT", optionLabel: "Non-Credit VAC / IPT (minimum 10 days physical, per activity)", points: 25, requiresPhysicalParticipation: true, minDurationDays: 10 },
  { id: "cat6-ipt-5d", categoryNumber: 6, groupLabel: "Physical Course / IPT", optionLabel: "IPT (minimum 5 days physical, per activity)", points: 15, requiresPhysicalParticipation: true, minDurationDays: 5 },

  // Category 7: Project to Paper / Patent / Product / Copyright - Max 100
  { id: "cat7-sci-sub", categoryNumber: 7, groupLabel: "SCI Indexed", optionLabel: "Submitted", points: 10 },
  { id: "cat7-sci-pub", categoryNumber: 7, groupLabel: "SCI Indexed", optionLabel: "Published", points: 50 },
  { id: "cat7-wos-sub", categoryNumber: 7, groupLabel: "WOS/Scopus Journal/Conference", optionLabel: "Submitted", points: 10 },
  { id: "cat7-wos-pub", categoryNumber: 7, groupLabel: "WOS/Scopus Journal/Conference", optionLabel: "Published", points: 30 },
  { id: "cat7-other-j", categoryNumber: 7, groupLabel: "Other Journal/Conference", optionLabel: "Submitted / Published", points: 5 },
  { id: "cat7-pat-app", categoryNumber: 7, groupLabel: "Patent", optionLabel: "Applied", points: 10 },
  { id: "cat7-pat-pub", categoryNumber: 7, groupLabel: "Patent", optionLabel: "Published", points: 20 },
  { id: "cat7-pat-obt", categoryNumber: 7, groupLabel: "Patent", optionLabel: "Obtained", points: 100 },
  { id: "cat7-copy-app", categoryNumber: 7, groupLabel: "Copyright", optionLabel: "Applied", points: 5 },
  { id: "cat7-copy-pub", categoryNumber: 7, groupLabel: "Copyright", optionLabel: "Published", points: 10 },

  // Category 8: GATE / CAT / Govt Exams / Placement / Internship / Entrepreneurship - Max 150
  { id: "cat8-gate-app", categoryNumber: 8, groupLabel: "GATE/CAT/GRE", optionLabel: "Appeared", points: 25 },
  { id: "cat8-gate-qual", categoryNumber: 8, groupLabel: "GATE/CAT/GRE", optionLabel: "Qualified", points: 100 },
  { id: "cat8-govt", categoryNumber: 8, groupLabel: "Cleared Government Exams", optionLabel: "Cleared Government Exams", points: 100 },
  { id: "cat8-place-only", categoryNumber: 8, groupLabel: "Placement", optionLabel: "Placed", points: 50 },
  { id: "cat8-place-intern", categoryNumber: 8, groupLabel: "Placement", optionLabel: "Placed with Internship", points: 75 },
  { id: "cat8-intern-only", categoryNumber: 8, groupLabel: "Internship", optionLabel: "Internship without Placement", points: 25 },
  { id: "cat8-ent-ws", categoryNumber: 8, groupLabel: "Entrepreneurship", optionLabel: "Workshop Attended", points: 10 },
  { id: "cat8-ent-start", categoryNumber: 8, groupLabel: "Entrepreneurship", optionLabel: "Registered for Startup", points: 50 },
  { id: "cat8-ent-prod", categoryNumber: 8, groupLabel: "Entrepreneurship", optionLabel: "Released Product", points: 100 },
] as const;

export const BE_BTECH_MSC_CONVERSION_TABLE = [
  { label: "150 or More", min: 150, max: null, sapMarks: 5 },
  { label: "100–149", min: 100, max: 149, sapMarks: 4 },
  { label: "50–99", min: 50, max: 99, sapMarks: 3 },
  { label: "25–49", min: 25, max: 49, sapMarks: 2 },
  { label: "10–24", min: 10, max: 24, sapMarks: 1 },
  { label: "Below 10", min: 0, max: 9, sapMarks: 0 },
] as const;

export const BSC_CONVERSION_TABLE = [
  { label: "75 or More", min: 75, max: null, sapMarks: 5 },
  { label: "50–74", min: 50, max: 74, sapMarks: 4 },
  { label: "30–49", min: 30, max: 49, sapMarks: 3 },
  { label: "15–29", min: 15, max: 29, sapMarks: 2 },
  { label: "5–14", min: 5, max: 14, sapMarks: 1 },
  { label: "Below 5", min: 0, max: 4, sapMarks: 0 },
] as const;

/**
 * Converts semester approved SAP points into marks out of 5 using KEC degree thresholds.
 * Never uses percentage scaling like points / 750 * 5.
 */
export function convertActivityPointsToSap(
  totalApprovedPoints: number,
  degreeProgram: SapDegreeType
): number {
  const pts = Math.max(0, Math.floor(totalApprovedPoints));
  const table =
    degreeProgram === "BSc" ? BSC_CONVERSION_TABLE : BE_BTECH_MSC_CONVERSION_TABLE;
  for (const band of table) {
    if (pts >= band.min && (band.max === null || pts <= band.max)) {
      return band.sapMarks;
    }
  }
  return 0;
}

export function calculateDurationDaysInclusive(
  startDateIso: string,
  endDateIso: string
): number {
  if (!startDateIso) return 0;
  const start = new Date(`${startDateIso}T00:00:00Z`);
  const end = new Date(`${(endDateIso || startDateIso)}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return 0;
  }
  return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
}

export function validateSapGoogleDriveLink(driveUrl: string): string {
  const trimmed = driveUrl.trim();
  if (!trimmed) {
    throw new Error("Supporting Google Drive proof link is mandatory for every SAP submission.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      "Enter a valid Google Drive proof link (for example, https://drive.google.com/file/d/...)."
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== "https:" ||
    (host !== "drive.google.com" && host !== "docs.google.com")
  ) {
    throw new Error(
      "Proof link must be an HTTPS Google Drive or Google Docs URL (https://drive.google.com/... or https://docs.google.com/...)."
    );
  }
  return trimmed;
}

export function getSapCategoryDefinition(
  catNo: SapCategoryNumber
): SapCategoryDefinition {
  return SAP_CATEGORIES.find((c) => c.categoryNumber === catNo) ?? SAP_CATEGORIES[0];
}

/**
 * Calculates automatic suggested points for Categories 1-8.
 * Returns null for Category 9 (PaCC) which requires manual Mentor scoring.
 */
export function calculateSuggestedSapPoints(params: {
  categoryNumber: SapCategoryNumber;
  ruleId?: string;
  durationDays: number;
  isPhysicalParticipation?: boolean;
  scoringRules?: readonly SapScoringRuleOption[];
}): { suggestedPoints: number | null; eligibilityError?: string } {
  if (params.categoryNumber === 9) {
    return { suggestedPoints: null };
  }
  const rules = params.scoringRules ?? DEFAULT_SAP_SCORING_RULES;
  const rule = rules.find(
    (r) => r.id === params.ruleId && r.categoryNumber === params.categoryNumber
  );
  if (!rule) {
    return {
      suggestedPoints: 0,
      eligibilityError: "Select a valid KEC scoring criterion for this category.",
    };
  }
  if (rule.requiresPhysicalParticipation && !params.isPhysicalParticipation) {
    return {
      suggestedPoints: 0,
      eligibilityError: `${rule.groupLabel} (${rule.optionLabel}) counts only for confirmed physical participation.`,
    };
  }
  if (rule.minDurationDays && params.durationDays < rule.minDurationDays) {
    return {
      suggestedPoints: 0,
      eligibilityError: `"${rule.optionLabel}" requires at least ${rule.minDurationDays} day(s) of activity duration (currently ${params.durationDays} day(s)).`,
    };
  }
  if (rule.maxDurationDays && params.durationDays > rule.maxDurationDays) {
    return {
      suggestedPoints: 0,
      eligibilityError: `"${rule.optionLabel}" applies to activities up to ${rule.maxDurationDays} days (for longer durations, select "More than 2 Weeks").`,
    };
  }
  return { suggestedPoints: rule.points };
}

export function assertSapSemesterAllowsStudentMutation(semester: SapSemesterConfig): void {
  if (semester.status === "LOCKED") {
    throw new Error(
      `SAP Semester ${semester.semesterNumber} (${semester.academicYear}) is LOCKED. New submissions are disabled.`
    );
  }
  if (semester.status === "FINALIZED") {
    throw new Error(
      `SAP Semester ${semester.semesterNumber} (${semester.academicYear}) is FINALIZED. Ordinary submissions are disabled.`
    );
  }
}

export function assertSapSemesterAllowsMentorDecision(semester: SapSemesterConfig): void {
  if (semester.status === "LOCKED") {
    throw new Error(
      `Mentor review blocked: Semester ${semester.semesterNumber} (${semester.academicYear}) is LOCKED.`
    );
  }
  if (semester.status === "FINALIZED") {
    throw new Error(
      `Mentor review blocked: Semester ${semester.semesterNumber} (${semester.academicYear}) is FINALIZED.`
    );
  }
}

export function assertMentorAuthorizedForSapStudent(params: {
  actorId: string;
  actorRole: string;
  submissionMentorId: string;
}): void {
  if (params.actorRole === "admin") return;
  if (
    params.actorRole !== "mentor" ||
    params.actorId.trim().toUpperCase() !== params.submissionMentorId.trim().toUpperCase()
  ) {
    throw new Error(
      `Unauthorized: Only the assigned Mentor (${params.submissionMentorId}) or an Admin may review this SAP submission.`
    );
  }
}

/**
 * Validates full student SAP submission (dates within semester, multi-day support,
 * physical duration rules, PaCC manual fields, duplicate check, claim variance explanation, evidence).
 */
export function validateSapSubmissionInput(params: {
  studentRoll: string;
  academicYear: string;
  semester: SapSemesterConfig;
  categoryNumber: SapCategoryNumber;
  ruleId?: string;
  paccActivityType?: string;
  organizerDetails?: string;
  eventTitle: string;
  isMultiDay: boolean;
  startDate: string;
  endDate: string;
  isPhysicalParticipation?: boolean;
  description: string;
  claimedPoints: number;
  claimDifferenceReason?: string;
  proofLink: string;
  existingSubmissions: SapSubmission[];
  scoringRules?: readonly SapScoringRuleOption[];
}): {
  effectiveEndDate: string;
  durationDays: number;
  suggestedPoints: number | null;
  matchedRule?: SapScoringRuleOption;
} {
  assertSapSemesterAllowsStudentMutation(params.semester);

  if (!params.eventTitle.trim() || params.eventTitle.trim().length < 3) {
    throw new Error("Enter a valid activity or event title (minimum 3 characters).");
  }
  if (!params.startDate) {
    throw new Error("Event Start Date is mandatory.");
  }
  if (params.isMultiDay && !params.endDate) {
    throw new Error("Event End Date is mandatory for multiple-day activities.");
  }
  const effectiveEndDate = params.isMultiDay
    ? params.endDate || params.startDate
    : params.startDate;

  if (effectiveEndDate < params.startDate) {
    throw new Error("Event End Date cannot be earlier than the Event Start Date.");
  }
  if (
    params.startDate < params.semester.startDate ||
    effectiveEndDate > params.semester.endDate
  ) {
    throw new Error(
      `Event dates (${params.startDate} to ${effectiveEndDate}) must fall within Semester ${params.semester.semesterNumber} (${params.semester.startDate} to ${params.semester.endDate}).`
    );
  }

  const durationDays = calculateDurationDaysInclusive(params.startDate, effectiveEndDate);
  if (durationDays <= 0) {
    throw new Error("Provide a valid event date range.");
  }

  if (params.categoryNumber === 9) {
    if (!params.paccActivityType?.trim()) {
      throw new Error("PaCC activity type is mandatory for PaCC submissions.");
    }
    if (!params.organizerDetails?.trim()) {
      throw new Error("Organizer details are mandatory for PaCC submissions.");
    }
  }

  if (!params.description.trim() || params.description.trim().length < 6) {
    throw new Error("Provide a clear activity description (minimum 6 characters).");
  }

  if (Number.isNaN(params.claimedPoints) || params.claimedPoints < 0) {
    throw new Error("Student-claimed points must be 0 or greater.");
  }

  validateSapGoogleDriveLink(params.proofLink);

  const rules = params.scoringRules ?? DEFAULT_SAP_SCORING_RULES;
  let suggestedPoints: number | null = null;
  let matchedRule: SapScoringRuleOption | undefined = undefined;

  if (params.categoryNumber !== 9) {
    const res = calculateSuggestedSapPoints({
      categoryNumber: params.categoryNumber,
      ruleId: params.ruleId,
      durationDays,
      isPhysicalParticipation: params.isPhysicalParticipation,
      scoringRules: rules,
    });
    if (res.eligibilityError) {
      throw new Error(res.eligibilityError);
    }
    suggestedPoints = res.suggestedPoints;
    matchedRule = rules.find((r) => r.id === params.ruleId);

    if (
      suggestedPoints !== null &&
      params.claimedPoints !== suggestedPoints &&
      (!params.claimDifferenceReason || params.claimDifferenceReason.trim().length < 5)
    ) {
      throw new Error(
        `Your claimed points (${params.claimedPoints}) differ from the official suggested points (${suggestedPoints}). Provide a clear explanation.`
      );
    }
  }

  // Prevent duplicate active activity submission for the same student/semester/category/event/date
  const normTitle = params.eventTitle.trim().toLowerCase();
  const duplicate = params.existingSubmissions.find(
    (s) =>
      s.studentRoll === params.studentRoll &&
      s.academicYear === params.academicYear &&
      s.semesterNumber === params.semester.semesterNumber &&
      s.categoryNumber === params.categoryNumber &&
      s.status !== "REJECTED" &&
      s.eventTitle.trim().toLowerCase() === normTitle &&
      s.startDate === params.startDate
  );
  if (duplicate) {
    throw new Error(
      `Duplicate SAP submission blocked: "${params.eventTitle}" on ${params.startDate} already exists (${duplicate.id}).`
    );
  }

  return {
    effectiveEndDate,
    durationDays,
    suggestedPoints,
    matchedRule,
  };
}

/**
 * Computes independent per-semester SAP totals respecting category caps (1-8, sum max 750),
 * separate manual PaCC points, approved-only awarded totals, and official degree conversion.
 */
export function computeStudentSapSemesterSummary(params: {
  studentRoll: string;
  academicYear: string;
  semesterNumber: number;
  semesterStatus: StudentSapSemesterSummary["semesterStatus"];
  degreeProgram: SapDegreeType;
  submissions: SapSubmission[];
}): StudentSapSemesterSummary {
  const scoped = params.submissions.filter(
    (s) =>
      s.studentRoll === params.studentRoll &&
      s.academicYear === params.academicYear &&
      s.semesterNumber === params.semesterNumber
  );

  const categories: SapCategorySummaryRow[] = SAP_CATEGORIES.map((cat) => {
    const items = scoped.filter((s) => s.categoryNumber === cat.categoryNumber);
    let rawClaimedPoints = 0;
    let pendingClaimedPoints = 0;
    let rejectedClaimedPoints = 0;
    let rawApprovedPoints = 0;
    let approvedCount = 0;
    let pendingCount = 0;

    for (const item of items) {
      rawClaimedPoints += item.claimedPoints;
      if (item.status === "APPROVED") {
        approvedCount += 1;
        rawApprovedPoints += item.mentorReview?.awardedPoints ?? 0;
      } else if (item.status === "REJECTED") {
        rejectedClaimedPoints += item.claimedPoints;
      } else {
        pendingCount += 1;
        pendingClaimedPoints += item.claimedPoints;
      }
    }

    const cappedApprovedPoints =
      cat.maxMarks !== null
        ? Math.min(cat.maxMarks, rawApprovedPoints)
        : rawApprovedPoints;

    return {
      categoryNumber: cat.categoryNumber,
      title: cat.title,
      maxMarks: cat.maxMarks,
      rawClaimedPoints,
      pendingClaimedPoints,
      rejectedClaimedPoints,
      rawApprovedPoints,
      cappedApprovedPoints,
      approvedCount,
      pendingCount,
    };
  });

  const totalClaimedPoints = categories.reduce(
    (acc, c) => acc + (c.rawClaimedPoints - c.rejectedClaimedPoints),
    0
  );
  const totalPendingPoints = categories.reduce(
    (acc, c) => acc + c.pendingClaimedPoints,
    0
  );
  const totalRejectedCount = scoped.filter((s) => s.status === "REJECTED").length;

  const categories1To8ApprovedCapped = categories
    .filter((c) => c.categoryNumber !== 9)
    .reduce((acc, c) => acc + c.cappedApprovedPoints, 0);

  const paccApprovedPoints =
    categories.find((c) => c.categoryNumber === 9)?.cappedApprovedPoints ?? 0;

  const totalApprovedPoints = categories1To8ApprovedCapped + paccApprovedPoints;

  const computedSapOutOf5 = convertActivityPointsToSap(
    totalApprovedPoints,
    params.degreeProgram
  );

  return {
    studentRoll: params.studentRoll,
    academicYear: params.academicYear,
    semesterNumber: params.semesterNumber,
    semesterStatus: params.semesterStatus,
    degreeProgram: params.degreeProgram,
    categories,
    totalClaimedPoints,
    totalPendingPoints,
    totalRejectedCount,
    categories1To8ApprovedCapped,
    paccApprovedPoints,
    totalApprovedPoints,
    maxMarksLabel: "750 + PaCC",
    computedSapOutOf5,
    finalizedSapOutOf5:
      params.semesterStatus === "FINALIZED" ? computedSapOutOf5 : null,
  };
}
