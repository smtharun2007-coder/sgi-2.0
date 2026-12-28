import * as React from "react";
import { Link } from "react-router-dom";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, MapPin } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMockAuth } from "@/context/MockAuthContext";
import { filterUpcomingAgendaEvents } from "@/domain/upcomingEvents";
import {
  formatDateDDMMYYYY,
  formatLocalIsoDate,
} from "@/lib/dateTimeFormat";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import {
  fetchLiveAnnouncementsForViewer,
  fetchLiveCalendarEventsForViewer,
  fetchLiveStudentLeapBundle,
} from "@/services/liveStudentPortalService";
import { studentPortalService } from "@/services/studentPortalService";
import type { CalendarEventCategory, StudentCalendarEvent } from "@/types/sgi";

const CALENDAR_CATEGORIES: Array<"All" | CalendarEventCategory> = [
  "All",
  "Academic Event",
  "CAT & Exam",
  "Assignment Deadline",
  "LEAP Training",
  "Workshop & Hackathon",
  "Holiday",
  "Announcement",
];

const CATEGORY_COLORS: Record<CalendarEventCategory, string> = {
  "Academic Event": "#2563eb",
  "CAT & Exam": "#e11d48",
  "Assignment Deadline": "#d97706",
  "LEAP Training": "#7c3aed",
  "Workshop & Hackathon": "#0d9488",
  Holiday: "#16a34a",
  Announcement: "#db2777",
  "Timetable Session": "#0284c7",
};

function getEventColor(ev: Pick<StudentCalendarEvent, "category" | "badgeColor">): string {
  if (ev.badgeColor && /^#[0-9A-Fa-f]{6}$/.test(ev.badgeColor)) {
    return ev.badgeColor;
  }
  return CATEGORY_COLORS[ev.category as CalendarEventCategory] ?? "#2563eb";
}

export function CalendarPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase";
  const allowPreview = canMutatePreviewModule(session);

  const { data, loading, error, reload } = usePortalQuery<StudentCalendarEvent[]>(async () => {
    if (isLiveSupabase) {
      const [anns, leap, customRes] = await Promise.all([
        fetchLiveAnnouncementsForViewer(),
        session ? fetchLiveStudentLeapBundle(session) : Promise.resolve({ windows: [] as any[] }),
        fetchLiveCalendarEventsForViewer().catch(() => ({ events: [], schemaAvailable: false })),
      ]);
      const events: StudentCalendarEvent[] = [];
      for (const ev of customRes.events) {
        events.push({
          id: `cal-${ev.id}`,
          date: ev.eventDate,
          timeLabel: "Scheduled Event",
          title: ev.title,
          category: ev.eventType || "Academic Event",
          badgeColor: ev.badgeColor,
          locationOrMode:
            ev.authorRole === "admin" ? "Institutional Calendar" : "Cohort Mentor Event",
          description: ev.description || ev.eventType,
        });
      }
      for (const ann of anns) {
        const rawDate = ann.publishAt || ann.expiresAt;
        const iso = rawDate ? formatLocalIsoDate(new Date(rawDate)) : "";
        if (!iso) continue;
        events.push({
          id: `ann-${ann.id}`,
          date: iso,
          timeLabel: ann.publishAt
            ? new Date(ann.publishAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
              })
            : "Notice",
          title: ann.title,
          category: "Announcement",
          badgeColor: ann.color || CATEGORY_COLORS.Announcement,
          locationOrMode: ann.recipientScope,
          description: ann.type,
          targetPath: "/announcements",
        });
      }
      for (const w of leap.windows) {
        if (w.closingAt) {
          events.push({
            id: `leap-${w.id}`,
            date: formatLocalIsoDate(new Date(w.closingAt)),
            timeLabel: new Date(w.closingAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            }),
            title: `${w.title} (Deadline)`,
            category: "LEAP Training",
            badgeColor: CATEGORY_COLORS["LEAP Training"],
            locationOrMode: `Batch ${w.batchNo}`,
            description: `${w.targetType} window deadline`,
            targetPath: "/leap",
          });
        }
      }
      return events.sort((a, b) => a.date.localeCompare(b.date));
    }
    if (!allowPreview) return [];
    return studentPortalService.fetchCalendarEvents();
  }, [isLiveSupabase, allowPreview, session?.userId]);

  const [selectedCategory, setSelectedCategory] = React.useState<string>("All");
  const [viewDate, setViewDate] = React.useState(() => new Date());
  const [weeklyAnchorDate, setWeeklyAnchorDate] = React.useState(() => new Date());
  const [selectedDate, setSelectedDate] = React.useState<string>(() =>
    formatLocalIsoDate(new Date())
  );
  const [dayModalEvents, setDayModalEvents] = React.useState<{
    iso: string;
    events: StudentCalendarEvent[];
  } | null>(null);
  const [view, setView] = React.useState("monthly");

  if (loading || !data) {
    return (
      <AppShell title="Calendar">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error) {
    return (
      <AppShell title="Calendar">
        <ErrorState message={error} onRetry={reload} />
      </AppShell>
    );
  }

  if (!isLiveSupabase && !allowPreview) {
    return (
      <AppShell title="Calendar">
        <EmptyState
          title="Authenticated Student Session Required"
          description="Sign in with a verified student account to view scheduled deadlines and announcements."
        />
      </AppShell>
    );
  }

  const events = data ?? [];
  const availableCategories = isLiveSupabase
    ? Array.from(
        new Set<string>(["All", ...events.map((ev) => ev.category).filter(Boolean)])
      )
    : Array.from(
        new Set<string>([
          ...CALENDAR_CATEGORIES,
          ...events.map((ev) => ev.category).filter(Boolean),
        ])
      );
  const filtered =
    selectedCategory === "All"
      ? events
      : events.filter((ev) => ev.category === selectedCategory);

  const upcomingAgendaEvents = filterUpcomingAgendaEvents(filtered);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthName = viewDate.toLocaleString("en-US", { month: "long", year: "numeric" });
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;

  const monthEvents = filtered.filter((ev) => ev.date.startsWith(monthPrefix));
  const usedLegendMap = new Map<string, string>();
  for (const ev of monthEvents) {
    if (!usedLegendMap.has(ev.category)) {
      usedLegendMap.set(ev.category, getEventColor(ev));
    }
  }
  const usedCategories = Array.from(usedLegendMap.entries());

  const selectedDayEvents = filtered.filter((ev) => ev.date === selectedDate);
  const weekStartDate = new Date(
    weeklyAnchorDate.getFullYear(),
    weeklyAnchorDate.getMonth(),
    weeklyAnchorDate.getDate() - weeklyAnchorDate.getDay()
  );
  const weekEndDate = new Date(
    weekStartDate.getFullYear(),
    weekStartDate.getMonth(),
    weekStartDate.getDate() + 6
  );
  const weekStartIso = formatLocalIsoDate(weekStartDate);
  const weekEndIso = formatLocalIsoDate(weekEndDate);
  const todayCurrentWeekStartIso = (() => {
    const now = new Date();
    return formatLocalIsoDate(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay())
    );
  })();
  const isViewingCurrentWeek = weekStartIso === todayCurrentWeekStartIso;
  const weeklyEvents = filtered.filter(
    (ev) => ev.date >= weekStartIso && ev.date <= weekEndIso
  );

  return (
    <AppShell
      title="Student Calendar"
      subtitle={
        isLiveSupabase
          ? "Announcements, LEAP Deadlines & Mentor Calendar Events"
          : "Monthly Calendar, Legend, Day Modal & Schedule Views · Local Preview"
      }
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Calendar" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && allowPreview && (
          <ReadOnlyPreviewBanner moduleName="Student Calendar (Local Preview)" />
        )}
        {isLiveSupabase && events.length === 0 && (
          <EmptyState
            title="No Scheduled Calendar Events"
            description="No published announcements, upcoming LEAP deadlines, or mentor calendar events are scheduled yet."
          />
        )}
        <div className="flex flex-wrap gap-1.5">
          {availableCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                selectedCategory === cat
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <Tabs value={view} onValueChange={setView}>
          <TabsList className="w-full flex-wrap justify-start sm:w-auto">
            <TabsTrigger value="monthly">Monthly View</TabsTrigger>
            <TabsTrigger value="weekly">Weekly Focus</TabsTrigger>
            <TabsTrigger value="agenda">Agenda List</TabsTrigger>
          </TabsList>

          {/* Monthly Grid */}
          <TabsContent value="monthly" className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="min-w-0 xl:col-span-8">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="h-8 w-8"
                    onClick={() => setViewDate(new Date(year, month - 1, 1))}
                    aria-label="Previous month"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <CalendarDays className="h-4 w-4 text-primary" />
                    {monthName}
                  </CardTitle>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="h-8 w-8"
                    onClick={() => setViewDate(new Date(year, month + 1, 1))}
                    aria-label="Next month"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {isLiveSupabase ? "LIVE DEADLINES" : "PREVIEW SCHEDULE"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-muted-foreground sm:gap-1.5 sm:text-[11px]">
                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                      <div key={d} className="py-1">
                        {d}
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 grid grid-cols-7 gap-1 sm:gap-1.5">
                    {Array.from({ length: firstDow }).map((_, idx) => (
                      <div key={`pad-${idx}`} aria-hidden="true" />
                    ))}
                    {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
                      const iso = `${monthPrefix}${String(day).padStart(2, "0")}`;
                      const dayEvents = filtered.filter((e) => e.date === iso);
                      const isSelected = selectedDate === iso;
                      const primaryColor =
                        dayEvents.length > 0 ? getEventColor(dayEvents[0]) : undefined;
                      return (
                        <button
                          key={iso}
                          type="button"
                          onClick={() => {
                            setSelectedDate(iso);
                            if (dayEvents.length > 0) {
                              setDayModalEvents({ iso, events: dayEvents });
                            }
                          }}
                          className={`flex min-h-[50px] flex-col items-start justify-between rounded-lg border p-1 text-left transition-all sm:min-h-[68px] sm:p-1.5 ${
                            isSelected
                              ? "border-primary ring-2 ring-primary/35"
                              : "border-border/70 hover:opacity-90"
                          }`}
                          style={
                            primaryColor
                              ? {
                                  backgroundColor: `${primaryColor}18`,
                                  borderColor: primaryColor,
                                }
                              : undefined
                          }
                        >
                          <span className="font-mono text-[11px] font-semibold text-foreground sm:text-xs">
                            {day}
                          </span>
                          {dayEvents.length > 0 && (
                            <>
                              <div className="flex w-full flex-wrap items-center gap-0.5 sm:hidden">
                                {dayEvents.slice(0, 3).map((ev) => (
                                  <span
                                    key={ev.id}
                                    className="h-2 w-2 rounded-full"
                                    style={{ backgroundColor: getEventColor(ev) }}
                                  />
                                ))}
                                {dayEvents.length > 3 && (
                                  <span className="font-mono text-[9px] font-bold text-foreground">
                                    +{dayEvents.length - 3}
                                  </span>
                                )}
                              </div>
                              <div className="hidden w-full space-y-0.5 sm:block">
                                {dayEvents.slice(0, 2).map((ev) => (
                                  <div
                                    key={ev.id}
                                    className="truncate rounded px-1 py-0.5 text-[9px] font-semibold text-white"
                                    style={{ backgroundColor: getEventColor(ev) }}
                                  >
                                    {ev.title}
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-[11px] text-muted-foreground sm:hidden">
                    Tap any highlighted date to inspect its events below or switch to Agenda List.
                  </p>
                </div>

                {/* Dynamic Color Legend for Used Types (calendar.php parity) */}
                {usedCategories.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3 border-t border-border/70 pt-3 text-xs">
                    {usedCategories.map(([cat, catColor]) => (
                      <span key={cat} className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: catColor }}
                        />
                        <span className="text-muted-foreground">{cat}</span>
                      </span>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="min-w-0 xl:col-span-4">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">
                  Events on {formatDateDDMMYYYY(selectedDate)}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {selectedDayEvents.length === 0 ? (
                  <EmptyState
                    title="No events scheduled"
                    description="Click highlighted calendar dates to inspect event details."
                  />
                ) : (
                  selectedDayEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-3.5"
                    >
                      <Badge
                        className="text-[10px] text-white"
                        style={{ backgroundColor: getEventColor(ev) }}
                      >
                        {ev.category}
                      </Badge>
                      <h3 className="text-sm font-bold text-foreground">{ev.title}</h3>
                      <div className="space-y-1 text-xs text-muted-foreground">
                        <div className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-primary" />
                          {ev.timeLabel}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-primary" />
                          {ev.locationOrMode}
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">{ev.description}</p>
                      {ev.targetPath && (
                        <Button asChild variant="outline" size="sm" className="w-full text-xs">
                          <Link to={ev.targetPath}>Open Module</Link>
                        </Button>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Weekly Focus */}
          <TabsContent value="weekly">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
                <CardTitle className="text-base">
                  Week of {formatDateDDMMYYYY(weekStartIso)} – {formatDateDDMMYYYY(weekEndIso)}
                </CardTitle>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="h-8 w-8"
                    onClick={() =>
                      setWeeklyAnchorDate(
                        (prev) =>
                          new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() - 7)
                      )
                    }
                    aria-label="Previous week"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={isViewingCurrentWeek ? "secondary" : "outline"}
                    className="h-8 text-xs"
                    onClick={() => setWeeklyAnchorDate(new Date())}
                  >
                    Current Week
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="h-8 w-8"
                    onClick={() =>
                      setWeeklyAnchorDate(
                        (prev) =>
                          new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 7)
                      )
                    }
                    aria-label="Next week"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {weeklyEvents.length === 0 ? (
                  <div className="col-span-full">
                    <EmptyState title="No events this week" description="Adjust category filters above." />
                  </div>
                ) : (
                  weeklyEvents.map((ev) => (
                    <div key={ev.id} className="rounded-xl border border-border/80 bg-muted/25 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-primary">
                          {formatDateDDMMYYYY(ev.date)}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {ev.category}
                        </Badge>
                      </div>
                      <h3 className="mt-2 text-sm font-bold text-foreground">{ev.title}</h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {ev.timeLabel} &middot; {ev.locationOrMode}
                      </p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Agenda List */}
          <TabsContent value="agenda">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Upcoming Schedule Agenda</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {upcomingAgendaEvents.length === 0 ? (
                  <EmptyState
                    title="No upcoming events matching filter"
                    description="Adjust category filters above or switch to Monthly View to browse past records."
                  />
                ) : (
                  upcomingAgendaEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-muted/25 p-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-primary">
                          {formatDateDDMMYYYY(ev.date)}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {ev.category}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{ev.timeLabel}</span>
                      </div>
                      <h3 className="mt-1 text-sm font-semibold text-foreground">{ev.title}</h3>
                      <p className="text-xs text-muted-foreground">
                        {ev.description} ({ev.locationOrMode})
                      </p>
                    </div>
                    {ev.targetPath && (
                      <Button asChild variant="outline" size="sm" className="shrink-0 text-xs">
                        <Link to={ev.targetPath}>View</Link>
                      </Button>
                    )}
                  </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Day Detail Modal (calendar.php parity) */}
        <Dialog
          open={Boolean(dayModalEvents)}
          onOpenChange={(o) => !o && setDayModalEvents(null)}
          title={
            dayModalEvents
              ? `Events on ${formatDateDDMMYYYY(dayModalEvents.iso)}`
              : "Day Events"
          }
          footer={
            <Button type="button" size="sm" onClick={() => setDayModalEvents(null)}>
              Close
            </Button>
          }
        >
          {dayModalEvents && (
            <div className="space-y-3">
              {dayModalEvents.events.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-xl border border-border bg-muted/20 p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-foreground">{ev.title}</span>
                    <Badge
                      className="text-[10px] text-white"
                      style={{ backgroundColor: getEventColor(ev) }}
                    >
                      {ev.category}
                    </Badge>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    {ev.timeLabel} · {ev.locationOrMode}
                  </p>
                  <p className="mt-1.5 text-foreground/85">{ev.description}</p>
                </div>
              ))}
            </div>
          )}
        </Dialog>
      </div>
    </AppShell>
  );
}
