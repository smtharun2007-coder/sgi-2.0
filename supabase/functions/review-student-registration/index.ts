// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleReviewStudentRegistration } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!supabaseUrl || !serviceKey) {
    return new Response(
      JSON.stringify({ error: "Missing Supabase server configuration.", code: "SERVER_CONFIG_ERROR" }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return handleReviewStudentRegistration(req, {
    adminClient,
    env: {
      allowedOrigins: Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "",
    },
  });
});
