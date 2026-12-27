import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ATTENDANCE_TIME_SLOTS,
  checkDayWorkingStatus,
  computeLiveHalfDayStudentAttendance,
  computeStudentSubjectAttendance,
  getBoundedDateQueryPlan,
  getDefaultSingleDateFilter,
  matchesAttendanceDateFilter,
  resolveDailyTimetable,
} from "@/domain/attendanceRules";
import type {
  AttendanceSessionRecord,
  WeeklyTimetableEntry,
  WorkingCalendarConfig,
} from "@/types/attendance";

const ROOT = path.resolve(__dirname, "../..");

describe("Attendance date filter bounds, Holiday->Working conversion, Day-Order overrides & Weekly Timetable Lock", () => {
  it("never exposes an All Dates filter option and builds bounded date query plans", () => {
    const widgetsSource = fs.readFileSync(
      path.join(ROOT, "src/features/shared/AttendanceCalendarWidgets.tsx"),
      "utf8"
    );
    const studentPageSource = fs.readFileSync(
      path.join(ROOT, "src/features/student/attendance/AttendancePage.tsx"),
      "utf8"
    );
    const mentorPageSource = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/attendance/MentorAttendancePage.tsx"),
      "utf8"
    );

    expect(widgetsSource).not.toContain('"All Dates"');
    expect(widgetsSource).not.toContain('mode: "all"');
    expect(studentPageSource).not.toContain('mode: "all"');
    expect(studentPageSource).not.toContain("Institutional Holidays");
    expect(mentorPageSource).not.toContain('mode: "all"');

    const defFilter = getDefaultSingleDateFilter("2026-12-10");
    expect(defFilter).toEqual({ mode: "single", singleDate: "2026-12-10" });
    expect(getBoundedDateQueryPlan(defFilter)).toEqual({ kind: "eq", date: "2026-12-10" });

    expect(
      getBoundedDateQueryPlan({ mode: "multiple", multipleDates: ["2026-12-08", "2026-12-10", "2026-12-08"] })
    ).toEqual({ kind: "in", dates: ["2026-12-08", "2026-12-10"] });

    expect(
      getBoundedDateQueryPlan({ mode: "range", rangeStart: "2026-12-15", rangeEnd: "2026-12-10" })
    ).toEqual({ kind: "range", startDate: "2026-12-10", endDate: "2026-12-15" });

    expect(getBoundedDateQueryPlan({ mode: "single", singleDate: "" })).toEqual({ kind: "empty" });
    expect(getBoundedDateQueryPlan({ mode: "multiple", multipleDates: [] })).toEqual({ kind: "empty" });
    expect(matchesAttendanceDateFilter("2026-12-10", { mode: "range" })).toBe(false);
  });

  it("allows Day-Order / Special Working override to convert a previously marked Holiday OR alter a weekday to another day's weekly timetable", () => {
    const weeklyTemplate: WeeklyTimetableEntry[] = [
      {
        id: "mon-h1",
        batchCode: "B25CS",
        academicYear: "2026-2027",
        semesterNumber: 5,
        dayOfWeek: "Mon",
        periodCode: "H1",
        subjectCode: "CS22501",
        subjectName: "Operating Systems",
        facultyId: "fac-1",
        facultyName: "Dr. A",
        room: "CSE-101",
      },
      {
        id: "wed-h1",
        batchCode: "B25CS",
        academicYear: "2026-2027",
        semesterNumber: 5,
        dayOfWeek: "Wed",
        periodCode: "H1",
        subjectCode: "CS22502",
        subjectName: "Computer Networks",
        facultyId: "fac-2",
        facultyName: "Dr. B",
        room: "CSE-102",
      },
    ];

    // 2026-12-25 (Friday) originally marked as Planned Holiday
    const baseCalendar: WorkingCalendarConfig = {
      sundayHoliday: true,
      saturdayMode: "HOLIDAY",
      holidays: [
        {
          id: "hol-1",
          date: "2026-12-25",
          name: "Planned Festival Holiday",
          type: "PLANNED_HOLIDAY",
        },
      ],
      specialWorkingDays: [],
    };

    const blockedStatus = checkDayWorkingStatus("2026-12-25", "B25CS", baseCalendar);
    expect(blockedStatus.isWorking).toBe(false);
    expect(blockedStatus.isHoliday).toBe(true);

    // Converting that holiday date (or altering Wednesday 2026-12-09) to follow Monday's timetable order
    const alteredCalendar: WorkingCalendarConfig = {
      ...baseCalendar,
      specialWorkingDays: [
        {
          id: "sw-holiday-converted",
          date: "2026-12-25",
          templateDayOfWeek: "Mon",
          reason: "Previously planned holiday declared working with Monday timetable",
          batchCodes: ["B25CS"],
        },
        {
          id: "sw-wed-as-mon",
          date: "2026-12-09", // Wednesday
          templateDayOfWeek: "Mon",
          reason: "Wednesday follows Monday day order",
          batchCodes: ["B25CS"],
        },
      ],
    };

    const convertedStatus = checkDayWorkingStatus("2026-12-25", "B25CS", alteredCalendar);
    expect(convertedStatus.isWorking).toBe(true);
    expect(convertedStatus.isHoliday).toBe(false);
    expect(convertedStatus.effectiveDayOfWeek).toBe("Mon");

    const convertedSchedule = resolveDailyTimetable({
      date: "2026-12-25",
      batchCode: "B25CS",
      academicYear: "2026-2027",
      semesterNumber: 5,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate,
      alterations: [],
      calendar: alteredCalendar,
    });
    expect(convertedSchedule.isHoliday).toBe(false);
    expect(convertedSchedule.isSpecialWorkingDay).toBe(true);
    expect(convertedSchedule.periods).toHaveLength(1);
    expect(convertedSchedule.periods[0].subjectCode).toBe("CS22501");

    const wedStatus = checkDayWorkingStatus("2026-12-09", "B25CS", alteredCalendar);
    expect(wedStatus.isSpecialWorkingDay).toBe(true);
    expect(wedStatus.effectiveDayOfWeek).toBe("Mon");
    const alteredWednesday = resolveDailyTimetable({
      date: "2026-12-09",
      batchCode: "B25CS",
      academicYear: "2026-2027",
      semesterNumber: 5,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate,
      alterations: [],
      calendar: alteredCalendar,
    });
    expect(alteredWednesday.isSpecialWorkingDay).toBe(true);
    expect(alteredWednesday.periods[0].subjectCode).toBe("CS22501");
  });

  it("enforces one-time weekly timetable lock per semester and Admin approval workflow in Migration 0033", () => {
    const sql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060033_weekly_timetable_lock_and_day_order_overrides.sql"),
      "utf8"
    );

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable_locks");
    expect(sql).toContain("UNIQUE (batch_no, semester_no)");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable_change_requests");
    expect(sql).toContain("CHECK (action_type IN ('UPSERT', 'DELETE'))");
    expect(sql).toContain("CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED'))");

    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.finalize_live_weekly_timetable(");
    expect(sql).toContain("IF v_is_locked AND v_caller.role <> 'admin' THEN");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.mentor_request_weekly_timetable_change(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.admin_decide_weekly_timetable_change_request(");
    expect(sql).toContain("IF v_admin.id IS NULL OR v_admin.account_status <> 'Active' OR v_admin.role <> 'admin' THEN");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.mentor_or_admin_save_calendar_day_rule(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.mentor_or_admin_delete_calendar_day_rule(");
    expect(sql).toContain("holidays_configured");
    expect(sql).toContain("AND l.is_locked = TRUE");
    expect(sql).toContain("AND l.holidays_configured = TRUE");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.publish_live_attendance_alteration(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.compute_student_semester_halfday_attendance_pct(");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
  });

  it("falls back to H2 (Morning) and H6 (Afternoon) when H1 or H5 is Suspended, excludes fully suspended periods/dates, and counts College Function with subject changed to College Function", () => {
    const liveResult = computeLiveHalfDayStudentAttendance({
      sessions: [
        // Morning: H1 is CANCELLED (Suspended -> ignored), H2 is CONDUCTED -> H2 becomes Morning anchor!
        { id: "s-h1-susp", session_date: "2026-12-14", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS22501", status: "CANCELLED" },
        { id: "s-h2-held", session_date: "2026-12-14", period_no: 2, half_day_slot: "AM_OTHER", subject_code: "CS22502", status: "CONDUCTED" },
        // Afternoon: H5 is CANCELLED (Suspended -> ignored), H6 is CONDUCTED -> H6 becomes Afternoon anchor!
        { id: "s-h5-susp", session_date: "2026-12-14", period_no: 5, half_day_slot: "PM_H5", subject_code: "CS22503", status: "CANCELLED" },
        { id: "s-h6-held", session_date: "2026-12-14", period_no: 6, half_day_slot: "PM_OTHER", subject_code: "COLLEGE_FUNCTION", status: "CONDUCTED" },
        // Another full date suspended (all sessions CANCELLED -> 0 half-days counted)
        { id: "s-susp-am", session_date: "2026-12-15", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS22501", status: "CANCELLED" },
        { id: "s-susp-pm", session_date: "2026-12-15", period_no: 5, half_day_slot: "PM_H5", subject_code: "CS22502", status: "CANCELLED" },
      ],
      records: [
        { session_id: "s-h2-held", mark_status: "PRESENT" },
        { session_id: "s-h6-held", mark_status: "ABSENT" },
      ],
      subjectNamesByCode: {
        CS22501: "Operating Systems",
        CS22502: "Computer Networks",
      },
    });

    expect(liveResult.halfDayConducted).toBe(2);
    expect(liveResult.halfDayAttended).toBe(1);
    expect(liveResult.morningUnits).toBe(1);
    expect(liveResult.morningPresentOrOd).toBe(1);
    expect(liveResult.afternoonUnits).toBe(1);
    expect(liveResult.afternoonPresentOrOd).toBe(0);
    expect(liveResult.overallHalfDayPct).toBe(50);

    // Suspended 2026-12-15 must not appear as conducted
    expect(liveResult.dailyRecords.find((d) => d.date === "2026-12-15")).toBeUndefined();
    const dec14 = liveResult.dailyRecords.find((d) => d.date === "2026-12-14");
    expect(dec14?.am).toBe("PRESENT");
    expect(dec14?.pm).toBe("ABSENT");
    const collegeSub = liveResult.subjects.find((s) => s.code === "COLLEGE_FUNCTION");
    expect(collegeSub?.name).toBe("College Function");
    expect(collegeSub?.conducted).toBe(1);

    // Domain resolveDailyTimetable + computeStudentSubjectAttendance with Full-Day College Function ("ALL")
    const monday = "2026-12-14";
    const resolvedCollegeDay = resolveDailyTimetable({
      date: monday,
      batchCode: "B25CS",
      academicYear: "2026-2027",
      semesterNumber: 5,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [
        {
          id: "w-h1",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H1",
          subjectCode: "CS22501",
          subjectName: "Operating Systems",
          facultyId: "f1",
          facultyName: "Dr. A",
          room: "101",
        },
        {
          id: "w-h5",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H5",
          subjectCode: "CS22502",
          subjectName: "Networks",
          facultyId: "f2",
          facultyName: "Dr. B",
          room: "102",
        },
      ],
      alterations: [
        {
          id: "alt-cf-all",
          effectiveDate: monday,
          academicYear: "2026-2027",
          semesterNumber: 5,
          batchCodes: ["B25CS"],
          type: "COLLEGE_EVENT",
          periodCode: "ALL",
          eventTitle: "Annual Tech Symposium",
          isNonTeachingEvent: true,
          reason: "College Annual Day",
          publishedBy: "MTR01",
          publishedByName: "Mentor",
          publishedAt: "2026-12-14T08:00:00Z",
        },
      ],
      calendar: {
        sundayHoliday: true,
        saturdayMode: "HOLIDAY",
        holidays: [],
        specialWorkingDays: [],
      },
    });
    expect(resolvedCollegeDay.periods).toHaveLength(2);
    expect(resolvedCollegeDay.periods.every((p) => p.subjectName === "College Function")).toBe(true);
    expect(resolvedCollegeDay.periods.every((p) => p.subjectCode === "COLLEGE_FUNCTION")).toBe(true);

    const sessions: AttendanceSessionRecord[] = resolvedCollegeDay.periods.map((p) => ({
      id: `S-${p.periodCode}`,
      batchCode: "B25CS",
      department: "CSE",
      academicYear: "2026-2027",
      semesterNumber: 5,
      date: monday,
      periodCode: p.periodCode,
      periodNumber: p.periodNumber,
      startTime: p.startTime,
      endTime: p.endTime,
      subjectCode: p.subjectCode,
      subjectName: p.subjectName,
      assignedFacultyName: p.assignedFacultyName,
      isExtraClass: false,
      isNonTeachingEvent: p.isNonTeachingEvent,
      status: "Submitted",
      records: {
        "25CSR001": {
          studentRoll: "25CSR001",
          status: "PRESENT",
          markedBy: "MTR01",
          markedAt: "2026-12-14T09:00:00Z",
        },
      },
    }));
    const summary = computeStudentSubjectAttendance(sessions, "25CSR001", [], {
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
    });
    expect(summary.conducted).toBe(2);
    expect(summary.present).toBe(2);
    expect(summary.overallPct).toBe(100);
    expect(summary.subjects[0].subjectName).toBe("College Function");

    // Also verify domain H1/H5 Cancelled (Suspended) fallback -> H2 Morning / H6 Afternoon
    const suspendedFallbackSummary = computeStudentSubjectAttendance(
      [
        {
          id: "S-H1-CANCEL",
          batchCode: "B25CS",
          department: "CSE",
          academicYear: "2026-2027",
          semesterNumber: 5,
          date: "2026-12-16",
          periodCode: "H1",
          periodNumber: 1,
          startTime: "08:45",
          endTime: "09:35",
          subjectCode: "CS22501",
          subjectName: "OS",
          assignedFacultyName: "Dr. A",
          isExtraClass: false,
          isNonTeachingEvent: false,
          status: "Cancelled",
          records: {},
        },
        {
          id: "S-H2-PRESENT",
          batchCode: "B25CS",
          department: "CSE",
          academicYear: "2026-2027",
          semesterNumber: 5,
          date: "2026-12-16",
          periodCode: "H2",
          periodNumber: 2,
          startTime: "09:35",
          endTime: "10:25",
          subjectCode: "CS22502",
          subjectName: "CN",
          assignedFacultyName: "Dr. B",
          isExtraClass: false,
          isNonTeachingEvent: false,
          status: "Submitted",
          records: {
            "25CSR001": {
              studentRoll: "25CSR001",
              status: "PRESENT",
              markedBy: "MTR01",
              markedAt: "2026-12-16T09:40:00Z",
            },
          },
        },
        {
          id: "S-H5-CANCEL",
          batchCode: "B25CS",
          department: "CSE",
          academicYear: "2026-2027",
          semesterNumber: 5,
          date: "2026-12-16",
          periodCode: "H5",
          periodNumber: 5,
          startTime: "13:25",
          endTime: "14:15",
          subjectCode: "CS22503",
          subjectName: "DBMS",
          assignedFacultyName: "Dr. C",
          isExtraClass: false,
          isNonTeachingEvent: false,
          status: "Cancelled",
          records: {},
        },
        {
          id: "S-H6-ABSENT",
          batchCode: "B25CS",
          department: "CSE",
          academicYear: "2026-2027",
          semesterNumber: 5,
          date: "2026-12-16",
          periodCode: "H6",
          periodNumber: 6,
          startTime: "14:15",
          endTime: "15:05",
          subjectCode: "CS22504",
          subjectName: "AI",
          assignedFacultyName: "Dr. D",
          isExtraClass: false,
          isNonTeachingEvent: false,
          status: "Submitted",
          records: {
            "25CSR001": {
              studentRoll: "25CSR001",
              status: "ABSENT",
              markedBy: "MTR01",
              markedAt: "2026-12-16T14:20:00Z",
            },
          },
        },
      ],
      "25CSR001",
      [],
      { timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS }
    );
    expect(suspendedFallbackSummary.conducted).toBe(2);
    expect(suspendedFallbackSummary.present).toBe(1);
    expect(suspendedFallbackSummary.absent).toBe(1);
    expect(suspendedFallbackSummary.overallPct).toBe(50);
    expect(
      suspendedFallbackSummary.halfDayUnits.map((u) => u.anchorPeriodCode).sort()
    ).toEqual(["H2", "H6"]);

    // Verify single-period College Function changes ONLY the chosen period while keeping other periods intact
    const singlePeriodCollegeDay = resolveDailyTimetable({
      date: monday,
      batchCode: "B25CS",
      academicYear: "2026-2027",
      semesterNumber: 5,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [
        {
          id: "w-h1",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H1",
          subjectCode: "CS22501",
          subjectName: "Operating Systems",
          facultyId: "f1",
          facultyName: "Dr. A",
          room: "101",
        },
        {
          id: "w-h5",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H5",
          subjectCode: "CS22502",
          subjectName: "Networks",
          facultyId: "f2",
          facultyName: "Dr. B",
          room: "102",
        },
      ],
      alterations: [
        {
          id: "alt-cf-h5",
          effectiveDate: monday,
          academicYear: "2026-2027",
          semesterNumber: 5,
          batchCodes: ["B25CS"],
          type: "COLLEGE_EVENT",
          periodCode: "H5",
          eventTitle: "Guest Symposium",
          isNonTeachingEvent: true,
          reason: "Afternoon symposium",
          publishedBy: "MTR01",
          publishedByName: "Mentor",
          publishedAt: "2026-12-14T08:00:00Z",
        },
      ],
      calendar: {
        sundayHoliday: true,
        saturdayMode: "HOLIDAY",
        holidays: [],
        specialWorkingDays: [],
      },
    });
    expect(singlePeriodCollegeDay.periods.find((p) => p.periodCode === "H1")?.subjectCode).toBe("CS22501");
    expect(singlePeriodCollegeDay.periods.find((p) => p.periodCode === "H5")?.subjectCode).toBe("COLLEGE_FUNCTION");
    expect(singlePeriodCollegeDay.periods.find((p) => p.periodCode === "H5")?.subjectName).toBe("College Function");

    const mentorSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/attendance/MentorAttendancePage.tsx"),
      "utf8"
    );
    const adminSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/attendance/AdminAttendancePage.tsx"),
      "utf8"
    );
    expect(mentorSrc).toContain("HolidayMultiDateCalendarPicker");
    expect(mentorSrc).toContain("College Function Scope");
    expect(mentorSrc).toContain("AlterationMultiPeriodSelector");
    expect(mentorSrc).toContain("AlterationSubjectDropdown");
    expect(adminSrc).toContain("HolidayMultiDateCalendarPicker");
  });

  it("supports multi-hour subject replacement alterations on multiple hours of the same date", () => {
    const monday = "2026-12-14";
    const multiHourDay = resolveDailyTimetable({
      date: monday,
      batchCode: "B25CS",
      academicYear: "2026-2027",
      semesterNumber: 5,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [
        {
          id: "w-1",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H1",
          subjectCode: "CS22501",
          subjectName: "Operating Systems",
          facultyId: "M1",
          facultyName: "Faculty 1",
          room: "101",
        },
        {
          id: "w-2",
          batchCode: "B25CS",
          academicYear: "2026-2027",
          semesterNumber: 5,
          dayOfWeek: "Mon",
          periodCode: "H2",
          subjectCode: "CS22502",
          subjectName: "Computer Networks",
          facultyId: "M2",
          facultyName: "Faculty 2",
          room: "102",
        },
      ],
      alterations: [
        {
          id: "alt-h1",
          effectiveDate: monday,
          academicYear: "2026-2027",
          semesterNumber: 5,
          batchCodes: ["B25CS"],
          type: "SUBJECT_REPLACEMENT",
          periodCode: "H1",
          revisedSubjectCode: "CS22599",
          revisedSubjectName: "AI Lab Workshop",
          revisedFacultyName: "Dr. Meenakshi",
          isNonTeachingEvent: false,
          reason: "Combined 2-hour AI workshop",
          publishedBy: "MTR01",
          publishedByName: "Mentor",
          publishedAt: "2026-12-14T08:00:00Z",
        },
        {
          id: "alt-h2",
          effectiveDate: monday,
          academicYear: "2026-2027",
          semesterNumber: 5,
          batchCodes: ["B25CS"],
          type: "SUBJECT_REPLACEMENT",
          periodCode: "H2",
          revisedSubjectCode: "CS22599",
          revisedSubjectName: "AI Lab Workshop",
          revisedFacultyName: "Dr. Meenakshi",
          isNonTeachingEvent: false,
          reason: "Combined 2-hour AI workshop",
          publishedBy: "MTR01",
          publishedByName: "Mentor",
          publishedAt: "2026-12-14T08:00:00Z",
        },
      ],
      calendar: {
        sundayHoliday: true,
        saturdayMode: "HOLIDAY",
        holidays: [],
        specialWorkingDays: [],
      },
    });
    expect(multiHourDay.periods.find((p) => p.periodCode === "H1")?.subjectCode).toBe("CS22599");
    expect(multiHourDay.periods.find((p) => p.periodCode === "H2")?.subjectCode).toBe("CS22599");
    expect(multiHourDay.periods.find((p) => p.periodCode === "H1")?.substitutedFacultyName).toBe("Dr. Meenakshi");
  });
});
