import * as React from "react";
import { Award, ChevronLeft, Eye, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  calculateCatTotals,
  extractCatCellValue,
  formatCatOutOf100Total,
  getSgiGradeLabel,
  normalizeCatScoreTo100,
  sortSubjectsDefaultOrder,
} from "@/domain/sgiRules";
import { DocumentPreviewModal, type ViewableDocument } from "@/features/shared/DocumentViewer";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import { supabaseSemesterWorkflowApi } from "@/services/semesterWorkflowService";
import type { MarkCellValue } from "@/types/sgi";

export type LiveStudentInspectionBundle = Awaited<
  ReturnType<typeof supabaseSemesterWorkflowApi.fetchStudentInspectionBundle>
>;
export type LiveInspectedSemester = LiveStudentInspectionBundle["semesters"][number];

function formatCatCell100(cell: MarkCellValue): string {
  if (cell.state === "published") {
    return `${normalizeCatScoreTo100(cell.score, cell.maxScore)}/100`;
  }
  if (cell.state === "absent") return "AB";
  if (cell.state === "nil") return "NIL";
  return "—";
}

function formatFinalCaCell(cell: MarkCellValue): string {
  if (cell.state === "published") {
    return `${cell.score}/${cell.maxScore}`;
  }
  if (cell.state === "absent") return "AB";
  if (cell.state === "nil") return "NIL";
  return "—";
}

function resolveSemesterStatusBadge(sem: LiveInspectedSemester): {
  label: string;
  variant: "success" | "warning" | "destructive" | "outline";
} {
  if (sem.academics?.isInvalidated || sem.academics?.sgiGrade === "INVALIDATED") {
    return { label: "Invalidated", variant: "warning" };
  }
  if (sem.workflowStatus === "FINALIZED" || sem.academics?.approvalStatus === "VERIFIED") {
    return { label: "Verified / Finalized", variant: "success" };
  }
  if (sem.workflowStatus === "REJECTED") {
    return { label: "Returned", variant: "destructive" };
  }
  if (sem.reopenedCount > 0) {
    return { label: `Reopened (${sem.reopenedCount}×)`, variant: "warning" };
  }
  if (sem.exists) {
    return { label: "In Progress", variant: "warning" };
  }
  return { label: "Not Started", variant: "outline" };
}

export interface StudentSemesterInspectionController {
  open: boolean;
  loading: boolean;
  error: string;
  bundle: LiveStudentInspectionBundle | null;
  selectedSemesterNo: number | null;
  openedFromSemesterDirect: boolean;
  openStudent: (studentId: string) => Promise<void>;
  openSemester: (studentId: string, semesterNo: number) => Promise<void>;
  selectSemester: (semesterNo: number | null) => void;
  closeAll: () => void;
  reloadCurrent: () => Promise<void>;
}

export function useStudentSemesterInspection(): StudentSemesterInspectionController {
  const [targetStudentId, setTargetStudentId] = React.useState<string | null>(null);
  const [selectedSemesterNo, setSelectedSemesterNo] = React.useState<number | null>(null);
  const [openedFromSemesterDirect, setOpenedFromSemesterDirect] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [bundle, setBundle] = React.useState<LiveStudentInspectionBundle | null>(null);
  const requestSeqRef = React.useRef(0);

  const loadForStudent = React.useCallback(async (studentId: string) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError("");
    try {
      const data = await supabaseSemesterWorkflowApi.fetchStudentInspectionBundle(studentId);
      if (seq !== requestSeqRef.current) return;
      setBundle(data);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load student academic and semester details."
      );
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const openStudent = React.useCallback(
    async (studentId: string) => {
      setTargetStudentId(studentId);
      setSelectedSemesterNo(null);
      setOpenedFromSemesterDirect(false);
      setBundle(null);
      await loadForStudent(studentId);
    },
    [loadForStudent]
  );

  const openSemester = React.useCallback(
    async (studentId: string, semesterNo: number) => {
      setTargetStudentId(studentId);
      setSelectedSemesterNo(semesterNo);
      setOpenedFromSemesterDirect(true);
      if (!bundle || bundle.student.id !== studentId) {
        setBundle(null);
        await loadForStudent(studentId);
      }
    },
    [bundle, loadForStudent]
  );

  const selectSemester = React.useCallback((semesterNo: number | null) => {
    setOpenedFromSemesterDirect(false);
    setSelectedSemesterNo(semesterNo);
  }, []);

  const closeAll = React.useCallback(() => {
    requestSeqRef.current++;
    setTargetStudentId(null);
    setSelectedSemesterNo(null);
    setOpenedFromSemesterDirect(false);
    setError("");
    setLoading(false);
  }, []);

  const reloadCurrent = React.useCallback(async () => {
    if (!targetStudentId) return;
    await loadForStudent(targetStudentId);
  }, [loadForStudent, targetStudentId]);

  return {
    open: Boolean(targetStudentId),
    loading,
    error,
    bundle,
    selectedSemesterNo,
    openedFromSemesterDirect,
    openStudent,
    openSemester,
    selectSemester,
    closeAll,
    reloadCurrent,
  };
}

export function StudentSemesterInspectionModals({
  inspection,
}: {
  inspection: StudentSemesterInspectionController;
}) {
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  const selectedSemester: LiveInspectedSemester | null = React.useMemo(() => {
    if (!inspection.bundle || inspection.selectedSemesterNo === null) return null;
    return (
      inspection.bundle.semesters.find(
        (s) => s.semesterNo === inspection.selectedSemesterNo
      ) ?? null
    );
  }, [inspection.bundle, inspection.selectedSemesterNo]);

  const showStudentDialog =
    inspection.open &&
    (inspection.selectedSemesterNo === null ||
      (inspection.loading && !selectedSemester) ||
      Boolean(inspection.error && !selectedSemester));

  const showSemesterDialog =
    inspection.open &&
    inspection.selectedSemesterNo !== null &&
    Boolean(selectedSemester);

  return (
    <>
      <Dialog
        open={showStudentDialog}
        onOpenChange={(open) => {
          if (!open) inspection.closeAll();
        }}
        maxWidthClass="max-w-3xl"
        title={
          inspection.bundle
            ? `${inspection.bundle.student.name} (${inspection.bundle.student.rollNo})`
            : inspection.selectedSemesterNo !== null
              ? `Loading Semester ${inspection.selectedSemesterNo} Details`
              : "Student Details & Semesters"
        }
        description="Student profile summary, LEAP & coding connectivity, and clickable semester academic details."
        footer={
          <Button type="button" size="sm" onClick={inspection.closeAll}>
            Close
          </Button>
        }
      >
        {inspection.error ? (
          <ErrorState
            message={inspection.error}
            onRetry={() => void inspection.reloadCurrent()}
          />
        ) : inspection.loading || !inspection.bundle ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-36 w-full rounded-xl" />
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/35 p-3.5 sm:grid-cols-4">
              <div>
                <span className="text-muted-foreground">Reg No:</span>
                <div className="font-mono font-semibold">
                  {inspection.bundle.student.regNo}
                </div>
              </div>
              <div>
                <span className="text-muted-foreground">Department / Class:</span>
                <div className="font-semibold">
                  {inspection.bundle.student.department} ({inspection.bundle.student.classSection})
                </div>
              </div>
              <div>
                <span className="text-muted-foreground">Batch / Years:</span>
                <div className="font-mono font-semibold">
                  {inspection.bundle.student.batchNo} · Sem {inspection.bundle.student.currentSemester}
                </div>
              </div>
              <div>
                <span className="text-muted-foreground">Account / Mentor:</span>
                <div className="font-mono font-semibold">
                  {inspection.bundle.student.accountStatus} · {inspection.bundle.student.assignedMentorCode}
                </div>
              </div>
              <div className="col-span-2">
                <span className="text-muted-foreground">Email:</span>
                <div className="truncate font-mono text-[11px]">
                  {inspection.bundle.student.email || "—"}
                </div>
              </div>
              <div className="col-span-2">
                <span className="text-muted-foreground">Phone:</span>
                <div className="font-mono text-[11px]">
                  {inspection.bundle.student.phone || "—"}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/20 px-3.5 py-2.5 text-[11px]">
              <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                <Award className="h-3.5 w-3.5 text-primary" />
                LEAP:
              </span>
              <span className="font-mono">
                {inspection.bundle.leapApplication?.enrollmentDecision ?? "Not Applied"}
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="font-semibold text-foreground">Approved SAP:</span>
              <span className="font-mono">
                {inspection.bundle.sapSummary.approvedPoints} pts (
                {inspection.bundle.sapSummary.approvedCount} items)
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="font-semibold text-foreground">Coding Profiles:</span>
              {inspection.bundle.codingProfiles.length === 0 ? (
                <span className="text-muted-foreground">None connected</span>
              ) : (
                <span className="font-mono">
                  {inspection.bundle.codingProfiles
                    .map((cp) => `${cp.platform} (@${cp.username})`)
                    .join(", ")}
                </span>
              )}
            </div>

            <div>
              <div className="mb-2 font-semibold text-foreground">
                Semesters ({inspection.bundle.semesters.length}) — Click any semester to inspect subjects, CAT marks (/100), Final CA, SGI &amp; documents
              </div>
              {inspection.bundle.semesters.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5 text-center text-muted-foreground">
                  This student has not started or recorded any semester workflow yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Semester</TableHead>
                        <TableHead className="text-center">Academic Year</TableHead>
                        <TableHead className="text-center">Status</TableHead>
                        <TableHead className="text-center">Subjects</TableHead>
                        <TableHead className="text-center">Credits</TableHead>
                        <TableHead className="text-center">GPA / CGPA</TableHead>
                        <TableHead className="text-center">Att %</TableHead>
                        <TableHead className="text-center">Verified SGI</TableHead>
                        <TableHead className="text-center">Detail</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {inspection.bundle.semesters.map((sem) => {
                        const badge = resolveSemesterStatusBadge(sem);
                        const verifiedSgi = sem.academics?.verifiedFinalSgi ?? null;
                        return (
                          <TableRow
                            key={`${sem.semesterNo}-${sem.workflowId ?? "acad"}`}
                            className="cursor-pointer hover:bg-muted/40"
                            onClick={() => inspection.selectSemester(sem.semesterNo)}
                          >
                            <TableCell className="font-semibold text-xs">
                              Sem {sem.semesterNo}
                            </TableCell>
                            <TableCell className="text-center font-mono text-[11px]">
                              {sem.academicYearLabel}
                            </TableCell>
                            <TableCell className="text-center">
                              <Badge variant={badge.variant} className="text-[10px]">
                                {badge.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">
                              {sem.subjects.length}
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">
                              {sem.plannedCredits}
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">
                              {sem.academics?.gpa !== null && sem.academics?.gpa !== undefined
                                ? sem.academics.gpa.toFixed(2)
                                : "—"}{" "}
                              /{" "}
                              {sem.academics?.cgpa !== null && sem.academics?.cgpa !== undefined
                                ? sem.academics.cgpa.toFixed(2)
                                : "—"}
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs">
                              {sem.academics?.attendancePct !== null &&
                              sem.academics?.attendancePct !== undefined
                                ? `${sem.academics.attendancePct.toFixed(1)}%`
                                : "—"}
                            </TableCell>
                            <TableCell className="text-center font-mono text-xs font-bold text-primary">
                              {verifiedSgi !== null
                                ? verifiedSgi.toFixed(2)
                                : sem.academics?.isInvalidated
                                  ? "Invalidated"
                                  : "—"}
                            </TableCell>
                            <TableCell className="text-center">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 text-[11px]"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  inspection.selectSemester(sem.semesterNo);
                                }}
                              >
                                <Eye className="h-3 w-3" />
                                Inspect
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={showSemesterDialog}
        onOpenChange={(open) => {
          if (!open) {
            if (inspection.openedFromSemesterDirect) {
              inspection.closeAll();
            } else {
              inspection.selectSemester(null);
            }
          }
        }}
        maxWidthClass="max-w-4xl"
        title={
          selectedSemester && inspection.bundle
            ? `${inspection.bundle.student.name} (${inspection.bundle.student.rollNo}) — Semester ${selectedSemester.semesterNo} Detail`
            : "Semester Detail"
        }
        description={
          selectedSemester
            ? `${resolveSemesterStatusBadge(selectedSemester).label} · Academic Year ${selectedSemester.academicYearLabel}`
            : ""
        }
        footer={
          <div className="flex w-full justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1"
              onClick={() => inspection.selectSemester(null)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              View All Semesters &amp; Student Details
            </Button>
            <Button type="button" size="sm" onClick={inspection.closeAll}>
              Done
            </Button>
          </div>
        }
      >
        {selectedSemester &&
          inspection.bundle &&
          (() => {
            const addedIdSet = new Set(selectedSemester.creditAddedSubjectIds ?? []);
            const removedSubjects = selectedSemester.removedSubjects ?? [];
            const catTotals = calculateCatTotals(
              selectedSemester.subjects.map((s) => {
                const c1 = extractCatCellValue(s.cat1, selectedSemester.rule.cat1Max);
                const c2 = extractCatCellValue(s.cat2, selectedSemester.rule.cat2Max);
                const c3 = extractCatCellValue(s.cat3, selectedSemester.rule.cat3Max);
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
            const ac = selectedSemester.academics;
            const verifiedSgi = ac?.verifiedFinalSgi ?? null;
            const milestones = [
              { label: "Reg", done: selectedSemester.registrationApproved },
              { label: "CAT1", done: selectedSemester.cat1Saved },
              { label: "CAT2", done: selectedSemester.cat2Saved },
              { label: "CAT3", done: selectedSemester.cat3Saved },
              { label: "Credits", done: selectedSemester.creditSubjectsApproved },
              { label: "Verify", done: selectedSemester.verificationApproved },
              { label: "Final CA", done: selectedSemester.finalCaApproved },
              { label: "SGI", done: selectedSemester.sgiApproved },
            ];
            const pillars = [
              { label: "Academic (40%)", score: ac?.academicScore ?? null },
              { label: "Skills (20%)", score: ac?.skillsScore ?? null },
              { label: "Projects (10%)", score: ac?.projectsScore ?? null },
              { label: "Activities (20%)", score: ac?.activitiesScore ?? null },
              { label: "Discipline (10%)", score: ac?.disciplineScore ?? null },
            ];

            return (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">Verified SGI</div>
                    <div className="font-mono text-xl font-bold text-primary">
                      {verifiedSgi !== null
                        ? verifiedSgi.toFixed(2)
                        : ac?.isInvalidated
                          ? "Invalidated"
                          : "—"}
                    </div>
                    {verifiedSgi !== null && (
                      <div className="text-[10px] text-muted-foreground">
                        {getSgiGradeLabel(verifiedSgi)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">GPA</div>
                    <div className="font-mono text-xl font-bold">
                      {ac?.gpa !== null && ac?.gpa !== undefined ? ac.gpa.toFixed(2) : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">CGPA</div>
                    <div className="font-mono text-xl font-bold">
                      {ac?.cgpa !== null && ac?.cgpa !== undefined ? ac.cgpa.toFixed(2) : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 text-center">
                    <div className="text-muted-foreground">Attendance</div>
                    <div className="font-mono text-xl font-bold">
                      {ac?.attendancePct !== null && ac?.attendancePct !== undefined
                        ? `${ac.attendancePct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-2 font-semibold text-foreground">
                    SGI Component Scores
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {pillars.map((p) => (
                      <div
                        key={p.label}
                        className="rounded-lg border border-border bg-card p-2.5 text-center"
                      >
                        <div className="text-[10px] text-muted-foreground">{p.label}</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-primary">
                          {p.score !== null && Number.isFinite(p.score) ? p.score.toFixed(2) : "—"}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-muted/20 p-3">
                  <span className="mr-1 font-semibold text-foreground">Workflow Progress:</span>
                  {milestones.map((m) => (
                    <span
                      key={m.label}
                      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        m.done
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "border-border bg-background text-muted-foreground"
                      }`}
                    >
                      {m.done ? "✓" : "○"} {m.label}
                    </span>
                  ))}
                </div>

                {selectedSemester.reopenedCount > 0 && selectedSemester.lastReopenedReason && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
                    <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      <strong>Reopened ({selectedSemester.reopenedCount}×):</strong>{" "}
                      {selectedSemester.lastReopenedReason}
                    </span>
                  </div>
                )}

                {selectedSemester.subjects.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5 text-center text-muted-foreground">
                    No subjects recorded for Semester {selectedSemester.semesterNo} yet.
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto rounded-xl border border-border">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-muted/50 text-muted-foreground">
                          <tr>
                            <th className="px-2.5 py-2">Subject</th>
                            <th className="px-2.5 py-2 text-center">Code</th>
                            <th className="px-2.5 py-2 text-center">Cr</th>
                            <th className="px-2.5 py-2 text-center">Type</th>
                            <th className="px-2.5 py-2 text-center">CAT 1 (100)</th>
                            <th className="px-2.5 py-2 text-center">CAT 2 (100)</th>
                            <th className="px-2.5 py-2 text-center">CAT 3 (100)</th>
                            <th className="px-2.5 py-2 text-center">Final CA</th>
                            <th className="px-2.5 py-2 text-center">Grade</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sortSubjectsDefaultOrder(selectedSemester.subjects).map((sub) => (
                            <tr key={sub.id} className="border-t border-border">
                              <td className="px-2.5 py-1.5 font-medium">
                                {sub.name}{" "}
                                {addedIdSet.has(sub.id) && (
                                  <Badge variant="success" className="ml-1 text-[9px]">
                                    Added Credit
                                  </Badge>
                                )}
                                {sub.facultyName === "Pending Addition Approval" && (
                                  <Badge variant="warning" className="ml-1 text-[9px]">
                                    Pending Add
                                  </Badge>
                                )}
                                {sub.facultyName === "Pending Removal Approval" && (
                                  <Badge variant="destructive" className="ml-1 text-[9px]">
                                    Pending Removal
                                  </Badge>
                                )}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono">{sub.code}</td>
                              <td className="px-2.5 py-1.5 text-center font-mono">{sub.credits}</td>
                              <td className="px-2.5 py-1.5 text-center">
                                {sub.isInternal ? "Internal" : sub.category}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono">
                                {sub.isInternal ? formatCatCell100(sub.cat1) : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono">
                                {sub.isInternal ? formatCatCell100(sub.cat2) : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono">
                                {sub.isInternal ? formatCatCell100(sub.cat3) : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono font-semibold">
                                {formatFinalCaCell(sub.finalCa)}
                              </td>
                              <td className="px-2.5 py-1.5 text-center font-mono font-bold">
                                {sub.grade ?? "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      {[
                        { lbl: "CAT 1 Total", t: catTotals.cat1Total, m: catTotals.cat1Max },
                        { lbl: "CAT 2 Total", t: catTotals.cat2Total, m: catTotals.cat2Max },
                        { lbl: "CAT 3 Total", t: catTotals.cat3Total, m: catTotals.cat3Max },
                      ].map((c) => (
                        <div
                          key={c.lbl}
                          className="flex items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2"
                        >
                          <span className="font-medium text-muted-foreground">{c.lbl}</span>
                          <span className="font-mono font-bold text-foreground">
                            {formatCatOutOf100Total(c.t, c.m)} / 100 (
                            {c.m > 0 ? ((c.t / c.m) * 100).toFixed(1) : 0}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {removedSubjects.length > 0 && (
                  <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
                    <div className="font-semibold text-destructive">
                      Removed Credit / Semester Subjects ({removedSubjects.length})
                    </div>
                    <div className="mt-1 flex flex-wrap gap-2 font-mono text-[11px]">
                      {removedSubjects.map((rm) => (
                        <span
                          key={rm.id}
                          className="rounded border border-destructive/30 bg-background px-2 py-0.5"
                        >
                          - {rm.code} · {rm.name} ({rm.credits} cr)
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSemester.requests.length > 0 && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3">
                    <div className="font-semibold text-foreground">
                      Workflow Approval History ({selectedSemester.requests.length})
                    </div>
                    <div className="mt-1.5 space-y-1 font-mono text-[11px] text-muted-foreground">
                      {selectedSemester.requests.map((r) => (
                        <div key={r.id} className="flex flex-wrap items-center gap-x-2">
                          <span className="font-semibold text-foreground">{r.approvalType}</span>
                          <span>· {r.status}</span>
                          {r.reviewerRemarks && <span>— {r.reviewerRemarks}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2 border-t border-border pt-3">
                  <div className="font-semibold text-foreground">
                    Uploaded CA &amp; Result Documents ({selectedSemester.documents.length})
                  </div>
                  {selectedSemester.documents.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground">
                      No CA Mark Sheet or Result Copy files uploaded for this semester.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {selectedSemester.documents.map((docItem) => (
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
                          onPreview={setPreviewDoc}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
      </Dialog>

      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
    </>
  );
}
