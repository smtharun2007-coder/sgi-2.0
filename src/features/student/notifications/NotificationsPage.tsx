import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  BellRing,
  CalendarCheck2,
  CheckCheck,
  Laptop,
  Lock,
  Megaphone,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
  WifiOff,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { AnnouncementCard } from "@/features/shared/AnnouncementCard";
import { canMutatePreviewModule } from "@/features/shared/PreviewReadOnlyGuard";
import { useMockAuth } from "@/context/MockAuthContext";
import { useNotifications } from "@/context/NotificationContext";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import {
  isAnnouncementVisibleToStudent,
  loadAnnouncements,
  subscribeAnnouncements,
} from "@/services/announcementStore";
import {
  getMonthlyReportsForViewer,
  subscribeAttendanceMonitor,
} from "@/services/attendanceMonitorStore";
import { fetchLiveMonthlyReportsForRole } from "@/services/liveRolePortalService";
import {
  fetchLiveAnnouncementsForViewer,
  type LiveMonthlyAttendanceReport,
} from "@/services/liveStudentPortalService";
import { MOCK_MENTOR_STUDENTS } from "@/services/mockRoleDatabase";
import { MOCK_PROFILE } from "@/services/mockStudentDatabase";
import {
  NOTIFICATION_CATEGORY_OPTIONS,
  formatNotificationTimeLabel,
  getNotificationCategoryLabel,
} from "@/services/notificationService";
import { playNotificationSound } from "@/services/notificationSound";
import type { MentorAnnouncementItem } from "@/types/sgi";

export function NotificationsPage({
  defaultTab = "notifications",
}: {
  defaultTab?: "notifications" | "announcements" | "preferences";
}) {
  const { session } = useMockAuth();
  const {
    items,
    totalCount,
    unreadCount,
    hasMore,
    loading,
    loadingMore,
    clearingRead,
    error,
    actionError,
    realtimeStatus,
    isLiveBackendActive,
    preferences,
    preferencesLoading,
    preferencesSaving,
    preferencesError,
    refresh,
    loadMore,
    markRead,
    markAllRead,
    clearReadNotifications,
    savePreferences,
    clearActionError,
    resolveTargetPath,
    pushSupport,
    pushDevices,
    pushDevicesLoading,
    pushActionBusy,
    pushError,
    pushStatusMessage,
    currentDeviceRegistered,
    currentDeviceSubscriptionId,
    refreshPushDevices,
    enableThisDevicePush,
    disableThisDevicePush,
    deactivateDeviceSubscription,
  } = useNotifications();

  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const initialTab =
    requestedTab === "preferences" ||
    requestedTab === "announcements" ||
    requestedTab === "attendance-reports" ||
    requestedTab === "notifications"
      ? requestedTab
      : defaultTab;

  const [tab, setTab] = React.useState<
    "notifications" | "announcements" | "attendance-reports" | "preferences"
  >(initialTab);

  React.useEffect(() => {
    if (
      requestedTab === "preferences" ||
      requestedTab === "announcements" ||
      requestedTab === "attendance-reports" ||
      requestedTab === "notifications"
    ) {
      setTab(requestedTab);
    }
  }, [requestedTab]);
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const [monitorTick, setMonitorTick] = React.useState(0);
  React.useEffect(() => {
    if (isLiveSupabase) return;
    return subscribeAttendanceMonitor(() => setMonitorTick((t) => t + 1));
  }, [isLiveSupabase]);

  const [categoryFilter, setCategoryFilter] = React.useState<string>("All");
  const [readFilter, setReadFilter] = React.useState<"all" | "unread" | "read">("all");
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(1);

  const [announcements, setAnnouncements] = React.useState<MentorAnnouncementItem[]>(() =>
    isLiveSupabase ? [] : loadAnnouncements()
  );
  const [announcementsLoading, setAnnouncementsLoading] = React.useState(false);
  const [announcementsError, setAnnouncementsError] = React.useState<string | null>(null);
  const [liveMonthlyReports, setLiveMonthlyReports] = React.useState<LiveMonthlyAttendanceReport[]>([]);
  const [reportsLoading, setReportsLoading] = React.useState(false);
  const [reportsError, setReportsError] = React.useState<string | null>(null);

  // Preference draft synchronized from authoritative DB preferences
  const [pushEnabledDraft, setPushEnabledDraft] = React.useState(preferences.pushEnabled);
  const [soundEnabledDraft, setSoundEnabledDraft] = React.useState(
    preferences.websiteSoundEnabled
  );
  const [categoryPrefsDraft, setCategoryPrefsDraft] = React.useState<Record<string, boolean>>(
    preferences.pushCategories
  );
  const [prefFeedback, setPrefFeedback] = React.useState<string | null>(null);
  const [soundTestNote, setSoundTestNote] = React.useState<string | null>(null);

  // Unified inline preview + download modal
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  React.useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  React.useEffect(() => {
    setPushEnabledDraft(preferences.pushEnabled);
    setSoundEnabledDraft(preferences.websiteSoundEnabled);
    setCategoryPrefsDraft(preferences.pushCategories);
  }, [preferences.pushEnabled, preferences.websiteSoundEnabled, preferences.pushCategories]);

  const loadLiveExtras = React.useCallback(async () => {
    if (!session || session.authMode !== "supabase") return;
    setAnnouncementsLoading(true);
    setAnnouncementsError(null);
    setReportsLoading(true);
    setReportsError(null);
    const [annResult, repResult] = await Promise.allSettled([
      fetchLiveAnnouncementsForViewer(),
      session.role !== "admin" ? fetchLiveMonthlyReportsForRole(session) : Promise.resolve([]),
    ]);

    if (annResult.status === "fulfilled") {
      setAnnouncements(annResult.value);
    } else {
      setAnnouncements([]);
      setAnnouncementsError(
        annResult.reason instanceof Error
          ? annResult.reason.message
          : "Failed to load announcements from Supabase."
      );
    }

    if (repResult.status === "fulfilled") {
      setLiveMonthlyReports(repResult.value);
    } else {
      setLiveMonthlyReports([]);
      setReportsError(
        repResult.reason instanceof Error
          ? repResult.reason.message
          : "Failed to load monthly attendance reports from Supabase."
      );
    }

    setAnnouncementsLoading(false);
    setReportsLoading(false);
  }, [session]);

  React.useEffect(() => {
    if (isLiveSupabase) {
      void loadLiveExtras();
      return;
    }
    const syncAnn = () => setAnnouncements(loadAnnouncements());
    syncAnn();
    return subscribeAnnouncements(syncAnn);
  }, [isLiveSupabase, loadLiveExtras]);

  const portalRole = session?.role ?? "student";
  const canViewLocalPreviewTabs = !isLiveSupabase && canMutatePreviewModule(session);

  const visibleAnnouncements = React.useMemo(() => {
    if (isLiveSupabase) {
      return announcements;
    }
    if (portalRole !== "student") return [];
    if (!canViewLocalPreviewTabs) return [];
    return announcements.filter((ann) =>
      isAnnouncementVisibleToStudent(ann, {
        rollNo: session?.identifier || MOCK_PROFILE.rollNo,
        department: MOCK_PROFILE.department,
        batchNo: MOCK_PROFILE.batchNo,
        currentSemester: MOCK_PROFILE.currentSemester,
        classSection: MOCK_PROFILE.classSection,
      })
    );
  }, [announcements, canViewLocalPreviewTabs, isLiveSupabase, portalRole, session?.identifier]);

  const categoryChoices = React.useMemo(() => {
    const keys = new Set<string>(NOTIFICATION_CATEGORY_OPTIONS.map((opt) => opt.key));
    for (const item of items) {
      if (item.category) keys.add(item.category);
    }
    return ["All", ...Array.from(keys)];
  }, [items]);

  const filtered = React.useMemo(() => {
    return items.filter((n) => {
      if (categoryFilter !== "All" && n.category !== categoryFilter) return false;
      if (readFilter === "unread" && n.read) return false;
      if (readFilter === "read" && !n.read) return false;
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return n.title.toLowerCase().includes(q) || n.message.toLowerCase().includes(q);
    });
  }, [categoryFilter, items, query, readFilter]);

  const pageSize = 5;
  const paged = filtered.slice((page - 1) * pageSize, page * pageSize);

  React.useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [filtered.length, page]);

  if (loading && items.length === 0) {
    return (
      <AppShell
        portal={portalRole}
        title="Notifications & Announcements"
      >
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }

  if (error && items.length === 0) {
    return (
      <AppShell
        portal={portalRole}
        title="Notifications & Announcements"
      >
        <ErrorState message={error} onRetry={() => void refresh()} />
      </AppShell>
    );
  }

  const currentIdentifier = session?.identifier ?? "";
  const privateMonthlyReports =
    portalRole === "admin" || !canViewLocalPreviewTabs
      ? []
      : getMonthlyReportsForViewer({
          role: portalRole,
          identifier: currentIdentifier || MOCK_PROFILE.rollNo,
          assignedStudentRolls:
            portalRole === "mentor" ? MOCK_MENTOR_STUDENTS.map((s) => s.rollNo) : undefined,
        });
  void monitorTick;

  const dashboardPath =
    portalRole === "mentor"
      ? "/mentor/dashboard"
      : portalRole === "admin"
        ? "/admin/dashboard"
        : "/dashboard";

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrefFeedback(null);
    const ok = await savePreferences({
      pushEnabled: pushEnabledDraft,
      websiteSoundEnabled: soundEnabledDraft,
      pushCategories: categoryPrefsDraft,
    });
    if (ok) {
      setPrefFeedback("Notification preferences saved.");
    }
  };

  const handleToggleCategoryPref = (categoryKey: string, enabled: boolean) => {
    setPrefFeedback(null);
    setCategoryPrefsDraft((prev) => ({
      ...prev,
      [categoryKey]: enabled,
    }));
  };

  const handleTestSound = async () => {
    setSoundTestNote(null);
    const outcome = await playNotificationSound();
    if (outcome === "played") {
      setSoundTestNote("Played website notification chime.");
    } else if (outcome === "blocked") {
      setSoundTestNote(
        "Browser autoplay/audio permission blocked playback. Notifications still appear cleanly without sound."
      );
    } else {
      setSoundTestNote(
        "Web Audio playback is unavailable in this browser. Notifications continue working normally."
      );
    }
  };

  return (
    <AppShell
      portal={portalRole}
      title="Notifications & Announcements"
      subtitle="Synchronized Notification Centre, Preferences & Role Notices"
      breadcrumbs={[{ label: "Home", to: dashboardPath }, { label: "Notifications" }]}
    >
      <div className="space-y-6">
        <Tabs
          value={tab}
          onValueChange={(v) =>
            setTab(
              v as "notifications" | "announcements" | "attendance-reports" | "preferences"
            )
          }
        >
          <TabsList className="flex-wrap">
            <TabsTrigger value="notifications">
              Notifications ({unreadCount} unread)
            </TabsTrigger>
            <TabsTrigger value="preferences" className="gap-1.5">
              <Settings2 className="h-3.5 w-3.5" />
              Preferences
            </TabsTrigger>
            {portalRole !== "admin" && (
              <TabsTrigger value="attendance-reports" className="gap-1.5">
                <Lock className="h-3 w-3" />
                Monthly Attendance Reports ({privateMonthlyReports.length})
              </TabsTrigger>
            )}
            {portalRole === "student" && (
              <TabsTrigger value="announcements">
                Announcements ({visibleAnnouncements.length})
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="notifications" className="mt-4">
            <Card>
              <CardHeader className="space-y-4 pb-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    <BellRing className="h-4 w-4 text-primary" />
                    <CardTitle className="text-base">
                      Notification Centre ({unreadCount} unread)
                    </CardTitle>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {!isLiveBackendActive
                        ? "UNAUTHENTICATED"
                        : realtimeStatus === "connected"
                          ? "REALTIME LIVE"
                          : realtimeStatus === "error"
                            ? "RECONNECTING"
                            : "CONNECTING"}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-full sm:w-56">
                      <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setPage(1);
                        }}
                        placeholder="Search notifications..."
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                    {isLiveBackendActive && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => void refresh()}
                        disabled={loading}
                      >
                        <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                        Refresh
                      </Button>
                    )}
                    {unreadCount > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => void markAllRead()}
                      >
                        <CheckCheck className="h-3.5 w-3.5 text-primary" />
                        Mark all as read
                      </Button>
                    )}
                    {isLiveBackendActive &&
                      (items.some((n) => n.read) || totalCount > unreadCount) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={Boolean(clearingRead) || loading}
                          aria-label="Clear all read notifications"
                          className="h-8 gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => void clearReadNotifications?.()}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {clearingRead ? "Clearing read..." : "Clear all read"}
                        </Button>
                      )}
                  </div>
                </div>

                {actionError && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    <div className="flex items-center gap-2">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{actionError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={clearActionError}
                      className="font-semibold underline"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {error && items.length > 0 && (
                  <div
                    role="status"
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                  >
                    <span>Showing previously loaded notifications ({error}).</span>
                    <button
                      type="button"
                      onClick={() => void refresh()}
                      className="font-semibold underline"
                    >
                      Retry sync
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {categoryChoices.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setCategoryFilter(cat);
                          setPage(1);
                        }}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          categoryFilter === cat
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {cat === "All" ? "All" : getNotificationCategoryLabel(cat)}
                      </button>
                    ))}
                  </div>
                  <div className="flex rounded-lg border border-border p-0.5 text-[11px]">
                    {(["all", "unread", "read"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setReadFilter(r);
                          setPage(1);
                        }}
                        className={`rounded-md px-2.5 py-1 capitalize ${
                          readFilter === r
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-3 pb-4">
                {paged.length === 0 ? (
                  <div className="pb-2">
                    <EmptyState
                      title="No notifications"
                      description={
                        !isLiveBackendActive
                          ? "Sign in with an active institutional Supabase account to view live notifications."
                          : "No notifications match the selected filters."
                      }
                    />
                  </div>
                ) : (
                  <div className="space-y-3">
                    {paged.map((item) => {
                      const safeTarget = resolveTargetPath(item.targetPath);
                      return (
                        <div
                          key={item.id}
                          className={cn(
                            "flex flex-col justify-between gap-3 rounded-xl border p-4 sm:flex-row sm:items-center",
                            !item.read
                              ? "border-primary/35 bg-primary/5"
                              : "border-border/80 bg-muted/20"
                          )}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              {!item.read && <span className="h-2 w-2 rounded-full bg-primary" />}
                              <Badge variant="outline" className="text-[10px]">
                                {item.category === "General Announcements" && (
                                  <Megaphone className="mr-1 h-3 w-3 text-primary" />
                                )}
                                {getNotificationCategoryLabel(item.category)}
                              </Badge>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {item.timeLabel}
                              </span>
                              {item.read && item.readAt && (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  · Read {formatNotificationTimeLabel(item.readAt)}
                                </span>
                              )}
                            </div>
                            <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
                            <p className="text-xs text-muted-foreground">{item.message}</p>
                            {item.attachmentName && (
                              <div className="font-mono text-[11px] text-primary">
                                Attachment: {item.attachmentName}
                              </div>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            {!item.read && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 text-xs"
                                onClick={() => void markRead(item.id)}
                              >
                                Mark Read
                              </Button>
                            )}
                            <Button asChild variant="outline" size="sm" className="h-8 gap-1 text-xs">
                              <Link to={safeTarget} onClick={() => void markRead(item.id)}>
                                Open
                                <ArrowRight className="h-3.5 w-3.5" />
                              </Link>
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <Pagination
                  page={page}
                  pageSize={pageSize}
                  totalItems={filtered.length}
                  onPageChange={setPage}
                />

                {isLiveBackendActive && items.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                    <span>
                      Loaded <strong className="font-mono text-foreground">{items.length}</strong> of{" "}
                      <strong className="font-mono text-foreground">{totalCount}</strong> total
                      notifications
                    </span>
                    {hasMore && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={loadingMore}
                        onClick={() => void loadMore()}
                      >
                        {loadingMore ? "Loading older..." : "Load older notifications"}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="preferences" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Settings2 className="h-4 w-4 text-primary" />
                  Notification Preferences
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  Manage website alert sound and saved preferences for upcoming external push
                  delivery. Mandatory institutional notifications remain visible in the portal at all
                  times.
                </p>
              </CardHeader>
              <CardContent>
                {preferencesLoading ? (
                  <Skeleton className="h-48 w-full rounded-xl" />
                ) : (
                  <form onSubmit={handleSavePreferences} className="space-y-5 text-xs">
                    {preferencesError && (
                      <div
                        role="alert"
                        className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive"
                      >
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        <span>{preferencesError}</span>
                      </div>
                    )}

                    {prefFeedback && (
                      <div
                        role="status"
                        className="rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-emerald-700 dark:text-emerald-300"
                      >
                        {prefFeedback}
                      </div>
                    )}

                    <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 font-semibold text-foreground">
                            {soundEnabledDraft ? (
                              <Volume2 className="h-4 w-4 text-primary" />
                            ) : (
                              <VolumeX className="h-4 w-4 text-muted-foreground" />
                            )}
                            <span>Website Notification Sound</span>
                          </div>
                          <p className="text-muted-foreground">
                            Play a subtle chime when a new unread notification arrives in real time
                            while you have SGI open.
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-[11px]"
                            onClick={() => void handleTestSound()}
                          >
                            Test sound
                          </Button>
                          <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                            <input
                              type="checkbox"
                              checked={soundEnabledDraft}
                              onChange={(e) => {
                                setPrefFeedback(null);
                                setSoundEnabledDraft(e.target.checked);
                              }}
                              className="h-4 w-4 accent-primary"
                            />
                            <span>{soundEnabledDraft ? "Enabled" : "Muted"}</span>
                          </label>
                        </div>
                      </div>
                      {soundTestNote && (
                        <p className="text-[11px] text-muted-foreground">{soundTestNote}</p>
                      )}
                    </div>

                    <div className="space-y-4 rounded-xl border border-border/80 bg-muted/20 p-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                            <span>External Web Push Notifications</span>
                            <Badge
                              variant={
                                currentDeviceRegistered
                                  ? "success"
                                  : pushSupport.permission === "denied"
                                    ? "destructive"
                                    : "outline"
                              }
                              className="font-mono text-[10px]"
                            >
                              {currentDeviceRegistered
                                ? "THIS DEVICE ACTIVE"
                                : pushSupport.permission === "denied"
                                  ? "PERMISSION BLOCKED"
                                  : pushSupport.canEnable
                                    ? "READY TO ENABLE"
                                    : "UNAVAILABLE"}
                            </Badge>
                          </div>
                          <p className="text-muted-foreground">
                            Receive external Web Push alerts for your institutional account even
                            when SGI is closed (subject to browser, OS, permission, and network
                            availability), and manage your account preference in{" "}
                            <span className="font-mono">user_notification_preferences</span>.
                          </p>
                        </div>
                        <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 font-medium">
                          <input
                            type="checkbox"
                            checked={pushEnabledDraft}
                            onChange={(e) => {
                              setPrefFeedback(null);
                              setPushEnabledDraft(e.target.checked);
                            }}
                            className="h-4 w-4 accent-primary"
                          />
                          <span>{pushEnabledDraft ? "Account Opt-In On" : "Account Opt-In Off"}</span>
                        </label>
                      </div>

                      {pushDevices.length > 0 && (!preferences.pushEnabled || !pushEnabledDraft) && (
                        <div
                          role="status"
                          className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200"
                        >
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {!preferences.pushEnabled
                              ? "Your device is registered, but external push delivery is currently suppressed because Account Opt-In is disabled in your saved preferences. Turn Account Opt-In on and click Save Preferences to receive alerts."
                              : "Account Opt-In is toggled off in your unsaved draft. Click Save Preferences below if you intend to suppress external push delivery for all registered devices."}
                          </span>
                        </div>
                      )}

                      {!pushSupport.isOnline && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                          <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            You are currently offline. Reconnect to register, sync, or remove Web
                            Push subscriptions on this device.
                          </span>
                        </div>
                      )}

                      {pushSupport.reason && pushSupport.isOnline && (
                        <div className="flex items-start gap-2 rounded-lg border border-border/80 bg-background/70 px-3 py-2 text-[11px] text-muted-foreground">
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                          <span>{pushSupport.reason}</span>
                        </div>
                      )}

                      {pushError && (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[11px] text-destructive"
                        >
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{pushError}</span>
                        </div>
                      )}

                      {pushStatusMessage && (
                        <div
                          role="status"
                          className="rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300"
                        >
                          {pushStatusMessage}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 p-3">
                        <div className="space-y-0.5">
                          <div className="font-medium text-foreground">This Browser / Device</div>
                          <div className="text-[11px] text-muted-foreground">
                            Permission requests are only triggered when you click Enable Push below.
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {currentDeviceRegistered ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={!isLiveBackendActive || pushActionBusy || !pushSupport.isOnline}
                              onClick={() => void disableThisDevicePush()}
                            >
                              {pushActionBusy ? "Updating..." : "Disable on This Device"}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={!isLiveBackendActive || !pushSupport.canEnable || pushActionBusy}
                              onClick={() => void enableThisDevicePush()}
                            >
                              {pushActionBusy ? "Enabling..." : "Enable Push on This Device"}
                            </Button>
                          )}
                          {isLiveBackendActive && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-8 gap-1 text-xs"
                              disabled={pushDevicesLoading || pushActionBusy || !pushSupport.isOnline}
                              onClick={() => void refreshPushDevices()}
                            >
                              <RefreshCw
                                className={cn("h-3 w-3", pushDevicesLoading && "animate-spin")}
                              />
                              Sync Devices
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2 border-t border-border/60 pt-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            Registered Devices ({pushDevices.length})
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            Multiple devices supported per account
                          </span>
                        </div>
                        {!isLiveBackendActive ? (
                          <p className="text-[11px] text-muted-foreground">
                            Sign in with an active institutional Supabase account to register or
                            manage device push subscriptions.
                          </p>
                        ) : pushDevicesLoading && pushDevices.length === 0 ? (
                          <Skeleton className="h-14 w-full rounded-lg" />
                        ) : pushDevices.length === 0 ? (
                          <p className="rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-[11px] text-muted-foreground">
                            No devices are currently registered for Web Push on this account.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {pushDevices.map((dev) => {
                              const isCurrent = dev.id === currentDeviceSubscriptionId;
                              const isMobile =
                                dev.platform === "android" || dev.platform === "ios";
                              return (
                                <div
                                  key={dev.id}
                                  className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-2.5 sm:flex-row sm:items-center"
                                >
                                  <div className="flex items-start gap-2.5">
                                    {isMobile ? (
                                      <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                    ) : (
                                      <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                    )}
                                    <div className="space-y-0.5">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-semibold text-foreground">
                                          {dev.device_label || "Registered Browser"}
                                        </span>
                                        {isCurrent && (
                                          <Badge variant="outline" className="text-[10px]">
                                            Current device
                                          </Badge>
                                        )}
                                        <Badge
                                          variant={dev.failed_count > 0 ? "outline" : "success"}
                                          className="text-[10px]"
                                        >
                                          {dev.failed_count > 0
                                            ? `Active (${dev.failed_count} retries)`
                                            : "Active"}
                                        </Badge>
                                      </div>
                                      <div className="font-mono text-[10px] text-muted-foreground">
                                        Provider: {dev.endpoint_host} · Added{" "}
                                        {formatNotificationTimeLabel(dev.created_at)}
                                        {dev.last_delivered_at
                                          ? ` · Last sent ${formatNotificationTimeLabel(dev.last_delivered_at)}`
                                          : ""}
                                      </div>
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 gap-1 self-end text-[11px] text-destructive hover:text-destructive sm:self-center"
                                    disabled={pushActionBusy || !pushSupport.isOnline}
                                    onClick={() => void deactivateDeviceSubscription(dev.id)}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Remove
                                  </Button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2 border-t border-border/60 pt-3">
                        <div className="font-medium text-foreground">
                          Category Preferences for External Push Delivery
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Disabling a category below suppresses future external push alerts for that
                          category only. Mandatory in-app notifications always remain in your
                          Notification Centre.
                        </p>
                        <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                          {NOTIFICATION_CATEGORY_OPTIONS.map((opt) => {
                            const isEnabled = categoryPrefsDraft[opt.key] !== false;
                            return (
                              <label
                                key={opt.key}
                                className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-border/70 bg-background/70 p-3"
                              >
                                <div className="space-y-0.5">
                                  <div className="font-semibold text-foreground">{opt.label}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {opt.description}
                                  </div>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={isEnabled}
                                  onChange={(e) =>
                                    handleToggleCategoryPref(opt.key, e.target.checked)
                                  }
                                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-[11px] text-muted-foreground">
                        {preferences.hasPersistedRow && preferences.updatedAt
                          ? `Last saved: ${formatNotificationTimeLabel(preferences.updatedAt)}`
                          : "Using default preferences (not yet saved to account)."}
                      </span>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!isLiveBackendActive || preferencesSaving}
                      >
                        {preferencesSaving ? "Saving..." : "Save Preferences"}
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {portalRole === "student" && (
            <TabsContent value="announcements" className="mt-4 space-y-4">
              {announcementsLoading ? (
                <Skeleton className="h-44 w-full rounded-xl" />
              ) : announcementsError ? (
                <ErrorState
                  message={announcementsError}
                  onRetry={() => void loadLiveExtras()}
                />
              ) : visibleAnnouncements.length === 0 ? (
                <EmptyState
                  icon={Megaphone}
                  title="No active announcements"
                  description="Published announcements from your mentor and administration will appear here with rich formatting and attachments."
                />
              ) : (
                visibleAnnouncements.map((ann) => (
                  <AnnouncementCard
                    key={ann.id}
                    announcement={ann}
                    onPreviewDoc={setPreviewDoc}
                  />
                ))
              )}
            </TabsContent>
          )}

          {portalRole !== "admin" && (
            <TabsContent value="attendance-reports" className="mt-4 space-y-4">
              <div className="flex items-center gap-2 rounded-lg border border-border/80 bg-card px-3.5 py-2.5 text-xs text-muted-foreground">
                <Lock className="h-4 w-4 shrink-0 text-primary" />
                <span>
                  Private Cumulative Semester Attendance Reports generated automatically on the 1st of
                  every month. Never published in public announcements.
                </span>
              </div>

              {isLiveSupabase ? (
                reportsLoading ? (
                  <Skeleton className="h-44 w-full rounded-xl" />
                ) : reportsError ? (
                  <ErrorState
                    message={reportsError}
                    onRetry={() => void loadLiveExtras()}
                  />
                ) : liveMonthlyReports.length === 0 ? (
                  <EmptyState
                    icon={CalendarCheck2}
                    title="No monthly attendance reports generated yet"
                    description="Private cumulative semester-to-date attendance reports generated on the 1st of each month will appear here."
                  />
                ) : (
                  liveMonthlyReports.map((rep) => (
                    <Card key={rep.id}>
                      <CardHeader className="flex flex-col gap-2 border-b border-border/70 pb-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <CardTitle className="text-base">
                            Cumulative Attendance Report · {rep.reportingMonth}
                          </CardTitle>
                          <p className="text-xs text-muted-foreground">
                            {rep.studentName} ({rep.studentRoll}) · Semester {rep.semesterNumber}
                          </p>
                        </div>
                        <Badge
                          variant={
                            rep.thresholdTier === "CRITICAL_LT_65"
                              ? "destructive"
                              : rep.thresholdTier === "WARNING_LT_75"
                                ? "warning"
                                : "success"
                          }
                        >
                          {rep.overallPct.toFixed(1)}% · {rep.thresholdTier.replace(/_/g, " ")}
                        </Badge>
                      </CardHeader>
                      <CardContent className="pt-4 text-xs">
                        {rep.summaryMarkdown ? (
                          <pre className="whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/25 p-3 font-sans leading-relaxed text-foreground">
                            {rep.summaryMarkdown}
                          </pre>
                        ) : (
                          <p className="text-muted-foreground">
                            Generated at{" "}
                            {rep.generatedAt ? formatDateTime12h(rep.generatedAt) : "—"}.
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  ))
                )
              ) : privateMonthlyReports.length === 0 ? (
                <EmptyState
                  icon={CalendarCheck2}
                  title="No monthly attendance reports generated yet"
                  description="Private cumulative semester-to-date attendance reports generated on the 1st of each month will appear here."
                />
              ) : (
                privateMonthlyReports.map((rep) => (
                  <Card key={rep.id}>
                    <CardHeader className="flex flex-col gap-2 border-b border-border/70 pb-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <CardTitle className="text-base">
                          Cumulative Attendance Report · {rep.reportingMonth}
                        </CardTitle>
                        <p className="text-xs text-muted-foreground">
                          {rep.studentName} ({rep.studentRoll}) · Semester {rep.semesterNumber} ·{" "}
                          {rep.academicYear}
                        </p>
                      </div>
                      <Badge variant={rep.meetsRequirements ? "success" : "destructive"}>
                        {rep.overallPct.toFixed(1)}% Overall ({rep.totalAttended}/{rep.totalConducted})
                      </Badge>
                    </CardHeader>
                    <CardContent className="space-y-4 pt-4 text-xs">
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                          <div className="text-muted-foreground">Classes Conducted</div>
                          <div className="font-mono text-base font-bold">{rep.totalConducted}</div>
                        </div>
                        <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                          <div className="text-muted-foreground">Classes Attended</div>
                          <div className="font-mono text-base font-bold">{rep.totalAttended}</div>
                        </div>
                        <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                          <div className="text-muted-foreground">Overall Percentage</div>
                          <div className="font-mono text-base font-bold text-primary">
                            {rep.overallPct.toFixed(1)}%
                          </div>
                        </div>
                        <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
                          <div className="text-muted-foreground">Minimum Requirement</div>
                          <div className="font-mono text-base font-bold">{rep.requirementPct}%</div>
                        </div>
                      </div>

                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-muted/50">
                            <tr>
                              <th className="px-3 py-2">SI</th>
                              <th className="px-3 py-2">Code</th>
                              <th className="px-3 py-2">Subject</th>
                              <th className="px-3 py-2 text-right">Conducted</th>
                              <th className="px-3 py-2 text-right">Attended</th>
                              <th className="px-3 py-2 text-right">%</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rep.subjects.map((sub) => (
                              <tr key={sub.subjectCode} className="border-t border-border/60">
                                <td className="px-3 py-1.5 font-mono">{sub.si}</td>
                                <td className="px-3 py-1.5 font-mono font-semibold">{sub.subjectCode}</td>
                                <td className="px-3 py-1.5">{sub.subjectName}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{sub.conducted}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{sub.attended}</td>
                                <td className="px-3 py-1.5 text-right font-mono font-bold">
                                  {sub.percentage.toFixed(1)}%
                                </td>
                                <td className="px-3 py-1.5">
                                  <Badge
                                    variant={sub.status === "Eligible" ? "success" : "destructive"}
                                    className="text-[10px]"
                                  >
                                    {sub.status}
                                  </Badge>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div
                        className={`rounded-lg border p-3 ${
                          rep.meetsRequirements
                            ? "border-emerald-300 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "border-rose-300 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                        }`}
                      >
                        {rep.meetsRequirements ? (
                          <span>
                            Attendance standing meets all SGI requirements (Overall ≥ 80% and all
                            subjects ≥ 60%).
                          </span>
                        ) : (
                          <ul className="list-disc space-y-1 pl-4">
                            {rep.warnings.map((w, idx) => (
                              <li key={idx}>{w}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>
          )}
        </Tabs>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </div>
    </AppShell>
  );
}
