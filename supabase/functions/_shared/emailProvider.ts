/**
 * SGI 2.0 — Pluggable Server-Side Email Provider Abstraction (Hosted Edge Runtime)
 *
 * Hosted Supabase Edge Functions block outbound SMTP ports (25, 465, 587).
 * Therefore:
 *  - "gmail_api" : HTTPS Gmail REST API using OAuth2 refresh token (default)
 *  - "resend"    : HTTPS Resend REST API (`api.resend.com/emails`)
 *  - "gmail_smtp": Intentionally disabled in Edge Functions (keep Gmail SMTP strictly
 *                  for Supabase Auth SMTP settings). Never silently falls back to SMTP.
 *
 * Security: Reads secrets solely from envGet/Deno.env; never logs secrets or tokens.
 */

export type EmailProviderName = "gmail_api" | "resend" | "gmail_smtp";

export interface EmailSendPayload {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

export interface EmailDeliveryResult {
  delivered: boolean;
  provider: EmailProviderName;
  messageId?: string;
  error?: string;
}

export interface EmailProviderDeps {
  envGet?: (key: string) => string | undefined;
  fetchImpl?: typeof fetch;
}

function cleanHeader(val: string): string {
  return val.replace(/[\r\n\x00-\x1F\x7F]+/g, " ").trim();
}

function base64EncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Encodes non-ASCII MIME header values using RFC 2047 UTF-8 Base64 encoded-words (`=?UTF-8?B?...?=`)
 * while leaving printable ASCII headers unencoded and folding long values on code-point boundaries.
 */
export function encodeMimeHeaderValue(val: string, headerPrefixLength = 0): string {
  const cleaned = cleanHeader(val);
  if (!cleaned) return "";
  if (!/[^\x20-\x7E]/.test(cleaned)) {
    return cleaned;
  }

  const encoder = new TextEncoder();
  const ENCODED_WORD_OVERHEAD = 12; // "=?UTF-8?B?" (10) + "?=" (2)
  const MAX_LINE_LEN = 76;
  const MAX_WORD_LEN = 75; // RFC 2047 §2 limit per encoded-word
  const continuationMaxBytes =
    Math.floor((Math.min(MAX_WORD_LEN, MAX_LINE_LEN - 1) - ENCODED_WORD_OVERHEAD) / 4) * 3; // 45 bytes -> 72 chars
  const firstAvailableChars = Math.min(
    MAX_WORD_LEN,
    Math.max(24, MAX_LINE_LEN - Math.max(0, headerPrefixLength))
  );
  const firstMaxBytes = Math.max(
    6,
    Math.floor((firstAvailableChars - ENCODED_WORD_OVERHEAD) / 4) * 3
  );

  const words: string[] = [];
  let chunkBytes: number[] = [];
  let maxBytes = firstMaxBytes;

  for (const ch of cleaned) {
    const chBytes = encoder.encode(ch);
    if (chunkBytes.length > 0 && chunkBytes.length + chBytes.length > maxBytes) {
      words.push(`=?UTF-8?B?${base64EncodeBytes(new Uint8Array(chunkBytes))}?=`);
      chunkBytes = [];
      maxBytes = continuationMaxBytes;
    }
    for (let i = 0; i < chBytes.length; i++) {
      chunkBytes.push(chBytes[i]);
    }
  }
  if (chunkBytes.length > 0) {
    words.push(`=?UTF-8?B?${base64EncodeBytes(new Uint8Array(chunkBytes))}?=`);
  }

  return words.join("\r\n ");
}

/**
 * Formats an RFC 5322 `From` mailbox header with RFC 2047 encoding for non-ASCII display names
 * and normal email address formatting (never quoting an encoded-word per RFC 2047 §5).
 */
export function formatMimeFromHeader(senderName: string, senderEmail: string): string {
  const cleanName = cleanHeader(senderName);
  const cleanEmail = cleanHeader(senderEmail);
  if (!cleanName) return cleanEmail;

  if (!/[^\x20-\x7E]/.test(cleanName)) {
    const escapedAscii = cleanName.replace(/([\\"])/g, "\\$1");
    return `"${escapedAscii}" <${cleanEmail}>`;
  }

  const encodedName = encodeMimeHeaderValue(cleanName, "From: ".length);
  const addressPart = `<${cleanEmail}>`;
  const lastLine = `From: ${encodedName}`.split("\r\n").pop() ?? "";
  if (lastLine.length + 1 + addressPart.length <= 76) {
    return `${encodedName} ${addressPart}`;
  }
  return `${encodedName}\r\n ${addressPart}`;
}

function base64UrlEncodeUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return base64EncodeBytes(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const EMAIL_FETCH_TIMEOUT_MS = 10_000;

async function fetchEmailApiWithTimeout(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit
): Promise<Response> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), EMAIL_FETCH_TIMEOUT_MS)
    : undefined;
  try {
    return await doFetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function readEnv(key: string, deps?: EmailProviderDeps): string {
  if (deps?.envGet) return (deps.envGet(key) || "").trim();
  const denoObj = (globalThis as { Deno?: { env?: { get: (k: string) => string | undefined } } }).Deno;
  return (denoObj?.env?.get(key) || "").trim();
}

async function sendViaGmailApi(
  payload: EmailSendPayload,
  deps?: EmailProviderDeps
): Promise<EmailDeliveryResult> {
  const clientId = readEnv("GMAIL_OAUTH_CLIENT_ID", deps);
  const clientSecret = readEnv("GMAIL_OAUTH_CLIENT_SECRET", deps);
  const refreshToken = readEnv("GMAIL_OAUTH_REFRESH_TOKEN", deps);
  const senderEmail = readEnv("SGI_SENDER_EMAIL", deps) || readEnv("GMAIL_SMTP_USER", deps);
  const senderName = readEnv("SGI_SENDER_NAME", deps) || "SGI — Student Growth Index";

  if (!clientId || !clientSecret || !refreshToken || !senderEmail) {
    return {
      delivered: false,
      provider: "gmail_api",
      error:
        "Gmail API secrets (GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN, SGI_SENDER_EMAIL) are not configured on backend.",
    };
  }

  const doFetch = deps?.fetchImpl ?? fetch;

  try {
    const tokenRes = await fetchEmailApiWithTimeout(doFetch, "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!tokenRes.ok) {
      const errorBody = await tokenRes.json().catch(() => ({}));
      const googleError = String(errorBody?.error ?? "unknown_error");
      const googleDescription = String(
        errorBody?.error_description ?? "No description provided.",
      );

      return {
        delivered: false,
        provider: "gmail_api",
        error: `Gmail OAuth token exchange failed (HTTP ${tokenRes.status}): ${googleError} - ${googleDescription}`,
      };
    }

    const tokenJson = await tokenRes.json();
    const accessToken = tokenJson?.access_token;
    if (!accessToken) {
      return {
        delivered: false,
        provider: "gmail_api",
        error: "Gmail OAuth access token missing in response.",
      };
    }

    const headers = [
      `From: ${formatMimeFromHeader(senderName, senderEmail)}`,
      `To: ${cleanHeader(payload.to)}`,
      payload.replyTo ? `Reply-To: ${cleanHeader(payload.replyTo)}` : null,
      `Subject: ${encodeMimeHeaderValue(payload.subject, "Subject: ".length)}`,
      "MIME-Version: 1.0",
      'Content-Type: text/html; charset="UTF-8"',
    ]
      .filter(Boolean)
      .join("\r\n");

    const rawMime = `${headers}\r\n\r\n${payload.html}`;
    const sendRes = await fetchEmailApiWithTimeout(
      doFetch,
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: base64UrlEncodeUtf8(rawMime) }),
      }
    );

    if (!sendRes.ok) {
      return {
        delivered: false,
        provider: "gmail_api",
        error: `Gmail API send failed (HTTP ${sendRes.status}).`,
      };
    }
    const sendJson = await sendRes.json();
    return {
      delivered: true,
      provider: "gmail_api",
      messageId: sendJson?.id,
    };
  } catch (err) {
    return {
      delivered: false,
      provider: "gmail_api",
      error: err instanceof Error ? err.message : "Gmail API request error.",
    };
  }
}

async function sendViaResend(
  payload: EmailSendPayload,
  deps?: EmailProviderDeps
): Promise<EmailDeliveryResult> {
  const apiKey = readEnv("RESEND_API_KEY", deps);
  const senderEmail = readEnv("SGI_SENDER_EMAIL", deps);
  const senderName = readEnv("SGI_SENDER_NAME", deps) || "SGI — Student Growth Index";

  if (!apiKey || !senderEmail) {
    return {
      delivered: false,
      provider: "resend",
      error: "Resend API secrets (RESEND_API_KEY, SGI_SENDER_EMAIL) are not configured on backend.",
    };
  }

  const doFetch = deps?.fetchImpl ?? fetch;

  try {
    const res = await fetchEmailApiWithTimeout(doFetch, "https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${cleanHeader(senderName)} <${cleanHeader(senderEmail)}>`,
        to: [cleanHeader(payload.to)],
        reply_to: payload.replyTo ? cleanHeader(payload.replyTo) : undefined,
        subject: cleanHeader(payload.subject),
        html: payload.html,
        text: payload.text,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        delivered: false,
        provider: "resend",
        error: data?.message ?? `Resend API failed (HTTP ${res.status}).`,
      };
    }
    return {
      delivered: true,
      provider: "resend",
      messageId: data?.id,
    };
  } catch (err) {
    return {
      delivered: false,
      provider: "resend",
      error: err instanceof Error ? err.message : "Resend transport error.",
    };
  }
}

export async function sendTransactionalEmail(
  payload: EmailSendPayload,
  deps?: EmailProviderDeps
): Promise<EmailDeliveryResult> {
  const configured = (readEnv("EMAIL_PROVIDER", deps) || "gmail_api").toLowerCase();

  if (configured === "gmail_smtp") {
    return {
      delivered: false,
      provider: "gmail_smtp",
      error:
        "EMAIL_PROVIDER=gmail_smtp is unsupported on hosted Supabase Edge Functions because outbound SMTP ports (25, 465, 587) are blocked. Configure EMAIL_PROVIDER=gmail_api (HTTPS OAuth2) or EMAIL_PROVIDER=resend for Edge delivery, and keep Gmail SMTP for Supabase Auth SMTP settings only.",
    };
  }

  if (configured === "resend") return sendViaResend(payload, deps);
  if (configured === "gmail_api") return sendViaGmailApi(payload, deps);

  return {
    delivered: false,
    provider: "gmail_api",
    error: `Unsupported EMAIL_PROVIDER "${configured}". Use "gmail_api" or "resend".`,
  };
}
