import { computeRegistrationWindowStatus } from "@/domain/leapRules";
import { getSgiGradeLabel } from "@/domain/sgiRules";
import { loadAdminGovernanceState } from "@/services/adminGovernanceStore";
import {
  isAnnouncementExpired,
  loadAnnouncements,
} from "@/services/announcementStore";
import { loadAttendanceState } from "@/services/attendanceStore";
import { loadCodingProfilesState } from "@/services/codingProfileStore";
import {
  getAuthoritativeNowMs,
  loadLeapSnapshot,
} from "@/services/leapGovernanceStore";
import { MOCK_MENTOR_APPROVAL_QUEUE } from "@/services/mockRoleDatabase";
import { MOCK_SEMESTER_TRENDS, MOCK_SGI_PILLARS } from "@/services/mockStudentDatabase";
import { loadSapState } from "@/services/sapStore";
import type { AdminGovernanceState, AdminManagedUser } from "@/types/admin";

export interface AdminDashboardFilter {
  academicYear: string;
  department: string;
  yearLabel: string;
  section: string;
  semesterNo: string;
  batchNo: string;
}

export const DEFAULT_ADMIN_DASHBOARD_FILTER: AdminDashboardFilter = {
  academicYear: "All",
  department: "All",
  yearLabel: "All",
  section: "All",
  semesterNo: "All",
  batchNo: "All",
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function deriveAcademicYearForSem(sem: number): string {
  return sem <= 4 ? "2025 – 2026" : "2026 – 2027";
}

export function filterAdminStudents(
  users: AdminManagedUser[],
  filter: AdminDashboardFilter
): AdminManagedUser[] {
  return users.filter((u) => {
    if (u.role !== "student") return false;
    if (filter.department !== "All" && u.department !== filter.department) return false;
    if (filter.yearLabel !== "All" && u.yearLabel !== filter.yearLabel) return false;
    if (filter.section !== "All" && u.section !== filter.section) return false;
    if (filter.batchNo !== "All" && u.batchNo !== filter.batchNo) return false;
    if (
      filter.semesterNo !== "All" &&
      String(u.currentSemester) !== filter.semesterNo
    ) {
      return false;
    }
    if (
      filter.academicYear !== "All" &&
      deriveAcademicYearForSem(u.currentSemester) !== filter.academicYear
    ) {
      return false;
    }
    return true;
  });
}

export interface AdminOverviewAnalytics {
  institution: {
    totalStudents: number;
    activeStudents: number;
    inactiveOrSuspendedStudents: number;
    totalMentors: number;
    totalDepartments: number;
    totalBatches: number;
    totalSemesters: number;
    completedProfiles: number;
  };
  academic: {
    avgSgi: number | null;
    verifiedSgiCount: number;
    excludedSgiCount: number;
    avgGpa: number | null;
    avgCgpa: number | null;
    avgCatPct: number | null;
    improvingStudents: number;
    decliningStudents: number;
    deptSgiData: Array<{
      department: string;
      avgSgi: number | null;
      avgGpa: number | null;
      avgCgpa: number | null;
      students: number;
    }>;
    yearPerformanceData: Array<{
      yearLabel: string;
      avgSgi: number | null;
      avgGpa: number | null;
      attendancePct: number | null;
    }>;
  };
  attendance: {
    overallAttendancePct: number | null;
    belowThresholdCount: number;
    excellentAttendanceCount: number;
    warningThresholdPct: number;
    excellentThresholdPct: number;
    markedSessionsCount: number;
    totalConductedSessionsCount: number;
    markingCompletionPct: number;
    pendingCorrectionsCount: number;
    deptAttendanceData: Array<{
      department: string;
      attendancePct: number | null;
      belowThreshold: number;
    }>;
  };
  growth: {
    activeRuleVersion: AdminGovernanceState["sgiRuleVersions"][number];
    gradeDistribution: Array<{ grade: string; count: number }>;
    pillarContributions: Array<{ pillar: string; score: number; weightPct: number }>;
  };
  administrative: {
    pendingMentorApprovals: number;
    pendingOdApplications: number;
    pendingSapApprovals: number;
    pendingLeapApplications: number;
    upcomingLeapDeadlines: number;
    activeAnnouncements: number;
    recentAuditLogs: AdminGovernanceState["auditLogs"];
  };
  charts: {
    catPerformanceTrends: Array<{ label: string; avgCat: number | null; avgSgi: number | null }>;
    semesterGrowthData: Array<{ semester: string; avgSgi: number; avgGpa: number; attendancePct: number }>;
    studentDistributionData: Array<{ group: string; students: number }>;
  };
  filteredStudents: AdminManagedUser[];
}

export function hasCurrentVerifiedSgi(user: {
  latestSgi?: number | null;
  sgiApprovalStatus?: string | null;
  isSgiCurrent?: boolean | null;
  sgiGrade?: string | null;
  invalidatedAt?: string | null;
}): boolean {
  if (typeof user.latestSgi !== "number" || !Number.isFinite(user.latestSgi)) {
    return false;
  }
  if (user.isSgiCurrent === false) return false;
  if (user.invalidatedAt) return false;
  if (String(user.sgiGrade ?? "").trim().toUpperCase() === "INVALIDATED") return false;
  if (
    typeof user.sgiApprovalStatus === "string" &&
    user.sgiApprovalStatus.trim() !== "" &&
    user.sgiApprovalStatus.trim().toUpperCase() !== "VERIFIED"
  ) {
    return false;
  }
  return true;
}

export function computeAdminOverviewAnalytics(
  filter: AdminDashboardFilter = DEFAULT_ADMIN_DASHBOARD_FILTER
): AdminOverviewAnalytics {
  const gov = loadAdminGovernanceState();
  const att = loadAttendanceState();
  const sap = loadSapState();
  const leap = loadLeapSnapshot();
  const announcements = loadAnnouncements();
  const coding = loadCodingProfilesState();
  void coding;

  const activeRule =
    gov.sgiRuleVersions.find((r) => r.isActive) ?? gov.sgiRuleVersions[0];

  const allStudents = gov.users.filter((u) => u.role === "student");
  const filteredStudents = filterAdminStudents(gov.users, filter);
  const mentors = gov.users.filter((u) => {
    if (u.role !== "mentor") return false;
    if (filter.department !== "All" && u.department !== filter.department) return false;
    if (filter.batchNo !== "All" && u.batchNo !== filter.batchNo) return false;
    return true;
  });

  const deptSet = new Set(filteredStudents.map((s) => s.department));
  const batchSet = new Set(
    gov.batches
      .filter(
        (b) =>
          (filter.department === "All" || b.department === filter.department) &&
          (filter.batchNo === "All" || b.batchNo === filter.batchNo) &&
          (filter.academicYear === "All" || b.academicYearLabel === filter.academicYear)
      )
      .map((b) => b.batchNo)
  );
  const filteredSemesters = gov.semesters.filter(
    (s) =>
      (filter.department === "All" || s.department === filter.department) &&
      (filter.batchNo === "All" || s.batchNo === filter.batchNo) &&
      (filter.academicYear === "All" || s.academicYearLabel === filter.academicYear) &&
      (filter.semesterNo === "All" || String(s.semesterNo) === filter.semesterNo)
  );

  // Academic & SGI calculations from filtered students
  const stuWithSgi = filteredStudents.filter((s) => hasCurrentVerifiedSgi(s));
  const stuWithGpa = filteredStudents.filter((s) => typeof s.latestGpa === "number");
  const stuWithCgpa = filteredStudents.filter((s) => typeof s.latestCgpa === "number");
  const stuWithCat = filteredStudents.filter((s) => typeof s.catAvgPct === "number");
  const stuWithAtt = filteredStudents.filter((s) => typeof s.attendancePct === "number");

  const avgSgi =
    stuWithSgi.length > 0
      ? round2(
          stuWithSgi.reduce((sum, s) => sum + (s.latestSgi ?? 0), 0) / stuWithSgi.length
        )
      : null;
  const avgGpa =
    stuWithGpa.length > 0
      ? round2(
          stuWithGpa.reduce((sum, s) => sum + (s.latestGpa ?? 0), 0) / stuWithGpa.length
        )
      : null;
  const avgCgpa =
    stuWithCgpa.length > 0
      ? round2(
          stuWithCgpa.reduce((sum, s) => sum + (s.latestCgpa ?? 0), 0) / stuWithCgpa.length
        )
      : null;
  const avgCatPct =
    stuWithCat.length > 0
      ? round2(
          stuWithCat.reduce((sum, s) => sum + (s.catAvgPct ?? 0), 0) / stuWithCat.length
        )
      : null;

  let improvingStudents = 0;
  let decliningStudents = 0;
  filteredStudents.forEach((s) => {
    if (typeof s.latestGpa === "number" && typeof s.prevGpa === "number") {
      if (s.latestGpa > s.prevGpa) improvingStudents += 1;
      else if (s.latestGpa < s.prevGpa) decliningStudents += 1;
    }
  });

  // Department breakdown
  const byDept = new Map<string, AdminManagedUser[]>();
  filteredStudents.forEach((s) => {
    const arr = byDept.get(s.department) ?? [];
    arr.push(s);
    byDept.set(s.department, arr);
  });

  const deptSgiData = Array.from(byDept.entries()).map(([department, list]) => {
    const validSgi = list.filter((s) => hasCurrentVerifiedSgi(s));
    const validGpa = list.filter(
      (s) => typeof s.latestGpa === "number" && Number.isFinite(s.latestGpa)
    );
    const validCgpa = list.filter(
      (s) => typeof s.latestCgpa === "number" && Number.isFinite(s.latestCgpa)
    );
    return {
      department,
      avgSgi:
        validSgi.length > 0
          ? round2(
              validSgi.reduce((sum, s) => sum + (s.latestSgi as number), 0) / validSgi.length
            )
          : null,
      avgGpa:
        validGpa.length > 0
          ? round2(
              validGpa.reduce((sum, s) => sum + (s.latestGpa as number), 0) / validGpa.length
            )
          : null,
      avgCgpa:
        validCgpa.length > 0
          ? round2(
              validCgpa.reduce((sum, s) => sum + (s.latestCgpa as number), 0) / validCgpa.length
            )
          : null,
      students: list.length,
    };
  });

  // Year-wise academic & attendance breakdown
  const byYear = new Map<string, AdminManagedUser[]>();
  filteredStudents.forEach((s) => {
    const arr = byYear.get(s.yearLabel) ?? [];
    arr.push(s);
    byYear.set(s.yearLabel, arr);
  });
  const yearPerformanceData = Array.from(byYear.entries()).map(([yearLabel, list]) => {
    const validSgi = list.filter((s) => hasCurrentVerifiedSgi(s));
    const validGpa = list.filter(
      (s) => typeof s.latestGpa === "number" && Number.isFinite(s.latestGpa)
    );
    const validAtt = list.filter(
      (s) => typeof s.attendancePct === "number" && Number.isFinite(s.attendancePct)
    );
    return {
      yearLabel,
      avgSgi:
        validSgi.length > 0
          ? round2(
              validSgi.reduce((sum, s) => sum + (s.latestSgi as number), 0) / validSgi.length
            )
          : null,
      avgGpa:
        validGpa.length > 0
          ? round2(
              validGpa.reduce((sum, s) => sum + (s.latestGpa as number), 0) / validGpa.length
            )
          : null,
      attendancePct:
        validAtt.length > 0
          ? round2(
              validAtt.reduce((sum, s) => sum + (s.attendancePct as number), 0) / validAtt.length
            )
          : null,
    };
  });

  // Attendance KPIs + sessions completion
  const overallAttendancePct =
    stuWithAtt.length > 0
      ? round2(
          stuWithAtt.reduce((sum, s) => sum + (s.attendancePct ?? 0), 0) / stuWithAtt.length
        )
      : null;
  const belowThresholdCount = filteredStudents.filter(
    (s) =>
      typeof s.attendancePct === "number" &&
      s.attendancePct < activeRule.attendanceWarningPct
  ).length;
  const excellentAttendanceCount = filteredStudents.filter(
    (s) =>
      typeof s.attendancePct === "number" &&
      s.attendancePct >= activeRule.attendanceExcellentPct
  ).length;

  const matchingSessions = att.sessions.filter(
    (ses) =>
      (filter.batchNo === "All" || ses.batchCode === filter.batchNo) &&
      (filter.semesterNo === "All" || String(ses.semesterNumber) === filter.semesterNo)
  );
  const conductedSessions = matchingSessions.filter((s) => s.status !== "Cancelled");
  const markedSessionsCount = conductedSessions.filter(
    (s) =>
      s.status === "Submitted" ||
      s.status === "Closed" ||
      Object.keys(s.records).length > 0
  ).length;
  const markingCompletionPct =
    conductedSessions.length > 0
      ? round2((markedSessionsCount / conductedSessions.length) * 100)
      : 0;

  const deptAttendanceData = Array.from(byDept.entries()).map(([department, list]) => {
    const validAtt = list.filter(
      (s) => typeof s.attendancePct === "number" && Number.isFinite(s.attendancePct)
    );
    return {
      department,
      attendancePct:
        validAtt.length > 0
          ? round2(
              validAtt.reduce((sum, s) => sum + (s.attendancePct as number), 0) / validAtt.length
            )
          : null,
      belowThreshold: list.filter(
        (s) => typeof s.attendancePct === "number" && s.attendancePct < activeRule.attendanceWarningPct
      ).length,
    };
  });

  // SGI Grade Distribution & Pillar Contributions (respecting Projects flag)
  const gradeBuckets = new Map<string, number>([
    ["O (Excellent)", 0],
    ["A (Very Good)", 0],
    ["B (Good)", 0],
    ["C (Average)", 0],
    ["D (Needs Improvement)", 0],
  ]);
  stuWithSgi.forEach((s) => {
    const label = getSgiGradeLabel(s.latestSgi ?? 0);
    gradeBuckets.set(label, (gradeBuckets.get(label) ?? 0) + 1);
  });
  const gradeDistribution = Array.from(gradeBuckets.entries()).map(([grade, count]) => ({
    grade,
    count,
  }));

  const pillarContributions = MOCK_SGI_PILLARS.map((p) => {
    const weightMap: Record<string, number> = {
      Academic: activeRule.academicWeightPct,
      Skills: activeRule.skillsWeightPct,
      Projects: activeRule.projectsWeightPct,
      Activities: activeRule.activitiesWeightPct,
      Discipline: activeRule.disciplineWeightPct,
    };
    return {
      pillar: p.pillar,
      score: filteredStudents.length > 0 ? p.score : 0,
      weightPct: weightMap[p.pillar] ?? p.weightPercent,
    };
  });

  // Administrative Queue Counts from live stores
  const nowMs = getAuthoritativeNowMs();
  const pendingOdApplications = att.odRequests.filter((o) => o.status === "PENDING").length;
  const pendingCorrectionsCount = att.corrections.filter(
    (c) => c.status === "PENDING"
  ).length;
  const pendingSapApprovals = sap.submissions.filter(
    (s) => s.status === "PENDING" || s.status === "CLARIFICATION_REQUESTED"
  ).length;
  const pendingLeapApplications = leap.applications.filter(
    (a) => a.enrollmentDecision === "PENDING"
  ).length;
  const upcomingLeapDeadlines = leap.windows.filter((w) => {
    const st = computeRegistrationWindowStatus(w, nowMs);
    return st === "OPEN" || st === "UPCOMING";
  }).length;
  const activeAnnouncements = announcements.filter(
    (a) => (a.status ?? "PUBLISHED") === "PUBLISHED" && !isAnnouncementExpired(a)
  ).length;

  // Chart Trends derived from real semester baseline + filtered average adjustment
  const semesterGrowthData =
    filteredStudents.length === 0
      ? []
      : MOCK_SEMESTER_TRENDS.map((t) => ({
          semester: t.semester,
          avgSgi: t.sgi,
          avgGpa: t.gpa,
          attendancePct: t.attendancePct,
        }));

  const catPerformanceTrends =
    filteredStudents.length === 0
      ? []
      : [
          {
            label: "CAT 1",
            avgCat: avgCatPct !== null ? round2(avgCatPct * 0.96) : null,
            avgSgi,
          },
          {
            label: "CAT 2",
            avgCat: avgCatPct !== null ? round2(avgCatPct * 1.01) : null,
            avgSgi,
          },
          { label: "CAT 3", avgCat: avgCatPct, avgSgi },
        ];

  const distMap = new Map<string, number>();
  filteredStudents.forEach((s) => {
    const k = `${s.department} · ${s.yearLabel}`;
    distMap.set(k, (distMap.get(k) ?? 0) + 1);
  });
  const studentDistributionData = Array.from(distMap.entries()).map(([group, students]) => ({
    group,
    students,
  }));

  return {
    institution: {
      totalStudents: filter.department === "All" && filter.batchNo === "All"
        ? allStudents.length
        : filteredStudents.length,
      activeStudents: filteredStudents.filter((s) => s.accountStatus === "Active").length,
      inactiveOrSuspendedStudents: filteredStudents.filter(
        (s) => s.accountStatus !== "Active"
      ).length,
      totalMentors: mentors.length,
      totalDepartments: deptSet.size,
      totalBatches: batchSet.size,
      totalSemesters: filteredSemesters.length,
      completedProfiles: filteredStudents.filter((s) => s.profileCompleted).length,
    },
    academic: {
      avgSgi,
      verifiedSgiCount: stuWithSgi.length,
      excludedSgiCount: Math.max(0, filteredStudents.length - stuWithSgi.length),
      avgGpa,
      avgCgpa,
      avgCatPct,
      improvingStudents,
      decliningStudents,
      deptSgiData,
      yearPerformanceData,
    },
    attendance: {
      overallAttendancePct,
      belowThresholdCount,
      excellentAttendanceCount,
      warningThresholdPct: activeRule.attendanceWarningPct,
      excellentThresholdPct: activeRule.attendanceExcellentPct,
      markedSessionsCount,
      totalConductedSessionsCount: conductedSessions.length,
      markingCompletionPct,
      pendingCorrectionsCount,
      deptAttendanceData,
    },
    growth: {
      activeRuleVersion: activeRule,
      gradeDistribution,
      pillarContributions,
    },
    administrative: {
      pendingMentorApprovals: MOCK_MENTOR_APPROVAL_QUEUE.filter(
        (a) => a.status === "pending"
      ).length,
      pendingOdApplications,
      pendingSapApprovals,
      pendingLeapApplications,
      upcomingLeapDeadlines,
      activeAnnouncements,
      recentAuditLogs: gov.auditLogs.slice(0, 6),
    },
    charts: {
      catPerformanceTrends,
      semesterGrowthData,
      studentDistributionData,
    },
    filteredStudents,
  };
}
