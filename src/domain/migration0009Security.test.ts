import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  calculateCatTotals,
  calculateSgiBreakdown,
  evaluateSemesterWorkflowStage,
  getSgiGradeLabel,
} from "./sgiRules";
import {
  handleAuthLogin,
  type AuthBrokerAdminClient,
  type AuthSignInClient,
  type BrokerProfileRecord,
} from "../../supabase/functions/auth-login/handler";
import {
  handleStudentRegister,
  type StudentRegisterAdminClient,
} from "../../supabase/functions/student-register/handler";
import { handleReviewStudentRegistration } from "../../supabase/functions/review-student-registration/handler";
import { handleStudentRegistrationStatus } from "../../supabase/functions/student-registration-status/handler";
import type { SupabaseAdminLike } from "../../supabase/functions/_shared/security";

const ROOT_DIR = path.resolve(__dirname, "../..");
const MIGRATION_0006_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060006_edge_function_runtime_fixes.sql"
);
const MIGRATION_0009_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060009_foundation_registration_academics_and_workflow.sql"
);
const CONFIG_TOML_PATH = path.join(ROOT_DIR, "supabase/config.toml");

const VALID_SALT = "sgi-2026-prod-rate-limit-secret-salt-32ch!";
const ALLOWED_ORIGIN = "https://sgi.example.edu";
const REJECTED_ORIGIN = "https://evil.example.com";
const TURNSTILE_SECRET = "1x0000000000000000000000000000000AA";

function extractSqlBlock(sql: string, startMarker: string, nextMarker: string): string {
  const start = sql.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf(nextMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

/**
 * Deterministic model mirroring Migration 0009 `submit_sgi_calculation()` SQL arithmetic
 * to verify mathematical parity against `src/domain/sgiRules.ts`.
 */
function simulateSql0009SgiCalculation(params: {
  subjects: Array<{
    credits: number;
    isInternal: boolean;
    cat1State: "published" | "absent" | "nil" | "not_published";
    cat1Marks: number | null;
    cat2State: "published" | "absent" | "nil" | "not_published";
    cat2Marks: number | null;
    cat3State: "published" | "absent" | "nil" | "not_published";
    cat3Marks: number | null;
    finalCaMarks: number;
  }>;
  gpa: number;
  prevGpa: number;
  cgpa: number;
  attendancePct: number;
  creditCourses: number;
  codingPlatforms: number;
  normalCourses: number;
  miniProjects: number;
  mainProjects: number;
  otherProjects: Array<{ name: string; count: number; points: number }>;
  leaderWin: number;
  memberWin: number;
  leaderPlace: number;
  memberPlace: number;
  participation: number;
  workshop: number;
  ruleVersion?: {
    academicWeight: number;
    skillsWeight: number;
    projectsWeight: number;
    activitiesWeight: number;
    disciplineWeight: number;
    projectsEnabled: boolean;
  };
}) {
  // Match PostgreSQL numeric half-away-from-zero rounding (avoids IEEE-754 7.095*100=709.4999... drift)
  const round2 = (n: number) => {
    const rounded = Math.round((n + Math.sign(n) * 1e-12) * 100) / 100;
    return rounded === 0 ? 0 : rounded;
  };
  const requireValid = (val: number, min: number, max: number, name: string) => {
    if (!Number.isFinite(val) || val < min || val > max) {
      throw new Error(`${name} (${val}) must be between ${min} and ${max}.`);
    }
    return round2(val);
  };

  const gpa = requireValid(params.gpa, 0, 10, "gpa");
  const prevGpa = requireValid(params.prevGpa, 0, 10, "prev_gpa");
  const cgpa = requireValid(params.cgpa, 0, 10, "cgpa");
  const att = requireValid(params.attendancePct, 0, 100, "attendance_pct");

  const rule = params.ruleVersion ?? {
    academicWeight: 0.4,
    skillsWeight: 0.2,
    projectsWeight: 0.1,
    activitiesWeight: 0.2,
    disciplineWeight: 0.1,
    projectsEnabled: true,
  };

  let cat1Total = 0;
  let cat1Max = 0;
  let cat2Total = 0;
  let cat2Max = 0;
  let cat3Total = 0;
  let cat3Max = 0;

  for (const s of params.subjects) {
    if (!s.isInternal || s.credits <= 0) continue;
    if (s.cat1State === "published" || s.cat1State === "absent") {
      cat1Total += s.cat1Marks ?? 0;
      cat1Max += 100;
    }
    if (s.cat2State === "published" || s.cat2State === "absent") {
      cat2Total += s.cat2Marks ?? 0;
      cat2Max += 100;
    }
    if (s.cat3State === "published" || s.cat3State === "absent") {
      cat3Total += s.cat3Marks ?? 0;
      cat3Max += 100;
    }
  }

  const cat1OutOf10 = cat1Max > 0 ? round2((cat1Total / cat1Max) * 10) : 0;
  const cat2OutOf10 = cat2Max > 0 ? round2((cat2Total / cat2Max) * 10) : 0;
  const cat3OutOf10 = cat3Max > 0 ? round2((cat3Total / cat3Max) * 10) : 0;

  const otherSum = params.otherProjects.reduce(
    (sum, item) => sum + (item.name.trim() ? item.count * item.points : 0),
    0
  );

  const academicRaw =
    0.15 * cat1OutOf10 +
    0.15 * cat2OutOf10 +
    0.2 * cat3OutOf10 +
    0.25 * gpa +
    0.25 * cgpa;
  const skillsRaw = Math.min(
    3 * params.creditCourses + 3 * params.codingPlatforms + 1 * params.normalCourses,
    10
  );
  const projectsRaw = rule.projectsEnabled
    ? Math.min(2 * params.miniProjects + 3 * params.mainProjects + otherSum, 10)
    : 0;
  const activitiesRaw = Math.min(
    3.0 * params.leaderWin +
      2.5 * params.memberWin +
      2.5 * params.leaderPlace +
      2.0 * params.memberPlace +
      1.0 * params.participation +
      1.0 * params.workshop,
    10
  );
  const attScore = att / 20;
  const gpaScore = gpa > prevGpa ? 5 : gpa === prevGpa ? 3 : 1;
  const disciplineRaw = Math.min(attScore + gpaScore, 10);

  const finalSgi = round2(
    Math.min(
      academicRaw * rule.academicWeight +
        skillsRaw * rule.skillsWeight +
        projectsRaw * rule.projectsWeight +
        activitiesRaw * rule.activitiesWeight +
        disciplineRaw * rule.disciplineWeight,
      10.0
    )
  );

  const gradeLabel =
    finalSgi >= 9.0
      ? "O (Excellent)"
      : finalSgi >= 8.0
        ? "A (Very Good)"
        : finalSgi >= 7.0
          ? "B (Good)"
          : finalSgi >= 6.0
            ? "C (Average)"
            : "D (Needs Improvement)";

  return {
    academicScore: round2(Math.min(academicRaw, 10)),
    skillsScore: round2(skillsRaw),
    projectsScore: round2(projectsRaw),
    activitiesScore: round2(activitiesRaw),
    disciplineScore: round2(disciplineRaw),
    finalSgi,
    gradeLabel,
  };
}

describe("Migration 0009 — SQL Schema, Security, Privileges & Business Rules", () => {
  const sql0006 = fs.readFileSync(MIGRATION_0006_PATH, "utf8");
  const sql0009 = fs.readFileSync(MIGRATION_0009_PATH, "utf8");
  const configToml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");

  it("orders cleanly after 0008 and keeps migrations 0001-0008 separate and scope-bounded", () => {
    const migrationFiles = fs
      .readdirSync(path.join(ROOT_DIR, "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const idx0008 = migrationFiles.indexOf(
      "202612060008_authentication_security_hardening.sql"
    );
    const idx0009 = migrationFiles.indexOf(
      "202612060009_foundation_registration_academics_and_workflow.sql"
    );
    expect(idx0008).toBeGreaterThanOrEqual(0);
    expect(idx0009).toBe(idx0008 + 1);

    expect(sql0009).toContain(
      "REVOKE ALL ON FUNCTION public.resolve_login_email(text)\n  FROM PUBLIC, anon, authenticated, service_role;"
    );

    expect(sql0009).not.toMatch(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.(?:mark_attendance|submit_od|submit_sap|sync_coding|submit_leap)/i
    );
    expect(sql0009).not.toMatch(/CREATE\s+BUCKET.*signature/i);
    expect(sql0009).not.toMatch(/INSERT\s+INTO\s+storage\.buckets/i);

    expect(sql0009).toContain("CREATE POLICY sgi_avatars_owner_delete ON storage.objects");
    expect(sql0009).toContain("CREATE POLICY sgi_attachments_owner_delete ON storage.objects");

    expect(configToml).toMatch(/\[functions\.student-register\]\s+verify_jwt\s*=\s*false/);
    expect(configToml).toMatch(
      /\[functions\.student-registration-status\]\s+verify_jwt\s*=\s*false/
    );
    expect(configToml).toMatch(/\[functions\.review-student-registration\]\s+verify_jwt\s*=\s*true/);
  });

  it("Fix A: matches Migration 0006 insert_deduped_notifications contract (message_plain, recipient_role, dedupe_key) and fails loudly on drop", () => {
    // Verify 0006 contract fields directly
    expect(sql0006).toContain("recipient_role text");
    expect(sql0006).toContain("message_plain text");
    expect(sql0006).toContain("AND x.message_plain IS NOT NULL");

    // Helper must wrap every 0009 notification, supply message_plain + recipient_role, and check inserted count
    const notifHelper = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.emit_workflow_notification(",
      "CREATE OR REPLACE FUNCTION public.submit_or_resubmit_student_registration_record("
    );
    expect(notifHelper).toContain("'recipient_role', v_role");
    expect(notifHelper).toContain("'message_plain', v_msg");
    expect(notifHelper).toContain("'dedupe_key', v_dedupe");
    expect(notifHelper).toContain("RAISE EXCEPTION 'Notification delivery failed");

    // Outside emit_workflow_notification, NO function may call insert_deduped_notifications directly
    const outsideHelper = sql0009.replace(notifHelper, "").replace(/--.*$/gm, "");
    expect(outsideHelper).not.toContain("insert_deduped_notifications");

    // Verify all 10 required notification emission paths & roles
    const submitRegBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.submit_or_resubmit_student_registration_record(",
      "CREATE OR REPLACE FUNCTION public.admin_assign_registration_mentor("
    );
    expect(submitRegBlock).toContain("'mentor'");
    expect(submitRegBlock).toContain("'stu-reg-pending:' || v_new_app_id::text");

    const assignMentorBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.admin_assign_registration_mentor(",
      "CREATE OR REPLACE FUNCTION public.decide_student_registration_application("
    );
    expect(assignMentorBlock).toContain("'mentor'");
    expect(assignMentorBlock).toContain("'stu-reg-assigned:' || v_app.id::text || ':' || v_mentor.id::text");

    const decideRegBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.decide_student_registration_application(",
      "CREATE OR REPLACE FUNCTION public.mark_student_registration_auth_activated("
    );
    expect(decideRegBlock).toContain("'student-reg-rejected:' || v_app.id::text");
    expect(decideRegBlock).toContain("'student-reg-approved:' || v_app.id::text");
    expect(decideRegBlock).toContain("'student'");

    const activateRegBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.mark_student_registration_auth_activated(",
      "CREATE OR REPLACE FUNCTION public.get_student_registration_status_summary("
    );
    expect(activateRegBlock).toContain("'student-reg-activated:' || v_app.id::text");
    expect(activateRegBlock).toContain("'student'");

    const decideAcadBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.decide_academic_approval(",
      "CREATE OR REPLACE FUNCTION public.withdraw_academic_approval("
    );
    expect(decideAcadBlock).toContain("'acad-dec:' || v_req.id::text || ':' || v_decision");
    expect(decideAcadBlock).toContain("'student'");

    // Submission notifications for semester reg, credit subjects, verification, final CA, SGI calc -> mentor
    expect(sql0009).toContain("'sem-reg:' || v_req_id::text");
    expect(sql0009).toContain("'cred-subj:' || v_req_id::text");
    expect(sql0009).toContain("'verif:' || v_req_id::text");
    expect(sql0009).toContain("'final-ca:' || v_req_id::text");
    expect(sql0009).toContain("'sgi-calc:' || v_req_id::text");
  });

  it("drops exact 0001 inline constraint names and hardens profiles trigger as SECURITY INVOKER without GUCs", () => {
    expect(sql0009).toContain("DROP CONSTRAINT IF EXISTS profiles_account_status_check;");
    expect(sql0009).toContain(
      "CHECK (account_status IN ('Pending', 'Active', 'Inactive', 'Suspended'))"
    );
    expect(sql0009).toContain("DROP CONSTRAINT IF EXISTS audit_logs_actor_role_check;");
    expect(sql0009).toContain("CHECK (actor_role IN ('student', 'mentor', 'admin', 'system'))");

    const triggerBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.tg_protect_profile_privilege_columns()",
      "DROP TRIGGER IF EXISTS trg_protect_profile_privilege_columns"
    );
    expect(triggerBlock).toContain("SECURITY INVOKER");
    expect(triggerBlock).not.toContain("SECURITY DEFINER");
    expect(triggerBlock).not.toMatch(/current_setting\s*\(/i);
    expect(triggerBlock).toContain("current_user IN ('service_role', 'postgres', 'supabase_admin')");
    expect(triggerBlock).toContain("public.current_active_sgi_role()");
    expect(triggerBlock).toContain("NEW.role IS DISTINCT FROM OLD.role");
    expect(triggerBlock).toContain("NEW.account_status IS DISTINCT FROM OLD.account_status");
    expect(triggerBlock).toContain("NEW.assigned_mentor_id IS DISTINCT FROM OLD.assigned_mentor_id");
    expect(triggerBlock).toContain("NEW.dob IS DISTINCT FROM OLD.dob");
  });

  it("explicitly restores service_role permissions and restricts authenticated client DML on 0009 tables", () => {
    expect(sql0009).toMatch(
      /REVOKE ALL ON TABLE[\s\S]*public\.student_registration_applications,[\s\S]*public\.academic_approval_requests[\s\S]*FROM PUBLIC, anon, authenticated, service_role;/
    );
    expect(sql0009).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE[\s\S]*public\.student_registration_applications,[\s\S]*public\.academic_approval_requests[\s\S]*TO service_role;/
    );
    expect(sql0009).toMatch(
      /GRANT SELECT ON TABLE[\s\S]*public\.student_registration_applications,[\s\S]*public\.academic_approval_requests[\s\S]*TO authenticated;/
    );

    expect(sql0009).toContain(
      "GRANT UPDATE (name, phone, avatar_url, signature_path, profile_completed, updated_at)\n  ON public.profiles TO authenticated;"
    );

    expect(sql0009).toContain(
      "REVOKE ALL ON FUNCTION public.emit_workflow_notification(uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;"
    );
    expect(sql0009).toContain(
      "GRANT EXECUTE ON FUNCTION public.decide_student_registration_application(uuid, uuid, text, text) TO service_role;"
    );
    expect(sql0009).toContain(
      "GRANT EXECUTE ON FUNCTION public.mark_student_registration_auth_activated(uuid, uuid, boolean, text) TO service_role;"
    );
    expect(sql0009).toContain(
      "GRANT EXECUTE ON FUNCTION public.get_student_registration_status_summary(text, text, date) TO service_role;"
    );
    expect(sql0009).toContain(
      "GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;"
    );
    expect(sql0009).toContain(
      "GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;"
    );
  });

  it("preserves rejected registration history via partial unique indexes and requires GoTrue activation before Active login", () => {
    expect(sql0009).toContain("uq_stu_reg_app_active_auth_user");
    expect(sql0009).toContain("uq_stu_reg_app_active_profile");
    expect(sql0009).toContain("WHERE status IN ('PENDING', 'APPROVED');");
    expect(sql0009).not.toMatch(/auth_user_id\s+uuid\s+NOT NULL\s+UNIQUE/i);
    expect(sql0009).toContain("uq_stu_reg_audit_auth_activated");
    expect(sql0009).toContain("FOR UPDATE");

    const decideRegBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.decide_student_registration_application(",
      "CREATE OR REPLACE FUNCTION public.mark_student_registration_auth_activated("
    );
    expect(decideRegBlock).toContain("IF v_app.status = 'APPROVED' THEN");
    expect(decideRegBlock).toContain(
      "'needs_unban', (v_app.auth_activation_state <> 'UNBANNED')"
    );
    expect(decideRegBlock).not.toMatch(/SET account_status = 'Active'/);
  });

  it("Fix B: matches frontend CAT 1-3 -> Credit Subjects -> Verification -> Final CA -> SGI ordering and lock invariants", () => {
    // 1. save_student_cat_marks must allow CAT entry after registration_approved (BEFORE credit_subjects)
    //    and freeze CAT marks once credit_subjects_submitted OR credit_subjects_approved
    const catBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.save_student_cat_marks(",
      "CREATE OR REPLACE FUNCTION public.submit_verification_step("
    );
    expect(catBlock).toContain("IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.registration_approved THEN");
    expect(catBlock).toContain("IF v_wf.credit_subjects_submitted OR v_wf.credit_subjects_approved THEN");
    expect(catBlock).not.toContain("NOT v_wf.credit_subjects_approved");
    expect(catBlock).toContain("v_state NOT IN ('published', 'absent', 'nil')");

    // 2. submit_credit_subjects_step must require cat1_saved AND cat2_saved AND cat3_saved
    const creditBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.submit_credit_subjects_step(",
      "CREATE OR REPLACE FUNCTION public.save_student_cat_marks("
    );
    expect(creditBlock).toContain("IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN");
    expect(creditBlock).toContain("s.cat1_state = 'not_published'");
    expect(creditBlock).toContain("cardinality(COALESCE(p_deletion_ids, '{}'::uuid[]))");
    expect(creditBlock).toContain("IF jsonb_typeof(v_additions) <> 'array' THEN");
    expect(creditBlock).toContain(
      'Duplicate subject code "%" found within credit subject additions.'
    );
    expect(creditBlock).toContain("v_credits < 0 OR v_credits > 10");

    // 3. Frontend workflow stage parity: credits unlocks only after allCatsFilled, and locks CAT
    const preCats = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        { isInternal: true, cat1State: "published", cat2State: "not_published", cat3State: "not_published" },
      ],
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(preCats.canAccessCat).toBe(true);
    expect(preCats.catLocked).toBe(false);
    expect(preCats.canSubmitCredits).toBe(false);

    const postCats = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        { isInternal: true, cat1State: "published", cat2State: "absent", cat3State: "nil" },
      ],
      creditsDone: false,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(postCats.allCatsFilled).toBe(true);
    expect(postCats.canSubmitCredits).toBe(true);
    expect(postCats.catLocked).toBe(false);

    const postCredits = evaluateSemesterWorkflowStage({
      semesterStatus: "In Progress",
      subjects: [
        { isInternal: true, cat1State: "published", cat2State: "absent", cat3State: "nil" },
      ],
      creditsDone: true,
      verified: false,
      caDone: false,
      sgiDone: false,
    });
    expect(postCredits.catLocked).toBe(true);
    expect(postCredits.canSubmitVerify).toBe(true);

    // 4. Verification, Final CA, SGI, Reopen & Historical 'O' checks
    const decideAcadBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.decide_academic_approval(",
      "CREATE OR REPLACE FUNCTION public.withdraw_academic_approval("
    );
    const decideAcadSqlOnly = decideAcadBlock.replace(/--.*$/gm, "");
    expect(decideAcadSqlOnly).not.toMatch(/ON\s+CONFLICT[\s\S]{0,60}DO\s+NOTHING/i);
    expect(decideAcadBlock).toContain("v_matched <> v_del_len");
    expect(decideAcadBlock).toContain("v_pending_add_count <> v_add_len");
    expect(decideAcadBlock).toContain("v_conflict_count > 0");
    expect(decideAcadBlock).toContain(
      "NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved AND v_wf.credit_subjects_approved)"
    );

    expect(sql0009).toContain("OR (is_historical_legacy = TRUE AND grade = 'O')");
    const finalCaBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.submit_final_ca_and_grades(",
      "CREATE OR REPLACE FUNCTION public.require_valid_sgi_metric("
    );
    expect(finalCaBlock).toContain(
      "v_grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC')"
    );
    expect(finalCaBlock).toContain("v_distinct_ids <> v_active_count");
    expect(finalCaBlock).toContain("v_matched_ids <> v_active_count");

    const reopenBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.reopen_student_semester_step(",
      "-- ============================================================================\n-- 6. Row-Level Security Policies"
    );
    expect(reopenBlock).toContain(
      "IF v_step NOT IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES', 'SGI_CALCULATION')"
    );
    expect(reopenBlock).toContain("reopened_count = v_wf.reopened_count + 1");

    const wfInvariantBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.tg_enforce_academic_workflow_invariants()",
      "DROP TRIGGER IF EXISTS trg_enforce_academic_workflow_invariants"
    );
    expect(wfInvariantBlock).toContain("SECURITY INVOKER");
    expect(wfInvariantBlock).toContain("NEW.reopened_count < OLD.reopened_count");

    const regSemBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.register_student_semester(",
      "CREATE OR REPLACE FUNCTION public.submit_credit_subjects_step("
    );
    expect(regSemBlock).toContain("p_semester_no < 1 OR p_semester_no > 8");
    expect(regSemBlock).toContain("v_wf.workflow_status <> 'REJECTED'");
    expect(regSemBlock).not.toMatch(/semester_no - 1/);
  });

  it("Fix C: verifies exact 0-10 five-pillar SGI formula, versioned rules, boundaries, and frontend parity", () => {
    const sgiBlock = extractSqlBlock(
      sql0009,
      "CREATE OR REPLACE FUNCTION public.submit_sgi_calculation(",
      "CREATE OR REPLACE FUNCTION public.decide_academic_approval("
    );

    // SQL structure assertions
    expect(sgiBlock).toContain("0.15 * v_cat1_out_of_10");
    expect(sgiBlock).toContain("0.15 * v_cat2_out_of_10");
    expect(sgiBlock).toContain("0.20 * v_cat3_out_of_10");
    expect(sgiBlock).toContain("0.25 * v_gpa");
    expect(sgiBlock).toContain("0.25 * v_cgpa");
    expect(sgiBlock).toContain("COALESCE(v_rule.academic_weight, 0.40)");
    expect(sgiBlock).toContain("COALESCE(v_rule.skills_weight, 0.20)");
    expect(sgiBlock).toContain("COALESCE(v_rule.projects_weight, 0.10)");
    expect(sgiBlock).toContain("COALESCE(v_rule.activities_weight, 0.20)");
    expect(sgiBlock).toContain("COALESCE(v_rule.discipline_weight, 0.10)");
    expect(sgiBlock).toContain("COALESCE(v_rule.projects_enabled, TRUE)");
    expect(sgiBlock).toContain("WHEN v_final_sgi >= 9.0 THEN 'O (Excellent)'");
    expect(sgiBlock).toContain("WHEN v_final_sgi >= 6.0 THEN 'C (Average)'");
    expect(sgiBlock).toContain("10.00");
    expect(sgiBlock).not.toContain("/100)");

    // Helper for backend/frontend parity check
    const assertParity = (
      input: Parameters<typeof simulateSql0009SgiCalculation>[0],
      expectedMinMax?: { finalSgi?: number; gradeLabel?: string }
    ) => {
      const sqlResult = simulateSql0009SgiCalculation(input);
      const catTotals = calculateCatTotals(
        input.subjects.map((s) => ({
          credits: s.credits,
          isInternal: s.isInternal,
          cat1: s.cat1State === "nil" ? "nil" : s.cat1State === "absent" ? 0 : s.cat1Marks,
          cat2: s.cat2State === "nil" ? "nil" : s.cat2State === "absent" ? 0 : s.cat2Marks,
          cat3: s.cat3State === "nil" ? "nil" : s.cat3State === "absent" ? 0 : s.cat3Marks,
        }))
      );
      const feResult = calculateSgiBreakdown({
        cat1OutOf10: catTotals.cat1OutOf10,
        cat2OutOf10: catTotals.cat2OutOf10,
        cat3OutOf10: catTotals.cat3OutOf10,
        gpa: input.gpa,
        prevGpa: input.prevGpa,
        cgpa: input.cgpa,
        attendancePct: input.attendancePct,
        creditCourses: input.creditCourses,
        codingPlatforms: input.codingPlatforms,
        normalCourses: input.normalCourses,
        miniProjects: input.miniProjects,
        mainProjects: input.mainProjects,
        otherProjects: input.otherProjects,
        leaderWin: input.leaderWin,
        memberWin: input.memberWin,
        leaderPlace: input.leaderPlace,
        memberPlace: input.memberPlace,
        participation: input.participation,
        workshop: input.workshop,
      });

      expect(sqlResult.academicScore).toBe(feResult.academicScore);
      expect(sqlResult.skillsScore).toBe(feResult.skillsScore);
      expect(sqlResult.projectsScore).toBe(feResult.projectsScore);
      expect(sqlResult.activitiesScore).toBe(feResult.activitiesScore);
      expect(sqlResult.disciplineScore).toBe(feResult.disciplineScore);
      expect(sqlResult.finalSgi).toBe(feResult.finalSgi);
      expect(sqlResult.gradeLabel).toBe(feResult.gradeLabel);
      // Verify result fits numeric(4,2) (<= 99.99 and <= 10.00)
      expect(sqlResult.finalSgi).toBeLessThanOrEqual(10);
      expect(sqlResult.finalSgi).toBeGreaterThanOrEqual(0);
      if (expectedMinMax?.finalSgi !== undefined) {
        expect(sqlResult.finalSgi).toBe(expectedMinMax.finalSgi);
      }
      if (expectedMinMax?.gradeLabel !== undefined) {
        expect(sqlResult.gradeLabel).toBe(expectedMinMax.gradeLabel);
      }
    };

    // 1. Minimum valid score (discipline min = 0/20 + 1 = 1 -> 1 * 0.1 = 0.10)
    assertParity(
      {
        subjects: [
          {
            credits: 4,
            isInternal: true,
            cat1State: "absent",
            cat1Marks: 0,
            cat2State: "published",
            cat2Marks: 0,
            cat3State: "published",
            cat3Marks: 0,
            finalCaMarks: 0,
          },
        ],
        gpa: 0,
        prevGpa: 1,
        cgpa: 0,
        attendancePct: 0,
        creditCourses: 0,
        codingPlatforms: 0,
        normalCourses: 0,
        miniProjects: 0,
        mainProjects: 0,
        otherProjects: [],
        leaderWin: 0,
        memberWin: 0,
        leaderPlace: 0,
        memberPlace: 0,
        participation: 0,
        workshop: 0,
      },
      { finalSgi: 0.1, gradeLabel: "D (Needs Improvement)" }
    );

    // 2. Maximum valid score (all 5 pillars capped at 10 -> final 10.00 fits numeric(4,2))
    assertParity(
      {
        subjects: [
          {
            credits: 4,
            isInternal: true,
            cat1State: "published",
            cat1Marks: 100,
            cat2State: "published",
            cat2Marks: 100,
            cat3State: "published",
            cat3Marks: 100,
            finalCaMarks: 100,
          },
        ],
        gpa: 10,
        prevGpa: 9.5,
        cgpa: 10,
        attendancePct: 100,
        creditCourses: 3,
        codingPlatforms: 2,
        normalCourses: 1,
        miniProjects: 3,
        mainProjects: 3,
        otherProjects: [{ name: "Patent", count: 1, points: 5 }],
        leaderWin: 4,
        memberWin: 0,
        leaderPlace: 0,
        memberPlace: 0,
        participation: 0,
        workshop: 0,
      },
      { finalSgi: 10.0, gradeLabel: "O (Excellent)" }
    );

    // 3. Mixed realistic decimal precision + NIL/0-cr/non-internal subjects + equal GPA tie
    assertParity({
      subjects: [
        {
          credits: 4,
          isInternal: true,
          cat1State: "published",
          cat1Marks: 84,
          cat2State: "nil",
          cat2Marks: null,
          cat3State: "published",
          cat3Marks: 77,
          finalCaMarks: 82,
        },
        {
          credits: 3,
          isInternal: true,
          cat1State: "published",
          cat1Marks: 71,
          cat2State: "published",
          cat2Marks: 68,
          cat3State: "absent",
          cat3Marks: 0,
          finalCaMarks: 65,
        },
        {
          credits: 0,
          isInternal: true,
          cat1State: "published",
          cat1Marks: 100,
          cat2State: "published",
          cat2Marks: 100,
          cat3State: "published",
          cat3Marks: 100,
          finalCaMarks: 100,
        },
        {
          credits: 2,
          isInternal: false,
          cat1State: "not_published",
          cat1Marks: null,
          cat2State: "not_published",
          cat2Marks: null,
          cat3State: "not_published",
          cat3Marks: null,
          finalCaMarks: 95,
        },
      ],
      gpa: 8.45,
      prevGpa: 8.45,
      cgpa: 8.12,
      attendancePct: 91.5,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 2,
      miniProjects: 1,
      mainProjects: 1,
      otherProjects: [{ name: "Hackathon Prototype", count: 1, points: 2 }],
      leaderWin: 1,
      memberWin: 1,
      leaderPlace: 0,
      memberPlace: 1,
      participation: 1,
      workshop: 1,
    });

    // 4. Projects disabled in versioned rule
    const projectsDisabled = simulateSql0009SgiCalculation({
      subjects: [
        {
          credits: 4,
          isInternal: true,
          cat1State: "published",
          cat1Marks: 80,
          cat2State: "published",
          cat2Marks: 80,
          cat3State: "published",
          cat3Marks: 80,
          finalCaMarks: 80,
        },
      ],
      gpa: 8,
      prevGpa: 7.5,
      cgpa: 8,
      attendancePct: 90,
      creditCourses: 2,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 2,
      mainProjects: 2,
      otherProjects: [],
      leaderWin: 2,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 0,
      workshop: 0,
      ruleVersion: {
        academicWeight: 0.4,
        skillsWeight: 0.2,
        projectsWeight: 0.1,
        activitiesWeight: 0.2,
        disciplineWeight: 0.1,
        projectsEnabled: false,
      },
    });
    expect(projectsDisabled.projectsScore).toBe(0);

    // 5. Boundary grade thresholds matching sgiRules.ts
    expect(getSgiGradeLabel(9.0)).toBe("O (Excellent)");
    expect(getSgiGradeLabel(8.99)).toBe("A (Very Good)");
    expect(getSgiGradeLabel(8.0)).toBe("A (Very Good)");
    expect(getSgiGradeLabel(7.99)).toBe("B (Good)");
    expect(getSgiGradeLabel(7.0)).toBe("B (Good)");
    expect(getSgiGradeLabel(6.99)).toBe("C (Average)");
    expect(getSgiGradeLabel(6.0)).toBe("C (Average)");
    expect(getSgiGradeLabel(5.99)).toBe("D (Needs Improvement)");

    // 6. Out-of-range metric check
    expect(() =>
      simulateSql0009SgiCalculation({
        subjects: [],
        gpa: 10.5,
        prevGpa: 8,
        cgpa: 8,
        attendancePct: 90,
        creditCourses: 0,
        codingPlatforms: 0,
        normalCourses: 0,
        miniProjects: 0,
        mainProjects: 0,
        otherProjects: [],
        leaderWin: 0,
        memberWin: 0,
        leaderPlace: 0,
        memberPlace: 0,
        participation: 0,
        workshop: 0,
      })
    ).toThrow(/gpa/);
  });
});

describe("Migration 0009 — Companion Edge Function Runtime Security", () => {
  it("auth-login rejects Active profile whose registration_activation_state is not UNBANNED and strips registration metadata", async () => {
    const profileBase: BrokerProfileRecord = {
      id: "u-stu-new",
      role: "student",
      identifier: "24CSR101",
      roll_no: "24CSR101",
      mentor_code: null,
      name: "Kavya S",
      email: "24csr101@kongu.edu",
      department: "CSE",
      account_status: "Active",
      registration_status: "APPROVED",
      registration_activation_state: "FAILED_UNBAN",
    };

    const makeAuthClients = (prof: BrokerProfileRecord, flipToPendingOnSecondLookup = false) => {
      let lookupCount = 0;
      const signOutMock = vi.fn(async () => ({ data: {}, error: null }));
      const adminClient: AuthBrokerAdminClient = {
        rpc: vi.fn(async (fn: string) => {
          if (fn === "reserve_auth_login_buckets") {
            return { data: { allowed: true, id_challenge_required: false }, error: null };
          }
          if (fn === "complete_auth_login_reservations") {
            return { data: { applied: true }, error: null };
          }
          if (fn === "resolve_login_profile_for_broker") {
            lookupCount += 1;
            const current =
              flipToPendingOnSecondLookup && lookupCount > 1
                ? { ...prof, registration_activation_state: "PENDING_UNBAN" }
                : prof;
            return { data: { match_count: 1, profile: current }, error: null };
          }
          return { data: null, error: { message: "unknown" } };
        }),
        auth: { admin: { signOut: signOutMock } },
      };

      const createAuthClient = (): AuthSignInClient => ({
        auth: {
          signInWithPassword: vi.fn(async () => ({
            data: {
              user: { id: prof.id },
              session: { access_token: "jwt-1", refresh_token: "ref-1", user: { id: prof.id } },
            },
            error: null,
          })),
        },
      });

      return { adminClient, createAuthClient, signOutMock };
    };

    const failedUnban = makeAuthClients(profileBase);
    const res1 = await handleAuthLogin(
      new Request("https://edge.local/auth-login", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "24CSR101",
          password: "Password#123",
          requestedRole: "student",
        }),
      }),
      {
        adminClient: failedUnban.adminClient,
        createAuthClient: failedUnban.createAuthClient,
        env: { allowedOrigins: ALLOWED_ORIGIN, rateLimitSalt: VALID_SALT, requireTurnstile: false },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.10",
        applyTimingJitter: async () => undefined,
      }
    );
    expect(res1.status).toBe(401);

    const toctouFlip = makeAuthClients(
      { ...profileBase, registration_activation_state: "UNBANNED" },
      true
    );
    const res2 = await handleAuthLogin(
      new Request("https://edge.local/auth-login", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "24CSR101",
          password: "Password#123",
          requestedRole: "student",
        }),
      }),
      {
        adminClient: toctouFlip.adminClient,
        createAuthClient: toctouFlip.createAuthClient,
        env: { allowedOrigins: ALLOWED_ORIGIN, rateLimitSalt: VALID_SALT, requireTurnstile: false },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.10",
        applyTimingJitter: async () => undefined,
      }
    );
    expect(res2.status).toBe(401);
    expect(toctouFlip.signOutMock).toHaveBeenCalledWith("jwt-1", "local");

    const unbanned = makeAuthClients({
      ...profileBase,
      registration_activation_state: "UNBANNED",
    });
    const res3 = await handleAuthLogin(
      new Request("https://edge.local/auth-login", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "24CSR101",
          password: "Password#123",
          requestedRole: "student",
        }),
      }),
      {
        adminClient: unbanned.adminClient,
        createAuthClient: unbanned.createAuthClient,
        env: { allowedOrigins: ALLOWED_ORIGIN, rateLimitSalt: VALID_SALT, requireTurnstile: false },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.10",
        applyTimingJitter: async () => undefined,
      }
    );
    expect(res3.status).toBe(200);
    const body3 = (await res3.json()) as { profile: Record<string, unknown> };
    expect(body3.profile.registration_status).toBeUndefined();
    expect(body3.profile.registration_activation_state).toBeUndefined();
  });

  it("Fix D: student-register blocks unverified password replacement, enforces ownership proof, preserves history, avoids duplicates, and prevents enumeration", async () => {
    const basePayload = {
      rollNo: "24CSR201",
      regNo: "920424104201",
      name: "Divya Bharathi",
      email: "24csr201@kongu.edu",
      phone: "9876500111",
      dob: "2006-04-12",
      programme: "B.E.",
      department: "CSE",
      academicYears: "2024-2028",
      yearLabel: "II Year",
      batchNo: "24CSEB1",
      section: "A",
      currentSemester: 3,
      password: "StrongPassword#1",
      turnstileToken: "cf-ok-token",
    };

    const makeRegClient = (opts: {
      allowSignup: boolean;
      lookupResult: Record<string, unknown>;
      submitError?: string;
      proofUser?: { id: string; email?: string } | null;
    }) => {
      const createUser = vi.fn(async () => ({
        data: { user: { id: "auth-new-1" } },
        error: null,
      }));
      const updateUserById = vi.fn(async () => ({
        data: { user: { id: "auth-old-1" } },
        error: null,
      }));
      const deleteUser = vi.fn(async () => ({ error: null }));
      const rpc = vi.fn(async (fn: string) => {
        if (fn === "reserve_auth_login_buckets") {
          return { data: { allowed: true }, error: null };
        }
        if (fn === "complete_auth_login_reservations") {
          return { data: { applied: true }, error: null };
        }
        if (fn === "lookup_rejected_registration_for_resubmit") {
          return { data: opts.lookupResult, error: null };
        }
        if (fn === "submit_or_resubmit_student_registration_record") {
          if (opts.submitError) {
            return { data: null, error: { message: opts.submitError } };
          }
          return {
            data: {
              application_id: "app-2",
              attempt_number: opts.lookupResult.mode === "RESUBMIT" ? 2 : 1,
              assigned_mentor_id: "mentor-1",
              status: "PENDING",
            },
            error: null,
          };
        }
        return { data: null, error: { message: "unknown" } };
      });

      const adminClient: StudentRegisterAdminClient = {
        auth: {
          getUser: vi.fn(async (token: string) => {
            if (token === "valid-owner-jwt" && opts.proofUser) {
              return { data: { user: opts.proofUser }, error: null };
            }
            return { data: { user: null }, error: { message: "Invalid JWT" } };
          }),
          admin: { createUser, updateUserById, deleteUser },
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { setting_value: { allowStudentSignup: opts.allowSignup } },
                error: null,
              }),
            }),
          }),
        }),
        rpc,
      };

      return { adminClient, createUser, updateUserById, deleteUser };
    };

    // 1. Governance disabled -> 403
    const disabled = makeRegClient({ allowSignup: false, lookupResult: { mode: "NEW" } });
    const resDisabled = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      }),
      {
        adminClient: disabled.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resDisabled.status).toBe(403);
    expect(disabled.createUser).not.toHaveBeenCalled();

    // 2. Resubmit WITH replacePassword=true WITHOUT ownershipProofJwt -> 403, NEVER modifies password
    const replaceNoProof = makeRegClient({
      allowSignup: true,
      lookupResult: {
        mode: "RESUBMIT",
        auth_user_id: "auth-old-1",
        prior_application_id: "app-rejected-0",
      },
    });
    const resReplaceNoProof = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, replacePassword: true }),
      }),
      {
        adminClient: replaceNoProof.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resReplaceNoProof.status).toBe(403);
    expect(replaceNoProof.updateUserById).not.toHaveBeenCalled();
    expect(replaceNoProof.createUser).not.toHaveBeenCalled();

    // 3. Resubmit WITHOUT replacePassword -> reuses existing Auth user without modifying password & without revealing internal state
    const resubmitKeepPwd = makeRegClient({
      allowSignup: true,
      lookupResult: {
        mode: "RESUBMIT",
        auth_user_id: "auth-old-1",
        prior_application_id: "app-rejected-0",
      },
    });
    const resKeep = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, retainExistingPassword: true, password: "" }),
      }),
      {
        adminClient: resubmitKeepPwd.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resKeep.status).toBe(201);
    const keepBody = (await resKeep.json()) as Record<string, unknown>;
    expect(keepBody.passwordUpdated).toBe(false);
    expect(keepBody.resubmitted).toBeUndefined();
    expect(resubmitKeepPwd.createUser).not.toHaveBeenCalled();
    expect(resubmitKeepPwd.updateUserById).not.toHaveBeenCalled();

    // 4. Resubmit WITH verified ownershipProofJwt -> updates password while keeping ban_duration: '876000h'
    const resubmitVerified = makeRegClient({
      allowSignup: true,
      lookupResult: {
        mode: "RESUBMIT",
        auth_user_id: "auth-old-1",
        prior_application_id: "app-rejected-0",
      },
      proofUser: { id: "auth-old-1", email: "24csr201@kongu.edu" },
    });
    const resVerified = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...basePayload,
          replacePassword: true,
          ownershipProofJwt: "valid-owner-jwt",
        }),
      }),
      {
        adminClient: resubmitVerified.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resVerified.status).toBe(201);
    const verifiedBody = (await resVerified.json()) as Record<string, unknown>;
    expect(verifiedBody.passwordUpdated).toBe(true);
    expect(resubmitVerified.createUser).not.toHaveBeenCalled();
    expect(resubmitVerified.updateUserById).toHaveBeenCalledWith("auth-old-1", {
      password: "StrongPassword#1",
      ban_duration: "876000h",
      email_confirm: true,
    });

    // 5. Wrong/conflicting identity returns uniform non-enumerating 409
    const mismatch = makeRegClient({
      allowSignup: true,
      lookupResult: {
        mode: "IDENTITY_MISMATCH_REQUIRES_ADMIN",
        error: "internal details should not be echoed directly",
      },
    });
    const resMismatch = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      }),
      {
        adminClient: mismatch.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resMismatch.status).toBe(409);
    const mismatchBody = (await resMismatch.json()) as Record<string, unknown>;
    expect(mismatchBody.code).toBe("REGISTRATION_UNAVAILABLE");

    // 6. New signup rolls back Auth user if DB persistence fails
    const rollback = makeRegClient({
      allowSignup: true,
      lookupResult: { mode: "NEW" },
      submitError: "DB error",
    });
    const resRollback = await handleStudentRegister(
      new Request("https://edge.local/student-register", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      }),
      {
        adminClient: rollback.adminClient,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.15",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resRollback.status).toBe(400);
    expect(rollback.deleteUser).toHaveBeenCalledWith("auth-new-1");
  });

  it("CORS & Activation Retry: review-student-registration enforces SGI origin allowlist, preflight, JWT/role checks, and keeps Pending on GoTrue failure", async () => {
    let unbanShouldFail = true;
    const rpcCalls: Array<{ fn: string; params?: Record<string, unknown> }> = [];
    const updateUserById = vi.fn(async () => {
      if (unbanShouldFail) {
        return { data: { user: null }, error: { message: "GoTrue gateway 503", status: 503 } };
      }
      return { data: { user: { id: "stu-auth-1" } }, error: null };
    });

    const adminClient: SupabaseAdminLike = {
      auth: {
        getUser: async (token: string) =>
          token === "mentor-jwt"
            ? { data: { user: { id: "mentor-1" } }, error: null }
            : { data: { user: null }, error: { message: "Invalid JWT" } },
        admin: {
          createUser: vi.fn() as any,
          updateUserById,
          deleteUser: vi.fn() as any,
        },
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: {
                id: "mentor-1",
                role: "mentor",
                identifier: "MTR-CSE-014",
                name: "Dr. Priya",
                email: "priya@kongu.edu",
                account_status: "Active",
              },
              error: null,
            }),
          }),
        }),
      }),
      rpc: vi.fn(async (fn: string, params?: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        if (fn === "decide_student_registration_application") {
          return {
            data: {
              application_id: "11111111-1111-4111-8111-111111111111",
              auth_user_id: "stu-auth-1",
              status: "APPROVED",
              auth_activation_state: unbanShouldFail ? "PENDING_UNBAN" : "FAILED_UNBAN",
              needs_unban: true,
            },
            error: null,
          };
        }
        if (fn === "mark_student_registration_auth_activated") {
          return {
            data: {
              application_id: "11111111-1111-4111-8111-111111111111",
              auth_activation_state: params?.p_success ? "UNBANNED" : "FAILED_UNBAN",
              activated: Boolean(params?.p_success),
            },
            error: null,
          };
        }
        return { data: null, error: { message: "unexpected" } };
      }),
    };

    const reviewEnv = { allowedOrigins: ALLOWED_ORIGIN };

    // 1. Disallowed origin -> 403, no CORS allow header
    const resRejectedOrigin = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", {
        method: "POST",
        headers: { Origin: REJECTED_ORIGIN, "Content-Type": "application/json" },
        body: "{}",
      }),
      { adminClient, env: reviewEnv }
    );
    expect(resRejectedOrigin.status).toBe(403);
    expect(resRejectedOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();

    // 2. Wildcard-only env -> 500 fail closed
    const resWildcardConfig = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: "{}",
      }),
      { adminClient, env: { allowedOrigins: "*" } }
    );
    expect(resWildcardConfig.status).toBe(500);

    // 3. Preflight OPTIONS for allowed origin -> 204 with exact origin (never *)
    const resPreflight = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", {
        method: "OPTIONS",
        headers: { Origin: ALLOWED_ORIGIN },
      }),
      { adminClient, env: reviewEnv }
    );
    expect(resPreflight.status).toBe(204);
    expect(resPreflight.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);
    expect(resPreflight.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    expect(resPreflight.headers.get("Vary")).toBe("Origin");

    // 4. Unauthenticated request preserves exact origin CORS on 401
    const resUnauth = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: "{}",
      }),
      { adminClient, env: reviewEnv }
    );
    expect(resUnauth.status).toBe(401);
    expect(resUnauth.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);

    const reqInit = {
      method: "POST",
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: "Bearer mentor-jwt",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        applicationId: "11111111-1111-4111-8111-111111111111",
        decision: "APPROVE",
      }),
    };

    // 5. GoTrue unban fails -> marks FAILED_UNBAN, keeps Pending, returns 502 with exact CORS
    const resFail = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", reqInit),
      { adminClient, env: reviewEnv }
    );
    expect(resFail.status).toBe(502);
    expect(resFail.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);
    expect(
      rpcCalls.some(
        (c) => c.fn === "mark_student_registration_auth_activated" && c.params?.p_success === false
      )
    ).toBe(true);

    // 6. Retry -> GoTrue unban succeeds -> marks UNBANNED + Active
    unbanShouldFail = false;
    const resRetry = await handleReviewStudentRegistration(
      new Request("https://edge.local/review-student-registration", reqInit),
      { adminClient, env: reviewEnv }
    );
    expect(resRetry.status).toBe(200);
    expect(resRetry.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);
    const bodyRetry = (await resRetry.json()) as {
      authActivationState: string;
      activated: boolean;
    };
    expect(bodyRetry.authActivationState).toBe("UNBANNED");
    expect(bodyRetry.activated).toBe(true);
  });

  it("student-registration-status enforces Turnstile + rate-limit and omits all reviewer/mentor PII", async () => {
    let attempts = 0;
    const client = {
      rpc: vi.fn(async (fn: string) => {
        if (fn === "reserve_auth_login_buckets") {
          attempts += 1;
          if (attempts > 1) {
            return { data: { allowed: false, retry_after_seconds: 120 }, error: null };
          }
          return { data: { allowed: true }, error: null };
        }
        if (fn === "complete_auth_login_reservations") {
          return { data: { applied: true }, error: null };
        }
        if (fn === "get_student_registration_status_summary") {
          return {
            data: {
              found: true,
              status: "REJECTED",
              attempt_number: 1,
              submitted_at: "2026-12-06T08:00:00Z",
              reviewed_at: "2026-12-06T09:00:00Z",
              activation_pending: false,
              rejection_reason: "Upload clearer roll number proof.",
            },
            error: null,
          };
        }
        return { data: null, error: null };
      }),
    };

    const resOk = await handleStudentRegistrationStatus(
      new Request("https://edge.local/student-registration-status", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          rollNo: "24CSR201",
          email: "24csr201@kongu.edu",
          dob: "2006-04-12",
          turnstileToken: "cf-ok",
        }),
      }),
      {
        adminClient: client,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.20",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resOk.status).toBe(200);
    const jsonOk = (await resOk.json()) as Record<string, unknown>;
    expect(jsonOk).toEqual({
      found: true,
      status: "REJECTED",
      attemptNumber: 1,
      submittedAt: "2026-12-06T08:00:00Z",
      reviewedAt: "2026-12-06T09:00:00Z",
      activationPending: false,
      rejectionReason: "Upload clearer roll number proof.",
    });

    const resLimited = await handleStudentRegistrationStatus(
      new Request("https://edge.local/student-registration-status", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({
          rollNo: "24CSR201",
          email: "24csr201@kongu.edu",
          dob: "2006-04-12",
          turnstileToken: "cf-ok",
        }),
      }),
      {
        adminClient: client,
        env: {
          allowedOrigins: ALLOWED_ORIGIN,
          rateLimitSalt: VALID_SALT,
          turnstileSecretKey: TURNSTILE_SECRET,
          requireTurnstile: true,
        },
        allowUnverifiedIpForTest: true,
        testClientIp: "203.0.113.20",
        verifyTurnstile: async () => ({ success: true }),
      }
    );
    expect(resLimited.status).toBe(429);
    expect(resLimited.headers.get("Retry-After")).toBe("120");
  });

  it("preserves Auth Admin `this` receiver during GoTrue unban, supports Mentor/Admin retry of APPROVED pending/failed batch applications, and renders Retry Activation UI conditionally", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const React = await import("react");
    const { StudentRegistrationApplicationsList } = await import(
      "@/features/shared/StudentRegistrationApplicationsList"
    );
    const { needsRegistrationActivationRetry } = await import("@/services/liveRolePortalService");

    // Simulate GoTrueAdminApi where `updateUserById` relies on `this.fetch`
    let shouldFailUnban = false;
    class StrictGoTrueAdmin {
      public readonly fetchCalls: Array<{ uid: string; attrs: Record<string, unknown> }> = [];
      private readonly fetch = async (uid: string, attrs: Record<string, unknown>) => {
        this.fetchCalls.push({ uid, attrs });
        if (shouldFailUnban) {
          return { data: { user: null }, error: { message: "GoTrue gateway 503" } };
        }
        return { data: { user: { id: uid } }, error: null };
      };

      async updateUserById(uid: string, attrs: Record<string, unknown>) {
        return await this.fetch(uid, attrs);
      }
    }

    const strictAdmin = new StrictGoTrueAdmin();
    const applications = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        auth_user_id: "stu-batch-1",
        assigned_mentor_id: "mentor-1",
        status: "APPROVED",
        auth_activation_state: "PENDING_UNBAN",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        auth_user_id: "stu-batch-2",
        assigned_mentor_id: "mentor-1",
        status: "APPROVED",
        auth_activation_state: "FAILED_UNBAN",
      },
    ];
    const profilesDb = [
      { id: "admin-1", role: "admin", identifier: "ADMIN-001", name: "Admin", email: "a@kec.edu", account_status: "Active" },
      { id: "mentor-1", role: "mentor", identifier: "MTR-1", name: "Assigned Mentor", email: "m1@kec.edu", account_status: "Active" },
      { id: "mentor-other", role: "mentor", identifier: "MTR-2", name: "Other Mentor", email: "m2@kec.edu", account_status: "Active" },
      { id: "stu-1", role: "student", identifier: "25CSR001", name: "Student", email: "s@kec.edu", account_status: "Active" },
    ];

    const client: any = {
      auth: {
        getUser: async (token: string) => {
          const p = profilesDb.find((row) => `jwt-${row.id}` === token);
          return p ? { data: { user: { id: p.id, email: p.email } }, error: null } : { data: { user: null }, error: { message: "bad jwt" } };
        },
        admin: strictAdmin,
      },
      from: () => ({
        select: () => ({
          eq: (_col: string, val: unknown) => ({
            single: async () => {
              const p = profilesDb.find((row) => row.id === val) ?? null;
              return { data: p, error: p ? null : { message: "not found" } };
            },
          }),
        }),
      }),
      rpc: vi.fn(async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "decide_student_registration_application") {
          const app = applications.find((a) => a.id === params?.p_application_id);
          const actor = profilesDb.find((p) => p.id === params?.p_actor_id);
          if (!app) return { data: null, error: { message: "Application not found." } };
          if (!actor || (actor.role !== "admin" && actor.role !== "mentor")) {
            return { data: null, error: { message: "Forbidden: Active Mentor or Admin required." } };
          }
          if (actor.role === "mentor" && app.assigned_mentor_id !== actor.id) {
            return { data: null, error: { message: "Forbidden: Mentors may only review applications assigned to them." } };
          }
          return {
            data: {
              application_id: app.id,
              auth_user_id: app.auth_user_id,
              status: app.status,
              auth_activation_state: app.auth_activation_state,
              already_decided: true,
              needs_unban: app.auth_activation_state !== "UNBANNED",
            },
            error: null,
          };
        }
        if (fn === "mark_student_registration_auth_activated") {
          const app = applications.find((a) => a.id === params?.p_application_id)!;
          app.auth_activation_state = params?.p_success ? "UNBANNED" : "FAILED_UNBAN";
          return {
            data: {
              application_id: app.id,
              auth_activation_state: app.auth_activation_state,
              activated: Boolean(params?.p_success),
            },
            error: null,
          };
        }
        return { data: null, error: { message: "unknown" } };
      }),
    };

    const callReview = (token: string, appId: string) =>
      handleReviewStudentRegistration(
        new Request("https://edge.local/review-student-registration", {
          method: "POST",
          headers: {
            Origin: ALLOWED_ORIGIN,
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ applicationId: appId, decision: "APPROVE" }),
        }),
        { adminClient: client, env: { allowedOrigins: ALLOWED_ORIGIN } }
      );

    // Unauthorized Student & Unassigned Mentor rejected cleanly
    expect((await callReview("jwt-stu-1", applications[0].id)).status).toBe(403);
    expect((await callReview("jwt-mentor-other", applications[0].id)).status).toBe(403);

    // Failed unban keeps retryable FAILED_UNBAN
    shouldFailUnban = true;
    const failRes = await callReview("jwt-mentor-1", applications[0].id);
    expect(failRes.status).toBe(502);
    expect(applications[0].auth_activation_state).toBe("FAILED_UNBAN");

    // Assigned Mentor retries batch item #1 safely using StrictGoTrueAdmin (`this.fetch` bound!)
    shouldFailUnban = false;
    const mentorRetryRes = await callReview("jwt-mentor-1", applications[0].id);
    expect(mentorRetryRes.status).toBe(200);
    expect(((await mentorRetryRes.json()) as { authActivationState: string }).authActivationState).toBe("UNBANNED");
    expect(applications).toHaveLength(2);

    // Active Admin retries batch item #2 individually without creating duplicate applications
    const adminRetryRes = await callReview("jwt-admin-1", applications[1].id);
    expect(adminRetryRes.status).toBe(200);
    expect(((await adminRetryRes.json()) as { authActivationState: string }).authActivationState).toBe("UNBANNED");
    expect(applications).toHaveLength(2);
    expect(strictAdmin.fetchCalls.map((c) => c.uid)).toEqual(["stu-batch-1", "stu-batch-1", "stu-batch-2"]);

    // UI condition & rendered output: Retry Activation shown ONLY for APPROVED + non-UNBANNED
    expect(needsRegistrationActivationRetry({ status: "APPROVED", authActivationState: "PENDING_UNBAN" })).toBe(true);
    expect(needsRegistrationActivationRetry({ status: "APPROVED", authActivationState: "FAILED_UNBAN" })).toBe(true);
    expect(needsRegistrationActivationRetry({ status: "APPROVED", authActivationState: "UNBANNED" })).toBe(false);
    expect(needsRegistrationActivationRetry({ status: "PENDING", authActivationState: "PENDING_UNBAN" })).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(StudentRegistrationApplicationsList, {
        title: "Registrations",
        emptyTitle: "None",
        emptyDescription: "Empty",
        registrations: [
          {
            id: "r-retry-failed",
            rollNo: "25CSR001",
            regNo: "REG1",
            name: "Retry Failed Student",
            email: "s1@kec.edu",
            phone: "999",
            department: "CSE",
            programme: "B.E.",
            yearLabel: "I Year",
            batchNo: "2025",
            section: "A",
            currentSemester: 1,
            status: "APPROVED",
            authActivationState: "FAILED_UNBAN",
            attemptNumber: 1,
            submittedAt: "2026-12-10T00:00:00Z",
            rejectionReason: null,
          },
          {
            id: "r-unbanned",
            rollNo: "25CSR002",
            regNo: "REG2",
            name: "Active Student",
            email: "s2@kec.edu",
            phone: "999",
            department: "CSE",
            programme: "B.E.",
            yearLabel: "I Year",
            batchNo: "2025",
            section: "A",
            currentSemester: 1,
            status: "APPROVED",
            authActivationState: "UNBANNED",
            attemptNumber: 1,
            submittedAt: "2026-12-10T00:00:00Z",
            rejectionReason: null,
          },
        ],
        onRefresh: async () => {},
        onReviewDecision: async () => ({ status: "APPROVED", authActivationState: "UNBANNED" }),
        onSuccessMessage: () => {},
        onErrorMessage: () => {},
      })
    );
    expect(html).toContain("Retry Activation");
    expect(html).toContain("Activation Failed · Retry Needed");
    expect(html.match(/Retry Activation/g)?.length).toBe(1);

    const adminUsersSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/admin/users/AdminUsersPage.tsx"),
      "utf8"
    );
    const mentorApprovalsSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/mentor/approvals/MentorApprovalsPage.tsx"),
      "utf8"
    );
    expect(adminUsersSrc).toContain("StudentRegistrationApplicationsList");
    expect(mentorApprovalsSrc).toContain("StudentRegistrationApplicationsList");
  });
});
