/**
 * SGI 2.0 — Edge Function: Interactive Coding Profiles Operations (`verify_jwt = true`)
 *  - Students may only read/refresh their own profiles (with 15m cooldown & handle guard)
 *  - Mentors view cached snapshots only for assigned students (no external fetch)
 *  - Admins may inspect institutional coding profiles or trigger controlled refreshes
 *  - Scheduled 24h background synchronization lives in `scheduled-coding-profile-sync`.
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { missingConfigCorsResponse } from "../_shared/security.ts";
import { handleSyncCodingProfiles } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return missingConfigCorsResponse(req, "Missing Supabase server configuration.", allowedOrigins);
  }

  const adminClient = createClient(supabaseUrl, serviceKey);
  return handleSyncCodingProfiles(req, { adminClient, allowedOrigins });
});
