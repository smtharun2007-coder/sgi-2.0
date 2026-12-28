import QRCode from "qrcode";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";

export type SgiReportTypeKey =
  | "semester_academic"
  | "overall_sgi"
  | "subject_performance"
  | "gpa_history"
  | "cat_performance"
  | "attendance"
  | "leap_participation"
  | "sap_report"
  | "admin_report";

export interface IssuedReportRecord {
  id: string;
  verification_id: string;
  report_number: string;
  report_type: SgiReportTypeKey;
  report_type_code: string;
  student_id: string | null;
  workflow_id: string | null;
  semester_no: number | null;
  academic_year_label: string;
  academic_year_code: string;
  report_version: number;
  previous_report_id: string | null;
  is_latest: boolean;
  verification_url: string;
  pdf_storage_path: string | null;
  pdf_sha256: string | null;
  pdf_size_bytes: number | null;
  approval_status: "APPROVED" | "PENDING" | "REVOKED";
  mentor_id: string | null;
  approved_at: string | null;
  seal_id: string | null;
  cao_status: "Not Required" | "Pending Approval" | "Approved";
  cao_approved_at: string | null;
  source_fingerprint: string | null;
  issued_at: string;
  sealed_at: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  metadata_snapshot: Record<string, unknown>;
}

export type PublicVerificationState =
  | "VERIFIED"
  | "INTEGRITY_FAILED"
  | "REVOKED"
  | "PENDING"
  | "INVALID";

export interface PublicReportVerificationResult {
  status: PublicVerificationState;
  statusLabel: string;
  explanation: string;
  authenticityStatus: string;
  integrityStatus: string;
  student: {
    name: string;
    maskedRegNo: string;
    department: string;
    batchNo: string;
  } | null;
  report: {
    reportNumber: string;
    reportType: string;
    reportTypeCode: string;
    semesterNo: number | null;
    academicYear: string;
    reportVersion: number;
    issuedAt: string;
    revokedAt: string | null;
    revocationReason: string | null;
  } | null;
  approval: {
    approvalStatus: string;
    mentorId: string | null;
    approvedAt: string | null;
    sealId: string | null;
    caoStatus: string;
    caoApprovedAt: string | null;
  } | null;
  integrity: {
    verified: boolean;
    algorithm: string;
    storedHash?: string | null;
    storedHashPreview: string | null;
    uploadedHash?: string | null;
    uploadedHashPreview: string | null;
  };
  originalPdfSignedUrl: string | null;
  requiresAuthForOriginalPdf: boolean;
}

export function formatAcademicYearReportCode(rawAy: string | null | undefined): string {
  const clean = String(rawAy ?? "").trim();
  const m = /((?:19|20)\d{2})\s*[-–/]\s*((?:19|20)?\d{2})/.exec(clean);
  if (m) return `${m[1]}-${m[2].slice(-2)}`;
  const yr = new Date().getFullYear();
  return `${yr}-${String(yr + 1).slice(-2)}`;
}

export function getReportTypeShortCode(
  reportType: SgiReportTypeKey,
  semesterNo?: number | null
): string {
  switch (reportType) {
    case "semester_academic":
      return `S${String(semesterNo ?? 1).padStart(2, "0")}`;
    case "overall_sgi":
      return "OVR";
    case "subject_performance":
      return "SUB";
    case "gpa_history":
      return "GPA";
    case "cat_performance":
      return "CAT";
    case "attendance":
      return "ATT";
    case "leap_participation":
      return "LPR";
    case "sap_report":
      return "SAP";
    case "admin_report":
      return "ADM";
  }
}

export function buildPublicVerificationUrl(
  verificationId: string,
  originOverride?: string
): string {
  const origin =
    originOverride ||
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://tgsgi.vercel.app");
  return `${origin.replace(/\/+$/, "")}/verify/${verificationId}`;
}

/**
 * Generates a real PNG Data URL QR code encoding the exact report verification URL.
 */
export async function generateQrDataUrl(verificationUrl: string): Promise<string> {
  return QRCode.toDataURL(verificationUrl, {
    width: 320,
    margin: 1,
    errorCorrectionLevel: "M",
    color: {
      dark: "#1a1a2e",
      light: "#ffffff",
    },
  });
}

export async function computePdfSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getSupabaseEdgeConfig() {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const anonKey = (
    (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
    (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
  )?.trim();
  if (!supabaseUrl || !anonKey) {
    throw new Error("Supabase URL or publishable key is not configured.");
  }
  return { supabaseUrl: supabaseUrl.replace(/\/+$/, ""), anonKey };
}

async function getActiveBearerToken(): Promise<string> {
  const client = isSupabaseConfigured() ? getSupabaseClient() : null;
  if (!client) throw new Error("Supabase client is unavailable.");
  const { data, error } = await client.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error("Active authenticated session required.");
  }
  return data.session.access_token;
}

export async function fetchLatestIssuedReportForScope(params: {
  studentId: string | null;
  reportType: SgiReportTypeKey;
  semesterNo?: number | null;
  academicYear: string;
}): Promise<IssuedReportRecord | null> {
  const client = isSupabaseConfigured() ? getSupabaseClient() : null;
  if (!client) return null;
  const ayCode = formatAcademicYearReportCode(params.academicYear);
  let query = client
    .from("issued_reports")
    .select("*")
    .eq("report_type", params.reportType)
    .eq("academic_year_code", ayCode)
    .eq("is_latest", true)
    .neq("approval_status", "REVOKED");

  if (params.studentId) {
    query = query.eq("student_id", params.studentId);
  } else {
    query = query.is("student_id", null);
  }
  if (params.semesterNo !== null && params.semesterNo !== undefined) {
    query = query.eq("semester_no", params.semesterNo);
  } else {
    query = query.is("semester_no", null);
  }

  const { data, error } = await query.maybeSingle();
  if (error || !data) return null;
  return data as IssuedReportRecord;
}

export async function reserveSgiReport(params: {
  reportType: SgiReportTypeKey;
  semesterNo?: number | null;
  academicYear: string;
  targetStudentId?: string | null;
  forceNewVersion?: boolean;
}): Promise<{
  reused: boolean;
  report: IssuedReportRecord;
  signedPdfUrl: string | null;
}> {
  const { supabaseUrl, anonKey } = getSupabaseEdgeConfig();
  const token = await getActiveBearerToken();
  const res = await fetch(`${supabaseUrl}/functions/v1/issue-sgi-report`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: "reserve",
      reportType: params.reportType,
      semesterNo: params.semesterNo ?? null,
      academicYear: params.academicYear,
      targetStudentId: params.targetStudentId ?? null,
      forceNewVersion: Boolean(params.forceNewVersion),
    }),
  });
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to reserve report number (${res.status}).`);
  }
  return payload as {
    reused: boolean;
    report: IssuedReportRecord;
    signedPdfUrl: string | null;
  };
}

export async function sealSgiReportPdf(params: {
  reportId: string;
  pdfBytes: Uint8Array;
  clientSha256: string;
  fileName: string;
}): Promise<{ report: IssuedReportRecord; signedPdfUrl: string | null }> {
  const { supabaseUrl, anonKey } = getSupabaseEdgeConfig();
  const token = await getActiveBearerToken();

  const copy = new Uint8Array(params.pdfBytes.byteLength);
  copy.set(params.pdfBytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const fd = new FormData();
  fd.set("reportId", params.reportId);
  fd.set("clientSha256", params.clientSha256);
  fd.set("pdf", blob, params.fileName);

  const res = await fetch(`${supabaseUrl}/functions/v1/issue-sgi-report`, {
    method: "POST",
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: fd,
  });
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to seal PDF document (${res.status}).`);
  }
  return payload as { report: IssuedReportRecord; signedPdfUrl: string | null };
}

export async function listIssuedSgiReports(
  targetStudentId?: string | null
): Promise<IssuedReportRecord[]> {
  const { supabaseUrl, anonKey } = getSupabaseEdgeConfig();
  const token = await getActiveBearerToken();
  const res = await fetch(`${supabaseUrl}/functions/v1/issue-sgi-report`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: "list",
      targetStudentId: targetStudentId ?? null,
    }),
  });
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || "Failed to load issued reports.");
  }
  return (payload?.reports ?? []) as IssuedReportRecord[];
}

export async function revokeIssuedSgiReport(
  reportId: string,
  reason: string
): Promise<IssuedReportRecord> {
  const { supabaseUrl, anonKey } = getSupabaseEdgeConfig();
  const token = await getActiveBearerToken();
  const res = await fetch(`${supabaseUrl}/functions/v1/issue-sgi-report`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: "revoke",
      reportId,
      reason,
    }),
  });
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || "Failed to revoke issued report.");
  }
  return payload.report as IssuedReportRecord;
}

export async function verifyPublicSgiReport(params: {
  verificationId?: string;
  reportNumber?: string;
  pdfFile?: File | null;
}): Promise<PublicReportVerificationResult> {
  const { supabaseUrl, anonKey } = getSupabaseEdgeConfig();
  const headers: Record<string, string> = {
    apikey: anonKey,
  };
  try {
    const client = isSupabaseConfigured() ? getSupabaseClient() : null;
    if (client) {
      const { data } = await client.auth.getSession();
      if (data.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
      }
    }
  } catch {
    // Public endpoint works cleanly without auth token
  }

  let res: Response;
  if (params.pdfFile) {
    const fd = new FormData();
    if (params.verificationId) fd.set("verificationId", params.verificationId.trim());
    if (params.reportNumber) fd.set("reportNumber", params.reportNumber.trim());
    fd.set("pdf", params.pdfFile, params.pdfFile.name);
    res = await fetch(`${supabaseUrl}/functions/v1/verify-sgi-report`, {
      method: "POST",
      headers,
      body: fd,
    });
  } else {
    const qs = new URLSearchParams();
    if (params.verificationId) qs.set("v", params.verificationId.trim());
    if (params.reportNumber) qs.set("reportNumber", params.reportNumber.trim());
    res = await fetch(`${supabaseUrl}/functions/v1/verify-sgi-report?${qs.toString()}`, {
      method: "GET",
      headers,
    });
  }

  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || `Verification request failed (${res.status}).`);
  }
  return payload as PublicReportVerificationResult;
}
