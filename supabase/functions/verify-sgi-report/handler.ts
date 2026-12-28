import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

export type PublicVerificationState =
  | "VERIFIED"
  | "INTEGRITY_FAILED"
  | "REVOKED"
  | "PENDING"
  | "INVALID";

const VERIFICATION_ID_RE = /^[a-f0-9]{32}$/i;
const REPORT_NUMBER_RE = /^SGI\/[0-9]{4}-[0-9]{2}\/[A-Z0-9]{2,5}\/[0-9]{5,}$/i;
const MAX_VERIFY_UPLOAD_BYTES = 11 * 1024 * 1024;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildSanitizedPublicPayload(params: {
  status: PublicVerificationState;
  statusLabel: string;
  explanation: string;
  authenticityStatus: string;
  integrityStatus: string;
  row?: Record<string, any> | null;
  uploadedSha256?: string | null;
  originalPdfSignedUrl?: string | null;
  requiresAuthForOriginalPdf?: boolean;
}) {
  const row = params.row;
  const meta = (row?.metadata_snapshot ?? {}) as Record<string, unknown>;
  if (!row) {
    return {
      status: params.status,
      statusLabel: params.statusLabel,
      explanation: params.explanation,
      authenticityStatus: params.authenticityStatus,
      integrityStatus: params.integrityStatus,
      student: null,
      report: null,
      approval: null,
      integrity: {
        verified: false,
        algorithm: "SHA-256",
        storedHashPreview: null,
        uploadedHashPreview: params.uploadedSha256
          ? `${params.uploadedSha256.slice(0, 12)}…${params.uploadedSha256.slice(-8)}`
          : null,
      },
      originalPdfSignedUrl: null,
      requiresAuthForOriginalPdf: false,
    };
  }

  const storedHash = row.pdf_sha256 ? String(row.pdf_sha256) : null;
  return {
    status: params.status,
    statusLabel: params.statusLabel,
    explanation: params.explanation,
    authenticityStatus: params.authenticityStatus,
    integrityStatus: params.integrityStatus,
    student: {
      name: String(meta.studentName ?? "Student"),
      maskedRegNo: String(meta.maskedRegNo ?? "—"),
      department: String(meta.department ?? "—"),
      batchNo: String(meta.batchNo ?? "—"),
    },
    report: {
      reportNumber: String(row.report_number),
      reportType: String(meta.reportTitle ?? row.report_type),
      reportTypeCode: String(row.report_type_code),
      semesterNo: row.semester_no !== null && row.semester_no !== undefined ? Number(row.semester_no) : null,
      academicYear: String(row.academic_year_label),
      reportVersion: Number(row.report_version ?? 1),
      issuedAt: String(row.issued_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      revocationReason: row.revocation_reason ? String(row.revocation_reason) : null,
    },
    approval: {
      approvalStatus: String(row.approval_status),
      mentorId: row.mentor_id ? String(row.mentor_id) : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      sealId: row.seal_id ? String(row.seal_id) : null,
      caoStatus: String(row.cao_status ?? "Not Required"),
      caoApprovedAt: row.cao_approved_at ? String(row.cao_approved_at) : null,
    },
    integrity: {
      verified: params.status === "VERIFIED",
      algorithm: "SHA-256",
      storedHash: storedHash,
      storedHashPreview: storedHash
        ? `${storedHash.slice(0, 12)}…${storedHash.slice(-8)}`
        : null,
      uploadedHash: params.uploadedSha256 ?? null,
      uploadedHashPreview: params.uploadedSha256
        ? `${params.uploadedSha256.slice(0, 12)}…${params.uploadedSha256.slice(-8)}`
        : null,
    },
    originalPdfSignedUrl: params.originalPdfSignedUrl ?? null,
    requiresAuthForOriginalPdf: Boolean(params.requiresAuthForOriginalPdf),
  };
}

export async function handleVerifySgiReport(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    allowedOrigins?: string;
  }
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins ?? "";
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;

  if (req.method !== "GET" && req.method !== "POST") {
    return createReqJsonResponder(req, allowedOriginsRaw)(
      { error: "Method not allowed." },
      405
    );
  }

  const reqJson = createReqJsonResponder(req, allowedOriginsRaw);

  let verificationId = "";
  let reportNumber = "";
  let uploadedBytes: Uint8Array | null = null;

  const url = new URL(req.url);
  verificationId = cleanHeaderText(url.searchParams.get("v") ?? url.searchParams.get("verificationId"));
  reportNumber = cleanHeaderText(url.searchParams.get("reportNumber") ?? url.searchParams.get("r")).toUpperCase();

  if (req.method === "POST") {
    const contentType = (req.headers.get("Content-Type") || "").toLowerCase();
    if (contentType.includes("multipart/form-data")) {
      const contentLengthHeader = req.headers.get("Content-Length");
      if (contentLengthHeader) {
        const len = Number(contentLengthHeader);
        if (Number.isFinite(len) && len > MAX_VERIFY_UPLOAD_BYTES) {
          return reqJson({ error: "Uploaded PDF exceeds maximum verification size (10 MB)." }, 413);
        }
      }
      let fd: FormData;
      try {
        fd = await req.formData();
      } catch {
        return reqJson({ error: "Invalid multipart form payload." }, 400);
      }
      verificationId = cleanHeaderText(fd.get("verificationId") ?? verificationId);
      reportNumber = cleanHeaderText(fd.get("reportNumber") ?? reportNumber).toUpperCase();
      const fileEntry = fd.get("pdf");
      if (fileEntry && typeof fileEntry !== "string") {
        const bytes = new Uint8Array(await fileEntry.arrayBuffer());
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_VERIFY_UPLOAD_BYTES) {
          return reqJson({ error: "Uploaded PDF must be non-empty and under 10 MB." }, 400);
        }
        uploadedBytes = bytes;
      }
    } else {
      try {
        const body = (await req.json()) as Record<string, unknown>;
        verificationId = cleanHeaderText(body.verificationId ?? verificationId);
        reportNumber = cleanHeaderText(body.reportNumber ?? reportNumber).toUpperCase();
      } catch {
        return reqJson({ error: "Invalid JSON verification request." }, 400);
      }
    }
  }

  const uploadedSha256 = uploadedBytes ? await sha256Hex(uploadedBytes) : null;

  const hasValidVid = VERIFICATION_ID_RE.test(verificationId);
  const hasValidRepNo = REPORT_NUMBER_RE.test(reportNumber);
  if (!hasValidVid && !hasValidRepNo) {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "INVALID",
        statusLabel: "INVALID / NOT FOUND",
        explanation:
          "The verification identifier or Report Number is missing or malformed.",
        authenticityStatus: "Not Found",
        integrityStatus: "Not Verified",
        uploadedSha256,
      }),
      200
    );
  }

  let lookupQuery = deps.adminClient
    .from("issued_reports")
    .select(
      "id, verification_id, report_number, report_type, report_type_code, student_id, workflow_id, semester_no, academic_year_label, report_version, pdf_storage_bucket, pdf_storage_path, pdf_sha256, approval_status, mentor_id, approved_at, seal_id, cao_status, cao_approved_at, issued_at, revoked_at, revocation_reason, metadata_snapshot"
    );

  if (hasValidVid) {
    lookupQuery = lookupQuery.eq("verification_id", verificationId.toLowerCase());
  } else {
    lookupQuery = lookupQuery.eq("report_number", reportNumber);
  }

  const { data: row, error: lookupErr } = await lookupQuery.maybeSingle();
  if (lookupErr || !row) {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "INVALID",
        statusLabel: "INVALID / NOT FOUND",
        explanation:
          "No SGI report matching this verification ID or Report Number exists in the institutional registry.",
        authenticityStatus: "Invalid Verification Record",
        integrityStatus: "Unverified",
        uploadedSha256,
      }),
      200
    );
  }

  // Optional authenticated access for original PDF download (Section 6F)
  let originalPdfSignedUrl: string | null = null;
  let viewerAuthorizedForPdf = false;
  const authHeader = req.headers.get("Authorization")?.trim() ?? "";
  if (/^Bearer\s+\S+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const { data: userRes } = await deps.adminClient.auth.getUser(token);
    if (userRes?.user?.id) {
      const { data: callerProf } = await deps.adminClient
        .from("profiles")
        .select("id, role, account_status")
        .eq("id", userRes.user.id)
        .maybeSingle();
      if (callerProf && callerProf.account_status === "Active") {
        if (
          callerProf.role === "admin" ||
          String(row.student_id ?? "").toLowerCase() === callerProf.id.toLowerCase()
        ) {
          viewerAuthorizedForPdf = true;
        } else if (callerProf.role === "mentor" && row.student_id) {
          const { data: stuProf } = await deps.adminClient
            .from("profiles")
            .select("assigned_mentor_id")
            .eq("id", row.student_id)
            .maybeSingle();
          if (
            String(stuProf?.assigned_mentor_id ?? "").toLowerCase() ===
            callerProf.id.toLowerCase()
          ) {
            viewerAuthorizedForPdf = true;
          }
        }
      }
    }
  }

  const signPdfIfAuthorized = async (): Promise<string | null> => {
    if (!viewerAuthorizedForPdf || !row.pdf_storage_path || !deps.adminClient.storage) {
      return null;
    }
    const res = await deps.adminClient.storage
      .from(String(row.pdf_storage_bucket || "sgi-issued-reports"))
      .createSignedUrl(String(row.pdf_storage_path), 300);
    return res?.data?.signedUrl ?? null;
  };

  // Live check: if linked workflow was reopened/invalidated after approval, treat as REVOKED
  let liveRevoked = String(row.approval_status) === "REVOKED";
  if (!liveRevoked && row.workflow_id && String(row.approval_status) === "APPROVED") {
    const { data: wfCheck } = await deps.adminClient
      .from("student_semester_workflows")
      .select("sgi_approved")
      .eq("id", row.workflow_id)
      .maybeSingle();
    if (wfCheck && wfCheck.sgi_approved !== true) {
      liveRevoked = true;
    }
  }

  if (liveRevoked) {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "REVOKED",
        statusLabel: "REVOKED",
        explanation:
          "This report or its underlying mentor approval has been officially revoked and is no longer valid.",
        authenticityStatus: "Revoked Official Document",
        integrityStatus: "Superseded / Revoked",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  // Pending unsealed/unapproved reports must report PENDING before failing on absent stored hash
  const storedHash = row.pdf_sha256 ? String(row.pdf_sha256).toLowerCase() : null;
  if (String(row.approval_status) === "PENDING" && !storedHash) {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "PENDING",
        statusLabel: "PENDING APPROVAL",
        explanation:
          "Required mentor or institutional approval has not been completed yet, or the official PDF seal is still pending.",
        authenticityStatus: "Pending Institutional Approval",
        integrityStatus: uploadedSha256
          ? "Pending Approval (No Sealed Hash Yet)"
          : "Pending Seal & Approval",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  // Server-side SHA-256 verification against stored PDF bytes in private Storage
  let storedFileMatchesHash = false;
  if (storedHash && row.pdf_storage_path && deps.adminClient.storage) {
    const dlRes = await deps.adminClient.storage
      .from(String(row.pdf_storage_bucket || "sgi-issued-reports"))
      .download(String(row.pdf_storage_path));
    if (!dlRes?.error && dlRes?.data) {
      const storedBytes = new Uint8Array(await dlRes.data.arrayBuffer());
      const computedStoredSha256 = await sha256Hex(storedBytes);
      storedFileMatchesHash = computedStoredSha256 === storedHash;
    }
  }

  const uploadProvidedAndMismatch = Boolean(
    uploadedSha256 && (!storedHash || uploadedSha256 !== storedHash)
  );

  if (!storedHash || !storedFileMatchesHash || uploadProvidedAndMismatch) {
    try {
      await deps.adminClient.from("issued_report_audit_logs").insert({
        report_id: row.id,
        actor_role: "public_verifier",
        event_type: "INTEGRITY_FAILED",
        details: {
          stored_matches: storedFileMatchesHash,
          uploaded_checked: Boolean(uploadedSha256),
          uploaded_matches: uploadedSha256 ? uploadedSha256 === storedHash : null,
        },
      });
    } catch {
      // non-fatal audit write
    }

    return reqJson(
      buildSanitizedPublicPayload({
        status: "INTEGRITY_FAILED",
        statusLabel: "INTEGRITY FAILED",
        explanation: uploadProvidedAndMismatch
          ? "The uploaded PDF SHA-256 digest does not match the official sealed SGI report. This file may have been altered."
          : "The stored document integrity check failed against the registered SHA-256 hash.",
        authenticityStatus: "Integrity Mismatch Detected",
        integrityStatus: "Failed (SHA-256 Mismatch)",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  if (String(row.approval_status) === "PENDING") {
    originalPdfSignedUrl = await signPdfIfAuthorized();
    return reqJson(
      buildSanitizedPublicPayload({
        status: "PENDING",
        statusLabel: "PENDING APPROVAL",
        explanation:
          "Required mentor or institutional approval has not been completed yet. This draft/pending report is not verified.",
        authenticityStatus: "Pending Institutional Approval",
        integrityStatus: uploadedSha256
          ? "Uploaded PDF Matches Pending Draft Hash"
          : "Stored Draft Hash Intact (Unapproved)",
        row,
        uploadedSha256,
        originalPdfSignedUrl,
        requiresAuthForOriginalPdf: !viewerAuthorizedForPdf,
      })
    );
  }

  // Verified!
  originalPdfSignedUrl = await signPdfIfAuthorized();
  try {
    await deps.adminClient.from("issued_report_audit_logs").insert({
      report_id: row.id,
      actor_role: "public_verifier",
      event_type: "VERIFICATION_CHECK",
      details: {
        uploaded_checked: Boolean(uploadedSha256),
        integrity_verified: true,
      },
    });
  } catch {
    // non-fatal audit write
  }

  return reqJson(
    buildSanitizedPublicPayload({
      status: "VERIFIED",
      statusLabel: "VERIFIED",
      explanation: uploadedSha256
        ? "Uploaded PDF bytes match the server-stored SHA-256 hash and the approval record is active."
        : "Document record and stored PDF integrity match the active institutional approval.",
      authenticityStatus: "Document Verified",
      integrityStatus: uploadedSha256
        ? "SHA-256 Exact File Match Confirmed"
        : "Server SHA-256 Integrity Confirmed",
      row,
      uploadedSha256,
      originalPdfSignedUrl,
      requiresAuthForOriginalPdf: !viewerAuthorizedForPdf,
    })
  );
}
