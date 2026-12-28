import * as React from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Ban,
  CheckCircle2,
  Clock,
  FileUp,
  Search,
  ShieldAlert,
  ShieldCheck,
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

export function VerifyDocumentPage() {
  const { verificationId } = useParams<{ verificationId?: string }>();
  const navigate = useNavigate();

  const [lookupInput, setLookupInput] = React.useState(verificationId ?? "");
  const [loading, setLoading] = React.useState<boolean>(Boolean(verificationId));
  const [checkingPdf, setCheckingPdf] = React.useState(false);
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
    setLookupInput(verificationId ?? "");
    setCheckedFileName(null);
    if (verificationId) {
      void runVerification({ vId: verificationId });
    } else {
      setResult(null);
      setLoading(false);
    }
  }, [verificationId, runVerification]);

  const handleManualLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lookupInput.trim();
    if (!cleaned) return;
    setCheckedFileName(null);
    if (/^[a-f0-9]{32}$/i.test(cleaned)) {
      navigate(`/verify/${cleaned.toLowerCase()}`);
    } else {
      void runVerification({ rNo: cleaned.toUpperCase() });
    }
  };

  const handlePdfIntegrityCheck = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCheckedFileName(file.name);
    let targetVid: string | undefined;
    let targetRNo: string | undefined;
    const cleaned = (verificationId || lookupInput).trim();
    if (/^[a-f0-9]{32}$/i.test(cleaned)) {
      targetVid = cleaned.toLowerCase();
    } else if (result?.report?.reportNumber) {
      targetRNo = result.report.reportNumber;
    } else if (cleaned) {
      targetRNo = cleaned.toUpperCase();
    }

    if (!targetVid && !targetRNo) {
      setCheckingPdf(true);
      const extracted = await extractVerificationIdentifiersFromPdf(file);
      if (extracted.verificationId) {
        targetVid = extracted.verificationId;
        setLookupInput(extracted.verificationId);
      } else if (extracted.reportNumber) {
        targetRNo = extracted.reportNumber;
        setLookupInput(extracted.reportNumber);
      }
    }

    await runVerification({ vId: targetVid, rNo: targetRNo, file });
  };

  const statusMeta = (() => {
    switch (result?.status) {
      case "VERIFIED":
        return {
          icon: CheckCircle2,
          bgClass: "border-emerald-500/35 bg-emerald-500/10",
          iconClass: "text-emerald-600 dark:text-emerald-400",
          badgeVariant: "success" as const,
          heading: "Document Verified",
        };
      case "INTEGRITY_FAILED":
        return {
          icon: ShieldAlert,
          bgClass: "border-destructive/40 bg-destructive/10",
          iconClass: "text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Integrity Verification Failed",
        };
      case "REVOKED":
        return {
          icon: Ban,
          bgClass: "border-destructive/40 bg-destructive/10",
          iconClass: "text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Document Revoked",
        };
      case "PENDING":
        return {
          icon: Clock,
          bgClass: "border-amber-500/40 bg-amber-500/10",
          iconClass: "text-amber-600 dark:text-amber-400",
          badgeVariant: "warning" as const,
          heading: "Approval Pending",
        };
      default:
        return {
          icon: XCircle,
          bgClass: "border-border bg-muted/40",
          iconClass: "text-destructive",
          badgeVariant: "destructive" as const,
          heading: "Invalid / Not Found",
        };
    }
  })();

  const StatusIcon = statusMeta.icon;

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top Institutional Verification Bar */}
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <img
              src="/assets/branding/sgi_icon.png"
              alt="SGI Logo"
              className="h-9 w-9 rounded-lg border border-border bg-white p-0.5 object-contain"
            />
            <div>
              <div className="text-sm font-bold tracking-tight text-foreground">
                SGI — Student Growth Index
              </div>
              <div className="text-[11px] text-muted-foreground">
                Public Document &amp; QR Authenticity Verification
              </div>
            </div>
          </div>
          <Link to="/login">
            <Button type="button" variant="outline" size="sm" className="text-xs">
              Open SGI Portal
            </Button>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-6 sm:px-6">
        {/* Manual Lookup Card */}
        <Card>
          <CardContent className="p-4">
            <form onSubmit={handleManualLookup} className="flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                  placeholder="Enter Report Number (e.g. SGI/2026-27/S03/00001) or Verification ID"
                  className="h-9 pl-9 font-mono text-xs"
                />
              </div>
              <Button type="submit" size="sm" className="h-9 px-4 text-xs">
                Verify Document
              </Button>
            </form>
          </CardContent>
        </Card>

        {loading ? (
          <Card>
            <CardContent className="space-y-3 p-6">
              <Skeleton className="h-14 w-full rounded-xl" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Skeleton className="h-32 w-full rounded-xl" />
                <Skeleton className="h-32 w-full rounded-xl" />
              </div>
            </CardContent>
          </Card>
        ) : errorMsg ? (
          <Card className="border-destructive/40 bg-destructive/5">
            <CardContent className="p-5 text-sm text-destructive">{errorMsg}</CardContent>
          </Card>
        ) : !result ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center gap-3 p-8 text-center">
              <ShieldCheck className="h-10 w-10 text-primary" />
              <h1 className="text-base font-semibold">
                Scan a Report QR Code, Enter Report Number, or Upload a Printed PDF
              </h1>
              <p className="max-w-md text-xs text-muted-foreground">
                Every official SGI 2.0 printed report embeds a permanent Report Number and scannable QR code backed by institutional record verification.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(ev) => void handlePdfIntegrityCheck(ev)}
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={checkingPdf}
                onClick={() => fileInputRef.current?.click()}
                className="mt-1 gap-1.5 text-xs"
              >
                <FileUp className="h-3.5 w-3.5" />
                {checkingPdf ? "Verifying Printed PDF..." : "Upload Printed PDF to Verify"}
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* A. Verification Status */}
            <Card className={`border-2 ${statusMeta.bgClass}`}>
              <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <StatusIcon className={`mt-0.5 h-8 w-8 shrink-0 ${statusMeta.iconClass}`} />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-lg font-bold tracking-tight text-foreground">
                        {statusMeta.heading}
                      </h1>
                      <Badge variant={statusMeta.badgeVariant} className="font-mono text-[10px]">
                        {result.statusLabel}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{result.explanation}</p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-foreground">
                      <span>
                        <strong>Authenticity:</strong> {result.authenticityStatus}
                      </span>
                      <span>
                        <strong>Integrity:</strong> {result.integrityStatus}
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {result.report && result.student && result.approval && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* B. Student Information */}
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Student Information</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Student Name</span>
                      <span className="font-semibold text-foreground">{result.student.name}</span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Register Number</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.student.maskedRegNo}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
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
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Report Information</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Report Number</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.report.reportNumber}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Report Type</span>
                      <span className="font-medium text-foreground">{result.report.reportType}</span>
                    </div>
                    {result.report.semesterNo !== null && (
                      <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                        <span className="text-muted-foreground">Semester</span>
                        <span className="font-mono font-medium text-foreground">
                          Semester {result.report.semesterNo} (v{result.report.reportVersion})
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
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
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Approval Information</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Mentor ID</span>
                      <span className="font-mono font-semibold text-foreground">
                        {result.approval.mentorId ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Approval Date &amp; Time</span>
                      <span className="font-mono text-foreground">
                        {result.approval.approvedAt
                          ? formatDateTime12h(result.approval.approvedAt, result.approval.approvedAt)
                          : "Pending"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">Seal ID</span>
                      <span className="font-mono text-foreground">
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
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Document Integrity &amp; Print Verification</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="rounded-lg border border-border bg-muted/25 p-2.5 font-mono text-[11px]">
                      <div>
                        <span className="text-muted-foreground">Algorithm:</span>{" "}
                        {result.integrity.algorithm}
                      </div>
                      <div className="mt-0.5">
                        <span className="text-muted-foreground">Record Seal:</span>{" "}
                        {result.integrity.storedHashPreview ?? "Unavailable"}
                      </div>
                      {result.integrity.uploadedHashPreview && (
                        <div className="mt-0.5">
                          <span className="text-muted-foreground">
                            Uploaded ({checkedFileName ?? "PDF"}):
                          </span>{" "}
                          {result.integrity.uploadedHashPreview}
                        </div>
                      )}
                    </div>

                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/pdf,.pdf"
                        onChange={(ev) => void handlePdfIntegrityCheck(ev)}
                        className="hidden"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={checkingPdf}
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full gap-1.5 text-xs"
                      >
                        <FileUp className="h-3.5 w-3.5" />
                        {checkingPdf
                          ? "Verifying Printed PDF..."
                          : "Verify Printed PDF File (Laptop / Phone)"}
                      </Button>
                      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
                        Print using browser <strong>Save as PDF</strong> (avoid Microsoft Print to PDF / image-only drivers so the text layer is preserved).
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
