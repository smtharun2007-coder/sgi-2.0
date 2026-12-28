import { getSupabaseClient } from "@/lib/supabase";
import { formatDatesInTextDDMMYYYY } from "@/lib/dateTimeFormat";
import { extractEdgeInvokeErrorMessage } from "@/lib/edgeError";
import {
  buildLiveWorkingCalendarConfig,
  getBoundedDateQueryPlan,
  mapLiveAlterationRow,
  mapLiveWeeklyTimetableRow,
  type AttendanceDateFilterConfig,
} from "@/domain/attendanceRules";
import {
  doesLeapSessionMatchProgramme,
  extractActivityDateBounds,
} from "@/domain/leapRules";
import type {
  DailyTimetableAlteration,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";
import {
  SAP_CATEGORIES,
  computeStudentSapSemesterSummary,
} from "@/domain/sapRules";
import { getSgiGradeLabel, sortSubjectsDefaultOrder } from "@/domain/sgiRules";
import type { LiveMonthlyAttendanceReport } from "@/services/liveStudentPortalService";
import { pickActiveBatchSemesterRow, type BatchSemesterRow } from "@/services/profileMediaService";
import {
  resolveAcademicResultState,
  supabaseSemesterWorkflowApi,
  type LiveApprovalQueueItem,
} from "@/services/semesterWorkflowService";
import {
  resolvePrivateStorageImageUrl,
  uploadPrivateStorageFile,
} from "@/services/supabaseStorage";
import type { InstitutionalSemesterConfig } from "@/types/admin";
import type { CodingManualClaim, CodingPlatform, ConnectedCodingPlatformRecord } from "@/types/coding";
import type { SapSemesterConfig, SapSubmission } from "@/types/sap";
import type {
  LeapApplicationHistoryEntry,
  LeapEditableField,
  LeapRegistrationAuditEntry,
  LeapRegistrationWindow,
  LeapStudentApplicationRecord,
  MentorAssignedStudent,
  MentorProfileSummary,
  MockUserSession,
} from "@/types/sgi";

function requireLiveClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase backend is not configured for live portal operations.");
  }
  return client;
}

function asNumOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

async function extractEdgeInvokeError(err: unknown, fallback: string): Promise<string> {
  if (err && typeof err === "object" && "context" in err) {
    const ctx = (err as { context?: unknown }).context;
    if (ctx && typeof (ctx as Response).json === "function") {
      try {
        const cloned =
          typeof (ctx as Response).clone === "function"
            ? (ctx as Response).clone()
            : (ctx as Response);
        const body = (await cloned.json()) as { error?: unknown; message?: unknown };
        if (typeof body?.error === "string" && body.error.trim()) return body.error;
        if (typeof body?.message === "string" && body.message.trim()) return body.message;
      } catch {
        // ignore JSON parse errors
      }
    }
  }
  return err instanceof Error ? err.message : fallback;
}

export interface LiveOwnProfileDetails {
  id: string;
  role: "student" | "mentor" | "admin";
  identifier: string;
  name: string;
  email: string;
  phone: string;
  department: string;
  batchNo: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

export async function fetchLiveOwnProfileDetails(
  session: MockUserSession | null | undefined
): Promise<LiveOwnProfileDetails> {
  const client = requireLiveClient();
  const uid = session?.userId;
  if (!uid) throw new Error("Authenticated session required.");

  const { data, error } = await client
    .from("profiles")
    .select("id, role, identifier, mentor_code, name, email, phone, department, batch_no, avatar_url")
    .eq("id", uid)
    .single();
  if (error || !data) throw new Error(error?.message ?? "Unable to load profile.");

  const signedAvatar = await resolvePrivateStorageImageUrl(
    "sgi-avatars",
    data.avatar_url ? String(data.avatar_url) : null
  );

  return {
    id: String(data.id),
    role: data.role as "student" | "mentor" | "admin",
    identifier: String(data.mentor_code || data.identifier || session?.identifier || ""),
    name: String(data.name ?? session?.name ?? ""),
    email: String(data.email ?? session?.email ?? ""),
    phone: String(data.phone ?? ""),
    department: String(data.department ?? session?.department ?? ""),
    batchNo: String(data.batch_no ?? session?.batch ?? ""),
    avatarPath: data.avatar_url ? String(data.avatar_url) : null,
    avatarUrl: signedAvatar.url,
  };
}

export async function updateLiveOwnProfileFields(params: {
  userId: string;
  name: string;
  phone?: string;
  avatarFile?: File | null;
  ownerIdentifier?: string | null;
}): Promise<{ name: string; phone: string; avatarUrl: string | null; avatarPath: string | null }> {
  const client = requireLiveClient();
  let nextAvatarPath: string | undefined;
  let nextAvatarUrl: string | null = null;

  if (params.avatarFile) {
    let ownerId = params.ownerIdentifier?.trim() || "";
    if (!ownerId) {
      const { data: profRow } = await client
        .from("profiles")
        .select("identifier")
        .eq("id", params.userId)
        .maybeSingle();
      ownerId = String((profRow as { identifier?: string } | null)?.identifier ?? "").trim();
    }
    const uploaded = await uploadPrivateStorageFile({
      file: params.avatarFile,
      bucket: "sgi-avatars",
      folderPrefix: params.userId,
      ownerIdentifier: ownerId || null,
      fileCategory: "profile-photo",
      maxBytes: 2 * 1024 * 1024,
      previewEnabled: false,
    });
    if (!uploaded.storedInSupabase) {
      throw new Error("Unable to upload profile photo to private Supabase Storage.");
    }
    nextAvatarPath = uploaded.storagePath;
    nextAvatarUrl = uploaded.previewUrl;
  }

  const patch: Record<string, unknown> = {
    name: params.name.trim(),
    updated_at: new Date().toISOString(),
  };
  if (params.phone !== undefined) {
    patch.phone = params.phone.trim();
  }
  if (nextAvatarPath !== undefined) {
    patch.avatar_url = nextAvatarPath;
  }

  const { error } = await client.from("profiles").update(patch).eq("id", params.userId);
  if (error) throw new Error(error.message);

  return {
    name: params.name.trim(),
    phone: (params.phone ?? "").trim(),
    avatarUrl: nextAvatarUrl,
    avatarPath: nextAvatarPath ?? null,
  };
}

export interface LiveMentorDashboardBundle {
  profile: MentorProfileSummary;
  students: MentorAssignedStudent[];
  approvals: LiveApprovalQueueItem[];
  pendingLeapCount: number;
  pendingOdCount: number;
  pendingRegistrationsCount: number;
}

export async function fetchLiveMentorDashboardBundle(
  session: MockUserSession
): Promise<LiveMentorDashboardBundle> {
  const client = requireLiveClient();
  const mentorId = session.userId;
  if (!mentorId) throw new Error("Authenticated mentor session required.");

  const [ownProf, cohortRes, openSemRes, approvals, leapRes, odRes, regRes] = await Promise.all([
    fetchLiveOwnProfileDetails(session),
    client
      .from("profiles")
      .select(
        "id, identifier, roll_no, reg_no, name, department, year_label, section, class_section, batch_no, academic_years, current_semester, email, phone"
      )
      .eq("role", "student")
      .eq("assigned_mentor_id", mentorId)
      .order("identifier", { ascending: true }),
    client
      .from("semesters")
      .select("semester_no, academic_year_label, batch_no, department, status")
      .eq("status", "OPEN"),
    supabaseSemesterWorkflowApi.fetchMentorApprovalQueue(),
    client
      .from("leap_applications")
      .select("id, enrollment_decision, lifecycle_state")
      .eq("mentor_id", mentorId),
    client
      .from("od_requests")
      .select("id, status")
      .eq("status", "PENDING"),
    client
      .from("student_registration_applications")
      .select("id, status")
      .eq("assigned_mentor_id", mentorId)
      .eq("status", "PENDING"),
  ]);

  if (cohortRes.error) throw new Error(cohortRes.error.message);

  const openSemRows = (openSemRes.error ? [] : (openSemRes.data ?? [])) as BatchSemesterRow[];
  const studentRows = (cohortRes.data ?? []) as Array<Record<string, any>>;
  const studentIds = studentRows.map((s) => String(s.id));

  let acadByStudent = new Map<string, { gpa: number; cgpa: number; sgi: number; att: number }>();
  if (studentIds.length > 0) {
    const acadRes = await client
      .from("student_academics")
      .select(
        "student_id, semester_no, gpa, cgpa, final_sgi, sgi_grade, attendance_pct, approval_status, projects_approval_status, is_current, invalidated_at"
      )
      .in("student_id", studentIds)
      .order("semester_no", { ascending: false });

    if (!acadRes.error) {
      for (const a of (acadRes.data ?? []) as Array<Record<string, any>>) {
        const sid = String(a.student_id);
        if (acadByStudent.has(sid)) continue;
        const resolved = resolveAcademicResultState({
          finalSgi: asNumOrNull(a.final_sgi),
          sgiGrade: a.sgi_grade ? String(a.sgi_grade) : null,
          approvalStatus: a.approval_status ? String(a.approval_status) : null,
          projectsApprovalStatus: a.projects_approval_status
            ? String(a.projects_approval_status)
            : null,
          isCurrent: a.is_current !== false,
          invalidatedAt: a.invalidated_at ? String(a.invalidated_at) : null,
        });
        acadByStudent.set(sid, {
          gpa: asNumOrNull(a.gpa) ?? 0,
          cgpa: asNumOrNull(a.cgpa) ?? 0,
          sgi: resolved.isCurrentVerified && resolved.verifiedSgi !== null ? resolved.verifiedSgi : 0,
          att: asNumOrNull(a.attendance_pct) ?? 0,
        });
      }
    }
  }

  const students: MentorAssignedStudent[] = studentRows.map((s) => {
    const metrics = acadByStudent.get(String(s.id));
    const dept = String(s.department ?? ownProf.department);
    const batch = String(s.batch_no ?? "");
    const activeBatchSem = pickActiveBatchSemesterRow(openSemRows, batch, dept);
    return {
      id: String(s.id),
      rollNo: String(s.roll_no || s.identifier || ""),
      regNo: String(s.reg_no ?? "—"),
      name: String(s.name ?? ""),
      department: dept,
      classSection: String(s.class_section || `${s.year_label ?? ""} ${s.section ?? ""}`.trim() || "—"),
      batchNo: batch || "—",
      academicYears: String(s.academic_years ?? "—"),
      currentSemester: activeBatchSem?.semesterNo ?? Number(s.current_semester ?? 1),
      email: String(s.email ?? ""),
      phone: String(s.phone ?? ""),
      latestGpa: metrics?.gpa ?? 0,
      latestCgpa: metrics?.cgpa ?? 0,
      latestSgi: metrics?.sgi ?? 0,
      attendancePct: metrics?.att ?? 0,
      leapTier: null,
    };
  });

  const leapRows = leapRes.error ? [] : ((leapRes.data ?? []) as Array<Record<string, any>>);
  const pendingLeapCount = leapRows.filter(
    (l) => l.enrollment_decision === "PENDING" || l.lifecycle_state === "MODIFICATION_REQUESTED"
  ).length;

  return {
    profile: {
      id: ownProf.id,
      mentorId: ownProf.identifier,
      name: ownProf.name,
      email: ownProf.email,
      department: ownProf.department,
      batchNo: ownProf.batchNo,
      phone: ownProf.phone,
      photoUrl: ownProf.avatarUrl,
    },
    students,
    approvals,
    pendingLeapCount,
    pendingOdCount: odRes.error ? 0 : (odRes.data ?? []).length,
    pendingRegistrationsCount: regRes.error ? 0 : (regRes.data ?? []).length,
  };
}

export interface WeeklyTimetableLockRecord {
  id: string;
  batchNo: string;
  department: string;
  academicYear: string;
  semesterNo: number;
  isLocked: boolean;
  slotCount: number;
  holidaysConfigured: boolean;
  holidayCount: number;
  lockedByIdentifier: string;
  lockedAt: string;
}

export interface WeeklyTimetableChangeRequestRecord {
  id: string;
  batchNo: string;
  department: string;
  academicYear: string;
  semesterNo: number;
  actionType: "UPSERT" | "DELETE";
  targetSlotId: string | null;
  dayOfWeek: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  room: string;
  reason: string;
  requestedByIdentifier: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  adminRemarks: string | null;
  reviewedByIdentifier: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface LiveRoleAttendanceBundle {
  batches: Array<{
    batchNo: string;
    department: string;
    academicYear: string;
    semesterNo: number;
    assignedMentorCode: string;
    status: string;
  }>;
  semesters: InstitutionalSemesterConfig[];
  students: Array<{
    id: string;
    rollNo: string;
    name: string;
    batchNo: string;
    department: string;
    currentSemester: number;
  }>;
  subjects: Array<{
    code: string;
    fullName: string;
    shortName: string;
    subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
    credits: number;
    department: string;
    facultyName: string;
    batchNo: string;
    semesterNo: number;
    attendanceOnly: boolean;
  }>;
  sessions: Array<{
    id: string;
    batchNo: string;
    department: string;
    academicYear: string;
    semesterNo: number;
    sessionDate: string;
    periodNo: number;
    halfDaySlot: string;
    subjectCode: string;
    status: string;
    locked: boolean;
    autoLockAt: string | null;
    unlockedBy: string | null;
    unlockedAt: string | null;
    unlockReason: string | null;
    markedByMentor: string | null;
  }>;
  records: Array<{
    id: string;
    sessionId: string;
    studentId: string;
    rollNo: string;
    markStatus: "PRESENT" | "ABSENT" | "OD";
  }>;
  odRequests: Array<{
    id: string;
    studentId: string;
    rollNo: string;
    studentName: string;
    assignedMentor: string;
    fromDate: string;
    toDate: string;
    sessionScope: "MORNING" | "AFTERNOON" | "FULL_DAY";
    category: string;
    reason: string;
    proofUrl: string | null;
    status: "PENDING" | "APPROVED" | "REJECTED";
    mentorRemarks: string | null;
    reviewedBy: string | null;
    reviewedAt: string | null;
    createdAt: string;
  }>;
  weeklyTimetable: WeeklyTimetableEntry[];
  timetableLocks: WeeklyTimetableLockRecord[];
  timetableChangeRequests: WeeklyTimetableChangeRequestRecord[];
  alterations: DailyTimetableAlteration[];
  calendar: WorkingCalendarConfig;
  corrections: Array<{
    id: string;
    sessionId: string;
    studentId: string;
    studentRoll: string;
    studentName: string;
    batchNo: string;
    semesterNo: number;
    sessionDate: string;
    periodNo: number;
    subjectCode: string;
    previousStatus: "PRESENT" | "ABSENT" | "OD";
    requestedStatus: "PRESENT" | "ABSENT" | "OD";
    reason: string;
    requestedByIdentifier: string;
    status: "PENDING" | "APPROVED" | "REJECTED";
    adminRemarks: string | null;
    reviewedByIdentifier: string | null;
    reviewedAt: string | null;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    actorIdentifier: string;
    actorRole: string;
    entityType: string;
    entityId: string;
    reason: string;
    createdAt: string;
  }>;
}

export async function fetchLiveRoleAttendanceBundle(
  session: MockUserSession
): Promise<LiveRoleAttendanceBundle> {
  const client = requireLiveClient();
  const isAdmin = session.role === "admin";
  const uid = session.userId;
  if (!uid) throw new Error("Authenticated session required.");

  let studentsQuery = client
    .from("profiles")
    .select("id, roll_no, identifier, name, batch_no, department, current_semester")
    .eq("role", "student")
    .order("identifier", { ascending: true });
  if (!isAdmin) {
    studentsQuery = studentsQuery.eq("assigned_mentor_id", uid);
  }

  const [batchRes, semRes, stuRes, subjRes, sessRes, recRes, odRes, ttRes, lockRes, ttReqRes, altRes, calRulesRes, calCfgRes, corrRes, auditRes] =
    await Promise.all([
    client.from("batches").select("batch_no, department, academic_year_label, semester_no, assigned_mentor_code, status").eq("status", "ACTIVE"),
    client
      .from("semesters")
      .select("id, academic_year_id, academic_year_label, semester_no, department, batch_no, start_date, end_date, status, reopen_count, updated_by, updated_at")
      .order("academic_year_label", { ascending: false })
      .order("semester_no", { ascending: false }),
    studentsQuery,
    client
      .from("subjects")
      .select("code, full_name, short_name, subject_type, credits, is_internal, department, faculty_name, batch_no, semester_no, attendance_only")
      .eq("is_active", true),
    client.from("attendance_sessions").select("*").order("session_date", { ascending: false }).limit(250),
    client.from("attendance_records").select("id, session_id, student_id, roll_no, mark_status").limit(2000),
    client.from("od_requests").select("*").order("created_at", { ascending: false }).limit(200),
    client.from("attendance_weekly_timetable").select("*").order("period_no", { ascending: true }).limit(500),
    client.from("attendance_weekly_timetable_locks").select("*").order("locked_at", { ascending: false }).limit(100),
    client.from("attendance_weekly_timetable_change_requests").select("*").order("created_at", { ascending: false }).limit(200),
    client.from("attendance_daily_alterations").select("*").order("effective_date", { ascending: false }).limit(200),
    client.from("attendance_calendar_rules").select("*").order("rule_date", { ascending: false }).limit(200),
    client.from("system_settings").select("setting_value").eq("setting_key", "attendance_calendar_config").maybeSingle(),
    client.from("attendance_correction_requests").select("*").order("created_at", { ascending: false }).limit(200),
    isAdmin
      ? client
          .from("audit_logs")
          .select("id, action, actor_identifier, actor_role, entity_type, entity_id, reason, created_at")
          .in("entity_type", [
            "ATTENDANCE_SESSION",
            "ATTENDANCE_CORRECTION",
            "ATTENDANCE_ALTERATION",
            "ATTENDANCE_TIMETABLE",
            "ATTENDANCE_TIMETABLE_LOCK",
            "ATTENDANCE_TIMETABLE_CHANGE_REQUEST",
            "ATTENDANCE_CALENDAR",
          ])
          .order("created_at", { ascending: false })
          .limit(150)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (batchRes.error) throw new Error(batchRes.error.message);
  if (stuRes.error) throw new Error(stuRes.error.message);
  if (subjRes.error) throw new Error(subjRes.error.message);
  if (sessRes.error) throw new Error(sessRes.error.message);
  if (recRes.error) throw new Error(recRes.error.message);
  if (odRes.error) throw new Error(odRes.error.message);

  const semRowsRaw = (semRes.error ? [] : (semRes.data ?? [])) as Array<Record<string, any>>;
  const openSemRowsForAtt = semRowsRaw as BatchSemesterRow[];
  const students = ((stuRes.data ?? []) as Array<Record<string, any>>).map((s) => {
    const batch = String(s.batch_no ?? "");
    const dept = String(s.department ?? "");
    const activeBatchSem = pickActiveBatchSemesterRow(openSemRowsForAtt, batch, dept);
    return {
      id: String(s.id),
      rollNo: String(s.roll_no || s.identifier || ""),
      name: String(s.name ?? ""),
      batchNo: batch,
      department: dept,
      currentSemester: activeBatchSem?.semesterNo ?? Number(s.current_semester ?? 1),
    };
  });
  const studentNameMap = new Map(students.map((s) => [s.id, s.name]));

  return {
    batches: ((batchRes.data ?? []) as Array<Record<string, any>>).map((b) => ({
      batchNo: String(b.batch_no),
      department: String(b.department),
      academicYear: String(b.academic_year_label),
      semesterNo: Number(b.semester_no),
      assignedMentorCode: String(b.assigned_mentor_code),
      status: String(b.status),
    })),
    semesters: ((semRes.error ? [] : (semRes.data ?? [])) as Array<Record<string, any>>).map((s) => ({
      id: String(s.id),
      academicYearId: s.academic_year_id ? String(s.academic_year_id) : null,
      academicYearLabel: String(s.academic_year_label ?? ""),
      semesterNo: Number(s.semester_no ?? 1),
      department: String(s.department ?? ""),
      batchNo: String(s.batch_no ?? ""),
      startDate: String(s.start_date ?? ""),
      endDate: String(s.end_date ?? ""),
      status: (s.status as InstitutionalSemesterConfig["status"]) ?? "OPEN",
      linkAttendanceWithSgi: Boolean(s.link_attendance_with_sgi),
      reopenCount: Number(s.reopen_count ?? 0),
      updatedBy: s.updated_by ? String(s.updated_by) : "admin",
      updatedAt: s.updated_at ? String(s.updated_at) : "",
    })),
    students,
    subjects: sortSubjectsDefaultOrder(
      ((subjRes.data ?? []) as Array<Record<string, any>>).map((s) => ({
        code: String(s.code),
        fullName: String(s.full_name),
        shortName: String(s.short_name ?? s.full_name ?? s.code),
        subjectType: (String(s.subject_type ?? "Theory") as "Theory" | "Lab" | "Integrated" | "Elective"),
        credits: Number(s.credits ?? 0),
        isInternal:
          typeof s.is_internal === "boolean"
            ? s.is_internal
            : String(s.subject_type ?? "") !== "Lab",
        department: String(s.department ?? ""),
        facultyName: String(s.faculty_name ?? ""),
        batchNo: String(s.batch_no),
        semesterNo: Number(s.semester_no),
        attendanceOnly: Boolean(s.attendance_only),
      }))
    ),
    sessions: ((sessRes.data ?? []) as Array<Record<string, any>>).map((s) => ({
      id: String(s.id),
      batchNo: String(s.batch_no),
      department: String(s.department),
      academicYear: String(s.academic_year),
      semesterNo: Number(s.semester_no),
      sessionDate: String(s.session_date),
      periodNo: Number(s.period_no),
      halfDaySlot: String(s.half_day_slot),
      subjectCode: String(s.subject_code),
      status: String(s.status),
      locked: Boolean(s.locked),
      autoLockAt: s.auto_lock_at ? String(s.auto_lock_at) : null,
      unlockedBy: s.unlocked_by ? String(s.unlocked_by) : null,
      unlockedAt: s.unlocked_at ? String(s.unlocked_at) : null,
      unlockReason: s.unlock_reason ? String(s.unlock_reason) : null,
      markedByMentor: s.marked_by_mentor ? String(s.marked_by_mentor) : null,
    })),
    records: ((recRes.data ?? []) as Array<Record<string, any>>).map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      studentId: String(r.student_id),
      rollNo: String(r.roll_no),
      markStatus: r.mark_status as "PRESENT" | "ABSENT" | "OD",
    })),
    odRequests: ((odRes.data ?? []) as Array<Record<string, any>>).map((o) => ({
      id: String(o.id),
      studentId: String(o.student_id),
      rollNo: String(o.roll_no),
      studentName: studentNameMap.get(String(o.student_id)) ?? String(o.roll_no),
      assignedMentor: String(o.assigned_mentor ?? ""),
      fromDate: String(o.from_date),
      toDate: String(o.to_date),
      sessionScope: o.session_scope as "MORNING" | "AFTERNOON" | "FULL_DAY",
      category: String(o.category),
      reason: String(o.reason),
      proofUrl: o.proof_url ? String(o.proof_url) : null,
      status: o.status as "PENDING" | "APPROVED" | "REJECTED",
      mentorRemarks: o.mentor_remarks ? String(o.mentor_remarks) : null,
      reviewedBy: o.reviewed_by ? String(o.reviewed_by) : null,
      reviewedAt: o.reviewed_at ? String(o.reviewed_at) : null,
      createdAt: String(o.created_at),
    })),
    weeklyTimetable: (
      ttRes.error ? [] : ((ttRes.data ?? []) as Array<Record<string, any>>)
    ).map(mapLiveWeeklyTimetableRow),
    timetableLocks: (
      lockRes.error ? [] : ((lockRes.data ?? []) as Array<Record<string, any>>)
    ).map((l) => ({
      id: String(l.id),
      batchNo: String(l.batch_no ?? ""),
      department: String(l.department ?? ""),
      academicYear: String(l.academic_year ?? ""),
      semesterNo: Number(l.semester_no ?? 1),
      isLocked: Boolean(l.is_locked),
      slotCount: Number(l.slot_count ?? 0),
      holidaysConfigured: l.holidays_configured !== false,
      holidayCount: Number(l.holiday_count ?? 0),
      lockedByIdentifier: String(l.locked_by_identifier ?? ""),
      lockedAt: String(l.locked_at ?? ""),
    })),
    timetableChangeRequests: (
      ttReqRes.error ? [] : ((ttReqRes.data ?? []) as Array<Record<string, any>>)
    ).map((r) => ({
      id: String(r.id),
      batchNo: String(r.batch_no ?? ""),
      department: String(r.department ?? ""),
      academicYear: String(r.academic_year ?? ""),
      semesterNo: Number(r.semester_no ?? 1),
      actionType: (r.action_type === "DELETE" ? "DELETE" : "UPSERT") as "UPSERT" | "DELETE",
      targetSlotId: r.target_slot_id ? String(r.target_slot_id) : null,
      dayOfWeek: (String(r.day_of_week ?? "Mon") as WeeklyTimetableChangeRequestRecord["dayOfWeek"]),
      periodNo: Number(r.period_no ?? 1),
      startTime: String(r.start_time ?? ""),
      endTime: String(r.end_time ?? ""),
      subjectCode: String(r.subject_code ?? ""),
      subjectName: String(r.subject_name ?? ""),
      facultyName: String(r.faculty_name ?? ""),
      room: String(r.room ?? ""),
      reason: String(r.reason ?? ""),
      requestedByIdentifier: String(r.requested_by_identifier ?? ""),
      status: (r.status ?? "PENDING") as "PENDING" | "APPROVED" | "REJECTED",
      adminRemarks: r.admin_remarks ? String(r.admin_remarks) : null,
      reviewedByIdentifier: r.reviewed_by_identifier ? String(r.reviewed_by_identifier) : null,
      reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      createdAt: String(r.created_at ?? ""),
    })),
    alterations: (
      altRes.error ? [] : ((altRes.data ?? []) as Array<Record<string, any>>)
    ).map(mapLiveAlterationRow),
    calendar: buildLiveWorkingCalendarConfig(
      calRulesRes.error ? [] : ((calRulesRes.data ?? []) as Array<Record<string, any>>),
      calCfgRes.error ? null : ((calCfgRes.data?.setting_value as Record<string, any> | null) ?? null)
    ),
    corrections: (
      corrRes.error ? [] : ((corrRes.data ?? []) as Array<Record<string, any>>)
    ).map((c) => ({
      id: String(c.id),
      sessionId: String(c.session_id),
      studentId: String(c.student_id),
      studentRoll: String(c.student_roll),
      studentName: String(c.student_name),
      batchNo: String(c.batch_no),
      semesterNo: Number(c.semester_no ?? 1),
      sessionDate: String(c.session_date),
      periodNo: Number(c.period_no ?? 1),
      subjectCode: String(c.subject_code),
      previousStatus: c.previous_status as "PRESENT" | "ABSENT" | "OD",
      requestedStatus: c.requested_status as "PRESENT" | "ABSENT" | "OD",
      reason: String(c.reason ?? ""),
      requestedByIdentifier: String(c.requested_by_identifier ?? ""),
      status: (c.status ?? "PENDING") as "PENDING" | "APPROVED" | "REJECTED",
      adminRemarks: c.admin_remarks ? String(c.admin_remarks) : null,
      reviewedByIdentifier: c.reviewed_by_identifier ? String(c.reviewed_by_identifier) : null,
      reviewedAt: c.reviewed_at ? String(c.reviewed_at) : null,
      createdAt: String(c.created_at ?? ""),
    })),
    auditLogs: (
      auditRes.error ? [] : ((auditRes.data ?? []) as Array<Record<string, any>>)
    ).map((a) => ({
      id: String(a.id),
      action: String(a.action ?? ""),
      actorIdentifier: String(a.actor_identifier ?? ""),
      actorRole: String(a.actor_role ?? ""),
      entityType: String(a.entity_type ?? ""),
      entityId: String(a.entity_id ?? ""),
      reason: String(a.reason ?? ""),
      createdAt: String(a.created_at ?? ""),
    })),
  };
}

export async function markLiveAttendanceSessionRpc(params: {
  batchNo: string;
  department: string;
  academicYear: string;
  semesterNo: number;
  sessionDate: string;
  periodNo: number;
  halfDaySlot: "AM_H1" | "AM_OTHER" | "PM_H5" | "PM_OTHER";
  subjectCode: string;
  entries: Array<{ student_id: string; mark_status: "PRESENT" | "ABSENT" | "OD" }>;
  lockSession?: boolean;
}): Promise<{
  sessionId: string;
  markedCount: number;
  locked: boolean;
  autoLockAt: string | null;
}> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("mentor_mark_attendance_session", {
    p_batch_no: params.batchNo,
    p_department: params.department,
    p_academic_year: params.academicYear,
    p_semester_no: params.semesterNo,
    p_session_date: params.sessionDate,
    p_period_no: params.periodNo,
    p_half_day_slot: params.halfDaySlot,
    p_subject_code: params.subjectCode,
    p_entries: params.entries,
    p_lock_session: Boolean(params.lockSession),
  });
  if (error) throw new Error(error.message);
  const raw = (data ?? {}) as Record<string, any>;
  return {
    sessionId: String(raw.session_id ?? ""),
    markedCount: Number(raw.marked_count ?? params.entries.length),
    locked: Boolean(raw.locked ?? params.lockSession),
    autoLockAt: raw.auto_lock_at ? String(raw.auto_lock_at) : null,
  };
}

export async function adminSetLiveAttendanceSessionLockRpc(params: {
  sessionId: string;
  locked: boolean;
  reason: string;
}): Promise<{
  id: string;
  locked: boolean;
  autoLockAt: string | null;
  unlockedBy: string | null;
  unlockedAt: string | null;
}> {
  const client = requireLiveClient();
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    throw new Error("Provide a mandatory governance reason (at least 5 characters).");
  }
  const { data, error } = await client.rpc("admin_set_attendance_session_lock", {
    p_session_id: params.sessionId,
    p_locked: params.locked,
    p_reason: cleanReason,
  });
  if (error) throw new Error(error.message);
  const raw = (data ?? {}) as Record<string, any>;
  return {
    id: String(raw.id ?? params.sessionId),
    locked: Boolean(raw.locked),
    autoLockAt: raw.auto_lock_at ? String(raw.auto_lock_at) : null,
    unlockedBy: raw.unlocked_by ? String(raw.unlocked_by) : null,
    unlockedAt: raw.unlocked_at ? String(raw.unlocked_at) : null,
  };
}

export async function decideLiveOdRequest(params: {
  odId: string;
  decision: "APPROVED" | "REJECTED";
  remarks: string;
  reviewerIdentifier: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client
    .from("od_requests")
    .update({
      status: params.decision,
      mentor_remarks: params.remarks.trim(),
      reviewed_by: params.reviewerIdentifier,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", params.odId);
  if (error) throw new Error(error.message);
}

export async function upsertLiveWeeklyTimetableSlotRpc(params: {
  batchNo: string;
  department: string;
  academicYear: string;
  semesterNo: number;
  dayOfWeek: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  facultyName?: string;
  room?: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("upsert_live_weekly_timetable_slot", {
    p_batch_no: params.batchNo,
    p_department: params.department,
    p_academic_year: params.academicYear,
    p_semester_no: params.semesterNo,
    p_day_of_week: params.dayOfWeek,
    p_period_no: params.periodNo,
    p_start_time: params.startTime,
    p_end_time: params.endTime,
    p_subject_code: params.subjectCode,
    p_subject_name: params.subjectName,
    p_faculty_name: params.facultyName ?? "",
    p_room: params.room ?? "",
  });
  if (error) throw new Error(error.message);
}

export async function deleteLiveWeeklyTimetableSlotRpc(slotId: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("delete_live_weekly_timetable_slot", {
    p_slot_id: slotId,
  });
  if (error) throw new Error(error.message);
}

export async function finalizeLiveWeeklyTimetableRpc(params: {
  batchNo: string;
  semesterNo: number;
  confirmNoHolidays?: boolean;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("finalize_live_weekly_timetable", {
    p_batch_no: params.batchNo,
    p_semester_no: params.semesterNo,
    p_confirm_no_holidays: Boolean(params.confirmNoHolidays),
  });
  if (error) throw new Error(error.message);
}

export async function mentorRequestWeeklyTimetableChangeRpc(params: {
  batchNo: string;
  department: string;
  academicYear: string;
  semesterNo: number;
  actionType: "UPSERT" | "DELETE";
  targetSlotId?: string | null;
  dayOfWeek: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  facultyName?: string;
  room?: string;
  reason: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("mentor_request_weekly_timetable_change", {
    p_batch_no: params.batchNo,
    p_department: params.department,
    p_academic_year: params.academicYear,
    p_semester_no: params.semesterNo,
    p_action_type: params.actionType,
    p_target_slot_id: params.targetSlotId ?? null,
    p_day_of_week: params.dayOfWeek,
    p_period_no: params.periodNo,
    p_start_time: params.startTime,
    p_end_time: params.endTime,
    p_subject_code: params.subjectCode,
    p_subject_name: params.subjectName,
    p_faculty_name: params.facultyName ?? "",
    p_room: params.room ?? "",
    p_reason: params.reason.trim(),
  });
  if (error) throw new Error(error.message);
}

export async function adminDecideWeeklyTimetableChangeRpc(params: {
  requestId: string;
  decision: "APPROVED" | "REJECTED";
  remarks?: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("admin_decide_weekly_timetable_change_request", {
    p_request_id: params.requestId,
    p_decision: params.decision,
    p_remarks: params.remarks?.trim() ?? "",
  });
  if (error) throw new Error(error.message);
}

export async function mentorOrAdminSaveCalendarRuleRpc(params: {
  ruleKind: "HOLIDAY" | "SPECIAL_WORKING";
  ruleDate: string;
  nameReason: string;
  holidayType?: "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY";
  templateDay?: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  batchNo?: string | null;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("mentor_or_admin_save_calendar_day_rule", {
    p_rule_kind: params.ruleKind,
    p_rule_date: params.ruleDate,
    p_name_reason: params.nameReason.trim(),
    p_holiday_type: params.holidayType ?? "PLANNED_HOLIDAY",
    p_template_day: params.templateDay ?? null,
    p_batch_no: params.batchNo ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function mentorOrAdminDeleteCalendarRuleRpc(ruleId: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("mentor_or_admin_delete_calendar_day_rule", {
    p_rule_id: ruleId,
  });
  if (error) throw new Error(error.message);
}

export async function saveHolidayDatesBatchRpc(params: {
  dates: string[];
  nameReason: string;
  holidayType?: "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY";
  batchNo?: string | null;
  asAdmin?: boolean;
}): Promise<number> {
  const uniqueDates = Array.from(
    new Set(params.dates.map((d) => d.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));
  if (uniqueDates.length === 0) {
    throw new Error("Select at least one holiday date from the calendar.");
  }
  for (const ruleDate of uniqueDates) {
    if (params.asAdmin) {
      await adminUpsertLiveCalendarRuleRpc({
        ruleKind: "HOLIDAY",
        ruleDate,
        nameReason: params.nameReason.trim(),
        holidayType: params.holidayType ?? "PLANNED_HOLIDAY",
        batchNo: params.batchNo ?? null,
      });
    } else {
      await mentorOrAdminSaveCalendarRuleRpc({
        ruleKind: "HOLIDAY",
        ruleDate,
        nameReason: params.nameReason.trim(),
        holidayType: params.holidayType ?? "PLANNED_HOLIDAY",
        batchNo: params.batchNo ?? null,
      });
    }
  }
  return uniqueDates.length;
}

export async function fetchLiveRoleDateLogsByFilter(params: {
  batchNo?: string;
  semesterNo?: number;
  filter: AttendanceDateFilterConfig;
}): Promise<{
  sessions: LiveRoleAttendanceBundle["sessions"];
  records: LiveRoleAttendanceBundle["records"];
}> {
  const plan = getBoundedDateQueryPlan(params.filter);
  if (plan.kind === "empty") return { sessions: [], records: [] };
  const client = requireLiveClient();
  let query = client
    .from("attendance_sessions")
    .select("*")
    .order("session_date", { ascending: false })
    .order("period_no", { ascending: true })
    .limit(300);

  if (params.batchNo) {
    query = query.eq("batch_no", params.batchNo);
  }
  if (typeof params.semesterNo === "number" && params.semesterNo > 0) {
    query = query.eq("semester_no", params.semesterNo);
  }
  if (plan.kind === "eq") query = query.eq("session_date", plan.date);
  else if (plan.kind === "in") query = query.in("session_date", plan.dates);
  else query = query.gte("session_date", plan.startDate).lte("session_date", plan.endDate);

  const { data: sessData, error: sessErr } = await query;
  if (sessErr) throw new Error(sessErr.message);

  const sessions: LiveRoleAttendanceBundle["sessions"] = (
    (sessData ?? []) as Array<Record<string, any>>
  ).map((s) => ({
    id: String(s.id),
    batchNo: String(s.batch_no),
    department: String(s.department),
    academicYear: String(s.academic_year),
    semesterNo: Number(s.semester_no),
    sessionDate: String(s.session_date),
    periodNo: Number(s.period_no),
    halfDaySlot: String(s.half_day_slot),
    subjectCode: String(s.subject_code),
    status: String(s.status),
    locked: Boolean(s.locked),
    autoLockAt: s.auto_lock_at ? String(s.auto_lock_at) : null,
    unlockedBy: s.unlocked_by ? String(s.unlocked_by) : null,
    unlockedAt: s.unlocked_at ? String(s.unlocked_at) : null,
    unlockReason: s.unlock_reason ? String(s.unlock_reason) : null,
    markedByMentor: s.marked_by_mentor ? String(s.marked_by_mentor) : null,
  }));

  const sessionIds = sessions.map((s) => s.id);
  if (sessionIds.length === 0) return { sessions: [], records: [] };

  const { data: recData, error: recErr } = await client
    .from("attendance_records")
    .select("id, session_id, student_id, roll_no, mark_status")
    .in("session_id", sessionIds);
  if (recErr) throw new Error(recErr.message);

  return {
    sessions,
    records: ((recData ?? []) as Array<Record<string, any>>).map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      studentId: String(r.student_id),
      rollNo: String(r.roll_no),
      markStatus: r.mark_status as "PRESENT" | "ABSENT" | "OD",
    })),
  };
}

export async function publishLiveAttendanceAlterationRpc(params: {
  batchNo: string;
  academicYear: string;
  semesterNo: number;
  effectiveDate: string;
  alterationType:
    | "PERIOD_CANCELLED"
    | "SUBJECT_REPLACEMENT"
    | "FACULTY_SUBSTITUTION"
    | "PERIOD_EXCHANGE"
    | "TIMING_ALTERATION"
    | "COLLEGE_EVENT"
    | "FULL_DAY_CANCELLED"
    | "EXTRA_CLASS";
  periodCode: string;
  reason: string;
  exchangeWithPeriodCode?: string;
  revisedSubjectCode?: string;
  revisedSubjectName?: string;
  revisedFacultyName?: string;
  revisedStartTime?: string;
  revisedEndTime?: string;
  eventTitle?: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("publish_live_attendance_alteration", {
    p_batch_no: params.batchNo,
    p_academic_year: params.academicYear,
    p_semester_no: params.semesterNo,
    p_effective_date: params.effectiveDate,
    p_alteration_type: params.alterationType,
    p_period_code: params.periodCode,
    p_reason: params.reason.trim(),
    p_exchange_with_period_code: params.exchangeWithPeriodCode ?? null,
    p_revised_subject_code: params.revisedSubjectCode ?? null,
    p_revised_subject_name: params.revisedSubjectName ?? null,
    p_revised_faculty_name: params.revisedFacultyName ?? null,
    p_revised_start_time: params.revisedStartTime ?? null,
    p_revised_end_time: params.revisedEndTime ?? null,
    p_event_title: params.eventTitle ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function deleteLiveAttendanceAlterationRpc(alterationId: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("delete_live_attendance_alteration", {
    p_alteration_id: alterationId,
  });
  if (error) throw new Error(error.message);
}

export async function adminUpsertLiveCalendarRuleRpc(params: {
  ruleKind: "HOLIDAY" | "SPECIAL_WORKING";
  ruleDate: string;
  nameReason: string;
  holidayType?: "PLANNED_HOLIDAY" | "SPECIAL_HOLIDAY";
  templateDay?: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  batchNo?: string | null;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("admin_upsert_attendance_calendar_rule", {
    p_rule_kind: params.ruleKind,
    p_rule_date: params.ruleDate,
    p_name_reason: params.nameReason.trim(),
    p_holiday_type: params.holidayType ?? "PLANNED_HOLIDAY",
    p_template_day: params.templateDay ?? null,
    p_batch_no: params.batchNo ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function adminDeleteLiveCalendarRuleRpc(ruleId: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("admin_delete_attendance_calendar_rule", {
    p_rule_id: ruleId,
  });
  if (error) throw new Error(error.message);
}

export async function adminUpsertLiveCalendarSettingsRpc(params: {
  sundayHoliday: boolean;
  saturdayMode: "HOLIDAY" | "WORKING";
  reason: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("admin_upsert_attendance_calendar_settings", {
    p_sunday_holiday: params.sundayHoliday,
    p_saturday_mode: params.saturdayMode,
    p_reason: params.reason.trim(),
  });
  if (error) throw new Error(error.message);
}

export async function submitLiveAttendanceCorrectionRpc(params: {
  sessionId: string;
  studentId: string;
  requestedStatus: "PRESENT" | "ABSENT" | "OD";
  reason: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("mentor_submit_attendance_correction_request", {
    p_session_id: params.sessionId,
    p_student_id: params.studentId,
    p_requested_status: params.requestedStatus,
    p_reason: params.reason.trim(),
  });
  if (error) throw new Error(error.message);
}

export async function decideLiveAttendanceCorrectionRpc(params: {
  correctionId: string;
  decision: "APPROVED" | "REJECTED";
  remarks: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("admin_decide_attendance_correction", {
    p_correction_id: params.correctionId,
    p_decision: params.decision,
    p_remarks: params.remarks.trim(),
  });
  if (error) throw new Error(error.message);
}

export async function createLiveAttendanceOnlySubjectRpc(params: {
  code: string;
  fullName: string;
  shortName?: string;
  subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
  credits: number;
  semesterNo: number;
  department: string;
  batchNo: string;
  facultyName?: string;
}): Promise<{
  code: string;
  fullName: string;
}> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc(
    "mentor_or_admin_create_attendance_only_subject",
    {
      p_code: params.code.trim().toUpperCase(),
      p_full_name: params.fullName.trim(),
      p_short_name: (params.shortName ?? "").trim(),
      p_subject_type: params.subjectType,
      p_credits: params.credits,
      p_semester_no: params.semesterNo,
      p_department: params.department.trim().toUpperCase(),
      p_batch_no: params.batchNo.trim().toUpperCase(),
      p_faculty_name: (params.facultyName ?? "").trim(),
    }
  );
  if (error) throw new Error(error.message);
  const raw = (data ?? {}) as Record<string, any>;
  return {
    code: String(raw.code ?? params.code.trim().toUpperCase()),
    fullName: String(raw.full_name ?? params.fullName.trim()),
  };
}

export async function fetchLiveRoleCodingBundle(session: MockUserSession): Promise<{
  students: Array<{ id: string; rollNo: string; name: string; batchNo: string; department: string }>;
  profiles: ConnectedCodingPlatformRecord[];
  claims: CodingManualClaim[];
}> {
  const client = requireLiveClient();
  const uid = session.userId;
  if (!uid) throw new Error("Authenticated session required.");

  let stuQ = client
    .from("profiles")
    .select("id, roll_no, identifier, name, batch_no, department")
    .eq("role", "student")
    .order("identifier", { ascending: true });
  if (session.role === "mentor") stuQ = stuQ.eq("assigned_mentor_id", uid);

  const [stuRes, cpRes, claimRes] = await Promise.all([
    stuQ,
    client.from("coding_profiles").select("*").order("updated_at", { ascending: false }),
    client.from("coding_manual_claims").select("*").order("created_at", { ascending: false }),
  ]);

  if (stuRes.error) throw new Error(stuRes.error.message);
  if (cpRes.error) throw new Error(cpRes.error.message);
  if (claimRes.error) throw new Error(claimRes.error.message);

  const students = ((stuRes.data ?? []) as Array<Record<string, any>>).map((s) => ({
    id: String(s.id),
    rollNo: String(s.roll_no || s.identifier || ""),
    name: String(s.name ?? ""),
    batchNo: String(s.batch_no ?? ""),
    department: String(s.department ?? ""),
  }));
  const stuMap = new Map(students.map((s) => [s.id, s]));

  const profiles: ConnectedCodingPlatformRecord[] = ((cpRes.data ?? []) as Array<Record<string, any>>).map((row) => {
    const platform = row.platform as CodingPlatform;
    const snap = (row.snapshot_data ?? {}) as Record<string, any>;
    return {
      studentRollNo: String(row.student_roll),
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
      w3schools:
        platform === "W3Schools" &&
        (snap.totalPoints !== undefined ||
          snap.totalCourses !== undefined ||
          snap.totalCertificates !== undefined ||
          snap.stars !== undefined)
          ? (snap as any)
          : null,
    };
  });

  const claims: CodingManualClaim[] = ((claimRes.data ?? []) as Array<Record<string, any>>).map((c) => ({
    id: String(c.id),
    studentRollNo: String(c.student_roll),
    studentName: stuMap.get(String(c.student_id))?.name ?? String(c.student_roll),
    assignedMentorId: String(c.assigned_mentor ?? ""),
    platform: c.platform,
    profileUrl: String(c.profile_url ?? ""),
    statisticLabel: String(c.statistic_label ?? ""),
    claimedValue: String(c.claimed_value ?? ""),
    evidenceName: String(c.evidence_url ?? "").split("/").pop() || "evidence",
    evidenceUrl: String(c.evidence_url ?? ""),
    explanation: String(c.explanation ?? ""),
    submittedAt: String(c.created_at ?? ""),
    status: c.status,
    mentorRemarks: c.mentor_remarks ? String(c.mentor_remarks) : undefined,
    reviewedBy: c.reviewed_by ? String(c.reviewed_by) : undefined,
    reviewedAt: c.reviewed_at ? String(c.reviewed_at) : undefined,
  }));

  return { students, profiles, claims };
}

export async function decideLiveCodingManualClaim(params: {
  claimId: string;
  decision: "Mentor Verified" | "Rejected";
  remarks: string;
  reviewerIdentifier: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client
    .from("coding_manual_claims")
    .update({
      status: params.decision,
      mentor_remarks: params.remarks.trim(),
      reviewed_by: params.reviewerIdentifier,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", params.claimId);
  if (error) throw new Error(error.message);
}

export async function triggerLiveAdminCodingSync(params: {
  studentId?: string;
  platform?: CodingPlatform;
}): Promise<void> {
  const client = requireLiveClient();
  const { error, data } = await client.functions.invoke("sync-coding-profiles", {
    body: {
      mode: "manual",
      ...(params.studentId ? { studentId: params.studentId } : {}),
      ...(params.platform ? { platform: params.platform } : {}),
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
}

export interface LiveRoleSapStudentInfo {
  id: string;
  rollNo: string;
  name: string;
  department: string;
  batchCode: string;
  classSection: string;
  academicYears: string;
  assignedMentorCode: string;
}

export async function fetchLiveRoleSapBundle(session: MockUserSession): Promise<{
  semesters: SapSemesterConfig[];
  submissions: SapSubmission[];
  students: LiveRoleSapStudentInfo[];
  summaries: ReturnType<typeof computeStudentSapSemesterSummary>[];
}> {
  const client = requireLiveClient();
  const uid = session.userId;
  if (!uid) throw new Error("Authenticated session required.");

  let stuQ = client
    .from("profiles")
    .select("id, roll_no, identifier, name, department, batch_no, section, academic_years, assigned_mentor_code")
    .eq("role", "student")
    .order("identifier", { ascending: true });
  if (session.role === "mentor") stuQ = stuQ.eq("assigned_mentor_id", uid);

  const [stuRes, semRes, subRes] = await Promise.all([
    stuQ,
    client
      .from("semesters")
      .select("id, academic_year_label, semester_no, department, batch_no, start_date, end_date, status")
      .order("academic_year_label", { ascending: false })
      .order("semester_no", { ascending: true }),
    client.from("sap_submissions").select("*").order("created_at", { ascending: false }),
  ]);
  if (stuRes.error) throw new Error(stuRes.error.message);
  if (semRes.error) throw new Error(semRes.error.message);
  if (subRes.error) throw new Error(subRes.error.message);

  const studentsRaw = (stuRes.data ?? []) as Array<Record<string, any>>;
  const students: LiveRoleSapStudentInfo[] = studentsRaw.map((s) => ({
    id: String(s.id),
    rollNo: String(s.roll_no || s.identifier || ""),
    name: String(s.name ?? s.identifier ?? ""),
    department: String(s.department ?? ""),
    batchCode: String(s.batch_no ?? ""),
    classSection: String(s.section ?? ""),
    academicYears: String(s.academic_years ?? ""),
    assignedMentorCode: String(s.assigned_mentor_code ?? ""),
  }));
  const stuMap = new Map(students.map((s) => [s.id, s]));

  const semestersMap = new Map<string, SapSemesterConfig>();
  for (const s of (semRes.data ?? []) as Array<Record<string, any>>) {
    const key = `${s.academic_year_label}::${s.semester_no}`;
    const mappedStatus: SapSemesterConfig["status"] =
      s.status === "OPEN" ? "OPEN" : s.status === "LOCKED" ? "LOCKED" : "FINALIZED";
    const existing = semestersMap.get(key);
    if (!existing || (existing.status !== "OPEN" && mappedStatus === "OPEN")) {
      semestersMap.set(key, {
        id: String(s.id),
        academicYear: String(s.academic_year_label),
        semesterNumber: Number(s.semester_no),
        startDate: String(s.start_date ?? ""),
        endDate: String(s.end_date ?? ""),
        status: mappedStatus,
        openedBy: "admin",
        openedAt: "",
      });
    }
  }
  const semesters = Array.from(semestersMap.values());

  const submissions: SapSubmission[] = ((subRes.data ?? []) as Array<Record<string, any>>).map((r) => {
    const stu = stuMap.get(String(r.student_id));
    const awarded = asNumOrNull(r.awarded_points);
    const createdAt = String(r.created_at ?? "");
    const catNo = Number(r.category_number) as SapSubmission["categoryNumber"];
    const catMeta = SAP_CATEGORIES.find((c) => c.categoryNumber === catNo);
    const startDate = r.start_date ? String(r.start_date) : createdAt.slice(0, 10);
    const endDate = r.end_date ? String(r.end_date) : startDate;
    return {
      id: String(r.id),
      studentRoll: String(r.student_roll),
      studentName: stu?.name ?? String(r.student_roll),
      department: stu?.department ?? "",
      batchCode: stu?.batchCode ?? "",
      classSection: stu?.classSection ?? "",
      assignedMentorId: String(r.assigned_mentor ?? ""),
      assignedMentorName: session.role === "mentor" ? session.name : String(r.assigned_mentor ?? "Mentor"),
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
              reviewedByMentorName: session.name,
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

  const summaries: ReturnType<typeof computeStudentSapSemesterSummary>[] = [];
  for (const stu of students) {
    for (const sem of semesters) {
      if (submissions.some((sub) => sub.studentRoll === stu.rollNo && sub.semesterNumber === sem.semesterNumber)) {
        summaries.push(
          computeStudentSapSemesterSummary({
            studentRoll: stu.rollNo,
            academicYear: sem.academicYear,
            semesterNumber: sem.semesterNumber,
            semesterStatus: sem.status,
            degreeProgram: "BE/BTech",
            submissions,
          })
        );
      }
    }
  }

  return { semesters, submissions, students, summaries };
}

export async function decideLiveSapSubmission(params: {
  submissionId: string;
  decision: "APPROVED" | "REJECTED" | "CLARIFICATION_REQUESTED";
  awardedPoints: number;
  remarks: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("decide_sap_submission", {
    p_submission_id: params.submissionId,
    p_decision: params.decision,
    p_awarded_points: params.awardedPoints,
    p_remarks: params.remarks.trim(),
  });
  if (error) {
    throw new Error(error.message || "Unable to save SAP decision.");
  }
}

function isMissingTableOrSchemaError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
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

function isMissingColumnOrSchemaError(
  err: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code ?? "").trim();
  const msg = String(err.message ?? "").toLowerCase();
  return (
    code === "42703" ||
    code === "PGRST204" ||
    isMissingTableOrSchemaError(err) ||
    msg.includes("column")
  );
}

export type LeapPaccTier = "ELITE" | "SUPER" | "ADVANCE";

export interface LiveLeapCohortStudent {
  id: string;
  rollNo: string;
  name: string;
  email: string;
  department: string;
  classSection: string;
  batchNo: string;
  currentSemester: number;
  leapTier: LeapPaccTier | null;
  latestSgi: number | null;
  latestCgpa: number | null;
  attendancePct: number | null;
  codingLinks: Array<{ platform: string; profileUrl: string; syncStatus: string }>;
}

export interface LiveLeapProgrammeItem {
  id: string;
  title: string;
  category: string;
  batchNo: string;
  activityId: string | null;
  coordinatorName: string;
  eligibility: string;
  status: string;
  sessionsCount: number;
}

export interface LiveLeapTrainingSessionItem {
  id: string;
  programmeId: string | null;
  sessionNumber: number;
  batchNo: string;
  track: string;
  title: string;
  sessionDate: string;
  dateLabel: string;
  timeLabel: string;
  venue: string;
  status: "SCHEDULED" | "CONDUCTED" | "SUSPENDED" | "CANCELLED";
  statusReason: string | null;
  attendanceByStudentId: Record<string, "PRESENT" | "ABSENT">;
  presentCount: number;
  absentCount: number;
}

export interface LiveLeapActivityItem {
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
  registeredStudents: Array<{
    studentId: string;
    rollNo: string;
    name: string;
    registeredAt: string;
  }>;
}

export interface LiveLeapMockTestItem {
  id: string;
  title: string;
  batchNo: string;
  testDate: string;
  dateLabel: string;
  duration: string;
  maxMarks: number;
  status: "UPCOMING" | "DRAFT" | "PUBLISHED" | "COMPLETED";
  resultsByStudentId: Record<
    string,
    { scoredMarks: number | null; isAbsent: boolean; remarks: string }
  >;
}

export async function fetchLiveRoleLeapBundle(session: MockUserSession): Promise<{
  windows: LeapRegistrationWindow[];
  applications: LeapStudentApplicationRecord[];
  batches: string[];
  modulesAvailable: boolean;
  paccAvailable: boolean;
  cohortStudents: LiveLeapCohortStudent[];
  programmes: LiveLeapProgrammeItem[];
  sessions: LiveLeapTrainingSessionItem[];
  activities: LiveLeapActivityItem[];
  mockTests: LiveLeapMockTestItem[];
}> {
  const client = requireLiveClient();
  const uid = session.userId;
  if (!uid) throw new Error("Authenticated session required.");

  let stuQ = client
    .from("profiles")
    .select("id, roll_no, identifier, name, email, department, section, class_section, batch_no, current_semester")
    .eq("role", "student")
    .eq("account_status", "Active");
  if (session.role === "mentor") stuQ = stuQ.eq("assigned_mentor_id", uid);

  let tierQ = client
    .from("profiles")
    .select("id, leap_tier")
    .eq("role", "student")
    .eq("account_status", "Active");
  if (session.role === "mentor") tierQ = tierQ.eq("assigned_mentor_id", uid);

  const [
    stuRes,
    tierRes,
    openSemRes,
    acadRes,
    codingRes,
    batchRes,
    winRes,
    auditRes,
    appRes,
    modRes,
    histRes,
    progRes,
    sessRes,
    sessAttRes,
    actRes,
    actRegRes,
    testRes,
    testResultRes,
  ] = await Promise.all([
    stuQ,
    Promise.resolve(tierQ).catch(() => ({ data: null, error: { code: "42703", message: "missing" } })),
    client
      .from("semesters")
      .select("semester_no, academic_year_label, batch_no, department, status")
      .eq("status", "OPEN"),
    client
      .from("student_academics")
      .select("student_id, semester_no, cgpa, attendance_pct, final_sgi, sgi_grade, approval_status, projects_approval_status, is_current, invalidated_at")
      .order("semester_no", { ascending: false }),
    client
      .from("coding_profiles")
      .select("student_id, platform, profile_url, sync_status"),
    client.from("batches").select("batch_no").eq("status", "ACTIVE"),
    client.from("leap_registration_windows").select("*").order("opening_at", { ascending: false }),
    client.from("leap_registration_audit_logs").select("*").order("created_at", { ascending: false }),
    client.from("leap_applications").select("*").order("updated_at", { ascending: false }),
    client.from("leap_application_modification_requests").select("*").order("request_date", { ascending: false }),
    client.from("leap_application_history").select("*").order("created_at", { ascending: false }),
    client.from("leap_programmes").select("*").order("created_at", { ascending: false }),
    client
      .from("leap_training_sessions")
      .select("*")
      .order("session_date", { ascending: false })
      .order("session_number", { ascending: false }),
    client.from("leap_session_attendance").select("session_id, student_id, mark_status"),
    client.from("leap_activities").select("*").order("created_at", { ascending: false }),
    client.from("leap_activity_registrations").select("activity_id, window_id, student_id, registered_at"),
    client.from("leap_mock_tests").select("*").order("test_date", { ascending: false }),
    client.from("leap_mock_test_results").select("test_id, student_id, scored_marks, is_absent, remarks"),
  ]);

  if (winRes.error) throw new Error(winRes.error.message);
  if (appRes.error) throw new Error(appRes.error.message);

  const paccAvailable = !tierRes.error || !isMissingColumnOrSchemaError(tierRes.error);
  const tierByStudentId = new Map<string, LeapPaccTier | null>();
  if (!tierRes.error) {
    for (const row of (tierRes.data ?? []) as Array<Record<string, any>>) {
      const rawTier = row.leap_tier ? String(row.leap_tier).toUpperCase() : "";
      tierByStudentId.set(
        String(row.id),
        rawTier === "ELITE" || rawTier === "SUPER" || rawTier === "ADVANCE" ? rawTier : null
      );
    }
  }

  const acadByStudentId = new Map<
    string,
    { latestSgi: number | null; latestCgpa: number | null; attendancePct: number | null }
  >();
  if (!acadRes.error) {
    for (const row of (acadRes.data ?? []) as Array<Record<string, any>>) {
      const sid = String(row.student_id);
      if (acadByStudentId.has(sid)) continue;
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
      acadByStudentId.set(sid, {
        latestSgi: state.isCurrentVerified ? state.verifiedSgi : null,
        latestCgpa: state.kind === "INVALIDATED" ? null : asNumOrNull(row.cgpa),
        attendancePct: state.kind === "INVALIDATED" ? null : asNumOrNull(row.attendance_pct),
      });
    }
  }

  const codingByStudentId = new Map<
    string,
    Array<{ platform: string; profileUrl: string; syncStatus: string }>
  >();
  if (!codingRes.error) {
    for (const c of (codingRes.data ?? []) as Array<Record<string, any>>) {
      const sid = String(c.student_id);
      const list = codingByStudentId.get(sid) ?? [];
      list.push({
        platform: String(c.platform ?? ""),
        profileUrl: String(c.profile_url ?? ""),
        syncStatus: String(c.sync_status ?? "Connected"),
      });
      codingByStudentId.set(sid, list);
    }
  }

  const openLeapSemRows = (openSemRes.error ? [] : (openSemRes.data ?? [])) as BatchSemesterRow[];
  const students = (stuRes.error ? [] : (stuRes.data ?? [])) as Array<Record<string, any>>;
  const stuMap = new Map(students.map((s) => [String(s.id), s]));
  const cohortStudents: LiveLeapCohortStudent[] = students.map((s) => {
    const sid = String(s.id);
    const acad = acadByStudentId.get(sid);
    const dept = String(s.department ?? "");
    const batch = String(s.batch_no ?? "");
    const activeBatchSem = pickActiveBatchSemesterRow(openLeapSemRows, batch, dept);
    return {
      id: sid,
      rollNo: String(s.roll_no || s.identifier || ""),
      name: String(s.name ?? ""),
      email: String(s.email ?? ""),
      department: dept,
      classSection: String(s.class_section ?? s.section ?? "A"),
      batchNo: batch,
      currentSemester: activeBatchSem?.semesterNo ?? (Number(s.current_semester ?? 1) || 1),
      leapTier: tierByStudentId.get(sid) ?? null,
      latestSgi: acad?.latestSgi ?? null,
      latestCgpa: acad?.latestCgpa ?? null,
      attendancePct: acad?.attendancePct ?? null,
      codingLinks: codingByStudentId.get(sid) ?? [],
    };
  });

  const moduleErrors = [
    progRes.error,
    sessRes.error,
    sessAttRes.error,
    actRes.error,
    actRegRes.error,
    testRes.error,
    testResultRes.error,
  ].filter(Boolean);
  const missingModuleTable = moduleErrors.some((err) => isMissingTableOrSchemaError(err));
  const fatalModuleErr = moduleErrors.find((err) => !isMissingTableOrSchemaError(err));
  if (fatalModuleErr) {
    throw new Error(fatalModuleErr.message);
  }
  const modulesAvailable = !missingModuleTable;

  const auditByWindow = new Map<string, LeapRegistrationAuditEntry[]>();
  for (const a of (auditRes.error ? [] : (auditRes.data ?? [])) as Array<Record<string, any>>) {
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

  const windows: LeapRegistrationWindow[] = ((winRes.data ?? []) as Array<Record<string, any>>).map((w) => ({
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

  const mods = (modRes.error ? [] : (modRes.data ?? [])) as Array<Record<string, any>>;
  const hists = (histRes.error ? [] : (histRes.data ?? [])) as Array<Record<string, any>>;

  const applications: LeapStudentApplicationRecord[] = ((appRes.data ?? []) as Array<Record<string, any>>).map((app) => {
    const stu = stuMap.get(String(app.student_id));
    const sName = String(stu?.name ?? app.student_roll);
    const sBatch = String(stu?.batch_no ?? "");
    return {
      id: String(app.id),
      studentRoll: String(app.student_roll),
      studentName: sName,
      batchNo: sBatch,
      windowId: String(app.window_id),
      enrollmentDecision: app.enrollment_decision,
      lifecycleState: app.lifecycle_state,
      isLocked: Boolean(app.is_locked),
      editableFieldsUnlocked: (app.editable_fields_unlocked ?? []) as LeapEditableField[],
      fields: {
        willing: app.willing === "NO" ? "NO" : "YES",
        mentorId: String(app.mentor_id ?? ""),
        mentorName: session.name,
        leetcodeUrl: String(app.leetcode_url ?? ""),
        hackerrankUrl: String(app.hackerrank_url ?? ""),
      },
      declarationAccepted: Boolean(app.declaration_accepted),
      submittedAt: app.submitted_at ? String(app.submitted_at) : undefined,
      reviewedByMentorId: app.reviewed_by ? String(app.reviewed_by) : undefined,
      reviewedAt: app.reviewed_at ? String(app.reviewed_at) : undefined,
      mentorRemarks: app.mentor_remarks ? String(app.mentor_remarks) : undefined,
      modificationRequests: mods
        .filter((m) => String(m.application_id) === String(app.id))
        .map((m) => ({
          id: String(m.id),
          applicationId: String(m.application_id),
          studentRoll: String(app.student_roll),
          studentName: sName,
          requestDate: String(m.request_date),
          reason: String(m.reason ?? ""),
          originalValues: (m.original_values ?? {}) as any,
          requestedChanges: (m.requested_changes ?? {}) as any,
          allowedFields: (m.allowed_fields ?? []) as LeapEditableField[],
          decision: m.decision,
          mentorId: m.decided_by_mentor_id ? String(m.decided_by_mentor_id) : undefined,
          mentorName: session.name,
          decisionDate: m.decision_date ? String(m.decision_date) : undefined,
          remarks: m.remarks ? String(m.remarks) : undefined,
        })),
      history: hists
        .filter((h) => String(h.application_id) === String(app.id))
        .map((h): LeapApplicationHistoryEntry => ({
          id: String(h.id),
          timestamp: String(h.created_at),
          actorId: String(h.actor_id ?? "system"),
          actorRole: h.actor_role,
          action: h.action,
          stateAfter: h.state_after,
          snapshot: (h.snapshot ?? {}) as any,
          remarks: h.remarks ? String(h.remarks) : undefined,
        })),
    };
  });

  const batches = Array.from(
    new Set(
      (batchRes.error ? [] : (batchRes.data ?? [])).map((b: Record<string, any>) => String(b.batch_no))
    )
  );

  const rawSessions = (sessRes.error ? [] : (sessRes.data ?? [])) as Array<Record<string, any>>;
  const rawAtts = (sessAttRes.error ? [] : (sessAttRes.data ?? [])) as Array<Record<string, any>>;
  const attMap = new Map<string, Record<string, "PRESENT" | "ABSENT">>();
  for (const row of rawAtts) {
    const sid = String(row.session_id);
    const existing = attMap.get(sid) ?? {};
    existing[String(row.student_id)] = row.mark_status === "ABSENT" ? "ABSENT" : "PRESENT";
    attMap.set(sid, existing);
  }

  const sessions: LiveLeapTrainingSessionItem[] = rawSessions.map((s) => {
    const attendanceByStudentId = attMap.get(String(s.id)) ?? {};
    const marks = Object.values(attendanceByStudentId);
    return {
      id: String(s.id),
      programmeId: s.programme_id ? String(s.programme_id) : null,
      sessionNumber: Number(s.session_number ?? 1),
      batchNo: String(s.batch_no ?? ""),
      track: String(s.track ?? "General Track"),
      title: String(s.title ?? ""),
      sessionDate: String(s.session_date ?? ""),
      dateLabel: formatDatesInTextDDMMYYYY(String(s.session_date ?? "")),
      timeLabel: String(s.time_label ?? ""),
      venue: String(s.venue ?? "LEAP Training Hall"),
      status: (s.status as LiveLeapTrainingSessionItem["status"]) ?? "SCHEDULED",
      statusReason: s.status_reason ? String(s.status_reason) : null,
      attendanceByStudentId,
      presentCount: marks.filter((m) => m === "PRESENT").length,
      absentCount: marks.filter((m) => m === "ABSENT").length,
    };
  });

  const programmes: LiveLeapProgrammeItem[] = (
    (progRes.error ? [] : (progRes.data ?? [])) as Array<Record<string, any>>
  ).map((p) => {
    const pid = String(p.id);
    const pTitle = String(p.title ?? "");
    const pBatch = String(p.batch_no ?? "");
    const count = sessions.filter((s) =>
      doesLeapSessionMatchProgramme(s, { id: pid, title: pTitle, batchNo: pBatch })
    ).length;
    return {
      id: pid,
      title: pTitle,
      category: String(p.category ?? "Technical"),
      batchNo: pBatch,
      activityId: p.activity_id ? String(p.activity_id) : null,
      coordinatorName: String(p.coordinator_name ?? "Coordinator"),
      eligibility: String(p.eligibility ?? "All Enrolled LEAP Students"),
      status: String(p.status ?? "ACTIVE"),
      sessionsCount: count,
    };
  });

  const regsByActCode = new Map<string, LiveLeapActivityItem["registeredStudents"]>();
  for (const reg of (actRegRes.error ? [] : (actRegRes.data ?? [])) as Array<Record<string, any>>) {
    const code = String(reg.activity_id ?? "");
    const stu = stuMap.get(String(reg.student_id));
    const list = regsByActCode.get(code) ?? [];
    list.push({
      studentId: String(reg.student_id),
      rollNo: String(stu?.roll_no ?? stu?.identifier ?? String(reg.student_id).slice(0, 8)),
      name: String(stu?.name ?? "Student"),
      registeredAt: reg.registered_at ? String(reg.registered_at) : "",
    });
    regsByActCode.set(code, list);
  }

  const activities: LiveLeapActivityItem[] = (
    (actRes.error ? [] : (actRes.data ?? [])) as Array<Record<string, any>>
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
      activityType: (a.activity_type as LiveLeapActivityItem["activityType"]) ?? "TRAINING",
      batchNo: String(a.batch_no ?? ""),
      dateLabel: formatDatesInTextDDMMYYYY(rawLabel),
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      venue: String(a.venue ?? ""),
      description: String(a.description ?? ""),
      registeredStudents: regsByActCode.get(String(a.activity_code)) ?? [],
    };
  });

  const resultsByTestId = new Map<
    string,
    Record<string, { scoredMarks: number | null; isAbsent: boolean; remarks: string }>
  >();
  for (const r of (testResultRes.error ? [] : (testResultRes.data ?? [])) as Array<Record<string, any>>) {
    const tid = String(r.test_id);
    const mapObj = resultsByTestId.get(tid) ?? {};
    mapObj[String(r.student_id)] = {
      scoredMarks: r.scored_marks !== null && r.scored_marks !== undefined ? Number(r.scored_marks) : null,
      isAbsent: Boolean(r.is_absent),
      remarks: String(r.remarks ?? ""),
    };
    resultsByTestId.set(tid, mapObj);
  }

  const mockTests: LiveLeapMockTestItem[] = (
    (testRes.error ? [] : (testRes.data ?? [])) as Array<Record<string, any>>
  ).map((t) => ({
    id: String(t.id),
    title: String(t.title ?? ""),
    batchNo: String(t.batch_no ?? ""),
    testDate: String(t.test_date ?? ""),
    dateLabel: formatDatesInTextDDMMYYYY(String(t.test_date ?? "")),
    duration: String(t.duration ?? "90 mins"),
    maxMarks: Number(t.max_marks ?? 100),
    status: (t.status as LiveLeapMockTestItem["status"]) ?? "UPCOMING",
    resultsByStudentId: resultsByTestId.get(String(t.id)) ?? {},
  }));

  return {
    windows,
    applications,
    batches,
    modulesAvailable,
    paccAvailable,
    cohortStudents,
    programmes,
    sessions,
    activities,
    mockTests,
  };
}

export async function assignLiveLeapPaccTierRpc(
  studentId: string,
  tier: LeapPaccTier | null,
  reason?: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("assign_leap_pacc_tier", {
    p_student_id: studentId,
    p_tier: tier,
    p_reason: reason ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function createLiveLeapProgrammeRpc(params: {
  title: string;
  category: string;
  batchNo: string;
  eligibility?: string;
  activityId?: string | null;
}): Promise<{ id: string; title: string; batchNo: string; activityId: string | null } | null> {
  const client = requireLiveClient();
  const { data, error } = await client.rpc("create_leap_programme", {
    p_title: params.title,
    p_category: params.category,
    p_batch_no: params.batchNo,
    p_eligibility: params.eligibility ?? null,
    p_activity_id: params.activityId ?? null,
  });
  if (error) throw new Error(error.message);
  if (data && typeof data === "object" && "id" in data) {
    const row = data as Record<string, unknown>;
    return {
      id: String(row.id),
      title: String(row.title ?? params.title),
      batchNo: String(row.batch_no ?? params.batchNo),
      activityId: row.activity_id ? String(row.activity_id) : params.activityId ?? null,
    };
  }
  return null;
}

export async function linkLiveLeapProgrammeActivityRpc(
  programmeId: string,
  activityId: string | null
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("link_leap_programme_activity", {
    p_programme_id: programmeId,
    p_activity_id: activityId,
  });
  if (error) throw new Error(error.message);
}

export async function createLiveLeapTrainingSessionRpc(params: {
  title: string;
  track: string;
  batchNo: string;
  sessionDate: string;
  timeLabel: string;
  venue?: string;
  programmeId?: string | null;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("create_leap_training_session", {
    p_title: params.title,
    p_track: params.track,
    p_batch_no: params.batchNo,
    p_session_date: params.sessionDate,
    p_time_label: params.timeLabel,
    p_venue: params.venue ?? null,
    p_programme_id: params.programmeId ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function updateLiveLeapSessionStatusRpc(
  sessionId: string,
  status: "SCHEDULED" | "CONDUCTED" | "SUSPENDED" | "CANCELLED",
  reason?: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("update_leap_training_session_status", {
    p_session_id: sessionId,
    p_status: status,
    p_reason: reason ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function saveLiveLeapSessionAttendanceRpc(
  sessionId: string,
  records: Array<{ studentId: string; markStatus: "PRESENT" | "ABSENT" }>
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("save_leap_session_attendance", {
    p_session_id: sessionId,
    p_records: records.map((r) => ({
      student_id: r.studentId,
      mark_status: r.markStatus,
    })),
  });
  if (error) throw new Error(error.message);
}

export async function createLiveLeapActivityWithWindowRpc(params: {
  title: string;
  activityType: "TRAINING" | "MEETING" | "WORKSHOP" | "OTHER";
  batchNo: string;
  eventDateLabel: string;
  venue: string;
  description: string;
  openingAt: string;
  closingAt: string;
  startDate?: string | null;
  endDate?: string | null;
  programmeId?: string | null;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("create_leap_activity_with_window", {
    p_title: params.title,
    p_activity_type: params.activityType,
    p_batch_no: params.batchNo,
    p_event_date_label: params.eventDateLabel,
    p_venue: params.venue,
    p_description: params.description,
    p_opening_at: params.openingAt,
    p_closing_at: params.closingAt,
    p_start_date: params.startDate ?? null,
    p_end_date: params.endDate ?? null,
    p_programme_id: params.programmeId ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function createLiveLeapMockTestRpc(params: {
  title: string;
  batchNo: string;
  testDate: string;
  maxMarks: number;
  duration?: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("create_leap_mock_test", {
    p_title: params.title,
    p_batch_no: params.batchNo,
    p_test_date: params.testDate,
    p_max_marks: params.maxMarks,
    p_duration: params.duration ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function saveLiveLeapMockTestResultsRpc(
  testId: string,
  publishState: "DRAFT" | "PUBLISHED",
  entries: Array<{
    studentId: string;
    scoredMarks: number | null;
    isAbsent: boolean;
    remarks?: string;
  }>
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("save_leap_mock_test_results", {
    p_test_id: testId,
    p_publish_state: publishState,
    p_entries: entries.map((e) => ({
      student_id: e.studentId,
      scored_marks: e.scoredMarks,
      is_absent: e.isAbsent,
      remarks: e.remarks ?? null,
    })),
  });
  if (error) throw new Error(error.message);
}

export async function createLiveLeapWindowRpc(params: {
  title: string;
  targetType: "ENROLLMENT" | "ACTIVITY";
  activityId?: string;
  batchNo: string;
  openingAt: string;
  closingAt: string;
}): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("create_leap_registration_window", {
    p_title: params.title,
    p_target_type: params.targetType,
    p_activity_id: params.activityId ?? null,
    p_batch_no: params.batchNo,
    p_opening_at: params.openingAt,
    p_closing_at: params.closingAt,
  });
  if (error) throw new Error(error.message);
}

export async function closeLiveLeapWindowRpc(windowId: string, reason: string): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("close_leap_registration_window", {
    p_window_id: windowId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}

export async function reopenLiveLeapWindowRpc(
  windowId: string,
  newClosingAt: string,
  reason: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("reopen_leap_registration_window", {
    p_window_id: windowId,
    p_new_closing_at: newClosingAt,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}

export async function deleteLiveLeapWindowRpc(
  windowId: string,
  reason = "Deleted manually"
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("delete_leap_registration_window", {
    p_window_id: windowId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}

export async function decideLiveLeapModificationRpc(
  requestId: string,
  decision: "APPROVED" | "REJECTED",
  remarks: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("decide_leap_modification", {
    p_request_id: requestId,
    p_decision: decision,
    p_remarks: remarks,
  });
  if (error) throw new Error(error.message);
}

export async function decideLiveLeapEnrollmentRpc(
  applicationId: string,
  decision: "ACCEPTED" | "REJECTED",
  remarks?: string
): Promise<void> {
  const client = requireLiveClient();
  const { error } = await client.rpc("decide_leap_enrollment", {
    p_application_id: applicationId,
    p_decision: decision,
    p_remarks: remarks ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function fetchLiveAdminInstitutionalBundle(): Promise<{
  profiles: Array<Record<string, any>>;
  batches: Array<Record<string, any>>;
  academicYears: Array<Record<string, any>>;
  semesters: Array<Record<string, any>>;
  academics: Array<Record<string, any>>;
  workflows: Array<Record<string, any>>;
  approvals: Array<Record<string, any>>;
  odRequests: Array<Record<string, any>>;
  sapSubmissions: Array<Record<string, any>>;
  codingProfiles: Array<Record<string, any>>;
  leapApplications: Array<Record<string, any>>;
  leapWindows: Array<Record<string, any>>;
  announcements: Array<Record<string, any>>;
  attendanceSessions: Array<Record<string, any>>;
  attendanceRecords: Array<Record<string, any>>;
  auditLogs: Array<Record<string, any>>;
}> {
  const client = requireLiveClient();
  const [
    profRes,
    batchRes,
    ayRes,
    semRes,
    acadRes,
    wfRes,
    reqRes,
    odRes,
    sapRes,
    cpRes,
    leapAppRes,
    leapWinRes,
    annRes,
    sessRes,
    recRes,
    auditRes,
  ] = await Promise.all([
    client.from("profiles").select("id, role, identifier, roll_no, reg_no, name, email, department, year_label, section, batch_no, current_semester, assigned_mentor_code, account_status, profile_completed"),
    client.from("batches").select("id, batch_no, academic_year_label, department, year_label, section, semester_no, assigned_mentor_code, status"),
    client.from("academic_years").select("id, label, status, start_date, end_date"),
    client.from("semesters").select("id, academic_year_label, semester_no, department, batch_no, status"),
    client.from("student_academics").select("id, student_id, roll_no, academic_year_label, semester_no, cat1_avg, cat2_avg, cat3_avg, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, sgi_grade, approval_status, projects_approval_status, is_current, invalidated_at"),
    client.from("student_semester_workflows").select("id, student_id, semester_no, workflow_status, sgi_approved"),
    client.from("academic_approval_requests").select("id, student_id, semester_no, approval_type, status, created_at").order("created_at", { ascending: false }).limit(50),
    client.from("od_requests").select("id, student_id, status"),
    client.from("sap_submissions").select("id, student_id, semester_no, status, claimed_points, awarded_points"),
    client.from("coding_profiles").select("id, student_id, platform, sync_status"),
    client.from("leap_applications").select("id, student_id, enrollment_decision, lifecycle_state"),
    client.from("leap_registration_windows").select("id, title, target_type, batch_no, opening_at, closing_at, manually_closed_at"),
    client.from("announcements").select("id, title, category_type, status, target_role, target_departments, created_at").order("created_at", { ascending: false }).limit(20),
    client.from("attendance_sessions").select("id, batch_no, department, semester_no, status").limit(500),
    client.from("attendance_records").select("id, session_id, student_id, mark_status").limit(2000),
    client.from("audit_logs").select("id, action, entity_type, actor_identifier, actor_role, created_at").order("created_at", { ascending: false }).limit(15),
  ]);

  if (profRes.error) throw new Error(profRes.error.message);
  if (acadRes.error) throw new Error(acadRes.error.message);

  return {
    profiles: (profRes.data ?? []) as Array<Record<string, any>>,
    batches: (batchRes.data ?? []) as Array<Record<string, any>>,
    academicYears: (ayRes.data ?? []) as Array<Record<string, any>>,
    semesters: (semRes.data ?? []) as Array<Record<string, any>>,
    academics: (acadRes.data ?? []) as Array<Record<string, any>>,
    workflows: (wfRes.data ?? []) as Array<Record<string, any>>,
    approvals: (reqRes.data ?? []) as Array<Record<string, any>>,
    odRequests: (odRes.data ?? []) as Array<Record<string, any>>,
    sapSubmissions: (sapRes.data ?? []) as Array<Record<string, any>>,
    codingProfiles: (cpRes.data ?? []) as Array<Record<string, any>>,
    leapApplications: (leapAppRes.data ?? []) as Array<Record<string, any>>,
    leapWindows: (leapWinRes.data ?? []) as Array<Record<string, any>>,
    announcements: (annRes.data ?? []) as Array<Record<string, any>>,
    attendanceSessions: (sessRes.data ?? []) as Array<Record<string, any>>,
    attendanceRecords: (recRes.data ?? []) as Array<Record<string, any>>,
    auditLogs: (auditRes.data ?? []) as Array<Record<string, any>>,
  };
}

export type MonthlyAttendanceReportView = LiveMonthlyAttendanceReport;

export async function fetchLiveMonthlyReportsForRole(
  session: MockUserSession
): Promise<LiveMonthlyAttendanceReport[]> {
  const client = requireLiveClient();
  const uid = session.userId;
  if (!uid) return [];

  const [repRes, stuRes] = await Promise.all([
    client
      .from("monthly_attendance_reports")
      .select("id, student_id, student_roll, semester_no, reporting_month, overall_conducted, overall_attended, overall_pct, warnings, report_markdown, delivery_status, generated_at")
      .order("reporting_month", { ascending: false })
      .limit(100),
    session.role === "mentor"
      ? client.from("profiles").select("id, name").eq("role", "student").eq("assigned_mentor_id", uid)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (repRes.error) throw new Error(repRes.error.message);

  const nameById = new Map(
    ((stuRes.data ?? []) as Array<Record<string, any>>).map((s) => [String(s.id), String(s.name ?? "")])
  );

  return ((repRes.data ?? []) as Array<Record<string, any>>).map((r) => {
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
      studentName:
        session.role === "student"
          ? session.name
          : nameById.get(String(r.student_id)) ?? String(r.student_roll),
      reportingMonth: String(r.reporting_month),
      semesterNumber: Number(r.semester_no ?? 1),
      overallPct: pct,
      thresholdTier,
      generatedAt: String(r.generated_at ?? ""),
      summaryMarkdown: String(r.report_markdown ?? ""),
    };
  });
}

export interface LivePendingRegistrationItem {
  id: string;
  rollNo: string;
  regNo: string;
  name: string;
  email: string;
  phone: string;
  department: string;
  programme: string;
  yearLabel: string;
  batchNo: string;
  section: string;
  currentSemester: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  authActivationState: string;
  attemptNumber: number;
  submittedAt: string;
  rejectionReason: string | null;
}

export async function fetchLiveStudentRegistrations(
  session: MockUserSession
): Promise<LivePendingRegistrationItem[]> {
  const client = requireLiveClient();
  if (!session.userId) return [];

  let q = client
    .from("student_registration_applications")
    .select("*")
    .order("submitted_at", { ascending: false })
    .limit(100);
  if (session.role === "mentor") {
    q = q.eq("assigned_mentor_id", session.userId);
  }
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  return ((data ?? []) as Array<Record<string, any>>).map((r) => ({
    id: String(r.id),
    rollNo: String(r.roll_no),
    regNo: String(r.reg_no),
    name: String(r.name),
    email: String(r.email),
    phone: String(r.phone ?? ""),
    department: String(r.department),
    programme: String(r.programme),
    yearLabel: String(r.year_label),
    batchNo: String(r.batch_no),
    section: String(r.section ?? "A"),
    currentSemester: Number(r.current_semester ?? 1),
    status: r.status as "PENDING" | "APPROVED" | "REJECTED",
    authActivationState: String(r.auth_activation_state ?? "PENDING_UNBAN"),
    attemptNumber: Number(r.attempt_number ?? 1),
    submittedAt: String(r.submitted_at ?? r.created_at ?? ""),
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
  }));
}

export function needsRegistrationActivationRetry(
  reg: Pick<LivePendingRegistrationItem, "status" | "authActivationState">
): boolean {
  return reg.status === "APPROVED" && reg.authActivationState !== "UNBANNED";
}

export async function reviewLiveStudentRegistration(params: {
  applicationId: string;
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
}): Promise<{ status: string; authActivationState: string }> {
  const client = requireLiveClient();
  const { data, error } = await client.functions.invoke("review-student-registration", {
    body: {
      applicationId: params.applicationId,
      decision: params.decision,
      ...(params.decision === "REJECT"
        ? { rejectionReason: params.rejectionReason?.trim() }
        : {}),
    },
  });
  if (error) {
    throw new Error(
      await extractEdgeInvokeError(error, "Unable to process registration review.")
    );
  }
  return {
    status: String((data as Record<string, any>)?.status ?? params.decision),
    authActivationState: String((data as Record<string, any>)?.authActivationState ?? "UNBANNED"),
  };
}

export async function submitLiveStudentRegistration(payload: {
  rollNo: string;
  regNo: string;
  name: string;
  email: string;
  phone: string;
  dob: string;
  fatherName: string;
  motherName: string;
  programme: string;
  department: string;
  academicYears: string;
  yearLabel: string;
  batchNo: string;
  section: string;
  currentSemester?: number;
  password: string;
  ownershipProofJwt?: string;
  turnstileToken?: string;
}): Promise<{ message: string; mentorAssigned: boolean }> {
  const client = requireLiveClient();
  const { data, error } = await client.functions.invoke("student-register", {
    body: {
      ...payload,
      currentSemester: payload.currentSemester ?? 1,
    },
  });
  if (error) {
    throw new Error(
      await extractEdgeInvokeError(error, "Student registration submission failed.")
    );
  }
  const res = (data ?? {}) as { message?: string; mentorAssigned?: boolean };
  return {
    message:
      res.message ??
      "Registration submitted and queued for Mentor/Admin verification. Login unlocks once approved.",
    mentorAssigned: Boolean(res.mentorAssigned),
  };
}

export async function checkLiveStudentRegistrationStatus(payload: {
  rollNo: string;
  email: string;
  dob: string;
  turnstileToken?: string;
}): Promise<{
  found: boolean;
  status?: string;
  attemptNumber?: number;
  submittedAt?: string | null;
  reviewedAt?: string | null;
  activationPending?: boolean;
  rejectionReason?: string | null;
}> {
  const client = requireLiveClient();
  const { data, error } = await client.functions.invoke("student-registration-status", {
    body: payload,
  });
  if (error) {
    throw new Error(
      await extractEdgeInvokeError(error, "Unable to check registration status.")
    );
  }
  return (data ?? { found: false }) as any;
}

export { getSgiGradeLabel };
