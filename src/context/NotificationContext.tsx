import * as React from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useMockAuth } from "@/context/MockAuthContext";
import { getSupabaseClient } from "@/lib/supabase";
import {
  DEFAULT_NOTIFICATIONS_PAGE_SIZE,
  createLiveNotificationController,
  isAuthorizedLiveNotificationSession,
  type NotificationControllerState,
} from "@/services/notificationController";
import { playNotificationSound, type SoundPlayOutcome } from "@/services/notificationSound";
import {
  createPushDeviceSyncCoordinator,
  type PushDeviceCoordinatorState,
  type SanitizedPushSubscriptionSummary,
  type WebPushSupportReport,
} from "@/services/pushSubscriptionService";
import type { MockUserSession } from "@/types/sgi";

export { DEFAULT_NOTIFICATIONS_PAGE_SIZE, isAuthorizedLiveNotificationSession };

export interface NotificationContextValue extends NotificationControllerState {
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  markRead: (notificationId: string) => Promise<boolean>;
  markAllRead: () => Promise<boolean>;
  clearReadNotifications?: () => Promise<boolean>;
  savePreferences: (next: {
    pushEnabled: boolean;
    websiteSoundEnabled: boolean;
    pushCategories: Record<string, boolean>;
  }) => Promise<boolean>;
  clearActionError: () => void;
  resolveTargetPath: (rawPath: string | null | undefined) => string;
  pushSupport: WebPushSupportReport;
  pushDevices: SanitizedPushSubscriptionSummary[];
  pushDevicesLoading: boolean;
  pushActionBusy: boolean;
  pushError: string | null;
  pushStatusMessage: string | null;
  currentDeviceRegistered: boolean;
  currentDeviceSubscriptionId: string | null;
  refreshPushDevices: () => Promise<void>;
  enableThisDevicePush: (deviceLabel?: string) => Promise<boolean>;
  disableThisDevicePush: () => Promise<boolean>;
  deactivateDeviceSubscription: (subscriptionId: string) => Promise<boolean>;
  clearPushFeedback: () => void;
}

export const NotificationContext = React.createContext<NotificationContextValue | undefined>(undefined);

export interface NotificationProviderProps {
  children: React.ReactNode;
  clientOverride?: SupabaseClient | null;
  pageSize?: number;
  soundPlayer?: () => Promise<SoundPlayOutcome>;
}

export function attachNetworkRecoveryListeners(params: {
  target: Pick<Window, "addEventListener" | "removeEventListener">;
  onNetworkChange: () => void;
}): () => void {
  params.target.addEventListener("online", params.onNetworkChange);
  params.target.addEventListener("offline", params.onNetworkChange);
  return () => {
    params.target.removeEventListener("online", params.onNetworkChange);
    params.target.removeEventListener("offline", params.onNetworkChange);
  };
}

export function getNotificationSessionIdentityKey(
  session: MockUserSession | null | undefined
): string {
  if (!session) return "anon";
  return `${session.userId ?? ""}|${session.authMode ?? ""}|${session.accountStatus ?? ""}|${session.role ?? ""}`;
}

export function NotificationProvider({
  children,
  clientOverride,
  pageSize = DEFAULT_NOTIFICATIONS_PAGE_SIZE,
  soundPlayer = playNotificationSound,
}: NotificationProviderProps) {
  const { session } = useMockAuth();

  const controllerRef = React.useRef<ReturnType<typeof createLiveNotificationController> | null>(
    null
  );
  if (!controllerRef.current) {
    controllerRef.current = createLiveNotificationController({
      pageSize,
      soundPlayer,
    });
  }
  const controller = controllerRef.current;

  const [state, setState] = React.useState<NotificationControllerState>(() =>
    controller.getState()
  );

  React.useEffect(() => {
    setState(controller.getState());
    return controller.subscribe(setState);
  }, [controller]);

  const sessionRef = React.useRef(session);
  sessionRef.current = session;

  const userId = session?.userId;
  const authMode = session?.authMode;
  const accountStatus = session?.accountStatus;
  const role = session?.role;
  const sessionIdentityKey = getNotificationSessionIdentityKey(session);

  const pushCoordinatorRef = React.useRef<ReturnType<typeof createPushDeviceSyncCoordinator> | null>(
    null
  );
  if (!pushCoordinatorRef.current) {
    pushCoordinatorRef.current = createPushDeviceSyncCoordinator();
  }
  const pushCoordinator = pushCoordinatorRef.current;

  const [pushState, setPushState] = React.useState<PushDeviceCoordinatorState>(() =>
    pushCoordinator.getState()
  );

  React.useEffect(() => {
    setPushState(pushCoordinator.getState());
    return pushCoordinator.subscribe(setPushState);
  }, [pushCoordinator]);

  const pushEnabledRef = React.useRef(state.preferences.pushEnabled);
  pushEnabledRef.current = state.preferences.pushEnabled;

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    return attachNetworkRecoveryListeners({
      target: window,
      onNetworkChange: () => {
        void pushCoordinator.onNetworkChange({ pushEnabled: pushEnabledRef.current });
      },
    });
  }, [pushCoordinator]);

  React.useEffect(() => {
    const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
    const currentSession = sessionRef.current;
    const authIdentitySession = currentSession
      ? {
          ...currentSession,
          userId,
          authMode,
          accountStatus,
          role: role ?? currentSession.role,
        }
      : null;
    void controller.setSession({ session: authIdentitySession, client });
    void pushCoordinator.setSession({
      session: authIdentitySession,
      client,
      pushEnabled: pushEnabledRef.current,
    });

    return () => {
      controller.dispose();
      pushCoordinator.dispose();
    };
  }, [clientOverride, controller, pushCoordinator, sessionIdentityKey]);

  React.useEffect(() => {
    if (!state.isLiveBackendActive || state.preferencesLoading) return;
    void pushCoordinator.onPreferencesReady({ pushEnabled: state.preferences.pushEnabled });
  }, [
    pushCoordinator,
    sessionIdentityKey,
    state.isLiveBackendActive,
    state.preferencesLoading,
    state.preferences.pushEnabled,
  ]);

  React.useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type !== "SGI_PUSH_SUBSCRIPTION_CHANGED") return;
      void pushCoordinator.onServiceWorkerSubscriptionChanged({
        pushEnabled: pushEnabledRef.current,
      });
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onSwMessage);
    };
  }, [pushCoordinator]);

  const refreshPushDevices = React.useCallback(
    () => pushCoordinator.refreshDevices(),
    [pushCoordinator]
  );
  const enableThisDevicePush = React.useCallback(
    (deviceLabel?: string) => pushCoordinator.enableThisDevicePush(deviceLabel),
    [pushCoordinator]
  );
  const disableThisDevicePush = React.useCallback(
    () => pushCoordinator.disableThisDevicePush(),
    [pushCoordinator]
  );
  const deactivateDeviceSubscription = React.useCallback(
    (subscriptionId: string) => pushCoordinator.deactivateDeviceSubscription(subscriptionId),
    [pushCoordinator]
  );

  const currentDeviceRegistered = Boolean(pushState.currentDeviceSubscriptionId);

  return (
    <NotificationContext.Provider
      value={{
        ...state,
        refresh: controller.refresh,
        loadMore: controller.loadMore,
        markRead: controller.markRead,
        markAllRead: controller.markAllRead,
        clearReadNotifications: controller.clearReadNotifications,
        savePreferences: controller.savePreferences,
        clearActionError: controller.clearActionError,
        resolveTargetPath: controller.resolveTargetPath,
        pushSupport: pushState.support,
        pushDevices: pushState.devices,
        pushDevicesLoading: pushState.devicesLoading,
        pushActionBusy: pushState.actionBusy,
        pushError: pushState.error,
        pushStatusMessage: pushState.statusMessage,
        currentDeviceRegistered,
        currentDeviceSubscriptionId: pushState.currentDeviceSubscriptionId,
        refreshPushDevices,
        enableThisDevicePush,
        disableThisDevicePush,
        deactivateDeviceSubscription,
        clearPushFeedback: pushCoordinator.clearFeedback,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications(): NotificationContextValue {
  const ctx = React.useContext(NotificationContext);
  if (!ctx) {
    throw new Error("useNotifications must be used inside NotificationProvider");
  }
  return ctx;
}
