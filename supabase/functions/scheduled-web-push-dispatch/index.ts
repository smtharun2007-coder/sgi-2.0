/**
 * SGI 2.0 — Edge Function: Scheduled Web Push Outbox Worker (`verify_jwt = false` + `SGI_CRON_SECRET`)
 *
 * Claims due `notification_push_deliveries` via `claim_due_push_deliveries()`,
 * signs VAPID requests, encrypts payloads per RFC 8291 (`aes128gcm`), handles
 * 404/410 expired subscriptions, bounded exponential retries, and records telemetry.
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/security.ts";
import { handleScheduledWebPushDispatch } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const cronSecret = Deno.env.get("SGI_CRON_SECRET") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: "Missing Supabase server configuration." }, 500);
  }

  const adminClient = createClient(supabaseUrl, serviceKey);
  return handleScheduledWebPushDispatch(req, { adminClient, cronSecret });
});
