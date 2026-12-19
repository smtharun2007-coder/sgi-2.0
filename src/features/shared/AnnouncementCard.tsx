import {
  CalendarClock,
  CheckCircle2,
  Edit3,
  FileWarning,
  Megaphone,
  Send,
  Trash2,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isGoogleDriveUrl } from "@/domain/announcementSanitizer";
import { DocumentInlineDownloadTrigger, type ViewableDocument } from "@/features/shared/DocumentViewer";
import { RichTextContent } from "@/features/shared/RichTextEditor";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  isAnnouncementExpired,
  isAnnouncementScheduledForFuture,
} from "@/services/announcementStore";
import { resolvePrivateStorageImageUrl } from "@/services/supabaseStorage";
import type { AnnouncementAttachment, MentorAnnouncementItem } from "@/types/sgi";

export function toViewableAnnouncementAttachment(
  att: AnnouncementAttachment,
  subtitle: string
): ViewableDocument {
  const isDrive = isGoogleDriveUrl(att.previewUrl);
  if (att.storagePath && !isDrive) {
    const sign = async () => {
      const res = await resolvePrivateStorageImageUrl("sgi-attachments", att.storagePath, 3600);
      if (!res.url) {
        throw new Error(res.error || "Unable to access announcement attachment.");
      }
      return res.url;
    };
    return {
      name: att.name,
      url: /^https?:\/\/|^data:/i.test(att.previewUrl) ? att.previewUrl : null,
      kind: att.type,
      subtitle,
      resolveUrl: sign,
      resolveDownloadUrl: sign,
    };
  }
  return {
    name: att.name,
    url: att.previewUrl,
    kind: isDrive ? "document" : att.type,
    subtitle,
  };
}

interface AnnouncementCardProps {
  announcement: MentorAnnouncementItem;
  showStatus?: boolean;
  isPreview?: boolean;
  onPreviewDoc?: (doc: ViewableDocument) => void;
  onEdit?: (ann: MentorAnnouncementItem) => void;
  onDelete?: (ann: MentorAnnouncementItem) => void;
  onPublishDraft?: (ann: MentorAnnouncementItem) => void;
}

function formatDateTimeDisplay(value?: string): string | null {
  if (!value) return null;
  const formatted = formatDateTime12h(value);
  return formatted || null;
}

function PriorityBadge({ priority }: { priority?: MentorAnnouncementItem["priority"] }) {
  if (priority === "Urgent") {
    return (
      <Badge className="border-rose-300 bg-rose-500/15 text-rose-700 dark:border-rose-700 dark:text-rose-300">
        Urgent
      </Badge>
    );
  }
  if (priority === "Important") {
    return (
      <Badge className="border-amber-300 bg-amber-500/15 text-amber-700 dark:border-amber-700 dark:text-amber-300">
        Important
      </Badge>
    );
  }
  return null;
}

export function AnnouncementCard({
  announcement,
  showStatus = false,
  isPreview = false,
  onPreviewDoc,
  onEdit,
  onDelete,
  onPublishDraft,
}: AnnouncementCardProps) {
  const status = announcement.status ?? "PUBLISHED";
  const expired = isAnnouncementExpired(announcement);
  const scheduled = isAnnouncementScheduledForFuture(announcement);

  const audienceChips: string[] = [];
  if (announcement.targetRole) audienceChips.push(`Audience: ${announcement.targetRole}`);
  if (announcement.targetDepartment && announcement.targetDepartment !== "All") {
    audienceChips.push(announcement.targetDepartment);
  }
  if (announcement.targetBatch && announcement.targetBatch !== "All") {
    audienceChips.push(`Batch No: ${announcement.targetBatch}`);
  }
  if (announcement.targetYear && announcement.targetYear !== "All") {
    audienceChips.push(announcement.targetYear);
  }
  if (announcement.targetSection && announcement.targetSection !== "All") {
    audienceChips.push(`Sec ${announcement.targetSection}`);
  }
  if (announcement.recipientScope) {
    audienceChips.push(announcement.recipientScope);
  }

  const attachments = announcement.attachments ?? [];
  const publishLabel = formatDateTimeDisplay(announcement.publishAt);
  const expiryLabel = formatDateTimeDisplay(announcement.expiresAt);

  return (
    <article className="rounded-xl border border-border bg-card p-4 shadow-xs transition-colors sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/70 pb-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: `${announcement.color || "#3B82F6"}18`,
                color: announcement.color || "#3B82F6",
                borderColor: `${announcement.color || "#3B82F6"}40`,
              }}
            >
              <Megaphone className="h-3 w-3" />
              {announcement.type || "General Notice"}
            </span>
            <PriorityBadge priority={announcement.priority} />
            {showStatus && (
              <>
                {status === "DRAFT" ? (
                  <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">
                    Draft
                  </Badge>
                ) : expired ? (
                  <Badge variant="outline" className="border-rose-400 text-rose-700 dark:text-rose-300">
                    <FileWarning className="mr-1 h-3 w-3" />
                    Expired
                  </Badge>
                ) : scheduled ? (
                  <Badge variant="outline" className="border-indigo-400 text-indigo-700 dark:text-indigo-300">
                    <CalendarClock className="mr-1 h-3 w-3" />
                    Scheduled
                  </Badge>
                ) : (
                  <Badge variant="outline" className="border-emerald-400 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    Published
                  </Badge>
                )}
              </>
            )}
            {isPreview && (
              <Badge variant="secondary" className="text-[11px]">
                Recipient Preview
              </Badge>
            )}
          </div>

          <h3 className="text-base font-semibold leading-snug text-foreground">
            {announcement.title || "Untitled Announcement"}
          </h3>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {announcement.authorName && (
              <span>
                By <strong className="font-medium text-foreground">{announcement.authorName}</strong>
                {announcement.authorRole === "admin" ? " (Admin)" : " (Mentor)"}
              </span>
            )}
            {publishLabel ? (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="h-3 w-3" />
                {scheduled ? "Scheduled" : "Published"}: {publishLabel}
              </span>
            ) : status === "PUBLISHED" && announcement.createdAtLabel ? (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="h-3 w-3" />
                Published: {announcement.createdAtLabel}
              </span>
            ) : (
              announcement.createdAtLabel && <span>{announcement.createdAtLabel}</span>
            )}
            {expiryLabel && (
              <span className="inline-flex items-center gap-1">
                Expires: {expiryLabel}
              </span>
            )}
          </div>
        </div>

        {(onEdit || onDelete || onPublishDraft) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {onPublishDraft && status === "DRAFT" && (
              <Button
                type="button"
                size="sm"
                variant="default"
                onClick={() => onPublishDraft(announcement)}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Send className="h-3 w-3" />
                Publish
              </Button>
            )}
            {onEdit && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onEdit(announcement)}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Edit3 className="h-3 w-3" />
                Edit
              </Button>
            )}
            {onDelete && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onDelete(announcement)}
                className="h-7 gap-1 px-2 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-700"
              >
                <Trash2 className="h-3 w-3" />
                Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Rich-text body — Drive links inside body also open in the document preview modal */}
      <div
        className="py-3"
        onClick={(ev) => {
          if (!onPreviewDoc) return;
          const anchor = (ev.target as HTMLElement | null)?.closest("a");
          const href = anchor?.getAttribute("href");
          if (href && isGoogleDriveUrl(href)) {
            ev.preventDefault();
            onPreviewDoc({
              name: anchor?.textContent?.trim() || "Google Drive Document",
              url: href,
              kind: "document",
              subtitle: `Announcement · ${announcement.title}`,
            });
          }
        }}
      >
        <RichTextContent html={announcement.body} />
      </div>

      {/* Audience metadata & attachments footer */}
      {(audienceChips.length > 0 || attachments.length > 0) && (
        <div className="space-y-2.5 border-t border-border/60 pt-3">
          {audienceChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <Users className="h-3.5 w-3.5 shrink-0" />
              {audienceChips.map((chip) => (
                <span
                  key={chip}
                  className="rounded-md bg-muted/70 px-2 py-0.5 font-medium text-foreground/80"
                >
                  {chip}
                </span>
              ))}
              {announcement.recipientRolls && announcement.recipientRolls.length > 0 && (
                <span className="font-mono text-[11px]">
                  ({announcement.recipientRolls.join(", ")})
                </span>
              )}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Attachments ({attachments.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {attachments.map((att, idx) => (
                  <DocumentInlineDownloadTrigger
                    key={att.id ?? `${att.name}-${idx}`}
                    doc={toViewableAnnouncementAttachment(
                      att,
                      isGoogleDriveUrl(att.previewUrl)
                        ? `Google Drive · ${announcement.title}`
                        : `Announcement · ${announcement.title}`
                    )}
                    onPreview={(doc) => onPreviewDoc?.(doc)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
