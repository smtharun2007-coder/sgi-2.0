/**
 * Standardized 12-hour date & time formatting utilities for SGI 2.0.
 * All displayed timestamps use 12-hour AM/PM format consistently.
 */

export function formatDateTime12h(
  value: string | number | Date | null | undefined,
  fallback = ""
): string {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return typeof value === "string" ? value : fallback;
  }
  return parsed
    .toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

export function formatDateTimeCompact12h(
  value: string | number | Date | null | undefined,
  fallback = ""
): string {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return typeof value === "string" ? value : fallback;
  }
  return parsed
    .toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

export function formatLocalIsoDate(
  value: Date | number = new Date()
): string {
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function formatDateDDMMYYYY(
  value: string | number | Date | null | undefined,
  fallback = ""
): string {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const isoOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (isoOnly) {
      return `${isoOnly[3]}-${isoOnly[2]}-${isoOnly[1]}`;
    }
    if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) {
      return trimmed;
    }
  }
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return typeof value === "string" ? value : fallback;
  }
  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const yyyy = parsed.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export function formatDatesInTextDDMMYYYY(
  value: string | null | undefined,
  fallback = ""
): string {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value).replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    "$3-$2-$1"
  );
}

export function formatTime12h(
  value: string | number | Date | null | undefined,
  fallback = ""
): string {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return typeof value === "string" ? value : fallback;
  }
  return parsed
    .toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}
