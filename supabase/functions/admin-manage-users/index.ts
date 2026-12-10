/**
 * SGI 2.0 — Edge Function: Admin User & Role Management
 * Validates caller JWT and verifies role === 'admin' and account_status === 'Active'
 * from public.profiles before executing CREATE_USER, UPDATE_USER, SET_STATUS, or REASSIGN_MENTOR.
 */

// @ts-nocheck: Deno Edge runtime types differ from Vite client TS config

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { missingConfigCorsResponse } from "../_shared/security.ts";
import { handleAdminManageUsers } from "./handler.ts";

Deno.serve(async (req: Request) => {
  const allowedOrigins = Deno.env.get("SGI_ALLOWED_ORIGINS") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return missingConfigCorsResponse(req, "Missing Supabase server configuration.", allowedOrigins);
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
  return handleAdminManageUsers(req, adminClient, { allowedOrigins });
});
