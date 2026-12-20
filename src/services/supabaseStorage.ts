import {
  validateAnnouncementAttachmentFile,
  validateAnnouncementImageFile,
} from "@/domain/announcementSanitizer";
import { getSupabaseClient, isPreviewAuthEnabled, isSupabaseConfigured } from "@/lib/supabase";
import {
  buildRollScopedStorageObjectName,
  buildRollScopedUploadFileName,
} from "@/lib/uploadFileName";

export type PrivateBucketName = "sgi-avatars" | "sgi-attachments" | "sgi-support-attachments";

export interface StoredFileResult {
  bucket: PrivateBucketName;
  storagePath: string;
  fileName: string;
  previewUrl: string;
  storedInSupabase: boolean;
  mimeType: string;
  sizeBytes: number;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Unable to read ${file.name}.`));
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

/**
 * Validates and uploads a file to private Supabase Storage when active,
 * generating a short-lived signed URL rather than exposing public URLs.
 * Live callers for `sgi-avatars`, `sgi-attachments`, and `sgi-support-attachments`
 * MUST pass `folderPrefix` = the uploading user's `auth.uid()` to satisfy RLS ownership.
 * Gracefully falls back to local base64 Data URL when schema/buckets are not yet live.
 */
export async function uploadPrivateStorageFile(params: {
  file: File;
  bucket: PrivateBucketName;
  folderPrefix: string;
  ownerIdentifier?: string | null;
  fileCategory?: string;
  maxBytes?: number;
  previewEnabled?: boolean;
}): Promise<StoredFileResult> {
  const { file, bucket, folderPrefix, maxBytes, ownerIdentifier, fileCategory } = params;

  if (bucket === "sgi-avatars") {
    validateAnnouncementImageFile(file);
    const limitBytes = maxBytes ?? 2 * 1024 * 1024;
    if (file.size > limitBytes) {
      const limitLabel = limitBytes >= 1024 * 1024 ? `${Math.round(limitBytes / (1024 * 1024))} MB` : `${Math.round(limitBytes / 1024)} KB`;
      throw new Error(`Image "${file.name}" exceeds the ${limitLabel} limit.`);
    }
  } else {
    validateAnnouncementAttachmentFile(file);
  }

  const fileName = ownerIdentifier
    ? buildRollScopedUploadFileName({
        ownerIdentifier,
        category: fileCategory ?? "upload",
        originalFileName: file.name,
      })
    : file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const objectName = ownerIdentifier
    ? buildRollScopedStorageObjectName({
        ownerIdentifier,
        category: fileCategory ?? "upload",
        originalFileName: file.name,
      })
    : `${Date.now()}_${fileName}`;
  const storagePath = `${folderPrefix}/${objectName}`;
  const previewAllowed =
    !isSupabaseConfigured() && (params.previewEnabled ?? isPreviewAuthEnabled());
  const client = isSupabaseConfigured() ? getSupabaseClient() : null;

  if (client) {
    const { data: sess, error: sessErr } = await client.auth.getSession();
    if (sessErr || !sess.session) {
      throw new Error(
        "An active Supabase session is required to upload files to private Storage."
      );
    }

    const { error: uploadErr } = await client.storage
      .from(bucket)
      .upload(storagePath, file, { contentType: file.type, upsert: false });
    if (uploadErr) {
      throw new Error(
        uploadErr.message || `Failed to upload "${file.name}" to private storage bucket ${bucket}.`
      );
    }

    const { data: signed, error: signErr } = await client.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);
    if (signErr || !signed?.signedUrl) {
      throw new Error(
        signErr?.message || `Uploaded "${file.name}" but could not issue a private signed URL.`
      );
    }

    return {
      bucket,
      storagePath,
      fileName,
      previewUrl: signed.signedUrl,
      storedInSupabase: true,
      mimeType: file.type,
      sizeBytes: file.size,
    };
  }

  if (!previewAllowed) {
    throw new Error(
      "Private Supabase Storage is required in production. Local base64 browser uploads are disabled."
    );
  }

  return {
    bucket,
    storagePath,
    fileName,
    previewUrl: await fileToDataUrl(file),
    storedInSupabase: false,
    mimeType: file.type,
    sizeBytes: file.size,
  };
}

export async function resolvePrivateStorageImageUrl(
  bucket: PrivateBucketName,
  storedPath: string | null | undefined,
  expiresInSeconds = 3600
): Promise<{ url: string | null; error: string | null }> {
  const trimmed = storedPath?.trim() ?? "";
  if (!trimmed) {
    return { url: null, error: null };
  }

  if (trimmed.startsWith("data:image/")) {
    return { url: trimmed, error: null };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    if (trimmed.toLowerCase().includes("/object/public/")) {
      return {
        url: null,
        error: "Public Storage URLs are blocked for private profile media.",
      };
    }
    if (!trimmed.startsWith("https://")) {
      return {
        url: null,
        error: "Insecure non-HTTPS image URL rejected.",
      };
    }
    return { url: trimmed, error: null };
  }

  const normalized = trimmed
    .replace(/^\/+/, "")
    .replace(new RegExp(`^${bucket}/`), "");

  if (
    !normalized ||
    normalized.includes("..") ||
    !/^[a-zA-Z0-9._/-]+$/.test(normalized)
  ) {
    return {
      url: null,
      error: "Invalid private storage object path.",
    };
  }

  const client = isSupabaseConfigured() ? getSupabaseClient() : null;
  if (!client) {
    return {
      url: null,
      error: "Supabase Storage is not configured in this environment.",
    };
  }

  try {
    const { data: sess } = await client.auth.getSession();
    if (!sess.session) {
      return {
        url: null,
        error: "Authenticated Supabase session is required to load private profile media.",
      };
    }

    const { data, error } = await client.storage
      .from(bucket)
      .createSignedUrl(normalized, expiresInSeconds);

    if (error || !data?.signedUrl) {
      return {
        url: null,
        error: error?.message || `Unable to sign private ${bucket} media path.`,
      };
    }

    return { url: data.signedUrl, error: null };
  } catch (err) {
    return {
      url: null,
      error: err instanceof Error ? err.message : `Failed to access private ${bucket} asset.`,
    };
  }
}

export async function removePrivateStorageFile(
  bucket: PrivateBucketName,
  storagePath: string
): Promise<boolean> {
  if (!storagePath || storagePath.startsWith("data:") || storagePath.startsWith("http")) {
    return true;
  }
  const client = isSupabaseConfigured() ? getSupabaseClient() : null;
  if (!client) return true;
  try {
    const { data: sess } = await client.auth.getSession();
    if (!sess.session) return true;
    const { error } = await client.storage.from(bucket).remove([storagePath]);
    return !error;
  } catch {
    return false;
  }
}
