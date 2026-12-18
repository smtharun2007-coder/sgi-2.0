import * as React from "react";
import { useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, Bell, CheckCheck, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotifications } from "@/context/NotificationContext";
import type { LiveNotificationItem } from "@/services/notificationService";
import { cn } from "@/lib/utils";

/**
 * Header notification bell popover synchronized with authoritative live Supabase notifications.
 */
export function NotificationsMenu() {
  const {
    items,
    unreadCount,
    loading,
    error,
    actionError,
    realtimeStatus,
    isLiveBackendActive,
    refresh,
    markRead,
    markAllRead,
    clearActionError,
    resolveTargetPath,
    currentDeviceRegistered,
    pushSupport,
  } = useNotifications();
  const navigate = useNavigate();
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const handleMarkAllRead = () => {
    void markAllRead();
  };

  const handleNotificationClick = (item: LiveNotificationItem) => {
    const safeTarget = resolveTargetPath(item.targetPath);
    if (!item.read) {
      void markRead(item.id);
    }
    setOpen(false);
    navigate(safeTarget);
  };

  const statusLabel = !isLiveBackendActive
    ? "OFFLINE"
    : realtimeStatus === "connected"
      ? "LIVE"
      : realtimeStatus === "error"
        ? "RECONNECTING"
        : "SYNC";

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="relative h-9 w-9 rounded-lg"
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Bell className="h-4 w-4 text-muted-foreground" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-bold text-primary-foreground shadow-xs">
            {unreadCount}
          </span>
        )}
      </Button>

      {open && (
        <div
          role="dialog"
          aria-label="Portal notifications"
          className="absolute right-0 z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl sm:w-96"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="font-display text-sm font-semibold">Notifications</span>
              <Badge variant="outline" className="font-mono text-[10px]">
                {statusLabel}
              </Badge>
            </div>
            <div className="flex items-center gap-3">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:underline"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Mark all read
                </button>
              )}
              {isLiveBackendActive && (
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  aria-label="Refresh notifications"
                >
                  <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
                </button>
              )}
            </div>
          </div>

          {actionError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-[11px] text-destructive"
            >
              <div className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{actionError}</span>
              </div>
              <button
                type="button"
                onClick={clearActionError}
                className="shrink-0 font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="divide-y divide-border/70">
            {loading && items.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                Loading notifications...
              </div>
            ) : error && items.length === 0 ? (
              <div className="space-y-2 px-4 py-5 text-center text-xs">
                <p className="text-destructive">{error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-[11px]"
                  onClick={() => void refresh()}
                >
                  Retry
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                No notifications
              </div>
            ) : (
              items.slice(0, 4).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNotificationClick(item)}
                  className={cn(
                    "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50",
                    !item.read && "bg-primary/5"
                  )}
                >
                  <span
                    className={cn(
                      "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                      item.read ? "bg-muted-foreground/35" : "bg-primary"
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {item.title}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {item.timeLabel}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {item.message}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="space-y-1 border-t border-border bg-muted/25 p-2">
            {isLiveBackendActive && !currentDeviceRegistered && pushSupport.permission !== "denied" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full justify-center gap-1.5 text-xs font-medium"
                onClick={() => {
                  setOpen(false);
                  navigate("/notifications?tab=preferences");
                }}
              >
                <Bell className="h-3.5 w-3.5 text-primary" />
                Enable device push notifications
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-center gap-1.5 text-xs font-medium text-primary"
              onClick={() => {
                setOpen(false);
                navigate("/notifications");
              }}
            >
              Open Notification Centre
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
