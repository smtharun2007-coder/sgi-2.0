import { getSupabaseClient } from "@/lib/supabase";
import { extractEdgeInvokeErrorMessage } from "@/lib/edgeError";
import {
  formatDateDDMMYYYY,
  formatDateTime12h,
  formatDatesInTextDDMMYYYY,
  formatLocalIsoDate,
} from "@/lib/dateTimeFormat";
import { buildUpcomingDashboardMilestones } from "@/domain/upcomingEvents";
import {
  CODING_PLATFORMS,
  validateAndParseCodingProfileUrl,
} from "@/domain/codingProfileRules";
import {
  doesLeapSessionMatchProgramme,
  extractActivityDateBounds,
} from "@/domain/leapRules";
import {
  SAP_CATEGORIES,
  computeStudentSapSemesterSummary,
} from "@/domain/sapRules";
import {
  buildLiveWorkingCalendarConfig,
  computeLiveHalfDayStudentAttendance,
  getBoundedDateQueryPlan,
  mapLiveAlterationRow,
  mapLiveWeeklyTimetableRow,
  type AttendanceDateFilterConfig,
} from "@/domain/attendanceRules";
import {
  calculateCatTotals,
  extractCatCellValue,
  formatCatOutOf100Total,
  getSgiGradeLabel,
  normalizeCatScoreTo100,
  sortSubjectsDefaultOrder,
} from "@/domain/sgiRules";
import type {
  DailyTimetableAlteration,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";
import {
  fetchLiveStudentAndMentorIdentity,
  resolveActiveBatchSemester,
} from "@/services/profileMediaService";
import {
  mapHistoricalAcademicSnapshots,
  resolveAcademicResultState,
  supabaseSemesterWorkflowApi,
} from "@/services/semesterWorkflowService";
import { uploadPrivateStorageFile } from "@/services/supabaseStorage";
import {
  buildFallbackDailyActivityFromSnapshot,
  createDefaultLeetCodeStreakSettings,
  formatGuardianLocalDate,
  normalizeGuardianTimeZone,
  validateGuardianReminderTime,
} from "@/domain/leetcodeStreakGuardian";
import type {
  CodingPlatform,
  ConnectedCodingPlatformRecord,
  CodingManualClaim,
  LeetCodeDailyActivitySummary,
  LeetCodeDailyVerificationStatus,
  LeetCodeStreakSettings,
} from "@/types/coding";
import type { SapSemesterConfig, SapSubmission } from "@/types/sap";
import type {
  AnnouncementAttachment,
  AnnouncementPriority,
  AnnouncementStatus,
  AnnouncementTargetRole,
  ApprovalItem,
  AttendanceSubjectSummary,
  CatExamSummary,
  DailyAttendanceRecord,
  DailyPeriodStatus,
  LeapApplicationHistoryEntry,
  LeapEditableField,
  LeapMockTestItem,
  LeapModificationRequest,
  LeapProgramme,
  LeapRegistrationAuditEntry,
  LeapRegistrationWindow,
  LeapStudentApplicationRecord,
  LeapTrainingSessionItem,
  MentorAnnouncementItem,
  MockUserSession,
  OdRequestRecord,
  SemesterRecord,
  SemesterSubjectRecord,
  SemesterTrendPoint,
  SgiPillarBreakdown,
  UpcomingMilestone,
} from "@/types/sgi";

function requireLiveClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase backend is not configured for live portal queries.");
  }
  return client;
}

function asNumOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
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

function mapMarkCell(
  stateRaw: unknown,
  marksRaw: unknown,
  maxMarks: number
): SemesterSubjectRecord["cat1"] {
  const state = String(stateRaw ?? "NOT_PUBLISHED").toUpperCase();
  if (state === "PUBLISHED") {
    const score = asNumOrNull(marksRaw);
    return score !== null
      ? { state: "published", score, maxScore: maxMarks }
      : { state: "not_published" };
  }
  if (state === "ABSENT" || state === "AB") return { state: "absent" };
  if (state === "NIL") return { state: "nil" };
  if (state === "NOT_ATTEMPTED") return { state: "not_attempted" };
  if (state === "NOT_APPLICABLE") return { state: "not_applicable" };
  return { state: "not_published" };
}

export interface LiveBatchSemesterAvailability {
  semesterNo: number;
  academicYearLabel: string;
  startDate: string;
  endDate: string;
  status: "OPEN" | "CLOSED" | "LOCKED";
}

export interface LiveStudentAcademicsOverview {
  semesters: SemesterRecord[];
  trends: SemesterTrendPoint[];
  catSummaries: CatExamSummary[];
  approvals: ApprovalItem[];
  assignedMentorName: string | null;
  assignedMentorCode: string | null;
  batchNo?: string;
  openBatchSemesters?: LiveBatchSemesterAvailability[];
}

function resolveSubjectShortName(
  catalogShortName: unknown,
  recordShortName: unknown,
  fullName: string
): string | null {
  const cat = typeof catalogShortName === "string" ? catalogShortName.trim() : "";
  if (cat) return cat;
  const rawRec = typeof recordShortName === "string" ? recordShortName : "";
  const rec = rawRec.trim();
  if (!rec) return null;
  // Ignore 16-char prefix slices auto-generated from full_name when no real short_name existed
  if (rawRec.length === 16 && fullName.length > 16 && fullName.startsWith(rawRec)) {
    return null;
  }
  return rec;
}

export async function fetchLiveStudentAcademicsOverview(
  session: MockUserSession | null | undefined
): Promise<LiveStudentAcademicsOverview> {
  const client = requireLiveClient();
  const studentId = session?.userId;
  if (!studentId) {
    throw new Error("Authenticated student user ID is missing.");
  }

  const [wfRes, subjRes, acadRes, reqRes, identity, activeRuleRes, catalogRes] = await Promise.all([
    client
      .from("student_semester_workflows")
      .select(
        "id, academic_year_label, semester_no, workflow_status, registration_approved, credit_subjects_approved, verification_approved, final_ca_approved, sgi_submitted, sgi_approved, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks, last_reopened_reason, finalized_at, sgi_snapshot_hash, assigned_mentor_code"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: true }),
    client
      .from("student_subject_records")
      .select(
        "id, workflow_id, semester_no, code, full_name, short_name, subject_type, credits, category, is_internal, credit_status, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks, grade"
      )
      .eq("student_id", studentId)
      .neq("credit_status", "REMOVED")
      .order("semester_no", { ascending: true }),
    client
      .from("student_academics")
      .select(
        "id, semester_no, academic_year_label, cat1_avg, cat2_avg, cat3_avg, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, sgi_grade, approval_status, projects_approval_status, is_current, invalidated_at, historical_snapshots, updated_at"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: true }),
    client
      .from("academic_approval_requests")
      .select(
        "id, workflow_id, semester_no, approval_type, status, student_remarks, reviewer_remarks, created_at, reviewed_at"
      )
      .eq("student_id", studentId)
      .order("created_at", { ascending: false }),
    fetchLiveStudentAndMentorIdentity(session),
    client
      .from("sgi_rule_versions")
      .select("cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks")
      .eq("is_active", true)
      .maybeSingle(),
    Promise.resolve(
      client
        .from("subjects")
        .select("semester_no, code, short_name, department, batch_no, is_active")
        .eq("is_active", true)
    ).catch(() => ({ data: [], error: null })),
  ]);

  if (wfRes.error) throw new Error(wfRes.error.message);
  if (subjRes.error) throw new Error(subjRes.error.message);
  if (acadRes.error) throw new Error(acadRes.error.message);
  if (reqRes.error) throw new Error(reqRes.error.message);

  const workflows = (wfRes.data ?? []) as Array<Record<string, any>>;
  const subjectRows = (subjRes.data ?? []) as Array<Record<string, any>>;
  const acadRows = (acadRes.data ?? []) as Array<Record<string, any>>;
  const reqRows = (reqRes.data ?? []) as Array<Record<string, any>>;
  const defaultRule = (activeRuleRes.data ?? {}) as Record<string, any>;
  const catalogRows =
    !catalogRes?.error && Array.isArray(catalogRes?.data)
      ? (catalogRes.data as Array<Record<string, any>>)
      : [];

  const catalogTargetDept = (identity?.student?.department || session?.department || "").trim().toUpperCase();
  const catalogTargetBatch = (identity?.student?.batchNo || session?.batch || "").trim().toUpperCase();
  const catalogShortBySemCode = new Map<string, { priority: number; shortName: string }>();
  const catalogShortByCode = new Map<string, { priority: number; shortName: string }>();

  for (const row of catalogRows) {
    const code = String(row.code ?? "").trim().toUpperCase();
    const shortName = String(row.short_name ?? "").trim();
    if (!code || !shortName) continue;
    const rowDept = String(row.department ?? "").trim().toUpperCase();
    if (catalogTargetDept && rowDept && rowDept !== catalogTargetDept && rowDept !== "ALL") continue;
    const rowBatch = String(row.batch_no ?? "").trim().toUpperCase();
    if (catalogTargetBatch && rowBatch && rowBatch !== catalogTargetBatch && rowBatch !== "ALL") continue;
    const priority =
      (catalogTargetBatch && rowBatch === catalogTargetBatch ? 0 : 2) +
      (catalogTargetDept && rowDept === catalogTargetDept ? 0 : 1);
    const semKey = `${Number(row.semester_no ?? 0)}:${code}`;
    const existingSem = catalogShortBySemCode.get(semKey);
    if (!existingSem || priority < existingSem.priority) {
      catalogShortBySemCode.set(semKey, { priority, shortName });
    }
    const existingCode = catalogShortByCode.get(code);
    if (!existingCode || priority < existingCode.priority) {
      catalogShortByCode.set(code, { priority, shortName });
    }
  }

  const acadBySem = new Map<number, Record<string, any>>();
  for (const row of acadRows) {
    const semNo = Number(row.semester_no);
    const prev = acadBySem.get(semNo);
    const rowIsCurrent = row.is_current !== false && !row.invalidated_at;
    const prevIsCurrent = prev ? prev.is_current !== false && !prev.invalidated_at : false;
    if (!prev || (rowIsCurrent && !prevIsCurrent)) {
      acadBySem.set(semNo, row);
    }
  }

  const mentorLabel = identity?.mentor?.name
    ? `${identity.mentor.name} (${identity.mentor.mentorCode})`
    : identity?.mentor?.mentorCode || session?.mentorCode || "Assigned Mentor";

  const semesters: SemesterRecord[] = workflows.map((wf) => {
    const semNo = Number(wf.semester_no);
    const acad = acadBySem.get(semNo);
    const cat1Max = Number(wf.cat1_max_marks ?? defaultRule.cat1_max_marks ?? 50);
    const cat2Max = Number(wf.cat2_max_marks ?? defaultRule.cat2_max_marks ?? 50);
    const cat3Max = Number(wf.cat3_max_marks ?? defaultRule.cat3_max_marks ?? 100);
    const caMax = Number(wf.ca_max_marks ?? defaultRule.ca_max_marks ?? 100);

    const semSubjs: SemesterSubjectRecord[] = sortSubjectsDefaultOrder(
      subjectRows
        .filter((s) => String(s.workflow_id) === String(wf.id) && s.credit_status !== "REMOVED")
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
          const code = String(s.code);
          const fullName = String(s.full_name);
          const catalogShort =
            catalogShortBySemCode.get(`${semNo}:${code.trim().toUpperCase()}`)?.shortName ??
            catalogShortByCode.get(code.trim().toUpperCase())?.shortName;
          const shortName = resolveSubjectShortName(catalogShort, s.short_name, fullName);
          return {
            id: String(s.id),
            semesterNumber: semNo,
            code,
            name: fullName,
            shortName,
            category: mapSubjectCategory(s.category, s.subject_type),
            credits: Number(s.credits ?? 0),
            isInternal: Boolean(s.is_internal ?? true),
            facultyName:
              s.credit_status === "PENDING_ADDITION"
                ? "Pending Addition Approval"
                : s.credit_status === "PENDING_DELETION"
                  ? "Pending Removal Approval"
                  : "Faculty Assigned",
            cat1: mapMarkCell(s.cat1_state, s.cat1_marks, cat1Max),
            cat2: mapMarkCell(s.cat2_state, s.cat2_marks, cat2Max),
            cat3: mapMarkCell(s.cat3_state, s.cat3_marks, cat3Max),
            assignmentOrPractical: { state: "not_applicable" },
            finalCa:
              caVal !== null && Number.isFinite(caVal)
                ? { state: "published", score: caVal, maxScore: subCaMax }
                : { state: "not_published" },
            endSemExam: { state: "not_applicable" },
            grade: s.grade ? String(s.grade) : null,
            resultStatus: wf.sgi_approved
              ? "Approved"
              : wf.final_ca_approved
                ? "Published"
                : wf.workflow_status === "ACTIVE"
                  ? "Pending Approval"
                  : "Upcoming",
          };
        })
    );

    const plannedCredits = semSubjs.reduce((sum, s) => sum + s.credits, 0);
    const earnedCredits = wf.final_ca_approved
      ? semSubjs
          .filter((s) => s.grade && !["U", "RA", "AB", "WH", "WC"].includes(s.grade.toUpperCase()))
          .reduce((sum, s) => sum + s.credits, 0)
      : 0;

    const resolvedState = acad
      ? resolveAcademicResultState({
          finalSgi: asNumOrNull(acad.final_sgi),
          sgiGrade: acad.sgi_grade ? String(acad.sgi_grade) : null,
          approvalStatus: acad.approval_status ? String(acad.approval_status) : null,
          projectsApprovalStatus: acad.projects_approval_status
            ? String(acad.projects_approval_status)
            : null,
          isCurrent: acad.is_current !== false,
          invalidatedAt: acad.invalidated_at ? String(acad.invalidated_at) : null,
        })
      : null;

    const semRequests = reqRows.filter((r) => String(r.workflow_id) === String(wf.id));
    const latestReq = semRequests[0];
    const latestApprovedReq =
      semRequests.find(
        (r) =>
          String(r.status).toUpperCase() === "APPROVED" &&
          String(r.approval_type) === "SGI_CALCULATION"
      ) ??
      semRequests.find((r) => String(r.status).toUpperCase() === "APPROVED");

    let approvalStatus: SemesterRecord["approvalStatus"] = "Not Started";
    if (wf.sgi_approved && resolvedState?.isCurrentVerified) {
      approvalStatus = "Approved";
    } else if (latestReq?.status === "REJECTED" || wf.last_reopened_reason) {
      approvalStatus = "Returned";
    } else if (semRequests.some((r) => r.status === "PENDING")) {
      approvalStatus = "Pending Review";
    }

    const status: SemesterRecord["status"] =
      wf.workflow_status === "FINALIZED" && resolvedState?.isCurrentVerified
        ? "Finalized"
        : wf.workflow_status === "ACTIVE"
          ? "In Progress"
          : "Upcoming";

    const verifiedAt =
      approvalStatus === "Approved"
        ? String(
            wf.finalized_at ?? latestApprovedReq?.reviewed_at ?? acad?.updated_at ?? ""
          ).trim() || null
        : null;
    const verifiedBy =
      approvalStatus === "Approved"
        ? (identity?.mentor?.name
            ? `${identity.mentor.name} (${identity.mentor.mentorCode || wf.assigned_mentor_code || ""})`.replace(
                " ()",
                ""
              )
            : String(wf.assigned_mentor_code || mentorLabel || "").trim() || "Assigned Mentor")
        : null;
    const verificationCode =
      approvalStatus === "Approved"
        ? wf.sgi_snapshot_hash
          ? String(wf.sgi_snapshot_hash).slice(0, 12).toUpperCase()
          : `SGI-SEM${semNo}-VERIFIED`
        : null;

    return {
      id: String(wf.id),
      semesterNumber: semNo,
      academicYear: String(wf.academic_year_label),
      status,
      startDate: "",
      endDate: "",
      gpa: resolvedState?.kind === "INVALIDATED" ? null : asNumOrNull(acad?.gpa),
      cgpa: resolvedState?.kind === "INVALIDATED" ? null : asNumOrNull(acad?.cgpa),
      sgiScore: resolvedState?.isCurrentVerified ? resolvedState.verifiedSgi : null,
      attendancePct: asNumOrNull(acad?.attendance_pct),
      earnedCredits,
      plannedCredits,
      approvalStatus,
      mentorRemarks:
        String(latestReq?.reviewer_remarks ?? wf.last_reopened_reason ?? "").trim() ||
        (approvalStatus === "Approved"
          ? "Verified by assigned faculty mentor."
          : "Progress synced with live semester workflow."),
      verifiedBy,
      verifiedAt,
      verificationCode,
      sgiPillars:
        resolvedState?.isCurrentVerified && acad
          ? [
              {
                pillar: "Academic",
                weightLabel: "40%",
                weightPercent: 40,
                score: Number(acad.academic_score ?? 0),
                maxScore: 10,
              },
              {
                pillar: "Skills",
                weightLabel: "20%",
                weightPercent: 20,
                score: Number(acad.skills_score ?? 0),
                maxScore: 10,
              },
              {
                pillar: "Projects",
                weightLabel: "10%",
                weightPercent: 10,
                score: Number(acad.projects_score ?? 0),
                maxScore: 10,
              },
              {
                pillar: "Activities",
                weightLabel: "20%",
                weightPercent: 20,
                score: Number(acad.activities_score ?? 0),
                maxScore: 10,
              },
              {
                pillar: "Discipline",
                weightLabel: "10%",
                weightPercent: 10,
                score: Number(acad.discipline_score ?? 0),
                maxScore: 10,
              },
            ]
          : undefined,
      subjects: semSubjs,
    };
  });

  const trends: SemesterTrendPoint[] = acadRows
    .map((a) => {
      const state = resolveAcademicResultState({
        finalSgi: asNumOrNull(a.final_sgi),
        sgiGrade: a.sgi_grade ? String(a.sgi_grade) : null,
        approvalStatus: a.approval_status ? String(a.approval_status) : null,
        projectsApprovalStatus: a.projects_approval_status
          ? String(a.projects_approval_status)
          : null,
        isCurrent: a.is_current !== false,
        invalidatedAt: a.invalidated_at ? String(a.invalidated_at) : null,
      });
      const semRec = semesters.find((s) => s.semesterNumber === Number(a.semester_no));
      if (!state.isCurrentVerified || state.verifiedSgi === null) {
        return null;
      }
      return {
        semester: `Sem ${a.semester_no}`,
        semesterNumber: Number(a.semester_no),
        sgi: state.verifiedSgi,
        gpa: asNumOrNull(a.gpa) ?? 0,
        cgpa: asNumOrNull(a.cgpa) ?? 0,
        attendancePct: asNumOrNull(a.attendance_pct) ?? 0,
        credits:
          semRec && semRec.earnedCredits > 0
            ? semRec.earnedCredits
            : (semRec?.plannedCredits ?? 0),
      };
    })
    .filter((pt): pt is SemesterTrendPoint => pt !== null);

  const latestSem = semesters[semesters.length - 1];
  const latestAcad = latestSem ? acadBySem.get(latestSem.semesterNumber) : undefined;
  const creditedInternalSubjects =
    latestSem?.subjects.filter((s) => s.isInternal && s.credits > 0) ?? [];
  const latestCatTotals = calculateCatTotals(
    creditedInternalSubjects.map((s) => {
      const c1 = extractCatCellValue(s.cat1);
      const c2 = extractCatCellValue(s.cat2);
      const c3 = extractCatCellValue(s.cat3);
      return {
        credits: s.credits,
        isInternal: s.isInternal,
        cat1: c1.mark,
        cat2: c2.mark,
        cat3: c3.mark,
        cat1Max: c1.maxScore,
        cat2Max: c2.maxScore,
        cat3Max: c3.maxScore,
      };
    })
  );

  const buildCatSummary = (
    exam: CatExamSummary["exam"],
    key: "cat1" | "cat2" | "cat3",
    totalScored: number,
    totalMax: number,
    fallbackAvg: number | null
  ): CatExamSummary => {
    const scores100 = creditedInternalSubjects
      .map((s) => s[key])
      .map((c) => {
        if (c.state === "published") return normalizeCatScoreTo100(c.score, c.maxScore);
        if (c.state === "absent") return 0;
        return null;
      })
      .filter((v): v is number => v !== null);
    const avg =
      totalMax > 0
        ? formatCatOutOf100Total(totalScored, totalMax)
        : fallbackAvg ?? 0;
    const highest = scores100.length > 0 ? Math.max(...scores100) : 0;
    return {
      exam,
      averageScore: avg,
      conductedCount: scores100.length,
      totalInternalCount: creditedInternalSubjects.length,
      highestScore: highest,
      note:
        scores100.length > 0
          ? `Live workflow marks across ${scores100.length} credited subject(s)`
          : "No published marks recorded yet.",
    };
  };

  const catSummaries: CatExamSummary[] = [
    buildCatSummary(
      "CAT 1",
      "cat1",
      latestCatTotals.cat1Total,
      latestCatTotals.cat1Max,
      asNumOrNull(latestAcad?.cat1_avg)
    ),
    buildCatSummary(
      "CAT 2",
      "cat2",
      latestCatTotals.cat2Total,
      latestCatTotals.cat2Max,
      asNumOrNull(latestAcad?.cat2_avg)
    ),
    buildCatSummary(
      "CAT 3",
      "cat3",
      latestCatTotals.cat3Total,
      latestCatTotals.cat3Max,
      asNumOrNull(latestAcad?.cat3_avg)
    ),
  ];

  const approvals: ApprovalItem[] = reqRows.map((r) => {
    const rawStatus = String(r.status ?? "PENDING").toUpperCase();
    const mappedStatus: ApprovalItem["status"] =
      rawStatus === "APPROVED"
        ? "approved"
        : rawStatus === "WITHDRAWN"
          ? "withdrawn"
          : rawStatus === "REJECTED"
            ? "rejected"
            : "pending";
    return {
      id: String(r.id),
      workflowId: r.workflow_id ? String(r.workflow_id) : undefined,
      type: String(r.approval_type ?? "WORKFLOW").replace(/_/g, " "),
      semester: Number(r.semester_no ?? 1),
      submittedAt: r.created_at ? formatDateTime12h(String(r.created_at)) : "",
      status: mappedStatus,
      reviewer: mentorLabel,
      remarks: r.reviewer_remarks
        ? String(r.reviewer_remarks)
        : r.student_remarks
          ? String(r.student_remarks)
          : undefined,
    };
  });

  let openBatchSemesters: LiveBatchSemesterAvailability[] | undefined = undefined;
  const studentBatchNo = identity?.student?.batchNo?.trim() ?? "";
  const studentDept = identity?.student?.department?.trim() ?? "";
  try {
    if (studentBatchNo && studentBatchNo.toUpperCase() !== "ALL") {
      const { data: semRows, error: semErr } = await client
        .from("semesters")
        .select("semester_no, academic_year_label, batch_no, department, start_date, end_date, status")
        .order("semester_no", { ascending: true });
      if (!semErr && Array.isArray(semRows)) {
        openBatchSemesters = (semRows as Array<Record<string, any>>)
          .filter(
            (s) =>
              String(s.batch_no ?? "").trim().toUpperCase() === studentBatchNo.toUpperCase() &&
              (!studentDept ||
                ["ALL", studentDept.toUpperCase()].includes(String(s.department ?? "").trim().toUpperCase())) &&
              String(s.status ?? "").toUpperCase() === "OPEN"
          )
          .map((s) => ({
            semesterNo: Number(s.semester_no ?? 1),
            academicYearLabel: String(s.academic_year_label ?? ""),
            startDate: String(s.start_date ?? ""),
            endDate: String(s.end_date ?? ""),
            status: "OPEN" as const,
          }));
      }
    } else if (studentBatchNo) {
      openBatchSemesters = [];
    }
  } catch {
    // Non-fatal in minimal test mocks
  }

  return {
    semesters,
    trends,
    catSummaries,
    approvals,
    assignedMentorName: identity?.mentor?.name ?? null,
    assignedMentorCode: identity?.mentor?.mentorCode ?? session?.mentorCode ?? null,
    ...(studentBatchNo ? { batchNo: studentBatchNo } : {}),
    ...(openBatchSemesters !== undefined ? { openBatchSemesters } : {}),
  };
}

export async function fetchLiveStudentSgiGrowth(studentId: string): Promise<{
  trends: SemesterTrendPoint[];
  verifiedLatest: {
    sgi: number;
    gpa: number | null;
    cgpa: number | null;
    gradeLabel: string;
    semesterNumber: number;
  } | null;
  invalidatedCount: number;
  historicalCyclesCount: number;
  pillars: SgiPillarBreakdown[];
}> {
  const client = requireLiveClient();
  const [summary, acadRes] = await Promise.all([
    supabaseSemesterWorkflowApi.fetchStudentDashboardSummary(studentId),
    client
      .from("student_academics")
      .select(
        "semester_no, gpa, cgpa, final_sgi, sgi_grade, approval_status, projects_approval_status, is_current, invalidated_at, historical_snapshots"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: true }),
  ]);
  if (acadRes.error) throw new Error(acadRes.error.message);

  const acadRows = (acadRes.data ?? []) as Array<Record<string, any>>;
  let invalidatedCount = 0;
  let historicalCyclesCount = 0;
  for (const row of acadRows) {
    const state = resolveAcademicResultState({
      finalSgi: asNumOrNull(row.final_sgi),
      sgiGrade: row.sgi_grade ? String(row.sgi_grade) : null,
      approvalStatus: row.approval_status ? String(row.approval_status) : null,
      projectsApprovalStatus: row.projects_approval_status
        ? String(row.projects_approval_status)
        : null,
      isCurrent: row.is_current !== false,
      invalidatedAt: row.invalidated_at ? String(row.invalidated_at) : null,
    });
    if (state.kind === "INVALIDATED") invalidatedCount += 1;
    historicalCyclesCount += mapHistoricalAcademicSnapshots(row.historical_snapshots).length;
  }

  const latestTrend =
    summary.semesterTrends.length > 0
      ? summary.semesterTrends[summary.semesterTrends.length - 1]
      : null;

  return {
    trends: summary.semesterTrends,
    verifiedLatest:
      summary.resultState.isCurrentVerified && summary.resultState.verifiedSgi !== null
        ? {
            sgi: summary.resultState.verifiedSgi,
            gpa: summary.gpa,
            cgpa: summary.cgpa,
            gradeLabel: getSgiGradeLabel(summary.resultState.verifiedSgi),
            semesterNumber: summary.activeSemesterNo ?? latestTrend?.semesterNumber ?? 1,
          }
        : latestTrend
          ? {
              sgi: latestTrend.sgi,
              gpa: latestTrend.gpa,
              cgpa: latestTrend.cgpa,
              gradeLabel: getSgiGradeLabel(latestTrend.sgi),
              semesterNumber: latestTrend.semesterNumber,
            }
          : null,
    invalidatedCount,
    historicalCyclesCount,
    pillars: summary.sgiPillars,
  };
}

export interface LiveStudentDashboardExtras {
  codingConnectedCount: number;
  codingSyncedCount: number;
  totalSolved: number | null;
  totalPublicRepos: number | null;
  streakDays: number | null;
  sapApprovedPoints: number;
  sapPendingPoints: number;
  sapTotalSubmissions: number;
  upcomingEvents: UpcomingMilestone[];
}

export async function fetchLiveStudentDashboardExtras(
  studentId: string
): Promise<LiveStudentDashboardExtras> {
  const client = requireLiveClient();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayIso = formatLocalIsoDate(now);
  const startOfTodayIso = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0
  ).toISOString();

  const [codingRes, sapRes, annRes, leapWinRes, calendarRes] = await Promise.all([
    client
      .from("coding_profiles")
      .select("platform, profile_url, sync_status, snapshot_data")
      .eq("student_id", studentId),
    client
      .from("sap_submissions")
      .select("status, claimed_points, awarded_points")
      .eq("student_id", studentId),
    client
      .from("announcements")
      .select("id, title, category_type, publish_at, expires_at, created_at")
      .eq("status", "PUBLISHED")
      .or(
        `expires_at.gte.${nowIso},publish_at.gte.${startOfTodayIso},created_at.gte.${startOfTodayIso}`
      )
      .order("created_at", { ascending: false })
      .limit(15),
    client
      .from("leap_registration_windows")
      .select("id, title, target_type, batch_no, opening_at, closing_at, manually_closed_at")
      .is("manually_closed_at", null)
      .gte("closing_at", nowIso)
      .order("closing_at", { ascending: true })
      .limit(10),
    client
      .from("mentor_calendar_events")
      .select("id, event_date, title, event_type, description, author_role")
      .gte("event_date", todayIso)
      .order("event_date", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(30),
  ]);

  const codingRows = codingRes.error ? [] : ((codingRes.data ?? []) as Array<Record<string, any>>);
  const connected = codingRows.filter((r) => Boolean(String(r.profile_url ?? "").trim()));
  const lcRow = connected.find((r) => r.platform === "LeetCode");
  const ghRow = connected.find((r) => r.platform === "GitHub");
  const lcSnap = (lcRow?.snapshot_data ?? {}) as Record<string, any>;
  const ghSnap = (ghRow?.snapshot_data ?? {}) as Record<string, any>;

  const sapRows = sapRes.error ? [] : ((sapRes.data ?? []) as Array<Record<string, any>>);
  const sapApprovedPoints = sapRows
    .filter((r) => r.status === "APPROVED")
    .reduce((sum, r) => sum + Number(r.awarded_points ?? r.claimed_points ?? 0), 0);
  const sapPendingPoints = sapRows
    .filter((r) => r.status === "PENDING" || r.status === "CLARIFICATION_REQUESTED")
    .reduce((sum, r) => sum + Number(r.claimed_points ?? 0), 0);

  const upcomingEvents = buildUpcomingDashboardMilestones({
    leapWindows: leapWinRes.error ? [] : ((leapWinRes.data ?? []) as Array<Record<string, any>>),
    calendarEvents: calendarRes.error ? [] : ((calendarRes.data ?? []) as Array<Record<string, any>>),
    announcements: annRes.error ? [] : ((annRes.data ?? []) as Array<Record<string, any>>),
    now,
    limit: 5,
    routes: {
      leap: { targetPath: "/leap" },
      announcement: { targetPath: "/announcements" },
      calendar: { targetPath: "/calendar" },
    },
  });

  return {
    codingConnectedCount: connected.length,
    codingSyncedCount: connected.filter((r) => r.sync_status === "Synced").length,
    totalSolved: asNumOrNull(lcSnap.totalSolved),
    totalPublicRepos: asNumOrNull(ghSnap.publicRepoCount),
    streakDays: asNumOrNull(lcSnap.activeStreakDays),
    sapApprovedPoints: Math.min(5, Math.round(sapApprovedPoints * 100) / 100),
    sapPendingPoints: Math.round(sapPendingPoints * 100) / 100,
    sapTotalSubmissions: sapRows.length,
    upcomingEvents,
  };
}

export interface LiveMonthlyAttendanceReport {
  id: string;
  studentRoll: string;
  studentName: string;
  reportingMonth: string;
  semesterNumber: number;
  overallPct: number;
  thresholdTier: "NORMAL" | "WARNING_LT_75" | "CRITICAL_LT_65";
  generatedAt: string;
  summaryMarkdown: string;
}

export interface LiveStudentAttendanceBundle {
  batchNo?: string;
  hasOpenSemester?: boolean;
  activeSemesterNo?: number | null;
  halfDayConducted: number;
  halfDayAttended: number;
  morningUnits: number;
  morningPresentOrOd: number;
  afternoonUnits: number;
  afternoonPresentOrOd: number;
  overallHalfDayPct: number | null;
  subjects: AttendanceSubjectSummary[];
  dailyRecords: DailyAttendanceRecord[];
  odRequests: Array<
    OdRequestRecord & {
      proofPath: string | null;
      sessionScope: "MORNING" | "AFTERNOON" | "FULL_DAY";
      category: string;
    }
  >;
  monthlyReports: LiveMonthlyAttendanceReport[];
  weeklyTimetable: WeeklyTimetableEntry[];
  alterations: DailyTimetableAlteration[];
  calendar: WorkingCalendarConfig;
}

function mapDailyAttendanceRecords(
  halfDayRows: ReturnType<typeof computeLiveHalfDayStudentAttendance>["dailyRecords"],
  holidayDates: Set<string>
): DailyAttendanceRecord[] {
  const dailyByDate = new Map<
    string,
    { am: DailyPeriodStatus; pm: DailyPeriodStatus; holiday: boolean; subjects: string[] }
  >();
  for (const row of halfDayRows) {
    dailyByDate.set(row.date, {
      am: row.am === "UNMARKED" ? "NOT_MARKED" : row.am,
      pm: row.pm === "UNMARKED" ? "NOT_MARKED" : row.pm,
      holiday: holidayDates.has(row.date),
      subjects: row.subjects,
    });
  }
  for (const hDate of holidayDates) {
    if (!dailyByDate.has(hDate)) {
      dailyByDate.set(hDate, { am: "HOLIDAY", pm: "HOLIDAY", holiday: true, subjects: [] });
    }
  }

  return Array.from(dailyByDate.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateIso, d]) => {
      const dt = new Date(`${dateIso}T00:00:00Z`);
      const dayLabel = Number.isNaN(dt.getTime())
        ? ""
        : dt.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
      let summaryStatus: DailyAttendanceRecord["summaryStatus"] = "Not Marked";
      let unitCredit = "0.0 / 1.0";
      if (d.holiday || (d.am === "HOLIDAY" && d.pm === "HOLIDAY")) {
        summaryStatus = "Holiday";
        unitCredit = "Excluded";
      } else {
        const amCredit = d.am === "PRESENT" || d.am === "OD" ? 0.5 : 0;
        const pmCredit = d.pm === "PRESENT" || d.pm === "OD" ? 0.5 : 0;
        const total = amCredit + pmCredit;
        unitCredit = `${total.toFixed(1)} / 1.0`;
        if (d.am === "NOT_MARKED" && d.pm === "NOT_MARKED") summaryStatus = "Not Marked";
        else if (d.am === "OD" && d.pm === "OD") summaryStatus = "OD";
        else if (total === 1) summaryStatus = "Present";
        else if (total === 0.5) summaryStatus = "Half Day";
        else summaryStatus = "Absent";
      }
      return {
        id: dateIso,
        date: dateIso,
        dateLabel: formatDateDDMMYYYY(dateIso),
        dayLabel,
        morningH1: d.am,
        afternoonH5: d.pm,
        summaryStatus,
        unitCredit,
        subjectBreakdown: d.subjects.join(", ") || "No conducted sessions marked",
      };
    });
}

export async function fetchLiveStudentAttendanceBundle(
  session: MockUserSession | null | undefined
): Promise<LiveStudentAttendanceBundle> {
  const client = requireLiveClient();
  const studentId = session?.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const { data: prof } = await client
    .from("profiles")
    .select("batch_no, department, current_semester")
    .eq("id", studentId)
    .maybeSingle();
  const batchNo = String(prof?.batch_no ?? "");
  const activeBatchSem = await resolveActiveBatchSemester(client, {
    batchNo,
    department: prof?.department ? String(prof.department) : null,
    fallbackSemester: Number(prof?.current_semester ?? 5),
    fallbackAcademicYear: "",
  });
  const semesterNo = activeBatchSem.semesterNo;
  const hasOpenSemester = activeBatchSem.fromOpenSemester;

  const [sessRes, recRes, subjRes, stuSubjRes, odRes, repRes, ttRes, altRes, calRulesRes, calCfgRes] =
    await Promise.all([
    batchNo && hasOpenSemester
      ? client
          .from("attendance_sessions")
          .select("id, session_date, period_no, half_day_slot, subject_code, status")
          .eq("batch_no", batchNo)
          .eq("semester_no", semesterNo)
          .order("session_date", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    hasOpenSemester
      ? client
          .from("attendance_records")
          .select("id, session_id, mark_status")
          .eq("student_id", studentId)
      : Promise.resolve({ data: [], error: null }),
    batchNo && hasOpenSemester
      ? client
          .from("subjects")
          .select("code, full_name, subject_type, credits, is_internal, is_active")
          .eq("batch_no", batchNo)
          .eq("semester_no", semesterNo)
      : Promise.resolve({ data: [], error: null }),
    hasOpenSemester
      ? client
          .from("student_subject_records")
          .select("code, full_name, subject_type, credits, is_internal")
          .eq("student_id", studentId)
          .eq("semester_no", semesterNo)
          .neq("credit_status", "REMOVED")
      : Promise.resolve({ data: [], error: null }),
    client
      .from("od_requests")
      .select("id, from_date, to_date, session_scope, category, reason, proof_url, status, mentor_remarks, created_at")
      .eq("student_id", studentId)
      .order("created_at", { ascending: false }),
    client
      .from("monthly_attendance_reports")
      .select("id, student_id, student_roll, semester_no, reporting_month, overall_conducted, overall_attended, overall_pct, warnings, report_markdown, delivery_status, generated_at")
      .eq("student_id", studentId)
      .order("reporting_month", { ascending: false }),
    batchNo && hasOpenSemester
      ? client
          .from("attendance_weekly_timetable")
          .select("*")
          .eq("batch_no", batchNo)
          .eq("semester_no", semesterNo)
          .order("period_no", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    batchNo && hasOpenSemester
      ? client
          .from("attendance_daily_alterations")
          .select("*")
          .eq("batch_no", batchNo)
          .eq("semester_no", semesterNo)
          .order("effective_date", { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [], error: null }),
    client
      .from("attendance_calendar_rules")
      .select("*")
      .order("rule_date", { ascending: false })
      .limit(200),
    client
      .from("system_settings")
      .select("setting_value")
      .eq("setting_key", "attendance_calendar_config")
      .maybeSingle(),
  ]);

  if (sessRes.error) throw new Error(sessRes.error.message);
  if (recRes.error) throw new Error(recRes.error.message);
  if (subjRes.error) throw new Error(subjRes.error.message);
  if (odRes.error) throw new Error(odRes.error.message);

  const sessions = (sessRes.data ?? []) as Array<Record<string, any>>;
  const records = (recRes.data ?? []) as Array<Record<string, any>>;
  const subjectCatalog = (subjRes.data ?? []) as Array<Record<string, any>>;
  const studentRegSubjects = (stuSubjRes.error ? [] : (stuSubjRes.data ?? [])) as Array<Record<string, any>>;

  const subjectNameMap = new Map<string, string>();
  const subjectMetaMap = new Map<string, { isInternal: boolean; credits: number }>();
  for (const s of subjectCatalog) {
    const codeKey = String(s.code ?? "").trim().toUpperCase();
    if (!codeKey) continue;
    subjectNameMap.set(String(s.code), String(s.full_name));
    subjectMetaMap.set(codeKey, {
      isInternal:
        typeof s.is_internal === "boolean"
          ? s.is_internal
          : String(s.subject_type ?? "") !== "Lab",
      credits: Number(s.credits ?? 0),
    });
  }
  for (const s of studentRegSubjects) {
    const codeKey = String(s.code ?? "").trim().toUpperCase();
    if (!codeKey) continue;
    if (!subjectNameMap.has(String(s.code))) {
      subjectNameMap.set(String(s.code), String(s.full_name));
    }
    subjectMetaMap.set(codeKey, {
      isInternal:
        typeof s.is_internal === "boolean"
          ? s.is_internal
          : String(s.subject_type ?? "") !== "Lab",
      credits: Number(s.credits ?? 0),
    });
  }

  const holidayDates = new Set<string>();
  for (const sess of sessions) {
    if (String(sess.status ?? "").toUpperCase() === "HOLIDAY") {
      const dateIso = String(sess.session_date ?? "").trim();
      if (dateIso) holidayDates.add(dateIso);
    }
  }

  const halfDay = computeLiveHalfDayStudentAttendance({
    sessions: sessions.map((s) => ({
      id: String(s.id ?? ""),
      session_date: String(s.session_date ?? ""),
      period_no: s.period_no != null ? Number(s.period_no) : null,
      half_day_slot: s.half_day_slot ? String(s.half_day_slot) : null,
      subject_code: s.subject_code ? String(s.subject_code) : null,
      status: s.status ? String(s.status) : null,
    })),
    records: records.map((r) => ({
      session_id: String(r.session_id ?? ""),
      mark_status: r.mark_status ? String(r.mark_status) : null,
    })),
    subjectNamesByCode: subjectNameMap,
  });

  const subjects: AttendanceSubjectSummary[] = sortSubjectsDefaultOrder(
    halfDay.subjects.map((row) => {
      const meta = subjectMetaMap.get(String(row.code ?? "").trim().toUpperCase());
      return {
        id: row.code,
        code: row.code,
        subject: row.name,
        credits: meta?.credits,
        isInternal: meta?.isInternal,
        conducted: row.conducted,
        present: row.present,
        absent: row.absent,
        odApproved: row.odApproved,
        percentage: row.pct,
        publishState: row.conducted > 0 ? ("Published" as const) : ("Pending Sync" as const),
      };
    })
  );

  const dailyRecords = mapDailyAttendanceRecords(halfDay.dailyRecords, holidayDates);

  const odRequests = ((odRes.data ?? []) as Array<Record<string, any>>).map((row) => ({
    id: String(row.id),
    type: "OD Request" as const,
    dateFrom: String(row.from_date ?? ""),
    dateTo: String(row.to_date ?? ""),
    hoursLabel:
      row.session_scope === "MORNING"
        ? "Morning (Half Day)"
        : row.session_scope === "AFTERNOON"
          ? "Afternoon (Half Day)"
          : "Full Day",
    reason: String(row.reason ?? ""),
    attachmentName: row.proof_url ? String(row.proof_url).split("/").pop() : undefined,
    proofPath: row.proof_url ? String(row.proof_url) : null,
    sessionScope: (row.session_scope ?? "FULL_DAY") as "MORNING" | "AFTERNOON" | "FULL_DAY",
    category: String(row.category ?? "Institutional Event"),
    status:
      row.status === "APPROVED"
        ? ("approved" as const)
        : row.status === "REJECTED"
          ? ("rejected" as const)
          : ("pending" as const),
    mentorRemarks: row.mentor_remarks ? String(row.mentor_remarks) : undefined,
    submittedAt: row.created_at ? formatDateTime12h(String(row.created_at)) : "",
  }));

  const monthlyReports: LiveMonthlyAttendanceReport[] = (
    repRes.error ? [] : ((repRes.data ?? []) as Array<Record<string, any>>)
  ).map((r) => {
    const pct = Number(r.overall_pct ?? 0);
    const warnings = Array.isArray(r.warnings) ? r.warnings.map(String) : [];
    const thresholdTier: LiveMonthlyAttendanceReport["thresholdTier"] =
      pct < 65 || warnings.some((w) => w.includes("65"))
        ? "CRITICAL_LT_65"
        : pct < 75 || warnings.some((w) => w.includes("75"))
          ? "WARNING_LT_75"
          : "NORMAL";
    return {
      id: String(r.id),
      studentRoll: String(r.student_roll),
      studentName: session?.name ?? String(r.student_roll),
      reportingMonth: String(r.reporting_month),
      semesterNumber: Number(r.semester_no ?? semesterNo),
      overallPct: pct,
      thresholdTier,
      generatedAt: String(r.generated_at ?? ""),
      summaryMarkdown: String(r.report_markdown ?? ""),
    };
  });

  const weeklyTimetable: WeeklyTimetableEntry[] = (
    ttRes.error ? [] : ((ttRes.data ?? []) as Array<Record<string, any>>)
  ).map(mapLiveWeeklyTimetableRow);
  const alterations: DailyTimetableAlteration[] = (
    altRes.error ? [] : ((altRes.data ?? []) as Array<Record<string, any>>)
  ).map(mapLiveAlterationRow);
  const calendar = buildLiveWorkingCalendarConfig(
    calRulesRes.error ? [] : ((calRulesRes.data ?? []) as Array<Record<string, any>>),
    calCfgRes.error ? null : ((calCfgRes.data?.setting_value as Record<string, any> | null) ?? null)
  );

  return {
    batchNo,
    hasOpenSemester,
    activeSemesterNo: hasOpenSemester ? semesterNo : null,
    halfDayConducted: halfDay.halfDayConducted,
    halfDayAttended: halfDay.halfDayAttended,
    morningUnits: halfDay.morningUnits,
    morningPresentOrOd: halfDay.morningPresentOrOd,
    afternoonUnits: halfDay.afternoonUnits,
    afternoonPresentOrOd: halfDay.afternoonPresentOrOd,
    overallHalfDayPct: halfDay.overallHalfDayPct,
    subjects,
    dailyRecords,
    odRequests,
    monthlyReports,
    weeklyTimetable,
    alterations,
    calendar,
  };
}

/**
 * Fetches subject-wise attendance summaries grouped by semester_no for printable reports,
 * ensuring selecting Semester 1/2/3/4 never leaks another semester's subjects.
 */
export async function fetchLiveStudentAttendanceSubjectsBySemester(
  session: MockUserSession | null | undefined
): Promise<Record<number, AttendanceSubjectSummary[]>> {
  const client = requireLiveClient();
  const studentId = session?.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const { data: prof } = await client
    .from("profiles")
    .select("batch_no")
    .eq("id", studentId)
    .maybeSingle();
  const batchNo = String(prof?.batch_no ?? "").trim();
  if (!batchNo) return {};

  const [sessRes, recRes, catalogRes, stuSubjRes] = await Promise.all([
    client
      .from("attendance_sessions")
      .select("id, semester_no, session_date, period_no, half_day_slot, subject_code, status")
      .eq("batch_no", batchNo)
      .order("session_date", { ascending: false }),
    client
      .from("attendance_records")
      .select("id, session_id, mark_status")
      .eq("student_id", studentId),
    client
      .from("subjects")
      .select("semester_no, code, full_name, subject_type, credits, is_internal")
      .eq("batch_no", batchNo),
    client
      .from("student_subject_records")
      .select("semester_no, code, full_name, subject_type, credits, is_internal")
      .eq("student_id", studentId)
      .neq("credit_status", "REMOVED"),
  ]);

  if (sessRes.error) throw new Error(sessRes.error.message);
  if (recRes.error) throw new Error(recRes.error.message);

  const sessions = (sessRes.data ?? []) as Array<Record<string, any>>;
  const records = ((recRes.data ?? []) as Array<Record<string, any>>).map((r) => ({
    session_id: String(r.session_id ?? ""),
    mark_status: r.mark_status ? String(r.mark_status) : null,
  }));

  const subjectNameBySem = new Map<number, Map<string, string>>();
  const subjectMetaBySem = new Map<number, Map<string, { isInternal: boolean; credits: number }>>();
  const registerMeta = (rows: Array<Record<string, any>>) => {
    for (const s of rows) {
      const semNo = Number(s.semester_no ?? 0);
      const code = String(s.code ?? "").trim();
      const codeKey = code.toUpperCase();
      if (!semNo || !codeKey) continue;
      if (!subjectNameBySem.has(semNo)) subjectNameBySem.set(semNo, new Map());
      if (!subjectMetaBySem.has(semNo)) subjectMetaBySem.set(semNo, new Map());
      const names = subjectNameBySem.get(semNo)!;
      if (!names.has(code)) names.set(code, String(s.full_name ?? code));
      subjectMetaBySem.get(semNo)!.set(codeKey, {
        isInternal:
          typeof s.is_internal === "boolean"
            ? s.is_internal
            : String(s.subject_type ?? "") !== "Lab",
        credits: Number(s.credits ?? 0),
      });
    }
  };
  if (!catalogRes.error) registerMeta((catalogRes.data ?? []) as Array<Record<string, any>>);
  if (!stuSubjRes.error) registerMeta((stuSubjRes.data ?? []) as Array<Record<string, any>>);

  const sessionsBySem = new Map<number, Array<Record<string, any>>>();
  for (const s of sessions) {
    const semNo = Number(s.semester_no ?? 0);
    if (!semNo) continue;
    if (!sessionsBySem.has(semNo)) sessionsBySem.set(semNo, []);
    sessionsBySem.get(semNo)!.push(s);
  }

  const out: Record<number, AttendanceSubjectSummary[]> = {};
  for (const [semNo, semSessions] of sessionsBySem.entries()) {
    const semSessionIds = new Set(semSessions.map((s) => String(s.id ?? "")));
    const semRecords = records.filter((r) => semSessionIds.has(r.session_id));
    const halfDay = computeLiveHalfDayStudentAttendance({
      sessions: semSessions.map((s) => ({
        id: String(s.id ?? ""),
        session_date: String(s.session_date ?? ""),
        period_no: s.period_no != null ? Number(s.period_no) : null,
        half_day_slot: s.half_day_slot ? String(s.half_day_slot) : null,
        subject_code: s.subject_code ? String(s.subject_code) : null,
        status: s.status ? String(s.status) : null,
      })),
      records: semRecords,
      subjectNamesByCode: subjectNameBySem.get(semNo),
    });
    const metaMap = subjectMetaBySem.get(semNo);
    out[semNo] = sortSubjectsDefaultOrder(
      halfDay.subjects.map((row) => {
        const meta = metaMap?.get(String(row.code ?? "").trim().toUpperCase());
        return {
          id: row.code,
          code: row.code,
          subject: row.name,
          credits: meta?.credits,
          isInternal: meta?.isInternal,
          conducted: row.conducted,
          present: row.present,
          absent: row.absent,
          odApproved: row.odApproved,
          percentage: row.pct,
          publishState: row.conducted > 0 ? ("Published" as const) : ("Pending Sync" as const),
        };
      })
    );
  }

  return out;
}

export async function fetchLiveStudentDateLogsByFilter(params: {
  session: MockUserSession | null | undefined;
  batchNo: string;
  semesterNo: number;
  filter: AttendanceDateFilterConfig;
}): Promise<DailyAttendanceRecord[]> {
  const plan = getBoundedDateQueryPlan(params.filter);
  if (plan.kind === "empty" || !params.session?.userId || !params.batchNo) return [];
  const client = requireLiveClient();

  let sessQuery = client
    .from("attendance_sessions")
    .select("id, session_date, period_no, half_day_slot, subject_code, status")
    .eq("batch_no", params.batchNo)
    .eq("semester_no", params.semesterNo)
    .order("session_date", { ascending: false })
    .limit(200);

  if (plan.kind === "eq") sessQuery = sessQuery.eq("session_date", plan.date);
  else if (plan.kind === "in") sessQuery = sessQuery.in("session_date", plan.dates);
  else sessQuery = sessQuery.gte("session_date", plan.startDate).lte("session_date", plan.endDate);

  const [sessRes, subjRes] = await Promise.all([
    sessQuery,
    client
      .from("subjects")
      .select("code, full_name")
      .eq("batch_no", params.batchNo)
      .eq("semester_no", params.semesterNo),
  ]);
  if (sessRes.error) throw new Error(sessRes.error.message);

  const sessions = (sessRes.data ?? []) as Array<Record<string, any>>;
  if (sessions.length === 0) return [];

  const sessionIds = sessions.map((s) => String(s.id ?? "")).filter(Boolean);
  const { data: recData, error: recErr } = await client
    .from("attendance_records")
    .select("id, session_id, mark_status")
    .eq("student_id", params.session.userId)
    .in("session_id", sessionIds);
  if (recErr) throw new Error(recErr.message);

  const subjectNameMap = new Map<string, string>();
  for (const s of (subjRes.data ?? []) as Array<Record<string, any>>) {
    subjectNameMap.set(String(s.code), String(s.full_name));
  }

  const holidayDates = new Set<string>();
  for (const sess of sessions) {
    if (String(sess.status ?? "").toUpperCase() === "HOLIDAY") {
      const dateIso = String(sess.session_date ?? "").trim();
      if (dateIso) holidayDates.add(dateIso);
    }
  }

  const halfDay = computeLiveHalfDayStudentAttendance({
    sessions: sessions.map((s) => ({
      id: String(s.id ?? ""),
      session_date: String(s.session_date ?? ""),
      period_no: s.period_no != null ? Number(s.period_no) : null,
      half_day_slot: s.half_day_slot ? String(s.half_day_slot) : null,
      subject_code: s.subject_code ? String(s.subject_code) : null,
      status: s.status ? String(s.status) : null,
    })),
    records: ((recData ?? []) as Array<Record<string, any>>).map((r) => ({
      session_id: String(r.session_id ?? ""),
      mark_status: r.mark_status ? String(r.mark_status) : null,
    })),
    subjectNamesByCode: subjectNameMap,
  });

  return mapDailyAttendanceRecords(halfDay.dailyRecords, holidayDates);
}

export async function submitLiveOdRequest(params: {
  session: MockUserSession;
  fromDate: string;
  toDate: string;
  sessionScope: "MORNING" | "AFTERNOON" | "FULL_DAY";
  category: string;
  reason: string;
  proofFile?: File | null;
}): Promise<void> {
  const client = requireLiveClient();
  const studentId = params.session.userId;
  if (!studentId) throw new Error("Authenticated student user ID required.");

  const { data: prof, error: profErr } = await client
    .from("profiles")
    .select("roll_no, identifier, assigned_mentor_code, batch_no, department, current_semester")
    .eq("id", studentId)
    .single();
  if (profErr || !prof) throw new Error(profErr?.message ?? "Unable to load student profile.");

  const batchNo = String(prof.batch_no ?? "").trim();
  const activeBatchSem = await resolveActiveBatchSemester(client, {
    batchNo,
    department: prof.department ? String(prof.department) : null,
    fallbackSemester: Number(prof.current_semester ?? 1),
    fallbackAcademicYear: "",
  });
  if (!activeBatchSem.fromOpenSemester) {
    throw new Error(
      `No OPEN semester has been created by Admin for batch "${batchNo || "Unassigned"}". Attendance and OD requests are disabled until Admin creates and opens the semester.`
    );
  }

  const rollNo = String(prof.roll_no || prof.identifier || params.session.identifier).trim();
  const assignedMentor = String(prof.assigned_mentor_code || params.session.mentorCode || "UNASSIGNED");

  let proofUrl: string | null = null;
  if (params.proofFile) {
    const uploaded = await uploadPrivateStorageFile({
      file: params.proofFile,
      bucket: "sgi-attachments",
      folderPrefix: `${studentId}/od`,
      ownerIdentifier: rollNo,
      fileCategory: "od-proof",
      maxBytes: 5 * 1024 * 1024,
      previewEnabled: false,
    });
    if (!uploaded.storedInSupabase) {
      throw new Error("Supporting OD document failed to persist in private storage.");
    }
    proofUrl = uploaded.storagePath;
  }

  const { error } = await client.from("od_requests").insert({
    student_id: studentId,
    roll_no: rollNo,
    assigned_mentor: assignedMentor,
    from_date: params.fromDate,
    to_date: params.toDate,
    session_scope: params.sessionScope,
    category: params.category,
    reason: params.reason.trim(),
    proof_url: proofUrl,
    status: "PENDING",
  });
  if (error) {
    throw new Error(error.message || "Failed to submit OD request.");
  }
}

export async function resolveLiveAttachmentSignedUrl(
  storagePath: string | null | undefined,
  bucket: "sgi-attachments" | "sgi-support-attachments" = "sgi-attachments"
): Promise<string | null> {
  const clean = String(storagePath ?? "").trim();
  if (!clean || clean.includes("..") || /^https?:\/\//i.test(clean) || clean.startsWith("data:")) {
    return null;
  }
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(bucket).createSignedUrl(clean, 300);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function fetchLiveStudentCodingBundle(
  session: MockUserSession
): Promise<{
  records: ConnectedCodingPlatformRecord[];
  claims: CodingManualClaim[];
}> {
  const client = requireLiveClient();
  const studentId = session.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const [profRes, claimsRes] = await Promise.all([
    client.from("coding_profiles").select("*").eq("student_id", studentId),
    client
      .from("coding_manual_claims")
      .select("*")
      .eq("student_id", studentId)
      .order("created_at", { ascending: false }),
  ]);
  if (profRes.error) throw new Error(profRes.error.message);
  if (claimsRes.error) throw new Error(claimsRes.error.message);

  const byPlatform = new Map<string, Record<string, any>>();
  for (const r of (profRes.data ?? []) as Array<Record<string, any>>) {
    byPlatform.set(String(r.platform), r);
  }

  const records: ConnectedCodingPlatformRecord[] = CODING_PLATFORMS.map((platform) => {
    const row = byPlatform.get(platform);
    if (!row) {
      return {
        studentRollNo: session.identifier,
        platform,
        profileUrl: null,
        username: null,
        syncStatus: "Not Connected",
        lastAttemptedSyncAt: null,
        lastSuccessfulSyncAt: null,
        nextScheduledSyncAt: null,
        lastError: null,
        snapshotSource: "none",
        leetcode: null,
        hackerrank: null,
        github: null,
        codechef: null,
      };
    }
    const snap = (row.snapshot_data ?? {}) as Record<string, any>;
    return {
      studentRollNo: String(row.student_roll ?? session.identifier),
      platform,
      profileUrl: String(row.profile_url ?? ""),
      username: String(row.username ?? ""),
      syncStatus: row.sync_status ?? "Connected",
      lastAttemptedSyncAt: row.last_attempted_sync_at ? String(row.last_attempted_sync_at) : null,
      lastSuccessfulSyncAt: row.last_successful_sync_at ? String(row.last_successful_sync_at) : null,
      nextScheduledSyncAt: row.next_scheduled_sync_at ? String(row.next_scheduled_sync_at) : null,
      lastError: row.last_error ? String(row.last_error) : null,
      snapshotSource: row.profile_url ? "live_public_api" : "none",
      leetcode: platform === "LeetCode" && snap.totalSolved !== undefined ? (snap as any) : null,
      hackerrank:
        platform === "HackerRank" &&
        (snap.totalBadges !== undefined || snap.certifications !== undefined)
          ? (snap as any)
          : null,
      github: platform === "GitHub" && snap.publicRepoCount !== undefined ? (snap as any) : null,
      codechef:
        platform === "CodeChef" &&
        (snap.currentRating !== undefined ||
          snap.totalSolved !== undefined ||
          snap.totalBadges !== undefined ||
          snap.totalCertificates !== undefined)
          ? (snap as any)
          : null,
    };
  });

  const claims: CodingManualClaim[] = ((claimsRes.data ?? []) as Array<Record<string, any>>).map((c) => ({
    id: String(c.id),
    studentRollNo: String(c.student_roll),
    studentName: session.name,
    assignedMentorId: String(c.assigned_mentor),
    platform: c.platform,
    profileUrl: String(c.profile_url ?? ""),
    statisticLabel: String(c.statistic_label ?? ""),
    claimedValue: String(c.claimed_value ?? ""),
    evidenceName: String(c.evidence_url ?? "").split("/").pop() || "evidence",
    evidenceUrl: String(c.evidence_url ?? ""),
    explanation: String(c.explanation ?? ""),
    submittedAt: c.created_at ? String(c.created_at) : new Date().toISOString(),
    status: c.status,
    mentorRemarks: c.mentor_remarks ? String(c.mentor_remarks) : undefined,
    reviewedBy: c.reviewed_by ? String(c.reviewed_by) : undefined,
    reviewedAt: c.reviewed_at ? String(c.reviewed_at) : undefined,
  }));

  return { records, claims };
}

export interface LiveCodingSyncOutcome {
  refreshedPlatforms: string[];
  skippedCooldown: Array<{ platform: string; waitMinutes: number }>;
}

export async function triggerLiveCodingProfileSync(
  platform?: CodingPlatform
): Promise<LiveCodingSyncOutcome> {
  const client = requireLiveClient();
  const { error, data } = await client.functions.invoke("sync-coding-profiles", {
    body: {
      mode: "manual",
      ...(platform ? { platform } : {}),
    },
  });
  if (error) {
    const msg = await extractEdgeInvokeErrorMessage(
      error,
      "Unable to refresh coding profile via sync-coding-profiles."
    );
    throw new Error(msg);
  }
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) {
    throw new Error(String((data as { error: string }).error));
  }
  const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const refreshedPlatforms = Array.isArray(obj.refreshedPlatforms)
    ? obj.refreshedPlatforms.map(String)
    : platform
      ? [platform]
      : [];
  const skippedCooldown = Array.isArray(obj.skippedCooldown)
    ? (obj.skippedCooldown as Array<Record<string, unknown>>).map((s) => ({
        platform: String(s.platform ?? ""),
        waitMinutes: Number(s.waitMinutes ?? 0) || 1,
      }))
    : [];
  return { refreshedPlatforms, skippedCooldown };
}

export async function connectLiveCodingProfile(
  platform: CodingPlatform,
  rawUrl: string
): Promise<{
  username: string;
  canonicalUrl: string;
  synced: boolean;
  syncError?: string;
}> {
  const client = requireLiveClient();
  const parsed = validateAndParseCodingProfileUrl(rawUrl, platform);
  const { error } = await client.rpc("connect_student_coding_profile", {
    p_platform: platform,
    p_profile_url: parsed.canonicalUrl,
  });
  if (error) {
    throw new Error(error.message || `Unable to connect ${platform} profile.`);
  }
  try {
    await triggerLiveCodingProfileSync(platform);
    return {
      username: parsed.username,
      canonicalUrl: parsed.canonicalUrl,
      synced: true,
    };
  } catch (err) {
    return {
      username: parsed.username,
      canonicalUrl: parsed.canonicalUrl,
      synced: false,
      syncError:
        err instanceof Error
          ? err.message
          : "URL saved; live statistics sync will retry automatically.",
    };
  }
}

export async function disconnectLiveCodingProfile(
  platform: CodingPlatform
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("disconnect_student_coding_profile", {
    p_platform: platform,
  });
  if (error) {
    throw new Error(error.message || `Unable to disconnect ${platform} profile.`);
  }
}

export async function submitLiveCodingManualClaim(params: {
  session: MockUserSession;
  platform: CodingPlatform;
  profileUrl: string;
  statisticLabel: string;
  claimedValue: string;
  explanation: string;
  evidenceFile: File;
}): Promise<void> {
  const client = requireLiveClient();
  const studentId = params.session.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const { data: prof, error: profErr } = await client
    .from("profiles")
    .select("roll_no, identifier, assigned_mentor_code")
    .eq("id", studentId)
    .single();
  if (profErr || !prof) throw new Error(profErr?.message ?? "Unable to load student profile.");

  const studentRoll = String(prof.roll_no || prof.identifier || params.session.identifier).trim();
  const uploaded = await uploadPrivateStorageFile({
    file: params.evidenceFile,
    bucket: "sgi-attachments",
    folderPrefix: `${studentId}/coding-claims`,
    ownerIdentifier: studentRoll,
    fileCategory: "coding-evidence",
    maxBytes: 5 * 1024 * 1024,
    previewEnabled: false,
  });
  if (!uploaded.storedInSupabase) {
    throw new Error("Evidence upload failed to persist in private storage.");
  }

  const { error } = await client.from("coding_manual_claims").insert({
    student_id: studentId,
    student_roll: studentRoll,
    assigned_mentor: String(prof.assigned_mentor_code || params.session.mentorCode || "UNASSIGNED"),
    platform: params.platform,
    profile_url: params.profileUrl.trim(),
    statistic_label: params.statisticLabel.trim(),
    claimed_value: params.claimedValue.trim(),
    evidence_url: uploaded.storagePath,
    explanation: params.explanation.trim(),
    status: "Student Submitted",
  });
  if (error) throw new Error(error.message);
}

const STREAK_SETTINGS_COLUMNS =
  "student_id, reminders_enabled, morning_reminder_time, evening_reminder_time, timezone, updated_at";
const STREAK_DAILY_LOG_COLUMNS =
  "local_date, timezone, leetcode_username, is_completed, accepted_problem_count, current_streak, last_accepted_submission_at, last_verified_at, verification_status, verification_error, morning_reminder_status, evening_reminder_status";

function isMissingGuardianTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? "").trim().toUpperCase();
  const msg = String(error.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

export async function fetchLiveLeetCodeStreakGuardianBundle(
  session: MockUserSession,
  leetcodeRecord?: ConnectedCodingPlatformRecord
): Promise<{
  settings: LeetCodeStreakSettings;
  dailyActivity: LeetCodeDailyActivitySummary;
}> {
  const client = requireLiveClient();
  const studentId = session.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const settingsRes = await client
    .from("leetcode_streak_settings")
    .select(STREAK_SETTINGS_COLUMNS)
    .eq("student_id", studentId)
    .maybeSingle();

  if (settingsRes.error && !isMissingGuardianTableError(settingsRes.error)) {
    throw new Error(settingsRes.error.message || "Unable to load LeetCode streak reminder settings.");
  }

  const rawSettings = settingsRes.data as Record<string, unknown> | null;
  const settings: LeetCodeStreakSettings = rawSettings
    ? {
        studentId,
        remindersEnabled: rawSettings.reminders_enabled !== false,
        morningReminderTime: String(rawSettings.morning_reminder_time ?? "08:00"),
        eveningReminderTime: String(rawSettings.evening_reminder_time ?? "19:00"),
        timezone: normalizeGuardianTimeZone(rawSettings.timezone),
        updatedAt: rawSettings.updated_at ? String(rawSettings.updated_at) : null,
        hasPersistedRow: true,
      }
    : createDefaultLeetCodeStreakSettings(studentId);

  const todayLocalDate = formatGuardianLocalDate(Date.now(), settings.timezone);
  const dailyRes = await client
    .from("leetcode_daily_activity_logs")
    .select(STREAK_DAILY_LOG_COLUMNS)
    .eq("student_id", studentId)
    .eq("local_date", todayLocalDate)
    .maybeSingle();

  if (dailyRes.error && !isMissingGuardianTableError(dailyRes.error)) {
    throw new Error(dailyRes.error.message || "Unable to load daily LeetCode verification status.");
  }

  const rawDaily = dailyRes.data as Record<string, unknown> | null;
  const snapshotStreak =
    leetcodeRecord?.leetcode &&
    typeof leetcodeRecord.leetcode.activeStreakDays === "number" &&
    Number.isFinite(leetcodeRecord.leetcode.activeStreakDays)
      ? leetcodeRecord.leetcode.activeStreakDays
      : null;

  const dailyActivity: LeetCodeDailyActivitySummary = rawDaily
    ? {
        localDate: String(rawDaily.local_date ?? todayLocalDate),
        timezone: normalizeGuardianTimeZone(rawDaily.timezone ?? settings.timezone),
        isCompleted: Boolean(rawDaily.is_completed),
        acceptedProblemCount: Math.max(0, Number(rawDaily.accepted_problem_count ?? 0) || 0),
        currentStreak:
          rawDaily.current_streak !== null && rawDaily.current_streak !== undefined
            ? Number(rawDaily.current_streak)
            : snapshotStreak,
        lastAcceptedSubmissionAt: rawDaily.last_accepted_submission_at
          ? String(rawDaily.last_accepted_submission_at)
          : null,
        lastVerifiedAt: rawDaily.last_verified_at
          ? String(rawDaily.last_verified_at)
          : leetcodeRecord?.lastSuccessfulSyncAt ?? null,
        verificationStatus: String(
          rawDaily.verification_status ?? "PENDING"
        ) as LeetCodeDailyVerificationStatus,
        verificationError: rawDaily.verification_error
          ? String(rawDaily.verification_error)
          : null,
        morningReminderStatus: String(rawDaily.morning_reminder_status ?? "NONE"),
        eveningReminderStatus: String(rawDaily.evening_reminder_status ?? "NONE"),
      }
    : buildFallbackDailyActivityFromSnapshot({
        record: leetcodeRecord,
        timezone: settings.timezone,
      });

  return { settings, dailyActivity };
}

export async function saveLiveLeetCodeStreakSettings(params: {
  session: MockUserSession;
  remindersEnabled: boolean;
  morningReminderTime: string;
  eveningReminderTime: string;
  timezone: string;
}): Promise<LeetCodeStreakSettings> {
  const client = requireLiveClient();
  const studentId = params.session.userId;
  if (!studentId || params.session.role !== "student") {
    throw new Error("Only the authenticated student can update their LeetCode reminder settings.");
  }

  const morning = validateGuardianReminderTime(params.morningReminderTime, "Morning reminder time");
  const evening = validateGuardianReminderTime(params.eveningReminderTime, "Evening reminder time");
  const tz = normalizeGuardianTimeZone(params.timezone);
  const updatedAt = new Date().toISOString();

  const updatePayload = {
    reminders_enabled: Boolean(params.remindersEnabled),
    morning_reminder_time: morning,
    evening_reminder_time: evening,
    timezone: tz,
    updated_at: updatedAt,
  };

  const runUpdate = () =>
    client
      .from("leetcode_streak_settings")
      .update(updatePayload)
      .eq("student_id", studentId)
      .select(STREAK_SETTINGS_COLUMNS)
      .maybeSingle();

  const updRes = await runUpdate();
  if (updRes.error) {
    throw new Error(updRes.error.message || "Unable to save LeetCode streak reminder settings.");
  }
  if (updRes.data) {
    const r = updRes.data as Record<string, unknown>;
    return {
      studentId,
      remindersEnabled: r.reminders_enabled !== false,
      morningReminderTime: String(r.morning_reminder_time ?? morning),
      eveningReminderTime: String(r.evening_reminder_time ?? evening),
      timezone: normalizeGuardianTimeZone(r.timezone),
      updatedAt: r.updated_at ? String(r.updated_at) : updatedAt,
      hasPersistedRow: true,
    };
  }

  const insRes = await client
    .from("leetcode_streak_settings")
    .insert({
      student_id: studentId,
      ...updatePayload,
    })
    .select(STREAK_SETTINGS_COLUMNS)
    .single();

  if (!insRes.error && insRes.data) {
    const r = insRes.data as Record<string, unknown>;
    return {
      studentId,
      remindersEnabled: r.reminders_enabled !== false,
      morningReminderTime: String(r.morning_reminder_time ?? morning),
      eveningReminderTime: String(r.evening_reminder_time ?? evening),
      timezone: normalizeGuardianTimeZone(r.timezone),
      updatedAt: r.updated_at ? String(r.updated_at) : updatedAt,
      hasPersistedRow: true,
    };
  }

  const errCode = String((insRes.error as { code?: string | null } | null)?.code ?? "");
  const errMsg = String(insRes.error?.message ?? "").toLowerCase();
  if (errCode === "23505" || errMsg.includes("duplicate key value")) {
    const retryRes = await runUpdate();
    if (retryRes.error || !retryRes.data) {
      throw new Error(
        retryRes.error?.message || "Unable to save LeetCode streak reminder settings."
      );
    }
    const r = retryRes.data as Record<string, unknown>;
    return {
      studentId,
      remindersEnabled: r.reminders_enabled !== false,
      morningReminderTime: String(r.morning_reminder_time ?? morning),
      eveningReminderTime: String(r.evening_reminder_time ?? evening),
      timezone: normalizeGuardianTimeZone(r.timezone),
      updatedAt: r.updated_at ? String(r.updated_at) : updatedAt,
      hasPersistedRow: true,
    };
  }

  throw new Error(insRes.error?.message || "Unable to save LeetCode streak reminder settings.");
}

export async function fetchLiveStudentSapBundle(
  session: MockUserSession
): Promise<{
  batchNo: string;
  department: string;
  assignedMentorCode: string;
  hasCreatedSemester: boolean;
  hasOpenSemester: boolean;
  semesters: SapSemesterConfig[];
  submissions: SapSubmission[];
  summaries: ReturnType<typeof computeStudentSapSemesterSummary>[];
}> {
  const client = requireLiveClient();
  const studentId = session.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const { data: prof } = await client
    .from("profiles")
    .select("roll_no, identifier, department, batch_no, assigned_mentor_code")
    .eq("id", studentId)
    .maybeSingle();

  const batchNo = String(prof?.batch_no ?? "").trim();
  const dept = String(prof?.department ?? session.department ?? "").trim();
  const [semRes, subRes] = await Promise.all([
    batchNo && batchNo.toUpperCase() !== "ALL"
      ? client
          .from("semesters")
          .select("id, academic_year_label, semester_no, department, batch_no, start_date, end_date, status")
          .order("semester_no", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    client
      .from("sap_submissions")
      .select("*")
      .eq("student_id", studentId)
      .order("created_at", { ascending: false }),
  ]);

  if (semRes.error) throw new Error(semRes.error.message);
  if (subRes.error) throw new Error(subRes.error.message);

  const rollNo = String(prof?.roll_no || prof?.identifier || session.identifier);
  const semesters: SapSemesterConfig[] = ((semRes.data ?? []) as Array<Record<string, any>>)
    .filter(
      (s) =>
        String(s.batch_no ?? "").trim().toUpperCase() === batchNo.toUpperCase() &&
        (!dept || ["ALL", dept.toUpperCase()].includes(String(s.department ?? "").trim().toUpperCase()))
    )
    .map((s) => ({
      id: String(s.id),
      academicYear: String(s.academic_year_label),
      semesterNumber: Number(s.semester_no),
      startDate: String(s.start_date ?? ""),
      endDate: String(s.end_date ?? ""),
      status: s.status === "OPEN" ? "OPEN" : s.status === "LOCKED" ? "LOCKED" : "FINALIZED",
      openedBy: "admin",
      openedAt: "",
    }));

  const submissions: SapSubmission[] = ((subRes.data ?? []) as Array<Record<string, any>>).map((r) => {
    const awarded = asNumOrNull(r.awarded_points);
    const createdAt = String(r.created_at ?? "");
    const catNo = Number(r.category_number) as SapSubmission["categoryNumber"];
    const catMeta = SAP_CATEGORIES.find((c) => c.categoryNumber === catNo);
    const startDate = r.start_date ? String(r.start_date) : createdAt.slice(0, 10);
    const endDate = r.end_date ? String(r.end_date) : startDate;
    return {
      id: String(r.id),
      studentRoll: String(r.student_roll),
      studentName: session.name,
      department: dept,
      batchCode: batchNo,
      classSection: "",
      assignedMentorId: String(r.assigned_mentor ?? ""),
      assignedMentorName: session.mentorName ?? String(r.assigned_mentor ?? "Mentor"),
      degreeProgram: "BE/BTech",
      academicYear: String(r.academic_year),
      semesterNumber: Number(r.semester_no),
      categoryNumber: catNo,
      categoryTitle: catMeta?.title ?? `Category ${catNo}`,
      ruleId: r.rule_id ? String(r.rule_id) : undefined,
      paccActivityType: r.pacc_activity_type ? String(r.pacc_activity_type) : undefined,
      organizerDetails: r.organizer_details ? String(r.organizer_details) : undefined,
      eventTitle: String(r.event_title),
      isMultiDay: Boolean(r.is_multi_day),
      startDate,
      endDate,
      durationDays: Number(r.duration_days ?? 1) || 1,
      isPhysicalParticipation: r.is_physical !== false,
      description: String(r.description ?? ""),
      suggestedPoints: asNumOrNull(r.suggested_points),
      claimedPoints: Number(r.claimed_points ?? 0),
      claimDifferenceReason: r.claim_difference_reason ? String(r.claim_difference_reason) : undefined,
      evidence: {
        fileName: String(r.proof_url ?? "Proof").split("/").pop() || "Google Drive Proof",
        fileUrl: r.proof_url ? String(r.proof_url) : null,
        uploadedAt: createdAt,
      },
      status: r.status,
      submittedAt: createdAt,
      ...(r.mentor_remarks || awarded !== null || r.reviewed_at
        ? {
            mentorReview: {
              reviewedByMentorId: String(r.assigned_mentor ?? ""),
              reviewedByMentorName: session.mentorName ?? String(r.assigned_mentor ?? "Mentor"),
              reviewedAt: String(r.reviewed_at ?? r.updated_at ?? createdAt),
              decision: r.status,
              awardedPoints: awarded ?? 0,
              remarks: String(r.mentor_remarks ?? ""),
            },
          }
        : {}),
      ...(r.clarification_response
        ? {
            clarificationResponse: {
              respondedAt: String(r.updated_at ?? createdAt),
              message: String(r.clarification_response),
            },
          }
        : {}),
      correctionHistory: [],
    };
  });

  const summaries = semesters.map((sem) =>
    computeStudentSapSemesterSummary({
      studentRoll: rollNo,
      academicYear: sem.academicYear,
      semesterNumber: sem.semesterNumber,
      semesterStatus: sem.status,
      degreeProgram: "BE/BTech",
      submissions,
    })
  );

  return {
    batchNo,
    department: dept,
    assignedMentorCode: String(prof?.assigned_mentor_code ?? session.mentorCode ?? ""),
    hasCreatedSemester: semesters.length > 0,
    hasOpenSemester: semesters.some((s) => s.status === "OPEN"),
    semesters,
    submissions,
    summaries,
  };
}

export async function submitLiveSapActivity(params: {
  semesterNumber: number;
  categoryNumber: SapSubmission["categoryNumber"];
  ruleId?: string;
  paccActivityType?: string;
  organizerDetails?: string;
  eventTitle: string;
  isMultiDay: boolean;
  startDate: string;
  endDate: string;
  isPhysicalParticipation: boolean;
  description: string;
  suggestedPoints: number | null;
  claimedPoints: number;
  claimDifferenceReason?: string;
  proofLink: string;
}): Promise<{ id: string; semesterNo: number; academicYear: string }> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("submit_student_sap_activity", {
    p_semester_no: params.semesterNumber,
    p_category_number: params.categoryNumber,
    p_event_title: params.eventTitle.trim(),
    p_description: params.description.trim(),
    p_claimed_points: params.claimedPoints,
    p_proof_url: params.proofLink.trim(),
    p_rule_id: params.ruleId?.trim() || null,
    p_pacc_activity_type: params.paccActivityType?.trim() || null,
    p_organizer_details: params.organizerDetails?.trim() || null,
    p_start_date: params.startDate || null,
    p_end_date: params.endDate || params.startDate || null,
    p_is_multi_day: Boolean(params.isMultiDay),
    p_is_physical: Boolean(params.isPhysicalParticipation),
    p_suggested_points: params.suggestedPoints,
    p_claim_difference_reason: params.claimDifferenceReason?.trim() || null,
  });
  if (error) {
    throw new Error(error.message || "Unable to submit SAP activity.");
  }
  const out = (data ?? {}) as Record<string, unknown>;
  return {
    id: String(out.id ?? ""),
    semesterNo: Number(out.semester_no ?? params.semesterNumber),
    academicYear: String(out.academic_year ?? ""),
  };
}

export async function respondLiveSapClarification(params: {
  submissionId: string;
  message: string;
  updatedProofLink?: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("respond_sap_clarification", {
    p_submission_id: params.submissionId,
    p_message: params.message.trim(),
    p_updated_proof_url: params.updatedProofLink?.trim() || null,
  });
  if (error) {
    throw new Error(error.message || "Unable to submit SAP clarification.");
  }
}

function isMissingLeapSchemaError(
  err: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code ?? "").trim();
  const msg = String(err.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table") ||
    msg.includes("schema cache")
  );
}

export interface LiveStudentLeapActivityItem {
  id: string;
  windowId: string;
  activityCode: string;
  title: string;
  activityType: "TRAINING" | "MEETING" | "WORKSHOP" | "OTHER";
  batchNo: string;
  dateLabel: string;
  startDate: string | null;
  endDate: string | null;
  venue: string;
  description: string;
  registered: boolean;
}

export async function fetchLiveStudentLeapBundle(
  session: MockUserSession
): Promise<{
  windows: LeapRegistrationWindow[];
  application: LeapStudentApplicationRecord | null;
  registeredActivityIds: string[];
  assignedMentorUuid: string | null;
  assignedMentorName: string;
  batchNo: string;
  leapTier: string | null;
  modulesAvailable: boolean;
  programmes: LeapProgramme[];
  sessions: LeapTrainingSessionItem[];
  activities: LiveStudentLeapActivityItem[];
  mockTests: LeapMockTestItem[];
}> {
  const client = requireLiveClient();
  const studentId = session.userId;
  if (!studentId) throw new Error("Authenticated student session required.");

  const [identity, profRes] = await Promise.all([
    fetchLiveStudentAndMentorIdentity(session),
    client.from("profiles").select("batch_no, assigned_mentor_id").eq("id", studentId).single(),
  ]);
  if (profRes.error) throw new Error(profRes.error.message);

  const batchNo = String(profRes.data?.batch_no ?? "");
  const batchChoices = Array.from(new Set([batchNo, "All", "ALL"].filter(Boolean)));
  const assignedMentorUuid = profRes.data?.assigned_mentor_id ? String(profRes.data.assigned_mentor_id) : null;
  const assignedMentorName = identity?.mentor?.name ?? session.mentorName ?? "Assigned Mentor";

  const [winRes, appRes, actRes, progRes, sessRes, sessAttRes, actMetaRes, testRes, testResRows] =
    await Promise.all([
      batchChoices.length > 0
        ? client
            .from("leap_registration_windows")
            .select("*")
            .in("batch_no", batchChoices)
            .order("opening_at", { ascending: false })
        : Promise.resolve({ data: [], error: null }),
      client
        .from("leap_applications")
        .select("*")
        .eq("student_id", studentId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from("leap_activity_registrations")
        .select("activity_id")
        .eq("student_id", studentId),
      client.from("leap_programmes").select("*").order("created_at", { ascending: false }),
      client
        .from("leap_training_sessions")
        .select("*")
        .order("session_date", { ascending: false })
        .order("session_number", { ascending: false }),
      client
        .from("leap_session_attendance")
        .select("session_id, mark_status")
        .eq("student_id", studentId),
      client.from("leap_activities").select("*").order("created_at", { ascending: false }),
      client.from("leap_mock_tests").select("*").order("test_date", { ascending: false }),
      client
        .from("leap_mock_test_results")
        .select("test_id, scored_marks, is_absent, remarks")
        .eq("student_id", studentId),
    ]);

  if (winRes.error) throw new Error(winRes.error.message);
  if (appRes.error) throw new Error(appRes.error.message);
  if (actRes.error) throw new Error(actRes.error.message);

  const moduleErrors = [
    progRes.error,
    sessRes.error,
    sessAttRes.error,
    actMetaRes.error,
    testRes.error,
    testResRows.error,
  ].filter(Boolean);
  const missingModuleTable = moduleErrors.some((err) => isMissingLeapSchemaError(err));
  const fatalModuleErr = moduleErrors.find((err) => !isMissingLeapSchemaError(err));
  if (fatalModuleErr) {
    throw new Error(fatalModuleErr.message);
  }
  const modulesAvailable = !missingModuleTable;

  const windowRows = (winRes.data ?? []) as Array<Record<string, any>>;
  const windowIds = windowRows.map((w) => String(w.id));

  let auditByWindow = new Map<string, LeapRegistrationAuditEntry[]>();
  if (windowIds.length > 0) {
    const auditRes = await client
      .from("leap_registration_audit_logs")
      .select("*")
      .in("window_id", windowIds)
      .order("created_at", { ascending: false });
    if (!auditRes.error) {
      for (const a of (auditRes.data ?? []) as Array<Record<string, any>>) {
        const key = String(a.window_id);
        const list = auditByWindow.get(key) ?? [];
        list.push({
          id: String(a.id),
          windowId: key,
          action: a.action,
          actorId: String(a.actor_id ?? "system"),
          actorRole: a.actor_role,
          timestamp: String(a.created_at),
          previousClosingAt: a.previous_closing_at ? String(a.previous_closing_at) : undefined,
          newClosingAt: a.new_closing_at ? String(a.new_closing_at) : undefined,
          reason: String(a.reason ?? ""),
        });
        auditByWindow.set(key, list);
      }
    }
  }

  const windows: LeapRegistrationWindow[] = windowRows.map((w) => ({
    id: String(w.id),
    title: String(w.title),
    targetType: w.target_type,
    activityId: w.activity_id ? String(w.activity_id) : undefined,
    batchNo: String(w.batch_no),
    openingAt: String(w.opening_at),
    closingAt: String(w.closing_at),
    manuallyClosedAt: w.manually_closed_at ? String(w.manually_closed_at) : undefined,
    manuallyClosedBy: w.manually_closed_by ? String(w.manually_closed_by) : undefined,
    createdBy: String(w.created_by),
    createdRole: w.created_role,
    createdAt: String(w.created_at),
    reopenedCount: Number(w.reopened_count ?? 0),
    auditHistory: auditByWindow.get(String(w.id)) ?? [],
  }));

  let application: LeapStudentApplicationRecord | null = null;
  if (appRes.data) {
    const app = appRes.data as Record<string, any>;
    const [modRes, histRes] = await Promise.all([
      client
        .from("leap_application_modification_requests")
        .select("*")
        .eq("application_id", String(app.id))
        .order("request_date", { ascending: false }),
      client
        .from("leap_application_history")
        .select("*")
        .eq("application_id", String(app.id))
        .order("created_at", { ascending: false }),
    ]);

    const modificationRequests: LeapModificationRequest[] = (
      modRes.error ? [] : ((modRes.data ?? []) as Array<Record<string, any>>)
    ).map((m) => ({
      id: String(m.id),
      applicationId: String(m.application_id),
      studentRoll: String(app.student_roll),
      studentName: session.name,
      requestDate: String(m.request_date),
      reason: String(m.reason ?? ""),
      originalValues: (m.original_values ?? {}) as any,
      requestedChanges: (m.requested_changes ?? {}) as any,
      allowedFields: (m.allowed_fields ?? []) as LeapEditableField[],
      decision: m.decision,
      mentorId: m.decided_by_mentor_id ? String(m.decided_by_mentor_id) : undefined,
      mentorName: assignedMentorName,
      decisionDate: m.decision_date ? String(m.decision_date) : undefined,
      remarks: m.remarks ? String(m.remarks) : undefined,
    }));

    const history: LeapApplicationHistoryEntry[] = (
      histRes.error ? [] : ((histRes.data ?? []) as Array<Record<string, any>>)
    ).map((h) => ({
      id: String(h.id),
      timestamp: String(h.created_at),
      actorId: String(h.actor_id ?? "system"),
      actorRole: h.actor_role,
      action: h.action,
      stateAfter: h.state_after,
      snapshot: (h.snapshot ?? {}) as any,
      remarks: h.remarks ? String(h.remarks) : undefined,
    }));

    application = {
      id: String(app.id),
      studentRoll: String(app.student_roll),
      studentName: session.name,
      batchNo,
      windowId: String(app.window_id),
      enrollmentDecision: app.enrollment_decision,
      lifecycleState: app.lifecycle_state,
      isLocked: Boolean(app.is_locked),
      editableFieldsUnlocked: (app.editable_fields_unlocked ?? []) as LeapEditableField[],
      fields: {
        willing: app.willing === "NO" ? "NO" : "YES",
        mentorId: String(app.mentor_id ?? assignedMentorUuid ?? ""),
        mentorName: assignedMentorName,
        leetcodeUrl: String(app.leetcode_url ?? ""),
        hackerrankUrl: String(app.hackerrank_url ?? ""),
      },
      declarationAccepted: Boolean(app.declaration_accepted),
      submittedAt: app.submitted_at ? String(app.submitted_at) : undefined,
      reviewedByMentorId: app.reviewed_by ? String(app.reviewed_by) : undefined,
      reviewedAt: app.reviewed_at ? String(app.reviewed_at) : undefined,
      mentorRemarks: app.mentor_remarks ? String(app.mentor_remarks) : undefined,
      modificationRequests,
      history,
    };
  }

  const registeredActivityIds = ((actRes.data ?? []) as Array<Record<string, any>>).map((a) =>
    String(a.activity_id)
  );
  const registeredSet = new Set(registeredActivityIds);

  const attBySessionId = new Map<string, "PRESENT" | "ABSENT">();
  for (const a of (sessAttRes.error ? [] : (sessAttRes.data ?? [])) as Array<Record<string, any>>) {
    attBySessionId.set(
      String(a.session_id),
      a.mark_status === "ABSENT" ? "ABSENT" : "PRESENT"
    );
  }

  const sessions: LeapTrainingSessionItem[] = (
    (sessRes.error ? [] : (sessRes.data ?? [])) as Array<Record<string, any>>
  ).map((s) => ({
    id: String(s.id),
    programmeId: s.programme_id ? String(s.programme_id) : null,
    batchNo: String(s.batch_no ?? ""),
    sessionNumber: Number(s.session_number ?? 1),
    track: String(s.track ?? "General Track"),
    title: String(s.title ?? ""),
    dateLabel: formatDatesInTextDDMMYYYY(String(s.session_date ?? "")),
    timeLabel: String(s.time_label ?? ""),
    venue: s.venue ? String(s.venue) : undefined,
    status: (s.status as LeapTrainingSessionItem["status"]) ?? "SCHEDULED",
    attendance: attBySessionId.get(String(s.id)),
  }));

  const programmes: LeapProgramme[] = (
    (progRes.error ? [] : (progRes.data ?? [])) as Array<Record<string, any>>
  ).map((p) => {
    const pid = String(p.id);
    const pTitle = String(p.title ?? "");
    const pBatch = String(p.batch_no ?? "");
    const sessionsCount = sessions.filter((s) =>
      doesLeapSessionMatchProgramme(s, { id: pid, title: pTitle, batchNo: pBatch })
    ).length;
    return {
      id: pid,
      title: pTitle,
      category: String(p.category ?? "Technical"),
      batchNo: pBatch,
      activityId: p.activity_id ? String(p.activity_id) : null,
      coordinator: String(p.coordinator_name ?? assignedMentorName),
      sessionsCount,
      status: p.status === "COMPLETED" ? "Completed" : application?.enrollmentDecision === "ACCEPTED" ? "Enrolled" : "Available",
      eligibility: String(p.eligibility ?? "All Enrolled LEAP Students"),
    };
  });

  const activities: LiveStudentLeapActivityItem[] = (
    (actMetaRes.error ? [] : (actMetaRes.data ?? [])) as Array<Record<string, any>>
  ).map((a) => {
    const rawLabel = String(a.event_date_label ?? "");
    const bounds = extractActivityDateBounds(
      rawLabel,
      a.start_date ? String(a.start_date) : null,
      a.end_date ? String(a.end_date) : null
    );
    return {
      id: String(a.id),
      windowId: String(a.window_id),
      activityCode: String(a.activity_code),
      title: String(a.title ?? ""),
      activityType: (a.activity_type as LiveStudentLeapActivityItem["activityType"]) ?? "TRAINING",
      batchNo: String(a.batch_no ?? ""),
      dateLabel: formatDatesInTextDDMMYYYY(rawLabel),
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      venue: String(a.venue ?? ""),
      description: String(a.description ?? ""),
      registered: registeredSet.has(String(a.activity_code)),
    };
  });

  const testResultById = new Map<
    string,
    { scoredMarks: number | null; isAbsent: boolean; remarks: string | undefined }
  >();
  for (const r of (testResRows.error ? [] : (testResRows.data ?? [])) as Array<Record<string, any>>) {
    testResultById.set(String(r.test_id), {
      scoredMarks:
        r.scored_marks !== null && r.scored_marks !== undefined ? Number(r.scored_marks) : null,
      isAbsent: Boolean(r.is_absent),
      remarks: r.remarks ? String(r.remarks) : undefined,
    });
  }

  const mockTests: LeapMockTestItem[] = (
    (testRes.error ? [] : (testRes.data ?? [])) as Array<Record<string, any>>
  ).map((t) => {
    const res = testResultById.get(String(t.id));
    return {
      id: String(t.id),
      title: String(t.title ?? ""),
      dateLabel: formatDatesInTextDDMMYYYY(String(t.test_date ?? "")),
      duration: String(t.duration ?? "90 mins"),
      maxMarks: Number(t.max_marks ?? 100),
      scoredMarks: res?.scoredMarks ?? null,
      status: res?.isAbsent
        ? "ABSENT"
        : ((t.status as LeapMockTestItem["status"]) ?? "UPCOMING"),
      remarks: res?.remarks,
    };
  });

  return {
    windows,
    application,
    registeredActivityIds,
    assignedMentorUuid,
    assignedMentorName,
    batchNo,
    leapTier: identity?.student?.leapTier?.trim() ? identity.student.leapTier.trim() : null,
    modulesAvailable,
    programmes,
    sessions,
    activities,
    mockTests,
  };
}

export async function registerLiveLeapActivityRpc(
  windowId: string,
  activityCode: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("register_leap_activity", {
    p_window_id: windowId,
    p_activity_id: activityCode,
  });
  if (error) throw new Error(error.message);
}

export async function submitLiveLeapApplication(params: {
  windowId: string;
  willing: "YES" | "NO";
  mentorId: string;
  leetcodeUrl: string;
  hackerrankUrl: string;
  declaration: boolean;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("submit_leap_application", {
    p_window_id: params.windowId,
    p_willing: params.willing,
    p_mentor_id: params.mentorId,
    p_leetcode_url: params.leetcodeUrl,
    p_hackerrank_url: params.hackerrankUrl,
    p_declaration: params.declaration,
  });
  if (error) throw new Error(error.message);
}

export async function requestLiveLeapModification(params: {
  applicationId: string;
  reason: string;
  requestedChanges: Record<string, unknown>;
  allowedFields: LeapEditableField[];
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("request_leap_modification", {
    p_application_id: params.applicationId,
    p_reason: params.reason,
    p_requested_changes: params.requestedChanges,
    p_allowed_fields: params.allowedFields,
  });
  if (error) throw new Error(error.message);
}

export async function fetchLiveAnnouncementsForViewer(): Promise<MentorAnnouncementItem[]> {
  const client = requireLiveClient();
  const { data, error } = await client
    .from("announcements")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  return ((data ?? []) as Array<Record<string, any>>).map((row) => {
    const depts = Array.isArray(row.target_departments) ? row.target_departments : ["All"];
    const batches = Array.isArray(row.target_batches) ? row.target_batches : ["All"];
    const years = Array.isArray(row.target_years) ? row.target_years : ["All"];
    const sections = Array.isArray(row.target_sections) ? row.target_sections : ["All"];
    const rolls = Array.isArray(row.recipient_rolls) ? row.recipient_rolls : [];
    const attachments = Array.isArray(row.attachments) ? row.attachments : [];

    return {
      id: String(row.id),
      title: String(row.title ?? ""),
      body: String(row.body_sanitized ?? ""),
      type: String(row.category_type ?? "General Notice"),
      color: String(row.badge_color ?? "#3B82F6"),
      recipientScope:
        row.target_role === "Mentors"
          ? "Mentors Only"
          : row.target_role === "Students"
            ? "Students"
            : "Institutional",
      attachmentsCount: attachments.length,
      createdAtLabel: row.created_at
        ? formatDateTime12h(String(row.created_at))
        : "",
      status: row.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
      priority: row.priority ?? "Normal",
      targetRole: row.target_role ?? "All",
      targetDepartment: String(depts[0] ?? "All"),
      targetBatch: String(batches[0] ?? "All"),
      targetYear: String(years[0] ?? "All"),
      targetSection: String(sections[0] ?? "All"),
      recipientRolls: rolls.map(String),
      publishAt: row.publish_at ? String(row.publish_at) : undefined,
      expiresAt: row.expires_at ? String(row.expires_at) : undefined,
      attachments: attachments.map((att: Record<string, any>, idx: number) => ({
        id: String(att.id ?? idx),
        name: String(att.name ?? "Attachment"),
        type: att.type === "image" ? "image" : "document",
        storagePath: att.storagePath ? String(att.storagePath) : undefined,
        previewUrl: String(att.previewUrl ?? att.storagePath ?? ""),
        sizeBytes: asNumOrNull(att.sizeBytes) ?? undefined,
        mimeType: att.mimeType ? String(att.mimeType) : undefined,
      })),
      authorId: row.author_id ? String(row.author_id) : undefined,
      authorName: row.author_role === "mentor" ? "Faculty Mentor" : "Institutional Admin",
      authorRole: row.author_role === "mentor" ? "mentor" : "admin",
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    };
  });
}

export interface LiveAnnouncementTargetingOptions {
  departments: string[];
  batches: string[];
  cohortStudents: Array<{
    id: string;
    rollNo: string;
    name: string;
    department: string;
    batchNo: string;
  }>;
  mentorDepartment: string;
}

export async function fetchLiveAnnouncementTargetingOptions(
  session: MockUserSession | null
): Promise<LiveAnnouncementTargetingOptions> {
  const client = requireLiveClient();
  const [batchRes, subjRes, stuRes] = await Promise.all([
    client.from("batches").select("batch_no, department").order("batch_no", { ascending: true }),
    client.from("subjects").select("department").limit(500),
    session?.userId && session.role === "mentor"
      ? client
          .from("profiles")
          .select("id, identifier, roll_no, name, department, batch_no")
          .eq("role", "student")
          .eq("assigned_mentor_id", session.userId)
          .eq("account_status", "Active")
          .order("identifier", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ]);

  const deptSet = new Set<string>();
  const batchSet = new Set<string>();
  if (session?.department && session.department !== "Administration") {
    deptSet.add(session.department);
  }
  for (const b of (batchRes.data ?? []) as Array<Record<string, any>>) {
    if (b.batch_no) batchSet.add(String(b.batch_no));
    if (b.department) deptSet.add(String(b.department));
  }
  for (const s of (subjRes.data ?? []) as Array<Record<string, any>>) {
    if (s.department) deptSet.add(String(s.department));
  }

  const cohortStudents = ((stuRes.data ?? []) as Array<Record<string, any>>).map((st) => {
    if (st.batch_no) batchSet.add(String(st.batch_no));
    if (st.department) deptSet.add(String(st.department));
    return {
      id: String(st.id),
      rollNo: String(st.roll_no || st.identifier || ""),
      name: String(st.name ?? ""),
      department: String(st.department ?? ""),
      batchNo: String(st.batch_no ?? ""),
    };
  });

  return {
    departments: Array.from(deptSet).filter(Boolean).sort(),
    batches: Array.from(batchSet).filter(Boolean).sort(),
    cohortStudents,
    mentorDepartment: session?.department || cohortStudents[0]?.department || "All",
  };
}

export async function saveLiveAnnouncementRpc(input: {
  id?: string | null;
  title: string;
  bodySanitized: string;
  categoryType: string;
  badgeColor: string;
  priority: AnnouncementPriority;
  status: AnnouncementStatus;
  targetRole: AnnouncementTargetRole | "Admins";
  targetDepartments: string[];
  targetBatches: string[];
  targetYears: string[];
  targetSections: string[];
  recipientRolls: string[];
  attachments: AnnouncementAttachment[];
  publishAt?: string | null;
  expiresAt?: string | null;
}): Promise<{ id: string; status: AnnouncementStatus; dispatchedCount: number }> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("save_announcement_record", {
    p_id: input.id ?? null,
    p_title: input.title,
    p_body_sanitized: input.bodySanitized,
    p_category_type: input.categoryType,
    p_badge_color: input.badgeColor,
    p_priority: input.priority,
    p_status: input.status,
    p_target_role: input.targetRole,
    p_target_departments:
      input.targetDepartments.length > 0 ? input.targetDepartments : ["All"],
    p_target_batches: input.targetBatches.length > 0 ? input.targetBatches : ["All"],
    p_target_years: input.targetYears.length > 0 ? input.targetYears : ["All"],
    p_target_sections: input.targetSections.length > 0 ? input.targetSections : ["All"],
    p_recipient_rolls: input.recipientRolls,
    p_attachments: input.attachments.map((att) => ({
      id: att.id,
      name: att.name,
      type: att.type,
      ...(att.storagePath
        ? {
            storagePath: att.storagePath,
            previewUrl: "",
            sizeBytes: att.sizeBytes,
            mimeType: att.mimeType,
          }
        : {
            previewUrl: att.previewUrl,
          }),
    })),
    p_publish_at: input.publishAt ? new Date(input.publishAt).toISOString() : null,
    p_expires_at: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as Record<string, any>;
  return {
    id: String(res.id ?? ""),
    status: (res.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT") as AnnouncementStatus,
    dispatchedCount: Number(res.dispatched_count ?? 0),
  };
}

export async function deleteLiveAnnouncementRpc(announcementId: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("delete_announcement_record", {
    p_announcement_id: announcementId,
  });
  if (error) throw new Error(error.message);
}

export type CustomPortalTypeScope = "ANNOUNCEMENT" | "CALENDAR_EVENT";

export interface SavedPortalCategoryType {
  id: string;
  scope: CustomPortalTypeScope;
  type: string;
  color: string;
}

export async function fetchLiveCustomPortalTypes(
  scope: CustomPortalTypeScope
): Promise<{
  types: SavedPortalCategoryType[];
  schemaAvailable: boolean;
}> {
  const client = requireLiveClient();
  const { data, error } = await client
    .from("custom_portal_types")
    .select("*")
    .eq("scope", scope)
    .order("created_at", { ascending: true });

  if (error) {
    if (isMissingLeapSchemaError(error)) {
      return { types: [], schemaAvailable: false };
    }
    throw new Error(error.message);
  }

  return {
    types: ((data ?? []) as Array<Record<string, any>>).map((row) => ({
      id: String(row.id ?? ""),
      scope: row.scope === "ANNOUNCEMENT" ? "ANNOUNCEMENT" : "CALENDAR_EVENT",
      type: String(row.type_name ?? ""),
      color: String(row.badge_color ?? "#2563eb"),
    })),
    schemaAvailable: true,
  };
}

export async function saveLiveCustomPortalTypeRpc(input: {
  scope: CustomPortalTypeScope;
  typeName: string;
  badgeColor: string;
}): Promise<SavedPortalCategoryType> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("save_custom_portal_type", {
    p_scope: input.scope,
    p_type_name: input.typeName,
    p_badge_color: input.badgeColor,
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as Record<string, any>;
  return {
    id: String(res.id ?? ""),
    scope: res.scope === "ANNOUNCEMENT" ? "ANNOUNCEMENT" : "CALENDAR_EVENT",
    type: String(res.type_name ?? input.typeName),
    color: String(res.badge_color ?? input.badgeColor),
  };
}

export async function deleteLiveCustomPortalTypeRpc(input: {
  scope: CustomPortalTypeScope;
  typeName: string;
}): Promise<{ deletedCount: number; typeName: string }> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("delete_custom_portal_type", {
    p_scope: input.scope,
    p_type_name: input.typeName,
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as Record<string, any>;
  return {
    deletedCount: Number(res.deleted_count ?? 0),
    typeName: String(res.type_name ?? input.typeName),
  };
}

export interface LiveMentorCalendarEventItem {
  id: string;
  eventDate: string;
  title: string;
  eventType: string;
  badgeColor: string;
  description: string;
  authorId: string;
  authorRole: "mentor" | "admin";
  createdAt: string;
}

function mapLiveMentorCalendarRow(row: Record<string, any>): LiveMentorCalendarEventItem {
  return {
    id: String(row.id ?? ""),
    eventDate: String(row.event_date ?? "").slice(0, 10),
    title: String(row.title ?? ""),
    eventType: String(row.event_type ?? "Academic Event"),
    badgeColor: String(row.badge_color ?? "#2563eb"),
    description: String(row.description ?? ""),
    authorId: String(row.author_id ?? ""),
    authorRole: row.author_role === "admin" ? "admin" : "mentor",
    createdAt: String(row.created_at ?? ""),
  };
}

export async function fetchLiveCalendarEventsForViewer(): Promise<{
  events: LiveMentorCalendarEventItem[];
  schemaAvailable: boolean;
}> {
  const client = requireLiveClient();
  const { data, error } = await client
    .from("mentor_calendar_events")
    .select("*")
    .order("event_date", { ascending: true })
    .order("created_at", { ascending: false });

  if (error) {
    if (isMissingLeapSchemaError(error)) {
      return { events: [], schemaAvailable: false };
    }
    throw new Error(error.message);
  }

  return {
    events: ((data ?? []) as Array<Record<string, any>>).map(mapLiveMentorCalendarRow),
    schemaAvailable: true,
  };
}

export async function createLiveMentorCalendarEventsRpc(input: {
  dates: string[];
  title: string;
  eventType: string;
  badgeColor: string;
  description?: string;
}): Promise<{
  events: LiveMentorCalendarEventItem[];
  createdCount: number;
  notifiedCount: number;
}> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("create_mentor_calendar_events", {
    p_dates: input.dates,
    p_title: input.title,
    p_event_type: input.eventType,
    p_badge_color: input.badgeColor,
    p_description: input.description ?? "",
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as Record<string, any>;
  const rawEvents = Array.isArray(res.events) ? (res.events as Array<Record<string, any>>) : [];
  return {
    events: rawEvents.map(mapLiveMentorCalendarRow),
    createdCount: Number(res.created_count ?? rawEvents.length),
    notifiedCount: Number(res.notified_count ?? 0),
  };
}

export async function deleteLiveMentorCalendarEventRpc(
  eventId: string
): Promise<{ deletedId: string }> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("delete_mentor_calendar_event", {
    p_event_id: eventId,
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as Record<string, any>;
  return {
    deletedId: String(res.deleted_id ?? eventId),
  };
}
