import {
  MOCK_ADMIN_USERS,
  MOCK_BATCH_SEMESTER_LIFECYCLE,
  MOCK_MENTOR_ANNOUNCEMENTS,
  MOCK_MENTOR_APPROVAL_QUEUE,
  MOCK_MENTOR_LEAP_APPLICATIONS,
  MOCK_MENTOR_PROFILE,
  MOCK_MENTOR_STUDENTS,
} from "@/services/mockRoleDatabase";
import {
  MOCK_LEAP_PROGRAMMES,
  MOCK_LEAP_SESSIONS,
  MOCK_LEAP_TESTS,
  MOCK_OD_REQUESTS,
} from "@/services/mockStudentDatabase";

/**
 * Mentor and Admin repository interfaces prepared for Supabase RPCs & RLS-enforced queries.
 */
export const rolePortalService = {
  async fetchMentorDashboard() {
    return {
      profile: MOCK_MENTOR_PROFILE,
      students: MOCK_MENTOR_STUDENTS,
      approvals: MOCK_MENTOR_APPROVAL_QUEUE,
      leapApplications: MOCK_MENTOR_LEAP_APPLICATIONS,
    };
  },

  async fetchMentorApprovals() {
    return MOCK_MENTOR_APPROVAL_QUEUE;
  },

  async fetchMentorAttendanceOverview() {
    return {
      students: MOCK_MENTOR_STUDENTS,
      odQueue: MOCK_OD_REQUESTS,
      lifecycle: MOCK_BATCH_SEMESTER_LIFECYCLE.filter((b) => b.batchCode === "11TCS20"),
    };
  },

  async fetchMentorLeapOverview() {
    return {
      students: MOCK_MENTOR_STUDENTS,
      applications: MOCK_MENTOR_LEAP_APPLICATIONS,
      programmes: MOCK_LEAP_PROGRAMMES,
      sessions: MOCK_LEAP_SESSIONS,
      tests: MOCK_LEAP_TESTS,
    };
  },

  async fetchMentorAnnouncements() {
    return MOCK_MENTOR_ANNOUNCEMENTS;
  },

  async fetchAdminOverview() {
    return {
      users: MOCK_ADMIN_USERS,
      lifecycle: MOCK_BATCH_SEMESTER_LIFECYCLE,
      announcements: MOCK_MENTOR_ANNOUNCEMENTS,
      approvals: MOCK_MENTOR_APPROVAL_QUEUE,
    };
  },
};
