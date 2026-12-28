export const SUPPORT_CATEGORIES = [
  "Login and Account",
  "Attendance",
  "Academics",
  "OD Applications",
  "LEAP",
  "SAP",
  "Coding Profiles",
  "Technical Issue",
  "Other",
] as const;

export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

export type SupportRequestStatus =
  | "Submitted"
  | "Received"
  | "In Progress"
  | "Resolved"
  | "Closed";

export type EmailDeliveryStatus = "PENDING" | "DELIVERED" | "FAILED";

export type EmailTemplateKey =
  | "password_recovery"
  | "password_reset_confirmation"
  | "support_acknowledgement"
  | "support_admin_notification"
  | "transactional_notice";

export const PASSWORD_RECOVERY_COOLDOWN_MS = 60 * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validates email format and rejects header-injection characters (CR/LF/null).
 */
export function validateSafeEmailAddress(rawEmail: string): string {
  const trimmed = rawEmail.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error("Enter a valid email address without line breaks or control characters.");
  }
  if (!EMAIL_RE.test(trimmed)) {
    throw new Error("Enter a valid registered email address (for example, name@kongu.edu).");
  }
  return trimmed.toLowerCase();
}

/**
 * Strips CR/LF to prevent SMTP/MIME header injection in email subjects and sender headers.
 */
export function sanitizeEmailHeader(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Validates strong SGI password rules on Reset Password & account security forms.
 */
export function evaluatePasswordStrength(password: string): {
  valid: boolean;
  checks: {
    minLength: boolean;
    hasUpper: boolean;
    hasLower: boolean;
    hasDigit: boolean;
  };
  errors: string[];
} {
  const checks = {
    minLength: password.length >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasDigit: /\d/.test(password),
  };
  const errors: string[] = [];
  if (!checks.minLength) errors.push("At least 8 characters");
  if (!checks.hasUpper) errors.push("At least 1 uppercase letter");
  if (!checks.hasLower) errors.push("At least 1 lowercase letter");
  if (!checks.hasDigit) errors.push("At least 1 number");

  return {
    valid: errors.length === 0,
    checks,
    errors,
  };
}

export function validateSupportSubmissionFields(input: {
  studentName: string;
  rollNumber: string;
  email: string;
  category: string;
  subject: string;
  message: string;
}): void {
  if (!input.studentName.trim() || !input.rollNumber.trim()) {
    throw new Error("Authenticated account identity is required.");
  }
  validateSafeEmailAddress(input.email);
  if (!SUPPORT_CATEGORIES.includes(input.category as SupportCategory)) {
    throw new Error("Select a valid support category.");
  }
  const sub = sanitizeEmailHeader(input.subject);
  if (sub.length < 3 || sub.length > 140) {
    throw new Error("Subject must be between 3 and 140 characters.");
  }
  if (input.message.trim().length < 10) {
    throw new Error("Describe your issue clearly (at least 10 characters).");
  }
}

export interface RenderedSgiEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * Responsive SGI branded HTML & plain-text email template builder preserving official
 * SGI — Student Growth Index & TH GROUPS identity.
 */
export function renderSgiEmailTemplate(
  templateKey: EmailTemplateKey,
  vars: Record<string, string | undefined>
): RenderedSgiEmail {
  const appBaseUrl = (vars.appBaseUrl || "https://sgi.thgroups.edu").replace(/\/+$/, "");
  const logoUrl = `${appBaseUrl}/assets/branding/sgi_icon.png`;

    const wrapHtml = (headline: string, bodyHtml: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <title>${escapeHtml(headline)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f4f6fb" style="background-color:#f4f6fb;padding:36px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:560px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 12px 32px rgba(15,23,42,0.06);">
          <tr>
            <td bgcolor="#e94560" style="height:4px;background-color:#e94560;background:linear-gradient(90deg,#e94560 0%,#be123c 45%,#1a1a2e 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:22px 32px 18px;border-bottom:1px solid #eef2f7;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="40" valign="middle">
                    <img src="${escapeHtml(logoUrl)}" alt="SGI Logo" width="38" height="38" style="display:block;border-radius:10px;border:1px solid #e2e8f0;background:#ffffff;padding:2px;" />
                  </td>
                  <td valign="middle" style="padding-left:12px;">
                    <div style="font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#1a1a2e;">SGI — Student Growth Index</div>
                    <div style="font-size:11.5px;color:#64748b;margin-top:1px;">TH GROUPS &middot; Academic &amp; Growth Portal</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:30px 32px 26px;">
              <h1 style="margin:0 0 12px;font-size:21px;line-height:1.28;font-weight:700;letter-spacing:-0.02em;color:#0f172a;">${escapeHtml(headline)}</h1>
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td bgcolor="#f8fafc" style="background-color:#f8fafc;border-top:1px solid #eef2f7;padding:16px 32px;font-size:11.5px;line-height:1.6;color:#64748b;">
              Sent securely by <strong style="color:#1a1a2e;">SGI — Student Growth Index</strong> (TH GROUPS). For your protection, never share verification links, OTPs, or recovery URLs with anyone.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  if (templateKey === "password_recovery") {
    const recoveryUrl = vars.recoveryUrl || `${appBaseUrl}/reset-password`;
    const subject = "SGI Password Recovery Request";
    const html = wrapHtml(
      "Reset Your SGI Account Password",
      `<p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#334155;">We received a request to reset the password for your <strong>SGI — Student Growth Index</strong> account.</p>
       <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#334155;">Select the button below to choose a new password and return safely to the portal:</p>
       <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 24px;">
         <tr>
           <td bgcolor="#e94560" style="border-radius:10px;background-color:#e94560;background:linear-gradient(135deg,#dc2626 0%,#e94560 100%);">
             <a href="${escapeHtml(recoveryUrl)}" style="display:inline-block;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:13px 26px;border-radius:10px;">Reset Password</a>
           </td>
         </tr>
       </table>
       <div style="margin:0 0 18px;padding:14px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
         <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;margin-bottom:6px;">Button not working? Copy this secure link</div>
         <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.5;word-break:break-all;color:#0f3460;">${escapeHtml(recoveryUrl)}</div>
       </div>
       <p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">This link expires automatically and can only be used once. If you did not request a password reset, no action is required and your password remains unchanged.</p>`
    );
    const text = `SGI — Student Growth Index (TH GROUPS)\n\nReset your password using this secure one-time link:\n${recoveryUrl}\n\nIf you did not request this, you can safely ignore this email.`;
    return { subject, html, text };
  }

  if (templateKey === "password_reset_confirmation") {
    const subject = "SGI Password Updated Successfully";
    const timestamp = vars.timestamp || new Date().toISOString();
    const html = wrapHtml(
      "Your Password Was Updated",
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Your SGI account password was updated on <strong>${escapeHtml(timestamp)}</strong>.</p>
       <p style="margin:0;font-size:13px;line-height:1.6;color:#475569;">If you did not perform this action, contact institutional support immediately.</p>`
    );
    const text = `Your SGI — Student Growth Index password was updated on ${timestamp}.`;
    return { subject, html, text };
  }

  if (templateKey === "support_admin_notification") {
    const reqCode = sanitizeEmailHeader(vars.requestCode || "SUP-NEW");
    const cat = sanitizeEmailHeader(vars.category || "General");
    const sub = sanitizeEmailHeader(vars.subject || "Support Query");
    const stuName = vars.studentName || "Student";
    const roll = vars.rollNumber || "N/A";
    const email = vars.email || "N/A";
    const msg = vars.message || "";
    const ts = vars.timestamp || new Date().toISOString();

    const subject = `[SGI Support ${reqCode}] (${cat}) ${sub}`;
    const html = wrapHtml(
      `New Support Request · ${reqCode}`,
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-size:13px;margin-bottom:14px;border:1px solid #e2e8f0;">
         <tr><td style="background:#f8fafc;font-weight:600;width:140px;">Request ID</td><td>${escapeHtml(reqCode)}</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Student</td><td>${escapeHtml(stuName)} (${escapeHtml(roll)})</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Registered Email</td><td>${escapeHtml(email)}</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Category</td><td>${escapeHtml(cat)}</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Subject</td><td>${escapeHtml(sub)}</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Submitted At</td><td>${escapeHtml(ts)}</td></tr>
       </table>
       <div style="background:#f8fafc;border-left:4px solid #e94560;padding:12px 14px;font-size:13px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(msg)}</div>`
    );
    const text = `New SGI Support Request ${reqCode}\nStudent: ${stuName} (${roll})\nEmail: ${email}\nCategory: ${cat}\nSubject: ${sub}\nSubmitted: ${ts}\n\n${msg}`;
    return { subject, html, text };
  }

  if (templateKey === "support_acknowledgement") {
    const reqCode = sanitizeEmailHeader(vars.requestCode || "SUP-NEW");
    const cat = sanitizeEmailHeader(vars.category || "General");
    const sub = sanitizeEmailHeader(vars.subject || "Support Query");
    const stuName = vars.studentName || "Student";

    const subject = `SGI Support Request Received [${reqCode}]`;
    const html = wrapHtml(
      `We Received Your Support Request (${reqCode})`,
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hello <strong>${escapeHtml(stuName)}</strong>,</p>
       <p style="margin:0 0 14px;font-size:14px;line-height:1.6;">Your support request has been logged under <strong>${escapeHtml(reqCode)}</strong>.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-size:13px;margin-bottom:14px;border:1px solid #e2e8f0;">
         <tr><td style="background:#f8fafc;font-weight:600;width:120px;">Category</td><td>${escapeHtml(cat)}</td></tr>
         <tr><td style="background:#f8fafc;font-weight:600;">Subject</td><td>${escapeHtml(sub)}</td></tr>
       </table>
       <p style="margin:0;font-size:13px;line-height:1.6;color:#475569;">Please quote reference <strong>${escapeHtml(reqCode)}</strong> in any follow-up communication or inspect status inside SGI → About &amp; Support.</p>`
    );
    const text = `Hello ${stuName},\nWe received your SGI support request (${reqCode}).\nCategory: ${cat}\nSubject: ${sub}\nQuote ${reqCode} for follow-up.`;
    return { subject, html, text };
  }

  // Generic transactional template
  const headline = vars.headline || "SGI Institutional Notification";
  const body = vars.message || "";
  return {
    subject: sanitizeEmailHeader(vars.subject || headline),
    html: wrapHtml(
      headline,
      `<p style="margin:0;font-size:14px;line-height:1.6;">${escapeHtml(body)}</p>`
    ),
    text: `${headline}\n\n${body}`,
  };
}
