import {
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

const FOUR_DAYS_MS = 4 * 24 * 60 * 60 * 1000;

export function isValidOdRetentionPath(storagePath: string, studentId: string): boolean {
  const clean = String(storagePath || "").trim();
  const cleanStudentId = String(studentId || "").trim();
  if (!clean || !cleanStudentId) return false;
  if (
    clean.startsWith("http") ||
    clean.startsWith("data:") ||
    clean.includes("..") ||
    /\\|%2e|%2f|%5c|[\x00-\x1f]/i.test(clean) ||
    /\/academics(\/|$)/i.test(clean) ||
    clean.includes("//")
  ) {
    return false;
  }
  return (
    clean.startsWith(`${cleanStudentId}/od/`) &&
    clean.length > `${cleanStudentId}/od/`.length
  );
}

export async function handleOdProofRetentionCleanup(
  req: Request,
  deps: { adminClient: SupabaseAdminLike; cronSecret: string; now?: Date }
): Promise<Response> {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405, req);
  }

  const cronAuth = requireCronSecret(req, deps.cronSecret);
  if (!cronAuth.ok) return cronAuth.response;

  const now = deps.now ?? new Date();
  const reportingKey = now.toISOString().slice(0, 10);

  try {
    const cutoffIso = new Date(now.getTime() - FOUR_DAYS_MS).toISOString();

    const { data: claimedRows, error: claimErr } = await deps.adminClient.rpc(
      "claim_expired_od_proof_cleanups",
      { p_cutoff: cutoffIso, p_limit: 100 }
    );

    if (claimErr) {
      throw new Error((claimErr as { message?: string }).message ?? "Unable to claim expired OD proofs.");
    }

    const expiredOds = Array.isArray(claimedRows) ? claimedRows : [];
    const purgedIds: string[] = [];
    let skippedCount = 0;
    let errorCount = 0;
    const errorSummaries: string[] = [];

    const recordError = (msg: string) => {
      errorCount += 1;
      if (errorSummaries.length < 10) errorSummaries.push(msg.slice(0, 140));
    };

    const releaseClaim = async (odId: string) => {
      try {
        const { error: relRpcErr } = await deps.adminClient.rpc("release_od_proof_cleanup_claim", {
          p_od_id: odId,
        });
        if (relRpcErr) {
          const { error: fallbackErr } = await deps.adminClient
            .from("od_requests")
            .update({ retention_claimed_at: null })
            .eq("id", odId);
          if (fallbackErr) {
            recordError(
              `Unable to release OD claim for ${odId}: ${(fallbackErr as { message?: string }).message ?? "error"}`
            );
          }
        }
      } catch {
        const { error: fallbackErr } = await deps.adminClient
          .from("od_requests")
          .update({ retention_claimed_at: null })
          .eq("id", odId);
        if (fallbackErr) {
          recordError(
            `Unable to release OD claim for ${odId}: ${(fallbackErr as { message?: string }).message ?? "error"}`
          );
        }
      }
    };

    for (const od of expiredOds) {
      const storagePath = String(od.proof_url || "").trim();
      const studentId = String(od.student_id || "").trim();
      const reviewedMs = od.reviewed_at ? new Date(od.reviewed_at).getTime() : NaN;
      const cutoffMs = new Date(cutoffIso).getTime();

      // Re-verify approval eligibility, ownership, OD folder isolation & reject /academics/ + traversal
      if (
        String(od.status || "APPROVED").toUpperCase() !== "APPROVED" ||
        !Number.isFinite(reviewedMs) ||
        reviewedMs >= cutoffMs ||
        !isValidOdRetentionPath(storagePath, studentId)
      ) {
        skippedCount += 1;
        await releaseClaim(od.id);
        continue;
      }

      // Cross-check registered academic documents so OD retention can NEVER delete an academic PDF/image
      const { data: registeredAcad, error: acadChkErr } = await deps.adminClient
        .from("student_semester_documents")
        .select("id")
        .eq("storage_path", storagePath)
        .limit(1);

      if (acadChkErr) {
        recordError(`Academic document guard query failed for ${od.id}`);
        await releaseClaim(od.id);
        continue;
      }
      if (Array.isArray(registeredAcad) && registeredAcad.length > 0) {
        skippedCount += 1;
        await releaseClaim(od.id);
        continue;
      }

      if (!deps.adminClient.storage) {
        recordError(`Storage client unavailable for ${od.id}`);
        await releaseClaim(od.id);
        continue;
      }

      const { error: rmErr } = await deps.adminClient.storage
        .from("sgi-attachments")
        .remove([storagePath]);

      const rmMsg = String((rmErr as { message?: string } | null)?.message ?? "");
      const alreadyMissing = Boolean(rmErr) && /not\s*found|no such|404/i.test(rmMsg);
      if (rmErr && !alreadyMissing) {
        recordError(`Storage removal failed for ${od.id}: ${rmMsg || "error"}`);
        await releaseClaim(od.id);
        continue;
      }

      const { error: updErr } = await deps.adminClient
        .from("od_requests")
        .update({ proof_url: null, retention_claimed_at: null })
        .eq("id", od.id);

      if (updErr) {
        recordError(`DB update failed after Storage removal for ${od.id}: ${(updErr as { message?: string }).message ?? "error"}`);
        await releaseClaim(od.id);
        continue;
      }

      const { error: auditErr } = await deps.adminClient.from("audit_logs").insert({
        action: "OD_PROOF_RETENTION_PURGED",
        entity_type: "ATTENDANCE",
        entity_id: od.id,
        actor_identifier: "SYSTEM_RETENTION_CRON",
        actor_role: "system",
        reason: "Supporting document removed automatically 4 days after OD approval (record preserved).",
        updated_value: { student_id: studentId, deleted_od_path: storagePath },
      });
      if (auditErr) {
        recordError(`Audit logging failed after purge for ${od.id}: ${(auditErr as { message?: string }).message ?? "error"}`);
        continue;
      }

      purgedIds.push(od.id);
    }

    const status = errorCount > 0 ? (purgedIds.length > 0 ? "PARTIAL" : "FAILED") : "SUCCESS";
    const summaryText = `Purged OD attachments: ${purgedIds.length}, Skipped: ${skippedCount}, Errors: ${errorCount}${
      errorSummaries.length > 0 ? ` [${errorSummaries.join("; ")}]` : ""
    }`;
    const { error: runLogErr } = await deps.adminClient.from("scheduled_job_runs").insert({
      job_name: "OD_PROOF_RETENTION_CLEANUP",
      reporting_key: reportingKey,
      status,
      processed_count: purgedIds.length,
      skipped_count: skippedCount,
      error_count: errorCount,
      summary: summaryText.slice(0, 500),
    });
    if (runLogErr) errorCount += 1;

    return jsonResponse(
      {
        ok: errorCount === 0,
        status: runLogErr ? "FAILED" : status,
        purgedCount: purgedIds.length,
        purgedIds,
        skippedCount,
        errorCount,
        telemetryRecorded: !runLogErr,
      },
      (status === "FAILED" || Boolean(runLogErr)) && errorCount > 0 ? 500 : 200,
      req
    );
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "OD cleanup failed.";
    try {
      await deps.adminClient.from("scheduled_job_runs").insert({
        job_name: "OD_PROOF_RETENTION_CLEANUP",
        reporting_key: reportingKey,
        status: "FAILED",
        processed_count: 0,
        skipped_count: 0,
        error_count: 1,
        summary: safeMsg.slice(0, 300),
      });
    } catch {
      // ignore log error
    }
    return jsonResponse({ error: safeMsg }, 500, req);
  }
}
