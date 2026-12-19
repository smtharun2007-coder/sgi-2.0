import type { SupabaseClient } from "@supabase/supabase-js";
import {
  compareSubjectsDefaultOrder,
  validateSgiRuleInput,
  type SgiRuleValidationInput,
} from "@/domain/sgiRules";
import {
  checkSupabaseConnectivity,
  getSupabaseClient,
  type SupabaseConnectivityReport,
} from "@/lib/supabase";
import {
  mapHistoricalAcademicSnapshots,
  resolveAcademicResultState,
  type HistoricalAcademicArchiveItem,
} from "@/services/semesterWorkflowService";
import type {
  AcademicYearConfig,
  AccountLifecycleStatus,
  AdminAuditLogEntry,
  AdminManagedUser,
  InstitutionalBatchConfig,
  InstitutionalSemesterConfig,
  InstitutionalSubjectConfig,
  SgiRuleVersion,
  SystemGovernanceSettings,
  SystemHolidayItem,
} from "@/types/admin";
import type { UserRole } from "@/types/sgi";

export const SYSTEM_GOVERNANCE_SETTING_KEY = "institutional_governance";

export interface AuthenticatedAdminContext {
  client: SupabaseClient;
  adminId: string;
  adminIdentifier: string;
  adminEmail: string;
  adminName: string;
}

export interface PaginatedProfilesQuery {
  roleFilter?: "all" | UserRole;
  department?: string;
  yearLabel?: string;
  batchNo?: string;
  accountStatus?: "All" | AccountLifecycleStatus;
  search?: string;
  page: number;
  pageSize: number;
}

export interface PaginatedProfilesResult {
  rows: AdminManagedUser[];
  totalCount: number;
  roleCounts: {
    students: number;
    mentors: number;
    admins: number;
  };
}

export interface CreateAdminUserInput {
  role: UserRole;
  identifier: string;
  name: string;
  email: string;
  password: string;
  phone?: string;
  department: string;
  yearLabel?: string;
  section?: string;
  batchNo?: string;
  currentSemester?: number;
  regNo?: string;
  assignedMentorCode?: string;
}

export interface UpdateAdminUserInput {
  name?: string;
  phone?: string;
  department?: string;
  yearLabel?: string;
  section?: string;
  batchNo?: string;
  currentSemester?: number;
  regNo?: string | null;
  assignedMentorCode?: string;
  profileCompleted?: boolean;
}

export interface Student360Snapshot {
  academics: Array<{
    id: string;
    academicYearLabel: string;
    semesterNo: number;
    gpa: number | null;
    cgpa: number | null;
    finalSgi: number | null;
    sgiGrade: string | null;
    attendancePct: number | null;
    approvalStatus: string;
    isCurrent: boolean;
    isInvalidated: boolean;
    resultStatus: "VERIFIED_CURRENT" | "INVALIDATED" | "PENDING" | "RETURNED" | "NOT_CALCULATED";
    invalidatedAt: string | null;
    finalizedAt: string | null;
    historicalSnapshotCount: number;
    historicalSnapshots: HistoricalAcademicArchiveItem[];
    workflowStatus: string | null;
    reopenedCount: number;
    lastReopenedReason: string | null;
    lastReopenedAt: string | null;
  }>;
  codingProfiles: Array<{
    platform: string;
    username: string;
    syncStatus: string;
    totalSolved: number | null;
    publicRepoCount: number | null;
    lastSyncedAt: string | null;
  }>;
  sapSummary: {
    totalSubmissions: number;
    approvedCount: number;
    pendingCount: number;
    approvedPoints: number;
  };
  leapApplication: {
    enrollmentDecision: string;
    lifecycleState: string;
    willing: string;
    assignedTier: null;
    tierAvailable: boolean;
    isLocked: boolean;
    submittedAt: string | null;
  } | null;
}

export interface AcademicConfigurationBundle {
  academicYears: AcademicYearConfig[];
  batches: InstitutionalBatchConfig[];
  semesters: InstitutionalSemesterConfig[];
  subjects: InstitutionalSubjectConfig[];
  sgiRuleVersions: SgiRuleVersion[];
  summaryStats: {
    totalStudents: number;
    verifiedStudentsCount: number;
    avgSgi: number | null;
  } | null;
}

export interface ScheduledJobRunRecord {
  id: string;
  jobName: string;
  reportingKey: string | null;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  processedCount: number;
  skippedCount: number;
  errorCount: number;
  summary: string | null;
  executedAt: string;
}

export interface PublishedAnnouncementDispatchCandidate {
  id: string;
  title: string;
  categoryType: string;
  targetRole: string;
  createdAt: string;
}

export interface AdminSettingsBundle {
  settings: SystemGovernanceSettings;
  persistedInDb: boolean;
  settingsHistory: AdminAuditLogEntry[];
  jobRuns: ScheduledJobRunRecord[];
  activeBreachAlertsCount: number;
  monthlyReportsCount: number;
  publishedAnnouncements: PublishedAnnouncementDispatchCandidate[];
  connectivity: SupabaseConnectivityReport;
  telemetryWarnings: string[];
}

export interface PaginatedAuditLogsQuery {
  entityType?: "ALL" | AdminAuditLogEntry["entityType"];
  actorRole?: "ALL" | "admin" | "mentor" | "system";
  search?: string;
  page: number;
  pageSize: number;
}

export interface PaginatedAuditLogsResult {
  rows: AdminAuditLogEntry[];
  totalCount: number;
}

export const DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT: Omit<
  SystemGovernanceSettings,
  "updatedBy" | "updatedAt"
> = {
  institutionName: "TH Groups Engineering College",
  contactEmail: "sgi.support@thgroups.edu",
  contactPhone: "+91 422 260 5000",
  timezone: "Asia/Kolkata",
  holidays: [],
  sessionTimeoutMinutes: 60,
  allowStudentSignup: false,
  notifyAnnouncements: true,
  notifyApprovals: true,
  emailNotificationsEnabled: true,
  avatarMaxMb: 2,
  attachmentMaxMb: 5,
};

export const DEFAULT_SGI_RULE_DRAFT: SgiRuleValidationInput = {
  academicWeightPct: 40,
  skillsWeightPct: 20,
  projectsWeightPct: 10,
  activitiesWeightPct: 20,
  disciplineWeightPct: 10,
  cat1MaxMarks: 50,
  cat2MaxMarks: 50,
  cat3MaxMarks: 100,
  caMaxMarks: 100,
  attendanceWarningPct: 75,
  attendanceExcellentPct: 90,
  projectsEnabled: true,
  notes: "",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ASCII_IDENTIFIER_RE = /^[!-~]{1,254}$/;

function sanitizePostgrestFilterTerm(raw: string): string {
  return raw.trim().replace(/[,()\\*%]/g, " ").replace(/\s+/g, " ").trim();
}

function buildShortName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "SUB";
  if (words.length === 1) return words[0].slice(0, 6).toUpperCase();
  return words
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 6);
}

export function extractSupabaseErrorMessage(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
    return String((err as { message: string }).message);
  }
  return fallback;
}

async function extractEdgeFunctionErrorMessage(fnErr: unknown, fallback: string): Promise<string> {
  if (fnErr && typeof fnErr === "object" && "context" in fnErr) {
    const ctx = (fnErr as { context?: unknown }).context;
    if (ctx && typeof ctx === "object" && "json" in ctx && typeof (ctx as Response).json === "function") {
      try {
        const body = (await (ctx as Response).json()) as { error?: unknown; message?: unknown };
        if (typeof body?.error === "string" && body.error.trim()) return body.error.trim();
        if (typeof body?.message === "string" && body.message.trim()) return body.message.trim();
      } catch {
        // fall through to generic message
      }
    }
  }
  return extractSupabaseErrorMessage(fnErr, fallback);
}

export function formatAuditJsonValue(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.value === "string" && Object.keys(obj).length === 1) {
      return obj.value;
    }
    const entries = Object.entries(obj)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    return entries.length > 0 ? entries.join(" · ") : JSON.stringify(raw);
  }
  return JSON.stringify(raw);
}

function normalizeAuditEntityType(raw: unknown): AdminAuditLogEntry["entityType"] {
  const upper = String(raw || "SETTINGS").trim().toUpperCase();
  if (upper === "PROFILE" || upper === "PROFILES") return "USER";
  if (upper === "SYSTEM_SETTINGS") return "SETTINGS";
  if (upper === "ANNOUNCEMENTS" || upper === "ANNOUNCEMENT") return "ANNOUNCEMENT";
  const allowed: ReadonlySet<string> = new Set([
    "USER",
    "BATCH",
    "ACADEMIC_YEAR",
    "SEMESTER",
    "SUBJECT",
    "SGI_RULE",
    "ATTENDANCE",
    "SAP",
    "LEAP",
    "ANNOUNCEMENT",
    "SETTINGS",
    "PROFILE",
  ]);
  return (allowed.has(upper) ? upper : "SETTINGS") as AdminAuditLogEntry["entityType"];
}

function mapProfileRow(row: Record<string, any>): AdminManagedUser {
  return {
    id: String(row.id),
    role: row.role as UserRole,
    identifier: String(row.identifier),
    regNo: row.reg_no ? String(row.reg_no) : undefined,
    name: String(row.name),
    email: String(row.email),
    phone: String(row.phone ?? ""),
    department: String(row.department ?? ""),
    yearLabel: String(row.year_label ?? "III Year"),
    section: String(row.section ?? "A"),
    batchNo: String(row.batch_no ?? "All"),
    currentSemester: Number(row.current_semester ?? 5),
    assignedMentorCode: row.assigned_mentor_code ? String(row.assigned_mentor_code) : undefined,
    accountStatus: (row.account_status as AccountLifecycleStatus) ?? "Active",
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    profileCompleted: Boolean(row.profile_completed),
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapAcademicYearRow(row: Record<string, any>): AcademicYearConfig {
  return {
    id: String(row.id),
    label: String(row.label),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    status: row.status as AcademicYearConfig["status"],
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapBatchRow(row: Record<string, any>): InstitutionalBatchConfig {
  return {
    id: String(row.id),
    batchNo: String(row.batch_no),
    academicYearId: String(row.academic_year_id ?? ""),
    academicYearLabel: String(row.academic_year_label),
    department: String(row.department),
    yearLabel: String(row.year_label),
    section: String(row.section),
    semesterNo: Number(row.semester_no),
    assignedMentorCode: String(row.assigned_mentor_code),
    status: row.status as InstitutionalBatchConfig["status"],
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapSemesterRow(row: Record<string, any>): InstitutionalSemesterConfig {
  return {
    id: String(row.id),
    academicYearLabel: String(row.academic_year_label),
    semesterNo: Number(row.semester_no),
    department: String(row.department),
    batchNo: String(row.batch_no),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    status: row.status as InstitutionalSemesterConfig["status"],
    linkAttendanceWithSgi: Boolean(row.link_attendance_with_sgi),
    reopenCount: Number(row.reopen_count ?? 0),
    updatedBy: String(row.updated_by ?? "System"),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapSubjectRow(row: Record<string, any>): InstitutionalSubjectConfig {
  return {
    id: String(row.id),
    code: String(row.code),
    fullName: String(row.full_name),
    shortName: String(row.short_name),
    subjectType: row.subject_type as InstitutionalSubjectConfig["subjectType"],
    credits: Number(row.credits),
    isInternal:
      typeof row.is_internal === "boolean"
        ? row.is_internal
        : String(row.subject_type ?? "") !== "Lab",
    semesterNo: Number(row.semester_no),
    department: String(row.department),
    batchNo: String(row.batch_no),
    facultyName: String(row.faculty_name ?? ""),
    isActive: Boolean(row.is_active),
  };
}

function mapSgiRuleRow(row: Record<string, any>): SgiRuleVersion {
  return {
    id: String(row.id),
    versionNumber: Number(row.version_number),
    effectiveFrom: String(row.effective_from),
    academicWeightPct: Math.round(Number(row.academic_weight) * 100),
    skillsWeightPct: Math.round(Number(row.skills_weight) * 100),
    projectsWeightPct: Math.round(Number(row.projects_weight) * 100),
    activitiesWeightPct: Math.round(Number(row.activities_weight) * 100),
    disciplineWeightPct: Math.round(Number(row.discipline_weight) * 100),
    cat1MaxMarks: Number(row.cat1_max_marks),
    cat2MaxMarks: Number(row.cat2_max_marks),
    cat3MaxMarks: Number(row.cat3_max_marks),
    caMaxMarks: Number(row.ca_max_marks),
    attendanceWarningPct: Number(row.attendance_warning_pct),
    attendanceExcellentPct: Number(row.attendance_excellent_pct),
    projectsEnabled: true,
    notes: String(row.notes ?? ""),
    updatedBy: String(row.updated_by ?? ""),
    isActive: Boolean(row.is_active),
  };
}

function mapAuditLogRow(row: Record<string, any>): AdminAuditLogEntry {
  return {
    id: String(row.id),
    action: String(row.action),
    entityType: normalizeAuditEntityType(row.entity_type),
    entityId: String(row.entity_id),
    actorIdentifier: String(row.actor_identifier),
    actorRole: (row.actor_role as "admin" | "mentor" | "system") ?? "admin",
    previousValue: formatAuditJsonValue(row.previous_value),
    updatedValue: formatAuditJsonValue(row.updated_value),
    reason: row.reason ? String(row.reason) : undefined,
    createdAt: String(row.created_at),
  };
}

/**
 * Verifies an active Supabase Auth session AND confirms an Active 'admin' row exists
 * in public.profiles before running any Admin operation. Never falls back to mock/local storage.
 */
export async function requireAuthenticatedAdminClient(
  clientOverride?: SupabaseClient | null
): Promise<AuthenticatedAdminContext> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  if (!client) {
    throw new Error(
      "Supabase client is not configured. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY."
    );
  }

  const { data: sessionRes, error: sessErr } = await client.auth.getSession();
  if (sessErr) {
    throw new Error(`Unable to verify authentication session: ${sessErr.message}`);
  }
  const sessionUser = sessionRes?.session?.user;
  if (!sessionUser?.id) {
    throw new Error(
      "Live Supabase Admin session required. Local preview sessions cannot access production Admin APIs."
    );
  }

  const { data: profile, error: profErr } = await client
    .from("profiles")
    .select("id, role, identifier, name, email, account_status")
    .eq("id", sessionUser.id)
    .single();

  if (profErr || !profile) {
    throw new Error(
      profErr?.message
        ? `Unable to verify administrator profile: ${profErr.message}`
        : "Your account does not have an institutional profile in public.profiles."
    );
  }

  if (profile.role !== "admin") {
    throw new Error("Unauthorized: active Administrator role in public.profiles is required.");
  }

  if (profile.account_status !== "Active") {
    throw new Error(`Unauthorized: your Administrator account is currently ${profile.account_status}.`);
  }

  return {
    client,
    adminId: String(profile.id),
    adminIdentifier: String(profile.identifier),
    adminEmail: String(profile.email),
    adminName: String(profile.name),
  };
}

/**
 * Appends an immutable entry to public.audit_logs via SECURITY DEFINER RPC.
 * Never swallows errors — throws immediately if the audit insert is rejected.
 */
export async function requireAdminAuditLog(
  client: SupabaseClient,
  params: {
    action: string;
    entityType: AdminAuditLogEntry["entityType"];
    entityId: string;
    previousValue?: Record<string, unknown> | null;
    updatedValue?: Record<string, unknown> | null;
    reason?: string | null;
  }
): Promise<string> {
  const { data, error } = await client.rpc("admin_create_audit_log", {
    p_action: params.action,
    p_entity_type: params.entityType,
    p_entity_id: params.entityId,
    p_previous_value: params.previousValue ?? null,
    p_updated_value: params.updatedValue ?? null,
    p_reason: params.reason?.trim() ? params.reason.trim() : null,
  });

  if (error) {
    throw new Error(
      `Audit logging failed (${error.message}). Operation could not be verified as audited.`
    );
  }

  return String(data ?? "");
}

// ============================================================================
// B. ADMIN USER MANAGEMENT (public.profiles + admin-manage-users Edge Function)
// ============================================================================

export async function listProfilesPage(
  query: PaginatedProfilesQuery,
  clientOverride?: SupabaseClient | null
): Promise<PaginatedProfilesResult> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  const page = Math.max(1, Math.floor(query.page));
  const pageSize = Math.max(1, Math.min(50, Math.floor(query.pageSize)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let req = client
    .from("profiles")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .order("identifier", { ascending: true })
    .range(from, to);

  if (query.roleFilter && query.roleFilter !== "all") {
    req = req.eq("role", query.roleFilter);
  }
  if (query.department && query.department !== "All") {
    req = req.eq("department", query.department);
  }
  if (query.yearLabel && query.yearLabel !== "All") {
    req = req.eq("year_label", query.yearLabel);
  }
  if (query.batchNo && query.batchNo !== "All") {
    req = req.eq("batch_no", query.batchNo);
  }
  if (query.accountStatus && query.accountStatus !== "All") {
    req = req.eq("account_status", query.accountStatus);
  }

  const cleanSearch = sanitizePostgrestFilterTerm(query.search ?? "");
  if (cleanSearch) {
    const pattern = `%${cleanSearch}%`;
    req = req.or(
      `name.ilike.${pattern},identifier.ilike.${pattern},roll_no.ilike.${pattern},reg_no.ilike.${pattern},email.ilike.${pattern}`
    );
  }

  const [listRes, studentsCountRes, mentorsCountRes, adminsCountRes] = await Promise.all([
    req,
    client.from("profiles").select("id", { count: "exact", head: true }).eq("role", "student"),
    client.from("profiles").select("id", { count: "exact", head: true }).eq("role", "mentor"),
    client.from("profiles").select("id", { count: "exact", head: true }).eq("role", "admin"),
  ]);

  if (listRes.error) {
    throw new Error(`Unable to fetch user directory: ${listRes.error.message}`);
  }
  if (studentsCountRes.error || mentorsCountRes.error || adminsCountRes.error) {
    const err = studentsCountRes.error || mentorsCountRes.error || adminsCountRes.error;
    throw new Error(`Unable to fetch role counts: ${err?.message}`);
  }

  return {
    rows: (listRes.data ?? []).map((r) => mapProfileRow(r as Record<string, any>)),
    totalCount: Number(listRes.count ?? 0),
    roleCounts: {
      students: Number(studentsCountRes.count ?? 0),
      mentors: Number(mentorsCountRes.count ?? 0),
      admins: Number(adminsCountRes.count ?? 0),
    },
  };
}

export async function fetchUserDirectoryCatalog(
  clientOverride?: SupabaseClient | null
): Promise<{
  mentors: Array<{
    id: string;
    identifier: string;
    name: string;
    department: string;
    batchNo: string;
  }>;
  batches: InstitutionalBatchConfig[];
  academicYears: AcademicYearConfig[];
  departments: string[];
}> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const [mentorsRes, batchesRes, ayRes] = await Promise.all([
    client
      .from("profiles")
      .select("id, identifier, name, department, batch_no")
      .eq("role", "mentor")
      .eq("account_status", "Active")
      .order("identifier", { ascending: true })
      .limit(200),
    client.from("batches").select("*").order("batch_no", { ascending: true }),
    client.from("academic_years").select("*").order("start_date", { ascending: false }),
  ]);

  if (mentorsRes.error) {
    throw new Error(`Unable to load active mentors: ${mentorsRes.error.message}`);
  }
  if (batchesRes.error) {
    throw new Error(`Unable to load institutional batches: ${batchesRes.error.message}`);
  }
  if (ayRes.error) {
    throw new Error(`Unable to load academic years: ${ayRes.error.message}`);
  }

  const mentors = (mentorsRes.data ?? []).map((m) => ({
    id: String(m.id),
    identifier: String(m.identifier),
    name: String(m.name),
    department: String(m.department ?? ""),
    batchNo: String(m.batch_no ?? "All"),
  }));
  const batches = (batchesRes.data ?? []).map((b) => mapBatchRow(b as Record<string, any>));
  const academicYears = (ayRes.data ?? []).map((y) => mapAcademicYearRow(y as Record<string, any>));

  const deptSet = new Set<string>();
  mentors.forEach((m) => {
    if (m.department) deptSet.add(m.department);
  });
  batches.forEach((b) => {
    if (b.department) deptSet.add(b.department);
  });

  return {
    mentors,
    batches,
    academicYears,
    departments: Array.from(deptSet).sort(),
  };
}

async function invokeAdminManageUsers(
  action: "CREATE_USER" | "UPDATE_USER" | "SET_STATUS" | "REASSIGN_MENTOR",
  payload: Record<string, unknown>,
  reason?: string,
  clientOverride?: SupabaseClient | null
): Promise<AdminManagedUser> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  const { data, error } = await client.functions.invoke("admin-manage-users", {
    body: {
      action,
      payload,
      reason: reason?.trim() || undefined,
    },
  });

  if (error) {
    const msg = await extractEdgeFunctionErrorMessage(
      error,
      `User management operation ${action} failed.`
    );
    throw new Error(msg);
  }

  if (!data || !(data as { user?: unknown }).user) {
    const errMsg = (data as { error?: string } | null)?.error;
    throw new Error(errMsg || `Unexpected response from admin-manage-users (${action}).`);
  }

  return mapProfileRow((data as { user: Record<string, any> }).user);
}

export async function createUserAccount(
  input: CreateAdminUserInput,
  reason?: string,
  clientOverride?: SupabaseClient | null
): Promise<AdminManagedUser> {
  const cleanEmail = input.email.trim().toLowerCase();
  const cleanId = input.identifier.trim().toUpperCase();
  const cleanName = input.name.trim();
  const cleanDept = input.department.trim();

  if (!cleanId || !cleanName || !cleanDept) {
    throw new Error("Identifier, full name, and department are required.");
  }
  if (!ASCII_IDENTIFIER_RE.test(cleanId) || cleanId.includes("%")) {
    throw new Error("Identifier must not contain spaces, '%', or non-ASCII characters.");
  }
  if (!EMAIL_RE.test(cleanEmail)) {
    throw new Error("Enter a valid institutional email address.");
  }
  if (!input.password || input.password.length < 8) {
    throw new Error("Initial password must be at least 8 characters.");
  }
  const resolvedSemester = input.currentSemester ?? 1;
  if (!Number.isInteger(resolvedSemester) || resolvedSemester < 1 || resolvedSemester > 8) {
    throw new Error("Semester must be between 1 and 8.");
  }

  return invokeAdminManageUsers(
    "CREATE_USER",
    {
      role: input.role,
      identifier: cleanId,
      name: cleanName,
      email: cleanEmail,
      password: input.password,
      phone: input.phone?.trim() ?? "",
      department: cleanDept,
      year_label: input.role === "student" ? input.yearLabel?.trim() || "III Year" : "All",
      section: input.role === "student" ? input.section?.trim() || "A" : "All",
      batch_no: input.role === "admin" ? "All" : input.batchNo?.trim() || "All",
      current_semester: resolvedSemester,
      reg_no: input.role === "student" && input.regNo?.trim() ? input.regNo.trim().toUpperCase() : null,
      assigned_mentor_code:
        input.role === "student" && input.assignedMentorCode?.trim()
          ? input.assignedMentorCode.trim().toUpperCase()
          : undefined,
    },
    reason,
    clientOverride
  );
}

export async function updateUserAccount(
  targetId: string,
  updates: UpdateAdminUserInput,
  reason?: string,
  clientOverride?: SupabaseClient | null
): Promise<AdminManagedUser> {
  if (!targetId.trim()) {
    throw new Error("Target user ID is required.");
  }
  if (updates.name !== undefined && !updates.name.trim()) {
    throw new Error("Full name cannot be empty.");
  }
  if (updates.department !== undefined && !updates.department.trim()) {
    throw new Error("Department cannot be empty.");
  }
  if (
    updates.currentSemester !== undefined &&
    (!Number.isInteger(updates.currentSemester) ||
      updates.currentSemester < 1 ||
      updates.currentSemester > 8)
  ) {
    throw new Error("Semester must be between 1 and 8.");
  }

  const payload: Record<string, unknown> = { targetId: targetId.trim() };
  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.phone !== undefined) payload.phone = updates.phone.trim();
  if (updates.department !== undefined) payload.department = updates.department.trim();
  if (updates.yearLabel !== undefined) payload.year_label = updates.yearLabel.trim();
  if (updates.section !== undefined) payload.section = updates.section.trim();
  if (updates.batchNo !== undefined) payload.batch_no = updates.batchNo.trim();
  if (updates.currentSemester !== undefined) payload.current_semester = updates.currentSemester;
  if (updates.regNo !== undefined) {
    payload.reg_no = updates.regNo ? updates.regNo.trim().toUpperCase() : null;
  }
  if (updates.assignedMentorCode !== undefined) {
    payload.assigned_mentor_code = updates.assignedMentorCode.trim().toUpperCase();
  }
  if (updates.profileCompleted !== undefined) {
    payload.profile_completed = Boolean(updates.profileCompleted);
  }

  return invokeAdminManageUsers("UPDATE_USER", payload, reason, clientOverride);
}

export async function setUserAccountStatus(
  targetId: string,
  accountStatus: AccountLifecycleStatus,
  reason: string,
  clientOverride?: SupabaseClient | null
): Promise<AdminManagedUser> {
  if (!reason.trim()) {
    throw new Error("A mandatory audit reason is required for account status changes.");
  }
  return invokeAdminManageUsers(
    "SET_STATUS",
    {
      targetId: targetId.trim(),
      account_status: accountStatus,
    },
    reason.trim(),
    clientOverride
  );
}

export async function reassignStudentMentorInDb(
  studentId: string,
  mentorCode: string,
  reason: string,
  clientOverride?: SupabaseClient | null
): Promise<AdminManagedUser> {
  if (!mentorCode.trim()) {
    throw new Error("Select a valid Mentor to assign.");
  }
  return invokeAdminManageUsers(
    "REASSIGN_MENTOR",
    {
      studentId: studentId.trim(),
      mentorCode: mentorCode.trim().toUpperCase(),
    },
    reason.trim() || `Mentor reassigned to ${mentorCode.trim().toUpperCase()}`,
    clientOverride
  );
}

export async function createBatchInDb(
  input: Omit<InstitutionalBatchConfig, "id" | "createdAt" | "semesterNo"> & {
    semesterNo?: number;
  },
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalBatchConfig> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  const code = input.batchNo.trim().toUpperCase();
  const mentorCode = input.assignedMentorCode.trim().toUpperCase();
  const academicYearId = input.academicYearId?.trim();
  if (!academicYearId) {
    throw new Error("Create and select an Academic Year before creating a batch.");
  }
  if (!code) throw new Error("Batch identifier is required.");
  if (!input.department.trim()) throw new Error("Department is required.");
  if (!mentorCode) throw new Error("Assigned Mentor is required.");

  const { data: ayRow, error: ayErr } = await client
    .from("academic_years")
    .select("id, label")
    .eq("id", academicYearId)
    .maybeSingle();

  if (ayErr) {
    throw new Error(`Unable to verify Academic Year: ${ayErr.message}`);
  }
  if (!ayRow) {
    throw new Error("Referenced Academic Year does not exist. Create an Academic Year first.");
  }

  const { data: mentor, error: mentorErr } = await client
    .from("profiles")
    .select("id, identifier, account_status")
    .eq("role", "mentor")
    .eq("identifier", mentorCode)
    .maybeSingle();

  if (mentorErr) {
    throw new Error(`Unable to verify mentor "${mentorCode}": ${mentorErr.message}`);
  }
  if (!mentor || mentor.account_status !== "Active") {
    throw new Error(`Select an active registered Mentor (invalid code "${mentorCode}").`);
  }

  const resolvedSemesterNo =
    input.semesterNo !== undefined &&
    Number.isInteger(input.semesterNo) &&
    input.semesterNo >= 1 &&
    input.semesterNo <= 8
      ? input.semesterNo
      : 1;

  const { data: inserted, error: insertErr } = await client
    .from("batches")
    .insert({
      batch_no: code,
      academic_year_id: ayRow.id,
      academic_year_label: String(ayRow.label ?? input.academicYearLabel),
      department: input.department.trim(),
      year_label: input.yearLabel.trim(),
      section: input.section.trim(),
      semester_no: resolvedSemesterNo,
      assigned_mentor_code: mentor.identifier,
      status: input.status,
    })
    .select()
    .single();

  if (insertErr || !inserted) {
    throw new Error(insertErr?.message ?? "Failed to create institutional batch.");
  }

  await requireAdminAuditLog(client, {
    action: "BATCH_CREATED",
    entityType: "BATCH",
    entityId: code,
    updatedValue: {
      batch_no: code,
      academic_year: String(ayRow.label ?? input.academicYearLabel),
      department: input.department.trim(),
      year_label: input.yearLabel.trim(),
      section: input.section.trim(),
      assigned_mentor_code: mentor.identifier,
    },
    reason: "Institutional batch created",
  });

  return mapBatchRow(inserted as Record<string, any>);
}

export async function updateBatchInDb(
  batch: InstitutionalBatchConfig,
  updates: Partial<
    Pick<
      InstitutionalBatchConfig,
      | "academicYearId"
      | "academicYearLabel"
      | "department"
      | "yearLabel"
      | "section"
      | "semesterNo"
      | "assignedMentorCode"
      | "status"
    >
  > & { reason?: string },
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalBatchConfig> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  if (!batch.id?.trim()) {
    throw new Error("Target batch ID is required.");
  }

  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (updates.academicYearId !== undefined || updates.academicYearLabel !== undefined) {
    const requestedAyId = updates.academicYearId?.trim() ?? "";
    const requestedAyLabel = updates.academicYearLabel?.trim() ?? "";
    if (!requestedAyId && !requestedAyLabel) {
      throw new Error("Select a valid Academic Year to link this batch.");
    }
    const ayLookup = requestedAyId
      ? client.from("academic_years").select("id, label").eq("id", requestedAyId).maybeSingle()
      : client.from("academic_years").select("id, label").eq("label", requestedAyLabel).maybeSingle();
    const { data: ayRow, error: ayErr } = await ayLookup;
    if (ayErr) {
      throw new Error(`Unable to verify Academic Year: ${ayErr.message}`);
    }
    if (!ayRow) {
      throw new Error("Referenced Academic Year does not exist.");
    }
    payload.academic_year_id = ayRow.id;
    payload.academic_year_label = String(ayRow.label ?? requestedAyLabel);
  }

  if (updates.department !== undefined) {
    const cleanDept = updates.department.trim();
    if (!cleanDept) throw new Error("Department is required.");
    payload.department = cleanDept;
  }
  if (updates.yearLabel !== undefined) {
    const cleanYear = updates.yearLabel.trim();
    if (!cleanYear) throw new Error("Year label is required.");
    payload.year_label = cleanYear;
  }
  if (updates.section !== undefined) {
    const cleanSec = updates.section.trim();
    if (!cleanSec) throw new Error("Section is required.");
    payload.section = cleanSec;
  }
  if (updates.semesterNo !== undefined) {
    if (!Number.isInteger(updates.semesterNo) || updates.semesterNo < 1 || updates.semesterNo > 8) {
      throw new Error("Semester number must be between 1 and 8.");
    }
    payload.semester_no = updates.semesterNo;
  }
  if (updates.assignedMentorCode !== undefined) {
    const cleanMentor = updates.assignedMentorCode.trim().toUpperCase();
    if (!cleanMentor) throw new Error("Assigned Mentor is required.");
    const { data: mentor, error: mentorErr } = await client
      .from("profiles")
      .select("id, identifier, account_status")
      .eq("role", "mentor")
      .eq("identifier", cleanMentor)
      .maybeSingle();
    if (mentorErr) {
      throw new Error(`Unable to verify mentor "${cleanMentor}": ${mentorErr.message}`);
    }
    if (!mentor || mentor.account_status !== "Active") {
      throw new Error(`Select an active registered Mentor (invalid code "${cleanMentor}").`);
    }
    payload.assigned_mentor_code = mentor.identifier;
  }
  if (updates.status !== undefined) {
    payload.status = updates.status;
  }

  const { data: updated, error: updateErr } = await client
    .from("batches")
    .update(payload)
    .eq("id", batch.id)
    .select()
    .single();

  if (updateErr || !updated) {
    throw new Error(updateErr?.message ?? "Failed to update institutional batch.");
  }

  await requireAdminAuditLog(client, {
    action: "BATCH_UPDATED",
    entityType: "BATCH",
    entityId: batch.batchNo,
    previousValue: {
      academic_year_id: batch.academicYearId,
      academic_year: batch.academicYearLabel,
      department: batch.department,
      year_label: batch.yearLabel,
      section: batch.section,
      semester_no: batch.semesterNo,
      assigned_mentor_code: batch.assignedMentorCode,
      status: batch.status,
    },
    updatedValue: payload,
    reason: updates.reason?.trim() || "Institutional batch updated / linked to academic year",
  });

  return mapBatchRow(updated as Record<string, any>);
}

function parseCodingSnapshotObject(raw: unknown): Record<string, unknown> | null {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  return null;
}

function toFiniteNumberOrNull(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export async function fetchStudent360Record(
  studentId: string,
  clientOverride?: SupabaseClient | null
): Promise<Student360Snapshot> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const [acadRes, wfRes, codingRes, sapRes, leapRes] = await Promise.all([
    client
      .from("student_academics")
      .select(
        "id, academic_year_label, semester_no, gpa, cgpa, final_sgi, sgi_grade, attendance_pct, approval_status, projects_approval_status, is_current, invalidated_at, finalized_at, historical_snapshots"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: false }),
    client
      .from("student_semester_workflows")
      .select(
        "id, academic_year_label, semester_no, workflow_status, reopened_count, last_reopened_reason, last_reopened_at"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: false }),
    client
      .from("coding_profiles")
      .select("platform, username, sync_status, snapshot_data, last_successful_sync_at")
      .eq("student_id", studentId)
      .order("platform", { ascending: true }),
    client
      .from("sap_submissions")
      .select("status, awarded_points")
      .eq("student_id", studentId),
    client
      .from("leap_applications")
      .select("enrollment_decision, lifecycle_state, willing, is_locked, submitted_at")
      .eq("student_id", studentId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (acadRes.error) {
    throw new Error(`Unable to load student academic records: ${acadRes.error.message}`);
  }
  if (codingRes.error) {
    throw new Error(`Unable to load student coding profiles: ${codingRes.error.message}`);
  }
  if (sapRes.error) {
    throw new Error(`Unable to load student SAP summary: ${sapRes.error.message}`);
  }
  if (leapRes.error) {
    throw new Error(`Unable to load student LEAP status: ${leapRes.error.message}`);
  }

  const wfByTerm = new Map<string, Record<string, any>>();
  for (const wf of wfRes.error ? [] : (wfRes.data ?? [])) {
    wfByTerm.set(`${String(wf.academic_year_label)}::${Number(wf.semester_no)}`, wf);
  }

  const sapRows = sapRes.data ?? [];
  const approvedRows = sapRows.filter((r) => r.status === "APPROVED");
  const pendingRows = sapRows.filter(
    (r) => r.status === "PENDING" || r.status === "CLARIFICATION_REQUESTED"
  );

  return {
    academics: (acadRes.data ?? []).map((a) => {
      const gpaNum =
        a.gpa !== null && a.gpa !== undefined && Number.isFinite(Number(a.gpa))
          ? Number(a.gpa)
          : null;
      const cgpaNum =
        a.cgpa !== null && a.cgpa !== undefined && Number.isFinite(Number(a.cgpa))
          ? Number(a.cgpa)
          : null;
      const isCurrent = a.is_current !== false;
      const approvalStatus = String(a.approval_status ?? "DRAFT");
      const sgiGrade = a.sgi_grade ? String(a.sgi_grade) : null;
      const rawFinalSgi =
        a.final_sgi !== null && a.final_sgi !== undefined && Number.isFinite(Number(a.final_sgi))
          ? Number(a.final_sgi)
          : null;
      const resolvedState = resolveAcademicResultState({
        finalSgi: rawFinalSgi,
        sgiGrade,
        approvalStatus,
        projectsApprovalStatus: a.projects_approval_status
          ? String(a.projects_approval_status)
          : null,
        isCurrent,
        invalidatedAt: a.invalidated_at ? String(a.invalidated_at) : null,
      });
      const attendanceNum =
        a.attendance_pct !== null && a.attendance_pct !== undefined
          ? Number(a.attendance_pct)
          : null;
      const snapshots = mapHistoricalAcademicSnapshots(a.historical_snapshots);
      const wfMatch = wfByTerm.get(`${String(a.academic_year_label)}::${Number(a.semester_no)}`);
      return {
        id: String(a.id),
        academicYearLabel: String(a.academic_year_label),
        semesterNo: Number(a.semester_no),
        gpa: gpaNum,
        cgpa: cgpaNum,
        finalSgi: resolvedState.verifiedSgi,
        sgiGrade,
        attendancePct:
          attendanceNum !== null && Number.isFinite(attendanceNum) ? attendanceNum : null,
        approvalStatus,
        isCurrent,
        isInvalidated: resolvedState.kind === "INVALIDATED",
        resultStatus: resolvedState.kind,
        invalidatedAt: a.invalidated_at ? String(a.invalidated_at) : null,
        finalizedAt: a.finalized_at ? String(a.finalized_at) : null,
        historicalSnapshotCount: snapshots.length,
        historicalSnapshots: snapshots,
        workflowStatus: wfMatch?.workflow_status ? String(wfMatch.workflow_status) : null,
        reopenedCount: Number(wfMatch?.reopened_count ?? 0),
        lastReopenedReason: wfMatch?.last_reopened_reason ? String(wfMatch.last_reopened_reason) : null,
        lastReopenedAt: wfMatch?.last_reopened_at ? String(wfMatch.last_reopened_at) : null,
      };
    }),
    codingProfiles: (codingRes.data ?? []).map((c) => {
      const snap = parseCodingSnapshotObject(c.snapshot_data);
      return {
        platform: String(c.platform),
        username: String(c.username),
        syncStatus: String(c.sync_status),
        totalSolved: toFiniteNumberOrNull(snap?.totalSolved),
        publicRepoCount: toFiniteNumberOrNull(snap?.publicRepoCount),
        lastSyncedAt: c.last_successful_sync_at ? String(c.last_successful_sync_at) : null,
      };
    }),
    sapSummary: {
      totalSubmissions: sapRows.length,
      approvedCount: approvedRows.length,
      pendingCount: pendingRows.length,
      approvedPoints: approvedRows.reduce((sum, r) => {
        const pts = Number(r.awarded_points ?? 0);
        return sum + (Number.isFinite(pts) ? pts : 0);
      }, 0),
    },
    leapApplication: leapRes.data
      ? {
          enrollmentDecision: String(leapRes.data.enrollment_decision ?? "PENDING"),
          lifecycleState: String(leapRes.data.lifecycle_state ?? "DRAFT"),
          willing: String(leapRes.data.willing ?? "NO"),
          assignedTier: null,
          tierAvailable: false,
          isLocked: Boolean(leapRes.data.is_locked),
          submittedAt: leapRes.data.submitted_at ? String(leapRes.data.submitted_at) : null,
        }
      : null,
  };
}

// ============================================================================
// D. ADMIN ACADEMIC CONFIGURATION (academic_years, batches, semesters, subjects, sgi_rule_versions)
// ============================================================================

export async function fetchAcademicConfiguration(
  clientOverride?: SupabaseClient | null
): Promise<AcademicConfigurationBundle> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const [ayRes, batchRes, semRes, subRes, ruleRes, summaryRes] = await Promise.all([
    client.from("academic_years").select("*").order("start_date", { ascending: false }),
    client.from("batches").select("*").order("batch_no", { ascending: true }),
    client
      .from("semesters")
      .select("*")
      .order("academic_year_label", { ascending: false })
      .order("semester_no", { ascending: true }),
    client
      .from("subjects")
      .select("*")
      .order("semester_no", { ascending: true })
      .order("code", { ascending: true }),
    client
      .from("sgi_rule_versions")
      .select("*")
      .order("version_number", { ascending: false }),
    client.rpc("get_admin_dashboard_summary"),
  ]);

  if (ayRes.error) throw new Error(`Failed to load academic years: ${ayRes.error.message}`);
  if (batchRes.error) throw new Error(`Failed to load batches: ${batchRes.error.message}`);
  if (semRes.error) throw new Error(`Failed to load semesters: ${semRes.error.message}`);
  if (subRes.error) throw new Error(`Failed to load subjects: ${subRes.error.message}`);
  if (ruleRes.error) throw new Error(`Failed to load SGI rule versions: ${ruleRes.error.message}`);

  let summaryStats: AcademicConfigurationBundle["summaryStats"] = null;
  if (!summaryRes.error && summaryRes.data && typeof summaryRes.data === "object") {
    const raw = summaryRes.data as {
      totalStudents?: unknown;
      verifiedStudentsCount?: unknown;
      avgSgi?: unknown;
    };
    const parsedAvg =
      raw.avgSgi !== null &&
      raw.avgSgi !== undefined &&
      Number.isFinite(Number(raw.avgSgi))
        ? Number(raw.avgSgi)
        : null;
    summaryStats = {
      totalStudents: Number(raw.totalStudents ?? 0),
      verifiedStudentsCount: Number(
        raw.verifiedStudentsCount ?? (parsedAvg !== null ? 1 : 0)
      ),
      avgSgi: parsedAvg,
    };
  }

  return {
    academicYears: (ayRes.data ?? []).map((y) => mapAcademicYearRow(y as Record<string, any>)),
    batches: (batchRes.data ?? []).map((b) => mapBatchRow(b as Record<string, any>)),
    semesters: (semRes.data ?? []).map((s) => mapSemesterRow(s as Record<string, any>)),
    subjects: (subRes.data ?? [])
      .map((s) => mapSubjectRow(s as Record<string, any>))
      .sort((a, b) => a.semesterNo - b.semesterNo || compareSubjectsDefaultOrder(a, b)),
    sgiRuleVersions: (ruleRes.data ?? []).map((r) => mapSgiRuleRow(r as Record<string, any>)),
    summaryStats,
  };
}

export async function createAcademicYearInDb(
  input: { label: string; startDate: string; endDate: string; status: AcademicYearConfig["status"] },
  clientOverride?: SupabaseClient | null
): Promise<AcademicYearConfig> {
  const { client, adminId } = await requireAuthenticatedAdminClient(clientOverride);
  const label = input.label.trim();
  if (!label) throw new Error("Academic year label is required.");
  if (!input.startDate || !input.endDate || input.endDate <= input.startDate) {
    throw new Error("End date must be strictly after start date.");
  }

  const { data: inserted, error } = await client
    .from("academic_years")
    .insert({
      label,
      start_date: input.startDate,
      end_date: input.endDate,
      status: input.status,
      created_by: adminId,
    })
    .select()
    .single();

  if (error || !inserted) {
    throw new Error(error?.message ?? "Failed to create academic year.");
  }

  await requireAdminAuditLog(client, {
    action: "ACADEMIC_YEAR_CREATED",
    entityType: "ACADEMIC_YEAR",
    entityId: label,
    updatedValue: { start_date: input.startDate, end_date: input.endDate, status: input.status },
    reason: "Created institutional academic year",
  });

  return mapAcademicYearRow(inserted as Record<string, any>);
}

export async function updateAcademicYearStatusInDb(
  year: AcademicYearConfig,
  nextStatus: AcademicYearConfig["status"],
  reason = "Academic year lifecycle updated",
  clientOverride?: SupabaseClient | null
): Promise<AcademicYearConfig> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const { data: updated, error } = await client
    .from("academic_years")
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq("id", year.id)
    .select()
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to update academic year status.");
  }

  await requireAdminAuditLog(client, {
    action: "ACADEMIC_YEAR_STATUS_CHANGED",
    entityType: "ACADEMIC_YEAR",
    entityId: year.label,
    previousValue: { status: year.status },
    updatedValue: { status: nextStatus },
    reason,
  });

  return mapAcademicYearRow(updated as Record<string, any>);
}

export async function createSemesterInDb(
  input: {
    academicYearId?: string | null;
    academicYearLabel?: string;
    semesterNo: number;
    department?: string;
    batchNo: string;
    startDate?: string;
    endDate?: string;
    status: InstitutionalSemesterConfig["status"];
    linkAttendanceWithSgi?: boolean;
  },
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalSemesterConfig> {
  const { client, adminIdentifier } = await requireAuthenticatedAdminClient(clientOverride);
  const batchClean = input.batchNo.trim().toUpperCase();
  if (!batchClean || batchClean === "ALL") {
    throw new Error("Select a valid Batch before provisioning a semester.");
  }
  if (!Number.isInteger(input.semesterNo) || input.semesterNo < 1 || input.semesterNo > 8) {
    throw new Error("Semester number must be between 1 and 8.");
  }

  const { data: batchRow, error: batchErr } = await client
    .from("batches")
    .select("id, batch_no, academic_year_id, academic_year_label, department")
    .eq("batch_no", batchClean)
    .maybeSingle();

  if (batchErr) {
    throw new Error(`Unable to verify Batch "${batchClean}": ${batchErr.message}`);
  }
  if (!batchRow) {
    throw new Error(
      `Batch "${batchClean}" does not exist. Create an Academic Year and Batch before creating a semester.`
    );
  }

  const explicitAyId = input.academicYearId?.trim() ?? "";
  const explicitAyLabel = input.academicYearLabel?.trim() ?? "";
  const targetAyId = explicitAyId || (explicitAyLabel ? "" : String(batchRow.academic_year_id ?? "").trim());
  const targetAyLabel = explicitAyLabel || String(batchRow.academic_year_label ?? "").trim();

  const ayQuery = targetAyId
    ? client.from("academic_years").select("id, label, start_date, end_date").eq("id", targetAyId).maybeSingle()
    : client
        .from("academic_years")
        .select("id, label, start_date, end_date")
        .eq("label", targetAyLabel)
        .maybeSingle();

  const { data: ayRow, error: ayErr } = await ayQuery;
  if (ayErr) {
    throw new Error(`Unable to fetch Academic Year dates: ${ayErr.message}`);
  }
  if (!ayRow) {
    throw new Error("Linked Academic Year for this batch was not found. Create the Academic Year first.");
  }

  const resolvedStartDate = input.startDate?.trim() || String(ayRow.start_date ?? "");
  const resolvedEndDate = input.endDate?.trim() || String(ayRow.end_date ?? "");
  const resolvedDepartment = input.department?.trim() || String(batchRow.department ?? "");
  const resolvedAyLabel = String(ayRow.label ?? batchRow.academic_year_label ?? input.academicYearLabel ?? "");

  if (!resolvedDepartment) {
    throw new Error("Department is required.");
  }
  if (!resolvedStartDate || !resolvedEndDate || resolvedEndDate <= resolvedStartDate) {
    throw new Error("Semester end date must be strictly after start date.");
  }

  const { data: inserted, error } = await client
    .from("semesters")
    .insert({
      academic_year_id: ayRow.id,
      academic_year_label: resolvedAyLabel,
      semester_no: input.semesterNo,
      department: resolvedDepartment,
      batch_no: batchClean,
      start_date: resolvedStartDate,
      end_date: resolvedEndDate,
      status: input.status,
      link_attendance_with_sgi: Boolean(input.linkAttendanceWithSgi),
      reopen_count: 0,
      updated_by: adminIdentifier,
    })
    .select()
    .single();

  if (error || !inserted) {
    throw new Error(error?.message ?? "Failed to provision institutional semester.");
  }

  await requireAdminAuditLog(client, {
    action: "SEMESTER_CREATED",
    entityType: "SEMESTER",
    entityId: `${batchClean}-SEM${input.semesterNo}`,
    updatedValue: {
      academic_year: resolvedAyLabel,
      department: resolvedDepartment,
      start_date: resolvedStartDate,
      end_date: resolvedEndDate,
      status: input.status,
      link_attendance_with_sgi: Boolean(input.linkAttendanceWithSgi),
    },
    reason: "Provisioned institutional semester",
  });

  return mapSemesterRow(inserted as Record<string, any>);
}

export async function updateSemesterStatusInDb(
  semester: InstitutionalSemesterConfig,
  nextStatus: InstitutionalSemesterConfig["status"],
  reason: string,
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalSemesterConfig> {
  if (!reason.trim()) {
    throw new Error("Provide a mandatory audit reason to change semester status.");
  }
  const { client, adminIdentifier } = await requireAuthenticatedAdminClient(clientOverride);
  const isReopen = semester.status !== "OPEN" && nextStatus === "OPEN";
  const nextReopenCount = isReopen ? semester.reopenCount + 1 : semester.reopenCount;

  const { data: updated, error } = await client
    .from("semesters")
    .update({
      status: nextStatus,
      reopen_count: nextReopenCount,
      updated_by: adminIdentifier,
      updated_at: new Date().toISOString(),
    })
    .eq("id", semester.id)
    .select()
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to update semester status.");
  }

  await requireAdminAuditLog(client, {
    action: isReopen ? "SEMESTER_REOPENED" : `SEMESTER_${nextStatus}`,
    entityType: "SEMESTER",
    entityId: `${semester.batchNo}-SEM${semester.semesterNo}`,
    previousValue: { status: semester.status, reopen_count: semester.reopenCount },
    updatedValue: { status: nextStatus, reopen_count: nextReopenCount },
    reason: reason.trim(),
  });

  return mapSemesterRow(updated as Record<string, any>);
}

export async function updateSemesterAttendanceLinkInDb(
  semester: InstitutionalSemesterConfig,
  linkAttendanceWithSgi: boolean,
  reason: string,
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalSemesterConfig> {
  if (!reason.trim()) {
    throw new Error("Provide a mandatory audit reason to update SGI attendance linking.");
  }
  const { client, adminIdentifier } = await requireAuthenticatedAdminClient(clientOverride);
  const { data: updated, error } = await client
    .from("semesters")
    .update({
      link_attendance_with_sgi: linkAttendanceWithSgi,
      updated_by: adminIdentifier,
      updated_at: new Date().toISOString(),
    })
    .eq("id", semester.id)
    .select()
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to update semester attendance-SGI link.");
  }

  await requireAdminAuditLog(client, {
    action: "SEMESTER_ATTENDANCE_LINK_UPDATED",
    entityType: "SEMESTER",
    entityId: `${semester.batchNo}-SEM${semester.semesterNo}`,
    previousValue: { link_attendance_with_sgi: Boolean(semester.linkAttendanceWithSgi) },
    updatedValue: { link_attendance_with_sgi: linkAttendanceWithSgi },
    reason: reason.trim(),
  });

  return mapSemesterRow(updated as Record<string, any>);
}

export async function createSubjectInDb(
  input: Omit<InstitutionalSubjectConfig, "id" | "isInternal"> & { isInternal?: boolean },
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalSubjectConfig> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  const code = input.code.trim().toUpperCase();
  const fullName = input.fullName.trim();
  const shortName = input.shortName.trim() || buildShortName(fullName);
  const dept = input.department.trim();
  const batch = input.batchNo.trim().toUpperCase();
  const isInternal =
    typeof input.isInternal === "boolean" ? input.isInternal : input.subjectType !== "Lab";

  if (!code || !fullName) throw new Error("Subject code and full name are required.");
  if (!dept || !batch) throw new Error("Department and batch number are required.");
  if (!Number.isInteger(input.credits) || input.credits < 0 || input.credits > 10) {
    throw new Error("Subject credits must be an integer between 0 and 10.");
  }
  if (!Number.isInteger(input.semesterNo) || input.semesterNo < 1 || input.semesterNo > 8) {
    throw new Error("Semester must be between 1 and 8.");
  }

  const { data: inserted, error } = await client
    .from("subjects")
    .insert({
      code,
      full_name: fullName,
      short_name: shortName,
      subject_type: input.subjectType,
      credits: input.credits,
      is_internal: isInternal,
      semester_no: input.semesterNo,
      department: dept,
      batch_no: batch,
      faculty_name: input.facultyName.trim(),
      is_active: input.isActive,
    })
    .select()
    .single();

  if (error || !inserted) {
    throw new Error(error?.message ?? "Failed to create subject.");
  }

  await requireAdminAuditLog(client, {
    action: "SUBJECT_CREATED",
    entityType: "SUBJECT",
    entityId: code,
    updatedValue: {
      full_name: fullName,
      semester_no: input.semesterNo,
      credits: input.credits,
      is_internal: isInternal,
      batch_no: batch,
    },
    reason: "Created institutional subject",
  });

  return mapSubjectRow(inserted as Record<string, any>);
}

export async function updateSubjectInDb(
  previous: InstitutionalSubjectConfig,
  patch: Partial<Omit<InstitutionalSubjectConfig, "id">>,
  clientOverride?: SupabaseClient | null
): Promise<InstitutionalSubjectConfig> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const nextCode = (patch.code ?? previous.code).trim().toUpperCase();
  const nextFullName = (patch.fullName ?? previous.fullName).trim();
  const nextShortName = (patch.shortName ?? previous.shortName).trim() || buildShortName(nextFullName);
  const nextCredits = patch.credits ?? previous.credits;
  const nextSem = patch.semesterNo ?? previous.semesterNo;
  const nextActive = patch.isActive ?? previous.isActive;
  const nextIsInternal = patch.isInternal ?? previous.isInternal;

  if (!nextCode || !nextFullName) {
    throw new Error("Subject code and full name are required.");
  }
  if (!Number.isInteger(nextCredits) || nextCredits < 0 || nextCredits > 10) {
    throw new Error("Subject credits must be an integer between 0 and 10.");
  }
  if (!Number.isInteger(nextSem) || nextSem < 1 || nextSem > 8) {
    throw new Error("Semester must be between 1 and 8.");
  }

  const { data: updated, error } = await client
    .from("subjects")
    .update({
      code: nextCode,
      full_name: nextFullName,
      short_name: nextShortName,
      subject_type: patch.subjectType ?? previous.subjectType,
      credits: nextCredits,
      is_internal: nextIsInternal,
      semester_no: nextSem,
      department: (patch.department ?? previous.department).trim(),
      batch_no: (patch.batchNo ?? previous.batchNo).trim().toUpperCase(),
      faculty_name: (patch.facultyName ?? previous.facultyName).trim(),
      is_active: nextActive,
      updated_at: new Date().toISOString(),
    })
    .eq("id", previous.id)
    .select()
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to update subject.");
  }

  await requireAdminAuditLog(client, {
    action: "SUBJECT_UPDATED",
    entityType: "SUBJECT",
    entityId: nextCode,
    previousValue: {
      full_name: previous.fullName,
      credits: previous.credits,
      is_active: previous.isActive,
    },
    updatedValue: {
      full_name: nextFullName,
      credits: nextCredits,
      is_active: nextActive,
    },
    reason: "Updated institutional subject",
  });

  return mapSubjectRow(updated as Record<string, any>);
}

export async function publishSgiRuleVersionInDb(
  input: SgiRuleValidationInput,
  currentVersions: SgiRuleVersion[],
  clientOverride?: SupabaseClient | null
): Promise<SgiRuleVersion> {
  validateSgiRuleInput(input);
  if (!input.notes.trim()) {
    throw new Error("Provide a mandatory governance note explaining this SGI rule version.");
  }

  const academicWeight = Number((input.academicWeightPct / 100).toFixed(2));
  const skillsWeight = Number((input.skillsWeightPct / 100).toFixed(2));
  const projectsWeight = Number((input.projectsWeightPct / 100).toFixed(2));
  const activitiesWeight = Number((input.activitiesWeightPct / 100).toFixed(2));
  const disciplineWeight = Number((input.disciplineWeightPct / 100).toFixed(2));
  const weightSum =
    academicWeight + skillsWeight + projectsWeight + activitiesWeight + disciplineWeight;
  if (Math.abs(weightSum - 1.0) > 0.0001) {
    throw new Error(
      "Each pillar weight must convert cleanly to 2-decimal weights summing to 1.00 (use whole integer percentages totaling 100%)."
    );
  }

  const { client, adminIdentifier } = await requireAuthenticatedAdminClient(clientOverride);
  const { data: rpcRule, error: rpcErr } = await client.rpc("admin_publish_sgi_rule_version", {
    p_cat1_max: input.cat1MaxMarks,
    p_cat2_max: input.cat2MaxMarks,
    p_cat3_max: input.cat3MaxMarks,
    p_ca_max: input.caMaxMarks,
    p_att_warning: input.attendanceWarningPct,
    p_att_excellent: input.attendanceExcellentPct,
    p_notes: input.notes.trim(),
  });
  if (rpcErr) {
    throw new Error(rpcErr.message);
  }
  if (rpcRule && typeof rpcRule === "object" && "version_number" in rpcRule) {
    return mapSgiRuleRow(rpcRule as Record<string, any>);
  }
  if (!clientOverride) {
    throw new Error("Atomic SGI rule publish RPC did not return a published rule version.");
  }

  const prevActive = currentVersions.find((v) => v.isActive);
  const nextVersionNumber =
    currentVersions.reduce((max, r) => Math.max(max, r.versionNumber), 0) + 1;

  // Archive prior active version(s)
  const { error: deactivateErr } = await client
    .from("sgi_rule_versions")
    .update({ is_active: false })
    .eq("is_active", true);

  if (deactivateErr) {
    throw new Error(`Failed to archive previous SGI rule version: ${deactivateErr.message}`);
  }

  const { data: inserted, error: insertErr } = await client
    .from("sgi_rule_versions")
    .insert({
      version_number: nextVersionNumber,
      academic_weight: academicWeight,
      skills_weight: skillsWeight,
      projects_weight: projectsWeight,
      activities_weight: activitiesWeight,
      discipline_weight: disciplineWeight,
      cat1_max_marks: input.cat1MaxMarks,
      cat2_max_marks: input.cat2MaxMarks,
      cat3_max_marks: input.cat3MaxMarks,
      ca_max_marks: input.caMaxMarks,
      attendance_warning_pct: input.attendanceWarningPct,
      attendance_excellent_pct: input.attendanceExcellentPct,
      projects_enabled: input.projectsEnabled,
      notes: input.notes.trim(),
      updated_by: adminIdentifier,
      is_active: true,
    })
    .select()
    .single();

  if (insertErr || !inserted) {
    // Restore previous active row on insert failure if one existed
    if (prevActive) {
      await client.from("sgi_rule_versions").update({ is_active: true }).eq("id", prevActive.id);
    }
    throw new Error(insertErr?.message ?? "Failed to publish new SGI rule version.");
  }

  await requireAdminAuditLog(client, {
    action: "SGI_RULE_VERSION_PUBLISHED",
    entityType: "SGI_RULE",
    entityId: `v${nextVersionNumber}`,
    previousValue: prevActive
      ? {
          version_number: prevActive.versionNumber,
          weights: `${prevActive.academicWeightPct}/${prevActive.skillsWeightPct}/${prevActive.projectsWeightPct}/${prevActive.activitiesWeightPct}/${prevActive.disciplineWeightPct}`,
        }
      : null,
    updatedValue: {
      version_number: nextVersionNumber,
      weights: `${input.academicWeightPct}/${input.skillsWeightPct}/${input.projectsWeightPct}/${input.activitiesWeightPct}/${input.disciplineWeightPct}`,
      attendance_warning_pct: input.attendanceWarningPct,
      attendance_excellent_pct: input.attendanceExcellentPct,
      projects_enabled: input.projectsEnabled,
    },
    reason: input.notes.trim(),
  });

  return mapSgiRuleRow(inserted as Record<string, any>);
}

// ============================================================================
// E. ADMIN SYSTEM SETTINGS & MONITORING INFRASTRUCTURE
// ============================================================================

export async function fetchAdminSettingsBundle(
  clientOverride?: SupabaseClient | null
): Promise<AdminSettingsBundle> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);

  const settleQuery = async <T extends { error?: { message?: string } | null }>(
    promise: PromiseLike<T>,
    label: string
  ): Promise<{ result: T | null; warning: string | null }> => {
    try {
      const result = await promise;
      if (result?.error) {
        return {
          result: null,
          warning: `${label}: ${result.error.message || "query failed"}`,
        };
      }
      return { result, warning: null };
    } catch (err) {
      return {
        result: null,
        warning: `${label}: ${err instanceof Error ? err.message : "query threw an error"}`,
      };
    }
  };

  const [
    settingRes,
    historyOutcome,
    jobRunsOutcome,
    breachCountOutcome,
    reportCountOutcome,
    annOutcome,
    connectivity,
  ] = await Promise.all([
    client
      .from("system_settings")
      .select("*")
      .eq("setting_key", SYSTEM_GOVERNANCE_SETTING_KEY)
      .maybeSingle(),
    settleQuery(
      client
        .from("audit_logs")
        .select("*")
        .in("entity_type", ["SETTINGS", "settings", "SYSTEM_SETTINGS", "system_settings"])
        .order("created_at", { ascending: false })
        .limit(25),
      "Settings change history unavailable"
    ),
    settleQuery(
      client
        .from("scheduled_job_runs")
        .select("*")
        .order("executed_at", { ascending: false })
        .limit(15),
      "Scheduled job run telemetry unavailable"
    ),
    settleQuery(
      client
        .from("attendance_threshold_alerts")
        .select("id", { count: "exact", head: true })
        .eq("is_active_breach", true),
      "Attendance breach alert count unavailable"
    ),
    settleQuery(
      client
        .from("monthly_attendance_reports")
        .select("id", { count: "exact", head: true }),
      "Monthly attendance report count unavailable"
    ),
    settleQuery(
      client
        .from("announcements")
        .select("id, title, category_type, target_role, created_at")
        .eq("status", "PUBLISHED")
        .order("created_at", { ascending: false })
        .limit(10),
      "Published announcements list unavailable"
    ),
    checkSupabaseConnectivity(client),
  ]);

  if (settingRes.error) {
    throw new Error(`Unable to fetch system settings: ${settingRes.error.message}`);
  }

  const telemetryWarnings = [
    historyOutcome.warning,
    jobRunsOutcome.warning,
    breachCountOutcome.warning,
    reportCountOutcome.warning,
    annOutcome.warning,
  ].filter((msg): msg is string => Boolean(msg));

  const historyRes = historyOutcome.result;
  const jobRunsRes = jobRunsOutcome.result;
  const breachCountRes = breachCountOutcome.result;
  const reportCountRes = reportCountOutcome.result;
  const annRes = annOutcome.result;

  const row = settingRes.data as Record<string, any> | null;
  const rawValObj =
    row?.setting_value && typeof row.setting_value === "object" && !Array.isArray(row.setting_value)
      ? { ...(row.setting_value as Record<string, unknown>) }
      : {};
  const rawVal = rawValObj as Partial<
    Omit<SystemGovernanceSettings, "updatedBy" | "updatedAt">
  >;

  const holidays: SystemHolidayItem[] = Array.isArray(rawVal.holidays)
    ? rawVal.holidays.map((h, i) => ({
        id: String((h as SystemHolidayItem).id ?? `HOL-${i}`),
        date: String((h as SystemHolidayItem).date ?? ""),
        name: String((h as SystemHolidayItem).name ?? ""),
      }))
    : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.holidays;

  const requireMentorApprovalForRegistration =
    typeof rawVal.requireMentorApprovalForRegistration === "boolean"
      ? rawVal.requireMentorApprovalForRegistration
      : true;
  const requireTurnstileForRegistration =
    typeof rawVal.requireTurnstileForRegistration === "boolean"
      ? rawVal.requireTurnstileForRegistration
      : true;

  const settings: SystemGovernanceSettings = {
    institutionName: rawVal.institutionName ?? DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.institutionName,
    contactEmail: rawVal.contactEmail ?? DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.contactEmail,
    contactPhone: rawVal.contactPhone ?? DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.contactPhone,
    timezone: rawVal.timezone ?? DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.timezone,
    holidays,
    sessionTimeoutMinutes:
      typeof rawVal.sessionTimeoutMinutes === "number"
        ? rawVal.sessionTimeoutMinutes
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.sessionTimeoutMinutes,
    allowStudentSignup:
      typeof rawVal.allowStudentSignup === "boolean"
        ? rawVal.allowStudentSignup
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.allowStudentSignup,
    requireMentorApprovalForRegistration,
    requireTurnstileForRegistration,
    preservedGovernanceKeys: rawValObj,
    notifyAnnouncements:
      typeof rawVal.notifyAnnouncements === "boolean"
        ? rawVal.notifyAnnouncements
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.notifyAnnouncements,
    notifyApprovals:
      typeof rawVal.notifyApprovals === "boolean"
        ? rawVal.notifyApprovals
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.notifyApprovals,
    emailNotificationsEnabled:
      typeof rawVal.emailNotificationsEnabled === "boolean"
        ? rawVal.emailNotificationsEnabled
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.emailNotificationsEnabled,
    avatarMaxMb:
      typeof rawVal.avatarMaxMb === "number"
        ? rawVal.avatarMaxMb
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.avatarMaxMb,
    attachmentMaxMb:
      typeof rawVal.attachmentMaxMb === "number"
        ? rawVal.attachmentMaxMb
        : DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.attachmentMaxMb,
    updatedBy: row ? String(row.updated_by) : "Not yet persisted",
    updatedAt: row ? String(row.updated_at) : new Date().toISOString(),
  };

  return {
    settings,
    persistedInDb: Boolean(row),
    settingsHistory: (historyRes?.data ?? []).map((h) => mapAuditLogRow(h as Record<string, any>)),
    jobRuns: (jobRunsRes?.data ?? []).map((j) => ({
      id: String(j.id),
      jobName: String(j.job_name),
      reportingKey: j.reporting_key ? String(j.reporting_key) : null,
      status: j.status as "SUCCESS" | "PARTIAL" | "FAILED",
      processedCount: Number(j.processed_count ?? 0),
      skippedCount: Number(j.skipped_count ?? 0),
      errorCount: Number(j.error_count ?? 0),
      summary: j.summary ? String(j.summary) : null,
      executedAt: String(j.executed_at),
    })),
    activeBreachAlertsCount: Number(breachCountRes?.count ?? 0),
    monthlyReportsCount: Number(reportCountRes?.count ?? 0),
    publishedAnnouncements: (annRes?.data ?? []).map((a) => ({
      id: String(a.id),
      title: String(a.title),
      categoryType: String(a.category_type),
      targetRole: String(a.target_role ?? "All"),
      createdAt: String(a.created_at),
    })),
    connectivity,
    telemetryWarnings,
  };
}

export async function saveSystemGovernanceSettingsInDb(
  nextDraft: Omit<SystemGovernanceSettings, "updatedBy" | "updatedAt">,
  previous: SystemGovernanceSettings,
  reason: string,
  clientOverride?: SupabaseClient | null
): Promise<SystemGovernanceSettings> {
  if (!reason.trim()) {
    throw new Error("Provide a mandatory audit reason for modifying system settings.");
  }
  if (!nextDraft.institutionName.trim()) {
    throw new Error("Institution name is required.");
  }
  if (!EMAIL_RE.test(nextDraft.contactEmail.trim())) {
    throw new Error("Valid governance contact email is required.");
  }
  if (nextDraft.sessionTimeoutMinutes < 10 || nextDraft.sessionTimeoutMinutes > 480) {
    throw new Error("Session timeout must be between 10 and 480 minutes.");
  }
  if (nextDraft.avatarMaxMb < 1 || nextDraft.avatarMaxMb > 10) {
    throw new Error("Avatar upload limit must be between 1 and 10 MB.");
  }
  if (nextDraft.attachmentMaxMb < 1 || nextDraft.attachmentMaxMb > 25) {
    throw new Error("Attachment upload limit must be between 1 and 25 MB.");
  }

  const { client, adminIdentifier } = await requireAuthenticatedAdminClient(clientOverride);
  const nowIso = new Date().toISOString();

  const {
    updatedBy: _ignoredUpdatedBy,
    updatedAt: _ignoredUpdatedAt,
    preservedGovernanceKeys: _ignoredPreservedKeys,
    ...preservedBase
  } = (
    previous.preservedGovernanceKeys &&
    typeof previous.preservedGovernanceKeys === "object" &&
    !Array.isArray(previous.preservedGovernanceKeys)
      ? previous.preservedGovernanceKeys
      : {}
  ) as Record<string, unknown>;

  const preservedMentorApproval =
    typeof nextDraft.requireMentorApprovalForRegistration === "boolean"
      ? nextDraft.requireMentorApprovalForRegistration
      : typeof preservedBase.requireMentorApprovalForRegistration === "boolean"
        ? preservedBase.requireMentorApprovalForRegistration
        : typeof previous.requireMentorApprovalForRegistration === "boolean"
          ? previous.requireMentorApprovalForRegistration
          : true;

  const preservedTurnstile =
    typeof nextDraft.requireTurnstileForRegistration === "boolean"
      ? nextDraft.requireTurnstileForRegistration
      : typeof preservedBase.requireTurnstileForRegistration === "boolean"
        ? preservedBase.requireTurnstileForRegistration
        : typeof previous.requireTurnstileForRegistration === "boolean"
          ? previous.requireTurnstileForRegistration
          : true;

  const cleanValue = {
    ...preservedBase,
    institutionName: nextDraft.institutionName.trim(),
    contactEmail: nextDraft.contactEmail.trim(),
    contactPhone: nextDraft.contactPhone.trim(),
    timezone: nextDraft.timezone.trim() || "Asia/Kolkata",
    holidays: nextDraft.holidays,
    sessionTimeoutMinutes: nextDraft.sessionTimeoutMinutes,
    allowStudentSignup: Boolean(nextDraft.allowStudentSignup),
    requireMentorApprovalForRegistration: preservedMentorApproval,
    requireTurnstileForRegistration: preservedTurnstile,
    notifyAnnouncements: true,
    notifyApprovals: true,
    emailNotificationsEnabled: Boolean(nextDraft.emailNotificationsEnabled),
    avatarMaxMb: nextDraft.avatarMaxMb,
    attachmentMaxMb: nextDraft.attachmentMaxMb,
  };

  const { data: rpcSetting, error: rpcSettingErr } = await client.rpc(
    "admin_upsert_system_setting",
    {
      p_setting_key: SYSTEM_GOVERNANCE_SETTING_KEY,
      p_category: "GOVERNANCE",
      p_setting_value: cleanValue,
      p_reason: reason.trim(),
    }
  );
  if (rpcSettingErr) {
    throw new Error(rpcSettingErr.message);
  }
  if (rpcSetting && typeof rpcSetting === "object" && "setting_key" in rpcSetting) {
    return {
      ...cleanValue,
      preservedGovernanceKeys: cleanValue,
      updatedBy: String((rpcSetting as Record<string, any>).updated_by ?? adminIdentifier),
      updatedAt: String((rpcSetting as Record<string, any>).updated_at ?? nowIso),
    };
  }
  if (!clientOverride) {
    throw new Error("Atomic system settings save RPC did not return the persisted setting row.");
  }

  const { data: saved, error } = await client
    .from("system_settings")
    .upsert(
      {
        setting_key: SYSTEM_GOVERNANCE_SETTING_KEY,
        category: "GOVERNANCE",
        setting_value: cleanValue,
        updated_by: adminIdentifier,
        updated_at: nowIso,
      },
      { onConflict: "setting_key" }
    )
    .select()
    .single();

  if (error || !saved) {
    throw new Error(error?.message ?? "Failed to persist system settings.");
  }

  await requireAdminAuditLog(client, {
    action: "SYSTEM_SETTINGS_UPDATED",
    entityType: "SETTINGS",
    entityId: SYSTEM_GOVERNANCE_SETTING_KEY,
    previousValue: {
      institutionName: previous.institutionName,
      sessionTimeoutMinutes: previous.sessionTimeoutMinutes,
      attachmentMaxMb: previous.attachmentMaxMb,
      allowStudentSignup: previous.allowStudentSignup,
      emailNotificationsEnabled: previous.emailNotificationsEnabled,
    },
    updatedValue: {
      institutionName: cleanValue.institutionName,
      sessionTimeoutMinutes: cleanValue.sessionTimeoutMinutes,
      attachmentMaxMb: cleanValue.attachmentMaxMb,
      allowStudentSignup: cleanValue.allowStudentSignup,
      emailNotificationsEnabled: cleanValue.emailNotificationsEnabled,
    },
    reason: reason.trim(),
  });

  return {
    ...cleanValue,
    preservedGovernanceKeys: cleanValue,
    updatedBy: String(saved.updated_by ?? adminIdentifier),
    updatedAt: String(saved.updated_at ?? nowIso),
  };
}

export async function dispatchAnnouncementNotificationsViaEdge(
  announcementId: string,
  clientOverride?: SupabaseClient | null
): Promise<{ recipientsMatched: number; recipientsNotified: number }> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  if (!announcementId.trim()) {
    throw new Error("Select a published announcement to dispatch notifications.");
  }

  const { data, error } = await client.functions.invoke("admin-institution-ops", {
    body: {
      operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS",
      announcementId: announcementId.trim(),
    },
  });

  if (error) {
    const msg = await extractEdgeFunctionErrorMessage(
      error,
      "Announcement notification dispatch failed."
    );
    throw new Error(msg);
  }

  const res = data as { recipientsMatched?: number; recipientsNotified?: number; error?: string } | null;
  if (res?.error) {
    throw new Error(res.error);
  }

  return {
    recipientsMatched: Number(res?.recipientsMatched ?? 0),
    recipientsNotified: Number(res?.recipientsNotified ?? 0),
  };
}

// ============================================================================
// F. ADMIN AUDIT LOGS (public.audit_logs — Read-only + Server Pagination)
// ============================================================================

function getEntityFilterValues(filter: "ALL" | AdminAuditLogEntry["entityType"]): string[] | null {
  if (filter === "ALL") return null;
  if (filter === "USER") return ["USER", "user", "profile", "PROFILE"];
  if (filter === "ANNOUNCEMENT") return ["ANNOUNCEMENT", "announcement", "announcements"];
  return [filter, filter.toLowerCase()];
}

export async function listAuditLogsPage(
  query: PaginatedAuditLogsQuery,
  clientOverride?: SupabaseClient | null
): Promise<PaginatedAuditLogsResult> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  const page = Math.max(1, Math.floor(query.page));
  const pageSize = Math.max(1, Math.min(100, Math.floor(query.pageSize)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let req = client
    .from("audit_logs")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, to);

  const entityValues = getEntityFilterValues(query.entityType ?? "ALL");
  if (entityValues) {
    req = req.in("entity_type", entityValues);
  }

  if (query.actorRole && query.actorRole !== "ALL") {
    req = req.eq("actor_role", query.actorRole);
  }

  const cleanSearch = sanitizePostgrestFilterTerm(query.search ?? "");
  if (cleanSearch) {
    const pattern = `%${cleanSearch}%`;
    req = req.or(
      `action.ilike.${pattern},entity_id.ilike.${pattern},actor_identifier.ilike.${pattern},reason.ilike.${pattern}`
    );
  }

  const { data, count, error } = await req;
  if (error) {
    throw new Error(`Unable to load audit logs: ${error.message}`);
  }

  return {
    rows: (data ?? []).map((row) => mapAuditLogRow(row as Record<string, any>)),
    totalCount: Number(count ?? 0),
  };
}

export async function fetchAuditLogsForExport(
  query: Omit<PaginatedAuditLogsQuery, "page" | "pageSize">,
  clientOverride?: SupabaseClient | null
): Promise<AdminAuditLogEntry[]> {
  const { client } = await requireAuthenticatedAdminClient(clientOverride);
  let req = client
    .from("audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .range(0, 999);

  const entityValues = getEntityFilterValues(query.entityType ?? "ALL");
  if (entityValues) {
    req = req.in("entity_type", entityValues);
  }
  if (query.actorRole && query.actorRole !== "ALL") {
    req = req.eq("actor_role", query.actorRole);
  }
  const cleanSearch = sanitizePostgrestFilterTerm(query.search ?? "");
  if (cleanSearch) {
    const pattern = `%${cleanSearch}%`;
    req = req.or(
      `action.ilike.${pattern},entity_id.ilike.${pattern},actor_identifier.ilike.${pattern},reason.ilike.${pattern}`
    );
  }

  const { data, error } = await req;
  if (error) {
    throw new Error(`Unable to export audit logs: ${error.message}`);
  }
  return (data ?? []).map((row) => mapAuditLogRow(row as Record<string, any>));
}
