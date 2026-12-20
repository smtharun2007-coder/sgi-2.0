import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createAdaptiveSupabaseStorage,
  getAuthPersistencePreference,
  setAuthPersistencePreference,
} from "@/lib/authPersistence";

export {
  createAdaptiveSupabaseStorage,
  getAuthPersistencePreference,
  setAuthPersistencePreference,
};

const rawEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

export const SUPABASE_URL = (rawEnv.VITE_SUPABASE_URL ?? "").trim();
export const SUPABASE_PUBLISHABLE_KEY = (
  rawEnv.VITE_SUPABASE_PUBLISHABLE_KEY ??
  rawEnv.VITE_SUPABASE_ANON_KEY ??
  ""
).trim();

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

/**
 * Preview/demo authentication is strictly restricted to development builds (`import.meta.env.DEV`).
 * Production builds (`vite build`) always disable local preview auth and demo buttons.
 */
export function isPreviewAuthEnabled(
  devFlag: boolean = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
): boolean {
  return devFlag === true;
}

let clientSingleton: SupabaseClient | null = null;

/**
 * Returns the shared Supabase client configured strictly with the public URL and publishable/anon key.
 * Never embeds or accepts a service_role or sb_secret key in browser code.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!clientSingleton) {
    clientSingleton = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
        storage: createAdaptiveSupabaseStorage(),
      },
    });
  }
  return clientSingleton;
}

export interface SupabaseConnectivityReport {
  configured: boolean;
  url: string | null;
  authReachable: boolean;
  apiReachable: boolean;
  schemaReady: boolean;
  authenticatedSession: boolean;
  authenticatedProfileReady: boolean;
  errorCode?: string | null;
  message: string;
}

function isMissingSchemaError(code?: string | null, message?: string | null): boolean {
  const msg = String(message || "").toLowerCase();
  return (
    code === "PGRST205" ||
    code === "PGRST202" ||
    code === "42P01" ||
    code === "42883" ||
    msg.includes("could not find the table") ||
    msg.includes("could not find the function") ||
    msg.includes("schema cache") ||
    msg.includes("does not exist")
  );
}

function isNetworkOrServerError(status?: number | null, message?: string | null): boolean {
  const msg = String(message || "").toLowerCase();
  return (
    (typeof status === "number" && (status === 0 || status >= 500)) ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("fetcherror") ||
    msg.includes("timeout")
  );
}

/**
 * Safely probes Supabase Auth reachability and—only when authenticated—runs
 * `check_sgi_schema_health` RPC plus the signed-in user's own `public.profiles`
 * RLS lookup. Logged-out probes never call anonymous schema RPCs or query `profiles`.
 */
export async function checkSupabaseConnectivity(
  clientOverride?: SupabaseClient | null
): Promise<SupabaseConnectivityReport> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  if (!client) {
    return {
      configured: false,
      url: null,
      authReachable: false,
      apiReachable: false,
      schemaReady: false,
      authenticatedSession: false,
      authenticatedProfileReady: false,
      message: "Supabase URL or publishable key is not configured.",
    };
  }

  try {
    const authRes = await client.auth.getSession();
    const authReachable = !authRes.error;
    const authUserId = authRes.data?.session?.user?.id ?? null;
    const authenticatedSession = Boolean(authUserId);

    if (authRes.error) {
      return {
        configured: true,
        url: SUPABASE_URL || null,
        authReachable: false,
        apiReachable: false,
        schemaReady: false,
        authenticatedSession: false,
        authenticatedProfileReady: false,
        errorCode: authRes.error.name ?? null,
        message: "Unable to verify Supabase Auth session state.",
      };
    }

    if (!authenticatedSession) {
      return {
        configured: true,
        url: SUPABASE_URL || null,
        authReachable,
        apiReachable: authReachable,
        schemaReady: false,
        authenticatedSession: false,
        authenticatedProfileReady: false,
        message: "Supabase Auth reachable (sign in to verify database schema and profile access).",
      };
    }

    // Authenticated-only schema probe via SECURITY INVOKER RPC (no anon schema disclosure)
    const rpcRes = await client.rpc("check_sgi_schema_health");

    if (rpcRes.error) {
      const code = rpcRes.error.code ?? null;
      const missingSchema = isMissingSchemaError(code, rpcRes.error.message);
      const netOrServer = isNetworkOrServerError(rpcRes.status, rpcRes.error.message);
      const permDenied = code === "42501" || rpcRes.status === 401 || rpcRes.status === 403;

      if (missingSchema) {
        return {
          configured: true,
          url: SUPABASE_URL || null,
          authReachable,
          apiReachable: true,
          schemaReady: false,
          authenticatedSession,
          authenticatedProfileReady: false,
          errorCode: code,
          message:
            "Connected to Supabase Auth/API, but required SGI 2.0 PostgreSQL schema/RPC migrations have not been applied yet.",
        };
      }

      if (permDenied) {
        return {
          configured: true,
          url: SUPABASE_URL || null,
          authReachable,
          apiReachable: true,
          schemaReady: true,
          authenticatedSession,
          authenticatedProfileReady: false,
          errorCode: code ?? String(rpcRes.status ?? ""),
          message:
            "Connected to Supabase API, but the current session lacks permission for schema verification.",
        };
      }

      return {
        configured: true,
        url: SUPABASE_URL || null,
        authReachable,
        apiReachable: !netOrServer,
        schemaReady: false,
        authenticatedSession,
        authenticatedProfileReady: false,
        errorCode: code ?? (rpcRes.status ? String(rpcRes.status) : null),
        message: netOrServer
          ? "Unable to reach Supabase API server. Check network or service availability."
          : "Supabase schema check returned an unexpected API error.",
      };
    }

    const healthOk = (rpcRes.data as { ok?: boolean } | null)?.ok !== false;
    if (!healthOk) {
      return {
        configured: true,
        url: SUPABASE_URL || null,
        authReachable,
        apiReachable: true,
        schemaReady: false,
        authenticatedSession: true,
        authenticatedProfileReady: false,
        errorCode: "INCOMPLETE_SCHEMA",
        message: "Authenticated, but one or more required SGI 2.0 tables are missing.",
      };
    }

    // Authenticated session: also verify caller's own profile row via RLS
    let authenticatedProfileReady = false;
    if (authUserId) {
      const profRes = await client
        .from("profiles")
        .select("id, role, account_status")
        .eq("id", authUserId)
        .maybeSingle();

      if (profRes.error) {
        const code = profRes.error.code ?? null;
        const missing = isMissingSchemaError(code, profRes.error.message);
        return {
          configured: true,
          url: SUPABASE_URL || null,
          authReachable,
          apiReachable: true,
          schemaReady: !missing,
          authenticatedSession: true,
          authenticatedProfileReady: false,
          errorCode: code,
          message: missing
            ? "Authenticated, but required SGI profile schema is missing."
            : "Authenticated session active, but user profile access failed verification.",
        };
      }
      authenticatedProfileReady = Boolean(profRes.data?.id);
    }

    return {
      configured: true,
      url: SUPABASE_URL || null,
      authReachable,
      apiReachable: true,
      schemaReady: true,
      authenticatedSession: true,
      authenticatedProfileReady,
      message: authenticatedProfileReady
        ? "Live Supabase Auth, schema, and authenticated user profile verified."
        : "Live Supabase Auth and schema verified, but authenticated profile record was not found.",
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "";
    return {
      configured: true,
      url: SUPABASE_URL || null,
      authReachable: false,
      apiReachable: false,
      schemaReady: false,
      authenticatedSession: false,
      authenticatedProfileReady: false,
      message: rawMsg.toLowerCase().includes("fetch")
        ? "Network failure reaching Supabase backend."
        : "Unable to reach Supabase backend.",
    };
  }
}
