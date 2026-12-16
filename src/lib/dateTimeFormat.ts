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
