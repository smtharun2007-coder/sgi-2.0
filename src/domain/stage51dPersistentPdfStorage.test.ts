import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertValidAcademicStoragePath,
  buildAcademicDocumentStoragePath,
  createAcademicDocumentSignedUrl,
  hasValidPdfSignature,
  MAX_ACADEMIC_PDF_BYTES,
  uploadAndRegisterAcademicPdf,
  validateAcademicPdfFile,
  type AcademicStorageClientLike,
  type StudentSemesterDocumentRecord,
} from "@/services/academicDocumentService";

const ROOT_DIR = process.cwd();
const MIGRATION_0016_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060016_persistent_academic_pdf_documents.sql"
);
const MIGRATION_0008_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060008_authentication_security_hardening.sql"
);
const SEMESTER_DETAIL_PATH = path.join(
  ROOT_DIR,
  "src/features/student/academics/SemesterDetailPage.tsx"
);
const MENTOR_APPROVALS_PATH = path.join(
  ROOT_DIR,
  "src/features/mentor/approvals/MentorApprovalsPage.tsx"
);
const ADMIN_USERS_PATH = path.join(
  ROOT_DIR,
  "src/features/admin/users/AdminUsersPage.tsx"
);
const WORKFLOW_SERVICE_PATH = path.join(ROOT_DIR, "src/services/semesterWorkflowService.ts");

const STU_A = "11111111-1111-4111-8111-111111111111";
const STU_B = "22222222-2222-4222-8222-222222222222";
const MEN_ASSIGNED = "33333333-3333-4333-8333-333333333333";
const MEN_OTHER = "44444444-4444-4444-8444-444444444444";
const ADMIN_ID = "55555555-5555-4555-8555-555555555555";
const WF_A_SEM5 = "66666666-6666-4666-8666-666666666666";

function makePdfFile(name = "ca_statement.pdf", content = "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"): File {
  const bytes = new TextEncoder().encode(content);
  return new File([bytes], name, { type: "application/pdf" });
}

interface SimulatedStorageBackend {
  objects: Map<string, { bucket: string; contentType: string; bytes: number }>;
  documents: StudentSemesterDocumentRecord[];
  reopenedCount: number;
  workflowStudentId: string;
  assignedMentorId: string;
  createClientForUser: (
    userId: string | null,
    role: "student" | "mentor" | "admin",
    opts?: { failNextRpc?: string; signedUrlOverride?: string }
  ) => AcademicStorageClientLike;
}

function createSimulatedAcademicBackend(): SimulatedStorageBackend {
  const objects = new Map<string, { bucket: string; contentType: string; bytes: number }>();
  const documents: StudentSemesterDocumentRecord[] = [];
  let seq = 0;

  const backend: SimulatedStorageBackend = {
    objects,
    documents,
    reopenedCount: 0,
    workflowStudentId: STU_A,
    assignedMentorId: MEN_ASSIGNED,
    createClientForUser(userId, role, opts) {
      const canReadPath = (storagePath: string) => {
        if (!userId) return false;
        if (role === "admin") return true;
        const ownerFolder = storagePath.split("/")[0]?.toLowerCase();
        if (ownerFolder === userId.toLowerCase()) return true;
        if (
          role === "mentor" &&
          ownerFolder === backend.workflowStudentId.toLowerCase() &&
          backend.assignedMentorId.toLowerCase() === userId.toLowerCase()
        ) {
          return true;
        }
        return false;
      };

      return {
        auth: {
          getSession: async () => ({
            data: { session: userId ? { user: { id: userId } } : null },
          }),
        },
        storage: {
          from: (bucket: string) => ({
            upload: async (storagePath, file, options) => {
              if (!userId) return { error: { message: "Authentication required." } };
              const folder = storagePath.split("/")[0]?.toLowerCase();
              if (role !== "admin" && folder !== userId.toLowerCase()) {
                return { error: { message: "RLS violation: cannot upload outside own user folder." } };
              }
              if (objects.has(storagePath) || options.upsert) {
                return { error: { message: "Duplicate object or upsert prohibited." } };
              }
              objects.set(storagePath, {
                bucket,
                contentType: options.contentType,
                bytes: file.size,
              });
              return { error: null };
            },
            createSignedUrl: async (storagePath, expiresIn) => {
              if (!canReadPath(storagePath)) {
                return { data: null, error: { message: "Object access denied by storage RLS policy." } };
              }
              if (!objects.has(storagePath)) {
                return { data: null, error: { message: "Object not found." } };
              }
              if (opts?.signedUrlOverride) {
                return { data: { signedUrl: opts.signedUrlOverride }, error: null };
              }
              return {
                data: {
                  signedUrl: `https://example.supabase.co/storage/v1/object/sign/${bucket}/${storagePath}?token=sig_${expiresIn}`,
                },
                error: null,
              };
            },
            remove: async (paths) => {
              if (!userId) return { error: { message: "Authentication required." } };
              for (const p of paths) {
                const ownerFolder = p.split("/")[0]?.toLowerCase();
                if (ownerFolder !== userId.toLowerCase()) {
                  return { error: { message: "Cannot delete another student's storage object." } };
                }
                const registered = documents.some((d) => d.storagePath === p);
                if (registered) {
                  return {
                    error: {
                      message:
                        "Storage delete denied: historical or registered academic PDFs cannot be deleted.",
                    },
                  };
                }
                objects.delete(p);
              }
              return { error: null };
            },
          }),
        },
        rpc: async (fn, args) => {
          if (opts?.failNextRpc) {
            return { data: null, error: { message: opts.failNextRpc } };
          }
          if (fn !== "register_student_semester_document") {
            return { data: null, error: { message: `Unknown RPC ${fn}` } };
          }
          if (!userId || userId !== backend.workflowStudentId) {
            return { data: null, error: { message: "Forbidden: workflow does not belong to caller." } };
          }
          const storagePath = String(args.p_storage_path ?? "");
          if (!objects.has(storagePath)) {
            return { data: null, error: { message: "Uploaded PDF object not found in bucket." } };
          }
          const docType = String(args.p_document_type) as "CA_MARK_SHEET" | "RESULT_COPY";
          const sha = String(args.p_sha256_digest ?? "");
          if (
            documents.some(
              (d) => d.isCurrent && d.documentType === docType && d.sha256Digest === sha
            )
          ) {
            return { data: null, error: { message: "Duplicate upload rejected." } };
          }
          for (const existing of documents) {
            if (existing.isCurrent && existing.documentType === docType) {
              existing.isCurrent = false;
              existing.status = "ARCHIVED";
              existing.archivedAt = new Date().toISOString();
            }
          }
          const created: StudentSemesterDocumentRecord = {
            id: `doc-${++seq}`,
            workflowId: String(args.p_workflow_id),
            studentId: userId,
            semesterNo: 5,
            academicYearLabel: "2026–2027",
            documentType: docType,
            storageBucket: "sgi-attachments",
            storagePath,
            fileName: String(args.p_file_name),
            mimeType: "application/pdf",
            fileSizeBytes: Number(args.p_file_size_bytes),
            sha256Digest: sha,
            reopenCycle: backend.reopenedCount,
            submissionVersion: 1,
            approvalRequestId: null,
            status: "ACTIVE",
            isCurrent: true,
            archivedAt: null,
            createdAt: new Date().toISOString(),
          };
          documents.push(created);
          return {
            data: {
              id: created.id,
              workflow_id: created.workflowId,
              document_type: created.documentType,
              storage_bucket: created.storageBucket,
              storage_path: created.storagePath,
              file_name: created.fileName,
              file_size_bytes: created.fileSizeBytes,
              sha256_digest: created.sha256Digest,
              reopen_cycle: created.reopenCycle,
              created_at: created.createdAt,
            },
            error: null,
          };
        },
      };
    },
  };
  return backend;
}

describe("Stage 5.1D — Persistent Private CA & Result PDF Storage", () => {
  it("validates PDF binary signatures, rejects spoofed MIME types, invalid extensions, traversal, and oversized files", async () => {
    expect(hasValidPdfSignature(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(hasValidPdfSignature(new Uint8Array([0xef, 0xbb, 0xbf, 0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
    expect(hasValidPdfSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe(false);

    // Spoofed PDF claiming application/pdf with HTML body
    const fakePdf = new File(["<html><script>alert(1)</script></html>"], "fake.pdf", {
      type: "application/pdf",
    });
    await expect(validateAcademicPdfFile(fakePdf)).rejects.toThrow(/binary file signature/i);

    // Wrong MIME type with valid PDF header
    const wrongMime = new File(["%PDF-1.7\n"], "marks.pdf", { type: "text/plain" });
    await expect(validateAcademicPdfFile(wrongMime)).rejects.toThrow(/Invalid MIME type/i);

    // Mismatched .png extension with application/pdf MIME
    const wrongExt = new File(["%PDF-1.7\n"], "marks.png", { type: "application/pdf" });
    await expect(validateAcademicPdfFile(wrongExt)).rejects.toThrow(/does not match declared MIME type/i);

    // Traversal filename
    const badName = new File(["%PDF-1.7\n"], "../secret.pdf", { type: "application/pdf" });
    await expect(validateAcademicPdfFile(badName)).rejects.toThrow(/Invalid document filename/i);

    // Empty file
    const emptyPdf = new File([], "empty.pdf", { type: "application/pdf" });
    await expect(validateAcademicPdfFile(emptyPdf)).rejects.toThrow(/empty/i);

    // Oversized file (> 5 MB)
    const oversized = new File(
      [new Uint8Array(MAX_ACADEMIC_PDF_BYTES + 1)],
      "huge.pdf",
      { type: "application/pdf" }
    );
    await expect(validateAcademicPdfFile(oversized)).rejects.toThrow(/5 MB/i);
  });

  it("enforces non-guessable scoped object paths and blocks cross-student, public URL, or base64 paths", () => {
    const p1 = buildAcademicDocumentStoragePath({
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
    });
    const p2 = buildAcademicDocumentStoragePath({
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
    });
    expect(p1).not.toBe(p2);
    expect(p1.startsWith(`${STU_A}/academics/sem-5/2026-2027/ca-mark-sheet/`)).toBe(true);
    expect(assertValidAcademicStoragePath(p1, { studentId: STU_A, semesterNo: 5 })).toBe(p1);

    expect(() =>
      assertValidAcademicStoragePath(p1, { studentId: STU_B, semesterNo: 5 })
    ).toThrow(/Cross-student/i);
    expect(() =>
      assertValidAcademicStoragePath(p1, { studentId: STU_A, semesterNo: 4 })
    ).toThrow(/semester/i);
    expect(() => assertValidAcademicStoragePath(`${STU_A}/../other/file.pdf`)).toThrow(/Invalid/i);
    expect(() =>
      assertValidAcademicStoragePath("https://proj.supabase.co/storage/v1/object/public/sgi-attachments/a.pdf")
    ).toThrow(/prohibited/i);
    expect(() =>
      assertValidAcademicStoragePath("data:application/pdf;base64,JVBERi0xLjQ=")
    ).toThrow(/Base64 Data URLs are prohibited/i);
  });

  it("allows own student upload & signed access, grants Assigned Mentor & Admin access, and denies Student B & Unassigned Mentor", async () => {
    const backend = createSimulatedAcademicBackend();
    const stuAClient = backend.createClientForUser(STU_A, "student");
    const stuBClient = backend.createClientForUser(STU_B, "student");
    const assignedMentorClient = backend.createClientForUser(MEN_ASSIGNED, "mentor");
    const otherMentorClient = backend.createClientForUser(MEN_OTHER, "mentor");
    const adminClient = backend.createClientForUser(ADMIN_ID, "admin");

    const pdf = makePdfFile("sem5_ca.pdf", "%PDF-1.7\nCA Mark Sheet v1\n%%EOF");
    const saved = await uploadAndRegisterAcademicPdf({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: pdf,
      existingDocuments: backend.documents,
    });

    expect(saved.storageBucket).toBe("sgi-attachments");
    expect(saved.isCurrent).toBe(true);
    expect(saved.status).toBe("ACTIVE");
    expect(saved.sha256Digest).toMatch(/^[0-9a-f]{64}$/);

    // Duplicate identical PDF upload rejected cleanly
    await expect(
      uploadAndRegisterAcademicPdf({
        client: stuAClient,
        workflowId: WF_A_SEM5,
        studentId: STU_A,
        semesterNo: 5,
        academicYearLabel: "2026–2027",
        documentType: "CA_MARK_SHEET",
        file: pdf,
        existingDocuments: backend.documents,
      })
    ).rejects.toThrow(/Duplicate upload rejected/i);

    // Cross-student upload attempt blocked before Storage write
    await expect(
      uploadAndRegisterAcademicPdf({
        client: stuBClient,
        workflowId: WF_A_SEM5,
        studentId: STU_A,
        semesterNo: 5,
        academicYearLabel: "2026–2027",
        documentType: "CA_MARK_SHEET",
        file: makePdfFile("spoof.pdf"),
      })
    ).rejects.toThrow(/own workflow/i);

    // Student A, Assigned Mentor, and Admin can generate short-lived signed URLs
    const stuSigned = await createAcademicDocumentSignedUrl({
      client: stuAClient,
      storagePath: saved.storagePath,
      expectedStudentId: STU_A,
      expectedSemesterNo: 5,
    });
    expect(stuSigned.signedUrl).toContain("/object/sign/sgi-attachments/");
    expect(stuSigned.signedUrl).not.toContain("/object/public/");
    expect(stuSigned.isExpired(stuSigned.expiresAtMs - 1000)).toBe(false);
    expect(stuSigned.isExpired(stuSigned.expiresAtMs + 1)).toBe(true);

    const mentorSigned = await createAcademicDocumentSignedUrl({
      client: assignedMentorClient,
      storagePath: saved.storagePath,
      expectedStudentId: STU_A,
      expectedSemesterNo: 5,
    });
    expect(mentorSigned.signedUrl).toContain("/object/sign/");

    const adminSigned = await createAcademicDocumentSignedUrl({
      client: adminClient,
      storagePath: saved.storagePath,
      expectedStudentId: STU_A,
      expectedSemesterNo: 5,
    });
    expect(adminSigned.signedUrl).toContain("/object/sign/");

    // Student B and Unassigned Mentor are denied
    await expect(
      createAcademicDocumentSignedUrl({
        client: stuBClient,
        storagePath: saved.storagePath,
      })
    ).rejects.toThrow(/denied/i);

    await expect(
      createAcademicDocumentSignedUrl({
        client: otherMentorClient,
        storagePath: saved.storagePath,
      })
    ).rejects.toThrow(/denied/i);

    // Committed/registered PDFs cannot be deleted via client Storage API
    const rmAttempt = await stuAClient.storage
      .from("sgi-attachments")
      .remove([saved.storagePath]);
    expect(rmAttempt.error?.message).toMatch(/cannot be deleted/i);
    expect(backend.objects.has(saved.storagePath)).toBe(true);
  });

  it("cleans up orphaned Storage uploads when DB metadata RPC fails and rejects public URLs", async () => {
    const backend = createSimulatedAcademicBackend();
    const failingRpcClient = backend.createClientForUser(STU_A, "student", {
      failNextRpc: "Database constraint rejected submission.",
    });

    await expect(
      uploadAndRegisterAcademicPdf({
        client: failingRpcClient,
        workflowId: WF_A_SEM5,
        studentId: STU_A,
        semesterNo: 5,
        academicYearLabel: "2026–2027",
        documentType: "RESULT_COPY",
        file: makePdfFile("result_fail.pdf", "%PDF-1.7\nResult Failure Case\n%%EOF"),
      })
    ).rejects.toThrow(/Temporary upload was cleaned up/i);

    // Orphan object was removed and zero metadata rows were committed
    expect(backend.objects.size).toBe(0);
    expect(backend.documents.length).toBe(0);

    // If storage returns a public URL unexpectedly, signed URL resolver blocks it
    const goodClient = backend.createClientForUser(STU_A, "student");
    const saved = await uploadAndRegisterAcademicPdf({
      client: goodClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "RESULT_COPY",
      file: makePdfFile("result_ok.pdf", "%PDF-1.7\nResult OK\n%%EOF"),
    });
    const publicBugClient = backend.createClientForUser(STU_A, "student", {
      signedUrlOverride: "https://example.supabase.co/storage/v1/object/public/sgi-attachments/leak.pdf",
    });
    await expect(
      createAcademicDocumentSignedUrl({
        client: publicBugClient,
        storagePath: saved.storagePath,
      })
    ).rejects.toThrow(/non-private/i);
  });

  it("preserves historical PDFs across workflow reopen cycles and prevents overwriting old versions", async () => {
    const backend = createSimulatedAcademicBackend();
    const stuAClient = backend.createClientForUser(STU_A, "student");

    const docV1 = await uploadAndRegisterAcademicPdf({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: makePdfFile("ca_v1.pdf", "%PDF-1.7\nCycle 0 CA Sheet\n%%EOF"),
      existingDocuments: backend.documents,
    });

    // Simulate workflow reopen -> cycle increments and new corrected PDF uploaded
    backend.reopenedCount = 1;
    const docV2 = await uploadAndRegisterAcademicPdf({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: makePdfFile("ca_v2.pdf", "%PDF-1.7\nCycle 1 Corrected CA Sheet\n%%EOF"),
      existingDocuments: backend.documents,
    });

    expect(docV2.storagePath).not.toBe(docV1.storagePath);
    expect(docV2.reopenCycle).toBe(1);
    expect(backend.documents.length).toBe(2);
    expect(backend.documents[0].status).toBe("ARCHIVED");
    expect(backend.documents[0].isCurrent).toBe(false);
    expect(backend.documents[1].status).toBe("ACTIVE");
    expect(backend.documents[1].isCurrent).toBe(true);
    // Both objects exist in private Storage (prior approved PDF not deleted or overwritten)
    expect(backend.objects.has(docV1.storagePath)).toBe(true);
    expect(backend.objects.has(docV2.storagePath)).toBe(true);
  });

  it("verifies Migration 0016 RLS/policies/RPC contracts and UI persistence wiring", () => {
    const sql0016 = fs.readFileSync(MIGRATION_0016_PATH, "utf8");
    const sql0008 = fs.readFileSync(MIGRATION_0008_PATH, "utf8");
    const semDetailTsx = fs.readFileSync(SEMESTER_DETAIL_PATH, "utf8");
    const mentorApprovalsTsx = fs.readFileSync(MENTOR_APPROVALS_PATH, "utf8");
    const adminUsersTsx = fs.readFileSync(ADMIN_USERS_PATH, "utf8");
    const workflowServiceTs = fs.readFileSync(WORKFLOW_SERVICE_PATH, "utf8");

    // Storage & Table RLS
    expect(sql0008).toContain("CREATE POLICY sgi_attachments_read ON storage.objects");
    expect(sql0008).toContain("CREATE POLICY sgi_attachments_auth_write ON storage.objects");
    expect(sql0016).toContain("CREATE TABLE IF NOT EXISTS public.student_semester_documents");
    expect(sql0016).toContain("REVOKE ALL ON TABLE public.student_semester_documents FROM PUBLIC, anon, authenticated, service_role;");
    expect(sql0016).toContain("GRANT SELECT ON TABLE public.student_semester_documents TO authenticated;");
    expect(sql0016).toContain("CREATE POLICY stu_sem_doc_select ON public.student_semester_documents");
    expect(sql0016).toContain("NOT EXISTS (");
    expect(sql0016).toContain("WHERE d.storage_bucket = 'sgi-attachments'");
    expect(sql0016).toContain("CREATE OR REPLACE FUNCTION public.register_student_semester_document");
    expect(sql0016).toContain("CREATE OR REPLACE FUNCTION public.submit_final_ca_and_grades");
    expect(sql0016).toContain("UPDATE public.student_semester_documents");

    // Client pages no longer store base64 PDFs in FileReader/React state for CA & Result
    expect(semDetailTsx).not.toContain("readAsDataURL");
    expect(semDetailTsx).not.toContain("resultFileUrl");
    expect(semDetailTsx).not.toContain("caFileUrl");
    expect(semDetailTsx).toContain("uploadAndRegisterAcademicDocument");
    expect(semDetailTsx).toContain("SignedAcademicDocumentCard");
    expect(semDetailTsx).toContain("Archived Historical Documents");

    expect(mentorApprovalsTsx).toContain("SignedAcademicDocumentCard");
    expect(mentorApprovalsTsx).toContain("Attached Persistent Academic Documents");
    expect(adminUsersTsx).toContain("SignedAcademicDocumentCard");
    expect(adminUsersTsx).toContain("Persisted CA &amp; Result Documents");
    expect(workflowServiceTs).toContain("student_semester_documents");
  });
});
