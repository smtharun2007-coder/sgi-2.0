import { afterEach, describe, expect, it } from "vitest";
import {
  evaluateStudentAttendanceThresholds,
  generateMonthlyCumulativeAttendanceReport,
  getInstitutionDateParts,
  type AttendanceThresholdAlertState,
} from "./attendanceMonitorRules";
import { loadAnnouncements } from "@/services/announcementStore";
import {
  getMonthlyReportsForViewer,
  resetAttendanceMonitorForTests,
  runCumulativeAttendanceThresholdSweep,
  runMonthlyCumulativeAttendanceReportsJob,
} from "@/services/attendanceMonitorStore";
import { notificationStore } from "@/services/notificationStore";
import { uploadPrivateStorageFile } from "@/services/supabaseStorage";
import type { AttendanceBatchStudent, AttendanceSessionRecord } from "@/types/attendance";

function makeSession(params: {
  id: string;
  date: string;
  periodCode: "H1" | "H2" | "H5";
  periodNumber: number;
  subjectCode: string;
  subjectName: string;
  rollNo: string;
  markStatus: "PRESENT" | "ABSENT" | "OD" | "UNMARKED";
  sessStatus?: "Submitted" | "Cancelled" | "Scheduled";
}): AttendanceSessionRecord {
  const status = params.sessStatus ?? "Submitted";
  return {
    id: params.id,
    batchCode: "11TCS20",
    department: "CSE",
    academicYear: "2026 – 2027",
    semesterNumber: 5,
    date: params.date,
    periodCode: params.periodCode,
    periodNumber: params.periodNumber,
    startTime: params.periodNumber === 5 ? "13:15" : "08:45",
    endTime: params.periodNumber === 5 ? "14:05" : "09:35",
    subjectCode: params.subjectCode,
    subjectName: params.subjectName,
    assignedFacultyName: "Dr. Meenakshi",
    isExtraClass: false,
    isNonTeachingEvent: false,
    status,
    records:
      params.markStatus === "UNMARKED"
        ? {}
        : {
            [params.rollNo]: {
              studentRoll: params.rollNo,
              status: params.markStatus,
              markedBy: "MTR-CSE-014",
              markedAt: `${params.date}T10:00:00Z`,
            },
          },
  };
}

const CATALOG = [
  { code: "CS3501", name: "Distributed Systems", facultyName: "Dr. Meenakshi" },
  { code: "CS3502", name: "Compiler Design", facultyName: "Prof. Karthikeyan" },
];

const STUDENTS: AttendanceBatchStudent[] = [
  {
    rollNo: "22CSE048",
    regNo: "INT22CSE0048",
    name: "Aarav Karthik",
    batchCode: "11TCS20",
    department: "CSE",
    classSection: "CSE-A",
    photoUrl: null,
  },
  {
    rollNo: "22CSE019",
    regNo: "INT22CSE0019",
    name: "Divya Bharathi",
    batchCode: "11TCS20",
    department: "CSE",
    classSection: "CSE-A",
    photoUrl: null,
  },
];

describe("attendanceMonitorRules & cumulative notification system", () => {
  afterEach(() => {
    resetAttendanceMonitorForTests();
    notificationStore.resetForTests();
  });

  it("monitors < 80% overall & < 60% subject independently, deduplicates repeats, and recovers above threshold", () => {
    // Day 1-2: CS3501 ABSENT on H1, CS3502 PRESENT on H1 next day -> Overall 50%, CS3501 0%, CS3502 100%
    const initialSessions: AttendanceSessionRecord[] = [
      makeSession({
        id: "S1",
        date: "2026-11-02",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3501",
        subjectName: "Distributed Systems",
        rollNo: "22CSE048",
        markStatus: "ABSENT",
      }),
      makeSession({
        id: "S2",
        date: "2026-11-03",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3502",
        subjectName: "Compiler Design",
        rollNo: "22CSE048",
        markStatus: "PRESENT",
      }),
      // Cancelled session should be excluded cleanly
      makeSession({
        id: "S-CANCEL",
        date: "2026-11-04",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3501",
        subjectName: "Distributed Systems",
        rollNo: "22CSE048",
        markStatus: "ABSENT",
        sessStatus: "Cancelled",
      }),
    ];

    const firstEval = evaluateStudentAttendanceThresholds({
      studentRoll: "22CSE048",
      semesterNumber: 5,
      hasActiveSemester: true,
      sessions: initialSessions,
      catalog: CATALOG,
      existingStates: [],
    });

    expect(firstEval.newAlerts).toHaveLength(2);
    expect(firstEval.newAlerts.some((a) => a.scope === "OVERALL")).toBe(true);
    expect(
      firstEval.newAlerts.some((a) => a.scope === "SUBJECT" && a.subjectCode === "CS3501")
    ).toBe(true);

    // Repeat evaluation with same unresolved breach -> zero duplicate notifications
    const repeatEval = evaluateStudentAttendanceThresholds({
      studentRoll: "22CSE048",
      semesterNumber: 5,
      hasActiveSemester: true,
      sessions: initialSessions,
      catalog: CATALOG,
      existingStates: firstEval.nextStates,
    });
    expect(repeatEval.newAlerts).toHaveLength(0);

    // Recovery: student attends 4 more CS3501 H1 sessions (Overall = 5/6 = 83.3% >= 80%, CS3501 = 4/5 = 80% >= 60%)
    const recoveredSessions: AttendanceSessionRecord[] = [
      ...initialSessions,
      ...["2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10"].map((d, i) =>
        makeSession({
          id: `REC-${i}`,
          date: d,
          periodCode: "H1",
          periodNumber: 1,
          subjectCode: "CS3501",
          subjectName: "Distributed Systems",
          rollNo: "22CSE048",
          markStatus: "OD", // Approved OD counts Present
        })
      ),
    ];

    const recoveredEval = evaluateStudentAttendanceThresholds({
      studentRoll: "22CSE048",
      semesterNumber: 5,
      hasActiveSemester: true,
      sessions: recoveredSessions,
      catalog: CATALOG,
      existingStates: repeatEval.nextStates,
    });
    expect(recoveredEval.newAlerts).toHaveLength(0);
    expect(recoveredEval.nextStates.every((s: AttendanceThresholdAlertState) => !s.isActiveBreach)).toBe(
      true
    );

    // Drop again below 80% overall after recovery -> triggers a fresh Epoch 2 alert!
    const droppedAgainSessions: AttendanceSessionRecord[] = [
      ...recoveredSessions,
      makeSession({
        id: "DROP-1",
        date: "2026-11-11",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3502",
        subjectName: "Compiler Design",
        rollNo: "22CSE048",
        markStatus: "ABSENT",
      }),
      makeSession({
        id: "DROP-2",
        date: "2026-11-12",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3502",
        subjectName: "Compiler Design",
        rollNo: "22CSE048",
        markStatus: "ABSENT",
      }),
    ];

    const reDropEval = evaluateStudentAttendanceThresholds({
      studentRoll: "22CSE048",
      semesterNumber: 5,
      hasActiveSemester: true,
      sessions: droppedAgainSessions,
      catalog: CATALOG,
      existingStates: recoveredEval.nextStates,
    });
    expect(reDropEval.newAlerts.some((a) => a.scope === "OVERALL" && a.dedupeKey.endsWith(":E2"))).toBe(
      true
    );
  });

  it("generates cumulative private 1st-of-month attendance reports without duplicates or public leaks", () => {
    // Non-1st day of month (Dec 5, 2026 IST) should skip cleanly when requireFirstDayOfMonth=true
    const dec5Ms = Date.parse("2026-12-05T09:00:00+05:30");
    expect(getInstitutionDateParts(dec5Ms).day).toBe(5);
    const skippedRun = runMonthlyCumulativeAttendanceReportsJob({
      students: STUDENTS,
      sessions: [],
      nowMs: dec5Ms,
      requireFirstDayOfMonth: true,
    });
    expect(skippedRun.generated).toHaveLength(0);
    expect(skippedRun.skippedReason).toMatch(/day 1/i);

    // 1st of month (Dec 1, 2026 IST) with cumulative records
    const dec1Ms = Date.parse("2026-12-01T00:05:00+05:30");
    expect(getInstitutionDateParts(dec1Ms).day).toBe(1);

    const cumSessions: AttendanceSessionRecord[] = [
      makeSession({
        id: "M-1",
        date: "2026-08-10",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3501",
        subjectName: "Distributed Systems",
        rollNo: "22CSE048",
        markStatus: "PRESENT",
      }),
      makeSession({
        id: "M-2",
        date: "2026-11-20",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3502",
        subjectName: "Compiler Design",
        rollNo: "22CSE048",
        markStatus: "ABSENT",
      }),
      makeSession({
        id: "M-3",
        date: "2026-08-10",
        periodCode: "H1",
        periodNumber: 1,
        subjectCode: "CS3501",
        subjectName: "Distributed Systems",
        rollNo: "22CSE019",
        markStatus: "PRESENT",
      }),
    ];

    const firstRun = runMonthlyCumulativeAttendanceReportsJob({
      students: STUDENTS,
      sessions: cumSessions,
      catalog: CATALOG,
      activeSemesters: [{ batchNo: "11TCS20", semesterNo: 5, academicYearLabel: "2026 – 2027" }],
      nowMs: dec1Ms,
      requireFirstDayOfMonth: true,
    });
    expect(firstRun.generated).toHaveLength(2);

    const stuAReport = firstRun.generated.find((r) => r.studentRoll === "22CSE048")!;
    expect(stuAReport.totalConducted).toBe(2);
    expect(stuAReport.totalAttended).toBe(1);
    expect(stuAReport.overallPct).toBe(50);
    expect(stuAReport.warnings.length).toBeGreaterThanOrEqual(1);
    expect(stuAReport.isPrivateToStudent).toBe(true);

    // Second run same 1st-of-month cron -> idempotent (0 duplicates!)
    const secondRun = runMonthlyCumulativeAttendanceReportsJob({
      students: STUDENTS,
      sessions: cumSessions,
      catalog: CATALOG,
      activeSemesters: [{ batchNo: "11TCS20", semesterNo: 5, academicYearLabel: "2026 – 2027" }],
      nowMs: dec1Ms + 60_000,
      requireFirstDayOfMonth: true,
    });
    expect(secondRun.generated).toHaveLength(0);

    // Privacy boundary: Student A sees only Student A's report; public announcements do not contain private reports
    const visibleToA = getMonthlyReportsForViewer({ role: "student", identifier: "22CSE048" });
    expect(visibleToA).toHaveLength(1);
    expect(visibleToA[0].studentRoll).toBe("22CSE048");

    expect(
      loadAnnouncements().some((a) => a.title.includes("Monthly Attendance Report"))
    ).toBe(false);

    // Student with NO active semester is skipped cleanly
    const noActive = generateMonthlyCumulativeAttendanceReport({
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      academicYear: "2026 – 2027",
      semesterNumber: 6,
      hasActiveSemester: false,
      sessions: cumSessions,
      catalog: CATALOG,
      existingReports: [],
      nowMs: Date.parse("2027-01-01T00:05:00+05:30"),
      requireFirstDayOfMonth: true,
    });
    expect(noActive).toBeNull();
  });

  it("enforces idempotent notification deduplication, recipient privacy & storage caps", async () => {
    const first = notificationStore.push({
      recipientRole: "student",
      recipientId: "22CSE048",
      notificationType: "Attendance",
      category: "Attendance Alerts",
      title: "Threshold Warning",
      message: "Cumulative overall 75%",
      targetPath: "/attendance",
      dedupeKey: "KEY-22CSE048-1",
    });
    const dup = notificationStore.push({
      recipientRole: "student",
      recipientId: "22CSE048",
      notificationType: "Attendance",
      category: "Attendance Alerts",
      title: "Threshold Warning",
      message: "Cumulative overall 75%",
      targetPath: "/attendance",
      dedupeKey: "KEY-22CSE048-1",
    });
    expect(first).toBe(true);
    expect(dup).toBe(false);

    // Other student cannot read 22CSE048's private notification
    const stuBNotifs = notificationStore.getAll("student", "22CSE019");
    expect(stuBNotifs.some((n) => n.dedupeKey === "KEY-22CSE048-1")).toBe(false);

    // Storage size limit enforcement (Avatar > 2 MB rejected)
    const oversizedAvatar = new File([new Uint8Array(3 * 1024 * 1024)], "big.png", {
      type: "image/png",
    });
    await expect(
      uploadPrivateStorageFile({
        file: oversizedAvatar,
        bucket: "sgi-avatars",
        folderPrefix: "avatars/test",
      })
    ).rejects.toThrow(/2 MB/i);

    // Threshold sweep pushes once into store cleanly
    const sweep = runCumulativeAttendanceThresholdSweep({
      students: [STUDENTS[0]],
      sessions: [
        makeSession({
          id: "SW-1",
          date: "2026-12-02",
          periodCode: "H1",
          periodNumber: 1,
          subjectCode: "CS3501",
          subjectName: "Distributed Systems",
          rollNo: "22CSE048",
          markStatus: "ABSENT",
        }),
      ],
      catalog: CATALOG,
      activeSemesters: [{ batchNo: "11TCS20", semesterNo: 5, academicYearLabel: "2026 – 2027" }],
    });
    expect(sweep.alertsTriggered.length).toBeGreaterThanOrEqual(1);
  });
});
