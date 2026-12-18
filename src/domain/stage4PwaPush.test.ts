import * as React from "react";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  AuthenticatedRoute,
  handlePushNavigationMessage,
  resolveAuthenticatedRouteDecision,
} from "@/App";
import { MockAuthContext, createRaceSafeSignOutRunner } from "@/context/MockAuthContext";
import {
  NotificationContext,
  attachNetworkRecoveryListeners,
} from "@/context/NotificationContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { NotificationsPage } from "@/features/student/notifications/NotificationsPage";
import {
  advancePushAuthTransitionEpoch,
  cleanupPushOnSignOut,
  createPushDeviceSyncCoordinator,
  deactivatePushSubscriptionById,
  detectDeviceMetadata,
  detectWebPushSupport,
  disableWebPushForCurrentDevice,
  enableWebPushForCurrentDevice,
  listUserPushSubscriptions,
  matchCurrentDeviceSubscriptionId,
  refreshCurrentDevicePushSubscription,
  registerSgiServiceWorker,
  urlBase64ToUint8Array,
  type PushManagerSubscriptionLike,
  type ServiceWorkerContainerLike,
  type ServiceWorkerRegistrationLike,
  type WebPushBrowserEnv,
} from "@/services/pushSubscriptionService";
import { validateInternalNotificationTargetPath } from "@/services/notificationService";
import type { MockUserSession } from "@/types/sgi";

const ROOT_DIR = path.resolve(__dirname, "../..");

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createTestPublicVapidKey(fillByte = 0x11): {
  base64Url: string;
  bytes: Uint8Array<ArrayBuffer>;
} {
  const bytes = new Uint8Array(new ArrayBuffer(65));
  bytes[0] = 0x04;
  bytes.fill(fillByte, 1);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  const base64Url = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { base64Url, bytes };
}

function createFakeBrowserSubscription(params?: {
  endpoint?: string;
  p256dh?: string;
  auth?: string;
  applicationServerKey?: Uint8Array<ArrayBuffer>;
}): PushManagerSubscriptionLike & { unsubscribed: boolean } {
  const state = {
    unsubscribed: false,
    endpoint: params?.endpoint ?? "https://fcm.googleapis.com/fcm/send/stage4-dev-token-001",
    p256dh: params?.p256dh ?? "BTestP256dhKeyMaterial0123456789abcdefghijklmnopqrstuvwxyzABCDEFG",
    auth: params?.auth ?? "TestAuthSecret16Byte==",
    options: {
      applicationServerKey: params?.applicationServerKey ?? null,
    },
    toJSON() {
      return {
        endpoint: this.endpoint,
        expirationTime: null,
        keys: {
          p256dh: this.p256dh,
          auth: this.auth,
        },
      };
    },
    async unsubscribe() {
      this.unsubscribed = true;
      return true;
    },
  };
  return state;
}

describe("Stage 4 — PWA Manifest, Service Worker, Push Subscription & Click Routing", () => {
  it("provides valid PWA manifest, metadata in index.html, and zero private VAPID keys in frontend files", () => {
    const manifestRaw = fs.readFileSync(path.join(ROOT_DIR, "public/manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.name).toContain("SGI");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      const iconPath = path.join(ROOT_DIR, "public", icon.src.replace(/^\//, ""));
      expect(fs.existsSync(iconPath)).toBe(true);
    }

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    expect(indexHtml).toContain('rel="manifest"');
    expect(indexHtml).toContain("/manifest.webmanifest");
    expect(indexHtml).toContain('name="theme-color"');
    expect(indexHtml).toContain('name="apple-mobile-web-app-capable"');

    const envExample = fs.readFileSync(path.join(ROOT_DIR, ".env.example"), "utf8");
    expect(envExample).toContain("VITE_VAPID_PUBLIC_KEY=");
    expect(envExample).not.toMatch(/VITE_.*PRIVATE/i);

    const pushClientSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/services/pushSubscriptionService.ts"),
      "utf8"
    );
    const swSrc = fs.readFileSync(path.join(ROOT_DIR, "public/sw.js"), "utf8");
    expect(pushClientSrc).not.toContain("VAPID_PRIVATE_KEY");
    expect(swSrc).not.toContain("VAPID_PRIVATE_KEY");
    expect(swSrc).not.toContain("service_role");
    expect(swSrc).not.toContain("localStorage");
  });

  it("executes public/sw.js push, malformed payload fallback, notificationclick same-origin routing, openWindow fallback, and pushsubscriptionchange", async () => {
    const swCode = fs.readFileSync(path.join(ROOT_DIR, "public/sw.js"), "utf8");
    const listeners = new Map<string, (event: any) => void>();
    const showNotification = vi.fn(async () => undefined);
    const openWindow = vi.fn(async () => undefined);
    const skipWaiting = vi.fn(async () => undefined);
    const claim = vi.fn(async () => undefined);
    const clientFocus = vi.fn(async () => undefined);
    const clientPostMessage = vi.fn();

    let mockClients: Array<{
      url: string;
      focus?: () => Promise<void>;
      postMessage?: (msg: unknown) => void;
      navigate?: (url: string) => Promise<void>;
    }> = [];

    const fakeSelf = {
      location: new URL("https://sgi.example.edu/sw.js"),
      skipWaiting,
      clients: {
        claim,
        matchAll: async () => mockClients,
        openWindow,
      },
      registration: {
        showNotification,
      },
      addEventListener: (type: string, fn: (event: any) => void) => {
        listeners.set(type, fn);
      },
    };

    const runner = new Function("self", swCode);
    runner(fakeSelf);

    // 1. Install & activate lifecycle hooks
    const waitPromises: Array<Promise<unknown>> = [];
    listeners.get("install")?.({ waitUntil: (p: Promise<unknown>) => waitPromises.push(p) });
    listeners.get("activate")?.({ waitUntil: (p: Promise<unknown>) => waitPromises.push(p) });
    await Promise.all(waitPromises);
    expect(skipWaiting).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(1);

    // 2. Valid push event payload displays notification with safe metadata & validated route
    const pushWait1: Array<Promise<unknown>> = [];
    listeners.get("push")?.({
      data: {
        json: () => ({
          title: "Academic Approval",
          body: "Semester 5 registration verified.",
          category: "ACADEMIC_APPROVAL",
          notificationId: "notif-123",
          targetPath: "/academics/semester/5",
          timestamp: "2026-12-08T18:00:00.000Z",
        }),
      },
      waitUntil: (p: Promise<unknown>) => pushWait1.push(p),
    });
    await Promise.all(pushWait1);
    expect(showNotification).toHaveBeenLastCalledWith(
      "Academic Approval",
      expect.objectContaining({
        body: "Semester 5 registration verified.",
        tag: "sgi-notif-notif-123",
        icon: "/assets/branding/sgi_icon.png",
        badge: "/assets/branding/sgi_badge.png",
        data: {
          targetPath: "/academics/semester/5",
          notificationId: "notif-123",
          category: "ACADEMIC_APPROVAL",
        },
      })
    );

    const badgeBytes = fs.readFileSync(path.join(ROOT_DIR, "public/assets/branding/sgi_badge.png"));
    const iconBytes = fs.readFileSync(path.join(ROOT_DIR, "public/assets/branding/sgi_icon.png"));
    expect(badgeBytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(badgeBytes.readUInt32BE(16)).toBe(96);
    expect(badgeBytes.readUInt32BE(20)).toBe(96);
    expect(badgeBytes[25]).toBe(6); // RGBA with alpha channel for Android notification mask
    expect(badgeBytes.equals(iconBytes)).toBe(false);

    // 3. External/malicious targetPath or corrupted JSON falls back cleanly to /notifications without crashing
    const pushWaitBad: Array<Promise<unknown>> = [];
    listeners.get("push")?.({
      data: {
        json: () => ({
          title: "Notice",
          body: "Check status",
          targetPath: "https://evil.example/steal-session",
        }),
      },
      waitUntil: (p: Promise<unknown>) => pushWaitBad.push(p),
    });
    listeners.get("push")?.({
      data: {
        json: () => {
          throw new Error("corrupt JSON");
        },
        text: () => "{broken-json",
      },
      waitUntil: (p: Promise<unknown>) => pushWaitBad.push(p),
    });
    await Promise.all(pushWaitBad);
    expect(showNotification).toHaveBeenNthCalledWith(
      2,
      "Notice",
      expect.objectContaining({
        data: expect.objectContaining({ targetPath: "/notifications" }),
      })
    );
    expect(showNotification).toHaveBeenNthCalledWith(
      3,
      "SGI Notification",
      expect.objectContaining({
        data: expect.objectContaining({ targetPath: "/notifications" }),
      })
    );

    // 4. notificationclick when same-origin tab is open focuses and posts SGI_PUSH_NAVIGATE (skips cross-origin!)
    const crossPost = vi.fn();
    mockClients = [
      { url: "https://attacker.example/trap", focus: async () => undefined, postMessage: crossPost },
      { url: "https://sgi.example.edu/dashboard", focus: clientFocus, postMessage: clientPostMessage },
    ];
    const closeSpy = vi.fn();
    const clickWait1: Array<Promise<unknown>> = [];
    listeners.get("notificationclick")?.({
      notification: {
        close: closeSpy,
        data: { targetPath: "/mentor/approvals", notificationId: "notif-999" },
      },
      waitUntil: (p: Promise<unknown>) => clickWait1.push(p),
    });
    await Promise.all(clickWait1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(crossPost).not.toHaveBeenCalled();
    expect(clientFocus).toHaveBeenCalledTimes(1);
    expect(clientPostMessage).toHaveBeenCalledWith({
      type: "SGI_PUSH_NAVIGATE",
      targetPath: "/mentor/approvals",
      notificationId: "notif-999",
    });

    // 5. notificationclick when app is closed uses openWindow strictly on same-origin & sanitizes forged targetPath
    mockClients = [];
    const clickWait2: Array<Promise<unknown>> = [];
    listeners.get("notificationclick")?.({
      notification: {
        close: closeSpy,
        data: { targetPath: "//phish.example/steal" },
      },
      waitUntil: (p: Promise<unknown>) => clickWait2.push(p),
    });
    await Promise.all(clickWait2);
    expect(openWindow).toHaveBeenCalledWith("https://sgi.example.edu/notifications");

    // 6. pushsubscriptionchange notifies open same-origin window clients
    const sameSubMsg = vi.fn();
    mockClients = [{ url: "https://sgi.example.edu/notifications", postMessage: sameSubMsg }];
    const changeWait: Array<Promise<unknown>> = [];
    listeners.get("pushsubscriptionchange")?.({
      waitUntil: (p: Promise<unknown>) => changeWait.push(p),
    });
    await Promise.all(changeWait);
    expect(sameSubMsg).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "SGI_PUSH_SUBSCRIPTION_CHANGED",
        needsForegroundReconciliation: true,
      })
    );
  });

  it("handles browser support, permission states, iOS guidance, offline checks, and deduplicated SW registration", async () => {
    const vapidPub = createTestPublicVapidKey(0x22);
    const envGet = (k: string) => (k === "VITE_VAPID_PUBLIC_KEY" ? vapidPub.base64Url : undefined);

    // Unsupported insecure origin
    const insecure = detectWebPushSupport(
      { isSecureContext: false, serviceWorker: null, hasPushManager: false, notificationPermission: "unsupported" },
      envGet
    );
    expect(insecure.supported).toBe(false);
    expect(insecure.canEnable).toBe(false);
    expect(insecure.reason).toContain("HTTPS");

    // iOS non-standalone Safari hint
    const iosSafari = detectWebPushSupport(
      {
        isSecureContext: true,
        onLine: true,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        standaloneDisplay: false,
        navigatorStandalone: false,
        serviceWorker: null,
        hasPushManager: false,
        notificationPermission: "unsupported",
      },
      envGet
    );
    expect(iosSafari.isIosNonStandalone).toBe(true);
    expect(iosSafari.canEnable).toBe(false);
    expect(iosSafari.reason).toContain("Home Screen");

    // Denied permission & Offline state & missing VAPID key
    const mockSw: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async () => undefined),
      register: vi.fn(async () => ({ active: { scriptURL: "https://sgi.example.edu/sw.js" } })),
    };

    const denied = detectWebPushSupport(
      {
        isSecureContext: true,
        onLine: true,
        serviceWorker: mockSw,
        hasPushManager: true,
        notificationPermission: "denied",
      },
      envGet
    );
    expect(denied.supported).toBe(true);
    expect(denied.canEnable).toBe(false);
    expect(denied.reason).toContain("blocked");

    const offline = detectWebPushSupport(
      {
        isSecureContext: true,
        onLine: false,
        serviceWorker: mockSw,
        hasPushManager: true,
        notificationPermission: "default",
      },
      envGet
    );
    expect(offline.isOnline).toBe(false);
    expect(offline.canEnable).toBe(false);

    const missingVapid = detectWebPushSupport(
      {
        isSecureContext: true,
        onLine: true,
        serviceWorker: mockSw,
        hasPushManager: true,
        notificationPermission: "default",
      },
      () => undefined
    );
    expect(missingVapid.vapidPublicKeyConfigured).toBe(false);
    expect(missingVapid.canEnable).toBe(false);

    // Concurrent registerSgiServiceWorker calls deduplicate cleanly and reuse existing /sw.js
    let regCalls = 0;
    const sharedReg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
    };
    let getRegCalls = 0;
    const dedupSw: ServiceWorkerContainerLike = {
      getRegistration: async () => {
        getRegCalls += 1;
        return regCalls > 0 ? sharedReg : undefined;
      },
      register: async () => {
        regCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return sharedReg;
      },
      ready: Promise.resolve(sharedReg),
    };
    const [r1, r2] = await Promise.all([
      registerSgiServiceWorker({ isSecureContext: true, serviceWorker: dedupSw }),
      registerSgiServiceWorker({ isSecureContext: true, serviceWorker: dedupSw }),
    ]);
    expect(r1).toBe(sharedReg);
    expect(r2).toBe(sharedReg);
    expect(regCalls).toBe(1);
    expect(getRegCalls).toBe(1);

    // Subsequent call finds existing registration and does NOT call register() again
    await registerSgiServiceWorker({ isSecureContext: true, serviceWorker: dedupSw });
    expect(regCalls).toBe(1);

    // Device metadata classification check
    expect(
      detectDeviceMetadata({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
      }).platform
    ).toBe("windows");
    expect(
      detectDeviceMetadata({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      }).platform
    ).toBe("ios");
  });

  it("manages enable/refresh/deactivate lifecycle, recovers from stale foreign-account browser endpoint, cleans up on logout, and validates role push-click navigation", async () => {
    const vapidPub = createTestPublicVapidKey(0x33);
    const oldVapidPub = createTestPublicVapidKey(0x99);
    const envGet = (k: string) => (k === "VITE_VAPID_PUBLIC_KEY" ? vapidPub.base64Url : undefined);

    const activeStudent: MockUserSession = {
      role: "student",
      identifier: "22CSE048",
      name: "Aarav",
      department: "CSE",
      batch: "2022-2026",
      authMode: "supabase",
      userId: "stu-uuid-1",
      accountStatus: "Active",
    };

    const edgeCalls: Array<Record<string, unknown>> = [];
    let forceForeignConflictOnce = false;
    let currentStoredSub = createFakeBrowserSubscription({
      applicationServerKey: oldVapidPub.bytes,
    });

    const mockClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const body = opts?.body ?? {};
          edgeCalls.push(body);
          if (body.operation === "REGISTER") {
            if (forceForeignConflictOnce) {
              forceForeignConflictOnce = false;
              return {
                data: null,
                error: {
                  message: "Edge Function returned non-2xx",
                  context: {
                    json: async () => ({
                      error: "Forbidden: push endpoint is already bound to another account.",
                    }),
                  },
                },
              };
            }
            return {
              data: {
                ok: true,
                operation: "REGISTER",
                subscription: {
                  id: "sub-db-1",
                  device_label: body.deviceLabel ?? "Windows · Chrome",
                  platform: body.platform ?? "windows",
                  endpoint_host: "fcm.googleapis.com",
                  is_active: true,
                  failed_count: 0,
                  expires_at: null,
                  last_delivered_at: null,
                  created_at: "2026-12-08T19:00:00.000Z",
                  updated_at: "2026-12-08T19:00:00.000Z",
                },
              },
              error: null,
            };
          }
          if (body.operation === "LIST") {
            return {
              data: {
                ok: true,
                operation: "LIST",
                subscriptions: [
                  {
                    id: "sub-db-1",
                    device_label: "Windows · Chrome",
                    platform: "windows",
                    endpoint_host: "fcm.googleapis.com",
                    is_active: true,
                    failed_count: 0,
                    expires_at: null,
                    last_delivered_at: null,
                    created_at: "2026-12-08T19:00:00.000Z",
                    updated_at: "2026-12-08T19:00:00.000Z",
                  },
                ],
              },
              error: null,
            };
          }
          if (body.operation === "REFRESH") {
            return {
              data: {
                ok: true,
                operation: "REFRESH",
                subscription: {
                  id: "sub-db-1",
                  device_label: "Windows · Chrome",
                  platform: "windows",
                  endpoint_host: "fcm.googleapis.com",
                  is_active: true,
                  failed_count: 0,
                  expires_at: null,
                  last_delivered_at: null,
                  created_at: "2026-12-08T19:00:00.000Z",
                  updated_at: "2026-12-08T19:00:00.000Z",
                },
              },
              error: null,
            };
          }
          if (body.operation === "DEACTIVATE") {
            return {
              data: {
                ok: true,
                operation: "DEACTIVATE",
                subscription: {
                  id: String(body.subscriptionId ?? "sub-db-1"),
                  device_label: "Windows · Chrome",
                  platform: "windows",
                  endpoint_host: "fcm.googleapis.com",
                  is_active: false,
                  failed_count: 0,
                  expires_at: null,
                  last_delivered_at: null,
                  created_at: "2026-12-08T19:00:00.000Z",
                  updated_at: "2026-12-08T19:05:00.000Z",
                },
              },
              error: null,
            };
          }
          return { data: null, error: { message: "Unknown op" } };
        }),
      },
    } as unknown as SupabaseClient;

    let subscribedKeyPassed: BufferSource | null = null;
    const reg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: {
        getSubscription: async () => currentStoredSub,
        subscribe: async (opts) => {
          subscribedKeyPassed = opts.applicationServerKey;
          currentStoredSub = createFakeBrowserSubscription({
            endpoint: "https://fcm.googleapis.com/fcm/send/stage4-fresh-002",
            applicationServerKey: vapidPub.bytes,
          });
          return currentStoredSub;
        },
      },
    };
    const swContainer: ServiceWorkerContainerLike = {
      getRegistration: async () => reg,
      register: async () => reg,
      ready: Promise.resolve(reg),
    };

    const requestPermissionSpy = vi.fn(async () => "granted" as NotificationPermission);
    const browserEnv: WebPushBrowserEnv = {
      isSecureContext: true,
      onLine: true,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
      serviceWorker: swContainer,
      hasPushManager: true,
      notificationPermission: "default",
      requestNotificationPermission: requestPermissionSpy,
    };

    // 1. Permission NEVER triggered in local_preview mode
    await expect(
      enableWebPushForCurrentDevice({
        client: mockClient,
        session: { ...activeStudent, authMode: "local_preview" },
        browserEnv,
        envGet,
      })
    ).rejects.toThrow(/institutional account/i);
    expect(requestPermissionSpy).not.toHaveBeenCalled();

    // 2. Explicit user action prompts once, replaces mismatched old VAPID key subscription, and registers
    const oldSubRef = currentStoredSub;
    const regOut = await enableWebPushForCurrentDevice({
      client: mockClient,
      session: activeStudent,
      browserEnv,
      envGet,
    });
    expect(requestPermissionSpy).toHaveBeenCalledTimes(1);
    expect(oldSubRef.unsubscribed).toBe(true);
    expect(
      subscribedKeyPassed ? new Uint8Array(subscribedKeyPassed as ArrayBuffer) : null
    ).toEqual(urlBase64ToUint8Array(vapidPub.base64Url));
    expect(regOut.subscription.id).toBe("sub-db-1");
    expect(edgeCalls[0].operation).toBe("REGISTER");

    // 3. Shared browser conflict recovery: if existing endpoint belongs to another account (403), rotates endpoint & succeeds
    forceForeignConflictOnce = true;
    const conflictOut = await enableWebPushForCurrentDevice({
      client: mockClient,
      session: activeStudent,
      browserEnv: { ...browserEnv, notificationPermission: "granted" },
      envGet,
    });
    expect(conflictOut.subscription.id).toBe("sub-db-1");
    expect(edgeCalls.filter((c) => c.operation === "REGISTER")).toHaveLength(3);

    // 4. LIST & REFRESH & DEACTIVATE by id/current device
    const listed = await listUserPushSubscriptions({ client: mockClient });
    expect(listed).toHaveLength(1);
    expect(listed[0].endpoint_host).toBe("fcm.googleapis.com");

    const refreshed = await refreshCurrentDevicePushSubscription({
      client: mockClient,
      session: activeStudent,
      browserEnv: { ...browserEnv, notificationPermission: "granted" },
      envGet,
    });
    expect(refreshed?.id).toBe("sub-db-1");

    const byId = await deactivatePushSubscriptionById({
      client: mockClient,
      subscriptionId: "sub-other-99",
    });
    expect(byId?.is_active).toBe(false);

    // 5. Logout cleanup sends direct DEACTIVATE with captured Bearer token AND unsubscribes browser locally
    currentStoredSub.unsubscribed = false;
    const directDeactivateCalls: Array<{ url: string; authHeader: string | null; body: string }> = [];
    const logoutCleanup = await cleanupPushOnSignOut({
      capturedAccessToken: "jwt-user-a-token",
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers);
        directDeactivateCalls.push({
          url: String(url),
          authHeader: headers.get("Authorization"),
          body: String(init?.body ?? ""),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
      browserEnv: { ...browserEnv, notificationPermission: "granted" },
    });
    expect(logoutCleanup.deactivatedRemotely).toBe(true);
    expect(logoutCleanup.unsubscribedLocally).toBe(true);
    expect(currentStoredSub.unsubscribed).toBe(true);
    expect(directDeactivateCalls).toHaveLength(1);
    expect(directDeactivateCalls[0].authHeader).toBe("Bearer jwt-user-a-token");
    expect(directDeactivateCalls[0].url).toBe(
      "https://sgi-proj.supabase.co/functions/v1/push-subscriptions"
    );

    // Even if offline during logout, local unsubscribe still runs cleanly without throwing
    currentStoredSub = createFakeBrowserSubscription();
    const offlineCleanup = await cleanupPushOnSignOut({
      capturedAccessToken: "jwt-user-a-token",
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      browserEnv: { ...browserEnv, onLine: false, notificationPermission: "granted" },
    });
    expect(offlineCleanup.deactivatedRemotely).toBe(false);
    expect(offlineCleanup.unsubscribedLocally).toBe(true);

    // 6. Disable current device deactivates server row cleanly
    currentStoredSub = createFakeBrowserSubscription();
    const disabled = await disableWebPushForCurrentDevice({
      client: mockClient,
      browserEnv: { ...browserEnv, notificationPermission: "granted" },
    });
    expect(disabled?.is_active).toBe(false);
    expect(currentStoredSub.unsubscribed).toBe(true);

    // 7. Role-aware notification click path validation & encoded traversal prevention
    expect(validateInternalNotificationTargetPath("/admin/settings", "student")).toBe("/notifications");
    expect(validateInternalNotificationTargetPath("/%2e%2e/admin/settings", "student")).toBe("/notifications");
    expect(validateInternalNotificationTargetPath("/dashboard/%2e%2e/admin/settings", "student")).toBe("/notifications");
    expect(validateInternalNotificationTargetPath("/academics/semester/4", "student")).toBe("/academics/semester/4");
    expect(validateInternalNotificationTargetPath("/mentor/approvals", "mentor")).toBe("/mentor/approvals");
    expect(validateInternalNotificationTargetPath("/admin/audit-logs", "admin")).toBe("/admin/audit-logs");
  });

  it("prevents delayed logout from signing out a subsequent login and uses only User A's captured token", async () => {
    const subA = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-a-dev-01",
    });
    const reg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: {
        getSubscription: async () => subA,
        subscribe: async () => subA,
      },
    };
    const swContainer: ServiceWorkerContainerLike = {
      getRegistration: async () => reg,
      register: async () => reg,
      ready: Promise.resolve(reg),
    };

    let currentSessionUser: string | null = "user-a";
    let currentToken: string | null = "jwt-user-a";
    let signOutCallCount = 0;

    const sharedClient = {
      auth: {
        signOut: vi.fn(async () => {
          signOutCallCount += 1;
          currentSessionUser = null;
          currentToken = null;
          return { error: null };
        }),
        getSession: vi.fn(async () => ({
          data: {
            session: currentToken ? { access_token: currentToken, user: { id: currentSessionUser } } : null,
          },
          error: null,
        })),
      },
    } as unknown as SupabaseClient;

    let releaseDeactivateFetch!: (resp: Response) => void;
    let markFetchEntered!: () => void;
    const deactivateFetchEntered = new Promise<void>((resolveEntered) => {
      markFetchEntered = resolveEntered;
    });
    const seenAuthHeaders: Array<string | null> = [];
    const runSignOutA = createRaceSafeSignOutRunner({
      getClient: () => sharedClient,
      getCapturedAccessToken: () => currentToken,
      clearCapturedAccessToken: () => {
        currentToken = null;
      },
      clearReactSession: () => {
        currentSessionUser = null;
      },
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      browserEnv: {
        isSecureContext: true,
        onLine: true,
        serviceWorker: swContainer,
        hasPushManager: true,
        notificationPermission: "granted",
      },
      fetchImpl: async (_url, init) => {
        seenAuthHeaders.push(new Headers(init?.headers).get("Authorization"));
        markFetchEntered();
        return new Promise<Response>((resolveResp) => {
          releaseDeactivateFetch = resolveResp;
        });
      },
    });

    const logoutPromiseA = runSignOutA();
    await deactivateFetchEntered;

    // Immediately after User A logs out locally (while DEACTIVATE HTTP is still in flight),
    // User B signs in through the same shared Supabase client.
    expect(signOutCallCount).toBe(1);
    expect(currentSessionUser).toBeNull();
    currentSessionUser = "user-b";
    currentToken = "jwt-user-b";

    // Now resolve User A's slow remote DEACTIVATE after User B is authenticated
    releaseDeactivateFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const cleanupOutcome = await logoutPromiseA;

    expect(cleanupOutcome.deactivatedRemotely).toBe(true);
    expect(cleanupOutcome.unsubscribedLocally).toBe(true);
    // Must NEVER call signOut() after async cleanup and must NEVER use User B's token!
    expect(signOutCallCount).toBe(1);
    expect(currentSessionUser).toBe("user-b");
    expect(currentToken).toBe("jwt-user-b");
    expect(seenAuthHeaders).toEqual(["Bearer jwt-user-a"]);

    // Also verify timeout/rejection during User A cleanup leaves User B authenticated & never claims remote success
    currentSessionUser = "user-a";
    currentToken = "jwt-user-a-2";
    signOutCallCount = 0;
    const subA2 = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-a-dev-02",
    });
    const reg2: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: { getSubscription: async () => subA2, subscribe: async () => subA2 },
    };
    const runSignOutFail = createRaceSafeSignOutRunner({
      getClient: () => sharedClient,
      getCapturedAccessToken: () => currentToken,
      clearCapturedAccessToken: () => {
        currentToken = null;
      },
      clearReactSession: () => {
        currentSessionUser = null;
      },
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      timeoutMs: 250,
      browserEnv: {
        isSecureContext: true,
        onLine: true,
        serviceWorker: { getRegistration: async () => reg2, register: async () => reg2 },
        hasPushManager: true,
        notificationPermission: "granted",
      },
      fetchImpl: async () => {
        throw new Error("Network failure during logout cleanup");
      },
    });
    const failPromise = runSignOutFail();
    currentSessionUser = "user-b";
    currentToken = "jwt-user-b-2";
    const failOutcome = await failPromise;
    expect(failOutcome.deactivatedRemotely).toBe(false);
    expect(failOutcome.unsubscribedLocally).toBe(true);
    expect(signOutCallCount).toBe(1);
    expect(currentSessionUser).toBe("user-b");
    expect(currentToken).toBe("jwt-user-b-2");
  });

  it("handles AuthenticatedRoute cold hydration, PushNavigationBridge messages, encoded SW paths, SW subscriptionchange renewal, foreground reconciliation, online recovery, and account opt-in mismatch notice", async () => {
    // 1. AuthenticatedRoute waits during cold authLoading === true, renders /notifications when session hydrates, and redirects to /login when hydration finishes without session
    const renderRoute = (authState: { session: MockUserSession | null; authLoading: boolean }) =>
      renderToStaticMarkup(
        React.createElement(
          MockAuthContext.Provider,
          {
            value: {
              session: authState.session,
              authLoading: authState.authLoading,
              previewAuthEnabled: true,
              signInWithCredentials: async () => {
                throw new Error("unused");
              },
              signInMock: () => {
                throw new Error("unused");
              },
              updateSessionProfile: () => undefined,
              changePassword: async () => "unused",
              signOutMock: () => undefined,
            },
          },
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/notifications"] },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: "/login",
                element: React.createElement("div", null, "LOGIN_SCREEN"),
              }),
              React.createElement(Route, {
                path: "/notifications",
                element: React.createElement(AuthenticatedRoute, {
                  element: React.createElement("div", null, "NOTIFICATIONS_SCREEN"),
                }),
              })
            )
          )
        )
      );

    expect(renderRoute({ session: null, authLoading: true })).toContain(
      "Verifying institutional session..."
    );
    expect(renderRoute({ session: null, authLoading: true })).not.toContain("LOGIN_SCREEN");

    const activeStudent: MockUserSession = {
      role: "student",
      identifier: "22CSE048",
      name: "Aarav",
      department: "CSE",
      batch: "2022-2026",
      authMode: "supabase",
      userId: "stu-uuid-1",
      accountStatus: "Active",
    };
    expect(renderRoute({ session: activeStudent, authLoading: false })).toContain(
      "NOTIFICATIONS_SCREEN"
    );
    const unauthRendered = renderRoute({ session: null, authLoading: false });
    expect(unauthRendered).not.toContain("NOTIFICATIONS_SCREEN");
    expect(unauthRendered).not.toContain("Verifying institutional session...");
    expect(resolveAuthenticatedRouteDecision({ session: null, authLoading: true })).toBe("loading");
    expect(resolveAuthenticatedRouteDecision({ session: activeStudent, authLoading: false })).toBe(
      "allow"
    );
    expect(resolveAuthenticatedRouteDecision({ session: null, authLoading: false })).toBe(
      "redirect_login"
    );
    expect(
      resolveAuthenticatedRouteDecision({
        session: { authMode: "local_preview" },
        authLoading: false,
        previewAuthEnabled: false,
      })
    ).toBe("redirect_login");

    // 2. PushNavigationBridge handler tests
    const navCalls: string[] = [];
    const readCalls: string[] = [];
    expect(
      handlePushNavigationMessage({
        eventData: { type: "SGI_PUSH_NAVIGATE", targetPath: "/academics", notificationId: "n-1" },
        authLoading: true,
        session: null,
        resolveTargetPath: (p) => validateInternalNotificationTargetPath(p, "student"),
        markRead: async (id) => {
          readCalls.push(id);
          return true;
        },
        navigate: (to) => navCalls.push(to),
      })
    ).toBe(false);

    handlePushNavigationMessage({
      eventData: { type: "SGI_PUSH_NAVIGATE", targetPath: "/academics", notificationId: "n-1" },
      authLoading: false,
      session: null,
      resolveTargetPath: (p) => validateInternalNotificationTargetPath(p, "student"),
      markRead: async (id) => {
        readCalls.push(id);
        return true;
      },
      navigate: (to) => navCalls.push(to),
    });
    expect(navCalls).toEqual(["/login"]);

    handlePushNavigationMessage({
      eventData: {
        type: "SGI_PUSH_NAVIGATE",
        targetPath: "/admin/settings",
        notificationId: "n-2",
      },
      authLoading: false,
      session: activeStudent,
      resolveTargetPath: (p) => validateInternalNotificationTargetPath(p, "student"),
      markRead: async (id) => {
        readCalls.push(id);
        return true;
      },
      navigate: (to) => navCalls.push(to),
    });
    expect(navCalls).toEqual(["/login", "/notifications"]);
    expect(readCalls).toEqual(["n-2"]);

    // 3. Invalid VITE_VAPID_PUBLIC_KEY & permission denial/dismissal reject before subscribe
    const reqPermDenied = vi.fn(async () => "denied" as NotificationPermission);
    const reqPermDefault = vi.fn(async () => "default" as NotificationPermission);
    const subscribeSpy = vi.fn();
    const dummySw: ServiceWorkerContainerLike = {
      getRegistration: async () => ({
        active: { scriptURL: "https://sgi.example.edu/sw.js" },
        pushManager: { getSubscription: async () => null, subscribe: subscribeSpy },
      }),
      register: vi.fn(),
    };
    const validVapid = createTestPublicVapidKey(0x55);

    await expect(
      enableWebPushForCurrentDevice({
        client: {} as SupabaseClient,
        session: activeStudent,
        browserEnv: {
          isSecureContext: true,
          onLine: true,
          serviceWorker: dummySw,
          hasPushManager: true,
          notificationPermission: "default",
          requestNotificationPermission: reqPermDenied,
        },
        envGet: () => "invalid-short-vapid",
      })
    ).rejects.toThrow(/VITE_VAPID_PUBLIC_KEY is invalid/i);
    expect(reqPermDenied).not.toHaveBeenCalled();

    await expect(
      enableWebPushForCurrentDevice({
        client: {} as SupabaseClient,
        session: activeStudent,
        browserEnv: {
          isSecureContext: true,
          onLine: true,
          serviceWorker: dummySw,
          hasPushManager: true,
          notificationPermission: "default",
          requestNotificationPermission: reqPermDenied,
        },
        envGet: () => validVapid.base64Url,
      })
    ).rejects.toThrow(/blocked/i);
    await expect(
      enableWebPushForCurrentDevice({
        client: {} as SupabaseClient,
        session: activeStudent,
        browserEnv: {
          isSecureContext: true,
          onLine: true,
          serviceWorker: dummySw,
          hasPushManager: true,
          notificationPermission: "default",
          requestNotificationPermission: reqPermDefault,
        },
        envGet: () => validVapid.base64Url,
      })
    ).rejects.toThrow(/dismissed/i);
    expect(subscribeSpy).not.toHaveBeenCalled();

    // 4. public/sw.js encoded traversal protection & pushsubscriptionchange renewal without newSubscription
    const swCode = fs.readFileSync(path.join(ROOT_DIR, "public/sw.js"), "utf8");
    const listeners = new Map<string, (ev: any) => void>();
    const showNotification = vi.fn(async () => undefined);
    const swSubscribeCalls: Array<unknown> = [];
    const clientMsgSpy = vi.fn();
    new Function("self", swCode)({
      location: new URL("https://sgi.example.edu/sw.js"),
      clients: {
        matchAll: async () => [{ url: "https://sgi.example.edu/dashboard", postMessage: clientMsgSpy }],
      },
      registration: {
        showNotification,
        pushManager: {
          subscribe: async (opts: unknown) => {
            swSubscribeCalls.push(opts);
            return { endpoint: "https://fcm.googleapis.com/fcm/send/sw-renewed-01" };
          },
        },
      },
      addEventListener: (type: string, fn: (ev: any) => void) => listeners.set(type, fn),
    });

    const swPushWaits: Array<Promise<unknown>> = [];
    listeners.get("push")?.({
      data: {
        json: () => ({
          title: "Traversal Probe",
          body: "Should fallback safely",
          targetPath: "/%2e%2e/admin/settings",
        }),
      },
      waitUntil: (p: Promise<unknown>) => swPushWaits.push(p),
    });
    await Promise.all(swPushWaits);
    expect(showNotification).toHaveBeenCalledWith(
      "Traversal Probe",
      expect.objectContaining({
        data: expect.objectContaining({ targetPath: "/notifications" }),
      })
    );

    const swSubWaits: Array<Promise<unknown>> = [];
    listeners.get("pushsubscriptionchange")?.({
      newSubscription: null,
      oldSubscription: {
        options: { applicationServerKey: validVapid.bytes },
      },
      waitUntil: (p: Promise<unknown>) => swSubWaits.push(p),
    });
    await Promise.all(swSubWaits);
    expect(swSubscribeCalls).toHaveLength(1);
    expect(clientMsgSpy).toHaveBeenCalledWith({
      type: "SGI_PUSH_SUBSCRIPTION_CHANGED",
      renewedInSw: true,
      needsForegroundReconciliation: true,
    });

    // 5. Coordinator tests: foreground startup silent REFRESH pinning exact ID across same-vendor devices,
    //    REFRESH null/error stale clearing, and offline LIST failure -> online auto-recovery
    expect(
      matchCurrentDeviceSubscriptionId({
        devices: [
          {
            id: "dev-chrome-home",
            device_label: "Windows · Chrome",
            platform: "windows",
            endpoint_host: "fcm.googleapis.com",
            is_active: true,
            failed_count: 0,
            expires_at: null,
            last_delivered_at: null,
            created_at: "2026-12-08T10:00:00.000Z",
            updated_at: "2026-12-08T10:00:00.000Z",
          },
          {
            id: "dev-chrome-lab",
            device_label: "Windows · Chrome",
            platform: "windows",
            endpoint_host: "fcm.googleapis.com",
            is_active: true,
            failed_count: 0,
            expires_at: null,
            last_delivered_at: null,
            created_at: "2026-12-08T11:00:00.000Z",
            updated_at: "2026-12-08T11:00:00.000Z",
          },
        ],
        prevSubscriptionId: null,
        browserEndpointHost: "fcm.googleapis.com",
        deviceMeta: { platform: "windows", deviceLabel: "Windows · Chrome" },
      })
    ).toBeNull();

    let isOnline = true;
    let listShouldFail = false;
    let refreshMode: "ok" | "null" | "throw" = "ok";
    let coordBrowserSub: PushManagerSubscriptionLike | null = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/lab-pc-endpoint",
    });

    const coordReg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: {
        getSubscription: async () => coordBrowserSub,
        subscribe: async () => coordBrowserSub!,
      },
    };
    const coordEnv = (): WebPushBrowserEnv => ({
      isSecureContext: true,
      onLine: isOnline,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
      serviceWorker: { getRegistration: async () => coordReg, register: async () => coordReg },
      hasPushManager: true,
      notificationPermission: "granted",
      requestNotificationPermission: vi.fn(async () => {
        throw new Error("Permission must NEVER be requested automatically during reconciliation");
      }),
    });

    let listCallCount = 0;
    const coordClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            listCallCount += 1;
            if (listShouldFail) {
              return { data: null, error: { message: "Offline network failure" } };
            }
            return {
              data: {
                ok: true,
                subscriptions: [
                  {
                    id: "dev-chrome-home",
                    device_label: "Windows · Chrome",
                    platform: "windows",
                    endpoint_host: "fcm.googleapis.com",
                    is_active: true,
                    failed_count: 0,
                    expires_at: null,
                    last_delivered_at: null,
                    created_at: "2026-12-08T10:00:00.000Z",
                    updated_at: "2026-12-08T10:00:00.000Z",
                  },
                  {
                    id: "dev-chrome-lab",
                    device_label: "Windows · Chrome",
                    platform: "windows",
                    endpoint_host: "fcm.googleapis.com",
                    is_active: true,
                    failed_count: 0,
                    expires_at: null,
                    last_delivered_at: null,
                    created_at: "2026-12-08T11:00:00.000Z",
                    updated_at: "2026-12-08T11:00:00.000Z",
                  },
                ],
              },
              error: null,
            };
          }
          if (op === "REFRESH") {
            if (refreshMode === "throw") {
              return { data: null, error: { message: "Backend unavailable during REFRESH" } };
            }
            return {
              data: {
                ok: true,
                subscription: {
                  id: "dev-chrome-lab",
                  device_label: "Windows · Chrome",
                  platform: "windows",
                  endpoint_host: "fcm.googleapis.com",
                  is_active: true,
                  failed_count: 0,
                  expires_at: null,
                  last_delivered_at: null,
                  created_at: "2026-12-08T11:00:00.000Z",
                  updated_at: "2026-12-08T11:00:00.000Z",
                },
              },
              error: null,
            };
          }
          return { data: {}, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const coord = createPushDeviceSyncCoordinator({
      getBrowserEnv: coordEnv,
      envGet: () => validVapid.base64Url,
    });
    await coord.setSession({ session: activeStudent, client: coordClient, pushEnabled: true });
    // Ambiguous 2 same-vendor devices before REFRESH -> null
    expect(coord.getState().currentDeviceSubscriptionId).toBeNull();
    // Startup reconciliation pins exact backend UUID `dev-chrome-lab` silently via REFRESH
    await coord.onPreferencesReady({ pushEnabled: true });
    expect(coord.getState().currentDeviceSubscriptionId).toBe("dev-chrome-lab");

    // Failed REFRESH sets error & marks needsForegroundReconciliation, never faking healthy state
    refreshMode = "throw";
    await coord.onServiceWorkerSubscriptionChanged({ pushEnabled: true });
    expect(coord.getState().error).toContain("Backend unavailable");
    expect(coord.getState().needsForegroundReconciliation).toBe(true);
    expect(coord.getState().currentDeviceSubscriptionId).toBeNull();

    // Null browser subscription clears stale local device state cleanly
    refreshMode = "ok";
    coordBrowserSub = null;
    await coord.onServiceWorkerSubscriptionChanged({ pushEnabled: true });
    expect(coord.getState().hasBrowserPushSubscription).toBe(false);
    expect(coord.getState().currentDeviceSubscriptionId).toBeNull();

    // Offline LIST error surfaces error cleanly while preserving last-known device list,
    // and recovers automatically upon returning online
    listShouldFail = true;
    await coord.refreshDevices();
    expect(coord.getState().error).toContain("Offline network failure");
    expect(coord.getState().devices).toHaveLength(2);

    listShouldFail = false;
    isOnline = true;
    listCallCount = 0;
    await Promise.all([coord.onNetworkChange({ pushEnabled: true }), coord.refreshDevices()]);
    expect(listCallCount).toBe(1);
    expect(coord.getState().error).toBeNull();
    expect(coord.getState().devices).toHaveLength(2);

    // 6. NotificationsPage renders explicit preference-mismatch notice when device active but pushEnabled = false
    const mismatchHtml = renderToStaticMarkup(
      React.createElement(
        MockAuthContext.Provider,
        {
          value: {
            session: activeStudent,
            authLoading: false,
            previewAuthEnabled: true,
            signInWithCredentials: async () => activeStudent,
            signInMock: () => activeStudent,
            updateSessionProfile: () => undefined,
            changePassword: async () => "",
            signOutMock: () => undefined,
          },
        },
        React.createElement(
          NotificationContext.Provider,
          {
            value: {
              items: [],
              totalCount: 0,
              unreadCount: 0,
              hasMore: false,
              loading: false,
              loadingMore: false,
              error: null,
              actionError: null,
              realtimeStatus: "connected",
              isLiveBackendActive: true,
              preferences: {
                pushEnabled: false,
                websiteSoundEnabled: false,
                pushCategories: {},
                updatedAt: null,
                hasPersistedRow: true,
              },
              preferencesLoading: false,
              preferencesSaving: false,
              preferencesError: null,
              refresh: async () => undefined,
              loadMore: async () => undefined,
              markRead: async () => true,
              markAllRead: async () => true,
              savePreferences: async () => true,
              clearActionError: () => undefined,
              resolveTargetPath: (p) => validateInternalNotificationTargetPath(p, "student"),
              pushSupport: detectWebPushSupport(coordEnv(), () => validVapid.base64Url),
              pushDevices: coord.getState().devices,
              pushDevicesLoading: false,
              pushActionBusy: false,
              pushError: null,
              pushStatusMessage: null,
              currentDeviceRegistered: true,
              currentDeviceSubscriptionId: "dev-chrome-lab",
              refreshPushDevices: async () => undefined,
              enableThisDevicePush: async () => true,
              disableThisDevicePush: async () => true,
              deactivateDeviceSubscription: async () => true,
              clearPushFeedback: () => undefined,
            },
          },
          React.createElement(
            ThemeProvider,
            null,
            React.createElement(
              MemoryRouter,
              { initialEntries: ["/notifications"] },
              React.createElement(NotificationsPage, { defaultTab: "preferences" })
            )
          )
        )
      )
    );
    expect(mismatchHtml).toContain("Account Opt-In is disabled in your saved preferences");
  });

  it("coordinates startup preferences vs pending LIST readiness without skipping REFRESH or silently reactivating remotely removed devices", async () => {
    const validVapid = createTestPublicVapidKey(0x66);
    const activeStudent: MockUserSession = {
      role: "student",
      identifier: "22CSE048",
      name: "Aarav",
      department: "CSE",
      batch: "2022-2026",
      authMode: "supabase",
      userId: "stu-uuid-1",
      accountStatus: "Active",
    };

    const browserSub = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/startup-order-01",
    });
    const reg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: {
        getSubscription: async () => browserSub,
        subscribe: async () => browserSub,
      },
    };
    const permSpy = vi.fn(async () => {
      throw new Error("Reconciliation must never prompt permission");
    });
    const envFn = (): WebPushBrowserEnv => ({
      isSecureContext: true,
      onLine: true,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
      serviceWorker: { getRegistration: async () => reg, register: async () => reg },
      hasPushManager: true,
      notificationPermission: "granted",
      requestNotificationPermission: permSpy,
    });

    const activeRow = {
      id: "dev-active-1",
      device_label: "Windows · Chrome",
      platform: "windows",
      endpoint_host: "fcm.googleapis.com",
      is_active: true,
      failed_count: 0,
      expires_at: null,
      last_delivered_at: null,
      created_at: "2026-12-08T10:00:00.000Z",
      updated_at: "2026-12-08T10:00:00.000Z",
    };

    // Case A: Preferences resolve while initial LIST is still pending -> must wait, then run 1 silent REFRESH
    let listDeferred = createDeferred<{ data: unknown; error: unknown }>();
    let refreshCount = 0;
    let registerCount = 0;
    const orderClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            return listDeferred.promise;
          }
          if (op === "REFRESH") {
            refreshCount += 1;
            return { data: { ok: true, subscription: activeRow }, error: null };
          }
          if (op === "REGISTER") {
            registerCount += 1;
            return { data: { ok: true, subscription: activeRow }, error: null };
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const coordA = createPushDeviceSyncCoordinator({
      getBrowserEnv: envFn,
      envGet: () => validVapid.base64Url,
    });
    const sessionPromise = coordA.setSession({
      session: activeStudent,
      client: orderClient,
      pushEnabled: true,
    });
    await coordA.onPreferencesReady({ pushEnabled: true });
    expect(refreshCount).toBe(0);
    expect(registerCount).toBe(0);

    // Resolve first LIST with active row + make subsequent refreshDevices LIST calls resolve cleanly
    const pendingFirstList = listDeferred;
    listDeferred = createDeferred<{ data: unknown; error: unknown }>();
    listDeferred.resolve({ data: { ok: true, subscriptions: [activeRow] }, error: null });
    pendingFirstList.resolve({ data: { ok: true, subscriptions: [activeRow] }, error: null });
    await sessionPromise;

    expect(refreshCount).toBe(1);
    expect(registerCount).toBe(0);
    expect(coordA.getState().currentDeviceSubscriptionId).toBe("dev-active-1");

    // Repeated onPreferencesReady in same generation is idempotent
    await coordA.onPreferencesReady({ pushEnabled: true });
    expect(refreshCount).toBe(1);
    expect(permSpy).not.toHaveBeenCalled();

    // Case B: Empty LIST (device deleted remotely) while browser subscription still exists -> NO REFRESH or REGISTER
    refreshCount = 0;
    registerCount = 0;
    let remoteSubscriptions: Array<typeof activeRow> = [];
    const removedClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            return { data: { ok: true, subscriptions: remoteSubscriptions }, error: null };
          }
          if (op === "REFRESH") {
            refreshCount += 1;
            return { data: { ok: true, subscription: activeRow }, error: null };
          }
          if (op === "REGISTER") {
            registerCount += 1;
            const reactivated = { ...activeRow, id: "sub-reenabled-1" };
            remoteSubscriptions = [reactivated];
            return { data: { ok: true, subscription: reactivated }, error: null };
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const coordB = createPushDeviceSyncCoordinator({
      getBrowserEnv: envFn,
      envGet: () => validVapid.base64Url,
    });
    await coordB.setSession({ session: activeStudent, client: removedClient, pushEnabled: true });
    await coordB.onPreferencesReady({ pushEnabled: true });
    expect(refreshCount).toBe(0);
    expect(registerCount).toBe(0);
    expect(coordB.getState().currentDeviceSubscriptionId).toBeNull();

    // Explicit user action can still deliberately reactivate via REGISTER
    const explicitEnabled = await coordB.enableThisDevicePush();
    expect(explicitEnabled).toBe(true);
    expect(registerCount).toBe(1);
    expect(coordB.getState().currentDeviceSubscriptionId).toBe("sub-reenabled-1");

    // Case C: Initial LIST failure does NOT consume startup opportunity; retry LIST reconciles once
    let shouldFailList = true;
    refreshCount = 0;
    registerCount = 0;
    const retryClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            if (shouldFailList) {
              return { data: null, error: { message: "Temporary 503 during startup LIST" } };
            }
            return { data: { ok: true, subscriptions: [activeRow] }, error: null };
          }
          if (op === "REFRESH") {
            refreshCount += 1;
            return { data: { ok: true, subscription: activeRow }, error: null };
          }
          if (op === "REGISTER") {
            registerCount += 1;
            return { data: { ok: true, subscription: activeRow }, error: null };
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const coordC = createPushDeviceSyncCoordinator({
      getBrowserEnv: envFn,
      envGet: () => validVapid.base64Url,
    });
    await coordC.setSession({ session: activeStudent, client: retryClient, pushEnabled: true });
    await coordC.onPreferencesReady({ pushEnabled: true });
    expect(coordC.getState().error).toContain("Temporary 503");
    expect(refreshCount).toBe(0);
    expect(registerCount).toBe(0);

    shouldFailList = false;
    await coordC.onNetworkChange({ pushEnabled: true });
    expect(coordC.getState().error).toBeNull();
    expect(refreshCount).toBe(1);
    expect(registerCount).toBe(0);
    expect(coordC.getState().currentDeviceSubscriptionId).toBe("dev-active-1");
  });

  it("isolates User A captured subscription from User B replacement subscription, handles hung timeout/lookup failures, and prevents stale callbacks after dispose or account switch", async () => {
    // 1. User A logout with captured subA while delayed DEACTIVATE runs and User B creates subB
    const subA = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-a-sub-01",
    });
    const subAUnsubSpy = vi.spyOn(subA, "unsubscribe");
    const subB = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-b-sub-02",
    });
    const subBUnsubSpy = vi.spyOn(subB, "unsubscribe");

    let activeBrowserSub: PushManagerSubscriptionLike = subA;
    let activeUser: string | null = "user-a";
    let activeToken: string | null = "jwt-user-a-isolate";
    let capturedSubForLogout: PushManagerSubscriptionLike | null | undefined = subA;
    let signOutCount = 0;

    const sharedClient = {
      auth: {
        signOut: vi.fn(async () => {
          signOutCount += 1;
          return { error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const deactivateStarted = createDeferred<void>();
    const deactivateRelease = createDeferred<Response>();
    const observedRequests: Array<{ auth: string | null; endpoint: string }> = [];

    const runSignOutA = createRaceSafeSignOutRunner({
      getClient: () => sharedClient,
      getCapturedAccessToken: () => activeToken,
      clearCapturedAccessToken: () => {
        activeToken = null;
      },
      getCapturedSubscription: () => capturedSubForLogout,
      clearCapturedSubscription: () => {
        capturedSubForLogout = null;
      },
      advanceAuthEpoch: advancePushAuthTransitionEpoch,
      clearReactSession: () => {
        activeUser = null;
      },
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      browserEnv: { isSecureContext: true, onLine: true },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { endpoint?: string };
        observedRequests.push({
          auth: new Headers(init?.headers).get("Authorization"),
          endpoint: String(body.endpoint ?? ""),
        });
        deactivateStarted.resolve();
        return deactivateRelease.promise;
      },
    });

    const logoutPromise = runSignOutA();
    await deactivateStarted.promise;

    // During User A's in-flight DEACTIVATE, User B logs in and creates subB
    expect(signOutCount).toBe(1);
    advancePushAuthTransitionEpoch();
    activeUser = "user-b";
    activeToken = "jwt-user-b-active";
    activeBrowserSub = subB;

    deactivateRelease.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const outcomeA = await logoutPromise;

    expect(outcomeA).toEqual({ deactivatedRemotely: true, unsubscribedLocally: true });
    expect(subAUnsubSpy).toHaveBeenCalledTimes(1);
    expect(subA.unsubscribed).toBe(true);
    expect(subBUnsubSpy).not.toHaveBeenCalled();
    expect(subB.unsubscribed).toBe(false);
    expect(activeUser).toBe("user-b");
    expect(activeToken).toBe("jwt-user-b-active");
    expect(signOutCount).toBe(1);
    expect(observedRequests).toEqual([
      {
        auth: "Bearer jwt-user-a-isolate",
        endpoint: "https://fcm.googleapis.com/fcm/send/user-a-sub-01",
      },
    ]);

    // 2. Async fallback lookup guards against mid-lookup auth transition to User B
    const lookupBarrier = createDeferred<ServiceWorkerRegistrationLike>();
    const startEpoch = advancePushAuthTransitionEpoch();
    const fallbackFetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    const fallbackLogoutPromise = cleanupPushOnSignOut({
      capturedAccessToken: "jwt-user-a-fallback",
      logoutAuthEpoch: startEpoch,
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      fetchImpl: fallbackFetchSpy,
      browserEnv: {
        isSecureContext: true,
        onLine: true,
        serviceWorker: {
          getRegistration: () => lookupBarrier.promise,
          register: async () => lookupBarrier.promise,
        },
      },
    });
    // User B begins authenticating and replaces browser subscription before lookup returns
    advancePushAuthTransitionEpoch();
    lookupBarrier.resolve({
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: {
        getSubscription: async () => activeBrowserSub,
        subscribe: async () => activeBrowserSub,
      },
    });
    const fallbackRes = await fallbackLogoutPromise;
    expect(fallbackRes).toEqual({ deactivatedRemotely: false, unsubscribedLocally: false });
    expect(subBUnsubSpy).not.toHaveBeenCalled();
    expect(fallbackFetchSpy).not.toHaveBeenCalled();

    // 3. Hung DEACTIVATE timeout & AbortSignal cancellation (deterministic via fake timers)
    const subTimeout = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-a-timeout",
    });
    let signalAborted = false;
    vi.useFakeTimers();
    try {
      const hungPromise = cleanupPushOnSignOut({
        capturedAccessToken: "jwt-user-a-timeout",
        capturedSubscription: subTimeout,
        supabaseUrl: "https://sgi-proj.supabase.co",
        publishableKey: "sb_publishable_test_key",
        timeoutMs: 120,
        browserEnv: { isSecureContext: true, onLine: true },
        fetchImpl: (_url, init) =>
          new Promise<Response>(() => {
            init?.signal?.addEventListener("abort", () => {
              signalAborted = true;
            });
          }),
      });
      await vi.advanceTimersByTimeAsync(150);
      const hungRes = await hungPromise;
      expect(signalAborted).toBe(true);
      expect(hungRes).toEqual({ deactivatedRemotely: false, unsubscribedLocally: true });
    } finally {
      vi.useRealTimers();
    }

    // 4. Rejected DEACTIVATE, subscription lookup failure, and repeated logout cleanup do not throw or leak
    const subReject = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/user-a-reject",
    });
    const rejectRes = await cleanupPushOnSignOut({
      capturedAccessToken: "jwt-user-a-reject",
      capturedSubscription: subReject,
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      browserEnv: { isSecureContext: true, onLine: true },
      fetchImpl: () => Promise.reject(new Error("Rejected DEACTIVATE")),
    });
    expect(rejectRes).toEqual({ deactivatedRemotely: false, unsubscribedLocally: true });
    expect(subReject.unsubscribed).toBe(true);

    const failingSw: ServiceWorkerContainerLike = {
      getRegistration: async () => {
        throw new Error("IndexedDB locked");
      },
      register: vi.fn(),
    };
    const lookupFailRes = await cleanupPushOnSignOut({
      capturedAccessToken: "jwt-user-a-fail",
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      browserEnv: { isSecureContext: true, onLine: true, serviceWorker: failingSw },
    });
    expect(lookupFailRes).toEqual({ deactivatedRemotely: false, unsubscribedLocally: false });

    const repeatFetchSpy = vi.fn();
    const repeatRes = await cleanupPushOnSignOut({
      capturedAccessToken: null,
      capturedSubscription: null,
      supabaseUrl: "https://sgi-proj.supabase.co",
      publishableKey: "sb_publishable_test_key",
      browserEnv: { isSecureContext: true, onLine: true },
      fetchImpl: repeatFetchSpy,
    });
    expect(repeatRes).toEqual({ deactivatedRemotely: false, unsubscribedLocally: false });
    expect(repeatFetchSpy).not.toHaveBeenCalled();

    // 5. Coordinator disposal & account switch isolation under pending LIST / REFRESH / online events
    const validVapid = createTestPublicVapidKey(0x77);
    const userA: MockUserSession = {
      role: "student",
      identifier: "22CSE048",
      name: "User A",
      department: "CSE",
      batch: "2022-2026",
      authMode: "supabase",
      userId: "user-a-uuid",
      accountStatus: "Active",
    };
    const userB: MockUserSession = {
      ...userA,
      identifier: "22CSE099",
      name: "User B",
      userId: "user-b-uuid",
    };
    const userADevice = {
      id: "user-a-dev",
      device_label: "Windows · Chrome",
      platform: "windows",
      endpoint_host: "fcm.googleapis.com",
      is_active: true,
      failed_count: 0,
      expires_at: null,
      last_delivered_at: null,
      created_at: "2026-12-08T10:00:00.000Z",
      updated_at: "2026-12-08T10:00:00.000Z",
    };
    const userBDevice = {
      ...userADevice,
      id: "user-b-dev",
    };

    const isoSub = createFakeBrowserSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/iso-dev",
    });
    const isoReg: ServiceWorkerRegistrationLike = {
      active: { scriptURL: "https://sgi.example.edu/sw.js" },
      pushManager: { getSubscription: async () => isoSub, subscribe: async () => isoSub },
    };
    const isoEnv = (): WebPushBrowserEnv => ({
      isSecureContext: true,
      onLine: true,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
      serviceWorker: { getRegistration: async () => isoReg, register: async () => isoReg },
      hasPushManager: true,
      notificationPermission: "granted",
    });

    const staleListDeferred = createDeferred<{ data: unknown; error: unknown }>();
    const staleRefreshDeferred = createDeferred<{ data: unknown; error: unknown }>();
    let staleInvokesAfterDispose = 0;
    const staleClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") return staleListDeferred.promise;
          if (op === "REFRESH") return staleRefreshDeferred.promise;
          staleInvokesAfterDispose += 1;
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    // 5a. dispose() while LIST is pending, and zero network calls after dispose
    const coordDisposeList = createPushDeviceSyncCoordinator({
      getBrowserEnv: isoEnv,
      envGet: () => validVapid.base64Url,
    });
    const pendingSetSession = coordDisposeList.setSession({
      session: userA,
      client: staleClient,
      pushEnabled: true,
    });
    coordDisposeList.dispose();
    staleListDeferred.resolve({ data: { ok: true, subscriptions: [userADevice] }, error: null });
    await pendingSetSession;
    expect(coordDisposeList.getState().devices).toEqual([]);
    expect(coordDisposeList.getState().currentDeviceSubscriptionId).toBeNull();

    const invokeCountAtDispose = (staleClient.functions.invoke as ReturnType<typeof vi.fn>).mock.calls.length;
    await coordDisposeList.refreshDevices();
    await coordDisposeList.onNetworkChange({ pushEnabled: true });
    await coordDisposeList.onPreferencesReady({ pushEnabled: true });
    await coordDisposeList.onServiceWorkerSubscriptionChanged({ pushEnabled: true });
    expect((staleClient.functions.invoke as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      invokeCountAtDispose
    );
    expect(staleInvokesAfterDispose).toBe(0);

    // 5a-ii. dispose() while REFRESH is pending drops stale completion and triggers zero follow-up LIST
    const pendingRefreshOnlyDeferred = createDeferred<{ data: unknown; error: unknown }>();
    let refreshOnlyListCalls = 0;
    const refreshOnlyClient = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          if (opts?.body?.operation === "LIST") {
            refreshOnlyListCalls += 1;
            return { data: { ok: true, subscriptions: [userADevice] }, error: null };
          }
          if (opts?.body?.operation === "REFRESH") {
            return pendingRefreshOnlyDeferred.promise;
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;
    const coordDisposeRefresh = createPushDeviceSyncCoordinator({
      getBrowserEnv: isoEnv,
      envGet: () => validVapid.base64Url,
    });
    await coordDisposeRefresh.setSession({
      session: userA,
      client: refreshOnlyClient,
      pushEnabled: true,
    });
    const pendingRefreshOnDispose = coordDisposeRefresh.onPreferencesReady({ pushEnabled: true });
    const listsBeforeDispose = refreshOnlyListCalls;
    coordDisposeRefresh.dispose();
    pendingRefreshOnlyDeferred.resolve({
      data: { ok: true, subscription: userADevice },
      error: null,
    });
    await pendingRefreshOnDispose;
    expect(coordDisposeRefresh.getState().devices).toEqual([]);
    expect(coordDisposeRefresh.getState().currentDeviceSubscriptionId).toBeNull();
    expect(refreshOnlyListCalls).toBe(listsBeforeDispose);

    // 5a-iii. Online listener cleanup prevents stale callbacks after disposal
    const onlineListeners = new Set<() => void>();
    const listenerTarget = {
      addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === "online" && typeof cb === "function") onlineListeners.add(cb as () => void);
      },
      removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === "online" && typeof cb === "function") onlineListeners.delete(cb as () => void);
      },
    };
    const callbackSpy = vi.fn();
    const detachListeners = attachNetworkRecoveryListeners({
      target: listenerTarget as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
      onNetworkChange: callbackSpy,
    });
    for (const fn of onlineListeners) fn();
    expect(callbackSpy).toHaveBeenCalledTimes(1);
    detachListeners();
    expect(onlineListeners.size).toBe(0);
    for (const fn of onlineListeners) fn();
    expect(callbackSpy).toHaveBeenCalledTimes(1);

    // 5b. User A switches to User B while User A's online LIST & REFRESH are pending
    const listADeferred = createDeferred<{ data: unknown; error: unknown }>();
    const refreshADeferred = createDeferred<{ data: unknown; error: unknown }>();
    let clientACall = 0;
    const clientA = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            clientACall += 1;
            if (clientACall === 1) {
              return { data: { ok: true, subscriptions: [userADevice] }, error: null };
            }
            return listADeferred.promise;
          }
          if (op === "REFRESH") {
            return refreshADeferred.promise;
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const clientB = {
      functions: {
        invoke: vi.fn(async (_fn: string, opts?: { body?: Record<string, unknown> }) => {
          const op = opts?.body?.operation;
          if (op === "LIST") {
            return { data: { ok: true, subscriptions: [userBDevice] }, error: null };
          }
          if (op === "REFRESH") {
            return { data: { ok: true, subscription: userBDevice }, error: null };
          }
          return { data: null, error: null };
        }),
      },
    } as unknown as SupabaseClient;

    const coordSwitch = createPushDeviceSyncCoordinator({
      getBrowserEnv: isoEnv,
      envGet: () => validVapid.base64Url,
    });
    await coordSwitch.setSession({ session: userA, client: clientA, pushEnabled: true });
    const pendingOnlineA = coordSwitch.onNetworkChange({ pushEnabled: true });
    const pendingSwA = coordSwitch.onServiceWorkerSubscriptionChanged({ pushEnabled: true });

    // Switch to User B BEFORE User A's online LIST / REFRESH resolve
    await coordSwitch.setSession({ session: userB, client: clientB, pushEnabled: true });
    await coordSwitch.onPreferencesReady({ pushEnabled: true });
    expect(coordSwitch.getState().devices).toEqual([userBDevice]);
    expect(coordSwitch.getState().currentDeviceSubscriptionId).toBe("user-b-dev");

    // Stale User A error & stale REFRESH completion arrive late -> must NOT overwrite User B
    listADeferred.reject(new Error("Stale User A online error"));
    refreshADeferred.resolve({ data: { ok: true, subscription: userADevice }, error: null });
    await Promise.all([pendingOnlineA, pendingSwA]);

    expect(coordSwitch.getState().devices).toEqual([userBDevice]);
    expect(coordSwitch.getState().currentDeviceSubscriptionId).toBe("user-b-dev");
    expect(coordSwitch.getState().error).toBeNull();

    // 5c. setSession(null) while online refresh is pending clears and isolates state
    const pendingNullList = createDeferred<{ data: unknown; error: unknown }>();
    let clientBCalls = 0;
    const clientBSlow = {
      functions: {
        invoke: vi.fn(async () => {
          clientBCalls += 1;
          if (clientBCalls === 1) {
            return { data: { ok: true, subscriptions: [userBDevice] }, error: null };
          }
          return pendingNullList.promise;
        }),
      },
    } as unknown as SupabaseClient;

    const coordNull = createPushDeviceSyncCoordinator({
      getBrowserEnv: isoEnv,
      envGet: () => validVapid.base64Url,
    });
    await coordNull.setSession({ session: userB, client: clientBSlow, pushEnabled: true });
    const onlineBeforeLogout = coordNull.onNetworkChange({ pushEnabled: true });
    await coordNull.setSession({ session: null, client: null });
    pendingNullList.resolve({ data: { ok: true, subscriptions: [userBDevice] }, error: null });
    await onlineBeforeLogout;
    expect(coordNull.getState().devices).toEqual([]);
    expect(coordNull.getState().currentDeviceSubscriptionId).toBeNull();
  });
});
