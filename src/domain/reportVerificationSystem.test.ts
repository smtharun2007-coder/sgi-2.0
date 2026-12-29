import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

function extractPdfReadableText(pdfBytes: Uint8Array): string {
  const raw = Buffer.from(pdfBytes);
  const latin = raw.toString("latin1");
  const chunks: string[] = [latin];
  let cursor = 0;
  while (true) {
    const sIdx = latin.indexOf("stream", cursor);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2;
    else if (latin[dataStart] === "\n" || latin[dataStart] === "\r") dataStart += 1;
    const eIdx = latin.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    let dataEnd = eIdx;
    if (latin[dataEnd - 1] === "\n") dataEnd -= 1;
    if (latin[dataEnd - 1] === "\r") dataEnd -= 1;
    try {
      const inflated = inflateSync(raw.subarray(dataStart, dataEnd));
      chunks.push(inflated.toString("latin1"));
    } catch {
      // non-Flate stream (e.g. raw image/font stream)
    }
    cursor = eIdx + 9;
  }
  return chunks.join("\n");
}
import {
  handleIssueSgiReport,
  hasIssuedPdfMagicBytes,
  maskRegisterNumber,
} from "../../supabase/functions/issue-sgi-report/handler";
import { handleVerifySgiReport } from "../../supabase/functions/verify-sgi-report/handler";
import {
  computePdfSha256Hex,
  formatAcademicYearReportCode,
  generateQrDataUrl,
  getReportTypeShortCode,
} from "@/services/reportVerificationService";
import {
  buildUniversalSgiPdfBytes,
  type UniversalReportPdfPayload,
} from "@/services/universalPdfGenerator";

const STUDENT_UID = "11111111-1111-4111-8111-111111111111";
const MENTOR_UID = "22222222-2222-4222-8222-222222222222";
const OTHER_STUDENT_UID = "33333333-3333-4333-8333-333333333333";
const WF_SEM3_ID = "44444444-4444-4444-8444-444444444444";

function createInMemoryVerificationBackend(options?: {
  sem3Approved?: boolean;
  workflowReopened?: boolean;
  sem3SubjectRecords?: Array<Record<string, any>>;
}) {
  let seqCounter = 85;
  const reports: Array<Record<string, any>> = [];
  const auditLogs: Array<Record<string, any>> = [];
  const storageObjects = new Map<string, Uint8Array>();

  const profiles = [
    {
      id: STUDENT_UID,
      role: "student",
      identifier: "25CSR326",
      roll_no: "25CSR326",
      reg_no: "714025104326",
      name: "Tharun S M",
      email: "tharun@example.edu",
      department: "CSE",
      batch_no: "86TCS25",
      academic_years: "2025 - 2029",
      assigned_mentor_id: MENTOR_UID,
      assigned_mentor_code: "MTG094",
      account_status: "Active",
    },
    {
      id: MENTOR_UID,
      role: "mentor",
      identifier: "MTG094",
      mentor_code: "MTG094",
      name: "Faculty Mentor",
      email: "mentor@example.edu",
      department: "CSE",
      batch_no: "86TCS25",
      account_status: "Active",
    },
    {
      id: OTHER_STUDENT_UID,
      role: "student",
      identifier: "25CSR999",
      roll_no: "25CSR999",
      reg_no: "714025104999",
      name: "Other Student",
      email: "other@example.edu",
      department: "CSE",
      batch_no: "86TCS25",
      assigned_mentor_id: MENTOR_UID,
      assigned_mentor_code: "MTG094",
      account_status: "Active",
    },
  ];

  const workflows = [
    {
      id: "44444444-4444-4444-8444-444444444401",
      student_id: STUDENT_UID,
      semester_no: 1,
      academic_year_label: "2025 - 2026",
      workflow_status: options?.sem3Approved === false ? "ACTIVE" : "FINALIZED",
      sgi_approved: options?.sem3Approved === false ? false : true,
      final_ca_approved: options?.sem3Approved === false ? false : true,
      sgi_snapshot_hash: "111122223333444455556666",
      finalized_at: "2025-12-20T06:55:00Z",
      updated_at: "2025-12-20T06:55:00Z",
      reopened_count: 0,
      assigned_mentor_code: "MTG094",
    },
    {
      id: WF_SEM3_ID,
      student_id: STUDENT_UID,
      semester_no: 3,
      academic_year_label: "2026 - 2027",
      workflow_status: options?.sem3Approved === false ? "ACTIVE" : "FINALIZED",
      sgi_approved: options?.sem3Approved === false ? false : !options?.workflowReopened,
      final_ca_approved: options?.sem3Approved === false ? false : true,
      sgi_snapshot_hash: "a1b2c3d4e5f6a1b2c3d4e5f6",
      finalized_at: "2026-12-27T06:55:00Z",
      updated_at: "2026-12-27T06:55:00Z",
      reopened_count: options?.workflowReopened ? 1 : 0,
      assigned_mentor_code: "MTG094",
    },
    {
      id: "44444444-4444-4444-8444-444444444404",
      student_id: STUDENT_UID,
      semester_no: 4,
      academic_year_label: "2026 - 2027",
      workflow_status: "ACTIVE",
      sgi_approved: false,
      final_ca_approved: false,
      sgi_snapshot_hash: null,
      finalized_at: null,
      updated_at: "2026-12-28T06:55:00Z",
      reopened_count: 0,
      assigned_mentor_code: "MTG094",
    },
  ];

  const academics = [
    {
      student_id: STUDENT_UID,
      semester_no: 1,
      academic_year_label: "2025 - 2026",
      approval_status: options?.sem3Approved === false ? "PENDING" : "VERIFIED",
      projects_approval_status: "APPROVED",
      is_current: true,
      invalidated_at: null,
      final_sgi: options?.sem3Approved === false ? null : 6.24,
      updated_at: "2025-12-20T06:55:00Z",
    },
    {
      student_id: STUDENT_UID,
      semester_no: 3,
      academic_year_label: "2026 - 2027",
      approval_status: "INVALIDATED",
      projects_approval_status: "PENDING",
      is_current: false,
      invalidated_at: "2026-12-26T06:55:00Z",
      final_sgi: null,
      updated_at: "2026-12-26T06:55:00Z",
    },
    {
      student_id: STUDENT_UID,
      semester_no: 3,
      academic_year_label: "2026 - 2027",
      approval_status: options?.sem3Approved === false ? "PENDING" : "VERIFIED",
      projects_approval_status: "APPROVED",
      is_current: true,
      invalidated_at: null,
      final_sgi: options?.sem3Approved === false ? null : 6.06,
      updated_at: "2026-12-27T06:55:00Z",
    },
  ];

  const sapSubmissions: Array<Record<string, any>> = [];
  const subjectRecords: Array<Record<string, any>> = options?.sem3SubjectRecords ?? [];
  const ruleVersions = [
    {
      cat1_max_marks: 100,
      cat2_max_marks: 100,
      cat3_max_marks: 100,
      ca_max_marks: 100,
      is_active: true,
    },
  ];
  const semesterConfigs = [
    {
      id: "55555555-5555-4555-8555-555555555501",
      semester_no: 1,
      academic_year_label: "2025 - 2026",
      batch_no: "86TCS25",
      department: "ALL",
      status: "FINALIZED",
      end_date: "2025-12-20",
    },
    {
      id: "55555555-5555-4555-8555-555555555504",
      semester_no: 4,
      academic_year_label: "2026 - 2027",
      batch_no: "86TCS25",
      department: "CSE",
      status: "OPEN",
      end_date: "2027-04-30",
    },
  ];

  const getRowsForTable = (table: string) =>
    table === "profiles"
      ? profiles
      : table === "issued_reports"
        ? reports
        : table === "student_semester_workflows"
          ? workflows
          : table === "sap_submissions"
            ? sapSubmissions
            : table === "semesters"
              ? semesterConfigs
              : table === "student_subject_records"
                ? subjectRecords
                : table === "sgi_rule_versions"
                  ? ruleVersions
                  : academics;

  const makeTableQuery = (table: string) => {
    const filters: Array<(row: Record<string, any>) => boolean> = [];
    const apply = (rows: Array<Record<string, any>>) =>
      rows.filter((r) => filters.every((fn) => fn(r)));

    const api: any = {
      select: () => api,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return api;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (r[col] ?? null) === val);
        return api;
      },
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return api;
      },
      order: () => api,
      limit: () => api,
      insert: async (row: Record<string, any>) => {
        if (table === "issued_report_audit_logs") {
          auditLogs.push({ id: `aud-${auditLogs.length + 1}`, ...row });
        }
        return { error: null };
      },
      single: async () => {
        const list = apply(getRowsForTable(table));
        return list[0]
          ? { data: list[0], error: null }
          : { data: null, error: { message: "Not found" } };
      },
      maybeSingle: async () => {
        const list = apply(getRowsForTable(table));
        return { data: list[0] ?? null, error: null };
      },
      then: (resolve: (val: any) => void) => {
        const list = apply(getRowsForTable(table));
        resolve({ data: list, error: null });
      },
    };
    return api;
  };

  const adminClient: any = {
    auth: {
      getUser: async (token: string) => {
        if (token === "stu-jwt") return { data: { user: { id: STUDENT_UID } }, error: null };
        if (token === "mentor-jwt") return { data: { user: { id: MENTOR_UID } }, error: null };
        if (token === "other-jwt") return { data: { user: { id: OTHER_STUDENT_UID } }, error: null };
        return { data: { user: null }, error: { message: "Invalid token" } };
      },
    },
    from: (table: string) => makeTableQuery(table),
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn === "reserve_issued_sgi_report_server") {
        seqCounter += 1;
        const ayCode = formatAcademicYearReportCode(params.p_academic_year_label);
        const typeCode = getReportTypeShortCode(params.p_report_type, params.p_semester_no);
        const reportNo = `SGI/${ayCode}/${typeCode}/${String(seqCounter).padStart(5, "0")}`;
        const prev = reports.find(
          (r) =>
            r.student_id === params.p_student_id &&
            r.report_type === params.p_report_type &&
            r.semester_no === params.p_semester_no &&
            r.academic_year_code === ayCode &&
            r.is_latest
        );
        if (prev) prev.is_latest = false;
        const vid = `${String(seqCounter).padStart(32, "a")}`;
        const id = `55555555-5555-4555-8555-${String(seqCounter).padStart(12, "0")}`;
        const newRow = {
          id,
          verification_id: vid,
          report_number: reportNo,
          report_type: params.p_report_type,
          report_type_code: typeCode,
          student_id: params.p_student_id,
          workflow_id: params.p_workflow_id,
          semester_no: params.p_semester_no,
          academic_year_label: params.p_academic_year_label,
          academic_year_code: ayCode,
          report_version: prev ? prev.report_version + 1 : 1,
          previous_report_id: prev ? prev.id : null,
          is_latest: true,
          verification_url: `${params.p_verification_base_url}/verify/${vid}`,
          pdf_storage_bucket: "sgi-issued-reports",
          pdf_storage_path: null,
          pdf_sha256: null,
          pdf_size_bytes: null,
          approval_status: params.p_approval_status,
          mentor_id: params.p_mentor_id,
          approved_at: params.p_approved_at,
          seal_id: params.p_seal_id,
          cao_status: params.p_cao_status,
          cao_approved_at: params.p_cao_approved_at,
          source_fingerprint: params.p_source_fingerprint,
          metadata_snapshot: params.p_metadata_snapshot,
          issued_by: params.p_issued_by,
          issued_at: new Date().toISOString(),
          revoked_at: null,
          revocation_reason: null,
        };
        reports.push(newRow);
        auditLogs.push({ report_id: id, event_type: prev ? "REVISED" : "ISSUED" });
        return { data: newRow, error: null };
      }
      if (fn === "seal_issued_sgi_report_pdf_server") {
        const target = reports.find((r) => r.id === params.p_report_id);
        if (!target) return { data: null, error: { message: "Not found" } };
        if (target.pdf_sha256) return { data: null, error: { message: "Already sealed" } };
        target.pdf_storage_path = params.p_storage_path;
        target.pdf_sha256 = params.p_pdf_sha256;
        target.pdf_size_bytes = params.p_pdf_size_bytes;
        auditLogs.push({ report_id: target.id, event_type: "PDF_SEALED" });
        return { data: target, error: null };
      }
      if (fn === "revoke_issued_sgi_report_server") {
        const target = reports.find((r) => r.id === params.p_report_id);
        if (!target) return { data: null, error: { message: "Not found" } };
        target.approval_status = "REVOKED";
        target.revoked_at = "2026-12-28T14:00:00Z";
        target.revocation_reason = params.p_reason;
        auditLogs.push({ report_id: target.id, event_type: "REVOKED" });
        return { data: target, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
    storage: {
      from: () => ({
        upload: async (objectPath: string, bytes: Uint8Array) => {
          storageObjects.set(objectPath, new Uint8Array(bytes));
          return { error: null };
        },
        download: async (objectPath: string) => {
          const buf = storageObjects.get(objectPath);
          if (!buf) return { data: null, error: { message: "Missing object" } };
          return {
            data: { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) },
            error: null,
          };
        },
        createSignedUrl: async (objectPath: string) => ({
          data: { signedUrl: `https://storage.local/signed/${objectPath}` },
          error: null,
        }),
        remove: async (paths: string[]) => {
          for (const p of paths) storageObjects.delete(p);
          return { error: null };
        },
      }),
    },
  };

  return { adminClient, reports, auditLogs, storageObjects, workflows };
}

function buildSamplePdfPayload(params: {
  reportNumber: string;
  verificationUrl: string;
  manyRows?: boolean;
}): UniversalReportPdfPayload {
  const baseRows = [
    ["Data Structures", "24CSC31", "4", "90", "96", "82", "268", "89.33%", "48/50", "96%", "A+", "9", "36"],
    ["Operating Systems", "24CSC32", "4", "92", "90", "52", "234", "78.00%", "35.6/40", "89%", "A", "8", "32"],
  ];
  const body = params.manyRows
    ? Array.from({ length: 38 }, (_, i) => [
        `Subject Paper ${i + 1}`,
        `24CS${10 + i}`,
        "3",
        "85",
        "88",
        "82",
        "255",
        "85.00%",
        "34/40",
        "85%",
        "A+",
        "9",
        "27",
      ])
    : baseRows;

  return {
    reportTitle: "Student Growth Index",
    reportSubtitle: "Semester 3 Performance Report",
    reportNumber: params.reportNumber,
    verificationUrl: params.verificationUrl,
    downloadedAtLabel: "28 Dec 2026, 07:15 PM",
    student: {
      name: "Tharun S M",
      rollNo: "25CSR326",
      regNo: "TG1561",
      classSection: "CSE-F",
      department: "CSE",
      academicYear: "2026 - 2027",
      batchNo: "86TCS25",
    },
    verification: {
      isVerified: true,
      mentorId: "MTG094",
      approvedAtLabel: "27 Dec 2026, 12:25 PM",
      sealId: "A1B2C3D4E5F6",
      caoStatus: "Not Required",
    },
    sections: [
      { kind: "heading", title: "Subject Marks — Semester 3" },
      {
        kind: "table",
        head: ["Subject", "Code", "Cr", "CAT 1", "CAT 2", "CAT 3", "Total", "%", "CA", "CA %", "Grade", "GP", "Cr×GP"],
        body,
      },
      { kind: "sgiBanner", score: "6.06", gradeLabel: "C (Average)" },
    ],
    declarationText:
      "I hereby declare that all information provided in this report is true and correct to the best of my knowledge.",
  };
}

describe("SGI 2.0 Universal Report Number & QR Document Verification System", () => {
  it("enforces Migration 0049 sequence, immutability triggers, auto-revoke trigger, and strict RLS", () => {
    const sql0049 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/202612060049_report_numbers_and_qr_verification.sql"),
      "utf8"
    );
    expect(sql0049).toContain("CREATE SEQUENCE IF NOT EXISTS public.sgi_report_number_seq");
    expect(sql0049).toContain("NO CYCLE");
    expect(sql0049).toContain("CREATE TABLE IF NOT EXISTS public.issued_reports");
    expect(sql0049).toContain("CREATE OR REPLACE FUNCTION public.guard_issued_reports_immutability()");
    expect(sql0049).toContain("Sealed PDF SHA-256 hash and storage path are immutable.");
    expect(sql0049).toContain("CREATE OR REPLACE FUNCTION public.auto_revoke_reports_on_workflow_reopen()");
    expect(sql0049).toContain("REVOKE ALL ON TABLE public.issued_reports FROM PUBLIC, anon, authenticated, service_role;");
  });

  it("issues Semester 3 PDF with real QR + SGI/2026-27/S03/00086 format, verifies intact PDF, fails tampered PDF, and handles revoked/pending/invalid states", async () => {
    const { adminClient, reports } = createInMemoryVerificationBackend({ sem3Approved: true });
    const allowedOrigins = "https://tgsgi.vercel.app";

    // 1. Reserve Report Number for Sem 3
    const reserveReq = new Request("https://edge.local/issue-sgi-report", {
      method: "POST",
      headers: {
        Origin: "https://tgsgi.vercel.app",
        Authorization: "Bearer stu-jwt",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "reserve",
        reportType: "semester_academic",
        semesterNo: 3,
        academicYear: "2026 - 2027",
      }),
    });
    const reserveRes = await handleIssueSgiReport(reserveReq, {
      adminClient,
      allowedOrigins,
      verificationBaseUrl: "https://tgsgi.vercel.app",
    });
    expect(reserveRes.status).toBe(200);
    const reserveBody = (await reserveRes.json()) as any;
    expect(reserveBody.report.report_number).toBe("SGI/2026-27/S03/00086");
    expect(reserveBody.report.verification_url).toMatch(
      /^https:\/\/tgsgi\.vercel\.app\/verify\/[a-f0-9]{32}$/
    );

    // 2. Generate real QR image and real binary PDF bytes (single-page + multi-page check)
    const qrDataUrl = await generateQrDataUrl(reserveBody.report.verification_url);
    expect(qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);

    const pdfBytes = await buildUniversalSgiPdfBytes(
      buildSamplePdfPayload({
        reportNumber: reserveBody.report.report_number,
        verificationUrl: reserveBody.report.verification_url,
      })
    );
    expect(hasIssuedPdfMagicBytes(pdfBytes)).toBe(true);
    const pdfSha = await computePdfSha256Hex(pdfBytes);
    expect(pdfSha).toMatch(/^[a-f0-9]{64}$/);

    // Verify Report Number appears in the PDF ONLY ONCE (below Academic Year beside photo)
    expect(pdfBytes.byteLength).toBeLessThan(2 * 1024 * 1024);
    const pdfAscii = extractPdfReadableText(pdfBytes);
    const occurrences = pdfAscii.split(reserveBody.report.report_number).length - 1;
    expect(occurrences).toBe(1);
    expect(pdfAscii).toContain("SCAN TO VERIFY");
    expect(pdfAscii).not.toContain("Verified by Mentor");
    expect(pdfAscii).toContain("VERIFIED");

    // Multi-page PDF check (All Subject / 38 rows): Report Number once, QR + SCAN TO VERIFY only once on final page
    const multiPdfBytes = await buildUniversalSgiPdfBytes(
      buildSamplePdfPayload({
        reportNumber: reserveBody.report.report_number,
        verificationUrl: reserveBody.report.verification_url,
        manyRows: true,
      })
    );
    expect(hasIssuedPdfMagicBytes(multiPdfBytes)).toBe(true);
    const multiAscii = extractPdfReadableText(multiPdfBytes);
    expect(multiAscii.split(reserveBody.report.report_number).length - 1).toBe(1);
    expect(multiAscii.split("SCAN TO VERIFY").length - 1).toBe(1);

    // 3. Finalize / Seal PDF SHA-256 on backend
    const sealFd = new FormData();
    sealFd.set("reportId", reserveBody.report.id);
    sealFd.set("clientSha256", pdfSha);
    const pdfBlobCopy = new Uint8Array(pdfBytes.byteLength);
    pdfBlobCopy.set(pdfBytes);
    sealFd.set("pdf", new Blob([pdfBlobCopy], { type: "application/pdf" }), "report.pdf");
    const sealRes = await handleIssueSgiReport(
      new Request("https://edge.local/issue-sgi-report", {
        method: "POST",
        headers: { Origin: "https://tgsgi.vercel.app", Authorization: "Bearer stu-jwt" },
        body: sealFd,
      }),
      { adminClient, allowedOrigins }
    );
    expect(sealRes.status).toBe(200);

    // Prevent overwriting an already sealed PDF hash
    const resealFd = new FormData();
    resealFd.set("reportId", reserveBody.report.id);
    resealFd.set("pdf", new Blob([pdfBlobCopy], { type: "application/pdf" }), "report.pdf");
    const resealRes = await handleIssueSgiReport(
      new Request("https://edge.local/issue-sgi-report", {
        method: "POST",
        headers: { Origin: "https://tgsgi.vercel.app", Authorization: "Bearer stu-jwt" },
        body: resealFd,
      }),
      { adminClient, allowedOrigins }
    );
    expect(resealRes.status).toBe(409);

    // 4. Verify QR URL publicly (unauthenticated): VERIFIED + masked reg no + NO confidential marks
    const publicVerifyRes = await handleVerifySgiReport(
      new Request(
        `https://edge.local/verify-sgi-report?v=${reserveBody.report.verification_id}`,
        { method: "GET", headers: { Origin: "https://tgsgi.vercel.app" } }
      ),
      { adminClient, allowedOrigins }
    );
    const publicVerifyJson = (await publicVerifyRes.json()) as any;
    expect(publicVerifyJson.status).toBe("VERIFIED");
    expect(publicVerifyJson.report.reportNumber).toBe("SGI/2026-27/S03/00086");
    expect(publicVerifyJson.approval.mentorId).toBe("MTG094");
    expect(publicVerifyJson.approval.sealId).toBe("A1B2C3D4E5F6");
    expect(publicVerifyJson.student.maskedRegNo).toBe("25••••26");
    expect(publicVerifyJson.originalPdfSignedUrl).toBeNull();
    expect(publicVerifyJson.requiresAuthForOriginalPdf).toBe(false);

    // 5. Verify uploaded UNTOUCHED PDF -> VERIFIED; tampered content / invalid PDF -> INTEGRITY_FAILED
    const intactFd = new FormData();
    intactFd.set("verificationId", reserveBody.report.verification_id);
    intactFd.set("pdf", new Blob([pdfBlobCopy], { type: "application/pdf" }), "intact.pdf");
    const intactCheck = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: intactFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(intactCheck.status).toBe("VERIFIED");

    const tamperedPayloadBytes = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length 44 >> stream\nBT /F1 12 Tf 72 720 Td (Tampered SGI 9.99) Tj ET\nendstream\nendobj\nxref\n0 5\ntrailer << /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
    );
    const tamperedFd = new FormData();
    tamperedFd.set("verificationId", reserveBody.report.verification_id);
    tamperedFd.set("pdf", new Blob([tamperedPayloadBytes], { type: "application/pdf" }), "tampered.pdf");
    const tamperedCheck = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: tamperedFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(tamperedCheck.status).toBe("INTEGRITY_FAILED");

    // 6. Issue revised version (S03/00087) -> old version preserved, new sequence assigned
    const revRes = (await (
      await handleIssueSgiReport(
        new Request("https://edge.local/issue-sgi-report", {
          method: "POST",
          headers: {
            Origin: "https://tgsgi.vercel.app",
            Authorization: "Bearer stu-jwt",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "reserve",
            reportType: "semester_academic",
            semesterNo: 3,
            academicYear: "2026 - 2027",
            forceNewVersion: true,
          }),
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(revRes.report.report_number).toBe("SGI/2026-27/S03/00087");
    expect(revRes.report.report_version).toBe(2);
    expect(revRes.report.previous_report_id).toBe(reserveBody.report.id);

    // 7. Student cannot revoke; Mentor revokes v1 -> QR verifies as REVOKED (number never reused)
    const stuRevoke = await handleIssueSgiReport(
      new Request("https://edge.local/issue-sgi-report", {
        method: "POST",
        headers: {
          Origin: "https://tgsgi.vercel.app",
          Authorization: "Bearer stu-jwt",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "revoke", reportId: reserveBody.report.id, reason: "Test" }),
      }),
      { adminClient, allowedOrigins }
    );
    expect(stuRevoke.status).toBe(403);

    const mentorRevoke = await handleIssueSgiReport(
      new Request("https://edge.local/issue-sgi-report", {
        method: "POST",
        headers: {
          Origin: "https://tgsgi.vercel.app",
          Authorization: "Bearer mentor-jwt",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "revoke",
          reportId: reserveBody.report.id,
          reason: "Superseded after marks audit",
        }),
      }),
      { adminClient, allowedOrigins }
    );
    expect(mentorRevoke.status).toBe(200);

    const revokedVerify = (await (
      await handleVerifySgiReport(
        new Request(
          `https://edge.local/verify-sgi-report?v=${reserveBody.report.verification_id}`,
          { method: "GET", headers: { Origin: "https://tgsgi.vercel.app" } }
        ),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(revokedVerify.status).toBe("REVOKED");
    expect(reports[0].report_number).toBe("SGI/2026-27/S03/00086");

    // 8. INVALID / NOT FOUND state
    const invalidVerify = (await (
      await handleVerifySgiReport(
        new Request(`https://edge.local/verify-sgi-report?v=${"f".repeat(32)}`, {
          method: "GET",
          headers: { Origin: "https://tgsgi.vercel.app" },
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(invalidVerify.status).toBe("INVALID");
  });

  it("never marks unapproved PENDING reports as VERIFIED", async () => {
    const { adminClient } = createInMemoryVerificationBackend({ sem3Approved: false });
    const allowedOrigins = "https://tgsgi.vercel.app";

    const res = (await (
      await handleIssueSgiReport(
        new Request("https://edge.local/issue-sgi-report", {
          method: "POST",
          headers: {
            Origin: "https://tgsgi.vercel.app",
            Authorization: "Bearer stu-jwt",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "reserve",
            reportType: "overall_sgi",
            academicYear: "2026 - 2027",
          }),
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(res.report.approval_status).toBe("PENDING");
    expect(res.report.report_number).toBe("SGI/2026-27/OVR/00086");

    // Unsealed PENDING reservation must also report PENDING rather than INTEGRITY_FAILED
    const unsealedVerifyJson = (await (
      await handleVerifySgiReport(
        new Request(`https://edge.local/verify-sgi-report?v=${res.report.verification_id}`, {
          method: "GET",
          headers: { Origin: "https://tgsgi.vercel.app" },
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(unsealedVerifyJson.status).toBe("PENDING");

    const pdfBytes = await buildUniversalSgiPdfBytes(
      buildSamplePdfPayload({
        reportNumber: res.report.report_number,
        verificationUrl: res.report.verification_url,
      })
    );
    const fd = new FormData();
    fd.set("reportId", res.report.id);
    const pdfCopy = new Uint8Array(pdfBytes.byteLength);
    pdfCopy.set(pdfBytes);
    fd.set("pdf", new Blob([pdfCopy], { type: "application/pdf" }), "pending.pdf");
    await handleIssueSgiReport(
      new Request("https://edge.local/issue-sgi-report", {
        method: "POST",
        headers: { Origin: "https://tgsgi.vercel.app", Authorization: "Bearer stu-jwt" },
        body: fd,
      }),
      { adminClient, allowedOrigins }
    );

    const verifyJson = (await (
      await handleVerifySgiReport(
        new Request(`https://edge.local/verify-sgi-report?v=${res.report.verification_id}`, {
          method: "GET",
          headers: { Origin: "https://tgsgi.vercel.app" },
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(verifyJson.status).toBe("PENDING");
    expect(maskRegisterNumber("TG1561")).toBe("TG••••61");
  });

  it("supports old, current, and upcoming semesters across LPR, CAT, ATT, and SAP plus dedup", async () => {
    const { adminClient } = createInMemoryVerificationBackend({ sem3Approved: true });
    const allowedOrigins = "https://tgsgi.vercel.app";

    const issueReserve = async (body: Record<string, unknown>) =>
      (await (
        await handleIssueSgiReport(
          new Request("https://edge.local/issue-sgi-report", {
            method: "POST",
            headers: {
              Origin: "https://tgsgi.vercel.app",
              Authorization: "Bearer stu-jwt",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ action: "reserve", ...body }),
          }),
          { adminClient, allowedOrigins }
        )
      ).json()) as any;

    // 1. Old Semester 1 (approved) & deduplication on immediate retry
    const sem1First = await issueReserve({
      reportType: "semester_academic",
      semesterNo: 1,
      academicYear: "2025 - 2026",
    });
    const sem1Retry = await issueReserve({
      reportType: "semester_academic",
      semesterNo: 1,
      academicYear: "2025 - 2026",
    });
    expect(sem1First.report.report_number).toBe("SGI/2025-26/S01/00086");
    expect(sem1First.report.approval_status).toBe("APPROVED");
    expect(sem1Retry.report.id).toBe(sem1First.report.id);

    // 2. Upcoming / Current Semester 4 (in progress) -> S04 PENDING
    const sem4Res = await issueReserve({
      reportType: "semester_academic",
      semesterNo: 4,
      academicYear: "2026 - 2027",
    });
    expect(sem4Res.report.report_number).toBe("SGI/2026-27/S04/00087");
    expect(sem4Res.report.approval_status).toBe("PENDING");

    // 3. Cumulative LEAP Participation resolves to latest verified Sem 3 -> APPROVED
    const leapRes = await issueReserve({
      reportType: "leap_participation",
      semesterNo: 4,
      academicYear: "2026 - 2027",
    });
    expect(leapRes.report.report_number).toBe("SGI/2026-27/LPR/00088");
    expect(leapRes.report.approval_status).toBe("APPROVED");
    expect(leapRes.report.semester_no).toBe(3);

    // 4. SAP finalized old Sem 1 (with 0 submissions) -> APPROVED, vs open Sem 4 -> PENDING
    const sapSem1 = await issueReserve({
      reportType: "sap_report",
      semesterNo: 1,
      academicYear: "2025 - 2026",
    });
    const sapSem4 = await issueReserve({
      reportType: "sap_report",
      semesterNo: 4,
      academicYear: "2026 - 2027",
    });
    expect(sapSem1.report.report_number).toBe("SGI/2025-26/SAP/00089");
    expect(sapSem1.report.approval_status).toBe("APPROVED");
    expect(sapSem4.report.report_number).toBe("SGI/2026-27/SAP/00090");
    expect(sapSem4.report.approval_status).toBe("PENDING");
  });

  it("seals PRINT_PDF mode server-side without generating/downloading a PDF and verifies Chrome/Mobile CID Print PDFs cleanly", async () => {
    const { deflateSync } = await import("node:zlib");
    const { adminClient } = createInMemoryVerificationBackend({ sem3Approved: true });
    const allowedOrigins = "https://tgsgi.vercel.app";

    // Reserve + seal in PRINT mode (zero Storage PDF uploaded)
    const printRes = (await (
      await handleIssueSgiReport(
        new Request("https://edge.local/issue-sgi-report", {
          method: "POST",
          headers: {
            Origin: "https://tgsgi.vercel.app",
            Authorization: "Bearer stu-jwt",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "reserve",
            mode: "print",
            reportType: "semester_academic",
            semesterNo: 3,
            academicYear: "2026 - 2027",
          }),
        }),
        { adminClient, allowedOrigins, verificationBaseUrl: "https://tgsgi.vercel.app" }
      )
    ).json()) as any;

    expect(printRes.report.report_number).toBe("SGI/2026-27/S03/00086");
    expect(printRes.report.pdf_storage_path).toBe(`print-record/${printRes.report.id}`);
    expect(printRes.report.pdf_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(printRes.signedPdfUrl).toBeNull();

    // GET verify exposes zero generated PDF download link
    const getVerify = (await (
      await handleVerifySgiReport(
        new Request(`https://edge.local/verify-sgi-report?v=${printRes.report.verification_id}`, {
          method: "GET",
          headers: { Origin: "https://tgsgi.vercel.app" },
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(getVerify.status).toBe("VERIFIED");
    expect(getVerify.originalPdfSignedUrl).toBeNull();
    expect(getVerify.requiresAuthForOriginalPdf).toBe(false);

    // Construct a FlateDecode + /Identity-H /ToUnicode Print-to-PDF (Chrome/Android/Safari style)
    const buildChromeStylePrintPdf = (textLine: string): Uint8Array => {
      const uniqueChars = Array.from(new Set(textLine.split("")));
      const glyphHexByChar = new Map<string, string>();
      const bfEntries: string[] = [];
      uniqueChars.forEach((ch, idx) => {
        const gid = idx + 1;
        const gHex = gid.toString(16).padStart(4, "0").toUpperCase();
        const uHex = ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase();
        glyphHexByChar.set(ch, gHex);
        bfEntries.push(`<${gHex}> <${uHex}>`);
      });
      const encodedHex = textLine.split("").map((ch) => glyphHexByChar.get(ch)!).join("");
      const contentStream = Buffer.from(
        `BT /F1 12 Tf 40 720 Td <${encodedHex}> Tj ET`
      );
      const cmapStream = Buffer.from(
        `/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange ${bfEntries.length} beginbfchar ${bfEntries.join("\n")} endbfchar endcmap`
      );
      const cZip = deflateSync(contentStream);
      const mZip = deflateSync(cmapStream);

      const parts: Array<string | Buffer> = [
        "%PDF-1.4\n",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n",
        `4 0 obj << /Filter /FlateDecode /Length ${cZip.length} >>\nstream\n`,
        cZip,
        "\nendstream\nendobj\n",
        "5 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >> endobj\n",
        `6 0 obj << /Filter /FlateDecode /Length ${mZip.length} >>\nstream\n`,
        mZip,
        "\nendstream\nendobj\n",
        "xref\n0 7\ntrailer << /Size 7 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
      ];
      return new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))));
    };

    const validPrintPdf = buildChromeStylePrintPdf(
      `Tharun S M 25CSR326 ${printRes.report.report_number} SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );

    // Upload WITHOUT verificationId or reportNumber (auto-detected on server from PDF) -> VERIFIED
    const autoFd = new FormData();
    const validCopy = new Uint8Array(validPrintPdf.byteLength);
    validCopy.set(validPrintPdf);
    autoFd.set("pdf", new Blob([validCopy], { type: "application/pdf" }), "printed_phone.pdf");
    const autoRes = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: autoFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(autoRes.status).toBe("VERIFIED");
    expect(autoRes.report.reportNumber).toBe("SGI/2026-27/S03/00086");

    // Tampered score inside Print PDF (6.06 -> 9.50) -> INTEGRITY_FAILED
    const alteredScorePdf = buildChromeStylePrintPdf(
      `Tharun S M 25CSR326 ${printRes.report.report_number} SGI 9.50 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const alteredCopy = new Uint8Array(alteredScorePdf.byteLength);
    alteredCopy.set(alteredScorePdf);
    const alteredFd = new FormData();
    alteredFd.set("verificationId", printRes.report.verification_id);
    alteredFd.set("pdf", new Blob([alteredCopy], { type: "application/pdf" }), "altered.pdf");
    const alteredRes = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: alteredFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(alteredRes.status).toBe("INTEGRITY_FAILED");

    // Foreign Report Number inside Print PDF -> INTEGRITY_FAILED
    const foreignPdf = buildChromeStylePrintPdf(
      `Tharun S M 25CSR326 ${printRes.report.report_number} SGI/2026-27/S03/99999 SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const foreignCopy = new Uint8Array(foreignPdf.byteLength);
    foreignCopy.set(foreignPdf);
    const foreignFd = new FormData();
    foreignFd.set("verificationId", printRes.report.verification_id);
    foreignFd.set("pdf", new Blob([foreignCopy], { type: "application/pdf" }), "foreign.pdf");
    const foreignRes = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: foreignFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(foreignRes.status).toBe("INTEGRITY_FAILED");

    // Indirect /Font ref + CID literal string (...) + Unicode minus sign (\u2212) -> VERIFIED
    const buildIndirectLiteralPrintPdf = (text: string) => {
      const charToCode = new Map<string, number>();
      let nextCode = 1;
      let literalEscaped = "";
      for (const ch of text) {
        if (!charToCode.has(ch)) charToCode.set(ch, nextCode++);
        const c = charToCode.get(ch)!;
        const hi = (c >> 8) & 0xff;
        const lo = c & 0xff;
        const esc = (b: number) => "\\" + b.toString(8).padStart(3, "0");
        literalEscaped += `${esc(hi)}${esc(lo)}`;
      }
      const bfChars = Array.from(charToCode.entries())
        .map(([ch, c]) => `<${c.toString(16).padStart(4, "0")}> <${ch.codePointAt(0)!.toString(16).padStart(4, "0")}>`)
        .join("\n");
      const contentStream = Buffer.from(`BT /F1 11 Tf (${literalEscaped}) Tj ET`, "latin1");
      const cmapStream = Buffer.from(
        `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\nbegincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${charToCode.size} beginbfchar\n${bfChars}\nendbfchar\nendcmap\n`,
        "latin1"
      );
      const cZip = deflateSync(contentStream);
      const mZip = deflateSync(cmapStream);
      const parts: Array<string | Buffer> = [
        "%PDF-1.4\n",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        "3 0 obj << /Type /Page /Parent 2 0 R /Resources 7 0 R /Contents 4 0 R >> endobj\n",
        `4 0 obj << /Filter /FlateDecode /Length ${cZip.length} >>\nstream\n`,
        cZip,
        "\nendstream\nendobj\n",
        "5 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >> endobj\n",
        `6 0 obj << /Filter /FlateDecode /Length ${mZip.length} >>\nstream\n`,
        mZip,
        "\nendstream\nendobj\n",
        "7 0 obj << /Font 8 0 R >> endobj\n",
        "8 0 obj << /F1 5 0 R >> endobj\n",
        "xref\n0 9\ntrailer << /Size 9 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
      ];
      return new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))));
    };

    const indirectPdf = buildIndirectLiteralPrintPdf(
      `Tharun S M 25CSR326 SGI/2026\u221227/S03/00086 SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const indirectCopy = new Uint8Array(indirectPdf.byteLength);
    indirectCopy.set(indirectPdf);
    const indirectFd = new FormData();
    indirectFd.set("pdf", new Blob([indirectCopy], { type: "application/pdf" }), "safari_print.pdf");
    const indirectRes = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: indirectFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(indirectRes.status).toBe("VERIFIED");

    // Flattened/image-only PDF (e.g. Microsoft Print to PDF without text layer) -> helpful Save-as-PDF diagnostic
    const noTextPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length 12 >>\nstream\nq 0 0 10 10 re f Q\nendstream\nendobj\nxref\n0 5\ntrailer << /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
    );
    const noTextCopy = new Uint8Array(noTextPdf.byteLength);
    noTextCopy.set(noTextPdf);
    const noTextFd = new FormData();
    noTextFd.set("verificationId", printRes.report.verification_id);
    noTextFd.set("pdf", new Blob([noTextCopy], { type: "application/pdf" }), "ms_print.pdf");
    const noTextRes = (await (
      await handleVerifySgiReport(
        new Request("https://edge.local/verify-sgi-report", {
          method: "POST",
          headers: { Origin: "https://tgsgi.vercel.app" },
          body: noTextFd,
        }),
        { adminClient, allowedOrigins }
      )
    ).json()) as any;
    expect(noTextRes.status).toBe("INTEGRITY_FAILED");
    expect(noTextRes.explanation).toContain("Save as PDF");
  });

  it("checks full Semester-Wise subject marks, CAT/CA totals, grades, grade points, and SGPA in uploaded printed PDFs", async () => {
    const sem3Subjects = [
      {
        id: "sub-1",
        workflow_id: WF_SEM3_ID,
        student_id: STUDENT_UID,
        semester_no: 3,
        code: "24CSC31",
        full_name: "JAVA PROGRAMMING",
        credits: 4,
        is_internal: true,
        credit_status: "ACTIVE",
        cat1_state: "PUBLISHED",
        cat1_marks: 90,
        cat2_state: "PUBLISHED",
        cat2_marks: 96,
        cat3_state: "PUBLISHED",
        cat3_marks: 82,
        final_ca_marks: 48,
        final_ca_max_marks: 50,
        grade: "A",
      },
      {
        id: "sub-2",
        workflow_id: WF_SEM3_ID,
        student_id: STUDENT_UID,
        semester_no: 3,
        code: "24CSL31",
        full_name: "DATA STRUCTURE LAB",
        credits: 1,
        is_internal: false,
        credit_status: "ACTIVE",
        cat1_state: "NOT_APPLICABLE",
        cat1_marks: null,
        cat2_state: "NOT_APPLICABLE",
        cat2_marks: null,
        cat3_state: "NOT_APPLICABLE",
        cat3_marks: null,
        final_ca_marks: 56,
        final_ca_max_marks: 100,
        grade: "C+",
      },
    ];

    const { adminClient } = createInMemoryVerificationBackend({
      sem3Approved: true,
      sem3SubjectRecords: sem3Subjects,
    });
    const allowedOrigins = "https://tgsgi.vercel.app";

    const printRes = (await (
      await handleIssueSgiReport(
        new Request("https://edge.local/issue-sgi-report", {
          method: "POST",
          headers: {
            Origin: "https://tgsgi.vercel.app",
            Authorization: "Bearer stu-jwt",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "reserve",
            mode: "print",
            reportType: "semester_academic",
            semesterNo: 3,
            academicYear: "2026 - 2027",
          }),
        }),
        { adminClient, allowedOrigins, verificationBaseUrl: "https://tgsgi.vercel.app" }
      )
    ).json()) as any;

    const buildPlainPdf = (textContent: string): Uint8Array => {
      const escaped = textContent.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      const stream = `BT /F1 10 Tf 40 720 Td (${escaped}) Tj ET`;
      return new TextEncoder().encode(
        `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\nxref\n0 5\ntrailer << /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`
      );
    };

    const uploadPdfForCheck = async (pdfBytes: Uint8Array, name: string) => {
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);
      const fd = new FormData();
      fd.set("verificationId", printRes.report.verification_id);
      fd.set("pdf", new Blob([copy], { type: "application/pdf" }), name);
      return (await (
        await handleVerifySgiReport(
          new Request("https://edge.local/verify-sgi-report", {
            method: "POST",
            headers: { Origin: "https://tgsgi.vercel.app" },
            body: fd,
          }),
          { adminClient, allowedOrigins }
        )
      ).json()) as any;
    };

    // Exact Semester 3 marks: CAT1=90/50->90? Default cat1_max_marks=50 in rule, Wait: workflows in backend don't set cat1_max_marks -> defaultMax in ruleVersions is 100!
    // Check values: 24CSC31 4 90 96 82 268 89.33% 48/50 96% A 8 32; 24CSL31 1 No Internal 56/100 56% C+ 6 6; Total 5 SGPA (38 / 5) = 7.60; CAT1=90/100 CAT2=96/100 CAT3=82/100
    const validSemPdf = buildPlainPdf(
      `Student Growth Index Tharun S M 25CSR326 ${printRes.report.report_number} Subject Marks Semester 3 ` +
        `JAVA PROGRAMMING 24CSC31 4 90 96 82 268 89.33% 48/50 96% A 8 32 ` +
        `DATA STRUCTURE LAB 24CSL31 1 No Internal 56/100 56% C+ 6 6 ` +
        `Total 5 SGPA (38 / 5) = 7.60 ` +
        `CAT 1 Total 90 / 100 CAT 2 Total 96 / 100 CAT 3 Total 82 / 100 ` +
        `SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const validRes = await uploadPdfForCheck(validSemPdf, "valid_sem3_marks.pdf");
    expect(validRes.status).toBe("VERIFIED");

    // 1. Tampered CAT 1 mark (90 -> 99) -> INTEGRITY_FAILED
    const tamperedCatPdf = buildPlainPdf(
      `Student Growth Index Tharun S M 25CSR326 ${printRes.report.report_number} Subject Marks Semester 3 ` +
        `JAVA PROGRAMMING 24CSC31 4 99 96 82 268 89.33% 48/50 96% A 8 32 ` +
        `DATA STRUCTURE LAB 24CSL31 1 No Internal 56/100 56% C+ 6 6 ` +
        `Total 5 SGPA (38 / 5) = 7.60 ` +
        `CAT 1 Total 90 / 100 CAT 2 Total 96 / 100 CAT 3 Total 82 / 100 ` +
        `SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const tamperedCatRes = await uploadPdfForCheck(tamperedCatPdf, "tampered_cat.pdf");
    expect(tamperedCatRes.status).toBe("INTEGRITY_FAILED");
    expect(tamperedCatRes.explanation).toContain("24CSC31");

    // 2. Tampered Final CA mark (48/50 -> 50/50) -> INTEGRITY_FAILED
    const tamperedCaPdf = buildPlainPdf(
      `Student Growth Index Tharun S M 25CSR326 ${printRes.report.report_number} Subject Marks Semester 3 ` +
        `JAVA PROGRAMMING 24CSC31 4 90 96 82 268 89.33% 50/50 96% A 8 32 ` +
        `DATA STRUCTURE LAB 24CSL31 1 No Internal 56/100 56% C+ 6 6 ` +
        `Total 5 SGPA (38 / 5) = 7.60 ` +
        `CAT 1 Total 90 / 100 CAT 2 Total 96 / 100 CAT 3 Total 82 / 100 ` +
        `SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const tamperedCaRes = await uploadPdfForCheck(tamperedCaPdf, "tampered_ca.pdf");
    expect(tamperedCaRes.status).toBe("INTEGRITY_FAILED");

    // 3. Tampered Grade (A -> S) -> INTEGRITY_FAILED
    const tamperedGradePdf = buildPlainPdf(
      `Student Growth Index Tharun S M 25CSR326 ${printRes.report.report_number} Subject Marks Semester 3 ` +
        `JAVA PROGRAMMING 24CSC31 4 90 96 82 268 89.33% 48/50 96% S 8 32 ` +
        `DATA STRUCTURE LAB 24CSL31 1 No Internal 56/100 56% C+ 6 6 ` +
        `Total 5 SGPA (38 / 5) = 7.60 ` +
        `CAT 1 Total 90 / 100 CAT 2 Total 96 / 100 CAT 3 Total 82 / 100 ` +
        `SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const tamperedGradeRes = await uploadPdfForCheck(tamperedGradePdf, "tampered_grade.pdf");
    expect(tamperedGradeRes.status).toBe("INTEGRITY_FAILED");

    // 4. PDF missing subject marks table altogether -> INTEGRITY_FAILED
    const missingMarksPdf = buildPlainPdf(
      `Student Growth Index Tharun S M 25CSR326 ${printRes.report.report_number} SGI 6.06 VERIFIED Mentor ID: MTG094 Seal ID: A1B2C3D4E5F6`
    );
    const missingMarksRes = await uploadPdfForCheck(missingMarksPdf, "missing_marks.pdf");
    expect(missingMarksRes.status).toBe("INTEGRITY_FAILED");
  });
});
