// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { missingConfigPublicCorsResponse } from "../_shared/publicEndpoint.ts";
import { handleStudentRegistrationStatus } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";

  if (!supabaseUrl || !serviceKey) {
    return missingConfigPublicCorsResponse(
      req,
      allowedOrigins,
      "Missing Supabase server configuration."
    );
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return handleStudentRegistrationStatus(req, {
    adminClient,
    env: {
      allowedOrigins: Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "",
      rateLimitSalt: Deno.env.get("AUTH_RATE_LIMIT_SALT") ?? "",
      turnstileSecretKey: Deno.env.get("TURNSTILE_SECRET_KEY") ?? "",
      requireTurnstile: Deno.env.get("AUTH_REQUIRE_TURNSTILE"),
    },
  });
});
