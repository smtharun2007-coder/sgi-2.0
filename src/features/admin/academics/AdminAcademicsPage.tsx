import * as React from "react";
import {
  AlertCircle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Edit3,
  GraduationCap,
  History,
  Lock,
  LockOpen,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { formatDateDDMMYYYY } from "@/lib/dateTimeFormat";
import { validateSgiRuleInput } from "@/domain/sgiRules";
import {
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  HistoricalAcademicResultsPanel,
  buildHistoricalAcademicEntries,
} from "@/features/shared/HistoricalAcademicResultsPanel";
import { ReopenWorkflowDialog } from "@/features/shared/ReopenWorkflowDialog";
import {
  StudentSemesterInspectionModals,
  useStudentSemesterInspection,
} from "@/features/shared/StudentSemesterInspectionModals";
import { StudentWorkflowControlList } from "@/features/shared/StudentWorkflowControlList";
import {
  DEFAULT_SGI_RULE_DRAFT,
  createAcademicYearInDb,
  createSemesterInDb,
  createSubjectInDb,
  fetchAcademicConfiguration,
  publishSgiRuleVersionInDb,
  updateAcademicYearStatusInDb,
  updateSemesterAttendanceLinkInDb,
  updateSemesterStatusInDb,
  updateSubjectInDb,
  type AcademicConfigurationBundle,
} from "@/services/adminSupabaseService";
import {
  supabaseSemesterWorkflowApi,
  type LiveManageableWorkflowItem,
} from "@/services/semesterWorkflowService";
import type {
  AcademicYearConfig,
  InstitutionalSemesterConfig,
  InstitutionalSubjectConfig,
} from "@/types/admin";

export function AdminAcademicsPage() {
  const { session } = useMockAuth();
  const [bundle, setBundle] = React.useState<AcademicConfigurationBundle | null>(null);
  const [studentWorkflows, setStudentWorkflows] = React.useState<LiveManageableWorkflowItem[]>([]);
  const [workflowsError, setWorkflowsError] = React.useState("");
  const [reopenTarget, setReopenTarget] = React.useState<LiveManageableWorkflowItem | null>(null);
  const [historicalTarget, setHistoricalTarget] =
    React.useState<LiveManageableWorkflowItem | null>(null);
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  const [feedback, setFeedback] = React.useState("");
  const [errorMsg, setErrorMsg] = React.useState("");

  // Academic Year Form
  const [ayLabel, setAyLabel] = React.useState("");
  const [ayStart, setAyStart] = React.useState("2027-07-15");
  const [ayEnd, setAyEnd] = React.useState("2028-05-30");
  const [ayStatus, setAyStatus] = React.useState<AcademicYearConfig["status"]>("UPCOMING");

  // Semester Form (Batch defaults Academic Year -> Admin can pick any Academic Year)
  const [semAyId, setSemAyId] = React.useState("");
  const [semAy, setSemAy] = React.useState("");
  const [semNo, setSemNo] = React.useState(1);
  const [semDept, setSemDept] = React.useState("");
  const [semBatch, setSemBatch] = React.useState("");
  const [semLinkAttendance, setSemLinkAttendance] = React.useState(false);
  const [semStart, setSemStart] = React.useState("");
  const [semEnd, setSemEnd] = React.useState("");
  const [semModal, setSemModal] = React.useState<{
    sem: InstitutionalSemesterConfig;
    nextStatus: InstitutionalSemesterConfig["status"];
  } | null>(null);
  const [semReason, setSemReason] = React.useState("");

  // Subject Modal
  const [subModalOpen, setSubModalOpen] = React.useState(false);
  const [editingSub, setEditingSub] = React.useState<InstitutionalSubjectConfig | null>(null);
  const [subCode, setSubCode] = React.useState("");
  const [subFullName, setSubFullName] = React.useState("");
  const [subShortName, setSubShortName] = React.useState("");
  const [subType, setSubType] = React.useState<InstitutionalSubjectConfig["subjectType"]>("Theory");
  const [subIsInternal, setSubIsInternal] = React.useState<boolean>(true);
  const subInternalTouchedRef = React.useRef(false);
  const [subCredits, setSubCredits] = React.useState(4);
  const [subSem, setSubSem] = React.useState(5);
  const [subDept, setSubDept] = React.useState("CSE");
  const [subBatch, setSubBatch] = React.useState("");
  const [subFaculty, setSubFaculty] = React.useState("");

  // Controlled SGI Rule Config
  const [acadWt, setAcadWt] = React.useState(DEFAULT_SGI_RULE_DRAFT.academicWeightPct);
  const [skillsWt, setSkillsWt] = React.useState(DEFAULT_SGI_RULE_DRAFT.skillsWeightPct);
  const [projWt, setProjWt] = React.useState(DEFAULT_SGI_RULE_DRAFT.projectsWeightPct);
  const [actWt, setActWt] = React.useState(DEFAULT_SGI_RULE_DRAFT.activitiesWeightPct);
  const [discWt, setDiscWt] = React.useState(DEFAULT_SGI_RULE_DRAFT.disciplineWeightPct);
  const [cat1Max, setCat1Max] = React.useState(DEFAULT_SGI_RULE_DRAFT.cat1MaxMarks);
  const [cat2Max, setCat2Max] = React.useState(DEFAULT_SGI_RULE_DRAFT.cat2MaxMarks);
  const [cat3Max, setCat3Max] = React.useState(DEFAULT_SGI_RULE_DRAFT.cat3MaxMarks);
  const [caMax, setCaMax] = React.useState(DEFAULT_SGI_RULE_DRAFT.caMaxMarks);
  const [warnPct, setWarnPct] = React.useState(DEFAULT_SGI_RULE_DRAFT.attendanceWarningPct);
  const [excPct, setExcPct] = React.useState(DEFAULT_SGI_RULE_DRAFT.attendanceExcellentPct);
  const [ruleNotes, setRuleNotes] = React.useState("");
  const [ruleConfirmOpen, setRuleConfirmOpen] = React.useState(false);
  const inspection = useStudentSemesterInspection();

  const loadConfig = React.useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setWorkflowsError("");
    try {
      const [next, wfResult] = await Promise.all([
        fetchAcademicConfiguration(),
        supabaseSemesterWorkflowApi
          .fetchManageableWorkflows()
          .then((rows) => ({ ok: true as const, rows }))
          .catch((err) => ({
            ok: false as const,
            message:
              err instanceof Error
                ? err.message
                : "Unable to load student semester workflows.",
          })),
      ]);
      setBundle(next);
      if (wfResult.ok) {
        setStudentWorkflows(wfResult.rows);
      } else {
        setStudentWorkflows([]);
        setWorkflowsError(wfResult.message);
      }

      const activeRule =
        next.sgiRuleVersions.find((r) => r.isActive) ?? next.sgiRuleVersions[0] ?? null;
      if (activeRule) {
        setAcadWt(activeRule.academicWeightPct);
        setSkillsWt(activeRule.skillsWeightPct);
        setProjWt(activeRule.projectsWeightPct);
        setActWt(activeRule.activitiesWeightPct);
        setDiscWt(activeRule.disciplineWeightPct);
        setCat1Max(activeRule.cat1MaxMarks);
        setCat2Max(activeRule.cat2MaxMarks);
        setCat3Max(activeRule.cat3MaxMarks);
        setCaMax(activeRule.caMaxMarks);
        setWarnPct(activeRule.attendanceWarningPct);
        setExcPct(activeRule.attendanceExcellentPct);
      }

      if (next.batches.length > 0) {
        const selectedBatchObj =
          next.batches.find((b) => b.batchNo === semBatch) ?? next.batches[0];
        setSemBatch(selectedBatchObj.batchNo);
        setSemDept(selectedBatchObj.department);
        const linkedYear =
          next.academicYears.find((y) => y.id === selectedBatchObj.academicYearId) ??
          next.academicYears.find((y) => y.label === selectedBatchObj.academicYearLabel) ??
          next.academicYears.find((y) => y.status === "ACTIVE") ??
          next.academicYears[0];
        if (linkedYear) {
          setSemAyId((prev) =>
            prev && next.academicYears.some((y) => y.id === prev) ? prev : linkedYear.id
          );
          setSemAy((prev) =>
            prev && next.academicYears.some((y) => y.label === prev) ? prev : linkedYear.label
          );
          setSemStart((prev) => prev || linkedYear.startDate);
          setSemEnd((prev) => prev || linkedYear.endDate);
        }
      } else {
        setSemBatch("");
        setSemDept("");
        if (next.academicYears.length > 0) {
          const preferredAy =
            next.academicYears.find((y) => y.status === "ACTIVE") ?? next.academicYears[0];
          setSemAyId((prev) =>
            prev && next.academicYears.some((y) => y.id === prev) ? prev : preferredAy.id
          );
          setSemAy((prev) =>
            prev && next.academicYears.some((y) => y.label === prev) ? prev : preferredAy.label
          );
          setSemStart((prev) => prev || preferredAy.startDate);
          setSemEnd((prev) => prev || preferredAy.endDate);
        } else {
          setSemAyId("");
          setSemAy("");
        }
      }
    } catch (err) {
      setBundle(null);
      setLoadError(
        err instanceof Error
          ? err.message
          : "Unable to load institutional academic configuration from Supabase."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const totalWeight = acadWt + skillsWt + projWt + actWt + discWt;

  const handleCreateAcademicYear = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const created = await createAcademicYearInDb({
        label: ayLabel,
        startDate: ayStart,
        endDate: ayEnd,
        status: ayStatus,
      });
      setAyLabel("");
      await loadConfig();
      setFeedback(`Academic year "${created.label}" created in public.academic_years and audited.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create academic year.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAcademicYearStatus = async (year: AcademicYearConfig) => {
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const next = year.status === "ACTIVE" ? "CLOSED" : "ACTIVE";
      const updated = await updateAcademicYearStatusInDb(year, next);
      await loadConfig();
      setFeedback(`Academic Year ${updated.label} marked ${updated.status} and audited.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update academic year status.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectSemBatch = (nextBatchNo: string) => {
    setSemBatch(nextBatchNo);
    if (!bundle) return;
    const matchedBatch = bundle.batches.find((b) => b.batchNo === nextBatchNo);
    if (!matchedBatch) return;
    setSemDept(matchedBatch.department);
    const matchedYear =
      bundle.academicYears.find((y) => y.id === matchedBatch.academicYearId) ??
      bundle.academicYears.find((y) => y.label === matchedBatch.academicYearLabel);
    if (matchedYear) {
      setSemAyId(matchedYear.id);
      setSemAy(matchedYear.label);
      setSemStart(matchedYear.startDate);
      setSemEnd(matchedYear.endDate);
    } else {
      setSemAy(matchedBatch.academicYearLabel);
    }
  };

  const handleSelectSemAcademicYear = (nextAyId: string) => {
    setSemAyId(nextAyId);
    if (!bundle) return;
    const matchedYear = bundle.academicYears.find((y) => y.id === nextAyId);
    if (!matchedYear) return;
    setSemAy(matchedYear.label);
    setSemStart(matchedYear.startDate);
    setSemEnd(matchedYear.endDate);
  };

  const handleCreateSemester = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundle) return;
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const matchedBatch = bundle.batches.find((b) => b.batchNo === semBatch);
      if (!matchedBatch) {
        throw new Error(
          "Create and select an institutional Batch (after creating an Academic Year) before provisioning a semester."
        );
      }
      const matchedYear =
        bundle.academicYears.find((y) => y.id === semAyId) ??
        bundle.academicYears.find((y) => y.label === semAy) ??
        bundle.academicYears.find((y) => y.id === matchedBatch.academicYearId) ??
        bundle.academicYears.find((y) => y.label === matchedBatch.academicYearLabel);
      if (!matchedYear) {
        throw new Error("Select or create an Academic Year before provisioning a semester.");
      }
      const created = await createSemesterInDb({
        academicYearId: matchedYear.id,
        academicYearLabel: matchedYear.label,
        semesterNo: semNo,
        department: matchedBatch.department,
        batchNo: matchedBatch.batchNo,
        startDate: semStart || matchedYear.startDate,
        endDate: semEnd || matchedYear.endDate,
        status: "OPEN",
        linkAttendanceWithSgi: semLinkAttendance,
      });
      await loadConfig();
      setFeedback(
        `Semester ${created.semesterNo} (${created.batchNo} · ${created.academicYearLabel}) created (${created.linkAttendanceWithSgi ? "Attendance Linked with SGI" : "Manual SGI Attendance"}) and audited.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create semester.");
    } finally {
      setSubmitting(false);
    }
  };

  const submitLockRef = React.useRef(false);

  const handleConfirmSemStatus = async () => {
    if (!semModal || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const updated = await updateSemesterStatusInDb(semModal.sem, semModal.nextStatus, semReason);
      setSemModal(null);
      setSemReason("");
      await loadConfig();
      setFeedback(
        `Semester ${updated.semesterNo} (${updated.batchNo}) marked ${updated.status} and audited.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update semester status.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const openSubjectModal = (sub?: InstitutionalSubjectConfig) => {
    setErrorMsg("");
    setEditingSub(sub ?? null);
    setSubCode(sub?.code ?? "");
    setSubFullName(sub?.fullName ?? "");
    setSubShortName(sub?.shortName ?? "");
    setSubType(sub?.subjectType ?? "Theory");
    setSubIsInternal(sub ? sub.isInternal : true);
    subInternalTouchedRef.current = Boolean(sub);
    setSubCredits(sub?.credits ?? 4);
    setSubSem(sub?.semesterNo ?? 5);
    setSubDept(sub?.department ?? "CSE");
    setSubBatch(sub?.batchNo ?? bundle?.batches[0]?.batchNo ?? "");
    setSubFaculty(sub?.facultyName ?? "");
    setSubModalOpen(true);
  };

  const handleSaveSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      if (editingSub) {
        const updated = await updateSubjectInDb(editingSub, {
          code: subCode,
          fullName: subFullName,
          shortName: subShortName,
          subjectType: subType,
          credits: subCredits,
          isInternal: subIsInternal,
          semesterNo: subSem,
          department: subDept,
          batchNo: subBatch,
          facultyName: subFaculty,
        });
        setFeedback(`Updated subject ${updated.code} (${updated.fullName}) and audited.`);
      } else {
        const created = await createSubjectInDb({
          code: subCode,
          fullName: subFullName,
          shortName: subShortName,
          subjectType: subType,
          credits: subCredits,
          isInternal: subIsInternal,
          semesterNo: subSem,
          department: subDept,
          batchNo: subBatch,
          facultyName: subFaculty,
          isActive: true,
        });
        setFeedback(`Created subject ${created.code} (${created.fullName}) and audited.`);
      }
      setSubModalOpen(false);
      await loadConfig();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save subject.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleToggleSubjectActive = async (sub: InstitutionalSubjectConfig) => {
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const nextActive = !sub.isActive;
      const updated = await updateSubjectInDb(sub, { isActive: nextActive });
      await loadConfig();
      setFeedback(`Subject ${updated.code} ${updated.isActive ? "activated" : "deactivated"} and audited.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to toggle subject status.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestRulePublish = () => {
    setErrorMsg("");
    try {
      validateSgiRuleInput({
        academicWeightPct: acadWt,
        skillsWeightPct: skillsWt,
        projectsWeightPct: projWt,
        activitiesWeightPct: actWt,
        disciplineWeightPct: discWt,
        cat1MaxMarks: cat1Max,
        cat2MaxMarks: cat2Max,
        cat3MaxMarks: cat3Max,
        caMaxMarks: caMax,
        attendanceWarningPct: warnPct,
        attendanceExcellentPct: excPct,
        projectsEnabled: true,
        notes: ruleNotes,
      });
      if (!ruleNotes.trim()) {
        throw new Error("Provide a mandatory governance note explaining this rule version.");
      }
      setRuleConfirmOpen(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Invalid rule configuration.");
    }
  };

  const handleConfirmRulePublish = async () => {
    if (!bundle || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setErrorMsg("");
    setFeedback("");
    setSubmitting(true);
    try {
      const created = await publishSgiRuleVersionInDb(
        {
          academicWeightPct: acadWt,
          skillsWeightPct: skillsWt,
          projectsWeightPct: projWt,
          activitiesWeightPct: actWt,
          disciplineWeightPct: discWt,
          cat1MaxMarks: cat1Max,
          cat2MaxMarks: cat2Max,
          cat3MaxMarks: cat3Max,
          caMaxMarks: caMax,
          attendanceWarningPct: warnPct,
          attendanceExcellentPct: excPct,
          projectsEnabled: true,
          notes: ruleNotes,
        },
        bundle.sgiRuleVersions
      );
      setRuleNotes("");
      setRuleConfirmOpen(false);
      await loadConfig();
      setFeedback(`Published SGI Rule v${created.versionNumber} and logged immutable audit history.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to publish rule version.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <AppShell
        portal="admin"
        title="Academics & SGI Rules Administration"
        subtitle="Loading Academic Years, Semesters, Subjects & SGI Rule Versions..."
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "Academics & Rules" },
        ]}
      >
        <div className="space-y-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      </AppShell>
    );
  }

  if (loadError || !bundle) {
    return (
      <AppShell
        portal="admin"
        title="Academics & SGI Rules Administration"
        subtitle="Live Institutional Academic Configuration"
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "Academics & Rules" },
        ]}
      >
        <ErrorState
          message={loadError || "Academic configuration could not be loaded."}
          onRetry={() => void loadConfig()}
        />
      </AppShell>
    );
  }

  const activeRule =
    bundle.sgiRuleVersions.find((r) => r.isActive) ?? bundle.sgiRuleVersions[0] ?? null;

  return (
    <AppShell
      portal="admin"
      title="Academics & SGI Rules Administration"
      subtitle="Live Academic Years, Semester Lifecycle, Subject Catalog & Versioned SGI Rules"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "Academics & Rules" },
      ]}
    >
      <div className="space-y-6">
        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        <Tabs defaultValue="sgi">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="flex-wrap">
              <TabsTrigger value="sgi">
                SGI &amp; Academic Rules ({activeRule ? `v${activeRule.versionNumber}` : "Draft"})
              </TabsTrigger>
              <TabsTrigger value="years">
                Academic Years ({bundle.academicYears.length})
              </TabsTrigger>
              <TabsTrigger value="semesters">
                Semesters ({bundle.semesters.length})
              </TabsTrigger>
              <TabsTrigger value="subjects">Subjects ({bundle.subjects.length})</TabsTrigger>
              <TabsTrigger value="workflows">
                Student Workflows ({studentWorkflows.length})
              </TabsTrigger>
            </TabsList>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadConfig()}
              className="h-8 gap-1.5 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          {/* TAB 1: VERIFIED SGI & ACADEMIC RULES */}
          <TabsContent value="sgi" className="mt-4 space-y-6">
            {!activeRule && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:text-amber-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  No published rule version exists in{" "}
                  <span className="font-mono">public.sgi_rule_versions</span> yet. Review the
                  standard institutional weights below and publish <strong>v1</strong> to activate.
                </span>
              </div>
            )}

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center justify-between text-base">
                  <span className="flex items-center gap-2">
                    <GraduationCap className="h-4 w-4 text-primary" />
                    Verified SGI Calculation Formula (
                    {activeRule ? `Active v${activeRule.versionNumber}` : "Unpublished Draft"})
                  </span>
                  <Badge variant={Math.abs(totalWeight - 100) < 0.01 ? "outline" : "destructive"} className="font-mono text-xs">
                    Sum: {totalWeight}%
                  </Badge>
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  Formula: SGI = (4 × Academic + 2 × Skills + 1 × Projects + 2 × Activities + 1 ×
                  Discipline) / 10 · Academic = 15% CAT1 + 15% CAT2 + 20% CAT3 + 25% GPA + 25% CGPA
                  · AB = 0 in denominator, NIL excluded. SAP &amp; Coding Profiles never auto-modify
                  SGI.
                </p>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="space-y-1">
                    <Label className="text-xs">Academic % (Fixed)</Label>
                    <Input
                      type="number"
                      value={40}
                      disabled
                      readOnly
                      aria-label="Academic weight fixed at 40%"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Skills % (Fixed)</Label>
                    <Input
                      type="number"
                      value={20}
                      disabled
                      readOnly
                      aria-label="Skills weight fixed at 20%"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Projects % (Fixed)</Label>
                    <Input
                      type="number"
                      value={10}
                      disabled
                      readOnly
                      aria-label="Projects weight fixed at 10%"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Activities % (Fixed)</Label>
                    <Input
                      type="number"
                      value={20}
                      disabled
                      readOnly
                      aria-label="Activities weight fixed at 20%"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Discipline % (Fixed)</Label>
                    <Input
                      type="number"
                      value={10}
                      disabled
                      readOnly
                      aria-label="Discipline weight fixed at 10%"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
                  <div className="space-y-1">
                    <Label className="text-xs">CAT 1 Max</Label>
                    <Input
                      type="number"
                      value={cat1Max}
                      onChange={(e) => setCat1Max(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">CAT 2 Max</Label>
                    <Input
                      type="number"
                      value={cat2Max}
                      onChange={(e) => setCat2Max(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">CAT 3 Max</Label>
                    <Input
                      type="number"
                      value={cat3Max}
                      onChange={(e) => setCat3Max(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">CA Max</Label>
                    <Input
                      type="number"
                      value={caMax}
                      onChange={(e) => setCaMax(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Att. Warning %</Label>
                    <Input
                      type="number"
                      value={warnPct}
                      onChange={(e) => setWarnPct(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Att. Excellent %</Label>
                    <Input
                      type="number"
                      value={excPct}
                      onChange={(e) => setExcPct(Number(e.target.value) || 0)}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2 rounded-md border border-emerald-300/70 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    <strong>Projects Pillar Mandatory (10%):</strong> SGI weights are locked to the institutional 40 / 20 / 10 / 20 / 10 formula (Projects cannot be disabled, zeroed, or redistributed). Only CAT/CA max marks and attendance thresholds may be updated per version.
                  </span>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">Governance Version Notes (Required)</Label>
                  <Textarea
                    value={ruleNotes}
                    onChange={(e) => setRuleNotes(e.target.value)}
                    placeholder="Document academic council approval or rationale for creating a new rule version..."
                    rows={2}
                    className="text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 p-3">
                  <div>
                    <span className="font-semibold text-foreground">Institutional Scope: </span>
                    <span className="text-muted-foreground">
                      {bundle.summaryStats
                        ? `${bundle.summaryStats.totalStudents} registered student(s) · Verified Avg SGI: ${
                            bundle.summaryStats.avgSgi !== null &&
                            bundle.summaryStats.verifiedStudentsCount > 0
                              ? `${bundle.summaryStats.avgSgi.toFixed(2)} (${bundle.summaryStats.verifiedStudentsCount} verified)`
                              : "No verified academic records"
                          }`
                        : "Summary aggregate unavailable"}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={submitting}
                    onClick={handleRequestRulePublish}
                    className="gap-1.5 text-xs"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Preview &amp; Publish Rule Version
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <History className="h-4 w-4 text-primary" />
                  Historical SGI Rule Versions ({bundle.sgiRuleVersions.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                {bundle.sgiRuleVersions.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={History}
                      title="No SGI rule versions published yet"
                      description="Publish v1 above to store the authoritative institutional rule version in Supabase."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Version</TableHead>
                        <TableHead>Weights (Acad/Skill/Proj/Act/Disc)</TableHead>
                        <TableHead>CAT / CA Max</TableHead>
                        <TableHead>Thresholds</TableHead>
                        <TableHead>Notes</TableHead>
                        <TableHead>Updated By</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.sgiRuleVersions.map((ver) => (
                        <TableRow key={ver.id}>
                          <TableCell className="font-mono text-xs font-semibold">
                            v{ver.versionNumber}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {ver.academicWeightPct}/{ver.skillsWeightPct}/{ver.projectsWeightPct}/
                            {ver.activitiesWeightPct}/{ver.disciplineWeightPct}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {ver.cat1MaxMarks}/{ver.cat2MaxMarks}/{ver.cat3MaxMarks} · CA{" "}
                            {ver.caMaxMarks}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            Warn &lt;{ver.attendanceWarningPct}% · Exc ≥{ver.attendanceExcellentPct}%
                          </TableCell>
                          <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={ver.notes}>
                            {ver.notes || "—"}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{ver.updatedBy}</TableCell>
                          <TableCell>
                            <Badge variant={ver.isActive ? "success" : "outline"} className="text-[10px]">
                              {ver.isActive ? "Active" : "Archived"}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 2: ACADEMIC YEARS */}
          <TabsContent value="years" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Create Academic Year</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={(e) => void handleCreateAcademicYear(e)} className="grid gap-3 sm:grid-cols-5">
                  <Input
                    value={ayLabel}
                    onChange={(e) => setAyLabel(e.target.value)}
                    placeholder="e.g. 2026 – 2027"
                    className="text-xs"
                    required
                  />
                  <Input
                    type="date"
                    value={ayStart}
                    onChange={(e) => setAyStart(e.target.value)}
                    className="text-xs"
                    required
                  />
                  <Input
                    type="date"
                    value={ayEnd}
                    onChange={(e) => setAyEnd(e.target.value)}
                    className="text-xs"
                    required
                  />
                  <select
                    aria-label="Academic year status"
                    value={ayStatus}
                    onChange={(e) => setAyStatus(e.target.value as AcademicYearConfig["status"])}
                    className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="UPCOMING">UPCOMING</option>
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="CLOSED">CLOSED</option>
                  </select>
                  <Button type="submit" size="sm" disabled={submitting} className="gap-1.5 text-xs">
                    <PlusCircle className="h-3.5 w-3.5" />
                    Add Year
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="px-0 py-2">
                {bundle.academicYears.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={CalendarClock}
                      title="No academic years configured"
                      description="Create your first institutional academic year above."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Academic Year</TableHead>
                        <TableHead>Start Date</TableHead>
                        <TableHead>End Date</TableHead>
                        <TableHead>Associated Semesters</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.academicYears.map((y) => {
                        const count = bundle.semesters.filter(
                          (s) => s.academicYearLabel === y.label
                        ).length;
                        return (
                          <TableRow key={y.id}>
                            <TableCell className="text-xs font-semibold">{y.label}</TableCell>
                            <TableCell className="font-mono text-xs">{formatDateDDMMYYYY(y.startDate)}</TableCell>
                            <TableCell className="font-mono text-xs">{formatDateDDMMYYYY(y.endDate)}</TableCell>
                            <TableCell className="font-mono text-xs">{count} semester(s)</TableCell>
                            <TableCell>
                              <Badge variant={y.status === "ACTIVE" ? "success" : "outline"}>
                                {y.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={submitting}
                                onClick={() => void handleToggleAcademicYearStatus(y)}
                                className="h-7 text-xs"
                              >
                                {y.status === "ACTIVE" ? "Close Year" : "Activate Year"}
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: SEMESTERS LIFECYCLE */}
          <TabsContent value="semesters" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarClock className="h-4 w-4 text-primary" />
                  Provision Institutional Semester
                </CardTitle>
                <p className="text-[11px] text-muted-foreground">
                  End dates are tentative — semesters never auto-close by date. Admin closes, reopens, or locks semesters manually anytime below, and an OPEN semester automatically becomes that batch&apos;s active displayed semester.
                </p>
              </CardHeader>
              <CardContent className="space-y-3">
                {(bundle.academicYears.length === 0 || bundle.batches.length === 0) && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    {bundle.academicYears.length === 0
                      ? "Step 1 required: Create an Academic Year in the Academic Years tab, then create a Batch in Users & Mentors before adding a semester."
                      : "Step 2 required: Create at least one Batch in Users & Mentors before provisioning a semester."}
                  </div>
                )}
                <form onSubmit={(e) => void handleCreateSemester(e)} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
                  <select
                    aria-label="Semester batch"
                    value={semBatch}
                    onChange={(e) => handleSelectSemBatch(e.target.value)}
                    className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                    required
                  >
                    {bundle.batches.length === 0 && (
                      <option value="">Create Batch first</option>
                    )}
                    {bundle.batches.map((b) => (
                      <option key={b.id} value={b.batchNo}>
                        {b.batchNo} · {b.department} ({b.academicYearLabel})
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Academic year for semester"
                    title="Select the Academic Year for this semester (defaults from Batch)"
                    value={semAyId}
                    onChange={(e) => handleSelectSemAcademicYear(e.target.value)}
                    className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                    required
                  >
                    {bundle.academicYears.length === 0 && (
                      <option value="">Create Academic Year first</option>
                    )}
                    {bundle.academicYears.map((y) => (
                      <option key={y.id} value={y.id}>
                        {y.label} ({y.status})
                      </option>
                    ))}
                  </select>
                  <Input
                    aria-label="Linked department"
                    title="Department fetched from selected Batch"
                    value={semDept || "Auto from Batch"}
                    readOnly
                    className="bg-muted/40 text-xs"
                  />
                  <Input
                    type="number"
                    min={1}
                    max={8}
                    aria-label="Semester number"
                    value={semNo}
                    onChange={(e) => setSemNo(Number(e.target.value) || 1)}
                    placeholder="Sem #"
                    className="text-xs"
                    required
                  />
                  <Input
                    type="date"
                    aria-label="Semester start date"
                    title="Start Date fetched from linked Academic Year"
                    value={semStart}
                    onChange={(e) => setSemStart(e.target.value)}
                    className="text-xs"
                    required
                  />
                  <Input
                    type="date"
                    aria-label="Tentative semester end date"
                    title="Tentative End Date fetched from linked Academic Year (closing is manual by Admin)"
                    value={semEnd}
                    onChange={(e) => setSemEnd(e.target.value)}
                    className="text-xs"
                    required
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      submitting ||
                      bundle.academicYears.length === 0 ||
                      bundle.batches.length === 0 ||
                      !semBatch
                    }
                    className="text-xs"
                  >
                    Add Semester
                  </Button>
                  <div className="sm:col-span-3 lg:col-span-7 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={semLinkAttendance}
                        onChange={(e) => setSemLinkAttendance(e.target.checked)}
                        className="h-4 w-4 rounded border-border accent-primary"
                      />
                      <span>Link Attendance with SGI</span>
                    </label>
                    <span className="text-[11px] text-muted-foreground">
                      {semLinkAttendance
                        ? "Enabled: Overall live H1/H5 semester attendance % is pulled automatically into Calculate SGI (read-only for students)."
                        : "Disabled: Students enter Semester Attendance % manually during SGI verification/calculation."}
                    </span>
                  </div>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="px-0 py-2">
                {bundle.semesters.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={CalendarClock}
                      title="No semesters provisioned"
                      description="Provision an academic year first, then add batch semesters above."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Academic Year</TableHead>
                        <TableHead>Semester &amp; Batch</TableHead>
                        <TableHead>Start → Tentative End</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>SGI Attendance</TableHead>
                        <TableHead className="text-center">Reopens</TableHead>
                        <TableHead className="text-right">Lifecycle Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.semesters.map((s) => (
                        <TableRow key={s.id}>
                          <TableCell className="text-xs">{s.academicYearLabel}</TableCell>
                          <TableCell className="font-mono text-xs font-semibold">
                            Sem {s.semesterNo} · {s.department} ({s.batchNo})
                          </TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {formatDateDDMMYYYY(s.startDate)} → {formatDateDDMMYYYY(s.endDate)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                s.status === "OPEN"
                                  ? "success"
                                  : s.status === "CLOSED"
                                    ? "secondary"
                                    : "destructive"
                              }
                              className="text-[10px]"
                            >
                              {s.status}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant={s.linkAttendanceWithSgi ? "success" : "outline"}
                                className="text-[10px]"
                              >
                                {s.linkAttendanceWithSgi ? "Linked (Auto H1/H5)" : "Manual Input"}
                              </Badge>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={submitting}
                                onClick={async () => {
                                  const nextVal = !s.linkAttendanceWithSgi;
                                  setErrorMsg("");
                                  setFeedback("");
                                  setSubmitting(true);
                                  try {
                                    await updateSemesterAttendanceLinkInDb(
                                      s,
                                      nextVal,
                                      nextVal
                                        ? "Linked overall H1/H5 attendance % with SGI calculation"
                                        : "Switched semester SGI attendance to manual student input"
                                    );
                                    await loadConfig();
                                    setFeedback(
                                      `Sem ${s.semesterNo} (${s.batchNo}) SGI attendance set to ${nextVal ? "Linked (Auto H1/H5)" : "Manual Input"}.`
                                    );
                                  } catch (err) {
                                    setErrorMsg(
                                      err instanceof Error
                                        ? err.message
                                        : "Failed to toggle attendance-SGI link."
                                    );
                                  } finally {
                                    setSubmitting(false);
                                  }
                                }}
                                className="h-6 px-2 text-[10px]"
                              >
                                {s.linkAttendanceWithSgi ? "Unlink" : "Link"}
                              </Button>
                            </div>
                          </TableCell>
                          <TableCell className="text-center font-mono text-xs">{s.reopenCount}</TableCell>
                          <TableCell className="space-x-1 text-right">
                            {s.status !== "OPEN" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setSemReason("");
                                  setSemModal({ sem: s, nextStatus: "OPEN" });
                                }}
                                className="h-7 gap-1 px-2 text-xs"
                              >
                                <LockOpen className="h-3 w-3" />
                                Open / Reopen
                              </Button>
                            )}
                            {s.status === "OPEN" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setSemReason("");
                                  setSemModal({ sem: s, nextStatus: "CLOSED" });
                                }}
                                className="h-7 px-2 text-xs"
                              >
                                Close
                              </Button>
                            )}
                            {s.status !== "LOCKED" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setSemReason("");
                                  setSemModal({ sem: s, nextStatus: "LOCKED" });
                                }}
                                className="h-7 gap-1 px-2 text-xs"
                              >
                                <Lock className="h-3 w-3" />
                                Lock
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 4: SUBJECTS */}
          <TabsContent value="subjects" className="mt-4 space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookOpen className="h-4 w-4 text-primary" />
                  Institutional Subject Catalog ({bundle.subjects.length})
                </CardTitle>
                <Button type="button" size="sm" onClick={() => openSubjectModal()} className="gap-1.5 text-xs">
                  <PlusCircle className="h-3.5 w-3.5" />
                  Add Subject
                </Button>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                {bundle.subjects.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={BookOpen}
                      title="No subjects configured"
                      description="Add subjects for your institutional departments and batches."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code &amp; Short</TableHead>
                        <TableHead>Full Subject Name</TableHead>
                        <TableHead>Type / Credits</TableHead>
                        <TableHead>Dept / Batch / Sem</TableHead>
                        <TableHead>Faculty</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.subjects.map((sub) => (
                        <TableRow key={sub.id}>
                          <TableCell className="font-mono text-xs font-semibold">
                            {sub.code} <span className="text-muted-foreground">({sub.shortName})</span>
                          </TableCell>
                          <TableCell className="text-xs font-medium">{sub.fullName}</TableCell>
                          <TableCell className="text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{sub.subjectType}</span>
                              <span>·</span>
                              <span className="font-mono">{sub.credits} Cr</span>
                              <Badge
                                variant={sub.isInternal ? "default" : "outline"}
                                className="text-[10px]"
                              >
                                {sub.isInternal ? "INTERNAL" : "NON INTERNAL"}
                              </Badge>
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {sub.department} · {sub.batchNo} · Sem {sub.semesterNo}
                          </TableCell>
                          <TableCell className="text-xs">{sub.facultyName || "—"}</TableCell>
                          <TableCell>
                            <Badge variant={sub.isActive ? "success" : "outline"} className="text-[10px]">
                              {sub.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </TableCell>
                          <TableCell className="space-x-1 text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => openSubjectModal(sub)}
                              className="h-7 px-2 text-xs"
                            >
                              <Edit3 className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={submitting}
                              onClick={() => void handleToggleSubjectActive(sub)}
                              className="h-7 px-2 text-xs"
                            >
                              {sub.isActive ? "Deactivate" : "Activate"}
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

          {/* TAB 5: STUDENT SEMESTER WORKFLOWS & REOPEN */}
          <TabsContent value="workflows" className="mt-4 space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <RotateCcw className="h-4 w-4 text-primary" />
                  Student Semester Workflows &amp; Authorized Reopen Control
                </CardTitle>
              </CardHeader>
              <CardContent>
                {workflowsError ? (
                  <ErrorState message={workflowsError} onRetry={() => void loadConfig()} />
                ) : (
                  <StudentWorkflowControlList
                    workflows={studentWorkflows}
                    loading={loading}
                    showAssignedMentor={true}
                    onRefresh={() => void loadConfig()}
                    onSelectReopen={(wf) => setReopenTarget(wf)}
                    onViewHistorical={(wf) => setHistoricalTarget(wf)}
                    onInspectStudent={(wf) => void inspection.openStudent(wf.studentId)}
                    onInspectSemester={(wf) =>
                      void inspection.openSemester(wf.studentId, wf.semesterNo)
                    }
                  />
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog
          open={Boolean(historicalTarget)}
          onOpenChange={(open) => {
            if (!open) setHistoricalTarget(null);
          }}
          maxWidthClass="max-w-4xl"
          title={
            historicalTarget
              ? `${historicalTarget.studentName} (${historicalTarget.rollNo}) — Historical Academic Archive`
              : "Historical Academic Archive"
          }
          description="Chronological read-only record of verified cycles, invalidated/superseded SGI snapshots, approval requests, and archived CA/Result documents."
        >
          {historicalTarget && (
            <HistoricalAcademicResultsPanel
              entries={buildHistoricalAcademicEntries({
                workflows: studentWorkflows.filter(
                  (w) => w.studentId === historicalTarget.studentId
                ),
              })}
              viewerRole="admin"
              onPreviewDocument={setPreviewDoc}
              compact
            />
          )}
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
        <StudentSemesterInspectionModals inspection={inspection} />

        <ReopenWorkflowDialog
          open={Boolean(reopenTarget)}
          onOpenChange={(open) => {
            if (!open) setReopenTarget(null);
          }}
          workflow={reopenTarget}
          actorRole={session?.role}
          onReopened={async ({ step, reopenedCount }) => {
            await loadConfig();
            setFeedback(
              `Reopened workflow step ${step} (#${reopenedCount}). Downstream approvals invalidated and immutable audit entry recorded.`
            );
          }}
        />
      </div>

      {/* Semester Status Reason Modal */}
      <Dialog
        open={Boolean(semModal)}
        onOpenChange={(open) => {
          if (!open) setSemModal(null);
        }}
        title={`Confirm Semester ${semModal?.nextStatus ?? "Update"}`}
        footer={
          <>
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => setSemModal(null)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={submitting} onClick={() => void handleConfirmSemStatus()}>
              {submitting ? "Updating..." : "Confirm Change"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {errorMsg && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMsg}
            </div>
          )}
          <p className="text-muted-foreground">
            Change Semester <strong className="text-foreground">{semModal?.sem.semesterNo}</strong> (
            {semModal?.sem.batchNo}) from {semModal?.sem.status} to{" "}
            <strong className="text-foreground">{semModal?.nextStatus}</strong>.
          </p>
          <p className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-[11px] text-muted-foreground">
            Tentative End Date: <strong className="font-mono text-foreground">{formatDateDDMMYYYY(semModal?.sem.endDate)}</strong>.
            Closing takes effect immediately upon Admin confirmation and does not depend on the tentative end date.
          </p>
          <div className="space-y-1">
            <Label htmlFor="sem-status-reason" className="text-xs">
              Mandatory Governance Reason
            </Label>
            <Input
              id="sem-status-reason"
              value={semReason}
              onChange={(e) => setSemReason(e.target.value)}
              placeholder="e.g. Controller of Examinations reopening window..."
            />
          </div>
        </div>
      </Dialog>

      {/* Subject Create / Edit Dialog */}
      <Dialog
        open={subModalOpen}
        onOpenChange={setSubModalOpen}
        title={editingSub ? `Edit Subject · ${editingSub.code}` : "Create Subject"}
      >
        <form onSubmit={(e) => void handleSaveSubject(e)} className="space-y-3 text-xs">
          {errorMsg && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMsg}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Subject Code</Label>
              <Input value={subCode} onChange={(e) => setSubCode(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Short Name</Label>
              <Input value={subShortName} onChange={(e) => setSubShortName(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Full Subject Name</Label>
            <Input value={subFullName} onChange={(e) => setSubFullName(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="space-y-1">
              <Label className="text-xs">Type</Label>
              <select
                value={subType}
                onChange={(e) => {
                  const nextType = e.target.value as InstitutionalSubjectConfig["subjectType"];
                  setSubType(nextType);
                  if (!editingSub && !subInternalTouchedRef.current) {
                    setSubIsInternal(nextType !== "Lab");
                  }
                }}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="Theory">Theory</option>
                <option value="Lab">Lab</option>
                <option value="Integrated">Integrated</option>
                <option value="Elective">Elective</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Evaluation Mode</Label>
              <select
                aria-label="Subject Evaluation Mode"
                value={subIsInternal ? "internal" : "non_internal"}
                onChange={(e) => {
                  subInternalTouchedRef.current = true;
                  setSubIsInternal(e.target.value === "internal");
                }}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs font-medium"
              >
                <option value="internal">INTERNAL</option>
                <option value="non_internal">NON INTERNAL</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Credits</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={subCredits}
                onChange={(e) => setSubCredits(Number(e.target.value) || 0)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Semester</Label>
              <Input
                type="number"
                min={1}
                max={8}
                value={subSem}
                onChange={(e) => setSubSem(Number(e.target.value) || 1)}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <Input value={subDept} onChange={(e) => setSubDept(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Batch No</Label>
              <Input value={subBatch} onChange={(e) => setSubBatch(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Faculty</Label>
              <Input value={subFaculty} onChange={(e) => setSubFaculty(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => setSubModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? "Saving..." : editingSub ? "Save Changes" : "Create Subject"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* SGI Rule Confirmation Dialog */}
      <Dialog
        open={ruleConfirmOpen}
        onOpenChange={setRuleConfirmOpen}
        title="Confirm SGI Rule Version Publication"
        footer={
          <>
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => setRuleConfirmOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={submitting} onClick={() => void handleConfirmRulePublish()}>
              {submitting ? "Publishing..." : "Publish Rule Version"}
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-xs text-muted-foreground">
          {errorMsg && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMsg}
            </div>
          )}
          <p>
            Publishing version{" "}
            <strong className="text-foreground">
              v{bundle.sgiRuleVersions.reduce((m, r) => Math.max(m, r.versionNumber), 0) + 1}
            </strong>{" "}
            into <span className="font-mono">public.sgi_rule_versions</span>.
          </p>
          <p>
            Weights: {acadWt}% Academic / {skillsWt}% Skills / {projWt}% Projects / {actWt}%
            Activities / {discWt}% Discipline. Historical versions remain archived cleanly in audit
            history.
          </p>
        </div>
      </Dialog>
    </AppShell>
  );
}
