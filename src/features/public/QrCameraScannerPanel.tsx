import * as React from "react";
import { AlertCircle, Camera, Loader2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export type ParsedQrScanResult =
  | { type: "verificationId"; value: string }
  | { type: "invalid"; reason: string };

export function parseQrVerificationPayload(rawData: string): ParsedQrScanResult {
  const trimmed = String(rawData ?? "").trim();
  if (!trimmed) {
    return { type: "invalid", reason: "Empty QR code detected." };
  }
  const verifyPathMatch = /\/verify\/([a-f0-9]{32})\b/i.exec(trimmed);
  if (verifyPathMatch?.[1]) {
    return { type: "verificationId", value: verifyPathMatch[1].toLowerCase() };
  }
  if (/^[a-f0-9]{32}$/i.test(trimmed)) {
    return { type: "verificationId", value: trimmed.toLowerCase() };
  }
  return {
    type: "invalid",
    reason:
      "Not a valid SGI verification QR code. Point your camera at the QR code on the bottom-right of an official SGI report.",
  };
}

interface QrCameraScannerPanelProps {
  onDetectedVerificationId: (verificationId: string) => void;
  onClose: () => void;
}

export function QrCameraScannerPanel({
  onDetectedVerificationId,
  onClose,
}: QrCameraScannerPanelProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const rafTimerRef = React.useRef<number | null>(null);
  const activeRef = React.useRef(true);

  const [cameraState, setCameraState] = React.useState<
    "requesting" | "scanning" | "error"
  >("requesting");
  const [cameraError, setCameraError] = React.useState("");
  const [scanWarning, setScanWarning] = React.useState("");
  const [attemptKey, setAttemptKey] = React.useState(0);

  const stopCamera = React.useCallback(() => {
    if (rafTimerRef.current !== null) {
      window.clearTimeout(rafTimerRef.current);
      rafTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  React.useEffect(() => {
    activeRef.current = true;
    let cancelled = false;

    const startScanner = async () => {
      setCameraState("requesting");
      setCameraError("");
      setScanWarning("");

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setCameraState("error");
        setCameraError(
          "Live camera scanning is unavailable in this browser context. Scan the QR code using your phone camera app or upload the printed PDF below."
        );
        return;
      }

      try {
        const [{ default: jsQR }, stream] = await Promise.all([
          import("jsqr"),
          navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          }),
        ]);

        if (cancelled || !activeRef.current) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stopCamera();
          return;
        }
        video.srcObject = stream;
        video.setAttribute("playsinline", "true");
        await video.play();
        if (cancelled || !activeRef.current) return;

        setCameraState("scanning");

        let lastInvalidRaw = "";
        const tickScan = () => {
          if (cancelled || !activeRef.current) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            const ctx = c.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const imgData = ctx.getImageData(0, 0, c.width, c.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height, {
                inversionAttempts: "attemptBoth",
              });
              if (code?.data) {
                const parsed = parseQrVerificationPayload(code.data);
                if (parsed.type === "verificationId") {
                  stopCamera();
                  onDetectedVerificationId(parsed.value);
                  return;
                }
                if (code.data !== lastInvalidRaw) {
                  lastInvalidRaw = code.data;
                  setScanWarning(parsed.reason);
                }
              }
            }
          }
          rafTimerRef.current = window.setTimeout(tickScan, 140);
        };

        rafTimerRef.current = window.setTimeout(tickScan, 180);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : "";
        setCameraState("error");
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          setCameraError(
            "Camera permission was denied. Allow camera access in browser settings and retry, or upload the printed PDF file directly."
          );
        } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          setCameraError(
            "No camera device was detected on this device. Upload the printed PDF file below to verify."
          );
        } else {
          setCameraError(
            "Unable to start the camera scanner. Upload the printed PDF file or scan with your phone camera."
          );
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      activeRef.current = false;
      stopCamera();
    };
  }, [attemptKey, onDetectedVerificationId, stopCamera]);

  return (
    <Card className="sgi-animate-fade-up overflow-hidden border-primary/35 shadow-md print:hidden">
      <CardHeader className="flex flex-row items-center justify-between gap-3 border-b border-border/70 bg-muted/30 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/12 text-primary">
            <Camera className="h-4 w-4" />
          </div>
          <div>
            <CardTitle className="text-sm font-bold">Live QR Code Scanner</CardTitle>
            <p className="text-[11px] text-muted-foreground">
              Align the SGI report&apos;s QR code inside the frame below
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="h-8 gap-1 px-2.5 text-xs"
        >
          <X className="h-3.5 w-3.5" />
          Close
        </Button>
      </CardHeader>

      <CardContent className="space-y-3 p-4 sm:p-5">
        {cameraState === "error" ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-5 py-8 text-center">
            <AlertCircle className="h-8 w-8 text-destructive" />
            <p className="max-w-md text-xs leading-relaxed text-destructive">
              {cameraError}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setAttemptKey((k) => k + 1)}
                className="gap-1.5 text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry Camera
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  stopCamera();
                  onClose();
                }}
                className="text-xs"
              >
                Return to Verification
              </Button>
            </div>
          </div>
        ) : (
          <div className="relative mx-auto aspect-video max-h-[340px] w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              className="h-full w-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />

            {cameraState === "requesting" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 text-white">
                <Loader2 className="h-7 w-7 animate-spin text-primary" />
                <span className="text-xs font-medium">
                  Requesting camera access...
                </span>
              </div>
            )}

            {cameraState === "scanning" && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-44 w-44 rounded-2xl border border-white/30 shadow-[0_0_0_9999px_rgba(0,0,0,0.38)] sm:h-52 sm:w-52">
                  <span className="absolute top-0 left-0 h-5 w-5 rounded-tl-xl border-t-3 border-l-3 border-primary" />
                  <span className="absolute top-0 right-0 h-5 w-5 rounded-tr-xl border-t-3 border-r-3 border-primary" />
                  <span className="absolute bottom-0 left-0 h-5 w-5 rounded-bl-xl border-b-3 border-l-3 border-primary" />
                  <span className="absolute right-0 bottom-0 h-5 w-5 rounded-br-xl border-r-3 border-b-3 border-primary" />
                  <div className="sgi-animate-scan-line absolute right-2 left-2 h-0.5 rounded-full bg-primary shadow-[0_0_8px_rgba(209,47,78,0.85)]" />
                </div>
              </div>
            )}
          </div>
        )}

        {scanWarning && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{scanWarning}</span>
            </div>
            <button
              type="button"
              onClick={() => setScanWarning("")}
              className="shrink-0 text-[11px] font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
