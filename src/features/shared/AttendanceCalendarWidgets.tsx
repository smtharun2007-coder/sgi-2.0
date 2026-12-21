import * as React from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Filter,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateDDMMYYYY } from "@/lib/dateTimeFormat";
import {
  WEEKLY_ATTENDANCE_TIME_SLOTS,
  buildMonthCalendarGrid,
  formatTimeRange12Hour,
  resolveDailyTimetable,
  shiftMonthCursor,
  type AttendanceDateFilterConfig,
  type AttendanceDateFilterMode,
} from "@/domain/attendanceRules";
import type {
  DailyTimetableAlteration,
  DayOfWeek,
  TimeSlotMaster,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";

export interface AttendanceDateFilterBarProps {
  value: AttendanceDateFilterConfig;
  onChange: (next: AttendanceDateFilterConfig) => void;
  availableDates?: string[];
  matchedCount: number;
  totalCount: number;
  itemLabel?: string;
}

export function AttendanceDateFilterBar({
  value,
  onChange,
  availableDates = [],
  matchedCount,
  totalCount,
  itemLabel = "records",
}: AttendanceDateFilterBarProps) {
  const [multiDraft, setMultiDraft] = React.useState(
    () => availableDates[0] || new Date().toISOString().slice(0, 10)
  );
  const distinctRecent = React.useMemo(
    () => Array.from(new Set(availableDates.filter(Boolean))).slice(0, 8),
    [availableDates]
  );

  const setMode = (mode: AttendanceDateFilterMode) => {
    const fallbackDate = availableDates[0] || new Date().toISOString().slice(0, 10);
    if (mode === "single") {
      onChange({
        mode: "single",
        singleDate: value.singleDate || fallbackDate,
      });
      return;
    }
    if (mode === "multiple") {
      const existing = value.multipleDates?.filter(Boolean) ?? [];
      onChange({
        mode: "multiple",
        multipleDates:
          existing.length > 0
            ? existing
            : availableDates.length > 0
            ? availableDates.slice(0, 2)
            : [fallbackDate],
      });
      return;
    }
    onChange({
      mode: "range",
      rangeStart:
        value.rangeStart ||
        availableDates[availableDates.length - 1] ||
        fallbackDate,
      rangeEnd: value.rangeEnd || fallbackDate,
    });
  };

  const toggleMultiDate = (dateIso: string) => {
    const clean = dateIso.trim();
    if (!clean) return;
    const prev = value.multipleDates ?? [];
    const next = prev.includes(clean)
      ? prev.filter((d) => d !== clean)
      : [...prev, clean].sort((a, b) => b.localeCompare(a));
    onChange({ ...value, mode: "multiple", multipleDates: next });
  };

  const addMultiDraft = () => {
    const clean = multiDraft.trim();
    if (!clean) return;
    const prev = value.multipleDates ?? [];
    if (!prev.includes(clean)) {
      onChange({
        ...value,
        mode: "multiple",
        multipleDates: [...prev, clean].sort((a, b) => b.localeCompare(a)),
      });
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-semibold text-foreground">
            <Filter className="h-3.5 w-3.5 text-primary" />
            Date Filter:
          </span>
          {(
            [
              { id: "single", label: "Single Date" },
              { id: "multiple", label: "Multiple Dates" },
              { id: "range", label: "Date Range" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setMode(opt.id)}
              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                value.mode === opt.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-mono text-[10px]">
            Showing {matchedCount} / {totalCount} {itemLabel}
          </Badge>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              onChange({
                mode: "single",
                singleDate: availableDates[0] || new Date().toISOString().slice(0, 10),
              })
            }
            className="h-7 px-2 text-[11px]"
          >
            Reset to 1 Date
          </Button>
        </div>
      </div>

      {value.mode === "single" && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            aria-label="Filter single date"
            value={value.singleDate ?? ""}
            onChange={(e) => onChange({ ...value, mode: "single", singleDate: e.target.value })}
            className="h-8 w-40 font-mono text-xs"
          />
          {distinctRecent.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-muted-foreground">Quick select:</span>
              {distinctRecent.map((dt) => (
                <button
                  key={dt}
                  type="button"
                  onClick={() => onChange({ ...value, mode: "single", singleDate: dt })}
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                    value.singleDate === dt
                      ? "border-primary bg-primary/15 font-semibold text-primary"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {formatDateDDMMYYYY(dt)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {value.mode === "multiple" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="Pick date to add"
              value={multiDraft}
              onChange={(e) => setMultiDraft(e.target.value)}
              className="h-8 w-40 font-mono text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={addMultiDraft}
              className="h-8 gap-1 px-2.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Date
            </Button>
            {distinctRecent.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-muted-foreground">Toggle logged dates:</span>
                {distinctRecent.map((dt) => {
                  const selected = (value.multipleDates ?? []).includes(dt);
                  return (
                    <button
                      key={dt}
                      type="button"
                      onClick={() => toggleMultiDate(dt)}
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {formatDateDDMMYYYY(dt)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {(value.multipleDates ?? []).length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">Selected dates:</span>
              {(value.multipleDates ?? []).map((dt) => (
                <Badge key={dt} variant="secondary" className="gap-1 font-mono text-[10px]">
                  {formatDateDDMMYYYY(dt)}
                  <button
                    type="button"
                    aria-label={`Remove ${formatDateDDMMYYYY(dt)}`}
                    onClick={() => toggleMultiDate(dt)}
                    className="rounded-full hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Select or add one or more dates above to load logs without loading the entire semester at once.
            </p>
          )}
        </div>
      )}

      {value.mode === "range" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-muted-foreground">From</span>
          <Input
            type="date"
            aria-label="Filter start date"
            value={value.rangeStart ?? ""}
            onChange={(e) => onChange({ ...value, mode: "range", rangeStart: e.target.value })}
            className="h-8 w-40 font-mono text-xs"
          />
          <span className="text-[11px] text-muted-foreground">to</span>
          <Input
            type="date"
            aria-label="Filter end date"
            value={value.rangeEnd ?? ""}
            onChange={(e) => onChange({ ...value, mode: "range", rangeEnd: e.target.value })}
            className="h-8 w-40 font-mono text-xs"
          />
        </div>
      )}
    </div>
  );
}

const WEEKLY_DAYS: Array<Exclude<DayOfWeek, "Sun">> = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface TimetableWeeklyGridCalendarProps {
  entries: WeeklyTimetableEntry[];
  timeSlots?: TimeSlotMaster[];
  editable?: boolean;
  onSelectCell?: (
    day: Exclude<DayOfWeek, "Sun">,
    periodNumber: number,
    existing: WeeklyTimetableEntry | null
  ) => void;
  onDeleteEntry?: (entryId: string) => void;
  saturdayHoliday?: boolean;
}

export function TimetableWeeklyGridCalendar({
  entries,
  timeSlots = WEEKLY_ATTENDANCE_TIME_SLOTS,
  editable = false,
  onSelectCell,
  onDeleteEntry,
  saturdayHoliday = false,
}: TimetableWeeklyGridCalendarProps) {
  const rows = timeSlots.slice(0, 7);
  const entryMap = React.useMemo(() => {
    const map = new Map<string, WeeklyTimetableEntry>();
    for (const item of entries) {
      map.set(`${item.dayOfWeek}::${item.periodCode.toUpperCase()}`, item);
    }
    return map;
  }, [entries]);

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[780px] border-collapse text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/50 text-left">
            <th className="w-36 border-r border-border px-3 py-2.5 font-semibold text-foreground">
              Period / Time
            </th>
            {WEEKLY_DAYS.map((day) => (
              <th
                key={day}
                className="border-r border-border px-2.5 py-2.5 text-center font-semibold text-foreground last:border-r-0"
              >
                <div>{day}</div>
                {day === "Sat" && saturdayHoliday && (
                  <span className="text-[10px] font-normal text-amber-600 dark:text-amber-400">
                    (Holiday mode)
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((slot) => (
            <tr key={slot.periodCode} className="border-b border-border/80 last:border-b-0">
              <td className="border-r border-border bg-muted/20 px-3 py-2 align-top">
                <div className="font-mono font-bold text-primary">{slot.periodCode}</div>
                <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                  {formatTimeRange12Hour(slot.startTime, slot.endTime)}
                </div>
              </td>
              {WEEKLY_DAYS.map((day) => {
                const entry = entryMap.get(`${day}::${slot.periodCode.toUpperCase()}`) ?? null;
                return (
                  <td
                    key={`${day}-${slot.periodCode}`}
                    className="min-w-[115px] border-r border-border/70 p-1.5 align-top last:border-r-0"
                  >
                    {entry ? (
                      <div
                        className={`group rounded-lg border border-primary/25 bg-primary/5 p-2 transition-colors ${
                          editable ? "hover:border-primary/60" : ""
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <button
                            type="button"
                            disabled={!editable || !onSelectCell}
                            onClick={() => onSelectCell?.(day, slot.periodNumber, entry)}
                            className={`text-left ${editable ? "cursor-pointer" : "cursor-default"}`}
                          >
                            <div className="font-mono font-bold text-primary">
                              {entry.subjectCode}
                            </div>
                            <div className="mt-0.5 line-clamp-2 text-[11px] font-medium text-foreground">
                              {entry.subjectName}
                            </div>
                            <div className="mt-0.5 text-[10px] text-muted-foreground">
                              {entry.facultyName || "Faculty"}
                              {entry.room ? ` · ${entry.room}` : ""}
                            </div>
                          </button>
                          {editable && onDeleteEntry && (
                            <button
                              type="button"
                              aria-label={`Remove ${day} ${slot.periodCode}`}
                              onClick={() => onDeleteEntry(entry.id)}
                              className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    ) : editable && onSelectCell ? (
                      <button
                        type="button"
                        onClick={() => onSelectCell(day, slot.periodNumber, null)}
                        className="flex h-full min-h-[56px] w-full flex-col items-center justify-center rounded-lg border border-dashed border-border/80 bg-background/50 p-1.5 text-[10px] text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary"
                      >
                        <Plus className="h-3 w-3" />
                        <span>Assign {slot.periodCode}</span>
                      </button>
                    ) : (
                      <div className="flex min-h-[48px] items-center justify-center rounded-lg border border-dashed border-border/40 text-[10px] text-muted-foreground/60">
                        —
                      </div>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface TimetableMonthlyCalendarProps {
  monthCursor: string;
  onMonthChange: (nextCursor: string) => void;
  selectedDate: string;
  onSelectDate: (dateIso: string) => void;
  batchCode: string;
  academicYear?: string;
  semesterNumber: number;
  timeSlots: TimeSlotMaster[];
  weeklyTemplate: WeeklyTimetableEntry[];
  alterations: DailyTimetableAlteration[];
  calendar: WorkingCalendarConfig;
  badgeByDate?: Map<
    string,
    { label: string; tone?: "positive" | "warning" | "destructive" | "neutral" }
  >;
}

const MONTH_HEADER_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function TimetableMonthlyCalendar({
  monthCursor,
  onMonthChange,
  selectedDate,
  onSelectDate,
  batchCode,
  academicYear = "",
  semesterNumber,
  timeSlots,
  weeklyTemplate,
  alterations,
  calendar,
  badgeByDate,
}: TimetableMonthlyCalendarProps) {
  const cells = React.useMemo(() => buildMonthCalendarGrid(monthCursor), [monthCursor]);
  const todayIso = new Date().toISOString().slice(0, 10);

  const monthHeading = React.useMemo(() => {
    const dt = new Date(`${monthCursor}-01T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return monthCursor;
    return dt.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [monthCursor]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-primary" />
          <h3 className="font-display text-sm font-bold text-foreground">{monthHeading}</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onMonthChange(shiftMonthCursor(monthCursor, -1))}
            aria-label="Previous month"
            className="h-7 w-7 p-0"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              onMonthChange(todayIso.slice(0, 7));
              onSelectDate(todayIso);
            }}
            className="h-7 px-2.5 text-[11px]"
          >
            Today
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onMonthChange(shiftMonthCursor(monthCursor, 1))}
            aria-label="Next month"
            className="h-7 w-7 p-0"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border">
        <div className="min-w-[680px]">
          <div className="grid grid-cols-7 border-b border-border bg-muted/50 text-center text-[11px] font-semibold text-muted-foreground">
            {MONTH_HEADER_DAYS.map((d) => (
              <div key={d} className="border-r border-border py-2 last:border-r-0">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((cell) => {
              const resolved = batchCode
                ? resolveDailyTimetable({
                    date: cell.dateIso,
                    batchCode,
                    academicYear,
                    semesterNumber,
                    timeSlots,
                    weeklyTemplate,
                    alterations,
                    calendar,
                  })
                : null;
              const activePeriods = resolved
                ? resolved.periods.filter((p) => !p.isCancelled)
                : [];
              const hasExtraOrAlt =
                Boolean(resolved?.periods.some((p) => p.isExtraClass || p.alterationNotes)) ||
                Boolean(resolved?.isSpecialWorkingDay);
              const isSelected = cell.dateIso === selectedDate;
              const isToday = cell.dateIso === todayIso;
              const dayBadge = badgeByDate?.get(cell.dateIso);

              return (
                <button
                  key={cell.dateIso}
                  type="button"
                  onClick={() => onSelectDate(cell.dateIso)}
                  className={`flex min-h-[90px] flex-col justify-between border-b border-r border-border/70 p-2 text-left transition-colors last:border-r-0 ${
                    !cell.inMonth ? "bg-muted/20 opacity-55" : "bg-card hover:bg-muted/30"
                  } ${isSelected ? "ring-2 ring-inset ring-primary bg-primary/5" : ""}`}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] font-semibold ${
                        isToday
                          ? "bg-primary text-primary-foreground"
                          : isSelected
                            ? "text-primary"
                            : "text-foreground"
                      }`}
                    >
                      {cell.dayNumber}
                    </span>
                    {dayBadge ? (
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                          dayBadge.tone === "positive"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : dayBadge.tone === "destructive"
                              ? "bg-destructive/15 text-destructive"
                              : dayBadge.tone === "warning"
                                ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {dayBadge.label}
                      </span>
                    ) : resolved?.isHoliday ? (
                      <span className="rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                        Holiday
                      </span>
                    ) : activePeriods.length > 0 ? (
                      <span
                        className={`rounded px-1 py-0.5 font-mono text-[9px] ${
                          hasExtraOrAlt
                            ? "bg-primary/15 font-semibold text-primary"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {activePeriods.length}h
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-1 space-y-0.5">
                    {resolved?.isHoliday ? (
                      <div className="truncate text-[10px] text-muted-foreground">
                        {resolved.holidayReason || "Holiday"}
                      </div>
                    ) : resolved?.isFullDayCancelled ? (
                      <div className="truncate text-[10px] font-medium text-destructive">
                        Day Cancelled
                      </div>
                    ) : activePeriods.length > 0 ? (
                      <>
                        {activePeriods.slice(0, 2).map((p) => (
                          <div
                            key={`${cell.dateIso}-${p.periodCode}`}
                            className={`truncate rounded px-1 py-0.5 font-mono text-[9px] ${
                              p.isExtraClass
                                ? "bg-amber-500/15 text-amber-900 dark:text-amber-200"
                                : "bg-primary/10 text-primary"
                            }`}
                          >
                            {p.periodCode} {p.subjectCode}
                          </div>
                        ))}
                        {activePeriods.length > 2 && (
                          <div className="text-[9px] text-muted-foreground">
                            +{activePeriods.length - 2} more
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-[9px] text-muted-foreground/60">No classes</div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface HolidayMultiDateCalendarPickerProps {
  selectedDates: string[];
  onChangeSelectedDates: (dates: string[]) => void;
  existingHolidays?: Array<{ date: string; name: string }>;
  defaultMonthCursor?: string;
}

export function HolidayMultiDateCalendarPicker({
  selectedDates,
  onChangeSelectedDates,
  existingHolidays = [],
  defaultMonthCursor,
}: HolidayMultiDateCalendarPickerProps) {
  const [monthCursor, setMonthCursor] = React.useState(
    () => defaultMonthCursor || new Date().toISOString().slice(0, 7)
  );
  const cells = React.useMemo(() => buildMonthCalendarGrid(monthCursor), [monthCursor]);
  const selectedSet = React.useMemo(() => new Set(selectedDates), [selectedDates]);
  const existingMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const h of existingHolidays) {
      map.set(h.date, h.name);
    }
    return map;
  }, [existingHolidays]);

  const monthHeading = React.useMemo(() => {
    const [yStr, mStr] = monthCursor.split("-");
    const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 1));
    return dt.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  }, [monthCursor]);

  const toggleDate = (dateIso: string) => {
    if (selectedSet.has(dateIso)) {
      onChangeSelectedDates(selectedDates.filter((d) => d !== dateIso));
    } else {
      onChangeSelectedDates([...selectedDates, dateIso].sort((a, b) => a.localeCompare(b)));
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 w-7 p-0"
            aria-label="Previous holiday month"
            onClick={() => setMonthCursor((prev) => shiftMonthCursor(prev, -1))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="min-w-28 text-center text-xs font-semibold text-foreground">
            {monthHeading}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 w-7 p-0"
            aria-label="Next holiday month"
            onClick={() => setMonthCursor((prev) => shiftMonthCursor(prev, 1))}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="flex items-center gap-2 text-[10px]">
          <Badge variant="outline" className="font-mono">
            {selectedDates.length} selected
          </Badge>
          {selectedDates.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[10px]"
              onClick={() => onChangeSelectedDates([])}
            >
              Clear
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold uppercase text-muted-foreground">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div key={d} className="py-1">
            {d}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {cells.map((cell) => {
          const isSelected = selectedSet.has(cell.dateIso);
          const existingName = existingMap.get(cell.dateIso);
          return (
            <button
              key={cell.dateIso}
              type="button"
              onClick={() => toggleDate(cell.dateIso)}
              title={
                existingName
                  ? `Configured holiday: ${existingName}`
                  : formatDateDDMMYYYY(cell.dateIso)
              }
              className={`relative flex h-9 flex-col items-center justify-center rounded-md border text-[11px] transition ${
                isSelected
                  ? "border-primary bg-primary font-semibold text-primary-foreground"
                  : existingName
                    ? "border-amber-500/50 bg-amber-500/15 font-medium text-amber-900 dark:text-amber-200"
                    : cell.inMonth
                      ? "border-border/70 bg-background text-foreground hover:border-primary/50"
                      : "border-border/40 bg-muted/20 text-muted-foreground/60 hover:border-primary/40"
              }`}
            >
              <span className="font-mono">{cell.dayNumber}</span>
              {existingName && !isSelected && (
                <span className="h-1 w-1 rounded-full bg-amber-600 dark:bg-amber-400" />
              )}
            </button>
          );
        })}
      </div>

      {selectedDates.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 pt-1">
          {selectedDates.map((dt) => (
            <Badge key={dt} variant="secondary" className="gap-1 font-mono text-[10px]">
              {formatDateDDMMYYYY(dt)}
              <button
                type="button"
                aria-label={`Remove holiday date ${formatDateDDMMYYYY(dt)}`}
                onClick={() => toggleDate(dt)}
                className="rounded-full hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Click dates on the calendar above to mark multiple holidays at once.
        </p>
      )}
    </div>
  );
}
