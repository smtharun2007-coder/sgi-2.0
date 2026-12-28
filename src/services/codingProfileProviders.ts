import { SUPABASE_PUBLISHABLE_KEY, getSupabaseClient } from "@/lib/supabase";
import type {
  CodeChefProfileSnapshot,
  CodingPlatform,
  CodingSyncStatus,
  GitHubProfileSnapshot,
  GitHubRepoHighlight,
  HackerRankProfileSnapshot,
  LeetCodeProfileSnapshot,
  W3SchoolsProfileSnapshot,
} from "@/types/coding";

export interface ProviderSyncResult {
  platform: CodingPlatform;
  status: Extract<CodingSyncStatus, "Synced" | "Data Unavailable" | "Sync Failed">;
  error?: string;
  leetcode?: LeetCodeProfileSnapshot;
  hackerrank?: HackerRankProfileSnapshot;
  github?: GitHubProfileSnapshot;
  codechef?: CodeChefProfileSnapshot;
  w3schools?: W3SchoolsProfileSnapshot;
}

export interface CodingPlatformProviderRegistry {
  fetchLeetCode: (username: string, profileUrl: string) => Promise<ProviderSyncResult>;
  fetchHackerRank: (username: string, profileUrl: string) => Promise<ProviderSyncResult>;
  fetchGitHub: (username: string, profileUrl: string) => Promise<ProviderSyncResult>;
  fetchCodeChef: (username: string, profileUrl: string) => Promise<ProviderSyncResult>;
  fetchW3Schools: (username: string, profileUrl: string) => Promise<ProviderSyncResult>;
}

const REQUEST_TIMEOUT_MS = 8500;

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    let data: T | null = null;
    try {
      data = (await res.json()) as T;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function getConfiguredEdgeSyncEndpoint(): string | null {
  try {
    const raw = (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_CODING_SYNC_EDGE_URL;
    return raw && raw.trim() ? raw.trim().replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

export async function resolveCodingEdgeAuthHeaders(deps?: {
  getAccessToken?: () => Promise<string | null>;
  publishableKey?: string;
}): Promise<Record<string, string> | null> {
  const pubKey = String(deps?.publishableKey ?? SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (!pubKey) return null;

  let accessToken: string | null = null;
  if (deps?.getAccessToken) {
    accessToken = await deps.getAccessToken();
  } else {
    const client = getSupabaseClient();
    if (client) {
      const { data } = await client.auth.getSession();
      accessToken = data.session?.access_token ?? null;
    }
  }

  const cleanToken = String(accessToken ?? "").trim();
  if (!cleanToken) return null;

  return {
    Authorization: `Bearer ${cleanToken}`,
    apikey: pubKey,
    Accept: "application/json",
  };
}

interface GitHubUserResponse {
  login: string;
  public_repos: number;
  html_url: string;
  message?: string;
}

interface GitHubRepoResponse {
  name: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  forks_count: number;
  updated_at: string;
  html_url: string;
  fork?: boolean;
}

interface GitHubEventResponse {
  type: string;
  repo?: { name?: string };
  created_at?: string;
}

function formatGitHubActivity(ev: GitHubEventResponse): string {
  const repoName = ev.repo?.name ?? "repository";
  const datePart = ev.created_at
    ? new Date(ev.created_at).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "";
  switch (ev.type) {
    case "PushEvent":
      return `Push commits to ${repoName}${datePart ? ` (${datePart})` : ""}`;
    case "PullRequestEvent":
      return `Pull request activity in ${repoName}${datePart ? ` (${datePart})` : ""}`;
    case "CreateEvent":
      return `Created branch/repo ${repoName}${datePart ? ` (${datePart})` : ""}`;
    case "WatchEvent":
      return `Starred ${repoName}${datePart ? ` (${datePart})` : ""}`;
    default:
      return `${ev.type.replace(/Event$/, "")} in ${repoName}${datePart ? ` (${datePart})` : ""}`;
  }
}

export async function defaultFetchGitHubProfile(
  username: string,
  profileUrl: string
): Promise<ProviderSyncResult> {
  try {
    const userRes = await fetchJsonWithTimeout<GitHubUserResponse>(
      `https://api.github.com/users/${encodeURIComponent(username)}`,
      { headers: { Accept: "application/vnd.github+json" } }
    );

    if (userRes.status === 404) {
      return {
        platform: "GitHub",
        status: "Data Unavailable",
        error: `GitHub user "${username}" was not found.`,
      };
    }
    if (userRes.status === 403 || userRes.status === 429) {
      return {
        platform: "GitHub",
        status: "Sync Failed",
        error: "GitHub public API rate limit reached. Retain cached snapshot and retry later.",
      };
    }
    if (!userRes.ok || !userRes.data) {
      return {
        platform: "GitHub",
        status: "Sync Failed",
        error: `GitHub API returned status ${userRes.status || "unknown"}.`,
      };
    }

    const [reposRes, eventsRes] = await Promise.allSettled([
      fetchJsonWithTimeout<GitHubRepoResponse[]>(
        `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=10`,
        { headers: { Accept: "application/vnd.github+json" } }
      ),
      fetchJsonWithTimeout<GitHubEventResponse[]>(
        `https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=8`,
        { headers: { Accept: "application/vnd.github+json" } }
      ),
    ]);

    const rawRepos =
      reposRes.status === "fulfilled" && reposRes.value.ok && Array.isArray(reposRes.value.data)
        ? reposRes.value.data
        : [];
    const rawEvents =
      eventsRes.status === "fulfilled" && eventsRes.value.ok && Array.isArray(eventsRes.value.data)
        ? eventsRes.value.data
        : [];

    const repositories: GitHubRepoHighlight[] = rawRepos.slice(0, 6).map((repo) => ({
      name: repo.name,
      description: repo.description,
      language: repo.language,
      stars: repo.stargazers_count ?? 0,
      forks: repo.forks_count ?? 0,
      updatedAt: repo.updated_at,
      htmlUrl: repo.html_url,
    }));

    const langCounts = new Map<string, number>();
    let totalStars = 0;
    for (const repo of rawRepos) {
      totalStars += repo.stargazers_count ?? 0;
      if (repo.language) {
        langCounts.set(repo.language, (langCounts.get(repo.language) ?? 0) + 1);
      }
    }

    const topLanguages = Array.from(langCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([lang]) => lang);

    const recentActivity = rawEvents.slice(0, 5).map(formatGitHubActivity);

    return {
      platform: "GitHub",
      status: "Synced",
      github: {
        username: userRes.data.login || username,
        profileUrl,
        publicRepoCount: userRes.data.public_repos ?? 0,
        // Public unauthenticated GitHub REST API does not expose full annual contribution graph count.
        annualContributions: null,
        totalStars,
        topLanguages,
        recentActivity,
        repositories,
        availabilityNote:
          "Public profile & repositories retrieved from GitHub REST API. Annual contribution calendar totals require authenticated GraphQL access (unavailable via public URL-only sync).",
      },
    };
  } catch (err) {
    return {
      platform: "GitHub",
      status: "Sync Failed",
      error:
        err instanceof Error
          ? `GitHub sync error: ${err.message}`
          : "Network failure while connecting to GitHub public REST API.",
    };
  }
}

function buildCodingSyncEdgeUrl(
  edgeUrl: string,
  params: {
    mode: "manual" | "read";
    platform?: CodingPlatform;
    username?: string;
  }
): string {
  const base = edgeUrl.trim().replace(/\/+$/, "");
  const search = new URLSearchParams();
  if (params.platform) search.set("platform", params.platform);
  if (params.username) search.set("username", params.username);
  search.set("mode", params.mode);
  return `${base}?${search.toString()}`;
}

interface EdgeCodingProfileRow {
  platform?: string;
  username?: string;
  profile_url?: string;
  sync_status?: string;
  snapshot_data?: Record<string, unknown> | null;
  last_error?: string | null;
  last_successful_sync_at?: string | null;
}

interface EdgeSyncEnvelope {
  ok?: boolean;
  cachedOnly?: boolean;
  profiles?: EdgeCodingProfileRow[];
  error?: string;
  platform?: string;
  status?: ProviderSyncResult["status"];
  leetcode?: LeetCodeProfileSnapshot;
  hackerrank?: HackerRankProfileSnapshot;
  codechef?: CodeChefProfileSnapshot;
  w3schools?: W3SchoolsProfileSnapshot;
}

function mapEdgeResponseToProviderResult(
  platform: "LeetCode" | "HackerRank" | "CodeChef" | "W3Schools",
  username: string,
  profileUrl: string,
  res: { ok: boolean; status: number; data: EdgeSyncEnvelope | null }
): ProviderSyncResult | null {
  const payload = res.data;
  if (!payload) return null;

  if (res.ok) {
    if (platform === "LeetCode" && payload.leetcode) {
      return {
        platform: "LeetCode",
        status: payload.status ?? "Synced",
        leetcode: payload.leetcode,
        error: payload.error,
      };
    }
    if (platform === "HackerRank" && payload.hackerrank) {
      return {
        platform: "HackerRank",
        status: payload.status ?? "Synced",
        hackerrank: payload.hackerrank,
        error: payload.error,
      };
    }
    if (platform === "CodeChef" && payload.codechef) {
      return {
        platform: "CodeChef",
        status: payload.status ?? "Synced",
        codechef: payload.codechef,
        error: payload.error,
      };
    }
    if (platform === "W3Schools" && payload.w3schools) {
      return {
        platform: "W3Schools",
        status: payload.status ?? "Synced",
        w3schools: payload.w3schools,
        error: payload.error,
      };
    }
    if (payload.status) {
      return {
        platform,
        status: payload.status,
        leetcode: payload.leetcode,
        hackerrank: payload.hackerrank,
        codechef: payload.codechef,
        w3schools: payload.w3schools,
        error: payload.error,
      };
    }
    if (Array.isArray(payload.profiles)) {
      const matched = payload.profiles.find(
        (p) =>
          p.platform === platform &&
          (!p.username || p.username.toLowerCase() === username.toLowerCase())
      );
      if (matched) {
        const mappedStatus: ProviderSyncResult["status"] =
          matched.sync_status === "Synced"
            ? "Synced"
            : matched.sync_status === "Sync Failed"
              ? "Sync Failed"
              : "Data Unavailable";
        const snap =
          matched.snapshot_data && typeof matched.snapshot_data === "object"
            ? matched.snapshot_data
            : null;
        return {
          platform,
          status: mappedStatus,
          error: matched.last_error ?? undefined,
          ...(platform === "LeetCode" && snap
            ? {
                leetcode: {
                  username: String(snap.username ?? matched.username ?? username),
                  profileUrl: String(snap.profileUrl ?? matched.profile_url ?? profileUrl),
                  totalSolved: typeof snap.totalSolved === "number" ? snap.totalSolved : null,
                  easySolved: typeof snap.easySolved === "number" ? snap.easySolved : null,
                  mediumSolved: typeof snap.mediumSolved === "number" ? snap.mediumSolved : null,
                  hardSolved: typeof snap.hardSolved === "number" ? snap.hardSolved : null,
                  contestRating: typeof snap.contestRating === "number" ? snap.contestRating : null,
                  activeStreakDays:
                    typeof snap.activeStreakDays === "number" ? snap.activeStreakDays : null,
                  maxStreakDays:
                    typeof snap.maxStreakDays === "number" ? snap.maxStreakDays : null,
                  totalBadges:
                    typeof snap.totalBadges === "number"
                      ? snap.totalBadges
                      : Array.isArray(snap.badges)
                        ? snap.badges.length
                        : null,
                  badges: Array.isArray(snap.badges)
                    ? (snap.badges as LeetCodeProfileSnapshot["badges"])
                    : [],
                  recentHighlights: Array.isArray(snap.recentHighlights)
                    ? (snap.recentHighlights as LeetCodeProfileSnapshot["recentHighlights"])
                    : [],
                },
              }
            : {}),
          ...(platform === "HackerRank" && snap
            ? {
                hackerrank: {
                  username: String(snap.username ?? matched.username ?? username),
                  profileUrl: String(snap.profileUrl ?? matched.profile_url ?? profileUrl),
                  totalBadges: typeof snap.totalBadges === "number" ? snap.totalBadges : null,
                  badges: Array.isArray(snap.badges)
                    ? (snap.badges as HackerRankProfileSnapshot["badges"])
                    : [],
                  problemSolvingStars:
                    typeof snap.problemSolvingStars === "number" ? snap.problemSolvingStars : null,
                  skillBadges: Array.isArray(snap.skillBadges)
                    ? (snap.skillBadges as string[])
                    : [],
                  challengeHighlights: Array.isArray(snap.challengeHighlights)
                    ? (snap.challengeHighlights as string[])
                    : [],
                  totalCertifications:
                    typeof snap.totalCertifications === "number"
                      ? snap.totalCertifications
                      : Array.isArray(snap.certifications)
                        ? snap.certifications.length
                        : null,
                  certifications: Array.isArray(snap.certifications)
                    ? (snap.certifications as HackerRankProfileSnapshot["certifications"])
                    : [],
                },
              }
            : {}),
          ...(platform === "CodeChef" && snap
            ? {
                codechef: {
                  username: String(snap.username ?? matched.username ?? username),
                  profileUrl: String(snap.profileUrl ?? matched.profile_url ?? profileUrl),
                  currentRating: typeof snap.currentRating === "number" ? snap.currentRating : null,
                  highestRating: typeof snap.highestRating === "number" ? snap.highestRating : null,
                  stars: typeof snap.stars === "string" ? snap.stars : null,
                  globalRank: typeof snap.globalRank === "number" ? snap.globalRank : null,
                  countryRank: typeof snap.countryRank === "number" ? snap.countryRank : null,
                  totalSolved: typeof snap.totalSolved === "number" ? snap.totalSolved : null,
                  contestsParticipated:
                    typeof snap.contestsParticipated === "number" ? snap.contestsParticipated : null,
                  currentStreakDays:
                    typeof snap.currentStreakDays === "number" ? snap.currentStreakDays : null,
                  maxStreakDays:
                    typeof snap.maxStreakDays === "number" ? snap.maxStreakDays : null,
                  dailySubmissionsTotal:
                    typeof snap.dailySubmissionsTotal === "number" ? snap.dailySubmissionsTotal : null,
                  activeDaysCount:
                    typeof snap.activeDaysCount === "number" ? snap.activeDaysCount : null,
                  totalBadges:
                    typeof snap.totalBadges === "number"
                      ? snap.totalBadges
                      : Array.isArray(snap.badges)
                        ? snap.badges.length
                        : null,
                  badges: Array.isArray(snap.badges)
                    ? (snap.badges as CodeChefProfileSnapshot["badges"])
                    : [],
                  totalCertificates:
                    typeof snap.totalCertificates === "number"
                      ? snap.totalCertificates
                      : Array.isArray(snap.certificates)
                        ? snap.certificates.length
                        : null,
                  certificates: Array.isArray(snap.certificates)
                    ? (snap.certificates as CodeChefProfileSnapshot["certificates"])
                    : [],
                  recentContests: Array.isArray(snap.recentContests)
                    ? (snap.recentContests as CodeChefProfileSnapshot["recentContests"])
                    : [],
                },
              }
            : {}),
          ...(platform === "W3Schools" && snap
            ? {
                w3schools: {
                  username: String(snap.username ?? matched.username ?? username),
                  profileUrl: String(snap.profileUrl ?? matched.profile_url ?? profileUrl),
                  displayName: typeof snap.displayName === "string" ? snap.displayName : null,
                  stars: typeof snap.stars === "number" ? snap.stars : null,
                  totalPoints: typeof snap.totalPoints === "number" ? snap.totalPoints : null,
                  lessonsRead: typeof snap.lessonsRead === "number" ? snap.lessonsRead : null,
                  exercisePoints: typeof snap.exercisePoints === "number" ? snap.exercisePoints : null,
                  quizPoints: typeof snap.quizPoints === "number" ? snap.quizPoints : null,
                  completedChallenges:
                    typeof snap.completedChallenges === "number" ? snap.completedChallenges : null,
                  totalCourses:
                    typeof snap.totalCourses === "number"
                      ? snap.totalCourses
                      : Array.isArray(snap.courses)
                        ? snap.courses.length
                        : null,
                  courses: Array.isArray(snap.courses)
                    ? (snap.courses as W3SchoolsProfileSnapshot["courses"])
                    : [],
                  totalCertificates:
                    typeof snap.totalCertificates === "number"
                      ? snap.totalCertificates
                      : Array.isArray(snap.certificates)
                        ? snap.certificates.length
                        : null,
                  certificates: Array.isArray(snap.certificates)
                    ? (snap.certificates as W3SchoolsProfileSnapshot["certificates"])
                    : [],
                  interests: Array.isArray(snap.interests) ? (snap.interests as string[]) : [],
                },
              }
            : {}),
        };
      }
    }
  }

  if (payload.status) {
    return {
      platform,
      status: payload.status,
      leetcode: payload.leetcode,
      hackerrank: payload.hackerrank,
      codechef: payload.codechef,
      w3schools: payload.w3schools,
      error: payload.error,
    };
  }

  if (!res.ok && payload.error) {
    return {
      platform,
      status: res.status === 429 || res.status >= 500 ? "Sync Failed" : "Data Unavailable",
      error: payload.error,
    };
  }

  return null;
}

export async function fetchCachedCodingProfilesFromEdge(deps?: {
  platform?: CodingPlatform;
  getAuthHeaders?: () => Promise<Record<string, string> | null>;
  edgeUrlOverride?: string | null;
}): Promise<{ ok: boolean; cachedOnly: true; profiles: EdgeCodingProfileRow[] } | null> {
  const edgeUrl =
    deps?.edgeUrlOverride !== undefined ? deps.edgeUrlOverride : getConfiguredEdgeSyncEndpoint();
  if (!edgeUrl) return null;

  const headers = await (deps?.getAuthHeaders?.() ?? resolveCodingEdgeAuthHeaders());
  if (!headers) return null;

  const url = buildCodingSyncEdgeUrl(edgeUrl, {
    mode: "read",
    platform: deps?.platform,
  });
  const res = await fetchJsonWithTimeout<EdgeSyncEnvelope>(url, {
    method: "GET",
    headers,
  });
  if (!res.ok || !res.data || !Array.isArray(res.data.profiles)) {
    return null;
  }
  return {
    ok: true,
    cachedOnly: true,
    profiles: res.data.profiles,
  };
}

export async function defaultFetchLeetCodeProfile(
  username: string,
  profileUrl: string,
  deps?: {
    mode?: "manual" | "read";
    getAuthHeaders?: () => Promise<Record<string, string> | null>;
    edgeUrlOverride?: string | null;
  }
): Promise<ProviderSyncResult> {
  const edgeUrl =
    deps?.edgeUrlOverride !== undefined ? deps.edgeUrlOverride : getConfiguredEdgeSyncEndpoint();
  if (edgeUrl) {
    try {
      const headers = await (deps?.getAuthHeaders?.() ?? resolveCodingEdgeAuthHeaders());
      if (headers) {
        const res = await fetchJsonWithTimeout<EdgeSyncEnvelope>(
          buildCodingSyncEdgeUrl(edgeUrl, {
            mode: deps?.mode ?? "manual",
            platform: "LeetCode",
            username,
          }),
          { method: "GET", headers }
        );
        const mapped = mapEdgeResponseToProviderResult("LeetCode", username, profileUrl, res);
        if (mapped) return mapped;
      }
    } catch {
      // Fallback transparently below
    }
  }

  return {
    platform: "LeetCode",
    status: "Data Unavailable",
    error:
      "LeetCode public GraphQL blocks direct cross-origin browser requests. Connect your profile URL to queue server-side Edge Function sync, or submit Mentor-verified evidence below.",
    leetcode: {
      username,
      profileUrl,
      totalSolved: null,
      easySolved: null,
      mediumSolved: null,
      hardSolved: null,
      contestRating: null,
      activeStreakDays: null,
      recentHighlights: [],
      availabilityNote:
        "Automatic statistics require backend Edge Function proxy (CORS restricted in browser).",
    },
  };
}

export async function defaultFetchHackerRankProfile(
  username: string,
  profileUrl: string,
  deps?: {
    mode?: "manual" | "read";
    getAuthHeaders?: () => Promise<Record<string, string> | null>;
    edgeUrlOverride?: string | null;
  }
): Promise<ProviderSyncResult> {
  const edgeUrl =
    deps?.edgeUrlOverride !== undefined ? deps.edgeUrlOverride : getConfiguredEdgeSyncEndpoint();
  if (edgeUrl) {
    try {
      const headers = await (deps?.getAuthHeaders?.() ?? resolveCodingEdgeAuthHeaders());
      if (headers) {
        const res = await fetchJsonWithTimeout<EdgeSyncEnvelope>(
          buildCodingSyncEdgeUrl(edgeUrl, {
            mode: deps?.mode ?? "manual",
            platform: "HackerRank",
            username,
          }),
          { method: "GET", headers }
        );
        const mapped = mapEdgeResponseToProviderResult("HackerRank", username, profileUrl, res);
        if (mapped) return mapped;
      }
    } catch {
      // Fallback transparently below
    }
  }

  return {
    platform: "HackerRank",
    status: "Data Unavailable",
    error:
      "HackerRank restricts direct cross-origin access and some badge/challenge statistics. Submit screenshots or Google Drive links below for Mentor verification.",
    hackerrank: {
      username,
      profileUrl,
      totalBadges: null,
      badges: [],
      problemSolvingStars: null,
      skillBadges: [],
      challengeHighlights: [],
      totalCertifications: null,
      certifications: [],
      availabilityNote:
        "HackerRank statistics unavailable directly from browser; submit achievement proof for Mentor verification.",
    },
  };
}

export async function defaultFetchCodeChefProfile(
  username: string,
  profileUrl: string,
  deps?: {
    mode?: "manual" | "read";
    getAuthHeaders?: () => Promise<Record<string, string> | null>;
    edgeUrlOverride?: string | null;
  }
): Promise<ProviderSyncResult> {
  const edgeUrl =
    deps?.edgeUrlOverride !== undefined ? deps.edgeUrlOverride : getConfiguredEdgeSyncEndpoint();
  if (edgeUrl) {
    try {
      const headers = await (deps?.getAuthHeaders?.() ?? resolveCodingEdgeAuthHeaders());
      if (headers) {
        const res = await fetchJsonWithTimeout<EdgeSyncEnvelope>(
          buildCodingSyncEdgeUrl(edgeUrl, {
            mode: deps?.mode ?? "manual",
            platform: "CodeChef",
            username,
          }),
          { method: "GET", headers }
        );
        const mapped = mapEdgeResponseToProviderResult("CodeChef", username, profileUrl, res);
        if (mapped) return mapped;
      }
    } catch {
      // Fallback transparently below
    }
  }

  return {
    platform: "CodeChef",
    status: "Data Unavailable",
    error:
      "CodeChef blocks direct cross-origin browser requests. Connect your profile URL to queue server-side Edge Function sync, or submit Mentor-verified evidence below.",
    codechef: {
      username,
      profileUrl,
      currentRating: null,
      highestRating: null,
      stars: null,
      globalRank: null,
      countryRank: null,
      totalSolved: null,
      contestsParticipated: null,
      currentStreakDays: null,
      maxStreakDays: null,
      dailySubmissionsTotal: null,
      activeDaysCount: null,
      totalBadges: null,
      badges: [],
      totalCertificates: null,
      certificates: [],
      recentContests: [],
      availabilityNote:
        "Automatic statistics require backend Edge Function proxy (CORS restricted in browser).",
    },
  };
}

export async function defaultFetchW3SchoolsProfile(
  username: string,
  profileUrl: string,
  deps?: {
    mode?: "manual" | "read";
    getAuthHeaders?: () => Promise<Record<string, string> | null>;
    edgeUrlOverride?: string | null;
  }
): Promise<ProviderSyncResult> {
  const edgeUrl =
    deps?.edgeUrlOverride !== undefined ? deps.edgeUrlOverride : getConfiguredEdgeSyncEndpoint();
  if (edgeUrl) {
    try {
      const headers = await (deps?.getAuthHeaders?.() ?? resolveCodingEdgeAuthHeaders());
      if (headers) {
        const res = await fetchJsonWithTimeout<EdgeSyncEnvelope>(
          buildCodingSyncEdgeUrl(edgeUrl, {
            mode: deps?.mode ?? "manual",
            platform: "W3Schools",
            username,
          }),
          { method: "GET", headers }
        );
        const mapped = mapEdgeResponseToProviderResult("W3Schools", username, profileUrl, res);
        if (mapped) return mapped;
      }
    } catch {
      // Fallback transparently below
    }
  }

  try {
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      `https://pathfinder-api.kai.w3spaces.com/public-profile-api/${encodeURIComponent(username)}`,
      { headers: { Accept: "application/json" } }
    );
    if (res.status === 404) {
      return {
        platform: "W3Schools",
        status: "Data Unavailable",
        error: `W3Schools public profile "${username}" not found. Enable Public Profile on w3profile.com or submit Mentor verification proof below.`,
      };
    }
    if (res.status === 429) {
      return {
        platform: "W3Schools",
        status: "Sync Failed",
        error: "W3Schools public profile API rate limit reached.",
      };
    }
    if (res.ok && res.data && typeof res.data === "object") {
      const data = res.data;
      const act = (data.activity && typeof data.activity === "object" ? data.activity : {}) as Record<string, unknown>;
      const toNumOrNull = (v: unknown) =>
        v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))
          ? Math.round(Number(v))
          : null;
      const courses = (Array.isArray(data.skills) ? data.skills : [])
        .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object")
        .map((s) => ({
          id: String(s.id ?? s.name ?? "").trim(),
          name: String(s.name ?? s.id ?? "").trim(),
          activities: Math.max(0, Number(s.activities ?? 0) || 0),
        }))
        .filter((c) => c.name.length > 0)
        .sort((a, b) => b.activities - a.activities || a.name.localeCompare(b.name));
      const certificates = (Array.isArray(data.certifications) ? data.certifications : [])
        .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object")
        .map((c) => ({
          ...(typeof c.id === "string" && c.id.trim() ? { id: c.id.trim() } : {}),
          title: String(c.title ?? c.name ?? "").trim(),
          ...(typeof c.dateCompleted === "string" && c.dateCompleted.trim()
            ? { dateCompleted: c.dateCompleted.trim() }
            : {}),
          ...(typeof c.verifyUrl === "string" && /^https?:\/\//i.test(c.verifyUrl.trim())
            ? { verifyUrl: c.verifyUrl.trim() }
            : {}),
        }))
        .filter((c) => c.title.length > 0);
      const interests = (Array.isArray(data.interests) ? data.interests : [])
        .map((it) =>
          typeof it === "string"
            ? it.trim()
            : it && typeof it === "object" && "tagName" in it
              ? String((it as { tagName?: unknown }).tagName ?? "").trim()
              : ""
        )
        .filter(Boolean);
      const personal = (data.personal && typeof data.personal === "object" ? data.personal : {}) as Record<string, unknown>;
      const displayName =
        [
          typeof personal.firstName === "string" ? personal.firstName.trim() : "",
          typeof personal.lastName === "string" ? personal.lastName.trim() : "",
        ]
          .filter(Boolean)
          .join(" ") ||
        (typeof data.nickname === "string" && data.nickname.trim() ? data.nickname.trim() : null);

      return {
        platform: "W3Schools",
        status: "Synced",
        w3schools: {
          username,
          profileUrl,
          displayName,
          stars: toNumOrNull(act.stars),
          totalPoints: toNumOrNull(act.totalPoints ?? data.xp),
          lessonsRead: toNumOrNull(act.lessonsRead),
          exercisePoints: toNumOrNull(act.exercisePoints),
          quizPoints: toNumOrNull(act.quizPoints),
          completedChallenges: toNumOrNull(act.completedChallenges),
          totalCourses: courses.length,
          courses,
          totalCertificates: certificates.length,
          certificates,
          interests,
        },
      };
    }
  } catch {
    // Fallback below
  }

  return {
    platform: "W3Schools",
    status: "Data Unavailable",
    error:
      "W3Schools public profile statistics could not be retrieved directly. Queue server-side Edge Function sync or submit Mentor-verified evidence below.",
    w3schools: {
      username,
      profileUrl,
      displayName: null,
      stars: null,
      totalPoints: null,
      lessonsRead: null,
      exercisePoints: null,
      quizPoints: null,
      completedChallenges: null,
      totalCourses: null,
      courses: [],
      totalCertificates: null,
      certificates: [],
      interests: [],
      availabilityNote:
        "Ensure Public Profile is published on w3profile.com or submit course/certificate proof below.",
    },
  };
}

let activeRegistry: CodingPlatformProviderRegistry = {
  fetchLeetCode: defaultFetchLeetCodeProfile,
  fetchHackerRank: defaultFetchHackerRankProfile,
  fetchGitHub: defaultFetchGitHubProfile,
  fetchCodeChef: defaultFetchCodeChefProfile,
  fetchW3Schools: defaultFetchW3SchoolsProfile,
};

export function getCodingPlatformProviders(): CodingPlatformProviderRegistry {
  return activeRegistry;
}

export function setCodingPlatformProviders(
  override: Partial<CodingPlatformProviderRegistry>
): void {
  activeRegistry = {
    ...activeRegistry,
    ...override,
  };
}

export function resetCodingPlatformProviders(): void {
  activeRegistry = {
    fetchLeetCode: defaultFetchLeetCodeProfile,
    fetchHackerRank: defaultFetchHackerRankProfile,
    fetchGitHub: defaultFetchGitHubProfile,
    fetchCodeChef: defaultFetchCodeChefProfile,
    fetchW3Schools: defaultFetchW3SchoolsProfile,
  };
}

export async function fetchPlatformPublicSnapshot(
  platform: CodingPlatform,
  username: string,
  profileUrl: string
): Promise<ProviderSyncResult> {
  if (platform === "LeetCode") {
    return activeRegistry.fetchLeetCode(username, profileUrl);
  }
  if (platform === "HackerRank") {
    return activeRegistry.fetchHackerRank(username, profileUrl);
  }
  if (platform === "CodeChef") {
    return activeRegistry.fetchCodeChef(username, profileUrl);
  }
  if (platform === "W3Schools") {
    return activeRegistry.fetchW3Schools(username, profileUrl);
  }
  return activeRegistry.fetchGitHub(username, profileUrl);
}
