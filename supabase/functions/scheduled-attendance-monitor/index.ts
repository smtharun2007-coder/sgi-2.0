/**
 * SGI 2.0 — Edge Function: Scheduled Cumulative Attendance Monitoring (`verify_jwt = false` + `SGI_CRON_SECRET`)
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/security.ts";
import { handleScheduledAttendanceMonitor } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const cronSecret = Deno.env.get("SGI_CRON_SECRET") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: "Missing Supabase server configuration." }, 500);
  }

  const adminClient = createClient(supabaseUrl, serviceKey);
  return handleScheduledAttendanceMonitor(req, { adminClient, cronSecret });
});
