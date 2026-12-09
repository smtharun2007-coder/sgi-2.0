import {
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

export async function handleScheduledLeapDeadlineClose(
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
  const nowIso = now.toISOString();
  const reportingKey = nowIso.slice(0, 10);

  try {
    const { data: expiredWindows, error: queryErr } = await deps.adminClient
      .from("leap_registration_windows")
      .select("*")
      .is("manually_closed_at", null)
      .lte("closing_at", nowIso);

    if (queryErr) {
      throw new Error((queryErr as { message?: string }).message ?? "Unable to query expired LEAP windows.");
    }

    const closedIds: string[] = [];
    let skippedCount = 0;
    let errorCount = 0;

    for (const win of expiredWindows ?? []) {
      const updBuilder = deps.adminClient
        .from("leap_registration_windows")
        .update({ manually_closed_at: nowIso })
        .eq("id", win.id)
        .is("manually_closed_at", null);

      const { data: claimedWin, error: updErr } =
        typeof updBuilder.select === "function"
          ? await updBuilder.select("id")
          : await updBuilder;

      if (updErr) {
        errorCount += 1;
        continue;
      }
      if (Array.isArray(claimedWin) && claimedWin.length === 0) {
        skippedCount += 1;
        continue;
      }

      const { error: auditErr } = await deps.adminClient
        .from("leap_registration_audit_logs")
        .insert({
          window_id: win.id,
          action: "AUTO_CLOSED",
          actor_role: "system",
          previous_closing_at: win.closing_at,
          new_closing_at: win.closing_at,
          reason: "Closed automatically by server-side deadline scheduler.",
        });

      if (auditErr) {
        // Restore window open state so audit log is never permanently dropped
        await deps.adminClient
          .from("leap_registration_windows")
          .update({ manually_closed_at: null })
          .eq("id", win.id);
        errorCount += 1;
        continue;
      }

      closedIds.push(win.id);
    }

    const baseStatus = errorCount > 0 ? (closedIds.length > 0 ? "PARTIAL" : "FAILED") : "SUCCESS";
    const { error: runLogErr } = await deps.adminClient.from("scheduled_job_runs").insert({
      job_name: "SCHEDULED_LEAP_DEADLINE_CLOSE",
      reporting_key: reportingKey,
      status: baseStatus,
      processed_count: closedIds.length,
      skipped_count: skippedCount,
      error_count: errorCount,
      summary: `Auto-closed LEAP windows: ${closedIds.length}, Skipped: ${skippedCount}, Errors: ${errorCount}`,
    });
    if (runLogErr) errorCount += 1;

    const finalStatus = runLogErr
      ? closedIds.length > 0
        ? "PARTIAL"
        : "TELEMETRY_FAILED"
      : baseStatus;

    return jsonResponse(
      {
        ok: errorCount === 0 && !runLogErr,
        status: finalStatus,
        telemetryRecorded: !runLogErr,
        closedCount: closedIds.length,
        closedIds,
        skippedCount,
        errorCount,
      },
      runLogErr || (finalStatus === "FAILED" && errorCount > 0) ? 500 : 200,
      req
    );
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "Scheduled LEAP close error.";
    try {
      await deps.adminClient.from("scheduled_job_runs").insert({
        job_name: "SCHEDULED_LEAP_DEADLINE_CLOSE",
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
