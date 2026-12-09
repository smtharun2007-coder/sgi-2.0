/**
 * SGI 2.0 — Edge Function: Support Request Persistence & Hosted HTTPS Email Delivery (`verify_jwt = true`)
 * Supports Gmail API (OAuth2 HTTPS) or Resend (HTTPS); rejects blocked SMTP cleanly.
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendTransactionalEmail } from "../_shared/emailProvider.ts";
import { missingConfigCorsResponse } from "../_shared/security.ts";
import { handleSendSupportEmail } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supportInbox =
    Deno.env.get("SGI_SUPPORT_EMAIL") || Deno.env.get("SGI_SENDER_EMAIL") || "";
  const appUrl = Deno.env.get("SGI_APP_URL") || "https://sgi.thgroups.edu";

  if (!supabaseUrl || !serviceKey) {
    return missingConfigCorsResponse(req, "Server configuration required.", allowedOrigins);
  }

  const adminClient = createClient(supabaseUrl, serviceKey);
  return handleSendSupportEmail(req, {
    adminClient,
    supportInbox,
    appUrl,
    sendEmail: sendTransactionalEmail,
    allowedOrigins,
  });
});
