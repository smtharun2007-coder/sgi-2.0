import * as React from "react";
import {
  Award,
  CheckCircle2,
  Edit3,
  Eye,
  Layers,
  Lock,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMockAuth } from "@/context/MockAuthContext";
import { SyncStatusBadge } from "@/features/shared/CodingProfileWidgets";
import {
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { ReopenWorkflowDialog } from "@/features/shared/ReopenWorkflowDialog";
import {
  HistoricalAcademicResultsPanel,
  buildHistoricalAcademicEntries,
} from "@/features/shared/HistoricalAcademicResultsPanel";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import {
  StudentSemesterInspectionModals,
  useStudentSemesterInspection,
} from "@/features/shared/StudentSemesterInspectionModals";
import { StudentRegistrationApplicationsList } from "@/features/shared/StudentRegistrationApplicationsList";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { type StudentSemesterDocumentRecord } from "@/services/academicDocumentService";
import {
  fetchLiveStudentRegistrations,
  reviewLiveStudentRegistration,
  type LivePendingRegistrationItem,
} from "@/services/liveRolePortalService";
import {
  createBatchInDb,
  createUserAccount,
  fetchStudent360Record,
  fetchUserDirectoryCatalog,
  listProfilesPage,
  reassignStudentMentorInDb,
  setUserAccountStatus,
  updateBatchInDb,
  updateUserAccount,
  type Student360Snapshot,
} from "@/services/adminSupabaseService";
import {
  getWorkflowDisplayState,
  supabaseSemesterWorkflowApi,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import type {
  AcademicYearConfig,
  AccountLifecycleStatus,
  AdminManagedUser,
  InstitutionalBatchConfig,
} from "@/types/admin";
import type { CodingSyncStatus } from "@/types/coding";
import type { UserRole } from "@/types/sgi";

interface ActiveMentorOption {
  id: string;
  identifier: string;
  name: string;
  department: string;
  batchNo: string;
}

export function AdminUsersPage() {
  const { session } = useMockAuth();
  const [activeTab, setActiveTab] = React.useState<"directory" | "batches" | "registrations">("directory");
  const [registrations, setRegistrations] = React.useState<LivePendingRegistrationItem[]>([]);

  const loadRegistrations = React.useCallback(async () => {
    if (!session || session.authMode !== "supabase") return;
    try {
      const list = await fetchLiveStudentRegistrations(session);
      setRegistrations(list);
    } catch {
      // keep existing error reporting from catalog/users
    }
  }, [session]);

  React.useEffect(() => {
    void loadRegistrations();
  }, [loadRegistrations]);
  const [roleFilter, setRoleFilter] = React.useState<"all" | UserRole>("student");
  const [searchInput, setSearchInput] = React.useState("");
  const query = useDebouncedValue(searchInput, 250);
  const [deptFilter, setDeptFilter] = React.useState("All");
  const [yearFilter, setYearFilter] = React.useState("All");
  const [batchFilter, setBatchFilter] = React.useState("All");
  const [statusFilter, setStatusFilter] = React.useState<"All" | AccountLifecycleStatus>("All");
  const [page, setPage] = React.useState(1);
  const pageSize = 8;

  // Paginated server directory state
  const [users, setUsers] = React.useState<AdminManagedUser[]>([]);
  const [totalUsers, setTotalUsers] = React.useState(0);
  const [roleCounts, setRoleCounts] = React.useState({ students: 0, mentors: 0, admins: 0 });
  const [loadingUsers, setLoadingUsers] = React.useState(true);
  const [usersError, setUsersError] = React.useState("");

  // Catalog state (mentors, batches, academic years, departments)
  const [mentors, setMentors] = React.useState<ActiveMentorOption[]>([]);
  const [batches, setBatches] = React.useState<InstitutionalBatchConfig[]>([]);
  const [academicYears, setAcademicYears] = React.useState<AcademicYearConfig[]>([]);
  const [departments, setDepartments] = React.useState<string[]>([]);
  const [loadingCatalog, setLoadingCatalog] = React.useState(true);
  const [catalogError, setCatalogError] = React.useState("");

  const [feedback, setFeedback] = React.useState("");
  const [actionError, setActionError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  // Student 360° Inspector Dialog
  const [inspectStudent, setInspectStudent] = React.useState<AdminManagedUser | null>(null);
  const [student360, setStudent360] = React.useState<Student360Snapshot | null>(null);
  const [student360Workflows, setStudent360Workflows] = React.useState<LiveManageableWorkflowItem[]>([]);
  const [student360Docs, setStudent360Docs] = React.useState<StudentSemesterDocumentRecord[]>([]);
  const [preview360Doc, setPreview360Doc] = React.useState<ViewableDocument | null>(null);
  const [reopen360Target, setReopen360Target] = React.useState<LiveManageableWorkflowItem | null>(null);
  const [loading360, setLoading360] = React.useState(false);
  const [error360, setError360] = React.useState("");
  const inspection = useStudentSemesterInspection();

  // Create / Edit User Dialog
  const [userModalOpen, setUserModalOpen] = React.useState(false);
  const [editingUser, setEditingUser] = React.useState<AdminManagedUser | null>(null);
  const [formRole, setFormRole] = React.useState<UserRole>("student");
  const [formId, setFormId] = React.useState("");
  const [formRegNo, setFormRegNo] = React.useState("");
  const [formName, setFormName] = React.useState("");
  const [formEmail, setFormEmail] = React.useState("");
  const [formPassword, setFormPassword] = React.useState("");
  const [formPhone, setFormPhone] = React.useState("");
  const [formDept, setFormDept] = React.useState("CSE");
  const [formYear, setFormYear] = React.useState("III Year");
  const [formSec, setFormSec] = React.useState("A");
  const [formBatch, setFormBatch] = React.useState("");
  const [formSem, setFormSem] = React.useState(5);
  const [formMentor, setFormMentor] = React.useState("");
  const [formReason, setFormReason] = React.useState("");

  // Account Status Confirmation Dialog
  const [statusConfirm, setStatusConfirm] = React.useState<{
    user: AdminManagedUser;
    nextStatus: AccountLifecycleStatus;
  } | null>(null);
  const [statusReason, setStatusReason] = React.useState("");

  // Mentor Reassignment Confirmation Dialog
  const [reassignConfirm, setReassignConfirm] = React.useState<{
    student: AdminManagedUser;
    newMentorCode: string;
  } | null>(null);
  const [reassignReason, setReassignReason] = React.useState("");

  // Create / Edit & Link Batch Form State
  const [batchOpen, setBatchOpen] = React.useState(false);
  const [editingBatch, setEditingBatch] = React.useState<InstitutionalBatchConfig | null>(null);
  const [newBatchNo, setNewBatchNo] = React.useState("");
  const [newBatchAyId, setNewBatchAyId] = React.useState("");
  const [newBatchDept, setNewBatchDept] = React.useState("CSE");
  const [newBatchYear, setNewBatchYear] = React.useState("III Year");
  const [newBatchSec, setNewBatchSec] = React.useState("A");
  const [newBatchMentor, setNewBatchMentor] = React.useState("");
  const [newBatchStatus, setNewBatchStatus] =
    React.useState<InstitutionalBatchConfig["status"]>("ACTIVE");
  const [batchEditReason, setBatchEditReason] = React.useState("");

  React.useEffect(() => {
    setPage(1);
  }, [query, roleFilter, deptFilter, yearFilter, batchFilter, statusFilter]);

  const loadCatalog = React.useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError("");
    try {
      const cat = await fetchUserDirectoryCatalog();
      setMentors(cat.mentors);
      setBatches(cat.batches);
      setAcademicYears(cat.academicYears);
      setDepartments(cat.departments);
      if (cat.academicYears.length > 0) {
        const preferredAy =
          cat.academicYears.find((y) => y.status === "ACTIVE") ?? cat.academicYears[0];
        setNewBatchAyId((prev) => prev || preferredAy.id);
      }
      if (cat.mentors.length > 0) {
        setNewBatchMentor((prev) => prev || cat.mentors[0].identifier);
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : "Unable to load mentor & batch catalog.");
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadProfiles = React.useCallback(async () => {
    setLoadingUsers(true);
    setUsersError("");
    try {
      const res = await listProfilesPage({
        roleFilter,
        department: deptFilter,
        yearLabel: yearFilter,
        batchNo: batchFilter,
        accountStatus: statusFilter,
        search: query,
        page,
        pageSize,
      });
      setUsers(res.rows);
      setTotalUsers(res.totalCount);
      setRoleCounts(res.roleCounts);
    } catch (err) {
      setUsers([]);
      setTotalUsers(0);
      setUsersError(err instanceof Error ? err.message : "Unable to load profiles from Supabase.");
    } finally {
      setLoadingUsers(false);
    }
  }, [batchFilter, deptFilter, page, query, roleFilter, statusFilter, yearFilter]);

  React.useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  React.useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleOpenInspect360 = async (stu: AdminManagedUser) => {
    setInspectStudent(stu);
    setStudent360(null);
    setStudent360Workflows([]);
    setStudent360Docs([]);
    setError360("");
    setLoading360(true);
    try {
      const [snap, wfs, docs] = await Promise.all([
        fetchStudent360Record(stu.id),
        supabaseSemesterWorkflowApi.fetchManageableWorkflows({ studentId: stu.id }),
        supabaseSemesterWorkflowApi.fetchStudentSemesterDocuments(stu.id).catch(() => []),
      ]);
      setStudent360(snap);
      setStudent360Workflows(wfs);
      setStudent360Docs(docs);
    } catch (err) {
      setError360(err instanceof Error ? err.message : "Unable to load student 360° telemetry.");
    } finally {
      setLoading360(false);
    }
  };

  const submitLockRef = React.useRef(false);

  const applyRoleDefaults = (targetRole: UserRole) => {
    setFormRole(targetRole);
    if (targetRole === "student") {
      const initialBatch = batches[0];
      setFormDept(initialBatch?.department ?? "CSE");
      setFormYear(initialBatch?.yearLabel ?? "III Year");
      setFormSec(initialBatch?.section ?? "A");
      setFormBatch(initialBatch?.batchNo ?? "All");
      setFormSem(initialBatch?.semesterNo ?? 1);
      setFormMentor(initialBatch?.assignedMentorCode ?? mentors[0]?.identifier ?? "");
      return;
    }
    setFormYear("All");
    setFormSec("All");
    setFormSem(1);
    setFormMentor("");
    setFormRegNo("");
    if (targetRole === "mentor") {
      setFormDept("CSE");
      setFormBatch(batches[0]?.batchNo ?? "All");
    } else {
      setFormDept("Administration");
      setFormBatch("All");
    }
  };

  const openCreateUser = (defaultRole: UserRole = "student") => {
    setActionError("");
    setEditingUser(null);
    setFormId("");
    setFormRegNo("");
    setFormName("");
    setFormEmail("");
    setFormPassword("");
    setFormPhone("");
    setFormReason("");
    applyRoleDefaults(defaultRole);
    setUserModalOpen(true);
  };

  const openEditUser = (user: AdminManagedUser) => {
    setActionError("");
    setEditingUser(user);
    setFormRole(user.role);
    setFormId(user.identifier);
    setFormRegNo(user.regNo ?? "");
    setFormName(user.name);
    setFormEmail(user.email);
    setFormPassword("");
    setFormPhone(user.phone);
    setFormDept(user.department);
    setFormYear(user.role === "student" ? user.yearLabel : "All");
    setFormSec(user.role === "student" ? user.section : "All");
    setFormBatch(user.role === "admin" ? "All" : user.batchNo);
    setFormSem(user.currentSemester);
    setFormMentor(user.assignedMentorCode ?? "");
    setFormReason("");
    setUserModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setActionError("");
    setFeedback("");
    setSubmitting(true);
    try {
      if (editingUser) {
        const updated = await updateUserAccount(
          editingUser.id,
          {
            name: formName,
            phone: formPhone,
            department: formDept,
            yearLabel: editingUser.role === "student" ? formYear : "All",
            section: editingUser.role === "student" ? formSec : "All",
            batchNo: editingUser.role === "admin" ? "All" : formBatch,
            currentSemester: editingUser.role === "student" ? formSem : 1,
            regNo: editingUser.role === "student" ? formRegNo || null : undefined,
            assignedMentorCode: editingUser.role === "student" ? formMentor : undefined,
          },
          formReason
        );
        setFeedback(`Updated profile for ${updated.name} (${updated.identifier}) and logged audit entry.`);
      } else {
        const matchedBatch = batches.find(
          (b) => b.batchNo.trim().toUpperCase() === formBatch.trim().toUpperCase()
        );
        const resolvedCreateSemester =
          formRole === "student" ? matchedBatch?.semesterNo ?? 1 : 1;
        const created = await createUserAccount(
          {
            role: formRole,
            identifier: formId,
            name: formName,
            email: formEmail,
            password: formPassword,
            phone: formPhone,
            department: formDept,
            yearLabel: formRole === "student" ? formYear : "All",
            section: formRole === "student" ? formSec : "All",
            batchNo: formRole === "admin" ? "All" : formBatch,
            currentSemester: resolvedCreateSemester,
            regNo: formRole === "student" ? formRegNo : undefined,
            assignedMentorCode: formRole === "student" ? formMentor : undefined,
          },
          formReason
        );
        setFormPassword("");
        setFeedback(
          `Provisioned ${created.role} account for ${created.name} (${created.identifier}) via admin-manage-users.`
        );
      }
      setUserModalOpen(false);
      await Promise.all([loadProfiles(), loadCatalog()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to save user.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleConfirmStatus = async () => {
    if (!statusConfirm || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setActionError("");
    setFeedback("");
    setSubmitting(true);
    try {
      const updated = await setUserAccountStatus(
        statusConfirm.user.id,
        statusConfirm.nextStatus,
        statusReason
      );
      setStatusConfirm(null);
      setStatusReason("");
      await Promise.all([loadProfiles(), loadCatalog()]);
      setFeedback(
        `Account ${updated.identifier} marked ${updated.accountStatus} (historical academic & SAP records preserved).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update account status.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleConfirmReassign = async () => {
    if (!reassignConfirm || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setActionError("");
    setFeedback("");
    setSubmitting(true);
    try {
      const updated = await reassignStudentMentorInDb(
        reassignConfirm.student.id,
        reassignConfirm.newMentorCode,
        reassignReason
      );
      setReassignConfirm(null);
      setReassignReason("");
      await loadProfiles();
      setFeedback(`Reassigned ${updated.identifier} to mentor ${updated.assignedMentorCode}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to reassign mentor.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const openCreateBatchModal = () => {
    setEditingBatch(null);
    setActionError("");
    setNewBatchNo("");
    const preferredAy =
      academicYears.find((y) => y.status === "ACTIVE") ?? academicYears[0];
    setNewBatchAyId(preferredAy?.id ?? "");
    setNewBatchDept("CSE");
    setNewBatchYear("I Year");
    setNewBatchSec("All");
    setNewBatchMentor(mentors[0]?.identifier ?? "");
    setNewBatchStatus("ACTIVE");
    setBatchEditReason("");
    setBatchOpen(true);
  };

  const openEditBatchModal = (batch: InstitutionalBatchConfig) => {
    setEditingBatch(batch);
    setActionError("");
    setNewBatchNo(batch.batchNo);
    const matchedAy =
      academicYears.find((y) => y.id === batch.academicYearId) ??
      academicYears.find((y) => y.label === batch.academicYearLabel) ??
      academicYears.find((y) => y.status === "ACTIVE") ??
      academicYears[0];
    setNewBatchAyId(matchedAy?.id ?? "");
    setNewBatchDept(batch.department);
    setNewBatchYear(batch.yearLabel);
    setNewBatchSec(batch.section);
    setNewBatchMentor(batch.assignedMentorCode || mentors[0]?.identifier || "");
    setNewBatchStatus(batch.status);
    setBatchEditReason("");
    setBatchOpen(true);
  };

  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setActionError("");
    setFeedback("");
    setSubmitting(true);
    try {
      const ay = academicYears.find((y) => y.id === newBatchAyId);
      if (!ay) {
        throw new Error("Create an Academic Year in Academics & Rules before linking a batch.");
      }
      if (editingBatch) {
        const updated = await updateBatchInDb(editingBatch, {
          academicYearId: ay.id,
          academicYearLabel: ay.label,
          department: newBatchDept,
          yearLabel: newBatchYear,
          section: newBatchSec,
          assignedMentorCode: newBatchMentor,
          status: newBatchStatus,
          reason: batchEditReason,
        });
        setEditingBatch(null);
        setBatchEditReason("");
        setBatchOpen(false);
        await loadCatalog();
        setFeedback(
          `Batch ${updated.batchNo} linked to ${updated.academicYearLabel} (${updated.yearLabel}) and audited.`
        );
      } else {
        const created = await createBatchInDb({
          batchNo: newBatchNo,
          academicYearId: ay.id,
          academicYearLabel: ay.label,
          department: newBatchDept,
          yearLabel: newBatchYear,
          section: newBatchSec,
          assignedMentorCode: newBatchMentor,
          status: "ACTIVE",
        });
        setNewBatchNo("");
        setBatchOpen(false);
        await loadCatalog();
        setFeedback(`Batch ${created.batchNo} created in public.batches and audited.`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to save batch.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const batchOptions = React.useMemo(
    () => ["All", ...batches.map((b) => b.batchNo)],
    [batches]
  );
  const departmentOptions = React.useMemo(
    () => ["All", ...Array.from(new Set(["CSE", "ECE", "IT", "EEE", "MECH", ...departments]))],
    [departments]
  );

  return (
    <AppShell
      portal="admin"
      title="Users, Mentors & Batch Management"
      subtitle="Live Supabase public.profiles & admin-manage-users Account Governance"
      breadcrumbs={[{ label: "Admin Portal", to: "/admin/dashboard" }, { label: "Users & Mentors" }]}
    >
      <div className="space-y-6">
        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}
        {(actionError || catalogError) && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {actionError || catalogError}
          </div>
        )}

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as "directory" | "batches" | "registrations")}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="flex-wrap">
              <TabsTrigger value="directory">
                User Directory (S:{roleCounts.students} · M:{roleCounts.mentors} · A:
                {roleCounts.admins})
              </TabsTrigger>
              <TabsTrigger value="batches">Batches ({batches.length})</TabsTrigger>
              {session?.authMode === "supabase" && (
                <TabsTrigger value="registrations">
                  Pending Registrations ({registrations.filter((r) => r.status === "PENDING").length})
                </TabsTrigger>
              )}
            </TabsList>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void Promise.all([loadProfiles(), loadCatalog()])}
                disabled={loadingUsers}
                className="h-8 gap-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingUsers ? "animate-spin" : ""}`} />
                Refresh
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openCreateUser("mentor")}
                className="h-8 gap-1.5 text-xs"
              >
                <UserCheck className="h-3.5 w-3.5" />
                Add Mentor
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openCreateUser("admin")}
                className="h-8 gap-1.5 text-xs"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Add Admin
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => openCreateUser("student")}
                className="h-8 gap-1.5 text-xs"
              >
                <PlusCircle className="h-3.5 w-3.5" />
                Create Student
              </Button>
            </div>
          </div>

          {/* USER DIRECTORY TAB (Server-Paginated public.profiles) */}
          <TabsContent value="directory" className="mt-4">
            <Card>
              <CardHeader className="space-y-3 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Users className="h-4 w-4 text-primary" />
                    Institutional Accounts ({totalUsers})
                  </CardTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {(["all", "student", "mentor", "admin"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRoleFilter(r)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors ${
                          roleFilter === r
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {r === "all" ? "All Roles" : `${r}s`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-7">
                  <div className="relative lg:col-span-2">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Search name, roll/mentor ID, reg no, email..."
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <select
                    aria-label="Filter role"
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value as "all" | UserRole)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="all">Role: All</option>
                    <option value="student">Student</option>
                    <option value="mentor">Mentor</option>
                    <option value="admin">Admin</option>
                  </select>
                  <select
                    aria-label="Filter department"
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {departmentOptions.map((d) => (
                      <option key={d} value={d}>
                        Dept: {d}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter year"
                    value={yearFilter}
                    onChange={(e) => setYearFilter(e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {["All", "I Year", "II Year", "III Year", "IV Year"].map((y) => (
                      <option key={y} value={y}>
                        Year: {y}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter batch"
                    value={batchFilter}
                    onChange={(e) => setBatchFilter(e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {batchOptions.map((b) => (
                      <option key={b} value={b}>
                        Batch: {b}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter status"
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(e.target.value as "All" | AccountLifecycleStatus)
                    }
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="All">Status: All</option>
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                    <option value="Suspended">Suspended</option>
                  </select>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {usersError ? (
                  <ErrorState message={usersError} onRetry={() => void loadProfiles()} />
                ) : loadingUsers ? (
                  <div className="space-y-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : users.length === 0 ? (
                  <EmptyState
                    icon={Users}
                    title="No matching accounts"
                    description="Adjust your search query/filters or create an institutional user above."
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Identifier / Role</TableHead>
                        <TableHead>Name &amp; Email</TableHead>
                        <TableHead>Dept / Cohort / Sem</TableHead>
                        <TableHead>Assigned Mentor</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {users.map((u) => (
                        <TableRow
                          key={u.id}
                          className={u.role === "student" ? "cursor-pointer transition-colors hover:bg-muted/40" : undefined}
                          onClick={
                            u.role === "student"
                              ? () => void handleOpenInspect360(u)
                              : undefined
                          }
                        >
                          <TableCell className="font-mono text-xs">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-foreground">{u.identifier}</span>
                              <Badge variant="outline" className="text-[10px] capitalize">
                                {u.role}
                              </Badge>
                            </div>
                            {u.regNo && (
                              <div className="text-[10px] text-muted-foreground">{u.regNo}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium text-foreground">{u.name}</div>
                            <div className="text-[11px] text-muted-foreground">{u.email}</div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {u.department} · {u.yearLabel} Sec {u.section} ·{" "}
                            <span className="font-mono text-foreground">{u.batchNo}</span> (Sem{" "}
                            {u.currentSemester})
                          </TableCell>
                          <TableCell>
                            {u.role === "student" ? (
                              <select
                                aria-label={`Assign mentor for ${u.identifier}`}
                                value={u.assignedMentorCode ?? ""}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const nextCode = e.target.value;
                                  if (nextCode && nextCode !== (u.assignedMentorCode ?? "")) {
                                    setReassignReason("");
                                    setReassignConfirm({
                                      student: u,
                                      newMentorCode: nextCode,
                                    });
                                  }
                                }}
                                className="h-7 rounded border border-input bg-background px-1.5 font-mono text-[11px]"
                              >
                                <option value="">Unassigned</option>
                                {mentors.map((m) => (
                                  <option key={m.id} value={m.identifier}>
                                    {m.identifier} ({m.name.split(" ")[0]})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="font-mono text-[11px] text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                u.accountStatus === "Active"
                                  ? "success"
                                  : u.accountStatus === "Inactive"
                                    ? "secondary"
                                    : "destructive"
                              }
                              className="text-[10px]"
                            >
                              {u.accountStatus}
                            </Badge>
                          </TableCell>
                          <TableCell
                            className="space-x-1 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {u.role === "student" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void handleOpenInspect360(u)}
                                className="h-7 gap-1 px-2 text-xs"
                              >
                                <Eye className="h-3 w-3" />
                                360°
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => openEditUser(u)}
                              className="h-7 px-2 text-xs"
                              title="Edit permitted profile fields"
                            >
                              <Edit3 className="h-3 w-3" />
                            </Button>
                            <select
                              aria-label={`Change account status for ${u.identifier}`}
                              value=""
                              onChange={(e) => {
                                const val = e.target.value as AccountLifecycleStatus | "";
                                if (val && val !== u.accountStatus) {
                                  setStatusReason("");
                                  setStatusConfirm({ user: u, nextStatus: val });
                                }
                              }}
                              className="h-7 rounded border border-input bg-background px-1.5 text-[11px]"
                            >
                              <option value="">Status...</option>
                              {u.accountStatus !== "Active" && (
                                <option value="Active">Activate</option>
                              )}
                              {u.accountStatus !== "Inactive" && (
                                <option value="Inactive">Deactivate</option>
                              )}
                              {u.accountStatus !== "Suspended" && (
                                <option value="Suspended">Suspend</option>
                              )}
                            </select>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                <Pagination
                  page={page}
                  pageSize={pageSize}
                  totalItems={totalUsers}
                  onPageChange={setPage}
                />
              </CardContent>
            </Card>
          </TabsContent>

          {/* BATCHES TAB */}
          <TabsContent value="batches" className="mt-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Layers className="h-4 w-4 text-primary" />
                  Academic Batches &amp; Mentor Mapping (public.batches)
                </CardTitle>
                <Button
                  type="button"
                  size="sm"
                  disabled={academicYears.length === 0 || mentors.length === 0}
                  onClick={openCreateBatchModal}
                  className="h-8 gap-1.5 text-xs"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                  Create Batch
                </Button>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                {academicYears.length === 0 && !loadingCatalog && (
                  <div className="mx-6 mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    Academic Year required: Create an Academic Year in Academics &amp; Rules before creating a Batch.
                  </div>
                )}
                {loadingCatalog ? (
                  <div className="px-6 py-4 space-y-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : batches.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={Layers}
                      title="No batches configured"
                      description="Create an Academic Year and registered Mentor first, then add institutional batches."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Batch No</TableHead>
                        <TableHead>Academic Year</TableHead>
                        <TableHead>Department / Year / Section</TableHead>
                        <TableHead className="text-center">Semester</TableHead>
                        <TableHead>Assigned Mentor</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {batches.map((b) => (
                        <TableRow key={b.id}>
                          <TableCell className="font-mono text-xs font-semibold">
                            {b.batchNo}
                          </TableCell>
                          <TableCell className="text-xs">{b.academicYearLabel}</TableCell>
                          <TableCell className="text-xs">
                            {b.department} · {b.yearLabel} · Sec {b.section}
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">
                            Sem {b.semesterNo}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{b.assignedMentorCode}</TableCell>
                          <TableCell>
                            <Badge variant={b.status === "ACTIVE" ? "success" : "outline"} className="text-[10px]">
                              {b.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={academicYears.length === 0 || mentors.length === 0}
                              onClick={() => openEditBatchModal(b)}
                              className="h-7 px-2 text-xs"
                            >
                              Link Year / Edit
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {session?.authMode === "supabase" && (
            <TabsContent value="registrations" className="mt-4">
              <StudentRegistrationApplicationsList
                title={`Student Self-Registration Applications (${registrations.length})`}
                emptyTitle="No self-registration applications"
                emptyDescription="Public student registration applications queued via student-register will appear here."
                registrations={registrations}
                onRefresh={async () => {
                  await Promise.all([loadRegistrations(), loadProfiles()]);
                }}
                onReviewDecision={(params) => reviewLiveStudentRegistration(params)}
                onSuccessMessage={(msg) => setFeedback(msg)}
                onErrorMessage={(msg) => setActionError(msg)}
              />
            </TabsContent>
          )}
        </Tabs>
      </div>

      {/* Student 360 Inspector Dialog (On-Demand Live Query) */}
      <Dialog
        open={Boolean(inspectStudent)}
        onOpenChange={(open) => {
          if (!open) setInspectStudent(null);
        }}
        title={
          inspectStudent
            ? `${inspectStudent.name} (${inspectStudent.identifier}) — Student 360° Record`
            : "Student Profile"
        }
      >
        {inspectStudent && (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 p-3">
              <div className="space-y-0.5">
                <div className="font-bold text-foreground">{inspectStudent.name}</div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  Roll: {inspectStudent.identifier} · Reg: {inspectStudent.regNo ?? "—"} · Email:{" "}
                  {inspectStudent.email}
                </div>
                <div className="text-muted-foreground">
                  {inspectStudent.department} · {inspectStudent.yearLabel} Sec{" "}
                  {inspectStudent.section} · Batch {inspectStudent.batchNo} · Assigned Mentor:{" "}
                  <strong className="font-mono text-foreground">
                    {inspectStudent.assignedMentorCode ?? "Unassigned"}
                  </strong>
                </div>
              </div>
              <Badge variant={inspectStudent.accountStatus === "Active" ? "success" : "destructive"}>
                {inspectStudent.accountStatus}
              </Badge>
            </div>

            {error360 ? (
              <ErrorState message={error360} onRetry={() => void handleOpenInspect360(inspectStudent)} />
            ) : loading360 || !student360 ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-20 w-full" />
              </div>
            ) : (() => {
              const latestAcad = student360.academics[0] ?? null;
              return (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-lg border border-border p-2.5">
                      <div className="text-muted-foreground">Verified SGI</div>
                      <div className="font-mono text-base font-bold text-primary">
                        {latestAcad?.finalSgi !== null && latestAcad?.finalSgi !== undefined
                          ? latestAcad.finalSgi.toFixed(2)
                          : latestAcad &&
                              (latestAcad.isInvalidated ||
                                latestAcad.sgiGrade === "INVALIDATED" ||
                                !latestAcad.isCurrent)
                            ? "Invalidated"
                            : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border p-2.5">
                      <div className="text-muted-foreground">GPA / CGPA</div>
                      <div className="font-mono text-base font-bold">
                        {latestAcad
                          ? `${latestAcad.gpa !== null && latestAcad.gpa !== undefined ? latestAcad.gpa.toFixed(2) : "—"} / ${latestAcad.cgpa !== null && latestAcad.cgpa !== undefined ? latestAcad.cgpa.toFixed(2) : "—"}`
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border p-2.5">
                      <div className="text-muted-foreground">Attendance</div>
                      <div className="font-mono text-base font-bold">
                        {latestAcad?.attendancePct !== null &&
                        latestAcad?.attendancePct !== undefined
                          ? `${latestAcad.attendancePct.toFixed(1)}%`
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border p-2.5">
                      <div className="text-muted-foreground">Approved SAP Pts</div>
                      <div className="font-mono text-base font-bold">
                        {student360.sapSummary.totalSubmissions > 0
                          ? `${student360.sapSummary.approvedPoints} (${student360.sapSummary.approvedCount} items)`
                          : "No submissions"}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-lg border border-border p-3">
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      <Award className="h-3.5 w-3.5 text-primary" />
                      LEAP &amp; Coding Profile Connectivity
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                      <span>
                        LEAP Enrollment:{" "}
                        <strong className="text-foreground">
                          {student360.leapApplication?.enrollmentDecision ?? "Not Applied"}
                        </strong>
                      </span>
                      {student360.leapApplication && (
                        <span>
                          PACC Tier:{" "}
                          <strong className="text-foreground">
                            {student360.leapApplication.tierAvailable &&
                            student360.leapApplication.assignedTier
                              ? student360.leapApplication.assignedTier
                              : "Unavailable (not stored in LEAP schema)"}
                          </strong>
                        </span>
                      )}
                    </div>
                    {student360.codingProfiles.length === 0 ? (
                      <div className="text-muted-foreground">No coding profiles connected yet.</div>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {student360.codingProfiles.map((rec) => (
                          <div
                            key={rec.platform}
                            className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1"
                          >
                            <span className="font-medium">
                              {rec.platform} (@{rec.username}):
                            </span>
                            <SyncStatusBadge status={rec.syncStatus as CodingSyncStatus} />
                            {rec.totalSolved !== null && (
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {rec.totalSolved} solved
                              </span>
                            )}
                            {rec.publicRepoCount !== null && (
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {rec.publicRepoCount} repos
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-foreground">
                        <RotateCcw className="h-3.5 w-3.5 text-primary" />
                        Semester Workflows &amp; Reopen Control ({student360Workflows.length})
                      </span>
                    </div>
                    {student360Workflows.length === 0 ? (
                      <div className="text-muted-foreground">
                        No semester workflows registered yet.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {student360Workflows.map((wf) => {
                          const stateMeta = getWorkflowDisplayState(wf);
                          const canReopen = wf.registrationApproved && !wf.hasPendingRequest;
                          return (
                            <div
                              key={wf.workflowId}
                              onClick={() => void inspection.openSemester(wf.studentId, wf.semesterNo)}
                              className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 transition-colors hover:bg-muted/40"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono font-semibold text-foreground underline-offset-2 hover:text-primary hover:underline">
                                    Sem {wf.semesterNo} · {wf.academicYearLabel}
                                  </span>
                                  <Badge variant={stateMeta.variant} className="text-[10px]">
                                    {stateMeta.label}
                                  </Badge>
                                  {wf.academics?.historicalSnapshots.length ? (
                                    <span className="font-mono text-[10px] text-muted-foreground">
                                      ({wf.academics.historicalSnapshots.length} archived snapshot
                                      {wf.academics.historicalSnapshots.length === 1 ? "" : "s"})
                                    </span>
                                  ) : null}
                                </div>
                                {wf.lastReopenedReason && (
                                  <div className="text-[11px] text-muted-foreground">
                                    Last reopen: {wf.lastReopenedReason}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 gap-1 px-2 text-[11px]"
                                  onClick={() =>
                                    void inspection.openSemester(wf.studentId, wf.semesterNo)
                                  }
                                >
                                  <Eye className="h-3 w-3" />
                                  Sem Details
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={canReopen ? "destructive" : "outline"}
                                  disabled={!canReopen}
                                  className="h-7 gap-1 px-2 text-[11px]"
                                  onClick={() => setReopen360Target(wf)}
                                >
                                  {canReopen ? (
                                    <RotateCcw className="h-3 w-3" />
                                  ) : (
                                    <Lock className="h-3 w-3" />
                                  )}
                                  Reopen Step
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <HistoricalAcademicResultsPanel
                    entries={buildHistoricalAcademicEntries({
                      workflows: student360Workflows,
                      student360Academics: student360.academics,
                      documents: student360Docs,
                    })}
                    viewerRole="admin"
                    onPreviewDocument={setPreview360Doc}
                    compact
                  />

                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <div className="font-semibold text-foreground">
                      Persisted CA &amp; Result Documents ({student360Docs.length})
                    </div>
                    {student360Docs.length === 0 ? (
                      <div className="text-muted-foreground">
                        No persistent CA Mark Sheet or Result Copy files (PDF/JPG/PNG) uploaded yet.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {student360Docs.map((docItem) => (
                          <SignedAcademicDocumentCard
                            key={docItem.id}
                            fileName={docItem.fileName}
                            storagePath={docItem.storagePath}
                            studentId={docItem.studentId}
                            semesterNo={docItem.semesterNo}
                            mimeType={docItem.mimeType}
                            fileSizeBytes={docItem.fileSizeBytes}
                            documentTypeLabel={`Sem ${docItem.semesterNo} · ${
                              docItem.documentType === "RESULT_COPY"
                                ? "Result Copy"
                                : "CA Mark Sheet"
                            }`}
                            reopenCycle={docItem.reopenCycle}
                            statusLabel={docItem.status}
                            createdAt={docItem.createdAt}
                            onPreview={setPreview360Doc}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        )}
      </Dialog>

      <DocumentPreviewModal doc={preview360Doc} onClose={() => setPreview360Doc(null)} />
      <StudentSemesterInspectionModals inspection={inspection} />

      <ReopenWorkflowDialog
        open={Boolean(reopen360Target)}
        onOpenChange={(open) => {
          if (!open) setReopen360Target(null);
        }}
        workflow={reopen360Target}
        actorRole={session?.role}
        onReopened={async ({ step, reopenedCount }) => {
          if (inspectStudent) {
            await handleOpenInspect360(inspectStudent);
          }
          setFeedback(
            `Reopened step ${step} (#${reopenedCount}) for ${inspectStudent?.name ?? "student"} and recorded audit trail.`
          );
        }}
      />

      {/* Create / Edit User Dialog */}
      <Dialog
        open={userModalOpen}
        onOpenChange={setUserModalOpen}
        title={
          editingUser
            ? `Edit Account · ${editingUser.identifier}`
            : `Create ${formRole.toUpperCase()} Account`
        }
      >
        <form onSubmit={(e) => void handleSaveUser(e)} className="space-y-3 text-xs">
          {actionError && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {actionError}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="usr-role" className="text-xs">
                Role {editingUser ? "(Protected)" : ""}
              </Label>
              <select
                id="usr-role"
                value={formRole}
                disabled={Boolean(editingUser)}
                onChange={(e) => applyRoleDefaults(e.target.value as UserRole)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-60"
              >
                <option value="student">Student</option>
                <option value="mentor">Mentor</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="usr-id" className="text-xs">
                Identifier {editingUser ? "(Protected)" : "(Roll / Mentor / Admin Code)"}
              </Label>
              <Input
                id="usr-id"
                value={formId}
                disabled={Boolean(editingUser)}
                onChange={(e) => setFormId(e.target.value)}
                placeholder="e.g. 22CSE090 or MTR-CSE-020"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="usr-name" className="text-xs">
                Full Name
              </Label>
              <Input
                id="usr-name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="usr-email" className="text-xs">
                Email Address {editingUser ? "(Auth Linked)" : ""}
              </Label>
              <Input
                id="usr-email"
                type="email"
                value={formEmail}
                disabled={Boolean(editingUser)}
                onChange={(e) => setFormEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {!editingUser && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="usr-password" className="text-xs">
                  Initial Password (min 8 chars)
                </Label>
                <Input
                  id="usr-password"
                  type="password"
                  minLength={8}
                  value={formPassword}
                  onChange={(e) => setFormPassword(e.target.value)}
                  placeholder="Temporary password..."
                  required
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="usr-phone" className="text-xs">
                  Phone Number
                </Label>
                <Input
                  id="usr-phone"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="+91 ..."
                />
              </div>
            </div>
          )}

          {editingUser && (
            <div className="space-y-1">
              <Label htmlFor="usr-phone-edit" className="text-xs">
                Phone Number
              </Label>
              <Input
                id="usr-phone-edit"
                value={formPhone}
                onChange={(e) => setFormPhone(e.target.value)}
                placeholder="+91 ..."
              />
            </div>
          )}

          <div
            className={
              formRole === "student"
                ? "grid grid-cols-2 gap-3 sm:grid-cols-4"
                : formRole === "mentor"
                  ? "grid grid-cols-2 gap-3"
                  : "grid grid-cols-1 gap-3"
            }
          >
            <div className="space-y-1">
              <Label htmlFor="usr-dept" className="text-xs">
                Department
              </Label>
              <Input
                id="usr-dept"
                value={formDept}
                onChange={(e) => setFormDept(e.target.value)}
                required
              />
            </div>
            {formRole === "student" && (
              <div className="space-y-1">
                <Label htmlFor="usr-year" className="text-xs">
                  Year Label
                </Label>
                <Input
                  id="usr-year"
                  value={formYear}
                  onChange={(e) => setFormYear(e.target.value)}
                />
              </div>
            )}
            {formRole !== "admin" && (
              <div className="space-y-1">
                <Label htmlFor="usr-batch" className="text-xs">
                  Batch No
                </Label>
                <Input
                  id="usr-batch"
                  list="usr-batch-options"
                  value={formBatch}
                  onChange={(e) => {
                    const nextBatch = e.target.value;
                    setFormBatch(nextBatch);
                    if (!editingUser && formRole === "student") {
                      const matched = batches.find(
                        (b) => b.batchNo.trim().toUpperCase() === nextBatch.trim().toUpperCase()
                      );
                      if (matched) {
                        setFormDept(matched.department);
                        setFormYear(matched.yearLabel);
                        setFormSec(matched.section);
                        setFormSem(matched.semesterNo);
                        if (matched.assignedMentorCode) {
                          setFormMentor(matched.assignedMentorCode);
                        }
                      }
                    }
                  }}
                />
                <datalist id="usr-batch-options">
                  {batches.map((b) => (
                    <option key={b.id} value={b.batchNo}>
                      {b.department} · {b.yearLabel} Sec {b.section} (Sem {b.semesterNo})
                    </option>
                  ))}
                </datalist>
              </div>
            )}
            {formRole === "student" && (
              <div className="space-y-1">
                <Label htmlFor="usr-sec" className="text-xs">
                  Section
                </Label>
                <Input
                  id="usr-sec"
                  value={formSec}
                  onChange={(e) => setFormSec(e.target.value)}
                />
              </div>
            )}
          </div>

          {formRole === "student" && (
            <div className={editingUser ? "grid grid-cols-3 gap-2" : "grid grid-cols-2 gap-3"}>
              <div className="space-y-1">
                <Label htmlFor="usr-regno" className="text-xs">
                  Reg No (Optional)
                </Label>
                <Input
                  id="usr-regno"
                  value={formRegNo}
                  onChange={(e) => setFormRegNo(e.target.value)}
                  placeholder="INT22CSE..."
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="usr-mentor" className="text-xs">
                  Assigned Mentor
                </Label>
                <select
                  id="usr-mentor"
                  value={formMentor}
                  onChange={(e) => setFormMentor(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">Unassigned</option>
                  {mentors.map((m) => (
                    <option key={m.id} value={m.identifier}>
                      {m.identifier} · {m.name}
                    </option>
                  ))}
                </select>
              </div>
              {editingUser && (
                <div className="space-y-1">
                  <Label htmlFor="usr-sem" className="text-xs">
                    Semester
                  </Label>
                  <Input
                    id="usr-sem"
                    type="number"
                    min={1}
                    max={8}
                    value={formSem}
                    onChange={(e) => setFormSem(Number(e.target.value) || 1)}
                  />
                </div>
              )}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="usr-reason" className="text-xs">
              Audit Note (Optional)
            </Label>
            <Input
              id="usr-reason"
              value={formReason}
              onChange={(e) => setFormReason(e.target.value)}
              placeholder="Administrative provisioning / update note..."
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setUserModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? "Saving..." : editingUser ? "Save Changes" : "Create User"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Account Status Confirmation Dialog */}
      <Dialog
        open={Boolean(statusConfirm)}
        onOpenChange={(open) => {
          if (!open) setStatusConfirm(null);
        }}
        title={`Confirm Account ${statusConfirm?.nextStatus ?? "Update"}`}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setStatusConfirm(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant={statusConfirm?.nextStatus === "Active" ? "default" : "destructive"}
              size="sm"
              disabled={submitting}
              onClick={() => void handleConfirmStatus()}
            >
              {submitting ? "Updating..." : `Confirm ${statusConfirm?.nextStatus}`}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {actionError && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {actionError}
            </div>
          )}
          <p className="flex items-start gap-2 text-muted-foreground">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <span>
              Updating account status for{" "}
              <strong className="text-foreground">
                {statusConfirm?.user.name} ({statusConfirm?.user.identifier})
              </strong>{" "}
              to <strong>{statusConfirm?.nextStatus}</strong>. Historical academic, attendance, and
              SAP records remain preserved.
            </span>
          </p>
          <div className="space-y-1">
            <Label htmlFor="status-reason" className="text-xs">
              Mandatory Audit Reason
            </Label>
            <Input
              id="status-reason"
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="Enter administrative reason..."
            />
          </div>
        </div>
      </Dialog>

      {/* Mentor Reassignment Confirmation Dialog */}
      <Dialog
        open={Boolean(reassignConfirm)}
        onOpenChange={(open) => {
          if (!open) setReassignConfirm(null);
        }}
        title="Confirm Mentor Reassignment"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setReassignConfirm(null)}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={submitting} onClick={() => void handleConfirmReassign()}>
              {submitting ? "Reassigning..." : "Confirm Reassignment"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {actionError && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {actionError}
            </div>
          )}
          <p className="text-muted-foreground">
            Reassign student{" "}
            <strong className="text-foreground">{reassignConfirm?.student.identifier}</strong> from{" "}
            <span className="font-mono">{reassignConfirm?.student.assignedMentorCode ?? "None"}</span>{" "}
            to <strong className="font-mono text-foreground">{reassignConfirm?.newMentorCode}</strong>?
          </p>
          <div className="space-y-1">
            <Label htmlFor="reassign-reason" className="text-xs">
              Reason (Recorded in Audit Log)
            </Label>
            <Input
              id="reassign-reason"
              value={reassignReason}
              onChange={(e) => setReassignReason(e.target.value)}
              placeholder="e.g. Cohort balancing for Semester 5"
            />
          </div>
        </div>
      </Dialog>

      {/* Create / Link Academic Year & Edit Batch Dialog */}
      <Dialog
        open={batchOpen}
        onOpenChange={(open) => {
          setBatchOpen(open);
          if (!open) setEditingBatch(null);
        }}
        title={
          editingBatch
            ? `Link Academic Year & Update · ${editingBatch.batchNo}`
            : "Create Institutional Batch"
        }
      >
        <form onSubmit={(e) => void handleSaveBatch(e)} className="space-y-3 text-xs">
          {actionError && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {actionError}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="batch-no" className="text-xs">
                Batch Identifier {editingBatch ? "(Protected)" : ""}
              </Label>
              <Input
                id="batch-no"
                value={newBatchNo}
                disabled={Boolean(editingBatch)}
                onChange={(e) => setNewBatchNo(e.target.value)}
                placeholder="e.g. 86TCS25"
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="batch-ay" className="text-xs">
                Academic Year
              </Label>
              <select
                id="batch-ay"
                value={newBatchAyId}
                onChange={(e) => setNewBatchAyId(e.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                required
              >
                {academicYears.length === 0 && (
                  <option value="">Create Academic Year first</option>
                )}
                {academicYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label} ({y.status})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <Input value={newBatchDept} onChange={(e) => setNewBatchDept(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Year</Label>
              <Input value={newBatchYear} onChange={(e) => setNewBatchYear(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Section</Label>
              <Input value={newBatchSec} onChange={(e) => setNewBatchSec(e.target.value)} required />
            </div>
          </div>
          {editingBatch && (
            <div className="space-y-1">
              <Label htmlFor="batch-status" className="text-xs">
                Status
              </Label>
              <select
                id="batch-status"
                value={newBatchStatus}
                onChange={(e) =>
                  setNewBatchStatus(e.target.value as InstitutionalBatchConfig["status"])
                }
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </select>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Assigned Mentor</Label>
            <select
              value={newBatchMentor}
              onChange={(e) => setNewBatchMentor(e.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              required
            >
              {mentors.length === 0 && <option value="">No active mentors found</option>}
              {mentors.map((m) => (
                <option key={m.id} value={m.identifier}>
                  {m.identifier} · {m.name}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              Semester numbers and Academic Years can also be linked per semester in Academics &amp; Rules.
            </p>
          </div>
          {editingBatch && (
            <div className="space-y-1">
              <Label htmlFor="batch-reason" className="text-xs">
                Update Reason (Optional)
              </Label>
              <Input
                id="batch-reason"
                value={batchEditReason}
                onChange={(e) => setBatchEditReason(e.target.value)}
                placeholder="e.g. Promoted 86TCS25 to II Year for 2026 - 2027"
              />
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setBatchOpen(false);
                setEditingBatch(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || academicYears.length === 0 || mentors.length === 0}
            >
              {editingBatch
                ? submitting
                  ? "Saving..."
                  : "Save Batch Changes"
                : submitting
                  ? "Creating..."
                  : "Create Batch"}
            </Button>
          </div>
        </form>
      </Dialog>
    </AppShell>
  );
}
