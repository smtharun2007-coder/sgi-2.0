import * as React from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  FileCheck2,
  Layers,
  MessageSquarePlus,
  Plus,
  PlusCircle,
  Target,
  Trash2,
  TrendingDown,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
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
import {
  calculateAnalyticsCompositeScore,
  calculateCaPercent,
  calculateSubjectCatSummary,
  extractCatCellValue,
  getSgiGradeLabel,
} from "@/domain/sgiRules";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { PerformanceTrendChart } from "@/features/student/dashboard/components/PerformanceTrendChart";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { useMockAuth } from "@/context/MockAuthContext";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { fetchLiveStudentAcademicsOverview } from "@/services/liveStudentPortalService";
import { supabaseSemesterWorkflowApi } from "@/services/semesterWorkflowService";
import { studentPortalService } from "@/services/studentPortalService";
import type { ApprovalItem, MarkCellValue, SemesterRecord } from "@/types/sgi";

function formatMarkCell(val: MarkCellValue): { label: string; tone: string } {
  switch (val.state) {
    case "published":
      return { label: `${val.score}/${val.maxScore}`, tone: "text-foreground font-semibold" };
    case "absent":
      return { label: "AB (Absent)", tone: "text-destructive font-semibold" };
    case "nil":
      return { label: "NIL (Excluded)", tone: "text-muted-foreground" };
    case "not_attempted":
      return { label: "Not Attempted", tone: "text-amber-600 dark:text-amber-400" };
    case "not_applicable":
      return { label: "N/A", tone: "text-muted-foreground/70" };
    case "not_published":
      return { label: "Not Published", tone: "text-muted-foreground italic" };
  }
}

function getSemesterStatusVariant(status: SemesterRecord["status"]) {
  switch (status) {
    case "Finalized":
      return "success";
    case "Completed":
      return "default";
    case "In Progress":
      return "warning";
    case "Upcoming":
      return "outline";
  }
}

export function AcademicsPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const canMutate = canMutatePreviewModule(session);
  const { data, loading, error, reload } = usePortalQuery(async () => {
    if (isLiveSupabase) {
      return fetchLiveStudentAcademicsOverview(session);
    }
    if (!canMutate) {
      return null;
    }
    const mock = await studentPortalService.fetchAcademicsData();
    return {
      ...mock,
      assignedMentorName: null,
      assignedMentorCode: session?.mentorCode ?? null,
    };
  }, [isLiveSupabase, canMutate, session?.userId]);
  const [activeTab, setActiveTab] = React.useState("semesters");
  const [approvalFilter, setApprovalFilter] = React.useState<string>("all");
  const [approvalSemFilter, setApprovalSemFilter] = React.useState<string>("all");
  const [yearFilter, setYearFilter] = React.useState<string>("all");
  const [localSemesters, setLocalSemesters] = React.useState<SemesterRecord[] | null>(null);
  const [localApprovals, setLocalApprovals] = React.useState<ApprovalItem[] | null>(null);
  const [actionToast, setActionToast] = React.useState("");

  // Add Semester modal
  const [addSemOpen, setAddSemOpen] = React.useState(false);
  const [newSemNo, setNewSemNo] = React.useState("5");
  const [newSemAy, setNewSemAy] = React.useState("2026-2027");
  const [newSemMentorId, setNewSemMentorId] = React.useState(session?.mentorCode ?? "");
  const [mentorVerifyMsg, setMentorVerifyMsg] = React.useState("");
  const [registerBusy, setRegisterBusy] = React.useState(false);
  const [registerErr, setRegisterErr] = React.useState("");
  const [newSubjects, setNewSubjects] = React.useState<
    Array<{ name: string; code: string; credits: string; internal: "yes" | "no" }>
  >([{ name: "", code: "", credits: "3", internal: "yes" }]);

  // Delete semester & delete pending approval confirmations
  const [deleteSemTarget, setDeleteSemTarget] = React.useState<SemesterRecord | null>(null);
  const [deleteApprovalTarget, setDeleteApprovalTarget] = React.useState<ApprovalItem | null>(null);

  // Correction modal
  const [correctionOpen, setCorrectionOpen] = React.useState(false);
  const [correctionType, setCorrectionType] = React.useState("CAT / CA Clarification");
  const [correctionSem, setCorrectionSem] = React.useState("5");
  const [correctionRemarks, setCorrectionRemarks] = React.useState("");

  React.useEffect(() => {
    if (data) {
      setLocalSemesters(data.semesters);
      setLocalApprovals(data.approvals);
      if (data.assignedMentorCode) {
        setNewSemMentorId((prev) => prev || data.assignedMentorCode || "");
      }
    }
  }, [data]);

  const showToast = (msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => setActionToast(""), 3500);
  };

  if (loading) {
    return (
      <AppShell title="Academics" subtitle="Loading academic records...">
        <Skeleton className="h-96 rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="Academics">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell title="Academics">
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified student account to inspect your live semester workflows, CAT marks, SGI scores, and approvals."
        />
      </AppShell>
    );
  }

  const semesters = localSemesters ?? data.semesters;
  const { trends, catSummaries } = data;
  const approvalsList = localApprovals ?? data.approvals;
  const currentSem: SemesterRecord | null =
    semesters.find((s) => s.status === "In Progress") ??
    semesters[semesters.length - 1] ??
    null;
  const earnedCredits = semesters.reduce((sum, s) => sum + s.earnedCredits, 0);
  const plannedProgrammeCredits = semesters.reduce((sum, s) => sum + s.plannedCredits, 0);
  const creditProgressPct =
    plannedProgrammeCredits > 0 ? Math.round((earnedCredits / plannedProgrammeCredits) * 100) : 0;

  const academicYears = Array.from(new Set(semesters.map((s) => s.academicYear)));
  const visibleSemesters =
    yearFilter === "all"
      ? semesters
      : semesters.filter((s) => s.academicYear === yearFilter);

  const activeSubjectsForCat = (currentSem?.subjects ?? []).filter((s) => s.isInternal);
  const catChartData = activeSubjectsForCat.map((s) => ({
    code: s.code,
    CAT1: s.cat1.state === "published" ? s.cat1.score : null,
    CAT2: s.cat2.state === "published" ? s.cat2.score : null,
    CAT3: s.cat3.state === "published" ? s.cat3.score : null,
  }));

  // Analytics highlights & charts
  const scoredTrends = trends.filter((t) => typeof t.sgi === "number" && t.sgi >= 0);
  const bestSem = [...scoredTrends].sort((a, b) => b.sgi - a.sgi)[0];
  const worstSem = [...scoredTrends].sort((a, b) => a.sgi - b.sgi)[0];
  const lowAttendanceSems = trends.filter((t) => t.attendancePct < 80);

  const analyticsSubjectRows = (currentSem?.subjects ?? [])
    .filter((s) => s.isInternal && s.finalCa.state === "published")
    .map((s) => {
      const c1 = extractCatCellValue(s.cat1);
      const c2 = extractCatCellValue(s.cat2);
      const c3 = extractCatCellValue(s.cat3);
      const catSummary = calculateSubjectCatSummary(c1.mark, c2.mark, c3.mark, {
        cat1Max: c1.maxScore,
        cat2Max: c2.maxScore,
        cat3Max: c3.maxScore,
      });
      const caPct =
        s.finalCa.state === "published"
          ? calculateCaPercent(s.finalCa.score, s.finalCa.maxScore)
          : 0;
      const catAvg = catSummary.percentage ?? 0;
      return {
        code: s.code,
        name: s.name,
        catAvg,
        caPct,
        composite: calculateAnalyticsCompositeScore(catAvg, caPct),
      };
    });

  const sortedSubjects = [...analyticsSubjectRows].sort((a, b) => b.composite - a.composite);
  const bestSubject = sortedSubjects[0];
  const needsFocusSubject = sortedSubjects[sortedSubjects.length - 1];

  const filteredApprovals = approvalsList.filter((a) => {
    if (approvalFilter !== "all" && a.status !== approvalFilter) return false;
    if (approvalSemFilter !== "all" && String(a.semester) !== approvalSemFilter) return false;
    return true;
  });

  const handleAddSemesterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisterErr("");
    if (isLiveSupabase) {
      const semInt = Number.parseInt(newSemNo, 10) || 1;
      if (!newSemMentorId.trim()) {
        setRegisterErr("Mentor code is required to register a semester.");
        return;
      }
      setRegisterBusy(true);
      try {
        await supabaseSemesterWorkflowApi.registerSemester(
          semInt,
          newSemAy.trim() || "2026-2027",
          newSemMentorId.trim().toUpperCase()
        );
        setAddSemOpen(false);
        showToast(`Semester ${semInt} registered cleanly and queued for Mentor approval.`);
        reload();
      } catch (err) {
        setRegisterErr(err instanceof Error ? err.message : "Failed to register semester.");
      } finally {
        setRegisterBusy(false);
      }
      return;
    }
    if (!canMutate) {
      showToast("Semester registration requires an active Supabase student session.");
      return;
    }
    const validSubs = newSubjects.filter((s) => s.name.trim() && s.code.trim());
    if (validSubs.length === 0) return;
    const semInt = Number.parseInt(newSemNo, 10) || 6;
    const req: ApprovalItem = {
      id: `APR-${515 + approvalsList.length}`,
      type: "Semester Registration",
      semester: semInt,
      submittedAt: "Local Preview",
      status: "pending",
      reviewer: data.assignedMentorName ?? "Assigned Mentor",
      remarks: `Sem ${semInt} registration (${validSubs.length} subjects) sent to ${newSemMentorId}`,
    };
    setLocalApprovals([req, ...approvalsList]);
    setAddSemOpen(false);
    setNewSubjects([{ name: "", code: "", credits: "3", internal: "yes" }]);
    showToast(`Semester ${semInt} Registration submitted for mentor approval (Local Preview).`);
  };

  const handleDeleteSemesterConfirm = () => {
    if (!deleteSemTarget || !canMutate) return;
    setLocalSemesters(semesters.filter((s) => s.id !== deleteSemTarget.id));
    showToast(`Removed unstarted Semester ${deleteSemTarget.semesterNumber} from local preview.`);
    setDeleteSemTarget(null);
  };

  const handleDeletePendingApproval = () => {
    if (!deleteApprovalTarget || !canMutate) return;
    setLocalApprovals(approvalsList.filter((a) => a.id !== deleteApprovalTarget.id));
    showToast(`Deleted pending approval ${deleteApprovalTarget.id}.`);
    setDeleteApprovalTarget(null);
  };

  const handleSubmitCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate || !correctionRemarks.trim()) return;
    const nextItem: ApprovalItem = {
      id: `APR-${520 + approvalsList.length}`,
      type: correctionType,
      semester: Number.parseInt(correctionSem, 10) || 5,
      submittedAt: "Local Preview",
      status: "pending",
      reviewer: data.assignedMentorName ?? "Assigned Mentor",
      remarks: correctionRemarks.trim(),
    };
    setLocalApprovals([nextItem, ...approvalsList]);
    setCorrectionRemarks("");
    setCorrectionOpen(false);
    showToast("Local preview correction request queued under Academic Approvals.");
  };

  return (
    <AppShell
      title="Academics"
      subtitle={
        isLiveSupabase
          ? "8-Semester Programme, CAT Marks, Analytics & Live Workflow Approvals"
          : "8-Semester Programme, Add Semester, CAT, Analytics & Approvals · Local Preview"
      }
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Academics" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && canMutate && (
          <ReadOnlyPreviewBanner moduleName="8-Semester Directory & Analytics (Local Preview)" />
        )}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label={currentSem ? `Sem ${currentSem.semesterNumber} SGPA` : "Current SGPA"}
            value={
              currentSem?.gpa !== null && currentSem?.gpa !== undefined
                ? currentSem.gpa.toFixed(2)
                : "—"
            }
            subtext={currentSem ? `AY ${currentSem.academicYear}` : "No semester registered yet"}
            badgeText={currentSem?.status ?? "Not Started"}
            badgeTone="neutral"
            icon={BookOpen}
          />
          <KpiCard
            label="Cumulative CGPA"
            value={
              currentSem?.cgpa !== null && currentSem?.cgpa !== undefined
                ? currentSem.cgpa.toFixed(2)
                : "—"
            }
            subtext="Institutional standing"
            badgeText="Out of 10"
            badgeTone="positive"
            icon={FileCheck2}
          />
          <KpiCard
            label="Latest SGI Snapshot"
            value={
              currentSem?.sgiScore !== null && currentSem?.sgiScore !== undefined
                ? currentSem.sgiScore.toFixed(2)
                : "—"
            }
            subtext={
              currentSem?.sgiScore !== null && currentSem?.sgiScore !== undefined
                ? getSgiGradeLabel(currentSem.sgiScore)
                : "Pending / Not Finalized"
            }
            badgeText="SGI History"
            badgeTone="positive"
            icon={CheckCircle2}
            to="/sgi-growth"
          />
          <KpiCard
            label="Programme Credits"
            value={`${earnedCredits} / ${plannedProgrammeCredits}`}
            subtext={`${creditProgressPct}% of 8-sem credit plan`}
            badgeText="Sem 1–8 Plan"
            badgeTone="neutral"
            icon={Layers}
          />
        </section>

        {actionToast && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {actionToast}
          </div>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="flex-wrap">
              <TabsTrigger value="semesters">Semesters (1–8)</TabsTrigger>
              <TabsTrigger value="cat">CAT Performance</TabsTrigger>
              <TabsTrigger value="analytics">All-Sem Analytics</TabsTrigger>
              <TabsTrigger value="approvals">Approvals ({approvalsList.length})</TabsTrigger>
            </TabsList>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="gap-1.5 text-xs" onClick={() => setAddSemOpen(true)}>
                <PlusCircle className="h-3.5 w-3.5" />
                Add Semester
              </Button>
              {!isLiveSupabase && (
                <Button type="button" variant="outline" size="sm" className="gap-1.5 text-xs" onClick={() => setCorrectionOpen(true)}>
                  <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                  Correction
                </Button>
              )}
              {isLiveSupabase && (
                <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                  <Link to="/about">
                    <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                    Request Support
                  </Link>
                </Button>
              )}
            </div>
          </div>

          {/* TAB 1: All Semesters */}
          <TabsContent value="semesters" className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Academic Year:</span>
                <select
                  aria-label="Filter semesters by academic year"
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs text-foreground"
                >
                  <option value="all">All Academic Years</option>
                  {academicYears.map((yr) => (
                    <option key={yr} value={yr}>{yr}</option>
                  ))}
                </select>
              </div>
            </div>

            {visibleSemesters.length === 0 ? (
              <div className="space-y-4">
                <EmptyState
                  title="No Registered Semesters Yet"
                  description="Click Add Semester above or select any Semester (1–8) below to submit your semester registration for Mentor approval."
                />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((semNo) => (
                    <Button key={semNo} asChild variant="outline" size="sm" className="justify-between text-xs">
                      <Link to={`/academics/semester/${semNo}`}>
                        <span>Semester {semNo}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {visibleSemesters.map((sem) => {
                const canDelete = sem.status === "Upcoming";
                return (
                  <Card key={sem.id} className="flex flex-col justify-between transition-all hover:border-primary/40 hover:shadow-sm">
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="text-base">Semester {sem.semesterNumber}</CardTitle>
                        <Badge variant={getSemesterStatusVariant(sem.status)} className="text-[10px]">
                          {sem.status}
                        </Badge>
                      </div>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        AY {sem.academicYear}
                      </p>
                    </CardHeader>
                    <CardContent className="space-y-3 pt-1">
                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-2.5 text-center">
                        <div>
                          <div className="text-[10px] text-muted-foreground">GPA</div>
                          <div className="font-mono text-sm font-bold">{sem.gpa !== null ? sem.gpa.toFixed(2) : "—"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">CGPA</div>
                          <div className="font-mono text-sm font-bold">{sem.cgpa !== null ? sem.cgpa.toFixed(2) : "—"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">SGI</div>
                          <div className="font-mono text-sm font-bold text-primary">{sem.sgiScore !== null ? sem.sgiScore.toFixed(2) : "—"}</div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Cr: {sem.earnedCredits}/{sem.plannedCredits}</span>
                        <span>Att: {sem.attendancePct !== null ? `${sem.attendancePct}%` : "Pending"}</span>
                      </div>
                      <div className="flex gap-2">
                        <Button asChild variant="outline" size="sm" className="flex-1 justify-between text-xs">
                          <Link to={`/academics/semester/${sem.semesterNumber}`}>
                            <span>Open Details</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </Button>
                        {canDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                            onClick={() => setDeleteSemTarget(sem)}
                            aria-label={`Delete Semester ${sem.semesterNumber}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
            )}
          </TabsContent>

          {/* TAB 2: CAT Performance */}
          <TabsContent value="cat" className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {catSummaries.map((cat) => (
                <Card key={cat.exam}>
                  <CardContent className="p-5">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-base font-bold">{cat.exam}</span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {cat.conductedCount}/{cat.totalInternalCount} Credited
                      </Badge>
                    </div>
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="font-mono text-3xl font-bold text-primary">
                        {cat.averageScore.toFixed(1)}%
                      </span>
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{cat.note}</p>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  {currentSem
                    ? `CAT 1 vs CAT 2 vs CAT 3 Marks Comparison (Semester ${currentSem.semesterNumber})`
                    : "CAT 1 vs CAT 2 vs CAT 3 Marks Comparison"}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-80 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={catChartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                      <Tooltip contentStyle={{ backgroundColor: "var(--card)", borderColor: "var(--border)", borderRadius: "10px", fontSize: "12px" }} />
                      <Legend wrapperStyle={{ fontSize: "12px" }} />
                      <Bar dataKey="CAT1" name="CAT 1" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="CAT2" name="CAT 2" fill="var(--chart-3)" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="CAT3" name="CAT 3" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="px-0 pb-2 pt-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Subject</TableHead>
                      <TableHead className="text-center">CAT 1</TableHead>
                      <TableHead className="text-center">CAT 2</TableHead>
                      <TableHead className="text-center">CAT 3</TableHead>
                      <TableHead className="text-center">Final CA</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(currentSem?.subjects ?? []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-6 text-center text-xs text-muted-foreground">
                          No subjects registered for this semester yet.
                        </TableCell>
                      </TableRow>
                    ) : (
                    (currentSem?.subjects ?? []).map((sub) => {
                      const c1 = formatMarkCell(sub.cat1);
                      const c2 = formatMarkCell(sub.cat2);
                      const c3 = formatMarkCell(sub.cat3);
                      const ca = formatMarkCell(sub.finalCa);
                      return (
                        <TableRow key={sub.id}>
                          <TableCell className="font-mono text-xs font-semibold">{sub.code}</TableCell>
                          <TableCell className="font-medium text-xs">{sub.name}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c1.tone}`}>{c1.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c2.tone}`}>{c2.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${c3.tone}`}>{c3.label}</TableCell>
                          <TableCell className={`text-center font-mono text-xs ${ca.tone}`}>{ca.label}</TableCell>
                        </TableRow>
                      );
                    }))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: Full analytics.php Parity (Highlights + 3 Charts + Alerts) */}
          <TabsContent value="analytics" className="space-y-6">
            {lowAttendanceSems.length > 0 && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <span>
                  Low Attendance Alert: Semester{" "}
                  {lowAttendanceSems.map((s) => s.semesterNumber).join(", ")} below 80%.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {bestSem && (
                <KpiCard
                  label="Best Semester"
                  value={bestSem.semester}
                  subtext={`SGI ${bestSem.sgi.toFixed(2)} · ${getSgiGradeLabel(bestSem.sgi)}`}
                  badgeText="Top SGI"
                  badgeTone="positive"
                  icon={Award}
                />
              )}
              {worstSem && (
                <KpiCard
                  label="Baseline Semester"
                  value={worstSem.semester}
                  subtext={`SGI ${worstSem.sgi.toFixed(2)} · ${getSgiGradeLabel(worstSem.sgi)}`}
                  badgeText="Lowest SGI"
                  badgeTone="neutral"
                  icon={TrendingDown}
                />
              )}
              {bestSubject && (
                <KpiCard
                  label="Best Subject"
                  value={`${bestSubject.composite}/100`}
                  subtext={`${bestSubject.code} — ${bestSubject.name}`}
                  badgeText="0.4·CAT + 0.6·CA"
                  badgeTone="positive"
                  icon={Award}
                />
              )}
              {needsFocusSubject && (
                <KpiCard
                  label="Needs Focus"
                  value={`${needsFocusSubject.composite}/100`}
                  subtext={`${needsFocusSubject.code} — ${needsFocusSubject.name}`}
                  badgeText="Target Review"
                  badgeTone="warning"
                  icon={Target}
                />
              )}
            </div>

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Subject CAT Average (%)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-72 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analyticsSubjectRows} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                        <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <Tooltip />
                        <Bar dataKey="catAvg" name="Avg CAT %" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Final CA Marks (%)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-72 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analyticsSubjectRows} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                        <XAxis dataKey="code" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <YAxis domain={[0, 100]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                        <Tooltip />
                        <Bar dataKey="caPct" name="CA %" fill="var(--chart-3)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </div>

            <PerformanceTrendChart data={trends} linkTo="/sgi-growth" />
          </TabsContent>

          {/* TAB 4: Student Approvals (student_approvals.php parity + delete pending) */}
          <TabsContent value="approvals" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {["all", "pending", "approved", "rejected"].map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setApprovalFilter(key)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium capitalize transition-colors ${
                      approvalFilter === key
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {key === "rejected" ? "Returned / Rejected" : key}
                  </button>
                ))}
              </div>
              <select
                value={approvalSemFilter}
                onChange={(e) => setApprovalSemFilter(e.target.value)}
                className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs"
              >
                <option value="all">All Semesters</option>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={String(n)}>Semester {n}</option>
                ))}
              </select>
            </div>

            {filteredApprovals.length === 0 ? (
              <EmptyState title="No matching approvals" description="Change filters to view other requests." />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredApprovals.map((item) => (
                  <Card key={item.id}>
                    <CardContent className="space-y-2.5 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-muted-foreground">{item.id}</span>
                            <span className="text-sm font-bold text-foreground">{item.type}</span>
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Semester {item.semester} &middot; {item.reviewer} &middot; {item.submittedAt}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant={
                              item.status === "approved"
                                ? "success"
                                : item.status === "pending"
                                  ? "warning"
                                  : "destructive"
                            }
                            className="capitalize"
                          >
                            {item.status}
                          </Badge>
                          {item.status === "pending" && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              onClick={() => setDeleteApprovalTarget(item)}
                              aria-label={`Delete pending request ${item.id}`}
                              title="Delete pending approval"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                      {item.remarks && (
                        <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                          {item.remarks}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>

        {/* Add Semester Dialog (add_semester.php parity) */}
        <Dialog
          open={addSemOpen}
          onOpenChange={setAddSemOpen}
          title="Add Semester Registration"
          description={
            isLiveSupabase
              ? "Register a semester workflow in Supabase and assign it to your faculty mentor."
              : "Submit subjects for a new semester to your faculty mentor for approval."
          }
          maxWidthClass="max-w-2xl"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setAddSemOpen(false)}>Cancel</Button>
              <Button type="submit" form="add-sem-form" size="sm" disabled={registerBusy}>
                {registerBusy ? "Registering..." : "Submit Registration"}
              </Button>
            </>
          }
        >
          <form id="add-sem-form" onSubmit={handleAddSemesterSubmit} className="space-y-4">
            {registerErr && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {registerErr}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Semester (1–8)</Label>
                <Input type="number" min={1} max={8} value={newSemNo} onChange={(e) => setNewSemNo(e.target.value)} className="mt-1 h-9 text-xs" required />
              </div>
              {isLiveSupabase ? (
                <div>
                  <Label className="text-xs">Academic Year</Label>
                  <Input value={newSemAy} onChange={(e) => setNewSemAy(e.target.value)} placeholder="2026-2027" className="mt-1 h-9 text-xs" required />
                </div>
              ) : null}
              <div className={isLiveSupabase ? "sm:col-span-2" : ""}>
                <Label className="text-xs">Mentor Code / ID</Label>
                <div className="mt-1 flex gap-2">
                  <Input value={newSemMentorId} onChange={(e) => setNewSemMentorId(e.target.value)} placeholder="MTR-..." className="h-9 font-mono text-xs" required />
                  {!isLiveSupabase && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 text-xs"
                      onClick={() => setMentorVerifyMsg(`Verified: ${data.assignedMentorName ?? "Assigned Mentor"}`)}
                    >
                      Verify
                    </Button>
                  )}
                </div>
                {mentorVerifyMsg && <span className="text-[11px] text-primary">{mentorVerifyMsg}</span>}
              </div>
            </div>

            {!isLiveSupabase && (
            <div className="space-y-2.5">
              <Label className="text-xs">Subjects</Label>
              {newSubjects.map((row, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <Input
                    placeholder="Subject Name"
                    value={row.name}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                      )
                    }
                    className="col-span-5 h-8 text-xs"
                    required
                  />
                  <Input
                    placeholder="Code"
                    value={row.code}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, code: e.target.value } : r))
                      )
                    }
                    className="col-span-2 h-8 font-mono text-xs"
                    required
                  />
                  <Input
                    type="number"
                    min={0}
                    max={6}
                    value={row.credits}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, credits: e.target.value } : r))
                      )
                    }
                    className="col-span-2 h-8 text-xs"
                    required
                  />
                  <select
                    value={row.internal}
                    onChange={(e) =>
                      setNewSubjects((prev) =>
                        prev.map((r, i) =>
                          i === idx ? { ...r, internal: e.target.value as "yes" | "no" } : r
                        )
                      )
                    }
                    className="col-span-2 h-8 rounded-md border border-input bg-background px-1.5 text-xs"
                  >
                    <option value="yes">Internal</option>
                    <option value="no">Credit</option>
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-span-1 h-8 w-8 text-muted-foreground hover:text-destructive"
                    disabled={newSubjects.length === 1}
                    onClick={() => setNewSubjects((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1 text-xs"
                onClick={() =>
                  setNewSubjects((prev) => [
                    ...prev,
                    { name: "", code: "", credits: "3", internal: "yes" },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Subject Row
              </Button>
            </div>
            )}
          </form>
        </Dialog>

        {/* Confirm Delete Semester Dialog */}
        <Dialog
          open={Boolean(deleteSemTarget)}
          onOpenChange={(o) => !o && setDeleteSemTarget(null)}
          title={`Delete Semester ${deleteSemTarget?.semesterNumber}?`}
          description="Only unstarted semesters prior to CAT 1 / SGI can be removed."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setDeleteSemTarget(null)}>Cancel</Button>
              <Button type="button" variant="destructive" size="sm" onClick={handleDeleteSemesterConfirm}>Yes, Delete</Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            Confirm deleting Semester {deleteSemTarget?.semesterNumber} from local preview.
          </p>
        </Dialog>

        {/* Confirm Delete Pending Approval Dialog */}
        <Dialog
          open={Boolean(deleteApprovalTarget)}
          onOpenChange={(o) => !o && setDeleteApprovalTarget(null)}
          title="Delete Pending Approval?"
          description="Only pending approval requests can be withdrawn."
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setDeleteApprovalTarget(null)}>Cancel</Button>
              <Button type="button" variant="destructive" size="sm" onClick={handleDeletePendingApproval}>Delete Request</Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            Withdraw <strong className="text-foreground">{deleteApprovalTarget?.id}</strong> ({deleteApprovalTarget?.type})?
          </p>
        </Dialog>

        {/* Correction Request Dialog */}
        <Dialog
          open={correctionOpen}
          onOpenChange={setCorrectionOpen}
          title="Request Academic Record Correction"
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setCorrectionOpen(false)}>Cancel</Button>
              <Button type="submit" form="correction-form" size="sm">Submit Request</Button>
            </>
          }
        >
          <form id="correction-form" onSubmit={handleSubmitCorrection} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Category</Label>
                <Input value={correctionType} onChange={(e) => setCorrectionType(e.target.value)} className="mt-1 h-9 text-xs" required />
              </div>
              <div>
                <Label className="text-xs">Semester</Label>
                <Input type="number" min={1} max={8} value={correctionSem} onChange={(e) => setCorrectionSem(e.target.value)} className="mt-1 h-9 text-xs" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Correction Remarks</Label>
              <Textarea value={correctionRemarks} onChange={(e) => setCorrectionRemarks(e.target.value)} required className="mt-1 text-xs" />
            </div>
          </form>
        </Dialog>
      </div>
    </AppShell>
  );
}
