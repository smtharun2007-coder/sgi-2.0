import {
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  DEFAULT_MAX_DELIVERY_ATTEMPTS,
  DEFAULT_PUSH_REQUEST_TIMEOUT_MS,
  DEFAULT_PUSH_TTL_SECONDS,
  type PushDnsResolver,
  buildSanitizedPushPayloadBytes,
  computeRetryBackoffSeconds,
  loadValidatedVapidConfig,
  sendEncryptedWebPush,
  type VapidConfig,
} from "../_shared/webPush.ts";

export const DEFAULT_DISPATCH_BATCH_LIMIT = 50;
export const DEFAULT_STALE_LOCK_MINUTES = 10;
export const DEFAULT_DISPATCH_CONCURRENCY = 5;
export const DEFAULT_MAX_WORKER_DURATION_MS = 25000;
export const DEFAULT_DEFERRED_COOLDOWN_SECONDS = 5;

export type PushFinalizeOutcome =
  | "SENT"
  | "RETRY"
  | "TERMINAL_FAILED"
  | "EXPIRED_ENDPOINT"
  | "SUPPRESSED"
  | "DEFERRED";

export interface RowFinalizationResult {
  attempted: boolean;
  duplicateBlocked: boolean;
  updated: boolean;
  finalizationError: string | null;
  outcome: PushFinalizeOutcome;
}

/**
 * Guarantees a single claimed delivery row can never invoke `finalize_push_delivery_attempt`
 * more than once across competing try/catch/deadline/timeout paths.
 */
export function createRowFinalizationGuard(params: {
  adminClient: SupabaseAdminLike;
  deliveryId: string;
  expectedLockedAt: string;
  maxAttempts: number;
  onDuplicateAttempt?: (intendedOutcome: PushFinalizeOutcome) => void;
}) {
  let finalized = false;

  return {
    isFinalized: () => finalized,
    finalizeOnce: async (args: {
      outcome: PushFinalizeOutcome;
      httpStatus: number | null;
      error: string | null;
      nextAttemptAt: string | null;
    }): Promise<RowFinalizationResult> => {
      if (finalized) {
        params.onDuplicateAttempt?.(args.outcome);
        return {
          attempted: false,
          duplicateBlocked: true,
          updated: false,
          finalizationError: null,
          outcome: args.outcome,
        };
      }
      finalized = true;

      try {
        const { data: finRes, error: finErr } = await params.adminClient.rpc(
          "finalize_push_delivery_attempt",
          {
            p_delivery_id: params.deliveryId,
            p_expected_locked_at: params.expectedLockedAt,
            p_outcome: args.outcome,
            p_http_status: args.httpStatus,
            p_error: args.error,
            p_next_attempt_at: args.nextAttemptAt,
            p_max_attempts: params.maxAttempts,
          }
        );

        if (finErr) {
          const msg = (finErr as { message?: string }).message ?? "Finalization RPC returned an error.";
          return {
            attempted: true,
            duplicateBlocked: false,
            updated: false,
            finalizationError: msg,
            outcome: args.outcome,
          };
        }

        const updated = (finRes as { updated?: boolean } | null)?.updated !== false;
        return {
          attempted: true,
          duplicateBlocked: false,
          updated,
          finalizationError: null,
          outcome: args.outcome,
        };
      } catch (rpcErr) {
        const msg = rpcErr instanceof Error ? rpcErr.message : "Finalization RPC threw an exception.";
        return {
          attempted: true,
          duplicateBlocked: false,
          updated: false,
          finalizationError: msg,
          outcome: args.outcome,
        };
      }
    },
  };
}

export interface ClaimedPushDeliveryRow {
  delivery_id: string;
  notification_id: string;
  subscription_id: string;
  attempt_count: number;
  locked_at: string;
  sub_user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  sub_is_active: boolean;
  sub_expires_at: string | null;
  recipient_id: string | null;
  recipient_role: string;
  title: string;
  message_plain: string;
  category: string;
  notification_type: string;
  target_path: string;
  related_record_id: string | null;
  notification_created_at: string;
  push_enabled: boolean;
  push_categories: Record<string, unknown>;
}

function getIstDateKey(nowMs: number): string {
  const istMs = nowMs + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function isCategorySuppressed(
  pushCategories: Record<string, unknown> | null | undefined,
  category: string,
  notificationType: string
): boolean {
  if (!pushCategories || typeof pushCategories !== "object") return false;
  const check = (key: string) => {
    const clean = String(key ?? "").trim();
    if (!clean || !(clean in pushCategories)) return false;
    return String(pushCategories[clean]).toLowerCase() === "false";
  };
  return check(category) || check(notificationType);
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

export async function handleScheduledWebPushDispatch(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    cronSecret: string;
    envGet?: (key: string) => string | undefined;
    fetchImpl?: typeof fetch;
    nowMs?: number | (() => number);
    logger?: (entry: Record<string, unknown>) => void;
    allowedHostPatterns?: readonly string[];
    resolveDns?: PushDnsResolver;
    concurrency?: number;
    requestTimeoutMs?: number;
    maxDurationMs?: number;
  }
): Promise<Response> {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405);
  }

  const cronAuth = requireCronSecret(req, deps.cronSecret);
  if (!cronAuth.ok) return cronAuth.response;

  const nowMsOption = deps.nowMs;
  const getNowMs: () => number =
    typeof nowMsOption === "function" ? nowMsOption : () => nowMsOption ?? Date.now();
  const startedAtMs = getNowMs();
  const reportingKey = getIstDateKey(startedAtMs);
  const log = deps.logger ?? ((entry) => console.info(JSON.stringify(entry)));

  let vapid: VapidConfig;
  try {
    vapid = await loadValidatedVapidConfig(deps.envGet);
  } catch (err) {
    const configMsg =
      err instanceof Error ? err.message : "VAPID environment configuration is invalid.";

    try {
      await deps.adminClient
        .from("scheduled_job_runs")
        .insert({
          job_name: "SCHEDULED_WEB_PUSH_DISPATCH",
          reporting_key: reportingKey,
          status: "FAILED",
          processed_count: 0,
          skipped_count: 0,
          error_count: 1,
          summary: configMsg,
        });
    } catch {
      // Non-blocking telemetry write
    }

    log({
      event: "web_push_dispatch_aborted",
      reason: "invalid_vapid_configuration",
      reportingKey,
    });

    return jsonResponse({ ok: false, error: configMsg }, 500);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const batchLimit = clampInt(body?.batchLimit, DEFAULT_DISPATCH_BATCH_LIMIT, 1, 200);
    const staleLockMinutes = clampInt(
      body?.staleLockMinutes,
      DEFAULT_STALE_LOCK_MINUTES,
      2,
      1440
    );
    const maxAttempts = clampInt(body?.maxAttempts, DEFAULT_MAX_DELIVERY_ATTEMPTS, 1, 20);
    const ttlSeconds = clampInt(body?.ttlSeconds, DEFAULT_PUSH_TTL_SECONDS, 60, 2419200);
    const concurrency = clampInt(
      deps.concurrency ?? body?.concurrency,
      DEFAULT_DISPATCH_CONCURRENCY,
      1,
      10
    );
    const requestTimeoutMs = clampInt(
      deps.requestTimeoutMs ?? body?.requestTimeoutMs,
      DEFAULT_PUSH_REQUEST_TIMEOUT_MS,
      250,
      30000
    );
    const maxDurationMs = clampInt(
      deps.maxDurationMs ?? body?.maxDurationMs,
      DEFAULT_MAX_WORKER_DURATION_MS,
      250,
      120000
    );

    const { data: claimed, error: claimErr } = await deps.adminClient.rpc(
      "claim_due_push_deliveries",
      {
        p_batch_limit: batchLimit,
        p_stale_lock_minutes: staleLockMinutes,
        p_max_attempts: maxAttempts,
      }
    );

    if (claimErr) {
      throw new Error(
        (claimErr as { message?: string }).message ?? "Unable to claim due push deliveries."
      );
    }

    const rows = (Array.isArray(claimed) ? claimed : []) as ClaimedPushDeliveryRow[];

    let sentCount = 0;
    let retriedCount = 0;
    let terminalFailedCount = 0;
    let expiredCount = 0;
    let suppressedCount = 0;
    let deferredCount = 0;
    let fenceSkippedCount = 0;
    let finalizationFailedCount = 0;

    let nextIndex = 0;
    const workerCount = Math.min(concurrency, Math.max(rows.length, 1));

    const recordFinalizationResult = (rowId: string, res: RowFinalizationResult): void => {
      if (res.duplicateBlocked) return;
      if (res.finalizationError !== null) {
        // Explicit finalization failure: do NOT pretend the row was released; stale-lock
        // recovery will handle this PROCESSING row after `staleLockMinutes`.
        finalizationFailedCount += 1;
        log({
          event: "web_push_delivery_finalization_failed",
          reportingKey,
          deliveryId: rowId,
          intendedOutcome: res.outcome,
          error: res.finalizationError,
        });
        return;
      }
      if (!res.updated) {
        fenceSkippedCount += 1;
        return;
      }
      if (res.outcome === "SENT") {
        sentCount += 1;
      } else if (res.outcome === "EXPIRED_ENDPOINT") {
        expiredCount += 1;
      } else if (res.outcome === "SUPPRESSED") {
        suppressedCount += 1;
      } else if (res.outcome === "DEFERRED") {
        deferredCount += 1;
      } else if (res.outcome === "RETRY") {
        retriedCount += 1;
      } else {
        terminalFailedCount += 1;
      }
    };

    const processRow = async (row: ClaimedPushDeliveryRow): Promise<void> => {
      const guard = createRowFinalizationGuard({
        adminClient: deps.adminClient,
        deliveryId: row.delivery_id,
        expectedLockedAt: row.locked_at,
        maxAttempts,
        onDuplicateAttempt: (intendedOutcome) => {
          log({
            event: "web_push_duplicate_finalization_prevented",
            reportingKey,
            deliveryId: row.delivery_id,
            intendedOutcome,
          });
        },
      });

      let httpRequestStarted = false;

      try {
        const currentNowMs = getNowMs();
        const isExpiredSub =
          row.sub_expires_at !== null &&
          !Number.isNaN(Date.parse(row.sub_expires_at)) &&
          Date.parse(row.sub_expires_at) <= currentNowMs;

        const suppressed =
          !row.sub_is_active ||
          isExpiredSub ||
          row.recipient_id === null ||
          row.recipient_role === "all" ||
          row.push_enabled === false ||
          isCategorySuppressed(row.push_categories, row.category, row.notification_type);

        if (suppressed) {
          const reason = !row.sub_is_active
            ? "Subscription deactivated before delivery."
            : isExpiredSub
              ? "Subscription expired before delivery."
              : "Notification suppressed by recipient preference or broadcast policy.";

          const finRes = await guard.finalizeOnce({
            outcome: "SUPPRESSED",
            httpStatus: null,
            error: reason,
            nextAttemptAt: null,
          });
          recordFinalizationResult(row.delivery_id, finRes);
          return;
        }

        if (currentNowMs - startedAtMs >= maxDurationMs) {
          // Soft deadline hit before HTTP send begins -> release row cleanly as DEFERRED
          // without consuming attempt_count or failed_count.
          const finRes = await guard.finalizeOnce({
            outcome: "DEFERRED",
            httpStatus: null,
            error: "Dispatch worker soft deadline reached before send; released for next cycle.",
            nextAttemptAt: new Date(
              currentNowMs + DEFAULT_DEFERRED_COOLDOWN_SECONDS * 1000
            ).toISOString(),
          });
          recordFinalizationResult(row.delivery_id, finRes);
          return;
        }

        const { bytes: plaintextBytes } = buildSanitizedPushPayloadBytes({
          notificationId: row.notification_id,
          title: row.title,
          messagePlain: row.message_plain,
          category: row.category,
          targetPath: row.target_path,
          relatedRecordId: row.related_record_id,
          createdAt: row.notification_created_at,
        });

        const sendResult = await sendEncryptedWebPush({
          subscription: {
            endpoint: row.endpoint,
            p256dh: row.p256dh,
            auth: row.auth,
          },
          plaintextBytes,
          vapid,
          ttlSeconds,
          timeoutMs: requestTimeoutMs,
          fetchImpl: deps.fetchImpl,
          nowSeconds: Math.floor(getNowMs() / 1000),
          envGet: deps.envGet,
          allowedHostPatterns: deps.allowedHostPatterns,
          resolveDns: deps.resolveDns,
          onBeforeHttpRequest: () => {
            httpRequestStarted = true;
          },
        });

        const afterSendMs = getNowMs();
        const nextAttemptNumber = row.attempt_count + 1;
        const shouldTerminateRetry =
          sendResult.outcome === "RETRY" && nextAttemptNumber >= maxAttempts;

        const rpcOutcome: PushFinalizeOutcome = shouldTerminateRetry
          ? "TERMINAL_FAILED"
          : sendResult.outcome;
        const nextAttemptAt =
          rpcOutcome === "RETRY"
            ? new Date(
                afterSendMs + computeRetryBackoffSeconds(nextAttemptNumber) * 1000
              ).toISOString()
            : null;

        const finRes = await guard.finalizeOnce({
          outcome: rpcOutcome,
          httpStatus: sendResult.httpStatus,
          error: sendResult.error,
          nextAttemptAt,
        });
        recordFinalizationResult(row.delivery_id, finRes);
      } catch (unexpectedErr) {
        if (guard.isFinalized()) return;

        const errMsg =
          unexpectedErr instanceof Error ? unexpectedErr.message : "Unexpected worker error.";
        const nowErrMs = getNowMs();

        if (!httpRequestStarted) {
          // Safe pre-request failure: HTTP never started, so release without consuming an attempt.
          const finRes = await guard.finalizeOnce({
            outcome: "DEFERRED",
            httpStatus: null,
            error: `Pre-request worker error (${errMsg}); released without consuming retry attempt.`,
            nextAttemptAt: new Date(
              nowErrMs + DEFAULT_DEFERRED_COOLDOWN_SECONDS * 1000
            ).toISOString(),
          });
          recordFinalizationResult(row.delivery_id, finRes);
          return;
        }

        // Post-request exception: provider may have received the push; finalize retry-safely.
        const nextAttemptNumber = row.attempt_count + 1;
        const rpcOutcome: PushFinalizeOutcome =
          nextAttemptNumber >= maxAttempts ? "TERMINAL_FAILED" : "RETRY";
        const finRes = await guard.finalizeOnce({
          outcome: rpcOutcome,
          httpStatus: null,
          error: `Post-request worker error: ${errMsg}`,
          nextAttemptAt:
            rpcOutcome === "RETRY"
              ? new Date(
                  nowErrMs + computeRetryBackoffSeconds(nextAttemptNumber) * 1000
                ).toISOString()
              : null,
        });
        recordFinalizationResult(row.delivery_id, finRes);
      }
    };

    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= rows.length) return;
        await processRow(rows[idx]);
      }
    });

    await Promise.all(workers);

    const totalErrors = retriedCount + terminalFailedCount + finalizationFailedCount;
    const totalProcessed = sentCount + expiredCount;
    const jobStatus =
      finalizationFailedCount > 0
        ? totalProcessed > 0 || suppressedCount > 0 || deferredCount > 0
          ? "PARTIAL"
          : "FAILED"
        : totalErrors > 0
          ? totalProcessed > 0 || suppressedCount > 0 || deferredCount > 0
            ? "PARTIAL"
            : "FAILED"
          : "SUCCESS";

    const summary = `Claimed: ${rows.length}, Sent: ${sentCount}, Retried: ${retriedCount}, Deferred: ${deferredCount}, TerminalFailed: ${terminalFailedCount}, Expired: ${expiredCount}, Suppressed: ${suppressedCount}, FenceSkipped: ${fenceSkippedCount}, FinalizationFailed: ${finalizationFailedCount}`;

    const { error: runLogErr } = await deps.adminClient.from("scheduled_job_runs").insert({
      job_name: "SCHEDULED_WEB_PUSH_DISPATCH",
      reporting_key: reportingKey,
      status: jobStatus,
      processed_count: totalProcessed,
      skipped_count: suppressedCount + deferredCount + fenceSkippedCount,
      error_count: totalErrors,
      summary,
    });

    log({
      event: "web_push_dispatch_completed",
      reportingKey,
      status: runLogErr ? "FAILED" : jobStatus,
      claimedCount: rows.length,
      sentCount,
      retriedCount,
      deferredCount,
      terminalFailedCount,
      expiredCount,
      suppressedCount,
      fenceSkippedCount,
      finalizationFailedCount,
    });

    if (runLogErr) {
      return jsonResponse(
        {
          ok: false,
          status: "FAILED",
          telemetryRecorded: false,
          claimedCount: rows.length,
          sentCount,
          retriedCount,
          deferredCount,
          terminalFailedCount,
          expiredCount,
          suppressedCount,
          fenceSkippedCount,
          finalizationFailedCount,
          error: "Scheduled job telemetry recording failed.",
        },
        500
      );
    }

    return jsonResponse(
      {
        ok: totalErrors === 0,
        status: jobStatus,
        telemetryRecorded: true,
        claimedCount: rows.length,
        sentCount,
        retriedCount,
        deferredCount,
        terminalFailedCount,
        expiredCount,
        suppressedCount,
        fenceSkippedCount,
        finalizationFailedCount,
      },
      jobStatus === "FAILED" && totalProcessed === 0 && suppressedCount === 0 && deferredCount === 0
        ? 500
        : 200
    );
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "Scheduled Web Push dispatch failed.";
    try {
      await deps.adminClient
        .from("scheduled_job_runs")
        .insert({
          job_name: "SCHEDULED_WEB_PUSH_DISPATCH",
          reporting_key: reportingKey,
          status: "FAILED",
          processed_count: 0,
          skipped_count: 0,
          error_count: 1,
          summary: safeMsg,
        });
    } catch {
      // Non-blocking telemetry write
    }

    log({
      event: "web_push_dispatch_failed",
      reportingKey,
      error: safeMsg,
    });

    return jsonResponse({ ok: false, error: safeMsg }, 500);
  }
}
