import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  jsonResponse as sharedJsonResponse,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  type PushDnsResolver,
  validatePushEndpointUrl,
  validateSubscriberKeyMaterialAsync,
  verifyPushEndpointNetworkSafety,
} from "../_shared/webPush.ts";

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

const SAFE_SELECT_COLUMNS =
  "id, user_id, endpoint, device_label, platform, is_active, failed_count, expires_at, last_delivered_at, created_at, updated_at";

function extractEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "unknown";
  }
}

function sanitizeSubscriptionRow(row: Record<string, unknown>): SanitizedPushSubscriptionSummary {
  return {
    id: String(row.id),
    device_label: row.device_label ? String(row.device_label) : null,
    platform: row.platform ? String(row.platform) : null,
    endpoint_host: extractEndpointHost(String(row.endpoint ?? "")),
    is_active: Boolean(row.is_active),
    failed_count: Number(row.failed_count ?? 0),
    expires_at: row.expires_at ? String(row.expires_at) : null,
    last_delivered_at: row.last_delivered_at ? String(row.last_delivered_at) : null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function sanitizeOptionalText(value: unknown, maxLen: number): string | null {
  const cleaned = cleanHeaderText(value).slice(0, maxLen).trim();
  return cleaned || null;
}

function parseOptionalExpiresAt(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { ok: true, value: null };
  }
  const ms = Date.parse(String(raw));
  if (Number.isNaN(ms)) {
    return { ok: false, error: "expiresAt must be a valid ISO timestamp when provided." };
  }
  return { ok: true, value: new Date(ms).toISOString() };
}

function isUniqueConstraintError(err: unknown): boolean {
  const e = (err ?? {}) as { code?: string | null; message?: string | null };
  if (String(e.code ?? "").trim() === "23505") return true;
  return String(e.message ?? "").toLowerCase().includes("duplicate key value");
}

function assertNoSpoofedUserId(
  body: Record<string, unknown>,
  callerId: string,
  req: Request,
  allowedOriginsRaw?: string
): Response | null {
  const supplied = body.user_id ?? body.userId;
  if (supplied !== undefined && supplied !== null && String(supplied).trim() !== "" && String(supplied).trim() !== callerId) {
    return sharedJsonResponse(
      { error: "Forbidden: cannot manage push subscriptions for another user." },
      403,
      req,
      allowedOriginsRaw
    );
  }
  return null;
}

export async function handlePushSubscriptions(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    nowIso?: string;
    envGet?: (key: string) => string | undefined;
    allowedHostPatterns?: readonly string[];
    resolveDns?: PushDnsResolver;
    allowedOrigins?: string;
  }
): Promise<Response> {
  const allowedOriginsRaw =
    deps.allowedOrigins ?? deps.envGet?.("SGI_ALLOWED_ORIGINS");
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const jsonResponse = createReqJsonResponder(req, allowedOriginsRaw);

  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use GET or POST." }, 405);
  }

  const auth = await requireActiveUser(req, deps.adminClient, allowedOriginsRaw);
  if (!auth.ok) return auth.response;

  const callerId = auth.profile.id;
  const nowIso = deps.nowIso ?? new Date().toISOString();

  try {
    let body: Record<string, unknown> = {};
    if (req.method === "POST") {
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Invalid JSON request body." }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ error: "Request body must be a JSON object." }, 400);
      }
      const spoofResp = assertNoSpoofedUserId(body, callerId, req, allowedOriginsRaw);
      if (spoofResp) return spoofResp;
    }

    const operation =
      req.method === "GET"
        ? "LIST"
        : cleanHeaderText(body.operation || "REGISTER").toUpperCase();

    if (operation === "LIST") {
      const { data, error } = await deps.adminClient
        .from("push_subscriptions")
        .select(SAFE_SELECT_COLUMNS)
        .eq("user_id", callerId)
        .eq("is_active", true)
        .order("updated_at", { ascending: false });

      if (error) {
        return jsonResponse({ error: (error as { message?: string }).message ?? "Unable to list subscriptions." }, 500);
      }

      const items = Array.isArray(data)
        ? data.map((row) => sanitizeSubscriptionRow(row as Record<string, unknown>))
        : [];
      return jsonResponse({ ok: true, operation: "LIST", subscriptions: items }, 200);
    }

    if (operation === "REGISTER") {
      const subObj =
        body.subscription && typeof body.subscription === "object" && !Array.isArray(body.subscription)
          ? (body.subscription as Record<string, unknown>)
          : body;
      const keysObj =
        subObj.keys && typeof subObj.keys === "object" && !Array.isArray(subObj.keys)
          ? (subObj.keys as Record<string, unknown>)
          : subObj;

      const endpointRes = validatePushEndpointUrl(subObj.endpoint, {
        envGet: deps.envGet,
        allowedHostPatterns: deps.allowedHostPatterns,
      });
      if (!endpointRes.valid) {
        return jsonResponse({ error: endpointRes.error }, 400);
      }

      const dnsRes = await verifyPushEndpointNetworkSafety(endpointRes.hostname, {
        resolveDns: deps.resolveDns,
        envGet: deps.envGet,
        allowedHostPatterns: deps.allowedHostPatterns,
      });
      if (!dnsRes.safe) {
        return jsonResponse({ error: dnsRes.error }, 400);
      }

      const keysRes = await validateSubscriberKeyMaterialAsync(
        keysObj.p256dh ?? body.p256dh,
        keysObj.auth ?? body.auth
      );
      if (!keysRes.valid) {
        return jsonResponse({ error: keysRes.error }, 400);
      }

      const expRes = parseOptionalExpiresAt(body.expiresAt ?? subObj.expirationTime);
      if (!expRes.ok) {
        return jsonResponse({ error: expRes.error }, 400);
      }

      const deviceLabel = sanitizeOptionalText(body.deviceLabel ?? body.device_label, 80);
      const platform = sanitizeOptionalText(body.platform, 40);
      const userAgent = sanitizeOptionalText(body.userAgent ?? body.user_agent, 200);

      const { data: existing, error: lookupErr } = await deps.adminClient
        .from("push_subscriptions")
        .select(SAFE_SELECT_COLUMNS)
        .eq("endpoint", endpointRes.endpoint)
        .maybeSingle();

      if (lookupErr) {
        return jsonResponse(
          { error: (lookupErr as { message?: string }).message ?? "Unable to inspect push subscription." },
          500
        );
      }

      if (existing) {
        if (existing.user_id !== callerId) {
          return jsonResponse(
            { error: "Forbidden: push endpoint is already bound to another account." },
            403
          );
        }

        const { data: updated, error: updateErr } = await deps.adminClient
          .from("push_subscriptions")
          .update({
            p256dh: keysRes.p256dh,
            auth: keysRes.auth,
            device_label: deviceLabel ?? existing.device_label ?? null,
            platform: platform ?? existing.platform ?? null,
            user_agent: userAgent,
            is_active: true,
            failed_count: 0,
            expires_at: expRes.value,
            updated_at: nowIso,
          })
          .eq("id", existing.id)
          .eq("user_id", callerId)
          .select(SAFE_SELECT_COLUMNS)
          .single();

        if (updateErr || !updated) {
          return jsonResponse(
            { error: (updateErr as { message?: string } | null)?.message ?? "Unable to update push subscription." },
            500
          );
        }

        return jsonResponse(
          {
            ok: true,
            operation: "REGISTER",
            created: false,
            subscription: sanitizeSubscriptionRow(updated as Record<string, unknown>),
          },
          200
        );
      }

      const { data: inserted, error: insertErr } = await deps.adminClient
        .from("push_subscriptions")
        .insert({
          user_id: callerId,
          endpoint: endpointRes.endpoint,
          p256dh: keysRes.p256dh,
          auth: keysRes.auth,
          device_label: deviceLabel,
          platform,
          user_agent: userAgent,
          is_active: true,
          failed_count: 0,
          expires_at: expRes.value,
          updated_at: nowIso,
        })
        .select(SAFE_SELECT_COLUMNS)
        .single();

      if (insertErr) {
        if (isUniqueConstraintError(insertErr)) {
          const { data: raced } = await deps.adminClient
            .from("push_subscriptions")
            .select(SAFE_SELECT_COLUMNS)
            .eq("endpoint", endpointRes.endpoint)
            .maybeSingle();

          if (raced && raced.user_id !== callerId) {
            return jsonResponse(
              { error: "Forbidden: push endpoint is already bound to another account." },
              403
            );
          }
          if (raced && raced.user_id === callerId) {
            const { data: updatedRace, error: raceUpdateErr } = await deps.adminClient
              .from("push_subscriptions")
              .update({
                p256dh: keysRes.p256dh,
                auth: keysRes.auth,
                device_label: deviceLabel ?? raced.device_label ?? null,
                platform: platform ?? raced.platform ?? null,
                user_agent: userAgent,
                is_active: true,
                failed_count: 0,
                expires_at: expRes.value,
                updated_at: nowIso,
              })
              .eq("id", raced.id)
              .eq("user_id", callerId)
              .select(SAFE_SELECT_COLUMNS)
              .single();

            if (!raceUpdateErr && updatedRace) {
              return jsonResponse(
                {
                  ok: true,
                  operation: "REGISTER",
                  created: false,
                  subscription: sanitizeSubscriptionRow(updatedRace as Record<string, unknown>),
                },
                200
              );
            }
          }
        }
        return jsonResponse(
          { error: (insertErr as { message?: string }).message ?? "Unable to register push subscription." },
          500
        );
      }

      return jsonResponse(
        {
          ok: true,
          operation: "REGISTER",
          created: true,
          subscription: sanitizeSubscriptionRow(inserted as Record<string, unknown>),
        },
        201
      );
    }

    if (operation === "REFRESH") {
      const subscriptionId = sanitizeOptionalText(body.subscriptionId ?? body.id, 64);
      const subObj =
        body.subscription && typeof body.subscription === "object" && !Array.isArray(body.subscription)
          ? (body.subscription as Record<string, unknown>)
          : body;
      const keysObj =
        subObj.keys && typeof subObj.keys === "object" && !Array.isArray(subObj.keys)
          ? (subObj.keys as Record<string, unknown>)
          : subObj;

      if (!subscriptionId && !subObj.endpoint) {
        return jsonResponse({ error: "subscriptionId or endpoint is required for REFRESH." }, 400);
      }

      const keysRes = await validateSubscriberKeyMaterialAsync(
        keysObj.p256dh ?? body.p256dh,
        keysObj.auth ?? body.auth
      );
      if (!keysRes.valid) {
        return jsonResponse({ error: keysRes.error }, 400);
      }

      const expRes = parseOptionalExpiresAt(body.expiresAt ?? subObj.expirationTime);
      if (!expRes.ok) {
        return jsonResponse({ error: expRes.error }, 400);
      }

      let lookupEndpoint: string | null = null;
      if (subObj.endpoint !== undefined && subObj.endpoint !== null && String(subObj.endpoint).trim() !== "") {
        const endpointRes = validatePushEndpointUrl(subObj.endpoint, {
          envGet: deps.envGet,
          allowedHostPatterns: deps.allowedHostPatterns,
        });
        if (!endpointRes.valid) {
          return jsonResponse({ error: endpointRes.error }, 400);
        }
        const dnsRes = await verifyPushEndpointNetworkSafety(endpointRes.hostname, {
          resolveDns: deps.resolveDns,
          envGet: deps.envGet,
          allowedHostPatterns: deps.allowedHostPatterns,
        });
        if (!dnsRes.safe) {
          return jsonResponse({ error: dnsRes.error }, 400);
        }
        lookupEndpoint = endpointRes.endpoint;
      }

      const query = deps.adminClient.from("push_subscriptions").select(SAFE_SELECT_COLUMNS);
      const { data: target, error: targetErr } = subscriptionId
        ? await query.eq("id", subscriptionId).maybeSingle()
        : await query.eq("endpoint", lookupEndpoint!).maybeSingle();

      if (targetErr) {
        return jsonResponse(
          { error: (targetErr as { message?: string }).message ?? "Unable to query push subscription." },
          500
        );
      }
      if (!target) {
        return jsonResponse({ error: "Push subscription not found." }, 404);
      }
      if (target.user_id !== callerId) {
        return jsonResponse(
          { error: "Forbidden: cannot refresh another user's push subscription." },
          403
        );
      }

      if (lookupEndpoint && lookupEndpoint !== target.endpoint) {
        const { data: collision } = await deps.adminClient
          .from("push_subscriptions")
          .select("id, user_id")
          .eq("endpoint", lookupEndpoint)
          .maybeSingle();

        if (collision && collision.user_id !== callerId) {
          return jsonResponse(
            { error: "Forbidden: target endpoint belongs to another account." },
            403
          );
        }
      }

      const { data: updated, error: updateErr } = await deps.adminClient
        .from("push_subscriptions")
        .update({
          ...(lookupEndpoint ? { endpoint: lookupEndpoint } : {}),
          p256dh: keysRes.p256dh,
          auth: keysRes.auth,
          device_label: sanitizeOptionalText(body.deviceLabel ?? body.device_label, 80) ?? target.device_label ?? null,
          platform: sanitizeOptionalText(body.platform, 40) ?? target.platform ?? null,
          user_agent: sanitizeOptionalText(body.userAgent ?? body.user_agent, 200),
          is_active: true,
          failed_count: 0,
          expires_at: expRes.value,
          updated_at: nowIso,
        })
        .eq("id", target.id)
        .eq("user_id", callerId)
        .select(SAFE_SELECT_COLUMNS)
        .single();

      if (updateErr || !updated) {
        const msg = (updateErr as { message?: string } | null)?.message ?? "Unable to refresh push subscription.";
        const isConflict =
          (updateErr as { code?: string } | null)?.code === "23505" ||
          /duplicate|unique/i.test(msg);
        return jsonResponse(
          {
            error: isConflict
              ? "Conflict: target push endpoint is already registered."
              : msg,
          },
          isConflict ? 409 : 500
        );
      }

      return jsonResponse(
        {
          ok: true,
          operation: "REFRESH",
          subscription: sanitizeSubscriptionRow(updated as Record<string, unknown>),
        },
        200
      );
    }

    if (operation === "DEACTIVATE") {
      const subscriptionId = sanitizeOptionalText(body.subscriptionId ?? body.id, 64);
      const rawEndpoint = sanitizeOptionalText(body.endpoint, 2048);

      if (!subscriptionId && !rawEndpoint) {
        return jsonResponse({ error: "subscriptionId or endpoint is required for DEACTIVATE." }, 400);
      }

      // Limitation: endpoint-based DEACTIVATE strictly enforces validatePushEndpointUrl() allowlist
      // and SSRF rules; any hypothetical legacy non-allowlisted row must be deactivated by subscriptionId.
      let canonicalEndpoint: string | null = null;
      if (!subscriptionId && rawEndpoint) {
        const endpointRes = validatePushEndpointUrl(rawEndpoint, {
          envGet: deps.envGet,
          allowedHostPatterns: deps.allowedHostPatterns,
        });
        if (!endpointRes.valid) {
          return jsonResponse({ error: endpointRes.error }, 400);
        }
        canonicalEndpoint = endpointRes.endpoint;
      }

      const query = deps.adminClient.from("push_subscriptions").select(SAFE_SELECT_COLUMNS);
      const { data: target, error: targetErr } = subscriptionId
        ? await query.eq("id", subscriptionId).maybeSingle()
        : await query.eq("endpoint", canonicalEndpoint!).maybeSingle();

      if (targetErr) {
        return jsonResponse(
          { error: (targetErr as { message?: string }).message ?? "Unable to query push subscription." },
          500
        );
      }
      if (!target) {
        return jsonResponse({ error: "Push subscription not found." }, 404);
      }
      if (target.user_id !== callerId) {
        return jsonResponse(
          { error: "Forbidden: cannot deactivate another user's push subscription." },
          403
        );
      }

      const { data: updated, error: deactErr } = await deps.adminClient
        .from("push_subscriptions")
        .update({
          is_active: false,
          updated_at: nowIso,
        })
        .eq("id", target.id)
        .eq("user_id", callerId)
        .select(SAFE_SELECT_COLUMNS)
        .single();

      if (deactErr || !updated) {
        return jsonResponse(
          { error: (deactErr as { message?: string } | null)?.message ?? "Unable to deactivate push subscription." },
          500
        );
      }

      return jsonResponse(
        {
          ok: true,
          operation: "DEACTIVATE",
          subscription: sanitizeSubscriptionRow(updated as Record<string, unknown>),
        },
        200
      );
    }

    return jsonResponse({ error: `Unsupported operation: ${operation}` }, 400);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Push subscription operation failed." },
      500
    );
  }
}
