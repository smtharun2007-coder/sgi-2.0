import type {
  CodingPlatform,
  ConnectedCodingPlatformRecord,
  ParsedCodingProfileUrl,
} from "@/types/coding";

export const CODING_PLATFORMS: CodingPlatform[] = [
  "LeetCode",
  "HackerRank",
  "CodeChef",
  "W3Schools",
  "GitHub",
];

export const AUTO_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MANUAL_REFRESH_COOLDOWN_MS = 60 * 1000;

const LEETCODE_RESERVED_SEGMENTS = new Set([
  "problems",
  "problemset",
  "explore",
  "contest",
  "discuss",
  "interview",
  "playground",
  "submissions",
  "accounts",
  "login",
  "signup",
  "graphql",
  "api",
]);

const HACKERRANK_RESERVED_SEGMENTS = new Set([
  "domains",
  "contests",
  "challenges",
  "skills-verification",
  "auth",
  "login",
  "signup",
  "dashboard",
  "apply",
  "jobs",
  "rest",
]);

const GITHUB_RESERVED_SEGMENTS = new Set([
  "settings",
  "features",
  "explore",
  "topics",
  "trending",
  "collections",
  "events",
  "sponsors",
  "marketplace",
  "notifications",
  "issues",
  "pulls",
  "new",
  "orgs",
  "login",
  "signup",
  "join",
  "pricing",
  "security",
  "about",
]);

const LEETCODE_USERNAME_RE = /^[A-Za-z0-9_-]{2,40}$/;
const HACKERRANK_USERNAME_RE = /^[A-Za-z0-9_.-]{2,40}$/;
const CODECHEF_USERNAME_RE = /^[A-Za-z0-9_.-]{2,40}$/;
const W3SCHOOLS_RESERVED_SEGMENTS = new Set([
  "na",
  "n/a",
  "null",
  "undefined",
  "none",
  "static",
  "images",
  "login",
  "signup",
  "api",
  "terms",
  "privacy",
  "about",
]);
const W3SCHOOLS_USERNAME_RE = /^[A-Za-z0-9_.-]{2,64}$/;
const GITHUB_USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;

/**
 * Strictly validates a platform profile URL (no OAuth, tokens, passwords, or unrelated domains)
 * and extracts the normalized username and canonical profile URL.
 */
export function validateAndParseCodingProfileUrl(
  rawUrl: string,
  expectedPlatform: CodingPlatform
): ParsedCodingProfileUrl {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(`Enter your ${expectedPlatform} profile URL.`);
  }
  if (/\s/.test(trimmed)) {
    throw new Error(`${expectedPlatform} profile URL cannot contain spaces.`);
  }
  if (/token=|access_token=|password=|cookie=/i.test(trimmed)) {
    throw new Error(
      "Do not include access tokens, passwords, or session credentials in your profile URL."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid ${expectedPlatform} URL. Provide a full URL starting with https://.`
    );
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`Only HTTPS ${expectedPlatform} profile URLs are permitted.`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname.split("/").filter(Boolean);

  if (expectedPlatform === "LeetCode") {
    if (host !== "leetcode.com") {
      throw new Error("LeetCode profile URL must belong to leetcode.com.");
    }
    let username = "";
    if (segments.length === 2 && segments[0].toLowerCase() === "u") {
      username = segments[1];
    } else if (segments.length === 1) {
      username = segments[0];
    } else {
      throw new Error(
        "Use a valid LeetCode profile URL such as https://leetcode.com/u/your_username/."
      );
    }

    if (
      LEETCODE_RESERVED_SEGMENTS.has(username.toLowerCase()) ||
      !LEETCODE_USERNAME_RE.test(username)
    ) {
      throw new Error("Malformed or unsupported LeetCode username in profile URL.");
    }

    return {
      platform: "LeetCode",
      username,
      canonicalUrl: `https://leetcode.com/u/${username}/`,
    };
  }

  if (expectedPlatform === "HackerRank") {
    if (host !== "hackerrank.com") {
      throw new Error("HackerRank profile URL must belong to hackerrank.com.");
    }
    let username = "";
    if (segments.length === 2 && segments[0].toLowerCase() === "profile") {
      username = segments[1];
    } else if (segments.length === 1) {
      username = segments[0];
    } else {
      throw new Error(
        "Use a valid HackerRank profile URL such as https://www.hackerrank.com/profile/your_username."
      );
    }

    if (
      HACKERRANK_RESERVED_SEGMENTS.has(username.toLowerCase()) ||
      !HACKERRANK_USERNAME_RE.test(username)
    ) {
      throw new Error("Malformed or unsupported HackerRank username in profile URL.");
    }

    return {
      platform: "HackerRank",
      username,
      canonicalUrl: `https://www.hackerrank.com/profile/${username}`,
    };
  }

  if (expectedPlatform === "CodeChef") {
    if (host !== "codechef.com") {
      throw new Error("CodeChef profile URL must belong to codechef.com.");
    }
    if (segments.length !== 2 || segments[0].toLowerCase() !== "users") {
      throw new Error(
        "Use a valid CodeChef profile URL such as https://www.codechef.com/users/your_username."
      );
    }
    const username = segments[1];
    if (
      username.includes("..") ||
      ["na", "n/a", "null", "undefined", "none"].includes(username.toLowerCase()) ||
      !CODECHEF_USERNAME_RE.test(username)
    ) {
      throw new Error("Malformed or unsupported CodeChef username in profile URL.");
    }

    return {
      platform: "CodeChef",
      username,
      canonicalUrl: `https://www.codechef.com/users/${username}`,
    };
  }

  if (expectedPlatform === "W3Schools") {
    let username = "";
    if (host === "w3profile.com") {
      if (segments.length !== 1) {
        throw new Error(
          "Use a valid W3Schools public profile URL such as https://www.w3profile.com/your_username."
        );
      }
      username = segments[0];
    } else if (host === "w3schools.com" || host === "profile.w3schools.com") {
      if (segments.length === 2 && segments[0].toLowerCase() === "profile") {
        username = segments[1];
      } else {
        throw new Error(
          "Use your W3Schools public profile URL such as https://www.w3profile.com/your_username."
        );
      }
    } else {
      throw new Error(
        "W3Schools profile URL must belong to w3profile.com or w3schools.com/profile/."
      );
    }

    if (
      username.includes("..") ||
      W3SCHOOLS_RESERVED_SEGMENTS.has(username.toLowerCase()) ||
      !W3SCHOOLS_USERNAME_RE.test(username)
    ) {
      throw new Error("Malformed or unsupported W3Schools username in profile URL.");
    }

    return {
      platform: "W3Schools",
      username,
      canonicalUrl: `https://www.w3profile.com/${username}`,
    };
  }

  // GitHub
  if (host !== "github.com") {
    throw new Error("GitHub profile URL must belong to github.com.");
  }
  if (segments.length !== 1) {
    throw new Error(
      "Provide your GitHub profile URL (https://github.com/your-username), not a repository URL."
    );
  }
  const username = segments[0];
  if (
    GITHUB_RESERVED_SEGMENTS.has(username.toLowerCase()) ||
    !GITHUB_USERNAME_RE.test(username)
  ) {
    throw new Error("Malformed or unsupported GitHub username in profile URL.");
  }

  return {
    platform: "GitHub",
    username,
    canonicalUrl: `https://github.com/${username}`,
  };
}

/**
 * Detects whether another student already claimed the same platform username.
 */
export function findDuplicatePlatformOwner(
  records: ConnectedCodingPlatformRecord[],
  currentStudentRollNo: string,
  platform: CodingPlatform,
  username: string
): ConnectedCodingPlatformRecord | null {
  const normalizedRoll = currentStudentRollNo.trim().toUpperCase();
  const normalizedHandle = username.trim().toLowerCase();
  return (
    records.find(
      (r) =>
        r.platform === platform &&
        r.studentRollNo.trim().toUpperCase() !== normalizedRoll &&
        (r.username ?? "").trim().toLowerCase() === normalizedHandle
    ) ?? null
  );
}

/**
 * Checks manual refresh cooldown eligibility per connected platform.
 */
export function getManualRefreshRemainingSeconds(
  record: Pick<ConnectedCodingPlatformRecord, "lastAttemptedSyncAt">,
  nowMs: number = Date.now(),
  cooldownMs: number = MANUAL_REFRESH_COOLDOWN_MS
): number {
  if (!record.lastAttemptedSyncAt) return 0;
  const lastMs = Date.parse(record.lastAttemptedSyncAt);
  if (Number.isNaN(lastMs)) return 0;
  const remaining = cooldownMs - (nowMs - lastMs);
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

/**
 * Determines whether a connected platform record is due for its 24-hour backend sync.
 */
export function isPlatformDueForScheduledSync(
  record: ConnectedCodingPlatformRecord,
  nowMs: number = Date.now(),
  intervalMs: number = AUTO_SYNC_INTERVAL_MS
): boolean {
  if (!record.profileUrl || !record.username) return false;
  if (record.syncStatus === "Not Connected") return false;
  if (!record.lastAttemptedSyncAt) return true;
  const lastMs = Date.parse(record.lastAttemptedSyncAt);
  if (Number.isNaN(lastMs)) return true;
  return nowMs - lastMs >= intervalMs;
}
