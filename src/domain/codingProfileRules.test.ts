import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_SYNC_INTERVAL_MS,
  getManualRefreshRemainingSeconds,
  isPlatformDueForScheduledSync,
  validateAndParseCodingProfileUrl,
} from "./codingProfileRules";
import { calculateSgiBreakdown } from "./sgiRules";
import {
  resetCodingPlatformProviders,
  setCodingPlatformProviders,
} from "@/services/codingProfileProviders";
import {
  DuplicateCodingProfileError,
  connectCodingProfile,
  disconnectCodingProfile,
  getStudentPlatformRecords,
  loadCodingProfilesState,
  resetCodingProfilesForTests,
  reviewManualCodingClaim,
  runScheduled24hSyncSweep,
  submitManualCodingClaim,
  syncAllStudentPlatforms,
  syncSinglePlatform,
} from "@/services/codingProfileStore";

describe("codingProfileRules URL validation & schedule", () => {
  it("extracts usernames cleanly from valid LeetCode, HackerRank, and GitHub profile URLs", () => {
    expect(validateAndParseCodingProfileUrl("https://leetcode.com/u/aarav_22/", "LeetCode")).toEqual({
      platform: "LeetCode",
      username: "aarav_22",
      canonicalUrl: "https://leetcode.com/u/aarav_22/",
    });
    expect(
      validateAndParseCodingProfileUrl("https://www.hackerrank.com/profile/aarav.hr", "HackerRank")
    ).toEqual({
      platform: "HackerRank",
      username: "aarav.hr",
      canonicalUrl: "https://www.hackerrank.com/profile/aarav.hr",
    });
    expect(validateAndParseCodingProfileUrl("https://github.com/aarav-cse", "GitHub")).toEqual({
      platform: "GitHub",
      username: "aarav-cse",
      canonicalUrl: "https://github.com/aarav-cse",
    });
    expect(
      validateAndParseCodingProfileUrl("https://www.codechef.com/users/aarav.cc_01", "CodeChef")
    ).toEqual({
      platform: "CodeChef",
      username: "aarav.cc_01",
      canonicalUrl: "https://www.codechef.com/users/aarav.cc_01",
    });
    expect(
      validateAndParseCodingProfileUrl("https://www.w3profile.com/aarav-w3", "W3Schools")
    ).toEqual({
      platform: "W3Schools",
      username: "aarav-w3",
      canonicalUrl: "https://www.w3profile.com/aarav-w3",
    });
    expect(
      validateAndParseCodingProfileUrl("https://www.w3schools.com/profile/aarav-w3", "W3Schools")
    ).toEqual({
      platform: "W3Schools",
      username: "aarav-w3",
      canonicalUrl: "https://www.w3profile.com/aarav-w3",
    });
  });

  it("rejects unrelated domains, non-HTTPS, repo URLs, reserved paths, and credential params", () => {
    expect(() =>
      validateAndParseCodingProfileUrl("http://leetcode.com/u/aarav_22", "LeetCode")
    ).toThrow(/HTTPS/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://github.com/aarav-cse", "LeetCode")
    ).toThrow(/leetcode\.com/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://leetcode.com/problems/two-sum/", "LeetCode")
    ).toThrow(/username/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://www.hackerrank.com/domains/sql", "HackerRank")
    ).toThrow(/username/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://www.codechef.com/problems/TEST", "CodeChef")
    ).toThrow(/CodeChef profile URL/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://www.codechef.com/users/..bad", "CodeChef")
    ).toThrow(/CodeChef username/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://www.w3schools.com/html/default.asp", "W3Schools")
    ).toThrow(/W3Schools public profile URL/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://github.com/aarav-cse/sgi-app", "GitHub")
    ).toThrow(/repository URL/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://github.com/settings", "GitHub")
    ).toThrow(/username/i);
    expect(() =>
      validateAndParseCodingProfileUrl("https://github.com/aarav-cse?access_token=secret", "GitHub")
    ).toThrow(/tokens/i);
  });
});

describe("codingProfileStore connection, sync, cooldown & verification workflows", () => {
  afterEach(() => {
    resetCodingProfilesForTests();
    resetCodingPlatformProviders();
    vi.restoreAllMocks();
  });

  it("connects GitHub URL, fetches live REST API repos & leaves annualContributions null (Data Unavailable)", async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.endsWith("/users/torvalds")) {
        return new Response(
          JSON.stringify({ login: "torvalds", public_repos: 8, html_url: "https://github.com/torvalds" }),
          { status: 200 }
        );
      }
      if (url.includes("/repos")) {
        return new Response(
          JSON.stringify([
            {
              name: "linux",
              description: "Linux kernel source tree",
              language: "C",
              stargazers_count: 180000,
              forks_count: 54000,
              updated_at: "2026-12-01T10:00:00Z",
              html_url: "https://github.com/torvalds/linux",
            },
          ]),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify([{ type: "PushEvent", repo: { name: "torvalds/linux" }, created_at: "2026-12-01T10:00:00Z" }]),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const rec = await connectCodingProfile({
      studentRollNo: "22CSE048",
      platform: "GitHub",
      rawUrl: "https://github.com/torvalds",
      nowMs: 1_700_000_000_000,
    });

    expect(rec.syncStatus).toBe("Synced");
    expect(rec.username).toBe("torvalds");
    expect(rec.github?.publicRepoCount).toBe(8);
    expect(rec.github?.annualContributions).toBeNull();
    expect(rec.github?.repositories[0]?.name).toBe("linux");
    expect(rec.lastSuccessfulSyncAt).toBeTruthy();
  });

  it("prevents duplicate handle hijacking without explicit confirmation", async () => {
    setCodingPlatformProviders({
      fetchLeetCode: async (username, profileUrl) => ({
        platform: "LeetCode",
        status: "Synced",
        leetcode: {
          username,
          profileUrl,
          totalSolved: 120,
          easySolved: 60,
          mediumSolved: 50,
          hardSolved: 10,
          contestRating: null,
          activeStreakDays: 7,
          recentHighlights: [],
        },
      }),
    });

    await connectCodingProfile({
      studentRollNo: "22CSE048",
      platform: "LeetCode",
      rawUrl: "https://leetcode.com/u/shared_handle/",
    });

    await expect(
      connectCodingProfile({
        studentRollNo: "22CSE019",
        platform: "LeetCode",
        rawUrl: "https://leetcode.com/u/shared_handle/",
      })
    ).rejects.toBeInstanceOf(DuplicateCodingProfileError);

    const reassigned = await connectCodingProfile({
      studentRollNo: "22CSE019",
      platform: "LeetCode",
      rawUrl: "https://leetcode.com/u/shared_handle/",
      confirmReassignOwnership: true,
    });
    expect(reassigned.studentRollNo).toBe("22CSE019");
    expect(
      getStudentPlatformRecords(loadCodingProfilesState(), "22CSE048").find(
        (r) => r.platform === "LeetCode"
      )?.syncStatus
    ).toBe("Not Connected");
  });

  it("retains last successful snapshot when subsequent sync fails & enforces cooldown", async () => {
    const t0 = 1_700_000_000_000;
    let shouldFail = false;
    setCodingPlatformProviders({
      fetchLeetCode: async (username, profileUrl) => {
        if (shouldFail) {
          return {
            platform: "LeetCode",
            status: "Sync Failed",
            error: "Upstream endpoint rate-limited",
          };
        }
        return {
          platform: "LeetCode",
          status: "Synced",
          leetcode: {
            username,
            profileUrl,
            totalSolved: 150,
            easySolved: 80,
            mediumSolved: 55,
            hardSolved: 15,
            contestRating: 1620,
            activeStreakDays: 14,
            recentHighlights: [{ title: "Two Sum", difficulty: "Easy", acceptanceStatus: "Accepted" }],
          },
        };
      },
    });

    const first = await connectCodingProfile({
      studentRollNo: "22CSE048",
      platform: "LeetCode",
      rawUrl: "https://leetcode.com/u/aarav_22/",
      nowMs: t0,
    });
    expect(first.leetcode?.totalSolved).toBe(150);
    expect(getManualRefreshRemainingSeconds(first, t0 + 10_000)).toBeGreaterThan(0);

    // Within cooldown throws
    await expect(
      syncSinglePlatform("22CSE048", "LeetCode", { mode: "MANUAL", nowMs: t0 + 10_000 })
    ).rejects.toThrow(/wait/i);

    // Later sync fails -> retains 150 solved & previous lastSuccessfulSyncAt
    shouldFail = true;
    const afterFail = await syncSinglePlatform("22CSE048", "LeetCode", {
      mode: "MANUAL",
      nowMs: t0 + 120_000,
    });
    expect(afterFail.syncStatus).toBe("Sync Failed");
    expect(afterFail.leetcode?.totalSolved).toBe(150);
    expect(afterFail.lastSuccessfulSyncAt).toBe(first.lastSuccessfulSyncAt);
  });

  it("runs independent per-platform refresh & 24-hour scheduled sweep cleanly", async () => {
    const t0 = 1_700_000_000_000;
    setCodingPlatformProviders({
      fetchLeetCode: async (username, profileUrl) => ({
        platform: "LeetCode",
        status: "Synced",
        leetcode: {
          username,
          profileUrl,
          totalSolved: 90,
          easySolved: 50,
          mediumSolved: 30,
          hardSolved: 10,
          contestRating: null,
          activeStreakDays: null,
          recentHighlights: [],
        },
      }),
      fetchHackerRank: async (username, profileUrl) => ({
        platform: "HackerRank",
        status: "Data Unavailable",
        error: "Restricted public stats",
        hackerrank: {
          username,
          profileUrl,
          totalBadges: null,
          badges: [],
          problemSolvingStars: null,
          skillBadges: [],
          challengeHighlights: [],
        },
      }),
    });

    await connectCodingProfile({
      studentRollNo: "22CSE048",
      platform: "LeetCode",
      rawUrl: "https://leetcode.com/u/aarav_22/",
      nowMs: t0,
    });
    await connectCodingProfile({
      studentRollNo: "22CSE048",
      platform: "HackerRank",
      rawUrl: "https://www.hackerrank.com/profile/aarav_hr",
      nowMs: t0,
    });

    const multi = await syncAllStudentPlatforms("22CSE048", { nowMs: t0 + 120_000 });
    expect(multi.length).toBe(2);

    // Before 24h, scheduled sweep processes 0 due records
    const earlyCron = await runScheduled24hSyncSweep(t0 + 60 * 60 * 1000);
    expect(earlyCron.processedCount).toBe(0);

    // After 24h, both are due and processed
    const recCheck = getStudentPlatformRecords(loadCodingProfilesState(), "22CSE048")[0];
    expect(isPlatformDueForScheduledSync(recCheck, t0 + AUTO_SYNC_INTERVAL_MS + 120_000)).toBe(
      true
    );
    const dailyCron = await runScheduled24hSyncSweep(t0 + AUTO_SYNC_INTERVAL_MS + 120_000);
    expect(dailyCron.processedCount).toBe(2);

    disconnectCodingProfile("22CSE048", "LeetCode");
    expect(
      getStudentPlatformRecords(loadCodingProfilesState(), "22CSE048").find(
        (r) => r.platform === "LeetCode"
      )?.syncStatus
    ).toBe("Not Connected");
  });

  it("supports separate manual claim mentor verification without altering SGI score formula", () => {
    const baseSgi = calculateSgiBreakdown({
      cat1OutOf10: 8,
      cat2OutOf10: 8,
      cat3OutOf10: 8,
      gpa: 8.5,
      cgpa: 8.5,
      prevGpa: 8.4,
      attendancePct: 90,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 0,
      otherProjects: [],
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 1,
      workshop: 1,
    });

    const claim = submitManualCodingClaim({
      studentRollNo: "22CSE048",
      studentName: "Aarav Karthik",
      assignedMentorId: "MTR-CSE-014",
      platform: "HackerRank",
      profileUrl: "https://www.hackerrank.com/profile/aarav_22cse048",
      statisticLabel: "Problem Solving Stars",
      claimedValue: "5★ Gold",
      evidenceUrl: "https://drive.google.com/file/d/1DemoProof123/view",
      evidenceName: "HackerRank_Proof.png",
      explanation: "Public endpoint restricted; verified screenshot attached.",
    });

    expect(claim.status).toBe("Student Submitted");

    expect(() =>
      reviewManualCodingClaim({
        claimId: claim.id,
        mentorId: "MTR-OTHER-999",
        decision: "Mentor Verified",
        remarks: "Unauthorized",
      })
    ).toThrow(/assigned mentor/i);

    const verified = reviewManualCodingClaim({
      claimId: claim.id,
      mentorId: "MTR-CSE-014",
      decision: "Mentor Verified",
      remarks: "Verified via Google Drive certificate screenshot.",
    });
    expect(verified.status).toBe("Mentor Verified");

    const sgiAfter = calculateSgiBreakdown({
      cat1OutOf10: 8,
      cat2OutOf10: 8,
      cat3OutOf10: 8,
      gpa: 8.5,
      cgpa: 8.5,
      prevGpa: 8.4,
      attendancePct: 90,
      creditCourses: 1,
      codingPlatforms: 1,
      normalCourses: 1,
      miniProjects: 1,
      mainProjects: 0,
      otherProjects: [],
      leaderWin: 0,
      memberWin: 0,
      leaderPlace: 0,
      memberPlace: 0,
      participation: 1,
      workshop: 1,
    });
    expect(sgiAfter.finalSgi).toBe(baseSgi.finalSgi);
  });

  it("connects and syncs CodeChef profile URL independently and preserves prior snapshot on sync failure", async () => {
    let failNext = false;
    setCodingPlatformProviders({
      fetchCodeChef: async (username, profileUrl) => {
        if (failNext) {
          return {
            platform: "CodeChef",
            status: "Sync Failed",
            error: "CodeChef temporarily unavailable",
          };
        }
        return {
          platform: "CodeChef",
          status: "Synced",
          codechef: {
            username,
            profileUrl,
            currentRating: 1842,
            highestRating: 1905,
            stars: "4★",
            globalRank: 4210,
            countryRank: 3120,
            totalSolved: 185,
            contestsParticipated: 19,
            recentContests: [
              { code: "START150B", name: "Starters 150", rating: 1842, rank: 145 },
            ],
          },
        };
      },
    });

    const connected = await connectCodingProfile({
      studentRollNo: "25CSR326",
      platform: "CodeChef",
      rawUrl: "https://codechef.com/users/tharun_cc",
    });
    expect(connected.syncStatus).toBe("Synced");
    expect(connected.profileUrl).toBe("https://www.codechef.com/users/tharun_cc");
    expect(connected.codechef?.currentRating).toBe(1842);
    expect(connected.codechef?.stars).toBe("4★");

    failNext = true;
    const failedRefresh = await syncSinglePlatform("25CSR326", "CodeChef", {
      mode: "MANUAL",
      bypassCooldown: true,
    });
    expect(failedRefresh.syncStatus).toBe("Sync Failed");
    expect(failedRefresh.codechef?.currentRating).toBe(1842);
  });

  it("connects and syncs W3Schools public profile with all course details & certificates", async () => {
    setCodingPlatformProviders({
      fetchW3Schools: async (username, profileUrl) => ({
        platform: "W3Schools",
        status: "Synced",
        w3schools: {
          username,
          profileUrl,
          displayName: "Tharun S M",
          stars: 14,
          totalPoints: 2450,
          lessonsRead: 88,
          exercisePoints: 900,
          quizPoints: 620,
          completedChallenges: 18,
          totalCourses: 3,
          courses: [
            { id: "html", name: "HTML", activities: 48 },
            { id: "css", name: "CSS", activities: 32 },
            { id: "sql", name: "SQL", activities: 24 },
          ],
          totalCertificates: 1,
          certificates: [
            {
              id: "W3C-101",
              title: "Certified HTML Developer",
              dateCompleted: "2026-11-20",
              verifyUrl: "https://verify.w3schools.com/101",
            },
          ],
          interests: ["Web Development", "SQL"],
        },
      }),
    });

    const connected = await connectCodingProfile({
      studentRollNo: "25CSR326",
      platform: "W3Schools",
      rawUrl: "https://w3profile.com/tharun_w3",
    });
    expect(connected.syncStatus).toBe("Synced");
    expect(connected.profileUrl).toBe("https://www.w3profile.com/tharun_w3");
    expect(connected.w3schools?.totalCourses).toBe(3);
    expect(connected.w3schools?.courses.map((c) => c.name)).toEqual(["HTML", "CSS", "SQL"]);
    expect(connected.w3schools?.certificates[0]?.title).toBe("Certified HTML Developer");
  });
});
