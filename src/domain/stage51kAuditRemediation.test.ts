import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectServerBinaryFormat,
  handleUploadAcademicDocument,
} from "../../supabase/functions/upload-academic-document/handler";
import {
  missingConfigCorsResponse,
  parseConfiguredAllowedOrigins,
} from "../../supabase/functions/_shared/security";
import { parseAllowedOrigins } from "../../supabase/functions/auth-login/handler";
import { validateCodingHandle } from "../../supabase/functions/sync-coding-profiles/handler";
import {
  extractSafeEdgePayload,
  isSafeSupportAttachmentPathForUser,
} from "@/services/supportEmailService";
import { resolveAcademicResultState } from "@/services/semesterWorkflowService";

const ROOT = process.cwd();

function makeProgressiveJpegWithExifEoiBytes(): Uint8Array {
  // Progressive SOF2 JPEG carrying an embedded FF D9 byte pair inside a length-delimited APP1 EXIF segment
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0xff, 0xd9, // APP1 with FF D9 inside payload
    0xff, 0xc2, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00, // SOF2 (2x2 progressive)
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, // SOS scan 1
    0xaa, 0xff, 0x00, 0xbb, // byte-stuffed FF 00 entropy data
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x01, 0x3f, 0x00, // SOS scan 2
    0xcc, // scan 2 entropy data
    0xff, 0xd9, // actual EOF EOI
  ]);
}

describe("Stage 5.1K — Audit Remediation Regression Suite", () => {
  it("verifies Migration 0019 SQL structure, balanced dollar quoting, and search_path hardening", () => {
    const sql0019 = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/202612060019_stage51k_audit_remediation.sql"),
      "utf8"
    );

    const dollarTags = sql0019.match(/\$\$|\$[a-zA-Z0-9_]*\$/g) ?? [];
    expect(dollarTags.length % 2).toBe(0);

    // Every SECURITY DEFINER block must pin search_path = public, extensions
    const fnBodies = sql0019.split(/CREATE OR REPLACE FUNCTION\s+/i).slice(1);
    expect(fnBodies.length).toBeGreaterThanOrEqual(10);
    for (const fn of fnBodies) {
      if (/SECURITY DEFINER/i.test(fn)) {
        expect(fn).toMatch(/SET search_path = (?:public, extensions|pg_catalog, public, pg_temp)/i);
      }
    }

    // Fenced leases + cron lock protection in system_settings
    expect(sql0019).toContain("CREATE OR REPLACE FUNCTION public.claim_cron_job_lease");
    expect(sql0019).toContain("'lease_token', v_token");
    expect(sql0019).toContain("CREATE OR REPLACE FUNCTION public.release_cron_job_lease");
    expect(sql0019).toContain("p_lease_token text");
    expect(sql0019).toContain("UPPER(setting_key) NOT LIKE 'CRON_LEASE\\_%' ESCAPE '\\'");

    // Rule upper bound & LEAP fixes
    expect(sql0019).toContain("100000");
    expect(sql0019).toContain("WHEN v_willing = 'NO' THEN 'NOT_WILLING'");
    expect(sql0019).toContain("PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);");
    expect(sql0019).toContain("v_jwt_role = 'service_role'");

    // OD validated constraint (not NOT VALID), student INSERT retention_claimed_at IS NULL, release RPC restricted
    expect(sql0019).not.toMatch(/NOT VALID/i);
    expect(sql0019).toContain("retention_claimed_at IS NULL");
    expect(sql0019).toContain("GRANT EXECUTE ON FUNCTION public.release_od_proof_cleanup_claim(uuid) TO service_role");

    // Atomic support cooldown RPC
    expect(sql0019).toContain("CREATE OR REPLACE FUNCTION public.submit_support_request_with_cooldown");
    expect(sql0019).toContain("pg_advisory_xact_lock");

    // Announcements empty element & Storage case-insensitive traversal parity
    expect(sql0019).toContain("NULLIF(TRIM(x), '') IS NOT NULL");
    expect(sql0019).toContain("!~* '(\\.\\.|%2e|%2f|%5c|\\\\|//)'");
  });

  it("validates progressive JPEGs, embedded EXIF FF D9, PDF cross-ref streams, and rejects polyglots/stubs/oversized streams", async () => {
    // 1. Progressive multi-scan JPEG with FF D9 inside APP1 EXIF segment -> accepted
    expect(detectServerBinaryFormat(makeProgressiveJpegWithExifEoiBytes())).toBe("image/jpeg");

    // 2. Trailing bytes after JPEG EOI -> rejected
    const trailingJpg = new Uint8Array([...makeProgressiveJpegWithExifEoiBytes(), 0x01, 0x02]);
    expect(detectServerBinaryFormat(trailingJpg)).toBeNull();

    // 3. JPEG missing SOF/SOS -> rejected
    const noSofJpg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9,
    ]);
    expect(detectServerBinaryFormat(noSofJpg)).toBeNull();

    // 4. Valid cross-reference stream PDF -> accepted
    const xrefStreamPdf = new TextEncoder().encode(
      "%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /XRef /Root 1 0 R >>\nendobj\n%%EOF\n"
    );
    expect(detectServerBinaryFormat(xrefStreamPdf)).toBe("application/pdf");

    // 5. Minimal endobj stub without Root/xref/trailer -> rejected
    const stubPdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj\nendobj\n%%EOF");
    expect(detectServerBinaryFormat(stubPdf)).toBeNull();

    // 6. Polyglot PDF hiding <script> beyond the first 4KB -> rejected
    const padding = " ".repeat(5000);
    const latePolyglotPdf = new TextEncoder().encode(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${padding}\n<script>alert(1)</script>\ntrailer\n<< /Root 1 0 R >>\n%%EOF`
    );
    expect(detectServerBinaryFormat(latePolyglotPdf)).toBeNull();

    // 7. Arbitrary post-EOF payload -> rejected
    const postEofPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n<html onload=alert(1)>"
    );
    expect(detectServerBinaryFormat(postEofPdf)).toBeNull();

    // 8. Chunked ReadableStream >6MB without Content-Length -> rejected with 413
    const hugeChunk = new Uint8Array(6 * 1024 * 1024 + 256);
    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(hugeChunk);
        controller.close();
      },
    });
    const res = await handleUploadAcademicDocument(
      new Request("https://edge.local/upload", {
        method: "POST",
        headers: {
          Authorization: "Bearer jwt-1",
          "Content-Type": "multipart/form-data; boundary=----boundary",
          Origin: "https://sgi.kec.edu.in",
        },
        body: streamBody,
        duplex: "half",
      } as RequestInit & { duplex: "half" }),
      {
        adminClient: {
          auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
          from: (table: string) => {
            if (table === "profiles") {
              return {
                select: () => ({
                  eq: () => ({
                    single: async () => ({
                      data: {
                        id: "u1",
                        role: "student",
                        identifier: "22CSE001",
                        account_status: "Active",
                      },
                      error: null,
                    }),
                  }),
                }),
              };
            }
            return {};
          },
          rpc: async () => ({ data: null, error: null }),
        } as any,
        allowedOrigins: "https://sgi.kec.edu.in/",
      }
    );
    expect(res.status).toBe(413);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");
  });

  it("normalizes trailing slashes in allowed origins and returns CORS-aware missing-config errors", async () => {
    const allowed = parseConfiguredAllowedOrigins("https://sgi.kec.edu.in/, https://admin.sgi.edu///");
    expect(allowed.has("https://sgi.kec.edu.in")).toBe(true);
    expect(allowed.has("https://admin.sgi.edu")).toBe(true);
    expect(parseAllowedOrigins("https://sgi.kec.edu.in/").has("https://sgi.kec.edu.in")).toBe(true);

    const okMissingEnv = missingConfigCorsResponse(
      new Request("https://edge.local/fn", {
        method: "POST",
        headers: { Origin: "https://sgi.kec.edu.in" },
      }),
      "Missing credentials",
      "https://sgi.kec.edu.in/"
    );
    expect(okMissingEnv.status).toBe(500);
    expect(okMissingEnv.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");

    const badOriginMissingEnv = missingConfigCorsResponse(
      new Request("https://edge.local/fn", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      }),
      "Missing credentials",
      "https://sgi.kec.edu.in/"
    );
    expect(badOriginMissingEnv.status).toBe(403);
    expect(badOriginMissingEnv.headers.get("Access-Control-Allow-Origin")).toBeNull();

    for (const fnName of [
      "admin-institution-ops",
      "admin-manage-users",
      "sync-coding-profiles",
      "push-subscriptions",
      "send-support-email",
      "upload-academic-document",
    ]) {
      const idxSrc = fs.readFileSync(
        path.join(ROOT, `supabase/functions/${fnName}/index.ts`),
        "utf8"
      );
      expect(idxSrc).toContain("missingConfigCorsResponse");
      expect(idxSrc).toContain("SGI_ALLOWED_ORIGINS");
    }
  });

  it("extracts structured Edge error payloads and rejects invalid support attachment paths and coding handles", async () => {
    const errRes = new Response(
      JSON.stringify({
        error: "Support submission cooldown active.",
        code: "SUBMIT_COOLDOWN_ACTIVE",
        emailDelivered: false,
        emailError: "SMTP timeout",
        request: { id: "req-1", request_code: "SUP-2026-1001" },
      }),
      { status: 429, headers: { "Content-Type": "application/json" } }
    );
    const parsed = await extractSafeEdgePayload({ context: errRes });
    expect(parsed?.code).toBe("SUBMIT_COOLDOWN_ACTIVE");
    expect(parsed?.emailError).toBe("SMTP timeout");
    expect(parsed?.request?.request_code).toBe("SUP-2026-1001");

    expect(isSafeSupportAttachmentPathForUser("user-1/ticket.pdf", "user-1")).toBe(true);
    expect(isSafeSupportAttachmentPathForUser("user-2/ticket.pdf", "user-1")).toBe(false);
    expect(isSafeSupportAttachmentPathForUser("user-1/../secret.pdf", "user-1")).toBe(false);
    expect(isSafeSupportAttachmentPathForUser("user-1/%2e%2e/secret.pdf", "user-1")).toBe(false);
    expect(isSafeSupportAttachmentPathForUser("user-1/academics/ca.pdf", "user-1")).toBe(false);

    expect(validateCodingHandle("alice_dev-01")).toBe("alice_dev-01");
    expect(validateCodingHandle(".")).toBeNull();
    expect(validateCodingHandle("..")).toBeNull();
    expect(validateCodingHandle("alice/../admin")).toBeNull();
    expect(validateCodingHandle("alice/repo")).toBeNull();
    expect(validateCodingHandle("alice%2frepo")).toBeNull();
    expect(validateCodingHandle("alice?admin=1")).toBeNull();
  });

  it("requires APPROVED projectsApprovalStatus for VERIFIED academic results and verifies UI safety invariants", () => {
    const unapprovedProjects = resolveAcademicResultState({
      finalSgi: 8.75,
      sgiGrade: "A",
      approvalStatus: "VERIFIED",
      projectsApprovalStatus: "PENDING",
      isCurrent: true,
      invalidatedAt: null,
    });
    expect(unapprovedProjects.isCurrentVerified).toBe(false);
    expect(unapprovedProjects.verifiedSgi).toBeNull();

    const approvedProjects = resolveAcademicResultState({
      finalSgi: 8.75,
      sgiGrade: "A",
      approvalStatus: "VERIFIED",
      projectsApprovalStatus: "APPROVED",
      isCurrent: true,
      invalidatedAt: null,
    });
    expect(approvedProjects.isCurrentVerified).toBe(true);
    expect(approvedProjects.verifiedSgi).toBe(8.75);

    // Chart unclipped YAxis [0, 10] & DocumentViewer non-fallback & preview guard invariants
    const trendSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/dashboard/components/PerformanceTrendChart.tsx"),
      "utf8"
    );
    const adminDashSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/dashboard/AdminDashboardPage.tsx"),
      "utf8"
    );
    const viewerSrc = fs.readFileSync(
      path.join(ROOT, "src/features/shared/DocumentViewer.tsx"),
      "utf8"
    );
    const reportsSrc = fs.readFileSync(
      path.join(ROOT, "src/features/admin/reports/AdminReportsPage.tsx"),
      "utf8"
    );
    const codingPageSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/achievements/AchievementsCodingPage.tsx"),
      "utf8"
    );
    const mentorLeapSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/leap/MentorLeapPage.tsx"),
      "utf8"
    );

    expect(trendSrc).toContain("domain={[0, 10]}");
    expect(adminDashSrc).toContain("domain={[0, 10]}");
    expect(viewerSrc).not.toContain("buildPrintableSampleHtml");
    expect(viewerSrc).not.toContain("buildSampleDocumentHtml");
    expect(reportsSrc).toContain("Number.isFinite(s.catAvgPct)");
    expect(reportsSrc).toContain("Unavailable");
    expect(codingPageSrc).toContain("editable={canMutate}");
    expect(mentorLeapSrc).toContain("if (!canMutate)");
  });
});
