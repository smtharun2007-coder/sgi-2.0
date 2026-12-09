# SGI 2.0 Backend Readiness & Supabase Migration Mapping

This document maps SGI 1.0 MongoDB collections and SGI 2.0 frontend service interfaces (`src/services/*.ts`) to the target **Supabase PostgreSQL + Auth + Storage + Realtime + Edge Functions** platform. **No Supabase client is connected in this frontend-parity phase.**

## 1. Entity Mapping (MongoDB → Supabase PostgreSQL)

| SGI 1.0 MongoDB Collection | SGI 2.0 TypeScript Interface (`src/types/sgi.ts`) | Target Supabase PostgreSQL Table | Required Indexes & Constraints |
|---|---|---|---|
| *(Implicit batch string)* | `BatchConfig` | `batches` (`id`, `code` UNIQUE, `department`, `year_from`, `year_to`) | Index on `code`, `department` |
| `users` & `mentors` | `StudentProfileSummary`, `MentorProfile`, `MockUserSession` | `profiles` (`id` UUID FK `auth.users`, `role` `user_role`, `roll_no` UNIQUE, `reg_no` UNIQUE, `mentor_code` UNIQUE, `mentor_id` FK `profiles`, `batch_id` FK `batches`, `current_semester`) | Indexes on `role`, `mentor_id`, `batch_id`, `roll_no`, `mentor_code` |
| `semesters` | `SemesterRecord` | `semesters` (`id`, `student_id` FK, `mentor_id` FK, `sem_no` 1..8, `credits_done`, `verified`, `ca_done`, `prev_gpa`, `gpa`, `cgpa`, `attendance_pct`, `sgi`, 5 pillar scores, doc paths) | `UNIQUE(student_id, sem_no)`, index on `mentor_id` |
| `subjects` | `SemesterSubjectRecord` | `subjects` (`id`, `semester_id` FK CASCADE, `student_id` FK, `name`, `code`, `credits`, `is_internal`, `cat1..3` + `cat*_nil` booleans, `ca_scored`, `ca_max`) | Index on `semester_id`, `(student_id, semester_id)` |
| `approvals` | `ApprovalItem` | `approval_requests` (`id`, `student_id` FK, `mentor_id` FK, `sem_no`, `type`, `status`, `payload` JSONB, `remarks`, `processed_by`, `processed_at`) | Composite index `(mentor_id, status, created_at DESC)`, `(student_id, sem_no, type, status)` |
| `announcements` | `AnnouncementItem` | `announcements` (`id`, `author_id` FK, `title`, `body`, `type`, `color`, `recipient_scope`, `recipient_ids`, `attachments` JSONB) | Index on `(author_id, created_at DESC)` |
| `calendar_events` | `StudentCalendarEvent` | `calendar_events` (`id`, `creator_id` FK, `batch_id`, `event_date`, `title`, `category`, `color`, `description`) | Index on `(event_date, creator_id)` |
| `notifications` & `fcm_tokens` | `PortalNotification` | `notifications` (Realtime enabled), `fcm_tokens` (`user_id`, `token` UNIQUE) | Index on `(recipient_id, is_read, created_at DESC)` |
| `leap_*` (10 collections) | `LeapProgramme`, `LeapTrainingSessionItem`, `LeapMockTestItem`, etc. | `leap_applications`, `leap_memberships`, `leap_trainings`, `leap_training_sessions`, `leap_attendance`, `leap_activities`, `leap_activity_registrations`, `leap_tests`, `leap_test_results`, `leap_announcements` | Foreign-keyed by `student_id`, `mentor_id`, `training_id`, `test_id`, `activity_id` |
| *(Blueprint Extension)* | `AttendanceSubjectSummary`, `DailyAttendanceRecord`, `OdRequestRecord`, `TimetableSlot` | `timetables`, `attendance_sessions`, `student_attendance`, `attendance_holidays`, `od_requests`, `semester_attendance_status` | Composite `(batch_id, sem_no, session_date)`, `(student_id, session_id)` |

## 2. Backend RPCs & Edge Functions Needed

1. **Auth & Account Actions:**
   - `resolve_login_email(identifier text)` RPC (public minimal lookup mapping Roll No / Mentor ID to Supabase email for login convenience).
   - Built-in Supabase Auth password reset with Resend SMTP (replacing insecure PHP session OTPs).
2. **Atomic Transactional RPCs (`SECURITY DEFINER`):**
   - `process_approval_request(approval_id uuid, decision approval_status, remarks text)` → Replaces `approvals.php` `switch($approvalType)` to atomically mutate `approval_requests`, `semesters`, `subjects`, and `notifications`.
   - `submit_sgi_calculation(semester_id uuid, inputs jsonb)` → Recomputes SGI authoritatively server-side from verified DB marks + `sgiRules` before queuing approval.
   - `get_student_attendance_summary(student_id uuid, sem_no int)` & `get_batch_attendance_report(batch_id uuid, sem_no int)` → Eliminates legacy N+1 query loops.
   - `process_od_request(od_id uuid, decision approval_status, remarks text)` → Updates both `CONDUCTED` and matching future `SCHEDULED` sessions.
   - `close_semester_attendance(...)` & `reopen_semester_attendance(...)` (Admin-privileged!).
3. **Edge Functions (Deno):**
   - `send-push-fcm` (Database webhook on `notifications` insert — async, non-blocking).
   - `send-contact-email` (Resend API for authenticated Student/Mentor support contact forms).
   - `admin-manage-users` (Provision Mentor/Admin accounts & cohort reassignment).

## 3. Performance & Indexing Commitments Prepared in SGI 2.0

- All lists (Approvals queue, Student rosters, Daily attendance history, Notifications, LEAP applications) use bounded pagination parameters (`page`, `pageSize`) in service boundaries.
- Dashboard summaries load lightweight summary DTOs separately from semester-level subject drill-downs (`fetchSemesterByNumber(semNo)`), eliminating `N+1` queries.
