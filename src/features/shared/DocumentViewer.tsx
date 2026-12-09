import * as React from "react";
import { AlertCircle, Download, Eye, FileText, Image as ImageIcon, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

export interface ViewableDocument {
  name: string;
  url?: string | null;
  resolveUrl?: () => Promise<string | null>;
  resolveDownloadUrl?: () => Promise<string | null>;
  kind?: "image" | "document";
  subtitle?: string;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp)$/i;

export function normalizeGoogleDrivePreviewUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || rawUrl === "#" || rawUrl.startsWith("about:")) return null;
  const trimmed = rawUrl.trim();
  const fileMatch = /https?:\/\/drive\.google\.com\/file\/d\/([^/?#]+)/i.exec(trimmed);
  if (fileMatch) {
    return `https://drive.google.com/file/d/${fileMatch[1]}/preview`;
  }
  const openIdMatch = /https?:\/\/drive\.google\.com\/(?:open|uc)\?[^#]*id=([^&#]+)/i.exec(trimmed);
  if (openIdMatch) {
    return `https://drive.google.com/file/d/${openIdMatch[1]}/preview`;
  }
  const docsMatch = /https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([^/?#]+)/i.exec(trimmed);
  if (docsMatch) {
    return `https://docs.google.com/${docsMatch[1]}/d/${docsMatch[2]}/preview`;
  }
  const folderMatch = /https?:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([^/?#]+)/i.exec(trimmed);
  if (folderMatch) {
    return `https://drive.google.com/embeddedfolderview?id=${folderMatch[1]}#list`;
  }
  return trimmed;
}

export function normalizeGoogleDriveDownloadUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || rawUrl === "#" || rawUrl.startsWith("about:")) return null;
  const trimmed = rawUrl.trim();
  const fileMatch = /https?:\/\/drive\.google\.com\/file\/d\/([^/?#]+)/i.exec(trimmed);
  if (fileMatch) {
    return `https://drive.google.com/uc?export=download&id=${fileMatch[1]}`;
  }
  const openIdMatch = /https?:\/\/drive\.google\.com\/(?:open|uc)\?[^#]*id=([^&#]+)/i.exec(trimmed);
  if (openIdMatch) {
    return `https://drive.google.com/uc?export=download&id=${openIdMatch[1]}`;
  }
  return trimmed;
}

export function isImageDocument(doc: ViewableDocument): boolean {
  if (doc.kind === "image") return true;
  if (doc.kind === "document") return false;
  if (doc.url && /https?:\/\/(drive|docs)\.google\.com\//i.test(doc.url)) return false;
  if (doc.url && doc.url.startsWith("data:image/")) return true;
  return IMAGE_EXT_RE.test(doc.name.trim());
}

export async function downloadDocumentAsset(doc: ViewableDocument): Promise<void> {
  const freshUrl = doc.resolveDownloadUrl
    ? await doc.resolveDownloadUrl()
    : doc.resolveUrl
      ? await doc.resolveUrl()
      : doc.url;
  const resolvedDownload = normalizeGoogleDriveDownloadUrl(freshUrl);
  if (!resolvedDownload) {
    throw new Error("Document download URL is unavailable for this attachment.");
  }
  if (typeof window === "undefined") return;
  const link = document.createElement("a");
  link.href = resolvedDownload;
  link.download = doc.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Standard Two-Action Document / Image Modal (Inline Preview + Download only; never opens new tabs).
 */
export function DocumentPreviewModal({
  doc,
  onClose,
}: {
  doc: ViewableDocument | null;
  onClose: () => void;
}) {
  const [resolvedDynamicUrl, setResolvedDynamicUrl] = React.useState<string | null>(null);
  const [resolving, setResolving] = React.useState(false);
  const [resolveError, setResolveError] = React.useState("");

  React.useEffect(() => {
    let active = true;
    setResolveError("");
    setResolvedDynamicUrl(null);
    if (!doc) {
      setResolving(false);
      return;
    }
    if (!doc.resolveUrl) {
      setResolving(false);
      return;
    }
    setResolving(true);
    void doc
      .resolveUrl()
      .then((nextUrl) => {
        if (!active) return;
        setResolvedDynamicUrl(nextUrl);
      })
      .catch((err) => {
        if (!active) return;
        setResolveError(
          err instanceof Error ? err.message : "Unable to generate signed document URL."
        );
      })
      .finally(() => {
        if (active) setResolving(false);
      });
    return () => {
      active = false;
    };
  }, [doc]);

  const effectiveUrl = doc?.resolveUrl ? resolvedDynamicUrl : doc?.url;
  const isImage = doc ? isImageDocument({ ...doc, url: effectiveUrl }) : false;
  const normalizedPreviewUrl = doc ? normalizeGoogleDrivePreviewUrl(effectiveUrl) : null;
  const hasRealUrl = Boolean(normalizedPreviewUrl);

  const handleDownload = async () => {
    if (!doc) return;
    setResolveError("");
    try {
      await downloadDocumentAsset(doc);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : "Failed to download document.");
    }
  };

  return (
    <Dialog
      open={Boolean(doc)}
      onOpenChange={(open) => !open && onClose()}
      title={doc?.name ?? "Document Preview"}
      description={doc?.subtitle ?? "Document preview with direct file download."}
      maxWidthClass="max-w-4xl"
      footer={
        doc && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={resolving || !hasRealUrl}
              onClick={() => void handleDownload()}
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </Button>
            <Button type="button" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        )
      }
    >
      {doc && (
        <>
          {resolveError && (
            <div
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{resolveError}</span>
            </div>
          )}
          {resolving ? (
            <div className="flex h-64 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Signing private Storage URL...</span>
            </div>
          ) : isImage && hasRealUrl ? (
            <div className="flex justify-center rounded-xl border border-border bg-muted/20 p-4">
              <img
                src={normalizedPreviewUrl!}
                alt={doc.name}
                className="max-h-[65vh] w-auto rounded-lg object-contain"
              />
            </div>
          ) : isImage ? (
            <div className="rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
              {doc.resolveUrl
                ? "Signed image preview is currently unavailable. Try closing and reopening or downloading again."
                : "Image preview unavailable because no valid document URL is attached."}
            </div>
          ) : hasRealUrl ? (
            <iframe
              src={
                normalizedPreviewUrl!.toLowerCase().includes(".pdf") &&
                !normalizedPreviewUrl!.includes("#")
                  ? `${normalizedPreviewUrl}#view=FitH`
                  : normalizedPreviewUrl!
              }
              title={`${doc.name} Preview`}
              allow="autoplay"
              className="h-[70vh] w-full rounded-lg border border-border bg-white"
            />
          ) : (
            <div className="rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
              {doc.resolveUrl
                ? "Signed preview is currently unavailable. Try closing and reopening or downloading again."
                : "Document preview is unavailable because no verified document URL is attached."}
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

/**
 * Clickable file pill providing exactly Inline Preview and Download actions.
 */
export function DocumentInlineDownloadTrigger({
  doc,
  onPreview,
}: {
  doc: ViewableDocument;
  onPreview: (doc: ViewableDocument) => void;
}) {
  const isImg = isImageDocument(doc);
  const [downloadErr, setDownloadErr] = React.useState("");
  const [downloading, setDownloading] = React.useState(false);

  const handleDownloadClick = async () => {
    setDownloadErr("");
    setDownloading(true);
    try {
      await downloadDocumentAsset(doc);
    } catch (err) {
      setDownloadErr(
        err instanceof Error ? err.message : "Failed to obtain signed download URL."
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background/90 px-2 py-1 text-[11px]">
        <button
          type="button"
          onClick={() => onPreview(doc)}
          className="inline-flex items-center gap-1.5 font-mono font-medium text-primary hover:underline"
          title={`Preview ${doc.name}`}
        >
          {isImg ? <ImageIcon className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
          <span>{doc.name}</span>
          <Eye className="h-3 w-3 opacity-80" />
        </button>
        <span className="text-border">|</span>
        <button
          type="button"
          disabled={downloading}
          onClick={() => void handleDownloadClick()}
          className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary disabled:opacity-50"
          title={`Download ${doc.name}`}
        >
          <Download className="h-3 w-3" />
          <span>{downloading ? "Preparing..." : "Download"}</span>
        </button>
      </div>
      {downloadErr && (
        <span role="alert" className="text-[11px] text-destructive">
          {downloadErr}
        </span>
      )}
    </div>
  );
}
