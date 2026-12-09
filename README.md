# SGI 2.0 — Student Growth Index Institutional Portal

SGI 2.0 is a role-based holistic student growth tracking and institutional governance web application built with **React, TypeScript, Vite, Tailwind CSS, shadcn/ui, and Supabase**.

---

## Portals & Roles

- **Student Portal (`/login`, `/signup`, `/dashboard`)**: Semester registration, sequential CAT 1–3 entry, Credit Subjects, Verification, Final CA + private Storage document uploads (`PDF` / `JPG` / `PNG`), Mentor-reviewed Projects & Activities for SGI calculation, historical & invalidated result timelines, Attendance & OD submission, Coding Profile snapshots & manual achievement claims, LEAP enrollment, and Announcements/Notifications.
- **Mentor Portal (`/mentor/login`, `/mentor/dashboard`)**: Cohort dashboard, staged academic workflow approvals & audited step reopening (`reopen_student_semester_step`), pending Student self-registration reviews, session attendance & OD decisions, coding manual claim verification, and LEAP governance.
- **Admin Portal (`/admin/login`, `/admin/dashboard`)**: Institutional analytics (`get_admin_dashboard_summary`), User Directory & Student 360° inspector, Academic Settings & Rule Versions, Batches, Attendance & LEAP oversight, Reports & CSV export, and Audit Logs.

---

## Mandatory SGI & Governance Rules

- **SGI Weighted Formula (0–10 scale)**:
  - **Academic**: 40% (`CAT1 15% + CAT2 15% + CAT3 20% + GPA 25% + CGPA 25%`)
  - **Skills**: 20%
  - **Projects**: 10% (student-submitted via Semester Detail & Mentor-approved; never a standalone module)
  - **Activities**: 20%
  - **Discipline**: 10%
- **SAP Tracking**: Tracked semester-wise out of a maximum of **5.0 points**, completely independent from SGI.
- **Historical & Reopen Integrity**: Workflow reopening invalidates current verified results cleanly (`sgi_grade = 'INVALIDATED'`, `is_current = false`) while preserving historical snapshots, approvals, and private Storage documents.

---

## Environment Configuration

Copy `.env.example` into `.env.local` and supply your Supabase project values (never commit real secrets or `.env.local`):

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key
VITE_TURNSTILE_SITE_KEY=your-cloudflare-turnstile-public-site-key
VITE_VAPID_PUBLIC_KEY=your-base64url-65-byte-vapid-public-key
```

> **Security Note:** Never prefix `SUPABASE_SERVICE_ROLE_KEY`, `TURNSTILE_SECRET_KEY`, `SGI_CRON_SECRET`, `AUTH_RATE_LIMIT_SALT`, or `VAPID_PRIVATE_KEY` with `VITE_`. Those belong exclusively in Supabase Edge Function secrets.

---

## Development, Testing & Build

```bash
# Install dependencies
npm install

# Run local development server
npm run dev

# Type-check TypeScript project references
npx tsc -b --noEmit

# Run automated Vitest suite
npm test -- --run

# Build production bundle into dist/
npm run build
```

Production builds (`import.meta.env.PROD`) automatically disable all local preview authentication and enforce real Supabase Auth JWT sessions, private Storage signed URLs, and server-side RLS policies.
