import * as React from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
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
  Loader2,
  QrCode,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  extractVerificationIdentifiersFromPdf,
  verifyPublicSgiReport,
  type PublicReportVerificationResult,
} from "@/services/reportVerificationService";

export function resolveManualLookupAction(params: {
  rawInput: string;
  routeVerificationId?: string;
  queryReportNo?: string;
}):
  | { type: "noop" }
  | { type: "navigate"; to: string }
  | { type: "rerun"; vId?: string; rNo?: string } {
  const cleaned = params.rawInput.trim();
  if (!cleaned) return { type: "noop" };
  if (/^[a-f0-9]{32}$/i.test(cleaned)) {
    const nextVid = cleaned.toLowerCase();
    if (params.routeVerificationId?.toLowerCase() === nextVid) {
      return { type: "rerun", vId: nextVid };
    }
    return { type: "navigate", to: `/verify/${nextVid}` };
  }
  const nextRNo = cleaned.toUpperCase();
  if (!params.routeVerificationId && (params.queryReportNo ?? "").trim().toUpperCase() === nextRNo) {
    return { type: "rerun", rNo: nextRNo };
  }
  return { type: "navigate", to: `/verify?r=${encodeURIComponent(nextRNo)}` };
}

export function resolvePdfVerificationParams(params: {
  extracted: { verificationId?: string; reportNumber?: string };
  lookupInput: string;
  routeVerificationId?: string;
  currentResultReportNo?: string | null;
}): { vId?: string; rNo?: string; nextLookupInput?: string } {
  if (params.extracted.verificationId) {
    return {
      vId: params.extracted.verificationId,
      nextLookupInput: params.extracted.verificationId,
    };
  }
  if (params.extracted.reportNumber) {
    return {
      rNo: params.extracted.reportNumber,
      nextLookupInput: params.extracted.reportNumber,
    };
  }
  const cleaned = (
    params.lookupInput.trim() ||
    params.routeVerificationId ||
    params.currentResultReportNo ||
    ""
  ).trim();
  if (/^[a-f0-9]{32}$/i.test(cleaned)) {
    return { vId: cleaned.toLowerCase() };
  }
  if (cleaned) {
    return { rNo: cleaned.toUpperCase() };
  }
  return {};
}

export function VerifyDocumentPage() {
  const { verificationId } = useParams<{ verificationId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryReportNo = searchParams.get("r")?.trim() ?? "";

  const [lookupInput, setLookupInput] = React.useState(
    verificationId ?? queryReportNo.toUpperCase()
  );
  const [loading, setLoading] = React.useState<boolean>(
    Boolean(verificationId || queryReportNo)
  );
  const [checkingPdf, setCheckingPdf] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);
  const [copiedReportNo, setCopiedReportNo] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState("");
  const [result, setResult] = React.useState<PublicReportVerificationResult | null>(null);
  const [checkedFileName, setCheckedFileName] = React.useState<string | null>(null);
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
    if (verificationId) {
      setLookupInput(verificationId);
      void runVerification({ vId: verificationId });
    } else if (queryReportNo) {
      const normalized = queryReportNo.toUpperCase();
      setLookupInput(normalized);
      void runVerification({ rNo: normalized });
    } else {
      setLookupInput("");
      setResult(null);
      setLoading(false);
    }
  }, [verificationId, queryReportNo, runVerification]);

  const handleManualLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const action = resolveManualLookupAction({
      rawInput: lookupInput,
      routeVerificationId: verificationId,
      queryReportNo,
    });
    if (action.type === "noop") return;
    setCheckedFileName(null);
    setResult(null);
    setErrorMsg("");
    if (action.type === "navigate") {
      navigate(action.to);
    } else {
      void runVerification({ vId: action.vId, rNo: action.rNo });
    }
  };

  const verifySelectedPdfFile = async (file: File) => {
    setCheckedFileName(file.name);
    setErrorMsg("");
    setCheckingPdf(true);

    const extracted = await extractVerificationIdentifiersFromPdf(file);
    const resolved = resolvePdfVerificationParams({
      extracted,
      lookupInput,
      routeVerificationId: verificationId,
      currentResultReportNo: result?.report?.reportNumber,
    });
    if (resolved.nextLookupInput) {
      setLookupInput(resolved.nextLookupInput);
    }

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
          bgClass: "border-emerald-500/40 bg-gradient-to-br from-emerald-500/12 via-emerald-500/5 to-card",
          iconWrapClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
          badgeVariant: "success" as const,
          heading: "Document Verified",
        };
      case "INTEGRITY_FAILED":
        return {
          icon: ShieldAlert,
          bgClass: "border-destructive/45 bg-gradient-to-br from-destructive/12 via-destructive/5 to-card",
          iconWrapClass: "bg-destructive/15 text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Integrity Verification Failed",
        };
      case "REVOKED":
        return {
          icon: Ban,
          bgClass: "border-destructive/45 bg-gradient-to-br from-destructive/12 via-destructive/5 to-card",
          iconWrapClass: "bg-destructive/15 text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Document Revoked",
        };
      case "PENDING":
        return {
          icon: Clock,
          bgClass: "border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-amber-500/5 to-card",
          iconWrapClass: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
          badgeVariant: "warning" as const,
          heading: "Approval Pending",
        };
      default:
        return {
          icon: XCircle,
          bgClass: "border-border bg-muted/40",
          iconWrapClass: "bg-destructive/12 text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Invalid / Not Found",
        };
    }
  })();

  const StatusIcon = statusMeta.icon;

  return (
    <div className="min-h-screen bg-muted/20 text-foreground">
      {/* Top Accent & Institutional Verification Bar */}
      <div className="h-1 w-full bg-gradient-to-r from-[#e94560] via-[#2563eb] to-[#1a1a2e]" />
      <header className="sticky top-0 z-20 border-b border-border/80 bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <img
              src="/assets/branding/sgi_icon.png"
              alt="SGI Logo"
              className="h-9 w-9 rounded-xl border border-border bg-white p-0.5 object-contain shadow-xs"
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-foreground">
                  SGI — Student Growth Index
                </span>
                <Badge variant="outline" className="hidden text-[10px] font-medium sm:inline-flex">
                  Official Verification
                </Badge>
              </div>
              <div className="text-[11px] text-muted-foreground">
                Public Document &amp; QR Authenticity Registry
              </div>
            </div>
          </div>
          <Link to="/login">
            <Button type="button" variant="outline" size="sm" className="gap-1.5 text-xs">
              Open SGI Portal
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-6 sm:px-6">
        {/* Shared Hidden PDF Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          onChange={(ev) => void handlePdfIntegrityCheck(ev)}
          className="hidden"
        />

        {/* Lookup & Quick PDF Action Card */}
        <Card className="border-border/80 shadow-xs">
          <CardContent className="space-y-2.5 p-4">
            <form onSubmit={handleManualLookup} className="flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                  placeholder="Enter Report Number (e.g. SGI/2026-27/S03/00013) or Verification ID"
                  className="h-10 pr-9 pl-9 font-mono text-xs"
                />
                {lookupInput && !loading && !checkingPdf && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setLookupInput("");
                      setCheckedFileName(null);
                      setErrorMsg("");
                      if (verificationId || queryReportNo) {
                        navigate("/verify");
                      } else {
                        setResult(null);
                      }
                    }}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={loading || checkingPdf || !lookupInput.trim()}
                  className="h-10 flex-1 gap-1.5 px-4 text-xs sm:flex-initial"
                >
                  {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {loading ? "Verifying..." : "Verify Document"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || checkingPdf}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-10 gap-1.5 px-3 text-xs"
                  title="Upload printed PDF directly"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Upload PDF</span>
                </Button>
              </div>
            </form>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                Accepts Report Number (<code className="rounded bg-muted px-1 py-0.5 text-[10.5px]">SGI/2026-27/S03/00013</code>) or 32-char QR ID.
              </span>
              <span className="hidden items-center gap-1 sm:inline-flex">
                <QrCode className="h-3 w-3 text-primary" />
                Instant verification — no login required
              </span>
            </div>
          </CardContent>
        </Card>

        {(loading || checkingPdf) && (
          <Card className="border-primary/35 bg-primary/5 shadow-xs" role="status" aria-live="polite">
            <CardContent className="flex items-center gap-3.5 p-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground">
                  {checkingPdf
                    ? "Verifying printed PDF report, please wait..."
                    : "Verifying report, please wait..."}
                </div>
                <p className="text-xs text-muted-foreground">
                  {checkingPdf
                    ? "Checking QR code, Report Number, approval seal, and institutional record..."
                    : "Checking institutional registry and approval status..."}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {loading ? (
          <Card>
            <CardContent className="space-y-3 p-6">
              <Skeleton className="h-16 w-full rounded-xl" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Skeleton className="h-36 w-full rounded-xl" />
                <Skeleton className="h-36 w-full rounded-xl" />
              </div>
            </CardContent>
          </Card>
        ) : errorMsg ? (
          <Card className="border-destructive/40 bg-destructive/5">
            <CardContent className="flex items-center gap-3 p-5 text-sm text-destructive">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <span>{errorMsg}</span>
            </CardContent>
          </Card>
        ) : !result ? (
          <Card className="overflow-hidden border-border/80 shadow-xs">
            <CardContent className="space-y-6 p-6 sm:p-8">
              <div className="mx-auto max-w-lg text-center">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <h1 className="text-lg font-bold tracking-tight text-foreground">
                  Verify Any Official SGI Report
                </h1>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Confirm institutional authenticity, mentor approval status, and academic record integrity using the embedded QR code, Report Number, or printed PDF file.
                </p>
              </div>

              <div
                onDragOver={(ev) => {
                  ev.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(ev) => void handlePdfDrop(ev)}
                className={`mx-auto max-w-xl rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                  dragOver
                    ? "border-primary bg-primary/5"
                    : "border-border bg-muted/20 hover:border-primary/45"
                }`}
              >
                <FileUp className="mx-auto mb-2 h-7 w-7 text-primary" />
                <div className="text-xs font-semibold text-foreground">
                  Drag &amp; drop your printed SGI PDF here, or browse to upload
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Print using browser <strong>Save as PDF</strong> (avoid Microsoft Print to PDF) so QR &amp; document text verify cleanly.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={checkingPdf}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 gap-1.5 bg-card text-xs"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  {checkingPdf ? "Verifying Printed PDF..." : "Upload Printed PDF to Verify"}
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 border-t border-border/70 pt-5 text-left sm:grid-cols-3">
                <div className="rounded-xl border border-border/60 bg-card p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <QrCode className="h-4 w-4 text-primary" />
                    1. Scan Report QR
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Open the QR URL on the bottom-right of the final page to verify directly.
                  </p>
                </div>
                <div className="rounded-xl border border-border/60 bg-card p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Search className="h-4 w-4 text-primary" />
                    2. Enter Report Number
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Search the Report Number listed under the student photo on Page 1.
                  </p>
                </div>
                <div className="rounded-xl border border-border/60 bg-card p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <FileCheck2 className="h-4 w-4 text-primary" />
                    3. Upload Printed PDF
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Confirm that a printed PDF&apos;s scores and seal match the official record.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* A. Verification Status Hero */}
            <Card className={`border-2 shadow-xs ${statusMeta.bgClass}`}>
              <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3.5">
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${statusMeta.iconWrapClass}`}
                  >
                    <StatusIcon className="h-7 w-7" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-lg font-bold tracking-tight text-foreground">
                        {statusMeta.heading}
                      </h1>
                      <Badge variant={statusMeta.badgeVariant} className="font-mono text-[10px]">
                        {result.statusLabel}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {result.explanation}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/80 px-2.5 py-1 text-foreground">
                        <strong className="text-muted-foreground">Authenticity:</strong>
                        <span className="font-semibold">{result.authenticityStatus}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/80 px-2.5 py-1 text-foreground">
                        <strong className="text-muted-foreground">Integrity:</strong>
                        <span className="font-semibold">{result.integrityStatus}</span>
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {result.report && result.student && result.approval && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* B. Student Information */}
                <Card className="shadow-xs">
                  <CardHeader className="pb-2.5">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <UserCheck className="h-4 w-4 text-primary" />
                      Student Information
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Student Name</span>
                      <span className="text-right font-semibold text-foreground">
                        {result.student.name}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Register Number</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.student.maskedRegNo}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Department</span>
                      <span className="font-medium text-foreground">{result.student.department}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-muted-foreground">Batch</span>
                      <span className="font-mono font-medium text-foreground">
                        {result.student.batchNo}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                {/* C. Report Information */}
                <Card className="shadow-xs">
                  <CardHeader className="pb-2.5">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <FileText className="h-4 w-4 text-primary" />
                      Report Information
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Report Number</span>
                      <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-foreground">
                        {result.report.reportNumber}
                        <button
                          type="button"
                          onClick={() => void handleCopyReportNumber(result.report!.reportNumber)}
                          aria-label="Copy report number"
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          {copiedReportNo ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Report Type</span>
                      <span className="text-right font-medium text-foreground">
                        {result.report.reportType}
                      </span>
                    </div>
                    {result.report.semesterNo !== null && (
                      <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                        <span className="text-muted-foreground">Semester</span>
                        <span className="font-mono font-medium text-foreground">
                          Semester {result.report.semesterNo} (v{result.report.reportVersion})
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Academic Year</span>
                      <span className="font-medium text-foreground">
                        {result.report.academicYear}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-muted-foreground">Issued On</span>
                      <span className="font-mono text-foreground">
                        {formatDateTime12h(result.report.issuedAt, result.report.issuedAt)}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                {/* D. Approval Information */}
                <Card className="shadow-xs">
                  <CardHeader className="pb-2.5">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <BadgeCheck className="h-4 w-4 text-primary" />
                      Approval Information
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Mentor ID</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.approval.mentorId ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Approval Date &amp; Time</span>
                      <span className="font-mono text-right text-foreground">
                        {result.approval.approvedAt
                          ? formatDateTime12h(result.approval.approvedAt, result.approval.approvedAt)
                          : "Pending"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-2">
                      <span className="text-muted-foreground">Seal ID</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.approval.sealId ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-muted-foreground">CAO Approval</span>
                      <span className="font-medium text-foreground">
                        {result.approval.caoStatus}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                {/* E. Document Integrity & Printed PDF Check */}
                <Card className="shadow-xs">
                  <CardHeader className="pb-2.5">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <ShieldCheck className="h-4 w-4 text-primary" />
                      Document Integrity &amp; Print Verification
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="rounded-xl border border-border bg-muted/25 p-3 font-mono text-[11px]">
                      <div className="flex justify-between gap-2">
                        <span className="text-muted-foreground">Algorithm:</span>
                        <span className="text-foreground">{result.integrity.algorithm}</span>
                      </div>
                      <div className="mt-1 flex justify-between gap-2">
                        <span className="text-muted-foreground">Record Seal:</span>
                        <span className="truncate text-foreground">
                          {result.integrity.storedHashPreview ?? "Unavailable"}
                        </span>
                      </div>
                      {result.integrity.uploadedHashPreview && (
                        <div className="mt-1 flex justify-between gap-2 border-t border-border/60 pt-1">
                          <span className="truncate text-muted-foreground">
                            Uploaded ({checkedFileName ?? "PDF"}):
                          </span>
                          <span className="shrink-0 text-foreground">
                            {result.integrity.uploadedHashPreview}
                          </span>
                        </div>
                      )}
                    </div>

                    <div
                      onDragOver={(ev) => {
                        ev.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(ev) => void handlePdfDrop(ev)}
                      className={`rounded-xl border border-dashed p-3 text-center transition-colors ${
                        dragOver
                          ? "border-primary bg-primary/5"
                          : "border-border/80 bg-muted/15"
                      }`}
                    >
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={checkingPdf}
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full gap-1.5 bg-card text-xs"
                      >
                        {checkingPdf ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileUp className="h-3.5 w-3.5" />
                        )}
                        {checkingPdf
                          ? "Verifying Printed PDF..."
                          : "Verify Printed PDF File (Laptop / Phone)"}
                      </Button>
                      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
                        Drop PDF here or click above. Print using <strong>Save as PDF</strong> (avoid Microsoft Print to PDF).
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
