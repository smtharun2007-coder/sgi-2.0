import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Code2,
  ExternalLink,
  FolderGit2,
  GitFork,
  GraduationCap,
  Link2Off,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Star,
  Trophy,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { getManualRefreshRemainingSeconds } from "@/domain/codingProfileRules";
import { formatDateDDMMYYYY, formatDateTime12h } from "@/lib/dateTimeFormat";
import type {
  CodingClaimStatus,
  CodingPlatform,
  CodingSyncStatus,
  ConnectedCodingPlatformRecord,
} from "@/types/coding";

export function formatSyncTimestamp(iso: string | null): string {
  if (!iso) return "Never synced";
  return formatDateTime12h(iso, iso);
}

export function SyncStatusBadge({ status }: { status: CodingSyncStatus }) {
  switch (status) {
    case "Synced":
      return (
        <Badge className="gap-1 border-emerald-300 bg-emerald-500/15 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          Synced
        </Badge>
      );
    case "Connected":
      return (
        <Badge className="gap-1 border-sky-300 bg-sky-500/15 text-sky-700 dark:border-sky-700 dark:text-sky-300">
          <CheckCircle2 className="h-3 w-3" />
          Connected
        </Badge>
      );
    case "Syncing":
      return (
        <Badge className="gap-1 border-indigo-300 bg-indigo-500/15 text-indigo-700 dark:border-indigo-700 dark:text-indigo-300">
          <Loader2 className="h-3 w-3 animate-spin" />
          Syncing
        </Badge>
      );
    case "Sync Failed":
      return (
        <Badge className="gap-1 border-rose-300 bg-rose-500/15 text-rose-700 dark:border-rose-700 dark:text-rose-300">
          <XCircle className="h-3 w-3" />
          Sync Failed
        </Badge>
      );
    case "Data Unavailable":
      return (
        <Badge className="gap-1 border-amber-300 bg-amber-500/15 text-amber-700 dark:border-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3 w-3" />
          Data Unavailable
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-muted-foreground">
          Not Connected
        </Badge>
      );
  }
}

export function ClaimStatusBadge({ status }: { status: CodingClaimStatus }) {
  if (status === "Mentor Verified") {
    return (
      <Badge className="border-emerald-300 bg-emerald-500/15 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
        Mentor Verified
      </Badge>
    );
  }
  if (status === "Rejected") {
    return (
      <Badge className="border-rose-300 bg-rose-500/15 text-rose-700 dark:border-rose-700 dark:text-rose-300">
        Rejected
      </Badge>
    );
  }
  return (
    <Badge className="border-amber-300 bg-amber-500/15 text-amber-700 dark:border-amber-700 dark:text-amber-300">
      Student Submitted
    </Badge>
  );
}

function PlatformIcon({ platform }: { platform: CodingPlatform }) {
  if (platform === "LeetCode") return <Code2 className="h-4 w-4 text-amber-600 dark:text-amber-400" />;
  if (platform === "HackerRank") return <Award className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
  if (platform === "CodeChef") return <Trophy className="h-4 w-4 text-orange-600 dark:text-orange-400" />;
  if (platform === "W3Schools") return <GraduationCap className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
  return <FolderGit2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />;
}

function getPlatformPlaceholder(platform: CodingPlatform): string {
  if (platform === "LeetCode") return "https://leetcode.com/u/your_username/";
  if (platform === "HackerRank") return "https://www.hackerrank.com/profile/your_username";
  if (platform === "CodeChef") return "https://www.codechef.com/users/your_username";
  if (platform === "W3Schools") return "https://www.w3profile.com/your_username";
  return "https://github.com/your-username";
}

interface PlatformSectionCardProps {
  record: ConnectedCodingPlatformRecord;
  editable?: boolean;
  draftUrl?: string;
  onDraftUrlChange?: (next: string) => void;
  onConnect?: () => void;
  onRefresh?: () => void;
  onDisconnect?: () => void;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
  connectionError?: string;
  nowMs?: number;
}

export function PlatformDetailCard({
  record,
  editable = false,
  draftUrl = "",
  onDraftUrlChange,
  onConnect,
  onRefresh,
  onDisconnect,
  onSubmitManualClaim,
  connectionError,
  nowMs = Date.now(),
}: PlatformSectionCardProps) {
  const isConnected = Boolean(record.profileUrl && record.username);
  const cooldownSeconds = getManualRefreshRemainingSeconds(record, nowMs);
  const isSyncing = record.syncStatus === "Syncing";

  return (
    <Card className="overflow-hidden border-border/90">
      <CardHeader className="flex flex-col gap-3 border-b border-border/70 bg-muted/20 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <PlatformIcon platform={record.platform} />
            <CardTitle className="text-base">{record.platform}</CardTitle>
            <SyncStatusBadge status={record.syncStatus} />
            {record.snapshotSource === "live_public_api" && (
              <Badge variant="outline" className="text-[10px]">
                Automatically Retrieved
              </Badge>
            )}
          </div>
          {isConnected && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="font-mono font-semibold text-foreground">@{record.username}</span>
              <a
                href={record.profileUrl!}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                Open Profile
                <ExternalLink className="h-3 w-3" />
              </a>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                Last successful sync: {formatSyncTimestamp(record.lastSuccessfulSyncAt)}
              </span>
            </div>
          )}
        </div>

        {editable && isConnected && (
          <div className="flex flex-wrap items-center gap-2">
            {onRefresh && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isSyncing || cooldownSeconds > 0}
                onClick={onRefresh}
                className="h-8 gap-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                {isSyncing
                  ? "Syncing..."
                  : cooldownSeconds > 0
                    ? `Wait ${cooldownSeconds}s`
                    : `Refresh ${record.platform}`}
              </Button>
            )}
            {onDisconnect && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSyncing}
                onClick={onDisconnect}
                className="h-8 gap-1 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-700"
              >
                <Link2Off className="h-3.5 w-3.5" />
                Disconnect
              </Button>
            )}
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-4 pt-4">
        {/* URL-Only Connection Controls */}
        {editable && (
          <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                value={draftUrl}
                onChange={(e) => onDraftUrlChange?.(e.target.value)}
                placeholder={getPlatformPlaceholder(record.platform)}
                aria-label={`${record.platform} Profile URL`}
                className="flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                size="sm"
                disabled={isSyncing}
                onClick={onConnect}
                className="shrink-0 text-xs"
              >
                {isConnected ? "Update & Sync URL" : "Connect Profile"}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              URL-only public connection (no passwords, OAuth, cookies, or access tokens collected).
              {record.nextScheduledSyncAt && isConnected
                ? ` Auto-sync scheduled every 24h (next: ${formatSyncTimestamp(record.nextScheduledSyncAt)}).`
                : ""}
            </p>
            {connectionError && (
              <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                {connectionError}
              </p>
            )}
          </div>
        )}

        {/* Platform Error / Limitation Banner (Retains previous snapshot if any) */}
        {record.lastError && isConnected && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
              record.syncStatus === "Sync Failed"
                ? "border-rose-300 bg-rose-500/10 text-rose-700 dark:border-rose-700 dark:text-rose-300"
                : "border-amber-300 bg-amber-500/10 text-amber-800 dark:border-amber-700 dark:text-amber-300"
            }`}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5">
              <div className="font-medium">{record.lastError}</div>
              {record.snapshotSource === "live_public_api" && record.lastSuccessfulSyncAt && (
                <div className="text-[11px] opacity-90">
                  Displaying last successfully synchronized snapshot from{" "}
                  {formatSyncTimestamp(record.lastSuccessfulSyncAt)}.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Loading Skeleton while fetching */}
        {isSyncing && record.snapshotSource === "none" ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        ) : !isConnected ? (
          <EmptyState
            icon={Code2}
            title={`${record.platform} Profile Not Connected`}
            description={
              editable
                ? `Enter your public ${record.platform} profile URL above to retrieve available public statistics.`
                : `This student has not connected a ${record.platform} profile URL yet.`
            }
          />
        ) : record.platform === "LeetCode" ? (
          <LeetCodeBody record={record} onSubmitManualClaim={onSubmitManualClaim} />
        ) : record.platform === "HackerRank" ? (
          <HackerRankBody record={record} onSubmitManualClaim={onSubmitManualClaim} />
        ) : record.platform === "CodeChef" ? (
          <CodeChefBody record={record} onSubmitManualClaim={onSubmitManualClaim} />
        ) : record.platform === "W3Schools" ? (
          <W3SchoolsBody record={record} onSubmitManualClaim={onSubmitManualClaim} />
        ) : (
          <GitHubBody record={record} onSubmitManualClaim={onSubmitManualClaim} />
        )}
      </CardContent>
    </Card>
  );
}

function MetricBox({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string | number | null | undefined;
  tone?: "default" | "emerald" | "amber" | "rose";
}) {
  const unavailable = value === null || value === undefined || value === "";
  const valueClass = unavailable
    ? "text-xs font-medium text-muted-foreground"
    : tone === "emerald"
      ? "font-mono text-lg font-bold text-emerald-600 dark:text-emerald-400"
      : tone === "amber"
        ? "font-mono text-lg font-bold text-amber-600 dark:text-amber-400"
        : tone === "rose"
          ? "font-mono text-lg font-bold text-rose-600 dark:text-rose-400"
          : "font-mono text-lg font-bold text-foreground";

  return (
    <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className={`mt-1 ${valueClass}`}>{unavailable ? "Data Unavailable" : value}</div>
    </div>
  );
}

function LeetCodeBody({
  record,
  onSubmitManualClaim,
}: {
  record: ConnectedCodingPlatformRecord;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
}) {
  const lc = record.leetcode;
  const total = lc?.totalSolved ?? null;
  const easy = lc?.easySolved ?? null;
  const medium = lc?.mediumSolved ?? null;
  const hard = lc?.hardSolved ?? null;
  const denom = total && total > 0 ? total : (easy ?? 0) + (medium ?? 0) + (hard ?? 0);
  const lcBadges = lc?.badges ?? [];
  const lcBadgeCount =
    lc?.totalBadges !== null && lc?.totalBadges !== undefined
      ? lc.totalBadges
      : lc?.badges
        ? lcBadges.length
        : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <MetricBox label="Total Solved" value={total} />
        <MetricBox label="Easy Solved" value={easy} tone="emerald" />
        <MetricBox label="Medium Solved" value={medium} tone="amber" />
        <MetricBox label="Hard Solved" value={hard} tone="rose" />
        <MetricBox
          label="Current Streak"
          value={
            lc?.activeStreakDays !== null && lc?.activeStreakDays !== undefined
              ? `${lc.activeStreakDays} days`
              : null
          }
        />
        <MetricBox
          label="Max Streak"
          value={
            lc?.maxStreakDays !== null && lc?.maxStreakDays !== undefined
              ? `${lc.maxStreakDays} days`
              : null
          }
        />
        <MetricBox label="Contest Rating" value={lc?.contestRating} />
        <MetricBox label="Badges" value={lcBadgeCount} tone="amber" />
      </div>

      {denom > 0 && easy !== null && medium !== null && hard !== null && (
        <div className="space-y-1.5">
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span>Difficulty Distribution (Retrieved)</span>
            <span>
              {easy} Easy · {medium} Medium · {hard} Hard
            </span>
          </div>
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="bg-emerald-500"
              style={{ width: `${(easy / denom) * 100}%` }}
              title={`Easy: ${easy}`}
            />
            <div
              className="bg-amber-500"
              style={{ width: `${(medium / denom) * 100}%` }}
              title={`Medium: ${medium}`}
            />
            <div
              className="bg-rose-500"
              style={{ width: `${(hard / denom) * 100}%` }}
              title={`Hard: ${hard}`}
            />
          </div>
        </div>
      )}

      {/* Earned LeetCode Badges */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            Earned Badges
          </span>
          {lcBadgeCount !== null && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {lcBadgeCount} earned
            </Badge>
          )}
        </div>
        {lcBadges.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {lcBadges.map((b, idx) => (
              <div
                key={b.id ?? `${b.name}-${idx}`}
                className="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs"
              >
                {b.iconUrl && /^https:\/\//i.test(b.iconUrl) ? (
                  <img
                    src={b.iconUrl}
                    alt={b.displayName || b.name}
                    className="h-7 w-7 shrink-0 object-contain"
                  />
                ) : (
                  <Award className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-semibold text-foreground">
                      {b.displayName || b.name}
                    </span>
                    {b.category && (
                      <Badge variant="outline" className="text-[10px]">
                        {b.category}
                      </Badge>
                    )}
                  </div>
                  {b.creationDate && (
                    <div className="text-[11px] text-muted-foreground">
                      Earned: {formatDateDDMMYYYY(b.creationDate)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : lcBadgeCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No LeetCode badges earned yet on this public profile.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Badge details unavailable — click Refresh LeetCode to sync earned badges.
          </p>
        )}
      </div>

      <div className="space-y-1.5 border-t border-border/70 pt-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground">Recent Accepted Highlights</span>
          {onSubmitManualClaim && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onSubmitManualClaim("LeetCode")}
              className="h-7 text-xs text-primary"
            >
              Submit Missing Stat for Mentor Verification
            </Button>
          )}
        </div>
        {lc && lc.recentHighlights.length > 0 ? (
          <ul className="space-y-1 text-xs">
            {lc.recentHighlights.map((item, idx) => (
              <li
                key={`${item.title}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-1.5"
              >
                <span className="font-medium text-foreground">{item.title}</span>
                <span className="text-[11px] text-muted-foreground">
                  {[item.difficulty, item.acceptanceStatus].filter(Boolean).join(" · ") || "Accepted"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            Recent submission highlights unavailable from permitted public endpoints.
          </p>
        )}
      </div>
    </div>
  );
}

function HackerRankBody({
  record,
  onSubmitManualClaim,
}: {
  record: ConnectedCodingPlatformRecord;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
}) {
  const hr = record.hackerrank;
  const certs = hr?.certifications ?? [];
  const certCount =
    hr?.totalCertifications !== null && hr?.totalCertifications !== undefined
      ? hr.totalCertifications
      : hr?.certifications
        ? certs.length
        : null;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricBox label="Total Badges" value={hr?.totalBadges} />
        <MetricBox
          label="Problem Solving"
          value={
            hr?.problemSolvingStars !== null && hr?.problemSolvingStars !== undefined
              ? `${hr.problemSolvingStars}★`
              : null
          }
          tone="amber"
        />
        <MetricBox label="My Certifications" value={certCount} tone="emerald" />
        <MetricBox
          label="Skill Badges"
          value={hr && hr.skillBadges.length > 0 ? hr.skillBadges.join(", ") : null}
        />
      </div>

      {hr && hr.badges.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {hr.badges.map((b, idx) => (
            <Badge key={`${b.name}-${idx}`} variant="outline" className="text-xs">
              {b.name}
              {b.level ? ` (${b.level})` : ""}
            </Badge>
          ))}
        </div>
      )}

      {/* Earned HackerRank Skill Certifications ("My Certifications") */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            My Certifications (HackerRank Skill Certificates)
          </span>
          {certCount !== null && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {certCount} earned
            </Badge>
          )}
        </div>
        {certs.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {certs.map((cert, idx) => (
              <div
                key={cert.id ?? `${cert.title}-${idx}`}
                className="flex flex-col justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Award className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-semibold text-foreground">{cert.title}</span>
                      {cert.level && (
                        <Badge variant="success" className="text-[10px]">
                          {cert.level}
                        </Badge>
                      )}
                    </div>
                    {cert.description && (
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        {cert.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      {cert.completedAt && (
                        <span>Earned: {formatDateDDMMYYYY(cert.completedAt)}</span>
                      )}
                      {cert.id && (
                        <span className="font-mono text-[10px]">ID: {cert.id}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {cert.verifyUrl && (
                      <a
                        href={cert.verifyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                      >
                        Verify
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {cert.imageUrl && (
                      <a
                        href={cert.imageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary hover:underline"
                      >
                        Certificate
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : certCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No earned HackerRank skill certifications found yet on this public profile.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Certification details unavailable — click Refresh HackerRank or submit manual proof below.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-xs text-muted-foreground">
        <span>
          {hr && hr.challengeHighlights.length > 0
            ? `Highlights: ${hr.challengeHighlights.join(" · ")}`
            : "Public challenge/badge details unavailable where HackerRank restricts public endpoints."}
        </span>
        {onSubmitManualClaim && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onSubmitManualClaim("HackerRank")}
            className="h-7 text-xs"
          >
            Submit HackerRank Proof for Mentor Review
          </Button>
        )}
      </div>
    </div>
  );
}

function GitHubBody({
  record,
  onSubmitManualClaim,
}: {
  record: ConnectedCodingPlatformRecord;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
}) {
  const gh = record.github;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox label="Public Repositories" value={gh?.publicRepoCount} />
        <MetricBox label="Annual Contributions" value={gh?.annualContributions} />
        <MetricBox label="Total Repo Stars" value={gh?.totalStars} tone="amber" />
        <MetricBox
          label="Top Languages"
          value={gh && gh.topLanguages.length > 0 ? gh.topLanguages.join(", ") : null}
        />
      </div>

      {/* Repository Highlights */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            Public Repository Highlights
          </span>
          <span className="text-[11px] text-muted-foreground">
            Academic projects remain verified separately in SGI Projects
          </span>
        </div>

        {gh && gh.repositories.length > 0 ? (
          <div className="grid gap-2.5 md:grid-cols-2">
            {gh.repositories.map((repo) => (
              <div
                key={repo.name}
                className="flex flex-col justify-between rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline"
                    >
                      {repo.name}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    {repo.language && (
                      <Badge variant="outline" className="text-[10px]">
                        {repo.language}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                    {repo.description || "No public repository description."}
                  </p>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Star className="h-3 w-3 text-amber-500" />
                    {repo.stars}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <GitFork className="h-3 w-3" />
                    {repo.forks}
                  </span>
                  <span>
                    Updated{" "}
                    {new Date(repo.updatedAt).toLocaleDateString("en-IN", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                    })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No public repository highlights available.
          </p>
        )}
      </div>

      {/* Recent Public Activity */}
      <div className="space-y-1.5 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">Recent Public Activity</span>
          {onSubmitManualClaim && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onSubmitManualClaim("GitHub")}
              className="h-7 text-xs text-primary"
            >
              Submit Contribution Screenshot for Review
            </Button>
          )}
        </div>
        {gh && gh.recentActivity.length > 0 ? (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {gh.recentActivity.map((act, idx) => (
              <li key={idx}>&bull; {act}</li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            Recent public commit/activity events unavailable.
          </p>
        )}
      </div>
    </div>
  );
}

function CodeChefBody({
  record,
  onSubmitManualClaim,
}: {
  record: ConnectedCodingPlatformRecord;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
}) {
  const cc = record.codechef;
  const recentContests = cc?.recentContests ?? [];
  const ccBadges = cc?.badges ?? [];
  const ccBadgeCount =
    cc?.totalBadges !== null && cc?.totalBadges !== undefined
      ? cc.totalBadges
      : cc?.badges
        ? ccBadges.length
        : null;
  const ccCerts = cc?.certificates ?? [];
  const ccCertCount =
    cc?.totalCertificates !== null && cc?.totalCertificates !== undefined
      ? cc.totalCertificates
      : cc?.certificates
        ? ccCerts.length
        : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <MetricBox label="Problems Solved" value={cc?.totalSolved} tone="emerald" />
        <MetricBox
          label="Daily Streak"
          value={
            cc?.currentStreakDays !== null && cc?.currentStreakDays !== undefined
              ? `${cc.currentStreakDays} days`
              : null
          }
          tone="amber"
        />
        <MetricBox
          label="Max Streak"
          value={
            cc?.maxStreakDays !== null && cc?.maxStreakDays !== undefined
              ? `${cc.maxStreakDays} days`
              : null
          }
        />
        <MetricBox
          label="Daily Total (Heatmap)"
          value={
            cc?.dailySubmissionsTotal !== null && cc?.dailySubmissionsTotal !== undefined
              ? cc.activeDaysCount !== null && cc.activeDaysCount !== undefined
                ? `${cc.dailySubmissionsTotal} (${cc.activeDaysCount}d)`
                : cc.dailySubmissionsTotal
              : null
          }
        />
        <MetricBox label="Badges" value={ccBadgeCount} tone="amber" />
        <MetricBox label="Certificates" value={ccCertCount} tone="emerald" />
        <MetricBox label="Current Rating" value={cc?.currentRating} />
        <MetricBox label="Star Tier" value={cc?.stars} tone="amber" />
        <MetricBox label="Highest Rating" value={cc?.highestRating} />
        <MetricBox label="Contests" value={cc?.contestsParticipated} />
        <MetricBox
          label="Global Rank"
          value={
            cc?.globalRank !== null && cc?.globalRank !== undefined
              ? `#${cc.globalRank.toLocaleString("en-IN")}`
              : null
          }
        />
        <MetricBox
          label="Country Rank"
          value={
            cc?.countryRank !== null && cc?.countryRank !== undefined
              ? `#${cc.countryRank.toLocaleString("en-IN")}`
              : null
          }
        />
      </div>

      {/* Earned CodeChef Badges */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">Earned Badges</span>
          {ccBadgeCount !== null && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {ccBadgeCount} earned
            </Badge>
          )}
        </div>
        {ccBadges.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {ccBadges.map((b, idx) => (
              <div
                key={`${b.title}-${idx}`}
                className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs"
              >
                {b.imageUrl && /^https:\/\//i.test(b.imageUrl) ? (
                  <img
                    src={b.imageUrl}
                    alt={b.title}
                    className="mt-0.5 h-7 w-7 shrink-0 object-contain"
                  />
                ) : (
                  <Award className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-foreground">{b.title}</div>
                  {b.description && (
                    <p className="text-[11px] leading-snug text-muted-foreground">
                      {b.description}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : ccBadgeCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No CodeChef badges earned yet on this public profile.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Badge details unavailable — click Refresh CodeChef to sync earned badges.
          </p>
        )}
      </div>

      {/* My Certificates & Completed Paths */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            My Certificates &amp; Completed Paths
          </span>
          {ccCertCount !== null && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {ccCertCount} earned
            </Badge>
          )}
        </div>
        {ccCerts.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {ccCerts.map((cert, idx) => (
              <div
                key={`${cert.title}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Award className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-semibold text-foreground">{cert.title}</span>
                    {cert.category && (
                      <Badge variant="success" className="text-[10px]">
                        {cert.category}
                      </Badge>
                    )}
                  </div>
                  {cert.completedAt && (
                    <div className="text-[11px] text-muted-foreground">
                      Earned: {formatDateDDMMYYYY(cert.completedAt)}
                    </div>
                  )}
                </div>
                {cert.verifyUrl && (
                  <a
                    href={cert.verifyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
                  >
                    Verify
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        ) : ccCertCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No public CodeChef certificates found yet — you can also submit certificate proof for Mentor verification below.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Certificate details unavailable — click Refresh CodeChef or submit manual proof below.
          </p>
        )}
      </div>

      <div className="space-y-1.5 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">Recent Rated Contests</span>
          {onSubmitManualClaim && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onSubmitManualClaim("CodeChef")}
              className="h-7 text-xs text-primary"
            >
              Submit CodeChef Proof for Mentor Review
            </Button>
          )}
        </div>
        {recentContests.length > 0 ? (
          <ul className="space-y-1 text-xs">
            {recentContests.map((contest, idx) => (
              <li
                key={`${contest.code || contest.name}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-1.5"
              >
                <span className="font-medium text-foreground">{contest.name}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  Rating {contest.rating}
                  {contest.rank ? ` · Rank #${contest.rank}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            Recent contest rating history unavailable or no rated contests participated yet.
          </p>
        )}
      </div>
    </div>
  );
}

function W3SchoolsBody({
  record,
  onSubmitManualClaim,
}: {
  record: ConnectedCodingPlatformRecord;
  onSubmitManualClaim?: (platform: CodingPlatform) => void;
}) {
  const w3 = record.w3schools;
  const courses = w3?.courses ?? [];
  const certs = w3?.certificates ?? [];
  const interests = w3?.interests ?? [];
  const courseCount =
    w3?.totalCourses !== null && w3?.totalCourses !== undefined
      ? w3.totalCourses
      : w3?.courses
        ? courses.length
        : null;
  const certCount =
    w3?.totalCertificates !== null && w3?.totalCertificates !== undefined
      ? w3.totalCertificates
      : w3?.certificates
        ? certs.length
        : null;
  const maxCourseActivities = courses.reduce((max, c) => Math.max(max, c.activities), 0);
  const totalCourseActivities = courses.reduce((sum, c) => sum + c.activities, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox label="Total Points (XP)" value={w3?.totalPoints} tone="emerald" />
        <MetricBox label="Courses Tracked" value={courseCount} tone="amber" />
        <MetricBox label="Lessons Read" value={w3?.lessonsRead} />
        <MetricBox label="Certificates" value={certCount} tone="emerald" />
        <MetricBox label="Exercise Points" value={w3?.exercisePoints} />
        <MetricBox label="Quiz Points" value={w3?.quizPoints} />
        <MetricBox label="Challenges" value={w3?.completedChallenges} />
        <MetricBox label="Stars" value={w3?.stars} tone="amber" />
      </div>

      {/* All Tracked W3Schools Courses & Activity Details */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            Courses &amp; Skill Progress
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {courseCount !== null && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {courseCount} course{courseCount === 1 ? "" : "s"}
              </Badge>
            )}
            {totalCourseActivities > 0 && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {totalCourseActivities} total activities
              </Badge>
            )}
          </div>
        </div>
        {courses.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {courses.map((course, idx) => {
              const widthPct =
                maxCourseActivities > 0
                  ? Math.max(8, Math.round((course.activities / maxCourseActivities) * 100))
                  : 0;
              const sharePct =
                totalCourseActivities > 0
                  ? Math.round((course.activities / totalCourseActivities) * 100)
                  : null;
              return (
                <div
                  key={`${course.id || course.name}-${idx}`}
                  className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GraduationCap className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span className="truncate font-semibold text-foreground">
                        {course.name}
                      </span>
                      {course.id && course.id.toLowerCase() !== course.name.toLowerCase() && (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {course.id}
                        </Badge>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {course.activities} {course.activities === 1 ? "activity" : "activities"}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-1.5 rounded-full bg-emerald-500"
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  {sharePct !== null && (
                    <div className="text-[10px] text-muted-foreground">
                      {sharePct}% of tracked W3Schools course activity
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : courseCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No public W3Schools course progress listed yet on this profile.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Course details unavailable — ensure Public Profile is published on w3profile.com and click Refresh W3Schools.
          </p>
        )}
      </div>

      {interests.length > 0 && (
        <div className="space-y-1.5 border-t border-border/70 pt-3">
          <span className="text-xs font-semibold text-foreground">Learning Interests</span>
          <div className="flex flex-wrap gap-1.5">
            {interests.map((tag, idx) => (
              <Badge key={`${tag}-${idx}`} variant="outline" className="text-[11px]">
                {tag}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {/* Earned W3Schools Certificates */}
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            Earned W3Schools Certificates
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {certCount !== null && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {certCount} earned
              </Badge>
            )}
            {onSubmitManualClaim && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onSubmitManualClaim("W3Schools")}
                className="h-7 text-xs text-primary"
              >
                Submit W3Schools Proof for Mentor Review
              </Button>
            )}
          </div>
        </div>
        {certs.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {certs.map((cert, idx) => (
              <div
                key={cert.id ?? `${cert.title}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Award className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-semibold text-foreground">{cert.title}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {cert.dateCompleted && (
                      <span>Earned: {formatDateDDMMYYYY(cert.dateCompleted)}</span>
                    )}
                    {cert.id && <span className="font-mono text-[10px]">ID: {cert.id}</span>}
                  </div>
                </div>
                {cert.verifyUrl && (
                  <a
                    href={cert.verifyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
                  >
                    Verify
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        ) : certCount === 0 ? (
          <p className="text-xs text-muted-foreground">
            No public W3Schools certificates listed yet — submit certificate proof above for Mentor verification if needed.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Certificate details unavailable — click Refresh W3Schools or submit manual proof above.
          </p>
        )}
      </div>
    </div>
  );
}
