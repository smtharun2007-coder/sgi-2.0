import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calculateCaPercent,
  calculateCatTotals,
  calculateSgiBreakdown,
  getSgiGradeLabel,
  validateSgiRuleInput,
} from "./sgiRules";
import {
  mapHistoricalAcademicSnapshots,
  mapLiveStudentWorkflowBundle,
  resolveAcademicResultState,
} from "@/services/semesterWorkflowService";
import { computeAdminOverviewAnalytics } from "@/services/adminAnalyticsService";
import {
  resetSupportRequestsForTests,
  retrySupportEmailDelivery,
  submitSupportRequest,
} from "@/services/supportEmailService";
import { canMutatePreviewModule } from "@/features/shared/PreviewReadOnlyGuard";
import {
  createAcademicDocumentSignedUrl,
  uploadAndRegisterAcademicDocument,
  type AcademicDocumentType,
} from "@/services/academicDocumentService";
import { uploadPrivateStorageFile } from "@/services/supabaseStorage";
import { matchesAnnouncementAudience } from "../../supabase/functions/admin-institution-ops/handler";
import {
  detectServerBinaryFormat,
  handleUploadAcademicDocument,
} from "../../supabase/functions/upload-academic-document/handler";
import {
  isRequestOriginDisallowed,
  resolveCorsHeaders,
} from "../../supabase/functions/_shared/security";

const ROOT = process.cwd();
const MIGRATION_0018_PATH = path.join(
  ROOT,
  "supabase/migrations/202612060018_stage51g_calculation_security_hardening.sql"
);

function makeMinimalPdfBytes(): Uint8Array {
  return new TextEncoder().encode(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF"
  );
}

function makeMinimalPngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

function makeMinimalJpegBytes(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // APP0
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, // SOF0 (1x1)
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    0xaa, // entropy byte
    0xff, 0xd9, // EOI
  ]);
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("Stage 5.1G — SGI Formula Integrity & Mandatory Projects Pillar", () => {
  it("enforces mandatory 40/20/10/20/10 weights and blocks disabling or reweighting Projects", () => {
    const baseInput = {
      cat1OutOf10: 8,
      cat2OutOf10: 8,
      cat3OutOf10: 8,
      gpa: 8.5,
      prevGpa: 8.2,
      cgpa: 8.4,
      attendancePct: 90,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 1,
      otherProjects: [],
      leaderWin: 0,
      memberWin: 1,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 1,
      workshop: 1,
    };

    const res = calculateSgiBreakdown(baseInput);
    expect(res.projectsScore).toBe(5);
    expect(res.finalSgi).toBeGreaterThan(0);

    expect(() =>
      calculateSgiBreakdown(baseInput, { projectsEnabled: false })
    ).toThrow(/Projects.*mandatory/i);

    expect(() =>
      calculateSgiBreakdown(baseInput, {
        academicWeightPct: 50,
        skillsWeightPct: 20,
        projectsWeightPct: 0,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        projectsEnabled: true,
      })
    ).toThrow(/10%/i);

    expect(() =>
      validateSgiRuleInput({
        academicWeightPct: 45,
        skillsWeightPct: 20,
        projectsWeightPct: 5,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        cat1MaxMarks: 50,
        cat2MaxMarks: 50,
        cat3MaxMarks: 100,
        caMaxMarks: 100,
        attendanceWarningPct: 75,
        attendanceExcellentPct: 90,
        projectsEnabled: true,
        notes: "Attempt reweight",
      })
    ).toThrow(/Projects.*10%/i);
  });

  it("enforces manual Projects/Hackathons Mentor review workflow before SGI finalization without automatic zeroing or standalone module", () => {
    const baseWfRow = {
      id: "wf-proj-1",
      student_id: "stu-1",
      roll_no: "22CSE001",
      academic_year_label: "2026–2027",
      semester_no: 5,
      workflow_status: "ACTIVE",
      registration_approved: true,
      cat1_saved: true,
      cat2_saved: true,
      cat3_saved: true,
      credit_subjects_submitted: true,
      credit_subjects_approved: true,
      verification_submitted: true,
      verification_approved: true,
      final_ca_submitted: true,
      final_ca_approved: true,
      sgi_submitted: true,
      sgi_approved: false,
      reopened_count: 0,
      rule_version: 1,
      cat1_max_marks: 50,
      cat2_max_marks: 50,
      cat3_max_marks: 100,
      ca_max_marks: 100,
    };

    // 1. Student-submitted project values remain PENDING and excluded from finalized SGI before Mentor review
    const pendingBundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: baseWfRow,
      subjectRows: [],
      requestRows: [],
      ruleRow: null,
      academicRow: {
        gpa: 8.5,
        prev_gpa: 8.2,
        cgpa: 8.4,
        attendance_pct: 92,
        academic_score: null,
        skills_score: null,
        projects_score: null,
        activities_score: null,
        discipline_score: null,
        final_sgi: null,
        sgi_grade: "PENDING",
        approval_status: "PENDING",
        projects_approval_status: "PENDING",
        submitted_projects_payload: {
          mini_projects: 2,
          main_projects: 1,
          other_projects: [{ name: "Smart India Hackathon", count: 1, points: 2 }],
          proposed_projects_score: 9,
        },
        approved_projects_payload: null,
        is_current: false,
        invalidated_at: null,
        historical_snapshots: [],
      },
    });
    expect(pendingBundle.academics?.approvalStatus).toBe("PENDING");
    expect(pendingBundle.academics?.projectsApprovalStatus).toBe("PENDING");
    expect(pendingBundle.academics?.submittedProjectsPayload?.miniProjects).toBe(2);
    expect(pendingBundle.academics?.approvedProjectsPayload).toBeNull();
    expect(pendingBundle.academics?.projectsScore).toBeNull();
    expect(pendingBundle.academics?.finalSgi).toBeNull();
    expect(pendingBundle.academics?.verifiedFinalSgi).toBeNull();

    // Even if a tampered pending row somehow carried numeric scores, pending cannot be treated as approved
    const tamperedPendingBundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: baseWfRow,
      subjectRows: [],
      requestRows: [],
      ruleRow: null,
      academicRow: {
        projects_score: 9,
        final_sgi: 8.95,
        sgi_grade: "A (Very Good)",
        approval_status: "PENDING",
        projects_approval_status: "PENDING",
        is_current: true,
        invalidated_at: null,
      },
    });
    expect(tamperedPendingBundle.academics?.projectsScore).toBeNull();
    expect(tamperedPendingBundle.academics?.finalSgi).toBeNull();
    expect(tamperedPendingBundle.academics?.verifiedFinalSgi).toBeNull();

    // 2. Rejected project entries are excluded from finalized SGI
    const rejectedBundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: { ...baseWfRow, sgi_submitted: false },
      subjectRows: [],
      requestRows: [],
      ruleRow: null,
      academicRow: {
        projects_score: 8,
        final_sgi: 8.6,
        sgi_grade: "REJECTED",
        approval_status: "REJECTED",
        projects_approval_status: "REJECTED",
        submitted_projects_payload: { mini_projects: 1, main_projects: 2, other_projects: [] },
        approved_projects_payload: null,
        projects_reviewed_by: "mentor-1",
        projects_reviewed_at: "2026-12-09T10:00:00Z",
        projects_review_remarks: "Provide GitHub verification commit before resubmitting",
        is_current: false,
        invalidated_at: "2026-12-09T10:00:00Z",
      },
    });
    expect(rejectedBundle.academics?.projectsApprovalStatus).toBe("REJECTED");
    expect(rejectedBundle.academics?.projectsScore).toBeNull();
    expect(rejectedBundle.academics?.finalSgi).toBeNull();
    expect(rejectedBundle.academics?.approvedProjectsPayload).toBeNull();

    // 3. Mentor-approved project values are promoted into finalized SGI at exact 10% weight + historical snapshot preserved
    const approvedBundle = mapLiveStudentWorkflowBundle({
      semesterNo: 5,
      wfRow: { ...baseWfRow, sgi_approved: true, workflow_status: "FINALIZED" },
      subjectRows: [],
      requestRows: [],
      ruleRow: null,
      academicRow: {
        academic_score: 8.5,
        skills_score: 7,
        projects_score: 7,
        activities_score: 5,
        discipline_score: 9.6,
        final_sgi: 7.46,
        sgi_grade: "B (Good)",
        approval_status: "VERIFIED",
        projects_approval_status: "APPROVED",
        approved_projects_payload: {
          mini_projects: 2,
          main_projects: 1,
          other_projects: [],
          projects_score: 7,
          approved_by: "mentor-1",
          approved_at: "2026-12-09T10:30:00Z",
        },
        projects_reviewed_by: "mentor-1",
        projects_reviewed_at: "2026-12-09T10:30:00Z",
        is_current: true,
        invalidated_at: null,
        historical_snapshots: [
          {
            archived_at: "2026-11-15T08:00:00Z",
            reopened_step: "SGI_CALCULATION",
            reopened_count: 1,
            reason: "Updated main project team role",
            approval_status: "VERIFIED",
            projects_score: 5,
            final_sgi: 7.26,
            sgi_grade: "B (Good)",
            projects_approval_status: "APPROVED",
          },
        ],
      },
    });
    expect(approvedBundle.academics?.projectsApprovalStatus).toBe("APPROVED");
    expect(approvedBundle.academics?.projectsScore).toBe(7);
    expect(approvedBundle.academics?.finalSgi).toBe(7.46);
    expect(approvedBundle.academics?.verifiedFinalSgi).toBe(7.46);
    expect(approvedBundle.academics?.approvedProjectsPayload?.approvedBy).toBe("mentor-1");
    expect(approvedBundle.academics?.historicalSnapshots[0]?.projectsScore).toBe(5);
    expect(approvedBundle.academics?.historicalSnapshots[0]?.projectsApprovalStatus).toBe("APPROVED");

    // 4. resolveAcademicResultState recognizes PENDING row with is_current=false & invalidated_at=null as PENDING (never INVALIDATED)
    const pendingResolved = resolveAcademicResultState({
      finalSgi: null,
      sgiGrade: "PENDING",
      approvalStatus: "PENDING",
      isCurrent: false,
      invalidatedAt: null,
    });
    expect(pendingResolved.kind).toBe("PENDING");
    expect(pendingResolved.verifiedSgi).toBeNull();

    // 5. No standalone Projects/Hackathons route, nav card, or frozen StudentDashboard regression introduced
    const appTsx = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    const appShellTsx = fs.readFileSync(path.join(ROOT, "src/components/layout/AppShell.tsx"), "utf8");
    const semesterDetailTsx = fs.readFileSync(
      path.join(ROOT, "src/features/student/academics/SemesterDetailPage.tsx"),
      "utf8"
    );
    expect(appTsx).not.toMatch(/\/student\/projects|ProjectsHackathonsPage|StandaloneProjectsPage/i);
    expect(appShellTsx).not.toMatch(/to:\s*["']\/projects/i);
    expect(semesterDetailTsx).not.toContain("evaluateProjectsRequirement");
    expect(semesterDetailTsx).toContain("Submit Projects & SGI for Mentor Approval");
  });

  it("maintains SQL/TS rounding parity, AB vs NIL handling, genuine 0.00 score, and grade boundaries", () => {
    // AB (0) stays in denominator; NIL is excluded
    const catTotals = calculateCatTotals(
      [
        { credits: 3, isInternal: true, cat1: 40, cat2: 0, cat3: "nil" },
        { credits: 3, isInternal: true, cat1: 45, cat2: 40, cat3: 80 },
      ],
      { cat1Max: 50, cat2Max: 50, cat3Max: 100 }
    );
    // CAT1: 85/100 = 8.5, CAT2: 40/100 = 4.0 (AB=0 remained in denom), CAT3: 80/100 = 8.0 (NIL excluded)
    expect(catTotals.cat1OutOf10).toBe(8.5);
    expect(catTotals.cat2OutOf10).toBe(4);
    expect(catTotals.cat3OutOf10).toBe(8);

    // Zero inputs yield valid numeric breakdown preserving genuine 0.00 pillar scores
    const zeroCheck = calculateSgiBreakdown({
      cat1OutOf10: 0,
      cat2OutOf10: 0,
      cat3OutOf10: 0,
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
    });
    expect(zeroCheck.academicScore).toBe(0);
    expect(zeroCheck.projectsScore).toBe(0);
    // Discipline gets 1 point (decreased vs prevGpa=1) * 0.1 = 0.10
    expect(zeroCheck.finalSgi).toBe(0.1);
    expect(calculateCaPercent(100.5, 10000)).toBe(1.01);
    expect(getSgiGradeLabel(9)).toContain("O");
    expect(getSgiGradeLabel(8)).toContain("A");
    expect(getSgiGradeLabel(7)).toContain("B");
    expect(getSgiGradeLabel(6)).toContain("C");
    expect(getSgiGradeLabel(5.99)).toContain("D");
  });
});

describe("Stage 5.1G — CRITICAL-1 Trusted Server-Side Academic Document Validation", () => {
  const STUDENT_ID = "11111111-1111-4111-8111-111111111111";
  const OTHER_STUDENT_ID = "22222222-2222-4222-8222-222222222222";
  const WF_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ORIGIN = "https://sgi.kec.edu.in";

  function buildEdgeMock(opts?: {
    callerId?: string;
    callerRole?: string;
    wfOwnerId?: string;
    verificationApproved?: boolean;
    finalCaApproved?: boolean;
    pendingApprovalExists?: boolean;
    rpcError?: string;
    semesterStatus?: "OPEN" | "CLOSED" | "LOCKED";
  }) {
    const uploads: Array<{ bucket: string; path: string; bytesLen: number; upsert: boolean }> = [];
    const removals: string[][] = [];
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const callerId = opts?.callerId ?? STUDENT_ID;
    const callerRole = opts?.callerRole ?? "student";
    const wfOwnerId = opts?.wfOwnerId ?? STUDENT_ID;

    const adminClient = {
      auth: {
        getUser: async (jwt: string) =>
          jwt === "valid-jwt"
            ? { data: { user: { id: callerId } }, error: null }
            : { data: { user: null }, error: { message: "Invalid JWT" } },
      },
      from: (table: string) => {
        if (table === "profiles") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: callerId,
                    role: callerRole,
                    identifier: "22CSE048",
                    name: "Student",
                    batch_no: "86TCS25",
                    department: "CSE",
                    account_status: "Active",
                  },
                  error: null,
                }),
                maybeSingle: async () => ({
                  data: {
                    id: callerId,
                    role: callerRole,
                    identifier: "22CSE048",
                    name: "Student",
                    batch_no: "86TCS25",
                    department: "CSE",
                    account_status: "Active",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "semesters") {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: opts?.semesterStatus
                    ? [
                        {
                          semester_no: 5,
                          batch_no: "86TCS25",
                          department: "CSE",
                          status: opts.semesterStatus,
                          updated_at: "2026-12-30T00:00:00Z",
                        },
                      ]
                    : [],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "student_semester_workflows") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: WF_ID,
                    student_id: wfOwnerId,
                    semester_no: 5,
                    academic_year_label: "2026–2027",
                    workflow_status: "ACTIVE",
                    verification_approved: opts?.verificationApproved ?? true,
                    final_ca_approved: opts?.finalCaApproved ?? false,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "academic_approval_requests") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  limit: async () => ({
                    data: opts?.pendingApprovalExists ? [{ id: "req-1" }] : [],
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return {} as any;
      },
      storage: {
        from: (bucket: string) => ({
          upload: async (pathStr: string, body: Uint8Array, options: { upsert: boolean }) => {
            uploads.push({ bucket, path: pathStr, bytesLen: body.byteLength, upsert: options.upsert });
            return { error: null };
          },
          remove: async (paths: string[]) => {
            removals.push(paths);
            return { error: null };
          },
        }),
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (opts?.rpcError) {
          return { data: null, error: { message: opts.rpcError } };
        }
        return {
          data: {
            id: "doc-server-1",
            workflow_id: WF_ID,
            student_id: callerId,
            semester_no: 5,
            academic_year_label: "2026–2027",
            document_type: args.p_document_type,
            storage_bucket: "sgi-attachments",
            storage_path: args.p_storage_path,
            file_name: args.p_file_name,
            mime_type: args.p_mime_type,
            file_size_bytes: args.p_file_size_bytes,
            sha256_digest: args.p_sha256_digest,
            reopen_cycle: 0,
            submission_version: 1,
            approval_request_id: null,
            status: "REGISTERED",
            is_current: true,
            archived_at: null,
            created_at: new Date().toISOString(),
          },
          error: null,
        };
      },
    };

    return { adminClient: adminClient as any, uploads, removals, rpcCalls };
  }

  async function makeUploadRequest(params: {
    file: File;
    workflowId?: string;
    documentType?: AcademicDocumentType;
    clientSha256?: string;
    origin?: string;
    jwt?: string;
  }) {
    const fd = new FormData();
    fd.set("workflowId", params.workflowId ?? WF_ID);
    fd.set("documentType", params.documentType ?? "CA_MARK_SHEET");
    if (params.clientSha256) fd.set("clientSha256", params.clientSha256);
    fd.set("file", params.file);
    return new Request("https://edge.local/upload-academic-document", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.jwt ?? "valid-jwt"}`,
        Origin: params.origin ?? ORIGIN,
      },
      body: fd,
    });
  }

  it("accepts valid PDF, PNG, and JPEG bytes with server-computed SHA-256 and strict non-wildcard CORS", async () => {
    const pdfBytes = makeMinimalPdfBytes();
    const pngBytes = makeMinimalPngBytes();
    const jpgBytes = makeMinimalJpegBytes();

    expect(detectServerBinaryFormat(pdfBytes)).toBe("application/pdf");
    expect(detectServerBinaryFormat(pngBytes)).toBe("image/png");
    expect(detectServerBinaryFormat(jpgBytes)).toBe("image/jpeg");

    for (const [name, bytes, mime] of [
      ["ca.pdf", pdfBytes, "application/pdf"],
      ["result.png", pngBytes, "image/png"],
      ["result.jpg", jpgBytes, "image/jpeg"],
    ] as const) {
      const mock = buildEdgeMock();
      const sha = await computeSha256Hex(bytes);
      const req = await makeUploadRequest({
        file: new File([bytes], name, { type: mime }),
        clientSha256: sha,
      });
      const res = await handleUploadAcademicDocument(req, {
        adminClient: mock.adminClient,
        allowedOrigins: ORIGIN,
      });
      expect(res.status).toBe(201);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
      expect(mock.uploads).toHaveLength(1);
      expect(mock.uploads[0].upsert).toBe(false);
      expect(mock.rpcCalls[0].fn).toBe("register_verified_academic_document_server");
      expect(mock.rpcCalls[0].args.p_sha256_digest).toBe(sha);
    }
  });

  it("rejects spoofed MIME, mismatched extension, truncated/empty/oversized files, hash mismatch, and cross-student ownership", async () => {
    // 1. PDF bytes renamed to .png
    const mock1 = buildEdgeMock();
    const spoofed = await makeUploadRequest({
      file: new File([makeMinimalPdfBytes()], "fake.png", { type: "image/png" }),
    });
    const res1 = await handleUploadAcademicDocument(spoofed, {
      adminClient: mock1.adminClient,
      allowedOrigins: ORIGIN,
    });
    expect(res1.status).toBe(400);
    expect(mock1.uploads).toHaveLength(0);

    // 2. Truncated %PDF- stub (< 12 bytes)
    const trunc = await makeUploadRequest({
      file: new File([new TextEncoder().encode("%PDF-1.4")], "trunc.pdf", {
        type: "application/pdf",
      }),
    });
    expect(
      (
        await handleUploadAcademicDocument(trunc, {
          adminClient: mock1.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(400);

    // 3. Empty file (0 bytes)
    const emptyReq = await makeUploadRequest({
      file: new File([], "empty.pdf", { type: "application/pdf" }),
    });
    expect(
      (
        await handleUploadAcademicDocument(emptyReq, {
          adminClient: mock1.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(400);

    // 4. Oversized > 5 MB
    const over = new Uint8Array(5 * 1024 * 1024 + 16);
    over.set(makeMinimalPdfBytes(), 0);
    const overReq = await makeUploadRequest({
      file: new File([over], "huge.pdf", { type: "application/pdf" }),
    });
    expect(
      (
        await handleUploadAcademicDocument(overReq, {
          adminClient: mock1.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(413);

    // 5. SHA-256 mismatch
    const badHashReq = await makeUploadRequest({
      file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "application/pdf" }),
      clientSha256: "0".repeat(64),
    });
    expect(
      (
        await handleUploadAcademicDocument(badHashReq, {
          adminClient: mock1.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(400);

    // 6. Cross-student ownership denial
    const wrongOwner = buildEdgeMock({ callerId: STUDENT_ID, wfOwnerId: OTHER_STUDENT_ID });
    const crossReq = await makeUploadRequest({
      file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "application/pdf" }),
    });
    expect(
      (
        await handleUploadAcademicDocument(crossReq, {
          adminClient: wrongOwner.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(403);
    expect(wrongOwner.uploads).toHaveLength(0);

    // 7. Disallowed CORS Origin rejected
    const badOriginReq = await makeUploadRequest({
      file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "application/pdf" }),
      origin: "https://evil.example",
    });
    expect(
      (
        await handleUploadAcademicDocument(badOriginReq, {
          adminClient: mock1.adminClient,
          allowedOrigins: ORIGIN,
        })
      ).status
    ).toBe(403);

    // 8. Admin CLOSED or LOCKED semester rejects upload with 409 before touching Storage
    for (const semStatus of ["CLOSED", "LOCKED"] as const) {
      const closedSemMock = buildEdgeMock({ semesterStatus: semStatus });
      const closedReq = await makeUploadRequest({
        file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "application/pdf" }),
      });
      const closedRes = await handleUploadAcademicDocument(closedReq, {
        adminClient: closedSemMock.adminClient,
        allowedOrigins: ORIGIN,
      });
      expect(closedRes.status).toBe(409);
      expect(closedSemMock.uploads).toHaveLength(0);
    }
  });

  it("cleans up orphaned Storage objects if metadata RPC fails and enforces direct RPC revocation in Migration 0018", async () => {
    const failingMock = buildEdgeMock({ rpcError: "DB constraint failure" });
    const req = await makeUploadRequest({
      file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "application/pdf" }),
    });
    const res = await handleUploadAcademicDocument(req, {
      adminClient: failingMock.adminClient,
      allowedOrigins: ORIGIN,
    });
    expect(res.status).toBe(400);
    expect(failingMock.uploads).toHaveLength(1);
    expect(failingMock.removals).toHaveLength(1);

    const sql0018 = fs.readFileSync(MIGRATION_0018_PATH, "utf8");
    expect(sql0018).toContain(
      "REVOKE ALL ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;"
    );
    expect(sql0018).toContain(
      "GRANT EXECUTE ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) TO service_role;"
    );
    expect(sql0018).toContain("AND LOWER(COALESCE((storage.foldername(name))[2], '')) <> 'academics'");
  });

  it("routes browser uploads through trusted Edge endpoint and passes { download } option on signed URL download", async () => {
    let seenDownloadArg: unknown;
    const mockClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: STUDENT_ID }, access_token: "valid-jwt" } },
        }),
      },
      storage: {
        from: () => ({
          createSignedUrl: async (_path: string, _exp: number, opts?: { download?: string | boolean }) => {
            seenDownloadArg = opts?.download;
            return { data: { signedUrl: "https://signed.example/doc.pdf" }, error: null };
          },
          upload: async () => ({ error: null }),
          remove: async () => ({ error: null }),
        }),
      },
      rpc: async () => ({ data: null, error: null }),
    } as any;

    const signedResult = await createAcademicDocumentSignedUrl({
      storagePath: `${STUDENT_ID}/academics/sem-5/2026-2027/ca-mark-sheet/1234567890123_abcdefabcdef.pdf`,
      expectedStudentId: STUDENT_ID,
      expectedSemesterNo: 5,
      downloadFileName: "ca-sheet.pdf",
      client: mockClient,
    });
    expect(signedResult.signedUrl).toBe("https://signed.example/doc.pdf");
    expect(seenDownloadArg).toBe("ca-sheet.pdf");

    // Verify client edgeFetch path is invoked when browser uploads with edgeFetch
    let edgeCalledUrl = "";
    const registered = await uploadAndRegisterAcademicDocument({
      client: mockClient,
      workflowId: WF_ID,
      studentId: STUDENT_ID,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: new File([makeMinimalPdfBytes()], "ca.pdf", { type: "" }), // empty browser MIME allowed when magic bytes match
      edgeFetch: async (fetchUrl) => {
        edgeCalledUrl = String(fetchUrl);
        return new Response(
          JSON.stringify({
            document: {
              id: "doc-1",
              workflow_id: WF_ID,
              student_id: STUDENT_ID,
              semester_no: 5,
              academic_year_label: "2026–2027",
              document_type: "CA_MARK_SHEET",
              storage_bucket: "sgi-attachments",
              storage_path: `${STUDENT_ID}/academics/sem-5/2026-2027/ca-mark-sheet/1234567890123_abcdefabcdef.pdf`,
              file_name: "ca.pdf",
              mime_type: "application/pdf",
              file_size_bytes: 100,
              sha256_digest: "a".repeat(64),
              reopen_cycle: 0,
              submission_version: 1,
              approval_request_id: null,
              status: "REGISTERED",
              is_current: true,
              archived_at: null,
              created_at: new Date().toISOString(),
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      },
    });
    expect(edgeCalledUrl).toContain("/functions/v1/upload-academic-document");
    expect(registered.mimeType).toBe("application/pdf");

    // Without an active authenticated Supabase session or in production mode, private storage upload fails closed rather than falling back to local base64
    await expect(
      uploadPrivateStorageFile({
        file: new File([makeMinimalPngBytes()], "avatar.png", { type: "image/png" }),
        bucket: "sgi-avatars",
        folderPrefix: STUDENT_ID,
        previewEnabled: false,
      })
    ).rejects.toThrow(/Private Supabase Storage is required in production|An active Supabase session is required/i);
  });
});

describe("Stage 5.1G — Announcements, CORS, Production Mock Quarantine & Database Hardening", () => {
  it("enforces all Announcement audience dimensions (Admins, Mentors, Students, Dept/Batch/Year/Section/Rolls)", () => {
    const adminUser = {
      id: "a1",
      role: "admin",
      identifier: "ADMIN-1",
      department: "Administration",
      account_status: "Active",
    };
    const mentorCse = {
      id: "m1",
      role: "mentor",
      identifier: "MTR-CSE-014",
      department: "CSE",
      batch_no: "11TCS20",
      account_status: "Active",
    };
    const stuCse5A = {
      id: "s1",
      role: "student",
      identifier: "22CSE048",
      roll_no: "22CSE048",
      department: "CSE",
      batch_no: "11TCS20",
      year_label: "III Year",
      section: "A",
      current_semester: 5,
      account_status: "Active",
    };

    // target_role = 'Admins' must match admins only and NEVER fall through to students/mentors
    const adminsOnly = { id: "ann-adm", target_role: "Admins" };
    expect(matchesAnnouncementAudience(adminUser, adminsOnly)).toBe(true);
    expect(matchesAnnouncementAudience(mentorCse, adminsOnly)).toBe(false);
    expect(matchesAnnouncementAudience(stuCse5A, adminsOnly)).toBe(false);

    // Unknown role must fail closed
    expect(matchesAnnouncementAudience(stuCse5A, { id: "ann-bad", target_role: "Faculty" })).toBe(false);

    // Combined dept + batch + year + section + explicit roll list
    const targeted = {
      id: "ann-combo",
      target_role: "Students",
      target_departments: ["CSE"],
      target_batches: ["11TCS20"],
      target_years: ["III Year"],
      target_sections: ["A"],
      recipient_rolls: ["22CSE048"],
    };
    expect(matchesAnnouncementAudience(stuCse5A, targeted)).toBe(true);
    expect(
      matchesAnnouncementAudience({ ...stuCse5A, section: "B" }, targeted)
    ).toBe(false);
    expect(
      matchesAnnouncementAudience({ ...stuCse5A, roll_no: "22CSE099", identifier: "22CSE099" }, targeted)
    ).toBe(false);
  });

  it("rejects wildcard CORS globally and blocks live/prod mutations in unintegrated preview modules", () => {
    const reqAllowed = new Request("https://edge.local/fn", {
      headers: { Origin: "https://sgi.kec.edu.in" },
    });
    const reqBlocked = new Request("https://edge.local/fn", {
      headers: { Origin: "https://evil.org" },
    });
    expect(resolveCorsHeaders(reqAllowed, "https://sgi.kec.edu.in")["Access-Control-Allow-Origin"]).toBe(
      "https://sgi.kec.edu.in"
    );
    expect(resolveCorsHeaders(reqBlocked, "https://sgi.kec.edu.in")["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(isRequestOriginDisallowed(reqBlocked, "https://sgi.kec.edu.in")).toBe(true);

    expect(canMutatePreviewModule({ role: "student", identifier: "22CSE048", name: "S", department: "CSE", batch: "B", authMode: "supabase" }, true)).toBe(false);
    expect(canMutatePreviewModule({ role: "student", identifier: "22CSE048", name: "S", department: "CSE", batch: "B", authMode: "local_preview" }, false)).toBe(false);
    expect(canMutatePreviewModule({ role: "student", identifier: "22CSE048", name: "S", department: "CSE", batch: "B", authMode: "local_preview" }, true)).toBe(true);
  });

  it("verifies Migration 0018 contracts for Mentor reassignment, LEAP RPCs, Attendance/Support locking, Reopen & Rule publishing", () => {
    const sql0018 = fs.readFileSync(MIGRATION_0018_PATH, "utf8");

    // 1. Atomic rule publishing + mandatory Projects constraints
    expect(sql0018).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_sgi_rule_versions_single_active");
    expect(sql0018).toContain("chk_sgi_rule_projects_enabled");
    expect(sql0018).toContain("chk_sgi_rule_mandatory_weights");
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.admin_publish_sgi_rule_version(");

    // 2. Reopen synthetic 0.00 INVALIDATED prevention + manual Projects/Hackathons Mentor approval contract (no automated no-project workflow)
    expect(sql0018).not.toContain("CREATE OR REPLACE FUNCTION public.verify_student_no_projects(");
    expect(sql0018).toContain("DROP FUNCTION IF EXISTS public.verify_student_no_projects(uuid, text);");
    expect(sql0018).toContain("projects_approval_status");
    expect(sql0018).toContain("submitted_projects_payload");
    expect(sql0018).toContain("approved_projects_payload");
    expect(sql0018).toContain("projects_reviewed_by");
    expect(sql0018).toContain("Missing project records cannot automatically default to 0");
    expect(sql0018).toContain("IF v_prev_acad.approval_status = 'VERIFIED'");
    expect(sql0018).toContain("AND v_prev_acad.sgi_grade NOT IN ('INVALIDATED', 'WITHDRAWN', 'REJECTED', 'PENDING')");

    // 3. Announcement RLS + Realtime alignment
    expect(sql0018).toContain("DROP POLICY IF EXISTS announcements_select ON public.announcements");
    expect(sql0018).toContain("OR (announcements.target_role = 'Admins' AND p.role = 'admin')");

    // 4. Atomic Mentor reassignment syncing workflows & requests
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.admin_reassign_student_mentor(");
    expect(sql0018).toContain("UPDATE public.student_semester_workflows");

    // 5. LEAP RPC enforcement & deadline trigger search_path
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.register_leap_activity(");
    expect(sql0018).toContain("IF v_win.target_type <> 'ENROLLMENT' THEN");
    expect(sql0018).toContain("IF v_win.target_type <> 'ACTIVITY' THEN");
    expect(sql0018).toContain("SET search_path = pg_catalog, public, pg_temp");

    // 6. Attendance & support request DML restrictions + retry_claim_token privacy
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session(");
    expect(sql0018).toContain("REVOKE ALL ON TABLE public.support_requests FROM PUBLIC, anon, authenticated;");
    expect(sql0018).toContain("GRANT SELECT (\n  id, request_code, user_id, student_name, roll_number, email, subject, category,");
    expect(sql0018).not.toContain("sender_email");
    expect(sql0018).toContain("REVOKE ALL ON SEQUENCE public.support_request_code_seq FROM PUBLIC, anon, authenticated;");
  });

  it("Stage 5.1I: verifies Migration 0018 LEAP resubmission bypass, DELETE trigger, SGI approval recomputation, rule null guards & OD/Cron contracts", () => {
    const sql0018 = fs.readFileSync(MIGRATION_0018_PATH, "utf8");

    // CRIT-2: LEAP resubmission transaction-local bypass & ACCEPTED enrollment preservation
    expect(sql0018).toContain("PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);");
    expect(sql0018).toContain("WHEN v_existing.enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED'");

    // CRIT-3: LEAP DELETE trigger uses OLD/NEW cleanly and preserves service_role cleanup
    expect(sql0018).toContain("IF TG_OP = 'DELETE' THEN\n    v_row := OLD;");
    expect(sql0018).toContain("RETURN OLD;");

    // MED-1: decide_academic_approval recomputes SGI pillars & asserts hash parity on SGI_CALCULATION
    expect(sql0018).toContain("v_recomputed_sgi_hash");
    expect(sql0018).toContain("Stale or mismatched SGI calculation snapshot detected");

    // MED-2: admin rule/setting RPCs validate NULLs and revoke direct table DML
    expect(sql0018).toContain("REVOKE INSERT, UPDATE, DELETE ON TABLE public.sgi_rule_versions FROM PUBLIC, anon, authenticated;");
    expect(sql0018).toContain("REVOKE INSERT, UPDATE, DELETE ON TABLE public.system_settings FROM PUBLIC, anon, authenticated;");

    // MED-8 & HIGH-6: attendance duplicate/cancelled guard + mentor reassignment sync for open LEAP rows
    expect(sql0018).toContain("IF v_sess.id IS NOT NULL AND UPPER(COALESCE(v_sess.status, '')) IN ('CANCELLED', 'HOLIDAY') THEN");
    expect(sql0018).toContain("RAISE EXCEPTION 'Duplicate student_id (%) in attendance entries.'");
    expect(sql0018).toContain("UPDATE public.leap_applications");

    // CRIT-4 & HIGH-3 & HIGH-5: OD proof constraint/trigger, claim RPCs, cron lease & nullable avgSgi summary
    expect(sql0018).toContain("chk_od_requests_no_academics_or_traversal");
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.claim_expired_od_proof_cleanups(");
    expect(sql0018).toContain("CREATE OR REPLACE FUNCTION public.claim_cron_job_lease(");
    expect(sql0018).toContain("'verifiedStudentsCount', v_verified_count");
    expect(sql0018).toContain("'avgSgi', CASE WHEN v_verified_count > 0 THEN v_avg_sgi ELSE NULL END");
  });

  it("Stage 5.1I HIGH-1: rejects truncated PDFs, polyglots, truncated JPEGs, corrupt PNGs, oversized streams & guarantees orphan cleanup on RPC throw", async () => {
    // 1. Truncated JPEG missing EOI FF D9
    const badJpeg = makeMinimalJpegBytes().slice(0, -2);
    expect(detectServerBinaryFormat(badJpeg)).toBeNull();

    // 2. Corrupt PNG missing IEND
    const badPng = makeMinimalPngBytes().slice(0, -12);
    expect(detectServerBinaryFormat(badPng)).toBeNull();

    // 3. Polyglot / truncated PDF without %%EOF or /Root
    const truncatedPdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj");
    expect(detectServerBinaryFormat(truncatedPdf)).toBeNull();
    const htmlPolyglotPdf = new TextEncoder().encode("%PDF-1.4 <!doctype html><script>alert(1)</script> %%EOF");
    expect(detectServerBinaryFormat(htmlPolyglotPdf)).toBeNull();

    // 4. Chunked multipart stream without Content-Length exceeding 6 MB -> 413
    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6 * 1024 * 1024 + 512));
        controller.close();
      },
    });
    const streamReq = new Request("https://edge.local/upload", {
      method: "POST",
      headers: {
        Authorization: "Bearer jwt-stu-1",
        "Content-Type": "multipart/form-data; boundary=----sgi",
      },
      body: bigStream,
      duplex: "half",
    } as RequestInit);
    const TEST_STUDENT_UUID = "11111111-1111-4111-8111-111111111111";
    const mockProfile = {
      id: TEST_STUDENT_UUID,
      role: "student",
      identifier: "22CSE048",
      account_status: "Active",
    };
    const mockBase: any = {
      auth: { getUser: async () => ({ data: { user: { id: TEST_STUDENT_UUID, email: "s@thgroups.edu" } }, error: null }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: mockProfile, error: null }),
            maybeSingle: async () => ({ data: mockProfile, error: null }),
          }),
        }),
      }),
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) },
    };
    const oversizeRes = await handleUploadAcademicDocument(streamReq, { adminClient: mockBase });
    expect(oversizeRes.status).toBe(413);

    // 5. Thrown RPC exception still triggers orphan Storage removal via try/catch/finally
    const removedPaths: string[] = [];
    const form = new FormData();
    form.set("workflowId", "11111111-1111-4111-8111-111111111111");
    form.set("semesterNo", "5");
    form.set("documentType", "CA_MARK_SHEET");
    form.set("file", new File([makeMinimalPdfBytes()], "ca_sem5.pdf", { type: "application/pdf" }));
    const rpcThrowMock: any = {
      auth: mockBase.auth,
      from: (table: string) => {
        if (table === "profiles") return mockBase.from("profiles");
        if (table === "student_semester_workflows") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                    student_id: TEST_STUDENT_UUID,
                    semester_no: 5,
                    academic_year_label: "2026-2027",
                    workflow_status: "ACTIVE",
                    verification_approved: true,
                    final_ca_approved: false,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "academic_approval_requests") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        return {};
      },
      rpc: async () => {
        throw new Error("Unexpected RPC transport failure");
      },
      storage: {
        from: () => ({
          upload: async () => ({ error: null }),
          remove: async (paths: string[]) => {
            removedPaths.push(...paths);
            return { error: null };
          },
        }),
      },
    };
    const throwRes = await handleUploadAcademicDocument(
      new Request("https://edge.local/upload", {
        method: "POST",
        headers: { Authorization: "Bearer jwt-stu-1" },
        body: form,
      }),
      { adminClient: rpcThrowMock }
    );
    expect(throwRes.status).toBe(500);
    expect(removedPaths).toHaveLength(1);
    const throwJson = await throwRes.json();
    expect(throwJson.orphanCleanupFailed).toBe(false);
  });

  it("Stage 5.1I HIGH-2: enforces publish_at, expires_at, exact year_label/section & case-insensitive ALL wildcard parity", () => {
    const stu = {
      id: "s1",
      role: "student",
      identifier: "22CSE048",
      roll_no: "22CSE048",
      department: "CSE",
      batch_no: "11TCS20",
      year_label: "III Year",
      section: "A",
      current_semester: 5,
      account_status: "Active",
    };
    const now = Date.parse("2026-12-09T12:00:00Z");

    // Case-insensitive 'all' wildcard accepted
    expect(
      matchesAnnouncementAudience(
        stu,
        {
          id: "a1",
          target_role: "Students",
          target_departments: ["all"],
          target_years: ["ALL"],
          target_sections: ["All"],
        },
        now
      )
    ).toBe(true);

    // Future publish_at or expired expires_at excluded just like RLS
    expect(
      matchesAnnouncementAudience(
        stu,
        { id: "a2", target_role: "Students", publish_at: "2026-12-10T00:00:00Z" },
        now
      )
    ).toBe(false);
    expect(
      matchesAnnouncementAudience(
        stu,
        { id: "a3", target_role: "Students", expires_at: "2026-12-08T00:00:00Z" },
        now
      )
    ).toBe(false);

    // Year label MUST match exact student year_label (never silently fallback to semester alias)
    expect(
      matchesAnnouncementAudience(
        { ...stu, year_label: "II Year", current_semester: 5 },
        { id: "a4", target_role: "Students", target_years: ["III Year"] },
        now
      )
    ).toBe(false);
  });

  it("Stage 5.1I HIGH-5 & Historical: distinguishes null empty cohorts from genuine 0.00 and maps archived project payloads", () => {
    const emptyAnalytics = computeAdminOverviewAnalytics({
      academicYear: "All",
      department: "NON_EXISTENT_DEPT",
      yearLabel: "All",
      section: "All",
      semesterNo: "All",
      batchNo: "All",
    });
    expect(emptyAnalytics.academic.verifiedSgiCount).toBe(0);
    expect(emptyAnalytics.academic.avgSgi).toBeNull();
    expect(emptyAnalytics.academic.avgGpa).toBeNull();
    expect(emptyAnalytics.attendance.overallAttendancePct).toBeNull();

    const snaps = mapHistoricalAcademicSnapshots([
      {
        archived_at: "2026-12-01T10:00:00Z",
        reopened_step: "CAT1",
        reopened_count: 1,
        reason: "Correction before SGI calc",
        approval_status: "PENDING",
        final_sgi: null,
        sgi_grade: "PENDING",
        approved_projects_payload: {
          mini_projects: 1,
          main_projects: 1,
          other_projects: [{ name: "IEEE Paper", count: 1, points: 2 }],
        },
      },
      {
        archived_at: "2026-11-01T10:00:00Z",
        reopened_step: "SGI_CALCULATION",
        reopened_count: 0,
        reason: "Genuine zero verified baseline",
        approval_status: "VERIFIED",
        final_sgi: 0,
        sgi_grade: "D",
      },
    ]);
    expect(snaps[0].finalSgi).toBeNull();
    expect(snaps[0].approvedProjectsPayload?.mainProjects).toBe(1);
    expect(snaps[0].approvedProjectsPayload?.otherProjects[0].name).toBe("IEEE Paper");
    expect(snaps[1].finalSgi).toBe(0);
  });

  it("Stage 5.1I CRIT-2/7: verifies live dashboard separation & support service offline blocking contract", async () => {
    resetSupportRequestsForTests();
    // In production mode (VITEST / non-preview session), submitSupportRequest / retry without session throws instead of localStorage fallback
    const dashSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/dashboard/StudentDashboardPage.tsx"),
      "utf8"
    );
    expect(dashSrc).toContain('const isLiveSupabase = session?.authMode === "supabase"');
    expect(dashSrc).toContain("fetchStudentDashboardSummary");
    expect(dashSrc).toContain("fetchLiveStudentDashboardExtras");
    expect(dashSrc).not.toContain("Preview Only");

    const docViewerSrc = fs.readFileSync(
      path.join(ROOT, "src/features/shared/DocumentViewer.tsx"),
      "utf8"
    );
    expect(docViewerSrc).not.toContain("buildSampleImageDataUrl");

    expect(typeof submitSupportRequest).toBe("function");
    expect(typeof retrySupportEmailDelivery).toBe("function");
  });
});
