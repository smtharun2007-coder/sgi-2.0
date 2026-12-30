import * as React from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Calculator, CheckCircle2, FileBarChart2, Lock, Pencil, Plus, Trash2, UploadCloud } from "lucide-react";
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
import { useMockAuth } from "@/context/MockAuthContext";
import {
  calculateCaPercent,
  calculateCatTotals,
  calculateSgiBreakdown,
  calculateSubjectCatSummary,
  evaluateSemesterWorkflowStage,
  extractCatCellValue,
  formatCatOutOf100Total,
  getSgiGradeLabel,
  normalizeCatScoreTo100,
  parseCatToken,
  parseSafeBoundedNumber,
  sortSubjectsDefaultOrder,
  SUBJECT_GRADE_OPTIONS,
  validateFinalCaSubjectEntries,
} from "@/domain/sgiRules";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  ACADEMIC_DOCUMENT_ACCEPT_ATTR,
  formatDocumentSizeLabel,
  getAcademicFormatLabel,
  uploadAndRegisterAcademicDocument,
  validateAcademicDocumentFile,
  type AcademicDocumentType,
} from "@/services/academicDocumentService";
import {
  isIsolatedWorkflowPreview,
  resolveAcademicResultState,
  supabaseSemesterWorkflowApi,
  type CatSlot,
  type LiveSemesterWorkflowBundle,
} from "@/services/semesterWorkflowService";
import { studentPortalService } from "@/services/studentPortalService";
import type { MarkCellValue, SemesterRecord, SemesterSubjectRecord } from "@/types/sgi";

function renderMarkState(cell: MarkCellValue, normalizeTo100 = false) {
  switch (cell.state) {
    case "published": {
      const displayScore = normalizeTo100
        ? normalizeCatScoreTo100(cell.score, cell.maxScore)
        : cell.score;
      const displayMax = normalizeTo100 ? 100 : cell.maxScore;
      return (
        <span className="font-mono text-xs font-semibold text-foreground">
          {displayScore}
          <span className="text-muted-foreground">/{displayMax}</span>
        </span>
      );
    }
    case "absent":
      return <Badge variant="destructive" className="text-[10px]">Absent (AB)</Badge>;
    case "nil":
      return <Badge variant="outline" className="text-[10px]">NIL (Excluded)</Badge>;
    case "not_attempted":
      return <Badge variant="warning" className="text-[10px]">Not Attempted</Badge>;
    case "not_applicable":
      return <span className="text-xs text-muted-foreground">Not Applicable</span>;
    case "not_published":
      return <span className="text-xs italic text-muted-foreground">Not Published</span>;
  }
}

function getRawInputString(cell: MarkCellValue): string {
  if (cell.state === "published") return String(cell.score);
  if (cell.state === "absent") return "AB";
  if (cell.state === "nil") return "NIL";
  return "";
}

function mapBundleStatusToSemesterStatus(
  bundle: LiveSemesterWorkflowBundle
): SemesterRecord["status"] {
  if (bundle.workflowStatus === "FINALIZED") return "Finalized";
  if (bundle.workflowStatus === "ACTIVE") return "In Progress";
  return "Upcoming";
}

function mapBundleApprovalStatus(
  bundle: LiveSemesterWorkflowBundle
): SemesterRecord["approvalStatus"] {
  if (bundle.sgiApproved) return "Approved";
  if (bundle.latestRejection || bundle.registrationRejectedReason) return "Returned";
  if (
    bundle.workflowStatus === "PENDING_REGISTRATION_APPROVAL" ||
    bundle.creditSubjectsSubmitted ||
    bundle.verificationSubmitted ||
    bundle.finalCaSubmitted ||
    bundle.sgiSubmitted
  ) {
    return "Pending Review";
  }
  return "Not Started";
}

export function SemesterDetailPage() {
  const { semNo } = useParams<{ semNo: string }>();
  const semesterNumber = Number.parseInt(semNo ?? "5", 10) || 5;
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const allowMockPreview = isIsolatedWorkflowPreview(session);

  const { data: queryState, loading, error, reload } = usePortalQuery<{
    semester: SemesterRecord | null;
    bundle: LiveSemesterWorkflowBundle | null;
  }>(async () => {
    if (isLiveSupabase) {
      if (!session?.userId) {
        return {
          semester: null,
          bundle: null,
        };
      }
      const bundle = await supabaseSemesterWorkflowApi.fetchStudentSemesterState(
        session.userId,
        semesterNumber
      );
      const resolvedAcad = resolveAcademicResultState(bundle.academics);
      const validSgi = resolvedAcad.verifiedSgi;
      const plannedCredits = bundle.subjects.reduce((acc, s) => acc + (s.credits || 0), 0);
      const semRecord: SemesterRecord = {
        id: bundle.workflowId ?? `sem-${bundle.semesterNo}`,
        semesterNumber: bundle.semesterNo,
        academicYear: bundle.academicYearLabel,
        status: mapBundleStatusToSemesterStatus(bundle),
        startDate: "2026-07-01",
        endDate: "2026-12-15",
        attendancePct: bundle.academics?.isCurrent ? bundle.academics.attendancePct : null,
        gpa: bundle.academics?.isCurrent ? bundle.academics.gpa : null,
        cgpa: bundle.academics?.isCurrent ? bundle.academics.cgpa : null,
        sgiScore: validSgi,
        earnedCredits: bundle.sgiApproved ? plannedCredits : 0,
        plannedCredits,
        approvalStatus: mapBundleApprovalStatus(bundle),
        mentorRemarks:
          bundle.registrationRejectedReason ??
          bundle.latestRejection?.reason ??
          bundle.lastReopenedReason ??
          "Sequential 8-step semester workflow active.",
        subjects: bundle.subjects,
      };
      return {
        semester: semRecord,
        bundle,
      };
    }
    if (!allowMockPreview) {
      return {
        semester: null,
        bundle: null,
      };
    }
    const mockSem = await studentPortalService.fetchSemesterByNumber(semesterNumber);
    return {
      semester: mockSem ?? null,
      bundle: null,
    };
  }, [semesterNumber, isLiveSupabase, allowMockPreview, session?.userId]);

  const semester = queryState?.semester ?? null;
  const liveBundle = queryState?.bundle ?? null;

  const [tab, setTab] = React.useState("overview");
  const [subjectsState, setSubjectsState] = React.useState<SemesterSubjectRecord[]>([]);
  const [workflowToast, setWorkflowToast] = React.useState("");
  const [submittingStep, setSubmittingStep] = React.useState<string | null>(null);

  // Credit Subjects staging (credit_subjects.php parity)
  const [newCreditName, setNewCreditName] = React.useState("");
  const [newCreditCode, setNewCreditCode] = React.useState("");
  const [newCreditCredits, setNewCreditCredits] = React.useState("2");
  const [stagedAdditions, setStagedAdditions] = React.useState<Array<{ tempId: string; name: string; code: string; credits: number }>>([]);
  const [stagedDeletionIds, setStagedDeletionIds] = React.useState<string[]>([]);

  // Verification & Final CA inputs + Persistent Private PDF Storage state
  const [prevGpa, setPrevGpa] = React.useState(isLiveSupabase ? "" : "8.85");
  const [attendanceInput, setAttendanceInput] = React.useState(isLiveSupabase ? "" : "90.8");
  const [caGpa, setCaGpa] = React.useState(isLiveSupabase ? "" : "8.92");
  const [caCgpa, setCaCgpa] = React.useState(isLiveSupabase ? "" : "8.57");
  const [previewDocsMap, setPreviewDocsMap] = React.useState<
    Partial<Record<AcademicDocumentType, { name: string; sizeBytes: number; format: string }>>
  >({});
  const [uploadingDocType, setUploadingDocType] = React.useState<AcademicDocumentType | null>(null);
  const [docStatusMsg, setDocStatusMsg] = React.useState("");
  const [docUploadError, setDocUploadError] = React.useState<{
    type: AcademicDocumentType;
    message: string;
    file: File;
  } | null>(null);
  const [uploadError, setUploadError] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  // Calculate SGI interactive inputs (calculate_sgi.php parity)
  const [creditCourses, setCreditCourses] = React.useState(isLiveSupabase ? 0 : 1);
  const [codingPlatforms, setCodingPlatforms] = React.useState(isLiveSupabase ? 0 : 1);
  const [normalCourses, setNormalCourses] = React.useState(isLiveSupabase ? 0 : 2);
  const [miniProjects, setMiniProjects] = React.useState<string>(isLiveSupabase ? "" : "1");
  const [mainProjects, setMainProjects] = React.useState<string>(isLiveSupabase ? "" : "1");
  const [leaderWin, setLeaderWin] = React.useState(0);
  const [memberWin, setMemberWin] = React.useState(isLiveSupabase ? 0 : 1);
  const [leaderPlace, setLeaderPlace] = React.useState(isLiveSupabase ? 0 : 1);
  const [memberPlace, setMemberPlace] = React.useState(0);
  const [participation, setParticipation] = React.useState(isLiveSupabase ? 0 : 2);
  const [workshop, setWorkshop] = React.useState(isLiveSupabase ? 0 : 2);
  const [otherProjects, setOtherProjects] = React.useState<
    Array<{ name: string; count: number; points: number }>
  >([]);
  const [regConfirm, setRegConfirm] = React.useState("");
  const [editSubsOpen, setEditSubsOpen] = React.useState(false);
  const [regAy, setRegAy] = React.useState("2026-2027");
  const [regRemarks, setRegRemarks] = React.useState("");
  const [regSubjectsDraft, setRegSubjectsDraft] = React.useState<
    Array<{
      code: string;
      name: string;
      credits: string;
      subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
      internal: "yes" | "no";
      fromCatalog?: boolean;
    }>
  >([{ code: "", name: "", credits: "3", subjectType: "Theory", internal: "yes", fromCatalog: false }]);
  const [regCatalogMsg, setRegCatalogMsg] = React.useState("");
  const [regCatalogLoading, setRegCatalogLoading] = React.useState(false);

  // Sequential semester step progression & Mentor-approval gating flags
  const [cat1Saved, setCat1Saved] = React.useState(false);
  const [cat2Saved, setCat2Saved] = React.useState(false);
  const [cat3Saved, setCat3Saved] = React.useState(false);
  const [creditsSubmitted, setCreditsSubmitted] = React.useState(false);
  const [creditsDone, setCreditsDone] = React.useState(false);
  const [verificationSubmitted, setVerificationSubmitted] = React.useState(false);
  const [verified, setVerified] = React.useState(false);
  const [caSubmitted, setCaSubmitted] = React.useState(false);
  const [caDone, setCaDone] = React.useState(false);
  const [sgiSubmitted, setSgiSubmitted] = React.useState(false);
  const [sgiDone, setSgiDone] = React.useState(false);
  const [submittedAdditions, setSubmittedAdditions] = React.useState<
    Array<{ code: string; name: string; credits: number }>
  >([]);
  const [submittedDeletions, setSubmittedDeletions] = React.useState<
    Array<{ code: string; name: string; credits: number }>
  >([]);
  const [stepRejection, setStepRejection] = React.useState<{
    step: string;
    reason: string;
  } | null>(null);
  const [caInputs, setCaInputs] = React.useState<
    Record<string, { scored: string; max: string; grade: string }>
  >({});
  const [catDrafts, setCatDrafts] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    setUploadError("");
    if (isLiveSupabase && liveBundle) {
      setSubjectsState(sortSubjectsDefaultOrder(liveBundle.subjects));
      setStagedAdditions([]);
      setStagedDeletionIds([]);
      setCat1Saved(liveBundle.cat1Saved);
      setCat2Saved(liveBundle.cat2Saved);
      setCat3Saved(liveBundle.cat3Saved);
      setCreditsSubmitted(liveBundle.creditSubjectsSubmitted);
      setCreditsDone(liveBundle.creditSubjectsApproved);
      setVerificationSubmitted(liveBundle.verificationSubmitted);
      setVerified(liveBundle.verificationApproved);
      setCaSubmitted(liveBundle.finalCaSubmitted);
      setCaDone(liveBundle.finalCaApproved);
      setSgiSubmitted(liveBundle.sgiSubmitted);
      setSgiDone(liveBundle.sgiApproved);

      const pendingOrApprovedVerifReq =
        liveBundle.requests.find(
          (r) => r.approvalType === "VERIFICATION" && r.status === "PENDING"
        ) ??
        liveBundle.requests.find(
          (r) => r.approvalType === "VERIFICATION" && r.status === "APPROVED"
        );
      const verifPayload =
        pendingOrApprovedVerifReq?.payload &&
        typeof pendingOrApprovedVerifReq.payload === "object"
          ? ((pendingOrApprovedVerifReq.payload.snapshot &&
            typeof pendingOrApprovedVerifReq.payload.snapshot === "object"
              ? pendingOrApprovedVerifReq.payload.snapshot
              : pendingOrApprovedVerifReq.payload) as Record<string, unknown>)
          : null;

      const latestCreditReq =
        liveBundle.requests.find(
          (r) => r.approvalType === "CREDIT_SUBJECTS" && r.status === "PENDING"
        ) ??
        liveBundle.requests.find(
          (r) => r.approvalType === "CREDIT_SUBJECTS" && r.status === "APPROVED"
        );

      const verifAdds = Array.isArray(verifPayload?.requested_added_papers)
        ? (verifPayload.requested_added_papers as Array<Record<string, unknown>>).map((a) => ({
            code: String(a.code ?? ""),
            name: String(a.full_name ?? a.name ?? ""),
            credits: Number(a.credits ?? 0),
          }))
        : [];
      const verifDels = Array.isArray(verifPayload?.requested_deleted_papers)
        ? (verifPayload.requested_deleted_papers as Array<Record<string, unknown>>).map((d) => ({
            code: String(d.code ?? ""),
            name: String(d.full_name ?? d.name ?? ""),
            credits: Number(d.credits ?? 0),
          }))
        : [];

      if (verifAdds.length > 0 || verifDels.length > 0) {
        setSubmittedAdditions(verifAdds);
        setSubmittedDeletions(verifDels);
      } else if (latestCreditReq) {
        const adds = Array.isArray(latestCreditReq.payload?.additions)
          ? (latestCreditReq.payload.additions as Array<Record<string, unknown>>).map((a) => ({
              code: String(a.code ?? ""),
              name: String(a.full_name ?? a.name ?? ""),
              credits: Number(a.credits ?? 0),
            }))
          : [];
        const dels = Array.isArray(latestCreditReq.payload?.deletions)
          ? (latestCreditReq.payload.deletions as Array<Record<string, unknown>>).map((d) => ({
              code: String(d.code ?? ""),
              name: String(d.full_name ?? d.name ?? ""),
              credits: Number(d.credits ?? 0),
            }))
          : [];
        setSubmittedAdditions(adds);
        setSubmittedDeletions(dels);
      } else {
        const addedSet = new Set(liveBundle.creditAddedSubjectIds ?? []);
        setSubmittedAdditions(
          liveBundle.subjects
            .filter((s) => addedSet.has(s.id))
            .map((s) => ({ code: s.code, name: s.name, credits: s.credits }))
        );
        setSubmittedDeletions(
          (liveBundle.removedSubjects ?? []).map((s) => ({
            code: s.code,
            name: s.name,
            credits: s.credits,
          }))
        );
      }

      setStepRejection(
        liveBundle.latestRejection
          ? { step: liveBundle.latestRejection.step, reason: liveBundle.latestRejection.reason }
          : null
      );

      if (liveBundle.academics && !liveBundle.academics.isInvalidated && (liveBundle.academics.isCurrent || liveBundle.academics.approvalStatus === "PENDING")) {
        setPrevGpa(
          liveBundle.academics.prevGpa !== null && liveBundle.academics.prevGpa !== undefined
            ? String(liveBundle.academics.prevGpa)
            : ""
        );
        setAttendanceInput(
          liveBundle.linkAttendanceWithSgi
            ? liveBundle.linkedAttendancePct !== null &&
              liveBundle.linkedAttendancePct !== undefined
              ? String(liveBundle.linkedAttendancePct)
              : liveBundle.academics.attendancePct !== null &&
                  liveBundle.academics.attendancePct !== undefined
                ? String(liveBundle.academics.attendancePct)
                : ""
            : liveBundle.academics.attendancePct !== null &&
                liveBundle.academics.attendancePct !== undefined
              ? String(liveBundle.academics.attendancePct)
              : ""
        );
        setCaGpa(
          liveBundle.academics.gpa !== null && liveBundle.academics.gpa !== undefined
            ? String(liveBundle.academics.gpa)
            : ""
        );
        setCaCgpa(
          liveBundle.academics.cgpa !== null && liveBundle.academics.cgpa !== undefined
            ? String(liveBundle.academics.cgpa)
            : ""
        );
        const projSource =
          liveBundle.academics.approvedProjectsPayload ??
          liveBundle.academics.submittedProjectsPayload;
        if (projSource) {
          setMiniProjects(String(projSource.miniProjects));
          setMainProjects(String(projSource.mainProjects));
          setOtherProjects(projSource.otherProjects);
        } else {
          setMiniProjects("");
          setMainProjects("");
          setOtherProjects([]);
        }

        const latestSgiReq = liveBundle.requests.find(
          (r) =>
            r.approvalType === "SGI_CALCULATION" &&
            (r.status === "APPROVED" || r.status === "PENDING")
        );
        const rawInputs =
          latestSgiReq?.payload &&
          typeof latestSgiReq.payload === "object" &&
          latestSgiReq.payload.inputs &&
          typeof latestSgiReq.payload.inputs === "object"
            ? (latestSgiReq.payload.inputs as Record<string, unknown>)
            : null;
        if (rawInputs) {
          setCreditCourses(Number(rawInputs.credit_courses ?? 0) || 0);
          setCodingPlatforms(Number(rawInputs.coding_platforms ?? 0) || 0);
          setNormalCourses(Number(rawInputs.normal_courses ?? 0) || 0);
          setLeaderWin(Number(rawInputs.leader_win ?? 0) || 0);
          setMemberWin(Number(rawInputs.member_win ?? 0) || 0);
          setLeaderPlace(Number(rawInputs.leader_place ?? 0) || 0);
          setMemberPlace(Number(rawInputs.member_place ?? 0) || 0);
          setParticipation(Number(rawInputs.participation ?? 0) || 0);
          setWorkshop(Number(rawInputs.workshop ?? 0) || 0);
        } else {
          setCreditCourses(0);
          setCodingPlatforms(0);
          setNormalCourses(0);
          setLeaderWin(0);
          setMemberWin(0);
          setLeaderPlace(0);
          setMemberPlace(0);
          setParticipation(0);
          setWorkshop(0);
        }
      } else {
        const lastVerifiedSnap = [...(liveBundle.academics?.historicalSnapshots ?? [])]
          .reverse()
          .find((snap) => snap.wasVerifiedAtArchive || snap.approvalStatus === "VERIFIED");
        const latestApprovedVerifReq = liveBundle.requests.find(
          (r) => r.approvalType === "VERIFICATION" && r.status === "APPROVED"
        );
        const latestApprovedFinalCaReq = liveBundle.requests.find(
          (r) => r.approvalType === "FINAL_CA_GRADES" && r.status === "APPROVED"
        );
        const extractRemarkMetric = (text: string | undefined, pattern: RegExp): string | null => {
          if (!text) return null;
          const m = text.match(pattern);
          return m?.[1] ?? null;
        };
        const remarkPrevGpa = extractRemarkMetric(
          latestApprovedVerifReq?.studentRemarks,
          /Prev\s*GPA:\s*([0-9]+(?:\.[0-9]+)?)/i
        );
        const remarkAttendance = extractRemarkMetric(
          latestApprovedVerifReq?.studentRemarks,
          /Attendance:\s*([0-9]+(?:\.[0-9]+)?)/i
        );
        const remarkGpa = extractRemarkMetric(
          latestApprovedFinalCaReq?.studentRemarks,
          /(?:^|[\s,])GPA:\s*([0-9]+(?:\.[0-9]+)?)/i
        );
        const remarkCgpa = extractRemarkMetric(
          latestApprovedFinalCaReq?.studentRemarks,
          /CGPA:\s*([0-9]+(?:\.[0-9]+)?)/i
        );

        const preservedPrevGpa =
          remarkPrevGpa ??
          (liveBundle.academics?.prevGpa !== null && liveBundle.academics?.prevGpa !== undefined
            ? String(liveBundle.academics.prevGpa)
            : lastVerifiedSnap?.prevGpa !== null && lastVerifiedSnap?.prevGpa !== undefined
              ? String(lastVerifiedSnap.prevGpa)
              : null);
        const preservedGpa =
          remarkGpa ??
          (liveBundle.academics?.gpa !== null && liveBundle.academics?.gpa !== undefined
            ? String(liveBundle.academics.gpa)
            : lastVerifiedSnap?.gpa !== null && lastVerifiedSnap?.gpa !== undefined
              ? String(lastVerifiedSnap.gpa)
              : null);
        const preservedCgpa =
          remarkCgpa ??
          (liveBundle.academics?.cgpa !== null && liveBundle.academics?.cgpa !== undefined
            ? String(liveBundle.academics.cgpa)
            : lastVerifiedSnap?.cgpa !== null && lastVerifiedSnap?.cgpa !== undefined
              ? String(lastVerifiedSnap.cgpa)
              : null);
        const preservedManualAtt =
          remarkAttendance ??
          (lastVerifiedSnap?.attendancePct !== null && lastVerifiedSnap?.attendancePct !== undefined
            ? String(lastVerifiedSnap.attendancePct)
            : null);

        setPrevGpa(preservedPrevGpa ?? "");
        setAttendanceInput(
          liveBundle.linkAttendanceWithSgi &&
            liveBundle.linkedAttendancePct !== null &&
            liveBundle.linkedAttendancePct !== undefined
            ? String(liveBundle.linkedAttendancePct)
            : preservedManualAtt ?? ""
        );
        setCaGpa(preservedGpa ?? "");
        setCaCgpa(preservedCgpa ?? "");
        setCreditCourses(0);
        setCodingPlatforms(0);
        setNormalCourses(0);
        setMiniProjects("");
        setMainProjects("");
        setOtherProjects([]);
        setLeaderWin(0);
        setMemberWin(0);
        setLeaderPlace(0);
        setMemberPlace(0);
        setParticipation(0);
        setWorkshop(0);
        setRegConfirm("");
      }

      const caMaxStr = String(liveBundle.rule.caMax ?? 100);
      const initialCa: Record<string, { scored: string; max: string; grade: string }> = {};
      const initialCatDrafts: Record<string, string> = {};
      liveBundle.subjects.forEach((s) => {
        initialCa[s.id] =
          s.finalCa.state === "published"
            ? {
                scored: String(s.finalCa.score),
                max: String(s.finalCa.maxScore),
                grade: s.grade ?? "",
              }
            : { scored: "", max: caMaxStr, grade: s.grade ?? "" };
        initialCatDrafts[`${s.id}:cat1`] = getRawInputString(s.cat1);
        initialCatDrafts[`${s.id}:cat2`] = getRawInputString(s.cat2);
        initialCatDrafts[`${s.id}:cat3`] = getRawInputString(s.cat3);
      });
      setCaInputs(initialCa);
      setCatDrafts(initialCatDrafts);
      if (liveBundle.batchAcademicYearLabel) {
        setRegAy(liveBundle.batchAcademicYearLabel);
      } else if (liveBundle.academicYearLabel) {
        setRegAy(liveBundle.academicYearLabel);
      }
      return;
    }

    setTab("overview");
    setWorkflowToast("");
    if (semester) {
      setSubjectsState(sortSubjectsDefaultOrder(semester.subjects));
      setStagedAdditions([]);
      setStagedDeletionIds([]);
      setSubmittedAdditions([]);
      setSubmittedDeletions([]);
      setStepRejection(null);
      const completed =
        semester.status === "Completed" || semester.status === "Finalized";
      setCat1Saved(completed);
      setCat2Saved(completed);
      setCat3Saved(completed);
      setCreditsSubmitted(completed);
      setCreditsDone(completed);
      setVerificationSubmitted(completed);
      setVerified(completed);
      setCaSubmitted(completed);
      setCaDone(completed);
      setSgiSubmitted(completed && semester.sgiScore !== null);
      setSgiDone(completed && semester.sgiScore !== null);

      const initialCa: Record<string, { scored: string; max: string; grade: string }> = {};
      const initialCatDrafts: Record<string, string> = {};
      semester.subjects.forEach((s) => {
        initialCa[s.id] =
          s.finalCa.state === "published"
            ? {
                scored: String(s.finalCa.score),
                max: String(s.finalCa.maxScore),
                grade: s.grade ?? "",
              }
            : { scored: "", max: "100", grade: s.grade ?? "" };
        initialCatDrafts[`${s.id}:cat1`] = getRawInputString(s.cat1);
        initialCatDrafts[`${s.id}:cat2`] = getRawInputString(s.cat2);
        initialCatDrafts[`${s.id}:cat3`] = getRawInputString(s.cat3);
      });
      setCaInputs(initialCa);
      setCatDrafts(initialCatDrafts);
    }
  }, [semester, isLiveSupabase, liveBundle]);

  React.useEffect(() => {
    if (!isLiveSupabase) return;
    const needsRegistrationSubjects =
      !liveBundle ||
      !liveBundle.exists ||
      liveBundle.workflowStatus === "REJECTED" ||
      (liveBundle.registrationApproved && liveBundle.subjects.length === 0);
    if (!needsRegistrationSubjects) return;

    let cancelled = false;
    setRegCatalogLoading(true);
    setRegCatalogMsg("");
    if (liveBundle?.academicYearLabel) {
      setRegAy(liveBundle.academicYearLabel);
    }
    supabaseSemesterWorkflowApi
      .fetchCatalogSubjectsForStudent({
        department: session?.department,
        batchNo: session?.batch,
        semesterNo: semesterNumber,
      })
      .then((catalog) => {
        if (cancelled) return;
        if (catalog.length > 0) {
          setRegSubjectsDraft(
            catalog.map((c) => ({
              code: c.code,
              name: c.fullName,
              credits: String(c.credits),
              subjectType: c.subjectType,
              internal: c.isInternal ? "yes" : "no",
              fromCatalog: true,
            }))
          );
          setRegCatalogMsg(
            `Loaded ${catalog.length} institutional curriculum subject(s) for Semester ${semesterNumber} with Admin-fixed INTERNAL / NON INTERNAL settings.`
          );
        } else {
          setRegSubjectsDraft([
            { code: "", name: "", credits: "3", subjectType: "Theory", internal: "yes", fromCatalog: false },
          ]);
          setRegCatalogMsg(
            `No pre-configured curriculum subjects matched Semester ${semesterNumber}. Enter your subjects below to submit with your registration.`
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRegSubjectsDraft([
            { code: "", name: "", credits: "3", subjectType: "Theory", internal: "yes" },
          ]);
          setRegCatalogMsg("Enter your Semester subjects below before submitting for Mentor approval.");
        }
      })
      .finally(() => {
        if (!cancelled) setRegCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isLiveSupabase,
    liveBundle?.exists,
    liveBundle?.workflowStatus,
    liveBundle?.registrationApproved,
    liveBundle?.subjects.length,
    liveBundle?.academicYearLabel,
    semesterNumber,
    session?.department,
    session?.batch,
  ]);

  const showToast = (msg: string) => {
    setWorkflowToast(msg);
    window.setTimeout(() => setWorkflowToast(""), 4000);
  };

  if (!isLiveSupabase && !allowMockPreview) {
    return (
      <AppShell title={`Semester ${semesterNumber}`}>
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified Supabase student account to load and submit semester records."
        />
      </AppShell>
    );
  }

  if (loading && !queryState) {
    return (
      <AppShell title={`Semester ${semesterNumber}`} subtitle="Loading semester record...">
        <Skeleton className="h-80 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="Semester Detail">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!semester) {
    return (
      <AppShell title="Semester Not Found">
        <EmptyState
          title={`Semester ${semesterNumber} record was not found`}
          description="Select a valid semester between Semester 1 and Semester 8."
          actionLabel="Back to Academics"
          onAction={() => {
            window.location.href = "/academics";
          }}
        />
      </AppShell>
    );
  }

  const isAdminSemesterFrozen = Boolean(
    isLiveSupabase &&
      liveBundle?.batchSemesterStatus &&
      liveBundle.batchSemesterStatus !== "OPEN"
  );

  const workflow = evaluateSemesterWorkflowStage({
    semesterStatus: semester.status,
    adminSemesterStatus: isLiveSupabase ? (liveBundle?.batchSemesterStatus ?? null) : null,
    subjects: subjectsState.map((s) => ({
      isInternal: s.isInternal,
      cat1State: s.cat1.state,
      cat2State: s.cat2.state,
      cat3State: s.cat3.state,
    })),
    cat1Saved,
    cat2Saved,
    cat3Saved,
    creditsSubmitted: creditsSubmitted && !creditsDone,
    creditsDone,
    verificationSubmitted: verificationSubmitted && !verified,
    verified,
    caSubmitted: caSubmitted && !caDone,
    caDone,
    sgiSubmitted: sgiSubmitted && !sgiDone,
    sgiDone,
  });

  const isCatSlotLocked = (examKey: "cat1" | "cat2" | "cat3"): boolean => {
    if (examKey === "cat1") return workflow.cat1Locked;
    if (examKey === "cat2") return workflow.cat2Locked;
    return workflow.cat3Locked;
  };

  const isReadOnly = workflow.isReadOnly;
  const internalSubs = subjectsState.filter((s) => s.isInternal);
  const nonInternalSubs = subjectsState.filter((s) => !s.isInternal);

  const getSlotMaxMark = (
    subjectId: string,
    examKey: "cat1" | "cat2" | "cat3"
  ): number => {
    if (liveBundle) {
      return examKey === "cat1"
        ? liveBundle.rule.cat1Max
        : examKey === "cat2"
          ? liveBundle.rule.cat2Max
          : liveBundle.rule.cat3Max;
    }
    const current = subjectsState.find((s) => s.id === subjectId)?.[examKey];
    if (current?.state === "published" && current.maxScore > 0) {
      return current.maxScore;
    }
    const initial = semester.subjects.find((s) => s.id === subjectId)?.[examKey];
    if (initial?.state === "published" && initial.maxScore > 0) {
      return initial.maxScore;
    }
    return 100;
  };

  const catTotals = calculateCatTotals(
    subjectsState.map((s) => {
      const c1 = extractCatCellValue(s.cat1, getSlotMaxMark(s.id, "cat1"));
      const c2 = extractCatCellValue(s.cat2, getSlotMaxMark(s.id, "cat2"));
      const c3 = extractCatCellValue(s.cat3, getSlotMaxMark(s.id, "cat3"));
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

  const parseManualNonNegativeInt = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
  };
  const parsedMiniProjects = parseManualNonNegativeInt(miniProjects);
  const parsedMainProjects = parseManualNonNegativeInt(mainProjects);
  const projectsInputsValid = parsedMiniProjects !== null && parsedMainProjects !== null;

  const linkAttendanceWithSgi = isLiveSupabase ? Boolean(liveBundle?.linkAttendanceWithSgi) : false;
  const linkedAttendancePct = isLiveSupabase ? (liveBundle?.linkedAttendancePct ?? null) : null;
  const linkedAttendanceHalfDays = isLiveSupabase ? (liveBundle?.linkedAttendanceHalfDays ?? 0) : 0;
  const linkedAttendanceMissing = linkAttendanceWithSgi && linkedAttendancePct === null;

  const liveSgiPreview = calculateSgiBreakdown(
    {
      cat1OutOf10: catTotals.cat1OutOf10,
      cat2OutOf10: catTotals.cat2OutOf10,
      cat3OutOf10: catTotals.cat3OutOf10,
      gpa: parseSafeBoundedNumber(caGpa, 0, 10, semester.gpa ?? 0),
      cgpa: parseSafeBoundedNumber(caCgpa, 0, 10, semester.cgpa ?? 0),
      prevGpa: parseSafeBoundedNumber(prevGpa, 0, 10, 0),
      attendancePct: parseSafeBoundedNumber(
        linkAttendanceWithSgi ? (linkedAttendancePct ?? semester.attendancePct ?? 0) : attendanceInput,
        0,
        100,
        semester.attendancePct ?? 0
      ),
      creditCourses: parseSafeBoundedNumber(creditCourses, 0, 100, 0),
      codingPlatforms: parseSafeBoundedNumber(codingPlatforms, 0, 100, 0),
      normalCourses: parseSafeBoundedNumber(normalCourses, 0, 100, 0),
      miniProjects: parsedMiniProjects ?? 0,
      mainProjects: parsedMainProjects ?? 0,
      otherProjects: otherProjects.map((item) => ({
        name: item.name,
        count: parseSafeBoundedNumber(item.count, 0, 100, 0),
        points: parseSafeBoundedNumber(item.points, 0, 100, 0),
      })),
      leaderWin: parseSafeBoundedNumber(leaderWin, 0, 100, 0),
      memberWin: parseSafeBoundedNumber(memberWin, 0, 100, 0),
      leaderPlace: parseSafeBoundedNumber(leaderPlace, 0, 100, 0),
      memberPlace: parseSafeBoundedNumber(memberPlace, 0, 100, 0),
      participation: parseSafeBoundedNumber(participation, 0, 100, 0),
      workshop: parseSafeBoundedNumber(workshop, 0, 100, 0),
    },
    liveBundle?.rule.ruleConfig
  );

  const handleCatCellChange = (
    subjectId: string,
    examKey: "cat1" | "cat2" | "cat3",
    raw: string
  ) => {
    if (isCatSlotLocked(examKey)) return;
    const slotMax = getSlotMaxMark(subjectId, examKey);
    setCatDrafts((prev) => ({ ...prev, [`${subjectId}:${examKey}`]: raw }));
    const trimmed = raw.trim();
    const token = parseCatToken(raw, slotMax);
    if (trimmed === "") {
      setUploadError("");
      setSubjectsState((prev) =>
        prev.map((s) =>
          s.id === subjectId ? { ...s, [examKey]: { state: "not_published" } } : s
        )
      );
      return;
    }
    if (token === null) return;
    setUploadError("");
    setSubjectsState((prev) =>
      prev.map((s) => {
        if (s.id !== subjectId) return s;
        let nextCell: MarkCellValue;
        if (token === "nil") nextCell = { state: "nil" };
        else if (token === 0 && trimmed.toUpperCase() === "AB") nextCell = { state: "absent" };
        else nextCell = { state: "published", score: token, maxScore: slotMax };
        return { ...s, [examKey]: nextCell };
      })
    );
  };

  const handleCatCellEdit = (
    subjectId: string,
    examKey: "cat1" | "cat2" | "cat3",
    raw: string
  ) => {
    if (isCatSlotLocked(examKey)) return;
    const slotMax = getSlotMaxMark(subjectId, examKey);
    const trimmed = raw.trim();
    const token = parseCatToken(raw, slotMax);
    if (trimmed !== "" && token === null) {
      setUploadError(
        `CAT marks must be 0–${slotMax}, AB (Absent = 0), or NIL (Exam not conducted).`
      );
      return;
    }
    handleCatCellChange(subjectId, examKey, raw);
  };

  const handleStageAddition = (e: React.FormEvent) => {
    e.preventDefault();
    if (!workflow.canSubmitCredits) return;
    if (!newCreditName.trim() || !newCreditCode.trim()) return;
    setStagedAdditions((prev) => [
      ...prev,
      {
        tempId: `tmp-${Date.now()}`,
        name: newCreditName.trim(),
        code: newCreditCode.trim().toUpperCase(),
        credits: Math.max(1, Number.parseInt(newCreditCredits, 10) || 2),
      },
    ]);
    setNewCreditName("");
    setNewCreditCode("");
  };

  const expectedConfirmId = isLiveSupabase
    ? (session?.identifier ?? "").trim().toUpperCase() || "INT22CSE0048"
    : "INT22CSE0048";

  const registrationBlockedBySemester =
    isLiveSupabase &&
    Boolean(liveBundle) &&
    !liveBundle?.exists &&
    liveBundle?.batchSemesterStatus !== undefined &&
    liveBundle?.batchSemesterStatus !== "OPEN";

  const handleRegisterSemester = async () => {
    if (!isLiveSupabase || submittingStep) return;
    setUploadError("");
    if (registrationBlockedBySemester) {
      setUploadError(
        liveBundle?.batchSemesterStatus
          ? `Semester ${semester?.semesterNumber ?? semesterNumber} for your batch is ${liveBundle.batchSemesterStatus}. SGI registration is closed.`
          : `Semester ${semester?.semesterNumber ?? semesterNumber} has not been created by Admin for your batch yet. SGI semester registration is unavailable.`
      );
      return;
    }
    const nonEmptyRows = regSubjectsDraft.filter((r) => r.code.trim() || r.name.trim());
    if (nonEmptyRows.length === 0) {
      setUploadError(
        "Add at least one semester subject (Code & Name) before submitting registration for Mentor approval."
      );
      return;
    }
    const seenCodes = new Set<string>();
    const preparedSubjects: Array<{
      code: string;
      fullName: string;
      shortName: string;
      subjectType: "Theory" | "Lab" | "Integrated" | "Elective";
      credits: number;
      isInternal: boolean;
    }> = [];
    for (const row of nonEmptyRows) {
      const code = row.code.trim().toUpperCase();
      const fullName = row.name.trim();
      const credits = Number.parseInt(row.credits, 10);
      if (!code || !fullName) {
        setUploadError("Every subject row must include both Subject Code and Subject Name.");
        return;
      }
      if (seenCodes.has(code)) {
        setUploadError(`Duplicate subject code "${code}" found. Keep each subject code unique.`);
        return;
      }
      if (!Number.isFinite(credits) || credits < 0 || credits > 10) {
        setUploadError(`Credits for ${code} must be between 0 and 10.`);
        return;
      }
      seenCodes.add(code);
      preparedSubjects.push({
        code,
        fullName,
        shortName: fullName.slice(0, 16),
        subjectType: row.subjectType,
        credits,
        isInternal: row.internal === "yes",
      });
    }

    setSubmittingStep("REGISTER");
    try {
      await supabaseSemesterWorkflowApi.registerSemester(
        semesterNumber,
        regAy.trim() || undefined,
        regRemarks.trim() || undefined,
        preparedSubjects
      );
      setRegRemarks("");
      await reload();
      showToast(
        `Semester ${semesterNumber} registration (${preparedSubjects.length} subject(s)) submitted for Mentor approval.`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to register semester.");
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleWithdrawPendingRequest = async (
    stepType:
      | "SEMESTER_REGISTRATION"
      | "CREDIT_SUBJECTS"
      | "VERIFICATION"
      | "FINAL_CA_GRADES"
      | "SGI_CALCULATION"
  ) => {
    if (!isLiveSupabase || !liveBundle || submittingStep) return;
    const pendingReq = liveBundle.requests.find(
      (r) => r.approvalType === stepType && r.status === "PENDING"
    );
    if (!pendingReq) {
      setUploadError(`No pending ${stepType.replace(/_/g, " ")} approval request found to withdraw.`);
      return;
    }
    setUploadError("");
    setSubmittingStep(`WITHDRAW_${stepType}`);
    try {
      await supabaseSemesterWorkflowApi.withdrawApproval(pendingReq.id, "Withdrawn by student");
      await reload();
      showToast(`${stepType.replace(/_/g, " ")} approval request withdrawn.`);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to withdraw pending approval request."
      );
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleSaveAndLockCat = async (examKey: "cat1" | "cat2" | "cat3") => {
    if (isCatSlotLocked(examKey) || submittingStep) return;
    const missing = internalSubs.filter(
      (s) =>
        s[examKey].state !== "published" &&
        s[examKey].state !== "absent" &&
        s[examKey].state !== "nil"
    );
    if (missing.length > 0) {
      setUploadError(
        `Complete ${examKey.toUpperCase()} marks (0–Max, AB, or NIL) for all internal subjects before locking.`
      );
      return;
    }

    if (isLiveSupabase) {
      if (!liveBundle?.workflowId) {
        setUploadError("Semester workflow is not active yet.");
        return;
      }
      setUploadError("");
      setSubmittingStep(examKey);
      try {
        const entries = internalSubs.map((s) => {
          const cell = s[examKey];
          if (cell.state === "published") {
            return {
              subject_record_id: s.id,
              state: "published" as const,
              marks: cell.score,
            };
          }
          if (cell.state === "absent") {
            return {
              subject_record_id: s.id,
              state: "absent" as const,
              marks: 0,
            };
          }
          return {
            subject_record_id: s.id,
            state: "nil" as const,
            marks: null,
          };
        });
        await supabaseSemesterWorkflowApi.saveCatMarks(
          liveBundle.workflowId,
          examKey.toUpperCase() as CatSlot,
          entries
        );
        await reload();
        showToast(`${examKey.toUpperCase()} marks submitted & locked in database.`);
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : `Failed to submit ${examKey.toUpperCase()} marks.`
        );
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    if (!allowMockPreview) return;
    setUploadError("");
    if (examKey === "cat1") {
      setCat1Saved(true);
      showToast("[Local Preview] CAT 1 marks locked locally.");
    } else if (examKey === "cat2") {
      setCat2Saved(true);
      showToast("[Local Preview] CAT 2 marks locked locally.");
    } else {
      setCat3Saved(true);
      showToast("[Local Preview] CAT 3 marks locked locally.");
    }
  };

  const handleCompleteCreditSubjects = async () => {
    if (!workflow.canSubmitCredits || submittingStep) {
      if (!workflow.canSubmitCredits) {
        setUploadError(
          "Submit and lock CAT 1, CAT 2, and CAT 3 marks before submitting Credit Subjects."
        );
      }
      return;
    }

    if (isLiveSupabase) {
      if (!liveBundle?.workflowId) {
        setUploadError("Semester workflow is not active yet.");
        return;
      }
      setUploadError("");
      setSubmittingStep("CREDIT_SUBJECTS");
      try {
        await supabaseSemesterWorkflowApi.submitCreditSubjects(
          liveBundle.workflowId,
          stagedAdditions.map((a) => ({
            code: a.code,
            full_name: a.name,
            short_name: a.name.slice(0, 16),
            subject_type: "Elective" as const,
            credits: a.credits,
          })),
          stagedDeletionIds
        );
        setStagedAdditions([]);
        setStagedDeletionIds([]);
        await reload();
        showToast("Credit Subjects submitted to Mentor for approval.");
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : "Failed to submit Credit Subjects."
        );
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    if (!allowMockPreview) return;
    const addedList = stagedAdditions.map((a) => ({
      code: a.code,
      name: a.name,
      credits: a.credits,
    }));
    const deletedList = subjectsState
      .filter((s) => stagedDeletionIds.includes(s.id))
      .map((s) => ({ code: s.code, name: s.name, credits: s.credits }));
    setSubmittedAdditions(addedList);
    setSubmittedDeletions(deletedList);
    setStepRejection(null);
    setUploadError("");
    setCreditsSubmitted(true);
    showToast(
      `[Local Preview] Credit Subjects simulated (+${addedList.length} additions, -${deletedList.length} deletions).`
    );
  };

  const handleMockApproveCredits = () => {
    if (!allowMockPreview || isLiveSupabase) return;
    const addedCount = stagedAdditions.length;
    const removedCount = stagedDeletionIds.length;
    if (addedCount > 0 || removedCount > 0) {
      const addedRecords: SemesterSubjectRecord[] = stagedAdditions.map((add) => ({
        id: add.tempId,
        semesterNumber,
        code: add.code,
        name: add.name,
        category: "Open Elective",
        credits: add.credits,
        isInternal: false,
        facultyName: "Credit Course Mentor",
        cat1: { state: "not_applicable" },
        cat2: { state: "not_applicable" },
        cat3: { state: "not_applicable" },
        assignmentOrPractical: { state: "not_published" },
        finalCa: { state: "not_published" },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Approved",
      }));
      setSubjectsState((prev) =>
        sortSubjectsDefaultOrder([
          ...prev.filter((s) => !stagedDeletionIds.includes(s.id)),
          ...addedRecords,
        ])
      );
      setCaInputs((prev) => {
        const next = { ...prev };
        for (const id of stagedDeletionIds) {
          delete next[id];
        }
        for (const add of addedRecords) {
          next[add.id] = { scored: "", max: "100", grade: "" };
        }
        return next;
      });
      setStagedAdditions([]);
      setStagedDeletionIds([]);
    }
    setStepRejection(null);
    setCreditsDone(true);
    showToast("[Local Preview Simulation] Credit Subjects simulated as approved (not saved to database).");
  };

  const handleMockRejectStep = (
    step: "CREDIT_SUBJECTS" | "VERIFICATION" | "FINAL_CA_GRADES" | "SGI_CALCULATION",
    reason: string
  ) => {
    if (!allowMockPreview || isLiveSupabase) return;
    setStepRejection({ step, reason });
    if (step === "CREDIT_SUBJECTS") {
      setCreditsSubmitted(false);
      setCreditsDone(false);
    } else if (step === "VERIFICATION") {
      setVerificationSubmitted(false);
      setVerified(false);
    } else if (step === "FINAL_CA_GRADES") {
      setCaSubmitted(false);
      setCaDone(false);
    } else {
      setSgiSubmitted(false);
      setSgiDone(false);
    }
    showToast(`[Local Preview Simulation] ${step.replace(/_/g, " ")} returned: ${reason}`);
  };

  const handleSubmitVerification = async () => {
    if (!workflow.canSubmitVerify || submittingStep) {
      if (!workflow.canSubmitVerify) {
        setUploadError("Credit Subjects must be approved by your Mentor before submitting Verification.");
      }
      return;
    }
    const parsedPrevGpa = Number.parseFloat(prevGpa);
    const parsedAttendance = linkAttendanceWithSgi
      ? linkedAttendancePct
      : Number.parseFloat(attendanceInput);
    if (!Number.isFinite(parsedPrevGpa) || parsedPrevGpa < 0 || parsedPrevGpa > 10) {
      setUploadError("Previous Semester GPA must be between 0 and 10.");
      return;
    }
    if (
      !linkAttendanceWithSgi &&
      (parsedAttendance === null || !Number.isFinite(parsedAttendance) || parsedAttendance < 0 || parsedAttendance > 100)
    ) {
      setUploadError("Semester Attendance % must be between 0 and 100.");
      return;
    }

    if (isLiveSupabase) {
      if (!liveBundle?.workflowId) {
        setUploadError("Semester workflow is not active yet.");
        return;
      }
      setUploadError("");
      setSubmittingStep("VERIFICATION");
      try {
        await supabaseSemesterWorkflowApi.submitVerification(
          liveBundle.workflowId,
          `Prev GPA: ${parsedPrevGpa.toFixed(2)}, Attendance: ${
            linkAttendanceWithSgi
              ? parsedAttendance !== null && Number.isFinite(parsedAttendance)
                ? `${parsedAttendance.toFixed(1)}% (Linked H1/H5)`
                : "Linked with Attendance (Pending)"
              : `${(parsedAttendance ?? 0).toFixed(1)}%`
          }`
        );
        await reload();
        showToast("Verification snapshot submitted for Mentor approval.");
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : "Failed to submit Verification."
        );
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    if (!allowMockPreview) return;
    setStepRejection(null);
    setUploadError("");
    setVerificationSubmitted(true);
    showToast("[Local Preview] Verification snapshot simulated as submitted.");
  };

  const handleUploadAcademicDocument = async (
    documentType: AcademicDocumentType,
    file: File | null | undefined
  ) => {
    if (!file || uploadingDocType) return;
    setUploadError("");
    setDocUploadError(null);
    setDocStatusMsg("");

    if (!isLiveSupabase) {
      if (!allowMockPreview) return;
      try {
        const validated = await validateAcademicDocumentFile(file);
        const format = getAcademicFormatLabel(validated.mimeType, validated.cleanFileName);
        setPreviewDocsMap((prev) => ({
          ...prev,
          [documentType]: {
            name: validated.cleanFileName,
            sizeBytes: validated.sizeBytes,
            format,
          },
        }));
        setDocStatusMsg(
          `[Local Preview] Validated ${validated.cleanFileName} (${format}, ${formatDocumentSizeLabel(validated.sizeBytes)}). Live upload requires an authenticated Supabase session.`
        );
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Invalid academic document selected.");
      }
      return;
    }

    if (!liveBundle?.workflowId || !session?.userId) {
      setUploadError("An active registered semester workflow and authenticated session are required.");
      return;
    }

    setUploadingDocType(documentType);
    try {
      const savedDoc = await uploadAndRegisterAcademicDocument({
        workflowId: liveBundle.workflowId,
        studentId: session.userId,
        rollNo: session.identifier,
        semesterNo: semesterNumber,
        academicYearLabel: liveBundle.academicYearLabel,
        documentType,
        file,
        existingDocuments: liveBundle.documents,
      });
      await reload();
      const format = getAcademicFormatLabel(savedDoc.mimeType, savedDoc.fileName);
      setDocStatusMsg(
        `${documentType === "RESULT_COPY" ? "Semester Result Copy" : "CA Mark Sheet"} "${savedDoc.fileName}" (${format}) saved persistently in private Storage.`
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unable to upload document to private storage.";
      setDocUploadError({ type: documentType, message, file });
      setUploadError(message);
    } finally {
      setUploadingDocType(null);
    }
  };

  const handleSubmitFinalCa = async () => {
    if (!workflow.canSubmitFinalCa || submittingStep || uploadingDocType) {
      if (uploadingDocType) {
        setUploadError("Please wait for the active document upload to finish before submitting Final CA Marks.");
      } else if (!workflow.canSubmitFinalCa) {
        setUploadError("Verification must be approved by your Mentor before submitting Final CA Marks.");
      }
      return;
    }
    const trimmedGpa = caGpa.trim();
    const trimmedCgpa = caCgpa.trim();
    const parsedGpa = trimmedGpa === "" ? null : Number(trimmedGpa);
    const parsedCgpa = trimmedCgpa === "" ? null : Number(trimmedCgpa);
    if (
      parsedGpa !== null &&
      (!Number.isFinite(parsedGpa) || parsedGpa < 0 || parsedGpa > 10)
    ) {
      setUploadError("Semester GPA must be between 0 and 10.");
      return;
    }
    if (
      parsedCgpa !== null &&
      (!Number.isFinite(parsedCgpa) || parsedCgpa < 0 || parsedCgpa > 10)
    ) {
      setUploadError("Cumulative CGPA must be between 0 and 10.");
      return;
    }
    const caMaxFallback = String(liveBundle?.rule.caMax ?? 100);
    const validation = validateFinalCaSubjectEntries(
      subjectsState.map((sub) => {
        const entry = caInputs[sub.id];
        return {
          id: sub.id,
          code: sub.code,
          name: sub.name,
          scored: entry?.scored ?? "",
          max: entry?.max ?? caMaxFallback,
          grade: entry?.grade ?? "",
        };
      })
    );
    if (!validation.ok) {
      setUploadError(validation.error);
      return;
    }

    if (isLiveSupabase) {
      if (!liveBundle?.workflowId) {
        setUploadError("Semester workflow is not active yet.");
        return;
      }
      setUploadError("");
      setSubmittingStep("FINAL_CA_GRADES");
      const remarksParts: string[] = [];
      if (parsedGpa !== null) remarksParts.push(`GPA: ${parsedGpa.toFixed(2)}`);
      if (parsedCgpa !== null) remarksParts.push(`CGPA: ${parsedCgpa.toFixed(2)}`);
      try {
        await supabaseSemesterWorkflowApi.submitFinalCaAndGrades(
          liveBundle.workflowId,
          subjectsState.map((sub) => ({
            subject_record_id: sub.id,
            final_ca_marks: validation.validated[sub.id].scored,
            final_ca_max_marks: validation.validated[sub.id].max,
            grade: validation.validated[sub.id].grade,
          })),
          remarksParts.length > 0 ? remarksParts.join(", ") : undefined
        );
        await reload();
        showToast("Final CA Marks & Grades submitted for Mentor approval.");
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : "Failed to submit Final CA & Grades."
        );
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    if (!allowMockPreview) return;
    setStepRejection(null);
    setUploadError("");
    setSubjectsState((prev) =>
      prev.map((sub) => {
        const validated = validation.validated[sub.id];
        return {
          ...sub,
          finalCa: { state: "published", score: validated.scored, maxScore: validated.max },
          grade: validated.grade,
        };
      })
    );
    setCaSubmitted(true);
    showToast("[Local Preview] Final CA Marks & Grades simulated as submitted.");
  };

  const handleSubmitSgi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workflow.canSubmitCalculateSgi || submittingStep) {
      if (!workflow.canSubmitCalculateSgi) {
        setUploadError("Verification and Final CA Marks must be approved before calculating SGI.");
      }
      return;
    }
    if (regConfirm.trim().toUpperCase() !== expectedConfirmId) {
      setUploadError(`Confirmation identifier must match ${expectedConfirmId} to submit SGI.`);
      return;
    }
    const parsedGpa = Number.parseFloat(caGpa);
    const parsedCgpa = Number.parseFloat(caCgpa);
    const parsedPrevGpa = Number.parseFloat(prevGpa);
    const parsedAttendance = linkAttendanceWithSgi
      ? linkedAttendancePct
      : Number.parseFloat(attendanceInput);
    if (linkAttendanceWithSgi && (parsedAttendance === null || !Number.isFinite(parsedAttendance))) {
      setUploadError(
        "Attendance is linked with SGI for this semester, but no H1/H5 attendance sessions have been recorded for you yet."
      );
      return;
    }
    if (!Number.isFinite(parsedGpa) || parsedGpa < 0 || parsedGpa > 10) {
      setUploadError("Enter a valid Semester GPA (0–10) before submitting SGI.");
      return;
    }
    if (!Number.isFinite(parsedCgpa) || parsedCgpa < 0 || parsedCgpa > 10) {
      setUploadError("Enter a valid Cumulative CGPA (0–10) before submitting SGI.");
      return;
    }
    if (!Number.isFinite(parsedPrevGpa) || parsedPrevGpa < 0 || parsedPrevGpa > 10) {
      setUploadError("Enter a valid Previous Semester GPA (0–10) before submitting SGI.");
      return;
    }
    if (
      parsedAttendance === null ||
      !Number.isFinite(parsedAttendance) ||
      parsedAttendance < 0 ||
      parsedAttendance > 100
    ) {
      setUploadError("Enter a valid Semester Attendance % (0–100) before submitting SGI.");
      return;
    }
    if (parsedMiniProjects === null || parsedMainProjects === null) {
      setUploadError(
        "Enter Mini Projects and Main Projects manually (missing entries do not automatically become 0)."
      );
      return;
    }
    const countFields = [
      creditCourses,
      codingPlatforms,
      normalCourses,
      parsedMiniProjects,
      parsedMainProjects,
      leaderWin,
      memberWin,
      leaderPlace,
      memberPlace,
      participation,
      workshop,
    ];
    if (
      countFields.some((n) => !Number.isFinite(n) || n < 0) ||
      otherProjects.some((item) => !Number.isFinite(item.count) || item.count < 0 || !Number.isFinite(item.points) || item.points < 0)
    ) {
      setUploadError("Skill, project, and activity counts must be non-negative.");
      return;
    }

    if (isLiveSupabase) {
      if (!liveBundle?.workflowId) {
        setUploadError("Semester workflow is not active yet.");
        return;
      }
      setUploadError("");
      setSubmittingStep("SGI_CALCULATION");
      try {
        await supabaseSemesterWorkflowApi.submitSgiCalculation({
          workflowId: liveBundle.workflowId,
          gpa: parsedGpa,
          prevGpa: parsedPrevGpa,
          cgpa: parsedCgpa,
          attendancePct: parsedAttendance,
          creditCourses,
          codingPlatforms,
          normalCourses,
          miniProjects: parsedMiniProjects,
          mainProjects: parsedMainProjects,
          otherProjects,
          leaderWin,
          memberWin,
          leaderPlace,
          memberPlace,
          participation,
          workshop,
        });
        await reload();
        showToast("SGI Calculation submitted to Mentor for final verification.");
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : "Failed to submit SGI calculation."
        );
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    if (!allowMockPreview) return;
    setStepRejection(null);
    setUploadError("");
    setSgiSubmitted(true);
    showToast(
      `[Local Preview] SGI Calculation simulated as submitted (Score: ${liveSgiPreview.finalSgi} — ${liveSgiPreview.gradeLabel}).`
    );
  };

  const handleTabChange = (nextTab: string) => {
    const allowedMap: Record<string, boolean> = {
      overview: true,
      cat1: workflow.canAccessCat1,
      cat2: workflow.canAccessCat2,
      cat3: workflow.canAccessCat3,
      credits: workflow.canAccessCredits,
      verify: workflow.canAccessVerify,
      "final-ca": workflow.canAccessFinalCa,
      sgi: workflow.canAccessCalculateSgi,
    };
    if (!allowedMap[nextTab]) return;
    setUploadError("");
    setTab(nextTab);
  };

  const pipelineSteps = [
    {
      step: 1,
      tabKey: "overview",
      title: "Overview",
      done: workflow.hasRegisteredSubjects,
      unlocked: true,
      hint: workflow.hasRegisteredSubjects ? "Subjects ready" : "Awaiting subjects",
    },
    {
      step: 2,
      tabKey: "cat1",
      title: "CAT 1 Marks",
      done: isReadOnly || cat1Saved,
      unlocked: workflow.canAccessCat1,
      hint: workflow.cat1Locked
        ? "Submitted & locked"
        : workflow.cat1Done
          ? "Ready to submit"
          : "Enter CAT 1",
    },
    {
      step: 3,
      tabKey: "cat2",
      title: "CAT 2 Marks",
      done: isReadOnly || cat2Saved,
      unlocked: workflow.canAccessCat2,
      hint: workflow.cat2Locked
        ? cat2Saved
          ? "Submitted & locked"
          : "Requires CAT 1"
        : workflow.cat2Done
          ? "Ready to submit"
          : "Enter CAT 2",
    },
    {
      step: 4,
      tabKey: "cat3",
      title: "CAT 3 Marks",
      done: isReadOnly || cat3Saved,
      unlocked: workflow.canAccessCat3,
      hint: workflow.cat3Locked
        ? cat3Saved
          ? "Submitted & locked"
          : "Requires CAT 1 & 2"
        : workflow.cat3Done
          ? "Ready to submit"
          : "Enter CAT 3",
    },
    {
      step: 5,
      tabKey: "credits",
      title: "Credit Subjects",
      done: isReadOnly || creditsDone,
      unlocked: workflow.canAccessCredits,
      hint: creditsDone
        ? "Approved"
        : creditsSubmitted
          ? "Pending Mentor Approval"
          : workflow.canAccessCredits
            ? "Add / remove papers"
            : "Requires CAT 1–3 locked",
    },
    {
      step: 6,
      tabKey: "verify",
      title: "Verification",
      done: isReadOnly || verified,
      unlocked: workflow.canAccessVerify,
      hint: verified
        ? "Approved"
        : verificationSubmitted
          ? "Pending Mentor Approval"
          : workflow.canAccessVerify
            ? "CAT + Credits check"
            : "Requires Credits Approval",
    },
    {
      step: 7,
      tabKey: "final-ca",
      title: "Final CA & Docs",
      done: isReadOnly || caDone,
      unlocked: workflow.canAccessFinalCa,
      hint: caDone
        ? "Approved"
        : caSubmitted
          ? "Pending Mentor Approval"
          : workflow.canAccessFinalCa
            ? "CA marks & grades"
            : "Requires Verification Approval",
    },
    {
      step: 8,
      tabKey: "sgi",
      title: "Calculate SGI",
      done: (semester.sgiScore !== null && isReadOnly) || sgiDone,
      unlocked: workflow.canAccessCalculateSgi,
      hint: sgiDone
        ? "Approved & Finalized"
        : sgiSubmitted
          ? "Pending Mentor Approval"
          : workflow.canAccessCalculateSgi
            ? "Compute SGI grade"
            : "Requires Final CA Approval",
    },
  ];

  const catExamConfigs: Array<{
    tabKey: "cat1" | "cat2" | "cat3";
    examKey: "cat1" | "cat2" | "cat3";
    label: string;
    stepNum: number;
    nextTabKey: "cat2" | "cat3" | "credits";
    nextLabel: string;
    total: number;
    max: number;
    outOf10: number;
    done: boolean;
    locked: boolean;
    saved: boolean;
  }> = [
    {
      tabKey: "cat1",
      examKey: "cat1",
      label: "CAT 1 Marks",
      stepNum: 2,
      nextTabKey: "cat2",
      nextLabel: "Next: Step 3 (CAT 2 Marks)",
      total: catTotals.cat1Total,
      max: catTotals.cat1Max,
      outOf10: catTotals.cat1OutOf10,
      done: workflow.cat1Done,
      locked: workflow.cat1Locked,
      saved: cat1Saved,
    },
    {
      tabKey: "cat2",
      examKey: "cat2",
      label: "CAT 2 Marks",
      stepNum: 3,
      nextTabKey: "cat3",
      nextLabel: "Next: Step 4 (CAT 3 Marks)",
      total: catTotals.cat2Total,
      max: catTotals.cat2Max,
      outOf10: catTotals.cat2OutOf10,
      done: workflow.cat2Done,
      locked: workflow.cat2Locked,
      saved: cat2Saved,
    },
    {
      tabKey: "cat3",
      examKey: "cat3",
      label: "CAT 3 Marks",
      stepNum: 4,
      nextTabKey: "credits",
      nextLabel: "Proceed to Step 5: Credit Subjects",
      total: catTotals.cat3Total,
      max: catTotals.cat3Max,
      outOf10: catTotals.cat3OutOf10,
      done: workflow.cat3Done,
      locked: workflow.cat3Locked,
      saved: cat3Saved,
    },
  ];

  return (
    <AppShell
      title={`Semester ${semester.semesterNumber}`}
      subtitle={`Academic Year ${semester.academicYear} · ${semester.status}`}
      breadcrumbs={[
        { label: "Student Portal", to: "/dashboard" },
        { label: "Academics", to: "/academics" },
        { label: `Semester ${semester.semesterNumber}` },
      ]}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
              <Link to="/academics">
                <ArrowLeft className="h-3.5 w-3.5" />
                All Semesters
              </Link>
            </Button>
            {semester.semesterNumber > 1 && (
              <Button asChild variant="ghost" size="sm" className="text-xs">
                <Link to={`/academics/semester/${semester.semesterNumber - 1}`}>
                  Prev Sem ({semester.semesterNumber - 1})
                </Link>
              </Button>
            )}
            {semester.semesterNumber < 8 && (
              <Button asChild variant="ghost" size="sm" className="gap-1 text-xs">
                <Link to={`/academics/semester/${semester.semesterNumber + 1}`}>
                  Next Sem ({semester.semesterNumber + 1})
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            )}
          </div>

          {workflow.canPrintReport ? (
            <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
              <Link to="/reports">
                <FileBarChart2 className="h-3.5 w-3.5 text-primary" />
                Semester Report
              </Link>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled
              title="Complete Steps 1–8 (Calculate SGI) to unlock Print Report"
              className="gap-1.5 text-xs"
            >
              <Lock className="h-3.5 w-3.5" />
              Semester Report
            </Button>
          )}
        </div>

        {workflowToast && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {workflowToast}
          </div>
        )}
        {uploadError && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            {uploadError}
          </div>
        )}

        {/* Single Unified 8-Step Sequential Workflow Bar + Content Tabs */}
        <Tabs value={tab} onValueChange={handleTabChange}>
          <Card className="mb-5">
            <CardContent className="p-3.5 sm:p-4">
              <TabsList className="grid h-auto w-full grid-cols-2 gap-2 bg-transparent p-0 sm:grid-cols-4 lg:grid-cols-8">
                {pipelineSteps.map((st) => (
                  <TabsTrigger
                    key={st.step}
                    value={st.tabKey}
                    disabled={!st.unlocked}
                    className={`flex h-auto w-full flex-col items-start justify-start whitespace-normal rounded-xl border p-2.5 text-left text-xs transition data-[state=active]:ring-2 data-[state=active]:ring-primary/35 ${
                      st.done
                        ? "border-emerald-500/35 bg-emerald-500/8 text-foreground hover:border-emerald-500/60 data-[state=active]:border-emerald-500"
                        : st.unlocked
                          ? "border-primary/35 bg-primary/5 text-foreground hover:border-primary data-[state=active]:border-primary data-[state=active]:bg-primary/12"
                          : "border-border/70 bg-muted/25 text-muted-foreground opacity-65"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="font-mono text-[10px] font-semibold text-muted-foreground">
                        STEP 0{st.step}
                      </span>
                      {st.done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : !st.unlocked ? (
                        <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />
                      ) : null}
                    </div>
                    <div className="mt-1 font-semibold leading-tight text-foreground">
                      {st.title}
                    </div>
                    <div className="mt-0.5 text-[10px] leading-tight text-muted-foreground">
                      {st.hint}
                    </div>
                  </TabsTrigger>
                ))}
              </TabsList>
            </CardContent>
          </Card>

          {/* TAB 1: Overview */}
          <TabsContent value="overview" className="space-y-4">
            {isLiveSupabase && liveBundle && liveBundle.reopenedCount > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                <strong>Workflow Reopened ({liveBundle.reopenedCount}×):</strong>{" "}
                {liveBundle.lastReopenedReason ?? "Authorized Mentor/Admin reopen."} Downstream steps require fresh submission and verification.
              </div>
            )}

            {isLiveSupabase &&
              liveBundle &&
              resolveAcademicResultState(liveBundle.academics).kind === "INVALIDATED" && (
                <div className="rounded-xl border border-red-400/50 bg-red-500/10 px-4 py-2.5 text-xs text-red-900 dark:text-red-200">
                  <strong>Current SGI Invalidated:</strong>{" "}
                  This semester&apos;s previous SGI calculation was invalidated after reopening and is no longer counted as a current verified result. Inspect your preserved snapshot and prior approvals in the Historical Academic Results section below.
                </div>
              )}

            {isReadOnly && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  {isAdminSemesterFrozen ? (
                    <>
                      Semester {semester.semesterNumber} is marked{" "}
                      <strong>{liveBundle?.batchSemesterStatus}</strong> by Admin. All SGI semester
                      edits, submissions, withdrawals, and Mentor approvals/reopens are frozen until
                      Admin sets this semester back to <strong>OPEN</strong>.
                    </>
                  ) : (
                    <>
                      This semester is <strong className="text-foreground">{semester.status}</strong>.
                      Marks and final grades are locked for students.
                    </>
                  )}
                </span>
              </div>
            )}

            {isLiveSupabase &&
            liveBundle &&
            (!liveBundle.exists ||
              !liveBundle.registrationApproved ||
              subjectsState.length === 0) ? (
              <Card>
                <CardContent className="space-y-4 p-5">
                  <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                    <div className="space-y-1 text-xs">
                      <div className="text-sm font-bold text-foreground">
                        {!liveBundle.exists
                          ? `Semester ${semester.semesterNumber} Not Yet Registered`
                          : liveBundle.workflowStatus === "PENDING_REGISTRATION_APPROVAL"
                            ? `Semester ${semester.semesterNumber} Registration Pending Mentor Approval`
                            : liveBundle.registrationApproved && subjectsState.length === 0
                              ? `Semester ${semester.semesterNumber} Requires Subjects Before Continuing`
                              : `Semester ${semester.semesterNumber} Registration Returned / Withdrawn`}
                      </div>
                      <p className="text-muted-foreground">
                        {liveBundle.workflowStatus === "PENDING_REGISTRATION_APPROVAL"
                          ? "Your semester registration and subject list are awaiting Mentor approval. You can withdraw this request below if you need to edit subjects."
                          : liveBundle.registrationApproved && subjectsState.length === 0
                            ? "This semester registration was activated with 0 subject records. Add your Semester subjects below and resubmit for Mentor approval to unlock CAT 1–3."
                            : (liveBundle.registrationRejectedReason ??
                              "Review or add your Semester subjects below and submit registration to unlock Step 02 (CAT 1 Marks) after Mentor approval.")}
                      </p>
                    </div>
                    {liveBundle.workflowStatus === "PENDING_REGISTRATION_APPROVAL" && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={Boolean(submittingStep) || isAdminSemesterFrozen}
                        onClick={() => void handleWithdrawPendingRequest("SEMESTER_REGISTRATION")}
                        className="shrink-0 gap-1.5 text-xs"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {submittingStep === "WITHDRAW_SEMESTER_REGISTRATION"
                          ? "Withdrawing..."
                          : "Withdraw Registration"}
                      </Button>
                    )}
                  </div>

                  {registrationBlockedBySemester && (
                    <div
                      role="alert"
                      className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                    >
                      {liveBundle?.batchSemesterStatus
                        ? `Semester ${semester.semesterNumber} for your batch is ${liveBundle.batchSemesterStatus}. SGI registration is closed until Admin reopens it.`
                        : `Semester ${semester.semesterNumber} has not been created by Admin for your batch yet. Students cannot submit SGI semester registration until Admin creates and opens the semester.`}
                    </div>
                  )}

                  {liveBundle.workflowStatus === "PENDING_REGISTRATION_APPROVAL" ? (
                    (() => {
                      const pendingReg = liveBundle.requests.find(
                        (r) => r.approvalType === "SEMESTER_REGISTRATION" && r.status === "PENDING"
                      );
                      const submittedSubs = Array.isArray(pendingReg?.payload?.subjects)
                        ? (pendingReg.payload.subjects as Array<Record<string, unknown>>)
                        : [];
                      return submittedSubs.length > 0 ? (
                        <div className="rounded-xl border border-border/80 bg-muted/20 p-3 text-xs">
                          <div className="mb-2 font-semibold text-foreground">
                            Submitted Subjects Awaiting Mentor Approval ({submittedSubs.length})
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {sortSubjectsDefaultOrder(submittedSubs).map((s, idx) => (
                              <div
                                key={`${String(s.code ?? idx)}-${idx}`}
                                className="flex items-center justify-between rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 font-mono text-[11px]"
                              >
                                <span className="truncate">
                                  <strong>{String(s.code ?? "")}</strong> ·{" "}
                                  {String(s.full_name ?? s.name ?? "")}
                                </span>
                                <span className="ml-2 shrink-0 text-muted-foreground">
                                  {String(s.credits ?? 0)} cr ·{" "}
                                  {s.is_internal === false ? "NON INTERNAL" : "INTERNAL"}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null;
                    })()
                  ) : (
                    <div className="space-y-3 border-t border-border/70 pt-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <Label className="text-xs">Academic Year</Label>
                          <Input
                            value={regAy}
                            onChange={(e) => setRegAy(e.target.value)}
                            placeholder="2026-2027"
                            className="mt-1 h-8 text-xs"
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Registration Remarks (Optional)</Label>
                          <Input
                            value={regRemarks}
                            onChange={(e) => setRegRemarks(e.target.value)}
                            placeholder="e.g. Core & lab subjects for Semester"
                            className="mt-1 h-8 text-xs"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Label className="text-xs">
                            Semester {semester.semesterNumber} Subjects *
                          </Label>
                          {regCatalogLoading && (
                            <span className="text-[11px] text-muted-foreground">
                              Checking curriculum catalog...
                            </span>
                          )}
                        </div>
                        {regCatalogMsg && (
                          <div className="rounded-lg border border-border/80 bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                            {regCatalogMsg}
                          </div>
                        )}
                        {regSubjectsDraft.map((row, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-2">
                            <Input
                              placeholder="Subject Name"
                              value={row.name}
                              onChange={(e) =>
                                setRegSubjectsDraft((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                                )
                              }
                              className="col-span-5 h-8 text-xs"
                            />
                            <Input
                              placeholder="Code"
                              value={row.code}
                              onChange={(e) =>
                                setRegSubjectsDraft((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, code: e.target.value } : r))
                                )
                              }
                              className="col-span-2 h-8 font-mono text-xs"
                            />
                            <Input
                              type="number"
                              min={0}
                              max={10}
                              value={row.credits}
                              onChange={(e) =>
                                setRegSubjectsDraft((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, credits: e.target.value } : r
                                  )
                                )
                              }
                              className="col-span-2 h-8 text-xs"
                            />
                            <select
                              aria-label={`Type for subject ${idx + 1}`}
                              value={row.internal}
                              disabled={Boolean(row.fromCatalog)}
                              title={row.fromCatalog ? "Fixed by Admin in Subject Catalog" : "Select INTERNAL or NON INTERNAL"}
                              onChange={(e) => {
                                const internalVal = e.target.value as "yes" | "no";
                                setRegSubjectsDraft((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          internal: internalVal,
                                          subjectType: internalVal === "no" ? "Lab" : "Theory",
                                        }
                                      : r
                                  )
                                );
                              }}
                              className="col-span-2 h-8 rounded-md border border-input bg-background px-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-75"
                            >
                              <option value="yes">INTERNAL</option>
                              <option value="no">NON INTERNAL</option>
                            </select>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove subject row ${idx + 1}`}
                              className="col-span-1 h-8 w-8 text-muted-foreground hover:text-destructive"
                              disabled={regSubjectsDraft.length === 1}
                              onClick={() =>
                                setRegSubjectsDraft((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1 text-xs"
                            onClick={() =>
                              setRegSubjectsDraft((prev) => [
                                ...prev,
                                {
                                  code: "",
                                  name: "",
                                  credits: "3",
                                  subjectType: "Theory",
                                  internal: "yes",
                                },
                              ])
                            }
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Add Subject Row
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(submittingStep) || registrationBlockedBySemester}
                            onClick={() => void handleRegisterSemester()}
                          >
                            {submittingStep === "REGISTER"
                              ? "Submitting..."
                              : liveBundle.workflowStatus === "REJECTED" ||
                                  (liveBundle.registrationApproved && subjectsState.length === 0)
                                ? "Resubmit Registration & Subjects"
                                : `Submit Semester ${semester.semesterNumber} Registration`}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ) : subjectsState.length === 0 ? (
              <EmptyState
                title={`Semester ${semester.semesterNumber} subjects not yet registered`}
                description={semester.mentorRemarks}
              />
            ) : (
              <Card>
                <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-base">
                      Registered Subjects &amp; Assessment Summary
                    </CardTitle>
                      {allowMockPreview && workflow.canEditSubjects ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1 text-xs"
                          onClick={() => setEditSubsOpen(true)}
                        >
                          <Pencil className="h-3 w-3" />
                          Edit Subjects
                        </Button>
                      ) : !isReadOnly && !workflow.canEditSubjects ? (
                        <Badge variant="outline" className="gap-1 text-[10px] text-muted-foreground">
                          <Lock className="h-2.5 w-2.5" />
                          Subjects Locked After CAT 1
                        </Badge>
                      ) : null}
                  </div>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    CAT Avg Total: {catTotals.cat1OutOf10} / {catTotals.cat2OutOf10} / {catTotals.cat3OutOf10} (of 10)
                  </Badge>
                </CardHeader>
                <CardContent className="px-0 pb-2">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Subject &amp; Faculty</TableHead>
                        <TableHead className="text-center">Type</TableHead>
                        <TableHead className="text-center">Cr</TableHead>
                        <TableHead className="text-center">CAT 1 (100)</TableHead>
                        <TableHead className="text-center">CAT 2 (100)</TableHead>
                        <TableHead className="text-center">CAT 3 (100)</TableHead>
                        <TableHead className="text-center">Conducted CAT %</TableHead>
                        <TableHead className="text-center">Final CA</TableHead>
                        <TableHead className="text-center">Grade</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {subjectsState.map((sub) => {
                        const catSummary = sub.isInternal
                          ? (() => {
                              const c1 = extractCatCellValue(sub.cat1, getSlotMaxMark(sub.id, "cat1"));
                              const c2 = extractCatCellValue(sub.cat2, getSlotMaxMark(sub.id, "cat2"));
                              const c3 = extractCatCellValue(sub.cat3, getSlotMaxMark(sub.id, "cat3"));
                              return calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
                                cat1Max: c1.maxScore,
                                cat2Max: c2.maxScore,
                                cat3Max: c3.maxScore,
                              });
                            })()
                          : null;
                        return (
                          <TableRow key={sub.id}>
                            <TableCell className="whitespace-nowrap font-mono text-xs font-semibold">
                              {sub.code}
                            </TableCell>
                            <TableCell className="min-w-[180px]">
                              <div className="text-xs font-semibold text-foreground">{sub.name}</div>
                              <div className="text-[11px] text-muted-foreground">{sub.facultyName}</div>
                            </TableCell>
                            <TableCell className="text-center">
                              <Badge variant={sub.isInternal ? "default" : "outline"} className="text-[10px]">
                                {sub.isInternal ? "Internal" : "Non-internal"}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">{sub.credits}</TableCell>
                            <TableCell className="text-center whitespace-nowrap">{renderMarkState(sub.cat1, true)}</TableCell>
                            <TableCell className="text-center whitespace-nowrap">{renderMarkState(sub.cat2, true)}</TableCell>
                            <TableCell className="text-center whitespace-nowrap">{renderMarkState(sub.cat3, true)}</TableCell>
                            <TableCell className="text-center font-mono text-xs font-semibold">
                              {catSummary?.percentage !== null && catSummary ? `${catSummary.percentage}%` : "—"}
                            </TableCell>
                            <TableCell className="text-center whitespace-nowrap">{renderMarkState(sub.finalCa)}</TableCell>
                            <TableCell className="text-center font-mono text-xs font-bold">
                              {sub.grade ?? "—"}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}

            {isReadOnly && !isLiveSupabase && allowMockPreview && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <UploadCloud className="h-4 w-4 text-primary" />
                    Update Official Documents (Post-SGI Upload — max 5 MB)
                  </CardTitle>
                </CardHeader>
                <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Semester Result Photo</Label>
                    <Input
                      type="file"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f && f.size > 5 * 1024 * 1024) setUploadError("Result must be <= 5 MB.");
                        else if (f) showToast(`Result sheet "${f.name}" validated for Storage update (Mock).`);
                      }}
                      className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">CA Mark Sheet</Label>
                    <Input
                      type="file"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f && f.size > 5 * 1024 * 1024) setUploadError("CA sheet must be <= 5 MB.");
                        else if (f) showToast(`CA mark sheet "${f.name}" validated for Storage update (Mock).`);
                      }}
                      className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
                    />
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* TABS 2, 3, 4: Separate CAT 1, CAT 2, and CAT 3 Marks Entry (cat1_marks.php / cat2_marks.php / cat3_marks.php parity) */}
          {catExamConfigs.map((cfg) => {
            const pct = formatCatOutOf100Total(cfg.total, cfg.max);
            return (
              <TabsContent key={cfg.tabKey} value={cfg.tabKey} className="space-y-4">
                <Card>
                  <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3">
                    <CardTitle className="text-base">
                      Step 0{cfg.stepNum} — {cfg.label} (Semester {semester.semesterNumber})
                    </CardTitle>
                    <div className="flex gap-1.5">
                      <Badge variant="warning" className="text-[10px]">AB = 0</Badge>
                      <Badge variant="outline" className="text-[10px]">NIL = Excluded</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {cfg.locked && !isReadOnly && (
                      <div className="flex items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                        <Lock className="h-4 w-4 shrink-0" />
                        <span>
                          <strong>{cfg.label} Locked:</strong>{" "}
                          {cfg.saved
                            ? "Submitted CAT entries are locked and require Mentor/Admin authorization to reopen."
                            : "Complete and lock the preceding CAT exam step first."}
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs">
                        <div className="text-muted-foreground">{cfg.label} Total (out of 100 · Excl. 0-cr &amp; NIL)</div>
                        <div className="mt-1 font-mono text-lg font-bold">
                          {formatCatOutOf100Total(cfg.total, cfg.max)} / 100 ({cfg.outOf10}/10)
                        </div>
                      </div>
                      <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs">
                        <div className="text-muted-foreground">{cfg.label} Percentage</div>
                        <div className="mt-1 font-mono text-lg font-bold text-primary">
                          {pct}%
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      {internalSubs.map((sub) => {
                        const currentCell = sub[cfg.examKey];
                        const draftKey = `${sub.id}:${cfg.examKey}`;
                        const inputVal =
                          catDrafts[draftKey] ?? getRawInputString(currentCell);
                        const slotMax = getSlotMaxMark(sub.id, cfg.examKey);
                        const trimmedDraft = inputVal.trim();
                        const numericDraft = trimmedDraft !== "" ? Number(trimmedDraft) : NaN;
                        const displayOutOf100 =
                          Number.isFinite(numericDraft) && numericDraft >= 0 && numericDraft <= slotMax
                            ? normalizeCatScoreTo100(numericDraft, slotMax)
                            : catDrafts[draftKey] === undefined && currentCell.state === "published"
                            ? normalizeCatScoreTo100(currentCell.score, currentCell.maxScore)
                            : null;
                        return (
                          <div
                            key={sub.id}
                            className="grid grid-cols-1 items-center gap-3 rounded-xl border border-border/80 bg-muted/20 p-3.5 sm:grid-cols-12"
                          >
                            <div className="sm:col-span-8">
                              <div className="text-xs font-bold text-foreground">
                                {sub.code} — {sub.name}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {sub.credits} credits {sub.credits === 0 ? "(Excluded from CAT total)" : `· input out of ${slotMax}`}
                                {displayOutOf100 !== null ? ` · Display: ${displayOutOf100}/100` : ""}
                              </div>
                            </div>
                            <div className="sm:col-span-4">
                              <Label className="text-[10px] uppercase text-muted-foreground">
                                {cfg.label}
                              </Label>
                              <Input
                                value={inputVal}
                                disabled={cfg.locked}
                                placeholder={`0–${slotMax} / AB / NIL`}
                                onChange={(e) =>
                                  handleCatCellChange(sub.id, cfg.examKey, e.target.value)
                                }
                                onBlur={(e) =>
                                  handleCatCellEdit(sub.id, cfg.examKey, e.target.value)
                                }
                                className="mt-1 h-8 font-mono text-xs"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {!cfg.locked ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <Button
                          type="button"
                          size="sm"
                          disabled={Boolean(submittingStep)}
                          onClick={() => handleSaveAndLockCat(cfg.examKey)}
                        >
                          {submittingStep === cfg.examKey ? "Saving..." : `Submit & Lock ${cfg.label}`}
                        </Button>
                      </div>
                    ) : cfg.saved && !isReadOnly ? (
                      <div className="flex flex-wrap items-center gap-3">
                        {(cfg.nextTabKey !== "credits" || workflow.canAccessCredits) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleTabChange(cfg.nextTabKey)}
                          >
                            {cfg.nextLabel}
                          </Button>
                        )}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </TabsContent>
            );
          })}

          {/* TAB 3: Credit Subjects (credit_subjects.php parity) */}
          <TabsContent value="credits" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="min-w-0 xl:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Plus className="h-4 w-4 text-primary" />
                  Stage Non-Internal Credit Subject
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleStageAddition} className="space-y-3">
                  <div>
                    <Label className="text-xs">Subject Name</Label>
                    <Input
                      value={newCreditName}
                      onChange={(e) => setNewCreditName(e.target.value)}
                      placeholder="e.g. Cloud Practitioner Credit Course"
                      disabled={isReadOnly}
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Code</Label>
                      <Input
                        value={newCreditCode}
                        onChange={(e) => setNewCreditCode(e.target.value)}
                        placeholder="CC3501"
                        disabled={isReadOnly}
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Credits</Label>
                      <Input
                        type="number"
                        min={1}
                        max={6}
                        value={newCreditCredits}
                        onChange={(e) => setNewCreditCredits(e.target.value)}
                        disabled={isReadOnly}
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={!workflow.canSubmitCredits}
                    className="w-full text-xs"
                  >
                    Add to Pending Diff
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="min-w-0 xl:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Non-Internal Subjects &amp; Pending Changes</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {nonInternalSubs.map((sub) => {
                  const markedDel = stagedDeletionIds.includes(sub.id);
                  return (
                    <div
                      key={sub.id}
                      className={`flex items-center justify-between gap-3 rounded-lg border p-3 text-xs ${
                        markedDel ? "border-destructive/40 bg-destructive/8 line-through opacity-75" : "border-border/80 bg-muted/25"
                      }`}
                    >
                      <div>
                        <span className="font-mono font-semibold">{sub.code}</span> &middot;{" "}
                        <span className="font-medium">{sub.name}</span> ({sub.credits} cr)
                      </div>
                      {workflow.canSubmitCredits && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() =>
                            setStagedDeletionIds((prev) =>
                              markedDel ? prev.filter((id) => id !== sub.id) : [...prev, sub.id]
                            )
                          }
                        >
                          <Trash2 className="mr-1 h-3 w-3" />
                          {markedDel ? "Undo Delete" : "Mark Delete"}
                        </Button>
                      )}
                    </div>
                  );
                })}
                {stagedAdditions.map((add) => (
                  <div
                    key={add.tempId}
                    className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs"
                  >
                    <span>
                      <strong>+ Pending Add:</strong> {add.code} — {add.name} ({add.credits} cr)
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() =>
                        setStagedAdditions((prev) => prev.filter((x) => x.tempId !== add.tempId))
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ))}
                {creditsDone && !isReadOnly ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    <span className="font-semibold">Credit Subjects Approved ✅ — CAT 1–3 remain locked; Step 06 (Verification) unlocked.</span>
                    {!verified && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => handleTabChange("verify")}
                      >
                        Proceed to Step 06: Verify &amp; Confirm
                      </Button>
                    )}
                  </div>
                ) : creditsSubmitted && !isReadOnly ? (
                  <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Pending Mentor Approval — Verification remains locked until Credit Subjects changes are reviewed.
                      </span>
                      {isLiveSupabase && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 gap-1 text-xs"
                          disabled={Boolean(submittingStep) || isAdminSemesterFrozen}
                          onClick={() => void handleWithdrawPendingRequest("CREDIT_SUBJECTS")}
                        >
                          <Trash2 className="h-3 w-3" />
                          {submittingStep === "WITHDRAW_CREDIT_SUBJECTS"
                            ? "Withdrawing..."
                            : "Withdraw Request"}
                        </Button>
                      )}
                    </div>
                    {allowMockPreview && !isLiveSupabase && (
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={handleMockApproveCredits}>
                          [Local Preview] Mentor Approve Credits
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 text-xs"
                          onClick={() => handleMockRejectStep("CREDIT_SUBJECTS", "Review requested credit paper code & credits before resubmitting.")}
                        >
                          [Local Preview] Mentor Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {stepRejection?.step === "CREDIT_SUBJECTS" && (
                      <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        Rejected by Mentor: {stepRejection.reason}
                      </div>
                    )}
                    {workflow.canSubmitCredits && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(submittingStep)}
                        onClick={handleCompleteCreditSubjects}
                      >
                        {submittingStep === "CREDIT_SUBJECTS"
                          ? "Submitting..."
                          : "Submit Credit Subjects for Mentor Approval"}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 6: Step 06 — Verify & Confirm */}
          <TabsContent value="verify" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Step 06 — Verify CAT, Prev GPA &amp; Attendance</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Previous Semester GPA</Label>
                    <Input
                      type="number"
                      step="0.01"
                      max={10}
                      min={0}
                      disabled={!workflow.canSubmitVerify}
                      value={prevGpa}
                      onChange={(e) => setPrevGpa(e.target.value)}
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <Label className="text-xs">Semester Attendance %</Label>
                      <Badge
                        variant={linkAttendanceWithSgi ? "success" : "outline"}
                        className="text-[10px]"
                      >
                        {linkAttendanceWithSgi ? "Linked with Attendance" : "Manual Input"}
                      </Badge>
                    </div>
                    <Input
                      type="number"
                      step="0.1"
                      max={100}
                      min={0}
                      readOnly={linkAttendanceWithSgi}
                      disabled={!workflow.canSubmitVerify || linkAttendanceWithSgi}
                      value={
                        linkAttendanceWithSgi
                          ? linkedAttendancePct !== null
                            ? String(linkedAttendancePct)
                            : ""
                          : attendanceInput
                      }
                      onChange={(e) => {
                        if (!linkAttendanceWithSgi) setAttendanceInput(e.target.value);
                      }}
                      placeholder={
                        linkAttendanceWithSgi ? "No H1/H5 sessions recorded yet" : "e.g. 90.8"
                      }
                      className="mt-1 h-9 text-xs"
                    />
                    {linkAttendanceWithSgi && (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {linkedAttendancePct !== null
                          ? `Auto-fetched from Attendance (${linkedAttendancePct.toFixed(1)}% across ${linkedAttendanceHalfDays} H1/H5 half-day unit(s)).`
                          : "Linked with live Attendance (waiting for marked H1/H5 sessions)."}
                      </p>
                    )}
                  </div>
                </div>
                <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs">
                  <div className="font-semibold text-foreground">
                    Verification Snapshot Sent to Mentor (CAT 1–3 + Semester Subjects &amp; Updated Credit Papers)
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div>CAT 1: <strong className="font-mono">{formatCatOutOf100Total(catTotals.cat1Total, catTotals.cat1Max)}/100</strong></div>
                    <div>CAT 2: <strong className="font-mono">{formatCatOutOf100Total(catTotals.cat2Total, catTotals.cat2Max)}/100</strong></div>
                    <div>CAT 3: <strong className="font-mono">{formatCatOutOf100Total(catTotals.cat3Total, catTotals.cat3Max)}/100</strong></div>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Active Semester Subjects: <strong className="text-foreground">{subjectsState.length}</strong> &middot; Added Credits: <strong className="text-foreground">{submittedAdditions.length}</strong> &middot; Deleted Credits: <strong className="text-foreground">{submittedDeletions.length}</strong>
                  </div>

                  {(() => {
                    const addedCodeSet = new Set([
                      ...submittedAdditions.map((a) => a.code.toUpperCase()),
                      ...subjectsState
                        .filter((s) => (liveBundle?.creditAddedSubjectIds ?? []).includes(s.id))
                        .map((s) => s.code.toUpperCase()),
                    ]);
                    return (
                      <div className="space-y-2.5 border-t border-border/70 pt-2.5">
                        <div className="font-semibold text-foreground">
                          Semester Subjects Included in Verification ({subjectsState.length})
                        </div>
                        {subjectsState.length === 0 ? (
                          <div className="text-[11px] text-muted-foreground">
                            No active subjects recorded for this semester.
                          </div>
                        ) : (
                          <div className="overflow-x-auto rounded-lg border border-border bg-background/70">
                            <table className="w-full text-left font-mono text-[11px]">
                              <thead className="bg-muted/50 text-muted-foreground">
                                <tr>
                                  <th className="px-2.5 py-1.5">Subject</th>
                                  <th className="px-2.5 py-1.5 text-center">Type</th>
                                  <th className="px-2.5 py-1.5 text-center">Cr</th>
                                  <th className="px-2.5 py-1.5 text-center">CAT 1 (100)</th>
                                  <th className="px-2.5 py-1.5 text-center">CAT 2 (100)</th>
                                  <th className="px-2.5 py-1.5 text-center">CAT 3 (100)</th>
                                </tr>
                              </thead>
                              <tbody>
                                {subjectsState.map((sub) => (
                                  <tr key={sub.id} className="border-t border-border/70">
                                    <td className="px-2.5 py-1.5 font-sans">
                                      <span className="font-mono font-semibold">{sub.code}</span> · {sub.name}{" "}
                                      {addedCodeSet.has(sub.code.toUpperCase()) && (
                                        <Badge variant="success" className="ml-1 text-[9px]">Added Credit</Badge>
                                      )}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-center">
                                      {sub.isInternal ? "Internal" : sub.category}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-center">{sub.credits}</td>
                                    <td className="px-2.5 py-1.5 text-center">
                                      {sub.isInternal ? renderMarkState(sub.cat1, true) : "—"}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-center">
                                      {sub.isInternal ? renderMarkState(sub.cat2, true) : "—"}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-center">
                                      {sub.isInternal ? renderMarkState(sub.cat3, true) : "—"}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                              + Updated Credit Additions ({submittedAdditions.length})
                            </div>
                            {submittedAdditions.length === 0 ? (
                              <div className="mt-1 text-[11px] text-muted-foreground">No credit additions recorded.</div>
                            ) : (
                              <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                                {submittedAdditions.map((a, idx) => (
                                  <li key={`${a.code}-${idx}`}>
                                    + {a.code} · {a.name} ({a.credits} cr)
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-2.5">
                            <div className="font-semibold text-destructive">
                              - Removed Subjects ({submittedDeletions.length})
                            </div>
                            {submittedDeletions.length === 0 ? (
                              <div className="mt-1 text-[11px] text-muted-foreground">No subjects removed.</div>
                            ) : (
                              <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                                {submittedDeletions.map((d, idx) => (
                                  <li key={`${d.code}-${idx}`}>
                                    - {d.code} · {d.name} ({d.credits} cr)
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
                {verified && !isReadOnly ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    <span className="font-semibold">Verification Approved ✅ — Step 07 (Final CA &amp; Docs) is unlocked.</span>
                    {!caDone && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => handleTabChange("final-ca")}
                      >
                        Proceed to Step 07: Final CA &amp; Docs
                      </Button>
                    )}
                  </div>
                ) : verificationSubmitted && !isReadOnly ? (
                  <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Pending Mentor Approval — Final CA remains locked until Mentor approves the Verification snapshot.
                      </span>
                      {isLiveSupabase && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 gap-1 text-xs"
                          disabled={Boolean(submittingStep) || isAdminSemesterFrozen}
                          onClick={() => void handleWithdrawPendingRequest("VERIFICATION")}
                        >
                          <Trash2 className="h-3 w-3" />
                          {submittingStep === "WITHDRAW_VERIFICATION"
                            ? "Withdrawing..."
                            : "Withdraw Request"}
                        </Button>
                      )}
                    </div>
                    {allowMockPreview && !isLiveSupabase && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => {
                            if (!allowMockPreview || isLiveSupabase) return;
                            setVerified(true);
                            showToast("[Local Preview Simulation] Verification marked approved locally.");
                          }}
                        >
                          [Local Preview] Mentor Approve Verification
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 text-xs"
                          onClick={() => handleMockRejectStep("VERIFICATION", "Attendance percentage or CAT summary mismatch — please re-verify.")}
                        >
                          [Local Preview] Mentor Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {stepRejection?.step === "VERIFICATION" && (
                      <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        Rejected by Mentor: {stepRejection.reason}
                      </div>
                    )}
                    {workflow.canSubmitVerify && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(submittingStep)}
                        onClick={handleSubmitVerification}
                      >
                        {submittingStep === "VERIFICATION"
                          ? "Submitting..."
                          : "Submit Verification for Mentor Approval"}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 7: Step 07 — Final CA Marks & Docs */}
          <TabsContent value="final-ca" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <UploadCloud className="h-4 w-4 text-primary" />
                  Step 07 — Final CA Marks, Grades, GPA/CGPA &amp; Docs
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Semester GPA (0–10, Optional here)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      max={10}
                      min={0}
                      placeholder="Optional (0.00 – 10.00)"
                      disabled={!workflow.canSubmitFinalCa}
                      value={caGpa}
                      onChange={(e) => setCaGpa(e.target.value)}
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Cumulative CGPA (0–10, Optional here)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      max={10}
                      min={0}
                      placeholder="Optional (0.00 – 10.00)"
                      disabled={!workflow.canSubmitFinalCa}
                      value={caCgpa}
                      onChange={(e) => setCaCgpa(e.target.value)}
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-xs">
                      Per-Subject Final CA Marks &amp; Grade (Required for all subjects)
                    </Label>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      Grades entered:{" "}
                      {
                        subjectsState.filter(
                          (sub) => (caInputs[sub.id]?.grade ?? "").trim() !== ""
                        ).length
                      }{" "}
                      / {subjectsState.length}
                    </Badge>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Subject</TableHead>
                        <TableHead className="w-28 text-center">CA Scored</TableHead>
                        <TableHead className="w-28 text-center">CA Max</TableHead>
                        <TableHead className="w-20 text-center">CA %</TableHead>
                        <TableHead className="w-32 text-center">Grade</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {subjectsState.map((sub) => {
                        const entry = caInputs[sub.id] ?? {
                          scored: "",
                          max: String(liveBundle?.rule.caMax ?? 100),
                          grade: "",
                        };
                        const scoredNum = Number.parseFloat(entry.scored);
                        const maxNum = Number.parseFloat(entry.max);
                        const hasOutOfBoundsScored =
                          Number.isFinite(scoredNum) &&
                          Number.isFinite(maxNum) &&
                          maxNum > 0 &&
                          (scoredNum < 0 || scoredNum > maxNum);
                        const pct =
                          Number.isFinite(scoredNum) &&
                          Number.isFinite(maxNum) &&
                          maxNum > 0 &&
                          scoredNum >= 0 &&
                          scoredNum <= maxNum
                            ? calculateCaPercent(scoredNum, maxNum)
                            : null;
                        return (
                          <TableRow key={sub.id}>
                            <TableCell className="min-w-[180px] text-xs">
                              <div>
                                <span className="font-mono font-semibold">{sub.code}</span> — {sub.name}
                              </div>
                              <div className="text-[10px] text-muted-foreground">
                                {sub.category} &middot; {sub.credits} cr
                              </div>
                            </TableCell>
                            <TableCell>
                              <Input
                                type="number"
                                step="0.5"
                                min={0}
                                aria-label={`CA Scored for ${sub.code}`}
                                disabled={!workflow.canSubmitFinalCa}
                                value={entry.scored}
                                placeholder="e.g. 90"
                                onChange={(e) =>
                                  setCaInputs((prev) => ({
                                    ...prev,
                                    [sub.id]: {
                                      scored: e.target.value,
                                      max: entry.max,
                                      grade: entry.grade,
                                    },
                                  }))
                                }
                                className="h-8 text-center font-mono text-xs"
                              />
                            </TableCell>
                            <TableCell>
                              <Input
                                type="number"
                                step="any"
                                min={1}
                                aria-label={`CA Max for ${sub.code}`}
                                disabled={!workflow.canSubmitFinalCa}
                                value={entry.max}
                                onChange={(e) =>
                                  setCaInputs((prev) => ({
                                    ...prev,
                                    [sub.id]: {
                                      scored: entry.scored,
                                      max: e.target.value,
                                      grade: entry.grade,
                                    },
                                  }))
                                }
                                className="h-8 text-center font-mono text-xs"
                              />
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs font-semibold">
                              {hasOutOfBoundsScored ? (
                                <span className="text-[10px] text-destructive">Max &lt; Scored</span>
                              ) : pct !== null ? (
                                `${pct}%`
                              ) : (
                                "—"
                              )}
                            </TableCell>
                            <TableCell>
                              <select
                                aria-label={`Grade for ${sub.code}`}
                                disabled={!workflow.canSubmitFinalCa}
                                value={entry.grade}
                                onChange={(e) =>
                                  setCaInputs((prev) => ({
                                    ...prev,
                                    [sub.id]: {
                                      scored: entry.scored,
                                      max: entry.max,
                                      grade: e.target.value,
                                    },
                                  }))
                                }
                                className="h-8 w-full rounded-md border border-input bg-background px-2 text-center font-mono text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <option value="">Select</option>
                                {SUBJECT_GRADE_OPTIONS.map((g) => (
                                  <option key={g} value={g}>
                                    {g}
                                  </option>
                                ))}
                              </select>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                {docStatusMsg && (
                  <div
                    role="status"
                    className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                  >
                    {docStatusMsg}
                  </div>
                )}

                {(() => {
                  const persistedDocs = liveBundle?.documents ?? [];
                  const currentResultDoc =
                    persistedDocs.find(
                      (d) => d.isCurrent && d.status === "ACTIVE" && d.documentType === "RESULT_COPY"
                    ) ?? null;
                  const currentCaDoc =
                    persistedDocs.find(
                      (d) => d.isCurrent && d.status === "ACTIVE" && d.documentType === "CA_MARK_SHEET"
                    ) ?? null;
                  const archivedDocs = persistedDocs.filter(
                    (d) => !d.isCurrent || d.status === "ARCHIVED"
                  );

                  return (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-2 rounded-xl border border-border/80 bg-muted/15 p-3">
                          <div>
                            <Label className="text-xs font-semibold">
                              Semester Result Copy (PDF, JPG, JPEG, PNG · max 5 MB)
                            </Label>
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              Accepted: PDF, JPG, JPEG, PNG. Stored in private Supabase Storage with
                              short-lived signed access.
                            </p>
                          </div>
                          <Input
                            type="file"
                            accept={ACADEMIC_DOCUMENT_ACCEPT_ATTR}
                            disabled={!workflow.canSubmitFinalCa || Boolean(uploadingDocType)}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (f) {
                                void handleUploadAcademicDocument("RESULT_COPY", f);
                              }
                            }}
                            className="h-9 text-xs file:mr-2 file:text-xs"
                          />
                          {uploadingDocType === "RESULT_COPY" && (
                            <p className="text-[11px] font-medium text-primary">
                              Verifying binary signature &amp; uploading to private Storage...
                            </p>
                          )}
                          {docUploadError?.type === "RESULT_COPY" && (
                            <div className="flex items-center justify-between gap-2 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                              <span className="truncate">{docUploadError.message}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-6 shrink-0 px-2 text-[10px]"
                                onClick={() =>
                                  void handleUploadAcademicDocument(
                                    "RESULT_COPY",
                                    docUploadError.file
                                  )
                                }
                              >
                                Retry
                              </Button>
                            </div>
                          )}
                          {isLiveSupabase && currentResultDoc ? (
                            <SignedAcademicDocumentCard
                              fileName={currentResultDoc.fileName}
                              storagePath={currentResultDoc.storagePath}
                              studentId={currentResultDoc.studentId}
                              semesterNo={currentResultDoc.semesterNo}
                              mimeType={currentResultDoc.mimeType}
                              fileSizeBytes={currentResultDoc.fileSizeBytes}
                              documentTypeLabel="Semester Result Copy"
                              reopenCycle={currentResultDoc.reopenCycle}
                              statusLabel={currentResultDoc.status}
                              createdAt={currentResultDoc.createdAt}
                              onPreview={setPreviewDoc}
                            />
                          ) : !isLiveSupabase && previewDocsMap.RESULT_COPY ? (
                            <div className="space-y-1">
                              <DocumentInlineDownloadTrigger
                                doc={{
                                  name: previewDocsMap.RESULT_COPY.name,
                                  kind:
                                    previewDocsMap.RESULT_COPY.format === "PDF"
                                      ? "document"
                                      : "image",
                                  subtitle: `Semester ${semesterNumber} Result Copy · ${previewDocsMap.RESULT_COPY.format} · Local Dev Preview (${formatDocumentSizeLabel(previewDocsMap.RESULT_COPY.sizeBytes)})`,
                                }}
                                onPreview={setPreviewDoc}
                              />
                            </div>
                          ) : null}
                        </div>

                        <div className="space-y-2 rounded-xl border border-border/80 bg-muted/15 p-3">
                          <div>
                            <Label className="text-xs font-semibold">
                              CA Mark Sheet (PDF, JPG, JPEG, PNG · max 5 MB)
                            </Label>
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              Accepted: PDF, JPG, JPEG, PNG. Stored in private Supabase Storage with
                              short-lived signed access.
                            </p>
                          </div>
                          <Input
                            type="file"
                            accept={ACADEMIC_DOCUMENT_ACCEPT_ATTR}
                            disabled={!workflow.canSubmitFinalCa || Boolean(uploadingDocType)}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (f) {
                                void handleUploadAcademicDocument("CA_MARK_SHEET", f);
                              }
                            }}
                            className="h-9 text-xs file:mr-2 file:text-xs"
                          />
                          {uploadingDocType === "CA_MARK_SHEET" && (
                            <p className="text-[11px] font-medium text-primary">
                              Verifying binary signature &amp; uploading to private Storage...
                            </p>
                          )}
                          {docUploadError?.type === "CA_MARK_SHEET" && (
                            <div className="flex items-center justify-between gap-2 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                              <span className="truncate">{docUploadError.message}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-6 shrink-0 px-2 text-[10px]"
                                onClick={() =>
                                  void handleUploadAcademicDocument(
                                    "CA_MARK_SHEET",
                                    docUploadError.file
                                  )
                                }
                              >
                                Retry
                              </Button>
                            </div>
                          )}
                          {isLiveSupabase && currentCaDoc ? (
                            <SignedAcademicDocumentCard
                              fileName={currentCaDoc.fileName}
                              storagePath={currentCaDoc.storagePath}
                              studentId={currentCaDoc.studentId}
                              semesterNo={currentCaDoc.semesterNo}
                              mimeType={currentCaDoc.mimeType}
                              fileSizeBytes={currentCaDoc.fileSizeBytes}
                              documentTypeLabel="CA Mark Sheet"
                              reopenCycle={currentCaDoc.reopenCycle}
                              statusLabel={currentCaDoc.status}
                              createdAt={currentCaDoc.createdAt}
                              onPreview={setPreviewDoc}
                            />
                          ) : !isLiveSupabase && previewDocsMap.CA_MARK_SHEET ? (
                            <div className="space-y-1">
                              <DocumentInlineDownloadTrigger
                                doc={{
                                  name: previewDocsMap.CA_MARK_SHEET.name,
                                  kind:
                                    previewDocsMap.CA_MARK_SHEET.format === "PDF"
                                      ? "document"
                                      : "image",
                                  subtitle: `Semester ${semesterNumber} CA Mark Sheet · ${previewDocsMap.CA_MARK_SHEET.format} · Local Dev Preview (${formatDocumentSizeLabel(previewDocsMap.CA_MARK_SHEET.sizeBytes)})`,
                                }}
                                onPreview={setPreviewDoc}
                              />
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {isLiveSupabase && archivedDocs.length > 0 && (
                        <div className="rounded-xl border border-border/80 bg-muted/20 p-3 text-xs">
                          <div className="font-semibold text-foreground">
                            Archived Historical Documents ({archivedDocs.length})
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            Prior submitted or reopened-cycle CA and Result documents (PDF &amp; images)
                            remain preserved read-only in private Storage.
                          </p>
                          <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {archivedDocs.map((arch) => (
                              <SignedAcademicDocumentCard
                                key={arch.id}
                                fileName={arch.fileName}
                                storagePath={arch.storagePath}
                                studentId={arch.studentId}
                                semesterNo={arch.semesterNo}
                                mimeType={arch.mimeType}
                                fileSizeBytes={arch.fileSizeBytes}
                                documentTypeLabel={
                                  arch.documentType === "RESULT_COPY"
                                    ? "Semester Result Copy"
                                    : "CA Mark Sheet"
                                }
                                reopenCycle={arch.reopenCycle}
                                statusLabel={arch.status}
                                createdAt={arch.createdAt}
                                onPreview={setPreviewDoc}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                {caDone && !isReadOnly ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    <span className="font-semibold">Final CA Approved ✅ — Step 08 (Calculate SGI) is unlocked.</span>
                    {!sgiDone && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => handleTabChange("sgi")}
                      >
                        Proceed to Step 08: Calculate SGI
                      </Button>
                    )}
                  </div>
                ) : caSubmitted && !isReadOnly ? (
                  <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Pending Mentor Approval — Calculate SGI remains locked until Final CA Marks &amp; Grades are approved.
                      </span>
                      {isLiveSupabase && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 gap-1 text-xs"
                          disabled={Boolean(submittingStep) || isAdminSemesterFrozen}
                          onClick={() => void handleWithdrawPendingRequest("FINAL_CA_GRADES")}
                        >
                          <Trash2 className="h-3 w-3" />
                          {submittingStep === "WITHDRAW_FINAL_CA_GRADES"
                            ? "Withdrawing..."
                            : "Withdraw Request"}
                        </Button>
                      )}
                    </div>
                    {allowMockPreview && !isLiveSupabase && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => {
                            if (!allowMockPreview || isLiveSupabase) return;
                            setCaDone(true);
                            showToast("[Local Preview Simulation] Final CA & Grades marked approved locally.");
                          }}
                        >
                          [Local Preview] Mentor Approve Final CA
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 text-xs"
                          onClick={() => handleMockRejectStep("FINAL_CA_GRADES", "Final CA sheet marks do not match entered subject scores.")}
                        >
                          [Local Preview] Mentor Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {uploadError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        {uploadError}
                      </div>
                    )}
                    {stepRejection?.step === "FINAL_CA_GRADES" && (
                      <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        Rejected by Mentor: {stepRejection.reason}
                      </div>
                    )}
                    {workflow.canSubmitFinalCa && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(submittingStep)}
                        onClick={handleSubmitFinalCa}
                      >
                        {submittingStep === "FINAL_CA_GRADES"
                          ? "Submitting..."
                          : "Submit Final CA & Grades for Mentor Approval"}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 8: Step 08 — SGI Calculation (calculate_sgi.php parity) */}
          <TabsContent value="sgi" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="min-w-0 xl:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Calculator className="h-4 w-4 text-primary" />
                  SGI Input Parameters (calculate_sgi.php Rules)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSubmitSgi} className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <Label className="text-xs">Semester GPA (0–10)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min={0}
                        max={10}
                        disabled={!workflow.canSubmitCalculateSgi}
                        value={caGpa}
                        onChange={(e) => setCaGpa(e.target.value)}
                        placeholder="0.00 – 10.00"
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Cumulative CGPA (0–10)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min={0}
                        max={10}
                        disabled={!workflow.canSubmitCalculateSgi}
                        value={caCgpa}
                        onChange={(e) => setCaCgpa(e.target.value)}
                        placeholder="0.00 – 10.00"
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Previous Semester GPA (0–10)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min={0}
                        max={10}
                        disabled={!workflow.canSubmitCalculateSgi}
                        value={prevGpa}
                        onChange={(e) => setPrevGpa(e.target.value)}
                        placeholder="0.00 – 10.00"
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/80 bg-muted/20 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label className="text-xs font-semibold">
                        Semester Overall Attendance % (Discipline Pillar)
                      </Label>
                      <Badge
                        variant={linkAttendanceWithSgi ? "success" : "outline"}
                        className="text-[10px]"
                      >
                        {linkAttendanceWithSgi ? "Linked with Attendance (H1/H5)" : "Manual Input"}
                      </Badge>
                    </div>
                    <Input
                      type="number"
                      step="0.1"
                      min={0}
                      max={100}
                      readOnly={linkAttendanceWithSgi}
                      disabled={!workflow.canSubmitCalculateSgi || linkAttendanceWithSgi}
                      value={
                        linkAttendanceWithSgi
                          ? linkedAttendancePct !== null
                            ? String(linkedAttendancePct)
                            : ""
                          : attendanceInput
                      }
                      onChange={(e) => {
                        if (!linkAttendanceWithSgi) setAttendanceInput(e.target.value);
                      }}
                      placeholder={
                        linkAttendanceWithSgi
                          ? "Waiting for marked H1/H5 attendance sessions"
                          : "Enter semester attendance % (0–100)"
                      }
                      className="mt-1.5 h-8 text-xs"
                    />
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {linkAttendanceWithSgi
                        ? linkedAttendancePct !== null
                          ? `Auto-synced from Overall Semester Attendance (${linkedAttendancePct.toFixed(1)}% across ${linkedAttendanceHalfDays} H1/H5 half-day(s)). Manual input disabled by Admin.`
                          : "Admin linked Attendance with SGI for this semester. Mark H1/H5 attendance before submitting SGI."
                        : "Manual mode: enter your semester attendance percentage (0–100) for SGI calculation."}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <Label className="text-xs">Credit Courses (3 pts)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={creditCourses} onChange={(e) => setCreditCourses(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-xs">Coding Platforms (3 pts)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={codingPlatforms} onChange={(e) => setCodingPlatforms(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-xs">Normal Courses (1 pt)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={normalCourses} onChange={(e) => setNormalCourses(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">Mini Projects (2 pts each)</Label>
                      <Input
                        type="number"
                        min={0}
                        placeholder="Enter count (required)"
                        disabled={!workflow.canSubmitCalculateSgi}
                        value={miniProjects}
                        onChange={(e) => setMiniProjects(e.target.value)}
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Main Projects (3 pts each)</Label>
                      <Input
                        type="number"
                        min={0}
                        placeholder="Enter count (required)"
                        disabled={!workflow.canSubmitCalculateSgi}
                        value={mainProjects}
                        onChange={(e) => setMainProjects(e.target.value)}
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-2 rounded-xl border border-border/80 bg-muted/20 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-foreground">Other Verified Projects</span>
                      {workflow.canSubmitCalculateSgi && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1 text-[11px]"
                          onClick={() =>
                            setOtherProjects((prev) => [...prev, { name: "", count: 1, points: 1 }])
                          }
                        >
                          <Plus className="h-3 w-3" />
                          Add Other Project
                        </Button>
                      )}
                    </div>
                    {otherProjects.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">
                        Optional custom project entries (Project Name, Count, Points Each).
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {otherProjects.map((op, i) => (
                          <div
                            key={i}
                            className="grid grid-cols-12 items-end gap-2 rounded-lg border border-border/60 bg-background/60 p-2"
                          >
                            <div className="col-span-12 sm:col-span-6">
                              <Label className="text-[11px] text-muted-foreground">
                                Project Name
                              </Label>
                              <Input
                                placeholder="e.g., Research Paper / Patent"
                                disabled={!workflow.canSubmitCalculateSgi}
                                value={op.name}
                                onChange={(e) =>
                                  setOtherProjects((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, name: e.target.value } : x
                                    )
                                  )
                                }
                                className="mt-1 h-8 text-xs"
                              />
                            </div>
                            <div className="col-span-5 sm:col-span-2">
                              <Label className="text-[11px] text-muted-foreground">Count</Label>
                              <Input
                                type="number"
                                min={1}
                                placeholder="Count"
                                disabled={!workflow.canSubmitCalculateSgi}
                                value={op.count}
                                onChange={(e) =>
                                  setOtherProjects((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, count: Number(e.target.value) } : x
                                    )
                                  )
                                }
                                className="mt-1 h-8 text-xs"
                              />
                            </div>
                            <div className="col-span-5 sm:col-span-3">
                              <Label className="text-[11px] text-muted-foreground">
                                Points Each
                              </Label>
                              <Input
                                type="number"
                                step="0.5"
                                min={0}
                                placeholder="Points"
                                disabled={!workflow.canSubmitCalculateSgi}
                                value={op.points}
                                onChange={(e) =>
                                  setOtherProjects((prev) =>
                                    prev.map((x, idx) =>
                                      idx === i ? { ...x, points: Number(e.target.value) } : x
                                    )
                                  )
                                }
                                className="mt-1 h-8 text-xs"
                              />
                            </div>
                            <div className="col-span-2 flex justify-end sm:col-span-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                disabled={!workflow.canSubmitCalculateSgi}
                                aria-label="Remove project"
                                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                onClick={() =>
                                  setOtherProjects((prev) => prev.filter((_, idx) => idx !== i))
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div>
                      <Label className="text-[11px]">Leader Win (3)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={leaderWin} onChange={(e) => setLeaderWin(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Member Win (2.5)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={memberWin} onChange={(e) => setMemberWin(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Leader Place (2.5)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={leaderPlace} onChange={(e) => setLeaderPlace(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Member Place (2.0)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={memberPlace} onChange={(e) => setMemberPlace(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Participation (1)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={participation} onChange={(e) => setParticipation(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Workshops (1)</Label>
                      <Input type="number" min={0} disabled={!workflow.canSubmitCalculateSgi} value={workshop} onChange={(e) => setWorkshop(Number(e.target.value))} className="mt-1 h-8 text-xs" />
                    </div>
                  </div>
                  {sgiDone && !isReadOnly ? (
                    <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      {isLiveSupabase
                        ? "Projects & SGI Approved by Mentor ✅ — Semester Report is now unlocked."
                        : "[Local Preview Simulation] SGI marked finalized locally (not saved to database)."}
                    </div>
                  ) : sgiSubmitted && !isReadOnly ? (
                    <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          Projects &amp; SGI Submission Pending Mentor Approval — Student-submitted project contributions are held in pending review until your Mentor approves or rejects them.
                        </span>
                        {isLiveSupabase && (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-7 gap-1 text-xs"
                            disabled={Boolean(submittingStep) || isAdminSemesterFrozen}
                            onClick={() => void handleWithdrawPendingRequest("SGI_CALCULATION")}
                          >
                            <Trash2 className="h-3 w-3" />
                            {submittingStep === "WITHDRAW_SGI_CALCULATION"
                              ? "Withdrawing..."
                              : "Withdraw Request"}
                          </Button>
                        )}
                      </div>
                      {allowMockPreview && !isLiveSupabase && (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => {
                              if (!allowMockPreview || isLiveSupabase) return;
                              setSgiDone(true);
                              showToast("[Local Preview Simulation] SGI simulated as approved locally (not saved to database).");
                            }}
                          >
                            [Local Preview] Mentor Approve SGI
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            onClick={() => handleMockRejectStep("SGI_CALCULATION", "Verify activity count evidence before resubmitting SGI.")}
                          >
                            [Local Preview] Mentor Reject
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {stepRejection?.step === "SGI_CALCULATION" && (
                        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          Rejected by Mentor: {stepRejection.reason}
                        </div>
                      )}
                      {workflow.canSubmitCalculateSgi && (
                        <div className="space-y-3 border-t border-border pt-3">
                          {linkedAttendanceMissing && (
                            <div
                              role="alert"
                              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                            >
                              Attendance is linked with SGI for this semester, but no H1/H5 attendance sessions have been recorded for you yet.
                            </div>
                          )}
                          {!projectsInputsValid && (
                            <div
                              role="alert"
                              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                            >
                              Enter Mini Projects and Main Projects manually above before submitting for Mentor approval. Missing project entries never auto-default to 0.
                            </div>
                          )}
                          <div className="flex flex-wrap items-end gap-3">
                            <div className="flex-1 min-w-[200px]">
                              <Label className="text-xs">Confirm Registration / Roll No ({expectedConfirmId})</Label>
                              <Input
                                value={regConfirm}
                                onChange={(e) => setRegConfirm(e.target.value)}
                                placeholder={expectedConfirmId}
                                className="mt-1 h-9 font-mono text-xs"
                              />
                            </div>
                            <Button
                              type="submit"
                              size="sm"
                              disabled={
                                Boolean(submittingStep) ||
                                !projectsInputsValid ||
                                linkedAttendanceMissing
                              }
                            >
                              {submittingStep === "SGI_CALCULATION"
                                ? "Submitting..."
                                : linkedAttendanceMissing
                                  ? "Attendance Sessions Required"
                                  : projectsInputsValid
                                    ? "Submit Projects & SGI for Mentor Approval"
                                    : "Enter Projects to Submit SGI"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </form>
              </CardContent>
            </Card>

            <Card className="min-w-0 xl:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Computed Breakdown (40 / 20 / 10 / 20 / 10)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(() => {
                  const hasPersistedVerified =
                    isLiveSupabase &&
                    liveBundle?.academics?.projectsApprovalStatus === "APPROVED" &&
                    liveBundle?.academics?.finalSgi !== null &&
                    liveBundle?.academics?.finalSgi !== undefined &&
                    sgiDone;
                  const displayedSgi = hasPersistedVerified
                    ? (liveBundle!.academics!.finalSgi as number).toFixed(2)
                    : projectsInputsValid
                      ? liveSgiPreview.finalSgi.toFixed(2)
                      : "Pending";
                  const displayedGrade = hasPersistedVerified
                    ? liveBundle!.academics!.sgiGrade || getSgiGradeLabel(liveBundle!.academics!.finalSgi as number)
                    : projectsInputsValid
                      ? liveSgiPreview.gradeLabel
                      : "Enter Mini & Main Projects Manually";
                  const pillarRows = hasPersistedVerified
                    ? [
                        {
                          label: "Academic (40%)",
                          score:
                            liveBundle!.academics!.academicScore !== null
                              ? liveBundle!.academics!.academicScore.toFixed(2)
                              : "—",
                        },
                        {
                          label: "Skills (20%)",
                          score:
                            liveBundle!.academics!.skillsScore !== null
                              ? liveBundle!.academics!.skillsScore.toFixed(2)
                              : "—",
                        },
                        {
                          label: "Projects (10%)",
                          score:
                            liveBundle!.academics!.projectsScore !== null
                              ? liveBundle!.academics!.projectsScore.toFixed(2)
                              : "—",
                        },
                        {
                          label: "Activities (20%)",
                          score:
                            liveBundle!.academics!.activitiesScore !== null
                              ? liveBundle!.academics!.activitiesScore.toFixed(2)
                              : "—",
                        },
                        {
                          label: "Discipline (10%)",
                          score:
                            liveBundle!.academics!.disciplineScore !== null
                              ? liveBundle!.academics!.disciplineScore.toFixed(2)
                              : "—",
                        },
                      ]
                    : [
                        { label: "Academic (40%)", score: liveSgiPreview.academicScore.toFixed(2) },
                        { label: "Skills (20%)", score: liveSgiPreview.skillsScore.toFixed(2) },
                        {
                          label: "Projects (10%)",
                          score: projectsInputsValid
                            ? liveSgiPreview.projectsScore.toFixed(2)
                            : "Pending Entry",
                        },
                        { label: "Activities (20%)", score: liveSgiPreview.activitiesScore.toFixed(2) },
                        { label: "Discipline (10%)", score: liveSgiPreview.disciplineScore.toFixed(2) },
                      ];
                  return (
                    <>
                      <div className="rounded-xl border border-primary/30 bg-primary/10 p-4 text-center">
                        <div className="text-xs font-medium text-muted-foreground">
                          {hasPersistedVerified
                            ? "Verified Final Weighted SGI"
                            : sgiSubmitted && !sgiDone
                              ? "Proposed SGI (Pending Mentor Approval)"
                              : "Draft SGI Preview"}
                        </div>
                        <div className="mt-1 font-mono text-3xl font-extrabold text-primary">
                          {displayedSgi}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-foreground">
                          {displayedGrade}
                        </div>
                      </div>
                      <div className="space-y-2 text-xs">
                        {pillarRows.map((p) => (
                          <div key={p.label} className="flex items-center justify-between rounded-lg bg-muted/35 px-3 py-2">
                            <span>{p.label}</span>
                            <span className="font-mono font-bold text-foreground">
                              {typeof p.score === "string" && /^\d/.test(p.score) ? `${p.score} / 10` : p.score}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  );
                })()}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog
          open={editSubsOpen}
          onOpenChange={setEditSubsOpen}
          title={`Edit Subjects — Semester ${semester.semesterNumber}`}
          description="Mirrors edit_subjects.php (strictly scoped to student's own subjects)."
          maxWidthClass="max-w-2xl"
          footer={
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setEditSubsOpen(false);
                showToast("Subjects updated cleanly in local preview.");
              }}
            >
              Done Editing
            </Button>
          }
        >
          <div className="space-y-2.5">
            {subjectsState.map((sub) => (
              <div key={sub.id} className="grid grid-cols-12 gap-2">
                <Input
                  value={sub.name}
                  onChange={(e) =>
                    setSubjectsState((prev) =>
                      prev.map((x) => (x.id === sub.id ? { ...x, name: e.target.value } : x))
                    )
                  }
                  className="col-span-6 h-8 text-xs"
                />
                <Input
                  value={sub.code}
                  onChange={(e) =>
                    setSubjectsState((prev) =>
                      prev.map((x) => (x.id === sub.id ? { ...x, code: e.target.value } : x))
                    )
                  }
                  className="col-span-3 h-8 font-mono text-xs"
                />
                <Input
                  type="number"
                  min={0}
                  max={6}
                  value={sub.credits}
                  onChange={(e) =>
                    setSubjectsState((prev) =>
                      prev.map((x) =>
                        x.id === sub.id ? { ...x, credits: Number(e.target.value) } : x
                      )
                    )
                  }
                  className="col-span-3 h-8 text-xs"
                />
              </div>
            ))}
          </div>
        </Dialog>
        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
