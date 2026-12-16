import { beforeEach, describe, expect, it } from "vitest";
import {
  ATTENDANCE_AUTO_LOCK_HOURS,
  ATTENDANCE_AUTO_LOCK_MS,
  DEFAULT_ATTENDANCE_TIME_SLOTS,
  EXTRA_ATTENDANCE_TIME_SLOTS,
  OD_ACTIVITY_CATEGORIES,
  OD_ACTIVITY_LEVELS,
  WEEKLY_ATTENDANCE_TIME_SLOTS,
  applyOdProofRetentionCleanup,
  buildLiveWorkingCalendarConfig,
  buildMonthCalendarGrid,
  classifyPeriodHalfDay,
  computeBatchHalfDayReport,
  computeLiveHalfDayStudentAttendance,
  computeStudentSubjectAttendance,
  countWorkingDaysInclusive,
  formatTime12Hour,
  formatTimeRange12Hour,
  getAuthorizedBatchesForUser,
  getOdDeadlineDateIso,
  mapLiveAlterationRow,
  mapLiveWeeklyTimetableRow,
  matchesAttendanceDateFilter,
  resolveDailyTimetable,
  resolveEffectiveAttendanceSessionLock,
  resolveOrganizerType,
  shiftMonthCursor,
  validateOdSupportingDocument,
} from "./attendanceRules";
import {
  attendanceStore,
  resetAttendanceStoreForTests,
} from "@/services/attendanceStore";
import { notificationStore } from "@/services/notificationStore";

describe("SGI 2.0 Attendance Management Module — Rules & Workflows", () => {
  beforeEach(() => {
    resetAttendanceStoreForTests("2026-12-05");
    notificationStore.resetForTests();
  });

  it("enforces strict Mentor-to-batch authorization across multiple mentors & multiple batches", () => {
    const state = attendanceStore.getState();

    const cseBatches = getAuthorizedBatchesForUser(
      state.batches,
      "MTR-CSE-014",
      "mentor"
    );
    expect(cseBatches.map((b) => b.batchCode)).toEqual(["11TCS20", "11TCS21"]);

    const eceBatches = getAuthorizedBatchesForUser(
      state.batches,
      "MTR-ECE-003",
      "mentor"
    );
    expect(eceBatches.map((b) => b.batchCode)).toEqual(["11TEC20"]);

    // Attempting to mark another mentor's batch fails explicitly
    expect(() =>
      attendanceStore.markSessionAttendance({
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        batchCode: "11TEC20",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        date: "2026-12-05",
        periodCode: "H1",
        marksByRoll: { "22ECE012": "PRESENT" },
        mode: "SUBMIT",
      })
    ).toThrow(/Unauthorized/i);
  });

  it("resolves configurable periods (including H8), special working days, holidays & temporary daily alterations", () => {
    const state = attendanceStore.getState();

    // 2026-12-05 (Saturday) is Special Working Day -> Friday timetable with 8th period H8
    const dec05 = resolveDailyTimetable({
      date: "2026-12-05",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      timeSlots: state.timeSlots,
      weeklyTemplate: state.weeklyTemplate,
      alterations: state.alterations,
      calendar: state.calendar,
    });

    expect(dec05.isHoliday).toBe(false);
    expect(dec05.isSpecialWorkingDay).toBe(true);
    expect(dec05.periods.some((p) => p.periodCode === "H8")).toBe(true);
    // H2 has daily faculty substitution
    const h2 = dec05.periods.find((p) => p.periodCode === "H2");
    expect(h2?.substitutedFacultyName).toBe("Dr. Ananya Natarajan");
    // H6 has non-teaching college event
    const h6 = dec05.periods.find((p) => p.periodCode === "H6");
    expect(h6?.isNonTeachingEvent).toBe(true);

    // 2026-12-07 is Planned Holiday -> zero regular sessions and marking blocked
    const dec07 = resolveDailyTimetable({
      date: "2026-12-07",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      timeSlots: state.timeSlots,
      weeklyTemplate: state.weeklyTemplate,
      alterations: state.alterations,
      calendar: state.calendar,
    });
    expect(dec07.isHoliday).toBe(true);
    expect(dec07.periods).toHaveLength(0);

    // Unaffected next Friday (2026-12-11) retains original permanent faculty on H2
    const dec11 = resolveDailyTimetable({
      date: "2026-12-11",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      timeSlots: state.timeSlots,
      weeklyTemplate: state.weeklyTemplate,
      alterations: state.alterations,
      calendar: state.calendar,
    });
    expect(dec11.periods.find((p) => p.periodCode === "H2")?.substitutedFacultyName).toBeUndefined();
  });

  it("blocks unmarked submission, isolates period records, supports Extra Classes, and blocks Cancelled periods", () => {
    // Unmarked students cannot be silently submitted
    expect(() =>
      attendanceStore.markSessionAttendance({
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        batchCode: "11TCS20",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        date: "2026-12-05",
        periodCode: "H1",
        marksByRoll: { "22CSE048": "PRESENT" }, // 22CSE019 & 22CSE031 unmarked
        mode: "SUBMIT",
      })
    ).toThrow(/UNMARKED/i);

    // Valid full-batch submit for H1 keeps H2 separate
    attendanceStore.markSessionAttendance({
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-05",
      periodCode: "H1",
      marksByRoll: {
        "22CSE048": "PRESENT",
        "22CSE019": "ABSENT",
        "22CSE031": "PRESENT",
      },
      mode: "SUBMIT",
    });

    const afterH1 = attendanceStore.getState();
    expect(
      afterH1.sessions.find((s) => s.id === "ATT-11TCS20-5-2026-12-05-H1")?.status
    ).toBe("Submitted");
    expect(
      afterH1.sessions.find((s) => s.id === "ATT-11TCS20-5-2026-12-05-H2")
    ).toBeUndefined();

    // Cancel H3 -> marking H3 fails
    attendanceStore.publishDailyAlteration({
      actorId: "MTR-CSE-014",
      actorIdName: "Dr. Meenakshi Sundaram",
      actorRole: "mentor",
      batchCodes: ["11TCS20"],
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      effectiveDate: "2026-12-05",
      type: "PERIOD_CANCELLED",
      periodCode: "H3",
      reason: "Faculty attending seminar",
    });

    expect(() =>
      attendanceStore.markSessionAttendance({
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        batchCode: "11TCS20",
        academicYear: "2026 – 2027",
        semesterNumber: 5,
        date: "2026-12-05",
        periodCode: "H3",
        marksByRoll: {
          "22CSE048": "PRESENT",
          "22CSE019": "PRESENT",
          "22CSE031": "PRESENT",
        },
        mode: "SUBMIT",
      })
    ).toThrow(/Cancelled/i);

    // Extra teaching class on H7 allows valid session creation & marking
    attendanceStore.publishDailyAlteration({
      actorId: "MTR-CSE-014",
      actorIdName: "Dr. Meenakshi Sundaram",
      actorRole: "mentor",
      batchCodes: ["11TCS20"],
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      effectiveDate: "2026-12-05",
      type: "EXTRA_CLASS",
      periodCode: "H7",
      revisedSubjectCode: "CS3501",
      revisedSubjectName: "Distributed Systems (Extra)",
      revisedFacultyName: "Dr. Meenakshi Sundaram",
      reason: "Exam revision lab",
    });

    const extra = attendanceStore.markSessionAttendance({
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      batchCode: "11TCS20",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date: "2026-12-05",
      periodCode: "H7",
      marksByRoll: {
        "22CSE048": "PRESENT",
        "22CSE019": "PRESENT",
        "22CSE031": "ABSENT",
      },
      mode: "SUBMIT",
    });
    expect(extra.isExtraClass).toBe(true);
    expect(extra.status).toBe("Submitted");
  });

  it("enforces OD eligibility, 3-working-day window excluding holidays, auto ABSENT->OD on approval & 4-day proof expiry", () => {
    const state = attendanceStore.getState();

    // Check holiday exclusion: Dec 04..Dec 08 has Dec 06 (Sun) + Dec 07 (Planned Holiday) -> only 3 working days!
    const workingCount = countWorkingDaysInclusive(
      "2026-12-04",
      "2026-12-08",
      "11TCS20",
      state.calendar
    );
    expect(workingCount).toBe(3);

    // Reject OD if proof document missing
    expect(() =>
      attendanceStore.submitOdApplication({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchCode: "11TCS20",
        type: "OD Request",
        activityLevel: "Outside Institution",
        eventTitle: "HackNext 3.0",
        activityCategory: "Hackathon",
        organizerName: "IIT Madras",
        scopeMode: "INDIVIDUAL_PERIODS",
        dateFrom: "2026-12-04",
        dateTo: "2026-12-04",
        periodCodes: ["H2"],
        hoursLabel: "H2",
        reason: "Attended national hackathon finals.",
        attachmentName: "",
      })
    ).toThrow(/compulsory/i);

    // Reject OD on session already marked PRESENT (2026-12-04 H1)
    expect(() =>
      attendanceStore.submitOdApplication({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchCode: "11TCS20",
        type: "OD Request",
        activityLevel: "Outside Institution",
        eventTitle: "HackNext 3.0",
        activityCategory: "Hackathon",
        organizerName: "IIT Madras",
        scopeMode: "INDIVIDUAL_PERIODS",
        dateFrom: "2026-12-04",
        dateTo: "2026-12-04",
        periodCodes: ["H1"],
        hoursLabel: "H1",
        reason: "Event overlap claim test",
        attachmentName: "permit.pdf",
      })
    ).toThrow("OD application cannot be submitted for a session already marked Present.");

    // Reject OD on unmarked session (2026-12-05 H1 Awaiting Attendance)
    expect(() =>
      attendanceStore.submitOdApplication({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchCode: "11TCS20",
        type: "OD Request",
        activityLevel: "Outside Institution",
        eventTitle: "HackNext 3.0",
        activityCategory: "Hackathon",
        organizerName: "IIT Madras",
        scopeMode: "INDIVIDUAL_PERIODS",
        dateFrom: "2026-12-05",
        dateTo: "2026-12-05",
        periodCodes: ["H1"],
        hoursLabel: "H1",
        reason: "Future/unmarked OD claim",
        attachmentName: "permit.pdf",
      })
    ).toThrow("OD application is unavailable because attendance has not yet been marked for the selected session.");

    // Valid OD for 2026-12-04 H2 (currently ABSENT for 22CSE048) -> Pending leaves ABSENT unchanged
    const createdOd = attendanceStore.submitOdApplication({
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      batchCode: "11TCS20",
      type: "OD Request",
      activityLevel: "Outside Institution",
      eventTitle: "HackNext 3.0",
      activityCategory: "Hackathon",
      organizerName: "IIT Madras",
      venue: "",
      scopeMode: "INDIVIDUAL_PERIODS",
      dateFrom: "2026-12-04",
      dateTo: "2026-12-04",
      periodCodes: ["H2"],
      hoursLabel: "H2",
      reason: "Represented college in inter-university hackathon finals.",
      attachmentName: "hackathon_letter.pdf",
      attachmentUrl: "data:text/plain;base64,ZHVtbXk=",
    });

    // Duplicate/overlapping OD rejected
    expect(() =>
      attendanceStore.submitOdApplication({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchCode: "11TCS20",
        type: "OD Request",
        activityLevel: "Outside Institution",
        eventTitle: "HackNext 3.0",
        activityCategory: "Hackathon",
        organizerName: "IIT Madras",
        scopeMode: "INDIVIDUAL_PERIODS",
        dateFrom: "2026-12-04",
        dateTo: "2026-12-04",
        periodCodes: ["H2"],
        hoursLabel: "H2",
        reason: "Duplicate claim",
        attachmentName: "dup.pdf",
      })
    ).toThrow(/Duplicate or overlapping/i);

    expect(
      attendanceStore.getState().sessions.find((s) => s.id === "ATT-11TCS20-5-2026-12-04-H2")
        ?.records["22CSE048"].status
    ).toBe("ABSENT");

    // Mentor approves OD -> automatically flips 2026-12-04 H2 ABSENT -> OD & preserves audit trail
    attendanceStore.decideOdApplication({
      odRequestId: createdOd.id,
      decision: "APPROVED",
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      remarks: "Verified participation letter.",
    });

    const updatedState = attendanceStore.getState();
    const updatedMark = updatedState.sessions.find(
      (s) => s.id === "ATT-11TCS20-5-2026-12-04-H2"
    )?.records["22CSE048"];
    expect(updatedMark?.status).toBe("OD");
    expect(updatedMark?.odRequestId).toBe(createdOd.id);
    expect(
      updatedState.auditLogs.some(
        (a) => a.action === "OD_APPROVED_APPLIED" && a.odRequestId === createdOd.id
      )
    ).toBe(true);

    // 4-day post-approval proof auto-cleanup purges file binary while preserving remarks & filename
    const fiveDaysLaterMs = Date.now() + 5 * 86400 * 1000;
    const cleanup = applyOdProofRetentionCleanup(
      updatedState.odRequests,
      fiveDaysLaterMs
    );
    expect(cleanup.purgedIds).toContain(createdOd.id);
    const cleanedOd = cleanup.cleaned.find((o) => o.id === createdOd.id);
    expect(cleanedOd?.attachmentUrl).toBeNull();
    expect(cleanedOd?.proofDeletedAt).toBeDefined();
    expect(cleanedOd?.mentorRemarks).toBe("Verified participation letter.");
  });

  it("computes Student percentages counting OD as Present and enforces Admin reopen + correction audit governance", () => {
    const state = attendanceStore.getState();
    const batchCatalog = state.subjectCatalog.filter((c) => c.batchCode === "11TCS20");
    const stats = computeStudentSubjectAttendance(
      state.sessions.filter((s) => s.batchCode === "11TCS20"),
      "22CSE048",
      batchCatalog,
      {
        timeSlots: state.timeSlots,
        calendar: state.calendar,
        batchCode: "11TCS20",
      }
    );
    // Preserved raw period records (7 completed periods: 5 Present, 1 OD, 1 Absent -> 85.7%)
    expect(stats.rawPeriods.conducted).toBe(7);
    expect(stats.rawPeriods.present).toBe(5);
    expect(stats.rawPeriods.od).toBe(1);
    expect(stats.rawPeriods.absent).toBe(1);
    expect(stats.rawPeriods.percentage).toBe(85.7);

    // Half-day units (5 half-day sessions: 4 Morning PRESENT [H1=P], 1 Afternoon OD [H5=OD] -> 5/5 = 100%)
    expect(stats.conducted).toBe(5);
    expect(stats.present).toBe(4);
    expect(stats.od).toBe(1);
    expect(stats.absent).toBe(0);
    expect(stats.overallPct).toBe(100);

    // 22CSE031 on 2026-12-04 has H1=ABSENT while H2 & H3 raw=PRESENT -> whole Dec 04 Morning counts ABSENT!
    const rohanStats = computeStudentSubjectAttendance(
      state.sessions.filter((s) => s.batchCode === "11TCS20"),
      "22CSE031",
      batchCatalog,
      {
        timeSlots: state.timeSlots,
        calendar: state.calendar,
        batchCode: "11TCS20",
      }
    );
    expect(rohanStats.conducted).toBe(5);
    expect(rohanStats.present).toBe(2);
    expect(rohanStats.absent).toBe(3);
    expect(rohanStats.overallPct).toBe(40);
    // Raw periods preserved: 4 Present out of 7
    expect(rohanStats.rawPeriods.present).toBe(4);
    expect(rohanStats.rawPeriods.conducted).toBe(7);

    // Non-admin cannot reopen closed session
    expect(() =>
      attendanceStore.setSessionLockAdmin({
        sessionId: "ATT-11TCS20-5-2026-12-01-H1",
        targetStatus: "Submitted",
        adminId: "MTR-CSE-014",
        actorRole: "mentor",
        reason: "Unauthorized test",
      })
    ).toThrow(/Only an authorized Admin/i);

    // Admin approves correction ACR-101 (22CSE031 ABSENT -> PRESENT on Closed session 2026-12-01 H1)
    attendanceStore.decideCorrectionAdmin({
      correctionId: "ACR-101",
      decision: "APPROVED",
      adminId: "ADMIN-001",
      actorRole: "admin",
      remarks: "Department office verified late slip.",
    });

    const afterCorr = attendanceStore.getState();
    expect(
      afterCorr.sessions.find((s) => s.id === "ATT-11TCS20-5-2026-12-01-H1")
        ?.records["22CSE031"].status
    ).toBe("PRESENT");
    expect(
      afterCorr.auditLogs.some((l) => l.action === "CORRECTION_APPLIED")
    ).toBe(true);
  });

  it("validates activity levels, 13 categories + Other custom category, organizer mapping, file checks & deadline calculation", () => {
    const state = attendanceStore.getState();

    expect(OD_ACTIVITY_LEVELS).toEqual([
      "Institution Level",
      "Department Level",
      "Outside Institution",
    ]);
    expect(OD_ACTIVITY_CATEGORIES).toHaveLength(13);
    expect(OD_ACTIVITY_CATEGORIES).toContain("Other");

    expect(resolveOrganizerType("Institution Level")).toBe("Institution");
    expect(resolveOrganizerType("Department Level")).toBe("Department");
    expect(resolveOrganizerType("Outside Institution")).toBe("External Organization");

    // 2026-12-04 (Fri) -> Day 1 = Fri Dec 04, Day 2 = Sat Dec 05 (working 1st Sat), Sun Dec 06 off, Mon Dec 07 holiday, Day 3 = Tue Dec 08
    expect(getOdDeadlineDateIso("2026-12-04", "11TCS20", state.calendar)).toBe("2026-12-08");

    // Supporting file validation (PDF/JPG/PNG <= 5 MB)
    expect(() =>
      validateOdSupportingDocument("proof.pdf", "application/pdf", 1024 * 500)
    ).not.toThrow();
    expect(() =>
      validateOdSupportingDocument("script.exe", "application/x-msdownload", 1024)
    ).toThrow(/PDF, JPG, or PNG/i);
    expect(() =>
      validateOdSupportingDocument("huge.png", "image/png", 6 * 1024 * 1024)
    ).toThrow(/5 MB/i);

    // Other category requires mandatory customCategory
    expect(() =>
      attendanceStore.submitOdApplication({
        studentRoll: "22CSE048",
        studentName: "Aarav Karthik",
        batchCode: "11TCS20",
        type: "OD Request",
        activityLevel: "Department Level",
        eventTitle: "AI Colloquium",
        activityCategory: "Other",
        customCategory: "",
        organizerName: "Department of CSE",
        scopeMode: "INDIVIDUAL_PERIODS",
        dateFrom: "2026-12-04",
        dateTo: "2026-12-04",
        periodCodes: ["H2"],
        hoursLabel: "H2",
        reason: "Coordinated department AI event.",
        attachmentName: "dept_proof.jpg",
      })
    ).toThrow(/custom activity category/i);
  });

  it("enforces Mentor modification diff review, mandatory remarks, controlled cancellation corrections, and cross-role notifications", () => {
    const createdOd = attendanceStore.submitOdApplication({
      studentRoll: "22CSE048",
      studentName: "Aarav Karthik",
      batchCode: "11TCS20",
      type: "OD Request",
      activityLevel: "Department Level",
      eventTitle: "Tech Talk Draft",
      activityCategory: "Seminar",
      organizerName: "CSE Department",
      scopeMode: "INDIVIDUAL_PERIODS",
      dateFrom: "2026-12-04",
      dateTo: "2026-12-04",
      periodCodes: ["H2"],
      hoursLabel: "H2",
      reason: "Initial draft reason.",
      attachmentName: "proof_v1.png",
      attachmentUrl: "data:image/png;base64,iVBOR",
    });

    // Assigned Mentor notified on submission
    const mentorNotifsAfterSubmit = notificationStore.getAll("mentor", "MTR-CSE-014");
    expect(
      mentorNotifsAfterSubmit.some((n) => n.title.includes(createdOd.id))
    ).toBe(true);

    // Unauthorized Mentor blocked from approving 11TCS20 OD
    expect(() =>
      attendanceStore.decideOdApplication({
        odRequestId: createdOd.id,
        decision: "APPROVED",
        actorId: "MTR-ECE-007",
        actorRole: "mentor",
        remarks: "Unauthorized mentor",
      })
    ).toThrow(/unauthorized/i);

    // Mandatory remarks enforced on approval as well as rejection
    expect(() =>
      attendanceStore.decideOdApplication({
        odRequestId: createdOd.id,
        decision: "APPROVED",
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        remarks: "   ",
      })
    ).toThrow(/mandatory/i);

    // Student requests modification with side-by-side field diff & replacement proof
    attendanceStore.requestOdModification({
      odRequestId: createdOd.id,
      studentRoll: "22CSE048",
      reason: "Corrected event title and uploaded signed certificate.",
      requestedChanges: {
        eventTitle: "National AI Seminar",
        venue: "Main Auditorium",
        attachmentName: "signed_cert.pdf",
        attachmentUrl: "data:application/pdf;base64,JVBERi0x",
      },
    });

    const withMod = attendanceStore
      .getState()
      .odRequests.find((o) => o.id === createdOd.id)!;
    expect(withMod.modificationRequests).toHaveLength(1);
    expect(withMod.modificationRequests[0].originalValues?.eventTitle).toBe("Tech Talk Draft");
    expect(withMod.modificationRequests[0].requestedChanges?.eventTitle).toBe(
      "National AI Seminar"
    );

    // Mentor approves modification with mandatory remarks
    attendanceStore.decideOdModification({
      odRequestId: createdOd.id,
      modId: withMod.modificationRequests[0].id,
      decision: "APPROVED",
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      remarks: "Verified revised title and signed PDF.",
    });

    const afterMod = attendanceStore
      .getState()
      .odRequests.find((o) => o.id === createdOd.id)!;
    expect(afterMod.eventTitle).toBe("National AI Seminar");
    expect(afterMod.venue).toBe("Main Auditorium");
    expect(afterMod.attachmentName).toBe("signed_cert.pdf");

    // Mentor approves OD -> attendance becomes OD & student notified
    attendanceStore.decideOdApplication({
      odRequestId: createdOd.id,
      decision: "APPROVED",
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      remarks: "Approved post modification.",
    });

    const studentNotifs = notificationStore.getAll("student", "22CSE048");
    expect(
      studentNotifs.some(
        (n) => n.title.includes("APPROVED") && n.title.includes(createdOd.id)
      )
    ).toBe(true);

    // Students cannot cancel OD applications directly
    expect(() =>
      attendanceStore.cancelOrDeleteOdApplication({
        odRequestId: createdOd.id,
        actorId: "22CSE048",
        actorRole: "student",
        reason: "Trying to cancel",
      })
    ).toThrow(/Students cannot directly cancel or delete/i);

    // Authorized Admin cancels approved OD -> preserves audit & initiates PENDING attendance correction
    attendanceStore.cancelOrDeleteOdApplication({
      odRequestId: createdOd.id,
      actorId: "ADMIN-001",
      actorRole: "admin",
      reason: "Certificate revoked during audit check.",
    });

    const afterCancel = attendanceStore.getState();
    const cancelledOd = afterCancel.odRequests.find((o) => o.id === createdOd.id)!;
    expect(cancelledOd.status).toBe("CANCELLED");
    expect(cancelledOd.cancellationRecord?.initiatedCorrectionIds?.length).toBe(1);
    expect(
      afterCancel.corrections.some(
        (c) =>
          c.id === cancelledOd.cancellationRecord?.initiatedCorrectionIds?.[0] &&
          c.previousStatus === "OD" &&
          c.requestedStatus === "ABSENT" &&
          c.status === "PENDING"
      )
    ).toBe(true);
  });

  it("applies Morning (H1) and Afternoon (H5+) half-day rules across overall and subject-wise attendance, >7 periods, holidays, cancellations & Mentor/Admin reports without overwriting raw records", () => {
    const state = attendanceStore.getState();
    const customSlots = [
      { periodNumber: 1, periodCode: "H1", startTime: "08:45", endTime: "09:35" },
      { periodNumber: 2, periodCode: "H2", startTime: "09:35", endTime: "10:25" },
      { periodNumber: 3, periodCode: "H3", startTime: "10:40", endTime: "11:30" },
      { periodNumber: 4, periodCode: "H4", startTime: "11:30", endTime: "12:25" },
      { periodNumber: 5, periodCode: "H5", startTime: "13:25", endTime: "14:15" },
      { periodNumber: 6, periodCode: "H6", startTime: "14:15", endTime: "15:05" },
      { periodNumber: 7, periodCode: "H7", startTime: "15:05", endTime: "15:55" },
      { periodNumber: 8, periodCode: "H8", startTime: "15:55", endTime: "16:45" },
    ];

    expect(classifyPeriodHalfDay(customSlots[3], customSlots)).toBe("MORNING");
    expect(classifyPeriodHalfDay(customSlots[4], customSlots)).toBe("AFTERNOON");
    expect(classifyPeriodHalfDay(customSlots[7], customSlots)).toBe("AFTERNOON");

    const mkSession = (
      date: string,
      periodNumber: number,
      subjectCode: string,
      status: "Submitted" | "Cancelled" | "Awaiting Attendance",
      stuStatus: "PRESENT" | "ABSENT" | "OD" | "UNMARKED"
    ) => ({
      id: `TEST-B1-5-${date}-H${periodNumber}`,
      batchCode: "11TCS20",
      department: "CSE",
      academicYear: "2026 – 2027",
      semesterNumber: 5,
      date,
      periodCode: `H${periodNumber}`,
      periodNumber,
      startTime: customSlots[periodNumber - 1].startTime,
      endTime: customSlots[periodNumber - 1].endTime,
      subjectCode,
      subjectName: subjectCode,
      assignedFacultyName: "Faculty",
      isExtraClass: false,
      isNonTeachingEvent: false,
      status,
      records: {
        "22CSE048": {
          studentRoll: "22CSE048",
          status: stuStatus,
          markedBy: "MTR-CSE-014",
          markedAt: `${date}T10:00:00Z`,
        },
      },
    });

    const catalog = [
      { code: "SUBA", name: "Subject A", facultyName: "Prof A" },
      { code: "SUBB", name: "Subject B", facultyName: "Prof B" },
      { code: "SUBC", name: "Subject C", facultyName: "Prof C" },
      { code: "SUBD", name: "Subject D", facultyName: "Prof D" },
    ];

    // Working day 2026-12-08:
    // Morning: H1 (SUBA) = ABSENT -> H2 (SUBB) raw=PRESENT, H3 (SUBC) raw=PRESENT, H4 (SUBD) CANCELLED!
    // Afternoon: H5 (SUBB) = OD -> H6 (SUBC) raw=ABSENT, H8 (SUBD, >7th period!) raw=ABSENT!
    // Holiday day 2026-12-07 (holiday in calendar): must be excluded completely even if submitted!
    // Unmarked morning 2026-12-09 H1 Awaiting Attendance + H2 Submitted: excluded until H1 marking completes!
    const testSessions = [
      mkSession("2026-12-08", 1, "SUBA", "Submitted", "ABSENT"),
      mkSession("2026-12-08", 2, "SUBB", "Submitted", "PRESENT"),
      mkSession("2026-12-08", 3, "SUBC", "Submitted", "PRESENT"),
      mkSession("2026-12-08", 4, "SUBD", "Cancelled", "ABSENT"),
      mkSession("2026-12-08", 5, "SUBB", "Submitted", "OD"),
      mkSession("2026-12-08", 6, "SUBC", "Submitted", "ABSENT"),
      mkSession("2026-12-08", 8, "SUBD", "Submitted", "ABSENT"),
      mkSession("2026-12-07", 1, "SUBA", "Submitted", "PRESENT"),
      mkSession("2026-12-09", 1, "SUBA", "Awaiting Attendance", "UNMARKED"),
      mkSession("2026-12-09", 2, "SUBB", "Submitted", "PRESENT"),
    ];

    const res = computeStudentSubjectAttendance(testSessions, "22CSE048", catalog, {
      timeSlots: customSlots,
      calendar: state.calendar,
      batchCode: "11TCS20",
    });

    // Overall Half-Day denominator = 2 units (Dec 08 Morning = ABSENT via H1, Dec 08 Afternoon = OD via H5)
    // Holiday (Dec 07), Cancelled H4, and Unmarked Dec 09 Morning (H1 awaiting!) excluded cleanly!
    expect(res.conducted).toBe(2);
    expect(res.absent).toBe(1);
    expect(res.od).toBe(1);
    expect(res.present).toBe(0);
    expect(res.overallPct).toBe(50);

    // Raw period records remain completely unmutated & strictly separated (3 raw present + 1 OD + 3 raw absent = 7)
    expect(testSessions[1].records["22CSE048"].status).toBe("PRESENT");
    expect(testSessions[5].records["22CSE048"].status).toBe("ABSENT");
    expect(testSessions[6].records["22CSE048"].status).toBe("ABSENT");
    expect(res.rawPeriods.conducted).toBe(7);

    // Subject-wise percentages apply Morning(ABSENT) to H1/H2/H3 & Afternoon(OD=Present) to H5/H6/H8!
    const subA = res.subjects.find((s) => s.code === "SUBA")!;
    const subB = res.subjects.find((s) => s.code === "SUBB")!;
    const subC = res.subjects.find((s) => s.code === "SUBC")!;
    const subD = res.subjects.find((s) => s.code === "SUBD")!;

    expect(subA.conducted).toBe(1);
    expect(subA.percentage).toBe(0); // H1 Dec 08 ABSENT (Dec 07 holiday excluded, Dec 09 unmarked H1 excluded)

    // H2 on Dec 09 has unmarked H1 anchor -> skipped; Dec 08 H2=AM(ABSENT) + H5=PM(OD) => 2 conducted (50%)
    expect(subB.conducted).toBe(2);
    expect(subB.absent).toBe(1);
    expect(subB.od).toBe(1);
    expect(subB.percentage).toBe(50);

    expect(subC.conducted).toBe(2); // H3(AM=ABSENT) + H6(PM=OD via H5) => 50%
    expect(subC.percentage).toBe(50);

    expect(subD.conducted).toBe(1); // H4 Cancelled excluded! H8 (8th period >7) inherits PM=OD via H5 => 100%!
    expect(subD.od).toBe(1);
    expect(subD.percentage).toBe(100);

    // Batch/Admin/Mentor unified report uses the exact same half-day engine consistently
    const batchReport = computeBatchHalfDayReport({
      batchCode: "11TCS20",
      students: state.students.filter((s) => s.rollNo === "22CSE048"),
      sessions: testSessions,
      catalog,
      timeSlots: customSlots,
      calendar: state.calendar,
    });
    expect(batchReport.conductedHalfDayUnits).toBe(2);
    expect(batchReport.effectivePresentUnits).toBe(1);
    expect(batchReport.odUnits).toBe(1);
    expect(batchReport.avgPct).toBe(50);
  });

  it("enforces 14-hour auto-lock deadline, immediate lock override, and Admin-only unlock window calculation", () => {
    expect(ATTENDANCE_AUTO_LOCK_HOURS).toBe(14);
    expect(ATTENDANCE_AUTO_LOCK_MS).toBe(14 * 60 * 60 * 1000);

    const markedAt = Date.parse("2026-12-16T08:00:00.000Z");
    const autoLockAt = new Date(markedAt + ATTENDANCE_AUTO_LOCK_MS).toISOString();

    // 1. Before 14 hours: unlocked with accurate countdown
    const after4h = resolveEffectiveAttendanceSessionLock(
      { locked: false, autoLockAt },
      markedAt + 4 * 60 * 60 * 1000
    );
    expect(after4h.effectiveLocked).toBe(false);
    expect(after4h.autoLockedExpired).toBe(false);
    expect(after4h.lockLabel).toBe("Auto-locks in 10h 0m");

    // 2. At / after 14 hours: automatically locked even before DB sweep
    const at14h = resolveEffectiveAttendanceSessionLock(
      { locked: false, autoLockAt },
      markedAt + ATTENDANCE_AUTO_LOCK_MS
    );
    expect(at14h.effectiveLocked).toBe(true);
    expect(at14h.autoLockedExpired).toBe(true);
    expect(at14h.lockLabel).toMatch(/Auto-locked/i);

    // 3. Immediate lock (`locked = true`): locked regardless of autoLockAt
    const immediateLock = resolveEffectiveAttendanceSessionLock(
      { locked: true, autoLockAt },
      markedAt + 60_000
    );
    expect(immediateLock.effectiveLocked).toBe(true);
    expect(immediateLock.autoLockedExpired).toBe(false);
    expect(immediateLock.lockLabel).toMatch(/Admin unlock required/i);
  });

  it("maps live Supabase timetable, alteration, and calendar rows cleanly into resolveDailyTimetable", () => {
    const slot = mapLiveWeeklyTimetableRow({
      id: "tt-1",
      batch_no: "2025-2029",
      academic_year: "2026-2027",
      semester_no: 3,
      day_of_week: "Wed",
      period_code: "H1",
      subject_code: "CS3301",
      subject_name: "Data Structures",
      faculty_name: "Dr. Meenakshi",
      room: "CSE-204",
      created_by: "MTR-CSE-014",
    });

    const alt = mapLiveAlterationRow({
      id: "alt-1",
      effective_date: "2026-12-16",
      academic_year: "2026-2027",
      semester_no: 3,
      batch_no: "2025-2029",
      alteration_type: "FACULTY_SUBSTITUTION",
      period_code: "H1",
      revised_faculty_name: "Prof. Karthik",
      reason: "Faculty OD duty",
      published_by: "MTR-CSE-014",
      published_by_name: "Dr. Meenakshi",
      created_at: "2026-12-16T02:00:00Z",
    });

    const cal = buildLiveWorkingCalendarConfig(
      [
        {
          id: "cal-1",
          rule_kind: "HOLIDAY",
          rule_date: "2026-12-25",
          name_reason: "Christmas Holiday",
          holiday_type: "PLANNED_HOLIDAY",
          batch_no: null,
        },
      ],
      { sundayHoliday: true, saturdayMode: "HOLIDAY" }
    );

    const wedSchedule = resolveDailyTimetable({
      date: "2026-12-16",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [slot],
      alterations: [alt],
      calendar: cal,
    });
    expect(wedSchedule.isHoliday).toBe(false);
    expect(wedSchedule.periods).toHaveLength(1);
    expect(wedSchedule.periods[0].substitutedFacultyName).toBe("Prof. Karthik");

    const holidaySchedule = resolveDailyTimetable({
      date: "2026-12-25",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [slot],
      alterations: [alt],
      calendar: cal,
    });
    expect(holidaySchedule.isHoliday).toBe(true);
    expect(holidaySchedule.periods).toHaveLength(0);
  });

  it("supports H1-H7 Mon-Sat weekly defaults, date-only H8-H10 extra hours, and one-off Sunday timetables", () => {
    expect(WEEKLY_ATTENDANCE_TIME_SLOTS.map((t) => t.periodCode)).toEqual([
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "H7",
    ]);
    expect(EXTRA_ATTENDANCE_TIME_SLOTS.map((t) => t.periodCode)).toEqual([
      "H8",
      "H9",
      "H10",
    ]);

    const cal = buildLiveWorkingCalendarConfig([]);
    expect(cal.saturdayMode).toBe("WORKING");
    expect(cal.sundayHoliday).toBe(true);

    const satSlot = mapLiveWeeklyTimetableRow({
      id: "tt-sat-1",
      batch_no: "2025-2029",
      academic_year: "2026-2027",
      semester_no: 3,
      day_of_week: "Sat",
      period_no: 1,
      period_code: "H1",
      subject_code: "CS3301",
      subject_name: "Data Structures",
      faculty_name: "Dr. Meenakshi",
      room: "CSE-204",
    });

    const wedSlot = mapLiveWeeklyTimetableRow({
      id: "tt-wed-1",
      batch_no: "2025-2029",
      academic_year: "2026-2027",
      semester_no: 3,
      day_of_week: "Wed",
      period_no: 1,
      period_code: "H1",
      subject_code: "CS3301",
      subject_name: "Data Structures",
      faculty_name: "Dr. Meenakshi",
      room: "CSE-204",
    });

    // Extra H8 class on Wednesday Dec 16 only
    const extraH8Wed = mapLiveAlterationRow({
      id: "alt-h8",
      effective_date: "2026-12-16",
      academic_year: "2026-2027",
      semester_no: 3,
      batch_no: "2025-2029",
      alteration_type: "EXTRA_CLASS",
      period_code: "H8",
      revised_subject_code: "ATT301",
      revised_subject_name: "Placement Training",
      revised_faculty_name: "Dr. Meenakshi",
      reason: "Extra hour after H7 on Dec 16",
    });

    // One-off Sunday schedule for Sun Dec 20 only
    const sundayH1 = mapLiveAlterationRow({
      id: "alt-sun-1",
      effective_date: "2026-12-20",
      academic_year: "2026-2027",
      semester_no: 3,
      batch_no: "2025-2029",
      alteration_type: "EXTRA_CLASS",
      period_code: "H1",
      revised_subject_code: "CS3301",
      revised_subject_name: "Data Structures",
      revised_faculty_name: "Dr. Meenakshi",
      reason: "Sunday special class",
    });

    // Saturday Dec 19 resolves Sat weekly H1
    const satDec19 = resolveDailyTimetable({
      date: "2026-12-19",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [wedSlot, satSlot],
      alterations: [extraH8Wed, sundayH1],
      calendar: cal,
    });
    expect(satDec19.isHoliday).toBe(false);
    expect(satDec19.periods.map((p) => p.periodCode)).toEqual(["H1"]);

    // Wednesday Dec 16 gets H1 + extra H8; next Wednesday Dec 23 reverts to H1 only!
    const wedDec16 = resolveDailyTimetable({
      date: "2026-12-16",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [wedSlot, satSlot],
      alterations: [extraH8Wed, sundayH1],
      calendar: cal,
    });
    expect(wedDec16.periods.map((p) => p.periodCode)).toEqual(["H1", "H8"]);

    const wedDec23 = resolveDailyTimetable({
      date: "2026-12-23",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [wedSlot, satSlot],
      alterations: [extraH8Wed, sundayH1],
      calendar: cal,
    });
    expect(wedDec23.periods.map((p) => p.periodCode)).toEqual(["H1"]);

    // Sunday Dec 20 renders one-off H1; next Sunday Dec 27 reverts to Sunday holiday!
    const sunDec20 = resolveDailyTimetable({
      date: "2026-12-20",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [wedSlot, satSlot],
      alterations: [extraH8Wed, sundayH1],
      calendar: cal,
    });
    expect(sunDec20.isHoliday).toBe(false);
    expect(sunDec20.periods.map((p) => p.periodCode)).toEqual(["H1"]);

    const sunDec27 = resolveDailyTimetable({
      date: "2026-12-27",
      batchCode: "2025-2029",
      academicYear: "2026-2027",
      semesterNumber: 3,
      timeSlots: DEFAULT_ATTENDANCE_TIME_SLOTS,
      weeklyTemplate: [wedSlot, satSlot],
      alterations: [extraH8Wed, sundayH1],
      calendar: cal,
    });
    expect(sunDec27.isHoliday).toBe(true);
    expect(sunDec27.periods).toHaveLength(0);
  });

  it("enforces exact H1-H7 timings (08:45..16:15) and calculates live Morning (AM_H1) & Afternoon (PM_H5) half-day attendance without AM_OTHER/PM_OTHER overwriting", () => {
    expect(WEEKLY_ATTENDANCE_TIME_SLOTS.map((s) => `${s.periodCode}:${s.startTime}-${s.endTime}`)).toEqual([
      "H1:08:45-09:35",
      "H2:09:35-10:25",
      "H3:10:45-11:35",
      "H4:11:35-12:25",
      "H5:13:25-14:15",
      "H6:14:15-15:05",
      "H7:15:25-16:15",
    ]);
    expect(EXTRA_ATTENDANCE_TIME_SLOTS[0]).toMatchObject({
      periodCode: "H8",
      startTime: "16:15",
      endTime: "17:05",
    });

    const result = computeLiveHalfDayStudentAttendance({
      sessions: [
        // Day 1 Morning: H1 ABSENT, H2 & H3 PRESENT (Morning anchor H1=ABSENT must win over AM_OTHER!)
        { id: "d1-h1", session_date: "2026-12-10", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS3501", status: "CONDUCTED" },
        { id: "d1-h2", session_date: "2026-12-10", period_no: 2, half_day_slot: "AM_OTHER", subject_code: "CS3502", status: "CONDUCTED" },
        { id: "d1-h3", session_date: "2026-12-10", period_no: 3, half_day_slot: "AM_OTHER", subject_code: "CS3501", status: "CONDUCTED" },
        // Day 1 Afternoon: H5 OD, H8 Extra ABSENT (Afternoon anchor H5=OD must win over PM_OTHER!)
        { id: "d1-h5", session_date: "2026-12-10", period_no: 5, half_day_slot: "PM_H5", subject_code: "CS3503", status: "CONDUCTED" },
        { id: "d1-h8", session_date: "2026-12-10", period_no: 8, half_day_slot: "PM_OTHER", subject_code: "CS3502", status: "CONDUCTED" },
        // Day 2 Morning only: H1 PRESENT
        { id: "d2-h1", session_date: "2026-12-11", period_no: 1, half_day_slot: "AM_H1", subject_code: "CS3501", status: "CONDUCTED" },
      ],
      records: [
        { session_id: "d1-h1", mark_status: "ABSENT" },
        { session_id: "d1-h2", mark_status: "PRESENT" },
        { session_id: "d1-h3", mark_status: "PRESENT" },
        { session_id: "d1-h5", mark_status: "OD" },
        { session_id: "d1-h8", mark_status: "ABSENT" },
        { session_id: "d2-h1", mark_status: "PRESENT" },
      ],
      subjectNamesByCode: {
        CS3501: "Distributed Systems",
        CS3502: "Compiler Design",
        CS3503: "Machine Learning",
      },
    });

    // 3 half-days total: d1-AM (ABSENT), d1-PM (OD), d2-AM (PRESENT) -> 2/3 = 66.7%
    expect(result.halfDayConducted).toBe(3);
    expect(result.halfDayAttended).toBe(2);
    expect(result.morningUnits).toBe(2);
    expect(result.morningPresentOrOd).toBe(1);
    expect(result.afternoonUnits).toBe(1);
    expect(result.afternoonPresentOrOd).toBe(1);
    expect(result.overallHalfDayPct).toBe(66.7);

    // Daily record anchors must NOT be overwritten by AM_OTHER / PM_OTHER
    const day1 = result.dailyRecords.find((d) => d.date === "2026-12-10");
    expect(day1?.am).toBe("ABSENT");
    expect(day1?.pm).toBe("OD");

    // Subject propagation follows half-day anchor rules
    const cs3501 = result.subjects.find((s) => s.code === "CS3501");
    expect(cs3501).toMatchObject({ conducted: 3, present: 1, absent: 2, odApproved: 0, pct: 33.3 });
    const cs3502 = result.subjects.find((s) => s.code === "CS3502");
    expect(cs3502).toMatchObject({ conducted: 2, present: 0, absent: 1, odApproved: 1, pct: 50 });
    const cs3503 = result.subjects.find((s) => s.code === "CS3503");
    expect(cs3503).toMatchObject({ conducted: 1, present: 0, absent: 0, odApproved: 1, pct: 100 });

    // 12-hour AM/PM display formatting
    expect(formatTime12Hour("00:05")).toBe("12:05 AM");
    expect(formatTime12Hour("08:45")).toBe("08:45 AM");
    expect(formatTime12Hour("12:25")).toBe("12:25 PM");
    expect(formatTime12Hour("13:25")).toBe("01:25 PM");
    expect(formatTime12Hour("16:15")).toBe("04:15 PM");
    expect(formatTimeRange12Hour("13:25", "14:15")).toBe("01:25 PM – 02:15 PM");
    expect(formatTimeRange12Hour("15:25", "16:15")).toBe("03:25 PM – 04:15 PM");
  });

  it("supports single-date, multi-date, and date-range filters without unbounded all-dates loading plus Mon-Sun grid", () => {
    const sampleDates = ["2026-12-08", "2026-12-10", "2026-12-12", "2026-12-16"];

    expect(sampleDates.filter((d) => matchesAttendanceDateFilter(d, { mode: "single", singleDate: "" }))).toEqual([]);
    expect(sampleDates.filter((d) => matchesAttendanceDateFilter(d, { mode: "multiple", multipleDates: [] }))).toEqual([]);
    expect(
      sampleDates.filter((d) =>
        matchesAttendanceDateFilter(d, { mode: "single", singleDate: "2026-12-10" })
      )
    ).toEqual(["2026-12-10"]);
    expect(
      sampleDates.filter((d) =>
        matchesAttendanceDateFilter(d, {
          mode: "multiple",
          multipleDates: ["2026-12-08", "2026-12-16"],
        })
      )
    ).toEqual(["2026-12-08", "2026-12-16"]);
    expect(
      sampleDates.filter((d) =>
        matchesAttendanceDateFilter(d, {
          mode: "range",
          rangeStart: "2026-12-12",
          rangeEnd: "2026-12-09",
        })
      )
    ).toEqual(["2026-12-10", "2026-12-12"]);

    const decGrid = buildMonthCalendarGrid("2026-12");
    expect(decGrid.length % 7).toBe(0);
    expect(decGrid[0].dayOfWeek).toBe("Mon");
    expect(decGrid[decGrid.length - 1].dayOfWeek).toBe("Sun");
    expect(decGrid.filter((c) => c.inMonth)).toHaveLength(31);
    expect(shiftMonthCursor("2026-12", 1)).toBe("2027-01");
    expect(shiftMonthCursor("2026-01", -1)).toBe("2025-12");
  });
});
