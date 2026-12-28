import type { EmailDeliveryResult, EmailSendPayload } from "../_shared/emailProvider.ts";
import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

const SAFE_SUPPORT_REQUEST_COLUMNS =
  "id, request_code, user_id, student_name, roll_number, email, subject, category, message, attachment_path, attachment_name, status, admin_remarks, email_delivery_status, created_at, reviewed_by, reviewed_at, updated_at";

export interface SafeSupportRequestResponse {
  id: string;
  request_code: string;
  user_id: string;
  student_name: string;
  roll_number: string;
  email: string;
  subject: string;
  category: string;
  message: string;
  attachment_path: string | null;
  attachment_name: string | null;
  status: string;
  admin_remarks: string | null;
  email_delivery_status: string;
  created_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  updated_at: string | null;
}

export function mapSafeSupportRequestRow(
  row: Record<string, any> | null | undefined
): SafeSupportRequestResponse | null {
  if (!row || typeof row !== "object") return null;
  return {
    id: String(row.id ?? ""),
    request_code: String(row.request_code ?? ""),
    user_id: String(row.user_id ?? ""),
    student_name: String(row.student_name ?? ""),
    roll_number: String(row.roll_number ?? ""),
    email: String(row.email ?? ""),
    subject: String(row.subject ?? ""),
    category: String(row.category ?? ""),
    message: String(row.message ?? ""),
    attachment_path: row.attachment_path ? String(row.attachment_path) : null,
    attachment_name: row.attachment_name ? String(row.attachment_name) : null,
    status: String(row.status ?? "Submitted"),
    admin_remarks: row.admin_remarks ? String(row.admin_remarks) : null,
    email_delivery_status: String(row.email_delivery_status ?? "PENDING"),
    created_at: String(row.created_at ?? ""),
    reviewed_by: row.reviewed_by ? String(row.reviewed_by) : null,
    reviewed_at: row.reviewed_at ? String(row.reviewed_at) : null,
    updated_at: row.updated_at ? String(row.updated_at) : null,
  };
}

function isValidSupportAttachmentPath(attachmentPath: string, ownerId: string): boolean {
  if (!attachmentPath || attachmentPath.length > 512) return false;
  if (
    attachmentPath.includes("..") ||
    /\\|%2e|%2f|%5c|[\x00-\x1f]/i.test(attachmentPath) ||
    /\/academics(\/|$)/i.test(attachmentPath) ||
    attachmentPath.includes("//")
  ) {
    return false;
  }
  const escapedOwner = ownerId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escapedOwner}/[a-zA-Z0-9._-]+(?:/[a-zA-Z0-9._-]+)*$`).test(attachmentPath);
}

export const VALID_SUPPORT_CATEGORIES = new Set([
  "Login and Account",
  "Attendance",
  "Academics",
  "OD Applications",
  "LEAP",
  "SAP",
  "Coding Profiles",
  "Technical Issue",
  "Other",
]);

export const VALID_SUPPORT_STATUSES = new Set([
  "Submitted",
  "Received",
  "In Progress",
  "Resolved",
  "Closed",
]);

const SUPPORT_SUBMIT_COOLDOWN_MS = 30_000;
const SUPPORT_RETRY_COOLDOWN_SECONDS = 30;
const SUPPORT_RETRY_STALE_LOCK_SECONDS = 90;
const PASSWORD_CONFIRM_COOLDOWN_MS = 60_000;

function sanitizeSafeSupportLogText(raw: unknown, secretTokensToScrub: string[] = []): string {
  let text = cleanHeaderText(raw);
  for (const tok of secretTokensToScrub) {
    if (tok) {
      text = text.split(tok).join("[REDACTED_CLAIM_TOKEN]");
    }
  }
  const cleaned = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\b/g, "[REDACTED_JWT]")
    .replace(/\b(sb_(?:secret|publishable)_[A-Za-z0-9_-]+)\b/gi, "[REDACTED_KEY]")
    .replace(/\bre_[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_RESEND_KEY]")
    .replace(
      /\b(claim_token|p_claim_token|access_token|refresh_token|service_role_key|apikey|password|token|secret)\s*([:=])\s*\S+/gi,
      "$1$2[REDACTED]"
    );
  if (!cleaned) return "Unknown error.";
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

function escapeHtml(text: string): string {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildSupportHtml(
  headline: string,
  bodyHtml: string,
  appUrl: string,
  options?: { badge?: string; badgeBg?: string; preheader?: string }
): string {
  const cleanAppUrl = appUrl.replace(/\/+$/, "");
  const logoUrl = `${cleanAppUrl}/assets/branding/sgi_icon.png`;
  const badge = options?.badge || "Support";
  const badgeBg = options?.badgeBg || "#1a1a2e";
  const preheader = options?.preheader || headline;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <title>${escapeHtml(headline)}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .sgi-shell { padding: 16px 10px !important; }
      .sgi-pad { padding-left: 20px !important; padding-right: 20px !important; }
      .sgi-cta { display: block !important; width: 100% !important; text-align: center !important; box-sizing: border-box !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f4f6fb" class="sgi-shell" style="background-color:#f4f6fb;padding:36px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:560px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 12px 32px rgba(15,23,42,0.06);">
          <tr>
            <td bgcolor="#e94560" style="height:4px;background-color:#e94560;background:linear-gradient(90deg,#e94560 0%,#be123c 45%,#1a1a2e 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td class="sgi-pad" style="padding:22px 32px 18px;border-bottom:1px solid #eef2f7;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="40" valign="middle">
                    <img src="${escapeHtml(logoUrl)}" width="38" height="38" alt="SGI Logo" style="display:block;border-radius:10px;border:1px solid #e2e8f0;background-color:#ffffff;padding:2px;" />
                  </td>
                  <td valign="middle" style="padding-left:12px;">
                    <div style="font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#1a1a2e;">SGI — Student Growth Index</div>
                    <div style="font-size:11.5px;color:#64748b;margin-top:1px;">TH GROUPS &middot; Academic &amp; Growth Portal</div>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:${escapeHtml(badgeBg)};color:#ffffff;font-size:10px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">${escapeHtml(badge)}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="sgi-pad" style="padding:30px 32px 26px;">
              <h1 style="margin:0 0 12px;font-size:21px;line-height:1.28;font-weight:700;letter-spacing:-0.02em;color:#0f172a;">${escapeHtml(headline)}</h1>
              ${bodyHtml}
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:24px;">
                <tr>
                  <td bgcolor="#1a1a2e" style="border-radius:10px;background-color:#1a1a2e;">
                    <a href="${escapeHtml(cleanAppUrl)}" class="sgi-cta" style="display:inline-block;color:#ffffff;text-decoration:none;font-weight:700;font-size:13.5px;padding:12px 24px;border-radius:10px;">Open SGI Portal &rarr;</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td bgcolor="#f8fafc" class="sgi-pad" style="background-color:#f8fafc;border-top:1px solid #eef2f7;padding:16px 32px;font-size:11.5px;line-height:1.6;color:#64748b;">
              Sent securely by <strong style="color:#1a1a2e;">SGI — Student Growth Index</strong> (TH GROUPS) &middot; Do not reply with passwords or tokens.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface SupportEmailDeps {
  adminClient: SupabaseAdminLike;
  supportInbox: string;
  appUrl: string;
  sendEmail: (payload: EmailSendPayload) => Promise<EmailDeliveryResult>;
  nowMs?: number;
  allowedOrigins?: string;
}

export async function handleSendSupportEmail(
  req: Request,
  deps: SupportEmailDeps
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins;
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const reply = createReqJsonResponder(req, allowedOriginsRaw);

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed. Use POST." }, 405);
  }

  try {
    const auth = await requireActiveUser(req, deps.adminClient, allowedOriginsRaw);
    if (!auth.ok) return auth.response;
    const profile = auth.profile;

    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return reply({ error: "Invalid JSON request body." }, 400);
    }

    const action = cleanHeaderText(body.action);
    const nowMs = deps.nowMs ?? Date.now();

    if (action === "SEND_PASSWORD_RESET_CONFIRMATION") {
      const recentSince = new Date(nowMs - PASSWORD_CONFIRM_COOLDOWN_MS).toISOString();
      const { data: recentLogs, error: rateErr } = await deps.adminClient
        .from("email_delivery_logs")
        .select("id")
        .eq("template_key", "password_reset_confirmation")
        .eq("recipient_email", profile.email)
        .gt("created_at", recentSince);

      if (rateErr) {
        return reply(
          { error: (rateErr as { message?: string }).message ?? "Unable to check confirmation rate limit." },
          500
        );
      }

      if ((recentLogs ?? []).length > 0) {
        return reply(
          { error: "Please wait 60 seconds before requesting another confirmation email." },
          429
        );
      }

      const ts = new Date(nowMs).toISOString();
      const mail = await deps.sendEmail({
        to: profile.email,
        subject: "SGI Password Updated Successfully",
        html: buildSupportHtml(
          "Your SGI Password Was Updated",
          `<p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#334155;">
             Your <strong>SGI — Student Growth Index</strong> account password has been updated cleanly.
           </p>
           <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate;overflow:hidden;font-size:13px;">
             <tr>
               <td style="background-color:#f8fafc;padding:10px 14px;font-weight:600;color:#475569;width:130px;border-bottom:1px solid #e2e8f0;">Account</td>
               <td style="padding:10px 14px;color:#1a1a2e;border-bottom:1px solid #e2e8f0;">${escapeHtml(profile.email)}</td>
             </tr>
             <tr>
               <td style="background-color:#f8fafc;padding:10px 14px;font-weight:600;color:#475569;width:130px;">Updated At</td>
               <td style="padding:10px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#0f3460;">${escapeHtml(ts)}</td>
             </tr>
           </table>
           <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#fff8f6;border-left:4px solid #e94560;border-radius:6px;">
             <tr>
               <td style="padding:12px 14px;font-size:12px;line-height:1.6;color:#475569;">
                 <strong style="color:#1a1a2e;">Security Notice:</strong> If you did not perform this password update, contact Institutional Support immediately.
               </td>
             </tr>
           </table>`,
          deps.appUrl,
          {
            badge: "Security",
            badgeBg: "#047857",
            preheader: `Your SGI password was updated on ${ts}.`,
          }
        ),
        text: `Your SGI — Student Growth Index password was updated at ${ts}.`,
      });

      const { error: logErr } = await deps.adminClient.from("email_delivery_logs").insert({
        template_key: "password_reset_confirmation",
        recipient_email: profile.email,
        provider: mail.provider,
        status: mail.delivered ? "SENT" : "FAILED",
        provider_message_id: mail.messageId ?? null,
        error_message: mail.error ?? null,
      });

      if (logErr) {
        return reply(
          {
            delivered: false,
            provider: mail.provider,
            error: `Delivery logging failed: ${(logErr as { message?: string }).message ?? "DB error"}`,
          },
          500
        );
      }

      return reply({
        delivered: mail.delivered,
        provider: mail.provider,
        error: mail.error ?? null,
      });
    }

    if (action === "UPDATE_STATUS") {
      if (profile.role !== "admin") {
        return reply(
          { error: "Forbidden: Only Admins may update support request statuses." },
          403
        );
      }
      const requestId = cleanHeaderText(body.requestId);
      const nextStatus = cleanHeaderText(body.status);
      const adminRemarksRaw = cleanHeaderText(body.adminRemarks);
      const adminRemarks = adminRemarksRaw ? adminRemarksRaw.slice(0, 1000) : null;

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) ||
        !VALID_SUPPORT_STATUSES.has(nextStatus)
      ) {
        return reply(
          {
            error:
              "Valid requestId UUID and status (Submitted, Received, In Progress, Resolved, Closed) required.",
          },
          400
        );
      }

      const { data: updated, error: updErr } = await deps.adminClient
        .from("support_requests")
        .update({
          status: nextStatus,
          admin_remarks: adminRemarks,
          reviewed_by: profile.identifier,
          reviewed_at: new Date(nowMs).toISOString(),
          updated_at: new Date(nowMs).toISOString(),
        })
        .eq("id", requestId)
        .select(SAFE_SUPPORT_REQUEST_COLUMNS)
        .single();

      if (updErr) {
        const msg = (updErr as { message?: string }).message ?? "Support request update failed.";
        const isNotFound = /no rows|not found/i.test(msg);
        return reply({ error: msg }, isNotFound ? 404 : 500);
      }
      if (!updated) {
        return reply({ error: "Support request not found." }, 404);
      }
      return reply({ request: mapSafeSupportRequestRow(updated) });
    }

    let requestRow: SafeSupportRequestResponse | null = null;
    let activeRetryClaimToken: string | null = null;
    if (action === "RETRY_DELIVERY") {
      const requestId = cleanHeaderText(body.requestId);
      if (!requestId) {
        return reply({ error: "requestId is required for RETRY_DELIVERY." }, 400);
      }
      const { data: existing, error: findErr } = await deps.adminClient
        .from("support_requests")
        .select(SAFE_SUPPORT_REQUEST_COLUMNS)
        .eq("id", requestId)
        .single();
      if (findErr || !existing) {
        return reply({ error: "Support request not found." }, 404);
      }
      if (existing.user_id !== profile.id && profile.role !== "admin") {
        return reply({ error: "Forbidden." }, 403);
      }

      if (existing.email_delivery_status === "DELIVERED") {
        return reply(
          {
            error: "Support notification emails for this request have already been delivered.",
            code: "ALREADY_DELIVERED",
            request: mapSafeSupportRequestRow(existing),
            emailDelivered: true,
          },
          409
        );
      }

      const { data: claimData, error: claimErr } = await deps.adminClient.rpc(
        "claim_support_email_retry",
        {
          p_request_id: requestId,
          p_cooldown_seconds: SUPPORT_RETRY_COOLDOWN_SECONDS,
          p_stale_lock_seconds: SUPPORT_RETRY_STALE_LOCK_SECONDS,
        }
      );

      if (claimErr) {
        return reply(
          {
            error:
              (claimErr as { message?: string }).message ?? "Unable to acquire retry delivery claim.",
          },
          500
        );
      }

      if (!claimData?.claimed) {
        const reason = String(claimData?.reason ?? "COOLDOWN_ACTIVE");
        if (reason === "NOT_FOUND") {
          return reply({ error: "Support request not found." }, 404);
        }
        if (reason === "IN_FLIGHT") {
          return reply(
            {
              error:
                "An email delivery retry is already in progress for this support request. Please wait a moment.",
              code: "RETRY_IN_PROGRESS",
            },
            429
          );
        }
        return reply(
          {
            error: "Please wait 30 seconds before retrying email delivery for this request.",
            code: "RETRY_COOLDOWN_ACTIVE",
          },
          429
        );
      }

      activeRetryClaimToken = String(claimData.claim_token || "");
      requestRow = mapSafeSupportRequestRow(claimData.request ?? existing);
    } else if (action === "SUBMIT") {
      if (profile.role !== "student" && profile.role !== "mentor") {
        return reply(
          { error: "Forbidden: Only active students and mentors may submit support requests." },
          403
        );
      }

      const category = cleanHeaderText(body.category);
      const subject = cleanHeaderText(body.subject);
      const message = String(body.message || "").trim();
      const attachmentPath = body.attachmentPath ? cleanHeaderText(body.attachmentPath) : null;
      const attachmentName = body.attachmentName ? cleanHeaderText(body.attachmentName) : null;

      if (!VALID_SUPPORT_CATEGORIES.has(category)) {
        return reply(
          {
            error: `Invalid support category "${category}". Allowed: ${Array.from(
              VALID_SUPPORT_CATEGORIES
            ).join(", ")}.`,
          },
          400
        );
      }

      if (subject.length < 3 || subject.length > 140 || message.length < 10 || message.length > 5000) {
        return reply(
          { error: "Subject (3-140 chars) and message (10-5000 chars) required." },
          400
        );
      }

      if (attachmentPath && !isValidSupportAttachmentPath(attachmentPath, profile.id)) {
        return reply(
          { error: "Attachment path must belong to the authenticated user's private folder without traversal or /academics/ prefix." },
          400
        );
      }

      const { data: submitRes, error: submitErr } = await deps.adminClient.rpc(
        "submit_support_request_with_cooldown",
        {
          p_user_id: profile.id,
          p_student_name: profile.name,
          p_roll_number: profile.roll_no || profile.mentor_code || profile.identifier,
          p_email: profile.email,
          p_category: category,
          p_subject: subject,
          p_message: message,
          p_attachment_path: attachmentPath,
          p_attachment_name: attachmentName,
          p_cooldown_seconds: Math.floor(SUPPORT_SUBMIT_COOLDOWN_MS / 1000),
        }
      );

      if (submitErr) {
        return reply(
          {
            error:
              (submitErr as { message?: string }).message ??
              "Database support submission failed.",
          },
          500
        );
      }

      if (submitRes && submitRes.created === false && submitRes.reason === "COOLDOWN_ACTIVE") {
        return reply(
          {
            error: "Please wait 30 seconds before submitting another support request.",
            code: "SUBMIT_COOLDOWN_ACTIVE",
          },
          429
        );
      }

      const inserted = submitRes?.request ?? null;
      if (!inserted) {
        return reply({ error: "Support request record could not be created." }, 500);
      }
      requestRow = mapSafeSupportRequestRow(inserted);
    } else {
      return reply({ error: "Unsupported support email action." }, 400);
    }

    if (!requestRow) {
      return reply({ error: "Support request record could not be loaded." }, 500);
    }

    try {
      if (action === "RETRY_DELIVERY" && requestRow.email_delivery_status === "DELIVERED") {
        return reply(
          {
            error: "Support notification emails for this request have already been delivered.",
            code: "ALREADY_DELIVERED",
            request: mapSafeSupportRequestRow(requestRow),
            emailDelivered: true,
          },
          409
        );
      }

      let adminAlreadySent = false;
      let ackAlreadySent = false;
      if (action === "RETRY_DELIVERY") {
        const { data: priorLogs, error: priorLogsErr } = await deps.adminClient
          .from("email_delivery_logs")
          .select("template_key, status")
          .eq("support_request_id", requestRow.id);

        if (priorLogsErr) {
          return reply(
            {
              error:
                (priorLogsErr as { message?: string }).message ??
                "Unable to inspect prior email delivery logs.",
            },
            500
          );
        }

        const sentTemplates = new Set(
          (priorLogs ?? [])
            .filter((l: any) => l?.status === "SENT" && typeof l?.template_key === "string")
            .map((l: any) => String(l.template_key))
        );
        adminAlreadySent = sentTemplates.has("support_admin_notification");
        ackAlreadySent = sentTemplates.has("support_acknowledgement");
      }

      if (adminAlreadySent && ackAlreadySent) {
        const { data: reconciledRow, error: reconcileErr } = await deps.adminClient
          .from("support_requests")
          .update({
            email_delivery_status: "DELIVERED",
            email_error: null,
            updated_at: new Date(nowMs).toISOString(),
          })
          .eq("id", requestRow.id)
          .select(SAFE_SUPPORT_REQUEST_COLUMNS)
          .single();

        if (reconcileErr) {
          return reply(
            {
              request: mapSafeSupportRequestRow(requestRow),
              emailDelivered: false,
              emailError:
                (reconcileErr as { message?: string }).message ??
                "Unable to reconcile support delivery status.",
            },
            500
          );
        }

        return reply({
          request: mapSafeSupportRequestRow(
            reconciledRow ?? { ...requestRow, email_delivery_status: "DELIVERED" }
          ),
          emailDelivered: true,
          emailError: null,
        });
      }

      if (!deps.supportInbox) {
        const { data: updatedNoInbox, error: updErr } = await deps.adminClient
          .from("support_requests")
          .update({
            email_delivery_status: "FAILED",
            email_error: "SGI_SUPPORT_EMAIL secret is not configured on backend.",
            updated_at: new Date(nowMs).toISOString(),
          })
          .eq("id", requestRow.id)
          .select(SAFE_SUPPORT_REQUEST_COLUMNS)
          .single();

        if (updErr) {
          return reply(
            {
              error: (updErr as { message?: string }).message ?? "Unable to update delivery status.",
            },
            500
          );
        }

        return reply({
          request: mapSafeSupportRequestRow(updatedNoInbox ?? requestRow),
          emailDelivered: false,
          emailError: "Support email destination (SGI_SUPPORT_EMAIL) is not configured yet.",
        });
      }

      const adminMail = adminAlreadySent
        ? null
        : await deps.sendEmail({
            to: deps.supportInbox,
            replyTo: requestRow.email,
            subject: `[SGI Support ${requestRow.request_code}] (${requestRow.category}) ${requestRow.subject}`,
            html: buildSupportHtml(
              `New Support Request · ${requestRow.request_code}`,
              `<p style="margin:0 0 14px;font-size:13.5px;line-height:1.6;color:#334155;">
                 <strong>Requester:</strong> ${escapeHtml(requestRow.student_name)} (${escapeHtml(requestRow.roll_number)})
               </p>
               <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate;overflow:hidden;font-size:13px;">
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:140px;border-bottom:1px solid #e2e8f0;">Request ID</td>
                   <td style="padding:9px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:700;color:#1a1a2e;border-bottom:1px solid #e2e8f0;">${escapeHtml(requestRow.request_code)}</td>
                 </tr>
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:140px;border-bottom:1px solid #e2e8f0;">Email</td>
                   <td style="padding:9px 14px;color:#0f3460;border-bottom:1px solid #e2e8f0;">${escapeHtml(requestRow.email)}</td>
                 </tr>
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:140px;border-bottom:1px solid #e2e8f0;">Category</td>
                   <td style="padding:9px 14px;color:#1a1a2e;border-bottom:1px solid #e2e8f0;">${escapeHtml(requestRow.category)}</td>
                 </tr>
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:140px;">Subject</td>
                   <td style="padding:9px 14px;font-weight:600;color:#1a1a2e;">${escapeHtml(requestRow.subject)}</td>
                 </tr>
               </table>
               <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;margin-bottom:6px;">Message Details</div>
               <div style="background-color:#f8fafc;border-left:4px solid #e94560;border-radius:6px;padding:12px 14px;font-size:13px;line-height:1.65;color:#1e293b;white-space:pre-wrap;">${escapeHtml(requestRow.message)}</div>`,
              deps.appUrl,
              {
                badge: "Admin Alert",
                badgeBg: "#e94560",
                preheader: `${requestRow.student_name} (${requestRow.roll_number}) submitted ${requestRow.request_code}`,
              }
            ),
            text: `Request ${requestRow.request_code}\nFrom: ${requestRow.student_name} (${requestRow.roll_number})\n${requestRow.message}`,
          });

      const ackMail = ackAlreadySent
        ? null
        : await deps.sendEmail({
            to: requestRow.email,
            subject: `SGI Support Request Received [${requestRow.request_code}]`,
            html: buildSupportHtml(
              `Support Request Received (${requestRow.request_code})`,
              `<p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#334155;">
                 Hello <strong>${escapeHtml(requestRow.student_name)}</strong>,
               </p>
               <p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#334155;">
                 We have logged your support request with reference <strong>${escapeHtml(requestRow.request_code)}</strong>. Our team will review it shortly.
               </p>
               <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate;overflow:hidden;font-size:13px;">
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:130px;border-bottom:1px solid #e2e8f0;">Ticket ID</td>
                   <td style="padding:9px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:700;color:#0f3460;border-bottom:1px solid #e2e8f0;">${escapeHtml(requestRow.request_code)}</td>
                 </tr>
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:130px;border-bottom:1px solid #e2e8f0;">Category</td>
                   <td style="padding:9px 14px;color:#1a1a2e;border-bottom:1px solid #e2e8f0;">${escapeHtml(requestRow.category)}</td>
                 </tr>
                 <tr>
                   <td style="background-color:#f8fafc;padding:9px 14px;font-weight:600;color:#475569;width:130px;">Subject</td>
                   <td style="padding:9px 14px;font-weight:600;color:#1a1a2e;">${escapeHtml(requestRow.subject)}</td>
                 </tr>
               </table>
               <p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">
                 You can track live updates directly in the Support &amp; Notifications section of your SGI portal.
               </p>`,
              deps.appUrl,
              {
                badge: "Ticket Logged",
                badgeBg: "#1d4ed8",
                preheader: `Your SGI support ticket ${requestRow.request_code} has been logged.`,
              }
            ),
            text: `We received your SGI support request ${requestRow.request_code}.`,
          });

      const logsToInsert: Array<Record<string, unknown>> = [];
      if (adminMail) {
        logsToInsert.push({
          support_request_id: requestRow.id,
          template_key: "support_admin_notification",
          recipient_email: deps.supportInbox,
          provider: adminMail.provider,
          status: adminMail.delivered ? "SENT" : "FAILED",
          provider_message_id: adminMail.messageId ?? null,
          error_message: adminMail.error ?? null,
        });
      }
      if (ackMail) {
        logsToInsert.push({
          support_request_id: requestRow.id,
          template_key: "support_acknowledgement",
          recipient_email: requestRow.email,
          provider: ackMail.provider,
          status: ackMail.delivered ? "SENT" : "FAILED",
          provider_message_id: ackMail.messageId ?? null,
          error_message: ackMail.error ?? null,
        });
      }

      let logErr: any = null;
      if (logsToInsert.length > 0) {
        const logRes = await deps.adminClient.from("email_delivery_logs").insert(logsToInsert);
        logErr = logRes.error;
      }

      const adminOk = adminAlreadySent || Boolean(adminMail?.delivered);
      const ackOk = ackAlreadySent || Boolean(ackMail?.delivered);
      const bothDelivered = adminOk && ackOk;
      const errorParts = [adminMail?.error, ackMail?.error];
      if (logErr) {
        errorParts.push(
          `Delivery log error: ${(logErr as { message?: string }).message ?? "insert failed"}`
        );
      }
      const combinedError = errorParts.filter(Boolean).join(" | ") || null;

      const { data: finalRow, error: updErr } = await deps.adminClient
        .from("support_requests")
        .update({
          email_delivery_status: bothDelivered ? "DELIVERED" : "FAILED",
          email_error: combinedError,
          updated_at: new Date(nowMs).toISOString(),
        })
        .eq("id", requestRow.id)
        .select(SAFE_SUPPORT_REQUEST_COLUMNS)
        .single();

      if (updErr || logErr) {
        return reply(
          {
            request: mapSafeSupportRequestRow(finalRow ?? requestRow),
            emailDelivered: false,
            emailError:
              combinedError ??
              (updErr as { message?: string } | null)?.message ??
              "Database logging failure.",
          },
          500
        );
      }

      return reply({
        request: mapSafeSupportRequestRow(finalRow ?? requestRow),
        emailDelivered: bothDelivered,
        emailError: combinedError,
      });
    } finally {
      if (activeRetryClaimToken && requestRow?.id) {
        let releaseSucceeded = false;
        let releaseOutcome = "";
        try {
          const releaseRes = await deps.adminClient.rpc("release_support_email_retry_claim", {
            p_request_id: requestRow.id,
            p_claim_token: activeRetryClaimToken,
          });
          if (releaseRes?.error) {
            releaseOutcome =
              (releaseRes.error as { message?: string }).message ?? "Release RPC returned an error.";
          } else if (releaseRes?.data !== true) {
            releaseOutcome =
              "Claim token was not matched or claim had already expired/released (data === false).";
          } else {
            releaseSucceeded = true;
          }
        } catch (releaseErr) {
          releaseOutcome =
            releaseErr instanceof Error
              ? releaseErr.message
              : "Release RPC threw an unexpected exception.";
        }

        if (!releaseSucceeded) {
          console.error(
            JSON.stringify({
              event: "support_email_retry_claim_release_failed",
              requestId: requestRow.id,
              releaseSucceeded: false,
              error: sanitizeSafeSupportLogText(releaseOutcome, [activeRetryClaimToken]),
            })
          );
        }
      }
    }
  } catch (err) {
    return reply(
      { error: err instanceof Error ? err.message : "Support email handler failed." },
      500
    );
  }
}
