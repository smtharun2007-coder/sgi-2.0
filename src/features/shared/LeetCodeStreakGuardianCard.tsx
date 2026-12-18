import * as React from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Flame,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DEFAULT_LEETCODE_EVENING_TIME,
  DEFAULT_LEETCODE_GUARDIAN_TIMEZONE,
  DEFAULT_LEETCODE_MORNING_TIME,
  SUPPORTED_GUARDIAN_TIMEZONES,
  formatReminderTime12Hour,
} from "@/domain/leetcodeStreakGuardian";
import { formatSyncTimestamp } from "@/features/shared/CodingProfileWidgets";
import type {
  ConnectedCodingPlatformRecord,
  LeetCodeDailyActivitySummary,
  LeetCodeStreakSettings,
} from "@/types/coding";

interface LeetCodeStreakGuardianCardProps {
  leetcodeRecord: ConnectedCodingPlatformRecord | undefined;
  settings: LeetCodeStreakSettings;
  dailyActivity: LeetCodeDailyActivitySummary;
  editable: boolean;
  verifying?: boolean;
  saving?: boolean;
  onVerifyActivity: () => Promise<void> | void;
  onSaveSettings: (next: {
    remindersEnabled: boolean;
    morningReminderTime: string;
    eveningReminderTime: string;
    timezone: string;
  }) => Promise<void> | void;
}

export function LeetCodeStreakGuardianCard({
  leetcodeRecord,
  settings,
  dailyActivity,
  editable,
  verifying = false,
  saving = false,
  onVerifyActivity,
  onSaveSettings,
}: LeetCodeStreakGuardianCardProps) {
  const [remindersEnabled, setRemindersEnabled] = React.useState(settings.remindersEnabled);
  const [morningTime, setMorningTime] = React.useState(
    settings.morningReminderTime || DEFAULT_LEETCODE_MORNING_TIME
  );
  const [eveningTime, setEveningTime] = React.useState(
    settings.eveningReminderTime || DEFAULT_LEETCODE_EVENING_TIME
  );
  const [timezone, setTimezone] = React.useState(
    settings.timezone || DEFAULT_LEETCODE_GUARDIAN_TIMEZONE
  );
  const [feedback, setFeedback] = React.useState("");
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    setRemindersEnabled(settings.remindersEnabled);
    setMorningTime(settings.morningReminderTime || DEFAULT_LEETCODE_MORNING_TIME);
    setEveningTime(settings.eveningReminderTime || DEFAULT_LEETCODE_EVENING_TIME);
    setTimezone(settings.timezone || DEFAULT_LEETCODE_GUARDIAN_TIMEZONE);
  }, [
    settings.remindersEnabled,
    settings.morningReminderTime,
    settings.eveningReminderTime,
    settings.timezone,
  ]);

  const isLeetCodeConnected = Boolean(leetcodeRecord?.profileUrl && leetcodeRecord?.username);

  const browserPushPermission: NotificationPermission | "unsupported" =
    typeof window !== "undefined" && typeof Notification !== "undefined"
      ? Notification.permission
      : "unsupported";

  const isDirty =
    remindersEnabled !== settings.remindersEnabled ||
    morningTime !== settings.morningReminderTime ||
    eveningTime !== settings.eveningReminderTime ||
    timezone !== settings.timezone;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback("");
    setError("");
    try {
      await onSaveSettings({
        remindersEnabled,
        morningReminderTime: morningTime,
        eveningReminderTime: eveningTime,
        timezone,
      });
      setFeedback("LeetCode Streak Guardian reminder settings saved.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to save LeetCode Streak Guardian settings."
      );
    }
  };

  const renderCompletionBadge = () => {
    if (!isLeetCodeConnected) {
      return (
        <Badge variant="outline" className="text-muted-foreground">
          Connect LeetCode First
        </Badge>
      );
    }
    if (dailyActivity.isCompleted) {
      return (
        <Badge className="gap-1 border-emerald-300 bg-emerald-500/15 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          Completed Today
        </Badge>
      );
    }
    if (dailyActivity.verificationStatus === "VERIFICATION_FAILED") {
      return (
        <Badge className="gap-1 border-amber-300 bg-amber-500/15 text-amber-800 dark:border-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3 w-3" />
          Verification Failed
        </Badge>
      );
    }
    if (dailyActivity.verificationStatus === "VERIFIED_INCOMPLETE") {
      return (
        <Badge className="gap-1 border-sky-300 bg-sky-500/15 text-sky-700 dark:border-sky-700 dark:text-sky-300">
          <Clock className="h-3 w-3" />
          Pending Today
        </Badge>
      );
    }
    return (
      <Badge variant="outline" className="text-muted-foreground">
        Not Verified Yet
      </Badge>
    );
  };

  const streakDisplay =
    dailyActivity.currentStreak !== null && dailyActivity.currentStreak !== undefined
      ? `${dailyActivity.currentStreak} day${dailyActivity.currentStreak === 1 ? "" : "s"}`
      : "Data Unavailable";
  const maxStreakDisplay =
    leetcodeRecord?.leetcode?.maxStreakDays !== null &&
    leetcodeRecord?.leetcode?.maxStreakDays !== undefined
      ? `Max Streak: ${leetcodeRecord.leetcode.maxStreakDays} day${leetcodeRecord.leetcode.maxStreakDays === 1 ? "" : "s"}`
      : "Actual current streak from submission calendar";

  return (
    <Card className="overflow-hidden border-border/90">
      <CardHeader className="flex flex-col gap-3 border-b border-border/70 bg-muted/20 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Flame className="h-4 w-4 text-amber-500" />
            <CardTitle className="text-base">LeetCode Streak Guardian</CardTitle>
            {renderCompletionBadge()}
            <Badge
              variant="outline"
              className={
                remindersEnabled
                  ? "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300"
                  : "text-muted-foreground"
              }
            >
              {remindersEnabled ? "Reminders Enabled" : "Reminders Disabled"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Targeted daily activity checks run at 8:00 AM IST &amp; 7:00 PM IST. Once at least one
            Accepted LeetCode submission is verified today ({dailyActivity.localDate}), all
            remaining reminders for today are suppressed automatically.
          </p>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!editable || !isLeetCodeConnected || verifying}
          onClick={() => void onVerifyActivity()}
          className="shrink-0 gap-1.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${verifying ? "animate-spin" : ""}`} />
          {verifying ? "Verifying Today..." : "Verify Today's Activity"}
        </Button>
      </CardHeader>

      <CardContent className="space-y-5 pt-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="text-[11px] font-medium text-muted-foreground">Current Streak</div>
            <div className="mt-1 font-mono text-lg font-bold text-foreground">{streakDisplay}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{maxStreakDisplay}</div>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="text-[11px] font-medium text-muted-foreground">
              Today&apos;s Completion Status
            </div>
            <div className="mt-1 text-sm font-semibold text-foreground">
              {!isLeetCodeConnected
                ? "Not Connected"
                : dailyActivity.isCompleted
                  ? "Completed — Reminders Suppressed"
                  : dailyActivity.verificationStatus === "VERIFICATION_FAILED"
                    ? "Unable to Verify Safely"
                    : dailyActivity.verificationStatus === "VERIFIED_INCOMPLETE"
                      ? "Solve 1 Accepted Problem"
                      : "Awaiting Verification"}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Date: {dailyActivity.localDate} ({dailyActivity.timezone})
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="text-[11px] font-medium text-muted-foreground">
              Today&apos;s Accepted Problems
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-foreground">
              {isLeetCodeConnected ? dailyActivity.acceptedProblemCount : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Counted strictly from Accepted timestamps
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="text-[11px] font-medium text-muted-foreground">
              Last Activity Verification
            </div>
            <div className="mt-1 text-xs font-semibold text-foreground">
              {dailyActivity.lastVerifiedAt
                ? formatSyncTimestamp(dailyActivity.lastVerifiedAt)
                : "Not verified yet"}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Schedule: {formatReminderTime12Hour(morningTime)} &amp;{" "}
              {formatReminderTime12Hour(eveningTime)}
            </div>
          </div>
        </div>

        {dailyActivity.verificationError &&
          dailyActivity.verificationStatus === "VERIFICATION_FAILED" && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:text-amber-300"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">
                  Last verification failed: {dailyActivity.verificationError}
                </div>
                <div className="text-[11px] opacity-90">
                  Existing streak data was preserved and false shortage reminders were suppressed.
                </div>
              </div>
            </div>
          )}

        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => void handleSave(e)}
          className="space-y-4 rounded-lg border border-border/70 bg-muted/20 p-3.5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                {remindersEnabled ? (
                  <Bell className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <BellOff className="h-3.5 w-3.5 text-muted-foreground" />
                )}
                Daily Streak Reminder Preferences
              </div>
              <p className="text-[11px] text-muted-foreground">
                Delivered via SGI internal notifications and browser Web Push (when permitted).
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={remindersEnabled}
                disabled={!editable || saving}
                onChange={(e) => setRemindersEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              <span>{remindersEnabled ? "Enabled" : "Disabled"}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="guardian-morning-time" className="text-xs">
                Morning Reminder Time ({formatReminderTime12Hour(morningTime)})
              </Label>
              <Input
                id="guardian-morning-time"
                type="time"
                value={morningTime}
                disabled={!editable || saving}
                onChange={(e) => setMorningTime(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="guardian-evening-time" className="text-xs">
                Evening Reminder Time ({formatReminderTime12Hour(eveningTime)})
              </Label>
              <Input
                id="guardian-evening-time"
                type="time"
                value={eveningTime}
                disabled={!editable || saving}
                onChange={(e) => setEveningTime(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="guardian-timezone" className="text-xs">
                Evaluation Timezone
              </Label>
              <select
                id="guardian-timezone"
                value={timezone}
                disabled={!editable || saving}
                onChange={(e) => setTimezone(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {SUPPORTED_GUARDIAN_TIMEZONES.map((tzOpt) => (
                  <option key={tzOpt.value} value={tzOpt.value}>
                    {tzOpt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-primary" />
              <span>
                Web Push status:{" "}
                <strong className="text-foreground">{browserPushPermission}</strong>.{" "}
                <Link
                  to="/notifications?tab=preferences"
                  className="font-medium text-primary hover:underline"
                >
                  Manage Web Push permissions
                </Link>
              </span>
            </div>

            <Button
              type="submit"
              size="sm"
              disabled={!editable || saving || !isDirty}
              className="shrink-0 text-xs"
            >
              {saving ? "Saving Settings..." : "Save Reminder Settings"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
