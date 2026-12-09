import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  requireActiveAdmin,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

export interface AudienceProfileRow {
  id: string;
  role: string;
  identifier?: string | null;
  roll_no?: string | null;
  department?: string | null;
  year_label?: string | null;
  section?: string | null;
  batch_no?: string | null;
  current_semester?: number | null;
  account_status?: string | null;
}

export interface AnnouncementAudienceRow {
  id: string;
  status?: string | null;
  publish_at?: string | null;
  expires_at?: string | null;
  target_role?: string | null;
  target_departments?: string[] | null;
  target_batches?: string[] | null;
  target_years?: string[] | null;
  target_sections?: string[] | null;
  recipient_rolls?: string[] | null;
}

function listHasAllOrMatches(
  list: string[] | null | undefined,
  matcher: (value: string) => boolean
): boolean {
  const cleanList = Array.isArray(list)
    ? list.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  if (cleanList.length === 0) return true;
  if (cleanList.some((item) => item.toUpperCase() === "ALL")) return true;
  return cleanList.some((item) => matcher(item));
}

export function isAnnouncementActiveForDispatch(
  ann: AnnouncementAudienceRow,
  nowMs = Date.now()
): { ok: true } | { ok: false; reason: string } {
  if (ann.status && ann.status !== "PUBLISHED") {
    return { ok: false, reason: "Notifications can only be dispatched for PUBLISHED announcements." };
  }
  if (ann.publish_at) {
    const pubMs = Date.parse(ann.publish_at);
    if (!Number.isNaN(pubMs) && pubMs > nowMs) {
      return { ok: false, reason: "Announcement publish_at window has not opened yet." };
    }
  }
  if (ann.expires_at) {
    const expMs = Date.parse(ann.expires_at);
    if (!Number.isNaN(expMs) && expMs < nowMs) {
      return { ok: false, reason: "Announcement has already expired." };
    }
  }
  return { ok: true };
}

export function resolveAnnouncementNotificationTargetPath(role: string): string {
  const normalizedRole = String(role || "").trim().toLowerCase();
  if (normalizedRole === "mentor") return "/mentor/announcements";
  if (normalizedRole === "admin") return "/admin/announcements";
  if (normalizedRole === "student") return "/announcements";
  return "/notifications";
}

/**
 * Evaluates full institutional announcement audience rules with exact 1:1 parity
 * against PostgreSQL `announcements_select` RLS policy.
 */
export function matchesAnnouncementAudience(
  profile: AudienceProfileRow,
  ann: AnnouncementAudienceRow,
  nowMs = Date.now()
): boolean {
  if (profile.account_status && profile.account_status !== "Active") return false;
  if (ann.status && ann.status !== "PUBLISHED") return false;
  if (ann.publish_at) {
    const pubMs = Date.parse(ann.publish_at);
    if (!Number.isNaN(pubMs) && pubMs > nowMs) return false;
  }
  if (ann.expires_at) {
    const expMs = Date.parse(ann.expires_at);
    if (!Number.isNaN(expMs) && expMs < nowMs) return false;
  }

  const targetRole = String(ann.target_role || "All").trim();
  if (targetRole === "Students" && profile.role !== "student") return false;
  if (targetRole === "Mentors" && profile.role !== "mentor") return false;
  if (targetRole === "Admins" && profile.role !== "admin") return false;
  if (
    targetRole !== "All" &&
    targetRole !== "Students" &&
    targetRole !== "Mentors" &&
    targetRole !== "Admins"
  ) {
    return false;
  }

  const rollList = Array.isArray(ann.recipient_rolls)
    ? ann.recipient_rolls.map((r) => String(r).trim().toUpperCase()).filter(Boolean)
    : [];

  if (rollList.length > 0) {
    const pRoll = String(profile.roll_no || profile.identifier || "").trim().toUpperCase();
    if (!pRoll || !rollList.includes(pRoll)) return false;
  }

  const deptMatches = listHasAllOrMatches(ann.target_departments, (dept) => {
    const pDept = String(profile.department || "").trim().toLowerCase();
    return Boolean(pDept) && pDept === dept.toLowerCase();
  });
  if (!deptMatches) return false;

  const batchMatches = listHasAllOrMatches(ann.target_batches, (batch) => {
    const pBatch = String(profile.batch_no || "").trim().toLowerCase();
    return Boolean(pBatch) && pBatch === batch.toLowerCase();
  });
  if (!batchMatches) return false;

  const yearMatches = listHasAllOrMatches(ann.target_years, (yr) => {
    const pYear = String(profile.year_label || "").trim().toLowerCase();
    return Boolean(pYear) && pYear === yr.toLowerCase();
  });
  if (!yearMatches) return false;

  const sectionMatches = listHasAllOrMatches(ann.target_sections, (sec) => {
    const secNorm = sec.toUpperCase();
    const pSec = String(profile.section || "").trim().toUpperCase();
    return Boolean(pSec) && pSec === secNorm;
  });
  if (!sectionMatches) return false;

  return true;
}

export async function handleAdminInstitutionOps(
  req: Request,
  deps: { adminClient: SupabaseAdminLike; allowedOrigins?: string; nowMs?: number }
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins;
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const reply = createReqJsonResponder(req, allowedOriginsRaw);
  const nowMs = deps.nowMs ?? Date.now();

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed. Use POST." }, 405);
  }

  try {
    // Interactive Admin operations require verified Active Admin from public.profiles before body inspection
    const adminAuth = await requireActiveAdmin(req, deps.adminClient, allowedOriginsRaw);
    if (!adminAuth.ok) return adminAuth.response;
    const caller = adminAuth.profile;

    let body: Record<string, any> = {};
    try {
      body = await req.json();
    } catch {
      return reply({ error: "Invalid JSON request body." }, 400);
    }

    const operation = cleanHeaderText(body.operation);

    if (operation === "AUTO_CLOSE_LEAP_DEADLINES") {
      return reply(
        {
          error:
            "Forbidden: AUTO_CLOSE_LEAP_DEADLINES moved to the dedicated scheduled-leap-deadline-close endpoint.",
        },
        403
      );
    }

    if (operation === "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS") {
      const announcementId = cleanHeaderText(body.announcementId);
      if (!announcementId) {
        return reply({ error: "announcementId is required." }, 400);
      }

      const { data: ann, error: annErr } = await deps.adminClient
        .from("announcements")
        .select("*")
        .eq("id", announcementId)
        .single();

      if (annErr || !ann) {
        return reply({ error: "Announcement not found." }, 404);
      }
      const dispatchCheck = isAnnouncementActiveForDispatch(ann as AnnouncementAudienceRow, nowMs);
      if (!dispatchCheck.ok) {
        return reply({ error: dispatchCheck.reason }, 400);
      }

      let profileQuery = deps.adminClient
        .from("profiles")
        .select(
          "id, role, identifier, roll_no, department, year_label, section, batch_no, current_semester, account_status"
        )
        .eq("account_status", "Active");

      if (ann.target_role === "Students") profileQuery = profileQuery.eq("role", "student");
      if (ann.target_role === "Mentors") profileQuery = profileQuery.eq("role", "mentor");
      if (ann.target_role === "Admins") profileQuery = profileQuery.eq("role", "admin");
      if (typeof profileQuery.order === "function") {
        profileQuery = profileQuery.order("id", { ascending: true });
      }

      const candidates: AudienceProfileRow[] = [];
      const seenCandidateIds = new Set<string>();
      const pushBatch = (batch: AudienceProfileRow[]) => {
        for (const row of batch) {
          if (!row?.id || seenCandidateIds.has(row.id)) continue;
          seenCandidateIds.add(row.id);
          candidates.push(row);
        }
      };

      if (typeof profileQuery.range === "function") {
        let offset = 0;
        const pageSize = 1000;
        for (;;) {
          const { data: pageRows, error: profErr } = await profileQuery.range(
            offset,
            offset + pageSize - 1
          );
          if (profErr) {
            return reply(
              { error: (profErr as { message?: string }).message ?? "Unable to query target recipients." },
              500
            );
          }
          const batch = Array.isArray(pageRows) ? (pageRows as AudienceProfileRow[]) : [];
          pushBatch(batch);
          if (batch.length < pageSize) break;
          offset += pageSize;
        }
      } else {
        const { data: pageRows, error: profErr } = await profileQuery;
        if (profErr) {
          return reply(
            { error: (profErr as { message?: string }).message ?? "Unable to query target recipients." },
            500
          );
        }
        if (Array.isArray(pageRows)) {
          pushBatch(pageRows as AudienceProfileRow[]);
        }
      }

      const matchedRecipients = candidates.filter((profile: AudienceProfileRow) =>
        matchesAnnouncementAudience(profile, ann as AnnouncementAudienceRow, nowMs)
      );

      const dedupeKey = `ANN:${ann.id}`;
      const rows = matchedRecipients.map((r: AudienceProfileRow) => ({
        recipient_id: r.id,
        recipient_role: r.role,
        notification_type: "General Announcements",
        related_record_id: ann.id,
        dedupe_key: dedupeKey,
        delivery_status: "DELIVERED",
        title: `${ann.category_type}: ${ann.title}`,
        message_plain: String(ann.body_sanitized || "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140),
        category: "General Announcements",
        target_path: resolveAnnouncementNotificationTargetPath(r.role),
      }));

      let insertedCount = 0;
      if (rows.length > 0) {
        const { data: rpcCount, error: rpcErr } = await deps.adminClient.rpc(
          "insert_deduped_notifications",
          { p_rows: rows }
        );
        if (rpcErr) {
          return reply(
            { error: (rpcErr as { message?: string }).message ?? "Notification fan-out RPC failed." },
            500
          );
        }
        insertedCount = Number(rpcCount ?? 0);
      }

      const { error: auditErr } = await deps.adminClient.from("audit_logs").insert({
        action: "ANNOUNCEMENT_PUBLISHED",
        entity_type: "announcement",
        entity_id: ann.id,
        actor_id: caller.id,
        actor_identifier: caller.identifier,
        actor_role: "admin",
        updated_value: {
          title: ann.title,
          matchedRecipients: rows.length,
          notificationsInserted: insertedCount,
        },
      });
      if (auditErr) {
        return reply(
          { error: (auditErr as { message?: string }).message ?? "Failed to record audit log." },
          500
        );
      }

      return reply({
        ok: true,
        recipientsMatched: rows.length,
        recipientsNotified: insertedCount,
      });
    }

    return reply({ error: "Unsupported institutional operation." }, 400);
  } catch (err) {
    return reply(
      { error: err instanceof Error ? err.message : "Operation error." },
      500
    );
  }
}
