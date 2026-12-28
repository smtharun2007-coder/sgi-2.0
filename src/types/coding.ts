export type CodingPlatform = "LeetCode" | "HackerRank" | "GitHub" | "CodeChef" | "W3Schools";

export type CodingSyncStatus =
  | "Not Connected"
  | "Connected"
  | "Syncing"
  | "Synced"
  | "Sync Failed"
  | "Data Unavailable";

export type CodingClaimStatus =
  | "Student Submitted"
  | "Mentor Verified"
  | "Rejected";

export interface LeetCodeHighlight {
  title: string;
  titleSlug?: string;
  timestamp?: string;
  difficulty?: string;
  acceptanceStatus?: string;
}

export interface LeetCodeStreakSettings {
  studentId: string;
  remindersEnabled: boolean;
  morningReminderTime: string;
  eveningReminderTime: string;
  timezone: string;
  updatedAt: string | null;
  hasPersistedRow: boolean;
}

export type LeetCodeDailyVerificationStatus =
  | "PENDING"
  | "VERIFIED_COMPLETED"
  | "VERIFIED_INCOMPLETE"
  | "VERIFICATION_FAILED";

export interface LeetCodeDailyActivitySummary {
  localDate: string;
  timezone: string;
  isCompleted: boolean;
  acceptedProblemCount: number;
  currentStreak: number | null;
  lastAcceptedSubmissionAt: string | null;
  lastVerifiedAt: string | null;
  verificationStatus: LeetCodeDailyVerificationStatus;
  verificationError: string | null;
  morningReminderStatus: string;
  eveningReminderStatus: string;
}

export interface LeetCodeBadgeItem {
  id?: string;
  name: string;
  displayName?: string;
  category?: string;
  creationDate?: string;
  iconUrl?: string;
}

export interface LeetCodeProfileSnapshot {
  username: string;
  profileUrl: string;
  totalSolved: number | null;
  easySolved: number | null;
  mediumSolved: number | null;
  hardSolved: number | null;
  contestRating: number | null;
  activeStreakDays: number | null;
  maxStreakDays?: number | null;
  totalBadges?: number | null;
  badges?: LeetCodeBadgeItem[];
  recentHighlights: LeetCodeHighlight[];
  availabilityNote?: string;
}

export interface HackerRankBadgeItem {
  name: string;
  level?: string;
  stars?: number;
}

export interface HackerRankCertificateItem {
  id?: string;
  title: string;
  level?: string;
  description?: string;
  trackSlug?: string;
  completedAt?: string;
  verifyUrl?: string;
  imageUrl?: string;
}

export interface HackerRankProfileSnapshot {
  username: string;
  profileUrl: string;
  totalBadges: number | null;
  badges: HackerRankBadgeItem[];
  problemSolvingStars: number | null;
  skillBadges: string[];
  challengeHighlights: string[];
  totalCertifications?: number | null;
  certifications?: HackerRankCertificateItem[];
  availabilityNote?: string;
}

export interface GitHubRepoHighlight {
  name: string;
  description: string | null;
  language: string | null;
  stars: number;
  forks: number;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubProfileSnapshot {
  username: string;
  profileUrl: string;
  publicRepoCount: number | null;
  annualContributions: number | null;
  totalStars: number | null;
  topLanguages: string[];
  recentActivity: string[];
  repositories: GitHubRepoHighlight[];
  availabilityNote?: string;
}

export interface CodeChefContestHighlight {
  code: string;
  name: string;
  rating: number;
  rank?: number | null;
  endDate?: string;
}

export interface CodeChefBadgeItem {
  title: string;
  description?: string;
  imageUrl?: string;
}

export interface CodeChefCertificateItem {
  title: string;
  category?: string;
  verifyUrl?: string;
  completedAt?: string;
}

export interface CodeChefProfileSnapshot {
  username: string;
  profileUrl: string;
  currentRating: number | null;
  highestRating: number | null;
  stars: string | null;
  globalRank: number | null;
  countryRank: number | null;
  totalSolved: number | null;
  contestsParticipated: number | null;
  currentStreakDays?: number | null;
  maxStreakDays?: number | null;
  dailySubmissionsTotal?: number | null;
  activeDaysCount?: number | null;
  totalBadges?: number | null;
  badges?: CodeChefBadgeItem[];
  totalCertificates?: number | null;
  certificates?: CodeChefCertificateItem[];
  recentContests?: CodeChefContestHighlight[];
  availabilityNote?: string;
}

export interface W3SchoolsCourseSkill {
  id: string;
  name: string;
  activities: number;
}

export interface W3SchoolsCertificateItem {
  id?: string;
  title: string;
  dateCompleted?: string;
  verifyUrl?: string;
}

export interface W3SchoolsProfileSnapshot {
  username: string;
  profileUrl: string;
  displayName?: string | null;
  stars: number | null;
  totalPoints: number | null;
  lessonsRead: number | null;
  exercisePoints: number | null;
  quizPoints: number | null;
  completedChallenges: number | null;
  totalCourses: number | null;
  courses: W3SchoolsCourseSkill[];
  totalCertificates: number | null;
  certificates: W3SchoolsCertificateItem[];
  interests: string[];
  availabilityNote?: string;
}

export interface ConnectedCodingPlatformRecord {
  studentRollNo: string;
  platform: CodingPlatform;
  profileUrl: string | null;
  username: string | null;
  syncStatus: CodingSyncStatus;
  lastAttemptedSyncAt: string | null;
  lastSuccessfulSyncAt: string | null;
  nextScheduledSyncAt: string | null;
  lastError: string | null;
  snapshotSource: "live_public_api" | "none";
  leetcode: LeetCodeProfileSnapshot | null;
  hackerrank: HackerRankProfileSnapshot | null;
  github: GitHubProfileSnapshot | null;
  codechef: CodeChefProfileSnapshot | null;
  w3schools: W3SchoolsProfileSnapshot | null;
}

export interface CodingManualClaim {
  id: string;
  studentRollNo: string;
  studentName: string;
  assignedMentorId: string;
  platform: CodingPlatform;
  profileUrl: string;
  statisticLabel: string;
  claimedValue: string;
  evidenceUrl: string;
  evidenceName: string;
  explanation: string;
  status: CodingClaimStatus;
  submittedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  mentorRemarks?: string;
}

export interface CodingSyncJobLog {
  id: string;
  triggeredAt: string;
  mode: "FIRST_CONNECT" | "MANUAL" | "SCHEDULED_24H";
  processedCount: number;
  succeededCount: number;
  unavailableCount: number;
  failedCount: number;
  summary: string;
}

export interface CodingProfilesStoreState {
  records: ConnectedCodingPlatformRecord[];
  claims: CodingManualClaim[];
  syncLogs: CodingSyncJobLog[];
  lastScheduledRunAt: string | null;
  nextScheduledRunAt: string | null;
}

export interface ParsedCodingProfileUrl {
  platform: CodingPlatform;
  username: string;
  canonicalUrl: string;
}
