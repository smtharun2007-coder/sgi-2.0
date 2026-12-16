import * as React from "react";
import {
  AlertCircle,
  BellRing,
  Building2,
  CalendarDays,
  CheckCircle2,
  Database,
  History,
  PlusCircle,
  RefreshCw,
  Save,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT,
  dispatchAnnouncementNotificationsViaEdge,
  fetchAdminSettingsBundle,
  saveSystemGovernanceSettingsInDb,
  type AdminSettingsBundle,
} from "@/services/adminSupabaseService";
import type { SystemGovernanceSettings, SystemHolidayItem } from "@/types/admin";

type SettingsTab = "institution" | "security" | "notifications" | "integrations" | "history";

export function AdminSettingsPage() {
  const [activeTab, setActiveTab] = React.useState<SettingsTab>("institution");
  const [bundle, setBundle] = React.useState<AdminSettingsBundle | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [dispatchingId, setDispatchingId] = React.useState<string | null>(null);

  const [instName, setInstName] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.institutionName
  );
  const [contactEmail, setContactEmail] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.contactEmail
  );
  const [contactPhone, setContactPhone] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.contactPhone
  );
  const [timezone, setTimezone] = React.useState(DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.timezone);
  const [holidays, setHolidays] = React.useState<SystemHolidayItem[]>([]);
  const [newHolidayDate, setNewHolidayDate] = React.useState("");
  const [newHolidayName, setNewHolidayName] = React.useState("");

  const [sessionTimeout, setSessionTimeout] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.sessionTimeoutMinutes
  );
  const [allowSignup, setAllowSignup] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.allowStudentSignup
  );
  const [emailEnabled, setEmailEnabled] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.emailNotificationsEnabled
  );
  const [avatarMaxMb, setAvatarMaxMb] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.avatarMaxMb
  );
  const [attachmentMaxMb, setAttachmentMaxMb] = React.useState(
    DEFAULT_INSTITUTIONAL_SETTINGS_DRAFT.attachmentMaxMb
  );

  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [changeReason, setChangeReason] = React.useState("");
  const [feedback, setFeedback] = React.useState("");
  const [errorMsg, setErrorMsg] = React.useState("");

  const syncFormFromSettings = (settings: SystemGovernanceSettings) => {
    setInstName(settings.institutionName);
    setContactEmail(settings.contactEmail);
    setContactPhone(settings.contactPhone);
    setTimezone(settings.timezone);
    setHolidays(settings.holidays);
    setSessionTimeout(settings.sessionTimeoutMinutes);
    setAllowSignup(settings.allowStudentSignup);
    setEmailEnabled(settings.emailNotificationsEnabled);
    setAvatarMaxMb(settings.avatarMaxMb);
    setAttachmentMaxMb(settings.attachmentMaxMb);
  };

  const loadSettings = React.useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const next = await fetchAdminSettingsBundle();
      setBundle(next);
      syncFormFromSettings(next.settings);
    } catch (err) {
      setBundle(null);
      setLoadError(
        err instanceof Error
          ? err.message
          : "Unable to load institutional settings from Supabase."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const addHoliday = () => {
    if (!newHolidayDate || !newHolidayName.trim()) return;
    setHolidays((prev) => [
      ...prev,
      { id: `HOL-${Date.now()}`, date: newHolidayDate, name: newHolidayName.trim() },
    ]);
    setNewHolidayDate("");
    setNewHolidayName("");
  };

  const saveLockRef = React.useRef(false);

  const handleConfirmSave = async () => {
    if (!bundle || saveLockRef.current || saving) return;
    saveLockRef.current = true;
    setErrorMsg("");
    setFeedback("");
    setSaving(true);
    try {
      await saveSystemGovernanceSettingsInDb(
        {
          institutionName: instName.trim(),
          contactEmail: contactEmail.trim(),
          contactPhone: contactPhone.trim(),
          timezone: timezone.trim() || "Asia/Kolkata",
          holidays,
          sessionTimeoutMinutes: sessionTimeout,
          allowStudentSignup: allowSignup,
          notifyAnnouncements: true,
          notifyApprovals: true,
          emailNotificationsEnabled: emailEnabled,
          avatarMaxMb,
          attachmentMaxMb,
        },
        bundle.settings,
        changeReason
      );
      setConfirmOpen(false);
      setChangeReason("");
      await loadSettings();
      setFeedback(
        "System governance settings saved to public.system_settings and logged to immutable Audit History."
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const handleDispatchAnnouncement = async (announcementId: string, title: string) => {
    setErrorMsg("");
    setFeedback("");
    setDispatchingId(announcementId);
    try {
      const res = await dispatchAnnouncementNotificationsViaEdge(announcementId);
      setFeedback(
        `Notification dispatch complete for "${title}": ${res.recipientsMatched} recipient(s) matched, ${res.recipientsNotified} new notification(s) inserted.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to invoke admin-institution-ops notification fan-out."
      );
    } finally {
      setDispatchingId(null);
    }
  };

  if (loading) {
    return (
      <AppShell
        portal="admin"
        title="System Settings & Integration Governance"
        subtitle="Loading live system_settings and backend infrastructure..."
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "System Settings" },
        ]}
      >
        <div className="space-y-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </AppShell>
    );
  }

  if (loadError || !bundle) {
    return (
      <AppShell
        portal="admin"
        title="System Settings & Integration Governance"
        subtitle="Live Institutional Configuration & Monitoring"
        breadcrumbs={[
          { label: "Admin Portal", to: "/admin/dashboard" },
          { label: "System Settings" },
        ]}
      >
        <ErrorState
          message={loadError || "System settings could not be loaded."}
          onRetry={() => void loadSettings()}
        />
      </AppShell>
    );
  }

  const connReport = bundle.connectivity;

  return (
    <AppShell
      portal="admin"
      title="System Settings & Integration Governance"
      subtitle="Live system_settings, Attendance Monitoring Telemetry, Edge Operations & Audit History"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "System Settings" },
      ]}
    >
      <div className="space-y-6">
        {!bundle.persistedInDb && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:text-amber-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              No row exists yet for <span className="font-mono">institutional_governance</span> in{" "}
              <span className="font-mono">public.system_settings</span>. Showing initial draft values —
              click <strong>Save Settings Changes</strong> to persist configuration in PostgreSQL.
            </span>
          </div>
        )}

        {bundle.telemetryWarnings.length > 0 && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:text-amber-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <div className="font-medium">
                Some secondary monitoring/history telemetry could not be loaded (settings remain editable):
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {bundle.telemetryWarnings.map((warning, idx) => (
                  <li key={idx}>{warning}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as SettingsTab)}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="flex-wrap">
              <TabsTrigger value="institution">Institution &amp; Calendar</TabsTrigger>
              <TabsTrigger value="security">Security &amp; Limits</TabsTrigger>
              <TabsTrigger value="notifications">Notifications &amp; Monitoring</TabsTrigger>
              <TabsTrigger value="integrations">Supabase &amp; Storage</TabsTrigger>
              <TabsTrigger value="history">
                Change History ({bundle.settingsHistory.length})
              </TabsTrigger>
            </TabsList>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void loadSettings()}
                className="gap-1.5 text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setErrorMsg("");
                  setConfirmOpen(true);
                }}
                className="gap-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5" />
                Save Settings Changes
              </Button>
            </div>
          </div>

          <TabsContent value="institution" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Building2 className="h-4 w-4 text-primary" />
                  Institution Profile &amp; Official Branding Asset
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="flex items-center gap-4 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <img
                    src="/assets/branding/sgi_icon.png"
                    alt="Official SGI Logo"
                    className="h-12 w-12 rounded-lg border border-border bg-white p-1 object-contain"
                  />
                  <div>
                    <div className="font-semibold text-foreground">Preserved Official SGI Logo</div>
                    <div className="text-muted-foreground">
                      Asset path: <span className="font-mono">/assets/branding/sgi_icon.png</span>
                    </div>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Institution Name</Label>
                    <Input value={instName} onChange={(e) => setInstName(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Official Time Zone</Label>
                    <Input value={timezone} onChange={(e) => setTimezone(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Governance Contact Email</Label>
                    <Input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Contact Phone</Label>
                    <Input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">
                        Student Self-Registration Policy
                      </span>
                      <Badge variant={allowSignup ? "success" : "secondary"} className="text-[10px]">
                        {allowSignup ? "Enabled" : "Disabled"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      Controlled in <strong>Security &amp; Limits</strong>. Mentor/Admin approval and
                      Turnstile verification remain enforced server-side.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveTab("security")}
                    className="gap-1.5 text-xs"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Configure in Security &amp; Limits
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarDays className="h-4 w-4 text-primary" />
                  Institutional Holidays ({holidays.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="flex flex-wrap gap-2">
                  <Input
                    type="date"
                    value={newHolidayDate}
                    onChange={(e) => setNewHolidayDate(e.target.value)}
                    className="w-40 text-xs"
                  />
                  <Input
                    value={newHolidayName}
                    onChange={(e) => setNewHolidayName(e.target.value)}
                    placeholder="Holiday name..."
                    className="flex-1 min-w-44 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={addHoliday}
                    className="gap-1 text-xs"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    Add Holiday
                  </Button>
                </div>

                {holidays.length === 0 ? (
                  <p className="text-muted-foreground">No holidays configured yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {holidays.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between rounded-lg border border-border/70 px-3 py-2"
                      >
                        <span>
                          <strong className="font-mono">{h.date}</strong> · {h.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setHolidays((prev) => prev.filter((x) => x.id !== h.id))}
                          className="text-muted-foreground hover:text-rose-600"
                          aria-label={`Remove holiday ${h.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="security" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Account, Session &amp; Upload Security Policies
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs">Session Timeout (Minutes)</Label>
                  <Input
                    type="number"
                    min={10}
                    max={480}
                    value={sessionTimeout}
                    onChange={(e) => setSessionTimeout(Number(e.target.value) || 30)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Avatar Upload Limit (MB)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={avatarMaxMb}
                    onChange={(e) => setAvatarMaxMb(Number(e.target.value) || 2)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Attachment Upload Limit (MB)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={25}
                    value={attachmentMaxMb}
                    onChange={(e) => setAttachmentMaxMb(Number(e.target.value) || 5)}
                  />
                </div>
                <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3 sm:col-span-3">
                  <label htmlFor="allow-student-self-registration" className="flex items-center gap-2 font-medium text-foreground cursor-pointer">
                    <input
                      id="allow-student-self-registration"
                      type="checkbox"
                      checked={allowSignup}
                      onChange={(e) => setAllowSignup(e.target.checked)}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    <span>Allow Student Self-Registration</span>
                  </label>
                  <p className="pl-5 text-[11px] text-muted-foreground">
                    When enabled, students can submit self-registration requests on /signup;
                    Mentor/Admin approval and Turnstile verification remain enforced server-side.
                    Mentor and Admin accounts are always provisioned by an Admin.
                  </p>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="notifications" className="mt-4 space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <BellRing className="h-4 w-4 text-primary" />
                  Compulsory Notification Policy &amp; Delivery Channels
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="rounded-lg border border-border/70 bg-muted/25 p-3 text-muted-foreground">
                  <strong className="text-foreground">Mandatory Delivery Enforced: </strong>
                  Announcements, academic updates, SAP/LEAP decisions, OD updates, attendance
                  threshold warnings (&lt; 80% / &lt; 60%), and 1st-of-month attendance reports cannot
                  be opted out by users.
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={emailEnabled}
                    onChange={(e) => setEmailEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>
                    Enable outbound transactional email delivery via{" "}
                    <span className="font-mono">send-support-email</span> Edge Function
                  </span>
                </label>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Send className="h-4 w-4 text-primary" />
                  Authorized Announcement Fan-Out (admin-institution-ops)
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  Re-dispatch or verify deduplicated notification delivery for published institutional
                  announcements using the server-side{" "}
                  <span className="font-mono">insert_deduped_notifications</span> RPC.
                </p>
              </CardHeader>
              <CardContent className="px-0 pb-2 text-xs">
                {bundle.publishedAnnouncements.length === 0 ? (
                  <p className="px-6 py-3 text-muted-foreground">
                    No published announcements found in <span className="font-mono">public.announcements</span>.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Announcement Title</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Target Role</TableHead>
                        <TableHead>Published</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.publishedAnnouncements.map((ann) => (
                        <TableRow key={ann.id}>
                          <TableCell className="font-medium">{ann.title}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-[10px]">
                              {ann.categoryType}
                            </Badge>
                          </TableCell>
                          <TableCell>{ann.targetRole}</TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {formatDateTime12h(ann.createdAt)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={dispatchingId === ann.id}
                              onClick={() => void handleDispatchAnnouncement(ann.id, ann.title)}
                              className="h-7 gap-1 text-xs"
                            >
                              <Send className="h-3 w-3" />
                              {dispatchingId === ann.id ? "Dispatching..." : "Dispatch Notifications"}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
                  <span>Automated Attendance Monitor Telemetry (scheduled_job_runs)</span>
                  <div className="flex items-center gap-2 text-xs font-normal">
                    <Badge variant="outline" className="font-mono">
                      Active Threshold Breaches: {bundle.activeBreachAlertsCount}
                    </Badge>
                    <Badge variant="outline" className="font-mono">
                      Monthly Reports: {bundle.monthlyReportsCount}
                    </Badge>
                  </div>
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  Scheduled attendance threshold sweeps (&lt; 80% overall / &lt; 60% subject) and
                  1st-of-month cumulative reports run server-side via pg_cron + Vault{" "}
                  <span className="font-mono">SGI_CRON_SECRET</span> on{" "}
                  <span className="font-mono">scheduled-attendance-monitor</span>. Browser clients
                  cannot invoke cron-protected endpoints directly.
                </p>
              </CardHeader>
              <CardContent className="px-0 pb-2 text-xs">
                {bundle.jobRuns.length === 0 ? (
                  <p className="px-6 py-3 text-muted-foreground">
                    No scheduled backend job executions recorded in{" "}
                    <span className="font-mono">public.scheduled_job_runs</span> yet.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Job Name</TableHead>
                        <TableHead>Reporting Key</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Processed / Skipped / Errors</TableHead>
                        <TableHead>Summary</TableHead>
                        <TableHead>Executed</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.jobRuns.map((run) => (
                        <TableRow key={run.id}>
                          <TableCell className="font-mono font-semibold">{run.jobName}</TableCell>
                          <TableCell className="font-mono">{run.reportingKey ?? "—"}</TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                run.status === "SUCCESS"
                                  ? "success"
                                  : run.status === "PARTIAL"
                                    ? "warning"
                                    : "destructive"
                              }
                              className="text-[10px]"
                            >
                              {run.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono">
                            {run.processedCount} / {run.skippedCount} / {run.errorCount}
                          </TableCell>
                          <TableCell className="max-w-xs truncate text-muted-foreground" title={run.summary ?? undefined}>
                            {run.summary ?? "—"}
                          </TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {formatDateTime12h(run.executedAt)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="integrations" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Database className="h-4 w-4 text-primary" />
                  Supabase, Storage &amp; Edge Functions Status (No Secret Keys Exposed)
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-muted/25 p-3.5 space-y-1">
                  <div className="flex items-center justify-between font-semibold">
                    <span>Supabase Project Connection</span>
                    <Badge variant={connReport.schemaReady ? "success" : "destructive"}>
                      {connReport.schemaReady ? "Connected & Verified" : "Attention Required"}
                    </Badge>
                  </div>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    Auth: {connReport.authReachable ? "OK" : "Down"} · API:{" "}
                    {connReport.apiReachable ? "OK" : "Down"} · Profile:{" "}
                    {connReport.authenticatedProfileReady ? "Active" : "Missing"}
                  </p>
                  <p className="text-muted-foreground">{connReport.message}</p>
                </div>

                <div className="rounded-lg border border-border bg-muted/25 p-3.5 space-y-1">
                  <div className="flex items-center justify-between font-semibold">
                    <span>Private Storage &amp; Edge Functions</span>
                    <Badge variant={connReport.schemaReady ? "success" : "secondary"}>
                      {connReport.schemaReady ? "Buckets & RLS Active" : "Check Migrations"}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">
                    Buckets: <span className="font-mono">sgi-avatars</span>,{" "}
                    <span className="font-mono">sgi-attachments</span>,{" "}
                    <span className="font-mono">sgi-support-attachments</span>.
                  </p>
                  <p className="text-muted-foreground">
                    Edge Functions: <span className="font-mono">admin-manage-users</span>,{" "}
                    <span className="font-mono">admin-institution-ops</span>,{" "}
                    <span className="font-mono">send-support-email</span>,{" "}
                    <span className="font-mono">sync-coding-profiles</span>,{" "}
                    <span className="font-mono">scheduled-attendance-monitor</span>,{" "}
                    <span className="font-mono">scheduled-coding-profile-sync</span>,{" "}
                    <span className="font-mono">scheduled-leap-deadline-close</span>,{" "}
                    <span className="font-mono">od-proof-retention-cleanup</span>.
                  </p>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <History className="h-4 w-4 text-primary" />
                  Settings Configuration History (public.audit_logs)
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-2">
                {bundle.settingsHistory.length === 0 ? (
                  <div className="px-6 py-4">
                    <EmptyState
                      icon={History}
                      title="No settings changes recorded yet"
                      description="Updates to institutional governance settings are appended here automatically."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Administrator</TableHead>
                        <TableHead>Previous Value</TableHead>
                        <TableHead>Updated Value</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead>Timestamp</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bundle.settingsHistory.map((h) => (
                        <TableRow key={h.id}>
                          <TableCell className="font-mono text-xs">{h.actorIdentifier}</TableCell>
                          <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={h.previousValue}>
                            {h.previousValue ?? "—"}
                          </TableCell>
                          <TableCell className="max-w-xs truncate text-xs font-medium" title={h.updatedValue}>
                            {h.updatedValue ?? "—"}
                          </TableCell>
                          <TableCell className="text-xs">{h.reason ?? "—"}</TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {formatDateTime12h(h.createdAt)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm System Settings Update"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleConfirmSave()}>
              {saving ? "Saving..." : "Confirm & Apply Settings"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {errorMsg && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {errorMsg}
            </div>
          )}
          <p className="flex items-center gap-2 text-muted-foreground">
            <Settings className="h-4 w-4 text-primary" />
            All configuration modifications are persisted to{" "}
            <span className="font-mono">public.system_settings</span> and recorded with before/after
            values in immutable Audit Logs.
          </p>
          <div className="space-y-1">
            <Label htmlFor="settings-change-reason" className="text-xs">
              Mandatory Reason
            </Label>
            <Input
              id="settings-change-reason"
              value={changeReason}
              onChange={(e) => setChangeReason(e.target.value)}
              placeholder="e.g. Updated official academic holidays for Semester 5"
            />
          </div>
        </div>
      </Dialog>
    </AppShell>
  );
}
