import * as React from "react";

const INTRO_SESSION_KEY = "sgi_opening_video_seen";
const MAX_INTRO_FALLBACK_MS = 18_000;

export function isStandalonePwaLaunch(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const standaloneMedia =
      typeof window.matchMedia === "function" &&
      (window.matchMedia("(display-mode: standalone)").matches ||
        window.matchMedia("(display-mode: fullscreen)").matches);
    const iosStandalone =
      (window.navigator as { standalone?: boolean } | undefined)?.standalone === true;
    return Boolean(standaloneMedia || iosStandalone);
  } catch {
    return false;
  }
}

export function shouldShowOpeningVideo(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "")) {
    return false;
  }
  if (!isStandalonePwaLaunch()) {
    return false;
  }
  try {
    const pathname = window.location.pathname || "";
    const hash = window.location.hash || "";
    // Never interrupt password recovery links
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
      // Ignore storage failures in restricted modes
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
            // If browser/OS policy blocks muted autoplay, proceed cleanly into app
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
    </div>
  );
}
