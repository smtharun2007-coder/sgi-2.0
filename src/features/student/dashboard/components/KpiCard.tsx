import type * as React from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface KpiCardProps {
  label: string;
  value: string;
  subtext: string;
  badgeText?: string;
  badgeTone?: "positive" | "neutral" | "warning";
  icon: React.ComponentType<{ className?: string }>;
  accentClass?: string;
  to?: string;
}

export function KpiCard({
  label,
  value,
  subtext,
  badgeText,
  badgeTone = "positive",
  icon: Icon,
  accentClass = "bg-primary/10 text-primary",
  to,
}: KpiCardProps) {
  const toneClasses = {
    positive: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
    neutral: "bg-secondary text-muted-foreground",
    warning: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
  }[badgeTone];

  const cardInner = (
    <Card
      className={cn(
        "h-full transition-all",
        to && "group cursor-pointer hover:border-primary/40 hover:shadow-sm"
      )}
    >
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="flex items-center gap-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <span className="truncate">{label}</span>
              {to && (
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
              )}
            </p>
            <div className="font-mono text-2xl font-bold tracking-tight text-foreground sm:text-[26px]">
              {value}
            </div>
          </div>
          <div
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
              accentClass
            )}
          >
            <Icon className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 text-xs">
          <span className="truncate text-muted-foreground">{subtext}</span>
          {badgeText && (
            <span
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium",
                toneClasses
              )}
            >
              {badgeText}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );

  if (to) {
    return (
      <Link to={to} className="block h-full no-underline">
        {cardInner}
      </Link>
    );
  }

  return cardInner;
}
