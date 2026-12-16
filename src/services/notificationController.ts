import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  clearReadNotificationsFromDb,
  compareNotificationsDesc,
  fetchNotificationsPage,
  fetchUserNotificationPreferences,
  mapDatabaseNotificationRow,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  reconcileNotificationLists,
  saveUserNotificationPreferences,
  validateInternalNotificationTargetPath,
  type LiveNotificationItem,
  type UserNotificationPreferences,
} from "@/services/notificationService";
import { playNotificationSound, type SoundPlayOutcome } from "@/services/notificationSound";
import {
  startAuthorizedRealtimeBridge,
  type RealtimeConnectionState,
} from "@/services/supabaseRealtimeService";
import type { MockUserSession, UserRole } from "@/types/sgi";

export const DEFAULT_NOTIFICATIONS_PAGE_SIZE = 20;

export interface NotificationControllerState {
  items: LiveNotificationItem[];
  totalCount: number;
  unreadCount: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  clearingRead?: boolean;
  error: string | null;
  actionError: string | null;
  realtimeStatus: RealtimeConnectionState;
  isLiveBackendActive: boolean;
  preferences: UserNotificationPreferences;
  preferencesLoading: boolean;
  preferencesSaving: boolean;
  preferencesError: string | null;
}

export function isAuthorizedLiveNotificationSession(
  session: MockUserSession | null | undefined
): session is MockUserSession & {
  userId: string;
  authMode: "supabase";
  accountStatus: "Active";
} {
  if (!session || session.authMode !== "supabase") {
    return false;
  }
  if (typeof session.userId !== "string" || session.userId.trim() === "") {
    return false;
  }
  if (session.accountStatus !== "Active") {
    return false;
  }
  return true;
}

function buildEmptyPreferences(): UserNotificationPreferences {
  return {
    ...DEFAULT_USER_NOTIFICATION_PREFERENCES,
    pushCategories: {},
  };
}

function buildEmptyState(): NotificationControllerState {
  return {
    items: [],
    totalCount: 0,
    unreadCount: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    clearingRead: false,
    error: null,
    actionError: null,
    realtimeStatus: "idle",
    isLiveBackendActive: false,
    preferences: buildEmptyPreferences(),
    preferencesLoading: false,
    preferencesSaving: false,
    preferencesError: null,
  };
}

/**
 * Framework-agnostic live notification & preference controller used by `NotificationProvider`
 * and directly testable across logout, account switch, Realtime reconciliation, rollback, and pagination.
 */
export function createLiveNotificationController(options?: {
  pageSize?: number;
  soundPlayer?: () => Promise<SoundPlayOutcome>;
}) {
  const pageSize = options?.pageSize ?? DEFAULT_NOTIFICATIONS_PAGE_SIZE;
  const soundPlayer = options?.soundPlayer ?? playNotificationSound;

  let state: NotificationControllerState = buildEmptyState();
  let activeUserId: string | null = null;
  let activeRole: UserRole | null = null;
  let activeClient: SupabaseClient | null = null;
  let stopRealtime: (() => void) | null = null;
  let generation = 0;
  let seenIds = new Set<string>();
  let bufferedEventsDuringFetch: Array<{
    kind: "INSERT" | "UPDATE";
    item: LiveNotificationItem;
  }> | null = null;
  const listeners = new Set<(next: NotificationControllerState) => void>();

  const emit = () => {
    for (const cb of listeners) {
      cb(state);
    }
  };

  const patchState = (partial: Partial<NotificationControllerState>) => {
    state = { ...state, ...partial };
    emit();
  };

  const cleanupSessionInternal = () => {
    generation += 1;
    if (stopRealtime) {
      stopRealtime();
      stopRealtime = null;
    }
    activeUserId = null;
    activeRole = null;
    activeClient = null;
    seenIds = new Set<string>();
    bufferedEventsDuringFetch = null;
    state = buildEmptyState();
    emit();
  };

  /**
   * Applies a fetch snapshot without losing or double-counting Realtime INSERT/UPDATE events
   * that arrived while the fetch was in flight. Returns `true` if an off-page UPDATE warrants a resync.
   */
  const commitFetchedNotificationsWithBuffer = (
    fetched: {
      items: LiveNotificationItem[];
      totalCount: number;
      unreadCount: number;
      hasMore: boolean;
    },
    eventsDuringFetch: Array<{ kind: "INSERT" | "UPDATE"; item: LiveNotificationItem }>
  ): boolean => {
    const mergedMap = new Map<string, LiveNotificationItem>();
    for (const item of fetched.items) {
      if (item.id) mergedMap.set(item.id, item);
    }

    let finalTotal = fetched.totalCount;
    let finalUnread = fetched.unreadCount;
    let needsResync = false;

    for (const ev of eventsDuringFetch) {
      const prev = mergedMap.get(ev.item.id);
      if (ev.kind === "INSERT") {
        if (!prev) {
          mergedMap.set(ev.item.id, ev.item);
          finalTotal += 1;
          if (!ev.item.read) {
            finalUnread += 1;
          }
        } else {
          // Present in both fetch snapshot and Realtime: do not double-count.
          // Preserve whichever carries the newer state if read status changed.
          if (ev.item.read !== prev.read || ev.item.readAt !== prev.readAt) {
            mergedMap.set(ev.item.id, ev.item);
          }
        }
      } else {
        // UPDATE arriving during fetch
        if (prev) {
          if (prev.read !== ev.item.read) {
            finalUnread += ev.item.read ? -1 : 1;
          }
          mergedMap.set(ev.item.id, ev.item);
        } else {
          // Off-page row updated while fetch was in flight: schedule authoritative resync
          needsResync = true;
        }
      }
    }

    const mergedList = Array.from(mergedMap.values()).sort(compareNotificationsDesc);
    const loadedUnreadCount = mergedList.filter((n) => !n.read).length;
    finalUnread = Math.max(0, finalUnread, loadedUnreadCount);
    finalTotal = Math.max(finalTotal, mergedList.length);

    seenIds = new Set(mergedList.map((n) => n.id));
    patchState({
      items: mergedList,
      totalCount: finalTotal,
      unreadCount: finalUnread,
      hasMore: fetched.hasMore,
      loading: false,
      error: null,
    });

    return needsResync;
  };

  const refresh = async (opts?: { silent?: boolean }): Promise<void> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId) return;

    if (!opts?.silent) {
      patchState({ loading: true, error: null });
    } else {
      patchState({ error: null });
    }

    const fetchBuffer: Array<{ kind: "INSERT" | "UPDATE"; item: LiveNotificationItem }> = [];
    bufferedEventsDuringFetch = fetchBuffer;

    try {
      const windowLimit = Math.max(pageSize, state.items.length || pageSize);
      const res = await fetchNotificationsPage({
        client,
        userId,
        offset: 0,
        limit: windowLimit,
      });
      if (generation !== gen || activeUserId !== userId) return;

      bufferedEventsDuringFetch = null;
      const needsResync = commitFetchedNotificationsWithBuffer(res, fetchBuffer);
      if (needsResync) {
        void refresh({ silent: true });
      }
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return;
      bufferedEventsDuringFetch = null;
      patchState({
        loading: false,
        error: err instanceof Error ? err.message : "Failed to load notifications.",
      });
    }
  };

  const setSession = async (params: {
    session: MockUserSession | null;
    client: SupabaseClient | null;
  }): Promise<void> => {
    cleanupSessionInternal();

    if (!isAuthorizedLiveNotificationSession(params.session) || !params.client) {
      return;
    }

    const gen = generation;
    const userId = params.session.userId;
    const client = params.client;
    activeUserId = userId;
    activeRole = params.session.role;
    activeClient = client;

    patchState({
      isLiveBackendActive: true,
      loading: true,
      preferencesLoading: true,
    });

    stopRealtime = startAuthorizedRealtimeBridge({
      userId,
      client,
      onStatusChange: (status) => {
        if (generation === gen && activeUserId === userId) {
          patchState({ realtimeStatus: status });
        }
      },
      onReconnectSync: () => {
        if (generation === gen && activeUserId === userId) {
          void refresh({ silent: true });
        }
      },
      onNotificationInsert: (rawRow) => {
        if (generation !== gen || activeUserId !== userId) return;
        const mapped = mapDatabaseNotificationRow(rawRow);
        if (!mapped.id || mapped.recipientId !== userId) return;

        if (bufferedEventsDuringFetch) {
          bufferedEventsDuringFetch.push({ kind: "INSERT", item: mapped });
        }

        const alreadySeen =
          seenIds.has(mapped.id) || state.items.some((existing) => existing.id === mapped.id);
        seenIds.add(mapped.id);

        const nextItems = reconcileNotificationLists(state.items, [mapped]);
        const nextTotal = alreadySeen ? state.totalCount : state.totalCount + 1;
        const nextUnread =
          !alreadySeen && !mapped.read ? state.unreadCount + 1 : state.unreadCount;

        patchState({
          items: nextItems,
          totalCount: nextTotal,
          unreadCount: nextUnread,
        });

        if (!alreadySeen && !mapped.read && state.preferences.websiteSoundEnabled) {
          void soundPlayer().catch(() => "blocked" as const);
        }
      },
      onNotificationUpdate: (rawRow) => {
        if (generation !== gen || activeUserId !== userId) return;
        const mapped = mapDatabaseNotificationRow(rawRow);
        if (!mapped.id || mapped.recipientId !== userId) return;

        if (bufferedEventsDuringFetch) {
          bufferedEventsDuringFetch.push({ kind: "UPDATE", item: mapped });
        }

        const existing = state.items.find((item) => item.id === mapped.id);
        if (existing) {
          const unreadDelta =
            existing.read === mapped.read ? 0 : mapped.read ? -1 : 1;
          const nextItems = state.items
            .map((item) => (item.id === mapped.id ? mapped : item))
            .sort(compareNotificationsDesc);

          patchState({
            items: nextItems,
            unreadCount: Math.max(0, state.unreadCount + unreadDelta),
          });
        } else if (!bufferedEventsDuringFetch) {
          void refresh({ silent: true });
        }
      },
    });

    const initialBuffer: Array<{ kind: "INSERT" | "UPDATE"; item: LiveNotificationItem }> = [];
    bufferedEventsDuringFetch = initialBuffer;

    const [notifOutcome, prefsOutcome] = await Promise.allSettled([
      fetchNotificationsPage({
        client,
        userId,
        offset: 0,
        limit: pageSize,
      }),
      fetchUserNotificationPreferences({
        client,
        userId,
      }),
    ]);

    if (generation !== gen || activeUserId !== userId) return;
    bufferedEventsDuringFetch = null;

    if (notifOutcome.status === "fulfilled") {
      const needsResync = commitFetchedNotificationsWithBuffer(
        notifOutcome.value,
        initialBuffer
      );
      if (needsResync) {
        void refresh({ silent: true });
      }
    } else {
      patchState({
        loading: false,
        error:
          notifOutcome.reason instanceof Error
            ? notifOutcome.reason.message
            : "Failed to load notifications.",
      });
    }

    if (prefsOutcome.status === "fulfilled") {
      patchState({
        preferences: prefsOutcome.value,
        preferencesLoading: false,
        preferencesError: null,
      });
    } else {
      patchState({
        preferencesLoading: false,
        preferencesError:
          prefsOutcome.reason instanceof Error
            ? prefsOutcome.reason.message
            : "Failed to load notification preferences.",
      });
    }
  };

  const loadMore = async (): Promise<void> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId || state.loadingMore || !state.hasMore) return;

    patchState({ loadingMore: true, actionError: null });
    try {
      const res = await fetchNotificationsPage({
        client,
        userId,
        offset: state.items.length,
        limit: pageSize,
      });
      if (generation !== gen || activeUserId !== userId) return;

      for (const item of res.items) {
        seenIds.add(item.id);
      }
      patchState({
        items: reconcileNotificationLists(state.items, res.items),
        totalCount: res.totalCount,
        unreadCount: res.unreadCount,
        hasMore: res.hasMore,
        loadingMore: false,
      });
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return;
      patchState({
        loadingMore: false,
        actionError:
          err instanceof Error ? err.message : "Failed to load older notifications.",
      });
    }
  };

  const markRead = async (notificationId: string): Promise<boolean> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId || !notificationId) return false;

    const target = state.items.find((n) => n.id === notificationId);
    if (target?.read) return true;

    const prevItems = state.items;
    const prevUnread = state.unreadCount;

    if (target) {
      patchState({
        actionError: null,
        items: state.items.map((n) =>
          n.id === notificationId ? { ...n, read: true } : n
        ),
        unreadCount: Math.max(0, state.unreadCount - 1),
      });
    } else {
      patchState({ actionError: null });
    }

    try {
      const updated = await markNotificationAsRead({
        client,
        userId,
        notificationId,
      });
      if (generation !== gen || activeUserId !== userId) return false;

      if (updated) {
        patchState({
          items: state.items.map((n) =>
            n.id === updated.id
              ? { ...n, read: updated.isRead, readAt: updated.readAt }
              : n
          ),
        });
      }
      return true;
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return false;
      patchState({
        items: prevItems,
        unreadCount: prevUnread,
        actionError:
          err instanceof Error ? err.message : "Could not mark notification as read.",
      });
      return false;
    }
  };

  const markAllRead = async (): Promise<boolean> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId) return false;
    if (state.unreadCount === 0 && state.items.every((n) => n.read)) {
      return true;
    }

    const prevItems = state.items;
    const prevUnread = state.unreadCount;

    patchState({
      actionError: null,
      items: state.items.map((n) => ({ ...n, read: true })),
      unreadCount: 0,
    });

    try {
      const updatedRows = await markAllNotificationsAsRead({ client, userId });
      if (generation !== gen || activeUserId !== userId) return false;

      const updatedById = new Map(updatedRows.map((row) => [row.id, row]));
      patchState({
        items: state.items.map((n) => {
          const updated = updatedById.get(n.id);
          return updated
            ? { ...n, read: updated.isRead, readAt: updated.readAt }
            : { ...n, read: true };
        }),
      });
      return true;
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return false;
      patchState({
        items: prevItems,
        unreadCount: prevUnread,
        actionError:
          err instanceof Error ? err.message : "Could not mark all notifications as read.",
      });
      return false;
    }
  };

  const clearReadNotifications = async (): Promise<boolean> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId || state.clearingRead) return false;
    const hasReadItems =
      state.items.some((n) => n.read) || state.totalCount > state.unreadCount;
    if (!hasReadItems) return true;

    const prevItems = state.items;
    const prevTotal = state.totalCount;
    const prevUnread = state.unreadCount;

    const unreadLoaded = state.items.filter((n) => !n.read);
    const removedLoadedCount = prevItems.length - unreadLoaded.length;
    patchState({
      clearingRead: true,
      actionError: null,
      items: unreadLoaded,
      totalCount: Math.max(prevUnread, prevTotal - removedLoadedCount),
    });

    try {
      const result = await clearReadNotificationsFromDb({ client, userId });
      if (generation !== gen || activeUserId !== userId) return false;

      const clearedSet = new Set(result.clearedIds);
      const remainingItems = state.items.filter((n) => !n.read && !clearedSet.has(n.id));
      const nextTotal =
        result.remainingCount >= 0
          ? result.remainingCount
          : Math.max(state.unreadCount, prevTotal - result.deletedCount);
      patchState({
        clearingRead: false,
        items: remainingItems,
        totalCount: nextTotal,
        hasMore: remainingItems.length < nextTotal,
      });
      if (remainingItems.length === 0 && nextTotal > 0) {
        void refresh({ silent: true });
      }
      return true;
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return false;
      patchState({
        clearingRead: false,
        items: prevItems,
        totalCount: prevTotal,
        unreadCount: prevUnread,
        actionError:
          err instanceof Error ? err.message : "Could not clear read notifications.",
      });
      return false;
    }
  };

  const savePreferences = async (next: {
    pushEnabled: boolean;
    websiteSoundEnabled: boolean;
    pushCategories: Record<string, boolean>;
    nowIso?: string;
  }): Promise<boolean> => {
    const client = activeClient;
    const userId = activeUserId;
    const gen = generation;
    if (!client || !userId) {
      patchState({
        preferencesError:
          "Active Supabase authentication is required to save preferences.",
      });
      return false;
    }

    patchState({ preferencesSaving: true, preferencesError: null });
    try {
      const saved = await saveUserNotificationPreferences({
        client,
        userId,
        pushEnabled: next.pushEnabled,
        websiteSoundEnabled: next.websiteSoundEnabled,
        pushCategories: next.pushCategories,
        nowIso: next.nowIso,
      });
      if (generation !== gen || activeUserId !== userId) return false;

      patchState({
        preferences: saved,
        preferencesSaving: false,
        preferencesError: null,
      });
      return true;
    } catch (err) {
      if (generation !== gen || activeUserId !== userId) return false;
      patchState({
        preferencesSaving: false,
        preferencesError:
          err instanceof Error
            ? err.message
            : "Unable to save notification preferences.",
      });
      return false;
    }
  };

  return {
    getState: () => state,
    subscribe: (cb: (next: NotificationControllerState) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    setSession,
    dispose: cleanupSessionInternal,
    refresh: () => refresh({ silent: false }),
    loadMore,
    markRead,
    markAllRead,
    clearReadNotifications,
    savePreferences,
    clearActionError: () => patchState({ actionError: null }),
    resolveTargetPath: (rawPath: string | null | undefined) =>
      validateInternalNotificationTargetPath(rawPath, activeRole),
  };
}
