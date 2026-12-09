# SGI 2.0 — Complete Implementation & Feature Parity Audit (Single-Page Edition)

# SGI 2.0 â€” Executive Completion & Parity Dashboard

**Audit Date:** 2026-12-05  
**Scope:** Complete code-level audit of `c:\xampp\htdocs\sgi-2.0\sgi-2.0` vs. `SGI-OLD-REFERENCE/` & Architecture Blueprint.  
**Rule Followed:** Strict read-only inspection; zero application or configuration files altered.

---

## 1. High-Level Readiness Metrics

| Metric | Result | Calculation & Evidence Basis |
|---|---|---|
| **Total Legacy Modules Audited** | **29 functional groups** (spanning all 75+ PHP endpoints, `api/`, `android/`, plus Blueprint extensions) | Audited across `SGI-OLD-REFERENCE/` and `docs/sgi_1_feature_inventory.md` (`#1â€“#42`). Diagnostic `test_*.php`/`sgi-8.9v/` excluded as **Deprecated (#29)**. |
| **Total SGI 2.0 Audited Pages / Modules** | **34** (`13 Student + 7 Mentor + 8 Admin + 6 Shared/Mobile`) | Counted 1:1 from Report 1 (`docs/audit/sgi_page_implementation_status.md`). |
| **Overall Project Implementation Readiness** | **56.8%** (`1932 / 34`) | Weighted mean of all 34 entries (`0.25*UI + 0.25*Func + 0.20*Logic/Val + 0.20*Backend + 0.10*Tests`). Low ceiling is driven by **0% Backend Integration** and **0% Automated Testing**. |
| **Student Portal Completion (13 pages)** | **62.7%** (`815 / 13`) | All 13 student routes are **Level 3 (Frontend Functional)** with interactive mock workflows and validations; pending Supabase DB/Storage + minor per-subject CA input gap. |
| **Mentor Portal Completion (7 pages)** | **62.1%** (`435 / 7`) | All 7 mentor routes are **Level 3 (Frontend Functional)**; pending Supabase RPCs, per-student distinct semester data, and hourly attendance marking sheet. |
| **Admin Portal Completion (8 pages)** | **45.9%** (`367 / 8`) | Net-new Blueprint portal: **2 pages at Level 3** (`Users`, `Attendance Lifecycle`) and **6 pages at Level 2 (UI Implemented)** (mostly static governance views). |
| **Shared & Auth Modules Completion (6 entries)** | **52.5%** (`315 / 6`; **63.0%** across the 5 web modules) | Login, Signup, Header Bell, AppShell/Guards, and Legal are **Level 3**; legacy `api/*` / Android push endpoints remain **Level 0 (Not Implemented)**. |
| **Old SGI 1.0 UI/Feature Surface Parity** | **96.4% UI represented** (`27/28` non-deprecated groups) Â· **64.3% full frontend flow parity** (`18/28`) | `18` legacy feature groups are **Backend pending** (complete UI/rules locally), `9` are **Partially implemented** (`32.1%`), and `1` (`api/` + Android wrapper) is **Missing** (`3.6%`). |

---

## 2. Pages Breakdown by Implementation Level

| Classification Level | Count | Percentage of 34 Modules | Exact Modules |
|---|---|---|---|
| **Level 5 â€“ Verified and Complete** | **0** | 0.0% | None (requires live backend + automated/E2E verification) |
| **Level 4 â€“ Backend Integrated** | **0** | 0.0% | None (zero `@supabase/supabase-js` or live API calls exist yet) |
| **Level 3 â€“ Frontend Functional** | **27** | 79.4% | **13 Student:** Dashboard, Academics, Semester Detail, SGI Growth, Attendance, Daily Activity, Achievements, LEAP, Calendar, Notifications/Announcements, Reports/Print, About/Contact, My Profile<br>**7 Mentor:** Dashboard/Students, Approvals, Attendance & OD, LEAP Console, Calendar, Announcements, Profile/About/Contact<br>**2 Admin:** Admin Users, Admin Attendance Lifecycle<br>**5 Shared:** Login/OTP, Signup, Notifications Bell, AppShell/Guards, Legal |
| **Level 2 â€“ UI Implemented** | **6** | 17.6% | **6 Admin:** Admin Overview Dashboard (static dept chart), Admin Academics Rules, Admin LEAP Oversight, Admin Broadcast Notices, Admin Institutional Reports, Admin System Settings |
| **Level 1 â€“ Basic Structure** | **0** | 0.0% | None |
| **Level 0 â€“ Not Implemented** | **1** | 2.9% | Legacy Mobile API & FCM Push Endpoints (`api/check_notifications.php`, `api/register_fcm.php`, `android/` wrapper) |

---

## 3. Unverified Items (Require Execution Environment / Backend)

1. **Automated Unit & Integration Testing (`0%`):** No Vitest/Jest tests exist to automatically assert `sgiRules.ts` edge cases or workflow state transitions.
2. **ESLint Code Check:** `npm.cmd run lint` fails (`LINT_EXIT=1`) because ESLint is not installed in `devDependencies`.
3. **Live Browser / Print Layout Verification:** Chrome DevTools inspection failed (`DevToolsActivePort` missing), leaving physical `@media print` A4 page breaks, dark-mode contrast inspection across modals, and 390px mobile viewport layouts **visually unverified in Chromium**.
4. **All Server Writes, Emails & File Uploads:** File storage (`<=1MB`/`<=2MB`/`<=5MB`), Resend OTP/contact dispatch, atomic approval commits, and Row-Level Security isolation remain unverified until Supabase integration.

---

## 4. Top 10 Issues Requiring Attention

| Priority | Category | Issue & Exact Location |
|---|---|---|
| **1 (Critical)** | Backend / Auth | **0% Backend & Spoofable Mock Auth:** All data lives in `mockStudentDatabase.ts` / `mockRoleDatabase.ts`; `MockAuthContext.resolveAssignedRole()` assigns roles via string prefix (`mtr-`, `admin`) and `sessionStorage`. Must integrate Supabase Auth + Postgres RLS before any deployment. |
| **2 (High)** | Feature Gap (Student) | **Missing Per-Subject CA Inputs in `Final CA Marks` Stage:** `SemesterDetailPage.tsx` (`lines 760â€“818`) omits editable `ca_scored` / `ca_max` per subject (`final_ca_marks.php`), showing a static `"Sample CA % Preview: 90.5%"`. |
| **3 (High)** | Feature Gap (Admin) | **6 Static Admin Governance Pages (Level 2):** `AdminGovernancePages.tsx` (`AdminAcademicsPage`, `AdminLeapPage`, `AdminAnnouncementsPage`, `AdminReportsPage`, `AdminSettingsPage`) & `AdminDashboardPage.tsx` chart lack write forms, filters, CSV exports, and CRUD actions. |
| **4 (High)** | Feature Gap (Mentor) | **Missing Hourly Session Marking Sheet (`H1â€“H12`) & Per-Student Data:** `MentorAttendancePage.tsx` only shows read-only student % and OD approve/reject (no hourly session marking UI), while `MentorDashboardPage.tsx` shows identical `MOCK_ALL_SEMESTERS` records regardless of which student is clicked. |
| **5 (High)** | Testing | **Zero Automated Tests + Missing ESLint Binary:** `0` unit/E2E tests anywhere; `npm.cmd run lint` exits with error `1` (`eslint` missing). |
| **6 (Medium)** | Mock Sync / State | **Isolated Page States Across Navigation:** Uploading student/mentor photos (`MyProfilePage`, `MentorProfileSupportPage`), adding semesters (`AcademicsPage`), clearing notifications (`NotificationsPage`), and adding calendar events (`MentorCalendarPage`) stay local and do not propagate across pages. |
| **7 (Medium)** | Mentor Approvals | **Generic Inspection Templates & Optional Reject Remarks:** `MentorApprovalsPage.tsx` inspection dialog renders static illustrative rows per type rather than per-item payloads and permits empty remarks on `Reject`. |
| **8 (Medium)** | Performance | **Oversized Production JS Chunk (`1,206.60 kB`):** `App.tsx` lacks `React.lazy()` route splitting by role/portal and triggers Vite's >500 kB warning. |
| **9 (Medium)** | Code Maintainability | **Large Components & Duplicated Helper:** 8 files exceed 600â€“1,400+ lines (`MentorLeapPage.tsx` 1,474 lines, `ReportsPage.tsx` 1,221 lines, `SemesterDetailPage.tsx` 1,072 lines); `getSgiGradeLabel` is duplicated in `sgiRules.ts` and `mockStudentDatabase.ts`. |
| **10 (Medium)** | Security / Mobile | **Google OAuth & Mobile Push APIs Deferred + URL Scheme Hygiene:** `LoginPage.tsx` Google button & `SignupPage.tsx` mentor check are mock placeholders; `isValidCodingProfileUrl()` checks domain hostnames (add explicit `https:` / `http:` scheme check); `api/*.php` FCM endpoints deferred to Edge Functions. |

---

## 5. Audit Documentation Index

1. **Page-by-Page Audit:** [sgi_page_implementation_status.md](file:///c:/xampp/htdocs/sgi-2.0/sgi-2.0/docs/audit/sgi_page_implementation_status.md)
2. **Feature Parity Matrix:** [sgi_feature_parity_status.md](file:///c:/xampp/htdocs/sgi-2.0/sgi-2.0/docs/audit/sgi_feature_parity_status.md)
3. **Business Logic Verification:** [sgi_business_logic_verification.md](file:///c:/xampp/htdocs/sgi-2.0/sgi-2.0/docs/audit/sgi_business_logic_verification.md)
4. **Technical Quality Report:** [sgi_technical_quality_report.md](file:///c:/xampp/htdocs/sgi-2.0/sgi-2.0/docs/audit/sgi_technical_quality_report.md)
5. **Completion Dashboard:** [sgi_completion_dashboard.md](file:///c:/xampp/htdocs/sgi-2.0/sgi-2.0/docs/audit/sgi_completion_dashboard.md)

---

# SGI 2.0 â€” Page-by-Page Implementation Status Audit

**Audit Type:** Read-Only Inspection Audit (No code or config modified)  
**Project Root:** `c:\xampp\htdocs\sgi-2.0\sgi-2.0`  
**Legacy Reference:** `SGI-OLD-REFERENCE/`  

## Classification & Scoring Methodology

### Implementation Levels
- **Level 0 â€“ Not Implemented**: No corresponding page or feature.
- **Level 1 â€“ Basic Structure**: Minimal scaffold/placeholder only.
- **Level 2 â€“ UI Implemented**: Visual layout/cards present using static mock data; interactive forms/mutations largely absent.
- **Level 3 â€“ Frontend Functional**: Forms, filters, tabs, modals, state updates, and client validation work cleanly using mock/local frontend state (`0%` live backend).
- **Level 4 â€“ Backend Integrated**: Live Supabase Auth/Postgres/Storage CRUD & RLS active.
- **Level 5 â€“ Verified and Complete**: End-to-end frontend + backend + security/edge tests verified passing.

### Overall Percentage Formula (Transparent Calculation)
$$\text{Overall \%} = 0.25(\text{UI}) + 0.25(\text{Functionality}) + 0.20(\text{Rules/Validation}) + 0.20(\text{Backend}) + 0.10(\text{Testing})$$
Where `Rules/Validation` is the mean of non-`N/A` scores between `Validation` and `Business logic`. When a page is purely static legal copy (`LegalPage`) or lacks applicable backend requirements, weights normalize across applicable dimensions and are noted explicitly. **Zero pages exceed Level 3 because Backend Integration = 0% and Automated Testing = 0% project-wide.**

---

## A. Student Portal Pages (13 Audited Pages / Route Modules)

| Page name | Role | Route | Old SGI reference | New SGI implementation | UI impl % | Func impl % | Backend % | Validation % | Business logic % | Testing % | Overall % | Status | Missing features | Issues |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Student Dashboard** | Student | `/dashboard` | `dashboard.php` | `src/features/student/dashboard/StudentDashboardPage.tsx` (+ 8 components) | 95% | 85% | 0% | N/A | 85% | 0% | **62%** | Level 3 â€“ Frontend Functional | Live persistence of profile photo/signature across views | Reads static `MOCK_PROFILE` / `MOCK_MENTOR_PROFILE`; edits on `/profile` don't propagate yet; live Chrome layout check blocked by DevTools port. |
| **Academics Overview & Analytics** | Student | `/academics` | `academics.php`, `add_semester.php`, `delete_semester.php`, `analytics.php`, `student_approvals.php`, `approvals.php` | `src/features/student/academics/AcademicsPage.tsx` | 95% | 90% | 0% | 85% | 90% | 0% | **64%** | Level 3 â€“ Frontend Functional | Backend persistence of created/deleted semesters across page reload | Local semester state in `AcademicsPage` doesn't update shared `MOCK_ALL_SEMESTERS` when navigating into `/academics/semester/:semNo`. |
| **Semester Detail & 6-Step Pipeline** | Student | `/academics/semester/:semNo` | `semester_detail.php`, `edit_subjects.php`, `cat1_marks.php`, `cat2_marks.php`, `cat3_marks.php`, `credit_subjects.php`, `verify_marks.php`, `final_ca_marks.php`, `calculate_sgi.php` | `src/features/student/academics/SemesterDetailPage.tsx` | 92% | 85% | 0% | 85% | 85% | 0% | **61%** | Level 3 â€“ Frontend Functional | Per-subject `ca_scored` / `ca_max` editable rows inside `Final CA Marks` tab; live push to mentor approval queue | `Final CA Marks` tab currently renders `GPA`, `CGPA`, file uploads, and static `"Sample CA % Preview: 90.5%"` instead of per-subject CA inputs (`final_ca_marks.php`). |
| **SGI Score & Growth History** | Student | `/sgi-growth` | `about.php` (SGI rubric) + progression | `src/features/student/sgi-growth/SgiGrowthPage.tsx` | 95% | 80% | 0% | N/A | 85% | 0% | **61%** | Level 3 â€“ Frontend Functional | Live drill-down filtering by semester | Relies on mock `MOCK_SGI_CONTRIBUTIONS` summary counters. |
| **Attendance & OD** | Student | `/attendance` | Blueprint Section 8 (`attendance.php` spec, absent from snapshot) | `src/features/student/attendance/AttendancePage.tsx` | 95% | 90% | 0% | 85% | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | Real-time attendance session sync & Cloudinary/Storage OD proofs | Withdraw/submit OD updates local state only. |
| **Daily Activity Tracker** | Student | `/activity-tracker` | SGI 2.0 Net-New (Blueprint) | `src/features/student/daily-activities/DailyActivityTrackerPage.tsx` | 95% | 90% | 0% | 85% | 80% | 0% | **63%** | Level 3 â€“ Frontend Functional | Server-side mentor verification & file upload persistence | Attachments store filename only (`attachmentName`). |
| **Achievements & Coding** | Student | `/achievements` | SGI 2.0 Expansion over `calculate_sgi.php` counts | `src/features/student/achievements/AchievementsCodingPage.tsx` | 95% | 85% | 0% | 80% | 80% | 0% | **61%** | Level 3 â€“ Frontend Functional | Live LeetCode/GitHub API stats sync | Uses `MOCK_CODING_PROFILES`, `MOCK_PROJECTS`, etc. |
| **LEAP Placement Suite** | Student | `/leap` | `leap.php`, `leap_apply.php`, `leap_activities.php`, `leap_announcements.php`, `leap_training.php`, `leap_tests.php`, `leap_results.php`, `leap_progress.php`, `leap_profile_edit.php` | `src/features/student/placement/LeapPlacementPage.tsx` | 95% | 90% | 0% | 90% | 90% | 0% | **64%** | Level 3 â€“ Frontend Functional | `requireLeapMember()` hard redirect gate before membership is ACTIVE | In mock UI preview, setting application status to `PENDING`/`NOT_WILLING` still allows browsing Training/Tests tabs (useful for preview, differs from strict PHP redirect). |
| **Student Calendar** | Student | `/calendar` | `calendar.php` | `src/features/student/calendar/CalendarPage.tsx` | 95% | 90% | 0% | N/A | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | Live sync from `MentorCalendarPage` | Unlinked mentor empty message relies on static `MOCK_CALENDAR_EVENTS`. |
| **Notifications & Mentor Announcements** | Student | `/notifications`, `/announcements` | `notifications.php`, `announcements.php` | `src/features/student/notifications/NotificationsPage.tsx` | 95% | 90% | 0% | N/A | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | Live PDF iframe Storage URLs; shared unread state with header `NotificationsMenu` | Clicking `Clear all` inside `/notifications` leaves the top-bar `NotificationsMenu` badge state independent until backend queries connect. |
| **Reports & Print Suite** | Student | `/reports` | `print_select.php`, `print_dashboard.php`, `print_subjects.php`, `print_report.php` | `src/features/student/reports/ReportsPage.tsx` | 95% | 90% | 0% | N/A | 88% | 0% | **64%** | Level 3 â€“ Frontend Functional | Server-side student photo/signature images populated from DB | Physical paper pagination (`window.print()`) unverified in headless Chrome due to missing DevTools port. |
| **About SGI & Contact Support** | Student | `/about`, `/contact` | `about.php`, `contact.php` | `src/features/student/about/AboutContactPage.tsx` | 95% | 85% | 0% | 85% | 90% | 0% | **63%** | Level 3 â€“ Frontend Functional | Resend email dispatch (`sendContactEmail`) via Edge Fn | `SGI.pdf` button opens inline summary dialog rather than external PDF file. |
| **Student Profile & Settings** | Student | `/profile` | `update_profile.php` | `src/features/student/profile/MyProfilePage.tsx` | 95% | 85% | 0% | 90% | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | Cloudinary/Supabase photo (`<=2MB`) & signature (`<=1MB`) persistence | Uploaded `photoPreview`/`signaturePreview` stay local to `MyProfilePage` and don't update `StudentDashboardPage` or `ReportsPage` yet. |

---

## B. Mentor Portal Pages (7 Audited Pages / Route Modules)

| Page name | Role | Route | Old SGI reference | New SGI implementation | UI impl % | Func impl % | Backend % | Validation % | Business logic % | Testing % | Overall % | Status | Missing features | Issues |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Mentor Dashboard & Student Semesters** | Mentor | `/mentor/dashboard`, `/mentor/students` | `mentor_dashboard.php`, `mentor_student_semesters.php` | `src/features/mentor/dashboard/MentorDashboardPage.tsx` | 95% | 90% | 0% | N/A | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | Per-student unique semester/document datasets | Clicking any student opens `MOCK_ALL_SEMESTERS` (sample Sem 1â€“8); uploaded Result/CA badges inside semester modal aren't clickable file viewers yet. |
| **Mentor Approvals Console** | Mentor | `/mentor/approvals` | `mentor_approvals.php`, `approvals.php` | `src/features/mentor/approvals/MentorApprovalsPage.tsx` | 95% | 85% | 0% | 75% | 85% | 0% | **61%** | Level 3 â€“ Frontend Functional | Transactional DB writes (`semesters`/`subjects`), rejection reason requirement, FCM push | Per-type payload previews inside `Inspect` modal render static type templates instead of reading per-request JSON fields; rejection allows empty remarks. |
| **Mentor Attendance & OD Supervision** | Mentor | `/mentor/attendance` | Blueprint Section 8 (`mentor_attendance*.php`, absent from snapshot) | `src/features/mentor/attendance/MentorAttendancePage.tsx` | 90% | 80% | 0% | N/A | 80% | 0% | **59%** | Level 3 â€“ Frontend Functional | Interactive hourly timetable attendance marking (`H1â€“H12` present/absent sheet) & holiday toggle | Only displays read-only cohort summary, OD queue Approve/Reject, and semester lock cards; cannot mark daily/hourly attendance sessions yet. |
| **Mentor LEAP Management Console** | Mentor | `/mentor/leap` | All 9 `mentor_leap_*.php` files + `mentor_student_detail.php` | `src/features/mentor/leap/MentorLeapPage.tsx` | 95% | 90% | 0% | 80% | 90% | 0% | **63%** | Level 3 â€“ Frontend Functional | Explicit `CANCELLED` session button alongside `Suspend` | `MOCK_ADMIN` / `mentor_leap_pacc` `NOT_ASSIGNED` KPI missing; local edits reset on reload. |
| **Mentor Calendar Manager** | Mentor | `/mentor/calendar` | `mentor_calendar.php` | `MentorCalendarPage` in `src/features/mentor/comms/MentorCalendarAnnouncementsPages.tsx` | 95% | 90% | 0% | 85% | 85% | 0% | **63%** | Level 3 â€“ Frontend Functional | DB broadcast & student notification fan-out | Events stored in component state only; does not update Student `/calendar` yet. |
| **Mentor Announcements Composer** | Mentor | `/mentor/announcements` | `mentor_announcements.php` | `MentorAnnouncementsPage` in `src/features/mentor/comms/MentorCalendarAnnouncementsPages.tsx` | 95% | 90% | 0% | 90% | 85% | 0% | **64%** | Level 3 â€“ Frontend Functional | Attachment storage upload & multi-user notification dispatch | Fixed SGI 1.0's missing `<= 5 MB` upload cap; recipient scope string is appended to body text in mock preview. |
| **Mentor Profile, About & Contact** | Mentor | `/mentor/profile`, `/mentor/about`, `/mentor/contact` | `mentor_update_profile.php`, `mentor_about.php`, `mentor_contact.php` | `src/features/mentor/profile/MentorProfileSupportPage.tsx` | 95% | 85% | 0% | 85% | 85% | 0% | **62%** | Level 3 â€“ Frontend Functional | Avatar storage upload & Resend support email | Fixed SGI 1.0 200KB vs 2MB mismatch (`<=2 MB` enforced); photo stays in local form state (`photoPreview`) and doesn't sync to `MOCK_MENTOR_PROFILE`. |

---

## C. Admin Portal Pages (8 Audited Pages â€” Blueprint Extension; Zero in SGI 1.0)

| Page name | Role | Route | Old SGI reference | New SGI implementation | UI impl % | Func impl % | Backend % | Validation % | Business logic % | Testing % | Overall % | Status | Missing features | Issues |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Admin Overview Dashboard** | Admin | `/admin/dashboard` | Architecture Blueprint Sec 3 & 10 (None in SGI 1.0) | `src/features/admin/dashboard/AdminDashboardPage.tsx` | 90% | 60% | 0% | N/A | 75% | 0% | **53%** | Level 2 â€“ UI Implemented | Live cross-department DB aggregations | Chart uses hardcoded `DEPT_SUMMARY` array instead of deriving from `data.users`/`data.lifecycle`. |
| **Users, Mentors & Batch Management** | Admin | `/admin/users` | Architecture Blueprint Sec 10 | `src/features/admin/users/AdminUsersPage.tsx` | 92% | 85% | 0% | 75% | 80% | 0% | **60%** | Level 3 â€“ Frontend Functional | Edit user modal, custom batch field in Add User, user deletion, backend invite Edge Fn | `handleAddUser` hardcodes `batchNo: "11TCS20"`; no confirmation modal when toggling `Active` -> `Suspended`. |
| **Admin Attendance Lifecycle** | Admin | `/admin/attendance` | `reopen_semester_attendance` Blueprint Spec | `src/features/admin/attendance/AdminAttendancePage.tsx` | 92% | 85% | 0% | 85% | 85% | 0% | **61%** | Level 3 â€“ Frontend Functional | Audit log history table of past reopens & real sequential gate RPC | Reopen/Close updates local rows only; doesn't cascade lock status to Mentor/Student views yet. |
| **Admin Academics & SGI Rules** | Admin | `/admin/academics` | Blueprint Admin Spec | `AdminAcademicsPage` in `src/features/admin/governance/AdminGovernancePages.tsx` | 85% | 20% | 0% | 0% | 90% | 0% | **44%** | Level 2 â€“ UI Implemented | Interactive weight config editor, subject catalog CRUD, semester template editor | Purely static read-only cards with zero buttons or interactive controls. |
| **Admin LEAP Oversight** | Admin | `/admin/leap` | Blueprint Admin Spec | `AdminLeapPage` in `src/features/admin/governance/AdminGovernancePages.tsx` | 80% | 15% | 0% | N/A | 60% | 0% | **36%** | Level 2 â€“ UI Implemented | Cross-cohort LEAP application table, PACC override, test oversight | Only renders 3 static KPI count cards (`ELITE`, `SUPER`, `ADVANCE`). |
| **Admin Broadcast Notices** | Admin | `/admin/announcements` | Blueprint Admin Spec | `AdminAnnouncementsPage` in `src/features/admin/governance/AdminGovernancePages.tsx` | 80% | 15% | 0% | 0% | 50% | 0% | **34%** | Level 2 â€“ UI Implemented | Announcement creation form, department/batch target selector, file attachments, delete action | Displays static `MOCK_MENTOR_ANNOUNCEMENTS` list only; Admin cannot create/delete notices! |
| **Admin Institutional Reports** | Admin | `/admin/reports` | Blueprint Admin Spec | `AdminReportsPage` in `src/features/admin/governance/AdminGovernancePages.tsx` | 85% | 45% | 0% | N/A | 65% | 0% | **46%** | Level 2 â€“ UI Implemented | Batch/department/semester selectors, CSV export, multi-batch comparison | Fixed `Batch 11TCS20` 4-row table with `window.print()` button only. |
| **Admin System Settings** | Admin | `/admin/settings` | Blueprint Admin Spec | `AdminSettingsPage` in `src/features/admin/governance/AdminGovernancePages.tsx` | 80% | 10% | 0% | 0% | 50% | 0% | **33%** | Level 2 â€“ UI Implemented | Interactive policy inputs (timeout, max MB, lockout threshold, registration freeze) | Purely static 2-card informational panel; zero editable settings. |

---

## D. Shared & Authentication Modules (6 Audited Modules)

| Page name | Role | Route | Old SGI reference | New SGI implementation | UI impl % | Func impl % | Backend % | Validation % | Business logic % | Testing % | Overall % | Status | Missing features | Issues |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Login & OTP Recovery** | Shared | `/login`, `/mentor/login`, `/admin/login` | `index.php`, `student_login.php`, `mentor_login.php`, `forgot_password*.php`, `send_otp.php` | `src/features/auth/LoginPage.tsx` | 95% | 80% | 0% | 75% | 65% | 0% | **58%** | Level 3 â€“ Frontend Functional | Failed-attempt 300s lockout counter, Supabase password auth, Google OAuth, real email OTP (`send_otp.php`) | Client-side `resolveAssignedRole` infers role by prefix (`mtr-`, `admin`); **must** be replaced by Supabase DB lookup to prevent privilege spoofing. |
| **Signup (Student & Mentor)** | Shared | `/signup`, `/mentor/signup` | `signup.php`, `mentor_signup.php` | `src/features/auth/SignupPage.tsx` | 95% | 75% | 0% | 75% | 65% | 0% | **57%** | Level 3 â€“ Frontend Functional | Supabase Auth signup + Storage upload of photo/signature + duplicate roll/Mentor ID uniqueness check | Only saves filename strings (`photoName`, `signatureName`), not `File` objects; Mentor verification accepts any `MTR-*` string. |
| **Header Bell Notifications** | Shared | Header (all portals) | `nav_helper.php`, `notifications.php` | `src/components/layout/NotificationsMenu.tsx` | 95% | 85% | 0% | N/A | 80% | 0% | **61%** | Level 3 â€“ Frontend Functional | Role-aware notification stream for Mentor/Admin, Supabase Realtime subscription | Uses `getMockPortalNotifications()` (student alerts only) even when signed in as Mentor or Admin! |
| **App Shell, Theme & Guards** | Shared | Wrapper (all portals) | `nav_helper.php`, `config.php.example` | `src/components/layout/AppShell.tsx`, `RolePortalGuard.tsx`, `BrandLogo.tsx`, `ThemeToggle.tsx`, `ThemeContext.tsx` | 95% | 95% | 0% | N/A | 80% | 0% | **64%** | Level 3 â€“ Frontend Functional | Idle timeout handler (`1800s`), server JWT validation, sidebar `session.photoUrl` | Sidebar footer renders initials only (`initials`); client `sessionStorage` auth only. |
| **Legal & Copyright** | Shared | `/legal` | Footer copyright | `src/features/student/legal/LegalPage.tsx` | 90% | 100% | N/A | N/A | N/A | 0% | **75%** | Level 3 â€“ Frontend Functional | None (static legal page; normalized over UI/Func/Testing) | Intentionally the only screen permitted to show `"SGI 2.0"`. |
| **Mobile API & Push Wrapper** | Shared | None (`/api/*` missing in SGI 2.0) | `api/check_notifications.php`, `api/register_fcm.php`, `fcm_helper.php`, `android/` | None in SGI 2.0 (`vite` SPA only) | N/A | 0% | 0% | 0% | 0% | 0% | **0%** | Level 0 â€“ Not Implemented | Supabase Edge Function replacements (`send-push-fcm`), Android WebView/TWA bridge | Deferred to Phase 4 Backend integration; legacy `api/*.php` endpoints lack token auth (`CRITICAL` in SGI 1.0). |

---

# SGI 2.0 â€” Feature Parity Status Report (Old SGI vs. New SGI)

**Audit Type:** Read-Only Inspection Audit  
**Legacy Reference:** `SGI-OLD-REFERENCE/` (50 active functional PHP endpoints + `api/` + `android/`, plus deprecated diagnostic files)  

## Status Legend
- **Backend pending**: Frontend UI, interactions, and validation work locally with mock data; Supabase DB/Auth/Storage/Edge Functions still required.
- **Partially implemented**: Core view exists, but notable sub-features, edit inputs, or dynamic wiring from SGI 1.0 are missing.
- **UI only**: Static UI layout or read-only cards with minimal/no interactivity.
- **Missing**: No frontend or backend implementation exists in SGI 2.0.
- **Implemented but incorrect**: Logic or behavior diverges unintentionally from SGI 1.0 spec (explicitly noted).
- **Needs verification**: Implemented in code, but runtime browser/print/responsive testing was blocked (e.g., headless Chrome DevTools unavailable).
- **Deprecated with documented reason**: Intentionally excluded insecure diagnostic/backup artifacts.

*(Note: Zero legacy PHP features are marked "Fully implemented" end-to-end because Backend Integration is 0% project-wide; frontend-complete features are classified strictly as **Backend pending** with exact remaining gaps noted.)*

---

## 1. Student Portal Feature Parity

| # | Legacy Feature / File | Old Behavior | SGI 2.0 Implementation | Audit Classification | Exact Evidence & Remaining Gap |
|---|---|---|---|---|---|
| 1 | Portal Index & Logins (`index.php`, `student_login.php`) | Roll + password, 5-attempt / 300s lockout | `LoginPage.tsx` (`/login`) | **Partially implemented** (Backend pending) | Mock role login & demo buttons work; lacks 5-attempt failed counter & real password verification. |
| 2 | Student Signup (`signup.php`) | 16 fields, Mentor verify AJAX, `<=2MB` photo, `<=1MB` sig, duplicate roll | `SignupPage.tsx` (`/signup`) | **Partially implemented** (Backend pending) | All 16 fields & file size checks present; saves filename string only (not `File` blob) and mocks mentor lookup. |
| 3 | Student OTP Reset (`forgot_password_student.php`, `send_otp.php`) | 3-step Resend email OTP + reset password | `LoginPage.tsx` (Forgot Password Dialog) | **Backend pending** | All 3 steps work locally in modal (`otpStep` 1â€“3); awaits Resend/Supabase Auth email delivery. |
| 4 | Student Dashboard & Mentor Modal (`dashboard.php`) | Student profile card, signature, clickable Mentor ID modal, 4 nav tiles | `StudentDashboardPage.tsx` (`/dashboard`) | **Backend pending** (+ **Needs verification**) | Redesigned two-column profile + Mentor modal (hides photo if `null`). Needs live Chrome verification; photo upload changes on `/profile` do not propagate cleanly yet. |
| 5 | Academics Hub (`academics.php`) | KPI averages (`GPA`, `SGI`, `Credits`), chart, Sem 1â€“8 cards | `AcademicsPage.tsx` (`/academics`) | **Backend pending** | Mean KPIs, chart, Sem 1â€“8 status cards all implemented cleanly. |
| 6 | Add Semester (`add_semester.php`) | Sem 1â€“8 select, mentor verify, dynamic subject rows -> Approval | `AcademicsPage.tsx` (`+ Add Semester` Dialog) | **Partially implemented** (Backend pending) | Dynamic rows & submission UI work locally; local new semester does not populate `MOCK_ALL_SEMESTERS` for `/academics/semester/:semNo` navigation. |
| 7 | Delete Unstarted Semester (`delete_semester.php`) | Delete sem & subjects only if CAT 1 unset | `AcademicsPage.tsx` | **Backend pending** | Enforces `!hasCat1` check & confirmation modal in local state. |
| 8 | Cross-Sem Analytics (`analytics.php`) | Best/Worst Sem, Best/Needs Focus Subject, 3 charts, `<80%` attendance alert | `AcademicsPage.tsx` (`Analytics` Tab) | **Backend pending** | Implements `calculateAnalyticsCompositeScore` (`0.4*avgCat + 0.6*caPercent`), 4 highlight boxes, `<80%` banner, 3 Recharts charts. |
| 9 | Semester Detail Pipeline (`semester_detail.php`) | 6-stage sequential workflow + doc re-upload post-SGI | `SemesterDetailPage.tsx` | **Backend pending** | Stepper gating, pending credit diff, post-SGI upload modal implemented. |
| 10 | Edit Subjects (`edit_subjects.php`) | Pre-CAT1 name/code/credits/internal edits | `SemesterDetailPage.tsx` (`Edit Subjects` modal) | **Backend pending** | Properly gated on `!cat1Submitted` & avoids legacy IDOR flaw. |
| 11 | CAT 1 / 2 / 3 Entry (`cat1_marks.php`, `cat2_marks.php`, `cat3_marks.php`) | `0-100`, `AB`->0, `NIL` excluded, frozen on `credits_done` | `SemesterDetailPage.tsx` (`CAT Marks` tab) | **Backend pending** | Uses canonical `parseCatToken` & `calculateCatTotals`; freezes when `credits_done` is true. |
| 12 | Credit Subjects Stage (`credit_subjects.php`) | Stage additions & mark deletions -> Mentor Approval | `SemesterDetailPage.tsx` (`Credit Subjects` tab) | **Backend pending** | Full staging additions/deletions + undo + confirm request UI. |
| 13 | Verify Marks Stage (`verify_marks.php`) | CAT summary + `prev_gpa` + `attendance` -> Approval | `SemesterDetailPage.tsx` (`Verification` tab) | **Backend pending** | Fixes legacy `'nil'` denominator bug via `calculateCatTotals`. |
| 14 | Final CA Marks Stage (`final_ca_marks.php`) | Per-subject `scored`/`max` inputs, `GPA`, `CGPA`, `<=5MB` Result & CA docs | `SemesterDetailPage.tsx` (`Final CA` tab) | **Partially implemented** | **Gap:** Only has `GPA`, `CGPA`, `<=5MB` doc inputs + static `"Sample CA % Preview: 90.5%"`; **missing per-subject CA `scored`/`max` table inputs!** |
| 15 | Calculate SGI (`calculate_sgi.php`) | Exact 5-pillar formula + dynamic `other_projects[]` + `reg` verify | `SemesterDetailPage.tsx` (`Calculate SGI` tab) | **Backend pending** | Exact `calculateSgiBreakdown` (`4:2:1:2:1 / 10`), dynamic `otherProjects`, `reg` check all implemented cleanly. |
| 16 | Student Approval Tracker (`student_approvals.php`, `approvals.php`) | Counts, filters, detail view, delete pending own request | `AcademicsPage.tsx` (`Approvals` tab) | **Backend pending** | Filterable & deletable in local UI preview. |
| 17 | Printable Reports (`print_select.php`, `print_dashboard.php`, `print_subjects.php`, `print_report.php`) | Selector, Overall, All-Subject, Per-Sem SGI Report w/ `TH Logo 2` & CAO signature | `ReportsPage.tsx` (`/reports`) | **Backend pending** (+ **Needs verification**) | Exact `#1a1a2e` / `#e94560` print CSS, `TH Logo 2`, CAO signature block, anti-break CSS. Live print output needs Chrome DevTools verification. |
| 18 | Calendar, Announcements, About, Contact, Bell (`calendar.php`, `announcements.php`, `about.php`, `contact.php`, `notifications.php`) | Month grid w/ legend & modal, announcement attachments w/ lightbox/doc modal, SGI guide, contact email, bell JSON | `CalendarPage.tsx`, `NotificationsPage.tsx`, `AboutContactPage.tsx`, `NotificationsMenu.tsx` | **Backend pending** | Clearing notifications in `/notifications` doesn't update `NotificationsMenu` state; attachment preview modal uses mock container pending Storage URLs. |
| 19 | Profile & Password (`update_profile.php`) | Locked `roll`/`reg`/`mentor_id`, editable fields, `<=2MB` photo, `<=1MB` sig, password | `MyProfilePage.tsx` (`/profile`) | **Backend pending** | Enforces 6-char password & file size caps; edits stay local to `/profile`. |
| 20 | Student LEAP Suite (9 files: `leap.php`, `leap_apply.php`, `leap_activities.php`, `leap_announcements.php`, `leap_training.php`, `leap_tests.php`, `leap_results.php`, `leap_progress.php`, `leap_profile_edit.php`) | Apply w/ `YES`/`NO` & LeetCode/HackerRank check, PACC tier, activities Reg/Cancel, training attendance, tests/results, progress chart, edit coding URLs | `LeapPlacementPage.tsx` (`/leap`) | **Partially implemented** (Backend pending) | All 7 UI modules & `isValidCodingProfileUrl` validation implemented cleanly; strict `leap_auth.php` active-member gate before unlocking member tabs is relaxed in mock preview. |

---

## 2. Mentor Portal Feature Parity

| # | Legacy Feature / File | Old Behavior | SGI 2.0 Implementation | Audit Classification | Exact Evidence & Remaining Gap |
|---|---|---|---|---|---|
| 21 | Mentor Login, Signup, OTP Reset (`mentor_login.php`, `mentor_signup.php`, `forgot_password_mentor.php`) | Mentor ID + password + 3-step OTP | `LoginPage.tsx` (`/mentor/login`), `SignupPage.tsx` (`/mentor/signup`) | **Partially implemented** (Backend pending) | Same missing lockout & local-only OTP caveats as student login. |
| 22 | Mentor Dashboard & Student Semesters (`mentor_dashboard.php`, `mentor_student_semesters.php`) | Cohort roster -> Click student -> Semesters -> Click sem -> Full CAT/CA/SGI/Docs modal | `MentorDashboardPage.tsx` (`/mentor/dashboard`, `/mentor/students`) | **Partially implemented** (Backend pending) | Cascading modal works cleanly for per-semester subjects (`inspectedSemester.subjects`), EXCEPT every clicked student renders the same `MOCK_ALL_SEMESTERS` array and uploaded Result/CA badges are static labels. |
| 23 | Mentor Approvals Queue (`mentor_approvals.php`, `approvals.php`) | Filter pending/approved/rejected + per-type detail inspection + atomic Approve/Reject | `MentorApprovalsPage.tsx` (`/mentor/approvals`) | **Partially implemented** (Backend pending) | UI supports all 5 types; detail view renders illustrative type templates rather than item-specific payload JSONB; Reject button does not require reason text. |
| 24 | Mentor Calendar (`mentor_calendar.php`) | Top Add Event w/ saved types + `+ Create new typeâ€¦` + `<input type="color">` + month day chip toggles + full colored grid w/ inline `Ã—` delete & month legend | `MentorCalendarPage` in `MentorCalendarAnnouncementsPages.tsx` (`/mentor/calendar`) | **Backend pending** | Faithfully matches `mentor_calendar.php` creation & grid UX; notification broadcast & DB save pending backend. |
| 25 | Mentor Announcements (`mentor_announcements.php`) | Title, custom category + color, `all` vs selected students checkboxes, `<=5MB` attachments, delete | `MentorAnnouncementsPage` in `MentorCalendarAnnouncementsPages.tsx` (`/mentor/announcements`) | **Backend pending** | Fixed legacy missing `<=5 MB` upload cap. |
| 26 | Mentor Profile, About & Contact (`mentor_update_profile.php`, `mentor_about.php`, `mentor_contact.php`) | Edit profile + photo + password, SGI docs, Resend contact form | `MentorProfileSupportPage.tsx` (`/mentor/profile`, `/mentor/about`, `/mentor/contact`) | **Backend pending** | Fixed legacy `200 KB` vs `2 MB` label discrepancy (`<= 2 MB`). |
| 27 | Mentor LEAP Suite (10 files: `mentor_leap_dashboard.php`, `mentor_leap_applications.php`, `mentor_leap_pacc.php`, `mentor_leap_training.php`, `mentor_leap_attendance.php`, `mentor_leap_activities.php`, `mentor_leap_tests.php`, `mentor_leap_results.php`, `mentor_leap_announcements.php`, `mentor_leap_student_modal.php`, `mentor_student_detail.php`) | Alerts for sessions needing attendance, Accept/Reject w/ reason, Student drill-down modal (conducted sessions + tests + PACC), Create tracks/sessions, Mark Attendance (`PRESENT`/`ABSENT` + `Mark All Present`), Suspend session, Create activities + view registrations, Create tests + Draft/Publish/Absent grading, LEAP notices | `MentorLeapPage.tsx` (`/mentor/leap`) | **Partially implemented** (Backend pending) | Implements all 9 views interactively cleanly; missing explicit `Cancel` session action alongside `Suspend`, and missing PACC Unassigned KPI counter card (`mentor_leap_dashboard.php`). |

---

## 3. Infrastructure, Mobile & Deprecated Items

| # | Legacy Asset | Audit Classification | Notes |
|---|---|---|---|
| 28 | `api/check_notifications.php`, `api/register_fcm.php`, `fcm_helper.php`, `android/` | **Missing** (Backend pending Phase 4) | Legacy mobile API lacked authentication validation; deferred to authenticated Supabase Edge Function `send-push-fcm` + mobile client update. |
| 29 | `test_connection.php`, `test_email.php`, `test_mongodb_connection.php`, `test_port.php`, `test_user_lookup.php`, `fix_favicon.php`, `sgi-8.9v/` | **Deprecated with documented reason** | Unauthenticated diagnostic scripts leaking PII / credentials â€” permanently excluded. |

---

## 4. Net-New Features in SGI 2.0 (Not in SGI 1.0 Reference)

1. **Full 8-Page Admin Governance Portal (`/admin/*`)** (`AdminDashboardPage.tsx`, `AdminUsersPage.tsx`, `AdminAttendancePage.tsx`, `AdminGovernancePages.tsx`) â€” fulfills `$_SESSION['admin']` / `is_admin` architecture requirement (currently mixed Level 2 UI-only and Level 3 interactive).
2. **Institutional Hourly Attendance Engine (`/attendance`, `/mentor/attendance`, `/admin/attendance`)** â€” `H1â€“H12` timetable, `H1/H5` rule breakdown, OD/Leave request submission + withdrawal + approval queue, `OPEN`/`CLOSED`/`LOCKED` semester lifecycle.
3. **Daily Activity Tracker (`/activity-tracker`)** â€” 11-category daily study/coding/project reflection log with Daily/Weekly/Monthly filter, Search, Edit/Submit/Delete modals, and Pagination.
4. **Expanded Achievements & Coding Portfolio Hub (`/achievements`)** â€” Full GitHub/Live Demo project submissions, hackathon team records, duration-tracked courses, and coding profile cards.
5. **Dual Light/Dark Theme & Role-Scoped Design Tokens (`ThemeContext.tsx`, `index.css`)** â€” Distinct deepened palettes for Student, Mentor, and Admin with persistent `localStorage` theme selection.
6. **Sample 1-Click Role Preview Buttons & Google OAuth Placeholder (`LoginPage.tsx`)** â€” Rapid UI QA switching across Student, Mentor, and Admin portals.

---

# SGI 2.0 â€” Business Logic & Calculation Verification Report

**Scope:** Direct code-to-code comparison between `SGI-OLD-REFERENCE/*.php` and `src/domain/sgiRules.ts` + UI consumers (`SemesterDetailPage.tsx`, `AcademicsPage.tsx`, `ReportsPage.tsx`, `LeapPlacementPage.tsx`, `MentorDashboardPage.tsx`).

---

## Summary Verification Matrix

| Business Rule / Formula | Old PHP Reference | New SGI 2.0 Reference | Logic Matches? | Automated Tests? | Notes / Differences |
|---|---|---|---|---|---|
| **1. SGI Weighted Formula (0â€“10)** | `calculate_sgi.php` (lines 60â€“97) | `calculateSgiBreakdown()` in `src/domain/sgiRules.ts` (lines 165â€“219) | **Yes (100% Exact)** | **No** (0 unit tests) | Exact match across all 5 pillars: `(4*Academic + 2*Skills + 1*Projects + 2*Activities + 1*Discipline) / 10`, rounded to 2 decimal places (`round2`). |
| **2. Academic Sub-weights & CAT Scaling** | `calculate_sgi.php` (lines 20â€“34, 60â€“62) | `calculateCatTotals()` + `calculateSgiBreakdown()` in `sgiRules.ts` (lines 92â€“174) | **Yes (100% Exact)** | **No** | Excludes `credits === 0` and non-internal subjects; excludes `'nil'` independently per CAT exam; `0.15*CAT1 + 0.15*CAT2 + 0.20*CAT3 + 0.25*GPA + 0.25*CGPA`. |
| **3. Skills / Projects / Activities Caps** | `calculate_sgi.php` (lines 65â€“87, 100â€“110) | `calculateSgiBreakdown()` (`sgiRules.ts` lines 175â€“197) + dynamic `otherProjects` in `SemesterDetailPage.tsx` (lines 857â€“931) | **Yes (100% Exact)** | **No** | `Math.min(..., 10)` cap applied on Skills, Projects, and Activities; dynamic `otherProjects` uses `count * points`. |
| **4. Discipline & GPA Progression** | `calculate_sgi.php` (lines 89â€“94) | `calculateSgiBreakdown()` in `sgiRules.ts` (lines 199â€“205) | **Yes (100% Exact)** | **No** | `attendancePct / 20` + GPA delta (`5` if `gpa > prevGpa`, `3` if equal, `1` if lower). |
| **5. SGI Grade Scale Labels** | `about.php`, `academics.php`, `print_report.php` | `getSgiGradeLabel()` in `sgiRules.ts` (lines 224â€“230) & duplicated in `mockStudentDatabase.ts` (line 939) | **Yes (Code Duplication Flagged)** | **No** | Identical thresholds (`>=9 O`, `>=8 A`, `>=7 B`, `>=6 C`, `<6 D`), but defined in 2 files. |
| **6. CAT Token Parsing (`AB` / `NIL`)** | `cat1_marks.php`, `cat2_marks.php`, `cat3_marks.php` (lines 26â€“38) | `parseCatToken()` in `sgiRules.ts` (lines 77â€“85) + `SemesterDetailPage.tsx` | **Yes (+ Bug Fixed)** | **No** | Parses `AB -> 0` (counts in max) and `NIL -> 'nil'` (excluded from max). Fixes legacy PHP bug where `cat3_marks.php` only updated per-subject totals when CAT 3 was saved. |
| **7. Per-Subject CAT Summary & `verify_marks.php` Denominator** | `verify_marks.php` (line 17) | `calculateSubjectCatSummary()` (`sgiRules.ts` lines 133â€“153) & `calculateCatTotals()` | **Canonical Fix Applied** | **No** | **Legacy Bug Documented:** PHP `verify_marks.php` included `'nil'` subjects in `$maxTotal`, deflating percentages. SGI 2.0 consistently excludes `'nil'` subjects from denominators. |
| **8. GPA & CGPA Handling** | `academics.php`, `verify_marks.php`, `final_ca_marks.php` | `MOCK_SEMESTER_TRENDS` + `SemesterDetailPage.tsx` (`Verification` / `Final CA` tabs) | **Yes (Inputs)** | **No** | Preserves that `prev_gpa`, `gpa`, and `cgpa` are mentor-verified 0â€“10 inputs (not credit-weighted derived numbers). Cross-semester Avg GPA/SGI uses arithmetic mean across non-null semesters (`AcademicsPage.tsx`, `ReportsPage.tsx`). |
| **9. Final CA Percentage (`ca_percent`)** | `final_ca_marks.php` (line 45) | `calculateCaPercent()` in `sgiRules.ts` (lines 158â€“160) | **Formula Verified, UI Partial** | **No** | Formula `round((scored / max) * 100, 2)` is identical, **however** `SemesterDetailPage.tsx` (line 805) only shows a static sample preview rather than editable per-subject `ca_scored`/`ca_max` inputs! |
| **10. Subject Analytics Composite Score** | `analytics.php` & `print_subjects.php` | `calculateAnalyticsCompositeScore()` (`AcademicsPage.tsx:192`) vs `calculateSubjectCatSummary()` (`ReportsPage.tsx:148`) | **Split Matches Two Legacy Scripts** | **No** | `AcademicsPage` (`analytics.php`) uses `0.4*avgCat + 0.6*caPercent`; `ReportsPage` (`print_subjects.php`) ranks by `avgCat` across conducted CATs (fixing `print_subjects.php` `/ 3` unconditional divisor bug when fewer CATs exist). |
| **11. 6-Stage Approval Pipeline & State Locks** | `semester_detail.php`, `approvals.php`, `credit_subjects.php` | `SemesterDetailPage.tsx` & `MentorApprovalsPage.tsx` | **Partial (Client Simulation)** | **No** | CAT 1â€“3 freeze when `credits_done = true`; `Final CA` unlocks on `verified = true`; `Delete Semester` / `Edit Subjects` locked once CAT 1 exists. **Missing backend:** duplicate-pending guard across sessions & atomic transactional mutation RPC (`process_approval_request`). |
| **12. LEAP URL Validation & Attendance %** | `leap_apply.php`, `leap_profile_edit.php`, `mentor_leap_attendance.php`, `mentor_student_detail.php` | `isValidCodingProfileUrl()` in `sgiRules.ts` (lines 245â€“258), `LeapPlacementPage.tsx`, `MentorLeapPage.tsx` | **Yes (UI), Gate Relaxed** | **No** | Hostname check validates `leetcode.com` / `hackerrank.com` subdomains accurately. Suspended training sessions properly excluded (`PRESENT / CONDUCTED`). `LeapPlacementPage` omits strict `requireLeapMember()` hard lock for preview usability. |
| **13. Institutional Attendance & Role Permissions** | Blueprint Section 8 (`attendance_api.php`), `RolePortalGuard.tsx`, `AdminAttendancePage.tsx` | `AttendancePage.tsx`, `MentorAttendancePage.tsx`, `AdminAttendancePage.tsx`, `RolePortalGuard.tsx` | **Frontend Prototype Only** | **No** | `RolePortalGuard` blocks cross-role route access client-side (`sessionStorage`), **but** real security depends 100% on upcoming Supabase Auth + RLS policies; `MockAuthContext.resolveAssignedRole()` allows arbitrary prefix testing in preview. |

---

# SGI 2.0 â€” Performance, Code Quality, Routing, Accessibility & Security Audit

**Audit Scope:** Static source review + build/typecheck/lint tool execution across `src/` (`package.json`, Vite config, router, services, hooks, UI primitives). Zero files modified.

---

## 1. Build, TypeScript, Linting & Test Baseline

| Check Command | Result | Exact Evidence |
|---|---|---|
| `npx.cmd tsc --noEmit` | **PASS (`TSC_EXIT=0`)** | Zero strict TypeScript compiler errors across all 64 `.ts`/`.tsx` files in `src/`. |
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS (`BUILD_EXIT=0`)** | `2138 modules transformed`; `dist/assets/index-BwJ7La3F.css` (`68.06 kB` / `12.14 kB` gzip) + `dist/assets/index-B8Atvkq5.js` (`1,206.60 kB` / `317.41 kB` gzip). **Chunk size exceeds 500 kB Vite limit.** |
| `npm.cmd run lint` (`eslint .`) | **FAIL (`LINT_EXIT=1`)** | `'eslint' is not recognized` â€” `eslint` and ESLint config are missing from `devDependencies` despite `"lint"` existing in `package.json`. |
| Automated Unit / E2E Tests (`*.test.*`, `*.spec.*`) | **0% (None Present)** | Zero test files exist in `src/`. Neither `sgiRules.ts` formulas nor UI flows have automated tests. |
| Live Chrome DevTools Check (`http://localhost:4173`) | **Blocked / Unverified** | `DevToolsActivePort` not active in user Chrome profile on audit host. |

---

## 2. Performance & Bundling Findings

1. **Single Monolithic 1.21 MB JS Bundle (`dist/assets/index-*.js` = `1,206.60 kB`):**
   - `src/App.tsx` eagerly imports every Student, Mentor, and Admin page component and `recharts` into the entry chunk. Signing in as a Student downloads all Mentor & Admin console chunks up front.
   - *Recommendation:* Apply `React.lazy()` + `<Suspense>` per portal route and split `recharts` via Vite `manualChunks`.
2. **Full Mock Dataset Coupling (`mockStudentDatabase.ts` = 945 lines):**
   - `studentPortalService.ts` imports all mock arrays eagerly in one module (`usePortalQuery` runs synchronous `Promise.resolve()` microtasks). Works cleanly for mock preview, **but** when transitioning to Supabase, large collections (`dailyRecords`, `notifications`, `approvals`) must enforce SQL `.range()` pagination rather than client-side slicing (`pageSize = 5` is currently client-only in `NotificationsPage.tsx`, `DailyActivityTrackerPage.tsx`, `AttendancePage.tsx`).
3. **Search & Filtering Efficiency:**
   - All searches and filters (`AcademicsPage`, `NotificationsPage`, `MentorDashboardPage`, `AdminUsersPage`) run `Array.filter()` over small mock arrays (`<= 20` items) in memory â€” fast now, requires debounced Supabase `ilike` queries at institutional scale (`500+` students).

---

## 3. Code Quality & Component Architecture Findings

1. **Large Monolithic Feature Components (`> 600` LOC):**
   - `src/features/mentor/leap/MentorLeapPage.tsx`: **1,474 lines** (combines 6 tabs + 6 dialogs in one file)
   - `src/features/student/reports/ReportsPage.tsx`: **1,221 lines** (12 report templates + selector UI)
   - `src/features/student/academics/SemesterDetailPage.tsx`: **1,072 lines** (6 pipeline stages + modals)
   - `src/features/student/placement/LeapPlacementPage.tsx`: **932 lines**
   - `src/features/student/academics/AcademicsPage.tsx`: **868 lines**
   - `src/features/student/attendance/AttendancePage.tsx`: **788 lines**
   - `src/features/mentor/comms/MentorCalendarAnnouncementsPages.tsx`: **734 lines**
   - *Recommendation:* Extract per-tab subcomponents (`LeapApplicationsTab`, `ReportsSemesterView`, etc.) as part of Phase 4 Supabase integration cleanly.
2. **Code Duplication:**
   - `getSgiGradeLabel` is duplicated identically in `src/domain/sgiRules.ts` (line 224) and `src/services/mockStudentDatabase.ts` (line 939). Consumers import inconsistently across both files.
   - Printable header/footer boilerplate across 12 report branches in `ReportsPage.tsx` handles cleanly in one template, though Grade Scale arrays are separately hardcoded inline inside `AboutContactPage.tsx`, `SgiGrowthPage.tsx`, and `MentorProfileSupportPage.tsx`.
3. **Isolated Local Component States (Cross-Page Drift in Mock Mode):**
   - `MyProfilePage` photo/signature updates do not update `StudentDashboardPage` or `ReportsPage`.
   - `NotificationsPage` "Clear all" does not synchronize with top-bar `NotificationsMenu`.
   - `MentorApprovalsPage` Approve/Reject decisions and `MentorCalendarPage` newly created events stay inside component state and do not affect Student portal views until shared DB/query invalidation is connected.
4. **Disabled ESLint Exhaustive-Deps Comment (`usePortalQuery.ts` line 48):**
   - Uses `eslint-disable-next-line react-hooks/exhaustive-deps` over `[...deps, trigger]`; clean enough for simple wrap, though `@tanstack/react-query` will handle cache keys & invalidation far better in Phase 4.

---

## 4. Routing & Navigation Integrity

- `src/App.tsx` defines clean routes across Public (`/login`, `/signup`, `/mentor/login`, `/mentor/signup`, `/admin/login`), Student (`/dashboard`, `/academics`, `/academics/semester/:semNo`, `/sgi-growth`, `/attendance`, `/activity-tracker`, `/achievements`, `/leap`, `/calendar`, `/announcements`, `/reports`, `/about`, `/contact`, `/profile`, `/approvals` -> redirect `/academics`), Mentor (`/mentor/dashboard`, `/mentor/students`, `/mentor/approvals`, `/mentor/attendance`, `/mentor/leap`, `/mentor/calendar`, `/mentor/announcements`, `/mentor/profile`, `/mentor/about`, `/mentor/contact`), Admin (`/admin/*` 8 routes), and Shared (`/notifications`, `/legal`).
- Catch-all `*` redirects to `/login`. **Zero broken internal `<Link>` targets detected in code inspection.**
- *Note:* Multiple distinct legacy navigation concepts share single route components (`/mentor/students` & `/mentor/dashboard` share `MentorDashboardPage`; `/about` & `/contact` share `AboutContactPage`; `/mentor/profile`, `/mentor/about`, `/mentor/contact` share `MentorProfileSupportPage`), which simplifies bundle structure cleanly while keeping deep links working.

---

## 5. Accessibility & Responsive UI Review

- **Positive Practices Observed:**
  - Consistent use of semantic landmarks (`<header>`, `<aside>`, `<main>`, `<footer>`, `<nav>`), explicit `aria-label` on icon buttons, `aria-modal="true"` & `Escape` handler in `Dialog` (`dialog.tsx`), `role="alert"` / `role="status"` live banners, and light/dark theme contrast variables (`--foreground`, `--primary`, `--border`).
  - `scrollbar-width: none` (`index.css`) preserves keyboard/mouse scrolling without visual scrollbar chrome, avoiding nested double-scroll containers cleanly.
- **Accessibility / Responsive Gaps to Address:**
  1. **Cascading Escape Behavior:** In components triggering Escape key in `Dialog`, focus restoration (`previousActiveElement.focus()` on close) and focus trapping inside `Dialog` (`dialog.tsx`) are missing â€” Tab key can escape behind the backdrop overlay.
  2. **Unlabelled Checkbox / Native `<select>` Styling:** Standard HTML checkboxes (`MyProfilePage`, `LeapPlacementPage`) and `<select>` controls work accessibly via keyboard, though custom icon-only delete buttons or small clickable badge tables (e.g., `ReportsPage` wide 11-column CAT table) rely on horizontal `overflow-x-auto` wrapping on mobile screens (`< 640px`).
  3. **Live Responsive/Print Screenshot Verification:** Unverified in live Chromium due to DevTools port absence.

---

## 6. Security & Authorization Readiness Audit

| Security Area | Current Mock SGI 2.0 State | Severity Before Production | Required Action for Backend Phase |
|---|---|---|---|
| **Mock Auth Role Resolution (`MockAuthContext.tsx:43`)** | Infers `mentor`/`admin`/`student` role by identifier prefix/email + client `sessionStorage`. | **Critical (if deployed without DB)** | Replace completely with Supabase Auth `signInWithPassword` + PostgreSQL RLS + `profiles.role` server check. Remove or gate 1-click Sample role buttons behind `import.meta.env.DEV`. |
| **Client-Only Route Guard (`RolePortalGuard.tsx`)** | Redirects mismatched roles using client `sessionStorage`. | **High (if API lacks RLS)** | Must pair with strict Supabase Row-Level Security policies on every table so direct REST queries enforce `auth.uid()` ownership. |
| **Admin Actions & Reopen Governance (`AdminAttendancePage.tsx`, `AdminUsersPage.tsx`)** | Mutations run locally in React state. | **High** | Enforce `role = 'admin'` inside `SECURITY DEFINER` RPCs (`reopen_semester_attendance`, `admin-manage-users`). |
| **Forgot Password OTP (`LoginPage.tsx`)** | Simulates OTP step locally in React state. | **High** | Connect to Supabase Auth `resetPasswordForEmail` / Resend SMTP server verification; eliminate PHP's old unverified mail advancement flaw. |
| **File Uploads (`MyProfilePage.tsx`, `SemesterDetailPage.tsx`, `MentorAnnouncementsPage.tsx`)** | Client enforces size (`1 MB` / `2 MB` / `5 MB`) and image extensions cleanly (fixing SGI 1.0's missing `mentor_announcements` cap). | **Medium** | Re-enforce MIME type + byte-size limits in Supabase Storage bucket policies! |
| **XSS Elimination vs SGI 1.0 (`innerHTML` in `nav_helper.php`, `semester_detail.php`)** | React JSX escaping eliminates all legacy DOM `innerHTML` XSS vectors cleanly (`0` uses of `dangerouslySetInnerHTML` anywhere in `src/`). | **Resolved (Improvement)** | Keep JSX rendering strict and preserve `isValidCodingProfileUrl` (`http:`/`https:` scheme check recommended to disallow `javascript:` if ever rendered in `href`). |
| **Mobile API (`api/*.php` in SGI-OLD-REFERENCE)** | Not migrated yet. | **N/A (Deferred)** | Implement JWT-authenticated Supabase Edge Functions before releasing mobile wrapper updates. |

