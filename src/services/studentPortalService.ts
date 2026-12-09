import {
  getStudentPlatformRecords,
  loadCodingProfilesState,
} from "@/services/codingProfileStore";
import {
  MOCK_ALL_SEMESTERS,
  MOCK_APPROVALS,
  MOCK_ATTENDANCE_SUBJECTS,
  MOCK_CALENDAR_EVENTS,
  MOCK_CAT_SUMMARIES,
  MOCK_CERTIFICATIONS,
  MOCK_CURRENT_SUBJECTS,
  MOCK_DAILY_ATTENDANCE,
  MOCK_HACKATHONS,
  MOCK_LEAP_PROGRAMMES,
  MOCK_LEAP_RESOURCES,
  MOCK_LEAP_SESSIONS,
  MOCK_LEAP_TESTS,
  MOCK_MILESTONES,
  getResolvedStudentProfile,
  MOCK_OD_REQUESTS,
  MOCK_PROFILE,
  MOCK_SEMESTER_TRENDS,
  MOCK_SGI_CONTRIBUTIONS,
  MOCK_SGI_PILLARS,
  MOCK_TECHNICAL_ACTIVITIES,
  MOCK_TIMETABLE,
} from "@/services/mockStudentDatabase";
import type {
  ApprovalItem,
  AttendanceSubjectSummary,
  CatExamSummary,
  CertificationEntry,
  CodingProfileStat,
  DailyAttendanceRecord,
  HackathonEntry,
  LeapMockTestItem,
  LeapProgramme,
  LeapResourceItem,
  LeapTrainingSessionItem,
  OdRequestRecord,
  SemesterRecord,
  SemesterTrendPoint,
  SgiContributionCategory,
  SgiPillarBreakdown,
  StudentCalendarEvent,
  StudentProfileSummary,
  SubjectMarkRow,
  TechnicalActivityEntry,
  TimetableSlot,
  UpcomingMilestone,
} from "@/types/sgi";

/**
 * Student Portal service layer.
 *
 * Phase 2 runs cleanly on clearly labelled mock data with async repository interfaces
 * so Supabase queries & RPCs can replace mock implementations later without UI refactoring.
 */

export interface StudentDashboardPayload {
  source: "mock";
  profile: StudentProfileSummary;
  semesterTrends: SemesterTrendPoint[];
  sgiPillars: SgiPillarBreakdown[];
  catSummaries: CatExamSummary[];
  subjects: SubjectMarkRow[];
  approvals: ApprovalItem[];
  upcomingEvents: UpcomingMilestone[];
  codingSummary: {
    totalSolved: number | null;
    connectedCount: number;
    streak: string;
    badgeText: string;
  };
}

export interface StudentAcademicsPayload {
  source: "mock";
  semesters: SemesterRecord[];
  trends: SemesterTrendPoint[];
  catSummaries: CatExamSummary[];
  approvals: ApprovalItem[];
}

export interface StudentAttendancePayload {
  source: "mock";
  subjects: AttendanceSubjectSummary[];
  dailyRecords: DailyAttendanceRecord[];
  odRequests: OdRequestRecord[];
  timetable: TimetableSlot[];
}

export interface StudentAchievementsPayload {
  source: "mock";
  codingProfiles: CodingProfileStat[];
  hackathons: HackathonEntry[];
  certifications: CertificationEntry[];
  technicalActivities: TechnicalActivityEntry[];
}

export interface StudentLeapPayload {
  source: "mock";
  tier: StudentProfileSummary["leapTier"];
  programmes: LeapProgramme[];
  sessions: LeapTrainingSessionItem[];
  tests: LeapMockTestItem[];
  resources: LeapResourceItem[];
}

const delayMock = async <T,>(payload: T): Promise<T> => {
  await Promise.resolve();
  return payload;
};

export const studentPortalService = {
  async fetchDashboardOverview(): Promise<StudentDashboardPayload> {
    const profile = getResolvedStudentProfile();
    const codingRecs = getStudentPlatformRecords(loadCodingProfilesState(), profile.rollNo);
    const connectedCount = codingRecs.filter((r) => Boolean(r.profileUrl)).length;
    const lcRec = codingRecs.find((r) => r.platform === "LeetCode");
    const totalSolved = lcRec?.leetcode?.totalSolved ?? null;
    const streak =
      lcRec?.leetcode?.activeStreakDays !== null && lcRec?.leetcode?.activeStreakDays !== undefined
        ? `${lcRec.leetcode.activeStreakDays}-Day Streak`
        : connectedCount > 0
          ? `${connectedCount}/3 platforms linked`
          : "Connect LeetCode, HackerRank & GitHub";
    const badgeText =
      lcRec?.syncStatus && lcRec.syncStatus !== "Not Connected"
        ? lcRec.syncStatus
        : connectedCount > 0
          ? "Connected"
          : "Not Connected";

    return delayMock({
      source: "mock",
      profile,
      semesterTrends: MOCK_SEMESTER_TRENDS,
      sgiPillars: MOCK_SGI_PILLARS,
      catSummaries: MOCK_CAT_SUMMARIES,
      subjects: MOCK_CURRENT_SUBJECTS,
      approvals: MOCK_APPROVALS,
      upcomingEvents: MOCK_MILESTONES,
      codingSummary: {
        totalSolved,
        connectedCount,
        streak,
        badgeText,
      },
    });
  },

  async fetchAcademicsData(): Promise<StudentAcademicsPayload> {
    return delayMock({
      source: "mock",
      semesters: MOCK_ALL_SEMESTERS,
      trends: MOCK_SEMESTER_TRENDS,
      catSummaries: MOCK_CAT_SUMMARIES,
      approvals: MOCK_APPROVALS,
    });
  },

  async fetchSemesterByNumber(semNo: number): Promise<SemesterRecord | null> {
    const found =
      MOCK_ALL_SEMESTERS.find((s) => s.semesterNumber === semNo) ?? null;
    return delayMock(found);
  },

  async fetchAttendanceData(): Promise<StudentAttendancePayload> {
    return delayMock({
      source: "mock",
      subjects: MOCK_ATTENDANCE_SUBJECTS,
      dailyRecords: MOCK_DAILY_ATTENDANCE,
      odRequests: MOCK_OD_REQUESTS,
      timetable: MOCK_TIMETABLE,
    });
  },

  async fetchAchievementsData(): Promise<StudentAchievementsPayload> {
    return delayMock({
      source: "mock",
      codingProfiles: [],
      hackathons: MOCK_HACKATHONS,
      certifications: MOCK_CERTIFICATIONS,
      technicalActivities: MOCK_TECHNICAL_ACTIVITIES,
    });
  },

  async fetchLeapData(): Promise<StudentLeapPayload> {
    return delayMock({
      source: "mock",
      tier: MOCK_PROFILE.leapTier,
      programmes: MOCK_LEAP_PROGRAMMES,
      sessions: MOCK_LEAP_SESSIONS,
      tests: MOCK_LEAP_TESTS,
      resources: MOCK_LEAP_RESOURCES,
    });
  },

  async fetchCalendarEvents(): Promise<StudentCalendarEvent[]> {
    return delayMock(MOCK_CALENDAR_EVENTS);
  },

  async fetchSgiGrowthOverview(): Promise<{
    trends: SemesterTrendPoint[];
    pillars: SgiPillarBreakdown[];
    contributions: SgiContributionCategory[];
  }> {
    return delayMock({
      trends: MOCK_SEMESTER_TRENDS,
      pillars: MOCK_SGI_PILLARS,
      contributions: MOCK_SGI_CONTRIBUTIONS,
    });
  },

  async fetchProfile(): Promise<StudentProfileSummary> {
    return delayMock(MOCK_PROFILE);
  },
};

export function getStudentDashboardMockData(): StudentDashboardPayload {
  return {
    source: "mock",
    profile: MOCK_PROFILE,
    semesterTrends: MOCK_SEMESTER_TRENDS,
    sgiPillars: MOCK_SGI_PILLARS,
    catSummaries: MOCK_CAT_SUMMARIES,
    subjects: MOCK_CURRENT_SUBJECTS,
    approvals: MOCK_APPROVALS,
    upcomingEvents: MOCK_MILESTONES,
    codingSummary: {
      totalSolved: null,
      connectedCount: 0,
      streak: "Connect LeetCode, HackerRank & GitHub",
      badgeText: "Not Connected",
    },
  };
}
