import * as React from "react";
import { SkipForward } from "lucide-react";

const INTRO_SESSION_KEY = "sgi_opening_video_seen";
const MAX_INTRO_FALLBACK_MS = 18_000;

function shouldShowOpeningVideo(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "")) {
    return false;
  }
  try {
    const pathname = window.location.pathname || "";
    const hash = window.location.hash || "";
    // Never interrupt password recovery flows
    if (pathname.startsWith("/reset-password") || hash.includes("type=recovery")) {
      return false;
    }
    return window.sessionStorage.getItem(INTRO_SESSION_KEY) !== "1";
  } catch {
    return false;
  }
}

export function AppLaunchVideoIntro() {
  const [visible, setVisible] = React.useState<boolean>(() => shouldShowOpeningVideo());
  const [fadingOut, setFadingOut] = React.useState(false);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const dismissedRef = React.useRef(false);

  const dismiss = React.useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    try {
      window.sessionStorage.setItem(INTRO_SESSION_KEY, "1");
    } catch {
      // Ignore storage quota / private mode failures
    }
    setFadingOut(true);
    window.setTimeout(() => {
      setVisible(false);
    }, 450);
  }, []);

  React.useEffect(() => {
    if (!visible) return;
    const safetyTimer = window.setTimeout(() => {
      dismiss();
    }, MAX_INTRO_FALLBACK_MS);

    const videoEl = videoRef.current;
    if (videoEl && typeof videoEl.play === "function") {
      try {
        const playResult = videoEl.play();
        if (playResult && typeof playResult.catch === "function") {
          playResult.catch(() => {
            // If strict browser autoplay blocks muted playback, proceed smoothly to app
            dismiss();
          });
        }
      } catch {
        dismiss();
      }
    }

    return () => {
      window.clearTimeout(safetyTimer);
    };
  }, [dismiss, visible]);

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="SGI Opening Video"
      className={`fixed inset-0 z-[100] flex items-center justify-center bg-[#090d16] transition-opacity duration-500 ${
        fadingOut ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <video
        ref={videoRef}
        src="/assets/branding/samv1.mp4"
        autoPlay
        muted
        playsInline
        preload="auto"
        onEnded={dismiss}
        onError={dismiss}
        className="h-full w-full object-cover"
      />

      <button
        type="button"
        onClick={dismiss}
        className="fixed right-5 top-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-black/55 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur-sm transition-colors hover:bg-black/80"
      >
        <span>Skip</span>
        <SkipForward className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
