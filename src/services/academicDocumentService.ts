import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildAcademicDocumentDisplayFileName,
  sanitizeRollOrIdSlug,
} from "@/lib/uploadFileName";
import {
  getSupabaseClient,
  isSupabaseConfigured,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
} from "@/lib/supabase";

export type AcademicDocumentType = "CA_MARK_SHEET" | "RESULT_COPY";
export type AcademicDocumentMimeType = "application/pdf" | "image/jpeg" | "image/png";
export type AcademicDocumentExtension = "pdf" | "jpg" | "jpeg" | "png";

export interface StudentSemesterDocumentRecord {
  id: string;
  workflowId: string;
  studentId: string;
  semesterNo: number;
  academicYearLabel: string;
  documentType: AcademicDocumentType;
  storageBucket: "sgi-attachments";
  storagePath: string;
  fileName: string;
  mimeType: AcademicDocumentMimeType;
  fileSizeBytes: number;
  sha256Digest: string;
  reopenCycle: number;
  submissionVersion: number;
  approvalRequestId: string | null;
  status: "ACTIVE" | "ARCHIVED";
  isCurrent: boolean;
  archivedAt: string | null;
  createdAt: string;
}

export const ACADEMIC_DOCUMENT_BUCKET = "sgi-attachments" as const;
export const MAX_ACADEMIC_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_ACADEMIC_DOCUMENT_BYTES = MAX_ACADEMIC_PDF_BYTES;
export const SHORT_LIVED_SIGNED_URL_SECONDS = 300;
export const ACADEMIC_DOCUMENT_ACCEPTED_MIMES: readonly AcademicDocumentMimeType[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];
export const ACADEMIC_DOCUMENT_ACCEPT_ATTR =
  "application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACADEMIC_STORAGE_PATH_RE =
  /^[0-9a-f-]{36}\/academics\/sem-[1-8]\/[a-zA-Z0-9._-]+\/(ca-mark-sheet|result-copy)\/([a-z0-9][a-z0-9._-]{1,64}_)?[0-9]{13}_[0-9a-f-]{8,36}\.(pdf|jpg|jpeg|png)$/i;

export function sanitizeAcademicYearSlug(academicYearLabel: string): string {
  const slug = academicYearLabel
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "ay";
}

export function getAcademicDocumentTypeSlug(
  documentType: AcademicDocumentType
): "ca-mark-sheet" | "result-copy" {
  return documentType === "CA_MARK_SHEET" ? "ca-mark-sheet" : "result-copy";
}

export function formatDocumentSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Client-side pre-flight binary signature check (`%PDF-` + optional `%%EOF` check).
 * NOTE: Authoritative container/structure validation executes server-side in `upload-academic-document`.
 */
export function hasValidPdfSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  let offset = 0;
  // Skip UTF-8 BOM if present
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (
    offset < Math.min(bytes.length, 64) &&
    (bytes[offset] === 0x20 ||
      bytes[offset] === 0x09 ||
      bytes[offset] === 0x0a ||
      bytes[offset] === 0x0d)
  ) {
    offset += 1;
  }
  if (offset + 5 > bytes.length) return false;
  return (
    bytes[offset] === 0x25 && // %
    bytes[offset + 1] === 0x50 && // P
    bytes[offset + 2] === 0x44 && // D
    bytes[offset + 3] === 0x46 && // F
    bytes[offset + 4] === 0x2d // -
  );
}

/**
 * Verifies JPEG magic bytes (`FF D8 FF` followed by a valid JPEG marker byte >= `C0`).
 */
export function hasValidJpegSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[3] >= 0xc0;
}

/**
 * Verifies exact 8-byte PNG signature (`89 50 4E 47 0D 0A 1A 0A`).
 */
export function hasValidPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

export function detectAcademicBinaryFormat(bytes: Uint8Array): AcademicDocumentMimeType | null {
  if (hasValidPdfSignature(bytes)) return "application/pdf";
  if (hasValidJpegSignature(bytes)) return "image/jpeg";
  if (hasValidPngSignature(bytes)) return "image/png";
  return null;
}

export function isAcademicImageMimeOrName(
  mimeType: string | null | undefined,
  fileNameOrPath?: string | null
): boolean {
  const normMime = (mimeType ?? "").trim().toLowerCase();
  if (normMime === "image/jpeg" || normMime === "image/png") return true;
  if (normMime === "application/pdf") return false;
  return /\.(jpe?g|png)$/i.test((fileNameOrPath ?? "").trim());
}

export function getAcademicFormatLabel(
  mimeType: string | null | undefined,
  fileNameOrPath?: string | null
): "PDF" | "JPEG" | "PNG" {
  const normMime = (mimeType ?? "").trim().toLowerCase();
  if (normMime === "image/png") return "PNG";
  if (normMime === "image/jpeg") return "JPEG";
  if (normMime === "application/pdf") return "PDF";
  const name = (fileNameOrPath ?? "").trim().toLowerCase();
  if (name.endsWith(".png")) return "PNG";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "JPEG";
  return "PDF";
}

function resolveExpectedMimeForExtension(ext: string): AcademicDocumentMimeType | null {
  const clean = ext.toLowerCase();
  if (clean === "pdf") return "application/pdf";
  if (clean === "jpg" || clean === "jpeg") return "image/jpeg";
  if (clean === "png") return "image/png";
  return null;
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
  }
  const buf = await new Response(file).arrayBuffer();
  return new Uint8Array(buf);
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SHA-256 support is required to verify uploaded PDFs.");
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digestBuffer = await subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digestBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function validateAcademicDocumentFile(file: File): Promise<{
  cleanFileName: string;
  extension: AcademicDocumentExtension;
  mimeType: AcademicDocumentMimeType;
  sizeBytes: number;
  sha256Digest: string;
}> {
  const rawName = (file.name ?? "").trim();
  if (!rawName || rawName.length > 255 || rawName.includes("..") || /[/\\]/.test(rawName)) {
    throw new Error("Invalid document filename.");
  }
  const extMatch = /\.([a-z0-9]+)$/i.exec(rawName);
  const rawExt = extMatch?.[1]?.toLowerCase() ?? "";
  const expectedMimeByExt = resolveExpectedMimeForExtension(rawExt);
  if (!expectedMimeByExt) {
    throw new Error(
      `Unsupported format for "${rawName}". Allowed formats: PDF (.pdf), JPEG (.jpg, .jpeg), and PNG (.png).`
    );
  }

  const declaredMime = file.type.trim().toLowerCase();
  if (declaredMime && declaredMime !== "application/octet-stream" && declaredMime !== expectedMimeByExt) {
    if (!ACADEMIC_DOCUMENT_ACCEPTED_MIMES.includes(declaredMime as AcademicDocumentMimeType)) {
      throw new Error(
        `Invalid MIME type "${file.type || "unknown"}". Allowed: PDF (application/pdf), JPEG (image/jpeg), PNG (image/png).`
      );
    }
    throw new Error(
      `Filename extension ".${rawExt}" does not match declared MIME type "${declaredMime}".`
    );
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new Error(`"${rawName}" is empty (0 bytes) and cannot be uploaded.`);
  }
  if (file.size > MAX_ACADEMIC_PDF_BYTES) {
    throw new Error(`"${rawName}" exceeds the 5 MB file upload limit.`);
  }

  const bytes = await readFileBytes(file);
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_ACADEMIC_PDF_BYTES) {
    throw new Error(`"${rawName}" size failed binary bounds verification.`);
  }

  const detectedFormat = detectAcademicBinaryFormat(bytes);
  if (!detectedFormat || detectedFormat !== expectedMimeByExt) {
    throw new Error(
      `Invalid or mismatched binary file signature for "${rawName}". Expected ${expectedMimeByExt} signature; do not upload renamed or malformed files.`
    );
  }

  const sha256Digest = await computeSha256Hex(bytes);
  const cleanFileName = rawName.replace(/[^a-zA-Z0-9._ -]/g, "_");
  return {
    cleanFileName,
    extension: rawExt as AcademicDocumentExtension,
    mimeType: expectedMimeByExt,
    sizeBytes: bytes.byteLength,
    sha256Digest,
  };
}

export const validateAcademicPdfFile = validateAcademicDocumentFile;

/**
 * Generates an unpredictable, strictly scoped private Storage object path:
 * `<studentId>/academics/sem-<N>/<aySlug>/<ca-mark-sheet|result-copy>/<timestamp13>_<uuid>.<ext>`
 */
export function buildAcademicDocumentStoragePath(params: {
  studentId: string;
  rollNo?: string | null;
  semesterNo: number;
  academicYearLabel: string;
  documentType: AcademicDocumentType;
  fileExtension?: AcademicDocumentExtension;
}): string {
  const studentId = params.studentId.trim().toLowerCase();
  if (!UUID_RE.test(studentId)) {
    throw new Error("Valid student UUID is required to scope private academic storage.");
  }
  if (!Number.isInteger(params.semesterNo) || params.semesterNo < 1 || params.semesterNo > 8) {
    throw new Error("Semester number must be between 1 and 8.");
  }
  const ext = (params.fileExtension ?? "pdf").toLowerCase();
  if (ext !== "pdf" && ext !== "jpg" && ext !== "jpeg" && ext !== "png") {
    throw new Error("Storage object extension must be pdf, jpg, jpeg, or png.");
  }
  const aySlug = sanitizeAcademicYearSlug(params.academicYearLabel);
  const typeSlug = getAcademicDocumentTypeSlug(params.documentType);
  const rollSlug = sanitizeRollOrIdSlug(params.rollNo);
  const objectPrefix = rollSlug ? `${rollSlug}_sem${params.semesterNo}_${typeSlug}_` : "";
  const randomId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().toLowerCase()
      : `${Date.now().toString(16).padStart(12, "0")}-${Math.random()
          .toString(16)
          .slice(2, 14)
          .padEnd(12, "0")}`;
  const timestamp = String(Date.now()).padStart(13, "0").slice(0, 13);
  return `${studentId}/academics/sem-${params.semesterNo}/${aySlug}/${typeSlug}/${objectPrefix}${timestamp}_${randomId}.${ext}`;
}

export function assertValidAcademicStoragePath(
  storagePath: string,
  expectedScope?: { studentId?: string; semesterNo?: number }
): string {
  const normalized = storagePath.trim().replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) {
    throw new Error("Invalid academic storage path.");
  }
  if (/^https?:\/\//i.test(normalized) || normalized.toLowerCase().includes("/object/public/")) {
    throw new Error("Direct HTTP or public bucket URLs are prohibited for private academic PDFs.");
  }
  if (normalized.startsWith("data:")) {
    throw new Error("Base64 Data URLs are prohibited for persistent academic PDFs.");
  }
  if (!ACADEMIC_STORAGE_PATH_RE.test(normalized)) {
    throw new Error("Storage path does not match required academic PDF folder scope.");
  }
  if (expectedScope?.studentId) {
    const cleanUid = expectedScope.studentId.trim().toLowerCase();
    if (!normalized.toLowerCase().startsWith(`${cleanUid}/academics/`)) {
      throw new Error("Cross-student storage path access denied.");
    }
  }
  if (expectedScope?.semesterNo !== undefined) {
    const seg = `/academics/sem-${expectedScope.semesterNo}/`;
    if (!normalized.includes(seg)) {
      throw new Error("Storage path does not match the requested semester.");
    }
  }
  return normalized;
}

export function mapStudentSemesterDocumentRow(
  row: Record<string, any>
): StudentSemesterDocumentRecord {
  const rawMime = String(row.mime_type ?? "application/pdf").trim().toLowerCase();
  const mimeType: AcademicDocumentMimeType =
    rawMime === "image/jpeg" || rawMime === "image/png" ? rawMime : "application/pdf";
  return {
    id: String(row.id),
    workflowId: String(row.workflow_id),
    studentId: String(row.student_id),
    semesterNo: Number(row.semester_no),
    academicYearLabel: String(row.academic_year_label ?? ""),
    documentType: row.document_type as AcademicDocumentType,
    storageBucket: "sgi-attachments",
    storagePath: String(row.storage_path),
    fileName: String(row.file_name),
    mimeType,
    fileSizeBytes: Number(row.file_size_bytes ?? 0),
    sha256Digest: String(row.sha256_digest ?? ""),
    reopenCycle: Number(row.reopen_cycle ?? 0),
    submissionVersion: Number(row.submission_version ?? 0),
    approvalRequestId: row.approval_request_id ? String(row.approval_request_id) : null,
    status: row.status === "ARCHIVED" ? "ARCHIVED" : "ACTIVE",
    isCurrent: Boolean(row.is_current),
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    createdAt: String(row.created_at),
  };
}

export interface AcademicStorageClientLike {
  auth: {
    getSession: () => Promise<{
      data: { session: { user: { id: string }; access_token?: string } | null };
    }>;
  };
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        file: File,
        options: { contentType: string; upsert: boolean }
      ) => Promise<{ error: { message: string } | null }>;
      createSignedUrl: (
        path: string,
        expiresIn: number,
        options?: { download?: string | boolean }
      ) => Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
      remove: (paths: string[]) => Promise<{ error: { message: string } | null }>;
    };
  };
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
}

function getClient(override?: AcademicStorageClientLike | SupabaseClient | null): AcademicStorageClientLike {
  const client = override ?? (isSupabaseConfigured() ? getSupabaseClient() : null);
  if (!client) {
    throw new Error("Authenticated Supabase client is required for persistent document storage.");
  }
  return client as AcademicStorageClientLike;
}

/**
 * Validates, uploads to private Storage (`upsert: false`), and atomically registers
 * DB metadata via `register_student_semester_document`. If DB metadata fails after
 * Storage upload, automatically deletes the uncommitted orphan object before failing.
 */
export async function uploadAndRegisterAcademicDocument(params: {
  client?: AcademicStorageClientLike | SupabaseClient | null;
  edgeFetch?: typeof fetch;
  workflowId: string;
  studentId: string;
  rollNo?: string | null;
  semesterNo: number;
  academicYearLabel: string;
  documentType: AcademicDocumentType;
  file: File;
  existingDocuments?: StudentSemesterDocumentRecord[];
}): Promise<StudentSemesterDocumentRecord> {
  const client = getClient(params.client);
  const { data: sess } = await client.auth.getSession();
  const authUid = sess.session?.user?.id;
  if (!authUid) {
    throw new Error("Authenticated session is required to upload academic documents.");
  }
  if (authUid.toLowerCase() !== params.studentId.trim().toLowerCase()) {
    throw new Error("Students may only upload academic documents to their own workflow.");
  }

  const validated = await validateAcademicDocumentFile(params.file);
  const displayFileName = buildAcademicDocumentDisplayFileName({
    rollNo: params.rollNo,
    semesterNo: params.semesterNo,
    documentType: params.documentType,
    extension: validated.extension,
    originalFileName: validated.cleanFileName,
  });

  const duplicateCurrent = (params.existingDocuments ?? []).find(
    (doc) =>
      doc.isCurrent &&
      doc.documentType === params.documentType &&
      doc.sha256Digest.toLowerCase() === validated.sha256Digest.toLowerCase()
  );
  if (duplicateCurrent) {
    throw new Error(
      `Duplicate upload rejected: "${duplicateCurrent.fileName}" with identical contents is already attached.`
    );
  }

  // Live production/staging uploads MUST pass through the trusted Edge validator
  // (`upload-academic-document`), which re-verifies file magic bytes and SHA-256 server-side.
  const accessToken = (sess.session as { access_token?: string } | null)?.access_token;
  if (!params.client || params.edgeFetch) {
    if (!accessToken || (!params.edgeFetch && (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY))) {
      throw new Error("Authenticated Supabase Edge session is required to upload academic documents.");
    }
    const form = new FormData();
    form.set("workflowId", params.workflowId);
    form.set("documentType", params.documentType);
    form.set("clientSha256", validated.sha256Digest);
    form.set("file", params.file, validated.cleanFileName);

    const fetcher = params.edgeFetch ?? fetch;
    const edgeBase = SUPABASE_URL ? SUPABASE_URL.replace(/\/+$/, "") : "https://edge.local";
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
    };
    if (SUPABASE_PUBLISHABLE_KEY) {
      headers.apikey = SUPABASE_PUBLISHABLE_KEY;
    }
    const res = await fetcher(`${edgeBase}/functions/v1/upload-academic-document`, {
      method: "POST",
      headers,
      body: form,
    });
    const body = (await res.json().catch(() => ({}))) as {
      document?: Record<string, any>;
      error?: string;
    };
    if (!res.ok || !body.document) {
      throw new Error(body.error || `Server document validation rejected upload (HTTP ${res.status}).`);
    }
    const rec = body.document;
    const savedMime = String(rec.mime_type ?? validated.mimeType).toLowerCase();
    const normalizedMime: AcademicDocumentMimeType =
      savedMime === "image/jpeg" || savedMime === "image/png" ? savedMime : "application/pdf";
    return {
      id: String(rec.id),
      workflowId: String(rec.workflow_id ?? params.workflowId),
      studentId: params.studentId,
      semesterNo: params.semesterNo,
      academicYearLabel: params.academicYearLabel,
      documentType: (rec.document_type as AcademicDocumentType) ?? params.documentType,
      storageBucket: "sgi-attachments",
      storagePath: String(rec.storage_path),
      fileName: String(rec.file_name ?? validated.cleanFileName),
      mimeType: normalizedMime,
      fileSizeBytes: Number(rec.file_size_bytes ?? validated.sizeBytes),
      sha256Digest: String(rec.sha256_digest ?? validated.sha256Digest),
      reopenCycle: Number(rec.reopen_cycle ?? 0),
      submissionVersion: Number(rec.submission_version ?? 0),
      approvalRequestId: null,
      status: "ACTIVE",
      isCurrent: true,
      archivedAt: null,
      createdAt: String(rec.created_at ?? new Date().toISOString()),
    };
  }

  const storagePath = buildAcademicDocumentStoragePath({
    studentId: params.studentId,
    rollNo: params.rollNo,
    semesterNo: params.semesterNo,
    academicYearLabel: params.academicYearLabel,
    documentType: params.documentType,
    fileExtension: validated.extension,
  });

  const { error: uploadErr } = await client.storage
    .from(ACADEMIC_DOCUMENT_BUCKET)
    .upload(storagePath, params.file, {
      contentType: validated.mimeType,
      upsert: false,
    });

  if (uploadErr) {
    throw new Error(`Private Storage upload failed: ${uploadErr.message}`);
  }

  const { data: registered, error: rpcErr } = await client.rpc(
    "register_student_semester_document",
    {
      p_workflow_id: params.workflowId,
      p_document_type: params.documentType,
      p_storage_path: storagePath,
      p_file_name: displayFileName,
      p_mime_type: validated.mimeType,
      p_file_size_bytes: validated.sizeBytes,
      p_sha256_digest: validated.sha256Digest,
    }
  );

  if (rpcErr || !registered || typeof registered !== "object") {
    // Recovery: remove uncommitted orphaned Storage object when DB metadata registration fails
    let orphanCleaned = false;
    try {
      const { error: rmErr } = await client.storage
        .from(ACADEMIC_DOCUMENT_BUCKET)
        .remove([storagePath]);
      orphanCleaned = !rmErr;
    } catch {
      orphanCleaned = false;
    }

    const baseReason = rpcErr?.message ?? "Metadata registration did not return a saved record.";
    throw new Error(
      orphanCleaned
        ? `Failed to save document metadata (${baseReason}). Temporary upload was cleaned up; please retry.`
        : `Failed to save document metadata (${baseReason}). Orphan cleanup could not complete.`
    );
  }

  const rec = registered as Record<string, any>;
  const savedMime = String(rec.mime_type ?? validated.mimeType).toLowerCase();
  const normalizedMime: AcademicDocumentMimeType =
    savedMime === "image/jpeg" || savedMime === "image/png" ? savedMime : "application/pdf";
  return {
    id: String(rec.id),
    workflowId: String(rec.workflow_id ?? params.workflowId),
    studentId: params.studentId,
    semesterNo: params.semesterNo,
    academicYearLabel: params.academicYearLabel,
    documentType: (rec.document_type as AcademicDocumentType) ?? params.documentType,
    storageBucket: "sgi-attachments",
    storagePath: String(rec.storage_path ?? storagePath),
    fileName: String(rec.file_name ?? displayFileName),
    mimeType: normalizedMime,
    fileSizeBytes: Number(rec.file_size_bytes ?? validated.sizeBytes),
    sha256Digest: String(rec.sha256_digest ?? validated.sha256Digest),
    reopenCycle: Number(rec.reopen_cycle ?? 0),
    submissionVersion: Number(rec.submission_version ?? 0),
    approvalRequestId: null,
    status: "ACTIVE",
    isCurrent: true,
    archivedAt: null,
    createdAt: String(rec.created_at ?? new Date().toISOString()),
  };
}

export const uploadAndRegisterAcademicPdf = uploadAndRegisterAcademicDocument;

export interface SignedAcademicDocumentUrlResult {
  signedUrl: string;
  expiresAtMs: number;
  isExpired: (nowMs?: number) => boolean;
}

/**
 * Generates an authenticated short-lived signed URL for viewing or downloading
 * a private CA Mark Sheet or Result Copy PDF. Never exposes public URLs.
 */
export async function createAcademicDocumentSignedUrl(params: {
  client?: AcademicStorageClientLike | SupabaseClient | null;
  storagePath: string;
  expectedStudentId?: string;
  expectedSemesterNo?: number;
  expiresInSeconds?: number;
  downloadFileName?: string;
}): Promise<SignedAcademicDocumentUrlResult> {
  const normalizedPath = assertValidAcademicStoragePath(params.storagePath, {
    studentId: params.expectedStudentId,
    semesterNo: params.expectedSemesterNo,
  });

  const ttlSeconds = Math.max(
    60,
    Math.min(600, Math.floor(params.expiresInSeconds ?? SHORT_LIVED_SIGNED_URL_SECONDS))
  );
  const client = getClient(params.client);
  const { data: sess } = await client.auth.getSession();
  if (!sess.session?.user?.id) {
    throw new Error("Authenticated session is required to access private academic documents.");
  }

  const cleanDownload = params.downloadFileName?.trim();
  const { data, error } = await client.storage
    .from(ACADEMIC_DOCUMENT_BUCKET)
    .createSignedUrl(
      normalizedPath,
      ttlSeconds,
      cleanDownload ? { download: cleanDownload } : undefined
    );

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || "Unable to issue signed URL for private academic document.");
  }

  const signedUrl = data.signedUrl.trim();
  if (
    signedUrl.toLowerCase().includes("/object/public/") ||
    (!signedUrl.startsWith("https://") &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(signedUrl))
  ) {
    throw new Error("Rejected non-private or insecure Storage URL.");
  }

  const expiresAtMs = Date.now() + ttlSeconds * 1000;
  return {
    signedUrl,
    expiresAtMs,
    isExpired: (nowMs = Date.now()) => nowMs >= expiresAtMs,
  };
}
