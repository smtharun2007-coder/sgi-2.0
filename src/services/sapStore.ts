import {
  DEFAULT_SAP_SCORING_RULES,
  assertMentorAuthorizedForSapStudent,
  assertSapSemesterAllowsMentorDecision,
  getSapCategoryDefinition,
  validateSapGoogleDriveLink,
  validateSapSubmissionInput,
} from "@/domain/sapRules";
import { notificationStore } from "@/services/notificationStore";
import type {
  SapAuditLogEntry,
  SapCategoryNumber,
  SapDegreeType,
  SapScoringRuleOption,
  SapSemesterConfig,
  SapSubmission,
  SapSubmissionStatus,
} from "@/types/sap";

export interface SapStoreState {
  academicYears: string[];
  semesters: SapSemesterConfig[];
  scoringRules: SapScoringRuleOption[];
  submissions: SapSubmission[];
  auditLogs: SapAuditLogEntry[];
}

const STORAGE_KEY = "sgi-2-sap-module-v1";
const listeners = new Set<() => void>();
let sapIdSequence = 1;
function nextSapId(prefix: "SAP" | "SAPAUD" | "SAPCOR"): string {
  const seq = sapIdSequence++;
  return `${prefix}-${Date.now().toString().slice(-6)}-${seq}`;
}

function buildInitialSapState(): SapStoreState {
  const semesters: SapSemesterConfig[] = [
    {
      id: "2026-2027-SEM5",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      startDate: "2026-07-01",
      endDate: "2026-12-31",
      status: "OPEN",
      openedBy: "ADMIN-001",
      openedAt: "2026-07-01T09:00:00Z",
    },
    {
      id: "2026-2027-SEM6",
      academicYear: "2026 – 2027",
      semesterNumber: 6,
      startDate: "2027-01-01",
      endDate: "2027-06-30",
      status: "OPEN",
      openedBy: "ADMIN-001",
      openedAt: "2026-12-01T09:00:00Z",
    },
    {
      id: "2025-2026-SEM4",
      academicYear: "2025 – 2026",
      semesterNumber: 4,
      startDate: "2026-01-01",
      endDate: "2026-05-31",
      status: "FINALIZED",
      openedBy: "ADMIN-001",
      openedAt: "2026-01-02T09:00:00Z",
      finalizedBy: "ADMIN-001",
      finalizedAt: "2026-06-05T17:00:00Z",
    },
  ];

  // Clearly labelled demonstration submissions across students & semesters
  const submissions: SapSubmission[] = [
    {
      id: "SAP-2026-501",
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
      categoryTitle: "Paper / Poster / Project Presentation",
      ruleId: "cat1-prize-outside",
      ruleGroupLabel: "Prize",
      ruleOptionLabel: "Outside",
      eventTitle: "National IoT Project Expo – First Runner-Up (Demo)",
      isMultiDay: false,
      startDate: "2026-09-18",
      endDate: "2026-09-18",
      durationDays: 1,
      isPhysicalParticipation: true,
      description: "Presented edge telemetry gateway prototype and won outside prize.",
      suggestedPoints: 30,
      claimedPoints: 30,
      evidence: {
        fileName: "IoT_Expo_Prize_Certificate.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap501IotExpoCertificate/view?usp=sharing",
        uploadedAt: "2026-09-20T10:15:00Z",
        mimeType: "application/pdf",
      },
      status: "APPROVED",
      submittedAt: "2026-09-20T10:15:00Z",
      mentorReview: {
        reviewedByMentorId: "MTR-CSE-014",
        reviewedByMentorName: "Dr. Meenakshi Sundaram",
        reviewedAt: "2026-09-21T14:20:00Z",
        decision: "APPROVED",
        awardedPoints: 30,
        remarks: "Verified original prize certificate from host institution.",
      },
      correctionHistory: [],
    },
    {
      id: "SAP-2026-502",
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
      categoryNumber: 6,
      categoryTitle: "Non-Credit Value Added Courses / IPT",
      ruleId: "cat6-vac-10d",
      ruleGroupLabel: "Physical Course / IPT",
      ruleOptionLabel: "Non-Credit VAC / IPT (minimum 10 days physical, per activity)",
      eventTitle: "Cloud Native Microservices Industrial Training (Demo)",
      isMultiDay: true,
      startDate: "2026-08-03",
      endDate: "2026-08-14",
      durationDays: 12,
      isPhysicalParticipation: true,
      description: "12-day physical industrial value-added programme on containers & CI/CD.",
      suggestedPoints: 25,
      claimedPoints: 25,
      evidence: {
        fileName: "IPT_12Day_Completion.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap502IptCompletion/view?usp=sharing",
        uploadedAt: "2026-08-18T11:30:00Z",
        mimeType: "application/pdf",
      },
      status: "APPROVED",
      submittedAt: "2026-08-18T11:30:00Z",
      mentorReview: {
        reviewedByMentorId: "MTR-CSE-014",
        reviewedByMentorName: "Dr. Meenakshi Sundaram",
        reviewedAt: "2026-08-19T16:10:00Z",
        decision: "APPROVED",
        awardedPoints: 25,
        remarks: "Verified 12-day physical attendance & completion letter.",
      },
      correctionHistory: [],
    },
    {
      id: "SAP-2026-503",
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
      categoryTitle: "PaCC (Placement and Career Centre)",
      paccActivityType: "Technical Placement Training",
      organizerDetails: "KEC Placement and Career Centre (PaCC)",
      eventTitle: "PaCC Intensive DSA & System Design Bootcamp (Demo)",
      isMultiDay: true,
      startDate: "2026-10-05",
      endDate: "2026-10-09",
      durationDays: 5,
      description: "Attended 5-day PaCC coding & mock technical interview assessment.",
      suggestedPoints: null,
      claimedPoints: 20,
      evidence: {
        fileName: "PaCC_Bootcamp_Attendance.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap503PaccBootcamp/view?usp=sharing",
        uploadedAt: "2026-10-12T09:00:00Z",
        mimeType: "application/pdf",
      },
      status: "APPROVED",
      submittedAt: "2026-10-12T09:00:00Z",
      mentorReview: {
        reviewedByMentorId: "MTR-CSE-014",
        reviewedByMentorName: "Dr. Meenakshi Sundaram",
        reviewedAt: "2026-10-13T11:00:00Z",
        decision: "APPROVED",
        awardedPoints: 20,
        remarks: "Manually awarded 20 points per PaCC assessment attendance & top score band.",
      },
      correctionHistory: [],
    },
    {
      id: "SAP-2026-504",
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
      categoryNumber: 2,
      categoryTitle: "Techno Managerial Events",
      ruleId: "cat2-prize-outside-sn",
      ruleGroupLabel: "Prizes",
      ruleOptionLabel: "Outside (State/National)",
      eventTitle: "HackNext 3.0 State Coding Sprint (Demo)",
      isMultiDay: true,
      startDate: "2026-11-20",
      endDate: "2026-11-21",
      durationDays: 2,
      isPhysicalParticipation: true,
      description: "24-hour physical hackathon finalist & second prize at state-level event.",
      suggestedPoints: 20,
      claimedPoints: 20,
      evidence: {
        fileName: "HackNext_Winner_Proof.png",
        fileUrl: "https://drive.google.com/file/d/1DemoSap504HackNextWinner/view?usp=sharing",
        uploadedAt: "2026-11-25T15:00:00Z",
        mimeType: "image/png",
      },
      status: "PENDING",
      submittedAt: "2026-11-25T15:00:00Z",
      correctionHistory: [],
    },
    {
      id: "SAP-2026-401",
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      department: "Computer Science & Engineering",
      batchCode: "11TCS20",
      classSection: "CSE-A",
      assignedMentorId: "MTR-CSE-014",
      assignedMentorName: "Dr. Meenakshi Sundaram",
      degreeProgram: "BE/BTech",
      academicYear: "2025 – 2026",
      semesterNumber: 4,
      categoryNumber: 7,
      categoryTitle: "Project to Paper / Patent / Product / Copyright",
      ruleId: "cat7-wos-pub",
      ruleGroupLabel: "WOS/Scopus Journal/Conference",
      ruleOptionLabel: "Published",
      eventTitle: "IEEE Scopus Paper on Adaptive Queueing (Demo)",
      isMultiDay: false,
      startDate: "2026-04-12",
      endDate: "2026-04-12",
      durationDays: 1,
      description: "Published co-authored paper in IEEE Scopus conference proceedings.",
      suggestedPoints: 30,
      claimedPoints: 30,
      evidence: {
        fileName: "IEEE_Scopus_Paper_Published.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap401IeeeScopus/view?usp=sharing",
        uploadedAt: "2026-04-16T12:00:00Z",
        mimeType: "application/pdf",
      },
      status: "APPROVED",
      submittedAt: "2026-04-16T12:00:00Z",
      mentorReview: {
        reviewedByMentorId: "MTR-CSE-014",
        reviewedByMentorName: "Dr. Meenakshi Sundaram",
        reviewedAt: "2026-04-17T10:30:00Z",
        decision: "APPROVED",
        awardedPoints: 30,
        remarks: "Verified DOI and published proceedings certificate.",
      },
      correctionHistory: [],
    },
    {
      id: "SAP-2026-402",
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      department: "Computer Science & Engineering",
      batchCode: "11TCS20",
      classSection: "CSE-A",
      assignedMentorId: "MTR-CSE-014",
      assignedMentorName: "Dr. Meenakshi Sundaram",
      degreeProgram: "BE/BTech",
      academicYear: "2025 – 2026",
      semesterNumber: 4,
      categoryNumber: 4,
      categoryTitle: "Membership & Social Activities",
      ruleId: "cat4-mem-ncc-nss",
      ruleGroupLabel: "Membership",
      ruleOptionLabel: "NCC/NSS",
      eventTitle: "NSS Unit Annual Active Membership (Demo)",
      isMultiDay: false,
      startDate: "2026-03-10",
      endDate: "2026-03-10",
      durationDays: 1,
      description: "Active NSS volunteer participation for Semester 4 community drives.",
      suggestedPoints: 20,
      claimedPoints: 20,
      evidence: {
        fileName: "NSS_Membership_Letter.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap402NssMembership/view?usp=sharing",
        uploadedAt: "2026-03-15T14:00:00Z",
        mimeType: "application/pdf",
      },
      status: "APPROVED",
      submittedAt: "2026-03-15T14:00:00Z",
      mentorReview: {
        reviewedByMentorId: "MTR-CSE-014",
        reviewedByMentorName: "Dr. Meenakshi Sundaram",
        reviewedAt: "2026-03-16T11:00:00Z",
        decision: "APPROVED",
        awardedPoints: 20,
        remarks: "Verified by NSS programme officer.",
      },
      correctionHistory: [],
    },
    // Fellow students in Batch 11TCS20 & 11TEC20 for Mentor/Admin queue isolation checks
    {
      id: "SAP-2026-505",
      studentRoll: "22CSE019",
      studentName: "Divya Bharathi",
      department: "Computer Science & Engineering",
      batchCode: "11TCS20",
      classSection: "CSE-A",
      assignedMentorId: "MTR-CSE-014",
      assignedMentorName: "Dr. Meenakshi Sundaram",
      degreeProgram: "BE/BTech",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      categoryNumber: 9,
      categoryTitle: "PaCC (Placement and Career Centre)",
      paccActivityType: "Mock Interview / GD Assessment",
      organizerDetails: "KEC Placement and Career Centre (PaCC)",
      eventTitle: "PaCC Final Mock Technical Panel Evaluation (Demo)",
      isMultiDay: false,
      startDate: "2026-11-28",
      endDate: "2026-11-28",
      durationDays: 1,
      description: "Cleared mock panel with system design & SQL round evaluation.",
      suggestedPoints: null,
      claimedPoints: 25,
      evidence: {
        fileName: "PaCC_Panel_Scorecard.pdf",
        fileUrl: "https://drive.google.com/file/d/1DemoSap505PaccScorecard/view?usp=sharing",
        uploadedAt: "2026-11-29T10:00:00Z",
        mimeType: "application/pdf",
      },
      status: "PENDING",
      submittedAt: "2026-11-29T10:00:00Z",
      correctionHistory: [],
    },
    {
      id: "SAP-2026-506",
      studentRoll: "22ECE012",
      studentName: "Keerthana Raj",
      department: "Electronics & Communication Engineering",
      batchCode: "11TEC20",
      classSection: "ECE-A",
      assignedMentorId: "MTR-ECE-003",
      assignedMentorName: "Prof. S. Venkataraman",
      degreeProgram: "BE/BTech",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      categoryNumber: 3,
      categoryTitle: "Sports & Games",
      ruleId: "cat3-prize-state",
      ruleGroupLabel: "Prizes",
      ruleOptionLabel: "State / Inter Zone",
      eventTitle: "Inter-Zone Athletics 400m Silver Medal (Demo)",
      isMultiDay: true,
      startDate: "2026-10-14",
      endDate: "2026-10-15",
      durationDays: 2,
      description: "Won second place in State Inter-Zone Athletics championship.",
      suggestedPoints: 40,
      claimedPoints: 40,
      evidence: {
        fileName: "InterZone_Silver_Certificate.jpg",
        fileUrl: "https://drive.google.com/file/d/1DemoSap506SportsSilver/view?usp=sharing",
        uploadedAt: "2026-10-18T11:00:00Z",
        mimeType: "image/jpeg",
      },
      status: "PENDING",
      submittedAt: "2026-10-18T11:00:00Z",
      correctionHistory: [],
    },
  ];

  const auditLogs: SapAuditLogEntry[] = [
    {
      id: "SAPAUD-1",
      timestamp: "2026-06-05T17:00:00Z",
      actorId: "ADMIN-001",
      actorRole: "admin",
      action: "SAP_SEMESTER_FINALIZED",
      targetId: "2025-2026-SEM4",
      academicYear: "2025 – 2026",
      semesterNumber: 4,
      previousState: "OPEN",
      newState: "FINALIZED",
      reason: "Semester 4 SAP verification & mentor approvals completed.",
    },
  ];

  return {
    academicYears: ["2026 – 2027", "2025 – 2026"],
    semesters,
    scoringRules: [...DEFAULT_SAP_SCORING_RULES],
    submissions,
    auditLogs,
  };
}

let memoryState: SapStoreState | null = null;

function notify(): void {
  listeners.forEach((cb) => cb());
}

export function subscribeSapStore(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      memoryState = null;
      cb();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(cb);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function loadSapState(): SapStoreState {
  if (memoryState) return memoryState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SapStoreState;
        if (parsed && Array.isArray(parsed.submissions) && Array.isArray(parsed.semesters)) {
          memoryState = parsed;
          return parsed;
        }
      }
    } catch {
      // fall through
    }
  }
  const init = buildInitialSapState();
  persistState(init);
  return init;
}

function persistState(next: SapStoreState): void {
  memoryState = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  notify();
}

export function resetSapStoreForTests(): SapStoreState {
  const init = buildInitialSapState();
  persistState(init);
  return init;
}

export const sapStore = {
  getState(): SapStoreState {
    return loadSapState();
  },

  submitSapActivity(params: {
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
    proofLabel?: string;
  }): SapSubmission {
    const state = loadSapState();
    const semester = state.semesters.find(
      (s) =>
        s.academicYear === params.academicYear &&
        s.semesterNumber === params.semesterNumber
    );
    if (!semester) {
      throw new Error(
        `SAP semester configuration not found for ${params.academicYear} Semester ${params.semesterNumber}.`
      );
    }

    const { effectiveEndDate, durationDays, suggestedPoints, matchedRule } =
      validateSapSubmissionInput({
        studentRoll: params.studentRoll,
        academicYear: params.academicYear,
        semester,
        categoryNumber: params.categoryNumber,
        ruleId: params.ruleId,
        paccActivityType: params.paccActivityType,
        organizerDetails: params.organizerDetails,
        eventTitle: params.eventTitle,
        isMultiDay: params.isMultiDay,
        startDate: params.startDate,
        endDate: params.endDate,
        isPhysicalParticipation: params.isPhysicalParticipation,
        description: params.description,
        claimedPoints: params.claimedPoints,
        claimDifferenceReason: params.claimDifferenceReason,
        proofLink: params.proofLink,
        existingSubmissions: state.submissions,
        scoringRules: state.scoringRules,
      });

    const catDef = getSapCategoryDefinition(params.categoryNumber);
    const nowIso = new Date().toISOString();

    const created: SapSubmission = {
      id: nextSapId("SAP"),
      studentRoll: params.studentRoll,
      studentName: params.studentName,
      department: params.department,
      batchCode: params.batchCode,
      classSection: params.classSection,
      assignedMentorId: params.assignedMentorId,
      assignedMentorName: params.assignedMentorName,
      degreeProgram: params.degreeProgram,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      categoryNumber: params.categoryNumber,
      categoryTitle: catDef.title,
      ruleId: params.categoryNumber === 9 ? undefined : matchedRule?.id,
      ruleGroupLabel: params.categoryNumber === 9 ? undefined : matchedRule?.groupLabel,
      ruleOptionLabel: params.categoryNumber === 9 ? undefined : matchedRule?.optionLabel,
      paccActivityType:
        params.categoryNumber === 9 ? params.paccActivityType?.trim() : undefined,
      organizerDetails:
        params.categoryNumber === 9 ? params.organizerDetails?.trim() : undefined,
      eventTitle: params.eventTitle.trim(),
      isMultiDay: params.isMultiDay,
      startDate: params.startDate,
      endDate: effectiveEndDate,
      durationDays,
      isPhysicalParticipation: params.isPhysicalParticipation,
      description: params.description.trim(),
      suggestedPoints,
      claimedPoints: params.claimedPoints,
      claimDifferenceReason: params.claimDifferenceReason?.trim() || undefined,
      evidence: {
        fileName: params.proofLabel?.trim() || `${params.eventTitle.trim()} — Drive Proof`,
        fileUrl: validateSapGoogleDriveLink(params.proofLink),
        uploadedAt: nowIso,
      },
      status: "PENDING",
      submittedAt: nowIso,
      correctionHistory: [],
    };

    const audit: SapAuditLogEntry = {
      id: nextSapId("SAPAUD"),
      timestamp: nowIso,
      actorId: params.studentRoll,
      actorRole: "student",
      action: "SAP_SUBMISSION_CREATED",
      targetId: created.id,
      academicYear: params.academicYear,
      semesterNumber: params.semesterNumber,
      newState: "PENDING",
      reason: `Submitted Cat ${params.categoryNumber} (${created.eventTitle}), claimed ${created.claimedPoints} pts.`,
    };

    persistState({
      ...state,
      submissions: [created, ...state.submissions],
      auditLogs: [audit, ...state.auditLogs],
    });

    notificationStore.push({
      recipientRole: "mentor",
      recipientId: params.assignedMentorId,
      title: `New SAP Submission: ${created.id}`,
      message: `${params.studentName} (${params.studentRoll}) submitted "${created.eventTitle}" under ${catDef.shortTitle} (Claimed: ${created.claimedPoints} pts).`,
      category: "Mentor Feedback",
      targetPath: "/mentor/sap",
    });

    return created;
  },

  reviewSapSubmission(params: {
    submissionId: string;
    actorId: string;
    actorName: string;
    actorRole: "mentor" | "admin";
    decision: "APPROVED" | "REJECTED" | "CLARIFICATION_REQUESTED";
    awardedPoints: number;
    remarks: string;
  }): void {
    const state = loadSapState();
    const sub = state.submissions.find((s) => s.id === params.submissionId);
    if (!sub) throw new Error("SAP submission not found.");

    assertMentorAuthorizedForSapStudent({
      actorId: params.actorId,
      actorRole: params.actorRole,
      submissionMentorId: sub.assignedMentorId,
    });

    const semester = state.semesters.find(
      (s) =>
        s.academicYear === sub.academicYear &&
        s.semesterNumber === sub.semesterNumber
    );
    if (!semester) throw new Error("Semester configuration missing.");
    assertSapSemesterAllowsMentorDecision(semester);

    if (
      (params.decision === "REJECTED" ||
        params.decision === "CLARIFICATION_REQUESTED") &&
      !params.remarks.trim()
    ) {
      throw new Error(
        `Mandatory Mentor remarks are required when marking a submission as ${params.decision}.`
      );
    }

    if (params.decision === "APPROVED") {
      if (Number.isNaN(params.awardedPoints) || params.awardedPoints < 0) {
        throw new Error("Final awarded points must be 0 or greater.");
      }
      if (sub.categoryNumber === 9 && !params.remarks.trim()) {
        throw new Error(
          "For Category 9 (PaCC), Mentor must enter the reason for the manually awarded points."
        );
      }
      if (
        params.awardedPoints !== sub.claimedPoints &&
        !params.remarks.trim()
      ) {
        throw new Error(
          `Awarded points (${params.awardedPoints}) differ from student-claimed points (${sub.claimedPoints}). Mandatory Mentor remarks are required.`
        );
      }
    }

    const finalAward =
      params.decision === "APPROVED" ? params.awardedPoints : 0;
    const nowIso = new Date().toISOString();

    const nextSubmissions = state.submissions.map((item) =>
      item.id === sub.id
        ? {
            ...item,
            status: params.decision as SapSubmissionStatus,
            mentorReview: {
              reviewedByMentorId: params.actorId,
              reviewedByMentorName: params.actorName,
              reviewedAt: nowIso,
              decision: params.decision,
              awardedPoints: finalAward,
              remarks:
                params.remarks.trim() ||
                `Approved (${finalAward} pts) after supporting evidence verification.`,
            },
          }
        : item
    );

    const actionMap = {
      APPROVED: "SAP_APPROVED",
      REJECTED: "SAP_REJECTED",
      CLARIFICATION_REQUESTED: "SAP_CLARIFICATION_REQUESTED",
    } as const;

    const audit: SapAuditLogEntry = {
      id: nextSapId("SAPAUD"),
      timestamp: nowIso,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: actionMap[params.decision],
      targetId: sub.id,
      academicYear: sub.academicYear,
      semesterNumber: sub.semesterNumber,
      previousState: sub.status,
      newState: `${params.decision} (${finalAward} pts)`,
      reason: params.remarks.trim() || `Approved ${finalAward} pts.`,
    };

    persistState({
      ...state,
      submissions: nextSubmissions,
      auditLogs: [audit, ...state.auditLogs],
    });

    notificationStore.push({
      recipientRole: "student",
      recipientId: sub.studentRoll,
      title: `SAP ${params.decision}: ${sub.id}`,
      message: `"${sub.eventTitle}" marked ${params.decision} by ${params.actorName}${
        params.decision === "APPROVED" ? ` (${finalAward} pts awarded)` : ""
      }.`,
      category: "Mentor Feedback",
      targetPath: "/sap",
    });
  },

  respondToClarification(params: {
    submissionId: string;
    studentRoll: string;
    message: string;
    updatedProofLink?: string;
    updatedProofLabel?: string;
  }): void {
    const state = loadSapState();
    const sub = state.submissions.find((s) => s.id === params.submissionId);
    if (!sub || sub.studentRoll !== params.studentRoll) {
      throw new Error("SAP submission not found or unauthorized.");
    }
    if (sub.status !== "CLARIFICATION_REQUESTED") {
      throw new Error("Only submissions with Clarification Requested can be responded to.");
    }
    const semester = state.semesters.find(
      (s) =>
        s.academicYear === sub.academicYear &&
        s.semesterNumber === sub.semesterNumber
    );
    if (!semester || semester.status !== "OPEN") {
      throw new Error("Clarification responses require an Open SAP semester.");
    }
    if (!params.message.trim() || params.message.trim().length < 5) {
      throw new Error("Provide a detailed clarification message (minimum 5 characters).");
    }

    let nextEvidence = sub.evidence;
    if (params.updatedProofLink?.trim()) {
      const validUrl = validateSapGoogleDriveLink(params.updatedProofLink);
      nextEvidence = {
        fileName:
          params.updatedProofLabel?.trim() || `${sub.eventTitle} — Updated Drive Proof`,
        fileUrl: validUrl,
        uploadedAt: new Date().toISOString(),
      };
    }

    const nowIso = new Date().toISOString();
    const nextSubmissions = state.submissions.map((item) =>
      item.id === sub.id
        ? {
            ...item,
            evidence: nextEvidence,
            status: "PENDING" as const,
            clarificationResponse: {
              respondedAt: nowIso,
              message: params.message.trim(),
              updatedEvidence: params.updatedProofLink?.trim() ? nextEvidence : undefined,
            },
          }
        : item
    );

    persistState({
      ...state,
      submissions: nextSubmissions,
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.studentRoll,
          actorRole: "student",
          action: "SAP_CLARIFICATION_RESPONDED",
          targetId: sub.id,
          academicYear: sub.academicYear,
          semesterNumber: sub.semesterNumber,
          previousState: "CLARIFICATION_REQUESTED",
          newState: "PENDING",
          reason: params.message.trim(),
        },
        ...state.auditLogs,
      ],
    });

    notificationStore.push({
      recipientRole: "mentor",
      recipientId: sub.assignedMentorId,
      title: `SAP Clarification Submitted: ${sub.id}`,
      message: `${sub.studentName} responded to clarification on "${sub.eventTitle}". Ready for re-review.`,
      category: "Mentor Feedback",
      targetPath: "/mentor/sap",
    });
  },

  requestSapCorrection(params: {
    submissionId: string;
    studentRoll: string;
    reason: string;
    proposedEventTitle?: string;
    proposedClaimedPoints?: number;
    proposedDescription?: string;
  }): void {
    const state = loadSapState();
    const sub = state.submissions.find((s) => s.id === params.submissionId);
    if (!sub || sub.studentRoll !== params.studentRoll) {
      throw new Error("SAP submission not found or unauthorized.");
    }
    const semester = state.semesters.find(
      (s) =>
        s.academicYear === sub.academicYear &&
        s.semesterNumber === sub.semesterNumber
    );
    if (!semester || semester.status !== "OPEN") {
      throw new Error("Correction requests are only allowed while the semester is Open.");
    }
    if (!params.reason.trim() || params.reason.trim().length < 5) {
      throw new Error("Provide a mandatory correction explanation.");
    }
    if (sub.correctionHistory.some((c) => c.status === "PENDING")) {
      throw new Error("A correction request is already pending for this submission.");
    }

    const nowIso = new Date().toISOString();
    const corrId = nextSapId("SAPCOR");
    const nextSubmissions = state.submissions.map((item) =>
      item.id === sub.id
        ? {
            ...item,
            correctionHistory: [
              {
                id: corrId,
                submissionId: sub.id,
                requestedBy: params.studentRoll,
                requestedRole: "student" as const,
                requestedAt: nowIso,
                reason: params.reason.trim(),
                proposedEventTitle: params.proposedEventTitle?.trim() || undefined,
                proposedClaimedPoints: params.proposedClaimedPoints,
                proposedDescription: params.proposedDescription?.trim() || undefined,
                status: "PENDING" as const,
              },
              ...item.correctionHistory,
            ],
          }
        : item
    );

    persistState({
      ...state,
      submissions: nextSubmissions,
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.studentRoll,
          actorRole: "student",
          action: "SAP_CORRECTION_REQUESTED",
          targetId: sub.id,
          academicYear: sub.academicYear,
          semesterNumber: sub.semesterNumber,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  decideSapCorrection(params: {
    submissionId: string;
    correctionId: string;
    actorId: string;
    actorRole: "mentor" | "admin";
    decision: "APPROVED" | "REJECTED";
    remarks: string;
  }): void {
    const state = loadSapState();
    const sub = state.submissions.find((s) => s.id === params.submissionId);
    if (!sub) throw new Error("SAP submission not found.");
    assertMentorAuthorizedForSapStudent({
      actorId: params.actorId,
      actorRole: params.actorRole,
      submissionMentorId: sub.assignedMentorId,
    });
    if (!params.remarks.trim()) {
      throw new Error("Mandatory decision remarks are required.");
    }
    const targetCorr = sub.correctionHistory.find((c) => c.id === params.correctionId);
    if (!targetCorr || targetCorr.status !== "PENDING") {
      throw new Error("Pending correction request not found.");
    }

    const nowIso = new Date().toISOString();
    const nextSubmissions = state.submissions.map((item) => {
      if (item.id !== sub.id) return item;
      const applied =
        params.decision === "APPROVED"
          ? {
              ...(targetCorr.proposedEventTitle
                ? { eventTitle: targetCorr.proposedEventTitle }
                : {}),
              ...(targetCorr.proposedClaimedPoints !== undefined
                ? { claimedPoints: targetCorr.proposedClaimedPoints }
                : {}),
              ...(targetCorr.proposedDescription
                ? { description: targetCorr.proposedDescription }
                : {}),
            }
          : {};
      return {
        ...item,
        ...applied,
        correctionHistory: item.correctionHistory.map((c) =>
          c.id === params.correctionId
            ? {
                ...c,
                status: params.decision,
                decidedBy: params.actorId,
                decidedAt: nowIso,
                decisionRemarks: params.remarks.trim(),
              }
            : c
        ),
      };
    });

    persistState({
      ...state,
      submissions: nextSubmissions,
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.actorId,
          actorRole: params.actorRole,
          action: "SAP_CORRECTION_DECIDED",
          targetId: sub.id,
          academicYear: sub.academicYear,
          semesterNumber: sub.semesterNumber,
          previousState: "PENDING",
          newState: params.decision,
          reason: params.remarks.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  // --- ADMIN GOVERNANCE METHODS ---

  createOrOpenSemesterAdmin(params: {
    academicYear: string;
    semesterNumber: number;
    startDate: string;
    endDate: string;
    adminId: string;
    actorRole: string;
  }): SapSemesterConfig {
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can create or open SAP semesters.");
    }
    if (!params.academicYear.trim() || !params.startDate || !params.endDate) {
      throw new Error("Academic year, start date, and end date are required.");
    }
    if (params.endDate < params.startDate) {
      throw new Error("Semester end date cannot be earlier than start date.");
    }
    const state = loadSapState();
    const existing = state.semesters.find(
      (s) =>
        s.academicYear === params.academicYear &&
        s.semesterNumber === params.semesterNumber
    );
    if (existing) {
      throw new Error(
        `Semester ${params.semesterNumber} (${params.academicYear}) already exists (${existing.status}).`
      );
    }

    const nowIso = new Date().toISOString();
    const created: SapSemesterConfig = {
      id: `${params.academicYear.replace(/\s+/g, "")}-SEM${params.semesterNumber}`,
      academicYear: params.academicYear.trim(),
      semesterNumber: params.semesterNumber,
      startDate: params.startDate,
      endDate: params.endDate,
      status: "OPEN",
      openedBy: params.adminId,
      openedAt: nowIso,
    };

    const nextYears = state.academicYears.includes(created.academicYear)
      ? state.academicYears
      : [created.academicYear, ...state.academicYears];

    persistState({
      ...state,
      academicYears: nextYears,
      semesters: [created, ...state.semesters],
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action: "SAP_SEMESTER_OPENED",
          targetId: created.id,
          academicYear: created.academicYear,
          semesterNumber: created.semesterNumber,
          newState: "OPEN",
          reason: `Opened SAP window (${created.startDate} to ${created.endDate}).`,
        },
        ...state.auditLogs,
      ],
    });
    return created;
  },

  setSemesterLifecycleAdmin(params: {
    semesterId: string;
    targetStatus: "OPEN" | "LOCKED" | "FINALIZED";
    adminId: string;
    actorRole: string;
    reason: string;
  }): void {
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can change SAP semester lifecycle status.");
    }
    if (!params.reason.trim() || params.reason.trim().length < 5) {
      throw new Error("A mandatory institutional audit reason (min 5 chars) is required.");
    }
    const state = loadSapState();
    const sem = state.semesters.find((s) => s.id === params.semesterId);
    if (!sem) throw new Error("SAP semester record not found.");
    if (sem.status === params.targetStatus) {
      throw new Error(`Semester is already ${params.targetStatus}.`);
    }

    if (params.targetStatus === "FINALIZED") {
      const unresolved = state.submissions.filter(
        (sub) =>
          sub.academicYear === sem.academicYear &&
          sub.semesterNumber === sem.semesterNumber &&
          (sub.status === "PENDING" || sub.status === "CLARIFICATION_REQUESTED")
      );
      if (unresolved.length > 0) {
        throw new Error(
          `Cannot finalize Semester ${sem.semesterNumber} (${sem.academicYear}): ${unresolved.length} submission(s) are still Pending or awaiting Clarification.`
        );
      }
    }

    const nowIso = new Date().toISOString();
    const prev = sem.status;
    const nextSemesters = state.semesters.map((s) => {
      if (s.id !== sem.id) return s;
      if (params.targetStatus === "LOCKED") {
        return {
          ...s,
          status: "LOCKED" as const,
          lockedBy: params.adminId,
          lockedAt: nowIso,
        };
      }
      if (params.targetStatus === "OPEN") {
        return {
          ...s,
          status: "OPEN" as const,
          reopenedBy: params.adminId,
          reopenedAt: nowIso,
          reopenReason: params.reason.trim(),
        };
      }
      return {
        ...s,
        status: "FINALIZED" as const,
        finalizedBy: params.adminId,
        finalizedAt: nowIso,
      };
    });

    const actionMap = {
      OPEN: "SAP_SEMESTER_REOPENED",
      LOCKED: "SAP_SEMESTER_LOCKED",
      FINALIZED: "SAP_SEMESTER_FINALIZED",
    } as const;

    persistState({
      ...state,
      semesters: nextSemesters,
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action: actionMap[params.targetStatus],
          targetId: sem.id,
          academicYear: sem.academicYear,
          semesterNumber: sem.semesterNumber,
          previousState: prev,
          newState: params.targetStatus,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  applyExceptionalCorrectionAdmin(params: {
    submissionId: string;
    adminId: string;
    actorRole: string;
    newStatus: "APPROVED" | "REJECTED";
    awardedPoints: number;
    reason: string;
  }): void {
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can execute an exceptional SAP correction.");
    }
    if (!params.reason.trim() || params.reason.trim().length < 5) {
      throw new Error("Mandatory audit reason is required for exceptional SAP corrections.");
    }
    const state = loadSapState();
    const sub = state.submissions.find((s) => s.id === params.submissionId);
    if (!sub) throw new Error("SAP submission not found.");

    const nowIso = new Date().toISOString();
    const award = params.newStatus === "APPROVED" ? Math.max(0, params.awardedPoints) : 0;

    const nextSubmissions = state.submissions.map((item) =>
      item.id === sub.id
        ? {
            ...item,
            status: params.newStatus,
            mentorReview: {
              reviewedByMentorId: params.adminId,
              reviewedByMentorName: `Admin Exceptional Correction (${params.adminId})`,
              reviewedAt: nowIso,
              decision: params.newStatus,
              awardedPoints: award,
              remarks: params.reason.trim(),
            },
          }
        : item
    );

    persistState({
      ...state,
      submissions: nextSubmissions,
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action: "SAP_EXCEPTIONAL_CORRECTION",
          targetId: sub.id,
          academicYear: sub.academicYear,
          semesterNumber: sub.semesterNumber,
          previousState: `${sub.status} (${sub.mentorReview?.awardedPoints ?? 0} pts)`,
          newState: `${params.newStatus} (${award} pts)`,
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },

  updateScoringRulePointsAdmin(params: {
    ruleId: string;
    points: number;
    adminId: string;
    actorRole: string;
    reason: string;
  }): void {
    if (params.actorRole !== "admin") {
      throw new Error("Only an authorized Admin can modify SAP scoring configuration.");
    }
    if (Number.isNaN(params.points) || params.points < 0) {
      throw new Error("Scoring rule points must be 0 or greater.");
    }
    if (!params.reason.trim()) {
      throw new Error("Provide an audit reason when updating SAP scoring rules.");
    }
    const state = loadSapState();
    const rule = state.scoringRules.find((r) => r.id === params.ruleId);
    if (!rule) throw new Error("Scoring rule not found (Categories 1-8 only).");

    const nowIso = new Date().toISOString();
    persistState({
      ...state,
      scoringRules: state.scoringRules.map((r) =>
        r.id === params.ruleId ? { ...r, points: params.points } : r
      ),
      auditLogs: [
        {
          id: nextSapId("SAPAUD"),
          timestamp: nowIso,
          actorId: params.adminId,
          actorRole: "admin",
          action: "SAP_RULE_UPDATED",
          targetId: rule.id,
          previousState: String(rule.points),
          newState: String(params.points),
          reason: params.reason.trim(),
        },
        ...state.auditLogs,
      ],
    });
  },
};
