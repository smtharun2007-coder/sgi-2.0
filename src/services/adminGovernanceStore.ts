import { compareSubjectsDefaultOrder, validateSgiRuleInput } from "@/domain/sgiRules";
import { getSupabaseClient } from "@/lib/supabase";
import {
  MOCK_ADMIN_USERS,
  MOCK_BATCH_SEMESTER_LIFECYCLE,
  MOCK_MENTOR_PROFILE,
  MOCK_MENTOR_STUDENTS,
} from "@/services/mockRoleDatabase";
import { MOCK_ALL_SEMESTERS } from "@/services/mockStudentDatabase";
import type {
  AcademicYearConfig,
  AccountLifecycleStatus,
  AdminAuditLogEntry,
  AdminGovernanceState,
  AdminManagedUser,
  InstitutionalBatchConfig,
  InstitutionalSemesterConfig,
  InstitutionalSubjectConfig,
  SgiRuleVersion,
  SystemGovernanceSettings,
} from "@/types/admin";
import type { UserRole } from "@/types/sgi";

const STORAGE_KEY = "sgi-2-admin-governance-v1";
const listeners = new Set<() => void>();

let memoryState: AdminGovernanceState | null = null;

function mapCategoryToSubjectType(
  cat?: string
): InstitutionalSubjectConfig["subjectType"] {
  const lower = (cat ?? "").toLowerCase();
  if (lower.includes("lab")) return "Lab";
  if (lower.includes("elective")) return "Elective";
  if (lower.includes("integrated")) return "Integrated";
  return "Theory";
}

function buildShortName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 6).toUpperCase();
  return words
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 6);
}

function deriveYearLabelFromSem(sem: number): string {
  if (sem <= 2) return "I Year";
  if (sem <= 4) return "II Year";
  if (sem <= 6) return "III Year";
  return "IV Year";
}

function buildInitialState(): AdminGovernanceState {
  const usersMap = new Map<string, AdminManagedUser>();

  MOCK_MENTOR_STUDENTS.forEach((stu) => {
    const sec = stu.classSection.includes("-")
      ? stu.classSection.split("-")[1]
      : stu.classSection;
    usersMap.set(stu.rollNo.toUpperCase(), {
      id: stu.id,
      role: "student",
      identifier: stu.rollNo,
      regNo: stu.regNo,
      name: stu.name,
      email: stu.email,
      phone: stu.phone,
      department: "CSE",
      yearLabel: deriveYearLabelFromSem(stu.currentSemester),
      section: sec,
      batchNo: stu.batchNo,
      currentSemester: stu.currentSemester,
      assignedMentorCode: MOCK_MENTOR_PROFILE.mentorId,
      accountStatus: "Active",
      profileCompleted: true,
      latestGpa: stu.latestGpa,
      prevGpa: Number((stu.latestGpa - 0.08).toFixed(2)),
      latestCgpa: stu.latestCgpa,
      latestSgi: stu.latestSgi,
      attendancePct: stu.attendancePct,
      catAvgPct: Number((stu.latestGpa * 9.5).toFixed(1)),
      leapTier: stu.leapTier,
      createdAt: "2026-07-01T09:00:00Z",
    });
  });

  MOCK_ADMIN_USERS.forEach((u) => {
    const key = u.identifier.toUpperCase();
    if (usersMap.has(key)) return;
    usersMap.set(key, {
      id: u.id,
      role: u.role,
      identifier: u.identifier,
      regNo: u.role === "student" ? `INT${u.identifier}` : undefined,
      name: u.name,
      email:
        u.role === "admin"
          ? "admin@thgroups.edu"
          : u.role === "mentor"
            ? `${u.identifier.toLowerCase()}@faculty.thgroups.edu`
            : `${u.identifier.toLowerCase()}@student.thgroups.edu`,
      phone: u.role === "mentor" ? MOCK_MENTOR_PROFILE.phone : "+91 98400 00001",
      department: u.department,
      yearLabel: u.role === "student" ? "III Year" : "Faculty",
      section: u.role === "student" ? "A" : "All",
      batchNo: u.batchNo,
      currentSemester: 5,
      assignedMentorCode: u.mentorAssigned,
      accountStatus: u.accountStatus,
      profileCompleted: true,
      latestGpa: u.role === "student" ? 8.35 : undefined,
      prevGpa: u.role === "student" ? 8.2 : undefined,
      latestCgpa: u.role === "student" ? 8.28 : undefined,
      latestSgi: u.role === "student" ? 8.4 : undefined,
      attendancePct: u.role === "student" ? 89.2 : undefined,
      catAvgPct: u.role === "student" ? 81.4 : undefined,
      leapTier: u.role === "student" ? "ADVANCE" : undefined,
      createdAt: "2026-07-01T09:00:00Z",
    });
  });

  const academicYears: AcademicYearConfig[] = [
    {
      id: "AY-2025-2026",
      label: "2025 – 2026",
      startDate: "2025-07-15",
      endDate: "2026-05-30",
      status: "CLOSED",
      createdAt: "2025-07-01T09:00:00Z",
    },
    {
      id: "AY-2026-2027",
      label: "2026 – 2027",
      startDate: "2026-07-20",
      endDate: "2027-05-31",
      status: "ACTIVE",
      createdAt: "2026-07-01T09:00:00Z",
    },
  ];

  const batches: InstitutionalBatchConfig[] = [
    {
      id: "BATCH-11TCS20",
      batchNo: "11TCS20",
      academicYearId: "AY-2026-2027",
      academicYearLabel: "2026 – 2027",
      department: "CSE",
      yearLabel: "III Year",
      section: "A",
      semesterNo: 5,
      assignedMentorCode: "MTR-CSE-014",
      status: "ACTIVE",
      createdAt: "2026-07-01T09:00:00Z",
    },
    {
      id: "BATCH-11TEC20",
      batchNo: "11TEC20",
      academicYearId: "AY-2026-2027",
      academicYearLabel: "2026 – 2027",
      department: "ECE",
      yearLabel: "III Year",
      section: "A",
      semesterNo: 5,
      assignedMentorCode: "MTR-ECE-003",
      status: "ACTIVE",
      createdAt: "2026-07-01T09:00:00Z",
    },
  ];

  const semesters: InstitutionalSemesterConfig[] = MOCK_BATCH_SEMESTER_LIFECYCLE.map(
    (b) => ({
      id: `SEM-${b.batchCode}-${b.semesterNumber}`,
      academicYearLabel: b.semesterNumber <= 4 ? "2025 – 2026" : "2026 – 2027",
      semesterNo: b.semesterNumber,
      department: b.department,
      batchNo: b.batchCode,
      startDate: b.semesterNumber <= 4 ? "2025-12-10" : "2026-07-20",
      endDate: b.semesterNumber <= 4 ? "2026-05-15" : "2026-12-20",
      status: b.status,
      reopenCount: 0,
      updatedBy: b.lastUpdatedBy,
      updatedAt: "2026-07-20T09:00:00Z",
    })
  );

  const sem5Subjects =
    MOCK_ALL_SEMESTERS.find((s) => s.semesterNumber === 5)?.subjects ?? [];
  const subjects: InstitutionalSubjectConfig[] = sem5Subjects
    .map((sub) => ({
      id: `SUB-${sub.code}`,
      code: sub.code,
      fullName: sub.name,
      shortName: buildShortName(sub.name),
      subjectType: mapCategoryToSubjectType(sub.category),
      credits: sub.credits,
      isInternal: sub.isInternal,
      semesterNo: sub.semesterNumber,
      department: "CSE",
      batchNo: "11TCS20",
      facultyName: sub.facultyName || "Department Faculty",
      isActive: true,
    }))
    .sort((a, b) => a.semesterNo - b.semesterNo || compareSubjectsDefaultOrder(a, b));

  const sgiRuleVersions: SgiRuleVersion[] = [
    {
      id: "SGI-RULE-V1",
      versionNumber: 1,
      effectiveFrom: "2026-07-20T00:00:00Z",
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
      notes: "Baseline verified SGI formula (calculate_sgi.php parity).",
      updatedBy: "System Baseline",
      isActive: true,
    },
  ];

  const settings: SystemGovernanceSettings = {
    institutionName: "Kongu Engineering College · SGI 2.0 (TH GROUPS)",
    contactEmail: "sgi.admin@thgroups.edu",
    contactPhone: "+91 4294 226555",
    timezone: "Asia/Kolkata",
    holidays: [
      { id: "HOL-1", date: "2026-10-02", name: "Gandhi Jayanthi" },
      { id: "HOL-2", date: "2026-11-08", name: "Deepavali" },
    ],
    sessionTimeoutMinutes: 60,
    allowStudentSignup: true,
    notifyAnnouncements: true,
    notifyApprovals: true,
    emailNotificationsEnabled: false,
    avatarMaxMb: 2,
    attachmentMaxMb: 5,
    updatedBy: "System Baseline",
    updatedAt: "2026-07-20T09:00:00Z",
  };

  const auditLogs: AdminAuditLogEntry[] = [
    {
      id: "AUD-SEED-001",
      action: "SGI_BASELINE_INITIALIZED",
      entityType: "SGI_RULE",
      entityId: "SGI-RULE-V1",
      actorIdentifier: "ADMIN-001",
      actorRole: "system",
      updatedValue: "Academic 40% · Skills 20% · Projects 10% · Activities 20% · Discipline 10%",
      reason: "Verified baseline formula loaded",
      createdAt: "2026-07-20T09:00:00Z",
    },
  ];

  return {
    users: Array.from(usersMap.values()),
    academicYears,
    batches,
    semesters,
    subjects,
    sgiRuleVersions,
    settings,
    auditLogs,
  };
}

function notify(): void {
  listeners.forEach((cb) => cb());
}

function readState(): AdminGovernanceState {
  if (memoryState) return memoryState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AdminGovernanceState>;
        if (parsed && Array.isArray(parsed.users)) {
          const fallback = buildInitialState();
          memoryState = {
            users: parsed.users,
            academicYears: parsed.academicYears ?? fallback.academicYears,
            batches: parsed.batches ?? fallback.batches,
            semesters: parsed.semesters ?? fallback.semesters,
            subjects: parsed.subjects ?? fallback.subjects,
            sgiRuleVersions: parsed.sgiRuleVersions ?? fallback.sgiRuleVersions,
            settings: parsed.settings ?? fallback.settings,
            auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : fallback.auditLogs,
          };
          return memoryState;
        }
      }
    } catch {
      // Fallback to initial seed
    }
  }
  const init = buildInitialState();
  persistState(init);
  return init;
}

function persistState(next: AdminGovernanceState): void {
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

export function loadAdminGovernanceState(): AdminGovernanceState {
  return readState();
}

export function subscribeAdminGovernance(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) {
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

export function resetAdminGovernanceForTests(): void {
  memoryState = null;
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  notify();
}

function makeAuditEntry(
  input: Omit<AdminAuditLogEntry, "id" | "createdAt">
): AdminAuditLogEntry {
  return {
    ...input,
    id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    createdAt: new Date().toISOString(),
  };
}

async function mirrorAuditToSupabase(entry: AdminAuditLogEntry): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    const { data } = await client.auth.getSession();
    if (!data.session) return;
    const { error } = await client.rpc("admin_create_audit_log", {
      p_action: entry.action,
      p_entity_type: entry.entityType,
      p_entity_id: entry.entityId,
      p_previous_value: entry.previousValue ? { value: entry.previousValue } : null,
      p_updated_value: entry.updatedValue ? { value: entry.updatedValue } : null,
      p_reason: entry.reason ?? null,
    });
    if (error) {
      console.error("[SGI Audit] admin_create_audit_log failed:", error.message);
    }
  } catch (err) {
    console.error(
      "[SGI Audit] admin_create_audit_log error:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

/**
 * Append-only audit writer used by all Admin modules.
 */
export function recordAdminAuditLog(
  input: Omit<AdminAuditLogEntry, "id" | "createdAt">
): AdminAuditLogEntry {
  const current = readState();
  const entry = makeAuditEntry(input);
  persistState({
    ...current,
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return entry;
}

// ---------- User Management ----------

export function createAdminUser(
  payload: {
    role: UserRole;
    identifier: string;
    name: string;
    email: string;
    phone: string;
    department: string;
    yearLabel: string;
    section: string;
    batchNo: string;
    currentSemester: number;
    assignedMentorCode?: string;
  },
  actorIdentifier: string
): AdminManagedUser {
  const current = readState();
  const idClean = payload.identifier.trim().toUpperCase();
  const emailClean = payload.email.trim().toLowerCase();
  if (!idClean || !payload.name.trim() || !emailClean) {
    throw new Error("Identifier, full name, and email address are required.");
  }
  if (current.users.some((u) => u.identifier.toUpperCase() === idClean)) {
    throw new Error(`User identifier "${idClean}" already exists.`);
  }
  if (current.users.some((u) => u.email.toLowerCase() === emailClean)) {
    throw new Error(`Email "${emailClean}" is already registered.`);
  }

  const created: AdminManagedUser = {
    id: `u-${Date.now()}`,
    role: payload.role,
    identifier: idClean,
    regNo: payload.role === "student" ? `INT${idClean}` : undefined,
    name: payload.name.trim(),
    email: emailClean,
    phone: payload.phone.trim(),
    department: payload.department,
    yearLabel: payload.yearLabel,
    section: payload.section,
    batchNo: payload.batchNo.trim() || "All",
    currentSemester: payload.currentSemester,
    assignedMentorCode:
      payload.role === "student" ? payload.assignedMentorCode : undefined,
    accountStatus: "Active",
    profileCompleted: Boolean(payload.phone.trim()),
    createdAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: "USER_CREATED",
    entityType: "USER",
    entityId: created.identifier,
    actorIdentifier,
    actorRole: "admin",
    updatedValue: `${created.role} · ${created.name} · ${created.department} (${created.batchNo})`,
    reason: "Created by Admin in User Directory",
  });

  persistState({
    ...current,
    users: [created, ...current.users],
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

export function updateAdminUser(
  userId: string,
  patch: Partial<
    Pick<
      AdminManagedUser,
      | "name"
      | "email"
      | "phone"
      | "department"
      | "yearLabel"
      | "section"
      | "batchNo"
      | "currentSemester"
      | "assignedMentorCode"
      | "role"
    >
  >,
  actorIdentifier: string,
  reason = "Updated by Admin"
): AdminManagedUser {
  const current = readState();
  const target = current.users.find((u) => u.id === userId);
  if (!target) throw new Error("User record not found.");

  // Privilege escalation guard: Admin cannot accidentally demote/escalate their own active account
  if (
    patch.role &&
    patch.role !== target.role &&
    (target.identifier.toLowerCase() === actorIdentifier.toLowerCase() ||
      target.email.toLowerCase() === actorIdentifier.toLowerCase())
  ) {
    throw new Error("Administrators cannot modify their own role privileges.");
  }

  const updated: AdminManagedUser = {
    ...target,
    ...patch,
    profileCompleted: Boolean((patch.phone ?? target.phone).trim()),
  };

  const entry = makeAuditEntry({
    action: "USER_UPDATED",
    entityType: "USER",
    entityId: updated.identifier,
    actorIdentifier,
    actorRole: "admin",
    previousValue: `${target.role} | ${target.department} | Batch ${target.batchNo} | Mentor ${target.assignedMentorCode ?? "—"}`,
    updatedValue: `${updated.role} | ${updated.department} | Batch ${updated.batchNo} | Mentor ${updated.assignedMentorCode ?? "—"}`,
    reason,
  });

  persistState({
    ...current,
    users: current.users.map((u) => (u.id === userId ? updated : u)),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}

export function setAccountStatus(
  userId: string,
  nextStatus: AccountLifecycleStatus,
  actorIdentifier: string,
  reason: string
): AdminManagedUser {
  if (!reason.trim()) {
    throw new Error("A reason is required for account status changes.");
  }
  const current = readState();
  const target = current.users.find((u) => u.id === userId);
  if (!target) throw new Error("User not found.");
  if (
    (target.identifier.toLowerCase() === actorIdentifier.toLowerCase() ||
      target.email.toLowerCase() === actorIdentifier.toLowerCase()) &&
    nextStatus !== "Active"
  ) {
    throw new Error("Administrators cannot suspend or deactivate their own active account.");
  }

  const updated: AdminManagedUser = { ...target, accountStatus: nextStatus };
  const entry = makeAuditEntry({
    action: `ACCOUNT_${nextStatus.toUpperCase()}`,
    entityType: "USER",
    entityId: target.identifier,
    actorIdentifier,
    actorRole: "admin",
    previousValue: target.accountStatus,
    updatedValue: nextStatus,
    reason: reason.trim(),
  });

  persistState({
    ...current,
    users: current.users.map((u) => (u.id === userId ? updated : u)),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}

export function reassignStudentMentor(
  studentId: string,
  mentorCode: string,
  actorIdentifier: string,
  reason: string
): AdminManagedUser {
  const current = readState();
  const student = current.users.find((u) => u.id === studentId && u.role === "student");
  if (!student) throw new Error("Student record not found.");
  const mentor = current.users.find(
    (u) => u.role === "mentor" && u.identifier.toUpperCase() === mentorCode.trim().toUpperCase()
  );
  if (!mentor) throw new Error(`Mentor "${mentorCode}" not found.`);

  return updateAdminUser(
    studentId,
    { assignedMentorCode: mentor.identifier },
    actorIdentifier,
    reason.trim() || `Reassigned mentor to ${mentor.name} (${mentor.identifier})`
  );
}

// ---------- Batch Management ----------

export function createBatchConfig(
  input: Omit<InstitutionalBatchConfig, "id" | "createdAt">,
  actorIdentifier: string
): InstitutionalBatchConfig {
  const current = readState();
  const code = input.batchNo.trim().toUpperCase();
  if (!code) throw new Error("Batch identifier is required.");
  if (current.batches.some((b) => b.batchNo.toUpperCase() === code)) {
    throw new Error(`Batch "${code}" already exists.`);
  }
  const mentorExists = current.users.some(
    (u) =>
      u.role === "mentor" &&
      u.identifier.toUpperCase() === input.assignedMentorCode.trim().toUpperCase()
  );
  if (!mentorExists) {
    throw new Error("Select a valid registered Mentor for this batch.");
  }

  const created: InstitutionalBatchConfig = {
    ...input,
    id: `BATCH-${code}`,
    batchNo: code,
    createdAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: "BATCH_CREATED",
    entityType: "BATCH",
    entityId: created.batchNo,
    actorIdentifier,
    actorRole: "admin",
    updatedValue: `${created.department} · ${created.yearLabel} Sec ${created.section} · Mentor ${created.assignedMentorCode}`,
  });

  persistState({
    ...current,
    batches: [created, ...current.batches],
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

// ---------- Academic Years, Semesters & Subjects ----------

export function createAcademicYear(
  input: { label: string; startDate: string; endDate: string; status: AcademicYearConfig["status"] },
  actorIdentifier: string
): AcademicYearConfig {
  const current = readState();
  const label = input.label.trim();
  if (!label) throw new Error("Academic year label is required.");
  if (!input.startDate || !input.endDate || input.endDate <= input.startDate) {
    throw new Error("End date must be strictly after start date.");
  }
  if (current.academicYears.some((y) => y.label.toLowerCase() === label.toLowerCase())) {
    throw new Error(`Academic year "${label}" already exists.`);
  }

  const created: AcademicYearConfig = {
    id: `AY-${Date.now()}`,
    label,
    startDate: input.startDate,
    endDate: input.endDate,
    status: input.status,
    createdAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: "ACADEMIC_YEAR_CREATED",
    entityType: "ACADEMIC_YEAR",
    entityId: created.label,
    actorIdentifier,
    actorRole: "admin",
    updatedValue: `${created.startDate} to ${created.endDate} (${created.status})`,
  });

  persistState({
    ...current,
    academicYears: [created, ...current.academicYears],
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

export function updateAcademicYearStatus(
  yearId: string,
  status: AcademicYearConfig["status"],
  actorIdentifier: string,
  reason = "Academic year lifecycle updated"
): AcademicYearConfig {
  const current = readState();
  const target = current.academicYears.find((y) => y.id === yearId);
  if (!target) throw new Error("Academic year not found.");

  const updated = { ...target, status };
  const entry = makeAuditEntry({
    action: "ACADEMIC_YEAR_STATUS_CHANGED",
    entityType: "ACADEMIC_YEAR",
    entityId: target.label,
    actorIdentifier,
    actorRole: "admin",
    previousValue: target.status,
    updatedValue: status,
    reason,
  });

  persistState({
    ...current,
    academicYears: current.academicYears.map((y) => (y.id === yearId ? updated : y)),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}

export function createInstitutionalSemester(
  input: Omit<InstitutionalSemesterConfig, "id" | "reopenCount" | "updatedBy" | "updatedAt">,
  actorIdentifier: string
): InstitutionalSemesterConfig {
  const current = readState();
  if (input.endDate <= input.startDate) {
    throw new Error("Semester end date must be after start date.");
  }
  const dup = current.semesters.some(
    (s) =>
      s.academicYearLabel === input.academicYearLabel &&
      s.semesterNo === input.semesterNo &&
      s.batchNo.toUpperCase() === input.batchNo.toUpperCase()
  );
  if (dup) {
    throw new Error(
      `Semester ${input.semesterNo} for batch ${input.batchNo} in ${input.academicYearLabel} already exists.`
    );
  }

  const created: InstitutionalSemesterConfig = {
    ...input,
    linkAttendanceWithSgi: Boolean(input.linkAttendanceWithSgi),
    id: `SEM-${input.batchNo}-${input.semesterNo}-${Date.now()}`,
    reopenCount: 0,
    updatedBy: actorIdentifier,
    updatedAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: "SEMESTER_CREATED",
    entityType: "SEMESTER",
    entityId: `${created.batchNo}-SEM${created.semesterNo}`,
    actorIdentifier,
    actorRole: "admin",
    updatedValue: `${created.academicYearLabel} · ${created.status}`,
  });

  persistState({
    ...current,
    semesters: [created, ...current.semesters],
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

export function updateInstitutionalSemesterStatus(
  semesterId: string,
  nextStatus: InstitutionalSemesterConfig["status"],
  actorIdentifier: string,
  reason: string
): InstitutionalSemesterConfig {
  if (!reason.trim()) {
    throw new Error("Provide a mandatory audit reason to change semester status.");
  }
  const current = readState();
  const target = current.semesters.find((s) => s.id === semesterId);
  if (!target) throw new Error("Semester record not found.");

  const isReopen = target.status !== "OPEN" && nextStatus === "OPEN";
  const updated: InstitutionalSemesterConfig = {
    ...target,
    status: nextStatus,
    reopenCount: isReopen ? target.reopenCount + 1 : target.reopenCount,
    updatedBy: actorIdentifier,
    updatedAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: isReopen ? "SEMESTER_REOPENED" : `SEMESTER_${nextStatus}`,
    entityType: "SEMESTER",
    entityId: `${target.batchNo}-SEM${target.semesterNo}`,
    actorIdentifier,
    actorRole: "admin",
    previousValue: target.status,
    updatedValue: nextStatus,
    reason: reason.trim(),
  });

  persistState({
    ...current,
    semesters: current.semesters.map((s) => (s.id === semesterId ? updated : s)),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}

export function createSubjectConfig(
  input: Omit<InstitutionalSubjectConfig, "id" | "isInternal"> & { isInternal?: boolean },
  actorIdentifier: string
): InstitutionalSubjectConfig {
  const current = readState();
  const code = input.code.trim().toUpperCase();
  const isInternal =
    typeof input.isInternal === "boolean" ? input.isInternal : input.subjectType !== "Lab";
  if (!code || !input.fullName.trim()) {
    throw new Error("Subject code and full name are required.");
  }
  if (input.credits < 0 || input.credits > 10) {
    throw new Error("Subject credits must be between 0 and 10.");
  }
  const dup = current.subjects.some(
    (s) =>
      s.code.toUpperCase() === code &&
      s.batchNo.toUpperCase() === input.batchNo.toUpperCase() &&
      s.semesterNo === input.semesterNo
  );
  if (dup) {
    throw new Error(`Subject ${code} already exists for Sem ${input.semesterNo} (${input.batchNo}).`);
  }

  const created: InstitutionalSubjectConfig = {
    ...input,
    id: `SUB-${code}-${Date.now()}`,
    code,
    isInternal,
    shortName: input.shortName.trim() || buildShortName(input.fullName),
  };

  const entry = makeAuditEntry({
    action: "SUBJECT_CREATED",
    entityType: "SUBJECT",
    entityId: created.code,
    actorIdentifier,
    actorRole: "admin",
    updatedValue: `${created.fullName} · Sem ${created.semesterNo} (${created.credits} cr)`,
  });

  persistState({
    ...current,
    subjects: [created, ...current.subjects].sort(
      (a, b) => a.semesterNo - b.semesterNo || compareSubjectsDefaultOrder(a, b)
    ),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

export function updateSubjectConfig(
  subjectId: string,
  patch: Partial<Omit<InstitutionalSubjectConfig, "id">>,
  actorIdentifier: string
): InstitutionalSubjectConfig {
  const current = readState();
  const target = current.subjects.find((s) => s.id === subjectId);
  if (!target) throw new Error("Subject not found.");

  const nextCredits = patch.credits ?? target.credits;
  if (nextCredits < 0 || nextCredits > 10) {
    throw new Error("Subject credits must be between 0 and 10.");
  }

  const updated: InstitutionalSubjectConfig = {
    ...target,
    ...patch,
    code: (patch.code ?? target.code).trim().toUpperCase(),
  };

  const entry = makeAuditEntry({
    action: "SUBJECT_UPDATED",
    entityType: "SUBJECT",
    entityId: updated.code,
    actorIdentifier,
    actorRole: "admin",
    previousValue: `${target.fullName} (${target.credits} cr, active=${target.isActive})`,
    updatedValue: `${updated.fullName} (${updated.credits} cr, active=${updated.isActive})`,
  });

  persistState({
    ...current,
    subjects: current.subjects
      .map((s) => (s.id === subjectId ? updated : s))
      .sort((a, b) => a.semesterNo - b.semesterNo || compareSubjectsDefaultOrder(a, b)),
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}

// ---------- Controlled SGI Rule Versioning ----------

export { validateSgiRuleInput };

export function applyControlledSgiRuleVersion(
  input: Omit<SgiRuleVersion, "id" | "versionNumber" | "effectiveFrom" | "updatedBy" | "isActive">,
  actorIdentifier: string
): SgiRuleVersion {
  validateSgiRuleInput(input);
  if (!input.notes.trim()) {
    throw new Error("Provide a mandatory governance note for this SGI rule version.");
  }

  const current = readState();
  const prevActive = current.sgiRuleVersions.find((r) => r.isActive);
  const nextVersionNum =
    current.sgiRuleVersions.reduce((max, r) => Math.max(max, r.versionNumber), 0) + 1;

  const created: SgiRuleVersion = {
    ...input,
    id: `SGI-RULE-V${nextVersionNum}`,
    versionNumber: nextVersionNum,
    effectiveFrom: new Date().toISOString(),
    updatedBy: actorIdentifier,
    isActive: true,
  };

  const deactivated = current.sgiRuleVersions.map((r) => ({ ...r, isActive: false }));
  const entry = makeAuditEntry({
    action: "SGI_RULE_VERSION_PUBLISHED",
    entityType: "SGI_RULE",
    entityId: created.id,
    actorIdentifier,
    actorRole: "admin",
    previousValue: prevActive
      ? `v${prevActive.versionNumber}: ${prevActive.academicWeightPct}/${prevActive.skillsWeightPct}/${prevActive.projectsWeightPct}/${prevActive.activitiesWeightPct}/${prevActive.disciplineWeightPct}`
      : undefined,
    updatedValue: `v${created.versionNumber}: ${created.academicWeightPct}/${created.skillsWeightPct}/${created.projectsWeightPct}/${created.activitiesWeightPct}/${created.disciplineWeightPct} (Warn ${created.attendanceWarningPct}%)`,
    reason: input.notes.trim(),
  });

  persistState({
    ...current,
    sgiRuleVersions: [created, ...deactivated],
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return created;
}

// ---------- System Settings & Admin Profile ----------

export function updateSystemGovernanceSettings(
  nextPatch: Partial<Omit<SystemGovernanceSettings, "updatedBy" | "updatedAt">>,
  actorIdentifier: string,
  reason: string
): SystemGovernanceSettings {
  if (!reason.trim()) {
    throw new Error("Provide a reason for modifying institutional system settings.");
  }
  const current = readState();
  const prev = current.settings;
  const updated: SystemGovernanceSettings = {
    ...prev,
    ...nextPatch,
    updatedBy: actorIdentifier,
    updatedAt: new Date().toISOString(),
  };

  const entry = makeAuditEntry({
    action: "SYSTEM_SETTINGS_UPDATED",
    entityType: "SETTINGS",
    entityId: "INSTITUTION_CONFIG",
    actorIdentifier,
    actorRole: "admin",
    previousValue: `${prev.institutionName} · Timeout ${prev.sessionTimeoutMinutes}m · Attachments ${prev.attachmentMaxMb}MB`,
    updatedValue: `${updated.institutionName} · Timeout ${updated.sessionTimeoutMinutes}m · Attachments ${updated.attachmentMaxMb}MB`,
    reason: reason.trim(),
  });

  persistState({
    ...current,
    settings: updated,
    auditLogs: [entry, ...current.auditLogs].slice(0, 500),
  });
  void mirrorAuditToSupabase(entry);
  return updated;
}
