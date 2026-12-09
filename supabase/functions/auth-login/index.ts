/**
 * SGI 2.0 — Edge Function: Public Authentication Login Broker
 * Gateway `verify_jwt = false` (`supabase/config.toml`) so logged-out users
 * can authenticate using institutional identifiers (student ID, roll no,
 * mentor code, or email) without client-side email enumeration.
 *
 * Required server environment variables:
 * - SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 * - SGI_ALLOWED_ORIGINS (exact comma-separated frontend origins, no `*`)
 * - AUTH_RATE_LIMIT_SALT (>= 32 chars, zero whitespace)
 * - TURNSTILE_SECRET_KEY (mandatory unless AUTH_REQUIRE_TURNSTILE=false)
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { missingConfigPublicCorsResponse } from "../_shared/publicEndpoint.ts";
import { handleAuthLogin } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";

  if (!supabaseUrl || !anonKey || !serviceKey) {
    return missingConfigPublicCorsResponse(
      req,
      allowedOrigins,
      "Missing Supabase server configuration."
    );
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return handleAuthLogin(req, {
    adminClient,
    createAuthClient: () =>
      createClient(supabaseUrl, anonKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }),
    env: {
      allowedOrigins: Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "",
      rateLimitSalt: Deno.env.get("AUTH_RATE_LIMIT_SALT") ?? "",
      turnstileSecretKey: Deno.env.get("TURNSTILE_SECRET_KEY") ?? "",
      requireTurnstile: Deno.env.get("AUTH_REQUIRE_TURNSTILE"),
    },
  });
});
