import {
  cleanHeaderText,
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  buildLeetCodeReminderDedupeKey,
  DEFAULT_EVENING_REMINDER_TIME,
  DEFAULT_LEETCODE_TIMEZONE,
  DEFAULT_MORNING_REMINDER_TIME,
  evaluateDailyLeetCodeSubmissions,
  formatDateInTimeZone,
  type GuardianReminderSlot,
  inferReminderSlotFromTimeZone,
  LEETCODE_NOTIFICATION_CATEGORY,
  LEETCODE_REMINDER_COPY,
  LEETCODE_TARGET_PATH,
  normalizeIanaTimeZone,
  normalizeReminderTime,
} from "../_shared/leetcodeActivity.ts";
import {
  fetchLeetCodePublic,
  type PlatformFetchResult,
  validateCodingHandle,
} from "../sync-coding-profiles/handler.ts";

export const DEFAULT_GUARDIAN_CONCURRENCY = 3;
export const DEFAULT_GUARDIAN_BATCH_LIMIT = 200;

export type LeetCodeActivityFetcher = (
  username: string,
  profileUrl: string,
  nowMs?: number
) => Promise<PlatformFetchResult>;

const defaultLeetCodeFetcher: LeetCodeActivityFetcher = (username, profileUrl, nowMs) =>
  fetchLeetCodePublic(username, profileUrl, nowMs);

function isRateLimitError(msg: string | undefined): boolean {
  return Boolean(msg && /429|rate limit/i.test(msg));
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.trunc(num), min), max);
}

interface PendingNotificationPayload {
  recipient_id: string;
  recipient_role: "student";
  notification_type: string;
  related_record_id: string;
  dedupe_key: string;
  delivery_status: "DELIVERED";
  title: string;
  message_plain: string;
  category: string;
  target_path: string;
  logRowPayload: Record<string, unknown>;
  existingLogId?: string;
}

export async function handleScheduledLeetCodeStreakGuardian(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    cronSecret: string;
    fetcher?: LeetCodeActivityFetcher;
    nowMs?: number;
  }
): Promise<Response> {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405, req);
  }

  const cronAuth = requireCronSecret(req, deps.cronSecret);
  if (!cronAuth.ok) return cronAuth.response;

  const fetcher = deps.fetcher ?? defaultLeetCodeFetcher;
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const istDateKey = formatDateInTimeZone(nowMs, DEFAULT_LEETCODE_TIMEZONE);

  let slot: GuardianReminderSlot = inferReminderSlotFromTimeZone(
    nowMs,
    DEFAULT_LEETCODE_TIMEZONE
  );
  let batchLimit = DEFAULT_GUARDIAN_BATCH_LIMIT;
  let concurrency = DEFAULT_GUARDIAN_CONCURRENCY;

  try {
    const body = await req.json().catch(() => ({}));
    if (body && typeof body.slot === "string" && body.slot.trim()) {
      const normalized = cleanHeaderText(body.slot).toUpperCase();
      if (normalized !== "MORNING" && normalized !== "EVENING") {
        return jsonResponse(
          { error: 'Invalid reminder slot. Expected "MORNING" or "EVENING".' },
          400,
          req
        );
      }
      slot = normalized;
    }
    batchLimit = clampInt(body?.batchLimit, DEFAULT_GUARDIAN_BATCH_LIMIT, 1, 500);
    concurrency = clampInt(body?.concurrency, DEFAULT_GUARDIAN_CONCURRENCY, 1, 5);
  } catch {
    return jsonResponse({ error: "Malformed request payload." }, 400, req);
  }

  const reportingKey = `${istDateKey}:${slot}`;

  try {
    const { data: leaseRaw, error: leaseErr } = await deps.adminClient.rpc(
      "claim_cron_job_lease",
      { p_job_key: `LEETCODE_STREAK_GUARDIAN_${slot}`, p_ttl_seconds: 600 }
    );
    if (leaseErr) {
      throw new Error(
        (leaseErr as { message?: string }).message ?? "Unable to claim streak guardian lease."
      );
    }

    const leaseClaimed =
      typeof leaseRaw === "object" && leaseRaw !== null
        ? Boolean((leaseRaw as { claimed?: unknown }).claimed)
        : leaseRaw !== false;
    const leaseToken =
      typeof leaseRaw === "object" &&
      leaseRaw !== null &&
      typeof (leaseRaw as { lease_token?: unknown }).lease_token === "string"
        ? String((leaseRaw as { lease_token: string }).lease_token)
        : null;

    if (!leaseClaimed) {
      return jsonResponse(
        {
          ok: true,
          status: "SKIPPED",
          reason: "LOCKED_BY_ACTIVE_RUN",
          slot,
          reportingKey,
          verifiedCount: 0,
          completedCount: 0,
          suppressedCount: 0,
          remindersSent: 0,
          skippedDisabledCount: 0,
          errorCount: 0,
        },
        200,
        req
      );
    }

    const releaseLeaseSafely = async (): Promise<void> => {
      try {
        await deps.adminClient.rpc("release_cron_job_lease", {
          p_job_key: `LEETCODE_STREAK_GUARDIAN_${slot}`,
          ...(leaseToken ? { p_lease_token: leaseToken } : {}),
        });
      } catch {
        // non-blocking cleanup
      }
    };

    try {
      const { data: codingRowsRaw, error: codingErr } = await deps.adminClient
        .from("coding_profiles")
        .select("id, student_id, username, profile_url, snapshot_data, sync_status, last_successful_sync_at")
        .eq("platform", "LeetCode")
        .limit(batchLimit);

      if (codingErr) {
        throw new Error(
          (codingErr as { message?: string }).message ?? "Unable to query LeetCode coding profiles."
        );
      }

      const codingRows = Array.isArray(codingRowsRaw) ? codingRowsRaw : [];
      const studentIds = Array.from(
        new Set(
          codingRows
            .map((r: any) => (typeof r?.student_id === "string" ? r.student_id : ""))
            .filter(Boolean)
        )
      );

      let activeStudentIds = new Set<string>();
      const settingsByStudent = new Map<
        string,
        {
          remindersEnabled: boolean;
          morningReminderTime: string;
          eveningReminderTime: string;
          timezone: string;
        }
      >();
      const existingLogsByStudentDate = new Map<string, any>();

      if (studentIds.length > 0) {
        const [profilesRes, settingsRes] = await Promise.all([
          deps.adminClient
            .from("profiles")
            .select("id, role, account_status")
            .in("id", studentIds),
          deps.adminClient
            .from("leetcode_streak_settings")
            .select("student_id, reminders_enabled, morning_reminder_time, evening_reminder_time, timezone")
            .in("student_id", studentIds),
        ]);

        if (profilesRes.error) {
          throw new Error(
            (profilesRes.error as { message?: string }).message ?? "Unable to query student profiles."
          );
        }
        if (settingsRes.error) {
          throw new Error(
            (settingsRes.error as { message?: string }).message ?? "Unable to query streak settings."
          );
        }

        for (const p of (profilesRes.data ?? []) as Array<Record<string, any>>) {
          if (p.role === "student" && p.account_status === "Active" && typeof p.id === "string") {
            activeStudentIds.add(p.id);
          }
        }

        for (const s of (settingsRes.data ?? []) as Array<Record<string, any>>) {
          if (typeof s.student_id !== "string") continue;
          settingsByStudent.set(s.student_id, {
            remindersEnabled: s.reminders_enabled !== false,
            morningReminderTime: normalizeReminderTime(
              s.morning_reminder_time,
              DEFAULT_MORNING_REMINDER_TIME
            ),
            eveningReminderTime: normalizeReminderTime(
              s.evening_reminder_time,
              DEFAULT_EVENING_REMINDER_TIME
            ),
            timezone: normalizeIanaTimeZone(s.timezone),
          });
        }

        const localDatesNeeded = new Set<string>([istDateKey]);
        for (const sid of activeStudentIds) {
          const tz = settingsByStudent.get(sid)?.timezone ?? DEFAULT_LEETCODE_TIMEZONE;
          localDatesNeeded.add(formatDateInTimeZone(nowMs, tz));
        }

        if (activeStudentIds.size > 0) {
          const { data: logsData, error: logsErr } = await deps.adminClient
            .from("leetcode_daily_activity_logs")
            .select("*")
            .in("student_id", Array.from(activeStudentIds))
            .in("local_date", Array.from(localDatesNeeded));

          if (logsErr) {
            throw new Error(
              (logsErr as { message?: string }).message ?? "Unable to query daily LeetCode activity logs."
            );
          }

          for (const logRow of (logsData ?? []) as Array<Record<string, any>>) {
            if (typeof logRow.student_id === "string" && typeof logRow.local_date === "string") {
              existingLogsByStudentDate.set(`${logRow.student_id}:${logRow.local_date}`, logRow);
            }
          }
        }
      }

      const eligibleProfiles = codingRows.filter((row: any) => {
        if (typeof row?.student_id !== "string" || !activeStudentIds.has(row.student_id)) {
          return false;
        }
        return Boolean(validateCodingHandle(row.username));
      });

      let verifiedCount = 0;
      let completedCount = 0;
      let suppressedCount = 0;
      let remindersSent = 0;
      let skippedDisabledCount = 0;
      let errorCount = 0;
      let upstreamRateLimited = false;

      const copy = LEETCODE_REMINDER_COPY[slot];
      const pendingNotifications: PendingNotificationPayload[] = [];

      const upsertDailyLog = async (existingId: string | undefined, payload: Record<string, unknown>) => {
        if (existingId) {
          const { error } = await deps.adminClient
            .from("leetcode_daily_activity_logs")
            .update(payload)
            .eq("id", existingId);
          if (error) {
            throw new Error((error as { message?: string }).message ?? "Unable to update daily log.");
          }
          return;
        }
        const { error } = await deps.adminClient
          .from("leetcode_daily_activity_logs")
          .insert(payload);
        if (error) {
          throw new Error((error as { message?: string }).message ?? "Unable to insert daily log.");
        }
      };

      const processStudentRow = async (cpRow: any) => {
        const studentId = String(cpRow.student_id);
        const validHandle = validateCodingHandle(cpRow.username)!;
        const prefs = settingsByStudent.get(studentId) ?? {
          remindersEnabled: true,
          morningReminderTime: DEFAULT_MORNING_REMINDER_TIME,
          eveningReminderTime: DEFAULT_EVENING_REMINDER_TIME,
          timezone: DEFAULT_LEETCODE_TIMEZONE,
        };
        const tz = prefs.timezone;
        const localDate = formatDateInTimeZone(nowMs, tz);
        const existingLog = existingLogsByStudentDate.get(`${studentId}:${localDate}`);
        const slotCol = slot === "MORNING" ? "morning_reminder_status" : "evening_reminder_status";

        // 1. Respect student's reminder disabled preference strictly
        if (!prefs.remindersEnabled) {
          skippedDisabledCount += 1;
          await upsertDailyLog(existingLog?.id, {
            student_id: studentId,
            local_date: localDate,
            timezone: tz,
            leetcode_username: validHandle,
            is_completed: Boolean(existingLog?.is_completed),
            accepted_problem_count: Number(existingLog?.accepted_problem_count ?? 0),
            current_streak: existingLog?.current_streak ?? null,
            last_accepted_submission_at: existingLog?.last_accepted_submission_at ?? null,
            last_verified_at: existingLog?.last_verified_at ?? null,
            verification_status: existingLog?.verification_status ?? "PENDING",
            verification_error: existingLog?.verification_error ?? null,
            morning_reminder_status:
              slot === "MORNING"
                ? "SKIPPED_DISABLED"
                : existingLog?.morning_reminder_status ?? "NONE",
            morning_notified_at: existingLog?.morning_notified_at ?? null,
            evening_reminder_status:
              slot === "EVENING"
                ? "SKIPPED_DISABLED"
                : existingLog?.evening_reminder_status ?? "NONE",
            evening_notified_at: existingLog?.evening_notified_at ?? null,
            updated_at: nowIso,
          });
          return;
        }

        // 2. Back off immediately if an earlier request hit HTTP 429 rate limiting
        if (upstreamRateLimited) {
          errorCount += 1;
          const alreadyCompleted = Boolean(existingLog?.is_completed);
          if (alreadyCompleted) suppressedCount += 1;
          await upsertDailyLog(existingLog?.id, {
            student_id: studentId,
            local_date: localDate,
            timezone: tz,
            leetcode_username: validHandle,
            is_completed: alreadyCompleted,
            accepted_problem_count: Number(existingLog?.accepted_problem_count ?? 0),
            current_streak: existingLog?.current_streak ?? null,
            last_accepted_submission_at: existingLog?.last_accepted_submission_at ?? null,
            last_verified_at: existingLog?.last_verified_at ?? null,
            verification_status: alreadyCompleted ? "VERIFIED_COMPLETED" : "VERIFICATION_FAILED",
            verification_error: "LeetCode rate limit active; verification deferred.",
            morning_reminder_status:
              slot === "MORNING"
                ? alreadyCompleted
                  ? "SUPPRESSED_COMPLETED"
                  : existingLog?.morning_reminder_status === "SENT"
                    ? "SENT"
                    : "SKIPPED_FAILED"
                : existingLog?.morning_reminder_status ?? "NONE",
            morning_notified_at: existingLog?.morning_notified_at ?? null,
            evening_reminder_status:
              slot === "EVENING"
                ? alreadyCompleted
                  ? "SUPPRESSED_COMPLETED"
                  : existingLog?.evening_reminder_status === "SENT"
                    ? "SENT"
                    : "SKIPPED_FAILED"
                : existingLog?.evening_reminder_status ?? "NONE",
            evening_notified_at: existingLog?.evening_notified_at ?? null,
            updated_at: nowIso,
          });
          return;
        }

        // 3. Perform targeted live LeetCode activity check for this reminder run
        const fetched = await fetcher(validHandle, String(cpRow.profile_url || ""), nowMs);
        const verificationAvailable =
          fetched.status === "Synced" && fetched.hasSubmissionFeed === true && Boolean(fetched.leetcode);

        if (!verificationAvailable) {
          if (isRateLimitError(fetched.error)) {
            upstreamRateLimited = true;
          }
          errorCount += 1;
          const alreadyCompleted = Boolean(existingLog?.is_completed);
          if (alreadyCompleted) suppressedCount += 1;
          // Preserve prior snapshot_data & last_successful_sync_at on failure; never send false reminder
          await upsertDailyLog(existingLog?.id, {
            student_id: studentId,
            local_date: localDate,
            timezone: tz,
            leetcode_username: validHandle,
            is_completed: alreadyCompleted,
            accepted_problem_count: Number(existingLog?.accepted_problem_count ?? 0),
            current_streak: existingLog?.current_streak ?? null,
            last_accepted_submission_at: existingLog?.last_accepted_submission_at ?? null,
            last_verified_at: existingLog?.last_verified_at ?? null,
            verification_status: alreadyCompleted ? "VERIFIED_COMPLETED" : "VERIFICATION_FAILED",
            verification_error:
              fetched.error ?? "LeetCode activity could not be verified; reminder skipped safely.",
            morning_reminder_status:
              slot === "MORNING"
                ? alreadyCompleted
                  ? "SUPPRESSED_COMPLETED"
                  : existingLog?.morning_reminder_status === "SENT"
                    ? "SENT"
                    : "SKIPPED_FAILED"
                : existingLog?.morning_reminder_status ?? "NONE",
            morning_notified_at: existingLog?.morning_notified_at ?? null,
            evening_reminder_status:
              slot === "EVENING"
                ? alreadyCompleted
                  ? "SUPPRESSED_COMPLETED"
                  : existingLog?.evening_reminder_status === "SENT"
                    ? "SENT"
                    : "SKIPPED_FAILED"
                : existingLog?.evening_reminder_status ?? "NONE",
            evening_notified_at: existingLog?.evening_notified_at ?? null,
            updated_at: nowIso,
          });
          return;
        }

        verifiedCount += 1;
        const activeStreakDays =
          typeof fetched.leetcode?.activeStreakDays === "number"
            ? fetched.leetcode.activeStreakDays
            : null;
        const evalRes = evaluateDailyLeetCodeSubmissions({
          recentAcSubmissions: fetched.recentAcSubmissions ?? [],
          activeStreakDays,
          timeZone: tz,
          targetDate: localDate,
          nowMs,
          assumeRecentAcList: true,
        });

        // Update coding_profiles snapshot immediately without altering 24h next_scheduled_sync_at
        const { error: cpUpdateErr } = await deps.adminClient
          .from("coding_profiles")
          .update({
            snapshot_data: fetched.leetcode,
            sync_status: "Synced",
            last_attempted_sync_at: nowIso,
            last_successful_sync_at: nowIso,
            last_error: null,
            updated_at: nowIso,
          })
          .eq("id", cpRow.id);
        if (cpUpdateErr) {
          errorCount += 1;
        }

        const isCompleted = Boolean(existingLog?.is_completed) || evalRes.completedToday;
        const acceptedCount = Math.max(
          Number(existingLog?.accepted_problem_count ?? 0),
          evalRes.acceptedProblemCount
        );
        const lastAcceptedAt =
          evalRes.lastAcceptedSubmissionAt ?? existingLog?.last_accepted_submission_at ?? null;

        if (isCompleted) {
          completedCount += 1;
          suppressedCount += 1;
          // Once solved on localDate, suppress both remaining reminders for that date
          const nextMorningStatus =
            existingLog?.morning_reminder_status === "SENT" ? "SENT" : "SUPPRESSED_COMPLETED";
          const nextEveningStatus =
            existingLog?.evening_reminder_status === "SENT" ? "SENT" : "SUPPRESSED_COMPLETED";

          await upsertDailyLog(existingLog?.id, {
            student_id: studentId,
            local_date: localDate,
            timezone: tz,
            leetcode_username: validHandle,
            is_completed: true,
            accepted_problem_count: acceptedCount,
            current_streak: evalRes.activeStreakDays,
            last_accepted_submission_at: lastAcceptedAt,
            last_verified_at: nowIso,
            verification_status: "VERIFIED_COMPLETED",
            verification_error: null,
            morning_reminder_status: nextMorningStatus,
            morning_notified_at: existingLog?.morning_notified_at ?? null,
            evening_reminder_status: nextEveningStatus,
            evening_notified_at: existingLog?.evening_notified_at ?? null,
            updated_at: nowIso,
          });
          return;
        }

        // Not completed yet for today: check whether this slot was already notified
        const alreadySentThisSlot = existingLog?.[slotCol] === "SENT";
        if (alreadySentThisSlot) {
          suppressedCount += 1;
          await upsertDailyLog(existingLog?.id, {
            student_id: studentId,
            local_date: localDate,
            timezone: tz,
            leetcode_username: validHandle,
            is_completed: false,
            accepted_problem_count: acceptedCount,
            current_streak: evalRes.activeStreakDays,
            last_accepted_submission_at: lastAcceptedAt,
            last_verified_at: nowIso,
            verification_status: "VERIFIED_INCOMPLETE",
            verification_error: null,
            morning_reminder_status: existingLog?.morning_reminder_status ?? "NONE",
            morning_notified_at: existingLog?.morning_notified_at ?? null,
            evening_reminder_status: existingLog?.evening_reminder_status ?? "NONE",
            evening_notified_at: existingLog?.evening_notified_at ?? null,
            updated_at: nowIso,
          });
          return;
        }

        // Queue notification via insert_deduped_notifications; record SENT only after notification succeeds
        const dedupeKey = buildLeetCodeReminderDedupeKey(studentId, localDate, slot);
        const logPayloadAfterSend: Record<string, unknown> = {
          student_id: studentId,
          local_date: localDate,
          timezone: tz,
          leetcode_username: validHandle,
          is_completed: false,
          accepted_problem_count: acceptedCount,
          current_streak: evalRes.activeStreakDays,
          last_accepted_submission_at: lastAcceptedAt,
          last_verified_at: nowIso,
          verification_status: "VERIFIED_INCOMPLETE",
          verification_error: null,
          morning_reminder_status:
            slot === "MORNING" ? "SENT" : existingLog?.morning_reminder_status ?? "NONE",
          morning_notified_at:
            slot === "MORNING" ? nowIso : existingLog?.morning_notified_at ?? null,
          evening_reminder_status:
            slot === "EVENING" ? "SENT" : existingLog?.evening_reminder_status ?? "NONE",
          evening_notified_at:
            slot === "EVENING" ? nowIso : existingLog?.evening_notified_at ?? null,
          updated_at: nowIso,
        };

        pendingNotifications.push({
          recipient_id: studentId,
          recipient_role: "student",
          notification_type: copy.notificationType,
          related_record_id: `${localDate}:${slot}`,
          dedupe_key: dedupeKey,
          delivery_status: "DELIVERED",
          title: copy.title,
          message_plain: copy.message,
          category: LEETCODE_NOTIFICATION_CATEGORY,
          target_path: LEETCODE_TARGET_PATH,
          logRowPayload: logPayloadAfterSend,
          existingLogId: existingLog?.id,
        });
      };

      // Execute targeted LeetCode checks with bounded concurrency to respect provider limits
      let cursor = 0;
      async function worker() {
        while (cursor < eligibleProfiles.length) {
          const idx = cursor++;
          try {
            await processStudentRow(eligibleProfiles[idx]);
          } catch {
            errorCount += 1;
          }
        }
      }

      await Promise.all(
        Array.from(
          { length: Math.min(concurrency, Math.max(eligibleProfiles.length, 1)) },
          () => worker()
        )
      );

      if (pendingNotifications.length > 0) {
        const rpcRows = pendingNotifications.map((item) => ({
          recipient_id: item.recipient_id,
          recipient_role: item.recipient_role,
          notification_type: item.notification_type,
          related_record_id: item.related_record_id,
          dedupe_key: item.dedupe_key,
          delivery_status: item.delivery_status,
          title: item.title,
          message_plain: item.message_plain,
          category: item.category,
          target_path: item.target_path,
        }));

        const { data: insertedCountRaw, error: notifErr } = await deps.adminClient.rpc(
          "insert_deduped_notifications",
          { p_rows: rpcRows }
        );

        if (notifErr) {
          throw new Error(
            (notifErr as { message?: string }).message ?? "Unable to insert streak reminder notifications."
          );
        }

        const insertedCount = Number(insertedCountRaw ?? 0);
        remindersSent += Number.isFinite(insertedCount) ? insertedCount : 0;

        for (const item of pendingNotifications) {
          try {
            await upsertDailyLog(item.existingLogId, item.logRowPayload);
          } catch {
            errorCount += 1;
          }
        }
      }

      const jobStatus =
        errorCount > 0
          ? verifiedCount > 0 || remindersSent > 0 || suppressedCount > 0
            ? "PARTIAL"
            : "FAILED"
          : "SUCCESS";

      const { error: runLogErr } = await deps.adminClient
        .from("scheduled_job_runs")
        .insert({
          job_name: "SCHEDULED_LEETCODE_STREAK_GUARDIAN",
          reporting_key: reportingKey,
          status: jobStatus,
          processed_count: verifiedCount,
          skipped_count: suppressedCount + skippedDisabledCount,
          error_count: errorCount,
          summary: `Slot: ${slot}, Eligible: ${eligibleProfiles.length}, Verified: ${verifiedCount}, Completed: ${completedCount}, Suppressed: ${suppressedCount}, RemindersSent: ${remindersSent}, Disabled: ${skippedDisabledCount}, Errors: ${errorCount}`,
        });

      if (runLogErr) {
        return jsonResponse(
          {
            ok: false,
            status: "FAILED",
            telemetryRecorded: false,
            slot,
            reportingKey,
            verifiedCount,
            completedCount,
            suppressedCount,
            remindersSent,
            skippedDisabledCount,
            errorCount: errorCount + 1,
            error: "Scheduled job telemetry recording failed.",
          },
          500,
          req
        );
      }

      return jsonResponse(
        {
          ok: errorCount === 0,
          status: jobStatus,
          telemetryRecorded: true,
          slot,
          reportingKey,
          eligibleCount: eligibleProfiles.length,
          verifiedCount,
          completedCount,
          suppressedCount,
          remindersSent,
          skippedDisabledCount,
          errorCount,
        },
        jobStatus === "FAILED" && errorCount > 0 && verifiedCount === 0 ? 500 : 200,
        req
      );
    } finally {
      await releaseLeaseSafely();
    }
  } catch (err) {
    const safeMsg =
      err instanceof Error ? err.message : "Scheduled LeetCode Streak Guardian failed.";
    try {
      await deps.adminClient.from("scheduled_job_runs").insert({
        job_name: "SCHEDULED_LEETCODE_STREAK_GUARDIAN",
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
    return jsonResponse({ error: safeMsg }, 500, req);
  }
}
