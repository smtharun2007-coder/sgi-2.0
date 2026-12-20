import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolvePrivateStorageImageUrl } from "@/services/supabaseStorage";
import { fetchLiveStudentAndMentorIdentity } from "@/services/profileMediaService";

const ROOT_DIR = process.cwd();
const STUDENT_DASHBOARD_PATH = path.join(
  ROOT_DIR,
  "src/features/student/dashboard/StudentDashboardPage.tsx"
);
const MY_PROFILE_PATH = path.join(
  ROOT_DIR,
  "src/features/student/profile/MyProfilePage.tsx"
);
const PROFILE_MEDIA_ELEMENTS_PATH = path.join(
  ROOT_DIR,
  "src/features/shared/ProfileMediaElements.tsx"
);
const ABOUT_CONTACT_PATH = path.join(
  ROOT_DIR,
  "src/features/student/about/AboutContactPage.tsx"
);
const MENTOR_SUPPORT_PATH = path.join(
  ROOT_DIR,
  "src/features/mentor/profile/MentorProfileSupportPage.tsx"
);
const PUBLIC_SGI_PDF_PATH = path.join(ROOT_DIR, "public/SGI.pdf");
const ROOT_SGI_PDF_PATH = path.join(ROOT_DIR, "SGI.pdf");
const SGI_PDF_CARD_PATH = path.join(ROOT_DIR, "src/features/shared/SgiPdfViewerCard.tsx");
const MIGRATION_0015_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060015_student_assigned_mentor_card_rpc.sql"
);

describe("Student Dashboard, Profile Media & About/Support UI Enhancements", () => {
  it("blocks public Storage URLs, traversal, and non-HTTPS paths in resolvePrivateStorageImageUrl", async () => {
    expect(await resolvePrivateStorageImageUrl("sgi-avatars", null)).toEqual({
      url: null,
      error: null,
    });

    const publicUrlRes = await resolvePrivateStorageImageUrl(
      "sgi-avatars",
      "https://example.supabase.co/storage/v1/object/public/sgi-avatars/uid/photo.png"
    );
    expect(publicUrlRes.url).toBeNull();
    expect(publicUrlRes.error).toMatch(/Public Storage URLs are blocked/i);

    const traversalRes = await resolvePrivateStorageImageUrl(
      "sgi-avatars",
      "../other-user/secret.png"
    );
    expect(traversalRes.url).toBeNull();
    expect(traversalRes.error).toMatch(/Invalid private storage object path/i);

    const httpRes = await resolvePrivateStorageImageUrl(
      "sgi-avatars",
      "http://insecure.example.com/photo.png"
    );
    expect(httpRes.url).toBeNull();
    expect(httpRes.error).toMatch(/Insecure non-HTTPS/i);

    const dataRes = await resolvePrivateStorageImageUrl(
      "sgi-avatars",
      "data:image/png;base64,iVBORw0KGgo="
    );
    expect(dataRes).toEqual({
      url: "data:image/png;base64,iVBORw0KGgo=",
      error: null,
    });
  });

  it("never injects hardcoded sample photos into resolved dashboard or mentor identity", async () => {
    const res = await fetchLiveStudentAndMentorIdentity(null);
    expect(res.source).toBe("mock");
    expect(res.student.photoUrl).toBeNull();
    expect(res.mentor?.photoUrl).toBeNull();
  });

  it("uses consistent enlarged frames, aspect-preserving object-contain, and fallback avatars across Dashboard & Profile", () => {
    const dashboardTsx = fs.readFileSync(STUDENT_DASHBOARD_PATH, "utf8");
    const profileTsx = fs.readFileSync(MY_PROFILE_PATH, "utf8");
    const sharedMediaTsx = fs.readFileSync(PROFILE_MEDIA_ELEMENTS_PATH, "utf8");

    // Compact Student Identity Card: left (photo + identity) | right (signature above assigned mentor)
    expect(dashboardTsx).toContain("lg:flex-row lg:items-start lg:justify-between lg:gap-6");
    expect(dashboardTsx).toContain("<ProfilePortraitFrame");
    expect(dashboardTsx).toContain('className="h-[144px] w-[124px]"');
    expect(dashboardTsx).toContain("<StudentSignatureFrame");
    expect(dashboardTsx).toContain('className="h-14 w-[168px]"');
    expect(dashboardTsx).toContain("lg:w-[272px] lg:flex-col lg:items-end");
    expect(dashboardTsx).toContain("<MentorAvatarBadge");
    expect(dashboardTsx).toContain('size="sm"');
    expect(dashboardTsx).toContain('size="lg"');

    // Consistent enlarged Profile portrait on Student Profile page + preserved upload & save handlers
    expect(profileTsx).toContain("<ProfilePortraitFrame");
    expect(profileTsx).toContain('className="h-24 w-24 sm:h-28 sm:w-28"');
    expect(profileTsx).toContain("<StudentSignatureFrame");
    expect(profileTsx).toContain("persistStudentPhotoUpload");
    expect(profileTsx).toContain("persistStudentSignatureUpload");
    expect(profileTsx).toContain("persistStudentProfileContact");
    expect(profileTsx).toContain("changePassword");

    // Shared media components preserve aspect ratio with object-contain and handle onError gracefully
    expect(sharedMediaTsx).toContain("object-contain");
    expect(sharedMediaTsx).toContain("onError={() => setFailed(true)}");
    expect(sharedMediaTsx).toContain("No signature uploaded");
  });

  it("enforces RLS-safe scoped assigned-mentor RPC in Migration 0015 without weakening profiles RLS", () => {
    const sql0015 = fs.readFileSync(MIGRATION_0015_PATH, "utf8");
    expect(sql0015).toContain("CREATE OR REPLACE FUNCTION public.get_my_assigned_mentor_card()");
    expect(sql0015).toContain("SECURITY DEFINER");
    expect(sql0015).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql0015).toContain("v_student.role <> 'student'");
    expect(sql0015).toContain("WHERE id = v_student.assigned_mentor_id");
    expect(sql0015).toContain("REVOKE ALL ON FUNCTION public.get_my_assigned_mentor_card() FROM PUBLIC, anon, authenticated, service_role;");
    expect(sql0015).toContain("GRANT EXECUTE ON FUNCTION public.get_my_assigned_mentor_card() TO authenticated;");
    expect(sql0015).not.toMatch(/CREATE\s+POLICY/i);
  });

  it("exposes inline SGI.pdf preview & download buttons on About & Contact page and preserves SGI.pdf assets", () => {
    const aboutTsx = fs.readFileSync(ABOUT_CONTACT_PATH, "utf8");
    const mentorSupportTsx = fs.readFileSync(MENTOR_SUPPORT_PATH, "utf8");

    expect(aboutTsx).toContain("SgiPdfInlineViewerCard");
    expect(aboutTsx).toContain("View SGI.pdf Inline");
    expect(aboutTsx).toContain("Download SGI.pdf");
    expect(aboutTsx).toContain('href="/SGI.pdf"');

    // Mentor support remains clean without inline PDF embed
    expect(mentorSupportTsx).not.toContain("SgiPdfInlineViewerCard");

    // Core About & Support sections remain intact
    expect(aboutTsx).toContain("About Student Growth Index (SGI)");
    expect(aboutTsx).toContain("SGI Grade Scale");
    expect(aboutTsx).toContain("Contact Support");
    expect(mentorSupportTsx).toContain("About SGI &amp; Grading Scale");
    expect(mentorSupportTsx).toContain("Contact Institutional Support");

    // Actual PDF asset and helper component remain preserved on disk
    expect(fs.existsSync(PUBLIC_SGI_PDF_PATH)).toBe(true);
    expect(fs.existsSync(ROOT_SGI_PDF_PATH)).toBe(true);
    expect(fs.existsSync(SGI_PDF_CARD_PATH)).toBe(true);
  });

  it("removes project/achievement report templates, scopes attendance to semester subjects with tailored declaration, and fixes SAP print pagination", () => {
    const reportsTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/student/reports/ReportsPage.tsx"),
      "utf8"
    );
    const sapPrintTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/shared/SapPrintReportView.tsx"),
      "utf8"
    );

    expect(reportsTsx).not.toContain("achievement_summary");
    expect(reportsTsx).not.toContain("coding_progress");
    expect(reportsTsx).not.toContain("certifications");
    expect(reportsTsx).not.toContain("MOCK_HACKATHONS");
    expect(reportsTsx).not.toContain("dateFrom");
    expect(reportsTsx).toContain("semesterAttendanceRows");
    expect(reportsTsx).toContain("semester-wise and subject-wise attendance details");

    expect(sapPrintTsx).toContain("print:break-inside-auto");
    expect(sapPrintTsx).toContain("sgi-print-keep-next");
  });

  it("plays samv1.mp4 full-screen without Skip option ONLY in installed standalone phone/PWA mode", async () => {
    const publicVideoPath = path.join(ROOT_DIR, "public/assets/branding/samv1.mp4");
    expect(fs.existsSync(publicVideoPath)).toBe(true);
    expect(fs.statSync(publicVideoPath).size).toBeGreaterThan(0);

    const introTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/common/AppLaunchVideoIntro.tsx"),
      "utf8"
    );
    const appTsx = fs.readFileSync(path.join(ROOT_DIR, "src/App.tsx"), "utf8");

    expect(introTsx).toContain('src="/assets/branding/samv1.mp4"');
    expect(introTsx).toContain("autoPlay");
    expect(introTsx).toContain("muted");
    expect(introTsx).toContain("playsInline");
    expect(introTsx).toContain("onEnded={dismiss}");
    expect(introTsx).toContain("onError={dismiss}");
    expect(introTsx).not.toContain("Skip");
    expect(appTsx).toContain("<AppLaunchVideoIntro />");

    const { isStandalonePwaLaunch } = await import("@/components/common/AppLaunchVideoIntro");

    try {
      // Standard browser tab -> NOT standalone -> no video plays
      vi.stubGlobal("window", {
        matchMedia: () => ({ matches: false }),
        navigator: { standalone: false },
      });
      expect(isStandalonePwaLaunch()).toBe(false);

      // Android/Chrome installed shortcut (display-mode: standalone) -> standalone -> plays video
      vi.stubGlobal("window", {
        matchMedia: (q: string) => ({ matches: q === "(display-mode: standalone)" }),
        navigator: { standalone: false },
      });
      expect(isStandalonePwaLaunch()).toBe(true);

      // iOS Safari Add-to-Home-Screen (navigator.standalone = true) -> standalone -> plays video
      vi.stubGlobal("window", {
        matchMedia: () => ({ matches: false }),
        navigator: { standalone: true },
      });
      expect(isStandalonePwaLaunch()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses student academicYears into Year From and Year To fields in MyProfilePage", async () => {
    const profileTsx = fs.readFileSync(
      path.join(ROOT_DIR, "src/features/student/profile/MyProfilePage.tsx"),
      "utf8"
    );
    expect(profileTsx).toContain("parseAcademicYearRange(s.academicYears)");
    expect(profileTsx).toContain("setYearFrom(parsedRange.from)");
    expect(profileTsx).toContain("setYearTo(parsedRange.to)");

    const { parseAcademicYearRange } = await import("@/features/student/profile/MyProfilePage");
    expect(parseAcademicYearRange("2025 - 2029")).toEqual({ from: "2025", to: "2029" });
    expect(parseAcademicYearRange("2025-2029")).toEqual({ from: "2025", to: "2029" });
    expect(parseAcademicYearRange("2024 – 2028")).toEqual({ from: "2024", to: "2028" });
    expect(parseAcademicYearRange("")).toEqual({ from: "", to: "" });
  });

  it("resolves active OPEN batch semester across Mentor views instead of relying on stale profile current_semester", async () => {
    const liveRoleSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/services/liveRolePortalService.ts"),
      "utf8"
    );
    const workflowSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/services/semesterWorkflowService.ts"),
      "utf8"
    );

    expect(liveRoleSrc).toContain("pickActiveBatchSemesterRow");
    expect(workflowSrc).toContain("activeBatchSem.semesterNo");

    const { pickActiveBatchSemesterRow } = await import("@/services/profileMediaService");
    const picked = pickActiveBatchSemesterRow(
      [
        { batch_no: "86TCS25", department: "CSE", semester_no: 1, academic_year_label: "2025 - 2026", status: "LOCKED" },
        { batch_no: "86TCS25", department: "CSE", semester_no: 2, academic_year_label: "2025 - 2026", status: "LOCKED" },
        { batch_no: "86TCS25", department: "CSE", semester_no: 3, academic_year_label: "2026 - 2027", status: "LOCKED" },
        { batch_no: "86TCS25", department: "CSE", semester_no: 4, academic_year_label: "2026 - 2027", status: "OPEN" },
      ],
      "86TCS25",
      "CSE"
    );
    expect(picked).toEqual({ semesterNo: 4, academicYearLabel: "2026 - 2027" });
  });

  it("auto-finalizes reopened legacy FINAL_CA_GRADES approvals from verified historical_snapshots in Migration 0036", () => {
    const sql0036 = fs.readFileSync(
      path.join(
        ROOT_DIR,
        "supabase/migrations/202612060036_legacy_final_ca_auto_finalize_with_sgi_snapshot.sql"
      ),
      "utf8"
    );

    expect(sql0036).toContain("CREATE OR REPLACE FUNCTION public.decide_academic_approval");
    expect(sql0036).toContain("SECURITY DEFINER");
    expect(sql0036).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql0036).toContain("v_wf.student_id = auth.uid()");
    expect(sql0036).toContain("v_submitted_subjects");
    expect(sql0036).toContain("v_acad.is_historical_legacy IS TRUE");
    expect(sql0036).toContain("COALESCE(v_last_hist->>'reopened_step', '') = 'FINAL_CA_GRADES'");
    expect(sql0036).toContain("COALESCE(v_last_hist->>'approval_status', '') = 'VERIFIED'");
    expect(sql0036).toContain("v_restored_legacy_sgi := TRUE");
    expect(sql0036).toContain("sgi_submitted = TRUE");
    expect(sql0036).toContain("sgi_approved = TRUE");
    expect(sql0036).toContain("workflow_status = 'FINALIZED'");
    expect(sql0036).toContain("GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;");
  });

  it("fixes reopened verification/final_ca snapshot hash sync and legacy REJECTED/INVALIDATED auto-finalization in Migration 0039", () => {
    const sql0039 = fs.readFileSync(
      path.join(
        ROOT_DIR,
        "supabase/migrations/202612060039_fix_reopened_legacy_verification_snapshot_and_auto_finalize.sql"
      ),
      "utf8"
    );

    expect(sql0039).toContain("CREATE OR REPLACE FUNCTION public.reopen_student_semester_step");
    expect(sql0039).toContain("IF v_step IN ('FINAL_CA_GRADES', 'SGI_CALCULATION') THEN");
    expect(sql0039).toContain("verified_snapshot_hash = public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash'");
    expect(sql0039).toContain("final_ca_snapshot_hash = public.compute_workflow_final_ca_hash(v_wf)");
    expect(sql0039).toContain("GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;");

    expect(sql0039).toContain("CREATE OR REPLACE FUNCTION public.decide_academic_approval");
    expect(sql0039).toContain("AND v_acad.approval_status IN ('REJECTED', 'PENDING')");
    expect(sql0039).toContain("AND v_acad.sgi_grade IN ('INVALIDATED', 'PENDING')");
    expect(sql0039).toContain("v_restored_legacy_sgi := TRUE");
    expect(sql0039).toContain("GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;");
  });
});
