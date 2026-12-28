// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { missingConfigCorsResponse } from "../_shared/security.ts";
import { handleIssueSgiReport } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const verificationBaseUrl =
    Deno.env.get("SGI_PUBLIC_APP_URL") ?? "https://tgsgi.vercel.app";

  if (!supabaseUrl || !serviceKey) {
    return missingConfigCorsResponse(
      req,
      "Missing Supabase server configuration.",
      allowedOrigins
    );
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return handleIssueSgiReport(req, {
    adminClient,
    allowedOrigins,
    verificationBaseUrl,
  });
});
