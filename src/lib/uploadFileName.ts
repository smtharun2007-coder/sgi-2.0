export type AcademicDocTypeSlugSource = "CA_MARK_SHEET" | "RESULT_COPY";

export function sanitizeRollOrIdSlug(value: string | null | undefined): string {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return "";
  return raw.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function extractUploadExtension(fileName: string, fallbackExt = "bin"): string {
  const clean = String(fileName ?? "").trim();
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  if (match?.[1]) {
    return match[1].toLowerCase();
  }
  return fallbackExt.replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
}

export function buildAcademicDocumentDisplayFileName(params: {
  rollNo?: string | null;
  semesterNo: number;
  documentType: AcademicDocTypeSlugSource;
  extension: string;
  originalFileName?: string;
}): string {
  const rollSlug = sanitizeRollOrIdSlug(params.rollNo);
  const ext = params.extension.trim().toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
  if (!rollSlug) {
    return (params.originalFileName ?? `sem${params.semesterNo}.${ext}`).replace(/[^a-zA-Z0-9._ -]/g, "_");
  }
  const typeSlug =
    params.documentType === "CA_MARK_SHEET" ? "ca-mark-sheet" : "result-copy";
  return `${rollSlug}_sem${params.semesterNo}_${typeSlug}.${ext}`;
}

export function buildRollScopedUploadFileName(params: {
  ownerIdentifier?: string | null;
  category: string;
  originalFileName: string;
  fallbackExt?: string;
}): string {
  const ext = extractUploadExtension(params.originalFileName, params.fallbackExt);
  const ownerSlug = sanitizeRollOrIdSlug(params.ownerIdentifier);
  const categorySlug = sanitizeRollOrIdSlug(params.category) || "upload";
  if (!ownerSlug) {
    return params.originalFileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  }
  return `${ownerSlug}_${categorySlug}.${ext}`;
}

export function buildRollScopedStorageObjectName(params: {
  ownerIdentifier?: string | null;
  category: string;
  originalFileName: string;
  timestampMs?: number;
  fallbackExt?: string;
}): string {
  const ts = params.timestampMs ?? Date.now();
  const ext = extractUploadExtension(params.originalFileName, params.fallbackExt);
  const ownerSlug = sanitizeRollOrIdSlug(params.ownerIdentifier);
  const categorySlug = sanitizeRollOrIdSlug(params.category) || "upload";
  if (!ownerSlug) {
    const cleanFileName = params.originalFileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    return `${ts}_${cleanFileName}`;
  }
  return `${ownerSlug}_${categorySlug}_${ts}.${ext}`;
}
