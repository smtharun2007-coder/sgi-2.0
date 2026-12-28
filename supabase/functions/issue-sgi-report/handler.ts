import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  jsonResponse,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import { hasIssuedPdfMagicBytes } from "../_shared/pdfPrintVerifier.ts";

export { hasIssuedPdfMagicBytes };

export const MAX_ISSUED_PDF_BYTES = 10 * 1024 * 1024;
const MAX_MULTIPART_CONTENT_LENGTH = 11 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REPORT_TITLES: Record<string, string> = {
  semester_academic: "Semester-Wise Performance Report",
  overall_sgi: "Overall SGI Report",
  subject_performance: "All Subject Performance Report",
  gpa_history: "GPA & CGPA History Report",
  cat_performance: "CAT Performance Report",
  attendance: "Semester Attendance Report",
  leap_participation: "LEAP Participation Report",
  sap_report: "SAP Activity Points Report",
  admin_report: "Institutional SGI Report",
};

export function maskRegisterNumber(raw: unknown): string {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned || cleaned === "—" || cleaned.toLowerCase() === "not assigned") {
    return "—";
  }
  if (cleaned.length <= 4) return "••••";
  return `${cleaned.slice(0, 2)}${"•".repeat(Math.max(4, cleaned.length - 4))}${cleaned.slice(-2)}`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function formatAyCode(rawAy: string): string {
  const m = /((?:19|20)\d{2})\s*[-–/]\s*((?:19|20)?\d{2})/.exec(rawAy.trim());
  if (m) return `${m[1]}-${m[2].slice(-2)}`;
  const yr = new Date().getUTCFullYear();
  return `${yr}-${String(yr + 1).slice(-2)}`;
}

async function resolveAuthoritativeReportState(params: {
  adminClient: SupabaseAdminLike;
  studentId: string | null;
  reportType: string;
  semesterNo: number | null;
  academicYearLabel: string;
}): Promise<{
  workflowId: string | null;
  approvalStatus: "APPROVED" | "PENDING";
  mentorId: string | null;
  approvedAt: string | null;
  sealId: string | null;
  caoStatus: "Not Required" | "Pending Approval" | "Approved";
  caoApprovedAt: string | null;
  resolvedAyLabel: string;
  resolvedSemNo: number | null;
  sourceFingerprint: string;
  safeMetadata: Record<string, unknown>;
}> {
  const { adminClient, studentId, reportType, semesterNo, academicYearLabel } = params;

  if (!studentId) {
    return {
      workflowId: null,
      approvalStatus: reportType === "admin_report" ? "APPROVED" : "PENDING",
      mentorId: "INSTITUTIONAL",
      approvedAt: reportType === "admin_report" ? new Date().toISOString() : null,
      sealId: reportType === "admin_report" ? "SGI-INST-VERIFIED" : null,
      caoStatus: "Not Required",
      caoApprovedAt: null,
      resolvedAyLabel: academicYearLabel,
      resolvedSemNo: semesterNo,
      sourceFingerprint: `inst:${reportType}:${semesterNo ?? "all"}:${academicYearLabel}`,
      safeMetadata: {
        studentName: "Institutional Cohort",
        maskedRegNo: "—",
        department: "All Departments",
        batchNo: "Institutional",
        reportTitle: REPORT_TITLES[reportType] ?? "Institutional Report",
        semesterNo,
        academicYear: academicYearLabel,
      },
    };
  }

  const { data: stuProf, error: profErr } = await adminClient
    .from("profiles")
    .select(
      "id, name, identifier, roll_no, reg_no, department, batch_no, academic_years, assigned_mentor_id, assigned_mentor_code"
    )
    .eq("id", studentId)
    .single();
  if (profErr || !stuProf) {
    throw new Error("Target student profile not found.");
  }

  let mentorCode: string | null = stuProf.assigned_mentor_code
    ? String(stuProf.assigned_mentor_code).trim()
    : null;
  if (stuProf.assigned_mentor_id) {
    const { data: mProf } = await adminClient
      .from("profiles")
      .select("identifier, mentor_code")
      .eq("id", stuProf.assigned_mentor_id)
      .maybeSingle();
    if (mProf) {
      mentorCode =
        (typeof mProf.mentor_code === "string" && mProf.mentor_code.trim()) ||
        (typeof mProf.identifier === "string" && mProf.identifier.trim()) ||
        mentorCode;
    }
  }

  const [wfRes, acadRes] = await Promise.all([
    adminClient
      .from("student_semester_workflows")
      .select(
        "id, semester_no, academic_year_label, workflow_status, sgi_approved, final_ca_approved, sgi_snapshot_hash, finalized_at, updated_at, reopened_count, assigned_mentor_code"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: true }),
    adminClient
      .from("student_academics")
      .select(
        "semester_no, academic_year_label, approval_status, projects_approval_status, is_current, invalidated_at, final_sgi, updated_at"
      )
      .eq("student_id", studentId)
      .order("semester_no", { ascending: true }),
  ]);

  if (wfRes.error) {
    throw new Error(`Unable to query semester workflow state: ${wfRes.error.message ?? "database error"}`);
  }
  if (acadRes.error) {
    throw new Error(`Unable to query academic approval state: ${acadRes.error.message ?? "database error"}`);
  }

  const wfs = ((wfRes?.data ?? []) as Array<Record<string, any>>).sort(
    (a, b) => Number(a.semester_no ?? 0) - Number(b.semester_no ?? 0)
  );
  const acads = (acadRes?.data ?? []) as Array<Record<string, any>>;

  const isSemVerified = (wf: Record<string, any> | undefined, acad: Record<string, any> | undefined) => {
    if (!wf || wf.sgi_approved !== true) return false;
    if (!acad) return false;
    return (
      String(acad.approval_status ?? "").toUpperCase() === "VERIFIED" &&
      acad.is_current !== false &&
      !acad.invalidated_at &&
      acad.final_sgi !== null &&
      acad.final_sgi !== undefined
    );
  };

  const cumulativeTypes = new Set([
    "overall_sgi",
    "subject_performance",
    "gpa_history",
    "leap_participation",
  ]);
  const findCurrentAcad = (semNo: number) =>
    acads.find(
      (a) =>
        Number(a.semester_no) === semNo &&
        a.is_current !== false &&
        !a.invalidated_at
    ) ?? acads.find((a) => Number(a.semester_no) === semNo);

  let targetWf: Record<string, any> | undefined;
  let targetAcad: Record<string, any> | undefined;
  let approvalStatus: "APPROVED" | "PENDING" = "PENDING";
  let approvedAt: string | null = null;
  let sealId: string | null = null;
  let resolvedSemNo = semesterNo;
  let resolvedAyLabel = academicYearLabel;

  if (reportType === "sap_report") {
    const targetSem = semesterNo ?? 1;
    const stuBatch = String(stuProf.batch_no ?? "").trim();
    const stuDept = String(stuProf.department ?? "").trim();
    const [sapSubsRes, semCfgRes] = await Promise.all([
      adminClient
        .from("sap_submissions")
        .select("id, status, reviewed_at, created_at")
        .eq("student_id", studentId)
        .eq("semester_no", targetSem)
        .eq("status", "APPROVED")
        .order("reviewed_at", { ascending: false })
        .limit(1),
      stuBatch
        ? adminClient
            .from("semesters")
            .select("id, status, academic_year_label, end_date, department")
            .eq("semester_no", targetSem)
            .eq("batch_no", stuBatch)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (sapSubsRes.error) {
      throw new Error(`Unable to query SAP approvals: ${sapSubsRes.error.message ?? "database error"}`);
    }

    const sapSubs = (sapSubsRes.data ?? []) as Array<Record<string, any>>;
    const semConfigs = ((semCfgRes?.data ?? []) as Array<Record<string, any>>).filter(
      (cfg) =>
        !stuDept ||
        ["ALL", stuDept.toUpperCase()].includes(String(cfg.department ?? "").trim().toUpperCase())
    );
    const finalizedSemCfg = semConfigs.find(
      (cfg) => String(cfg.status ?? "").toUpperCase() === "FINALIZED"
    );
    if (finalizedSemCfg?.academic_year_label) {
      resolvedAyLabel = String(finalizedSemCfg.academic_year_label);
    } else if (semConfigs[0]?.academic_year_label) {
      resolvedAyLabel = String(semConfigs[0].academic_year_label);
    }

    const sapApproved = Boolean(finalizedSemCfg) || sapSubs.length > 0;
    approvalStatus = sapApproved ? "APPROVED" : "PENDING";
    approvedAt = sapApproved
      ? String(
          sapSubs[0]?.reviewed_at ??
            sapSubs[0]?.created_at ??
            finalizedSemCfg?.end_date ??
            new Date().toISOString()
        )
      : null;
    sealId = sapApproved ? `SGI-SAP-S${targetSem}` : null;
  } else if (cumulativeTypes.has(reportType)) {
    const verifiedPairs = wfs
      .map((w) => ({
        wf: w,
        acad: findCurrentAcad(Number(w.semester_no)),
      }))
      .filter((pair) => isSemVerified(pair.wf, pair.acad));
    const latestVerified = verifiedPairs[verifiedPairs.length - 1];
    if (latestVerified) {
      targetWf = latestVerified.wf;
      targetAcad = latestVerified.acad;
      approvalStatus = "APPROVED";
      resolvedSemNo = Number(targetWf.semester_no);
      resolvedAyLabel = String(targetWf.academic_year_label || academicYearLabel);
    }
  } else {
    targetWf = wfs.find((w) => Number(w.semester_no) === Number(semesterNo ?? 0));
    targetAcad = findCurrentAcad(Number(semesterNo ?? 0));
    if (targetWf?.academic_year_label) {
      resolvedAyLabel = String(targetWf.academic_year_label);
    }
    if (isSemVerified(targetWf, targetAcad)) {
      approvalStatus = "APPROVED";
    }
  }

  if (approvalStatus === "APPROVED" && targetWf) {
    let reqReviewedAt: string | null = null;
    const { data: approvedReq } = await adminClient
      .from("academic_approval_requests")
      .select("reviewed_at")
      .eq("workflow_id", targetWf.id)
      .eq("status", "APPROVED")
      .eq("approval_type", "SGI_CALCULATION")
      .order("reviewed_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (approvedReq?.reviewed_at) reqReviewedAt = String(approvedReq.reviewed_at);

    approvedAt =
      (targetWf.finalized_at && String(targetWf.finalized_at)) ||
      reqReviewedAt ||
      (targetAcad?.updated_at && String(targetAcad.updated_at)) ||
      new Date().toISOString();
    sealId = targetWf.sgi_snapshot_hash
      ? String(targetWf.sgi_snapshot_hash).slice(0, 12).toUpperCase()
      : `SGI-SEM${targetWf.semester_no}-VERIFIED`;
    mentorCode =
      (targetWf.assigned_mentor_code && String(targetWf.assigned_mentor_code).trim()) ||
      mentorCode;
  }

  const resolvedMentorId = mentorCode || "Assigned Mentor";
  const fpSource = [
    studentId,
    reportType,
    resolvedSemNo ?? 0,
    formatAyCode(resolvedAyLabel),
    approvalStatus,
    resolvedMentorId,
    approvedAt ?? "",
    sealId ?? "",
    targetWf?.reopened_count ?? 0,
  ].join("|");

  return {
    workflowId: targetWf?.id ? String(targetWf.id) : null,
    approvalStatus,
    mentorId: resolvedMentorId,
    approvedAt,
    sealId,
    caoStatus: "Not Required",
    caoApprovedAt: null,
    resolvedAyLabel,
    resolvedSemNo,
    sourceFingerprint: fpSource,
    safeMetadata: {
      studentName: String(stuProf.name ?? "Student"),
      maskedRegNo: maskRegisterNumber(stuProf.roll_no || stuProf.identifier || stuProf.reg_no),
      department: String(stuProf.department ?? "—"),
      batchNo: String(stuProf.batch_no ?? "—"),
      reportTitle: REPORT_TITLES[reportType] ?? reportType,
      semesterNo: resolvedSemNo,
      academicYear: resolvedAyLabel,
    },
  };
}

export async function handleIssueSgiReport(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    allowedOrigins?: string;
    verificationBaseUrl?: string;
  }
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins ?? "";
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, req, allowedOriginsRaw);
  }

  const reqJson = createReqJsonResponder(req, allowedOriginsRaw);
  const auth = await requireActiveUser(req, deps.adminClient, allowedOriginsRaw);
  if (!auth.ok) {
    return auth.response;
  }
  const caller = auth.profile;
  const verificationBaseUrl = (deps.verificationBaseUrl || "https://tgsgi.vercel.app").replace(/\/+$/, "");
  const contentType = (req.headers.get("Content-Type") || "").toLowerCase();

  // Multipart form upload = action "finalize" (seal PDF bytes + SHA-256)
  if (contentType.includes("multipart/form-data")) {
    const contentLengthHeader = req.headers.get("Content-Length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_CONTENT_LENGTH) {
        return reqJson({ error: "PDF payload exceeds 10 MB limit." }, 413);
      }
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return reqJson({ error: "Invalid multipart/form-data payload." }, 400);
    }

    const reportId = cleanHeaderText(formData.get("reportId"));
    const clientSha256 = cleanHeaderText(formData.get("clientSha256")).toLowerCase();
    const pdfEntry = formData.get("pdf");

    if (!UUID_RE.test(reportId)) {
      return reqJson({ error: "Valid reportId is required." }, 400);
    }
    if (!pdfEntry || typeof pdfEntry === "string") {
      return reqJson({ error: "PDF file field is required." }, 400);
    }

    const bytes = new Uint8Array(await pdfEntry.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ISSUED_PDF_BYTES) {
      return reqJson({ error: "Generated PDF must be between 1 byte and 10 MB." }, 400);
    }
    if (!hasIssuedPdfMagicBytes(bytes)) {
      return reqJson({ error: "Rejected invalid or unsafe PDF payload." }, 400);
    }

    const serverSha256 = await sha256Hex(bytes);
    if (clientSha256 && clientSha256 !== serverSha256) {
      return reqJson({ error: "SHA-256 mismatch between client and uploaded PDF bytes." }, 400);
    }

    const { data: repRow, error: repErr } = await deps.adminClient
      .from("issued_reports")
      .select("id, student_id, issued_by, report_number, verification_id, verification_url, pdf_sha256, approval_status")
      .eq("id", reportId)
      .single();

    if (repErr || !repRow) {
      return reqJson({ error: "Reserved report record not found." }, 404);
    }
    if (
      caller.role !== "admin" &&
      String(repRow.issued_by).toLowerCase() !== caller.id.toLowerCase() &&
      String(repRow.student_id ?? "").toLowerCase() !== caller.id.toLowerCase()
    ) {
      return reqJson({ error: "Forbidden: cannot seal another user's report." }, 403);
    }
    if (repRow.pdf_sha256) {
      return reqJson({ error: "Issued report is already sealed and immutable." }, 409);
    }

    const folderOwner = String(repRow.student_id ?? "institution").toLowerCase();
    const storagePath = `${folderOwner}/${repRow.id}.pdf`;
    if (!deps.adminClient.storage) {
      return reqJson({ error: "Storage client unavailable." }, 500);
    }

    const bucket = deps.adminClient.storage.from("sgi-issued-reports");
    const { error: upErr } = await bucket.upload(storagePath, bytes, {
      contentType: "application/pdf",
      upsert: false,
    });
    if (upErr) {
      return reqJson({ error: `Failed to store PDF: ${upErr.message}` }, 500);
    }

    const { data: sealedRow, error: sealErr } = await deps.adminClient.rpc(
      "seal_issued_sgi_report_pdf_server",
      {
        p_report_id: repRow.id,
        p_storage_path: storagePath,
        p_pdf_sha256: serverSha256,
        p_pdf_size_bytes: bytes.byteLength,
        p_actor_id: caller.id,
        p_actor_role: caller.role,
      }
    );

    if (sealErr || !sealedRow) {
      try {
        await bucket.remove([storagePath]);
      } catch {
        // best effort cleanup
      }
      return reqJson({ error: sealErr?.message ?? "Failed to seal issued report." }, 500);
    }

    const signedRes = await bucket.createSignedUrl(storagePath, 300);
    return reqJson({
      report: sealedRow,
      signedPdfUrl: signedRes?.data?.signedUrl ?? null,
    });
  }

  // JSON Actions: reserve | download | revoke | list
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return reqJson({ error: "Invalid JSON request body." }, 400);
  }

  const action = String(body.action ?? "").trim();

  if (action === "reserve") {
    const reportType = String(body.reportType ?? "").trim();
    const semesterNoRaw = body.semesterNo;
    const semesterNo =
      semesterNoRaw === null || semesterNoRaw === undefined || semesterNoRaw === ""
        ? null
        : Number(semesterNoRaw);
    const academicYearLabel = String(body.academicYear ?? "").trim() || `${new Date().getUTCFullYear()} - ${new Date().getUTCFullYear() + 1}`;
    const forceNewVersion = Boolean(body.forceNewVersion);
    const reqStudentId = body.targetStudentId ? String(body.targetStudentId).trim() : null;

    let studentId: string | null = null;
    if (reportType === "admin_report") {
      if (caller.role !== "admin") {
        return reqJson({ error: "Forbidden: Admin role required for institutional reports." }, 403);
      }
      studentId = reqStudentId && UUID_RE.test(reqStudentId) ? reqStudentId : null;
    } else if (caller.role === "student") {
      if (reqStudentId && reqStudentId.toLowerCase() !== caller.id.toLowerCase()) {
        return reqJson({ error: "Forbidden: Students can only issue their own reports." }, 403);
      }
      studentId = caller.id;
    } else if (caller.role === "mentor") {
      const mentorTargetId = reqStudentId || caller.id;
      if (!UUID_RE.test(mentorTargetId)) {
        return reqJson({ error: "Valid targetStudentId required." }, 400);
      }
      const { data: stuCheck } = await deps.adminClient
        .from("profiles")
        .select("assigned_mentor_id")
        .eq("id", mentorTargetId)
        .maybeSingle();
      if (
        !stuCheck ||
        String(stuCheck.assigned_mentor_id ?? "").toLowerCase() !== caller.id.toLowerCase()
      ) {
        return reqJson({ error: "Forbidden: Student is not assigned to this mentor." }, 403);
      }
      studentId = mentorTargetId;
    } else if (caller.role === "admin") {
      if (!reqStudentId || !UUID_RE.test(reqStudentId)) {
        return reqJson({ error: "Valid targetStudentId required for student reports." }, 400);
      }
      studentId = reqStudentId;
    }

    let authState: Awaited<ReturnType<typeof resolveAuthoritativeReportState>>;
    try {
      authState = await resolveAuthoritativeReportState({
        adminClient: deps.adminClient,
        studentId,
        reportType,
        semesterNo: semesterNo !== null && Number.isFinite(semesterNo) ? semesterNo : null,
        academicYearLabel,
      });
    } catch (err) {
      return reqJson(
        { error: err instanceof Error ? err.message : "Unable to resolve report approval state." },
        400
      );
    }

    const ayCode = formatAyCode(authState.resolvedAyLabel);

    if (!forceNewVersion) {
      let latestQuery = deps.adminClient
        .from("issued_reports")
        .select("*")
        .eq("report_type", reportType)
        .eq("academic_year_code", ayCode)
        .eq("is_latest", true);

      if (studentId) {
        latestQuery = latestQuery.eq("student_id", studentId);
      } else {
        latestQuery = latestQuery.is("student_id", null);
      }
      if (authState.resolvedSemNo !== null) {
        latestQuery = latestQuery.eq("semester_no", authState.resolvedSemNo);
      } else {
        latestQuery = latestQuery.is("semester_no", null);
      }

      const { data: existingLatest } = await latestQuery.maybeSingle();
      if (
        existingLatest &&
        existingLatest.approval_status !== "REVOKED" &&
        existingLatest.pdf_sha256 &&
        existingLatest.source_fingerprint === authState.sourceFingerprint &&
        (String(body.mode ?? "") === "print" || existingLatest.pdf_storage_path)
      ) {
        let signedPdfUrl: string | null = null;
        if (
          String(body.mode ?? "") !== "print" &&
          existingLatest.pdf_storage_path &&
          !String(existingLatest.pdf_storage_path).startsWith("print-record/") &&
          deps.adminClient.storage
        ) {
          const signedRes = await deps.adminClient.storage
            .from("sgi-issued-reports")
            .createSignedUrl(String(existingLatest.pdf_storage_path), 300);
          signedPdfUrl = signedRes?.data?.signedUrl ?? null;
        }
        return reqJson({
          reused: true,
          report: existingLatest,
          signedPdfUrl,
        });
      }

      if (
        existingLatest &&
        existingLatest.approval_status !== "REVOKED" &&
        !existingLatest.pdf_sha256 &&
        existingLatest.source_fingerprint === authState.sourceFingerprint &&
        existingLatest.issued_by === caller.id &&
        Date.now() - Date.parse(String(existingLatest.issued_at ?? "")) < 15_000
      ) {
        return reqJson({
          reused: false,
          report: existingLatest,
          signedPdfUrl: null,
        });
      }
    }

    const isPrintMode = String(body.mode ?? "").trim() === "print";
    const snapshotToStore = isPrintMode
      ? { ...authState.safeMetadata, verificationMode: "PRINT_PDF" }
      : authState.safeMetadata;

    const { data: reservedRow, error: resErr } = await deps.adminClient.rpc(
      "reserve_issued_sgi_report_server",
      {
        p_student_id: studentId,
        p_workflow_id: authState.workflowId,
        p_report_type: reportType,
        p_semester_no: authState.resolvedSemNo,
        p_academic_year_label: authState.resolvedAyLabel,
        p_approval_status: authState.approvalStatus,
        p_mentor_id: authState.mentorId,
        p_approved_at: authState.approvedAt,
        p_seal_id: authState.sealId,
        p_cao_status: authState.caoStatus,
        p_cao_approved_at: authState.caoApprovedAt,
        p_source_fingerprint: authState.sourceFingerprint,
        p_metadata_snapshot: snapshotToStore,
        p_verification_base_url: verificationBaseUrl,
        p_issued_by: caller.id,
        p_actor_role: caller.role,
      }
    );

    if (resErr || !reservedRow) {
      return reqJson(
        { error: resErr?.message ?? "Failed to reserve unique SGI report number." },
        500
      );
    }

    if (isPrintMode) {
      const canonicalBytes = new TextEncoder().encode(
        JSON.stringify({
          id: reservedRow.id,
          reportNumber: reservedRow.report_number,
          verificationId: reservedRow.verification_id,
          sourceFingerprint: authState.sourceFingerprint,
          metadata: snapshotToStore,
        })
      );
      const recordSha256 = await sha256Hex(canonicalBytes);
      const { data: sealedPrintRow, error: sealPrintErr } = await deps.adminClient.rpc(
        "seal_issued_sgi_report_pdf_server",
        {
          p_report_id: reservedRow.id,
          p_storage_path: `print-record/${reservedRow.id}`,
          p_pdf_sha256: recordSha256,
          p_pdf_size_bytes: canonicalBytes.byteLength,
          p_actor_id: caller.id,
          p_actor_role: caller.role,
        }
      );
      if (!sealPrintErr && sealedPrintRow) {
        return reqJson({
          reused: false,
          report: sealedPrintRow,
          signedPdfUrl: null,
        });
      }
    }

    return reqJson({
      reused: false,
      report: reservedRow,
      signedPdfUrl: null,
    });
  }

  if (action === "download") {
    const reportId = String(body.reportId ?? "").trim();
    if (!UUID_RE.test(reportId)) {
      return reqJson({ error: "Valid reportId required." }, 400);
    }
    const { data: repRow, error: repErr } = await deps.adminClient
      .from("issued_reports")
      .select("id, student_id, pdf_storage_path, report_number")
      .eq("id", reportId)
      .single();
    if (repErr || !repRow || !repRow.pdf_storage_path) {
      return reqJson({ error: "Issued PDF not found." }, 404);
    }
    if (caller.role === "student" && String(repRow.student_id ?? "").toLowerCase() !== caller.id.toLowerCase()) {
      return reqJson({ error: "Forbidden." }, 403);
    }
    if (caller.role === "mentor" && repRow.student_id) {
      const { data: stuCheck } = await deps.adminClient
        .from("profiles")
        .select("assigned_mentor_id")
        .eq("id", repRow.student_id)
        .maybeSingle();
      if (String(stuCheck?.assigned_mentor_id ?? "").toLowerCase() !== caller.id.toLowerCase()) {
        return reqJson({ error: "Forbidden." }, 403);
      }
    }
    if (!deps.adminClient.storage) {
      return reqJson({ error: "Storage unavailable." }, 500);
    }
    const signedRes = await deps.adminClient.storage
      .from("sgi-issued-reports")
      .createSignedUrl(String(repRow.pdf_storage_path), 300);
    if (signedRes?.error || !signedRes?.data?.signedUrl) {
      return reqJson({ error: "Could not issue PDF download URL." }, 500);
    }
    return reqJson({ signedPdfUrl: signedRes.data.signedUrl, reportNumber: repRow.report_number });
  }

  if (action === "revoke") {
    if (caller.role !== "mentor" && caller.role !== "admin") {
      return reqJson({ error: "Forbidden: Only Mentor or Admin can revoke an issued report." }, 403);
    }
    const reportId = String(body.reportId ?? "").trim();
    const reason = String(body.reason ?? "").trim();
    if (!UUID_RE.test(reportId)) {
      return reqJson({ error: "Valid reportId required." }, 400);
    }
    if (!reason || reason.length < 4) {
      return reqJson({ error: "Provide a clear revocation reason (min 4 characters)." }, 400);
    }
    const { data: repRow } = await deps.adminClient
      .from("issued_reports")
      .select("id, student_id")
      .eq("id", reportId)
      .maybeSingle();
    if (!repRow) {
      return reqJson({ error: "Issued report not found." }, 404);
    }
    if (caller.role === "mentor" && repRow.student_id) {
      const { data: stuCheck } = await deps.adminClient
        .from("profiles")
        .select("assigned_mentor_id")
        .eq("id", repRow.student_id)
        .maybeSingle();
      if (String(stuCheck?.assigned_mentor_id ?? "").toLowerCase() !== caller.id.toLowerCase()) {
        return reqJson({ error: "Forbidden: Student is not assigned to you." }, 403);
      }
    }

    const { data: revoked, error: revErr } = await deps.adminClient.rpc(
      "revoke_issued_sgi_report_server",
      {
        p_report_id: reportId,
        p_actor_id: caller.id,
        p_actor_role: caller.role,
        p_reason: reason,
      }
    );
    if (revErr || !revoked) {
      return reqJson({ error: revErr?.message ?? "Failed to revoke issued report." }, 500);
    }
    return reqJson({ report: revoked });
  }

  if (action === "list") {
    const reqStudentId = body.targetStudentId ? String(body.targetStudentId).trim() : null;
    let query = deps.adminClient
      .from("issued_reports")
      .select(
        "id, verification_id, report_number, report_type, report_type_code, semester_no, academic_year_label, academic_year_code, report_version, previous_report_id, is_latest, verification_url, pdf_sha256, approval_status, mentor_id, approved_at, seal_id, cao_status, issued_at, sealed_at, revoked_at, revocation_reason, metadata_snapshot"
      )
      .order("issued_at", { ascending: false })
      .limit(50);

    if (caller.role === "student") {
      query = query.eq("student_id", caller.id);
    } else if (caller.role === "mentor") {
      if (reqStudentId && UUID_RE.test(reqStudentId)) {
        const { data: stuCheck } = await deps.adminClient
          .from("profiles")
          .select("assigned_mentor_id")
          .eq("id", reqStudentId)
          .maybeSingle();
        if (String(stuCheck?.assigned_mentor_id ?? "").toLowerCase() !== caller.id.toLowerCase()) {
          return reqJson({ error: "Forbidden." }, 403);
        }
        query = query.eq("student_id", reqStudentId);
      } else {
        const { data: assigned } = await deps.adminClient
          .from("profiles")
          .select("id")
          .eq("assigned_mentor_id", caller.id);
        const ids = ((assigned ?? []) as Array<Record<string, any>>).map((r) => String(r.id));
        if (ids.length === 0) return reqJson({ reports: [] });
        query = query.in("student_id", ids);
      }
    } else if (reqStudentId && UUID_RE.test(reqStudentId)) {
      query = query.eq("student_id", reqStudentId);
    }

    const { data: rows, error: listErr } = await query;
    if (listErr) {
      return reqJson({ error: listErr.message }, 500);
    }
    return reqJson({ reports: rows ?? [] });
  }

  return reqJson({ error: `Unsupported action "${action}".` }, 400);
}
