import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
} from "lucide-react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { evaluatePasswordStrength } from "@/domain/emailServiceRules";
import { getSupabaseClient } from "@/lib/supabase";

export function ResetPasswordPage() {
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [showPwd, setShowPwd] = React.useState(false);
  const [checkingLink, setCheckingLink] = React.useState(true);
  const [hasValidSession, setHasValidSession] = React.useState(false);
  const [linkError, setLinkError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState("");
  const [successMsg, setSuccessMsg] = React.useState("");

  React.useEffect(() => {
    const client = getSupabaseClient();
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const searchParams = new URLSearchParams(window.location.search);
    const urlErrorDesc =
      hashParams.get("error_description") ||
      searchParams.get("error_description") ||
      hashParams.get("error") ||
      searchParams.get("error");

    if (urlErrorDesc) {
      setLinkError(
        `This password recovery link is invalid or expired (${urlErrorDesc}). Request a new recovery email from the Login page.`
      );
      setHasValidSession(false);
      setCheckingLink(false);
      return;
    }

    if (!client) {
      setLinkError(
        "Supabase client is not configured. Password recovery requires an active Supabase Auth session."
      );
      setCheckingLink(false);
      return;
    }

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || Boolean(session?.user)) {
        setHasValidSession(true);
        setLinkError("");
        setCheckingLink(false);
      }
    });

    void client.auth.getSession().then(({ data, error }) => {
      if (error) {
        setLinkError(error.message);
        setHasValidSession(false);
      } else if (data.session?.user) {
        setHasValidSession(true);
      } else {
        setLinkError(
          "No active password recovery session found. Open the recovery link from your Gmail inbox or request a new reset email."
        );
        setHasValidSession(false);
      }
      setCheckingLink(false);
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, []);

  const strength = evaluatePasswordStrength(newPassword);
  const passwordsMatch =
    newPassword.length > 0 && confirmPassword.length > 0 && newPassword === confirmPassword;

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError("");
    setSuccessMsg("");

    if (!hasValidSession) {
      setSubmitError("Cannot reset password without a verified recovery session.");
      return;
    }
    if (!strength.valid) {
      setSubmitError(`Password requirements unmet: ${strength.errors.join(", ")}.`);
      return;
    }
    if (!passwordsMatch) {
      setSubmitError("New password and confirmation do not match.");
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      setSubmitError("Supabase Auth client unavailable.");
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) {
        throw new Error(error.message);
      }

      // Attempt confirmation email non-blockingly via Edge Function
      try {
        await client.functions.invoke("send-support-email", {
          body: { action: "SEND_PASSWORD_RESET_CONFIRMATION" },
        });
      } catch {
        // Password change already succeeded on Supabase Auth
      }

      await client.auth.signOut();
      setSuccessMsg(
        "Your SGI password has been updated securely. You can now sign in with your new password."
      );
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Unable to update password. Request a fresh link."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-portal="student"
      className="relative flex min-h-screen w-full flex-col overflow-x-hidden text-white"
      style={{
        background:
          "linear-gradient(140deg, var(--portal-bg-start) 0%, var(--portal-bg-mid) 50%, var(--portal-bg-end) 100%)",
      }}
    >
      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8 sm:py-5">
        <div className="flex items-center gap-2.5">
          <img
            src="/assets/branding/sgi_icon.png"
            alt="SGI Icon"
            className="h-8 w-8 shrink-0 rounded-md object-cover shadow-xs ring-1 ring-white/15"
          />
          <span className="font-display text-sm font-semibold tracking-tight text-white/90">
            SGI · Account Recovery
          </span>
        </div>
        <ThemeToggle className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white" />
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-10">
        <Card className="w-full max-w-[440px] border-border bg-card text-card-foreground shadow-2xl">
          <CardHeader className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-lg">
              <KeyRound className="h-5 w-5 text-primary" />
              Reset Password
            </CardTitle>
            <CardDescription className="text-xs">
              Set a strong new password for your SGI — Student Growth Index account.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4 text-xs">
            {checkingLink ? (
              <div className="py-6 text-center text-muted-foreground">
                Verifying recovery session...
              </div>
            ) : successMsg ? (
              <div className="space-y-4">
                <div className="flex items-start gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/10 p-3 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{successMsg}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  onClick={() => navigate("/login")}
                >
                  Continue to Sign In
                </Button>
              </div>
            ) : !hasValidSession ? (
              <div className="space-y-4">
                <div className="flex items-start gap-2 rounded-lg border border-rose-400/40 bg-rose-500/10 p-3 text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{linkError}</span>
                </div>
                <Link to="/login" className="block">
                  <Button type="button" variant="outline" size="sm" className="w-full gap-1.5">
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to Login &amp; Request New Link
                  </Button>
                </Link>
              </div>
            ) : (
              <form onSubmit={handleResetSubmit} className="space-y-4" noValidate>
                {submitError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
                  >
                    {submitError}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="reset-new-pwd" className="text-xs">
                    New Password
                  </Label>
                  <div className="relative">
                    <Input
                      id="reset-new-pwd"
                      type={showPwd ? "text" : "password"}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="pr-9 text-xs"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((v) => !v)}
                      aria-label={showPwd ? "Hide password" : "Show password"}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Strength Guidance */}
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-border/70 bg-muted/25 p-2.5 text-[11px]">
                  {[
                    [strength.checks.minLength, "8+ characters"],
                    [strength.checks.hasUpper, "1 uppercase (A-Z)"],
                    [strength.checks.hasLower, "1 lowercase (a-z)"],
                    [strength.checks.hasDigit, "1 number (0-9)"],
                  ].map(([passed, label], idx) => (
                    <span
                      key={idx}
                      className={
                        passed
                          ? "font-medium text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                      }
                    >
                      {passed ? "✓" : "•"} {label}
                    </span>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="reset-conf-pwd" className="text-xs">
                    Confirm New Password
                  </Label>
                  <Input
                    id="reset-conf-pwd"
                    type={showPwd ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="text-xs"
                    required
                  />
                  {confirmPassword.length > 0 && !passwordsMatch && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">
                      Passwords do not match.
                    </p>
                  )}
                </div>

                <Button
                  type="submit"
                  size="sm"
                  disabled={submitting || !strength.valid || !passwordsMatch}
                  className="w-full gap-1.5"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {submitting ? "Updating Password..." : "Update Password"}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
