import DOMPurify from "dompurify";

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "sup",
  "sub",
  "ul",
  "ol",
  "li",
  "blockquote",
  "span",
  "mark",
  "a",
  "img",
  "div",
]);

const STRIP_WITH_CONTENT_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "form",
  "textarea",
  "select",
  "option",
  "noscript",
];

const SAFE_COLOR_RE =
  /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(0|1|0?\.\d+)\s*\)|inherit|transparent)$/i;
const SAFE_FONT_SIZE_RE = /^(12|13|14|16|18|20|24|28)px$|^(0\.75|0\.875|1|1\.125|1\.25|1\.5)rem$/i;
const SAFE_ALIGN_RE = /^(left|center|right|justify)$/i;
const SAFE_MARGIN_RE = /^\d{1,3}px$/i;

/**
 * Validates hyperlink URLs to prevent javascript:, vbscript:, or unsafe data: payloads.
 */
export function isSafeHyperlinkUrl(rawUrl: string): boolean {
  const cleaned = rawUrl.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!cleaned) return false;
  if (cleaned.startsWith("#") || cleaned.startsWith("/")) return true;
  try {
    const parsed = new URL(cleaned);
    return (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

/**
 * Validates image sources: allows https, http, relative /assets/, or safe raster data URLs (no SVG scripts).
 */
export function isSafeImageSource(rawSrc: string): boolean {
  const cleaned = rawSrc.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!cleaned) return false;
  if (cleaned.startsWith("/assets/")) return true;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(cleaned)) {
    return true;
  }
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Filters inline CSS declarations to a strict safe subset of formatting styles.
 */
export function sanitizeStyleDeclaration(rawStyle: string): string {
  const safeParts: string[] = [];
  for (const decl of rawStyle.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!val || /url\s*\(|expression\s*\(|@import|javascript:/i.test(val)) continue;

    if ((prop === "color" || prop === "background-color") && SAFE_COLOR_RE.test(val)) {
      safeParts.push(`${prop}: ${val}`);
    } else if (prop === "font-size" && SAFE_FONT_SIZE_RE.test(val)) {
      safeParts.push(`font-size: ${val}`);
    } else if (prop === "text-align" && SAFE_ALIGN_RE.test(val)) {
      safeParts.push(`text-align: ${val.toLowerCase()}`);
    } else if ((prop === "margin-left" || prop === "padding-left") && SAFE_MARGIN_RE.test(val)) {
      const px = Number.parseInt(val, 10);
      if (px >= 0 && px <= 240) {
        safeParts.push(`${prop}: ${px}px`);
      }
    }
  }
  return safeParts.join("; ");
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
 * Deterministic fallback sanitizer used when DOMPurify lacks a browser DOM (e.g., Node tests)
 * and paired with DOMPurify hooks inside the browser.
 */
function sanitizeHtmlStrictFallback(rawHtml: string): string {
  let out = rawHtml;
  for (const tag of STRIP_WITH_CONTENT_TAGS) {
    const pairRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const singleRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    out = out.replace(pairRe, "").replace(singleRe, "");
  }

  out = out.replace(/<!--[\s\S]*?-->/g, "");

  return out.replace(/<(\/?)([a-z0-9-]+)([^>]*)>/gi, (_full, closing: string, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (closing) return tag === "br" || tag === "img" ? "" : `</${tag}>`;

    const attrOut: string[] = [];
    const attrRe = /([a-z0-9-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gi;
    let match: RegExpExecArray | null;
    while ((match = attrRe.exec(rawAttrs)) !== null) {
      const name = match[1].toLowerCase();
      const val = (match[2] ?? match[3] ?? match[4] ?? "").trim();
      if (name.startsWith("on")) continue; // Block all event handlers

      if (name === "style") {
        const cleanStyle = sanitizeStyleDeclaration(val);
        if (cleanStyle) attrOut.push(`style="${escapeHtml(cleanStyle)}"`);
      } else if (tag === "a" && name === "href") {
        if (isSafeHyperlinkUrl(val)) {
          attrOut.push(`href="${escapeHtml(val)}"`);
        }
      } else if (tag === "img" && name === "src") {
        if (isSafeImageSource(val)) {
          attrOut.push(`src="${escapeHtml(val)}"`);
        }
      } else if (tag === "img" && (name === "alt" || name === "title")) {
        if (val) attrOut.push(`${name}="${escapeHtml(val)}"`);
      }
    }

    if (tag === "a") {
      if (attrOut.some((a) => a.startsWith("href="))) {
        attrOut.push('target="_blank"', 'rel="noopener noreferrer"');
      }
    }
    if (tag === "img" && !attrOut.some((a) => a.startsWith("src="))) {
      return "";
    }

    const joined = attrOut.length > 0 ? ` ${attrOut.join(" ")}` : "";
    return `<${tag}${joined}>`;
  });
}

let purifyHooksRegistered = false;
function ensureDomPurifyHooks(): void {
  if (purifyHooksRegistered || typeof window === "undefined") return;
  purifyHooksRegistered = true;

  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName === "style") {
      const safe = sanitizeStyleDeclaration(data.attrValue);
      if (!safe) {
        data.keepAttr = false;
      } else {
        data.attrValue = safe;
      }
      return;
    }
    if (node.nodeName === "A" && data.attrName === "href") {
      if (!isSafeHyperlinkUrl(data.attrValue)) {
        data.keepAttr = false;
      }
    }
    if (node.nodeName === "IMG" && data.attrName === "src") {
      if (!isSafeImageSource(data.attrValue)) {
        data.keepAttr = false;
      }
    }
  });

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "A") {
      const href = node.getAttribute("href");
      if (!href || !isSafeHyperlinkUrl(href)) {
        node.removeAttribute("href");
      } else {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (node.nodeName === "IMG") {
      const src = node.getAttribute("src");
      if (!src || !isSafeImageSource(src)) {
        node.parentNode?.removeChild(node);
      }
    }
  });
}

/**
 * Sanitizes announcement rich-text HTML cleanly across both browser DOMPurify and server/test runtimes.
 */
export function sanitizeAnnouncementHtml(input: string): string {
  if (!input) return "";
  const hasMarkup = /<\/?[a-z][\s\S]*>/i.test(input);
  const prepared = hasMarkup
    ? input
    : input
        .split(/\r?\n/)
        .map((line) => `<p>${escapeHtml(line) || "<br>"}</p>`)
        .join("");

  if (typeof window !== "undefined" && typeof DOMPurify.sanitize === "function") {
    ensureDomPurifyHooks();
    const cleaned = DOMPurify.sanitize(prepared, {
      ALLOWED_TAGS: Array.from(ALLOWED_TAGS),
      ALLOWED_ATTR: ["href", "target", "rel", "src", "alt", "title", "style"],
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: STRIP_WITH_CONTENT_TAGS,
    });
    return typeof cleaned === "string" ? cleaned : String(cleaned);
  }

  return sanitizeHtmlStrictFallback(prepared);
}

/**
 * Normalizes existing plain-text or rich-text announcement body safely for TipTap editor initialization.
 */
export function normalizeAnnouncementContentToHtml(raw: string): string {
  return sanitizeAnnouncementHtml(raw);
}

/**
 * Extracts readable plain text from sanitized announcement HTML (never leaves raw tags in notifications).
 */
export function extractAnnouncementPlainText(htmlOrPlain: string): string {
  if (!htmlOrPlain) return "";
  return htmlOrPlain
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|h1|h2|h3|li|div|blockquote)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Validates whether a URL is an HTTPS Google Drive or Google Docs link.
 */
export function isGoogleDriveUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === "https:" &&
      (host === "drive.google.com" || host === "docs.google.com")
    );
  } catch {
    return false;
  }
}

/**
 * Validates a Google Drive or Google Docs announcement attachment link.
 */
export function validateGoogleDriveAttachmentUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Enter a Google Drive or Google Docs URL.");
  }
  if (!isGoogleDriveUrl(trimmed)) {
    throw new Error(
      "Attachment link must be an HTTPS Google Drive or Google Docs URL (https://drive.google.com/... or https://docs.google.com/...)."
    );
  }
  return trimmed;
}

/**
 * Validates uploaded embedded images or announcement attachments (type & <= 5 MB).
 */
export function validateAnnouncementImageFile(file: File): void {
  const allowed = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
  if (!allowed.includes(file.type.toLowerCase())) {
    throw new Error("Embedded images must be PNG, JPG, WEBP, or GIF files.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error(`Image "${file.name}" exceeds the 5 MB size limit.`);
  }
}

export function validateAnnouncementAttachmentFile(file: File): void {
  const allowedExt = /\.(pdf|png|jpe?g|webp|gif|docx?|xlsx?|pptx?|txt|csv)$/i;
  if (!allowedExt.test(file.name)) {
    throw new Error(
      `Unsupported attachment format "${file.name}". Allowed: PDF, PNG, JPG, WEBP, GIF, DOC/DOCX, XLS/XLSX, PPT/PPTX, TXT, CSV.`
    );
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error(`Attachment "${file.name}" exceeds the 5 MB limit.`);
  }
}

/**
 * Validates local files uploaded to the private `sgi-attachments` bucket for announcements.
 */
export function validateLiveAnnouncementStorageAttachmentFile(file: File): void {
  const allowedExt = /\.(png|jpe?g|webp|gif|pdf)$/i;
  const allowedMime = new Set([
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/gif",
    "application/pdf",
  ]);
  if (!allowedExt.test(file.name) || (file.type && !allowedMime.has(file.type.toLowerCase()))) {
    throw new Error(
      `Unsupported live upload "${file.name}". Use PNG, JPG, WEBP, GIF, or PDF (max 5 MB), or attach a Google Drive link on the right.`
    );
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error(`File "${file.name}" exceeds the 5 MB limit.`);
  }
}
