import { describe, expect, it } from "vitest";
import {
  assertRegistrationPermitted,
  closeRegistrationWindowManually,
  computeRegistrationWindowStatus,
  createRegistrationWindow,
  decideModificationRequest,
  formatCountdownRemaining,
  reopenRegistrationWindow,
  requestApplicationModification,
  submitAndLockApplication,
  updateApprovedCodingProfilesOnly,
  validateCodingUrlStrict,
} from "./leapRules";
import {
  leapGovernanceService,
  resetLeapStoreForTests,
  setServerClockOffsetForVerification,
} from "@/services/leapGovernanceStore";

const BASE_MS = Date.UTC(2026, 11, 5, 12, 0, 0); // 2026-12-05T12:00:00Z
const HOUR_MS = 3600 * 1000;

describe("LEAP Registration Deadlines & Auto-Closure Rules", () => {
  it("computes UPCOMING -> OPEN -> CLOSED states deterministically from server timestamps", () => {
    const win = createRegistrationWindow({
      id: "WIN-1",
      title: "Cohort Cycle",
      targetType: "ENROLLMENT",
      batchNo: "11TCS20",
      openingAt: new Date(BASE_MS + HOUR_MS).toISOString(),
      closingAt: new Date(BASE_MS + 5 * HOUR_MS).toISOString(),
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      nowMs: BASE_MS,
    });

    expect(computeRegistrationWindowStatus(win, BASE_MS)).toBe("UPCOMING");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 2 * HOUR_MS)).toBe("OPEN");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 5 * HOUR_MS)).toBe("CLOSED");
    expect(computeRegistrationWindowStatus(win, BASE_MS + 6 * HOUR_MS)).toBe("CLOSED");
    expect(formatCountdownRemaining(win.closingAt, BASE_MS + 5 * HOUR_MS)).toContain(
      "Deadline reached"
    );
  });

  it("rejects creating windows where closing deadline is before or equal to opening time", () => {
    expect(() =>
      createRegistrationWindow({
        id: "WIN-BAD",
        title: "Invalid Window",
        targetType: "ACTIVITY",
        batchNo: "11TCS20",
        openingAt: new Date(BASE_MS + 3 * HOUR_MS).toISOString(),
        closingAt: new Date(BASE_MS + 2 * HOUR_MS).toISOString(),
        actorId: "ADMIN-001",
        actorRole: "admin",
        nowMs: BASE_MS,
      })
    ).toThrow(/strictly later/i);
  });

  it("prevents submissions, activity registrations, and status cancellations after closure", () => {
    resetLeapStoreForTests(BASE_MS);
    // Test expired activity MLA-3 in initial store
    expect(() =>
      leapGovernanceService.registerForActivity({
        activityId: "MLA-3",
        studentRoll: "22CSE031",
      })
    ).toThrow(/CLOSED/i);

    expect(() =>
      leapGovernanceService.cancelActivityRegistration({
        activityId: "MLA-3",
        studentRoll: "22CSE048",
      })
    ).toThrow(/CLOSED/i);

    // Advance server clock beyond enrollment window closing (+6 days)
    setServerClockOffsetForVerification(10 * 24 * HOUR_MS);
    expect(leapGovernanceService.getWindowStatus("LRW-ENROLL-2026")).toBe("CLOSED");
    expect(() =>
      leapGovernanceService.submitStudentApplication({
        studentRoll: "22CSE099",
        studentName: "Fresh Student",
        batchNo: "11TCS20",
        windowId: "LRW-ENROLL-2026",
        fields: {
          willing: "YES",
          mentorId: "MTR-CSE-014",
          mentorName: "Dr. Meenakshi Sundaram",
          leetcodeUrl: "https://leetcode.com/u/fresh99",
          hackerrankUrl: "https://www.hackerrank.com/profile/fresh99",
        },
        declarationAccepted: true,
      })
    ).toThrow(/CLOSED/i);
  });

  it("forbids silent reopening and requires Mentor/Admin authorization + mandatory audit reason", () => {
    const win = createRegistrationWindow({
      id: "WIN-REOPEN",
      title: "Mock Event",
      targetType: "ACTIVITY",
      batchNo: "11TCS20",
      openingAt: new Date(BASE_MS - 10 * HOUR_MS).toISOString(),
      closingAt: new Date(BASE_MS - 1 * HOUR_MS).toISOString(),
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      nowMs: BASE_MS - 12 * HOUR_MS,
    });

    // Student cannot reopen
    expect(() =>
      reopenRegistrationWindow(win, {
        actorId: "22CSE048",
        actorRole: "student",
        newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
        reason: "Need extension",
        nowMs: BASE_MS,
      })
    ).toThrow(/Unauthorized/i);

    // Blank reason rejected
    expect(() =>
      reopenRegistrationWindow(win, {
        actorId: "MTR-CSE-014",
        actorRole: "mentor",
        newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
        reason: "   ",
        nowMs: BASE_MS,
      })
    ).toThrow(/mandatory/i);

    // Valid authorized reopen creates audit trail
    const reopened = reopenRegistrationWindow(win, {
      actorId: "ADMIN-001",
      actorRole: "admin",
      newClosingAt: new Date(BASE_MS + 24 * HOUR_MS).toISOString(),
      reason: "Extended for university symposium participants.",
      nowMs: BASE_MS,
    });
    expect(reopened.reopenedCount).toBe(1);
    expect(reopened.auditHistory[0].action).toBe("REOPENED");
    expect(reopened.auditHistory[0].actorId).toBe("ADMIN-001");
    expect(computeRegistrationWindowStatus(reopened, BASE_MS)).toBe("OPEN");

    const closed = closeRegistrationWindowManually(reopened, {
      actorId: "MTR-CSE-014",
      actorRole: "mentor",
      reason: "Seats filled.",
      nowMs: BASE_MS + 1000,
    });
    expect(computeRegistrationWindowStatus(closed, BASE_MS + 2000)).toBe("CLOSED");
    expect(() => assertRegistrationPermitted(closed, BASE_MS + 2000)).toThrow(/CLOSED/i);
  });
});

describe("LEAP Application Lock & Mentor Modification Approval Rules", () => {
  const openWin = createRegistrationWindow({
    id: "WIN-APP",
    title: "Cohort Cycle",
    targetType: "ENROLLMENT",
    batchNo: "11TCS20",
    openingAt: new Date(BASE_MS - 24 * HOUR_MS).toISOString(),
    closingAt: new Date(BASE_MS + 72 * HOUR_MS).toISOString(),
    actorId: "MTR-CSE-014",
    actorRole: "mentor",
    nowMs: BASE_MS - 24 * HOUR_MS,
  });

  const draftApp = {
    id: "LA-TEST",
    studentRoll: "22CSE088",
    studentName: "Test Student",
    batchNo: "11TCS20",
    windowId: openWin.id,
    enrollmentDecision: "NOT_SUBMITTED" as const,
    lifecycleState: "DRAFT" as const,
    isLocked: false,
    editableFieldsUnlocked: [],
    fields: {
      willing: "YES" as const,
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      leetcodeUrl: "https://leetcode.com/u/test88",
      hackerrankUrl: "https://www.hackerrank.com/profile/test88",
    },
    declarationAccepted: true,
    modificationRequests: [],
    history: [],
  };

  it("enforces strict https/http domain checks on coding profile URLs", () => {
    expect(validateCodingUrlStrict("https://leetcode.com/u/demo", "leetcode.com", true)).toBe(
      true
    );
    expect(validateCodingUrlStrict("javascript:alert(1)", "leetcode.com", true)).toBe(false);
    expect(validateCodingUrlStrict("https://evil.com/leetcode.com", "leetcode.com", true)).toBe(
      false
    );
  });

  it("locks application & coding profiles immediately upon submit and blocks direct bypass edits", () => {
    const submitted = submitAndLockApplication(draftApp, openWin, {
      actorRoll: "22CSE088",
      fields: draftApp.fields,
      declarationAccepted: true,
      nowMs: BASE_MS,
    });

    expect(submitted.isLocked).toBe(true);
    expect(submitted.lifecycleState).toBe("LOCKED");
    expect(submitted.enrollmentDecision).toBe("PENDING");
    expect(submitted.history[0].action).toBe("SUBMITTED_LOCKED");

    // Student cannot directly replace, withdraw (NO), or edit coding URLs
    expect(() =>
      submitAndLockApplication(submitted, openWin, {
        actorRoll: "22CSE088",
        fields: { ...submitted.fields, willing: "NO" },
        declarationAccepted: true,
        nowMs: BASE_MS + 1000,
      })
    ).toThrow(/LOCKED/i);

    expect(() =>
      updateApprovedCodingProfilesOnly(submitted, openWin, {
        actorRoll: "22CSE088",
        leetcodeUrl: "https://leetcode.com/u/hijacked",
        hackerrankUrl: submitted.fields.hackerrankUrl,
        nowMs: BASE_MS + 1000,
      })
    ).toThrow(/LOCKED/i);
  });

  it("preserves original values on Rejected modification and unlocks only permitted fields on Approved modification", () => {
    const submitted = submitAndLockApplication(draftApp, openWin, {
      actorRoll: "22CSE088",
      fields: draftApp.fields,
      declarationAccepted: true,
      nowMs: BASE_MS,
    });

    // Request modification to LeetCode URL only
    const requested = requestApplicationModification(submitted, {
      studentRoll: "22CSE088",
      reason: "Changed LeetCode handle",
      requestedChanges: { leetcodeUrl: "https://leetcode.com/u/test88_new" },
      allowedFields: ["leetcodeUrl"],
      nowMs: BASE_MS + 2000,
    });
    expect(requested.lifecycleState).toBe("MODIFICATION_REQUESTED");
    expect(requested.isLocked).toBe(true);
    const reqId = requested.modificationRequests[0].id;

    // Mentor Rejects without remarks -> throws
    expect(() =>
      decideModificationRequest(requested, {
        requestId: reqId,
        decision: "REJECTED",
        mentorId: "MTR-CSE-014",
        mentorName: "Dr. Meenakshi Sundaram",
        remarks: "",
        nowMs: BASE_MS + 3000,
      })
    ).toThrow(/mandatory/i);

    // Mentor Rejects with reason -> original submitted application stays untouched & locked
    const rejected = decideModificationRequest(requested, {
      requestId: reqId,
      decision: "REJECTED",
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      remarks: "Handle ownership mismatch.",
      nowMs: BASE_MS + 3000,
    });
    expect(rejected.lifecycleState).toBe("REJECTED");
    expect(rejected.isLocked).toBe(true);
    expect(rejected.fields.leetcodeUrl).toBe("https://leetcode.com/u/test88");

    // Student submits second request -> Mentor Approves
    const requestedAgain = requestApplicationModification(rejected, {
      studentRoll: "22CSE088",
      reason: "Verified ownership with screenshot.",
      requestedChanges: { leetcodeUrl: "https://leetcode.com/u/test88_new" },
      allowedFields: ["leetcodeUrl"],
      nowMs: BASE_MS + 4000,
    });
    const reqId2 = requestedAgain.modificationRequests[0].id;
    const approved = decideModificationRequest(requestedAgain, {
      requestId: reqId2,
      decision: "APPROVED",
      mentorId: "MTR-CSE-014",
      mentorName: "Dr. Meenakshi Sundaram",
      remarks: "Verified, approved leetcodeUrl edit.",
      nowMs: BASE_MS + 5000,
    });

    expect(approved.lifecycleState).toBe("APPROVED");
    expect(approved.isLocked).toBe(false);
    expect(approved.editableFieldsUnlocked).toEqual(["leetcodeUrl"]);

    // Attempting to change an unapproved field ("willing") while APPROVED is blocked!
    expect(() =>
      submitAndLockApplication(approved, openWin, {
        actorRoll: "22CSE088",
        fields: {
          ...approved.fields,
          willing: "NO",
          leetcodeUrl: "https://leetcode.com/u/test88_new",
        },
        declarationAccepted: true,
        nowMs: BASE_MS + 6000,
      })
    ).toThrow(/not approved for modification/i);

    // Updating ONLY approved field succeeds and immediately re-locks application!
    const relocked = submitAndLockApplication(approved, openWin, {
      actorRoll: "22CSE088",
      fields: {
        ...approved.fields,
        leetcodeUrl: "https://leetcode.com/u/test88_new",
      },
      declarationAccepted: true,
      nowMs: BASE_MS + 7000,
    });
    expect(relocked.isLocked).toBe(true);
    expect(relocked.lifecycleState).toBe("LOCKED");
    expect(relocked.fields.leetcodeUrl).toBe("https://leetcode.com/u/test88_new");
    expect(relocked.history[0].action).toBe("MODIFIED_AND_RELOCKED");
  });
});
