import * as React from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BadgeCheck,
  Ban,
  Building2,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileCheck2,
  FileText,
  FileUp,
  Fingerprint,
  GraduationCap,
  Layers,
  Loader2,
  Lock,
  Mail,
  Maximize2,
  Moon,
  QrCode,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  UserCheck,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptionalMockAuth } from "@/context/MockAuthContext";
import { useOptionalTheme } from "@/context/ThemeContext";
import { getHomeRouteForRole, isActiveAuthenticatedSession } from "@/features/shared/RolePortalGuard";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { QrCameraScannerPanel } from "@/features/public/QrCameraScannerPanel";
import {
  verifyPublicSgiReport,
  type PublicReportVerificationResult,
} from "@/services/reportVerificationService";
import { REPORT_VALIDITY_NOTE } from "@/services/universalPdfGenerator";
import type { MockUserSession } from "@/types/sgi";

export function resolveVerifyNavigationContext(params: {
  embeddedInPortal?: boolean;
  portalBasePath?: string;
  session?: Pick<MockUserSession, "role" | "authMode" | "accountStatus"> | null;
  previewAuthEnabled?: boolean;
}) {
  const isLoggedIn = Boolean(
    params.session && isActiveAuthenticatedSession(params.session, params.previewAuthEnabled)
  );
  const portalHomeRoute =
    isLoggedIn && params.session ? getHomeRouteForRole(params.session.role) : null;
  const baseVerifyPath =
    params.embeddedInPortal && params.portalBasePath ? params.portalBasePath : "/verify";
  return {
    baseVerifyPath,
    portalHomeRoute,
    isLoggedIn,
  };
}

/**
 * Resolves server parameters for PDF correctness checking.
 * - When a QR route `:verificationId` is active, verification is anchored strictly to that
 *   QR ID so swapping in another student's PDF is rejected as INTEGRITY_FAILED.
 * - When opened directly on `/verify` without a QR route ID, uses identifiers extracted
 *   from the uploaded PDF itself.
 */
export function resolvePdfVerificationParams(params: {
  extracted: { verificationId?: string; reportNumber?: string };
  routeVerificationId?: string;
}): { vId?: string; rNo?: string } {
  const lockedRouteVid = (params.routeVerificationId ?? "").trim();
  if (/^[a-f0-9]{32}$/i.test(lockedRouteVid)) {
    return { vId: lockedRouteVid.toLowerCase() };
  }
  if (params.extracted.verificationId) {
    return { vId: params.extracted.verificationId.toLowerCase() };
  }
  if (params.extracted.reportNumber) {
    return { rNo: params.extracted.reportNumber.toUpperCase() };
  }
  return {};
}

function VerificationIllustration() {
  return (
    <div
      aria-hidden="true"
      className="sgi-animate-float relative mx-auto hidden h-52 w-56 select-none items-center justify-center lg:flex"
    >
      <div className="absolute inset-2 rounded-3xl bg-gradient-to-br from-[#e94560]/30 via-[#6e2455]/25 to-[#2563eb]/20 blur-xl" />
      <svg
        viewBox="0 0 220 200"
        className="relative h-full w-full drop-shadow-xl"
        fill="none"
      >
        {/* Document Sheet */}
        <rect
          x="26"
          y="16"
          width="136"
          height="168"
          rx="16"
          fill="rgba(255,255,255,0.96)"
          stroke="rgba(255,255,255,0.5)"
          strokeWidth="1.5"
        />
        <rect x="44" y="34" width="66" height="8" rx="4" fill="#211B3B" />
        <rect x="44" y="50" width="44" height="5" rx="2.5" fill="#D12F4E" />
        <rect x="44" y="68" width="100" height="2" rx="1" fill="#E5DDF0" />
        {/* Data Bars */}
        <rect x="44" y="82" width="100" height="8" rx="4" fill="#EDE8F4" />
        <rect x="44" y="98" width="84" height="8" rx="4" fill="#EDE8F4" />
        <rect x="44" y="114" width="92" height="8" rx="4" fill="#EDE8F4" />
        {/* Mini QR Graphic on Document */}
        <rect
          x="108"
          y="134"
          width="36"
          height="36"
          rx="6"
          fill="#211B3B"
          opacity="0.08"
        />
        <rect x="113" y="139" width="10" height="10" rx="2" fill="#211B3B" />
        <rect x="129" y="139" width="10" height="10" rx="2" fill="#211B3B" />
        <rect x="113" y="155" width="10" height="10" rx="2" fill="#211B3B" />
        <rect x="129" y="155" width="5" height="5" rx="1" fill="#D12F4E" />
        <rect x="135" y="160" width="4" height="5" rx="1" fill="#211B3B" />
        {/* Floating Verification Shield Badge */}
        <circle cx="166" cy="126" r="34" fill="#15803D" />
        <circle
          cx="166"
          cy="126"
          r="38"
          stroke="rgba(34,197,94,0.45)"
          strokeWidth="2.5"
        />
        <path
          d="M153 126.5L162 135.5L180 116.5"
          stroke="#FFFFFF"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export interface VerifyDocumentPageProps {
  embeddedInPortal?: boolean;
  portalBasePath?: string;
}

export function VerifyDocumentPage({
  embeddedInPortal = false,
  portalBasePath,
}: VerifyDocumentPageProps = {}) {
  const { verificationId } = useParams<{ verificationId?: string }>();
  const navigate = useNavigate();
  const themeCtx = useOptionalTheme();
  const authCtx = useOptionalMockAuth();
  const navCtx = resolveVerifyNavigationContext({
    embeddedInPortal,
    portalBasePath,
    session: authCtx?.session,
    previewAuthEnabled: authCtx?.previewAuthEnabled,
  });

  const normalizedRouteVid =
    verificationId && /^[a-f0-9]{32}$/i.test(verificationId.trim())
      ? verificationId.trim().toLowerCase()
      : verificationId?.trim() || undefined;

  const [loading, setLoading] = React.useState<boolean>(Boolean(normalizedRouteVid));
  const [checkingPdf, setCheckingPdf] = React.useState(false);
  const [scannerOpen, setScannerOpen] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);
  const [copiedField, setCopiedField] = React.useState<"report" | "vid" | "share" | null>(
    null
  );
  const [errorMsg, setErrorMsg] = React.useState("");
  const [result, setResult] = React.useState<PublicReportVerificationResult | null>(null);
  const [checkedFileName, setCheckedFileName] = React.useState<string | null>(null);
  const [uploadedPdfUrl, setUploadedPdfUrl] = React.useState<string | null>(null);
  const [previewFrameLoaded, setPreviewFrameLoaded] = React.useState(false);
  const [fullscreenPreviewOpen, setFullscreenPreviewOpen] = React.useState(false);
  const [pdfChecked, setPdfChecked] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const resultSectionRef = React.useRef<HTMLDivElement | null>(null);
  const uploadedPdfUrlRef = React.useRef<string | null>(null);

  const replaceUploadedPdfUrl = React.useCallback((file: File | null) => {
    if (uploadedPdfUrlRef.current) {
      URL.revokeObjectURL(uploadedPdfUrlRef.current);
      uploadedPdfUrlRef.current = null;
    }
    setPreviewFrameLoaded(false);
    if (!file || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setUploadedPdfUrl(null);
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    uploadedPdfUrlRef.current = nextUrl;
    setUploadedPdfUrl(nextUrl);
  }, []);

  React.useEffect(() => {
    return () => {
      if (uploadedPdfUrlRef.current) {
        URL.revokeObjectURL(uploadedPdfUrlRef.current);
        uploadedPdfUrlRef.current = null;
      }
    };
  }, []);

  const scrollToResultSmoothly = React.useCallback(() => {
    if (typeof window === "undefined") return;
    window.requestAnimationFrame(() => {
      const target = resultSectionRef.current;
      if (!target || typeof target.scrollIntoView !== "function") return;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    });
  }, []);

  const runVerification = React.useCallback(
    async (opts: { vId?: string; rNo?: string; file?: File | null }) => {
      setErrorMsg("");
      if (opts.file) {
        setCheckingPdf(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await verifyPublicSgiReport({
          verificationId: opts.vId,
          reportNumber: opts.rNo,
          pdfFile: opts.file ?? null,
        });
        setResult(res);
        if (opts.file) {
          setPdfChecked(true);
        }
        scrollToResultSmoothly();
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Verification service is temporarily unavailable. Check your internet connection and retry."
        );
        scrollToResultSmoothly();
      } finally {
        setLoading(false);
        setCheckingPdf(false);
      }
    },
    [scrollToResultSmoothly]
  );

  React.useEffect(() => {
    setCheckedFileName(null);
    setPdfChecked(false);
    replaceUploadedPdfUrl(null);
    if (normalizedRouteVid) {
      setScannerOpen(false);
      void runVerification({ vId: normalizedRouteVid });
    } else {
      setResult(null);
      setLoading(false);
    }
  }, [normalizedRouteVid, replaceUploadedPdfUrl, runVerification]);

  const verifySelectedPdfFile = async (file: File) => {
    if (!normalizedRouteVid || !result || !step1Valid) return;
    setScannerOpen(false);
    setCheckedFileName(file.name);
    replaceUploadedPdfUrl(file);
    setErrorMsg("");
    setCheckingPdf(true);

    const resolved = resolvePdfVerificationParams({
      extracted: {},
      routeVerificationId: normalizedRouteVid,
    });

    await runVerification({ vId: resolved.vId, rNo: resolved.rNo, file });
  };

  const handlePdfIntegrityCheck = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !normalizedRouteVid || !result || !step1Valid) return;
    await verifySelectedPdfFile(file);
  };

  const handlePdfDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (checkingPdf || loading || !normalizedRouteVid || !result || !step1Valid) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await verifySelectedPdfFile(file);
  };

  const handleCopyText = async (text: string, field: "report" | "vid" | "share") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const resolvedVerificationId = result?.report?.verificationId || normalizedRouteVid || "";

  const handleShareLink = async () => {
    if (typeof window === "undefined") return;
    const shareUrl = resolvedVerificationId
      ? `${window.location.origin}/verify/${resolvedVerificationId}`
      : window.location.href;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: result?.report?.reportNumber
            ? `SGI Report Verification — ${result.report.reportNumber}`
            : "SGI Document Verification",
          text: "Verify official Student Growth Index academic report authenticity.",
          url: shareUrl,
        });
        return;
      } catch {
        // User cancelled or share fallback to clipboard
      }
    }
    await handleCopyText(shareUrl, "share");
  };

  const handleResetAndVerifyAnother = () => {
    setResult(null);
    setErrorMsg("");
    setCheckedFileName(null);
    setPdfChecked(false);
    setScannerOpen(false);
    replaceUploadedPdfUrl(null);
    if (normalizedRouteVid) {
      navigate(navCtx.baseVerifyPath);
    }
    if (typeof window !== "undefined") {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    }
  };

  const handlePublicHeaderBack = () => {
    const canGoBackInApp =
      typeof window !== "undefined" &&
      typeof window.history?.state?.idx === "number" &&
      window.history.state.idx > 0;
    if (canGoBackInApp) {
      navigate(-1);
      return;
    }
    navigate(navCtx.portalHomeRoute ?? "/login");
  };

  const handleRetryVerification = () => {
    if (normalizedRouteVid) {
      void runVerification({ vId: normalizedRouteVid });
    } else {
      setErrorMsg("");
    }
  };

  const statusMeta = (() => {
    switch (result?.status) {
      case "VERIFIED":
        return {
          icon: CheckCircle2,
          heroClass:
            "border-emerald-500/45 bg-gradient-to-br from-emerald-500/12 via-emerald-50/75 to-card dark:from-emerald-500/15 dark:via-emerald-950/25 dark:to-card",
          iconWrapClass:
            "bg-emerald-600 text-white ring-4 ring-emerald-500/20 shadow-md",
          badgeVariant: "success" as const,
          heading: "Document Successfully Verified",
        };
      case "INTEGRITY_FAILED":
        return {
          icon: ShieldAlert,
          heroClass:
            "border-destructive/45 bg-gradient-to-br from-destructive/12 via-rose-50/65 to-card dark:via-rose-950/25 dark:to-card",
          iconWrapClass:
            "bg-destructive text-white ring-4 ring-destructive/20 shadow-md",
          badgeVariant: "destructive" as const,
          heading: "PDF Correctness Verification Failed",
        };
      case "REVOKED":
        return {
          icon: Ban,
          heroClass:
            "border-destructive/45 bg-gradient-to-br from-destructive/12 via-rose-50/65 to-card dark:via-rose-950/25 dark:to-card",
          iconWrapClass:
            "bg-destructive text-white ring-4 ring-destructive/20 shadow-md",
          badgeVariant: "destructive" as const,
          heading: "Report Verification Revoked",
        };
      case "PENDING":
        return {
          icon: Clock,
          heroClass:
            "border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-amber-50/70 to-card dark:via-amber-950/25 dark:to-card",
          iconWrapClass:
            "bg-amber-600 text-white ring-4 ring-amber-500/20 shadow-md",
          badgeVariant: "warning" as const,
          heading: "Mentor Approval Pending",
        };
      default:
        return {
          icon: XCircle,
          heroClass:
            "border-destructive/35 bg-gradient-to-br from-destructive/10 via-muted/40 to-card",
          iconWrapClass:
            "bg-destructive text-white ring-4 ring-destructive/15 shadow-md",
          badgeVariant: "destructive" as const,
          heading: "Verification Record Not Found",
        };
    }
  })();

  const StatusIcon = statusMeta.icon;
  const step1Valid = Boolean(
    normalizedRouteVid &&
      result &&
      (result.status === "VERIFIED" ||
        (result.status === "INTEGRITY_FAILED" && Boolean(result.report)))
  );
  const mentorApprovalText =
    result?.approval?.approvalStatus === "APPROVED"
      ? "Approved by Faculty Mentor"
      : result?.approval?.approvalStatus === "REVOKED"
        ? "Approval Revoked"
        : "Pending Mentor Approval";
  const caoIsOptional =
    !result?.approval?.caoStatus || result.approval.caoStatus === "Not Required";

  return (
    <div className={embeddedInPortal ? "text-foreground" : "min-h-screen bg-background text-foreground"}>
      {!embeddedInPortal && (
        <header className="sticky top-0 z-30 border-b border-border/80 bg-card/90 backdrop-blur-md print:hidden">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <img
                src="/assets/branding/sgi_icon.png"
                alt="SGI Logo"
                className="h-9 w-9 rounded-xl border border-border bg-white p-0.5 object-contain shadow-xs"
              />
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold tracking-tight text-foreground sm:text-base">
                    Student Growth Index
                  </span>
                  <Badge
                    variant="outline"
                    className="hidden border-primary/30 bg-primary/8 text-[10px] font-semibold text-primary sm:inline-flex"
                  >
                    Official Verification Portal
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Institutional QR &amp; Document Integrity Registry
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {navCtx.isLoggedIn && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handlePublicHeaderBack}
                  className="h-8 gap-1.5 text-xs"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back
                </Button>
              )}
              {themeCtx && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={`Switch to ${themeCtx.theme === "dark" ? "light" : "dark"} mode`}
                  onClick={themeCtx.toggleTheme}
                  className="h-8 w-8 rounded-lg"
                >
                  {themeCtx.theme === "dark" ? (
                    <Sun className="h-4 w-4 text-amber-400" />
                  ) : (
                    <Moon className="h-4 w-4 text-foreground" />
                  )}
                </Button>
              )}
              <Link to={navCtx.portalHomeRoute ?? "/login"}>
                <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
                  {navCtx.isLoggedIn ? "Back to Portal" : "Open SGI Portal"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
            </div>
          </div>
        </header>
      )}

      <main className={embeddedInPortal ? "space-y-6" : "mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6 sm:py-8"}>
        {/* Hidden File Picker — mounted only after Step 1 QR verification succeeds */}
        {step1Valid && (
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            onChange={(ev) => void handlePdfIntegrityCheck(ev)}
            className="hidden"
          />
        )}

        {/* Hero Section */}
        <section className="sgi-animate-fade-up relative overflow-hidden rounded-3xl border border-border/60 bg-gradient-to-br from-[#141026] via-[#281B3F] to-[#5C1F48] p-6 text-white shadow-lg sm:p-8 print:hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-[#D12F4E]/25 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-full bg-[#6E2455]/35 blur-3xl"
          />

          <div className="relative grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-8">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-semibold tracking-wide text-white/95 backdrop-blur-xs">
                <Sparkles className="h-3.5 w-3.5 text-[#f472b6]" />
                Official SGI 2.0 Verification Portal
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-white sm:text-4xl">
                Document Verification
              </h1>
              <p className="max-w-2xl text-xs leading-relaxed text-white/85 sm:text-sm">
                Verify the authenticity of academic performance reports issued through Student Growth Index.
              </p>

              {/* Action Controls: Step 1 Scan QR first; Upload Printed PDF unlocks only after QR passes */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button
                  type="button"
                  size="sm"
                  disabled={loading || checkingPdf}
                  onClick={() => setScannerOpen((open) => !open)}
                  className="h-10 gap-2 rounded-xl bg-[#D12F4E] px-5 text-xs font-semibold text-white shadow-md transition-transform hover:scale-[1.01] hover:bg-[#b32440]"
                >
                  <Camera className="h-4 w-4" />
                  {scannerOpen ? "Close QR Scanner" : "Scan QR"}
                </Button>
                {step1Valid && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loading || checkingPdf}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-10 gap-2 rounded-xl border-white/30 bg-white/12 px-5 text-xs font-semibold text-white backdrop-blur-xs transition-transform hover:scale-[1.01] hover:bg-white/20 hover:text-white"
                  >
                    {checkingPdf ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FileUp className="h-4 w-4" />
                    )}
                    {checkingPdf ? "Verifying PDF..." : "Upload Printed PDF"}
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-white/75">
                {step1Valid
                  ? "Step 1 QR verified. Step 2 unlocked: upload your printed PDF below to verify semester marks and seal correctness."
                  : "Step 1: Verify the report QR code first via mobile scan or camera. PDF upload & semester marks checking unlock once QR authenticity passes."}
              </p>
            </div>

            <div className="lg:col-span-4">
              <VerificationIllustration />
            </div>
          </div>
        </section>

        {/* Interactive Camera QR Scanner (Permission requested ONLY when clicked) */}
        {scannerOpen && (
          <QrCameraScannerPanel
            onDetectedVerificationId={(detectedVid) => {
              setScannerOpen(false);
              navigate(`${navCtx.baseVerifyPath}/${detectedVid}`);
            }}
            onClose={() => setScannerOpen(false)}
          />
        )}

        {/* Two-Step Workflow Progress Bar */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 print:hidden">
          <div
            className={`flex items-center gap-3 rounded-2xl border px-4 py-3 transition-colors ${
              step1Valid
                ? "border-emerald-500/40 bg-emerald-500/8"
                : result?.status === "REVOKED" || result?.status === "INVALID"
                  ? "border-destructive/40 bg-destructive/8"
                  : "border-border bg-card"
            }`}
          >
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                step1Valid
                  ? "bg-emerald-600 text-white"
                  : normalizedRouteVid || pdfChecked
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-secondary-foreground"
              }`}
            >
              {step1Valid ? <Check className="h-4 w-4" /> : "01"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <QrCode className="h-3.5 w-3.5 text-primary" />
                Step 1 · QR Validity Check
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {step1Valid
                  ? "Official report authenticity & mentor approval confirmed"
                  : normalizedRouteVid
                    ? "Checking scanned QR code against registry"
                    : "Click Scan QR or scan the bottom-right QR code"}
              </p>
            </div>
          </div>

          <div
            className={`flex items-center gap-3 rounded-2xl border px-4 py-3 transition-colors ${
              pdfChecked && result?.status === "VERIFIED"
                ? "border-emerald-500/40 bg-emerald-500/8"
                : pdfChecked && result?.status === "INTEGRITY_FAILED"
                  ? "border-destructive/40 bg-destructive/8"
                  : step1Valid
                    ? "border-primary/35 bg-primary/5"
                    : "border-border bg-muted/35 opacity-80"
            }`}
          >
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                pdfChecked && result?.status === "VERIFIED"
                  ? "bg-emerald-600 text-white"
                  : pdfChecked && result?.status === "INTEGRITY_FAILED"
                    ? "bg-destructive text-white"
                    : step1Valid
                      ? "bg-primary text-primary-foreground"
                      : "bg-secondary text-muted-foreground"
              }`}
            >
              {pdfChecked && result?.status === "VERIFIED" ? (
                <Check className="h-4 w-4" />
              ) : !step1Valid ? (
                <Lock className="h-4 w-4" />
              ) : (
                "02"
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <FileCheck2 className="h-3.5 w-3.5 text-primary" />
                Step 2 · PDF Correctness &amp; Marks Check
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {pdfChecked && result?.status === "VERIFIED"
                  ? "Printed PDF matches official semester marks, SGI & seal"
                  : pdfChecked && result?.status === "INTEGRITY_FAILED"
                    ? "Mismatch detected — semester marks or PDF failed verification"
                    : step1Valid
                      ? "Unlocked — upload printed PDF to check semester marks & seal"
                      : "Locked — complete Step 1 QR verification first"}
              </p>
            </div>
          </div>
        </div>

        {/* Live Verifying Please-Wait Banner */}
        {(loading || checkingPdf) && (
          <Card
            className="sgi-animate-fade-up border-primary/40 bg-card shadow-sm print:hidden"
            role="status"
            aria-live="polite"
          >
            <CardContent className="flex items-center gap-4 p-4 sm:p-5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-foreground">
                  {checkingPdf
                    ? "Verifying printed PDF report, please wait..."
                    : "Verifying report, please wait..."}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {checkingPdf
                    ? "Checking embedded QR code, Report Number, approval seal, and official database records..."
                    : "Checking institutional registry, revocation status, and faculty mentor approval..."}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Verification Results & States Anchor */}
        <div ref={resultSectionRef} id="verification-result" className="space-y-5">
          {loading ? (
            <Card className="border-border shadow-xs">
              <CardContent className="space-y-4 p-6">
                <Skeleton className="h-28 w-full rounded-2xl" />
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <Skeleton className="h-44 w-full rounded-2xl" />
                  <Skeleton className="h-44 w-full rounded-2xl" />
                  <Skeleton className="h-44 w-full rounded-2xl" />
                </div>
              </CardContent>
            </Card>
          ) : errorMsg ? (
            /* Network / Verification Unavailable State */
            <Card className="sgi-animate-fade-up border-destructive/40 bg-destructive/5 shadow-sm">
              <CardContent className="flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3.5">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-destructive/15 text-destructive">
                    <ShieldAlert className="h-6 w-6" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-foreground">
                      Verification Temporarily Unavailable
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {errorMsg}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 print:hidden">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleRetryVerification}
                    className="gap-1.5 text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry Verification
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleResetAndVerifyAnother}
                    className="text-xs"
                  >
                    Reset
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : !result ? (
            /* Empty Landing Card — Step 1 QR Verification Required First */
            <Card className="sgi-animate-fade-up border-border/80 shadow-sm print:hidden">
              <CardContent className="p-6 sm:p-8">
                <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-border bg-muted/25 p-8 text-center sm:p-10">
                  <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                    <QrCode className="h-7 w-7" />
                  </div>
                  <h2 className="text-base font-bold text-foreground sm:text-lg">
                    Step 1: Scan Your SGI Report QR Code First
                  </h2>
                  <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-muted-foreground">
                    To verify any SGI academic report, start by scanning the official QR code on the bottom-right corner of the document using your phone camera or clicking <strong className="text-foreground">Scan QR with Camera</strong> below.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setScannerOpen(true)}
                      className="h-10 gap-2 rounded-xl px-5 text-xs font-semibold"
                    >
                      <Camera className="h-4 w-4" />
                      Scan QR with Camera
                    </Button>
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-[11px] text-muted-foreground">
                    <Lock className="h-3.5 w-3.5 text-primary" />
                    Step 2 (Printed PDF upload &amp; semester marks check) unlocks only after Step 1 QR verification succeeds.
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Verdict Hero Card */}
              <Card className={`sgi-animate-fade-up border-2 shadow-sm ${statusMeta.heroClass}`}>
                <CardContent className="space-y-4 p-5 sm:p-6">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex items-start gap-4">
                      <div
                        className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ${statusMeta.iconWrapClass}`}
                      >
                        <StatusIcon className="h-7 w-7" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-xl font-extrabold tracking-tight text-foreground sm:text-2xl">
                            {statusMeta.heading}
                          </h2>
                          <Badge
                            variant={statusMeta.badgeVariant}
                            className="font-mono text-[10px] tracking-wider"
                          >
                            {result.statusLabel}
                          </Badge>
                        </div>

                        {result.report?.reportNumber && (
                          <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-border bg-card/90 px-3 py-1 font-mono text-xs font-bold text-foreground shadow-2xs">
                            <span>{result.report.reportNumber}</span>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(result.report!.reportNumber, "report")
                              }
                              aria-label="Copy report number"
                              className="rounded p-0.5 text-muted-foreground hover:text-foreground print:hidden"
                            >
                              {copiedField === "report" ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        )}

                        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                          {result.explanation}
                        </p>
                      </div>
                    </div>

                    {/* Interactive Actions Toolbar */}
                    <div className="flex flex-wrap items-center gap-2 print:hidden">
                      {result.report?.reportNumber && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            void handleCopyText(result.report!.reportNumber, "report")
                          }
                          className="h-8 gap-1.5 rounded-lg bg-card/90 text-xs"
                        >
                          {copiedField === "report" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedField === "report" ? "Copied No." : "Copy Report No."}
                        </Button>
                      )}
                      {resolvedVerificationId && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void handleCopyText(resolvedVerificationId, "vid")}
                          className="h-8 gap-1.5 rounded-lg bg-card/90 text-xs"
                        >
                          {copiedField === "vid" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Fingerprint className="h-3.5 w-3.5" />
                          )}
                          {copiedField === "vid" ? "Copied ID" : "Copy Verification ID"}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleShareLink()}
                        className="h-8 gap-1.5 rounded-lg bg-card/90 text-xs"
                      >
                        {copiedField === "share" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Share2 className="h-3.5 w-3.5" />
                        )}
                        {copiedField === "share" ? "Link Copied" : "Share"}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={handleResetAndVerifyAnother}
                        className="h-8 gap-1.5 rounded-lg text-xs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Verify Another
                      </Button>
                    </div>
                  </div>

                  {/* Distinct Verification vs Approval vs Correctness Pills */}
                  <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3.5 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/90 px-3 py-1">
                      <QrCode className="h-3.5 w-3.5 text-primary" />
                      <span className="text-muted-foreground">Document Verification:</span>
                      <strong className="text-foreground">{result.authenticityStatus}</strong>
                    </span>
                    {result.approval && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/90 px-3 py-1">
                        <BadgeCheck className="h-3.5 w-3.5 text-emerald-600" />
                        <span className="text-muted-foreground">Mentor Approval:</span>
                        <strong className="text-foreground">{mentorApprovalText}</strong>
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/90 px-3 py-1">
                      <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                      <span className="text-muted-foreground">PDF Correctness:</span>
                      <strong className="text-foreground">
                        {pdfChecked ? result.integrityStatus : "Pending PDF Upload Below"}
                      </strong>
                    </span>
                  </div>

                  {!step1Valid && (
                    <div className="flex flex-wrap gap-2 pt-1 print:hidden">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setScannerOpen(true)}
                        className="gap-1.5 text-xs"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Scan QR Again
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Step 2 Correctness & Semester Marks Check Dropzone (Unlocks ONLY after Step 1 QR verification passes) */}
              {result.report && step1Valid && (
                <Card className="sgi-animate-fade-up border-border/80 shadow-xs print:hidden">
                  <CardContent className="p-4 sm:p-5">
                    <div
                      onDragOver={(ev) => {
                        ev.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(ev) => void handlePdfDrop(ev)}
                      className={`flex flex-col justify-between gap-4 rounded-2xl border-2 border-dashed p-4 transition-colors sm:flex-row sm:items-center sm:p-5 ${
                        dragOver
                          ? "border-primary bg-primary/10"
                          : pdfChecked && result.status === "VERIFIED"
                            ? "border-emerald-500/40 bg-emerald-500/5"
                            : pdfChecked && result.status === "INTEGRITY_FAILED"
                              ? "border-destructive/45 bg-destructive/5"
                              : "border-border bg-muted/25"
                      }`}
                    >
                      <div className="flex items-start gap-3.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                          <FileCheck2 className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="text-sm font-bold text-foreground">
                            Step 2 · Check Printed PDF &amp; Semester Marks Correctness
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Upload the printed PDF copy of this verified report to verify semester subject marks, CAT/CA totals, grades, SGPA/CGPA, SGI score, Report Number, and mentor seal.
                          </p>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 font-mono text-[10.5px] text-muted-foreground">
                            <span>
                              Record Seal:{" "}
                              <strong className="text-foreground">
                                {result.integrity.storedHashPreview ?? "Unavailable"}
                              </strong>
                            </span>
                            {result.integrity.uploadedHashPreview && (
                              <span>
                                Uploaded ({checkedFileName ?? "PDF"}):{" "}
                                <strong className="text-foreground">
                                  {result.integrity.uploadedHashPreview}
                                </strong>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-stretch gap-1.5 sm:items-end">
                        <Button
                          type="button"
                          size="sm"
                          disabled={checkingPdf || loading}
                          onClick={() => fileInputRef.current?.click()}
                          className="h-10 gap-2 rounded-xl px-4 text-xs font-semibold"
                        >
                          {checkingPdf ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <FileUp className="h-4 w-4" />
                          )}
                          {checkingPdf
                            ? "Checking PDF..."
                            : pdfChecked
                              ? "Check Another PDF"
                              : "Upload Printed PDF"}
                        </Button>
                        <span className="text-center text-[10.5px] text-muted-foreground sm:text-right">
                          Print via browser <strong>Save as PDF</strong>
                        </span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Verified Metadata Cards Grid */}
              {result.report && result.student && result.approval && (
                <div className="sgi-animate-fade-up grid grid-cols-1 gap-4 md:grid-cols-3">
                  {/* Card 1: Student Information */}
                  <Card className="border-border/80 shadow-xs">
                    <CardHeader className="border-b border-border/60 bg-muted/25 px-4 py-3">
                      <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-foreground">
                        <UserCheck className="h-4 w-4 text-primary" />
                        Student Information
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 p-4 text-xs">
                      <div>
                        <div className="text-[11px] text-muted-foreground">Student Name</div>
                        <div className="mt-0.5 text-sm font-bold text-foreground">
                          {result.student.name}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <Fingerprint className="h-3.5 w-3.5" />
                          Register Number
                        </span>
                        <Badge variant="outline" className="font-mono text-[11px] font-semibold">
                          {result.student.maskedRegNo}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <Building2 className="h-3.5 w-3.5" />
                          Department
                        </span>
                        <span className="font-semibold text-foreground">
                          {result.student.department}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <GraduationCap className="h-3.5 w-3.5" />
                          Batch
                        </span>
                        <span className="font-mono font-medium text-foreground">
                          {result.student.batchNo}
                        </span>
                      </div>
                    </CardContent>
                  </Card>

                  {/* Card 2: Report Information */}
                  <Card className="border-border/80 shadow-xs">
                    <CardHeader className="border-b border-border/60 bg-muted/25 px-4 py-3">
                      <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-foreground">
                        <FileText className="h-4 w-4 text-primary" />
                        Report Details
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 p-4 text-xs">
                      <div>
                        <div className="text-[11px] text-muted-foreground">Report Number</div>
                        <div className="mt-0.5 font-mono text-xs font-bold text-foreground">
                          {result.report.reportNumber}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <Award className="h-3.5 w-3.5" />
                          Report Type
                        </span>
                        <span className="text-right font-medium text-foreground">
                          {result.report.reportType}
                        </span>
                      </div>
                      {result.report.semesterNo !== null && (
                        <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <Layers className="h-3.5 w-3.5" />
                            Semester
                          </span>
                          <span className="font-mono font-medium text-foreground">
                            Semester {result.report.semesterNo} (v{result.report.reportVersion})
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <Calendar className="h-3.5 w-3.5" />
                          Academic Year
                        </span>
                        <span className="font-medium text-foreground">
                          {result.report.academicYear}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="text-muted-foreground">Issued On</span>
                        <span className="font-mono text-[11px] text-foreground">
                          {formatDateTime12h(result.report.issuedAt, result.report.issuedAt)}
                        </span>
                      </div>
                    </CardContent>
                  </Card>

                  {/* Card 3: Verification & Mentor Approval */}
                  <Card className="border-border/80 shadow-xs">
                    <CardHeader className="border-b border-border/60 bg-muted/25 px-4 py-3">
                      <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-foreground">
                        <BadgeCheck className="h-4 w-4 text-emerald-600" />
                        Verification &amp; Approval
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 p-4 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">Mentor ID</span>
                        <Badge variant="outline" className="font-mono text-[11px] font-bold">
                          {result.approval.mentorId ?? "—"}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="text-muted-foreground">Mentor Approved</span>
                        <span className="text-right font-mono text-[11px] text-foreground">
                          {result.approval.approvedAt
                            ? formatDateTime12h(
                                result.approval.approvedAt,
                                result.approval.approvedAt
                              )
                            : "Pending"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="text-muted-foreground">Seal ID</span>
                        <span className="font-mono font-semibold text-foreground">
                          {result.approval.sealId ?? "—"}
                        </span>
                      </div>
                      {resolvedVerificationId && (
                        <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                          <span className="text-muted-foreground">Verification ID</span>
                          <span className="font-mono text-[11px] text-foreground">
                            {resolvedVerificationId.slice(0, 8)}…{resolvedVerificationId.slice(-6)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="text-muted-foreground">CAO Signature</span>
                        <Badge variant="outline" className="text-[10.5px] font-medium">
                          {caoIsOptional
                            ? "Optional (Not Mandatory)"
                            : result.approval.caoStatus}
                        </Badge>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              )}

              {/* User-Uploaded Printed PDF Preview ONLY (Generated PDF download remains disabled) */}
              {uploadedPdfUrl && (
                <Card className="sgi-animate-fade-up overflow-hidden border-border/80 shadow-sm print:hidden">
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/25 px-4 py-3 sm:px-5">
                    <div className="flex items-center gap-2.5">
                      <FileText className="h-4 w-4 text-primary" />
                      <div>
                        <CardTitle className="text-sm font-bold">
                          Uploaded Printed PDF Preview
                        </CardTitle>
                        <p className="text-[11px] text-muted-foreground">
                          {checkedFileName ?? "Printed SGI Report"} · Previewing your uploaded file only
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setFullscreenPreviewOpen(true)}
                        className="h-8 gap-1.5 text-xs"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                        Full Screen
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          window.open(uploadedPdfUrl, "_blank", "noopener,noreferrer")
                        }
                        className="h-8 gap-1.5 text-xs"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        New Tab
                      </Button>
                    </div>
                  </CardHeader>

                  <CardContent className="relative p-3 sm:p-4">
                    {!previewFrameLoaded && (
                      <div className="absolute inset-4 z-10 flex flex-col gap-3 rounded-xl bg-background/95 p-4">
                        <Skeleton className="h-6 w-48" />
                        <Skeleton className="h-full w-full rounded-xl" />
                      </div>
                    )}
                    <iframe
                      src={uploadedPdfUrl}
                      title="Uploaded Printed SGI PDF Preview"
                      onLoad={() => setPreviewFrameLoaded(true)}
                      className="h-[460px] w-full rounded-xl border border-border bg-white"
                    />
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>

        {!embeddedInPortal && (
          <footer className="border-t border-border/80 pt-6 pb-4 text-xs text-muted-foreground">
            <div className="flex flex-col items-center justify-between gap-4 sm:flex-row sm:items-start">
              <div className="flex items-center gap-3 text-center sm:text-left">
                <img
                  src="/assets/branding/sgi_icon.png"
                  alt="SGI Crest"
                  className="h-8 w-8 rounded-lg border border-border bg-white p-0.5 object-contain print:hidden"
                />
                <div>
                  <div className="font-bold text-foreground">Student Growth Index</div>
                  <div className="text-[11px] text-muted-foreground">
                    Official Document Verification Portal
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] print:hidden">
                <Link
                  to={navCtx.portalHomeRoute ?? "/login"}
                  className="font-medium text-primary hover:underline"
                >
                  {navCtx.isLoggedIn ? "Back to Portal" : "Main SGI Portal"}
                </Link>
                <a
                  href="mailto:support.tgsgi@gmail.com"
                  className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                >
                  <Mail className="h-3.5 w-3.5" />
                  support.tgsgi@gmail.com
                </a>
              </div>
            </div>
            <p className="mt-4 text-center text-[11px] leading-relaxed text-muted-foreground sm:text-left">
              {REPORT_VALIDITY_NOTE}
            </p>
            <p className="mt-1.5 text-center text-[11px] text-muted-foreground sm:text-left">
              Copyright &copy; 2026 Student Growth Index (SGI).
            </p>
          </footer>
        )}
      </main>

      {/* Fullscreen Modal for Uploaded Printed PDF Preview */}
      {uploadedPdfUrl && (
        <Dialog
          open={fullscreenPreviewOpen}
          onOpenChange={setFullscreenPreviewOpen}
          title={checkedFileName ?? "Uploaded Printed PDF Preview"}
          maxWidthClass="max-w-5xl"
          footer={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(uploadedPdfUrl, "_blank", "noopener,noreferrer")
                }
                className="gap-1.5 text-xs"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open in New Tab
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setFullscreenPreviewOpen(false)}
                className="text-xs"
              >
                Close
              </Button>
            </div>
          }
        >
          <iframe
            src={uploadedPdfUrl}
            title="Full Screen Uploaded Printed PDF Preview"
            className="h-[75vh] w-full rounded-xl border border-border bg-white"
          />
        </Dialog>
      )}
    </div>
  );
}
