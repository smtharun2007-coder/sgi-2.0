import { Link } from "react-router-dom";
import { ArrowRight, ClipboardCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CatExamSummary } from "@/types/sgi";

type CatSummaryInput = Omit<CatExamSummary, "averageScore"> & {
  averageScore: number | null;
};

interface CatPerformanceSummaryProps {
  summaries: CatSummaryInput[];
  isLiveMode?: boolean;
}

export function CatPerformanceSummary({
  summaries,
  isLiveMode = false,
}: CatPerformanceSummaryProps) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <ClipboardCheck className="h-4 w-4 text-primary" />
          CAT Performance Summary
        </CardTitle>
        <Badge variant="outline" className="font-mono text-[10px]">
          {isLiveMode ? "LIVE WORKFLOW" : "MOCK SAMPLE"}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between gap-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {summaries.map((item) => (
            <div
              key={item.exam}
              className="rounded-xl border border-border/80 bg-muted/35 p-3.5 transition-colors hover:bg-muted/55"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-bold text-foreground">
                  {item.exam}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {isLiveMode
                    ? item.averageScore !== null
                      ? "Recorded"
                      : "Pending"
                    : `${item.conductedCount}/${item.totalInternalCount} subs`}
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="font-mono text-2xl font-bold text-foreground">
                  {item.averageScore !== null ? `${item.averageScore.toFixed(1)}%` : "—"}
                </span>
                {item.averageScore !== null && (
                  <span className="text-[11px] text-muted-foreground">avg</span>
                )}
              </div>
              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${Math.min(100, item.averageScore ?? 0)}%` }}
                />
              </div>
              <div className="mt-2 text-[11px] text-muted-foreground">
                {isLiveMode
                  ? item.averageScore !== null
                    ? "Verified semester workflow average"
                    : "Awaiting CAT marks lock"
                  : `Peak: ${item.highestScore}/100`}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-xs text-muted-foreground">
          <span>
            {isLiveMode
              ? "Live CAT averages from your authenticated semester workflow."
              : "Sample CAT averages across credited internal subjects."}
          </span>
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
            <Link to="/academics">
              CAT Analytics
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
