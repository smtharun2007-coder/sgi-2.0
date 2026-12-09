import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SemesterTrendPoint } from "@/types/sgi";

interface PerformanceTrendChartProps {
  data: SemesterTrendPoint[];
  linkTo?: string;
  isLiveMode?: boolean;
}

export function PerformanceTrendChart({
  data,
  linkTo = "/academics",
  isLiveMode = false,
}: PerformanceTrendChartProps) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle>Semester Growth Trajectory</CardTitle>
        <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
          <Link to={linkTo}>
            Details
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        <div className="h-80 w-full min-w-0 sm:h-[380px]">
          {isLiveMode && data.length === 0 ? (
            <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 px-4 text-center text-xs text-muted-foreground">
              No verified semester SGI records available yet for your live trajectory.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 10, right: 12, left: -16, bottom: 0 }}>
              <defs>
                <linearGradient id="sgiFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="gpaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-3)" stopOpacity={0.22} />
                  <stop offset="95%" stopColor="var(--chart-3)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="semester"
                tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                domain={[0, 10]}
                tickCount={6}
                tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "var(--card)",
                  borderColor: "var(--border)",
                  borderRadius: "10px",
                  color: "var(--foreground)",
                  fontSize: "12px",
                  boxShadow: "0 10px 25px -5px rgba(0,0,0,0.12)",
                }}
              />
              <Legend wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }} />
              <Area
                type="monotone"
                dataKey="sgi"
                name="SGI Score"
                stroke="var(--chart-1)"
                strokeWidth={2.5}
                fillOpacity={1}
                fill="url(#sgiFill)"
                activeDot={{ r: 5 }}
              />
              <Area
                type="monotone"
                dataKey="gpa"
                name="Semester GPA"
                stroke="var(--chart-3)"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#gpaFill)"
              />
              <Area
                type="monotone"
                dataKey="cgpa"
                name="Cumulative CGPA"
                stroke="var(--chart-4)"
                strokeWidth={2}
                strokeDasharray="4 4"
                fill="none"
              />
            </AreaChart>
          </ResponsiveContainer>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
