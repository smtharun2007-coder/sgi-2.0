import * as React from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  FileText,
  Mail,
  Paperclip,
  RefreshCw,
  Send,
  Ticket,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { SUPPORT_CATEGORIES, type SupportCategory } from "@/domain/emailServiceRules";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { SgiPdfInlineViewerCard } from "@/features/shared/SgiPdfViewerCard";
import { AboutPortalAndLeapSections } from "@/features/shared/AboutPortalAndLeapSections";
import { MOCK_PROFILE } from "@/services/mockStudentDatabase";
import {
  fetchLiveSupportRequestsForStudent,
  getSupportRequestsForStudent,
  resolveSupportAttachmentSignedUrl,
  retrySupportEmailDelivery,
  subscribeSupportRequests,
  submitSupportRequest,
  type SupportRequestRecord,
} from "@/services/supportEmailService";

const SGI_WEIGHTS = [
  { pillar: "Academic", weight: "40%", description: "CAT 1–3 scores (15% + 15% + 20%), GPA (25%), and CGPA (25%)." },
  { pillar: "Skills", weight: "20%", description: "Credit courses (3 pts), coding platforms (3 pts), and normal courses (1 pt), capped at 10." },
  { pillar: "Projects", weight: "10%", description: "Mini projects (2 pts), main projects (3 pts), and mentor-verified other projects, capped at 10." },
  { pillar: "Activities", weight: "20%", description: "Hackathons, competition wins/placements, participations, and workshops, capped at 10." },
  { pillar: "Discipline", weight: "10%", description: "Attendance % / 20 (up to 5.0) + GPA progression score (5 / 3 / 1)." },
];

const GRADE_SCALE = [
  { band: "9.0 – 10.0", grade: "O (Excellent)" },
  { band: "8.0 – 8.9", grade: "A (Very Good)" },
  { band: "7.0 – 7.9", grade: "B (Good)" },
  { band: "6.0 – 6.9", grade: "C (Average)" },
  { band: "Below 6.0", grade: "D (Needs Improvement)" },
];

export function AboutContactPage() {
  const { session } = useMockAuth();
  const [category, setCategory] = React.useState<SupportCategory>("Academics");
  const [subject, setSubject] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [attachmentFile, setAttachmentFile] = React.useState<File | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [lastSubmitted, setLastSubmitted] = React.useState<SupportRequestRecord | null>(null);
  const [previewAttachment, setPreviewAttachment] = React.useState<ViewableDocument | null>(null);
  const [showInlinePdf, setShowInlinePdf] = React.useState(false);
  const [pdfModalOpen, setPdfModalOpen] = React.useState(false);
  const inlinePdfRef = React.useRef<HTMLDivElement | null>(null);

  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const name = session?.name ?? (isLiveSupabase ? "" : MOCK_PROFILE.name);
  const rollNumber = (session?.identifier ?? (isLiveSupabase ? "" : MOCK_PROFILE.rollNo)).toUpperCase();
  const email = session?.email ?? (isLiveSupabase ? "" : MOCK_PROFILE.email);

  const [requests, setRequests] = React.useState<SupportRequestRecord[]>(() =>
    isLiveSupabase ? [] : getSupportRequestsForStudent(rollNumber)
  );

  const reloadLiveRequests = React.useCallback(async () => {
    try {
      const liveRows = await fetchLiveSupportRequestsForStudent();
      setRequests(liveRows);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load live support request history."
      );
    }
  }, []);

  React.useEffect(() => {
    if (isLiveSupabase) {
      void reloadLiveRequests();
      return;
    }
    setRequests(getSupportRequestsForStudent(rollNumber));
    return subscribeSupportRequests(() => {
      setRequests(getSupportRequestsForStudent(rollNumber));
    });
  }, [isLiveSupabase, reloadLiveRequests, rollNumber]);

  const handleContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLastSubmitted(null);
    setSubmitting(true);
    try {
      const saved = await submitSupportRequest({
        studentName: name,
        rollNumber,
        email,
        category,
        subject,
        message,
        attachmentFile,
      });
      setLastSubmitted(saved);
      setSubject("");
      setMessage("");
      setAttachmentFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      if (isLiveSupabase) {
        await reloadLiveRequests();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit support request.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryEmail = async (requestId: string) => {
    setRetryingId(requestId);
    setError("");
    try {
      const updated = await retrySupportEmailDelivery(requestId);
      setLastSubmitted(updated);
      if (isLiveSupabase) {
        await reloadLiveRequests();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to retry email delivery.");
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <AppShell
      title="About SGI & Contact Support"
      subtitle="SGI Framework Reference, Grading Rubric & Support Form"
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "About & Support" }]}
    >
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <Card className="min-w-0 xl:col-span-7">
            <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle className="flex items-center gap-2 text-base">
                <BookOpen className="h-4 w-4 text-primary" />
                About Student Growth Index (SGI)
                <Badge variant="outline" className="font-mono text-[10px]">
                  V2.2.2
                </Badge>
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={showInlinePdf ? "secondary" : "default"}
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => {
                    const next = !showInlinePdf;
                    setShowInlinePdf(next);
                    if (next) {
                      window.requestAnimationFrame(() => {
                        inlinePdfRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                      });
                    }
                  }}
                >
                  <FileText className="h-3.5 w-3.5" />
                  {showInlinePdf ? "Hide Inline PDF" : "View SGI.pdf Inline"}
                </Button>
                <a
                  href="/SGI.pdf"
                  download="SGI.pdf"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  <Download className="h-3.5 w-3.5 text-primary" />
                  Download SGI.pdf
                </a>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 text-xs text-muted-foreground">
              <p className="leading-relaxed text-foreground">
                The <strong>Student Growth Index (SGI)</strong> evaluates holistic student
                development across five weighted dimensions on a <strong>0–10</strong> scale.
              </p>
              <div className="space-y-2.5">
                {SGI_WEIGHTS.map((item) => (
                  <div key={item.pillar} className="rounded-lg border border-border/80 bg-muted/25 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-foreground">{item.pillar}</span>
                      <Badge variant="default" className="font-mono text-[10px]">
                        {item.weight}
                      </Badge>
                    </div>
                    <p className="mt-1">{item.description}</p>
                  </div>
                ))}
              </div>
              <div className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-bold text-foreground">All Semester Analysis Criteria</h3>
                <ul className="list-disc space-y-1.5 pl-4 text-xs">
                  <li>
                    <strong>Best &amp; Worst Semester</strong> – Determined by your <strong>SGI Score</strong>; highest SGI is best and lowest is worst.
                  </li>
                  <li>
                    <strong>Best &amp; Worst Subject</strong> – Only subjects with <strong>Credits (&gt; 0), CAT Marks, and CA Marks</strong> (plus a valid Grade Point) are eligible. Ranked by <strong>50% Grade Point + 25% Avg CAT Marks + 25% CA Marks</strong> (out of 100); highest score is best and lowest is worst.
                  </li>
                  <li>
                    <strong>Avg CAT Marks</strong> – Mean of CAT 1, CAT 2, and CAT 3 scores (out of 100), excluding NIL.
                  </li>
                  <li>
                    <strong>CA Marks</strong> – Final Continuous Assessment normalized out of 100.
                  </li>
                </ul>
              </div>
              <AboutPortalAndLeapSections />
            </CardContent>
          </Card>

          <div className="min-w-0 space-y-6 xl:col-span-5">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">SGI Grade Scale</CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>SGI Score</TableHead>
                      <TableHead>Classification</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {GRADE_SCALE.map((row) => (
                      <TableRow key={row.band}>
                        <TableCell className="font-mono text-xs font-semibold">{row.band}</TableCell>
                        <TableCell className="text-xs font-medium">{row.grade}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Mail className="h-4 w-4 text-primary" />
                  Contact Support
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleContact} className="space-y-3" noValidate>
                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}
                  {lastSubmitted && lastSubmitted.emailDeliveryStatus === "DELIVERED" && (
                    <div
                      role="status"
                      className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                    >
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        Support ticket <strong>{lastSubmitted.requestCode}</strong> saved and
                        notification emails delivered to support and <strong>{lastSubmitted.email}</strong>.
                      </span>
                    </div>
                  )}
                  {lastSubmitted && lastSubmitted.emailDeliveryStatus !== "DELIVERED" && (
                    <div
                      role="status"
                      className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        Ticket <strong>{lastSubmitted.requestCode}</strong> was saved, but email delivery
                        is <strong>{lastSubmitted.emailDeliveryStatus}</strong>:{" "}
                        {lastSubmitted.emailError ?? "Pending backend email dispatch."}
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <Label className="text-[11px] text-muted-foreground">Name</Label>
                      <Input value={name} readOnly className="mt-1 h-8 bg-muted/40 text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground">Roll Number</Label>
                      <Input value={rollNumber} readOnly className="mt-1 h-8 bg-muted/40 font-mono text-xs" />
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground">Email</Label>
                      <Input value={email} readOnly className="mt-1 h-8 bg-muted/40 text-xs" />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="supportCategory" className="text-xs">
                      Support Category
                    </Label>
                    <select
                      id="supportCategory"
                      value={category}
                      onChange={(e) => setCategory(e.target.value as SupportCategory)}
                      disabled={submitting}
                      className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {SUPPORT_CATEGORIES.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="supportSub" className="text-xs">
                      Subject
                    </Label>
                    <Input
                      id="supportSub"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Academic / LEAP / Portal query..."
                      className="mt-1 h-9 text-xs"
                      maxLength={140}
                      disabled={submitting}
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="supportMsg" className="text-xs">
                      Message
                    </Label>
                    <Textarea
                      id="supportMsg"
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="Describe your question or issue clearly (at least 10 characters)..."
                      className="mt-1 text-xs"
                      rows={4}
                      disabled={submitting}
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="supportAttachment" className="text-xs">
                      Optional Screenshot / Document (PDF, PNG, JPG, WEBP · max 5 MB)
                    </Label>
                    <div className="mt-1 flex items-center gap-2">
                      <Input
                        ref={fileInputRef}
                        id="supportAttachment"
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp"
                        disabled={submitting}
                        onChange={(e) => setAttachmentFile(e.target.files?.[0] ?? null)}
                        className="h-9 cursor-pointer text-xs file:mr-2 file:rounded file:border-0 file:bg-muted file:px-2 file:py-1 file:text-[11px] file:font-medium"
                      />
                      {attachmentFile && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2"
                          onClick={() => {
                            setAttachmentFile(null);
                            if (fileInputRef.current) fileInputRef.current.value = "";
                          }}
                          title="Remove attachment"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                    {attachmentFile && (
                      <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                        <Paperclip className="h-3 w-3" />
                        {attachmentFile.name} ({(attachmentFile.size / 1024).toFixed(1)} KB)
                      </p>
                    )}
                  </div>
                  <Button type="submit" size="sm" className="w-full gap-1.5 text-xs" disabled={submitting}>
                    <Send className="h-3.5 w-3.5" />
                    {submitting ? "Submitting Support Request..." : "Submit Support Request"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        </div>

        {showInlinePdf && (
          <div ref={inlinePdfRef} id="sgi-inline-pdf-viewer">
            <SgiPdfInlineViewerCard
              openModal={pdfModalOpen}
              onOpenModalChange={setPdfModalOpen}
            />
          </div>
        )}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center justify-between gap-2 text-base">
              <span className="flex items-center gap-2">
                <Ticket className="h-4 w-4 text-primary" />
                My Support Requests
              </span>
              <Badge variant="outline" className="text-[11px]">
                {requests.length} {requests.length === 1 ? "Ticket" : "Tickets"}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {requests.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-muted-foreground">
                No support requests submitted under <strong>{rollNumber}</strong> yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {requests.map((rec) => (
                  <div
                    key={rec.id}
                    className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-foreground">
                          {rec.requestCode}
                        </span>
                        <Badge variant="secondary" className="text-[10px]">
                          {rec.category}
                        </Badge>
                        <Badge variant="outline" className="text-[10px]">
                          {rec.status}
                        </Badge>
                        <Badge
                          variant={
                            rec.emailDeliveryStatus === "DELIVERED"
                              ? "success"
                              : rec.emailDeliveryStatus === "PENDING"
                                ? "warning"
                                : "destructive"
                          }
                          className="text-[10px]"
                        >
                          Email: {rec.emailDeliveryStatus}
                        </Badge>
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {formatDateTime12h(rec.createdAt)}
                      </span>
                    </div>
                    <p className="font-medium text-foreground">{rec.subject}</p>
                    <p className="whitespace-pre-line leading-relaxed text-muted-foreground">
                      {rec.message}
                    </p>
                    {rec.adminRemarks && (
                      <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-foreground">
                        <span className="font-semibold">Admin Remarks:</span> {rec.adminRemarks}
                      </div>
                    )}
                    {rec.emailError && rec.emailDeliveryStatus !== "DELIVERED" && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        {rec.emailError}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div>
                        {rec.attachmentName && (
                          <DocumentInlineDownloadTrigger
                            doc={{
                              name: rec.attachmentName,
                              url: rec.attachmentUrl ?? null,
                              ...(isLiveSupabase && rec.attachmentPath
                                ? {
                                    resolveUrl: () =>
                                      resolveSupportAttachmentSignedUrl(rec.attachmentPath!),
                                  }
                                : {}),
                            }}
                            onPreview={setPreviewAttachment}
                          />
                        )}
                      </div>
                      {rec.emailDeliveryStatus !== "DELIVERED" && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1 text-[11px]"
                          disabled={retryingId === rec.id}
                          onClick={() => handleRetryEmail(rec.id)}
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${retryingId === rec.id ? "animate-spin" : ""}`}
                          />
                          {retryingId === rec.id ? "Retrying..." : "Retry Email"}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <DocumentPreviewModal
          doc={previewAttachment}
          onClose={() => setPreviewAttachment(null)}
        />
      </div>
    </AppShell>
  );
}
