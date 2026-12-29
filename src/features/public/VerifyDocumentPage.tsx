import * as React from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowRight,
  BadgeCheck,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileCheck2,
  FileText,
  FileUp,
  Info,
  Loader2,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  UploadCloud,
  UserCheck,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  extractVerificationIdentifiersFromPdf,
  verifyPublicSgiReport,
  type PublicReportVerificationResult,
} from "@/services/reportVerificationService";
import { REPORT_VALIDITY_NOTE } from "@/services/universalPdfGenerator";

/**
 * Resolves server parameters for PDF correctness checking.
 * - When a QR route `:verificationId` is active, verification is strictly anchored to that
 *   QR ID so swapping in another student's PDF is caught server-side as INTEGRITY_FAILED.
 * - When opened directly on `/verify` without a QR route ID, uses identifiers extracted
 *   from the uploaded PDF itself (plus server-side inspection fallback).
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

export function VerifyDocumentPage() {
  const { verificationId } = useParams<{ verificationId?: string }>();
  const normalizedRouteVid =
    verificationId && /^[a-f0-9]{32}$/i.test(verificationId.trim())
      ? verificationId.trim().toLowerCase()
      : verificationId?.trim() || undefined;

  const [loading, setLoading] = React.useState<boolean>(Boolean(normalizedRouteVid));
  const [checkingPdf, setCheckingPdf] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);
  const [copiedReportNo, setCopiedReportNo] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState("");
  const [result, setResult] = React.useState<PublicReportVerificationResult | null>(null);
  const [checkedFileName, setCheckedFileName] = React.useState<string | null>(null);
  const [pdfChecked, setPdfChecked] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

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
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Unable to contact SGI verification service."
        );
      } finally {
        setLoading(false);
        setCheckingPdf(false);
      }
    },
    []
  );

  React.useEffect(() => {
    setCheckedFileName(null);
    setPdfChecked(false);
    if (normalizedRouteVid) {
      void runVerification({ vId: normalizedRouteVid });
    } else {
      setResult(null);
      setLoading(false);
    }
  }, [normalizedRouteVid, runVerification]);

  const verifySelectedPdfFile = async (file: File) => {
    setCheckedFileName(file.name);
    setErrorMsg("");
    setCheckingPdf(true);

    const extracted = normalizedRouteVid
      ? {}
      : await extractVerificationIdentifiersFromPdf(file);
    const resolved = resolvePdfVerificationParams({
      extracted,
      routeVerificationId: normalizedRouteVid,
    });

    await runVerification({ vId: resolved.vId, rNo: resolved.rNo, file });
  };

  const handlePdfIntegrityCheck = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await verifySelectedPdfFile(file);
  };

  const handlePdfDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (checkingPdf || loading) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await verifySelectedPdfFile(file);
  };

  const handleCopyReportNumber = async (reportNumber: string) => {
    try {
      await navigator.clipboard.writeText(reportNumber);
      setCopiedReportNo(true);
      setTimeout(() => setCopiedReportNo(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const statusMeta = (() => {
    switch (result?.status) {
      case "VERIFIED":
        return {
          icon: CheckCircle2,
          heroClass:
            "border-emerald-500/45 bg-gradient-to-br from-emerald-500/12 via-emerald-50/70 to-white dark:via-emerald-950/20 dark:to-card",
          iconWrapClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 ring-1 ring-emerald-500/30",
          badgeVariant: "success" as const,
          heading: pdfChecked
            ? "Report Valid & PDF Correctness Confirmed"
            : "Report Validity Confirmed",
        };
      case "INTEGRITY_FAILED":
        return {
          icon: ShieldAlert,
          heroClass:
            "border-destructive/45 bg-gradient-to-br from-destructive/12 via-rose-50/60 to-white dark:via-rose-950/20 dark:to-card",
          iconWrapClass: "bg-destructive/15 text-destructive ring-1 ring-destructive/30",
          badgeVariant: "destructive" as const,
          heading: "PDF Correctness Check Failed",
        };
      case "REVOKED":
        return {
          icon: Ban,
          heroClass:
            "border-destructive/45 bg-gradient-to-br from-destructive/12 via-rose-50/60 to-white dark:via-rose-950/20 dark:to-card",
          iconWrapClass: "bg-destructive/15 text-destructive ring-1 ring-destructive/30",
          badgeVariant: "destructive" as const,
          heading: "Report Revoked",
        };
      case "PENDING":
        return {
          icon: Clock,
          heroClass:
            "border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-amber-50/60 to-white dark:via-amber-950/20 dark:to-card",
          iconWrapClass: "bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500/30",
          badgeVariant: "warning" as const,
          heading: "Mentor Approval Pending",
        };
      default:
        return {
          icon: XCircle,
          heroClass: "border-destructive/35 bg-muted/40",
          iconWrapClass: "bg-destructive/12 text-destructive ring-1 ring-destructive/25",
          badgeVariant: "destructive" as const,
          heading: "Invalid Verification QR",
        };
    }
  })();

  const StatusIcon = statusMeta.icon;
  const step1Done = Boolean(result && result.status !== "INVALID");
  const step1Valid = Boolean(
    result && (result.status === "VERIFIED" || (result.status === "INTEGRITY_FAILED" && result.report))
  );

  return (
    <div className="min-h-screen bg-[#f4f6fb] text-foreground dark:bg-background">
      {/* Institutional Navy Header */}
      <header className="sticky top-0 z-20 border-b-2 border-[#e94560] bg-[#1a1a2e] text-white shadow-sm">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <img
              src="/assets/branding/sgi_icon.png"
              alt="SGI Logo"
              className="h-10 w-10 rounded-xl border border-white/20 bg-white p-0.5 object-contain shadow-xs"
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight sm:text-base">
                  Student Growth Index (SGI)
                </span>
                <span className="hidden rounded-full border border-emerald-400/35 bg-emerald-400/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-200 sm:inline-flex">
                  Official Registry
                </span>
              </div>
              <p className="text-[11px] text-slate-300">
                QR Authenticity &amp; Printed PDF Integrity Verification
              </p>
            </div>
          </div>
          <Link to="/login">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 border-white/25 bg-white/10 text-xs text-white hover:bg-white/20 hover:text-white"
            >
              Open SGI Portal
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6 sm:py-8">
        {/* Shared Hidden PDF File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          onChange={(ev) => void handlePdfIntegrityCheck(ev)}
          className="hidden"
        />

        {/* Two-Step Verification Workflow Strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div
            className={`flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-2xs transition-colors ${
              step1Valid
                ? "border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/20"
                : step1Done && result?.status === "REVOKED"
                  ? "border-destructive/35 bg-rose-50/70 dark:bg-rose-950/20"
                  : "border-border/80 bg-card"
            }`}
          >
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                step1Valid
                  ? "bg-emerald-600 text-white"
                  : normalizedRouteVid || pdfChecked
                    ? "bg-[#1a1a2e] text-white"
                    : "bg-primary/10 text-primary"
              }`}
            >
              {step1Valid ? <Check className="h-4 w-4" /> : "01"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <QrCode className="h-3.5 w-3.5 text-[#e94560]" />
                Step 1 · QR Validity Check
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {step1Valid
                  ? "QR record & mentor approval verified"
                  : normalizedRouteVid
                    ? "Verifying scanned QR record..."
                    : "Scan the report QR code to verify validity"}
              </p>
            </div>
          </div>

          <div
            className={`flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-2xs transition-colors ${
              pdfChecked && result?.status === "VERIFIED"
                ? "border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/20"
                : pdfChecked && result?.status === "INTEGRITY_FAILED"
                  ? "border-destructive/40 bg-rose-50/70 dark:bg-rose-950/20"
                  : "border-border/80 bg-card"
            }`}
          >
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                pdfChecked && result?.status === "VERIFIED"
                  ? "bg-emerald-600 text-white"
                  : pdfChecked && result?.status === "INTEGRITY_FAILED"
                    ? "bg-destructive text-white"
                    : "bg-[#1a1a2e]/10 text-[#1a1a2e] dark:bg-white/10 dark:text-white"
              }`}
            >
              {pdfChecked && result?.status === "VERIFIED" ? (
                <Check className="h-4 w-4" />
              ) : (
                "02"
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <FileCheck2 className="h-3.5 w-3.5 text-[#2563eb]" />
                Step 2 · PDF Correctness Check
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {pdfChecked && result?.status === "VERIFIED"
                  ? "Printed PDF matches official scores & seal"
                  : pdfChecked && result?.status === "INTEGRITY_FAILED"
                    ? "Content or seal mismatch detected in PDF"
                    : "Upload printed PDF to verify content correctness"}
              </p>
            </div>
          </div>
        </div>

        {/* Live Please-Wait Progress Banner */}
        {(loading || checkingPdf) && (
          <Card className="border-primary/40 bg-card shadow-sm" role="status" aria-live="polite">
            <CardContent className="flex items-center gap-4 p-4 sm:p-5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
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
                    ? "Inspecting embedded QR record, Report Number, approval seal, and official academic scores..."
                    : "Checking institutional registry, revocation status, and faculty mentor approval..."}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {loading ? (
          <Card className="border-border/80 shadow-xs">
            <CardContent className="space-y-4 p-6">
              <Skeleton className="h-24 w-full rounded-2xl" />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <Skeleton className="h-44 w-full rounded-2xl" />
                <Skeleton className="h-44 w-full rounded-2xl" />
                <Skeleton className="h-44 w-full rounded-2xl" />
              </div>
            </CardContent>
          </Card>
        ) : errorMsg ? (
          <Card className="border-destructive/40 bg-destructive/5 shadow-xs">
            <CardContent className="flex items-center gap-3 p-5 text-sm text-destructive">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <span>{errorMsg}</span>
            </CardContent>
          </Card>
        ) : !result ? (
          /* Landing View (/verify without QR ID): QR Scan Instructions + PDF Correctness Dropzone */
          <Card className="overflow-hidden border-border/80 shadow-sm">
            <CardContent className="grid grid-cols-1 gap-6 p-6 sm:p-8 lg:grid-cols-12 lg:items-center">
              <div className="space-y-4 lg:col-span-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#e94560]/25 bg-[#e94560]/10 px-3 py-1 text-[11px] font-semibold text-[#e94560]">
                  <QrCode className="h-3.5 w-3.5" />
                  QR-Backed Document Verification
                </div>
                <h1 className="text-xl font-bold tracking-tight text-[#1a1a2e] dark:text-foreground sm:text-2xl">
                  Verify SGI Report Validity &amp; Correctness
                </h1>
                <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                  For privacy and authenticity protection, SGI reports are verified exclusively via their embedded QR code or by uploading the printed PDF file—no manual number lookup is permitted.
                </p>
                <div className="space-y-2.5 pt-1 text-xs">
                  <div className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-muted/25 p-3">
                    <QrCode className="mt-0.5 h-4 w-4 shrink-0 text-[#e94560]" />
                    <div>
                      <div className="font-semibold text-foreground">
                        Scan QR to Check Validity
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Point any mobile camera at the QR code on the bottom-right of the report&apos;s final page.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-muted/25 p-3">
                    <FileCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2563eb]" />
                    <div>
                      <div className="font-semibold text-foreground">
                        Upload PDF to Check Correctness
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Confirm that grades, SGI scores, student identity, and mentor seal match the institutional registry.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-7">
                <div
                  onDragOver={(ev) => {
                    ev.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(ev) => void handlePdfDrop(ev)}
                  className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-7 text-center transition-all sm:p-10 ${
                    dragOver
                      ? "border-primary bg-primary/8 shadow-inner"
                      : "border-border bg-gradient-to-b from-muted/30 to-background hover:border-primary/50"
                  }`}
                >
                  <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#1a1a2e] text-white shadow-sm">
                    {checkingPdf ? (
                      <Loader2 className="h-7 w-7 animate-spin" />
                    ) : (
                      <UploadCloud className="h-7 w-7" />
                    )}
                  </div>
                  <h2 className="text-sm font-bold text-foreground sm:text-base">
                    Upload Printed SGI PDF to Check Correctness
                  </h2>
                  <p className="mt-1.5 max-w-sm text-xs text-muted-foreground">
                    Drag &amp; drop your printed `.pdf` file here, or choose a file from your phone or computer.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={checkingPdf}
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-5 h-10 gap-2 bg-[#1a1a2e] px-5 text-xs font-semibold text-white hover:bg-[#1a1a2e]/90"
                  >
                    {checkingPdf ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FileUp className="h-4 w-4" />
                    )}
                    {checkingPdf
                      ? "Verifying Printed PDF..."
                      : "Select Printed PDF File"}
                  </Button>
                  <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card px-3 py-1 text-[11px] text-muted-foreground">
                    <Info className="h-3.5 w-3.5 text-primary" />
                    Print using browser <strong className="text-foreground">Save as PDF</strong> (not Microsoft Print to PDF)
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* A. Verification Status Hero Card */}
            <Card className={`border-2 shadow-sm ${statusMeta.heroClass}`}>
              <CardContent className="p-5 sm:p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-4">
                    <div
                      className={`flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl ${statusMeta.iconWrapClass}`}
                    >
                      <StatusIcon className="h-7 w-7" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="text-lg font-bold tracking-tight text-foreground sm:text-xl">
                          {statusMeta.heading}
                        </h1>
                        <Badge
                          variant={statusMeta.badgeVariant}
                          className="font-mono text-[10px] tracking-wider"
                        >
                          {result.statusLabel}
                        </Badge>
                      </div>
                      <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                        {result.explanation}
                      </p>
                      <div className="mt-3.5 flex flex-wrap gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/90 px-3 py-1 shadow-2xs">
                          <QrCode className="h-3.5 w-3.5 text-[#e94560]" />
                          <span className="text-muted-foreground">Validity:</span>
                          <strong className="text-foreground">{result.authenticityStatus}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/90 px-3 py-1 shadow-2xs">
                          <ShieldCheck className="h-3.5 w-3.5 text-[#2563eb]" />
                          <span className="text-muted-foreground">Correctness:</span>
                          <strong className="text-foreground">
                            {pdfChecked ? result.integrityStatus : "Registry Active — Upload PDF Below to Verify Content"}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* B. Step 2 Correctness Upload Card (Always clear & prominent!) */}
            {result.report && (
              <Card className="border-border/90 shadow-xs">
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
                        ? "border-primary bg-primary/8"
                        : pdfChecked && result.status === "VERIFIED"
                          ? "border-emerald-500/40 bg-emerald-50/40 dark:bg-emerald-950/15"
                          : pdfChecked && result.status === "INTEGRITY_FAILED"
                            ? "border-destructive/45 bg-destructive/5"
                            : "border-border bg-muted/20"
                    }`}
                  >
                    <div className="flex items-start gap-3.5">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1a1a2e] text-white">
                        <FileCheck2 className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-bold text-foreground">
                          Check Printed PDF Correctness
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Upload the printed PDF copy of this report to verify that its marks, SGI scores, Report Number, and seal have not been altered.
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 font-mono text-[10.5px] text-muted-foreground">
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
                        className="h-10 gap-2 bg-[#1a1a2e] px-4 text-xs font-semibold text-white hover:bg-[#1a1a2e]/90"
                      >
                        {checkingPdf ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <FileUp className="h-4 w-4" />
                        )}
                        {checkingPdf
                          ? "Checking PDF..."
                          : pdfChecked
                            ? "Re-check Printed PDF"
                            : "Upload Printed PDF"}
                      </Button>
                      <span className="text-center text-[10.5px] text-muted-foreground sm:text-right">
                        Use browser <strong>Save as PDF</strong>
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* C. Verified Registry Metadata Grid (Student · Report · Approval) */}
            {result.report && result.student && result.approval && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {/* Student Information */}
                <Card className="border-border/80 shadow-xs">
                  <CardHeader className="border-b border-border/60 bg-muted/20 px-4 py-3">
                    <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#1a1a2e] dark:text-foreground">
                      <UserCheck className="h-4 w-4 text-[#e94560]" />
                      Student Information
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 p-4 text-xs">
                    <div>
                      <div className="text-[11px] text-muted-foreground">Student Name</div>
                      <div className="mt-0.5 font-semibold text-foreground">
                        {result.student.name}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Register No</span>
                      <Badge variant="outline" className="font-mono text-[11px] font-semibold">
                        {result.student.maskedRegNo}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Department</span>
                      <span className="font-semibold text-foreground">
                        {result.student.department}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Batch</span>
                      <span className="font-mono font-medium text-foreground">
                        {result.student.batchNo}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                {/* Report Information */}
                <Card className="border-border/80 shadow-xs">
                  <CardHeader className="border-b border-border/60 bg-muted/20 px-4 py-3">
                    <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#1a1a2e] dark:text-foreground">
                      <FileText className="h-4 w-4 text-[#2563eb]" />
                      Report Details
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 p-4 text-xs">
                    <div>
                      <div className="text-[11px] text-muted-foreground">Report Number</div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[12px] font-bold text-foreground">
                          {result.report.reportNumber}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyReportNumber(result.report!.reportNumber)}
                          aria-label="Copy report number"
                          className="rounded-md border border-border/70 p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          {copiedReportNo ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Report Type</span>
                      <span className="text-right font-medium text-foreground">
                        {result.report.reportType}
                      </span>
                    </div>
                    {result.report.semesterNo !== null && (
                      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <span className="text-muted-foreground">Semester</span>
                        <span className="font-mono font-medium text-foreground">
                          Sem {result.report.semesterNo} · v{result.report.reportVersion}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Academic Year</span>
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

                {/* Approval & Digital Seal */}
                <Card className="border-border/80 shadow-xs">
                  <CardHeader className="border-b border-border/60 bg-muted/20 px-4 py-3">
                    <CardTitle className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#1a1a2e] dark:text-foreground">
                      <BadgeCheck className="h-4 w-4 text-emerald-600" />
                      Mentor &amp; Approval Seal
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
                      <span className="text-muted-foreground">Seal ID</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.approval.sealId ?? "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">Approved At</span>
                      <span className="text-right font-mono text-[11px] text-foreground">
                        {result.approval.approvedAt
                          ? formatDateTime12h(result.approval.approvedAt, result.approval.approvedAt)
                          : "Pending"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                      <span className="text-muted-foreground">CAO Signature</span>
                      <Badge variant="outline" className="text-[10.5px] font-medium">
                        {result.approval.caoStatus === "Not Required"
                          ? "Optional (Not Required)"
                          : result.approval.caoStatus}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </>
        )}

        {/* Institutional Registry Footer Note */}
        <footer className="border-t border-border/70 pt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
          <p>{REPORT_VALIDITY_NOTE}</p>
          <p className="mt-1">
            &copy; {new Date().getFullYear()} Student Growth Index (SGI) · TH GROUPS
          </p>
        </footer>
      </main>
    </div>
  );
}
