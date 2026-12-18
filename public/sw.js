/*
 * SGI 2.0 — Stage 4 Web Push Service Worker (/sw.js)
 *
 * Security & privacy invariants:
 *  - Handles Web Push payloads strictly using validated SGI internal route patterns.
 *  - Never trusts external URLs, protocol-relative paths, or arbitrary origins on click.
 *  - Never stores authentication tokens, Supabase keys, or private push material.
 *  - Never intercepts arbitrary HTTP requests or caches authenticated API responses.
 */

const SGI_FALLBACK_ROUTE = "/notifications";
const SGI_DEFAULT_ICON = "/assets/branding/sgi_icon.png";
const SGI_DEFAULT_BADGE = "/assets/branding/sgi_badge.png";
const SGI_VALID_ROUTE_PATTERNS = [
  /^\/notifications$/,
  /^\/legal$/,
  /^\/dashboard$/,
  /^\/academics$/,
  /^\/academics\/semester\/[1-8]$/,
  /^\/sgi-growth$/,
  /^\/attendance$/,
  /^\/achievements$/,
  /^\/sap$/,
  /^\/leap$/,
  /^\/calendar$/,
  /^\/announcements$/,
  /^\/reports$/,
  /^\/about$/,
  /^\/contact$/,
  /^\/profile$/,
  /^\/mentor\/(dashboard|students|approvals|attendance|coding-profiles|sap|leap|calendar|announcements|profile|about|contact)$/,
  /^\/admin\/(dashboard|users|academics|attendance|coding-profiles|sap|leap|announcements|reports|audit-logs|settings|profile)$/,
];

function sanitizeSwText(raw, maxLen, fallback) {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 3))}...`;
}

function validateSgiPushTargetPath(rawPath) {
  const candidate = String(rawPath ?? "").trim();
  if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return SGI_FALLBACK_ROUTE;
  }
  const rawPathname = candidate.split(/[?#]/)[0] || "";
  if (
    candidate.includes("\\") ||
    candidate.includes("..") ||
    /%2e|%5c|%00/i.test(rawPathname) ||
    /[\u0000-\u001F\u007F]/.test(candidate)
  ) {
    return SGI_FALLBACK_ROUTE;
  }

  let decodedPathname = "";
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    return SGI_FALLBACK_ROUTE;
  }
  if (
    !decodedPathname.startsWith("/") ||
    decodedPathname.startsWith("//") ||
    decodedPathname.includes("\\") ||
    decodedPathname.includes("..") ||
    /[\u0000-\u001F\u007F]/.test(decodedPathname)
  ) {
    return SGI_FALLBACK_ROUTE;
  }

  let parsed;
  try {
    parsed = new URL(candidate, "https://sgi.internal");
  } catch {
    return SGI_FALLBACK_ROUTE;
  }
  if (parsed.origin !== "https://sgi.internal") {
    return SGI_FALLBACK_ROUTE;
  }

  const normalizedRawPathname = rawPathname.replace(/\/+$/, "") || "/";
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  if (normalizedRawPathname !== pathname || !SGI_VALID_ROUTE_PATTERNS.some((re) => re.test(pathname))) {
    return SGI_FALLBACK_ROUTE;
  }
  return `${pathname}${parsed.search}${parsed.hash}`;
}

function parsePushEventPayload(pushEvent) {
  const fallback = {
    title: "SGI Notification",
    body: "You have a new institutional update in SGI.",
    category: "Notification",
    notificationId: "",
    targetPath: SGI_FALLBACK_ROUTE,
    timestamp: Date.now(),
  };

  if (!pushEvent || !pushEvent.data) {
    return fallback;
  }

  let rawObj = null;
  try {
    rawObj = pushEvent.data.json();
  } catch {
    // Some test runners/browsers provide text() cleanly even if json() fails
    try {
      const txt = typeof pushEvent.data.text === "function" ? pushEvent.data.text() : "";
      if (txt) {
        const parsedText = JSON.parse(txt);
        if (parsedText && typeof parsedText === "object" && !Array.isArray(parsedText)) {
          rawObj = parsedText;
        }
      }
    } catch {
      return fallback;
    }
  }

  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return fallback;
  }

  const parsedTime = rawObj.timestamp ? Date.parse(String(rawObj.timestamp)) : NaN;
  return {
    title: sanitizeSwText(rawObj.title, 120, fallback.title),
    body: sanitizeSwText(rawObj.body, 400, fallback.body),
    category: sanitizeSwText(rawObj.category, 64, fallback.category),
    notificationId: sanitizeSwText(rawObj.notificationId, 80, ""),
    targetPath: validateSgiPushTargetPath(rawObj.targetPath),
    timestamp: Number.isNaN(parsedTime) ? Date.now() : parsedTime,
  };
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  const payload = parsePushEventPayload(event);
  const tag = payload.notificationId
    ? `sgi-notif-${payload.notificationId}`
    : "sgi-notification";

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: SGI_DEFAULT_ICON,
      badge: SGI_DEFAULT_BADGE,
      tag,
      renotify: false,
      timestamp: payload.timestamp,
      data: {
        targetPath: payload.targetPath,
        notificationId: payload.notificationId,
        category: payload.category,
      },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification?.close();

  const data = (event.notification && event.notification.data) || {};
  const safeTargetPath = validateSgiPushTargetPath(data.targetPath);
  const safeNotificationId = sanitizeSwText(data.notificationId, 80, "");

  let targetHref = `${self.location.origin}${SGI_FALLBACK_ROUTE}`;
  try {
    const resolved = new URL(safeTargetPath, self.location.origin);
    if (resolved.origin === self.location.origin) {
      targetHref = resolved.href;
    }
  } catch {
    // Keep same-origin fallback route
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        const sameOriginClients = clientList.filter((client) => {
          try {
            return new URL(client.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });

        for (const client of sameOriginClients) {
          if (typeof client.focus === "function") {
            await client.focus();
            if (typeof client.postMessage === "function") {
              client.postMessage({
                type: "SGI_PUSH_NAVIGATE",
                targetPath: safeTargetPath,
                notificationId: safeNotificationId,
              });
              return client;
            }
            if (typeof client.navigate === "function") {
              return client.navigate(targetHref);
            }
            return client;
          }
        }

        if (typeof self.clients.openWindow === "function") {
          return self.clients.openWindow(targetHref);
        }
        return undefined;
      })
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  const handleSubscriptionChange = async () => {
    let renewedInSw = Boolean(event && event.newSubscription);

    // Attempt local PushManager renewal inside the Service Worker when `event.newSubscription`
    // is missing and the browser provides `oldSubscription.options.applicationServerKey`.
    // Never stores authentication tokens inside the Service Worker.
    if (
      !renewedInSw &&
      event &&
      event.oldSubscription &&
      event.oldSubscription.options &&
      event.oldSubscription.options.applicationServerKey &&
      self.registration &&
      self.registration.pushManager &&
      typeof self.registration.pushManager.subscribe === "function"
    ) {
      try {
        const resubscribed = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: event.oldSubscription.options.applicationServerKey,
        });
        renewedInSw = Boolean(resubscribed && resubscribed.endpoint);
      } catch {
        renewedInSw = false;
      }
    }

    const clientList = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    for (const client of clientList) {
      try {
        if (
          new URL(client.url).origin === self.location.origin &&
          typeof client.postMessage === "function"
        ) {
          client.postMessage({
            type: "SGI_PUSH_SUBSCRIPTION_CHANGED",
            renewedInSw,
            needsForegroundReconciliation: true,
          });
        }
      } catch {
        // Ignore cross-origin or unreachable window clients
      }
    }
  };

  if (typeof event.waitUntil === "function") {
    event.waitUntil(handleSubscriptionChange());
  }
});
