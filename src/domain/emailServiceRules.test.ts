import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluatePasswordStrength,
  renderSgiEmailTemplate,
  sanitizeEmailHeader,
  validateSafeEmailAddress,
  validateSupportSubmissionFields,
} from "./emailServiceRules";

const mockResetPasswordForEmail = vi.fn();
const mockGetSession = vi.fn();
const mockFunctionsInvoke = vi.fn();

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  isPreviewAuthEnabled: () => false,
  checkSupabaseConnectivity: async () => ({ configured: true, reachable: true, schemaReady: true }),
  getSupabaseClient: () => ({
    auth: {
      resetPasswordForEmail: mockResetPasswordForEmail,
      getSession: mockGetSession,
    },
    functions: {
      invoke: mockFunctionsInvoke,
    },
  }),
}));

import {
  getSupportRequestsForStudent,
  requestPasswordRecoveryEmail,
  resetSupportRequestsForTests,
  retrySupportEmailDelivery,
  submitSupportRequest,
} from "@/services/supportEmailService";

describe("emailServiceRules", () => {
  beforeEach(() => {
    resetSupportRequestsForTests();
    vi.clearAllMocks();
    mockResetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockFunctionsInvoke.mockResolvedValue({ data: null, error: null });
  });

  it("validates safe email addresses and blocks CR/LF header injection", () => {
    expect(validateSafeEmailAddress("  Aarav.CS22@kongu.edu ")).toBe("aarav.cs22@kongu.edu");
    expect(() => validateSafeEmailAddress("bad-email")).toThrow(/valid registered email/i);
    expect(() => validateSafeEmailAddress("user@kongu.edu\r\nBcc: attacker@evil.com")).toThrow(
      /line breaks|control characters/i
    );
    expect(sanitizeEmailHeader("Hello\r\nBcc: evil@test.com")).toBe("Hello Bcc: evil@test.com");
  });

  it("enforces strong password rules for reset password", () => {
    const weak = evaluatePasswordStrength("abc");
    expect(weak.valid).toBe(false);
    expect(weak.checks.minLength).toBe(false);
    expect(weak.checks.hasUpper).toBe(false);
    expect(weak.checks.hasDigit).toBe(false);

    const strong = evaluatePasswordStrength("SgiPortal2026");
    expect(strong.valid).toBe(true);
    expect(strong.errors).toEqual([]);
  });

  it("renders branded SGI HTML email templates safely escaping XSS payloads", () => {
    const recovery = renderSgiEmailTemplate("password_recovery", {
      appBaseUrl: "https://sgi.thgroups.edu/",
      recoveryUrl: "https://sgi.thgroups.edu/reset-password#access_token=abc",
    });
    expect(recovery.subject).toContain("Password Recovery");
    expect(recovery.html).toContain("https://sgi.thgroups.edu/assets/branding/sgi_icon.png");
    expect(recovery.html).toContain("TH GROUPS");
    expect(recovery.html).toContain("Reset Password");

    const confirm = renderSgiEmailTemplate("password_reset_confirmation", {
      timestamp: "2026-12-05T12:00:00Z",
    });
    expect(confirm.subject).toContain("Password Updated");
    expect(confirm.html).toContain("2026-12-05T12:00:00Z");

    const adminNotif = renderSgiEmailTemplate("support_admin_notification", {
      requestCode: "SUP-2026-1001",
      studentName: "<script>alert('xss')</script>",
      rollNumber: "22CS001",
      email: "22cs001@kongu.edu",
      category: "Academics",
      subject: "CAT Marks\r\nBcc: bad@evil.com",
      message: "<img src=x onerror=alert(1)> Need verification",
    });
    expect(adminNotif.subject).not.toMatch(/[\r\n]/);
    expect(adminNotif.html).not.toContain("<script>");
    expect(adminNotif.html).toContain("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;");
    expect(adminNotif.html).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const ack = renderSgiEmailTemplate("support_acknowledgement", {
      requestCode: "SUP-2026-1001",
      studentName: "Aarav",
      category: "Academics",
      subject: "CAT Marks",
    });
    expect(ack.subject).toContain("SUP-2026-1001");
    expect(ack.html).toContain("SUP-2026-1001");
  });

  it("enforces password recovery cooldown & non-enumerating UX copy", async () => {
    const res = await requestPasswordRecoveryEmail("22cs001@kongu.edu", 1_000_000);
    expect(res.dispatchedViaSupabaseAuth).toBe(true);
    expect(res.message).toMatch(/If an account exists/i);
    expect(mockResetPasswordForEmail).toHaveBeenCalledWith("22cs001@kongu.edu", {
      redirectTo: "https://sgi.thgroups.edu/reset-password",
    });

    await expect(
      requestPasswordRecoveryEmail("22cs001@kongu.edu", 1_000_000 + 5_000)
    ).rejects.toThrow(/wait \d+s/i);
  });

  it("validates support fields and handles failed email delivery + idempotent retry without duplicates", async () => {
    expect(() =>
      validateSupportSubmissionFields({
        studentName: "Aarav",
        rollNumber: "22CS001",
        email: "22cs001@kongu.edu",
        category: "UnknownCategory",
        subject: "Need help",
        message: "My CAT-2 marks need review.",
      })
    ).toThrow(/valid support category/i);

    // Simulate active Supabase session: unhandled invocation error MUST reject rather than faking a localStorage ticket
    mockGetSession.mockResolvedValue({
      data: { session: { user: { id: "uid-1" }, access_token: "tok" } },
    });
    mockFunctionsInvoke.mockResolvedValueOnce({
      data: null,
      error: { message: "Edge transport offline" },
    });

    await expect(
      submitSupportRequest({
        studentName: "Aarav Karthik",
        rollNumber: "22cs001",
        email: "22cs001@kongu.edu",
        category: "Academics",
        subject: "CAT-2 discrepancy",
        message: "Please verify my CS22401 CAT-2 internal mark entry.",
      })
    ).rejects.toThrow(/Edge transport offline/i);
    expect(getSupportRequestsForStudent("22CS001")).toHaveLength(0);

    // Server saved DB row with email delivery failure -> returns FAILED DB record and retries idempotently via Edge Function
    mockFunctionsInvoke.mockResolvedValueOnce({
      data: {
        request: {
          id: "sup-db-1",
          request_code: "SUP-2026-1001",
          student_name: "Aarav Karthik",
          roll_number: "22CS001",
          email: "22cs001@kongu.edu",
          category: "Academics",
          subject: "CAT-2 discrepancy",
          message: "Please verify my CS22401 CAT-2 internal mark entry.",
          status: "Submitted",
          email_delivery_status: "FAILED",
          created_at: "2026-12-05T00:00:00Z",
          updated_at: "2026-12-05T00:00:00Z",
        },
        emailDelivered: false,
        emailError: "SMTP auth unavailable",
      },
      error: null,
    });

    const saved = await submitSupportRequest({
      studentName: "Aarav Karthik",
      rollNumber: "22cs001",
      email: "22cs001@kongu.edu",
      category: "Academics",
      subject: "CAT-2 discrepancy",
      message: "Please verify my CS22401 CAT-2 internal mark entry.",
    });

    expect(saved.rollNumber).toBe("22CS001");
    expect(saved.emailDeliveryStatus).toBe("FAILED");
    expect(saved.emailError).toContain("SMTP auth unavailable");

    // Retry succeeds via Edge Function without creating a second ticket
    mockFunctionsInvoke.mockResolvedValueOnce({
      data: {
        request: {
          id: saved.id,
          request_code: "SUP-2026-1001",
          student_name: "Aarav Karthik",
          roll_number: "22CS001",
          email: "22cs001@kongu.edu",
          category: "Academics",
          subject: "CAT-2 discrepancy",
          message: "Please verify my CS22401 CAT-2 internal mark entry.",
          status: "Submitted",
          email_delivery_status: "DELIVERED",
          created_at: "2026-12-05T00:00:00Z",
          updated_at: "2026-12-05T00:05:00Z",
        },
        emailDelivered: true,
        emailError: null,
      },
      error: null,
    });
    const retried = await retrySupportEmailDelivery(saved.id);
    expect(retried.id).toBe(saved.id);
    expect(retried.emailDeliveryStatus).toBe("DELIVERED");
    expect(getSupportRequestsForStudent("22CS001")).toHaveLength(0);
  });

  it("supports Mentor identity validation and live Edge submission", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { user: { id: "mentor-uid-1" }, access_token: "tok-mtr" } },
    });
    mockFunctionsInvoke.mockResolvedValueOnce({
      data: {
        request: {
          id: "sup-mtr-1",
          request_code: "SUP-2026-2001",
          student_name: "Dr. Meenakshi",
          roll_number: "MTR-CSE-014",
          email: "meenakshi@kongu.edu",
          category: "LEAP",
          subject: "Batch schedule update",
          message: "Please update batch schedule dates for LEAP session.",
          status: "Submitted",
          email_delivery_status: "DELIVERED",
          created_at: "2026-12-10T09:00:00Z",
          updated_at: "2026-12-10T09:00:00Z",
        },
        emailDelivered: true,
        emailError: null,
      },
      error: null,
    });

    const submitted = await submitSupportRequest({
      studentName: "Dr. Meenakshi",
      rollNumber: "mtr-cse-014",
      email: "meenakshi@kongu.edu",
      category: "LEAP",
      subject: "Batch schedule update",
      message: "Please update batch schedule dates for LEAP session.",
    });

    expect(submitted.requestCode).toBe("SUP-2026-2001");
    expect(submitted.rollNumber).toBe("MTR-CSE-014");
    expect(submitted.emailDeliveryStatus).toBe("DELIVERED");
    expect(mockFunctionsInvoke).toHaveBeenCalledWith("send-support-email", {
      body: {
        action: "SUBMIT",
        category: "LEAP",
        subject: "Batch schedule update",
        message: "Please update batch schedule dates for LEAP session.",
        attachmentPath: null,
        attachmentName: null,
      },
    });
  });

  it("wires branded Supabase Auth HTML templates and Edge transactional support mailer consistently", () => {
    const templateChecks: Array<{ file: string; tokens: string[] }> = [
      { file: "reset_password.html", tokens: ["{{ .ConfirmationURL }}", "{{ .Email }}", "{{ .SiteURL }}"] },
      { file: "confirmation.html", tokens: ["{{ .ConfirmationURL }}", "{{ .Token }}", "{{ .Email }}"] },
      { file: "magic_link.html", tokens: ["{{ .ConfirmationURL }}", "{{ .Token }}", "{{ .Email }}"] },
      { file: "invite.html", tokens: ["{{ .ConfirmationURL }}", "{{ .Email }}", "{{ .SiteURL }}"] },
      { file: "email_change.html", tokens: ["{{ .ConfirmationURL }}", "{{ .Email }}", "{{ .NewEmail }}"] },
      { file: "reauthentication.html", tokens: ["{{ .Token }}", "{{ .Email }}", "{{ .SiteURL }}"] },
    ];

    for (const check of templateChecks) {
      const html = fs.readFileSync(
        path.join(process.cwd(), "supabase/templates", check.file),
        "utf8"
      );
      expect(html).toContain("SGI — Student Growth Index");
      expect(html).toContain("TH GROUPS");
      expect(html).toContain("{{ .SiteURL }}/assets/branding/sgi_icon.png");
      expect(html).toContain('bgcolor="#1a1a2e"');
      expect(html).toContain('bgcolor="#e94560"');
      for (const token of check.tokens) {
        expect(html).toContain(token);
      }
    }

    const configToml = fs.readFileSync(
      path.join(process.cwd(), "supabase/config.toml"),
      "utf8"
    );
    expect(configToml).toContain("[auth.email.template.recovery]");
    expect(configToml).toContain("[auth.email.template.confirmation]");
    expect(configToml).toContain("[auth.email.template.magic_link]");
    expect(configToml).toContain("[auth.email.template.invite]");
    expect(configToml).toContain("[auth.email.template.email_change]");
    expect(configToml).toContain("[auth.email.template.reauthentication]");

    const supportHandler = fs.readFileSync(
      path.join(process.cwd(), "supabase/functions/send-support-email/handler.ts"),
      "utf8"
    );
    expect(supportHandler).toContain('bgcolor="#e94560"');
    expect(supportHandler).toContain('bgcolor="#1a1a2e"');
    expect(supportHandler).toContain("Open SGI Portal");
  });
});
