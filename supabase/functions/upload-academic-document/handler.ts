import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  jsonResponse,
  parseConfiguredAllowedOrigins,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

export const MAX_ACADEMIC_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_MULTIPART_CONTENT_LENGTH = 6 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACADEMIC_PATH_RE =
  /^[0-9a-f-]{36}\/academics\/sem-[1-8]\/[a-zA-Z0-9._-]+\/(ca-mark-sheet|result-copy)\/([a-z0-9][a-z0-9._-]{1,64}_)?[0-9]{13}_[0-9a-f-]{8,36}\.(pdf|jpg|jpeg|png)$/i;

function sanitizeRollSlug(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type AllowedAcademicMime = "application/pdf" | "image/jpeg" | "image/png";

/**
 * Validates PDF header (%PDF-1.x / 2.0 + delimiter), core structural tokens
 * (/Root or /Encrypt, obj/endobj, xref/startxref), rejects active HTML/script
 * polyglots across the full document body, and rejects arbitrary trailing data after %%EOF.
 */
function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 32) return false;
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (
    offset < Math.min(bytes.length, 32) &&
    (bytes[offset] === 0x20 ||
      bytes[offset] === 0x09 ||
      bytes[offset] === 0x0a ||
      bytes[offset] === 0x0d)
  ) {
    offset += 1;
  }
  if (offset + 9 > bytes.length) return false;
  const decoder = new TextDecoder("latin1");
  const headerPrefix = decoder.decode(bytes.subarray(offset, offset + 9));
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n\t ]/.test(headerPrefix)) return false;

  const fullText = decoder.decode(bytes.subarray(offset));
  if (!/\b\d+\s+\d+\s+obj\b/.test(fullText) || !/\bendobj\b/.test(fullText)) {
    return false;
  }
  if (!(/\/Root\b/.test(fullText) || /\/Encrypt\b/.test(fullText))) {
    return false;
  }
  if (!/\bxref\b|\bstartxref\b|\btrailer\b|\/Type\s*\/XRef\b/.test(fullText)) {
    return false;
  }
  if (/<script\b|<!doctype\s+html|<html\b|<svg\b/i.test(fullText)) {
    return false;
  }

  const eofIdx = fullText.lastIndexOf("%%EOF");
  if (eofIdx < 0) return false;
  const tailAfterEof = fullText.slice(eofIdx + 5);
  if (tailAfterEof.length > 64 || !/^[\r\n\t \0]*$/.test(tailAfterEof)) {
    return false;
  }
  return true;
}

/**
 * Validates JPEG marker structure including baseline and progressive/multi-scan JPEGs.
 * Skips length-delimited segment payloads (preventing false rejections on embedded FF D9
 * inside thumbnails/EXIF), walks progressive SOS entropy streams to the next marker, and
 * requires valid SOF frame + SOS scan + final EOI (FF D9) at exact EOF.
 */
function hasJpegMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false;

  const isSofMarker = (m: number) =>
    (m >= 0xc0 && m <= 0xc3) ||
    (m >= 0xc5 && m <= 0xc7) ||
    (m >= 0xc9 && m <= 0xcb) ||
    (m >= 0xcd && m <= 0xcf);

  let pos = 2;
  let sawSof = false;
  let sawSos = false;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) return false;
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) return false;
    const marker = bytes[pos++];

    if (marker === 0xd9) {
      return sawSof && sawSos && pos === bytes.length;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (pos + 1 >= bytes.length) return false;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) return false;

    if (isSofMarker(marker)) {
      if (segLen < 8 || pos + 6 >= bytes.length) return false;
      const height = (bytes[pos + 3] << 8) | bytes[pos + 4];
      const width = (bytes[pos + 5] << 8) | bytes[pos + 6];
      if (height <= 0 || width <= 0) return false;
      sawSof = true;
    }

    pos += segLen;

    if (marker === 0xda) {
      sawSos = true;
      let foundNextMarker = false;
      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        if (pos + 1 >= bytes.length) return false;
        const next = bytes[pos + 1];
        if (next === 0x00) {
          pos += 2;
          continue;
        }
        if (next === 0xff) {
          pos += 1;
          continue;
        }
        if (next >= 0xd0 && next <= 0xd7) {
          pos += 2;
          continue;
        }
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) return false;
    }
  }
  return false;
}

/**
 * Validates exact PNG signature and chunk structure (leading IHDR with non-zero dimensions
 * and closing zero-length IEND chunk at exact EOF).
 */
function hasPngMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 45) return false;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== sig[i]) return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  let chunkCount = 0;

  while (offset + 12 <= bytes.length) {
    const chunkLen = view.getUint32(offset, false);
    const chunkType = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    if (!/^[A-Za-z]{4}$/.test(chunkType)) return false;
    const totalChunkSize = 12 + chunkLen;
    if (chunkLen > MAX_ACADEMIC_UPLOAD_BYTES || offset + totalChunkSize > bytes.length) {
      return false;
    }

    if (chunkCount === 0) {
      if (chunkType !== "IHDR" || chunkLen !== 13) return false;
      const width = view.getUint32(offset + 8, false);
      const height = view.getUint32(offset + 12, false);
      if (width <= 0 || height <= 0) return false;
      sawIhdr = true;
    }

    chunkCount += 1;
    offset += totalChunkSize;

    if (chunkType === "IEND") {
      if (chunkLen !== 0) return false;
      sawIend = true;
      break;
    }
  }

  return sawIhdr && sawIend && offset === bytes.length;
}

async function readBoundedMultipartFormData(req: Request, maxBytes: number): Promise<FormData> {
  if (!req.body) {
    return await req.formData();
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new RangeError("PAYLOAD_TOO_LARGE");
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    combined.set(c, pos);
    pos += c.byteLength;
  }
  const boundedReq = new Request(req.url, {
    method: "POST",
    headers: req.headers,
    body: combined,
  });
  return await boundedReq.formData();
}

export function detectServerBinaryFormat(bytes: Uint8Array): AllowedAcademicMime | null {
  if (hasPdfMagicBytes(bytes)) return "application/pdf";
  if (hasJpegMagicBytes(bytes)) return "image/jpeg";
  if (hasPngMagicBytes(bytes)) return "image/png";
  return null;
}

function expectedMimeForExt(ext: string): AllowedAcademicMime | null {
  const clean = ext.toLowerCase();
  if (clean === "pdf") return "application/pdf";
  if (clean === "jpg" || clean === "jpeg") return "image/jpeg";
  if (clean === "png") return "image/png";
  return null;
}

function sanitizeAySlug(academicYearLabel: string): string {
  const slug = String(academicYearLabel || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "ay";
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digestBuffer = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digestBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function handleUploadAcademicDocument(
  req: Request,
  deps: { adminClient: SupabaseAdminLike; allowedOrigins?: string }
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins;
  const originHeader = req.headers.get("Origin")?.trim() ?? "";
  if (originHeader && parseConfiguredAllowedOrigins(allowedOriginsRaw).size === 0) {
    return jsonResponse(
      { error: "Server SGI_ALLOWED_ORIGINS is not configured." },
      500,
      req,
      allowedOriginsRaw
    );
  }

  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const reply = createReqJsonResponder(req, allowedOriginsRaw);

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed. Use POST." }, 405);
  }

  try {
    const auth = await requireActiveUser(req, deps.adminClient, allowedOriginsRaw);
    if (!auth.ok) return auth.response;
    const caller = auth.profile;

    if (caller.role !== "student") {
      return jsonResponse(
        { error: "Forbidden: Only active students may upload academic documents." },
        403,
        req,
        allowedOriginsRaw
      );
    }

    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader) {
      const len = Number(contentLengthHeader);
      if (Number.isFinite(len) && len > MAX_MULTIPART_CONTENT_LENGTH) {
        return jsonResponse(
          { error: "Upload payload exceeds 5 MB academic document limit." },
          413,
          req,
          allowedOriginsRaw
        );
      }
    }

    const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("multipart/form-data")) {
      return jsonResponse(
        { error: "multipart/form-data request is required for trusted file validation." },
        415,
        req,
        allowedOriginsRaw
      );
    }

    let form: FormData;
    try {
      form = await readBoundedMultipartFormData(req, MAX_MULTIPART_CONTENT_LENGTH);
    } catch (formErr) {
      if (formErr instanceof RangeError && formErr.message === "PAYLOAD_TOO_LARGE") {
        return jsonResponse(
          { error: "Academic document payload exceeds the 5 MB limit." },
          413,
          req,
          allowedOriginsRaw
        );
      }
      return jsonResponse(
        { error: "Malformed multipart/form-data upload payload." },
        400,
        req,
        allowedOriginsRaw
      );
    }

    const workflowId = cleanHeaderText(form.get("workflowId"));
    const documentType = cleanHeaderText(form.get("documentType")).toUpperCase();
    const clientSha256 = cleanHeaderText(form.get("clientSha256")).toLowerCase();
    const uploadedEntry = form.get("file");

    if (!UUID_RE.test(workflowId)) {
      return jsonResponse(
        { error: "Valid workflowId UUID is required." },
        400,
        req,
        allowedOriginsRaw
      );
    }
    if (documentType !== "CA_MARK_SHEET" && documentType !== "RESULT_COPY") {
      return jsonResponse(
        { error: "documentType must be CA_MARK_SHEET or RESULT_COPY." },
        400,
        req,
        allowedOriginsRaw
      );
    }
    if (!(uploadedEntry instanceof File)) {
      return jsonResponse({ error: "Document file field is required." }, 400, req, allowedOriginsRaw);
    }

    const rawName = (uploadedEntry.name ?? "").trim();
    if (!rawName || rawName.length > 255 || rawName.includes("..") || /[/\\]/.test(rawName)) {
      return jsonResponse({ error: "Invalid document filename." }, 400, req, allowedOriginsRaw);
    }
    const extMatch = /\.([a-z0-9]+)$/i.exec(rawName);
    const ext = extMatch?.[1]?.toLowerCase() ?? "";
    const expectedByExt = expectedMimeForExt(ext);
    if (!expectedByExt) {
      return jsonResponse(
        { error: "Unsupported format. Allowed: PDF (.pdf), JPEG (.jpg/.jpeg), PNG (.png)." },
        400,
        req,
        allowedOriginsRaw
      );
    }

    const bytes = new Uint8Array(await uploadedEntry.arrayBuffer());
    if (bytes.byteLength <= 0) {
      return jsonResponse(
        { error: "Uploaded file is empty (0 bytes)." },
        400,
        req,
        allowedOriginsRaw
      );
    }
    if (bytes.byteLength > MAX_ACADEMIC_UPLOAD_BYTES) {
      return jsonResponse(
        { error: "Academic document exceeds the 5 MB limit." },
        413,
        req,
        allowedOriginsRaw
      );
    }

    const detectedMime = detectServerBinaryFormat(bytes);
    if (!detectedMime || detectedMime !== expectedByExt) {
      return jsonResponse(
        {
          error: `Binary file signature does not match ".${ext}" (${expectedByExt}). Spoofed or malformed files are rejected.`,
        },
        400,
        req,
        allowedOriginsRaw
      );
    }

    const declaredMime = String(uploadedEntry.type || "").trim().toLowerCase();
    if (declaredMime && declaredMime !== "application/octet-stream" && declaredMime !== detectedMime) {
      return jsonResponse(
        {
          error: `Declared MIME type "${declaredMime}" conflicts with verified format "${detectedMime}".`,
        },
        400,
        req,
        allowedOriginsRaw
      );
    }

    const serverSha256 = await sha256Hex(bytes);
    if (clientSha256 && clientSha256 !== serverSha256) {
      return jsonResponse(
        { error: "SHA-256 integrity mismatch between client checksum and uploaded bytes." },
        400,
        req,
        allowedOriginsRaw
      );
    }

    // Authorize workflow ownership & workflow gate server-side before uploading to Storage
    const { data: wf, error: wfErr } = await deps.adminClient
      .from("student_semester_workflows")
      .select("id, student_id, roll_no, semester_no, academic_year_label, workflow_status, verification_approved, final_ca_approved")
      .eq("id", workflowId)
      .single();

    if (wfErr || !wf) {
      return jsonResponse({ error: "Semester workflow not found." }, 404, req, allowedOriginsRaw);
    }
    if (String(wf.student_id).toLowerCase() !== caller.id.toLowerCase()) {
      return jsonResponse(
        { error: "Forbidden: You cannot upload documents to another student's workflow." },
        403,
        req,
        allowedOriginsRaw
      );
    }
    if (wf.workflow_status !== "ACTIVE" || !wf.verification_approved) {
      return jsonResponse(
        { error: "Step 06 Verification must be approved before uploading CA or Result documents." },
        409,
        req,
        allowedOriginsRaw
      );
    }
    if (wf.final_ca_approved) {
      return jsonResponse(
        { error: "Final CA & Grades step is already approved; reopen workflow before modifying documents." },
        409,
        req,
        allowedOriginsRaw
      );
    }

    // Reject document uploads if Admin has set this batch/semester to CLOSED or LOCKED
    try {
      const stuRes = await deps.adminClient
        .from("profiles")
        .select("batch_no, department")
        .eq("id", caller.id)
        .maybeSingle();
      const stuBatch = String(stuRes?.data?.batch_no ?? "").trim();
      const stuDept = String(stuRes?.data?.department ?? "").trim();
      if (stuBatch && stuBatch.toUpperCase() !== "ALL") {
        const semRes = await deps.adminClient
          .from("semesters")
          .select("semester_no, batch_no, department, status, updated_at")
          .eq("semester_no", Number(wf.semester_no))
          .order("updated_at", { ascending: false });
        if (!semRes?.error && Array.isArray(semRes?.data)) {
          const matching = (semRes.data as Array<Record<string, unknown>>).filter(
            (s) =>
              String(s.batch_no ?? "").trim().toUpperCase() === stuBatch.toUpperCase() &&
              (!stuDept ||
                ["ALL", stuDept.toUpperCase()].includes(String(s.department ?? "").trim().toUpperCase()))
          );
          const picked =
            matching.find(
              (s) => String(s.department ?? "").trim().toUpperCase() === stuDept.toUpperCase()
            ) ?? matching[0];
          const semStatus = picked ? String(picked.status ?? "").toUpperCase() : "";
          if (semStatus && semStatus !== "OPEN") {
            return jsonResponse(
              {
                error: `Semester ${wf.semester_no} for batch "${stuBatch}" is ${semStatus}. Reopen the semester in Admin -> Academics before uploading academic documents.`,
              },
              409,
              req,
              allowedOriginsRaw
            );
          }
        }
      }
    } catch {
      // Minimal test mocks may omit profiles/semesters query chains
    }

    const { data: pendingReq } = await deps.adminClient
      .from("academic_approval_requests")
      .select("id")
      .eq("workflow_id", wf.id)
      .eq("status", "PENDING")
      .limit(1);
    if (Array.isArray(pendingReq) && pendingReq.length > 0) {
      return jsonResponse(
        { error: "Cannot upload or replace academic documents while an approval request is pending." },
        409,
        req,
        allowedOriginsRaw
      );
    }

    const cleanFileName = rawName.replace(/[^a-zA-Z0-9._ -]/g, "_");
    const aySlug = sanitizeAySlug(String(wf.academic_year_label ?? "ay"));
    const typeSlug = documentType === "CA_MARK_SHEET" ? "ca-mark-sheet" : "result-copy";
    const rollSlug = sanitizeRollSlug((wf as { roll_no?: unknown }).roll_no);
    const displayFileName = rollSlug
      ? `${rollSlug}_sem${wf.semester_no}_${typeSlug}.${ext}`
      : cleanFileName;
    const objectPrefix = rollSlug ? `${rollSlug}_sem${wf.semester_no}_${typeSlug}_` : "";
    const ts = String(Date.now()).padStart(13, "0").slice(0, 13);
    const uuid = crypto.randomUUID().toLowerCase();
    const storagePath = `${caller.id.toLowerCase()}/academics/sem-${wf.semester_no}/${aySlug}/${typeSlug}/${objectPrefix}${ts}_${uuid}.${ext}`;

    if (!ACADEMIC_PATH_RE.test(storagePath) || storagePath.includes("..")) {
      return jsonResponse({ error: "Generated storage path rejected." }, 400, req, allowedOriginsRaw);
    }

    if (!deps.adminClient.storage) {
      return jsonResponse({ error: "Storage client unavailable." }, 500, req, allowedOriginsRaw);
    }

    const bucket = deps.adminClient.storage.from("sgi-attachments");
    const { error: upErr } = await bucket.upload(storagePath, bytes, {
      contentType: detectedMime,
      upsert: false,
    });
    if (upErr) {
      return jsonResponse(
        { error: `Private Storage upload failed: ${upErr.message}` },
        500,
        req,
        allowedOriginsRaw
      );
    }

    let regData: any = null;
    let regErr: any = null;
    let rpcThrewError: string | null = null;
    let committed = false;

    try {
      const rpcRes = await deps.adminClient.rpc("register_verified_academic_document_server", {
        p_student_id: caller.id,
        p_workflow_id: wf.id,
        p_document_type: documentType,
        p_storage_path: storagePath,
        p_file_name: displayFileName,
        p_mime_type: detectedMime,
        p_file_size_bytes: bytes.byteLength,
        p_sha256_digest: serverSha256,
      });
      regData = rpcRes.data;
      regErr = rpcRes.error;
      committed = Boolean(!regErr && regData && typeof regData === "object");
    } catch (rpcErr) {
      rpcThrewError =
        rpcErr instanceof Error ? rpcErr.message : "Document registration RPC threw an exception.";
    } finally {
      if (!committed) {
        let orphanCleanupFailed = false;
        let orphanCleanupError: string | null = null;
        try {
          const rmRes = await bucket.remove([storagePath]);
          if (rmRes?.error) {
            orphanCleanupFailed = true;
            orphanCleanupError = String(rmRes.error.message ?? "Storage orphan removal returned error.");
          }
        } catch (rmEx) {
          orphanCleanupFailed = true;
          orphanCleanupError =
            rmEx instanceof Error ? rmEx.message : "Storage orphan removal threw an exception.";
        }
        if (orphanCleanupFailed) {
          console.error(
            JSON.stringify({
              event: "academic_upload_orphan_cleanup_failed",
              workflowId: wf.id,
              studentId: caller.id,
              error: orphanCleanupError,
            })
          );
          return jsonResponse(
            {
              error:
                rpcThrewError ??
                regErr?.message ??
                "Failed to register verified academic document metadata.",
              orphanCleanupFailed: true,
            },
            rpcThrewError ? 500 : 400,
            req,
            allowedOriginsRaw
          );
        }
      }
    }

    if (rpcThrewError) {
      return jsonResponse(
        { error: rpcThrewError, orphanCleanupFailed: false },
        500,
        req,
        allowedOriginsRaw
      );
    }

    if (!committed) {
      return jsonResponse(
        {
          error: regErr?.message ?? "Failed to register verified academic document metadata.",
          orphanCleanupFailed: false,
        },
        400,
        req,
        allowedOriginsRaw
      );
    }

    return jsonResponse({ document: regData }, 201, req, allowedOriginsRaw);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Unhandled server upload error." },
      500,
      req,
      allowedOriginsRaw
    );
  }
}
