import * as React from "react";
import { AlertCircle, Image as ImageIcon, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  DocumentInlineDownloadTrigger,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import {
  createAcademicDocumentSignedUrl,
  formatDocumentSizeLabel,
  getAcademicFormatLabel,
  isAcademicImageMimeOrName,
} from "@/services/academicDocumentService";
import { formatDateTime12h } from "@/lib/dateTimeFormat";

export interface SignedAcademicDocumentCardProps {
  fileName: string;
  storagePath: string;
  studentId?: string;
  semesterNo?: number;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  documentTypeLabel: string;
  reopenCycle?: number;
  statusLabel?: string;
  createdAt?: string;
  onPreview: (doc: ViewableDocument) => void;
  signUrl?: (params: {
    storagePath: string;
    expectedStudentId?: string;
    expectedSemesterNo?: number;
    downloadFileName?: string;
  }) => Promise<{ signedUrl: string }>;
}

/**
 * Renders a persisted CA Mark Sheet or Result Copy card (PDF, JPEG, or PNG)
 * using short-lived signed URLs for authorized inline preview & download.
 */
export function SignedAcademicDocumentCard({
  fileName,
  storagePath,
  studentId,
  semesterNo,
  mimeType,
  fileSizeBytes,
  documentTypeLabel,
  reopenCycle,
  statusLabel,
  createdAt,
  onPreview,
  signUrl = createAcademicDocumentSignedUrl,
}: SignedAcademicDocumentCardProps) {
  const isImage = isAcademicImageMimeOrName(mimeType, fileName || storagePath);
  const formatLabel = getAcademicFormatLabel(mimeType, fileName || storagePath);
  const sizeLabel =
    typeof fileSizeBytes === "number" && fileSizeBytes > 0
      ? formatDocumentSizeLabel(fileSizeBytes)
      : "—";

  const [thumbUrl, setThumbUrl] = React.useState<string | null>(null);
  const [thumbLoading, setThumbLoading] = React.useState(false);
  const [thumbError, setThumbError] = React.useState("");

  React.useEffect(() => {
    let active = true;
    setThumbUrl(null);
    setThumbError("");
    if (!isImage || !storagePath.trim()) {
      setThumbLoading(false);
      return;
    }
    const refreshThumb = () => {
      setThumbLoading(true);
      void signUrl({
        storagePath,
        expectedStudentId: studentId,
        expectedSemesterNo: semesterNo,
      })
        .then((res) => {
          if (!active) return;
          setThumbUrl(res.signedUrl);
        })
        .catch((err) => {
          if (!active) return;
          setThumbError(
            err instanceof Error ? err.message : "Unable to load signed image preview."
          );
        })
        .finally(() => {
          if (active) setThumbLoading(false);
        });
    };
    refreshThumb();
    const timer = window.setInterval(refreshThumb, 240_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isImage, storagePath, studentId, semesterNo, signUrl]);

  const viewableDoc: ViewableDocument = {
    name: fileName,
    kind: isImage ? "image" : "document",
    subtitle: `${documentTypeLabel} · ${formatLabel} · ${sizeLabel}${
      reopenCycle !== undefined ? ` · Cycle ${reopenCycle}` : ""
    }`,
    resolveUrl: async () => {
      const signed = await signUrl({
        storagePath,
        expectedStudentId: studentId,
        expectedSemesterNo: semesterNo,
      });
      return signed.signedUrl;
    },
    resolveDownloadUrl: async () => {
      const signed = await signUrl({
        storagePath,
        expectedStudentId: studentId,
        expectedSemesterNo: semesterNo,
        downloadFileName: fileName,
      });
      return signed.signedUrl;
    },
  };

  return (
    <div className="space-y-2 rounded-lg border border-border/80 bg-background/80 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className="font-mono text-[10px]">
          {formatLabel}
        </Badge>
        <Badge variant="secondary" className="font-mono text-[10px]">
          {sizeLabel}
        </Badge>
        {statusLabel && (
          <Badge
            variant={statusLabel === "ARCHIVED" ? "outline" : "success"}
            className="text-[10px]"
          >
            {statusLabel}
          </Badge>
        )}
        {reopenCycle !== undefined && (
          <span className="font-mono text-[10px] text-muted-foreground">
            Cycle {reopenCycle}
          </span>
        )}
      </div>

      {isImage && (
        <div className="overflow-hidden rounded-lg border border-border/70 bg-muted/25">
          {thumbLoading ? (
            <div className="flex h-28 items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              <span>Signing image preview...</span>
            </div>
          ) : thumbUrl ? (
            <button
              type="button"
              onClick={() => onPreview(viewableDoc)}
              className="block w-full cursor-pointer text-left transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              title={`Click to enlarge ${fileName}`}
            >
              <img
                src={thumbUrl}
                alt={`${documentTypeLabel}: ${fileName}`}
                className="h-32 w-full bg-white object-contain p-1"
              />
            </button>
          ) : (
            <div className="flex h-20 items-center justify-center gap-1.5 px-2 text-[11px] text-muted-foreground">
              {thumbError ? (
                <>
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                  <span className="truncate text-destructive">{thumbError}</span>
                </>
              ) : (
                <>
                  <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>Image preview unavailable</span>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <DocumentInlineDownloadTrigger doc={viewableDoc} onPreview={onPreview} />

      {createdAt && (
        <div className="font-mono text-[10px] text-muted-foreground">
          Saved {formatDateTime12h(createdAt)}
        </div>
      )}
    </div>
  );
}
