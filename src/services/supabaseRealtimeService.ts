import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";

export type RealtimeConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface AuthorizedRealtimeCallbacks {
  userId?: string;
  client?: SupabaseClient | null;
  onNotificationInsert?: (row: Record<string, unknown>) => void;
  onNotificationUpdate?: (row: Record<string, unknown>) => void;
  onAnnouncementEvent?: () => void;
  onStatusChange?: (status: RealtimeConnectionState) => void;
  onReconnectSync?: () => void;
}

/**
 * Manages scoped Supabase Realtime subscriptions for an authenticated Active user
 * (`notifications` INSERT & UPDATE filtered to `recipient_id`, plus `announcements`).
 * RLS remains authoritative on the server. Automatically tears down channels and
 * browser listeners on sign-out, account change, or unmount, and triggers resync
 * when connectivity or tab visibility resumes.
 */
export function startAuthorizedRealtimeBridge(
  params: AuthorizedRealtimeCallbacks
): () => void {
  const client =
    params.client !== undefined
      ? params.client
      : isSupabaseConfigured()
        ? getSupabaseClient()
        : null;

  if (!client || !params.userId) {
    params.onStatusChange?.("idle");
    return () => {};
  }

  let disposed = false;
  let hasSubscribedOnce = false;
  let needsReconnectResync = false;

  params.onStatusChange?.("connecting");

  const channel = client
    .channel(`sgi-notifications-${params.userId}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "notifications",
        filter: `recipient_id=eq.${params.userId}`,
      },
      (payload) => {
        if (disposed) return;
        const row = payload.new as Record<string, unknown> | undefined;
        if (row) {
          params.onNotificationInsert?.(row);
        }
      }
    )
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "notifications",
        filter: `recipient_id=eq.${params.userId}`,
      },
      (payload) => {
        if (disposed) return;
        const row = payload.new as Record<string, unknown> | undefined;
        if (row) {
          params.onNotificationUpdate?.(row);
        }
      }
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "announcements",
      },
      () => {
        if (disposed) return;
        params.onAnnouncementEvent?.();
      }
    )
    .subscribe((status) => {
      if (disposed) return;
      if (status === "SUBSCRIBED") {
        params.onStatusChange?.("connected");
        if (hasSubscribedOnce || needsReconnectResync) {
          needsReconnectResync = false;
          params.onReconnectSync?.();
        }
        hasSubscribedOnce = true;
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        needsReconnectResync = true;
        params.onStatusChange?.("error");
        params.onReconnectSync?.();
      } else if (status === "CLOSED") {
        needsReconnectResync = true;
        params.onStatusChange?.("reconnecting");
      }
    });

  const handleOnline = () => {
    if (!disposed) {
      params.onReconnectSync?.();
    }
  };

  const handleVisibilityChange = () => {
    if (!disposed && typeof document !== "undefined" && document.visibilityState === "visible") {
      params.onReconnectSync?.();
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", handleOnline);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  return () => {
    disposed = true;
    params.onStatusChange?.("idle");
    if (typeof window !== "undefined") {
      window.removeEventListener("online", handleOnline);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    void client.removeChannel(channel);
  };
}
