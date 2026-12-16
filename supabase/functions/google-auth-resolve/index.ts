// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/security.ts";
import { handleGoogleAuthResolve } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";

  if (!supabaseUrl || !serviceKey) {
    return jsonResponse(
      { outcome: "SERVICE_UNAVAILABLE", error: "Missing Supabase server configuration." },
      500,
      req,
      allowedOrigins
    );
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return handleGoogleAuthResolve(req, {
    adminClient,
    allowedOrigins,
  });
});
