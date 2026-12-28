import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";
import {
  computeLeetCodeCurrentStreak,
  DEFAULT_LEETCODE_TIMEZONE,
  evaluateDailyLeetCodeSubmissions,
  formatDateInTimeZone,
  isAcceptedLeetCodeSubmission,
  normalizeIanaTimeZone,
  parseLeetCodeTimestampMs,
} from "../_shared/leetcodeActivity.ts";

export const AUTO_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MANUAL_COOLDOWN_MS = 15 * 60 * 1000;
export const EXTERNAL_PROVIDER_TIMEOUT_MS = 8500;
export const HACKERRANK_PUBLIC_CACHE_TTL_MS = 5 * 60 * 1000;
const HACKERRANK_MAX_CACHE_ENTRIES = 200;
const HACKERRANK_USER_AGENT = "SGI-2.0-CodingSync/1.0";
export const VALID_PLATFORMS = new Set(["LeetCode", "HackerRank", "GitHub", "CodeChef", "W3Schools"]);
const INVALID_HANDLE_VALUES = new Set(["na", "n/a", "null", "undefined", "none", "-"]);
const VALID_HANDLE_RE = /^[a-zA-Z0-9._-]{1,64}$/;

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs: number = EXTERNAL_PROVIDER_TIMEOUT_MS
): Promise<Response> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : undefined;
  try {
    return await fetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface PlatformFetchResult {
  platform: "LeetCode" | "HackerRank" | "GitHub" | "CodeChef" | "W3Schools" | string;
  status: "Synced" | "Sync Failed" | "Data Unavailable";
  leetcode?: Record<string, unknown>;
  hackerrank?: Record<string, unknown>;
  github?: Record<string, unknown>;
  codechef?: Record<string, unknown>;
  w3schools?: Record<string, unknown>;
  recentAcSubmissions?: Array<{
    title: string;
    titleSlug?: string;
    timestamp: string;
    acceptanceStatus: string;
  }>;
  hasSubmissionFeed?: boolean;
  error?: string;
}

export type PlatformFetcher = (
  platform: string,
  username: string,
  profileUrl: string,
  nowMs?: number
) => Promise<PlatformFetchResult>;

export function validateCodingHandle(rawUsername: unknown): string | null {
  if (typeof rawUsername !== "string") return null;
  const trimmed = rawUsername.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  if (trimmed.includes("..") || /[\\/%?#\s\x00-\x1f]/i.test(trimmed)) return null;
  if (INVALID_HANDLE_VALUES.has(trimmed.toLowerCase())) return null;
  if (!VALID_HANDLE_RE.test(trimmed)) return null;
  return trimmed;
}

export async function fetchLeetCodePublic(
  username: string,
  profileUrl: string,
  nowMs: number = Date.now()
): Promise<PlatformFetchResult> {
  const query = `
    query getUserProfile($username: String!) {
      matchedUser(username: $username) {
        username
        submitStats {
          acSubmissionNum { difficulty count }
        }
        userCalendar {
          streak
          totalActiveDays
          submissionCalendar
        }
        badges {
          id
          name
          shortName
          displayName
          icon
          creationDate
          category
        }
      }
      userContestRanking(username: $username) {
        rating
      }
      recentAcSubmissionList(username: $username, limit: 20) {
        title
        titleSlug
        timestamp
        statusDisplay
      }
    }
  `;

  try {
    const res = await fetchWithTimeout("https://leetcode.com/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Referer: "https://leetcode.com",
        "User-Agent": "SGI-2.0-CodingSync/1.0",
      },
      body: JSON.stringify({ query, variables: { username } }),
    });

    if (res.status === 429) {
      return { platform: "LeetCode", status: "Sync Failed", error: "LeetCode rate limit reached." };
    }
    if (!res.ok) {
      return {
        platform: "LeetCode",
        status: res.status >= 500 ? "Sync Failed" : "Data Unavailable",
        error: `LeetCode public GraphQL returned HTTP ${res.status}.`,
      };
    }

    const json = await res.json();
    if (Array.isArray(json?.errors) && json.errors.length > 0 && !json?.data?.matchedUser) {
      return {
        platform: "LeetCode",
        status: "Data Unavailable",
        error: `LeetCode public GraphQL rejected query for "${username}".`,
      };
    }
    const user = json?.data?.matchedUser;
    if (!user) {
      return {
        platform: "LeetCode",
        status: "Data Unavailable",
        error: `LeetCode user "${username}" not found or profile stats unavailable.`,
      };
    }

    const nums: Array<{ difficulty: string; count: number }> =
      user.submitStats?.acSubmissionNum ?? [];
    const findCount = (diff: string) =>
      nums.find((n) => n.difficulty.toLowerCase() === diff)?.count ?? null;

    const rawSubmissions = json?.data?.recentAcSubmissionList;
    const hasSubmissionFeed = Array.isArray(rawSubmissions);
    const recentSubmissionsList = hasSubmissionFeed ? rawSubmissions : [];

    const acceptedSubmissions: Array<{
      title: string;
      titleSlug?: string;
      timestamp: string;
      acceptanceStatus: string;
    }> = [];

    const recentHighlights = recentSubmissionsList
      .filter((item: any) => item && typeof item === "object" && isAcceptedLeetCodeSubmission(item, true))
      .map((item: any) => {
        const tsMs = parseLeetCodeTimestampMs(item.timestamp);
        const isoTs = tsMs !== null ? new Date(tsMs).toISOString() : undefined;
        const slug = typeof item.titleSlug === "string" && item.titleSlug.trim() ? item.titleSlug.trim() : undefined;
        const statusDisplay =
          typeof item.statusDisplay === "string" && item.statusDisplay.trim()
            ? item.statusDisplay.trim()
            : "Accepted";
        if (isoTs) {
          acceptedSubmissions.push({
            title: String(item.title ?? ""),
            ...(slug ? { titleSlug: slug } : {}),
            timestamp: isoTs,
            acceptanceStatus: statusDisplay,
          });
        }
        return {
          title: item.title,
          acceptanceStatus: statusDisplay,
          ...(slug ? { titleSlug: slug } : {}),
          ...(isoTs ? { timestamp: isoTs } : {}),
        };
      });

    const maxStreakDays =
      typeof user.userCalendar?.streak === "number" ? user.userCalendar.streak : null;
    const currentStreakDays = computeLeetCodeCurrentStreak({
      submissionCalendar: user.userCalendar?.submissionCalendar,
      recentAcSubmissions: acceptedSubmissions,
      nowMs,
    });

    const rawBadges: any[] = Array.isArray(user.badges) ? user.badges : [];
    const badges = rawBadges
      .filter((b) => b && typeof b === "object" && (b.displayName || b.name || b.shortName))
      .map((b) => {
        const rawIcon = typeof b.icon === "string" ? b.icon.trim() : "";
        const iconUrl = rawIcon
          ? rawIcon.startsWith("http")
            ? rawIcon
            : rawIcon.startsWith("/")
              ? `https://leetcode.com${rawIcon}`
              : undefined
          : undefined;
        return {
          ...(b.id ? { id: String(b.id) } : {}),
          name: String(b.name || b.shortName || b.displayName),
          ...(b.displayName ? { displayName: String(b.displayName) } : {}),
          ...(b.category ? { category: String(b.category) } : {}),
          ...(b.creationDate ? { creationDate: String(b.creationDate) } : {}),
          ...(iconUrl ? { iconUrl } : {}),
        };
      });

    return {
      platform: "LeetCode",
      status: "Synced",
      hasSubmissionFeed,
      recentAcSubmissions: acceptedSubmissions,
      leetcode: {
        username: user.username || username,
        profileUrl,
        totalSolved: findCount("all"),
        easySolved: findCount("easy"),
        mediumSolved: findCount("medium"),
        hardSolved: findCount("hard"),
        contestRating:
          typeof json?.data?.userContestRanking?.rating === "number"
            ? Math.round(json.data.userContestRanking.rating)
            : null,
        activeStreakDays: currentStreakDays,
        maxStreakDays,
        totalBadges: badges.length,
        badges,
        recentHighlights,
      },
    };
  } catch (err) {
    return {
      platform: "LeetCode",
      status: "Sync Failed",
      error: err instanceof Error ? err.message : "LeetCode sync network failure.",
    };
  }
}

interface HackerRankCacheEntry {
  expiresAt: number;
  result: PlatformFetchResult;
}

const hackerRankPublicCache = new Map<string, HackerRankCacheEntry>();

export function clearHackerRankPublicCache(): void {
  hackerRankPublicCache.clear();
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

interface ParsedHackerRankBadge {
  name: string;
  level?: string;
  stars?: number;
}

function parseHackerRankBadgesPayload(json: unknown): {
  badges: ParsedHackerRankBadge[];
  problemSolvingStars: number | null;
} | null {
  if (!isPlainRecord(json)) return null;
  if (json.status === false) return null;
  if (json.status !== undefined && typeof json.status !== "boolean") return null;
  if (!Array.isArray(json.models)) return null;

  const badges: ParsedHackerRankBadge[] = [];
  let problemSolvingStars: number | null = null;

  for (const rawItem of json.models) {
    if (!isPlainRecord(rawItem)) return null;
    const rawName =
      typeof rawItem.badge_name === "string" && rawItem.badge_name.trim()
        ? rawItem.badge_name.trim()
        : typeof rawItem.badge_short_name === "string" && rawItem.badge_short_name.trim()
          ? rawItem.badge_short_name.trim()
          : typeof rawItem.badge_type === "string" && rawItem.badge_type.trim()
            ? rawItem.badge_type.trim()
            : "";
    if (!rawName) return null;

    if (rawItem.stars !== undefined && rawItem.stars !== null) {
      if (typeof rawItem.stars !== "number" || !Number.isFinite(rawItem.stars) || rawItem.stars < 0) {
        return null;
      }
    }
    const stars = typeof rawItem.stars === "number" ? rawItem.stars : undefined;
    const level =
      typeof rawItem.level === "number" && Number.isFinite(rawItem.level)
        ? `Level ${rawItem.level}`
        : stars !== undefined
          ? `${stars} Star`
          : undefined;

    badges.push({
      name: rawName,
      ...(level !== undefined ? { level } : {}),
      ...(stars !== undefined ? { stars } : {}),
    });

    if (
      problemSolvingStars === null &&
      (rawName.toLowerCase().includes("problem solving") ||
        String(rawItem.badge_type ?? "").toLowerCase().includes("problem_solving"))
    ) {
      if (stars !== undefined) problemSolvingStars = stars;
    }
  }

  return { badges, problemSolvingStars };
}

interface ParsedHackerRankCertificate {
  id?: string;
  title: string;
  level?: string;
  description?: string;
  trackSlug?: string;
  completedAt?: string;
  verifyUrl?: string;
  imageUrl?: string;
}

function parseHackerRankCertificatesPayload(json: unknown): {
  certifications: ParsedHackerRankCertificate[];
} | null {
  if (!isPlainRecord(json) || !Array.isArray(json.data)) return null;

  const certifications: ParsedHackerRankCertificate[] = [];

  for (const rawItem of json.data) {
    if (!isPlainRecord(rawItem)) continue;
    const attrs = rawItem.attributes;
    if (!isPlainRecord(attrs)) continue;

    const status = typeof attrs.status === "string" ? attrs.status.trim().toLowerCase() : "";
    const hasCertImage =
      typeof attrs.certificate_image === "string" && attrs.certificate_image.trim().length > 0;
    const isFailed = status === "test_failed" || status === "failed";
    const isPassed =
      status === "test_passed" ||
      status === "passed" ||
      status === "verified" ||
      (!isFailed && hasCertImage);

    if (!isPassed) continue;

    const certMeta = isPlainRecord(attrs.certificate) ? attrs.certificate : null;
    const certList = Array.isArray(attrs.certificates) ? attrs.certificates : [];
    const firstCertName =
      certList.length > 0 && typeof certList[0] === "string" ? certList[0].trim() : "";
    const metaLabel =
      certMeta && typeof certMeta.label === "string" ? certMeta.label.trim() : "";
    const metaLevel =
      certMeta && typeof certMeta.level === "string" ? certMeta.level.trim() : "";
    const metaDescription =
      certMeta && typeof certMeta.description === "string" ? certMeta.description.trim() : "";
    const metaTrackSlug =
      certMeta && typeof certMeta.track_slug === "string" ? certMeta.track_slug.trim() : "";

    const title =
      firstCertName ||
      (metaLabel ? (metaLevel ? `${metaLabel} (${metaLevel})` : metaLabel) : "");
    if (!title) continue;

    const id = typeof rawItem.id === "string" && rawItem.id.trim() ? rawItem.id.trim() : undefined;
    const rawCompleted =
      typeof attrs.completed_at === "string" && attrs.completed_at.trim()
        ? attrs.completed_at.trim()
        : typeof attrs.alloted_at === "string" && attrs.alloted_at.trim()
          ? attrs.alloted_at.trim()
          : undefined;
    const verifyUrl = id
      ? `https://www.hackerrank.com/certificates/${encodeURIComponent(id)}`
      : undefined;
    const imageUrl =
      typeof attrs.certificate_image === "string" &&
      /^https?:\/\//i.test(attrs.certificate_image.trim())
        ? attrs.certificate_image.trim()
        : undefined;

    certifications.push({
      ...(id ? { id } : {}),
      title,
      ...(metaLevel ? { level: metaLevel } : {}),
      ...(metaDescription ? { description: metaDescription } : {}),
      ...(metaTrackSlug ? { trackSlug: metaTrackSlug } : {}),
      ...(rawCompleted ? { completedAt: rawCompleted } : {}),
      ...(verifyUrl ? { verifyUrl } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    });
  }

  return { certifications };
}

function storeHackerRankCache(key: string, result: PlatformFetchResult, nowMs: number): void {
  if (hackerRankPublicCache.size >= HACKERRANK_MAX_CACHE_ENTRIES) {
    const oldestKey = hackerRankPublicCache.keys().next().value;
    if (oldestKey !== undefined) hackerRankPublicCache.delete(oldestKey);
  }
  hackerRankPublicCache.set(key, {
    expiresAt: nowMs + HACKERRANK_PUBLIC_CACHE_TTL_MS,
    result,
  });
}

export async function fetchHackerRankPublic(
  username: string,
  profileUrl: string,
  options?: { useCache?: boolean; nowMs?: number }
): Promise<PlatformFetchResult> {
  const validHandle = validateCodingHandle(username);
  if (!validHandle) {
    return {
      platform: "HackerRank",
      status: "Data Unavailable",
      error: "Invalid HackerRank username; Mentor verification available.",
    };
  }

  const canonicalUrl =
    /^https:\/\/(?:www\.)?hackerrank\.com\/profile\/[A-Za-z0-9_.-]+$/i.test(profileUrl.trim())
      ? `https://www.hackerrank.com/profile/${validHandle}`
      : `https://www.hackerrank.com/profile/${validHandle}`;
  const nowMs = options?.nowMs ?? Date.now();
  const useCache = options?.useCache !== false;
  const cacheKey = validHandle.toLowerCase();

  if (useCache) {
    const cached = hackerRankPublicCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return cached.result;
    }
    if (cached) hackerRankPublicCache.delete(cacheKey);
  }

  const headers = {
    Accept: "application/json",
    "User-Agent": HACKERRANK_USER_AGENT,
  };

  try {
    // 1. Verify public HackerRank profile exists & is publicly readable (no OAuth/passwords)
    const profileRes = await fetchWithTimeout(
      `https://www.hackerrank.com/rest/contests/master/hackers/${encodeURIComponent(validHandle)}/profile`,
      { headers }
    );

    if (profileRes.status === 429) {
      return { platform: "HackerRank", status: "Sync Failed", error: "HackerRank rate limit reached." };
    }
    if (!profileRes.ok) {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: `HackerRank public profile returned HTTP ${profileRes.status}; Mentor verification available.`,
      };
    }

    let profileJson: unknown;
    try {
      profileJson = await profileRes.json();
    } catch {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: "HackerRank profile response was not valid JSON; Mentor verification available.",
      };
    }

    if (!isPlainRecord(profileJson) || !isPlainRecord(profileJson.model)) {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: "HackerRank profile payload failed validation; Mentor verification available.",
      };
    }

    // 2. Retrieve verified public badge JSON from HackerRank's active badges endpoint
    const badgesRes = await fetchWithTimeout(
      `https://www.hackerrank.com/rest/hackers/${encodeURIComponent(validHandle)}/badges`,
      { headers }
    );

    if (badgesRes.status === 429) {
      return { platform: "HackerRank", status: "Sync Failed", error: "HackerRank rate limit reached." };
    }
    if (!badgesRes.ok) {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: `HackerRank badge data unavailable (HTTP ${badgesRes.status}); Mentor verification available.`,
      };
    }

    let badgesJson: unknown;
    try {
      badgesJson = await badgesRes.json();
    } catch {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: "HackerRank badge response was not valid JSON; Mentor verification available.",
      };
    }

    const parsedBadges = parseHackerRankBadgesPayload(badgesJson);
    if (!parsedBadges) {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: "HackerRank badge payload failed schema validation; Mentor verification available.",
      };
    }

    // 3. Best-effort retrieval of earned public HackerRank skill certifications ("My Certifications")
    let certifications: ParsedHackerRankCertificate[] = [];
    let totalCertifications: number | null = null;
    try {
      const certsRes = await fetchWithTimeout(
        `https://www.hackerrank.com/community/v1/test_results/hacker_certificate?username=${encodeURIComponent(validHandle)}`,
        { headers }
      );
      if (certsRes.ok) {
        const certsJson = await certsRes.json().catch(() => null);
        const parsedCerts = parseHackerRankCertificatesPayload(certsJson);
        if (parsedCerts) {
          certifications = parsedCerts.certifications;
          totalCertifications = certifications.length;
        }
      }
    } catch {
      // Optional certificates endpoint unavailable; keep verified badges & profile intact
    }

    const result: PlatformFetchResult = {
      platform: "HackerRank",
      status: "Synced",
      hackerrank: {
        username: validHandle,
        profileUrl: canonicalUrl,
        totalBadges: parsedBadges.badges.length,
        badges: parsedBadges.badges,
        problemSolvingStars: parsedBadges.problemSolvingStars,
        skillBadges: parsedBadges.badges.map((b) => b.name),
        challengeHighlights: [],
        totalCertifications,
        certifications,
      },
    };
    if (useCache) storeHackerRankCache(cacheKey, result, nowMs);
    return result;
  } catch (err) {
    return {
      platform: "HackerRank",
      status: "Sync Failed",
      error: err instanceof Error ? err.message : "HackerRank sync network failure.",
    };
  }
}

export async function fetchGitHubPublic(
  username: string,
  profileUrl: string
): Promise<PlatformFetchResult> {
  try {
    const userRes = await fetchWithTimeout(
      `https://api.github.com/users/${encodeURIComponent(username)}`,
      {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "SGI-2.0-CodingSync" },
      }
    );
    if (userRes.status === 404) {
      return { platform: "GitHub", status: "Data Unavailable", error: `GitHub user "${username}" not found.` };
    }
    if (userRes.status === 403 || userRes.status === 429) {
      return { platform: "GitHub", status: "Sync Failed", error: "GitHub rate limit reached." };
    }
    if (!userRes.ok) {
      return {
        platform: "GitHub",
        status: "Data Unavailable",
        error: `GitHub API returned HTTP ${userRes.status}.`,
      };
    }
    const user = await userRes.json();
    const reposRes = await fetchWithTimeout(
      `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=10`,
      { headers: { Accept: "application/vnd.github+json", "User-Agent": "SGI-2.0-CodingSync" } }
    );
    const repos = reposRes.ok ? await reposRes.json() : [];

    return {
      platform: "GitHub",
      status: "Synced",
      github: {
        username: user.login || username,
        profileUrl,
        publicRepoCount: user.public_repos ?? 0,
        annualContributions: null,
        totalStars: Array.isArray(repos)
          ? repos.reduce((sum: number, r: any) => sum + (r.stargazers_count || 0), 0)
          : 0,
        topLanguages: Array.from(
          new Set((Array.isArray(repos) ? repos : []).map((r: any) => r.language).filter(Boolean))
        ).slice(0, 5),
        recentActivity: [],
        repositories: (Array.isArray(repos) ? repos : []).slice(0, 6).map((r: any) => ({
          name: r.name,
          description: r.description,
          language: r.language,
          stars: r.stargazers_count || 0,
          forks: r.forks_count || 0,
          updatedAt: r.updated_at,
          htmlUrl: r.html_url,
        })),
      },
    };
  } catch (err) {
    return {
      platform: "GitHub",
      status: "Sync Failed",
      error: err instanceof Error ? err.message : "GitHub network failure.",
    };
  }
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#9733;/g, "★")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCodeChefDayEpoch(rawDate: string): number | null {
  const m = rawDate.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function parseCodeChefProfileHtml(
  html: string,
  username: string,
  profileUrl: string,
  nowMs: number = Date.now()
): Record<string, unknown> | null {
  if (!html || typeof html !== "string") return null;
  const hasUserHeader =
    /class=['"]m-username--link['"]/i.test(html) ||
    /"currentUser"\s*:\s*"[^"]+"/i.test(html);
  if (!hasUserHeader) return null;

  const parseIntSafe = (raw: string | undefined): number | null => {
    if (!raw) return null;
    const cleaned = raw.replace(/,/g, "").trim();
    if (!/^\d+$/.test(cleaned)) return null;
    const num = Number.parseInt(cleaned, 10);
    return Number.isFinite(num) ? num : null;
  };

  const ratingMatch = html.match(/<div\s+class=['"]rating-number['"][^>]*>\s*([^<\s]+)\s*<\/div>/i);
  const currentRating = parseIntSafe(ratingMatch?.[1]);

  const highestMatch = html.match(/Highest\s+Rating\s+(\d+)/i);
  const highestNum = parseIntSafe(highestMatch?.[1]);
  const highestRating = highestNum !== null && highestNum > 0 ? highestNum : null;

  const starMatch = html.match(/<span\s+class=['"]rating['"][^>]*>(\d+)\s*(?:&#9733;|★)/i);
  const stars = starMatch?.[1] ? `${starMatch[1]}★` : null;

  const solvedMatch =
    html.match(/Total\s+Problems\s+Solved:\s*([0-9,]+)/i) ??
    html.match(/Fully\s+Solved\s*\(([0-9,]+)\)/i);
  const totalSolved = parseIntSafe(solvedMatch?.[1]);

  const contestsMatch = html.match(/No\.\s*of\s*Contests\s*Participated:\s*<b[^>]*>([0-9,]+)<\/b>/i);
  const contestsParticipated = parseIntSafe(contestsMatch?.[1]);

  const globalRankMatch = html.match(
    /<strong[^>]*>\s*([0-9,]+|Inactive)\s*<\/strong>\s*<\/a>\s*Global\s*Rank/i
  );
  const globalRank = parseIntSafe(globalRankMatch?.[1]);

  const countryRankMatch = html.match(
    /<strong[^>]*>\s*([0-9,]+|Inactive)\s*<\/strong>\s*<\/a>\s*Country\s*Rank/i
  );
  const countryRank = parseIntSafe(countryRankMatch?.[1]);

  // Parse CodeChef daily submission heatmap (userDailySubmissionsStats) for streak & daily total
  let currentStreakDays: number | null = null;
  let maxStreakDays: number | null = null;
  let dailySubmissionsTotal: number | null = null;
  let activeDaysCount: number | null = null;

  const statsMatch = html.match(/var\s+userDailySubmissionsStats\s*=\s*(\[[\s\S]*?\]|\{[\s\S]*?\})\s*;/i);
  if (statsMatch?.[1]) {
    try {
      const parsedStats = JSON.parse(statsMatch[1]);
      const dayTotals = new Map<number, number>();
      let sumValues = 0;

      if (Array.isArray(parsedStats)) {
        for (const entry of parsedStats) {
          if (!entry || typeof entry !== "object") continue;
          const epochDay = normalizeCodeChefDayEpoch(String((entry as Record<string, unknown>).date ?? ""));
          const rawVal = Number((entry as Record<string, unknown>).value ?? (entry as Record<string, unknown>).count ?? 0);
          if (epochDay !== null && Number.isFinite(rawVal) && rawVal > 0) {
            dayTotals.set(epochDay, (dayTotals.get(epochDay) ?? 0) + Math.round(rawVal));
            sumValues += Math.round(rawVal);
          }
        }
      } else if (parsedStats && typeof parsedStats === "object") {
        for (const [k, v] of Object.entries(parsedStats)) {
          const epochDay = normalizeCodeChefDayEpoch(k);
          const rawVal = Number(v ?? 0);
          if (epochDay !== null && Number.isFinite(rawVal) && rawVal > 0) {
            dayTotals.set(epochDay, (dayTotals.get(epochDay) ?? 0) + Math.round(rawVal));
            sumValues += Math.round(rawVal);
          }
        }
      }

      dailySubmissionsTotal = sumValues;
      const sortedDays = Array.from(dayTotals.keys()).sort((a, b) => a - b);
      activeDaysCount = sortedDays.length;

      if (sortedDays.length === 0) {
        currentStreakDays = 0;
        maxStreakDays = 0;
      } else {
        let bestRun = 1;
        let run = 1;
        for (let i = 1; i < sortedDays.length; i++) {
          if (sortedDays[i] === sortedDays[i - 1] + 1) {
            run += 1;
            if (run > bestRun) bestRun = run;
          } else {
            run = 1;
          }
        }
        maxStreakDays = bestRun;

        const istOffsetMs = 330 * 60 * 1000;
        const todayIstEpoch = Math.floor((nowMs + istOffsetMs) / 86_400_000);
        const lastActiveEpoch = sortedDays[sortedDays.length - 1];
        if (todayIstEpoch - lastActiveEpoch <= 1) {
          let activeStreak = 1;
          for (let i = sortedDays.length - 2; i >= 0; i--) {
            if (sortedDays[i] + 1 === sortedDays[i + 1]) activeStreak += 1;
            else break;
          }
          currentStreakDays = activeStreak;
        } else {
          currentStreakDays = 0;
        }
      }
    } catch {
      // Leave streak/daily metrics null if script payload is malformed
    }
  }

  // Parse Badges from <div class='widget badges'>
  const badges: Array<{ title: string; description?: string; imageUrl?: string }> = [];
  const badgesWidgetMatch = html.match(/<div\s+class=['"]widget\s+badges['"][^>]*>([\s\S]*?)<\/div>\s*(?:<a\b|<div\s+class=['"]widget)/i);
  const badgesBlock = badgesWidgetMatch?.[1] ?? "";
  if (badgesBlock) {
    const badgeCards = badgesBlock.split(/<div\s+class=['"]badge['"][^>]*>/i).slice(1);
    for (const card of badgeCards) {
      const titleMatch = card.match(/<p\s+class=['"]badge__title['"][^>]*>([\s\S]*?)<\/p>/i);
      const imgMatch = card.match(/<img[^>]+src=['"]([^'"]+)['"][^>]*>/i);
      const altMatch = card.match(/<img[^>]+alt=['"]([^'"]+)['"][^>]*>/i);
      const descMatch = card.match(/<p\s+class=['"]badge__description['"][^>]*>([\s\S]*?)<\/p>/i);
      const title = stripHtmlTags(titleMatch?.[1] ?? altMatch?.[1] ?? "");
      if (!title) continue;
      const description = descMatch?.[1] ? stripHtmlTags(descMatch[1]) : undefined;
      const rawImg = imgMatch?.[1]?.trim();
      const imageUrl = rawImg && /^https?:\/\//i.test(rawImg) ? rawImg : undefined;
      badges.push({
        title,
        ...(description ? { description } : {}),
        ...(imageUrl ? { imageUrl } : {}),
      });
    }
  }

  // Parse Certificates & Completed Learning/Practice Paths
  const certificates: Array<{
    title: string;
    category?: string;
    verifyUrl?: string;
    completedAt?: string;
  }> = [];
  const seenCertKeys = new Set<string>();

  const certAnchorRe = /<a[^>]+href=['"]([^'"]*(?:\/certificates\/|public_certificates\/)[^'"]*)['"][^>]*>([\s\S]*?)<\/a>/gi;
  let certAnchorMatch: RegExpExecArray | null;
  while ((certAnchorMatch = certAnchorRe.exec(html)) !== null) {
    const rawHref = certAnchorMatch[1].trim();
    const label = stripHtmlTags(certAnchorMatch[2]) || "CodeChef Certificate";
    const verifyUrl = rawHref.startsWith("http")
      ? rawHref
      : rawHref.startsWith("/")
        ? `https://www.codechef.com${rawHref}`
        : undefined;
    const key = `${label.toLowerCase()}::${verifyUrl ?? ""}`;
    if (!seenCertKeys.has(key)) {
      seenCertKeys.add(key);
      certificates.push({
        title: label,
        category: "Certificate",
        ...(verifyUrl ? { verifyUrl } : {}),
      });
    }
  }

  for (const pathCategory of ["Learning Paths", "Practice Paths"] as const) {
    const pathSectionRe = new RegExp(
      `<h3[^>]*>${pathCategory}\\s*\\((\\d+)\\)\\s*<\\/h3>([\\s\\S]*?)(?=<h3\\b|<\\/section>)`,
      "i"
    );
    const sectionMatch = html.match(pathSectionRe);
    const count = parseIntSafe(sectionMatch?.[1]);
    const bodyHtml = sectionMatch?.[2] ?? "";
    if (count && count > 0 && bodyHtml && !/^\s*<p>\s*None\s*<\/p>\s*$/i.test(bodyHtml)) {
      const itemTitleRe = /<(?:h5|a|span)[^>]*>([\s\S]*?)<\/(?:h5|a|span)>/gi;
      let itemMatch: RegExpExecArray | null;
      while ((itemMatch = itemTitleRe.exec(bodyHtml)) !== null) {
        const title = stripHtmlTags(itemMatch[1]);
        if (!title || /^none$/i.test(title)) continue;
        const key = `${title.toLowerCase()}::${pathCategory}`;
        if (!seenCertKeys.has(key)) {
          seenCertKeys.add(key);
          certificates.push({
            title,
            category: pathCategory.replace(/s$/, ""),
          });
        }
      }
    }
  }

  const recentContests: Array<{
    code: string;
    name: string;
    rating: number;
    rank?: number | null;
    endDate?: string;
  }> = [];

  const dvsMatch = html.match(/"date_versus_rating"\s*:\s*\{"all"\s*:\s*(\[[\s\S]*?\])\s*(?:,|})/i);
  if (dvsMatch?.[1]) {
    try {
      const list = JSON.parse(dvsMatch[1]) as Array<Record<string, unknown>>;
      if (Array.isArray(list)) {
        for (const item of list.slice(-5).reverse()) {
          const rating = Number(item?.rating);
          const name = String(item?.name ?? item?.code ?? "").trim();
          const code = String(item?.code ?? "").trim();
          if (!name || !Number.isFinite(rating)) continue;
          const rankVal = Number(item?.rank);
          recentContests.push({
            code,
            name,
            rating: Math.round(rating),
            rank: Number.isFinite(rankVal) && rankVal > 0 ? Math.round(rankVal) : null,
            ...(typeof item?.end_date === "string" && item.end_date.trim()
              ? { endDate: item.end_date.trim() }
              : {}),
          });
        }
      }
    } catch {
      // Ignore malformed contest JSON; core profile metrics remain valid
    }
  }

  return {
    username,
    profileUrl,
    currentRating,
    highestRating,
    stars,
    globalRank,
    countryRank,
    totalSolved,
    contestsParticipated,
    currentStreakDays,
    maxStreakDays,
    dailySubmissionsTotal,
    activeDaysCount,
    totalBadges: badges.length,
    badges,
    totalCertificates: certificates.length,
    certificates,
    recentContests,
  };
}

export async function fetchCodeChefPublic(
  username: string,
  _profileUrl: string,
  nowMs: number = Date.now()
): Promise<PlatformFetchResult> {
  const validHandle = validateCodingHandle(username);
  if (!validHandle) {
    return {
      platform: "CodeChef",
      status: "Data Unavailable",
      error: "Invalid CodeChef username handle.",
    };
  }
  const canonicalUrl = `https://www.codechef.com/users/${validHandle}`;

  try {
    const res = await fetchWithTimeout(
      `https://www.codechef.com/users/${encodeURIComponent(validHandle)}`,
      {
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent": HACKERRANK_USER_AGENT,
        },
      }
    );

    if (res.status === 429) {
      return { platform: "CodeChef", status: "Sync Failed", error: "CodeChef rate limit reached." };
    }
    if (res.status === 404) {
      return {
        platform: "CodeChef",
        status: "Data Unavailable",
        error: `CodeChef user "${validHandle}" was not found.`,
      };
    }
    if (!res.ok) {
      return {
        platform: "CodeChef",
        status: res.status >= 500 ? "Sync Failed" : "Data Unavailable",
        error: `CodeChef returned HTTP ${res.status}.`,
      };
    }

    const html = await res.text();
    const parsed = parseCodeChefProfileHtml(html, validHandle, canonicalUrl, nowMs);
    if (!parsed) {
      return {
        platform: "CodeChef",
        status: "Data Unavailable",
        error: `CodeChef profile "${validHandle}" not found or public stats unavailable.`,
      };
    }

    return {
      platform: "CodeChef",
      status: "Synced",
      codechef: parsed,
    };
  } catch (err) {
    return {
      platform: "CodeChef",
      status: "Sync Failed",
      error: err instanceof Error ? err.message : "CodeChef sync network failure.",
    };
  }
}

export function parseW3SchoolsPublicProfilePayload(
  json: unknown,
  username: string,
  profileUrl: string
): Record<string, unknown> | null {
  if (!isPlainRecord(json)) return null;
  const hasProfileSignal =
    typeof json.userId === "string" ||
    typeof json.nickname === "string" ||
    isPlainRecord(json.activity) ||
    Array.isArray(json.skills) ||
    Array.isArray(json.certifications);
  if (!hasProfileSignal) return null;

  const toNumOrNull = (val: unknown): number | null => {
    const n = Number(val);
    return val !== null && val !== undefined && val !== "" && Number.isFinite(n)
      ? Math.round(n)
      : null;
  };

  const personal = isPlainRecord(json.personal) ? json.personal : null;
  const fullName = [
    typeof personal?.firstName === "string" ? personal.firstName.trim() : "",
    typeof personal?.lastName === "string" ? personal.lastName.trim() : "",
  ]
    .filter(Boolean)
    .join(" ");
  const displayName =
    fullName ||
    (typeof json.nickname === "string" && json.nickname.trim()
      ? json.nickname.trim()
      : null);

  const act = isPlainRecord(json.activity) ? json.activity : null;
  const stars = toNumOrNull(act?.stars);
  const totalPoints = toNumOrNull(act?.totalPoints ?? json.xp);
  const lessonsRead = toNumOrNull(act?.lessonsRead);
  const exercisePoints = toNumOrNull(act?.exercisePoints);
  const quizPoints = toNumOrNull(act?.quizPoints);
  const completedChallenges = toNumOrNull(act?.completedChallenges);

  const rawSkills = Array.isArray(json.skills) ? json.skills : [];
  const courses = rawSkills
    .filter((s) => isPlainRecord(s) && (typeof s.name === "string" || typeof s.id === "string"))
    .map((s) => ({
      id: String(s.id ?? s.name ?? "").trim(),
      name: String(s.name ?? s.id ?? "").trim(),
      activities: Math.max(0, Number(s.activities ?? 0) || 0),
    }))
    .filter((c) => c.name.length > 0)
    .sort((a, b) => b.activities - a.activities || a.name.localeCompare(b.name));

  const rawCerts = Array.isArray(json.certifications) ? json.certifications : [];
  const certificates = rawCerts
    .filter((c) => isPlainRecord(c) && (typeof c.title === "string" || typeof c.name === "string"))
    .map((c) => ({
      ...(typeof c.id === "string" && c.id.trim() ? { id: c.id.trim() } : {}),
      title: String(c.title ?? c.name ?? "").trim(),
      ...(typeof c.dateCompleted === "string" && c.dateCompleted.trim()
        ? { dateCompleted: c.dateCompleted.trim() }
        : {}),
      ...(typeof c.verifyUrl === "string" && /^https?:\/\//i.test(c.verifyUrl.trim())
        ? { verifyUrl: c.verifyUrl.trim() }
        : {}),
    }));

  const rawInterests = Array.isArray(json.interests) ? json.interests : [];
  const interests = rawInterests
    .map((item) => {
      if (typeof item === "string") return item.trim();
      if (isPlainRecord(item) && typeof item.tagName === "string") return item.tagName.trim();
      if (isPlainRecord(item) && typeof item.name === "string") return item.name.trim();
      return "";
    })
    .filter(Boolean);

  return {
    username,
    profileUrl,
    displayName,
    stars,
    totalPoints,
    lessonsRead,
    exercisePoints,
    quizPoints,
    completedChallenges,
    totalCourses: courses.length,
    courses,
    totalCertificates: certificates.length,
    certificates,
    interests,
  };
}

export async function fetchW3SchoolsPublic(
  username: string,
  _profileUrl: string
): Promise<PlatformFetchResult> {
  const validHandle = validateCodingHandle(username);
  if (!validHandle) {
    return {
      platform: "W3Schools",
      status: "Data Unavailable",
      error: "Invalid W3Schools public profile username.",
    };
  }
  const canonicalUrl = `https://www.w3profile.com/${validHandle}`;

  try {
    const res = await fetchWithTimeout(
      `https://pathfinder-api.kai.w3spaces.com/public-profile-api/${encodeURIComponent(validHandle)}`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": HACKERRANK_USER_AGENT,
        },
      }
    );

    if (res.status === 429) {
      return {
        platform: "W3Schools",
        status: "Sync Failed",
        error: "W3Schools rate limit reached.",
      };
    }
    if (res.status === 404) {
      return {
        platform: "W3Schools",
        status: "Data Unavailable",
        error: `W3Schools public profile "${validHandle}" not found. Ensure Public Profile is enabled on w3profile.com, or submit proof below for Mentor verification.`,
      };
    }
    if (!res.ok) {
      return {
        platform: "W3Schools",
        status: res.status >= 500 ? "Sync Failed" : "Data Unavailable",
        error: `W3Schools returned HTTP ${res.status}.`,
      };
    }

    const json = await res.json().catch(() => null);
    const parsed = parseW3SchoolsPublicProfilePayload(json, validHandle, canonicalUrl);
    if (!parsed) {
      return {
        platform: "W3Schools",
        status: "Data Unavailable",
        error: `W3Schools public profile data for "${validHandle}" is unavailable.`,
      };
    }

    return {
      platform: "W3Schools",
      status: "Synced",
      w3schools: parsed,
    };
  } catch (err) {
    return {
      platform: "W3Schools",
      status: "Sync Failed",
      error: err instanceof Error ? err.message : "W3Schools sync network failure.",
    };
  }
}

export const defaultPlatformFetcher: PlatformFetcher = async (
  platform: string,
  username: string,
  profileUrl: string,
  nowMs?: number
) => {
  if (platform === "LeetCode") return fetchLeetCodePublic(username, profileUrl, nowMs);
  if (platform === "HackerRank") return fetchHackerRankPublic(username, profileUrl);
  if (platform === "GitHub") return fetchGitHubPublic(username, profileUrl);
  if (platform === "CodeChef") return fetchCodeChefPublic(username, profileUrl, nowMs);
  if (platform === "W3Schools") return fetchW3SchoolsPublic(username, profileUrl);
  return { platform, status: "Sync Failed", error: `Unsupported platform "${platform}".` };
};

function extractSnapshot(res: PlatformFetchResult): Record<string, unknown> | null {
  if (res.platform === "LeetCode" && res.leetcode) return res.leetcode;
  if (res.platform === "HackerRank" && res.hackerrank) return res.hackerrank;
  if (res.platform === "GitHub" && res.github) return res.github;
  if (res.platform === "CodeChef" && res.codechef) return res.codechef;
  if (res.platform === "W3Schools" && res.w3schools) return res.w3schools;
  return null;
}

async function recordLeetCodeDailyVerificationBestEffort(
  adminClient: SupabaseAdminLike,
  studentId: string | undefined,
  username: string,
  fetched: PlatformFetchResult,
  nowMs: number
): Promise<void> {
  if (!studentId || fetched.status !== "Synced" || !fetched.hasSubmissionFeed) return;
  try {
    let timeZone = DEFAULT_LEETCODE_TIMEZONE;
    const settingsQuery = adminClient
      .from("leetcode_streak_settings")
      .select("timezone")
      .eq("student_id", studentId);
    const settingsRes =
      typeof settingsQuery?.maybeSingle === "function"
        ? await settingsQuery.maybeSingle()
        : await settingsQuery;
    const settingsRow = Array.isArray(settingsRes?.data)
      ? settingsRes.data[0]
      : settingsRes?.data;
    if (settingsRow && typeof settingsRow.timezone === "string") {
      timeZone = normalizeIanaTimeZone(settingsRow.timezone);
    }

    const activeStreakDays =
      typeof fetched.leetcode?.activeStreakDays === "number"
        ? fetched.leetcode.activeStreakDays
        : null;
    const evalRes = evaluateDailyLeetCodeSubmissions({
      recentAcSubmissions: fetched.recentAcSubmissions ?? [],
      activeStreakDays,
      timeZone,
      nowMs,
      assumeRecentAcList: true,
    });
    const localDate = formatDateInTimeZone(nowMs, timeZone);
    const nowIso = new Date(nowMs).toISOString();

    const existingQuery = adminClient
      .from("leetcode_daily_activity_logs")
      .select("*")
      .eq("student_id", studentId)
      .eq("local_date", localDate);
    const existingRes =
      typeof existingQuery?.maybeSingle === "function"
        ? await existingQuery.maybeSingle()
        : await existingQuery;
    const existing = Array.isArray(existingRes?.data)
      ? existingRes.data[0]
      : existingRes?.data;

    // Never downgrade a day already marked completed
    const isCompleted = Boolean(existing?.is_completed) || evalRes.completedToday;
    const acceptedCount = Math.max(
      Number(existing?.accepted_problem_count ?? 0),
      evalRes.acceptedProblemCount
    );
    const nextPayload = {
      student_id: studentId,
      local_date: localDate,
      timezone: timeZone,
      leetcode_username: username,
      is_completed: isCompleted,
      accepted_problem_count: acceptedCount,
      current_streak: evalRes.activeStreakDays,
      last_accepted_submission_at:
        evalRes.lastAcceptedSubmissionAt ?? existing?.last_accepted_submission_at ?? null,
      last_verified_at: nowIso,
      verification_status: isCompleted ? "VERIFIED_COMPLETED" : "VERIFIED_INCOMPLETE",
      verification_error: null,
      updated_at: nowIso,
    };

    if (existing?.id) {
      await adminClient
        .from("leetcode_daily_activity_logs")
        .update(nextPayload)
        .eq("id", existing.id);
    } else {
      await adminClient.from("leetcode_daily_activity_logs").insert({
        ...nextPayload,
        morning_reminder_status: isCompleted ? "SUPPRESSED_COMPLETED" : "NONE",
        evening_reminder_status: isCompleted ? "SUPPRESSED_COMPLETED" : "NONE",
      });
    }
  } catch {
    // Preserve partial test mocks and prevent secondary guardian log errors from failing primary sync
  }
}

export async function syncProfileRow(
  adminClient: SupabaseAdminLike,
  row: any,
  fetcher: PlatformFetcher,
  nowMs: number
): Promise<{ row: any; succeeded: boolean; dbError?: string }> {
  const nowIso = new Date(nowMs).toISOString();
  const nextIso = new Date(nowMs + AUTO_SYNC_INTERVAL_MS).toISOString();

  // Guard missing, null, blank, or invalid platform handles before any external request
  const validHandle = validateCodingHandle(row.username);
  if (!validHandle) {
    const invalidPatch = {
      sync_status: "Data Unavailable",
      last_attempted_sync_at: nowIso,
      next_scheduled_sync_at: nextIso,
      last_error: "Missing or invalid platform handle; external sync skipped.",
      updated_at: nowIso,
    };
    const { data: updated, error: updErr } = await adminClient
      .from("coding_profiles")
      .update(invalidPatch)
      .eq("id", row.id)
      .select()
      .single();

    return {
      row: updated ?? { ...row, ...invalidPatch },
      succeeded: false,
      dbError: updErr ? (updErr as { message?: string }).message ?? "DB update failed" : undefined,
    };
  }

  const fetched = await fetcher(row.platform, validHandle, row.profile_url, nowMs);
  const newSnapshot = extractSnapshot(fetched);

  if (fetched.status === "Synced" && newSnapshot) {
    const patch = {
      snapshot_data: newSnapshot,
      sync_status: "Synced",
      last_attempted_sync_at: nowIso,
      last_successful_sync_at: nowIso,
      next_scheduled_sync_at: nextIso,
      last_error: null,
      updated_at: nowIso,
    };
    const { data: updated, error: updErr } = await adminClient
      .from("coding_profiles")
      .update(patch)
      .eq("id", row.id)
      .select()
      .single();

    if (updErr) {
      return {
        row,
        succeeded: false,
        dbError: (updErr as { message?: string }).message ?? "Unable to save coding snapshot.",
      };
    }

    if (row.platform === "LeetCode") {
      await recordLeetCodeDailyVerificationBestEffort(
        adminClient,
        row.student_id,
        validHandle,
        fetched,
        nowMs
      );
    }

    return { row: updated ?? { ...row, ...patch }, succeeded: true };
  }

  // Preserve previous successful snapshot_data & last_successful_sync_at on failure/unavailable
  const failurePatch = {
    sync_status: fetched.status,
    last_attempted_sync_at: nowIso,
    next_scheduled_sync_at: nextIso,
    last_error: fetched.error ?? "Platform data temporarily unavailable.",
    updated_at: nowIso,
  };
  const { data: updated, error: updErr } = await adminClient
    .from("coding_profiles")
    .update(failurePatch)
    .eq("id", row.id)
    .select()
    .single();

  return {
    row: updated ?? { ...row, ...failurePatch },
    succeeded: false,
    dbError: updErr ? (updErr as { message?: string }).message ?? "DB update failed" : undefined,
  };
}

export async function handleSyncCodingProfiles(
  req: Request,
  deps: {
    adminClient: SupabaseAdminLike;
    fetcher?: PlatformFetcher;
    nowMs?: number;
    allowedOrigins?: string;
  }
): Promise<Response> {
  const allowedOriginsRaw = deps.allowedOrigins;
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const jsonResponse = createReqJsonResponder(req, allowedOriginsRaw);

  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use GET or POST." }, 405);
  }

  const fetcher = deps.fetcher ?? defaultPlatformFetcher;
  const nowMs = deps.nowMs ?? Date.now();

  try {
    const auth = await requireActiveUser(req, deps.adminClient, allowedOriginsRaw);
    if (!auth.ok) return auth.response;
    const caller = auth.profile;

    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    const mode = cleanHeaderText(body?.mode || url.searchParams.get("mode") || "read").toLowerCase();
    const requestedStudentId = cleanHeaderText(
      body?.studentId || url.searchParams.get("studentId")
    );
    const requestedPlatform = cleanHeaderText(
      body?.platform || url.searchParams.get("platform")
    );

    if (mode === "scheduled_24h") {
      return jsonResponse(
        {
          error:
            "Forbidden: scheduled_24h sync moved to the dedicated scheduled-coding-profile-sync endpoint.",
        },
        403
      );
    }

    if (requestedPlatform && !VALID_PLATFORMS.has(requestedPlatform)) {
      return jsonResponse({ error: `Unsupported platform "${requestedPlatform}".` }, 400);
    }

    // 1. Mentor: assigned students only, cached snapshots only (no external fetch)
    if (caller.role === "mentor") {
      if (mode === "manual") {
        return jsonResponse(
          {
            error:
              "Forbidden: Mentors view cached coding-profile snapshots only; external refreshes are restricted.",
          },
          403
        );
      }

      let targetStudentIds: string[] = [];
      if (requestedStudentId) {
        const { data: stu } = await deps.adminClient
          .from("profiles")
          .select("id, assigned_mentor_id")
          .eq("id", requestedStudentId)
          .single();

        if (!stu || stu.assigned_mentor_id !== caller.id) {
          return jsonResponse(
            { error: "Forbidden: Mentors may only view assigned students' coding profiles." },
            403
          );
        }
        targetStudentIds = [stu.id];
      } else {
        const { data: cohort } = await deps.adminClient
          .from("profiles")
          .select("id")
          .eq("assigned_mentor_id", caller.id)
          .eq("role", "student");
        targetStudentIds = (cohort ?? []).map((s: { id: string }) => s.id);
      }

      if (targetStudentIds.length === 0) {
        return jsonResponse({ ok: true, cachedOnly: true, profiles: [] });
      }

      let q = deps.adminClient
        .from("coding_profiles")
        .select("*")
        .in("student_id", targetStudentIds);
      if (requestedPlatform) q = q.eq("platform", requestedPlatform);
      const { data: cachedRows, error: qErr } = await q;
      if (qErr) {
        return jsonResponse(
          { error: (qErr as { message?: string }).message ?? "Unable to query coding profiles." },
          500
        );
      }

      return jsonResponse({
        ok: true,
        cachedOnly: true,
        profiles: cachedRows ?? [],
      });
    }

    // 2. Student: strictly own records (read or cooldown-limited manual refresh)
    if (caller.role === "student") {
      if (requestedStudentId && requestedStudentId !== caller.id) {
        return jsonResponse(
          { error: "Forbidden: Students can only access or refresh their own coding profiles." },
          403
        );
      }

      let q = deps.adminClient
        .from("coding_profiles")
        .select("*")
        .eq("student_id", caller.id);
      if (requestedPlatform) q = q.eq("platform", requestedPlatform);
      const { data: ownRows, error: qErr } = await q;
      if (qErr) {
        return jsonResponse(
          { error: (qErr as { message?: string }).message ?? "Unable to load coding profiles." },
          500
        );
      }

      if (mode !== "manual") {
        return jsonResponse({ ok: true, cachedOnly: true, profiles: ownRows ?? [] });
      }

      const targets = ownRows ?? [];
      if (targets.length === 0) {
        return jsonResponse({ error: "No connected coding profiles found for refresh." }, 404);
      }

      const eligibleTargets: any[] = [];
      const skippedCooldown: Array<{ platform: string; waitMinutes: number; row: any }> = [];

      for (const row of targets) {
        if (row.last_attempted_sync_at) {
          const elapsed = nowMs - new Date(row.last_attempted_sync_at).getTime();
          if (elapsed >= 0 && elapsed < MANUAL_COOLDOWN_MS) {
            const waitMin = Math.ceil((MANUAL_COOLDOWN_MS - elapsed) / 60000);
            skippedCooldown.push({
              platform: String(row.platform),
              waitMinutes: waitMin,
              row,
            });
            continue;
          }
        }
        eligibleTargets.push(row);
      }

      if (eligibleTargets.length === 0) {
        const msg =
          skippedCooldown.length === 1
            ? `Rate limit active for ${skippedCooldown[0].platform}. Please wait ${skippedCooldown[0].waitMinutes} minute(s) before manual refresh.`
            : `Rate limit active (${skippedCooldown
                .map((s) => `${s.platform}: wait ${s.waitMinutes}m`)
                .join(", ")}). Please try again shortly.`;
        return jsonResponse({ error: msg }, 429);
      }

      const updatedById = new Map<string, any>();
      const refreshedPlatforms: string[] = [];
      const cutoffIso = new Date(nowMs - MANUAL_COOLDOWN_MS).toISOString();

      for (const row of eligibleTargets) {
        // Atomically claim cooldown window and verify claim affected this row
        const claimQuery = deps.adminClient
          .from("coding_profiles")
          .update({ last_attempted_sync_at: new Date(nowMs).toISOString() })
          .eq("id", row.id)
          .or(`last_attempted_sync_at.is.null,last_attempted_sync_at.lte.${cutoffIso}`);
        const claimRes =
          typeof (claimQuery as any).select === "function"
            ? await (claimQuery as any).select("id")
            : await claimQuery;
        if (claimRes?.error) {
          return jsonResponse(
            { error: (claimRes.error as { message?: string }).message ?? "Unable to claim coding refresh cooldown." },
            500
          );
        }
        if (Array.isArray(claimRes?.data) && claimRes.data.length === 0) {
          skippedCooldown.push({
            platform: String(row.platform),
            waitMinutes: Math.ceil(MANUAL_COOLDOWN_MS / 60000),
            row,
          });
          continue;
        }
        const res = await syncProfileRow(deps.adminClient, row, fetcher, nowMs);
        if (res.dbError) {
          return jsonResponse({ error: res.dbError }, 500);
        }
        updatedById.set(String(row.id), res.row);
        refreshedPlatforms.push(String(row.platform));
      }

      if (refreshedPlatforms.length === 0) {
        const msg =
          skippedCooldown.length === 1
            ? `Refresh already in progress or cooldown active for ${skippedCooldown[0].platform}. Please retry shortly.`
            : "Refresh already in progress or cooldown active for connected platforms. Please retry shortly.";
        return jsonResponse({ error: msg }, 429);
      }

      const finalProfiles = targets.map(
        (t: any) => updatedById.get(String(t.id)) ?? t
      );

      return jsonResponse({
        ok: true,
        cachedOnly: false,
        profiles: finalProfiles,
        refreshedPlatforms,
        skippedCooldown: skippedCooldown.map(({ platform, waitMinutes }) => ({
          platform,
          waitMinutes,
        })),
      });
    }

    // 3. Admin: controlled institutional read or targeted refresh
    if (caller.role === "admin") {
      if (mode === "manual" && !requestedStudentId && !requestedPlatform) {
        return jsonResponse(
          { error: "Specify studentId or platform when triggering an interactive Admin manual coding sync." },
          400
        );
      }
      let q = deps.adminClient.from("coding_profiles").select("*");
      if (requestedStudentId) q = q.eq("student_id", requestedStudentId);
      if (requestedPlatform) q = q.eq("platform", requestedPlatform);
      if (mode === "manual" && typeof q.limit === "function") q = q.limit(25);
      const { data: rows, error: qErr } = await q;

      if (qErr) {
        return jsonResponse(
          { error: (qErr as { message?: string }).message ?? "Unable to query coding profiles." },
          500
        );
      }

      if (mode !== "manual") {
        return jsonResponse({ ok: true, cachedOnly: true, profiles: rows ?? [] });
      }

      const targetList = rows ?? [];
      const updatedRows: any[] = [];
      const adminSyncConcurrency = 4;
      for (let i = 0; i < targetList.length; i += adminSyncConcurrency) {
        const chunk = targetList.slice(i, i + adminSyncConcurrency);
        const results = await Promise.all(
          chunk.map((row: any) => syncProfileRow(deps.adminClient, row, fetcher, nowMs))
        );
        for (const res of results) {
          if (res.dbError) {
            return jsonResponse({ error: res.dbError }, 500);
          }
          updatedRows.push(res.row);
        }
      }

      return jsonResponse({ ok: true, cachedOnly: false, profiles: updatedRows });
    }

    return jsonResponse({ error: "Forbidden." }, 403);
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "Coding profile sync error.";
    return jsonResponse({ error: safeMsg }, 500);
  }
}
