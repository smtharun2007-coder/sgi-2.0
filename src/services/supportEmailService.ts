import {
  PASSWORD_RECOVERY_COOLDOWN_MS,
  validateSafeEmailAddress,
  validateSupportSubmissionFields,
  type EmailDeliveryStatus,
  type SupportCategory,
  type SupportRequestStatus,
} from "@/domain/emailServiceRules";
import {
  checkSupabaseConnectivity,
  getSupabaseClient,
  isPreviewAuthEnabled,
} from "@/lib/supabase";
import { uploadPrivateStorageFile } from "@/services/supabaseStorage";

export const SAFE_SUPPORT_REQUEST_SELECT =
  "id, request_code, user_id, student_name, roll_number, email, subject, category, message, attachment_path, attachment_name, status, admin_remarks, email_delivery_status, created_at, reviewed_by, reviewed_at, updated_at";

export interface SupportRequestRecord {
  id: string;
  requestCode: string;
  studentName: string;
  rollNumber: string;
  email: string;
  category: SupportCategory;
  subject: string;
  message: string;
  attachmentName?: string | null;
  attachmentPath?: string | null;
  attachmentUrl?: string | null;
  status: SupportRequestStatus;
  emailDeliveryStatus: EmailDeliveryStatus;
  emailError?: string | null;
  adminRemarks?: string | null;
  createdAt: string;
  updatedAt: string;
}

export function isSafeSupportAttachmentPathForUser(
  attachmentPath: string | null | undefined,
  userId: string
): boolean {
  const cleanPath = String(attachmentPath ?? "").trim();
  const cleanUser = String(userId ?? "").trim();
  if (!cleanPath || !cleanUser) return false;
  if (
    cleanPath.includes("..") ||
    cleanPath.includes("//") ||
    cleanPath.includes("\\") ||
    /%2e|%2f|%5c|%/i.test(cleanPath) ||
    /\/academics(\/|$)/i.test(cleanPath)
  ) {
    return false;
  }
  return cleanPath.startsWith(`${cleanUser}/`) && cleanPath.length > cleanUser.length + 1;
}

export async function resolveSupportAttachmentSignedUrl(
  attachmentPath: string | null | undefined
): Promise<string | null> {
  const cleanPath = String(attachmentPath ?? "").trim();
  if (!cleanPath) return null;
  const client = getSupabaseClient();
  if (!client) return null;
  const { data: sessionData } = await client.auth.getSession();
  const uid = sessionData?.session?.user?.id;
  if (!uid || !isSafeSupportAttachmentPathForUser(cleanPath, uid)) {
    return null;
  }
  const { data, error } = await client.storage
    .from("sgi-support-attachments")
    .createSignedUrl(cleanPath, 120);
  if (error || !data?.signedUrl) {
    return null;
  }
  return data.signedUrl;
}

export async function extractSafeEdgePayload(fnErr: unknown): Promise<{
  error?: string;
  emailError?: string;
  code?: string;
  emailDelivered?: boolean;
  request?: Record<string, any>;
} | null> {
  if (!fnErr || typeof fnErr !== "object") return null;
  const ctx = (fnErr as { context?: unknown }).context;
  if (ctx && typeof ctx === "object" && typeof (ctx as Response).json === "function") {
    try {
      const resp = ctx as Response;
      const cloned = typeof resp.clone === "function" ? resp.clone() : resp;
      const body = await cloned.json();
      if (body && typeof body === "object") {
        const b = body as Record<string, any>;
        return {
          error: typeof b.error === "string" ? b.error : undefined,
          emailError: typeof b.emailError === "string" ? b.emailError : undefined,
          code: typeof b.code === "string" ? b.code : undefined,
          emailDelivered:
            typeof b.emailDelivered === "boolean" ? b.emailDelivered : undefined,
          request:
            b.request && typeof b.request === "object" && !Array.isArray(b.request)
              ? (b.request as Record<string, any>)
              : undefined,
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

const STORAGE_KEY = "sgi-2-support-requests-v1";
const RECOVERY_LIMIT_KEY = "sgi-2-recovery-rate-v1";
const listeners = new Set<() => void>();

let memoryRequests: SupportRequestRecord[] | null = null;
let lastRecoveryRequestMap: Record<string, number> = {};

function notify(): void {
  listeners.forEach((cb) => cb());
}

function readLocalRequests(): SupportRequestRecord[] {
  if (memoryRequests) return memoryRequests;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SupportRequestRecord[];
        if (Array.isArray(parsed)) {
          memoryRequests = parsed;
          return parsed;
        }
      }
    } catch {
      // ignore storage failure
    }
  }
  memoryRequests = [];
  return memoryRequests;
}

function persistLocalRequests(next: SupportRequestRecord[]): void {
  memoryRequests = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  }
  notify();
}

export function subscribeSupportRequests(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getSupportRequestsForStudent(rollNumber: string): SupportRequestRecord[] {
  const norm = rollNumber.trim().toUpperCase();
  return readLocalRequests().filter((r) => r.rollNumber.trim().toUpperCase() === norm);
}

export const getSupportRequestsForIdentifier = getSupportRequestsForStudent;

export function resetSupportRequestsForTests(): void {
  memoryRequests = null;
  lastRecoveryRequestMap = {};
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(RECOVERY_LIMIT_KEY);
  }
  notify();
}

/**
 * Initiates a Supabase Auth password recovery email with cooldown protection
 * and non-enumerating status message (never reveals if an email exists).
 */
export async function requestPasswordRecoveryEmail(
  rawEmail: string,
  nowMs: number = Date.now()
): Promise<{
  requested: boolean;
  dispatchedViaSupabaseAuth: boolean;
  message: string;
}> {
  const cleanEmail = validateSafeEmailAddress(rawEmail);

  const lastAt = lastRecoveryRequestMap[cleanEmail] ?? 0;
  const elapsed = nowMs - lastAt;
  if (lastAt > 0 && elapsed < PASSWORD_RECOVERY_COOLDOWN_MS) {
    const waitSec = Math.ceil((PASSWORD_RECOVERY_COOLDOWN_MS - elapsed) / 1000);
    throw new Error(`Please wait ${waitSec}s before requesting another password reset email.`);
  }
  lastRecoveryRequestMap[cleanEmail] = nowMs;

  const client = getSupabaseClient();
  const redirectTo =
    typeof window !== "undefined"
      ? `${window.location.origin}/reset-password`
      : "https://sgi.thgroups.edu/reset-password";

  if (!client) {
    return {
      requested: true,
      dispatchedViaSupabaseAuth: false,
      message:
        "Supabase client is not configured. Configure VITE_SUPABASE_URL and Gmail SMTP in Supabase Auth to send recovery links.",
    };
  }

  const { error } = await client.auth.resetPasswordForEmail(cleanEmail, { redirectTo });
  if (error) {
    if (/rate limit|too many requests/i.test(error.message)) {
      throw new Error("Recovery rate limit reached. Please wait before trying again.");
    }
    // Preserve non-enumeration and accurate error reporting for configuration failures
    throw new Error(error.message);
  }

  // Strictly non-enumerating success copy; actual delivery relies on Gmail SMTP configured in Supabase Auth
  return {
    requested: true,
    dispatchedViaSupabaseAuth: true,
    message:
      "If an account exists for that email address, a password recovery link has been queued via Supabase Auth (Gmail SMTP). Check your inbox and spam folder.",
  };
}

export function mapSafeSupportRowToRecord(
  row: Record<string, any>,
  options?: {
    emailDelivered?: boolean;
    emailError?: string | null;
    fallbackAttachmentUrl?: string | null;
  }
): SupportRequestRecord {
  const deliveryRaw = String(row.email_delivery_status ?? "").toUpperCase();
  const emailDeliveryStatus: EmailDeliveryStatus =
    typeof options?.emailDelivered === "boolean"
      ? options.emailDelivered
        ? "DELIVERED"
        : "FAILED"
      : deliveryRaw === "DELIVERED" || deliveryRaw === "FAILED" || deliveryRaw === "PENDING"
        ? (deliveryRaw as EmailDeliveryStatus)
        : "PENDING";

  return {
    id: String(row.id),
    requestCode: String(row.request_code ?? ""),
    studentName: String(row.student_name ?? ""),
    rollNumber: String(row.roll_number ?? ""),
    email: String(row.email ?? ""),
    category: row.category as SupportCategory,
    subject: String(row.subject ?? ""),
    message: String(row.message ?? ""),
    attachmentName: row.attachment_name ? String(row.attachment_name) : null,
    attachmentPath: row.attachment_path ? String(row.attachment_path) : null,
    attachmentUrl: options?.fallbackAttachmentUrl ?? null,
    status: String(row.status ?? "Submitted") as SupportRequestStatus,
    emailDeliveryStatus,
    emailError: options?.emailError ?? null,
    adminRemarks: row.admin_remarks ? String(row.admin_remarks) : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? row.created_at ?? ""),
  };
}

export async function fetchLiveSupportRequestsForStudent(): Promise<SupportRequestRecord[]> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase client is not configured.");
  }
  const { data: sessionData, error: sessionErr } = await client.auth.getSession();
  if (sessionErr) {
    throw new Error(sessionErr.message);
  }
  if (!sessionData?.session) {
    return [];
  }
  const { data, error } = await client
    .from("support_requests")
    .select(SAFE_SUPPORT_REQUEST_SELECT)
    .eq("user_id", sessionData.session.user.id)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Array<Record<string, any>>;
  const uid = sessionData.session.user.id;
  return Promise.all(
    rows.map(async (row) => {
      let signedUrl: string | null = null;
      const attPath = row.attachment_path ? String(row.attachment_path) : null;
      if (attPath && isSafeSupportAttachmentPathForUser(attPath, uid)) {
        try {
          const { data: signed } = await client.storage
            .from("sgi-support-attachments")
            .createSignedUrl(attPath, 120);
          signedUrl = signed?.signedUrl ?? null;
        } catch {
          signedUrl = null;
        }
      }
      return mapSafeSupportRowToRecord(row, { fallbackAttachmentUrl: signedUrl });
    })
  );
}

export const fetchLiveSupportRequestsForUser = fetchLiveSupportRequestsForStudent;

/**
 * Persists a Contact Support request and triggers server-side Gmail/Resend delivery.
 * Never claims email delivery succeeded unless confirmed by the Edge Function response,
 * and never falls back to localStorage in authenticated/production sessions.
 */
export async function submitSupportRequest(params: {
  studentName: string;
  rollNumber: string;
  email: string;
  category: SupportCategory;
  subject: string;
  message: string;
  attachmentFile?: File | null;
}): Promise<SupportRequestRecord> {
  validateSupportSubmissionFields(params);

  const client = getSupabaseClient();
  const conn = client ? await checkSupabaseConnectivity() : null;
  const sessionData = client ? (await client.auth.getSession()).data : null;
  const isLiveOrProd = Boolean(sessionData?.session) || !isPreviewAuthEnabled();

  if (isLiveOrProd) {
    if (!client || !sessionData?.session) {
      throw new Error(
        "Live authentication is required to submit a support request."
      );
    }
    if (!conn?.schemaReady) {
      throw new Error(
        "Support backend is currently unavailable; request was not submitted."
      );
    }
  }

  let attachmentPath: string | null = null;
  let attachmentUrl: string | null = null;
  let attachmentName: string | null = null;

  if (params.attachmentFile) {
    if (!/\.(pdf|png|jpe?g|webp)$/i.test(params.attachmentFile.name)) {
      throw new Error(
        `Unsupported support attachment "${params.attachmentFile.name}". Allowed formats: PDF, PNG, JPG, WEBP (max 5 MB).`
      );
    }
    const ownerFolder =
      sessionData?.session?.user?.id ?? params.rollNumber.trim().toUpperCase();
    const stored = await uploadPrivateStorageFile({
      file: params.attachmentFile,
      bucket: "sgi-support-attachments",
      folderPrefix: ownerFolder,
      ownerIdentifier: params.rollNumber,
      fileCategory: "support-attachment",
    });
    attachmentPath = stored.storagePath;
    attachmentUrl = stored.previewUrl;
    attachmentName = stored.fileName || params.attachmentFile.name;
  }

  const nowIso = new Date().toISOString();
  const fallbackCode = `SUP-${new Date().getFullYear()}-${String(
    Math.floor(1000 + Math.random() * 9000)
  )}`;

  if (client && conn?.schemaReady && sessionData?.session) {
    const { data: fnData, error: fnErr } = await client.functions.invoke("send-support-email", {
      body: {
        action: "SUBMIT",
        category: params.category,
        subject: params.subject.trim(),
        message: params.message.trim(),
        attachmentPath,
        attachmentName,
      },
    });

    if (fnErr) {
      const parsed = await extractSafeEdgePayload(fnErr);
      if (parsed?.request && parsed.emailDelivered === false) {
        return mapSafeSupportRowToRecord(parsed.request, {
          emailDelivered: false,
          emailError: parsed.emailError ?? parsed.error ?? "Email delivery failed after saving request.",
          fallbackAttachmentUrl: attachmentUrl,
        });
      }
      const errMsg = parsed?.emailError || parsed?.error || fnErr.message;
      throw new Error(`Support submission failed: ${errMsg}`);
    }
    if (!fnData?.request) {
      throw new Error(
        fnData?.error
          ? String(fnData.error)
          : "Support service returned an incomplete response."
      );
    }

    return mapSafeSupportRowToRecord(fnData.request as Record<string, any>, {
      emailDelivered: Boolean(fnData.emailDelivered),
      emailError: fnData.emailError ?? null,
      fallbackAttachmentUrl: attachmentUrl,
    });
  }

  if (isLiveOrProd) {
    throw new Error("Unable to submit support request to live backend.");
  }

  // Local preview mode ONLY (non-Supabase dev preview): store locally with honest FAILED notice
  const record: SupportRequestRecord = {
    id: `SUP-${Date.now()}`,
    requestCode: fallbackCode,
    studentName: params.studentName.trim(),
    rollNumber: params.rollNumber.trim().toUpperCase(),
    email: params.email.trim(),
    category: params.category,
    subject: params.subject.trim(),
    message: params.message.trim(),
    attachmentName,
    attachmentUrl,
    status: "Submitted",
    emailDeliveryStatus: "FAILED",
    emailError:
      "Local preview mode: live email delivery requires an authenticated Supabase session and deployed send-support-email Edge Function.",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  persistLocalRequests([record, ...readLocalRequests()]);
  return record;
}

/**
 * Safely retries email delivery for an existing saved support request without creating duplicates.
 */
export async function retrySupportEmailDelivery(
  requestId: string
): Promise<SupportRequestRecord> {
  const client = getSupabaseClient();
  const conn = client ? await checkSupabaseConnectivity() : null;
  const sessionData = client ? (await client.auth.getSession()).data : null;
  const isLiveOrProd = Boolean(sessionData?.session) || !isPreviewAuthEnabled();

  if (isLiveOrProd) {
    if (!client || !sessionData?.session) {
      throw new Error("Live authentication is required to retry email delivery.");
    }
    if (!conn?.schemaReady) {
      throw new Error("Support backend is unavailable; unable to retry email delivery.");
    }
    const { data: fnData, error: fnErr } = await client.functions.invoke("send-support-email", {
      body: { action: "RETRY_DELIVERY", requestId },
    });
    if (fnErr) {
      const parsed = await extractSafeEdgePayload(fnErr);
      if (parsed?.code === "ALREADY_DELIVERED" && parsed.request) {
        return mapSafeSupportRowToRecord(parsed.request, {
          emailDelivered: true,
          emailError: null,
        });
      }
      const detail = parsed?.emailError || parsed?.error || fnErr.message;
      throw new Error(`Retry email failed: ${detail}`);
    }
    if (!fnData?.request) {
      throw new Error(
        fnData?.error ? String(fnData.error) : "Retry response missing support request record."
      );
    }
    return mapSafeSupportRowToRecord(fnData.request as Record<string, any>, {
      emailDelivered: Boolean(fnData.emailDelivered),
      emailError: fnData.emailError ?? null,
    });
  }

  const existing = readLocalRequests().find((r) => r.id === requestId);
  if (!existing) {
    throw new Error("Support request not found.");
  }

  const updated: SupportRequestRecord = {
    ...existing,
    emailDeliveryStatus: "FAILED",
    emailError:
      "Retry recorded in local preview without duplicating request; live email delivery requires an authenticated Supabase session.",
    updatedAt: new Date().toISOString(),
  };
  persistLocalRequests(readLocalRequests().map((r) => (r.id === requestId ? updated : r)));
  return updated;
}
