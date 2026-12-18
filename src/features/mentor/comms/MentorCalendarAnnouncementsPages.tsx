import * as React from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  PlusCircle,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { AnnouncementManager } from "@/features/shared/AnnouncementManager";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveRoleLeapBundle } from "@/services/liveRolePortalService";
import { fetchLiveAnnouncementsForViewer } from "@/services/liveStudentPortalService";
import { MOCK_CALENDAR_EVENTS } from "@/services/mockStudentDatabase";

interface MentorCalendarGridItem {
  id: string;
  date: string;
  title: string;
  type: string;
  color: string;
  desc: string;
}

const DEFAULT_SAVED_TYPES: Array<{ type: string; color: string }> = [
  { type: "CAT & Exam", color: "#e94560" },
  { type: "Academic Event", color: "#2563eb" },
  { type: "Assignment Deadline", color: "#d97706" },
  { type: "LEAP Training", color: "#7c3aed" },
  { type: "Holiday", color: "#16a34a" },
];

function defaultColorForCategory(category: string): string {
  return DEFAULT_SAVED_TYPES.find((t) => t.type === category)?.color ?? "#e94560";
}

export function MentorCalendarPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveCalendarEvents,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(async () => {
    if (!isLiveSupabase || !session) return [] as MentorCalendarGridItem[];
    const [anns, leap] = await Promise.all([
      fetchLiveAnnouncementsForViewer().catch(() => []),
      fetchLiveRoleLeapBundle(session).catch(() => ({ windows: [], applications: [], batches: [] })),
    ]);
    const list: MentorCalendarGridItem[] = [];
    for (const a of anns) {
      const dt = (a.publishAt ?? a.updatedAt ?? "").slice(0, 10);
      if (dt) {
        list.push({
          id: `ann-${a.id}`,
          date: dt,
          title: a.title,
          type: a.type,
          color: a.color || "#2563eb",
          desc: a.body,
        });
      }
    }
    for (const w of leap.windows) {
      if (w.closingAt) {
        list.push({
          id: `leap-${w.id}`,
          date: w.closingAt.slice(0, 10),
          title: `${w.title} Deadline`,
          type: "LEAP Training",
          color: "#7c3aed",
          desc: `Batch ${w.batchNo} LEAP window closes.`,
        });
      }
    }
    return list.sort((a, b) => a.date.localeCompare(b.date));
  }, [isLiveSupabase, session?.userId, session?.authMode]);

  const [events, setEvents] = React.useState<MentorCalendarGridItem[]>(() =>
    isLiveSupabase
      ? []
      : MOCK_CALENDAR_EVENTS.map((ev) => ({
          id: ev.id,
          date: ev.date,
          title: ev.title,
          type: ev.category,
          color: defaultColorForCategory(ev.category),
          desc: ev.description,
        }))
  );
  const [savedTypes, setSavedTypes] = React.useState<Array<{ type: string; color: string }>>(
    DEFAULT_SAVED_TYPES
  );
  const [viewDate, setViewDate] = React.useState(() =>
    isLiveSupabase ? new Date(new Date().getFullYear(), new Date().getMonth(), 1) : new Date(2026, 11, 1)
  );
  const [selectedDates, setSelectedDates] = React.useState<string[]>([]);
  const [title, setTitle] = React.useState("");
  const [typeSelect, setTypeSelect] = React.useState<string>(DEFAULT_SAVED_TYPES[0].type);
  const [typeCustom, setTypeCustom] = React.useState("");
  const [eventColor, setEventColor] = React.useState(DEFAULT_SAVED_TYPES[0].color);
  const [desc, setDesc] = React.useState("");
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState("");

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDayOfMonth = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthLabel = viewDate.toLocaleString("en-US", { month: "long", year: "numeric" });
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;

  const formatIso = (d: number) =>
    `${monthPrefix}${String(d).padStart(2, "0")}`;

  const handleTypeSelectChange = (val: string) => {
    setTypeSelect(val);
    if (val !== "__new") {
      setTypeCustom("");
      const found = savedTypes.find((t) => t.type === val);
      if (found) setEventColor(found.color);
    }
  };

  const toggleDate = (iso: string) => {
    setSelectedDates((prev) =>
      prev.includes(iso) ? prev.filter((x) => x !== iso) : [...prev, iso].sort()
    );
  };

  const handleAddEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      setNotice("Calendar editing is disabled in live read-only calendar view.");
      return;
    }
    const resolvedType =
      typeSelect === "__new" ? typeCustom.trim() || "Other" : typeSelect;
    if (!title.trim() || selectedDates.length === 0) return;

    if (
      typeSelect === "__new" &&
      typeCustom.trim() &&
      !savedTypes.some((t) => t.type.toLowerCase() === typeCustom.trim().toLowerCase())
    ) {
      setSavedTypes((prev) => [{ type: typeCustom.trim(), color: eventColor }, ...prev]);
      setTypeSelect(typeCustom.trim());
      setTypeCustom("");
    }

    const created: MentorCalendarGridItem[] = selectedDates.map((d, idx) => ({
      id: `EV-${Date.now()}-${idx}`,
      date: d,
      title: title.trim(),
      type: resolvedType,
      color: eventColor,
      desc: desc.trim(),
    }));

    setEvents((prev) => [...created, ...prev]);
    setTitle("");
    setDesc("");
    setSelectedDates([]);
    setNotice(`Added "${created[0].title}" to ${created.length} date(s) & queued student notifications.`);
    window.setTimeout(() => setNotice(""), 3500);
  };

  const monthEventsByDay = React.useMemo(() => {
    const map = new Map<number, MentorCalendarGridItem[]>();
    for (const ev of events) {
      if (!ev.date.startsWith(monthPrefix)) continue;
      const dayNum = Number.parseInt(ev.date.slice(8, 10), 10);
      if (!Number.isFinite(dayNum)) continue;
      const existing = map.get(dayNum) ?? [];
      existing.push(ev);
      map.set(dayNum, existing);
    }
    return map;
  }, [events, monthPrefix]);

  // Dynamic legend only for types used in currently visible month (mentor_calendar.php lines 216-223)
  const usedMonthLegend = React.useMemo(() => {
    const seen = new Map<string, string>();
    for (const dayList of monthEventsByDay.values()) {
      for (const ev of dayList) {
        if (!seen.has(ev.type)) seen.set(ev.type, ev.color);
      }
    }
    return Array.from(seen.entries());
  }, [monthEventsByDay]);

  const now = new Date();
  const isCurrentMonth = now.getFullYear() === year && now.getMonth() === month;
  const todayDay = now.getDate();

  React.useEffect(() => {
    if (isLiveSupabase && liveCalendarEvents) {
      setEvents(liveCalendarEvents);
    }
  }, [isLiveSupabase, liveCalendarEvents]);

  if (isLiveSupabase && liveLoading && events.length === 0) {
    return (
      <AppShell portal="mentor" title="Academic Calendar">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }
  if (isLiveSupabase && liveError) {
    return (
      <AppShell portal="mentor" title="Academic Calendar">
        <ErrorState message={liveError} onRetry={() => void reloadLive()} />
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="mentor"
      title="Mentor Calendar Manager"
      subtitle={
        isLiveSupabase
          ? "Published Institutional Announcements & LEAP Deadlines Calendar"
          : "Monthly Calendar Grid & Custom Event Types"
      }
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Calendar" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && !canMutate && (
          <ReadOnlyPreviewBanner moduleName="Mentor Calendar Preview" />
        )}
        {isLiveSupabase && (
          <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
            Calendar entries are synced automatically from published Announcements and active LEAP registration deadlines. Use <strong className="text-foreground">Mentor Announcements</strong> or <strong className="text-foreground">LEAP Management</strong> to publish dated events.
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
          >
            {notice}
          </div>
        )}

        {/* Top Add Calendar Event Form Card (local non-live preview only) */}
        {!isLiveSupabase && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <PlusCircle className="h-4 w-4 text-primary" />
              Add Calendar Event
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAddEvent} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                <div>
                  <Label htmlFor="calTitle" className="text-xs">Title</Label>
                  <Input
                    id="calTitle"
                    value={title}
                    disabled={!canMutate}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. CAT 1 Exam"
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>

                <div>
                  <Label htmlFor="calTypeSelect" className="text-xs">Type</Label>
                  <select
                    id="calTypeSelect"
                    value={typeSelect}
                    disabled={!canMutate}
                    onChange={(e) => handleTypeSelectChange(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                  >
                    {savedTypes.map((t) => (
                      <option key={t.type} value={t.type}>
                        {t.type}
                      </option>
                    ))}
                    <option value="__new">+ Create new type…</option>
                  </select>
                  {typeSelect === "__new" && (
                    <div className="mt-2 flex items-center gap-2">
                      <Input
                        value={typeCustom}
                        onChange={(e) => setTypeCustom(e.target.value)}
                        placeholder="New type name"
                        className="h-9 flex-1 text-xs"
                        required
                      />
                      <input
                        type="color"
                        aria-label="Custom event type color"
                        value={eventColor}
                        onChange={(e) => setEventColor(e.target.value)}
                        className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-input bg-background p-1"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <Label htmlFor="calDesc" className="text-xs">Description (optional)</Label>
                  <Input
                    id="calDesc"
                    value={desc}
                    disabled={!canMutate}
                    onChange={(e) => setDesc(e.target.value)}
                    placeholder="Details shown to students…"
                    className="mt-1 h-9 text-xs"
                  />
                </div>

                <div className="flex items-end">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={selectedDates.length === 0 || !canMutate}
                    className="h-9 w-full text-xs"
                  >
                    Add to Selected Dates
                  </Button>
                </div>
              </div>

              {/* Date Chip Selector Strip (mentor_calendar.php lines 155-174) */}
              <div>
                <Label className="text-xs">
                  Select Dates (click to toggle, can select multiple — {monthLabel})
                </Label>
                <div className="mt-2 flex flex-wrap gap-1.5 rounded-xl border border-border bg-muted/25 p-2.5 sm:gap-2 sm:p-3.5">
                  {Array.from({ length: daysInMonth }, (_, idx) => idx + 1).map((dayNum) => {
                    const iso = formatIso(dayNum);
                    const picked = selectedDates.includes(iso);
                    const dayName = new Date(year, month, dayNum).toLocaleString("en-US", {
                      weekday: "short",
                    });
                    return (
                      <button
                        key={iso}
                        type="button"
                        onClick={() => toggleDate(iso)}
                        className={`flex min-w-[46px] flex-col items-center rounded-lg border-2 px-2 py-1.5 text-center transition-all ${
                          picked
                            ? "border-[#1a1a2e] bg-[#1a1a2e] text-white shadow-xs"
                            : "border-border bg-card text-foreground hover:border-primary/50"
                        }`}
                      >
                        <span
                          className={`text-[10px] ${
                            picked ? "text-white/75" : "text-muted-foreground"
                          }`}
                        >
                          {dayName}
                        </span>
                        <span className="text-sm font-bold leading-tight">{dayNum}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    Selected: <strong className="text-foreground">{selectedDates.length}</strong> date(s)
                  </span>
                  {selectedDates.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDates([])}
                      className="text-primary hover:underline"
                    >
                      Clear selection
                    </button>
                  )}
                </div>
              </div>
            </form>
          </CardContent>
        </Card>
        )}

        {/* Full Monthly Calendar Grid with Inline Event Chips & Delete (mentor_calendar.php lines 178-235) */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 text-xs"
                onClick={() => setViewDate(new Date(year, month - 1, 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </Button>
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                <CalendarDays className="h-4 w-4 text-primary" />
                {monthLabel}
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 text-xs"
                onClick={() => setViewDate(new Date(year, month + 1, 1))}
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-x-auto pb-1">
              <div className="min-w-[540px] sm:min-w-0">
                <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-semibold text-muted-foreground">
                  {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                    <div key={d} className="py-1">
                      {d}
                    </div>
                  ))}
                </div>
                <div className="mt-1 grid grid-cols-7 gap-1.5">
                  {Array.from({ length: firstDayOfMonth }).map((_, idx) => (
                    <div
                      key={`pad-${idx}`}
                      className="min-h-[76px] rounded-lg border border-transparent bg-muted/10"
                    />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, idx) => idx + 1).map((dayNum) => {
                    const dayEvents = monthEventsByDay.get(dayNum) ?? [];
                    const primaryColor = dayEvents[0]?.color;
                    const isToday = isCurrentMonth && dayNum === todayDay;
                    return (
                      <div
                        key={formatIso(dayNum)}
                        className={`flex min-h-[76px] flex-col rounded-lg border p-1.5 transition ${
                          isToday ? "ring-2 ring-primary" : "border-border/80"
                        } ${primaryColor ? "" : "bg-card"}`}
                        style={
                          primaryColor
                            ? { backgroundColor: primaryColor, borderColor: primaryColor }
                            : undefined
                        }
                      >
                        <div
                          className={`text-center font-mono text-xs font-bold ${
                            primaryColor ? "text-white" : "text-foreground"
                          }`}
                        >
                          {dayNum}
                        </div>
                        <div className="mt-1 space-y-1">
                          {dayEvents.map((ev) => (
                            <div
                              key={ev.id}
                              className="flex items-center justify-between gap-1 rounded bg-black/20 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                              title={ev.desc ? `${ev.title}: ${ev.desc}` : ev.title}
                            >
                              <span className="truncate">{ev.title}</span>
                              {!isLiveSupabase && (
                                <button
                                  type="button"
                                  disabled={!canMutate}
                                  onClick={() => {
                                    if (!canMutate) return;
                                    setConfirmDeleteId(ev.id);
                                  }}
                                  className="shrink-0 font-bold leading-none text-white/90 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                                  aria-label={`Delete ${ev.title}`}
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {monthEventsByDay.size > 0 && (
              <div className="space-y-2 border-t border-border pt-3 sm:hidden">
                <div className="text-xs font-semibold text-muted-foreground">
                  {monthLabel} Scheduled Events
                </div>
                <div className="space-y-2">
                  {Array.from(monthEventsByDay.entries())
                    .sort(([a], [b]) => a - b)
                    .flatMap(([, list]) => list)
                    .map((ev) => (
                      <div
                        key={`mob-${ev.id}`}
                        className="flex items-start justify-between gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] font-bold text-foreground">
                              {ev.date}
                            </span>
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                              style={{ backgroundColor: ev.color }}
                            >
                              {ev.type}
                            </span>
                          </div>
                          <div className="font-semibold text-foreground">{ev.title}</div>
                          {ev.desc && (
                            <p className="text-[11px] text-muted-foreground">{ev.desc}</p>
                          )}
                        </div>
                        {!isLiveSupabase && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={!canMutate}
                            className="h-7 shrink-0 px-2 text-[11px] text-destructive hover:bg-destructive/10"
                            onClick={() => {
                              if (!canMutate) return;
                              setConfirmDeleteId(ev.id);
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}

            {usedMonthLegend.length > 0 && (
              <div className="flex flex-wrap items-center gap-4 border-t border-border pt-3 text-xs">
                {usedMonthLegend.map(([tName, tColor]) => (
                  <span key={tName} className="inline-flex items-center gap-1.5">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: tColor }}
                    />
                    <span className="font-medium text-foreground">{tName}</span>
                  </span>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog
          open={Boolean(confirmDeleteId)}
          onOpenChange={(o) => !o && setConfirmDeleteId(null)}
          title="Confirm Action"
          description="Delete this event?"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmDeleteId(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!canMutate}
                onClick={() => {
                  if (!canMutate) {
                    setConfirmDeleteId(null);
                    return;
                  }
                  if (confirmDeleteId) {
                    setEvents((prev) => prev.filter((x) => x.id !== confirmDeleteId));
                  }
                  setConfirmDeleteId(null);
                }}
              >
                Confirm
              </Button>
            </>
          }
        >
          <p className="text-xs text-muted-foreground">
            Removing this calendar event updates both the mentor calendar and cohort schedule.
          </p>
        </Dialog>
      </div>
    </AppShell>
  );
}

export function MentorAnnouncementsPage() {
  return (
    <AppShell
      portal="mentor"
      title="Mentor Announcements"
      subtitle="Rich-Text Cohort Broadcasts, Drafts, Live Preview & Attachment Validation (<= 5 MB)"
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Announcements" }]}
    >
      <AnnouncementManager portalRole="mentor" />
    </AppShell>
  );
}
