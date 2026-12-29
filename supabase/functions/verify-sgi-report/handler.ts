import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  compactPdfMatchToken,
  hasIssuedPdfMagicBytes,
  inspectPdfBytesServer,
  verifySemesterMarksInPdfText,
  type PdfInspectionResult,
} from "../_shared/pdfPrintVerifier.ts";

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
      verificationId: String(row.verification_id),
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
  let pdfInspection: PdfInspectionResult | null = null;

  if (uploadedBytes) {
    if (!hasIssuedPdfMagicBytes(uploadedBytes)) {
      return reqJson(
        buildSanitizedPublicPayload({
          status: "INTEGRITY_FAILED",
          statusLabel: "INTEGRITY FAILED",
          explanation:
            "The uploaded file is not a valid PDF document or contains unsafe content.",
          authenticityStatus: "Invalid PDF Payload",
          integrityStatus: "Failed (Invalid PDF Structure)",
          uploadedSha256,
        }),
        200
      );
    }
    pdfInspection = await inspectPdfBytesServer(uploadedBytes);
    if (!VERIFICATION_ID_RE.test(verificationId) && !REPORT_NUMBER_RE.test(reportNumber)) {
      if (pdfInspection.foundVerificationIds[0]) {
        verificationId = pdfInspection.foundVerificationIds[0];
      } else if (pdfInspection.foundReportNumbers[0]) {
        reportNumber = pdfInspection.foundReportNumbers[0];
      }
    }
  }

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

  // Do not expose generated PDF download URLs on the public verification page
  // (verification applies to user Print-to-PDF documents and server registry integrity).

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

  const meta = (row.metadata_snapshot ?? {}) as Record<string, unknown>;
  const isPrintRecord =
    String(row.pdf_storage_path || "").startsWith("print-record/") ||
    String(meta.verificationMode || "") === "PRINT_PDF";
  const storedHash = row.pdf_sha256 ? String(row.pdf_sha256).toLowerCase() : null;

  if (String(row.approval_status) === "PENDING" && !storedHash && !uploadedBytes) {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "PENDING",
        statusLabel: "PENDING APPROVAL",
        explanation:
          "Required mentor or institutional approval has not been completed yet, or the official seal is still pending.",
        authenticityStatus: "Pending Institutional Approval",
        integrityStatus: "Pending Seal & Approval",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  // Server-side integrity check of stored record or binary PDF
  let storedFileMatchesHash = false;
  if (isPrintRecord) {
    storedFileMatchesHash = Boolean(storedHash);
  } else if (storedHash && row.pdf_storage_path && deps.adminClient.storage) {
    const dlRes = await deps.adminClient.storage
      .from(String(row.pdf_storage_bucket || "sgi-issued-reports"))
      .download(String(row.pdf_storage_path));
    if (!dlRes?.error && dlRes?.data) {
      const storedBytes = new Uint8Array(await dlRes.data.arrayBuffer());
      const computedStoredSha256 = await sha256Hex(storedBytes);
      storedFileMatchesHash = computedStoredSha256 === storedHash;
    }
  }

  let uploadVerifiedMode: "binary" | "print_content" | null = null;
  let uploadFailedPrintCheck = false;
  let printFailureDetail = "";

  if (uploadedBytes) {
    if (storedHash && uploadedSha256 === storedHash && !isPrintRecord) {
      uploadVerifiedMode = "binary";
    } else {
      const ins = pdfInspection ?? (await inspectPdfBytesServer(uploadedBytes));
      const compact = ins.compactText;
      const expectedRepNo = String(row.report_number || "").toUpperCase();
      const expectedVid = String(row.verification_id || "").toLowerCase();

      const hasForeignReportNo = ins.foundReportNumbers.some(
        (num) => num !== expectedRepNo
      );
      const hasForeignVid = ins.foundVerificationIds.some(
        (vid) => vid !== expectedVid
      );

      if (ins.normalizedText.length < 20) {
        uploadFailedPrintCheck = true;
        printFailureDetail = ins.hasTextOperators
          ? "No readable SGI text layer was found inside the uploaded PDF."
          : "This PDF has no searchable text layer (commonly caused by 'Microsoft Print to PDF' or image-only print drivers). Please re-print using your browser's 'Save as PDF' option, or scan the QR code on the report directly.";
      } else if (hasForeignReportNo || hasForeignVid) {
        uploadFailedPrintCheck = true;
        printFailureDetail =
          "The uploaded PDF references a different Report Number or QR verification ID.";
      } else if (!compact.includes(compactPdfMatchToken(expectedRepNo))) {
        uploadFailedPrintCheck = true;
        printFailureDetail =
          "The uploaded PDF does not contain the matching official Report Number.";
      } else if (
        meta.studentName &&
        !compact.includes(compactPdfMatchToken(String(meta.studentName)))
      ) {
        uploadFailedPrintCheck = true;
        printFailureDetail =
          "Student identity inside the uploaded PDF does not match the official record.";
      } else {
        if (row.student_id) {
          const { data: stuProf } = await deps.adminClient
            .from("profiles")
            .select("roll_no, identifier")
            .eq("id", row.student_id)
            .maybeSingle();
          const rollToken = compactPdfMatchToken(
            String(stuProf?.roll_no || stuProf?.identifier || "")
          );
          if (rollToken && !compact.includes(rollToken)) {
            uploadFailedPrintCheck = true;
            printFailureDetail =
              "Student roll/register number inside the uploaded PDF does not match.";
          }
        }

        if (!uploadFailedPrintCheck && String(row.approval_status) === "APPROVED") {
          if (!compact.includes("verified")) {
            uploadFailedPrintCheck = true;
            printFailureDetail =
              "Approval verification status is missing or altered in the uploaded PDF.";
          } else if (
            row.mentor_id &&
            !compact.includes(compactPdfMatchToken(String(row.mentor_id)))
          ) {
            uploadFailedPrintCheck = true;
            printFailureDetail =
              "Mentor ID inside the uploaded PDF does not match the official approval.";
          } else if (
            row.seal_id &&
            !compact.includes(compactPdfMatchToken(String(row.seal_id)))
          ) {
            uploadFailedPrintCheck = true;
            printFailureDetail =
              "Seal ID inside the uploaded PDF does not match the official approval.";
          }
        }

        if (
          !uploadFailedPrintCheck &&
          String(row.approval_status) === "APPROVED" &&
          row.student_id
        ) {
          const repType = String(row.report_type || "");
          if (
            repType === "semester_academic" ||
            repType === "overall_sgi" ||
            repType === "gpa_history" ||
            repType === "attendance" ||
            repType === "cat_performance" ||
            repType === "subject_performance"
          ) {
            const targetSem =
              row.semester_no !== null && row.semester_no !== undefined
                ? Number(row.semester_no)
                : null;

            const needsSubjectRecords =
              repType === "semester_academic" ||
              repType === "cat_performance" ||
              repType === "subject_performance";

            const [acadAllRes, subjAllRes, wfAllRes, ruleRes] = await Promise.all([
              deps.adminClient
                .from("student_academics")
                .select(
                  "semester_no, gpa, cgpa, attendance_pct, academic_score, skills_score, projects_score, activities_score, discipline_score, final_sgi, approval_status, is_current, invalidated_at"
                )
                .eq("student_id", row.student_id),
              needsSubjectRecords
                ? deps.adminClient
                    .from("student_subject_records")
                    .select(
                      "id, workflow_id, semester_no, code, full_name, credits, is_internal, credit_status, cat1_state, cat1_marks, cat2_state, cat2_marks, cat3_state, cat3_marks, final_ca_marks, final_ca_max_marks, grade"
                    )
                    .eq("student_id", row.student_id)
                : Promise.resolve({ data: [], error: null }),
              needsSubjectRecords
                ? deps.adminClient
                    .from("student_semester_workflows")
                    .select(
                      "id, semester_no, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks"
                    )
                    .eq("student_id", row.student_id)
                : Promise.resolve({ data: [], error: null }),
              needsSubjectRecords
                ? deps.adminClient
                    .from("sgi_rule_versions")
                    .select("cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks")
                    .eq("is_active", true)
                    .maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            ]);

            const allAcadRows = (acadAllRes?.data ?? []) as Array<Record<string, any>>;
            const activeAcad =
              targetSem !== null
                ? allAcadRows.find(
                    (a) =>
                      Number(a.semester_no) === targetSem &&
                      a.is_current !== false &&
                      !a.invalidated_at
                  ) ??
                  allAcadRows.find((a) => Number(a.semester_no) === targetSem)
                : undefined;

            if (activeAcad) {
              const requiredScores: string[] = [];
              if (
                (repType === "semester_academic" ||
                  repType === "overall_sgi" ||
                  repType === "gpa_history") &&
                activeAcad.final_sgi !== null &&
                activeAcad.final_sgi !== undefined
              ) {
                requiredScores.push(Number(activeAcad.final_sgi).toFixed(2));
              }
              if (
                repType === "semester_academic" &&
                activeAcad.gpa !== null &&
                activeAcad.gpa !== undefined &&
                Number(activeAcad.gpa) > 0
              ) {
                requiredScores.push(Number(activeAcad.gpa).toFixed(2));
              }
              if (
                repType === "semester_academic" &&
                activeAcad.cgpa !== null &&
                activeAcad.cgpa !== undefined &&
                Number(activeAcad.cgpa) > 0
              ) {
                requiredScores.push(Number(activeAcad.cgpa).toFixed(2));
              }
              if (
                repType === "attendance" &&
                activeAcad.attendance_pct !== null &&
                activeAcad.attendance_pct !== undefined
              ) {
                requiredScores.push(Number(activeAcad.attendance_pct).toFixed(1));
              }
              for (const tok of requiredScores) {
                if (!compact.includes(compactPdfMatchToken(tok))) {
                  uploadFailedPrintCheck = true;
                  printFailureDetail =
                    "Academic metrics inside the uploaded PDF do not match the official approved database values.";
                  break;
                }
              }
            }

            if (
              !uploadFailedPrintCheck &&
              (repType === "semester_academic" ||
                repType === "cat_performance" ||
                repType === "subject_performance" ||
                repType === "overall_sgi" ||
                repType === "gpa_history")
            ) {
              const ruleObj = (ruleRes?.data ?? {}) as Record<string, any>;
              const marksCheck = verifySemesterMarksInPdfText({
                compactText: compact,
                reportType: repType,
                semesterNo: targetSem,
                subjectRows: (subjAllRes?.data ?? []) as Array<Record<string, any>>,
                academicsRows: allAcadRows,
                workflowRows: (wfAllRes?.data ?? []) as Array<Record<string, any>>,
                defaultMax: {
                  cat1Max: Number(ruleObj.cat1_max_marks ?? 50),
                  cat2Max: Number(ruleObj.cat2_max_marks ?? 50),
                  cat3Max: Number(ruleObj.cat3_max_marks ?? 100),
                  caMax: Number(ruleObj.ca_max_marks ?? 100),
                },
              });
              if (!marksCheck.ok) {
                uploadFailedPrintCheck = true;
                printFailureDetail =
                  marksCheck.reason ||
                  "Semester subject marks inside the uploaded PDF do not match the official approved database values.";
              }
            }
          } else if (repType === "sap_report" && row.semester_no !== null && row.semester_no !== undefined) {
            const semTok = compactPdfMatchToken(`Semester ${row.semester_no}`);
            if (!compact.includes("studentactivitypoints") || !compact.includes(semTok)) {
              uploadFailedPrintCheck = true;
              printFailureDetail =
                "SAP report details inside the uploaded PDF do not match the registered semester.";
            }
          }
        }
      }

      if (!uploadFailedPrintCheck) {
        uploadVerifiedMode = "print_content";
      }
    }
  }

  if (
    uploadFailedPrintCheck ||
    (!uploadedBytes && (!storedHash || !storedFileMatchesHash))
  ) {
    try {
      await deps.adminClient.from("issued_report_audit_logs").insert({
        report_id: row.id,
        actor_role: "public_verifier",
        event_type: "INTEGRITY_FAILED",
        details: {
          stored_matches: storedFileMatchesHash,
          uploaded_checked: Boolean(uploadedSha256),
          uploaded_mode: uploadVerifiedMode,
          reason: printFailureDetail || "hash_mismatch",
        },
      });
    } catch {
      // non-fatal audit write
    }

    return reqJson(
      buildSanitizedPublicPayload({
        status: "INTEGRITY_FAILED",
        statusLabel: "INTEGRITY FAILED",
        explanation: uploadedBytes
          ? printFailureDetail ||
            "The uploaded PDF does not match the official SGI report record. Ensure you uploaded an unmodified PDF saved via the Print option."
          : "The stored document integrity check failed against the registered SHA-256 hash.",
        authenticityStatus: "Integrity Mismatch Detected",
        integrityStatus: uploadedBytes
          ? "Failed (Content / Seal Mismatch)"
          : "Failed (SHA-256 Mismatch)",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  if (String(row.approval_status) === "PENDING") {
    return reqJson(
      buildSanitizedPublicPayload({
        status: "PENDING",
        statusLabel: "PENDING APPROVAL",
        explanation:
          "Required mentor or institutional approval has not been completed yet. This pending report is not yet verified.",
        authenticityStatus: "Pending Institutional Approval",
        integrityStatus: uploadedBytes
          ? "Printed Draft Matches Pending Record (Unapproved)"
          : "Pending Institutional Approval",
        row,
        uploadedSha256,
        originalPdfSignedUrl: null,
        requiresAuthForOriginalPdf: false,
      })
    );
  }

  // Verified!
  try {
    await deps.adminClient.from("issued_report_audit_logs").insert({
      report_id: row.id,
      actor_role: "public_verifier",
      event_type: "VERIFICATION_CHECK",
      details: {
        uploaded_checked: Boolean(uploadedSha256),
        verification_mode: uploadVerifiedMode ?? (isPrintRecord ? "print_record" : "stored_hash"),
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
      explanation: uploadedBytes
        ? uploadVerifiedMode === "binary"
          ? "Uploaded PDF bytes match the server-stored SHA-256 hash and the approval record is active."
          : "Uploaded printed PDF matches the registered Report Number, student identity, approval seal, and official academic record."
        : "Document record and approval integrity match the active institutional registry.",
      authenticityStatus: "Document Verified",
      integrityStatus: uploadedBytes
        ? uploadVerifiedMode === "binary"
          ? "SHA-256 Exact File Match Confirmed"
          : "Printed PDF Verified Against Institutional Record"
        : isPrintRecord
          ? "Server Record & Approval Integrity Confirmed"
          : "Server SHA-256 Integrity Confirmed",
      row,
      uploadedSha256,
      originalPdfSignedUrl: null,
      requiresAuthForOriginalPdf: false,
    })
  );
}
