import * as React from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  PlusCircle,
  Trash2,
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
import { formatDateDDMMYYYY } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { fetchLiveRoleLeapBundle } from "@/services/liveRolePortalService";
import {
  createLiveMentorCalendarEventsRpc,
  deleteLiveCustomPortalTypeRpc,
  deleteLiveMentorCalendarEventRpc,
  fetchLiveAnnouncementsForViewer,
  fetchLiveCalendarEventsForViewer,
  fetchLiveCustomPortalTypes,
  saveLiveCustomPortalTypeRpc,
} from "@/services/liveStudentPortalService";
import { MOCK_CALENDAR_EVENTS } from "@/services/mockStudentDatabase";

interface MentorCalendarGridItem {
  id: string;
  rawId?: string;
  source: "custom" | "announcement" | "leap";
  canDelete: boolean;
  date: string;
  title: string;
  type: string;
  color: string;
  desc: string;
}

const DEFAULT_CALENDAR_BADGE_COLOR = "#2563eb";

export function MentorCalendarPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutatePreview = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveCalendarBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(async () => {
    if (!isLiveSupabase || !session) {
      return {
        items: [] as MentorCalendarGridItem[],
        savedTypes: [] as Array<{ type: string; color: string }>,
        customSchemaAvailable: true,
      };
    }
    const [anns, leap, customRes, customTypesRes] = await Promise.all([
      fetchLiveAnnouncementsForViewer().catch(() => []),
      fetchLiveRoleLeapBundle(session).catch(() => ({ windows: [], applications: [], batches: [] })),
      fetchLiveCalendarEventsForViewer(),
      fetchLiveCustomPortalTypes("CALENDAR_EVENT"),
    ]);
    const list: MentorCalendarGridItem[] = [];
    for (const ev of customRes.events) {
      list.push({
        id: `cal-${ev.id}`,
        rawId: ev.id,
        source: "custom",
        canDelete: session.role === "admin" || ev.authorId === session.userId,
        date: ev.eventDate,
        title: ev.title,
        type: ev.eventType,
        color: ev.badgeColor || DEFAULT_CALENDAR_BADGE_COLOR,
        desc: ev.description,
      });
    }
    for (const a of anns) {
      const dt = (a.publishAt ?? a.updatedAt ?? "").slice(0, 10);
      if (dt) {
        list.push({
          id: `ann-${a.id}`,
          source: "announcement",
          canDelete: false,
          date: dt,
          title: a.title,
          type: a.type,
          color: a.color || DEFAULT_CALENDAR_BADGE_COLOR,
          desc: a.body,
        });
      }
    }
    for (const w of leap.windows) {
      if (w.closingAt) {
        list.push({
          id: `leap-${w.id}`,
          source: "leap",
          canDelete: false,
          date: w.closingAt.slice(0, 10),
          title: `${w.title} Deadline`,
          type: "LEAP Training",
          color: "#7c3aed",
          desc: `Batch ${w.batchNo} LEAP window closes.`,
        });
      }
    }
    return {
      items: list.sort((a, b) => a.date.localeCompare(b.date)),
      savedTypes: customTypesRes.types.map((t) => ({ type: t.type, color: t.color })),
      customSchemaAvailable: customRes.schemaAvailable && customTypesRes.schemaAvailable,
    };
  }, [isLiveSupabase, session?.userId, session?.authMode, session?.role]);

  const customSchemaAvailable = isLiveSupabase
    ? (liveCalendarBundle?.customSchemaAvailable ?? true)
    : true;
  const canMutate = isLiveSupabase
    ? Boolean(session && (session.role === "mentor" || session.role === "admin") && customSchemaAvailable)
    : canMutatePreview;

  const [events, setEvents] = React.useState<MentorCalendarGridItem[]>(() =>
    isLiveSupabase
      ? []
      : MOCK_CALENDAR_EVENTS.map((ev) => ({
          id: ev.id,
          source: "custom",
          canDelete: true,
          date: ev.date,
          title: ev.title,
          type: ev.category,
          color: ev.badgeColor || DEFAULT_CALENDAR_BADGE_COLOR,
          desc: ev.description,
        }))
  );
  const [savedTypes, setSavedTypes] = React.useState<Array<{ type: string; color: string }>>([]);
  const [viewDate, setViewDate] = React.useState(() =>
    isLiveSupabase ? new Date(new Date().getFullYear(), new Date().getMonth(), 1) : new Date(2026, 11, 1)
  );
  const [selectedDates, setSelectedDates] = React.useState<string[]>([]);
  const [title, setTitle] = React.useState("");
  const [typeSelect, setTypeSelect] = React.useState<string>("__new");
  const [typeCustom, setTypeCustom] = React.useState("");
  const [eventColor, setEventColor] = React.useState(DEFAULT_CALENDAR_BADGE_COLOR);
  const [desc, setDesc] = React.useState("");
  const [confirmDeleteEvent, setConfirmDeleteEvent] = React.useState<MentorCalendarGridItem | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [deletingType, setDeletingType] = React.useState(false);
  const [actionError, setActionError] = React.useState("");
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

  const handleDeleteEventType = async () => {
    if (!canMutate || typeSelect === "__new" || deletingType || saving) return;
    const targetType = typeSelect;
    setActionError("");
    if (isLiveSupabase) {
      setDeletingType(true);
      try {
        await deleteLiveCustomPortalTypeRpc({
          scope: "CALENDAR_EVENT",
          typeName: targetType,
        });
        const remaining = savedTypes.filter((t) => t.type !== targetType);
        setSavedTypes(remaining);
        if (remaining.length > 0) {
          setTypeSelect(remaining[0].type);
          setEventColor(remaining[0].color);
        } else {
          setTypeSelect("__new");
          setEventColor(DEFAULT_CALENDAR_BADGE_COLOR);
        }
        await reloadLive();
        setNotice(`Deleted event type "${targetType}".`);
        window.setTimeout(() => setNotice(""), 3500);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Failed to delete event type.");
      } finally {
        setDeletingType(false);
      }
      return;
    }

    const remaining = savedTypes.filter((t) => t.type !== targetType);
    setSavedTypes(remaining);
    if (remaining.length > 0) {
      setTypeSelect(remaining[0].type);
      setEventColor(remaining[0].color);
    } else {
      setTypeSelect("__new");
      setEventColor(DEFAULT_CALENDAR_BADGE_COLOR);
    }
    setNotice(`Deleted event type "${targetType}".`);
    window.setTimeout(() => setNotice(""), 3500);
  };

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError("");
    if (!canMutate) {
      setActionError(
        isLiveSupabase && !customSchemaAvailable
          ? "Custom calendar storage migration is not enabled in the database yet."
          : "Calendar editing is unavailable in this session."
      );
      return;
    }
    const resolvedType = typeSelect === "__new" ? typeCustom.trim() : typeSelect.trim();
    if (!resolvedType) {
      setActionError("Please enter a name for the event type.");
      return;
    }
    if (!title.trim() || selectedDates.length === 0) return;

    if (isLiveSupabase) {
      setSaving(true);
      try {
        if (typeSelect === "__new") {
          await saveLiveCustomPortalTypeRpc({
            scope: "CALENDAR_EVENT",
            typeName: resolvedType,
            badgeColor: eventColor,
          });
        }
        const res = await createLiveMentorCalendarEventsRpc({
          dates: selectedDates,
          title: title.trim(),
          eventType: resolvedType,
          badgeColor: eventColor,
          description: desc.trim(),
        });
        if (
          typeSelect === "__new" &&
          !savedTypes.some((t) => t.type.toLowerCase() === resolvedType.toLowerCase())
        ) {
          setSavedTypes((prev) => [...prev, { type: resolvedType, color: eventColor }]);
        }
        setTypeSelect(resolvedType);
        setTypeCustom("");
        const createdTitle = title.trim();
        setTitle("");
        setDesc("");
        setSelectedDates([]);
        await reloadLive();
        setNotice(
          `Added "${createdTitle}" to ${res.createdCount} date(s) & notified ${res.notifiedCount} student(s).`
        );
        window.setTimeout(() => setNotice(""), 4500);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Failed to save calendar event.");
      } finally {
        setSaving(false);
      }
      return;
    }

    if (
      typeSelect === "__new" &&
      !savedTypes.some((t) => t.type.toLowerCase() === resolvedType.toLowerCase())
    ) {
      setSavedTypes((prev) => [...prev, { type: resolvedType, color: eventColor }]);
    }
    setTypeSelect(resolvedType);
    setTypeCustom("");

    const created: MentorCalendarGridItem[] = selectedDates.map((d, idx) => ({
      id: `EV-${Date.now()}-${idx}`,
      source: "custom",
      canDelete: true,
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
    if (isLiveSupabase && liveCalendarBundle) {
      setEvents(liveCalendarBundle.items);
      const nextTypes = liveCalendarBundle.savedTypes;
      setSavedTypes(nextTypes);
      setTypeSelect((prev) => {
        if (prev === "__new") return prev;
        if (nextTypes.some((t) => t.type === prev)) return prev;
        if (nextTypes.length > 0) {
          setEventColor(nextTypes[0].color);
          return nextTypes[0].type;
        }
        return "__new";
      });
    }
  }, [isLiveSupabase, liveCalendarBundle]);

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
          ? "Custom Mentor Events, Published Announcements & LEAP Deadlines Calendar"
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
            Calendar shows published <strong className="text-foreground">Announcements</strong>, active{" "}
            <strong className="text-foreground">LEAP deadlines</strong>, and your{" "}
            <strong className="text-foreground">Custom Calendar Events</strong>. Adding a calendar event here saves it to Supabase and notifies your assigned students.
          </div>
        )}
        {isLiveSupabase && !customSchemaAvailable && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300"
          >
            Custom Calendar Event storage is awaiting database migration (<code>202612060035_mentor_calendar_events.sql</code>). Synced Announcements and LEAP deadlines remain active below.
          </div>
        )}
        {actionError && (
          <div
            role="alert"
            className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive"
          >
            {actionError}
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

        {/* Top Add Calendar Event Form Card */}
        {(canMutate || (isLiveSupabase && (session?.role === "mentor" || session?.role === "admin"))) && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <PlusCircle className="h-4 w-4 text-primary" />
              Add Calendar Event
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void handleAddEvent(e)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                <div>
                  <Label htmlFor="calTitle" className="text-xs">Title</Label>
                  <Input
                    id="calTitle"
                    value={title}
                    disabled={!canMutate || saving}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. CAT 1 Exam"
                    className="mt-1 h-9 text-xs"
                    maxLength={160}
                    required
                  />
                </div>

                <div>
                  <Label htmlFor="calTypeSelect" className="text-xs">Event Type</Label>
                  <div className="mt-1 flex items-center gap-1.5">
                    <select
                      id="calTypeSelect"
                      value={typeSelect}
                      disabled={!canMutate || saving || deletingType}
                      onChange={(e) => handleTypeSelectChange(e.target.value)}
                      className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
                    >
                      {savedTypes.map((t) => (
                        <option key={t.type} value={t.type}>
                          {t.type}
                        </option>
                      ))}
                      <option value="__new">+ Create new type…</option>
                    </select>
                    {typeSelect !== "__new" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        disabled={!canMutate || saving || deletingType}
                        onClick={() => void handleDeleteEventType()}
                        aria-label={`Delete event type ${typeSelect}`}
                        title={`Delete "${typeSelect}" type`}
                        className="h-9 w-9 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  {typeSelect === "__new" && (
                    <div className="mt-2 flex items-center gap-2">
                      <Input
                        value={typeCustom}
                        disabled={!canMutate || saving}
                        onChange={(e) => setTypeCustom(e.target.value)}
                        placeholder="New event type name"
                        className="h-9 flex-1 text-xs"
                        maxLength={80}
                        required
                      />
                      <input
                        type="color"
                        aria-label="Custom event type color"
                        value={eventColor}
                        disabled={!canMutate || saving}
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
                    disabled={!canMutate || saving}
                    onChange={(e) => setDesc(e.target.value)}
                    placeholder="Details shown to students…"
                    className="mt-1 h-9 text-xs"
                    maxLength={1000}
                  />
                </div>

                <div className="flex items-end">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={selectedDates.length === 0 || !canMutate || saving || !title.trim()}
                    className="h-9 w-full text-xs"
                  >
                    {saving ? "Saving…" : "Add to Selected Dates"}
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
                        disabled={!canMutate || saving}
                        onClick={() => toggleDate(iso)}
                        className={`flex min-w-[46px] flex-col items-center rounded-lg border-2 px-2 py-1.5 text-center transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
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
                      disabled={saving}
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
                              {ev.canDelete && canMutate && (
                                <button
                                  type="button"
                                  disabled={deleting}
                                  onClick={() => setConfirmDeleteEvent(ev)}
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
                              {formatDateDDMMYYYY(ev.date)}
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
                        {ev.canDelete && canMutate && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={deleting}
                            className="h-7 shrink-0 px-2 text-[11px] text-destructive hover:bg-destructive/10"
                            onClick={() => setConfirmDeleteEvent(ev)}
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
          open={Boolean(confirmDeleteEvent)}
          onOpenChange={(o) => !o && !deleting && setConfirmDeleteEvent(null)}
          title="Delete Calendar Event"
          description={
            confirmDeleteEvent
              ? `Remove "${confirmDeleteEvent.title}" on ${formatDateDDMMYYYY(confirmDeleteEvent.date)}?`
              : "Delete this event?"
          }
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={deleting}
                onClick={() => setConfirmDeleteEvent(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!canMutate || deleting}
                onClick={async () => {
                  if (!canMutate || !confirmDeleteEvent) {
                    setConfirmDeleteEvent(null);
                    return;
                  }
                  if (isLiveSupabase) {
                    if (!confirmDeleteEvent.rawId) {
                      setConfirmDeleteEvent(null);
                      return;
                    }
                    setDeleting(true);
                    setActionError("");
                    try {
                      await deleteLiveMentorCalendarEventRpc(confirmDeleteEvent.rawId);
                      const removedTitle = confirmDeleteEvent.title;
                      setConfirmDeleteEvent(null);
                      await reloadLive();
                      setNotice(`Removed calendar event "${removedTitle}".`);
                      window.setTimeout(() => setNotice(""), 3500);
                    } catch (err) {
                      setActionError(
                        err instanceof Error ? err.message : "Failed to delete calendar event."
                      );
                      setConfirmDeleteEvent(null);
                    } finally {
                      setDeleting(false);
                    }
                    return;
                  }
                  setEvents((prev) => prev.filter((x) => x.id !== confirmDeleteEvent.id));
                  setConfirmDeleteEvent(null);
                }}
              >
                {deleting ? "Removing…" : "Confirm"}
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
