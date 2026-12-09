# SGI 2.0 — Feature Parity Status Report (Old SGI vs. New SGI)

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
| 3 | Student OTP Reset (`forgot_password_student.php`, `send_otp.php`) | 3-step Resend email OTP + reset password | `LoginPage.tsx` (Forgot Password Dialog) | **Backend pending** | All 3 steps work locally in modal (`otpStep` 1–3); awaits Resend/Supabase Auth email delivery. |
| 4 | Student Dashboard & Mentor Modal (`dashboard.php`) | Student profile card, signature, clickable Mentor ID modal, 4 nav tiles | `StudentDashboardPage.tsx` (`/dashboard`) | **Backend pending** (+ **Needs verification**) | Redesigned two-column profile + Mentor modal (hides photo if `null`). Needs live Chrome verification; photo upload changes on `/profile` do not propagate cleanly yet. |
| 5 | Academics Hub (`academics.php`) | KPI averages (`GPA`, `SGI`, `Credits`), chart, Sem 1–8 cards | `AcademicsPage.tsx` (`/academics`) | **Backend pending** | Mean KPIs, chart, Sem 1–8 status cards all implemented cleanly. |
| 6 | Add Semester (`add_semester.php`) | Sem 1–8 select, mentor verify, dynamic subject rows -> Approval | `AcademicsPage.tsx` (`+ Add Semester` Dialog) | **Partially implemented** (Backend pending) | Dynamic rows & submission UI work locally; local new semester does not populate `MOCK_ALL_SEMESTERS` for `/academics/semester/:semNo` navigation. |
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
| 24 | Mentor Calendar (`mentor_calendar.php`) | Top Add Event w/ saved types + `+ Create new type…` + `<input type="color">` + month day chip toggles + full colored grid w/ inline `×` delete & month legend | `MentorCalendarPage` in `MentorCalendarAnnouncementsPages.tsx` (`/mentor/calendar`) | **Backend pending** | Faithfully matches `mentor_calendar.php` creation & grid UX; notification broadcast & DB save pending backend. |
| 25 | Mentor Announcements (`mentor_announcements.php`) | Title, custom category + color, `all` vs selected students checkboxes, `<=5MB` attachments, delete | `MentorAnnouncementsPage` in `MentorCalendarAnnouncementsPages.tsx` (`/mentor/announcements`) | **Backend pending** | Fixed legacy missing `<=5 MB` upload cap. |
| 26 | Mentor Profile, About & Contact (`mentor_update_profile.php`, `mentor_about.php`, `mentor_contact.php`) | Edit profile + photo + password, SGI docs, Resend contact form | `MentorProfileSupportPage.tsx` (`/mentor/profile`, `/mentor/about`, `/mentor/contact`) | **Backend pending** | Fixed legacy `200 KB` vs `2 MB` label discrepancy (`<= 2 MB`). |
| 27 | Mentor LEAP Suite (10 files: `mentor_leap_dashboard.php`, `mentor_leap_applications.php`, `mentor_leap_pacc.php`, `mentor_leap_training.php`, `mentor_leap_attendance.php`, `mentor_leap_activities.php`, `mentor_leap_tests.php`, `mentor_leap_results.php`, `mentor_leap_announcements.php`, `mentor_leap_student_modal.php`, `mentor_student_detail.php`) | Alerts for sessions needing attendance, Accept/Reject w/ reason, Student drill-down modal (conducted sessions + tests + PACC), Create tracks/sessions, Mark Attendance (`PRESENT`/`ABSENT` + `Mark All Present`), Suspend session, Create activities + view registrations, Create tests + Draft/Publish/Absent grading, LEAP notices | `MentorLeapPage.tsx` (`/mentor/leap`) | **Partially implemented** (Backend pending) | Implements all 9 views interactively cleanly; missing explicit `Cancel` session action alongside `Suspend`, and missing PACC Unassigned KPI counter card (`mentor_leap_dashboard.php`). |

---

## 3. Infrastructure, Mobile & Deprecated Items

| # | Legacy Asset | Audit Classification | Notes |
|---|---|---|---|
| 28 | `api/check_notifications.php`, `api/register_fcm.php`, `fcm_helper.php`, `android/` | **Missing** (Backend pending Phase 4) | Legacy mobile API lacked authentication validation; deferred to authenticated Supabase Edge Function `send-push-fcm` + mobile client update. |
| 29 | `test_connection.php`, `test_email.php`, `test_mongodb_connection.php`, `test_port.php`, `test_user_lookup.php`, `fix_favicon.php`, `sgi-8.9v/` | **Deprecated with documented reason** | Unauthenticated diagnostic scripts leaking PII / credentials — permanently excluded. |

---

## 4. Net-New Features in SGI 2.0 (Not in SGI 1.0 Reference)

1. **Full 8-Page Admin Governance Portal (`/admin/*`)** (`AdminDashboardPage.tsx`, `AdminUsersPage.tsx`, `AdminAttendancePage.tsx`, `AdminGovernancePages.tsx`) — fulfills `$_SESSION['admin']` / `is_admin` architecture requirement (currently mixed Level 2 UI-only and Level 3 interactive).
2. **Institutional Hourly Attendance Engine (`/attendance`, `/mentor/attendance`, `/admin/attendance`)** — `H1–H12` timetable, `H1/H5` rule breakdown, OD/Leave request submission + withdrawal + approval queue, `OPEN`/`CLOSED`/`LOCKED` semester lifecycle.
3. **Daily Activity Tracker (`/activity-tracker`)** — 11-category daily study/coding/project reflection log with Daily/Weekly/Monthly filter, Search, Edit/Submit/Delete modals, and Pagination.
4. **Expanded Achievements & Coding Portfolio Hub (`/achievements`)** — Full GitHub/Live Demo project submissions, hackathon team records, duration-tracked courses, and coding profile cards.
5. **Dual Light/Dark Theme & Role-Scoped Design Tokens (`ThemeContext.tsx`, `index.css`)** — Distinct deepened palettes for Student, Mentor, and Admin with persistent `localStorage` theme selection.
6. **Sample 1-Click Role Preview Buttons & Google OAuth Placeholder (`LoginPage.tsx`)** — Rapid UI QA switching across Student, Mentor, and Admin portals.
