import {
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  defaultPlatformFetcher,
  syncProfileRow,
  type PlatformFetcher,
} from "../sync-coding-profiles/handler.ts";

export const DEFAULT_SYNC_BATCH_LIMIT = 20;
export const DEFAULT_STALE_SYNC_MINUTES = 15;

export async function handleScheduledCodingProfileSync(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    cronSecret: string;
    fetcher?: PlatformFetcher;
    nowMs?: number;
  }
): Promise<Response> {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405);
  }

  const cronAuth = requireCronSecret(req, deps.cronSecret);
  if (!cronAuth.ok) return cronAuth.response;

  const fetcher = deps.fetcher ?? defaultPlatformFetcher;
  const nowMs = deps.nowMs ?? Date.now();
  const reportingKey = new Date(nowMs).toISOString().slice(0, 10);

  try {
    const body = await req.json().catch(() => ({}));
    const rawLimit = Number(body?.batchLimit ?? DEFAULT_SYNC_BATCH_LIMIT);
    const rawStale = Number(body?.staleSyncMinutes ?? DEFAULT_STALE_SYNC_MINUTES);
    const batchLimit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
      : DEFAULT_SYNC_BATCH_LIMIT;
    const staleSyncMinutes = Number.isFinite(rawStale)
      ? Math.min(Math.max(Math.trunc(rawStale), 5), 1440)
      : DEFAULT_STALE_SYNC_MINUTES;

    // Atomically claim due profiles (FOR UPDATE SKIP LOCKED + abandoned Syncing recovery)
    const { data: claimedRows, error: claimErr } = await deps.adminClient.rpc(
      "claim_due_coding_profiles",
      {
        p_batch_limit: batchLimit,
        p_stale_sync_minutes: staleSyncMinutes,
      }
    );

    if (claimErr) {
      throw new Error((claimErr as { message?: string }).message ?? "Unable to claim coding profiles.");
    }

    const rowsToProcess = Array.isArray(claimedRows) ? claimedRows : [];
    const rawConcurrency = Number(body?.concurrency ?? 5);
    const concurrency = Number.isFinite(rawConcurrency)
      ? Math.min(Math.max(Math.trunc(rawConcurrency), 1), 10)
      : 5;
    let syncedCount = 0;
    let errorCount = 0;
    const results: any[] = new Array(rowsToProcess.length);
    let cursor = 0;

    async function worker() {
      while (cursor < rowsToProcess.length) {
        const idx = cursor++;
        const row = rowsToProcess[idx];
        const synced = await syncProfileRow(deps.adminClient, row, fetcher, nowMs);
        results[idx] = synced.row;
        if (synced.succeeded && !synced.dbError) {
          syncedCount += 1;
        } else {
          errorCount += 1;
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, Math.max(rowsToProcess.length, 1)) }, () =>
        worker()
      )
    );

    const jobStatus =
      errorCount > 0 ? (syncedCount > 0 ? "PARTIAL" : "FAILED") : "SUCCESS";

    const { error: runLogErr } = await deps.adminClient.from("scheduled_job_runs").insert({
      job_name: "SCHEDULED_24H_CODING_SYNC",
      reporting_key: reportingKey,
      status: jobStatus,
      processed_count: syncedCount,
      skipped_count: 0,
      error_count: errorCount,
      summary: `Batch limit: ${batchLimit}, Synced: ${syncedCount}, Failed/Unavailable: ${errorCount}`,
    });

    if (runLogErr) {
      return jsonResponse(
        {
          ok: false,
          status: "FAILED",
          telemetryRecorded: false,
          claimedCount: rowsToProcess.length,
          syncedCount,
          errorCount: errorCount + 1,
          results,
          error: "Scheduled job telemetry recording failed.",
        },
        500
      );
    }

    return jsonResponse(
      {
        ok: errorCount === 0,
        status: jobStatus,
        telemetryRecorded: true,
        claimedCount: rowsToProcess.length,
        syncedCount,
        errorCount,
        results,
      },
      jobStatus === "FAILED" && errorCount > 0 && syncedCount === 0 ? 500 : 200
    );
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "Scheduled coding sync failed.";
    try {
      await deps.adminClient.from("scheduled_job_runs").insert({
        job_name: "SCHEDULED_24H_CODING_SYNC",
        reporting_key: reportingKey,
        status: "FAILED",
        processed_count: 0,
        skipped_count: 0,
        error_count: 1,
        summary: safeMsg.slice(0, 300),
      });
    } catch {
      // ignore logging error
    }
    return jsonResponse({ error: safeMsg }, 500);
  }
}
