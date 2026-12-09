import { Link } from "react-router-dom";
import { ArrowRight, CalendarDays, Clock, Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { UpcomingMilestone } from "@/types/sgi";

interface UpcomingEventsCardProps {
  events: UpcomingMilestone[];
  isLiveMode?: boolean;
}

export function UpcomingEventsCard({ events, isLiveMode = false }: UpcomingEventsCardProps) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarDays className="h-4 w-4 text-primary" />
          Upcoming Events &amp; Notices
        </CardTitle>
        <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
          <Link to="/calendar">
            Calendar
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {events.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-6 text-center text-xs text-muted-foreground">
            {isLiveMode
              ? "Live calendar feed is not yet synced on dashboard preview. Open Calendar for details."
              : "No upcoming milestones scheduled."}
          </div>
        ) : (
          events.map((ms) => (
          <Link
            key={ms.id}
            to={ms.targetPath}
            className="block rounded-lg border border-border/80 bg-card p-3 transition-colors hover:border-primary/40 hover:bg-muted/25"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                {ms.category === "Announcement" && (
                  <Megaphone className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
                {ms.title}
              </span>
              <Badge
                variant={ms.category === "Announcement" ? "default" : "outline"}
                className="shrink-0 whitespace-nowrap text-[10px]"
              >
                {ms.category}
              </Badge>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] font-medium text-primary">
              <Clock className="h-3 w-3" />
              {ms.dateLabel}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{ms.detail}</p>
          </Link>
        ))
        )}
      </CardContent>
    </Card>
  );
}
