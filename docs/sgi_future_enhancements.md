# SGI 2.0 Future Enhancements (Deferred Beyond SGI 1.0 Parity)

Per project governance, **net-new features not present in `SGI-OLD-REFERENCE`** are isolated here so existing SGI 1.0 parity is audited, reviewed, and approved first before expanding scope.

1. **Daily Activity Tracker & Mentor Daily Log Verification**
   - *Gap in SGI 1.0:* Verified via full source inspection that SGI 1.0 has no daily study journal, coding log, or habit tracker (only semester-end aggregate counts in `calculate_sgi.php`).
   - *Future Plan:* Add `daily_activity_logs` PostgreSQL table, configurable streak metrics, and mentor daily verification workflow.
2. **Institutional H1–H12 Attendance & OD Engine (Full Live Server Implementation)**
   - *Gap in `SGI-OLD-REFERENCE`:* `attendance*.php` files were absent from this snapshot of `SGI-OLD-REFERENCE` (only documented in the architecture report and manual `%` entry in `verify_marks.php`).
   - *Note:* SGI 2.0 provides frontend views for Student/Mentor/Admin Attendance parity with the architecture spec while keeping `verify_marks.php` % entry functional; full SQL H1/H5 views and timetable session generators will bind in Phase 3 Supabase integration.
3. **Rich Coding Profile Sync (LeetCode / HackerRank API / Scraper Jobs)**
   - Currently URL-only (`leap_apply.php`, `leap_profile_edit.php`); automated difficulty stats & streak syncing can be added via scheduled Edge Functions.
4. **Student-Submitted Project & Hackathon Evidence Repository (Prior to Semester SGI)**
   - Allowing year-round incremental submission of projects, certificates, and workshops that automatically aggregate into Stage 6 `calculate_sgi` totals once verified by mentors.
5. **Native Print / Server PDF Export (`@react-pdf/renderer` or Edge PDF)**
   - SGI 2.0 currently provides full `@media print` A4 reports matching `print_dashboard.php`, `print_subjects.php`, and `print_report.php`. Server-signed archival PDFs can follow Supabase Storage integration.
6. **PWA Offline Caching & Push Notification Preferences Matrix**
   - Per-category push delivery settings & offline dashboard caching for `SGI-Android-App` WebView clients.
