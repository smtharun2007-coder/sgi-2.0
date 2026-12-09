import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  requireActiveUser,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

export const AUTO_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MANUAL_COOLDOWN_MS = 15 * 60 * 1000;
export const EXTERNAL_PROVIDER_TIMEOUT_MS = 8500;
export const VALID_PLATFORMS = new Set(["LeetCode", "HackerRank", "GitHub"]);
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
  platform: "LeetCode" | "HackerRank" | "GitHub" | string;
  status: "Synced" | "Sync Failed" | "Data Unavailable";
  leetcode?: Record<string, unknown>;
  hackerrank?: Record<string, unknown>;
  github?: Record<string, unknown>;
  error?: string;
}

export type PlatformFetcher = (
  platform: string,
  username: string,
  profileUrl: string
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
  profileUrl: string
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
        }
      }
      userContestRanking(username: $username) {
        rating
      }
      recentAcSubmissionList(username: $username, limit: 5) {
        title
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
      },
      body: JSON.stringify({ query, variables: { username } }),
    });

    if (res.status === 429) {
      return { platform: "LeetCode", status: "Sync Failed", error: "LeetCode rate limit reached." };
    }
    if (!res.ok) {
      return {
        platform: "LeetCode",
        status: "Data Unavailable",
        error: `LeetCode public GraphQL returned HTTP ${res.status}.`,
      };
    }

    const json = await res.json();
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

    return {
      platform: "LeetCode",
      status: "Synced",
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
        activeStreakDays:
          typeof user.userCalendar?.streak === "number" ? user.userCalendar.streak : null,
        recentHighlights: (json?.data?.recentAcSubmissionList ?? []).map((item: any) => ({
          title: item.title,
          acceptanceStatus: item.statusDisplay ?? "Accepted",
        })),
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

export async function fetchHackerRankPublic(
  username: string,
  profileUrl: string
): Promise<PlatformFetchResult> {
  try {
    const res = await fetchWithTimeout(
      `https://www.hackerrank.com/rest/contests/master/hackers/${encodeURIComponent(username)}/badges`,
      { headers: { Accept: "application/json" } }
    );

    if (res.status === 429) {
      return { platform: "HackerRank", status: "Sync Failed", error: "HackerRank rate limit reached." };
    }
    if (!res.ok) {
      return {
        platform: "HackerRank",
        status: "Data Unavailable",
        error: `HackerRank public badge endpoint returned HTTP ${res.status}; Mentor verification available.`,
      };
    }

    const json = await res.json();
    const models: any[] = Array.isArray(json?.models) ? json.models : [];
    const badges = models.map((m) => ({
      name: m.badge_name || m.badge_type,
      level: m.stars ? `${m.stars} Star` : undefined,
      stars: typeof m.stars === "number" ? m.stars : undefined,
    }));
    const problemSolving = models.find((m) =>
      String(m.badge_name || "").toLowerCase().includes("problem solving")
    );

    return {
      platform: "HackerRank",
      status: "Synced",
      hackerrank: {
        username,
        profileUrl,
        totalBadges: badges.length,
        badges,
        problemSolvingStars:
          typeof problemSolving?.stars === "number" ? problemSolving.stars : null,
        skillBadges: badges.map((b) => b.name),
        challengeHighlights: [],
      },
    };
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

export const defaultPlatformFetcher: PlatformFetcher = async (
  platform: string,
  username: string,
  profileUrl: string
) => {
  if (platform === "LeetCode") return fetchLeetCodePublic(username, profileUrl);
  if (platform === "HackerRank") return fetchHackerRankPublic(username, profileUrl);
  if (platform === "GitHub") return fetchGitHubPublic(username, profileUrl);
  return { platform, status: "Sync Failed", error: `Unsupported platform "${platform}".` };
};

function extractSnapshot(res: PlatformFetchResult): Record<string, unknown> | null {
  if (res.platform === "LeetCode" && res.leetcode) return res.leetcode;
  if (res.platform === "HackerRank" && res.hackerrank) return res.hackerrank;
  if (res.platform === "GitHub" && res.github) return res.github;
  return null;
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

  const fetched = await fetcher(row.platform, validHandle, row.profile_url);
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

      for (const row of targets) {
        if (row.last_attempted_sync_at) {
          const elapsed = nowMs - new Date(row.last_attempted_sync_at).getTime();
          if (elapsed >= 0 && elapsed < MANUAL_COOLDOWN_MS) {
            const waitMin = Math.ceil((MANUAL_COOLDOWN_MS - elapsed) / 60000);
            return jsonResponse(
              {
                error: `Rate limit active for ${row.platform}. Please wait ${waitMin} minute(s) before manual refresh.`,
              },
              429
            );
          }
        }
      }

      const updatedRows: any[] = [];
      const cutoffIso = new Date(nowMs - MANUAL_COOLDOWN_MS).toISOString();
      for (const row of targets) {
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
          return jsonResponse(
            {
              error: `Refresh already in progress or cooldown active for ${row.platform}. Please retry shortly.`,
            },
            429
          );
        }
        const res = await syncProfileRow(deps.adminClient, row, fetcher, nowMs);
        if (res.dbError) {
          return jsonResponse({ error: res.dbError }, 500);
        }
        updatedRows.push(res.row);
      }

      return jsonResponse({ ok: true, cachedOnly: false, profiles: updatedRows });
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
