# SGI 2.0 — Performance, Code Quality, Routing, Accessibility & Security Audit

**Audit Scope:** Static source review + build/typecheck/lint tool execution across `src/` (`package.json`, Vite config, router, services, hooks, UI primitives). Zero files modified.

---

## 1. Build, TypeScript, Linting & Test Baseline

| Check Command | Result | Exact Evidence |
|---|---|---|
| `npx.cmd tsc --noEmit` | **PASS (`TSC_EXIT=0`)** | Zero strict TypeScript compiler errors across all 64 `.ts`/`.tsx` files in `src/`. |
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS (`BUILD_EXIT=0`)** | `2138 modules transformed`; `dist/assets/index-BwJ7La3F.css` (`68.06 kB` / `12.14 kB` gzip) + `dist/assets/index-B8Atvkq5.js` (`1,206.60 kB` / `317.41 kB` gzip). **Chunk size exceeds 500 kB Vite limit.** |
| `npm.cmd run lint` (`eslint .`) | **FAIL (`LINT_EXIT=1`)** | `'eslint' is not recognized` — `eslint` and ESLint config are missing from `devDependencies` despite `"lint"` existing in `package.json`. |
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
   - All searches and filters (`AcademicsPage`, `NotificationsPage`, `MentorDashboardPage`, `AdminUsersPage`) run `Array.filter()` over small mock arrays (`<= 20` items) in memory — fast now, requires debounced Supabase `ilike` queries at institutional scale (`500+` students).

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
  1. **Cascading Escape Behavior:** In components triggering Escape key in `Dialog`, focus restoration (`previousActiveElement.focus()` on close) and focus trapping inside `Dialog` (`dialog.tsx`) are missing — Tab key can escape behind the backdrop overlay.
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
