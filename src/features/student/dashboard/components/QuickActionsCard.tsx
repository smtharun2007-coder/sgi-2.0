import { Link } from "react-router-dom";
import {
  Award,
  BellRing,
  BookOpen,
  CalendarCheck2,
  CalendarDays,
  FileBarChart2,
  ShieldCheck,
  Trophy,
  Zap,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const QUICK_ACTIONS = [
  { label: "Academics & CAT", to: "/academics", icon: BookOpen },
  { label: "Attendance & OD", to: "/attendance", icon: CalendarCheck2 },
  { label: "Coding Profiles", to: "/achievements", icon: Trophy },
  { label: "SAP Activity Points", to: "/sap", icon: ShieldCheck },
  { label: "LEAP Placement", to: "/leap", icon: Award },
  { label: "Student Calendar", to: "/calendar", icon: CalendarDays },
  { label: "Export Reports", to: "/reports", icon: FileBarChart2 },
  { label: "Notifications", to: "/notifications", icon: BellRing },
];

export function QuickActionsCard() {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Zap className="h-4 w-4 text-primary" />
          Quick Shortcuts
        </CardTitle>
      </CardHeader>
      <CardContent className="grid flex-1 grid-cols-2 gap-2.5">
        {QUICK_ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <Link
              key={action.to}
              to={action.to}
              className="group flex items-center gap-2.5 rounded-xl border border-border/80 bg-muted/30 px-3 py-2.5 text-xs font-medium text-foreground transition-all hover:border-primary/40 hover:bg-primary/8 hover:text-primary"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                <Icon className="h-3.5 w-3.5" />
              </span>
              <span className="truncate">{action.label}</span>
            </Link>
          );
        })}
        <Link
          to="/verify-report"
          className="group col-span-2 flex items-center justify-between gap-2.5 rounded-xl border border-primary/30 bg-primary/8 px-3 py-2.5 text-xs font-semibold text-primary transition-all hover:border-primary/50 hover:bg-primary hover:text-primary-foreground"
        >
          <span className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-colors group-hover:bg-background group-hover:text-primary">
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
            <span>Verify SGI Report (QR &amp; Printed PDF)</span>
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider opacity-85">Verify</span>
        </Link>
      </CardContent>
    </Card>
  );
}
