import { Info, ShieldCheck, TrendingUp } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMockAuth } from "@/context/MockAuthContext";
import { getSgiGradeLabel } from "@/domain/sgiRules";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import { PerformanceTrendChart } from "@/features/student/dashboard/components/PerformanceTrendChart";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { fetchLiveStudentSgiGrowth } from "@/services/liveStudentPortalService";
import { studentPortalService } from "@/services/studentPortalService";

const GRADE_BANDS = [
  { range: "9.0 – 10.0", grade: "O (Excellent)" },
  { range: "8.0 – 8.9", grade: "A (Very Good)" },
  { range: "7.0 – 7.9", grade: "B (Good)" },
  { range: "6.0 – 6.9", grade: "C (Average)" },
  { range: "Below 6.0", grade: "D (Needs Improvement)" },
];

export function SgiGrowthPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const allowPreview = canMutatePreviewModule(session);

  const { data, loading, error, reload } = usePortalQuery(async () => {
    if (isLiveSupabase) {
      if (!session?.userId) return null;
      return fetchLiveStudentSgiGrowth(session.userId);
    }
    if (!allowPreview) return null;
    const mock = await studentPortalService.fetchSgiGrowthOverview();
    const latest = mock.trends[mock.trends.length - 1];
    return {
      trends: mock.trends,
      verifiedLatest: latest
        ? {
            sgi: latest.sgi,
            gpa: latest.gpa,
            cgpa: latest.cgpa,
            gradeLabel: getSgiGradeLabel(latest.sgi),
            semesterNumber: latest.semesterNumber,
          }
        : null,
      invalidatedCount: 0,
      historicalCyclesCount: 0,
      pillars: mock.pillars,
    };
  }, [isLiveSupabase, allowPreview, session?.userId]);

  if (loading) {
    return (
      <AppShell title="SGI Growth History">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="SGI Growth History">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!isLiveSupabase && !allowPreview) {
    return (
      <AppShell title="SGI Growth History">
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified student account to view your verified SGI trajectory and grade history."
        />
      </AppShell>
    );
  }

  const trends = data?.trends ?? [];
  const firstTrend = trends[0];
  const latestTrend = trends[trends.length - 1];
  const verifiedLatest = data?.verifiedLatest ?? null;
  const netDelta =
    firstTrend && latestTrend && trends.length > 1
      ? latestTrend.sgi - firstTrend.sgi
      : null;

  return (
    <AppShell
      title="SGI Score & Growth History"
      subtitle={
        isLiveSupabase
          ? "Verified Cross-Semester SGI Trajectory & Grade Scale Reference"
          : "Historical SGI Trajectory & Grade Scale Reference · Development Preview"
      }
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "SGI Growth" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && allowPreview && (
          <ReadOnlyPreviewBanner moduleName="SGI Growth Trajectory (Local Preview)" />
        )}

        <div className="flex items-start gap-3 rounded-xl border border-primary/25 bg-primary/8 px-4 py-3 text-xs text-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div>
            <strong>Verified Institutional SGI Rules:</strong> Academic 40% · Skills 20% ·
            Projects 10% · Activities 20% · Discipline 10%. Invalidated, reopened, or pending
            cycles are excluded from verified trajectory points until finalized by your Mentor.
            {(data?.invalidatedCount ?? 0) > 0 && (
              <span className="ml-1 font-medium text-amber-700 dark:text-amber-300">
                ({data?.invalidatedCount} reopened/invalidated cycle(s) currently excluded.)
              </span>
            )}
          </div>
        </div>

        {trends.length === 0 || !verifiedLatest ? (
          <EmptyState
            title="No Verified SGI Semesters Yet"
            description="Complete CAT1–CAT3, Credit Subjects, Verification, Final CA, and SGI Calculation with Mentor approval in Academics -> Semester Detail to publish verified SGI growth points."
          />
        ) : (
          <>
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <KpiCard
                label="Latest Verified SGI"
                value={verifiedLatest.sgi.toFixed(2)}
                subtext={verifiedLatest.gradeLabel}
                badgeText={`Sem ${verifiedLatest.semesterNumber} Verified`}
                badgeTone="positive"
                icon={TrendingUp}
              />
              <KpiCard
                label="Net Growth"
                value={
                  netDelta !== null
                    ? `${netDelta >= 0 ? "+" : ""}${netDelta.toFixed(2)}`
                    : "—"
                }
                subtext={
                  firstTrend && latestTrend && trends.length > 1
                    ? `Sem ${firstTrend.semesterNumber} (${firstTrend.sgi.toFixed(2)}) → Sem ${latestTrend.semesterNumber} (${latestTrend.sgi.toFixed(2)})`
                    : "Requires 2+ verified semesters"
                }
                badgeText={
                  netDelta !== null
                    ? netDelta >= 0
                      ? "Positive Trend"
                      : "Needs Focus"
                    : "Baseline"
                }
                badgeTone={netDelta !== null && netDelta >= 0 ? "positive" : "neutral"}
                icon={ShieldCheck}
              />
              <KpiCard
                label="Grade Standing"
                value={verifiedLatest.gradeLabel.split(" ")[0]}
                subtext={verifiedLatest.gradeLabel}
                badgeText="Verified Standing"
                badgeTone="neutral"
                icon={Info}
              />
            </section>

            <PerformanceTrendChart data={trends} linkTo="/academics" />
          </>
        )}

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">SGI Grade Scale Reference</CardTitle>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SGI Score Band</TableHead>
                  <TableHead>Classification</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {GRADE_BANDS.map((band) => (
                  <TableRow key={band.range}>
                    <TableCell className="font-mono text-xs font-semibold">{band.range}</TableCell>
                    <TableCell className="text-xs font-medium">{band.grade}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
