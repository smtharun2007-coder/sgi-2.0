/**
 * SGI 2.0 — Shared Edge Function Security, CORS & Authorization Helpers
 *
 * Enforces:
 *  - CORS headers on ALL responses (OPTIONS, 2xx, 4xx, 5xx)
 *  - Server-side JWT verification & public.profiles DB role + active status checks
 *  - Timing-safe SGI_CRON_SECRET verification (`x-sgi-cron-secret`) for scheduled-only endpoints
 */

export const BASE_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sgi-cron-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

// Backwards-compatible alias without wildcard Access-Control-Allow-Origin
export const CORS_HEADERS: Record<string, string> = BASE_CORS_HEADERS;

export function parseConfiguredAllowedOrigins(raw?: string): Set<string> {
  const source =
    raw ??
    (globalThis as { Deno?: { env?: { get?: (key: string) => string | undefined } } }).Deno?.env?.get?.(
      "SGI_ALLOWED_ORIGINS"
    ) ??
    "";
  const out = new Set<string>();
  for (const part of source.split(",")) {
    const cleaned = part.trim().replace(/\/+$/, "");
    if (!cleaned || cleaned === "*") continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        out.add(parsed.origin);
      }
    } catch {
      // ignore invalid origin entries
    }
  }
  return out;
}

export function resolveCorsHeaders(
  req?: Request,
  allowedOriginsRaw?: string
): Record<string, string> {
  const headers: Record<string, string> = { ...BASE_CORS_HEADERS };
  const origin = req?.headers.get("Origin")?.trim() ?? "";
  if (!origin) return headers;

  const allowed = parseConfiguredAllowedOrigins(allowedOriginsRaw);
  if (allowed.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
    headers["Vary"] = "Origin";
  }
  return headers;
}

export function isRequestOriginDisallowed(
  req?: Request,
  allowedOriginsRaw?: string
): boolean {
  const origin = req?.headers.get("Origin")?.trim() ?? "";
  if (!origin) return false;
  const allowed = parseConfiguredAllowedOrigins(allowedOriginsRaw);
  return !allowed.has(origin);
}

export const MIN_CRON_SECRET_LENGTH = 32;

export interface VerifiedProfileRecord {
  id: string;
  role: "student" | "mentor" | "admin";
  identifier: string;
  roll_no?: string | null;
  mentor_code?: string | null;
  name: string;
  email: string;
  department?: string;
  batch_no?: string;
  account_status: "Active" | "Inactive" | "Suspended" | string;
}

export interface SupabaseAdminLike {
  auth: {
    getUser: (token: string) => Promise<{ data: { user: { id: string; email?: string } | null }; error: unknown }>;
    admin?: {
      createUser: (args: Record<string, unknown>) => Promise<{ data: { user: { id: string } | null }; error: { message?: string } | null }>;
      updateUserById?: (
        id: string,
        args: Record<string, unknown>
      ) => Promise<{ data?: { user: { id: string } | null }; error: { message?: string; status?: number } | null }>;
      deleteUser: (id: string) => Promise<{ error: unknown }>;
    };
  };
  from: (table: string) => any;
  rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: any; error: any }>;
  storage?: {
    from: (bucket: string) => any;
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  req?: Request,
  allowedOriginsRaw?: string
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...resolveCorsHeaders(req, allowedOriginsRaw),
      "Content-Type": "application/json",
    },
  });
}

export function handleCorsPreflight(
  req: Request,
  allowedOriginsRaw?: string
): Response | null {
  if (req.method === "OPTIONS") {
    if (isRequestOriginDisallowed(req, allowedOriginsRaw)) {
      return jsonResponse(
        { error: "Origin not permitted by CORS allowlist." },
        403,
        req,
        allowedOriginsRaw
      );
    }
    return new Response("ok", {
      status: 200,
      headers: resolveCorsHeaders(req, allowedOriginsRaw),
    });
  }
  return null;
}

export function guardInteractiveOrigin(
  req: Request,
  allowedOriginsRaw?: string
): Response | null {
  const preflight = handleCorsPreflight(req, allowedOriginsRaw);
  if (preflight) return preflight;
  if (isRequestOriginDisallowed(req, allowedOriginsRaw)) {
    return jsonResponse(
      { error: "Forbidden: origin not in SGI_ALLOWED_ORIGINS allowlist." },
      403,
      req,
      allowedOriginsRaw
    );
  }
  return null;
}

export function missingConfigCorsResponse(
  req: Request,
  message = "Server configuration unavailable.",
  allowedOriginsRaw?: string
): Response {
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  return jsonResponse({ error: message }, 500, req, allowedOriginsRaw);
}

export function createReqJsonResponder(
  req: Request,
  allowedOriginsRaw?: string
): (body: unknown, status?: number) => Response {
  return (body: unknown, status = 200) => jsonResponse(body, status, req, allowedOriginsRaw);
}

export function extractBearerToken(req: Request): string {
  const authHeader = req.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : "";
}

/**
 * Constant-time string comparison to avoid timing leaks on secret verification.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Authenticates scheduled-only Edge Functions via dedicated high-entropy `SGI_CRON_SECRET`
 * sent in the `x-sgi-cron-secret` header. Rejects missing, malformed, or invalid secrets,
 * as well as browser/user JWT requests (`Authorization: Bearer ...`).
 */
export function requireCronSecret(
  req: Request,
  expectedCronSecret: string,
  allowedOriginsRaw?: string
): { ok: true } | { ok: false; response: Response } {
  const configured = String(expectedCronSecret || "").trim();
  if (!configured || configured.length < MIN_CRON_SECRET_LENGTH) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Server SGI_CRON_SECRET is missing or does not meet minimum entropy length (32 chars)." },
        500,
        req,
        allowedOriginsRaw
      ),
    };
  }

  const provided = req.headers.get("x-sgi-cron-secret");
  if (!provided || !provided.trim()) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Missing scheduled authentication credential." },
        401,
        req,
        allowedOriginsRaw
      ),
    };
  }

  // Reject malformed credentials (whitespace, control characters, or sub-threshold length)
  if (/[\s\r\n\0]/.test(provided) || provided.length < MIN_CRON_SECRET_LENGTH) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Forbidden: invalid scheduled credential format." },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  // Scheduled endpoints never authenticate via user JWTs
  if (req.headers.get("Authorization")) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Forbidden: scheduled-only endpoints do not accept user Authorization JWTs." },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  if (!constantTimeEqual(provided, configured)) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Forbidden: invalid scheduled cron secret." },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  return { ok: true };
}

/**
 * Verifies Bearer JWT via Supabase Auth and loads the authoritative profile + account_status
 * from public.profiles (never trusting role/identity flags sent in request bodies).
 */
export async function requireActiveUser(
  req: Request,
  adminClient: SupabaseAdminLike,
  allowedOriginsRaw?: string
): Promise<
  | { ok: true; profile: VerifiedProfileRecord; token: string }
  | { ok: false; response: Response }
> {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Missing Authorization Bearer token." },
        401,
        req,
        allowedOriginsRaw
      ),
    };
  }

  const { data: userData, error: userErr } = await adminClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Invalid or expired user session." },
        401,
        req,
        allowedOriginsRaw
      ),
    };
  }

  const { data: profile, error: profErr } = await adminClient
    .from("profiles")
    .select("id, role, identifier, roll_no, mentor_code, name, email, department, batch_no, account_status")
    .eq("id", userData.user.id)
    .single();

  if (profErr || !profile) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "User profile not found." },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  if (profile.account_status !== "Active") {
    return {
      ok: false,
      response: jsonResponse(
        { error: `Account is ${profile.account_status}. Active account status required.` },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  return { ok: true, profile: profile as VerifiedProfileRecord, token };
}

/**
 * Enforces both account_status === 'Active' and role === 'admin' from public.profiles.
 */
export async function requireActiveAdmin(
  req: Request,
  adminClient: SupabaseAdminLike,
  allowedOriginsRaw?: string
): Promise<
  | { ok: true; profile: VerifiedProfileRecord; token: string }
  | { ok: false; response: Response }
> {
  const auth = await requireActiveUser(req, adminClient, allowedOriginsRaw);
  if (!auth.ok) return auth;

  if (auth.profile.role !== "admin") {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Forbidden: Active Admin privileges required." },
        403,
        req,
        allowedOriginsRaw
      ),
    };
  }

  return auth;
}

export function cleanHeaderText(value: unknown): string {
  return String(value ?? "").replace(/[\r\n\0]+/g, " ").trim();
}
