/**
 * SGI 2.0 — Edge Function: 4-Day Post-Approval OD Document Cleanup (`verify_jwt = false` + `SGI_CRON_SECRET`)
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/security.ts";
import { handleOdProofRetentionCleanup } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const cronSecret = Deno.env.get("SGI_CRON_SECRET") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: "Missing Supabase server credentials." }, 500);
  }

  const adminClient = createClient(supabaseUrl, serviceKey);
  return handleOdProofRetentionCleanup(req, { adminClient, cronSecret });
});
