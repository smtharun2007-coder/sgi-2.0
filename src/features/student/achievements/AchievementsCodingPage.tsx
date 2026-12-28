import * as React from "react";
import {
  Award,
  CheckCircle2,
  Clock,
  Code2,
  FolderGit2,
  GraduationCap,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Trophy,
  Upload,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  connectLiveCodingProfile,
  disconnectLiveCodingProfile,
  fetchLiveLeetCodeStreakGuardianBundle,
  fetchLiveStudentCodingBundle,
  resolveLiveAttachmentSignedUrl,
  saveLiveLeetCodeStreakSettings,
  submitLiveCodingManualClaim,
  triggerLiveCodingProfileSync,
} from "@/services/liveStudentPortalService";
import {
  buildFallbackDailyActivityFromSnapshot,
  createDefaultLeetCodeStreakSettings,
  DEFAULT_LEETCODE_GUARDIAN_TIMEZONE,
  validateGuardianReminderTime,
} from "@/domain/leetcodeStreakGuardian";
import { LeetCodeStreakGuardianCard } from "@/features/shared/LeetCodeStreakGuardianCard";
import { validateAnnouncementImageFile } from "@/domain/announcementSanitizer";
import {
  ClaimStatusBadge,
  PlatformDetailCard,
  formatSyncTimestamp,
} from "@/features/shared/CodingProfileWidgets";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import {
  DuplicateCodingProfileError,
  connectCodingProfile,
  disconnectCodingProfile,
  getStudentPlatformRecords,
  loadCodingProfilesState,
  submitManualCodingClaim,
  subscribeCodingProfiles,
  syncAllStudentPlatforms,
  syncSinglePlatform,
} from "@/services/codingProfileStore";
import { getResolvedStudentProfile } from "@/services/mockStudentDatabase";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  CODING_PLATFORMS,
} from "@/domain/codingProfileRules";
import type { CodingPlatform } from "@/types/coding";

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Unable to read ${file.name}.`));
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

export function AchievementsCodingPage() {
  const { session } = useMockAuth();
  const isLiveStudent = session?.role === "student" && session?.authMode === "supabase";
  const isLiveMode = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveMode && canMutatePreviewModule(session);

  const {
    data: liveCodingBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLiveCoding,
  } = usePortalQuery(
    () => (isLiveStudent && session ? fetchLiveStudentCodingBundle(session) : Promise.resolve(null)),
    [isLiveStudent, session?.userId, session?.authMode]
  );

  const liveLcForDeps = liveCodingBundle?.records?.find((r) => r.platform === "LeetCode");
  const {
    data: liveGuardianBundle,
    reload: reloadLiveGuardian,
  } = usePortalQuery(
    () =>
      isLiveStudent && session
        ? fetchLiveLeetCodeStreakGuardianBundle(session, liveLcForDeps)
        : Promise.resolve(null),
    [
      isLiveStudent,
      session?.userId,
      session?.authMode,
      liveLcForDeps?.username,
      liveLcForDeps?.lastSuccessfulSyncAt,
      liveLcForDeps?.lastAttemptedSyncAt,
    ]
  );

  const [liveEvidenceFile, setLiveEvidenceFile] = React.useState<File | null>(null);
  const [liveSubmittingClaim, setLiveSubmittingClaim] = React.useState(false);
  const [liveSavingGuardian, setLiveSavingGuardian] = React.useState(false);
  const [liveVerifyingLeetCode, setLiveVerifyingLeetCode] = React.useState(false);
  const [liveDraftUrls, setLiveDraftUrls] = React.useState<Record<CodingPlatform, string>>({
    LeetCode: "",
    HackerRank: "",
    CodeChef: "",
    W3Schools: "",
    GitHub: "",
  });
  const [livePlatformBusy, setLivePlatformBusy] = React.useState<CodingPlatform | null>(null);

  React.useEffect(() => {
    if (!isLiveStudent || !liveCodingBundle) return;
    const recs = liveCodingBundle.records;
    setLiveDraftUrls({
      LeetCode: recs.find((r) => r.platform === "LeetCode")?.profileUrl ?? "",
      HackerRank: recs.find((r) => r.platform === "HackerRank")?.profileUrl ?? "",
      CodeChef: recs.find((r) => r.platform === "CodeChef")?.profileUrl ?? "",
      W3Schools: recs.find((r) => r.platform === "W3Schools")?.profileUrl ?? "",
      GitHub: recs.find((r) => r.platform === "GitHub")?.profileUrl ?? "",
    });
  }, [isLiveStudent, liveCodingBundle]);

  const profile = React.useMemo(
    () => (isLiveMode ? null : getResolvedStudentProfile()),
    [isLiveMode]
  );
  const studentRollNo =
    session?.role === "student" ? session.identifier : profile?.rollNo ?? "";
  const studentName =
    session?.role === "student" ? session.name : profile?.name ?? "";
  const assignedMentorId = profile?.mentorId ?? session?.mentorCode ?? "Assigned Mentor";

  const [storeState, setStoreState] = React.useState<ReturnType<typeof loadCodingProfilesState> | null>(
    () => (isLiveMode ? null : loadCodingProfilesState())
  );
  React.useEffect(() => {
    if (isLiveMode) return;
    setStoreState(loadCodingProfilesState());
    return subscribeCodingProfiles(() => setStoreState(loadCodingProfilesState()));
  }, [isLiveMode]);

  // Re-render tick only while a manual cooldown timer is active
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const records = React.useMemo(
    () =>
      isLiveMode || !storeState
        ? CODING_PLATFORMS.map((platform) => ({
            studentRollNo,
            platform,
            profileUrl: null,
            username: null,
            syncStatus: "Not Connected" as const,
            lastAttemptedSyncAt: null,
            lastSuccessfulSyncAt: null,
            nextScheduledSyncAt: null,
            lastError: null,
            snapshotSource: "none" as const,
            leetcode: null,
            hackerrank: null,
            github: null,
            codechef: null,
            w3schools: null,
          }))
        : getStudentPlatformRecords(storeState, studentRollNo),
    [isLiveMode, storeState, studentRollNo]
  );
  const lcRec = records.find((r) => r.platform === "LeetCode")!;
  const hrRec = records.find((r) => r.platform === "HackerRank")!;
  const ccRec = records.find((r) => r.platform === "CodeChef")!;
  const w3Rec = records.find((r) => r.platform === "W3Schools")!;
  const ghRec = records.find((r) => r.platform === "GitHub")!;

  const [draftUrls, setDraftUrls] = React.useState<Record<CodingPlatform, string>>(() => ({
    LeetCode: lcRec.profileUrl ?? "",
    HackerRank: hrRec.profileUrl ?? "",
    CodeChef: ccRec.profileUrl ?? "",
    W3Schools: w3Rec.profileUrl ?? "",
    GitHub: ghRec.profileUrl ?? "",
  }));

  React.useEffect(() => {
    setDraftUrls({
      LeetCode: lcRec.profileUrl ?? "",
      HackerRank: hrRec.profileUrl ?? "",
      CodeChef: ccRec.profileUrl ?? "",
      W3Schools: w3Rec.profileUrl ?? "",
      GitHub: ghRec.profileUrl ?? "",
    });
  }, [lcRec.profileUrl, hrRec.profileUrl, ccRec.profileUrl, w3Rec.profileUrl, ghRec.profileUrl]);

  const [previewGuardianSettings, setPreviewGuardianSettings] = React.useState(() =>
    createDefaultLeetCodeStreakSettings(studentRollNo || "PREVIEW")
  );
  const [previewVerifyingLeetCode, setPreviewVerifyingLeetCode] = React.useState(false);
  const previewGuardianDaily = React.useMemo(
    () =>
      buildFallbackDailyActivityFromSnapshot({
        record: lcRec,
        timezone: previewGuardianSettings.timezone,
        nowMs,
      }),
    [lcRec, previewGuardianSettings.timezone, nowMs]
  );

  const [platformErrors, setPlatformErrors] = React.useState<
    Partial<Record<CodingPlatform, string>>
  >({});
  const [globalFeedback, setGlobalFeedback] = React.useState("");
  const [globalError, setGlobalError] = React.useState("");
  const [refreshingAll, setRefreshingAll] = React.useState(false);

  // Duplicate ownership confirmation modal state
  const [ownershipConfirm, setOwnershipConfirm] = React.useState<{
    platform: CodingPlatform;
    rawUrl: string;
    message: string;
  } | null>(null);

  // Manual claim form state
  const manualFormRef = React.useRef<HTMLDivElement | null>(null);
  const [claimPlatform, setClaimPlatform] = React.useState<CodingPlatform>("HackerRank");
  const [claimProfileUrl, setClaimProfileUrl] = React.useState("");
  const [claimStatLabel, setClaimStatLabel] = React.useState("");
  const [claimValue, setClaimValue] = React.useState("");
  const [claimEvidenceUrl, setClaimEvidenceUrl] = React.useState("");
  const [claimEvidenceName, setClaimEvidenceName] = React.useState("");
  const [claimExplanation, setClaimExplanation] = React.useState("");
  const [claimError, setClaimError] = React.useState("");
  const [claimFeedback, setClaimFeedback] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  const studentClaims = React.useMemo(
    () =>
      (storeState?.claims ?? []).filter(
        (c) => c.studentRollNo.trim().toUpperCase() === studentRollNo.trim().toUpperCase()
      ),
    [storeState, studentRollNo]
  );

  const handleConnect = async (
    platform: CodingPlatform,
    confirmReassignOwnership = false
  ) => {
    setPlatformErrors((prev) => ({ ...prev, [platform]: "" }));
    setGlobalError("");
    setGlobalFeedback("");
    if (!canMutate) {
      setGlobalError("Coding profile linking is disabled in Read-only Preview.");
      return;
    }
    const rawUrl = draftUrls[platform] ?? "";

    try {
      const updated = await connectCodingProfile({
        studentRollNo,
        platform,
        rawUrl,
        confirmReassignOwnership,
      });
      setOwnershipConfirm(null);
      setGlobalFeedback(
        updated.syncStatus === "Synced"
          ? `${platform} (@${updated.username}) connected and synchronized.`
          : `${platform} (@${updated.username}) connected (${updated.syncStatus}).`
      );
    } catch (err) {
      if (err instanceof DuplicateCodingProfileError) {
        setOwnershipConfirm({
          platform,
          rawUrl,
          message: err.message,
        });
        return;
      }
      setPlatformErrors((prev) => ({
        ...prev,
        [platform]:
          err instanceof Error ? err.message : `Unable to connect ${platform} URL.`,
      }));
    }
  };

  const handleRefreshSingle = async (platform: CodingPlatform) => {
    setPlatformErrors((prev) => ({ ...prev, [platform]: "" }));
    setGlobalError("");
    setGlobalFeedback("");
    if (!canMutate) {
      setGlobalError("Manual coding profile sync is disabled in Read-only Preview.");
      return;
    }
    try {
      const updated = await syncSinglePlatform(studentRollNo, platform, {
        mode: "MANUAL",
      });
      setGlobalFeedback(`${platform} sync finished with status: ${updated.syncStatus}.`);
    } catch (err) {
      setPlatformErrors((prev) => ({
        ...prev,
        [platform]: err instanceof Error ? err.message : `Failed to refresh ${platform}.`,
      }));
    }
  };

  const handleRefreshAll = async () => {
    setGlobalError("");
    setGlobalFeedback("");
    if (!canMutate) {
      setGlobalError("Coding profile sync is disabled in Read-only Preview.");
      return;
    }
    setRefreshingAll(true);
    try {
      const synced = await syncAllStudentPlatforms(studentRollNo);
      setGlobalFeedback(`Refreshed ${synced.length} connected coding platform(s).`);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : "Unable to refresh connected platforms."
      );
    } finally {
      setRefreshingAll(false);
    }
  };

  const openManualClaimForPlatform = (platform: CodingPlatform) => {
    setClaimPlatform(platform);
    const matched = records.find((r) => r.platform === platform);
    if (matched?.profileUrl) {
      setClaimProfileUrl(matched.profileUrl);
    }
    manualFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleEvidenceFileChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    setClaimError("");
    if (!canMutate) {
      setClaimError("Coding proof uploads are disabled in Read-only Preview.");
      return;
    }
    try {
      validateAnnouncementImageFile(file);
      const dataUrl = await readImageAsDataUrl(file);
      setClaimEvidenceUrl(dataUrl);
      setClaimEvidenceName(file.name);
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : "Invalid screenshot file.");
    }
  };

  const handleClaimSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setClaimError("");
    setClaimFeedback("");
    if (!canMutate) {
      setClaimError("Manual coding claim submissions are disabled in Read-only Preview.");
      return;
    }
    try {
      submitManualCodingClaim({
        studentRollNo,
        studentName,
        assignedMentorId,
        platform: claimPlatform,
        profileUrl: claimProfileUrl,
        statisticLabel: claimStatLabel,
        claimedValue: claimValue,
        evidenceUrl: claimEvidenceUrl,
        evidenceName: claimEvidenceName || `${claimPlatform}_Proof`,
        explanation: claimExplanation,
      });
      setClaimStatLabel("");
      setClaimValue("");
      setClaimEvidenceUrl("");
      setClaimEvidenceName("");
      setClaimExplanation("");
      setClaimFeedback(
        `Submitted ${claimPlatform} evidence to ${assignedMentorId} for verification.`
      );
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : "Failed to submit verification claim.");
    }
  };

  const anyConnected = records.some((r) => Boolean(r.profileUrl));

  // Derive Summary Card values strictly from actual retrieved snapshots (never fake constants)
  const lcValue = !lcRec.profileUrl
    ? "Not Connected"
    : lcRec.leetcode?.totalSolved !== null && lcRec.leetcode?.totalSolved !== undefined
      ? String(lcRec.leetcode.totalSolved)
      : "Unavailable";
  const lcSubtext = !lcRec.profileUrl
    ? "Connect LeetCode URL below"
    : lcRec.leetcode?.easySolved !== null && lcRec.leetcode?.easySolved !== undefined
      ? `${lcRec.leetcode.easySolved} Easy · ${lcRec.leetcode.mediumSolved ?? 0} Med · ${lcRec.leetcode.hardSolved ?? 0} Hard`
      : "Statistics unavailable from public access";

  const hrValue = !hrRec.profileUrl
    ? "Not Connected"
    : hrRec.hackerrank?.totalBadges !== null && hrRec.hackerrank?.totalBadges !== undefined
      ? String(hrRec.hackerrank.totalBadges)
      : "Data unavailable";
  const hrSubtext = !hrRec.profileUrl
    ? "Connect HackerRank URL below"
    : hrRec.hackerrank && (hrRec.hackerrank.badges.length > 0 || (hrRec.hackerrank.certifications?.length ?? 0) > 0)
      ? [
          ...(hrRec.hackerrank.totalCertifications !== null &&
          hrRec.hackerrank.totalCertifications !== undefined
            ? [`${hrRec.hackerrank.totalCertifications} cert(s)`]
            : []),
          ...hrRec.hackerrank.badges
            .slice(0, 3)
            .map((b) => (b.level ? `${b.name} (${b.level})` : b.name)),
        ].join(" · ")
      : "Badges/stars unavailable; manual proof supported";

  const ccValue = !ccRec.profileUrl
    ? "Not Connected"
    : ccRec.codechef?.currentRating !== null && ccRec.codechef?.currentRating !== undefined
      ? String(ccRec.codechef.currentRating)
      : ccRec.codechef?.totalSolved !== null && ccRec.codechef?.totalSolved !== undefined
        ? `${ccRec.codechef.totalSolved} Solved`
        : "Unavailable";
  const ccSubtext = !ccRec.profileUrl
    ? "Connect CodeChef URL below"
    : ccRec.codechef
      ? [
          ...(ccRec.codechef.stars ? [ccRec.codechef.stars] : []),
          ...(ccRec.codechef.totalSolved !== null && ccRec.codechef.totalSolved !== undefined
            ? [`${ccRec.codechef.totalSolved} solved`]
            : []),
          ...(ccRec.codechef.currentStreakDays !== null &&
          ccRec.codechef.currentStreakDays !== undefined
            ? [`${ccRec.codechef.currentStreakDays}d streak`]
            : []),
          ...(ccRec.codechef.totalBadges !== null && ccRec.codechef.totalBadges !== undefined
            ? [`${ccRec.codechef.totalBadges} badges`]
            : []),
          ...(ccRec.codechef.totalCertificates !== null &&
          ccRec.codechef.totalCertificates !== undefined
            ? [`${ccRec.codechef.totalCertificates} certs`]
            : []),
        ].join(" · ") || "Sync snapshot or submit proof below"
      : "Connect CodeChef URL below";

  const w3Value = !w3Rec.profileUrl
    ? "Not Connected"
    : w3Rec.w3schools?.totalPoints !== null && w3Rec.w3schools?.totalPoints !== undefined
      ? `${w3Rec.w3schools.totalPoints} XP`
      : w3Rec.w3schools?.totalCourses !== null && w3Rec.w3schools?.totalCourses !== undefined
        ? `${w3Rec.w3schools.totalCourses} Courses`
        : "Unavailable";
  const w3Subtext = !w3Rec.profileUrl
    ? "Connect W3Schools URL below"
    : w3Rec.w3schools
      ? [
          ...(w3Rec.w3schools.totalCourses !== null && w3Rec.w3schools.totalCourses !== undefined
            ? [`${w3Rec.w3schools.totalCourses} courses`]
            : []),
          ...(w3Rec.w3schools.lessonsRead !== null && w3Rec.w3schools.lessonsRead !== undefined
            ? [`${w3Rec.w3schools.lessonsRead} lessons`]
            : []),
          ...(w3Rec.w3schools.totalCertificates !== null &&
          w3Rec.w3schools.totalCertificates !== undefined
            ? [`${w3Rec.w3schools.totalCertificates} certs`]
            : []),
        ].join(" · ") || "Sync snapshot or submit proof below"
      : "Connect W3Schools URL below";

  const ghValue = !ghRec.profileUrl
    ? "Not Connected"
    : ghRec.github?.publicRepoCount !== null && ghRec.github?.publicRepoCount !== undefined
      ? String(ghRec.github.publicRepoCount)
      : "Unavailable";
  const ghSubtext = !ghRec.profileUrl
    ? "Connect GitHub URL below"
    : ghRec.github?.annualContributions !== null && ghRec.github?.annualContributions !== undefined
      ? `${ghRec.github.annualContributions} Annual Contributions`
      : `${ghRec.github?.totalStars ?? 0} Stars · Annual contributions unavailable`;

  if (isLiveStudent) {
    if (liveLoading && !liveCodingBundle) {
      return (
        <AppShell
          title="Coding Profiles"
          subtitle="LeetCode, HackerRank, CodeChef, W3Schools & GitHub Algorithmic Practice Overview"
          breadcrumbs={[
            { label: "Student Portal", to: "/dashboard" },
            { label: "Coding Profiles" },
          ]}
        >
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }

    if (liveError) {
      return (
        <AppShell
          title="Coding Profiles"
          subtitle="LeetCode, HackerRank, CodeChef, W3Schools & GitHub Algorithmic Practice Overview"
          breadcrumbs={[
            { label: "Student Portal", to: "/dashboard" },
            { label: "Coding Profiles" },
          ]}
        >
          <ErrorState message={liveError} onRetry={() => void reloadLiveCoding()} />
        </AppShell>
      );
    }

    const liveRecords = liveCodingBundle?.records ?? [];
    const liveClaims = liveCodingBundle?.claims ?? [];
    const liveLc = liveRecords.find((r) => r.platform === "LeetCode");
    const liveHr = liveRecords.find((r) => r.platform === "HackerRank");
    const liveCc = liveRecords.find((r) => r.platform === "CodeChef");
    const liveW3 = liveRecords.find((r) => r.platform === "W3Schools");
    const liveGh = liveRecords.find((r) => r.platform === "GitHub");
    const liveAnyConnected = liveRecords.some((r) => Boolean(r.profileUrl));

    const handleLiveRefresh = async (platform?: CodingPlatform) => {
      setGlobalError("");
      setGlobalFeedback("");
      setRefreshingAll(true);
      if (platform === "LeetCode") setLiveVerifyingLeetCode(true);
      try {
        const outcome = await triggerLiveCodingProfileSync(platform);
        await reloadLiveCoding();
        await reloadLiveGuardian();
        const refreshedText =
          platform
            ? `${platform} snapshot refreshed.`
            : outcome.refreshedPlatforms.length > 0
              ? `Refreshed ${outcome.refreshedPlatforms.join(", ")}.`
              : "Coding profile sync completed.";
        const skippedText =
          outcome.skippedCooldown.length > 0
            ? ` Skipped ${outcome.skippedCooldown
                .map((s) => `${s.platform} (wait ${s.waitMinutes}m)`)
                .join(", ")} due to 15-minute cooldown.`
            : "";
        setGlobalFeedback(`${refreshedText}${skippedText}`);
      } catch (err) {
        setGlobalError(err instanceof Error ? err.message : "Coding sync request failed.");
      } finally {
        setRefreshingAll(false);
        if (platform === "LeetCode") setLiveVerifyingLeetCode(false);
      }
    };

    const handleLiveSaveGuardianSettings = async (next: {
      remindersEnabled: boolean;
      morningReminderTime: string;
      eveningReminderTime: string;
      timezone: string;
    }) => {
      if (!session) return;
      setLiveSavingGuardian(true);
      try {
        await saveLiveLeetCodeStreakSettings({
          session,
          ...next,
        });
        await reloadLiveGuardian();
      } finally {
        setLiveSavingGuardian(false);
      }
    };

    const handleLiveClaimSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!session) return;
      setClaimError("");
      setClaimFeedback("");
      if (!claimProfileUrl.trim() || !claimStatLabel.trim() || !claimValue.trim() || !claimExplanation.trim()) {
        setClaimError("Complete Platform, Profile URL, Statistic, Claimed Value, and Explanation.");
        return;
      }
      if (!liveEvidenceFile) {
        setClaimError("Select a PNG/JPG/WebP screenshot evidence file (max 5 MB).");
        return;
      }
      setLiveSubmittingClaim(true);
      try {
        await submitLiveCodingManualClaim({
          session,
          platform: claimPlatform,
          profileUrl: claimProfileUrl,
          statisticLabel: claimStatLabel,
          claimedValue: claimValue,
          explanation: claimExplanation,
          evidenceFile: liveEvidenceFile,
        });
        setClaimStatLabel("");
        setClaimValue("");
        setClaimEvidenceName("");
        setLiveEvidenceFile(null);
        setClaimExplanation("");
        setClaimFeedback("Verification claim uploaded to private Storage and submitted to your Mentor.");
        await reloadLiveCoding();
      } catch (err) {
        setClaimError(err instanceof Error ? err.message : "Unable to submit coding claim.");
      } finally {
        setLiveSubmittingClaim(false);
      }
    };

    const handleLiveConnect = async (platform: CodingPlatform) => {
      if (livePlatformBusy) return;
      setPlatformErrors((prev) => ({ ...prev, [platform]: "" }));
      setGlobalError("");
      setGlobalFeedback("");
      setLivePlatformBusy(platform);
      try {
        const res = await connectLiveCodingProfile(platform, liveDraftUrls[platform] ?? "");
        await reloadLiveCoding();
        if (platform === "LeetCode") await reloadLiveGuardian();
        setGlobalFeedback(
          res.synced
            ? `${platform} (@${res.username}) connected and synchronized.`
            : `${platform} (@${res.username}) connected in database. (${res.syncError ?? "Live sync pending"})`
        );
      } catch (err) {
        setPlatformErrors((prev) => ({
          ...prev,
          [platform]:
            err instanceof Error ? err.message : `Unable to connect ${platform} profile URL.`,
        }));
      } finally {
        setLivePlatformBusy(null);
      }
    };

    const handleLiveDisconnect = async (platform: CodingPlatform) => {
      if (livePlatformBusy) return;
      setPlatformErrors((prev) => ({ ...prev, [platform]: "" }));
      setGlobalError("");
      setGlobalFeedback("");
      setLivePlatformBusy(platform);
      try {
        await disconnectLiveCodingProfile(platform);
        setLiveDraftUrls((prev) => ({ ...prev, [platform]: "" }));
        await reloadLiveCoding();
        setGlobalFeedback(`${platform} profile disconnected.`);
      } catch (err) {
        setPlatformErrors((prev) => ({
          ...prev,
          [platform]:
            err instanceof Error ? err.message : `Unable to disconnect ${platform} profile.`,
        }));
      } finally {
        setLivePlatformBusy(null);
      }
    };

    const openLiveClaimEvidence = async (claimId: string, name: string, path: string) => {
      try {
        const signed = await resolveLiveAttachmentSignedUrl(path, "sgi-attachments");
        if (!signed) {
          setClaimError("Unable to generate signed evidence URL.");
          return;
        }
        setPreviewDoc({
          name,
          url: signed,
          kind: /\.(png|jpe?g|webp)$/i.test(name) ? "image" : "document",
          subtitle: `Coding Claim ${claimId}`,
        });
      } catch (err) {
        setClaimError(err instanceof Error ? err.message : "Unable to open evidence.");
      }
    };

    return (
      <AppShell
        title="Coding Profiles"
        subtitle="LeetCode, HackerRank, CodeChef, W3Schools & GitHub Algorithmic Practice Overview"
        breadcrumbs={[
          { label: "Student Portal", to: "/dashboard" },
          { label: "Coding Profiles" },
        ]}
      >
        <div className="space-y-6">
          <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                <Clock className="h-4 w-4 text-primary" />
                <span>Live Supabase Coding Snapshots · {studentRollNo}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Connect your public LeetCode, HackerRank, CodeChef, W3Schools (`w3profile.com`), and
                GitHub profile URLs below. Refreshes sync via the server-side sync-coding-profiles
                Edge Function; Coding Profiles remain independent and never auto-alter SGI scores.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={!liveAnyConnected || refreshingAll}
              onClick={() => void handleLiveRefresh()}
              className="shrink-0 gap-1.5 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
              {refreshingAll ? "Refreshing All..." : "Refresh All"}
            </Button>
          </div>

          {globalFeedback && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {globalFeedback}
            </div>
          )}
          {globalError && (
            <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
              {globalError}
            </div>
          )}

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <KpiCard
              label="LeetCode Solved"
              value={
                !liveLc?.profileUrl
                  ? "Not Connected"
                  : liveLc.leetcode?.totalSolved !== null &&
                      liveLc.leetcode?.totalSolved !== undefined
                    ? String(liveLc.leetcode.totalSolved)
                    : "Unavailable"
              }
              subtext={
                liveLc?.profileUrl
                  ? `${liveLc.leetcode?.easySolved ?? 0} Easy · ${liveLc.leetcode?.mediumSolved ?? 0} Med · ${liveLc.leetcode?.hardSolved ?? 0} Hard${
                      liveLc.leetcode?.totalBadges !== null &&
                      liveLc.leetcode?.totalBadges !== undefined
                        ? ` · ${liveLc.leetcode.totalBadges} badges`
                        : ""
                    }`
                  : "Connect LeetCode URL below"
              }
              badgeText={liveLc?.syncStatus ?? "Not Connected"}
              badgeTone={liveLc?.syncStatus === "Synced" ? "positive" : "neutral"}
              icon={Code2}
            />
            <KpiCard
              label="HackerRank Badges"
              value={
                !liveHr?.profileUrl
                  ? "Not Connected"
                  : liveHr.hackerrank?.totalBadges !== null &&
                      liveHr.hackerrank?.totalBadges !== undefined
                    ? String(liveHr.hackerrank.totalBadges)
                    : "Data unavailable"
              }
              subtext={
                liveHr?.profileUrl
                  ? [
                      ...(liveHr.hackerrank?.totalCertifications !== null &&
                      liveHr.hackerrank?.totalCertifications !== undefined
                        ? [`${liveHr.hackerrank.totalCertifications} cert(s)`]
                        : []),
                      ...((liveHr.hackerrank?.badges ?? []).map((b) => b.name).slice(0, 3)),
                    ].join(" · ") || "Use manual claim below if restricted"
                  : "Connect HackerRank URL below"
              }
              badgeText={liveHr?.syncStatus ?? "Not Connected"}
              badgeTone={liveHr?.syncStatus === "Synced" ? "positive" : "neutral"}
              icon={Award}
            />
            <KpiCard
              label="CodeChef Rating"
              value={
                !liveCc?.profileUrl
                  ? "Not Connected"
                  : liveCc.codechef?.currentRating !== null &&
                      liveCc.codechef?.currentRating !== undefined
                    ? String(liveCc.codechef.currentRating)
                    : liveCc.codechef?.totalSolved !== null &&
                        liveCc.codechef?.totalSolved !== undefined
                      ? `${liveCc.codechef.totalSolved} Solved`
                      : "Unavailable"
              }
              subtext={
                liveCc?.profileUrl
                  ? [
                      ...(liveCc.codechef?.stars ? [liveCc.codechef.stars] : []),
                      ...(liveCc.codechef?.totalSolved !== null &&
                      liveCc.codechef?.totalSolved !== undefined
                        ? [`${liveCc.codechef.totalSolved} solved`]
                        : []),
                      ...(liveCc.codechef?.currentStreakDays !== null &&
                      liveCc.codechef?.currentStreakDays !== undefined
                        ? [`${liveCc.codechef.currentStreakDays}d streak`]
                        : []),
                      ...(liveCc.codechef?.totalBadges !== null &&
                      liveCc.codechef?.totalBadges !== undefined
                        ? [`${liveCc.codechef.totalBadges} badges`]
                        : []),
                      ...(liveCc.codechef?.totalCertificates !== null &&
                      liveCc.codechef?.totalCertificates !== undefined
                        ? [`${liveCc.codechef.totalCertificates} certs`]
                        : []),
                    ].join(" · ") || "Refresh snapshot or submit proof below"
                  : "Connect CodeChef URL below"
              }
              badgeText={liveCc?.codechef?.stars ?? liveCc?.syncStatus ?? "Not Connected"}
              badgeTone={liveCc?.syncStatus === "Synced" ? "positive" : "neutral"}
              icon={Trophy}
            />
            <KpiCard
              label="W3Schools Progress"
              value={
                !liveW3?.profileUrl
                  ? "Not Connected"
                  : liveW3.w3schools?.totalPoints !== null &&
                      liveW3.w3schools?.totalPoints !== undefined
                    ? `${liveW3.w3schools.totalPoints} XP`
                    : liveW3.w3schools?.totalCourses !== null &&
                        liveW3.w3schools?.totalCourses !== undefined
                      ? `${liveW3.w3schools.totalCourses} Courses`
                      : "Unavailable"
              }
              subtext={
                liveW3?.profileUrl
                  ? [
                      ...(liveW3.w3schools?.totalCourses !== null &&
                      liveW3.w3schools?.totalCourses !== undefined
                        ? [`${liveW3.w3schools.totalCourses} courses`]
                        : []),
                      ...(liveW3.w3schools?.lessonsRead !== null &&
                      liveW3.w3schools?.lessonsRead !== undefined
                        ? [`${liveW3.w3schools.lessonsRead} lessons`]
                        : []),
                      ...(liveW3.w3schools?.totalCertificates !== null &&
                      liveW3.w3schools?.totalCertificates !== undefined
                        ? [`${liveW3.w3schools.totalCertificates} certs`]
                        : []),
                    ].join(" · ") || "Refresh snapshot or submit proof below"
                  : "Connect W3Schools URL below"
              }
              badgeText={
                liveW3?.w3schools?.stars !== null && liveW3?.w3schools?.stars !== undefined
                  ? `${liveW3.w3schools.stars}★`
                  : liveW3?.syncStatus ?? "Not Connected"
              }
              badgeTone={liveW3?.syncStatus === "Synced" ? "positive" : "neutral"}
              icon={GraduationCap}
            />
            <KpiCard
              label="GitHub Repositories"
              value={
                !liveGh?.profileUrl
                  ? "Not Connected"
                  : liveGh.github?.publicRepoCount !== null &&
                      liveGh.github?.publicRepoCount !== undefined
                    ? String(liveGh.github.publicRepoCount)
                    : "Unavailable"
              }
              subtext={
                liveGh?.profileUrl
                  ? `${liveGh.github?.totalStars ?? 0} Stars`
                  : "Connect GitHub URL below"
              }
              badgeText={liveGh?.syncStatus ?? "Not Connected"}
              badgeTone={liveGh?.syncStatus === "Synced" ? "positive" : "neutral"}
              icon={FolderGit2}
            />
          </section>

          <LeetCodeStreakGuardianCard
            leetcodeRecord={liveLc}
            settings={
              liveGuardianBundle?.settings ??
              createDefaultLeetCodeStreakSettings(session?.userId ?? "")
            }
            dailyActivity={
              liveGuardianBundle?.dailyActivity ??
              buildFallbackDailyActivityFromSnapshot({
                record: liveLc,
                timezone: DEFAULT_LEETCODE_GUARDIAN_TIMEZONE,
                nowMs,
              })
            }
            editable={true}
            verifying={liveVerifyingLeetCode || refreshingAll}
            saving={liveSavingGuardian}
            onVerifyActivity={() => handleLiveRefresh("LeetCode")}
            onSaveSettings={handleLiveSaveGuardianSettings}
          />

          <section className="space-y-5">
            {liveRecords.map((rec) => (
              <PlatformDetailCard
                key={rec.platform}
                record={
                  livePlatformBusy === rec.platform
                    ? { ...rec, syncStatus: "Syncing" }
                    : rec
                }
                editable={true}
                nowMs={nowMs}
                draftUrl={liveDraftUrls[rec.platform] ?? ""}
                onDraftUrlChange={(next) =>
                  setLiveDraftUrls((prev) => ({ ...prev, [rec.platform]: next }))
                }
                onConnect={() => void handleLiveConnect(rec.platform)}
                onRefresh={() => void handleLiveRefresh(rec.platform)}
                onDisconnect={() => void handleLiveDisconnect(rec.platform)}
                onSubmitManualClaim={openManualClaimForPlatform}
                connectionError={platformErrors[rec.platform]}
              />
            ))}
          </section>

          <section ref={manualFormRef} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Upload className="h-4 w-4 text-primary" />
                  Submit Achievement Evidence
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleLiveClaimSubmit} className="space-y-3">
                  {claimFeedback && (
                    <div className="rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
                      {claimFeedback}
                    </div>
                  )}
                  {claimError && (
                    <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:border-rose-700 dark:text-rose-300">
                      {claimError}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="live-claim-platform" className="text-xs">Platform</Label>
                      <select
                        id="live-claim-platform"
                        value={claimPlatform}
                        onChange={(e) => setClaimPlatform(e.target.value as CodingPlatform)}
                        className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                      >
                        <option value="HackerRank">HackerRank</option>
                        <option value="LeetCode">LeetCode</option>
                        <option value="CodeChef">CodeChef</option>
                        <option value="W3Schools">W3Schools</option>
                        <option value="GitHub">GitHub</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="live-claim-val" className="text-xs">Claimed Value</Label>
                      <Input
                        id="live-claim-val"
                        value={claimValue}
                        onChange={(e) => setClaimValue(e.target.value)}
                        placeholder="e.g. 5★ Problem Solving"
                        className="text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="live-claim-url" className="text-xs">Profile URL</Label>
                    <Input
                      id="live-claim-url"
                      value={claimProfileUrl}
                      onChange={(e) => setClaimProfileUrl(e.target.value)}
                      placeholder="https://..."
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="live-claim-stat" className="text-xs">Statistic or Achievement</Label>
                    <Input
                      id="live-claim-stat"
                      value={claimStatLabel}
                      onChange={(e) => setClaimStatLabel(e.target.value)}
                      placeholder="e.g. HackerRank SQL Gold Badge"
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Supporting Evidence Image (&lt;= 5 MB) *</Label>
                    <Input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(ev) => {
                        const f = ev.target.files?.[0];
                        if (!f) return;
                        try {
                          validateAnnouncementImageFile(f);
                          setClaimError("");
                          setLiveEvidenceFile(f);
                          setClaimEvidenceName(f.name);
                        } catch (err) {
                          setClaimError(err instanceof Error ? err.message : "Invalid screenshot file.");
                        }
                      }}
                      className="text-xs"
                    />
                    {claimEvidenceName && (
                      <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                        <Paperclip className="h-3 w-3" />
                        Ready: {claimEvidenceName}
                      </div>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="live-claim-expl" className="text-xs">Explanation</Label>
                    <Textarea
                      id="live-claim-expl"
                      value={claimExplanation}
                      onChange={(e) => setClaimExplanation(e.target.value)}
                      placeholder="Describe what the evidence shows..."
                      className="text-xs"
                      rows={3}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={liveSubmittingClaim} className="w-full text-xs">
                    {liveSubmittingClaim ? "Uploading & Submitting..." : "Submit Claim to Mentor"}
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Manual Verification History ({liveClaims.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {liveClaims.length === 0 ? (
                  <EmptyState
                    icon={ShieldCheck}
                    title="No manual verification submissions"
                    description="Uploaded screenshots for coding achievements appear here with Mentor verification status."
                  />
                ) : (
                  liveClaims.map((claim) => (
                    <div
                      key={claim.id}
                      className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline">{claim.platform}</Badge>
                          <ClaimStatusBadge status={claim.status} />
                          <span className="font-semibold text-foreground">{claim.statisticLabel}</span>
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatSyncTimestamp(claim.submittedAt)}
                        </span>
                      </div>
                      <div className="text-foreground">
                        Claimed Value: <strong>{claim.claimedValue}</strong>
                      </div>
                      <p className="text-muted-foreground">{claim.explanation}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {claim.evidenceUrl && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px]"
                            onClick={() =>
                              void openLiveClaimEvidence(
                                claim.id,
                                claim.evidenceName || "Evidence",
                                claim.evidenceUrl
                              )
                            }
                          >
                            View Evidence
                          </Button>
                        )}
                        {claim.mentorRemarks && (
                          <span className="text-[11px] text-muted-foreground">
                            Mentor Remarks: <strong className="text-foreground">{claim.mentorRemarks}</strong>
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </section>
        </div>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Coding Profiles"
      subtitle="LeetCode, HackerRank, CodeChef, W3Schools & GitHub Algorithmic Practice Overview"
      breadcrumbs={[
        { label: "Student Portal", to: "/dashboard" },
        { label: "Coding Profiles" },
      ]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Coding Profiles Preview" />
        )}
        {/* Sync Schedule Toolbar & SGI Separation Note */}
        <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
              <Clock className="h-4 w-4 text-primary" />
              <span>Cached Profile View · Automated 24-Hour Backend Sync</span>
              <Badge variant="outline" className="font-mono text-[10px]">
                {studentRollNo}
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Dashboard reads cached snapshots without triggering external API requests on load. Coding
              Profiles are displayed independently and do not modify SGI Skills scores or SGI Projects.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={!canMutate || !anyConnected || refreshingAll}
            onClick={handleRefreshAll}
            className="shrink-0 gap-1.5 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
            {refreshingAll ? "Refreshing All..." : "Refresh All"}
          </Button>
        </div>

        {globalFeedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {globalFeedback}
          </div>
        )}
        {globalError && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {globalError}
          </div>
        )}

        {/* Five Reference Summary Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <KpiCard
            label="LeetCode Solved"
            value={lcValue}
            subtext={lcSubtext}
            badgeText={
              lcRec.leetcode?.activeStreakDays !== null &&
              lcRec.leetcode?.activeStreakDays !== undefined
                ? `${lcRec.leetcode.activeStreakDays}-Day Streak`
                : lcRec.syncStatus
            }
            badgeTone={lcRec.syncStatus === "Synced" ? "positive" : "neutral"}
            icon={Code2}
          />
          <KpiCard
            label="HackerRank Badges"
            value={hrValue}
            subtext={hrSubtext}
            badgeText={
              hrRec.hackerrank?.problemSolvingStars !== null &&
              hrRec.hackerrank?.problemSolvingStars !== undefined
                ? `${hrRec.hackerrank.problemSolvingStars}★ Problem Solving`
                : hrRec.syncStatus
            }
            badgeTone={hrRec.syncStatus === "Synced" ? "positive" : "neutral"}
            icon={Award}
          />
          <KpiCard
            label="CodeChef Rating"
            value={ccValue}
            subtext={ccSubtext}
            badgeText={ccRec.codechef?.stars ?? ccRec.syncStatus}
            badgeTone={ccRec.syncStatus === "Synced" ? "positive" : "neutral"}
            icon={Trophy}
          />
          <KpiCard
            label="W3Schools Progress"
            value={w3Value}
            subtext={w3Subtext}
            badgeText={
              w3Rec.w3schools?.stars !== null && w3Rec.w3schools?.stars !== undefined
                ? `${w3Rec.w3schools.stars}★`
                : w3Rec.syncStatus
            }
            badgeTone={w3Rec.syncStatus === "Synced" ? "positive" : "neutral"}
            icon={GraduationCap}
          />
          <KpiCard
            label="GitHub Repositories"
            value={ghValue}
            subtext={ghSubtext}
            badgeText={ghRec.syncStatus}
            badgeTone={ghRec.syncStatus === "Synced" ? "positive" : "neutral"}
            icon={FolderGit2}
          />
        </section>

        <LeetCodeStreakGuardianCard
          leetcodeRecord={lcRec}
          settings={previewGuardianSettings}
          dailyActivity={previewGuardianDaily}
          editable={canMutate}
          verifying={previewVerifyingLeetCode}
          onVerifyActivity={async () => {
            setPreviewVerifyingLeetCode(true);
            try {
              await handleRefreshSingle("LeetCode");
            } finally {
              setPreviewVerifyingLeetCode(false);
            }
          }}
          onSaveSettings={(next) => {
            if (!canMutate) {
              throw new Error("Reminder settings updates are disabled in Read-only Preview.");
            }
            const morning = validateGuardianReminderTime(
              next.morningReminderTime,
              "Morning reminder time"
            );
            const evening = validateGuardianReminderTime(
              next.eveningReminderTime,
              "Evening reminder time"
            );
            setPreviewGuardianSettings((prev) => ({
              ...prev,
              remindersEnabled: next.remindersEnabled,
              morningReminderTime: morning,
              eveningReminderTime: evening,
              timezone: next.timezone,
              updatedAt: new Date().toISOString(),
              hasPersistedRow: true,
            }));
          }}
        />

        {/* Individual Detailed Platform Sections */}
        <section className="space-y-5">
          {records.map((rec) => (
            <PlatformDetailCard
              key={rec.platform}
              record={rec}
              editable={canMutate}
              nowMs={nowMs}
              draftUrl={draftUrls[rec.platform]}
              onDraftUrlChange={(next) =>
                setDraftUrls((prev) => ({ ...prev, [rec.platform]: next }))
              }
              onConnect={() => handleConnect(rec.platform, false)}
              onRefresh={() => handleRefreshSingle(rec.platform)}
              onDisconnect={() => {
                if (!canMutate) {
                  setGlobalError("Disconnecting preview coding profiles is disabled in live/read-only sessions.");
                  return;
                }
                disconnectCodingProfile(studentRollNo, rec.platform);
                setDraftUrls((prev) => ({ ...prev, [rec.platform]: "" }));
                setGlobalFeedback(`${rec.platform} profile disconnected.`);
              }}
              onSubmitManualClaim={openManualClaimForPlatform}
              connectionError={platformErrors[rec.platform]}
            />
          ))}
        </section>

        {/* Manual Information & Mentor Verification Section (Kept Separate from Automatic Stats) */}
        <section ref={manualFormRef} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card className="lg:col-span-5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Upload className="h-4 w-4 text-primary" />
                Submit Achievement Evidence
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                For statistics marked Data Unavailable (such as restricted HackerRank badges or
                contribution totals), submit proof for Mentor verification. Unverified claims never
                mix with automatically retrieved metrics.
              </p>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleClaimSubmit} className="space-y-3">
                {claimFeedback && (
                  <div className="rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
                    {claimFeedback}
                  </div>
                )}
                {claimError && (
                  <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:border-rose-700 dark:text-rose-300">
                    {claimError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="claim-platform" className="text-xs">
                      Platform
                    </Label>
                    <select
                      id="claim-platform"
                      value={claimPlatform}
                      onChange={(e) => setClaimPlatform(e.target.value as CodingPlatform)}
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="HackerRank">HackerRank</option>
                      <option value="LeetCode">LeetCode</option>
                      <option value="CodeChef">CodeChef</option>
                      <option value="W3Schools">W3Schools</option>
                      <option value="GitHub">GitHub</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="claim-value" className="text-xs">
                      Claimed Value
                    </Label>
                    <Input
                      id="claim-value"
                      value={claimValue}
                      onChange={(e) => setClaimValue(e.target.value)}
                      placeholder="e.g. 5★ Problem Solving"
                      className="text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="claim-url" className="text-xs">
                    Profile URL
                  </Label>
                  <Input
                    id="claim-url"
                    value={claimProfileUrl}
                    onChange={(e) => setClaimProfileUrl(e.target.value)}
                    placeholder={`https://...`}
                    className="font-mono text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="claim-stat" className="text-xs">
                    Statistic or Achievement
                  </Label>
                  <Input
                    id="claim-stat"
                    value={claimStatLabel}
                    onChange={(e) => setClaimStatLabel(e.target.value)}
                    placeholder="e.g. HackerRank SQL Gold Badge"
                    className="text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">
                    Supporting Proof (Upload Screenshot &lt;= 5 MB OR Google Drive Link)
                  </Label>
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={handleEvidenceFileChange}
                    className="text-xs"
                  />
                  <Input
                    value={claimEvidenceUrl.startsWith("data:") ? "" : claimEvidenceUrl}
                    onChange={(e) => {
                      setClaimEvidenceUrl(e.target.value);
                      setClaimEvidenceName(`${claimPlatform}_Drive_Proof`);
                    }}
                    placeholder="Or paste https://drive.google.com/file/d/..."
                    className="text-xs"
                  />
                  {claimEvidenceName && (
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <Paperclip className="h-3 w-3" />
                      Attached: {claimEvidenceName}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="claim-expl" className="text-xs">
                    Explanation
                  </Label>
                  <Textarea
                    id="claim-expl"
                    value={claimExplanation}
                    onChange={(e) => setClaimExplanation(e.target.value)}
                    placeholder="Describe why automatic retrieval was unavailable and what the evidence shows..."
                    className="text-xs"
                    rows={3}
                  />
                </div>

                <Button type="submit" size="sm" disabled={!canMutate} className="w-full text-xs">
                  Submit for Mentor Verification
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="lg:col-span-7">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-primary" />
                Manual Verification History ({studentClaims.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {studentClaims.length === 0 ? (
                <EmptyState
                  icon={ShieldCheck}
                  title="No manual verification submissions"
                  description="Submitted screenshots or Google Drive proof links for unavailable coding statistics appear here with Student Submitted, Mentor Verified, or Rejected labels."
                />
              ) : (
                studentClaims.map((claim) => (
                  <div
                    key={claim.id}
                    className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{claim.platform}</Badge>
                        <ClaimStatusBadge status={claim.status} />
                        <span className="font-semibold text-foreground">{claim.statisticLabel}</span>
                      </div>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {formatSyncTimestamp(claim.submittedAt)}
                      </span>
                    </div>
                    <div className="text-foreground">
                      Claimed Value: <strong>{claim.claimedValue}</strong>
                    </div>
                    <p className="text-muted-foreground">{claim.explanation}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <DocumentInlineDownloadTrigger
                        doc={{
                          name: claim.evidenceName,
                          url: claim.evidenceUrl,
                          kind: claim.evidenceUrl.startsWith("data:image/") ? "image" : "document",
                          subtitle: `${claim.platform} · ${claim.statisticLabel}`,
                        }}
                        onPreview={setPreviewDoc}
                      />
                      {claim.mentorRemarks && (
                        <span className="text-[11px] text-muted-foreground">
                          Mentor Remarks: <strong className="text-foreground">{claim.mentorRemarks}</strong>
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </section>

        {/* Latest Scheduled & Manual Sync Audit Summary */}
        {(storeState?.syncLogs.length ?? 0) > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Recent Synchronization Log</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              {(storeState?.syncLogs ?? []).slice(0, 5).map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-1.5 last:border-b-0 last:pb-0"
                >
                  <span className="text-foreground">
                    <Badge variant="outline" className="mr-2 text-[10px]">
                      {log.mode}
                    </Badge>
                    {log.summary}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {formatSyncTimestamp(log.triggeredAt)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Ownership Transfer Confirmation Modal */}
      <Dialog
        open={Boolean(ownershipConfirm)}
        onOpenChange={(open) => {
          if (!open) setOwnershipConfirm(null);
        }}
        title="Confirm Coding Profile Ownership"
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setOwnershipConfirm(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canMutate}
              onClick={() => {
                if (ownershipConfirm) {
                  void handleConnect(ownershipConfirm.platform, true);
                }
              }}
            >
              Confirm Ownership &amp; Link
            </Button>
          </>
        }
      >
        <p className="text-xs text-muted-foreground">{ownershipConfirm?.message}</p>
      </Dialog>

      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
    </AppShell>
  );
}
