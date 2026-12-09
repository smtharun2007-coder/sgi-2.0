import type { SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase";
import type { MockUserSession } from "@/types/sgi";
import { isAuthorizedLiveNotificationSession } from "@/services/notificationController";

export interface SanitizedPushSubscriptionSummary {
  id: string;
  device_label: string | null;
  platform: string | null;
  endpoint_host: string;
  is_active: boolean;
  failed_count: number;
  expires_at: string | null;
  last_delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushManagerSubscriptionLike {
  endpoint: string;
  expirationTime?: number | null;
  options?: {
    applicationServerKey?: ArrayBuffer | ArrayBufferView | null;
  } | null;
  toJSON?: () => {
    endpoint?: string;
    expirationTime?: number | null;
    keys?: {
      p256dh?: string;
      auth?: string;
    };
  };
  unsubscribe: () => Promise<boolean>;
}

export interface PushManagerLike {
  getSubscription: () => Promise<PushManagerSubscriptionLike | null>;
  subscribe: (options: {
    userVisibleOnly: boolean;
    applicationServerKey: BufferSource;
  }) => Promise<PushManagerSubscriptionLike>;
}

export interface ServiceWorkerRegistrationLike {
  scope?: string;
  active?: { scriptURL?: string } | null;
  waiting?: { scriptURL?: string } | null;
  installing?: { scriptURL?: string } | null;
  pushManager?: PushManagerLike;
}

export interface ServiceWorkerContainerLike {
  register: (scriptURL: string, options?: { scope?: string }) => Promise<ServiceWorkerRegistrationLike>;
  getRegistration: (clientURL?: string) => Promise<ServiceWorkerRegistrationLike | undefined>;
  ready?: Promise<ServiceWorkerRegistrationLike>;
}

export interface WebPushBrowserEnv {
  isSecureContext?: boolean;
  onLine?: boolean;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standaloneDisplay?: boolean;
  navigatorStandalone?: boolean;
  serviceWorker?: ServiceWorkerContainerLike | null;
  hasPushManager?: boolean;
  notificationPermission?: NotificationPermission | "unsupported";
  requestNotificationPermission?: () => Promise<NotificationPermission>;
}

export interface WebPushSupportReport {
  supported: boolean;
  isSecureContext: boolean;
  isOnline: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotificationApi: boolean;
  permission: NotificationPermission | "unsupported";
  isIosNonStandalone: boolean;
  vapidPublicKeyConfigured: boolean;
  vapidPublicKeyValid: boolean;
  canEnable: boolean;
  reason: string | null;
}

const DEFAULT_SW_PATH = "/sw.js";
const SW_READY_TIMEOUT_MS = 4000;
const LOGOUT_DEACTIVATE_TIMEOUT_MS = 2500;

let cachedActivePushSubscription: PushManagerSubscriptionLike | null = null;
let pushAuthTransitionEpoch = 0;

export function getCachedActivePushSubscription(): PushManagerSubscriptionLike | null {
  return cachedActivePushSubscription;
}

export function setCachedActivePushSubscription(sub: PushManagerSubscriptionLike | null): void {
  cachedActivePushSubscription = sub;
}

export function clearCachedActivePushSubscription(): void {
  cachedActivePushSubscription = null;
}

/**
 * Advances the global auth-transition epoch (called on authenticated sign-in / sign-out)
 * so an asynchronous fallback `getSubscription()` lookup started during an earlier logout
 * cannot mistake a subsequent user's replacement subscription for the previous user's.
 */
export function advancePushAuthTransitionEpoch(): number {
  pushAuthTransitionEpoch += 1;
  return pushAuthTransitionEpoch;
}

export function getPushAuthTransitionEpoch(): number {
  return pushAuthTransitionEpoch;
}

const inflightRegistrationByContainer = new WeakMap<
  object,
  Promise<ServiceWorkerRegistrationLike>
>();

export function arrayBufferToBase64Url(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const clean = String(base64Url ?? "").trim();
  if (!clean || !/^[A-Za-z0-9\-_]+={0,2}$/.test(clean)) {
    throw new Error("Invalid base64url VAPID public key.");
  }
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const decoded = atob(normalized + padding);
  const out = new Uint8Array(new ArrayBuffer(decoded.length));
  for (let i = 0; i < decoded.length; i += 1) {
    out[i] = decoded.charCodeAt(i);
  }
  return out;
}

/**
 * Reads ONLY the public `VITE_VAPID_PUBLIC_KEY` exposed to frontend builds.
 * Never reads or bundles any private VAPID material.
 */
export function getConfiguredVapidPublicKey(
  envGet?: (key: string) => string | undefined
): string {
  if (envGet) {
    return String(envGet("VITE_VAPID_PUBLIC_KEY") ?? "").trim();
  }
  const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
  return String(metaEnv.VITE_VAPID_PUBLIC_KEY ?? "").trim();
}

export function decodeValidatedVapidPublicKey(
  rawPublicKey: string
): Uint8Array<ArrayBuffer> | null {
  const clean = String(rawPublicKey ?? "").trim();
  if (!clean) return null;
  try {
    const bytes = urlBase64ToUint8Array(clean);
    if (bytes.length !== 65 || bytes[0] !== 0x04) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

function getDefaultBrowserEnv(): WebPushBrowserEnv {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isSecureContext: false,
      onLine: false,
      userAgent: "",
      platform: "",
      maxTouchPoints: 0,
      standaloneDisplay: false,
      navigatorStandalone: false,
      serviceWorker: null,
      hasPushManager: false,
      notificationPermission: "unsupported",
    };
  }

  const nav = navigator as Navigator & {
    standalone?: boolean;
    serviceWorker?: ServiceWorkerContainer;
  };
  const standaloneDisplay =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)").matches
      : false;
  const notifAvailable = typeof Notification !== "undefined";

  return {
    isSecureContext: Boolean(window.isSecureContext),
    onLine: nav.onLine !== false,
    userAgent: nav.userAgent ?? "",
    platform: nav.platform ?? "",
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standaloneDisplay,
    navigatorStandalone: Boolean(nav.standalone),
    serviceWorker: (nav.serviceWorker as unknown as ServiceWorkerContainerLike | undefined) ?? null,
    hasPushManager: "PushManager" in window,
    notificationPermission: notifAvailable ? Notification.permission : "unsupported",
    requestNotificationPermission: notifAvailable
      ? () => Notification.requestPermission()
      : undefined,
  };
}

export function detectWebPushSupport(
  browserEnv?: WebPushBrowserEnv,
  envGet?: (key: string) => string | undefined
): WebPushSupportReport {
  const env = browserEnv ?? getDefaultBrowserEnv();
  const ua = String(env.userAgent ?? "");
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) ||
    (String(env.platform ?? "") === "MacIntel" && Number(env.maxTouchPoints ?? 0) > 1);
  const isStandalone = Boolean(env.standaloneDisplay || env.navigatorStandalone);
  const isSecureContext = Boolean(env.isSecureContext);
  const isOnline = env.onLine !== false;
  const hasServiceWorker = Boolean(env.serviceWorker && typeof env.serviceWorker.register === "function");
  const hasPushManager = Boolean(env.hasPushManager);
  const permission = env.notificationPermission ?? "unsupported";
  const hasNotificationApi = permission !== "unsupported";

  const rawVapid = getConfiguredVapidPublicKey(envGet);
  const vapidPublicKeyConfigured = rawVapid.length > 0;
  const vapidPublicKeyValid = decodeValidatedVapidPublicKey(rawVapid) !== null;

  const isIosNonStandalone =
    isIosDevice && !isStandalone && (!hasPushManager || !hasNotificationApi || !hasServiceWorker);
  const supported =
    isSecureContext && hasServiceWorker && hasPushManager && hasNotificationApi;

  let reason: string | null = null;
  if (!isSecureContext) {
    reason = "Web Push notifications require a secure HTTPS (or localhost) context.";
  } else if (isIosNonStandalone) {
    reason =
      "On iPhone or iPad, add SGI to your Home Screen (Share -> Add to Home Screen) to enable Web Push alerts.";
  } else if (!supported) {
    reason = "This browser does not support Service Worker Web Push notifications.";
  } else if (permission === "denied") {
    reason =
      "Notification permission is blocked in browser settings. Allow notifications for this site and retry.";
  } else if (!vapidPublicKeyConfigured) {
    reason =
      "Client Web Push public key (VITE_VAPID_PUBLIC_KEY) is not configured yet for this environment.";
  } else if (!vapidPublicKeyValid) {
    reason = "Configured VITE_VAPID_PUBLIC_KEY is invalid (expected 65-byte uncompressed P-256 key).";
  } else if (!isOnline) {
    reason = "You appear to be offline. Reconnect to register or update Web Push on this device.";
  }

  return {
    supported,
    isSecureContext,
    isOnline,
    hasServiceWorker,
    hasPushManager,
    hasNotificationApi,
    permission,
    isIosNonStandalone,
    vapidPublicKeyConfigured,
    vapidPublicKeyValid,
    canEnable: supported && permission !== "denied" && vapidPublicKeyValid && isOnline,
    reason,
  };
}

function getRegistrationScriptUrl(reg: ServiceWorkerRegistrationLike | undefined): string {
  if (!reg) return "";
  return String(
    reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? ""
  );
}

function isSgiServiceWorkerRegistration(reg: ServiceWorkerRegistrationLike | undefined): boolean {
  if (!reg) return false;
  const url = getRegistrationScriptUrl(reg);
  if (!url) return false;
  try {
    const pathname = new URL(url, "https://sgi.internal").pathname;
    return pathname === DEFAULT_SW_PATH;
  } catch {
    return url.endsWith(DEFAULT_SW_PATH);
  }
}

async function waitForReadyRegistration(
  sw: ServiceWorkerContainerLike,
  fallback: ServiceWorkerRegistrationLike
): Promise<ServiceWorkerRegistrationLike> {
  if (!sw.ready) return fallback;
  try {
    const ready = await Promise.race([
      sw.ready,
      new Promise<ServiceWorkerRegistrationLike>((resolve) =>
        setTimeout(() => resolve(fallback), SW_READY_TIMEOUT_MS)
      ),
    ]);
    return ready ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Registers `/sw.js` cleanly with deduplication across concurrent calls and StrictMode mounts.
 * Returns existing registration when `/sw.js` is already active/waiting/installing.
 */
export async function registerSgiServiceWorker(
  browserEnv?: WebPushBrowserEnv
): Promise<ServiceWorkerRegistrationLike | null> {
  const env = browserEnv ?? getDefaultBrowserEnv();
  const sw = env.serviceWorker;
  if (!env.isSecureContext || !sw || typeof sw.register !== "function") {
    return null;
  }

  const containerKey = sw as unknown as object;
  const existingInflight = inflightRegistrationByContainer.get(containerKey);
  if (existingInflight) {
    return existingInflight;
  }

  const task = (async (): Promise<ServiceWorkerRegistrationLike> => {
    const existing =
      typeof sw.getRegistration === "function" ? await sw.getRegistration("/") : undefined;
    if (existing && isSgiServiceWorkerRegistration(existing)) {
      return waitForReadyRegistration(sw, existing);
    }
    const created = await sw.register(DEFAULT_SW_PATH, { scope: "/" });
    return waitForReadyRegistration(sw, created);
  })();

  inflightRegistrationByContainer.set(containerKey, task);
  try {
    return await task;
  } finally {
    inflightRegistrationByContainer.delete(containerKey);
  }
}

export async function getExistingSgiPushSubscription(
  browserEnv?: WebPushBrowserEnv
): Promise<{
  registration: ServiceWorkerRegistrationLike;
  subscription: PushManagerSubscriptionLike | null;
} | null> {
  const env = browserEnv ?? getDefaultBrowserEnv();
  const sw = env.serviceWorker;
  if (!env.isSecureContext || !sw || typeof sw.getRegistration !== "function") {
    return null;
  }
  const existing = await sw.getRegistration("/");
  if (!existing || !isSgiServiceWorkerRegistration(existing) || !existing.pushManager) {
    return null;
  }
  const subscription = await existing.pushManager.getSubscription();
  return { registration: existing, subscription };
}

export function detectDeviceMetadata(browserEnv?: WebPushBrowserEnv): {
  deviceLabel: string;
  platform: string;
  userAgent: string | null;
} {
  const env = browserEnv ?? getDefaultBrowserEnv();
  const ua = String(env.userAgent ?? "").slice(0, 200).trim();
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (String(env.platform ?? "") === "MacIntel" && Number(env.maxTouchPoints ?? 0) > 1);

  let osLabel = "Web";
  let platform = "web";
  if (isIos) {
    osLabel = /iPad/i.test(ua) ? "iPad" : "iPhone";
    platform = "ios";
  } else if (/Android/i.test(ua)) {
    osLabel = "Android";
    platform = "android";
  } else if (/Windows/i.test(ua)) {
    osLabel = "Windows";
    platform = "windows";
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    osLabel = "macOS";
    platform = "macos";
  } else if (/Linux/i.test(ua)) {
    osLabel = "Linux";
    platform = "linux";
  }

  let browserLabel = "Browser";
  if (/Edg\//i.test(ua)) browserLabel = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browserLabel = "Opera";
  else if (/Firefox\//i.test(ua)) browserLabel = "Firefox";
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browserLabel = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browserLabel = "Safari";

  return {
    deviceLabel: `${osLabel} · ${browserLabel}`.slice(0, 80),
    platform,
    userAgent: ua || null,
  };
}

function areKeyBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function doesSubscriptionMatchVapidKey(
  sub: PushManagerSubscriptionLike,
  expectedVapidBytes: Uint8Array<ArrayBuffer>
): boolean {
  const existingKey = sub.options?.applicationServerKey;
  if (!existingKey) return true;
  const existingBytes =
    existingKey instanceof ArrayBuffer
      ? new Uint8Array(existingKey)
      : new Uint8Array(existingKey.buffer, existingKey.byteOffset, existingKey.byteLength);
  return areKeyBytesEqual(existingBytes, expectedVapidBytes);
}

function extractSafeSubscriptionMaterial(sub: PushManagerSubscriptionLike): {
  endpoint: string;
  p256dh: string;
  auth: string;
  expiresAt: string | null;
} {
  const json = typeof sub.toJSON === "function" ? sub.toJSON() : undefined;
  const endpoint = String(json?.endpoint ?? sub.endpoint ?? "").trim();
  const p256dh = String(json?.keys?.p256dh ?? "").trim();
  const auth = String(json?.keys?.auth ?? "").trim();
  const expMs = json?.expirationTime ?? sub.expirationTime ?? null;
  const expiresAt =
    typeof expMs === "number" && Number.isFinite(expMs) && expMs > 0
      ? new Date(expMs).toISOString()
      : null;

  if (!endpoint || !endpoint.startsWith("https://")) {
    throw new Error("Browser returned an invalid push subscription endpoint.");
  }
  if (!p256dh || !auth) {
    throw new Error("Browser push subscription did not include p256dh/auth encryption keys.");
  }

  return { endpoint, p256dh, auth, expiresAt };
}

async function extractEdgeFunctionErrorMessage(error: unknown, fallback: string): Promise<string> {
  const errObj = (error ?? {}) as {
    message?: string;
    context?: { json?: () => Promise<unknown> };
  };
  if (errObj.context && typeof errObj.context.json === "function") {
    try {
      const parsed = (await errObj.context.json()) as { error?: unknown };
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // Ignore JSON parsing failures and fall back to error.message
    }
  }
  if (typeof errObj.message === "string" && errObj.message.trim()) {
    return errObj.message.trim();
  }
  return fallback;
}

async function invokePushSubscriptionsEdge(
  client: SupabaseClient,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await client.functions.invoke("push-subscriptions", { body });
  if (res.error) {
    const msg = await extractEdgeFunctionErrorMessage(
      res.error,
      "Unable to update Web Push subscription."
    );
    throw new Error(msg);
  }
  return ((res.data as Record<string, unknown> | null) ?? {}) as Record<string, unknown>;
}

export async function listUserPushSubscriptions(params: {
  client: SupabaseClient;
}): Promise<SanitizedPushSubscriptionSummary[]> {
  const data = await invokePushSubscriptionsEdge(params.client, { operation: "LIST" });
  return Array.isArray(data.subscriptions)
    ? (data.subscriptions as SanitizedPushSubscriptionSummary[])
    : [];
}

/**
 * Requests notification permission strictly on explicit user interaction, creates/reuses the
 * browser's PushSubscription using only the public VAPID key, and registers the device on
 * the authenticated `push-subscriptions` Edge Function.
 */
export async function enableWebPushForCurrentDevice(params: {
  client: SupabaseClient;
  session: MockUserSession | null | undefined;
  deviceLabel?: string;
  browserEnv?: WebPushBrowserEnv;
  envGet?: (key: string) => string | undefined;
}): Promise<{
  subscription: SanitizedPushSubscriptionSummary;
  endpointHost: string;
}> {
  if (!isAuthorizedLiveNotificationSession(params.session)) {
    throw new Error("Sign in with an active institutional account to enable Web Push.");
  }

  const env = params.browserEnv ?? getDefaultBrowserEnv();
  const support = detectWebPushSupport(env, params.envGet);
  if (!support.supported) {
    throw new Error(support.reason ?? "Web Push is unavailable in this browser.");
  }
  if (!support.isOnline) {
    throw new Error("You are currently offline. Connect to the internet and try again.");
  }

  const vapidBytes = decodeValidatedVapidPublicKey(getConfiguredVapidPublicKey(params.envGet));
  if (!vapidBytes) {
    throw new Error(
      support.reason ?? "Client VAPID public key is not configured for Web Push."
    );
  }

  let permission = support.permission;
  if (permission === "denied") {
    throw new Error(
      "Notification permission is blocked in browser settings. Enable notifications and retry."
    );
  }
  if (permission === "default") {
    if (!env.requestNotificationPermission) {
      throw new Error("Browser notification permission prompt is unavailable.");
    }
    permission = await env.requestNotificationPermission();
  }
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications were blocked. Allow notifications in browser settings if you want alerts on this device."
        : "Notification permission prompt was dismissed before granting permission."
    );
  }

  const registration = await registerSgiServiceWorker(env);
  if (!registration || !registration.pushManager) {
    throw new Error("Service Worker PushManager is unavailable after registration.");
  }

  const browserSub = await (async () => {
    let currentSub = await registration.pushManager!.getSubscription();
    const hadExistingSub = Boolean(currentSub);
    if (currentSub && !doesSubscriptionMatchVapidKey(currentSub, vapidBytes)) {
      // Unsubscribe stale keypair subscription so PushManager accepts the current VAPID key cleanly
      try {
        await currentSub.unsubscribe();
      } catch {
        // Proceed to subscribe cleanly
      }
      currentSub = null;
    }

    if (!currentSub) {
      currentSub = await registration.pushManager!.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidBytes,
      });
    }
    return { currentSub, hadExistingSub };
  })();

  let activeBrowserSub = browserSub.currentSub;
  const hadExistingSub = browserSub.hadExistingSub;

  const meta = detectDeviceMetadata(env);
  const finalLabel = String(params.deviceLabel ?? meta.deviceLabel).trim().slice(0, 80);

  const registerSubscription = async (sub: PushManagerSubscriptionLike) => {
    const material = extractSafeSubscriptionMaterial(sub);
    return invokePushSubscriptionsEdge(params.client, {
      operation: "REGISTER",
      subscription: {
        endpoint: material.endpoint,
        expirationTime: material.expiresAt,
        keys: {
          p256dh: material.p256dh,
          auth: material.auth,
        },
      },
      deviceLabel: finalLabel || meta.deviceLabel,
      platform: meta.platform,
      userAgent: meta.userAgent,
    });
  };

  let response: Record<string, unknown>;
  try {
    response = await registerSubscription(activeBrowserSub);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (hadExistingSub && msg.includes("another account")) {
      // Previous browser session was never signed out cleanly: rotate endpoint for the new user
      await activeBrowserSub.unsubscribe().catch(() => false);
      const freshSub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidBytes,
      });
      activeBrowserSub = freshSub;
      response = await registerSubscription(freshSub);
    } else {
      throw err;
    }
  }

  const saved = response.subscription as SanitizedPushSubscriptionSummary | undefined;
  if (!saved || !saved.id) {
    throw new Error("Push subscription registration did not return a device summary.");
  }

  setCachedActivePushSubscription(activeBrowserSub);

  return {
    subscription: saved,
    endpointHost: saved.endpoint_host,
  };
}

/**
 * Refreshes an already-granted browser push subscription (`pushsubscriptionchange` or manual sync)
 * without ever prompting for notification permission.
 */
export async function refreshCurrentDevicePushSubscription(params: {
  client: SupabaseClient;
  session: MockUserSession | null | undefined;
  browserEnv?: WebPushBrowserEnv;
  envGet?: (key: string) => string | undefined;
  registerIfMissing?: boolean;
}): Promise<SanitizedPushSubscriptionSummary | null> {
  if (!isAuthorizedLiveNotificationSession(params.session)) return null;
  const env = params.browserEnv ?? getDefaultBrowserEnv();
  const support = detectWebPushSupport(env, params.envGet);
  if (!support.supported || support.permission !== "granted" || !support.isOnline) {
    return null;
  }

  const existing = await getExistingSgiPushSubscription(env);
  if (!existing?.subscription) {
    clearCachedActivePushSubscription();
    return null;
  }

  setCachedActivePushSubscription(existing.subscription);
  const material = extractSafeSubscriptionMaterial(existing.subscription);
  const meta = detectDeviceMetadata(env);

  try {
    const res = await invokePushSubscriptionsEdge(params.client, {
      operation: "REFRESH",
      subscription: {
        endpoint: material.endpoint,
        expirationTime: material.expiresAt,
        keys: {
          p256dh: material.p256dh,
          auth: material.auth,
        },
      },
      deviceLabel: meta.deviceLabel,
      platform: meta.platform,
      userAgent: meta.userAgent,
    });
    return (res.subscription as SanitizedPushSubscriptionSummary | undefined) ?? null;
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("another account") || msg.includes("belongs to another")) {
      // Never transfer another user's endpoint; remove stale local browser subscription cleanly
      clearCachedActivePushSubscription();
      await existing.subscription.unsubscribe().catch(() => false);
      throw err;
    }
    if (msg.includes("not found") && params.registerIfMissing !== false) {
      const regRes = await invokePushSubscriptionsEdge(params.client, {
        operation: "REGISTER",
        subscription: {
          endpoint: material.endpoint,
          expirationTime: material.expiresAt,
          keys: {
            p256dh: material.p256dh,
            auth: material.auth,
          },
        },
        deviceLabel: meta.deviceLabel,
        platform: meta.platform,
        userAgent: meta.userAgent,
      });
      return (regRes.subscription as SanitizedPushSubscriptionSummary | undefined) ?? null;
    }
    throw err;
  }
}

export async function deactivatePushSubscriptionById(params: {
  client: SupabaseClient;
  subscriptionId: string;
}): Promise<SanitizedPushSubscriptionSummary | null> {
  const res = await invokePushSubscriptionsEdge(params.client, {
    operation: "DEACTIVATE",
    subscriptionId: params.subscriptionId,
  });
  return (res.subscription as SanitizedPushSubscriptionSummary | undefined) ?? null;
}

/**
 * Deactivates the current device's backend subscription row AND unsubscribes PushManager locally.
 */
export async function disableWebPushForCurrentDevice(params: {
  client: SupabaseClient;
  fallbackSubscriptionId?: string;
  browserEnv?: WebPushBrowserEnv;
}): Promise<SanitizedPushSubscriptionSummary | null> {
  const env = params.browserEnv ?? getDefaultBrowserEnv();
  const existing = await getExistingSgiPushSubscription(env);
  let deactivated: SanitizedPushSubscriptionSummary | null = null;
  let serverError: Error | null = null;

  if (existing?.subscription) {
    try {
      const res = await invokePushSubscriptionsEdge(params.client, {
        operation: "DEACTIVATE",
        endpoint: existing.subscription.endpoint,
      });
      deactivated = (res.subscription as SanitizedPushSubscriptionSummary | undefined) ?? null;
    } catch (err) {
      serverError = err instanceof Error ? err : new Error("Unable to deactivate device subscription.");
      if (params.fallbackSubscriptionId) {
        try {
          deactivated = await deactivatePushSubscriptionById({
            client: params.client,
            subscriptionId: params.fallbackSubscriptionId,
          });
          serverError = null;
        } catch (idErr) {
          serverError = idErr instanceof Error ? idErr : serverError;
        }
      }
    }

    try {
      clearCachedActivePushSubscription();
      await existing.subscription.unsubscribe();
    } catch {
      // Do not fail server deactivation if browser local unsubscribe throws
    }
  } else if (params.fallbackSubscriptionId) {
    deactivated = await deactivatePushSubscriptionById({
      client: params.client,
      subscriptionId: params.fallbackSubscriptionId,
    });
  }

  if (serverError && !deactivated) {
    throw serverError;
  }
  return deactivated;
}

/**
 * Best-effort bounded cleanup on sign-out:
 * accepts ONLY a `capturedAccessToken` read synchronously before local sign-out clears the shared
 * Supabase client, sends a direct bounded DEACTIVATE call to `push-subscriptions` without ever
 * querying `client.auth` or calling `client.auth.signOut()`, and always removes the browser
 * PushSubscription locally to prevent cross-account leakage.
 */
export async function cleanupPushOnSignOut(params: {
  capturedAccessToken?: string | null;
  capturedSubscription?: PushManagerSubscriptionLike | null;
  logoutAuthEpoch?: number;
  supabaseUrl?: string;
  publishableKey?: string;
  fetchImpl?: typeof fetch;
  browserEnv?: WebPushBrowserEnv;
  timeoutMs?: number;
}): Promise<{ deactivatedRemotely: boolean; unsubscribedLocally: boolean }> {
  const env = params.browserEnv ?? getDefaultBrowserEnv();
  const timeoutMs = Math.max(50, params.timeoutMs ?? LOGOUT_DEACTIVATE_TIMEOUT_MS);
  const token = String(params.capturedAccessToken ?? "").trim();
  const baseUrl = String(params.supabaseUrl ?? SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const anonKey = String(params.publishableKey ?? SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  const doFetch = params.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  const startingEpoch = params.logoutAuthEpoch ?? getPushAuthTransitionEpoch();

  let deactivatedRemotely = false;
  let unsubscribedLocally = false;

  try {
    let targetSub: PushManagerSubscriptionLike | null = null;
    if (params.capturedSubscription !== undefined) {
      targetSub = params.capturedSubscription;
    } else {
      // Browser Limitation: `PushManager.getSubscription()` is asynchronous in the DOM Push API.
      // When no cached active subscription was captured synchronously prior to sign-out, perform
      // a single lookup BEFORE remote DEACTIVATE and abort if another auth transition began mid-lookup.
      const existing = await getExistingSgiPushSubscription(env);
      if (getPushAuthTransitionEpoch() !== startingEpoch) {
        return { deactivatedRemotely: false, unsubscribedLocally: false };
      }
      targetSub = existing?.subscription ?? null;
    }

    if (!targetSub) {
      return { deactivatedRemotely: false, unsubscribedLocally: false };
    }

    const endpoint = String(targetSub.endpoint ?? "").trim();

    // Unsubscribe ONLY the exact captured User A subscription instance BEFORE/independent of
    // remote DEACTIVATE so any subsequent User B subscription replacement is never touched.
    try {
      unsubscribedLocally = await targetSub.unsubscribe();
    } catch {
      unsubscribedLocally = false;
    }

    if (token && endpoint && baseUrl && anonKey && doFetch && env.onLine !== false) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const res = await Promise.race([
          doFetch(`${baseUrl}/functions/v1/push-subscriptions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              apikey: anonKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              operation: "DEACTIVATE",
              endpoint,
            }),
            ...(controller ? { signal: controller.signal } : {}),
          }),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              controller?.abort();
              resolve(null);
            }, timeoutMs);
          }),
        ]);

        if (res && "ok" in res && res.ok) {
          deactivatedRemotely = true;
        }
      } catch {
        // Offline / aborted / network failure: never report deactivatedRemotely = true
        deactivatedRemotely = false;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  } catch {
    // Never block user sign-out
  }

  return { deactivatedRemotely, unsubscribedLocally };
}

export type ForegroundReconcileOutcome =
  | {
      status: "skipped";
      subscription: null;
      clearedStaleLocalState: false;
      error: null;
    }
  | {
      status: "synced";
      subscription: SanitizedPushSubscriptionSummary;
      clearedStaleLocalState: false;
      error: null;
    }
  | {
      status: "no_browser_subscription";
      subscription: null;
      clearedStaleLocalState: true;
      error: null;
    }
  | {
      status: "foreign_conflict_cleared";
      subscription: null;
      clearedStaleLocalState: true;
      error: string;
    }
  | {
      status: "error";
      subscription: null;
      clearedStaleLocalState: false;
      error: string;
    };

/**
 * Reconciles an existing granted browser subscription with the authenticated backend record
 * without ever requesting notification permission or transferring another user's subscription.
 */
export async function reconcileForegroundPushSubscription(params: {
  client: SupabaseClient;
  session: MockUserSession | null | undefined;
  pushEnabled: boolean;
  browserEnv?: WebPushBrowserEnv;
  envGet?: (key: string) => string | undefined;
  registerIfMissing?: boolean;
}): Promise<ForegroundReconcileOutcome> {
  if (!isAuthorizedLiveNotificationSession(params.session) || !params.pushEnabled) {
    return {
      status: "skipped",
      subscription: null,
      clearedStaleLocalState: false,
      error: null,
    };
  }

  const env = params.browserEnv ?? getDefaultBrowserEnv();
  const support = detectWebPushSupport(env, params.envGet);
  if (!support.supported || support.permission !== "granted" || !support.isOnline) {
    return {
      status: "skipped",
      subscription: null,
      clearedStaleLocalState: false,
      error: null,
    };
  }

  try {
    const updated = await refreshCurrentDevicePushSubscription({
      client: params.client,
      session: params.session,
      browserEnv: env,
      envGet: params.envGet,
      registerIfMissing: params.registerIfMissing ?? false,
    });
    if (!updated) {
      return {
        status: "no_browser_subscription",
        subscription: null,
        clearedStaleLocalState: true,
        error: null,
      };
    }
    return {
      status: "synced",
      subscription: updated,
      clearedStaleLocalState: false,
      error: null,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Unable to reconcile browser push subscription.";
    const lower = msg.toLowerCase();
    if (lower.includes("another account") || lower.includes("belongs to another")) {
      return {
        status: "foreign_conflict_cleared",
        subscription: null,
        clearedStaleLocalState: true,
        error: msg,
      };
    }
    return {
      status: "error",
      subscription: null,
      clearedStaleLocalState: false,
      error: msg,
    };
  }
}

export interface PushDeviceCoordinatorState {
  support: WebPushSupportReport;
  devices: SanitizedPushSubscriptionSummary[];
  devicesLoading: boolean;
  actionBusy: boolean;
  error: string | null;
  statusMessage: string | null;
  currentDeviceSubscriptionId: string | null;
  hasBrowserPushSubscription: boolean;
  needsForegroundReconciliation: boolean;
}

/**
 * Resolves the active backend `push_subscriptions.id` matching this browser when a session reloads.
 * Never reads, exposes, or logs raw endpoint URLs into UI state; prefers exact known ID or exact
 * REFRESH result, and avoids misidentifying ambiguous multi-device rows on the same provider host.
 */
export function matchCurrentDeviceSubscriptionId(params: {
  devices: SanitizedPushSubscriptionSummary[];
  prevSubscriptionId: string | null;
  browserEndpointHost: string;
  deviceMeta: { platform: string; deviceLabel: string };
}): string | null {
  const activeDevices = params.devices.filter((d) => d.is_active);
  if (params.prevSubscriptionId) {
    const byPrevId = activeDevices.find((d) => d.id === params.prevSubscriptionId);
    if (byPrevId) return byPrevId.id;
  }

  const host = params.browserEndpointHost;
  if (!host) return null;

  const sameHostDevices = activeDevices.filter((d) => d.endpoint_host === host);
  if (sameHostDevices.length === 1) {
    return sameHostDevices[0].id;
  }

  // Tie-break multiple devices on the same push vendor using platform + device label if unique
  const sameMeta = sameHostDevices.filter(
    (d) =>
      d.platform === params.deviceMeta.platform &&
      (d.device_label ?? "") === params.deviceMeta.deviceLabel
  );
  if (sameMeta.length === 1) {
    return sameMeta[0].id;
  }

  return null;
}

export function createPushDeviceSyncCoordinator(options?: {
  getBrowserEnv?: () => WebPushBrowserEnv;
  envGet?: (key: string) => string | undefined;
}) {
  const readEnv = () => options?.getBrowserEnv?.() ?? getDefaultBrowserEnv();
  const buildInitialState = (): PushDeviceCoordinatorState => ({
    support: detectWebPushSupport(readEnv(), options?.envGet),
    devices: [],
    devicesLoading: false,
    actionBusy: false,
    error: null,
    statusMessage: null,
    currentDeviceSubscriptionId: null,
    hasBrowserPushSubscription: false,
    needsForegroundReconciliation: false,
  });

  let state = buildInitialState();
  let activeSession: MockUserSession | null = null;
  let activeClient: SupabaseClient | null = null;
  let activePushEnabled = true;
  let generation = 0;
  let preferencesReadyGen = -1;
  let devicesReadyGen = -1;
  let devicesLoadFailed = false;
  let startupReconciledGen = -1;
  let lastBrowserEndpointHost = "";
  let inflightRefreshPromise: Promise<void> | null = null;
  let inflightReconcilePromise: Promise<void> | null = null;
  const listeners = new Set<(next: PushDeviceCoordinatorState) => void>();

  const emit = () => {
    for (const cb of listeners) {
      cb(state);
    }
  };

  const patch = (partial: Partial<PushDeviceCoordinatorState>) => {
    state = { ...state, ...partial };
    emit();
  };

  const syncSupportState = () => {
    patch({ support: detectWebPushSupport(readEnv(), options?.envGet) });
  };

  const hasEligibleActiveDevice = (
    devices: SanitizedPushSubscriptionSummary[],
    browserHost: string,
    browserPlatform: string
  ): boolean => {
    return devices.some((d) => {
      if (!d.is_active) return false;
      if (browserHost && d.endpoint_host !== browserHost) return false;
      if (d.platform && d.platform !== "web" && browserPlatform && browserPlatform !== "web") {
        return d.platform === browserPlatform;
      }
      return true;
    });
  };

  const maybeRunStartupReconciliation = async (gen: number): Promise<void> => {
    if (
      generation !== gen ||
      !activeClient ||
      !isAuthorizedLiveNotificationSession(activeSession) ||
      preferencesReadyGen !== gen ||
      devicesReadyGen !== gen ||
      devicesLoadFailed ||
      Boolean(inflightRefreshPromise) ||
      startupReconciledGen === gen
    ) {
      return;
    }

    // Both preference readiness and LIST readiness are satisfied for this generation.
    startupReconciledGen = gen;

    if (!activePushEnabled) {
      if (!state.hasBrowserPushSubscription && state.currentDeviceSubscriptionId !== null) {
        patch({ currentDeviceSubscriptionId: null });
      }
      return;
    }

    if (!state.hasBrowserPushSubscription) {
      if (state.needsForegroundReconciliation) {
        await reconcileForeground({
          pushEnabled: activePushEnabled,
          registerIfMissing: false,
        });
      }
      return;
    }

    const env = readEnv();
    const meta = detectDeviceMetadata(env);
    const eligible = hasEligibleActiveDevice(
      state.devices,
      lastBrowserEndpointHost,
      meta.platform
    );

    if (eligible) {
      await reconcileForeground({
        pushEnabled: activePushEnabled,
        registerIfMissing: false,
      });
    } else if (state.needsForegroundReconciliation) {
      await reconcileForeground({
        pushEnabled: activePushEnabled,
        registerIfMissing: false,
      });
    } else if (state.currentDeviceSubscriptionId !== null) {
      patch({ currentDeviceSubscriptionId: null });
    }
  };

  const refreshDevices = async (opts?: { preserveError?: boolean }): Promise<void> => {
    const client = activeClient;
    const session = activeSession;
    const gen = generation;
    syncSupportState();

    if (!isAuthorizedLiveNotificationSession(session) || !client) {
      clearCachedActivePushSubscription();
      patch({
        devices: [],
        devicesLoading: false,
        currentDeviceSubscriptionId: null,
        hasBrowserPushSubscription: false,
        needsForegroundReconciliation: false,
      });
      return;
    }

    if (inflightRefreshPromise) {
      return inflightRefreshPromise;
    }

    let listSucceeded = false;
    let task!: Promise<void>;
    task = (async () => {
      patch({
        devicesLoading: true,
        ...(opts?.preserveError ? {} : { error: null }),
      });
      try {
        const env = readEnv();
        const [devices, existingBrowser] = await Promise.all([
          listUserPushSubscriptions({ client }),
          getExistingSgiPushSubscription(env).catch(() => null),
        ]);
        if (generation !== gen) return;

        const browserSub = existingBrowser?.subscription ?? null;
        setCachedActivePushSubscription(browserSub);
        const browserHasSub = Boolean(browserSub);
        let host = "";
        let matchedId: string | null = null;
        if (browserHasSub && browserSub) {
          try {
            host = new URL(browserSub.endpoint).host;
          } catch {
            host = "";
          }
          matchedId = matchCurrentDeviceSubscriptionId({
            devices,
            prevSubscriptionId: state.currentDeviceSubscriptionId,
            browserEndpointHost: host,
            deviceMeta: detectDeviceMetadata(env),
          });
        }
        lastBrowserEndpointHost = host;
        devicesLoadFailed = false;
        devicesReadyGen = gen;
        listSucceeded = true;

        patch({
          devices,
          devicesLoading: false,
          hasBrowserPushSubscription: browserHasSub,
          currentDeviceSubscriptionId: matchedId,
        });
      } catch (err) {
        if (generation !== gen) return;
        devicesLoadFailed = true;
        patch({
          devicesLoading: false,
          error:
            err instanceof Error
              ? err.message
              : "Unable to load registered Web Push devices.",
        });
      } finally {
        if (inflightRefreshPromise === task) {
          inflightRefreshPromise = null;
        }
      }
    })();

    inflightRefreshPromise = task;
    await task;
    if (listSucceeded && generation === gen) {
      await maybeRunStartupReconciliation(gen);
    }
  };

  const reconcileForeground = async (opts?: {
    registerIfMissing?: boolean;
    pushEnabled?: boolean;
  }): Promise<void> => {
    const client = activeClient;
    const session = activeSession;
    const gen = generation;
    const optedIn = opts?.pushEnabled ?? activePushEnabled;
    if (!client || !isAuthorizedLiveNotificationSession(session)) return;

    if (inflightReconcilePromise) {
      return inflightReconcilePromise;
    }

    let task!: Promise<void>;
    task = (async () => {
      try {
        const outcome = await reconcileForegroundPushSubscription({
          client,
          session,
          pushEnabled: optedIn,
          browserEnv: readEnv(),
          envGet: options?.envGet,
          registerIfMissing: opts?.registerIfMissing,
        });
        if (generation !== gen) return;

        if (outcome.status === "synced") {
          patch({
            currentDeviceSubscriptionId: outcome.subscription.id,
            hasBrowserPushSubscription: true,
            needsForegroundReconciliation: false,
            error: null,
          });
          await refreshDevices();
        } else if (outcome.status === "no_browser_subscription") {
          clearCachedActivePushSubscription();
          lastBrowserEndpointHost = "";
          patch({
            currentDeviceSubscriptionId: null,
            hasBrowserPushSubscription: false,
            needsForegroundReconciliation: false,
          });
          await refreshDevices();
        } else if (outcome.status === "foreign_conflict_cleared") {
          clearCachedActivePushSubscription();
          lastBrowserEndpointHost = "";
          patch({
            currentDeviceSubscriptionId: null,
            hasBrowserPushSubscription: false,
            needsForegroundReconciliation: false,
            error: outcome.error,
          });
          await refreshDevices({ preserveError: true });
        } else if (outcome.status === "error") {
          patch({
            currentDeviceSubscriptionId: null,
            needsForegroundReconciliation: true,
            error: outcome.error,
          });
          await refreshDevices({ preserveError: true });
        }
      } finally {
        if (inflightReconcilePromise === task) {
          inflightReconcilePromise = null;
        }
      }
    })();

    inflightReconcilePromise = task;
    return task;
  };

  return {
    getState: () => state,
    subscribe: (cb: (next: PushDeviceCoordinatorState) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    setSession: async (params: {
      session: MockUserSession | null;
      client: SupabaseClient | null;
      pushEnabled?: boolean;
    }): Promise<void> => {
      generation += 1;
      preferencesReadyGen = -1;
      devicesReadyGen = -1;
      devicesLoadFailed = false;
      startupReconciledGen = -1;
      lastBrowserEndpointHost = "";
      inflightRefreshPromise = null;
      inflightReconcilePromise = null;
      clearCachedActivePushSubscription();
      activeSession = params.session;
      activeClient = params.client;
      activePushEnabled = params.pushEnabled ?? true;

      patch({
        ...buildInitialState(),
      });

      if (!isAuthorizedLiveNotificationSession(params.session) || !params.client) {
        return;
      }

      await refreshDevices();
    },
    onPreferencesReady: async (params: { pushEnabled: boolean }): Promise<void> => {
      const gen = generation;
      if (!activeClient || !isAuthorizedLiveNotificationSession(activeSession)) {
        return;
      }
      activePushEnabled = params.pushEnabled;
      preferencesReadyGen = gen;
      await maybeRunStartupReconciliation(gen);
    },
    onNetworkChange: async (opts?: { pushEnabled?: boolean }): Promise<void> => {
      const gen = generation;
      if (!activeClient || !isAuthorizedLiveNotificationSession(activeSession)) {
        return;
      }
      syncSupportState();
      const env = readEnv();
      if (env.onLine === false) {
        return;
      }
      await refreshDevices();
      if (generation !== gen || !activeClient || !isAuthorizedLiveNotificationSession(activeSession)) {
        return;
      }
      const optedIn = opts?.pushEnabled ?? activePushEnabled;
      const meta = detectDeviceMetadata(env);
      const eligible = hasEligibleActiveDevice(
        state.devices,
        lastBrowserEndpointHost,
        meta.platform
      );
      if (
        optedIn &&
        state.support.permission === "granted" &&
        state.needsForegroundReconciliation &&
        (state.hasBrowserPushSubscription || eligible)
      ) {
        await reconcileForeground({
          pushEnabled: optedIn,
          registerIfMissing: eligible,
        });
      }
    },
    onServiceWorkerSubscriptionChanged: async (opts?: { pushEnabled?: boolean }): Promise<void> => {
      if (!activeClient || !isAuthorizedLiveNotificationSession(activeSession)) {
        return;
      }
      patch({ needsForegroundReconciliation: true });
      await reconcileForeground({
        pushEnabled: opts?.pushEnabled ?? activePushEnabled,
        registerIfMissing: true,
      });
    },
    refreshDevices,
    enableThisDevicePush: async (deviceLabel?: string): Promise<boolean> => {
      const client = activeClient;
      const session = activeSession;
      if (!client || !isAuthorizedLiveNotificationSession(session)) {
        patch({ error: "Sign in with an active institutional account to enable Web Push." });
        return false;
      }
      patch({ actionBusy: true, error: null, statusMessage: null });
      try {
        const res = await enableWebPushForCurrentDevice({
          client,
          session,
          deviceLabel,
          browserEnv: readEnv(),
          envGet: options?.envGet,
        });
        patch({
          currentDeviceSubscriptionId: res.subscription.id,
          hasBrowserPushSubscription: true,
          needsForegroundReconciliation: false,
          statusMessage: `Push notifications enabled for ${res.subscription.device_label || "this device"}.`,
        });
        await refreshDevices();
        return true;
      } catch (err) {
        syncSupportState();
        patch({
          error:
            err instanceof Error ? err.message : "Unable to enable Web Push on this device.",
        });
        return false;
      } finally {
        syncSupportState();
        patch({ actionBusy: false });
      }
    },
    disableThisDevicePush: async (): Promise<boolean> => {
      const client = activeClient;
      const session = activeSession;
      if (!client || !isAuthorizedLiveNotificationSession(session)) {
        patch({ error: "Active authenticated session required to disable Web Push." });
        return false;
      }
      patch({ actionBusy: true, error: null, statusMessage: null });
      try {
        await disableWebPushForCurrentDevice({
          client,
          fallbackSubscriptionId: state.currentDeviceSubscriptionId ?? undefined,
          browserEnv: readEnv(),
        });
        patch({
          currentDeviceSubscriptionId: null,
          hasBrowserPushSubscription: false,
          needsForegroundReconciliation: false,
          statusMessage: "Push notifications disabled on this device.",
        });
        await refreshDevices();
        return true;
      } catch (err) {
        patch({
          error:
            err instanceof Error ? err.message : "Unable to disable Web Push on this device.",
        });
        return false;
      } finally {
        syncSupportState();
        patch({ actionBusy: false });
      }
    },
    deactivateDeviceSubscription: async (subscriptionId: string): Promise<boolean> => {
      const client = activeClient;
      const session = activeSession;
      if (!client || !isAuthorizedLiveNotificationSession(session)) {
        patch({ error: "Active authenticated session required to manage devices." });
        return false;
      }
      patch({ actionBusy: true, error: null, statusMessage: null });
      try {
        if (subscriptionId === state.currentDeviceSubscriptionId) {
          await disableWebPushForCurrentDevice({
            client,
            fallbackSubscriptionId: subscriptionId,
            browserEnv: readEnv(),
          });
          patch({
            currentDeviceSubscriptionId: null,
            hasBrowserPushSubscription: false,
            needsForegroundReconciliation: false,
          });
        } else {
          await deactivatePushSubscriptionById({ client, subscriptionId });
        }
        patch({ statusMessage: "Device push subscription deactivated." });
        await refreshDevices();
        return true;
      } catch (err) {
        patch({
          error:
            err instanceof Error
              ? err.message
              : "Unable to deactivate device subscription.",
        });
        return false;
      } finally {
        patch({ actionBusy: false });
      }
    },
    clearFeedback: () => patch({ error: null, statusMessage: null }),
    dispose: () => {
      generation += 1;
      preferencesReadyGen = -1;
      devicesReadyGen = -1;
      devicesLoadFailed = false;
      startupReconciledGen = -1;
      lastBrowserEndpointHost = "";
      inflightRefreshPromise = null;
      inflightReconcilePromise = null;
      clearCachedActivePushSubscription();
      activeSession = null;
      activeClient = null;
      state = buildInitialState();
      emit();
    },
  };
}
