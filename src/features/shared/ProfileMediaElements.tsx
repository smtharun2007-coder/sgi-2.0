import * as React from "react";
import { User } from "lucide-react";

interface ProfilePortraitFrameProps {
  src: string | null | undefined;
  alt: string;
  initials: string;
  className?: string;
  fit?: "contain" | "cover";
}

/**
 * Shared portrait presentation across Student Dashboard and Student Profile:
 * displays the uploaded photograph preserving its natural aspect ratio without stretching,
 * gracefully falling back to crisp initials when absent or failed to load.
 */
export function ProfilePortraitFrame({
  src,
  alt,
  initials,
  className = "h-24 w-24 sm:h-28 sm:w-28",
  fit = "contain",
}: ProfilePortraitFrameProps) {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  const showImage = Boolean(src && !failed);

  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border-2 border-border/80 bg-muted/25 shadow-sm ${className}`}
      style={
        showImage
          ? undefined
          : {
              background:
                "linear-gradient(135deg, var(--portal-bg-start), var(--primary))",
            }
      }
    >
      {showImage ? (
        <img
          src={src ?? undefined}
          alt={alt}
          onError={() => setFailed(true)}
          className={
            fit === "cover"
              ? "h-full w-full object-cover object-top"
              : "h-full w-full object-contain"
          }
        />
      ) : (
        <span className="font-display text-xl font-bold text-white sm:text-2xl">
          {initials}
        </span>
      )}
    </div>
  );
}

interface MentorAvatarBadgeProps {
  src: string | null | undefined;
  alt: string;
  size?: "sm" | "md" | "lg";
  fit?: "contain" | "cover";
}

/**
 * Shared mentor photograph badge with automatic fallback to a clean default avatar icon
 * when no uploaded mentor photo is present or private media fails to load.
 */
export function MentorAvatarBadge({
  src,
  alt,
  size = "sm",
  fit = "contain",
}: MentorAvatarBadgeProps) {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  const showImage = Boolean(src && !failed);
  const frameClasses =
    size === "lg"
      ? "h-20 w-20 sm:h-24 sm:w-24 rounded-2xl"
      : size === "md"
        ? "h-14 w-14 rounded-xl"
        : "h-12 w-12 rounded-full";
  const iconClasses = size === "lg" ? "h-9 w-9" : size === "md" ? "h-6 w-6" : "h-5 w-5";

  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden border border-border bg-muted/50 text-muted-foreground ${frameClasses}`}
    >
      {showImage ? (
        <img
          src={src ?? undefined}
          alt={alt}
          onError={() => setFailed(true)}
          className={
            fit === "cover"
              ? "h-full w-full object-cover object-top"
              : "h-full w-full object-contain"
          }
        />
      ) : (
        <User className={iconClasses} aria-hidden="true" />
      )}
    </div>
  );
}

interface StudentSignatureFrameProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
}

/**
 * Shared digital signature container maintaining natural aspect ratio without clipping or stretching.
 */
export function StudentSignatureFrame({
  src,
  alt,
  className = "h-14 w-44 sm:h-16 sm:w-52",
}: StudentSignatureFrameProps) {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  const showImage = Boolean(src && !failed);

  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white px-2.5 py-1.5 shadow-xs ${className}`}
    >
      {showImage ? (
        <img
          src={src ?? undefined}
          alt={alt}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <span className="text-[11px] font-medium text-slate-500">
          {failed ? "Signature unavailable" : "No signature uploaded"}
        </span>
      )}
    </div>
  );
}
