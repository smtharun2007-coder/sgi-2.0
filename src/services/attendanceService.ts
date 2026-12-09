import {
  computeStudentSubjectAttendance,
  getAuthorizedBatchesForUser,
  resolveDailyTimetable,
} from "@/domain/attendanceRules";
import { attendanceStore } from "@/services/attendanceStore";
import type { AttendanceBatchStudent, BatchAssignment } from "@/types/attendance";

/**
 * @deprecated Legacy preview-only repository boundary backed by client `attendanceStore`.
 * Retained solely for static/mock preview compatibility; never invoked by live Supabase pages.
 */
export const attendanceService = {
  async fetchStudentAttendanceBundle(studentRoll: string, batchCode?: string) {
    const state = attendanceStore.getState();
    const stu =
      state.students.find((s) => s.rollNo === studentRoll) ?? state.students[0];
    const resolvedBatch = batchCode || stu.batchCode;
    const batchSessions = state.sessions.filter((s) => s.batchCode === resolvedBatch);
    const catalogForBatch = state.subjectCatalog.filter(
      (c) => c.batchCode === resolvedBatch
    );
    const stats = computeStudentSubjectAttendance(
      batchSessions,
      stu.rollNo,
      catalogForBatch,
      {
        timeSlots: state.timeSlots,
        calendar: state.calendar,
        batchCode: resolvedBatch,
      }
    );
    const ods = state.odRequests.filter((o) => o.studentRoll === stu.rollNo);
    const alterations = state.alterations.filter((a) =>
      a.batchCodes.includes(resolvedBatch)
    );
    const weekly = state.weeklyTemplate.filter((w) => w.batchCode === resolvedBatch);
    return {
      student: stu,
      batch: state.batches.find((b) => b.batchCode === resolvedBatch),
      stats,
      sessions: batchSessions,
      odRequests: ods,
      alterations,
      weeklyTemplate: weekly,
      timeSlots: state.timeSlots,
      calendar: state.calendar,
      referenceDateIso: state.referenceDateIso,
    };
  },

  async fetchMentorAuthorizedBatches(
    mentorId: string,
    role: "student" | "mentor" | "admin"
  ): Promise<{
    batches: BatchAssignment[];
    studentsByBatch: Record<string, AttendanceBatchStudent[]>;
  }> {
    const state = attendanceStore.getState();
    const authorized = getAuthorizedBatchesForUser(state.batches, mentorId, role);
    const studentsByBatch: Record<string, AttendanceBatchStudent[]> = {};
    for (const b of authorized) {
      studentsByBatch[b.batchCode] = state.students.filter(
        (s) => s.batchCode === b.batchCode
      );
    }
    return { batches: authorized, studentsByBatch };
  },

  resolveScheduleForDate(
    batchCode: string,
    academicYear: string,
    semesterNumber: number,
    date: string
  ) {
    const state = attendanceStore.getState();
    return resolveDailyTimetable({
      date,
      batchCode,
      academicYear,
      semesterNumber,
      timeSlots: state.timeSlots,
      weeklyTemplate: state.weeklyTemplate,
      alterations: state.alterations,
      calendar: state.calendar,
    });
  },
};
