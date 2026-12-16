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
 * Organized mock database for Phase 2 Student Portal UI verification.
 * All data is clearly flagged as sample/mock data and structured cleanly to match
 * the PostgreSQL/Supabase migration schema blueprint without connecting to Supabase yet.
 */

const DEFAULT_STUDENT_SIGNATURE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 56" width="220" height="56"><path d="M16 42 C24 14, 34 10, 38 40 C40 24, 52 24, 54 38 C58 26, 68 25, 72 37 C78 24, 86 24, 88 37 C94 28, 102 28, 108 36 M116 14 L112 42 M132 18 L114 31 L130 42 M138 35 C144 26, 152 26, 154 37 C160 28, 168 27, 172 37 M178 16 L176 38 M172 26 L186 25 M24 46 C72 41, 134 40, 198 44" fill="none" stroke="#1a1a2e" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const DEFAULT_MOCK_STUDENT_SIGNATURE_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  DEFAULT_STUDENT_SIGNATURE_SVG
)}`;

export const MOCK_PROFILE: StudentProfileSummary = {
  id: "stu-22cse048",
  name: "Aarav Karthik",
  rollNo: "22CSE048",
  regNo: "INT22CSE0048",
  email: "aarav.karthik22@student.thgroups.edu",
  phone: "+91 98765 43210",
  department: "Computer Science & Engineering",
  programme: "B.E. Computer Science & Engineering (4 Years / 8 Semesters)",
  classSection: "CSE-A",
  batchNo: "11TCS20",
  academicYears: "2022 – 2026",
  currentAcademicYear: "2026 – 2027",
  currentSemester: 5,
  totalSemesters: 8,
  dob: "14 Aug 2004",
  fatherName: "Karthik Subramanian",
  motherName: "Lakshmi Karthik",
  mentorName: "Dr. Meenakshi Sundaram",
  mentorId: "MTR-CSE-014",
  mentorEmail: "meenakshi.s@faculty.thgroups.edu",
  leapTier: "SUPER",
  photoUrl: null,
  signatureUrl: DEFAULT_MOCK_STUDENT_SIGNATURE_URL,
};

const STUDENT_MEDIA_STORAGE_KEY = "sgi-2-student-media";

export interface StoredStudentMedia {
  photoUrl?: string | null;
  signatureUrl?: string | null;
  signatureName?: string;
}

function readAllStoredStudentMedia(): Record<string, StoredStudentMedia> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STUDENT_MEDIA_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, StoredStudentMedia>) : {};
  } catch {
    return {};
  }
}

export function getStudentMedia(rollNo: string = MOCK_PROFILE.rollNo): StoredStudentMedia {
  const key = rollNo.trim().toUpperCase() || MOCK_PROFILE.rollNo;
  const all = readAllStoredStudentMedia();
  return all[key] ?? all[MOCK_PROFILE.rollNo] ?? {};
}

export function saveStudentMedia(
  rollNo: string,
  patch: StoredStudentMedia
): void {
  if (typeof window === "undefined") return;
  const key = rollNo.trim().toUpperCase() || MOCK_PROFILE.rollNo;
  const all = readAllStoredStudentMedia();
  all[key] = { ...(all[key] ?? {}), ...patch };
  try {
    window.localStorage.setItem(STUDENT_MEDIA_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors in mock preview
  }
}

export function getResolvedStudentProfile(override?: {
  name?: string;
  rollNo?: string;
}): StudentProfileSummary {
  const rollNo = override?.rollNo?.trim() || MOCK_PROFILE.rollNo;
  const stored = getStudentMedia(rollNo);
  return {
    ...MOCK_PROFILE,
    name: override?.name?.trim() || MOCK_PROFILE.name,
    rollNo,
    photoUrl: stored.photoUrl !== undefined ? stored.photoUrl : MOCK_PROFILE.photoUrl,
    signatureUrl:
      stored.signatureUrl !== undefined
        ? stored.signatureUrl
        : MOCK_PROFILE.signatureUrl,
  };
}

export const MOCK_SEMESTER_TRENDS: SemesterTrendPoint[] = [
  { semester: "Sem 1", semesterNumber: 1, sgi: 7.82, gpa: 8.1, cgpa: 8.1, attendancePct: 88.5, credits: 22 },
  { semester: "Sem 2", semesterNumber: 2, sgi: 8.15, gpa: 8.35, cgpa: 8.23, attendancePct: 91.0, credits: 23 },
  { semester: "Sem 3", semesterNumber: 3, sgi: 8.42, gpa: 8.6, cgpa: 8.35, attendancePct: 89.2, credits: 24 },
  { semester: "Sem 4", semesterNumber: 4, sgi: 8.75, gpa: 8.85, cgpa: 8.48, attendancePct: 92.4, credits: 24 },
  { semester: "Sem 5", semesterNumber: 5, sgi: 8.75, gpa: 8.92, cgpa: 8.57, attendancePct: 90.8, credits: 22 },
];

export const MOCK_SGI_PILLARS: SgiPillarBreakdown[] = [
  { pillar: "Academic", weightLabel: "Mock Sample", weightPercent: 40, score: 8.75, maxScore: 10 },
  { pillar: "Skills", weightLabel: "Mock Sample", weightPercent: 20, score: 9.0, maxScore: 10 },
  { pillar: "Projects", weightLabel: "Mock Sample", weightPercent: 10, score: 8.0, maxScore: 10 },
  { pillar: "Activities", weightLabel: "Mock Sample", weightPercent: 20, score: 8.5, maxScore: 10 },
  { pillar: "Discipline", weightLabel: "Mock Sample", weightPercent: 10, score: 9.5, maxScore: 10 },
];

export const MOCK_ALL_SEMESTERS: SemesterRecord[] = [
  {
    id: "sem-1",
    semesterNumber: 1,
    academicYear: "2022 – 2023",
    status: "Finalized",
    startDate: "2022-08-18",
    endDate: "2022-12-22",
    gpa: 8.1,
    cgpa: 8.1,
    sgiScore: 7.82,
    attendancePct: 88.5,
    earnedCredits: 22,
    plannedCredits: 22,
    approvalStatus: "Approved",
    mentorRemarks: "Finalized first-semester foundational record.",
    subjects: [
      {
        id: "sub-101",
        semesterNumber: 1,
        code: "MA1101",
        name: "Engineering Mathematics I",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Prof. R. Narayanan",
        cat1: { state: "published", score: 80, maxScore: 100 },
        cat2: { state: "published", score: 84, maxScore: 100 },
        cat3: { state: "published", score: 86, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 18, maxScore: 20 },
        finalCa: { state: "published", score: 85, maxScore: 100 },
        endSemExam: { state: "published", score: 82, maxScore: 100 },
        grade: "A+",
        resultStatus: "Approved",
      },
      {
        id: "sub-102",
        semesterNumber: 1,
        code: "CS1102",
        name: "Problem Solving & C Programming",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Dr. S. Kavitha",
        cat1: { state: "published", score: 85, maxScore: 100 },
        cat2: { state: "published", score: 88, maxScore: 100 },
        cat3: { state: "published", score: 90, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 89, maxScore: 100 },
        endSemExam: { state: "published", score: 87, maxScore: 100 },
        grade: "A+",
        resultStatus: "Approved",
      },
    ],
  },
  {
    id: "sem-2",
    semesterNumber: 2,
    academicYear: "2022 – 2023",
    status: "Finalized",
    startDate: "2023-01-23",
    endDate: "2023-05-26",
    gpa: 8.35,
    cgpa: 8.23,
    sgiScore: 8.15,
    attendancePct: 91.0,
    earnedCredits: 23,
    plannedCredits: 23,
    approvalStatus: "Approved",
    mentorRemarks: "Consistent attendance and laboratory scores.",
    subjects: [
      {
        id: "sub-201",
        semesterNumber: 2,
        code: "CS1201",
        name: "Data Structures & Algorithms",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Dr. M. Sundaram",
        cat1: { state: "published", score: 86, maxScore: 100 },
        cat2: { state: "published", score: 89, maxScore: 100 },
        cat3: { state: "published", score: 92, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 90, maxScore: 100 },
        endSemExam: { state: "published", score: 88, maxScore: 100 },
        grade: "S",
        resultStatus: "Approved",
      },
      {
        id: "sub-202",
        semesterNumber: 2,
        code: "CS1202",
        name: "Digital Logic Design",
        category: "Core Theory",
        credits: 3,
        isInternal: true,
        facultyName: "Prof. V. Arvind",
        cat1: { state: "published", score: 78, maxScore: 100 },
        cat2: { state: "published", score: 82, maxScore: 100 },
        cat3: { state: "published", score: 84, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 17, maxScore: 20 },
        finalCa: { state: "published", score: 82, maxScore: 100 },
        endSemExam: { state: "published", score: 80, maxScore: 100 },
        grade: "A",
        resultStatus: "Approved",
      },
    ],
  },
  {
    id: "sem-3",
    semesterNumber: 3,
    academicYear: "2023 – 2024",
    status: "Finalized",
    startDate: "2023-08-07",
    endDate: "2023-12-15",
    gpa: 8.6,
    cgpa: 8.35,
    sgiScore: 8.42,
    attendancePct: 89.2,
    earnedCredits: 24,
    plannedCredits: 24,
    approvalStatus: "Approved",
    mentorRemarks: "Strong improvement in Operating Systems and DBMS.",
    subjects: [
      {
        id: "sub-301",
        semesterNumber: 3,
        code: "CS2301",
        name: "Operating Systems",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Prof. K. Subramanian",
        cat1: { state: "published", score: 84, maxScore: 100 },
        cat2: { state: "published", score: 87, maxScore: 100 },
        cat3: { state: "published", score: 88, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 18, maxScore: 20 },
        finalCa: { state: "published", score: 87, maxScore: 100 },
        endSemExam: { state: "published", score: 85, maxScore: 100 },
        grade: "A+",
        resultStatus: "Approved",
      },
      {
        id: "sub-302",
        semesterNumber: 3,
        code: "CS2302",
        name: "Database Management Systems",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Dr. P. Gayathri",
        cat1: { state: "published", score: 88, maxScore: 100 },
        cat2: { state: "published", score: 90, maxScore: 100 },
        cat3: { state: "published", score: 91, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 90, maxScore: 100 },
        endSemExam: { state: "published", score: 89, maxScore: 100 },
        grade: "S",
        resultStatus: "Approved",
      },
    ],
  },
  {
    id: "sem-4",
    semesterNumber: 4,
    academicYear: "2023 – 2024",
    status: "Completed",
    startDate: "2024-01-22",
    endDate: "2024-05-24",
    gpa: 8.85,
    cgpa: 8.48,
    sgiScore: 8.75,
    attendancePct: 92.4,
    earnedCredits: 24,
    plannedCredits: 24,
    approvalStatus: "Approved",
    mentorRemarks: "All Semester 4 academic and SGI milestones verified.",
    subjects: [
      {
        id: "sub-401",
        semesterNumber: 4,
        code: "CS2401",
        name: "Computer Networks",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Prof. N. Balaji",
        cat1: { state: "published", score: 89, maxScore: 100 },
        cat2: { state: "published", score: 91, maxScore: 100 },
        cat3: { state: "published", score: 90, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 90, maxScore: 100 },
        endSemExam: { state: "published", score: 88, maxScore: 100 },
        grade: "S",
        resultStatus: "Approved",
      },
      {
        id: "sub-402",
        semesterNumber: 4,
        code: "CS2402",
        name: "Software Engineering",
        category: "Core Theory",
        credits: 3,
        isInternal: true,
        facultyName: "Dr. R. Priya",
        cat1: { state: "published", score: 85, maxScore: 100 },
        cat2: { state: "published", score: 86, maxScore: 100 },
        cat3: { state: "published", score: 88, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 18, maxScore: 20 },
        finalCa: { state: "published", score: 87, maxScore: 100 },
        endSemExam: { state: "published", score: 86, maxScore: 100 },
        grade: "A+",
        resultStatus: "Approved",
      },
    ],
  },
  {
    id: "sem-5",
    semesterNumber: 5,
    academicYear: "2026 – 2027",
    status: "In Progress",
    startDate: "2026-07-20",
    endDate: "2026-12-20",
    gpa: 8.92,
    cgpa: 8.57,
    sgiScore: 8.75,
    attendancePct: 90.8,
    earnedCredits: 22,
    plannedCredits: 22,
    approvalStatus: "Pending Review",
    mentorRemarks: "Final CA documentation submitted (APR-504). End-semester examination results pending publication.",
    subjects: [
      {
        id: "sub-501",
        semesterNumber: 5,
        code: "CS3501",
        name: "Distributed Systems",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Dr. Meenakshi Sundaram",
        cat1: { state: "published", score: 88, maxScore: 100 },
        cat2: { state: "published", score: 91, maxScore: 100 },
        cat3: { state: "published", score: 89, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 90.5, maxScore: 100 },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Approved",
      },
      {
        id: "sub-502",
        semesterNumber: 5,
        code: "CS3502",
        name: "Compiler Design",
        category: "Core Theory",
        credits: 4,
        isInternal: true,
        facultyName: "Prof. G. Karthikeyan",
        cat1: { state: "published", score: 82, maxScore: 100 },
        cat2: { state: "published", score: 85, maxScore: 100 },
        cat3: { state: "published", score: 87, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 17, maxScore: 20 },
        finalCa: { state: "published", score: 86, maxScore: 100 },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Approved",
      },
      {
        id: "sub-503",
        semesterNumber: 5,
        code: "CS3503",
        name: "Machine Learning Foundations",
        category: "Professional Elective",
        credits: 3,
        isInternal: true,
        facultyName: "Dr. Ananya Krishnan",
        cat1: { state: "published", score: 92, maxScore: 100 },
        cat2: { state: "published", score: 94, maxScore: 100 },
        cat3: { state: "published", score: 90, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 19, maxScore: 20 },
        finalCa: { state: "published", score: 93, maxScore: 100 },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Pending Approval",
      },
      {
        id: "sub-504",
        semesterNumber: 5,
        code: "CS3504",
        name: "Cloud Native Architecture",
        category: "Professional Elective",
        credits: 3,
        isInternal: true,
        facultyName: "Prof. T. Vignesh",
        cat1: { state: "published", score: 84, maxScore: 100 },
        cat2: { state: "nil" },
        cat3: { state: "published", score: 86, maxScore: 100 },
        assignmentOrPractical: { state: "published", score: 18, maxScore: 20 },
        finalCa: { state: "published", score: 85, maxScore: 100 },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Pending Approval",
      },
      {
        id: "sub-505",
        semesterNumber: 5,
        code: "CS3505",
        name: "Computer Networks Lab",
        category: "Lab / Practical",
        credits: 2,
        isInternal: false,
        facultyName: "Prof. N. Balaji",
        cat1: { state: "not_applicable" },
        cat2: { state: "not_applicable" },
        cat3: { state: "not_applicable" },
        assignmentOrPractical: { state: "published", score: 47, maxScore: 50 },
        finalCa: { state: "published", score: 94, maxScore: 100 },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Approved",
      },
      {
        id: "sub-506",
        semesterNumber: 5,
        code: "OE3501",
        name: "Product Innovation & Design",
        category: "Open Elective",
        credits: 3,
        isInternal: false,
        facultyName: "Dr. H. Vasudevan",
        cat1: { state: "not_applicable" },
        cat2: { state: "not_applicable" },
        cat3: { state: "not_applicable" },
        assignmentOrPractical: { state: "not_published" },
        finalCa: { state: "not_published" },
        endSemExam: { state: "not_published" },
        grade: null,
        resultStatus: "Not Published",
      },
      {
        id: "sub-507",
        semesterNumber: 5,
        code: "AC3501",
        name: "Technical Ethics & Seminar",
        category: "Audit / Seminar",
        credits: 0,
        isInternal: true,
        facultyName: "Dr. Meenakshi Sundaram",
        cat1: { state: "absent" },
        cat2: { state: "not_attempted" },
        cat3: { state: "not_published" },
        assignmentOrPractical: { state: "not_applicable" },
        finalCa: { state: "not_published" },
        endSemExam: { state: "not_applicable" },
        grade: null,
        resultStatus: "Not Published",
      },
    ],
  },
  {
    id: "sem-6",
    semesterNumber: 6,
    academicYear: "2026 – 2027",
    status: "Upcoming",
    startDate: "2027-01-18",
    endDate: "2027-05-20",
    gpa: null,
    cgpa: null,
    sgiScore: null,
    attendancePct: null,
    earnedCredits: 0,
    plannedCredits: 22,
    approvalStatus: "Not Started",
    mentorRemarks: "Semester registration opens after Semester 5 attendance closure.",
    subjects: [],
  },
  {
    id: "sem-7",
    semesterNumber: 7,
    academicYear: "2027 – 2028",
    status: "Upcoming",
    startDate: "2027-07-26",
    endDate: "2027-11-30",
    gpa: null,
    cgpa: null,
    sgiScore: null,
    attendancePct: null,
    earnedCredits: 0,
    plannedCredits: 20,
    approvalStatus: "Not Started",
    mentorRemarks: "Upcoming pre-final academic semester.",
    subjects: [],
  },
  {
    id: "sem-8",
    semesterNumber: 8,
    academicYear: "2027 – 2028",
    status: "Upcoming",
    startDate: "2028-01-17",
    endDate: "2028-05-15",
    gpa: null,
    cgpa: null,
    sgiScore: null,
    attendancePct: null,
    earnedCredits: 0,
    plannedCredits: 16,
    approvalStatus: "Not Started",
    mentorRemarks: "Upcoming capstone project & final semester.",
    subjects: [],
  },
];

export const MOCK_CURRENT_SUBJECTS: SubjectMarkRow[] = [
  { code: "CS3501", name: "Distributed Systems", credits: 4, isInternal: true, cat1: 88, cat2: 91, cat3: 89, finalCaPercent: 90.5, status: "Verified" },
  { code: "CS3502", name: "Compiler Design", credits: 4, isInternal: true, cat1: 82, cat2: 85, cat3: 87, finalCaPercent: 86.0, status: "Verified" },
  { code: "CS3503", name: "Machine Learning Foundations", credits: 3, isInternal: true, cat1: 92, cat2: 94, cat3: 90, finalCaPercent: 93.0, status: "CA Submitted" },
  { code: "CS3504", name: "Cloud Native Architecture", credits: 3, isInternal: true, cat1: 84, cat2: "NIL", cat3: 86, finalCaPercent: 85.0, status: "CA Submitted" },
  { code: "CS3505", name: "Computer Networks Lab", credits: 2, isInternal: false, cat1: null, cat2: null, cat3: null, finalCaPercent: 94.0, status: "Verified" },
  { code: "OE3501", name: "Product Innovation & Design", credits: 3, isInternal: false, cat1: null, cat2: null, cat3: null, finalCaPercent: null, status: "In Progress" },
];

export const MOCK_CAT_SUMMARIES: CatExamSummary[] = [
  { exam: "CAT 1", averageScore: 86.5, conductedCount: 4, totalInternalCount: 4, highestScore: 92, note: "All 4 credited internal courses evaluated" },
  { exam: "CAT 2", averageScore: 90.0, conductedCount: 3, totalInternalCount: 4, highestScore: 94, note: "CS3504 marked NIL and excluded cleanly" },
  { exam: "CAT 3", averageScore: 88.0, conductedCount: 4, totalInternalCount: 4, highestScore: 90, note: "Zero-credit audit subjects excluded from average" },
];

export const MOCK_APPROVALS: ApprovalItem[] = [
  { id: "APR-504", type: "Final CA Marks", semester: 5, submittedAt: "2 hours ago", status: "pending", reviewer: "Dr. Meenakshi Sundaram", remarks: "Awaiting CA sheet verification." },
  { id: "APR-498", type: "CAT & Attendance Verification", semester: 5, submittedAt: "4 days ago", status: "approved", reviewer: "Dr. Meenakshi Sundaram", remarks: "Verified against uploaded CAT sheets." },
  { id: "APR-471", type: "Credit Subjects Update", semester: 5, submittedAt: "2 weeks ago", status: "approved", reviewer: "Dr. Meenakshi Sundaram", remarks: "Non-internal lab & elective added." },
  { id: "APR-442", type: "SGI Calculation Submission", semester: 4, submittedAt: "May 2026", status: "approved", reviewer: "Dr. Meenakshi Sundaram", remarks: "Semester 4 SGI finalized at 8.75." },
  { id: "APR-419", type: "Final CA Correction", semester: 4, submittedAt: "Apr 2026", status: "rejected", reviewer: "Dr. Meenakshi Sundaram", remarks: "Attach signed lab evaluation copy before resubmission." },
];

export const MOCK_MILESTONES: UpcomingMilestone[] = [
  { id: "MS-1", title: "LEAP Aptitude Mock Drive #4", category: "LEAP", dateLabel: "12 Dec · 10:00 AM", detail: "Tier: SUPER · Max 100 marks (Sample)", targetPath: "/leap" },
  { id: "MS-2", title: "Semester 5 SGI Submission Window", category: "Academic", dateLabel: "18 Dec · Due", detail: "Complete Final CA approval before SGI review", targetPath: "/academics" },
  { id: "MS-3", title: "Department Notice: Cloud Lab Record Review", category: "Announcement", dateLabel: "Posted by Dr. Meenakshi", detail: "Submit experiments 1–8 before Friday 4:00 PM.", targetPath: "/notifications" },
  { id: "MS-4", title: "Institutional Attendance Threshold", category: "Attendance", dateLabel: "90.8% Current", detail: "Above 80% minimum standing (H1/H5 rule)", targetPath: "/attendance" },
];

export const MOCK_CODING_PROFILES: CodingProfileStat[] = [
  {
    id: "cp-lc",
    platform: "LeetCode",
    handle: "@aarav_karthik22",
    profileUrl: "https://leetcode.com",
    totalSolvedOrRepos: 248,
    metricUnit: "Problems Solved",
    easyCount: 112,
    mediumCount: 108,
    hardCount: 28,
    streakLabel: "32-Day Active Streak",
    ratingOrBadgeLabel: "Contest Rating: 1,642 (Mock)",
    recentLogs: ["Course Schedule II (Medium)", "Network Delay Time (Medium)", "Edit Distance (Medium)"],
  },
  {
    id: "cp-hr",
    platform: "HackerRank",
    handle: "@aarav_22cse048",
    profileUrl: "https://hackerrank.com",
    totalSolvedOrRepos: 5,
    metricUnit: "Gold Badges",
    streakLabel: "Problem Solving 5★",
    ratingOrBadgeLabel: "SQL Gold · Python Gold · Java Silver",
    certificateNote: "Verified HackerRank SQL (Intermediate)",
    recentLogs: ["Advanced Joins & Window Functions", "Tree Traversal Challenges"],
  },
  {
    id: "cp-gh",
    platform: "GitHub",
    handle: "@aarav-cse",
    profileUrl: "https://github.com",
    totalSolvedOrRepos: 18,
    metricUnit: "Repositories",
    streakLabel: "412 Annual Contributions",
    ratingOrBadgeLabel: "3 Academic Capstone Projects",
    recentLogs: ["distributed-task-queue", "campus-energy-optimizer", "compiler-lexer-ts"],
  },
];

export const MOCK_HACKATHONS: HackathonEntry[] = [
  {
    id: "HACK-1",
    name: "State Inter-Collegiate Smart Innovation Hackathon",
    organizer: "Department of Technical Education",
    date: "14 Nov 2026",
    teamInfo: "Team VoltSense (4 Members · Team Leader)",
    problemStatement: "Real-time campus microgrid energy anomaly detection.",
    participationStatus: "Finalist",
    achievementLabel: "Top 5 Finalist & Best UI Prototype",
    evidenceName: "Finalist_Certificate_Nov2026.pdf",
    verificationStatus: "Verified",
  },
  {
    id: "HACK-2",
    name: "TH GROUPS 24-Hour CodeSprint",
    organizer: "TH GROUPS Innovation Cell",
    date: "22 Aug 2026",
    teamInfo: "Team StackFlow (3 Members · Member)",
    problemStatement: "Automated academic timetable conflict checker.",
    participationStatus: "Winner",
    achievementLabel: "2nd Place · Institutional Track",
    evidenceName: "CodeSprint_Award.pdf",
    verificationStatus: "Verified",
  },
];

export const MOCK_CERTIFICATIONS: CertificationEntry[] = [
  {
    id: "CERT-1",
    courseName: "Database Engineering & SQL Query Optimization",
    provider: "NPTEL / Institutional Credit Track",
    completionDate: "18 Sep 2026",
    duration: "8 Weeks",
    certificateUrl: "https://nptel.ac.in",
    verificationStatus: "Verified",
  },
  {
    id: "CERT-2",
    courseName: "Cloud Foundations & Container Essentials",
    provider: "Coursera",
    completionDate: "02 Nov 2026",
    duration: "24 Hours",
    certificateUrl: "https://coursera.org",
    verificationStatus: "Pending Verification",
  },
];

export const MOCK_TECHNICAL_ACTIVITIES: TechnicalActivityEntry[] = [
  {
    id: "TECH-1",
    title: "Distributed Microservices & Observability Workshop",
    activityType: "Workshop",
    organizer: "TH GROUPS Technical Cell",
    dateLabel: "19 Oct 2026",
    roleLabel: "Participant",
    evidenceName: "Microservices_Workshop_Cert.pdf",
    verificationStatus: "Verified",
  },
  {
    id: "TECH-2",
    title: "IEEE Student Paper Presentation on Edge AI",
    activityType: "Paper Presentation",
    organizer: "CSE Research Forum",
    dateLabel: "04 Oct 2026",
    roleLabel: "Co-Presenter",
    verificationStatus: "Pending Verification",
  },
];

export const MOCK_ATTENDANCE_SUBJECTS: AttendanceSubjectSummary[] = [
  { id: "att-1", code: "CS3501", subject: "Distributed Systems", conducted: 44, present: 40, absent: 2, odApproved: 2, percentage: 95.5, publishState: "Published" },
  { id: "att-2", code: "CS3502", subject: "Compiler Design", conducted: 42, present: 37, absent: 4, odApproved: 1, percentage: 90.5, publishState: "Published" },
  { id: "att-3", code: "CS3503", subject: "Machine Learning Foundations", conducted: 38, present: 34, absent: 3, odApproved: 1, percentage: 92.1, publishState: "Published" },
  { id: "att-4", code: "CS3504", subject: "Cloud Native Architecture", conducted: 36, present: 28, absent: 8, odApproved: 0, percentage: 77.8, publishState: "Published" },
  { id: "att-5", code: "CS3505", subject: "Computer Networks Lab", conducted: 24, present: 22, absent: 2, odApproved: 0, percentage: 91.7, publishState: "Pending Sync" },
];

export const MOCK_DAILY_ATTENDANCE: DailyAttendanceRecord[] = [
  { id: "d-1", date: "2026-12-05", dateLabel: "05 Dec 2026", dayLabel: "Sat", morningH1: "HOLIDAY", afternoonH5: "HOLIDAY", summaryStatus: "Holiday", unitCredit: "Excluded", subjectBreakdown: "Weekend Holiday" },
  { id: "d-2", date: "2026-12-04", dateLabel: "04 Dec 2026", dayLabel: "Fri", morningH1: "PRESENT", afternoonH5: "PRESENT", summaryStatus: "Present", unitCredit: "1.0 / 1.0", subjectBreakdown: "CS3501, CS3502, CS3503, CS3505" },
  { id: "d-3", date: "2026-12-03", dateLabel: "03 Dec 2026", dayLabel: "Thu", morningH1: "PRESENT", afternoonH5: "OD", summaryStatus: "OD", unitCredit: "1.0 / 1.0", subjectBreakdown: "H1 Present · H5–H7 Approved OD" },
  { id: "d-4", date: "2026-12-02", dateLabel: "02 Dec 2026", dayLabel: "Wed", morningH1: "PRESENT", afternoonH5: "ABSENT", summaryStatus: "Half Day", unitCredit: "0.5 / 1.0", subjectBreakdown: "H1 CS3502 Present · H5 CS3504 Absent" },
  { id: "d-5", date: "2026-12-01", dateLabel: "01 Dec 2026", dayLabel: "Tue", morningH1: "PRESENT", afternoonH5: "PRESENT", summaryStatus: "Present", unitCredit: "1.0 / 1.0", subjectBreakdown: "All 6 scheduled hours Present" },
  { id: "d-6", date: "2026-11-30", dateLabel: "30 Nov 2026", dayLabel: "Mon", morningH1: "NOT_MARKED", afternoonH5: "PRESENT", summaryStatus: "Half Day", unitCredit: "0.5 / 0.5", subjectBreakdown: "H1 Faculty Substitution Pending" },
  { id: "d-7", date: "2026-11-28", dateLabel: "28 Nov 2026", dayLabel: "Sat", morningH1: "HOLIDAY", afternoonH5: "HOLIDAY", summaryStatus: "Holiday", unitCredit: "Excluded", subjectBreakdown: "4th Saturday Holiday" },
  { id: "d-8", date: "2026-11-27", dateLabel: "27 Nov 2026", dayLabel: "Fri", morningH1: "ABSENT", afternoonH5: "ABSENT", summaryStatus: "Absent", unitCredit: "0.0 / 1.0", subjectBreakdown: "Medical Leave (Unregularized)" },
  { id: "d-9", date: "2026-11-26", dateLabel: "26 Nov 2026", dayLabel: "Thu", morningH1: "PRESENT", afternoonH5: "PRESENT", summaryStatus: "Present", unitCredit: "1.0 / 1.0", subjectBreakdown: "All scheduled hours Present" },
];

export const MOCK_OD_REQUESTS: OdRequestRecord[] = [
  {
    id: "OD-214",
    type: "OD Request",
    dateFrom: "2026-12-03",
    dateTo: "2026-12-03",
    hoursLabel: "Afternoon (H5–H7)",
    reason: "Smart Innovation Hackathon Internal Demo",
    attachmentName: "Hackathon_Permission_Letter.pdf",
    status: "approved",
    mentorRemarks: "Verified with hackathon coordinator list.",
    submittedAt: "01 Dec 2026",
  },
  {
    id: "OD-221",
    type: "OD Request",
    dateFrom: "2026-12-11",
    dateTo: "2026-12-11",
    hoursLabel: "Full Day (H1–H7)",
    reason: "LEAP Cloud Architecture Technical Seminar",
    attachmentName: "LEAP_Invite_Notice.pdf",
    status: "pending",
    submittedAt: "04 Dec 2026",
  },
  {
    id: "OD-209",
    type: "Attendance Regularization",
    dateFrom: "2026-11-27",
    dateTo: "2026-11-27",
    hoursLabel: "Full Day (H1–H7)",
    reason: "Missed H1 scan during biometric sync delay",
    status: "rejected",
    mentorRemarks: "No faculty confirmation attached for afternoon session.",
    submittedAt: "28 Nov 2026",
  },
];

export const MOCK_TIMETABLE: TimetableSlot[] = [
  { day: "Mon", hour: "H1", timeRange: "08:45 AM – 09:35 AM", code: "CS3501", subject: "Distributed Systems", faculty: "Dr. Meenakshi", room: "CSE-301" },
  { day: "Mon", hour: "H2", timeRange: "09:35 AM – 10:25 AM", code: "CS3502", subject: "Compiler Design", faculty: "Prof. Karthikeyan", room: "CSE-301" },
  { day: "Mon", hour: "H5", timeRange: "01:25 PM – 02:15 PM", code: "CS3505", subject: "Networks Lab", faculty: "Prof. Balaji", room: "LAB-2" },
  { day: "Tue", hour: "H1", timeRange: "08:45 AM – 09:35 AM", code: "CS3503", subject: "ML Foundations", faculty: "Dr. Ananya", room: "CSE-301" },
  { day: "Tue", hour: "H3", timeRange: "10:45 AM – 11:35 AM", code: "CS3504", subject: "Cloud Native Arch.", faculty: "Prof. Vignesh", room: "CSE-304" },
  { day: "Wed", hour: "H1", timeRange: "08:45 AM – 09:35 AM", code: "CS3502", subject: "Compiler Design", faculty: "Prof. Karthikeyan", room: "CSE-301" },
  { day: "Wed", hour: "H5", timeRange: "01:25 PM – 02:15 PM", code: "CS3504", subject: "Cloud Native Arch.", faculty: "Prof. Vignesh", room: "CSE-304" },
  { day: "Thu", hour: "H1", timeRange: "08:45 AM – 09:35 AM", code: "CS3501", subject: "Distributed Systems", faculty: "Dr. Meenakshi", room: "CSE-301" },
  { day: "Thu", hour: "H5", timeRange: "01:25 PM – 02:15 PM", code: "OE3501", subject: "Product Innovation", faculty: "Dr. Vasudevan", room: "SEM-1" },
  { day: "Fri", hour: "H1", timeRange: "08:45 AM – 09:35 AM", code: "CS3503", subject: "ML Foundations", faculty: "Dr. Ananya", room: "CSE-301" },
  { day: "Fri", hour: "H5", timeRange: "01:25 PM – 02:15 PM", code: "CS3501", subject: "Distributed Systems", faculty: "Dr. Meenakshi", room: "CSE-301" },
];

export const MOCK_LEAP_PROGRAMMES: LeapProgramme[] = [
  { id: "LP-1", title: "PACC SUPER — Product Engineering Track", category: "Core DSA & System Design", coordinator: "Dr. Meenakshi Sundaram", sessionsCount: 16, status: "Enrolled", eligibility: "Tier: SUPER" },
  { id: "LP-2", title: "Cloud & Backend Engineering Bootcamp", category: "Full-Stack Specialization", coordinator: "TH GROUPS Placement Cell", sessionsCount: 8, status: "Available", eligibility: "Open to Active LEAP Members" },
  { id: "LP-3", title: "Quantitative Aptitude & Reasoning Foundation", category: "Pre-Placement Screening", coordinator: "Career Readiness Team", sessionsCount: 10, status: "Completed", eligibility: "Completed Sem 4" },
];

export const MOCK_LEAP_SESSIONS: LeapTrainingSessionItem[] = [
  { id: "LS-15", sessionNumber: 15, track: "Mock Technical Drill", title: "Dynamic Programming & SQL Query Sprint", dateLabel: "10 Dec 2026", timeLabel: "02:00 PM – 04:00 PM", status: "SCHEDULED" },
  { id: "LS-14", sessionNumber: 14, track: "System Design & DSA", title: "Graphs, Shortest Paths & Caching Strategies", dateLabel: "03 Dec 2026", timeLabel: "02:00 PM – 04:00 PM", status: "CONDUCTED", attendance: "PRESENT" },
  { id: "LS-13", sessionNumber: 13, track: "Aptitude & Reasoning", title: "Permutations, Probability & Data Sufficiency", dateLabel: "29 Nov 2026", timeLabel: "10:00 AM – 12:00 PM", status: "CONDUCTED", attendance: "PRESENT" },
  { id: "LS-12", sessionNumber: 12, track: "Core CS Interview Prep", title: "DBMS Normalization & Concurrency Review", dateLabel: "25 Nov 2026", timeLabel: "02:00 PM – 04:00 PM", status: "SUSPENDED" },
];

export const MOCK_LEAP_TESTS: LeapMockTestItem[] = [
  { id: "LT-04", title: "LEAP Aptitude Mock Drive #4", dateLabel: "12 Dec 2026 · 10:00 AM", duration: "90 mins", maxMarks: 100, scoredMarks: null, status: "UPCOMING", remarks: "Quantitative, Logical Reasoning & Coding" },
  { id: "LT-03", title: "DSA & Problem Solving Assessment #3", dateLabel: "22 Nov 2026", duration: "120 mins", maxMarks: 100, scoredMarks: 86, status: "PUBLISHED", remarks: "Strong graph traversal timing" },
  { id: "LT-02", title: "Aptitude & Verbal Screening #2", dateLabel: "08 Nov 2026", duration: "60 mins", maxMarks: 100, scoredMarks: 81, status: "PUBLISHED", remarks: "Balanced speed across sections" },
];

export const MOCK_LEAP_RESOURCES: LeapResourceItem[] = [
  { id: "LR-1", title: "150 Curated DSA Interview Patterns", topic: "Algorithms & Data Structures", format: "Problem Sheet", updatedAt: "Dec 2026" },
  { id: "LR-2", title: "System Design Fundamentals for Campus Drives", topic: "Architecture & Caching", format: "PDF Guide", updatedAt: "Nov 2026" },
  { id: "LR-3", title: "Mock Behavioral & Technical HR Checklist", topic: "Interview Prep", format: "PDF Guide", updatedAt: "Nov 2026" },
];

export const MOCK_CALENDAR_EVENTS: StudentCalendarEvent[] = [
  { id: "EV-1", date: "2026-12-05", timeLabel: "All Day", title: "Weekly Coding Challenge Review", category: "Workshop & Hackathon", locationOrMode: "Online · LeetCode", description: "Self-paced weekly 4-problem target.", targetPath: "/achievements" },
  { id: "EV-2", date: "2026-12-08", timeLabel: "04:00 PM", title: "Cloud Native Lab Record Submission", category: "Assignment Deadline", locationOrMode: "CSE Lab 2", description: "Submit verified experiments 1–8 to faculty.", targetPath: "/academics" },
  { id: "EV-3", date: "2026-12-10", timeLabel: "02:00 PM", title: "LEAP Session #15: DP & SQL Sprint", category: "LEAP Training", locationOrMode: "Placement Seminar Hall", description: "Mandatory session for SUPER tier students.", targetPath: "/leap" },
  { id: "EV-4", date: "2026-12-12", timeLabel: "10:00 AM", title: "LEAP Aptitude Mock Drive #4", category: "CAT & Exam", locationOrMode: "Assessment Lab A", description: "90-minute mock test (Max 100 marks).", targetPath: "/leap" },
  { id: "EV-5", date: "2026-12-15", timeLabel: "09:30 AM", title: "Academic Council Review & Mentor Meet", category: "Academic Event", locationOrMode: "Block B Room 204", description: "Pre-final CA and attendance review.", targetPath: "/academics" },
  { id: "EV-6", date: "2026-12-18", timeLabel: "05:00 PM", title: "Semester 5 SGI Window Deadline", category: "Assignment Deadline", locationOrMode: "SGI Portal", description: "Final date for mentor approval of Sem 5 items.", targetPath: "/sgi-growth" },
  { id: "EV-7", date: "2026-12-25", timeLabel: "All Day", title: "Christmas Institutional Holiday", category: "Holiday", locationOrMode: "Campus Closed", description: "No classes or scheduled assessments.", targetPath: "/attendance" },
];

export const MOCK_SGI_CONTRIBUTIONS: SgiContributionCategory[] = [
  { id: "sc-acad", name: "Academic Performance (CAT, GPA, CGPA)", verifiedItemsCount: 4, pendingItemsCount: 1, summaryLabel: "Sem 4 GPA 8.85 · Sem 5 CA Pending", status: "Verified Records Available", targetPath: "/academics" },
  { id: "sc-code", name: "Coding & Skill Certifications", verifiedItemsCount: 3, pendingItemsCount: 1, summaryLabel: "248 LeetCode solved · 2 certifications", status: "Verified Records Available", targetPath: "/achievements" },
  { id: "sc-proj", name: "Technical Projects", verifiedItemsCount: 2, pendingItemsCount: 1, summaryLabel: "2 verified projects · 1 main project pending", status: "Verified Records Available", targetPath: "/achievements" },
  { id: "sc-hack", name: "Hackathons & Workshops", verifiedItemsCount: 3, pendingItemsCount: 1, summaryLabel: "2 hackathons · 2 workshops/presentations", status: "Verified Records Available", targetPath: "/achievements" },
  { id: "sc-disc", name: "Institutional Attendance & Discipline", verifiedItemsCount: 5, pendingItemsCount: 0, summaryLabel: "90.8% mock H1/H5 attendance standing", status: "Verified Records Available", targetPath: "/attendance" },
];

export function getSgiGradeLabel(sgi: number): string {
  if (sgi >= 9.0) return "O (Excellent)";
  if (sgi >= 8.0) return "A (Very Good)";
  if (sgi >= 7.0) return "B (Good)";
  if (sgi >= 6.0) return "C (Average)";
  return "D (Needs Improvement)";
}
