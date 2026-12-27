import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SignedAcademicDocumentCard } from "@/features/shared/SignedAcademicDocumentCard";
import {
  ACADEMIC_DOCUMENT_ACCEPT_ATTR,
  assertValidAcademicStoragePath,
  buildAcademicDocumentStoragePath,
  createAcademicDocumentSignedUrl,
  detectAcademicBinaryFormat,
  hasValidJpegSignature,
  hasValidPdfSignature,
  hasValidPngSignature,
  isAcademicImageMimeOrName,
  MAX_ACADEMIC_DOCUMENT_BYTES,
  uploadAndRegisterAcademicDocument,
  validateAcademicDocumentFile,
  type AcademicStorageClientLike,
  type StudentSemesterDocumentRecord,
} from "@/services/academicDocumentService";

const ROOT_DIR = process.cwd();
const MIGRATION_0016_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060016_persistent_academic_pdf_documents.sql"
);
const MIGRATION_0017_PATH = path.join(
  ROOT_DIR,
  "supabase/migrations/202612060017_academic_document_image_uploads.sql"
);
const SIGNED_CARD_PATH = path.join(
  ROOT_DIR,
  "src/features/shared/SignedAcademicDocumentCard.tsx"
);

const STU_A = "11111111-1111-4111-8111-111111111111";
const STU_B = "22222222-2222-4222-8222-222222222222";
const MEN_ASSIGNED = "33333333-3333-4333-8333-333333333333";
const MEN_OTHER = "44444444-4444-4444-8444-444444444444";
const ADMIN_ID = "55555555-5555-4555-8555-555555555555";
const WF_A_SEM5 = "66666666-6666-4666-8666-666666666666";

function makePdfFile(name = "sem5_ca.pdf", suffix = "v1"): File {
  const bytes = new TextEncoder().encode(`%PDF-1.7\n${suffix}\n%%EOF`);
  return new File([bytes], name, { type: "application/pdf" });
}

function makeJpegFile(name = "sem5_result.jpg", tag = 0x01): File {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, tag, 0xff, 0xd9]);
  return new File([bytes], name, { type: "image/jpeg" });
}

function makePngFile(name = "sem5_ca.png", tag = 0x01): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, tag]);
  return new File([bytes], name, { type: "image/png" });
}

function createSimulatedMultiFormatBackend() {
  const objects = new Map<string, { bucket: string; contentType: string; bytes: number }>();
  const documents: StudentSemesterDocumentRecord[] = [];
  let seq = 0;
  let reopenedCount = 0;

  const createClientForUser = (
    userId: string | null,
    role: "student" | "mentor" | "admin"
  ): AcademicStorageClientLike => {
    const canRead = (storagePath: string) => {
      if (!userId) return false;
      if (role === "admin") return true;
      const folderUid = storagePath.split("/")[0]?.toLowerCase();
      if (folderUid === userId.toLowerCase()) return true;
      return role === "mentor" && folderUid === STU_A && userId === MEN_ASSIGNED;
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
            if (!userId) return { error: { message: "Auth required." } };
            const folderUid = storagePath.split("/")[0]?.toLowerCase();
            if (role !== "admin" && folderUid !== userId.toLowerCase()) {
              return { error: { message: "RLS denied cross-student upload." } };
            }
            if (objects.has(storagePath) || options.upsert) {
              return { error: { message: "Overwrite prohibited." } };
            }
            objects.set(storagePath, { bucket, contentType: options.contentType, bytes: file.size });
            return { error: null };
          },
          createSignedUrl: async (storagePath, expiresIn) => {
            if (!canRead(storagePath)) {
              return { data: null, error: { message: "Access denied by storage RLS policy." } };
            }
            if (!objects.has(storagePath)) {
              return { data: null, error: { message: "Object not found." } };
            }
            return {
              data: {
                signedUrl: `https://example.supabase.co/storage/v1/object/sign/${bucket}/${storagePath}?token=s_${expiresIn}`,
              },
              error: null,
            };
          },
          remove: async (paths) => {
            for (const p of paths) {
              if (documents.some((d) => d.storagePath === p)) {
                return { error: { message: "Registered documents cannot be deleted." } };
              }
              objects.delete(p);
            }
            return { error: null };
          },
        }),
      },
      rpc: async (_fn, args) => {
        if (!userId || userId !== STU_A) {
          return { data: null, error: { message: "Forbidden: workflow not owned by student." } };
        }
        const storagePath = String(args.p_storage_path ?? "");
        const docType = String(args.p_document_type) as "CA_MARK_SHEET" | "RESULT_COPY";
        const sha = String(args.p_sha256_digest ?? "");
        const mime = String(args.p_mime_type ?? "") as "application/pdf" | "image/jpeg" | "image/png";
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
          id: `doc-img-${++seq}`,
          workflowId: String(args.p_workflow_id),
          studentId: userId,
          semesterNo: 5,
          academicYearLabel: "2026–2027",
          documentType: docType,
          storageBucket: "sgi-attachments",
          storagePath,
          fileName: String(args.p_file_name),
          mimeType: mime,
          fileSizeBytes: Number(args.p_file_size_bytes),
          sha256Digest: sha,
          reopenCycle: reopenedCount,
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
            mime_type: created.mimeType,
            file_size_bytes: created.fileSizeBytes,
            sha256_digest: created.sha256Digest,
            reopen_cycle: created.reopenCycle,
            created_at: created.createdAt,
          },
          error: null,
        };
      },
    };
  };

  return {
    objects,
    documents,
    setReopenedCount: (n: number) => {
      reopenedCount = n;
    },
    createClientForUser,
  };
}

describe("Stage 5.1D.1 — CA & Result Photo Uploads (JPG, JPEG, PNG & PDF)", () => {
  it("validates PDF, JPEG (.jpg/.jpeg), and PNG signatures and rejects spoofed, renamed, unsupported, empty, and >5 MB files", async () => {
    expect(hasValidPdfSignature(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(hasValidJpegSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBe(true);
    expect(hasValidPngSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(detectAcademicBinaryFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe1]))).toBe("image/jpeg");
    expect(detectAcademicBinaryFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");

    // Valid PDF, JPG, JPEG, and PNG pass validation with SHA-256 checksum
    const validPdf = await validateAcademicDocumentFile(makePdfFile("ca_sheet.pdf"));
    expect(validPdf.mimeType).toBe("application/pdf");
    expect(validPdf.extension).toBe("pdf");
    expect(validPdf.sha256Digest).toMatch(/^[0-9a-f]{64}$/);

    const validJpg = await validateAcademicDocumentFile(makeJpegFile("result_copy.jpg"));
    expect(validJpg.mimeType).toBe("image/jpeg");
    expect(validJpg.extension).toBe("jpg");
    expect(validJpg.sha256Digest).toMatch(/^[0-9a-f]{64}$/);

    const validJpeg = await validateAcademicDocumentFile(makeJpegFile("result_copy.jpeg", 0x02));
    expect(validJpeg.mimeType).toBe("image/jpeg");
    expect(validJpeg.extension).toBe("jpeg");

    const validPng = await validateAcademicDocumentFile(makePngFile("ca_scan.png"));
    expect(validPng.mimeType).toBe("image/png");
    expect(validPng.extension).toBe("png");
    expect(validPng.sha256Digest).toMatch(/^[0-9a-f]{64}$/);

    // Renamed PNG bytes masquerading as .jpg with image/jpeg MIME -> REJECTED
    const pngBytesAsJpg = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "spoof.jpg",
      { type: "image/jpeg" }
    );
    await expect(validateAcademicDocumentFile(pngBytesAsJpg)).rejects.toThrow(
      /binary file signature/i
    );

    // JPEG bytes masquerading as .png -> REJECTED
    const jpgBytesAsPng = new File(
      [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])],
      "spoof.png",
      { type: "image/png" }
    );
    await expect(validateAcademicDocumentFile(jpgBytesAsPng)).rejects.toThrow(
      /binary file signature/i
    );

    // Mismatched extension (.png) vs declared MIME (image/jpeg) -> REJECTED
    const mismatchedExt = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "wrong.png",
      { type: "image/jpeg" }
    );
    await expect(validateAcademicDocumentFile(mismatchedExt)).rejects.toThrow(/does not match/i);

    // Unsupported formats (.webp, .gif, .exe, .docx) -> REJECTED
    const unsupportedWebp = new File(["RIFFxxxxWEBP"], "photo.webp", { type: "image/webp" });
    await expect(validateAcademicDocumentFile(unsupportedWebp)).rejects.toThrow(
      /Unsupported format/i
    );

    // Empty JPEG -> REJECTED
    const emptyJpg = new File([], "empty.jpg", { type: "image/jpeg" });
    await expect(validateAcademicDocumentFile(emptyJpg)).rejects.toThrow(/empty/i);

    // Oversized PNG (> 5 MB) -> REJECTED
    const bigPngBytes = new Uint8Array(MAX_ACADEMIC_DOCUMENT_BYTES + 1);
    bigPngBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const oversizedPng = new File([bigPngBytes], "huge.png", { type: "image/png" });
    await expect(validateAcademicDocumentFile(oversizedPng)).rejects.toThrow(/5 MB/i);
  });

  it("uploads PDF, JPEG, and PNG persistently, enforces ownership/Mentor/Admin access, prevents duplicates/overwrites, and preserves archived images after reopen", async () => {
    const backend = createSimulatedMultiFormatBackend();
    const stuAClient = backend.createClientForUser(STU_A, "student");
    const stuBClient = backend.createClientForUser(STU_B, "student");
    const assignedMentorClient = backend.createClientForUser(MEN_ASSIGNED, "mentor");
    const unassignedMentorClient = backend.createClientForUser(MEN_OTHER, "mentor");
    const adminClient = backend.createClientForUser(ADMIN_ID, "admin");

    // 1. Upload valid PNG for CA Mark Sheet & valid JPEG for Result Copy
    const caPng = makePngFile("ca_sem5_scan.png", 0x11);
    const resultJpg = makeJpegFile("result_sem5_photo.jpeg", 0x22);

    const savedCaPng = await uploadAndRegisterAcademicDocument({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: caPng,
      existingDocuments: backend.documents,
    });
    expect(savedCaPng.storagePath.endsWith(".png")).toBe(true);
    expect(savedCaPng.mimeType).toBe("image/png");
    expect(assertValidAcademicStoragePath(savedCaPng.storagePath, { studentId: STU_A, semesterNo: 5 })).toBe(savedCaPng.storagePath);

    const savedResultJpg = await uploadAndRegisterAcademicDocument({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "RESULT_COPY",
      file: resultJpg,
      existingDocuments: backend.documents,
    });
    expect(savedResultJpg.storagePath.endsWith(".jpeg")).toBe(true);
    expect(savedResultJpg.mimeType).toBe("image/jpeg");

    // 2. Duplicate identical image upload rejected cleanly
    await expect(
      uploadAndRegisterAcademicDocument({
        client: stuAClient,
        workflowId: WF_A_SEM5,
        studentId: STU_A,
        semesterNo: 5,
        academicYearLabel: "2026–2027",
        documentType: "CA_MARK_SHEET",
        file: caPng,
        existingDocuments: backend.documents,
      })
    ).rejects.toThrow(/Duplicate upload rejected/i);

    // 3. Cross-student upload & signed URL access denied; unassigned Mentor denied
    await expect(
      uploadAndRegisterAcademicDocument({
        client: stuBClient,
        workflowId: WF_A_SEM5,
        studentId: STU_A,
        semesterNo: 5,
        academicYearLabel: "2026–2027",
        documentType: "CA_MARK_SHEET",
        file: makePngFile("hijack.png", 0x33),
      })
    ).rejects.toThrow(/own workflow/i);

    await expect(
      createAcademicDocumentSignedUrl({
        client: stuBClient,
        storagePath: savedResultJpg.storagePath,
      })
    ).rejects.toThrow(/denied/i);

    await expect(
      createAcademicDocumentSignedUrl({
        client: unassignedMentorClient,
        storagePath: savedResultJpg.storagePath,
      })
    ).rejects.toThrow(/denied/i);

    // 4. Student A, Assigned Mentor, and Admin can generate short-lived signed image & PDF URLs
    for (const client of [stuAClient, assignedMentorClient, adminClient]) {
      const signedImg = await createAcademicDocumentSignedUrl({
        client,
        storagePath: savedResultJpg.storagePath,
        expectedStudentId: STU_A,
        expectedSemesterNo: 5,
      });
      expect(signedImg.signedUrl).toContain("/object/sign/sgi-attachments/");
      expect(signedImg.signedUrl).not.toContain("/object/public/");
    }

    // 5. Reopen workflow -> prior image preserved as ARCHIVED; new PDF uploaded in Cycle 1 without overwriting old photo
    backend.setReopenedCount(1);
    const savedCaPdfCycle1 = await uploadAndRegisterAcademicDocument({
      client: stuAClient,
      workflowId: WF_A_SEM5,
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      file: makePdfFile("ca_reopened_v2.pdf", "Cycle 1 Official PDF"),
      existingDocuments: backend.documents,
    });

    expect(savedCaPdfCycle1.storagePath.endsWith(".pdf")).toBe(true);
    expect(savedCaPdfCycle1.reopenCycle).toBe(1);
    const oldCaPng = backend.documents.find((d) => d.id === savedCaPng.id);
    expect(oldCaPng?.status).toBe("ARCHIVED");
    expect(oldCaPng?.isCurrent).toBe(false);
    expect(backend.objects.has(savedCaPng.storagePath)).toBe(true);
    expect(backend.objects.has(savedCaPdfCycle1.storagePath)).toBe(true);

    // Assigned mentor can still access the archived cycle-0 JPEG/PNG after reopen
    const archivedSigned = await createAcademicDocumentSignedUrl({
      client: assignedMentorClient,
      storagePath: savedCaPng.storagePath,
      expectedStudentId: STU_A,
      expectedSemesterNo: 5,
    });
    expect(archivedSigned.signedUrl).toContain(savedCaPng.storagePath);
  });

  it("renders SignedAcademicDocumentCard badges/triggers for JPG/PNG & PDF and preserves Migration 0016 unchanged while verifying Migration 0017", () => {
    expect(ACADEMIC_DOCUMENT_ACCEPT_ATTR).toContain(".jpg");
    expect(ACADEMIC_DOCUMENT_ACCEPT_ATTR).toContain(".jpeg");
    expect(ACADEMIC_DOCUMENT_ACCEPT_ATTR).toContain(".png");
    expect(ACADEMIC_DOCUMENT_ACCEPT_ATTR).toContain("application/pdf");
    expect(isAcademicImageMimeOrName("image/jpeg", "r.jpg")).toBe(true);
    expect(isAcademicImageMimeOrName("image/png", "r.png")).toBe(true);
    expect(isAcademicImageMimeOrName("application/pdf", "r.pdf")).toBe(false);

    const jpgPath = buildAcademicDocumentStoragePath({
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "RESULT_COPY",
      fileExtension: "jpg",
    });
    const imgHtml = renderToStaticMarkup(
      React.createElement(SignedAcademicDocumentCard, {
        fileName: "sem5_result.jpg",
        storagePath: jpgPath,
        mimeType: "image/jpeg",
        fileSizeBytes: 512000,
        documentTypeLabel: "Semester Result Copy",
        reopenCycle: 0,
        statusLabel: "ACTIVE",
        onPreview: () => {},
      })
    );
    expect(imgHtml).toContain("JPEG");
    expect(imgHtml).toContain("500.0 KB");
    expect(imgHtml).toContain("sem5_result.jpg");

    const pdfPath = buildAcademicDocumentStoragePath({
      studentId: STU_A,
      semesterNo: 5,
      academicYearLabel: "2026–2027",
      documentType: "CA_MARK_SHEET",
      fileExtension: "pdf",
    });
    const pdfHtml = renderToStaticMarkup(
      React.createElement(SignedAcademicDocumentCard, {
        fileName: "sem5_ca.pdf",
        storagePath: pdfPath,
        mimeType: "application/pdf",
        fileSizeBytes: 860160,
        documentTypeLabel: "CA Mark Sheet",
        reopenCycle: 1,
        statusLabel: "ARCHIVED",
        onPreview: () => {},
      })
    );
    expect(pdfHtml).toContain("PDF");
    expect(pdfHtml).toContain("ARCHIVED");
    expect(pdfHtml).toContain("sem5_ca.pdf");

    // Verify Migration 0016 remains untouched (PDF-only original) and Migration 0017 extends cleanly
    const sql0016 = fs.readFileSync(MIGRATION_0016_PATH, "utf8");
    const sql0017 = fs.readFileSync(MIGRATION_0017_PATH, "utf8");
    const cardTsx = fs.readFileSync(SIGNED_CARD_PATH, "utf8");

    expect(sql0016).toContain("CHECK (mime_type = 'application/pdf')");
    expect(sql0017).toContain("chk_ssd_mime_type_allowed");
    expect(sql0017).toContain("chk_ssd_mime_ext_match");
    expect(sql0017).toContain("CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png'))");
    expect(sql0017).toContain("UPDATE storage.buckets");
    expect(sql0017).toContain("CREATE OR REPLACE FUNCTION public.register_student_semester_document");
    expect(cardTsx).toContain("createAcademicDocumentSignedUrl");
  });

  it("uses roll-scoped filenames across academic and general uploads while preserving UUID root folders and Migration 0040 backfill", async () => {
    const {
      buildAcademicDocumentDisplayFileName,
      buildRollScopedStorageObjectName,
      buildRollScopedUploadFileName,
    } = await import("@/lib/uploadFileName");

    expect(
      buildAcademicDocumentDisplayFileName({
        rollNo: "25CSR326",
        semesterNo: 1,
        documentType: "RESULT_COPY",
        extension: "png",
      })
    ).toBe("25csr326_sem1_result-copy.png");

    expect(
      buildRollScopedUploadFileName({
        ownerIdentifier: "25CSR326",
        category: "profile-photo",
        originalFileName: "IMG_20261220_1830.JPEG",
      })
    ).toBe("25csr326_profile-photo.jpeg");

    expect(
      buildRollScopedStorageObjectName({
        ownerIdentifier: "25CSR326",
        category: "od-proof",
        originalFileName: "letter.pdf",
        timestampMs: 1766235000123,
      })
    ).toBe("25csr326_od-proof_1766235000123.pdf");

    const rollPath = buildAcademicDocumentStoragePath({
      studentId: STU_A,
      rollNo: "25CSR326",
      semesterNo: 1,
      academicYearLabel: "2025-2026",
      documentType: "RESULT_COPY",
      fileExtension: "png",
    });
    expect(rollPath).toMatch(
      new RegExp(
        `^${STU_A}/academics/sem-1/2025-2026/result-copy/25csr326_sem1_result-copy_[0-9]{13}_[0-9a-f-]+\\.png$`
      )
    );
    expect(
      assertValidAcademicStoragePath(rollPath, { studentId: STU_A, semesterNo: 1 })
    ).toBe(rollPath);

    const sql0040 = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/202612060040_roll_scoped_upload_filenames.sql"),
      "utf8"
    );
    expect(sql0040).toContain("CREATE OR REPLACE FUNCTION public.register_verified_academic_document_server");
    expect(sql0040).toContain("SECURITY DEFINER");
    expect(sql0040).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql0040).toContain("GRANT EXECUTE ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) TO service_role;");
    expect(sql0040).toContain("UPDATE public.student_semester_documents");

    const sql0043 = fs.readFileSync(
      path.join(
        ROOT_DIR,
        "supabase/migrations/202612060043_fix_ssd_storage_path_scope_roll_prefix.sql"
      ),
      "utf8"
    );
    expect(sql0043).toContain("DROP CONSTRAINT IF EXISTS chk_ssd_storage_path_scope");
    expect(sql0043).toContain("ADD CONSTRAINT chk_ssd_storage_path_scope");
    expect(sql0043).toContain("([a-z0-9][a-z0-9._-]{1,64}_)?[0-9]{13}_[0-9a-f-]{8,36}\\.(pdf|jpg|jpeg|png)$");
  });
});
