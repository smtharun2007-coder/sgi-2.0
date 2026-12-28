import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SgiPillarBreakdown } from "@/types/sgi";

interface SgiPillarChartProps {
  data: SgiPillarBreakdown[];
  linkTo?: string;
  isLiveMode?: boolean;
  semesterNumber?: number | null;
}

const BAR_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-5)",
  "var(--chart-3)",
  "var(--chart-4)",
];

export function SgiPillarChart({
  data,
  linkTo = "/sgi-growth",
  isLiveMode = false,
  semesterNumber = null,
}: SgiPillarChartProps) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>SGI Contribution Snapshot</span>
          {isLiveMode && semesterNumber && data.length > 0 && (
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
              Sem {semesterNumber}
            </span>
          )}
        </CardTitle>
        <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
          <Link to={linkTo}>
            Growth History
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between pt-2">
        {isLiveMode && data.length === 0 ? (
          <div className="flex h-72 items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 px-4 text-center text-xs text-muted-foreground sm:h-[310px]">
            No current verified SGI pillar breakdown available yet. Pending, reopened, and invalidated SGI scores are excluded.
          </div>
        ) : (
          <div className="h-72 w-full min-w-0 sm:h-[310px]">
            <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 18, left: 6, bottom: 4 }}
            >
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" />
              <XAxis
                type="number"
                domain={[0, 10]}
                tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                type="category"
                dataKey="pillar"
                width={82}
                tick={{ fill: "var(--foreground)", fontSize: 12, fontWeight: 500 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)", opacity: 0.45 }}
                contentStyle={{
                  backgroundColor: "var(--card)",
                  borderColor: "var(--border)",
                  borderRadius: "10px",
                  color: "var(--foreground)",
                  fontSize: "12px",
                }}
                formatter={(value: number) => [
                  `${value.toFixed(2)} / 10 ${isLiveMode ? "(Verified)" : "(Mock Sample)"}`,
                  "Score",
                ]}
              />
              <Bar dataKey="score" radius={[0, 6, 6, 0]} barSize={26}>
                {data.map((entry, idx) => (
                  <Cell key={entry.pillar} fill={BAR_COLORS[idx % BAR_COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-1.5 border-t border-border pt-3 text-center sm:grid-cols-5">
          {data.map((item) => (
            <div key={item.pillar} className="rounded-md bg-muted/50 px-1.5 py-1.5">
              <div className="truncate text-[10px] font-medium text-muted-foreground">
                {item.pillar}
              </div>
              <div className="font-mono text-xs font-semibold text-foreground">
                {item.score.toFixed(1)}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
