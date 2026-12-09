# SGI Business Rules, Scoring Formulas & Validations

All rules below are extracted directly from `SGI-OLD-REFERENCE/*.php` and documented alongside observed bugs/inconsistencies. **Reusable TypeScript calculation functions implementing these verified rules live in `src/domain/sgiRules.ts`.**

---

## 1. SGI Formula & Category Calculations (`calculate_sgi.php`, `about.php`)

Each of the 5 pillars is scored on a **0.00 – 10.00** scale:

1. **Academic Score (Weight: 40%)**
   - Includes **only** subjects with `internal === 'yes'` and `credits > 0`.
   - For each CAT ($i \in \{1, 2, 3\}$), any subject marked `'nil'` is excluded from **both** numerator (`cat_i_total`) and denominator (`cat_i_max`):
     $$\text{cat}_i\_10 = \begin{cases} \text{round}\left(\frac{\text{cat}_i\text{Total}}{\text{cat}_i\text{Max}} \times 10,\; 2\right) & \text{if } \text{cat}_i\text{Max} > 0 \\ 0 & \text{otherwise} \end{cases}$$
   - Weighted Academic pillar:
     $$\text{academic} = 0.15(\text{cat1\_10}) + 0.15(\text{cat2\_10}) + 0.20(\text{cat3\_10}) + 0.25(\text{gpa}) + 0.25(\text{cgpa})$$

2. **Skills Score (Weight: 20%, max 10.0)**
   $$\text{skills} = \min\Big(3 \times \text{credit\_courses} + 3 \times \text{coding\_platforms} + 1 \times \text{normal\_courses},\; 10\Big)$$

3. **Projects Score (Weight: 10%, max 10.0)**
   $$\text{projects} = \min\Big(2 \times \text{mini\_projects} + 3 \times \text{main\_projects} + \sum (\text{other\_count}_k \times \text{other\_points}_k),\; 10\Big)$$

4. **Activities Score (Weight: 20%, max 10.0)**
   $$\text{activities} = \min\Big(3 \times \text{leader\_win} + 2.5 \times \text{member\_win} + 2.5 \times \text{leader\_place} + 2.0 \times \text{member\_place} + 1 \times \text{participation} + 1 \times \text{workshop},\; 10\Big)$$

5. **Discipline Score (Weight: 10%, max 10.0)**
   $$\text{att\_score} = \frac{\text{attendance\%}}{20} \quad (\text{capped proportionally up to } 5.0)$$
   $$\text{gpa\_score} = \begin{cases} 5 & \text{if } \text{gpa} > \text{prev\_gpa} \\ 3 & \text{if } \text{gpa} = \text{prev\_gpa} \\ 1 & \text{if } \text{gpa} < \text{prev\_gpa} \end{cases}$$
   $$\text{discipline} = \text{att\_score} + \text{gpa\_score}$$

6. **Final SGI Score & Grade Classification**
   $$\text{SGI} = \text{round}\left(\frac{4(\text{academic}) + 2(\text{skills}) + 1(\text{projects}) + 2(\text{activities}) + 1(\text{discipline})}{10},\; 2\right)$$
   - `>= 9.0` → **O (Excellent)**
   - `>= 8.0` → **A (Very Good)**
   - `>= 7.0` → **B (Good)**
   - `>= 6.0` → **C (Average)**
   - `< 6.0` → **D (Needs Improvement)**

---

## 2. CAT, CA, GPA, CGPA & Analytics Rules

- **CAT Tokens (`cat1_marks.php`, `cat2_marks.php`, `cat3_marks.php`):**
  - `AB` (Absent) stores numeric `0` and **counts in denominator**.
  - `NIL` (Not Conducted) stores `'nil'` and is **excluded from denominator**.
  - Zero-credit subjects (`credits === 0`) are excluded from CAT exam totals/percentages.
  - Editing CAT 1/2/3 is locked once `credits_done === true` (after mentor approves `Credit Subjects`).
  - *Observed PHP Bug:* `cat3_marks.php` computes per-subject `total` and `percentage` only upon saving CAT 3. SGI 2.0 recalculates live across conducted CATs consistently.
- **Continuous Assessment (`final_ca_marks.php`):**
  - `ca_percent = ca_max > 0 ? round((ca_scored / ca_max) * 100, 2) : 0`.
- **GPA & CGPA (`academics.php`, `verify_marks.php`, `final_ca_marks.php`):**
  - `prev_gpa`, `gpa`, and `cgpa` are **student-entered and mentor-verified** (0–10 scale) alongside uploaded result & CA documents (`<= 5 MB`), NOT derived from credit-grade formulas.
  - Cross-semester Average GPA & Average SGI (`academics.php`) are unweighted arithmetic means over semesters that have values.
- **Cross-Semester Subject Analytics (`analytics.php`):**
  - Subject ranking composite = `0.4 * avg_cat + 0.6 * ca_percent` (requires CA marks present).
  - *Observed PHP Bugs:* `verify_marks.php` line 17 & `print_report.php` include `'nil'` subjects in `$maxTotal` (`* 100`), deflating reported %. `print_subjects.php` line 39 divides total CAT by `3` unconditionally instead of conducted count. SGI 2.0 `sgiRules.ts` implements the canonical non-`'nil'` conducted divisor rule and documents the legacy discrepancy.

---

## 3. Workflow State Machine, Validations & Permissions

1. **6-Stage Gated Semester Pipeline (`semester_detail.php`, `approvals.php`):**
   - Stage 1: `Semester Registration` (Pending Mentor Approval) → inserts `semesters` + `subjects`.
   - Stage 2: `CAT 1 / CAT 2 / CAT 3` entry (editable until Stage 3 mentor approval). Deleting semester or editing subjects allowed only before CAT 1 is saved.
   - Stage 3: `Credit Subjects` (staged additions/deletions of `internal = 'no'` subjects) → Mentor Approval sets `credits_done = true` & freezes CAT 1–3.
   - Stage 4: `Verification` (confirms CAT marks + `prev_gpa` + `attendance`) → Mentor Approval sets `verified = true`.
   - Stage 5: `Final CA Marks` (requires `verified = true`; enters subject CA + `gpa` + `cgpa` + docs) → Mentor Approval sets `ca_done = true`.
   - Stage 6: `SGI Calculation` (requires `reg` match + pillar counts) → Mentor Approval writes final scores (`sgi`, 5 pillar scores) and unlocks `print_report`.
2. **Duplicate Pending Guard:** Students cannot submit two concurrent `pending` approvals of the same `type` for the same semester, and can only delete their own `pending` approval requests (`approvals.php` line 558).
3. **Mentor Ownership Enforcement:** Mentors can only inspect and approve/reject records for students whose `mentor_id` matches the logged-in mentor (`approvals.php` line 284).
4. **Upload Caps:** Profile photo `<= 2 MB` (`signup.php`, `update_profile.php`; *Note: `mentor_update_profile.php` UI text states 200 KB but enforces 2 MB*); Signature `<= 1 MB`; Academic documents (`result_photo`, `ca_photo`) `<= 5 MB`. *Note: `mentor_announcements.php` lacked upload size cap in SGI 1.0.*
5. **LEAP Enrollment Rules (`leap_apply.php`, `mentor_leap_*.php`):**
   - Profile URLs strictly domain-checked (`leetcode.com`, `hackerrank.com`).
   - Only mentors can accept/reject applications and assign/edit `pacc_level` (`ELITE`, `SUPER`, `ADVANCE`).
   - Suspended training sessions (`status === 'SUSPENDED'`) are excluded from training attendance % (`PRESENT / CONDUCTED`).
   - `leap_tests` results respect `DRAFT` vs `PUBLISHED` + `ABSENT` states.
6. **Institutional Attendance Rules (Architecture Blueprint Section 8):**
   - H1–H12 timetable grid (`H1` Morning `08:45–09:35`, `H5` Afternoon unit); holidays and suspended/cancelled sessions excluded from denominators; sequential Semester 1–8 `OPEN`/`CLOSED`/`LOCKED` lifecycle (`Admin` privilege for `reopen_semester`).
