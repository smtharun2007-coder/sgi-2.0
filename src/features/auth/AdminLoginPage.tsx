import * as React from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  LockKeyhole,
  Mail,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import {
  INITIAL_LOGIN_CHALLENGE_STATE,
  TurnstileChallengeWidget,
  getTurnstileSiteKey,
  reduceLoginChallengeState,
} from "@/components/auth/TurnstileChallengeWidget";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthBrokerError, useMockAuth } from "@/context/MockAuthContext";
import { getHomeRouteForRole } from "@/features/shared/RolePortalGuard";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { requestPasswordRecoveryEmail } from "@/services/supportEmailService";

export function AdminLoginPage() {
  const navigate = useNavigate();
  const { session, authLoading, signInWithCredentials, signOutMock } = useMockAuth();

  const [identifier, setIdentifier] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [rememberMe, setRememberMe] = React.useState(false);
  const [error, setError] = React.useState("");
  const [successMsg, setSuccessMsg] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const submitLockRef = React.useRef(false);
  const [challengeState, dispatchChallenge] = React.useReducer(
    reduceLoginChallengeState,
    INITIAL_LOGIN_CHALLENGE_STATE
  );

  const [forgotOpen, setForgotOpen] = React.useState(false);
  const [resetEmail, setResetEmail] = React.useState("");
  const [resetSubmitting, setResetSubmitting] = React.useState(false);
  const [resetError, setResetError] = React.useState("");
  const [resetMsg, setResetMsg] = React.useState("");

  React.useEffect(() => {
    document.documentElement.setAttribute("data-portal", "admin");
  }, []);

  const handleForgotOpenChange = (open: boolean) => {
    setForgotOpen(open);
    setResetError("");
    setResetMsg("");
    if (!open) {
      setResetEmail("");
      setResetSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");
    setResetMsg("");
    setResetSubmitting(true);
    try {
      const result = await requestPasswordRecoveryEmail(resetEmail);
      setResetMsg(result.message);
    } catch (err) {
      setResetError(
        err instanceof Error ? err.message : "Unable to send password recovery email."
      );
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleIdentifierChange = (nextIdentifier: string) => {
    setIdentifier(nextIdentifier);
    if (challengeState.challengeRequired || challengeState.turnstileToken) {
      dispatchChallenge({ type: "IDENTIFIER_CHANGED" });
    }
  };

  const handleTurnstileTokenChange = React.useCallback((token: string) => {
    dispatchChallenge(token ? { type: "TOKEN_UPDATED", token } : { type: "TOKEN_EXPIRED" });
  }, []);

  const hasValidAuthSession =
    Boolean(session) &&
    (isPreviewAuthEnabled() || session?.authMode === "supabase") &&
    (!session?.accountStatus || session.accountStatus === "Active");

  if (!authLoading && hasValidAuthSession && session?.role === "admin") {
    return <Navigate to="/admin/dashboard" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;

    if (!identifier.trim() || !password.trim()) {
      setError("Please enter both your admin email/username and password.");
      return;
    }

    const submittedToken = challengeState.turnstileToken;
    if (challengeState.challengeRequired && getTurnstileSiteKey() && !submittedToken) {
      setError("Please complete the security verification challenge below before signing in.");
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setError("");
    setSuccessMsg("");

    try {
      const authenticated = await signInWithCredentials(
        identifier,
        password,
        "admin",
        submittedToken || undefined
      );

      if (authenticated.role !== "admin") {
        signOutMock();
        dispatchChallenge({
          type: "LOGIN_FAILED",
          serverRequestedChallenge: false,
          hadSubmittedToken: Boolean(submittedToken),
        });
        setError(
          `Access denied: this account (${authenticated.role}) does not have Administrator privileges.`
        );
        return;
      }

      dispatchChallenge({ type: "LOGIN_SUCCEEDED" });
      document.documentElement.setAttribute("data-portal", "admin");
      setSuccessMsg("Administrator verified. Redirecting to Admin Dashboard...");
      navigate("/admin/dashboard", { replace: true });
    } catch (err) {
      const serverRequestedChallenge = err instanceof AuthBrokerError && err.challengeRequired;
      dispatchChallenge({
        type: "LOGIN_FAILED",
        serverRequestedChallenge,
        hadSubmittedToken: Boolean(submittedToken),
      });
      setError(err instanceof Error ? err.message : "Administrator authentication failed.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      data-portal="admin"
      className="relative flex min-h-screen w-full flex-col overflow-x-hidden text-white transition-all duration-300"
      style={{
        background:
          "linear-gradient(140deg, var(--portal-bg-start) 0%, var(--portal-bg-mid) 50%, var(--portal-bg-end) 100%)",
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          backgroundImage:
            "radial-gradient(circle at 18% 20%, var(--portal-glow-1) 0%, transparent 45%), radial-gradient(circle at 84% 82%, var(--portal-glow-2) 0%, transparent 48%)",
        }}
      />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.045]"
        style={{
          backgroundImage:
            "linear-gradient(to right, #ffffff 1px, transparent 1px), linear-gradient(to bottom, #ffffff 1px, transparent 1px)",
          backgroundSize: "36px 36px",
        }}
      />

      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8 sm:py-5">
        <div className="flex items-center gap-2.5">
          <img
            src="/assets/branding/sgi_icon.png"
            alt="SGI Icon"
            className="h-8 w-8 shrink-0 rounded-md object-cover shadow-xs ring-1 ring-white/15"
          />
          <div className="flex flex-col leading-none">
            <span className="font-display text-sm font-semibold tracking-tight text-white/90">
              SGI Admin
            </span>
            <span className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.18em] text-white/55">
              TH GROUPS
            </span>
          </div>
        </div>

        <ThemeToggle className="border-white/15 bg-white/10 text-white transition-colors duration-200 hover:bg-white/20 [&_svg]:text-white" />
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-10 pt-2 sm:px-6">
        <div className="mb-4 inline-flex items-center justify-center rounded-2xl bg-white/10 p-1 shadow-lg ring-1 ring-white/25 backdrop-blur-xs">
          <img
            src="/assets/branding/sgi_icon.png"
            alt="SGI Icon"
            className="h-[68px] w-[68px] rounded-xl object-cover"
          />
        </div>

        <div className="mb-6 text-center">
          <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/90">
            <ShieldCheck className="h-3.5 w-3.5 text-[#D2A64B]" />
            Administrative Console
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            SGI Administration Login
          </h1>
          <p className="mt-1.5 text-sm text-white/75">
            Restricted access for authorized institution administrators only.
          </p>
        </div>

        <Card className="w-full max-w-[460px] overflow-hidden rounded-2xl border border-border/80 bg-card text-card-foreground shadow-[0_24px_60px_-15px_rgba(8,10,24,0.58)] dark:border-white/10">
          <div className="h-1 w-full bg-primary" />
          <CardHeader className="space-y-1.5 px-6 pt-7 pb-4 sm:px-8 sm:pt-8">
            <CardTitle className="flex items-center gap-2 font-display text-xl font-bold tracking-tight text-card-foreground sm:text-2xl">
              <LockKeyhole className="h-5 w-5 text-primary" />
              Administrator Sign In
            </CardTitle>
            <CardDescription className="text-sm text-muted-foreground">
              Sign in with your verified institutional administrator credentials.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5 px-6 pb-8 sm:px-8 sm:pb-9">
            {authLoading ? (
              <div className="rounded-xl border border-border bg-muted/30 px-4 py-6 text-center text-xs text-muted-foreground">
                Verifying administrator session...
              </div>
            ) : hasValidAuthSession && session && session.role !== "admin" ? (
              <div className="space-y-4">
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      Access Denied — Administrator Privileges Required
                    </div>
                    <p className="leading-relaxed">
                      You are currently signed in as{" "}
                      <span className="font-mono font-semibold">{session.identifier}</span> (
                      {session.role}). Non-administrator accounts cannot access the Admin Portal.
                    </p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    className="flex-1 text-xs"
                    onClick={() => navigate(getHomeRouteForRole(session.role), { replace: true })}
                  >
                    Return to {session.role === "mentor" ? "Mentor" : "Student"} Portal
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1 text-xs"
                    onClick={() => signOutMock()}
                  >
                    Sign Out &amp; Switch Account
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="admin-login-identifier" className="text-foreground">
                    Email / Admin Username
                  </Label>
                  <Input
                    id="admin-login-identifier"
                    type="text"
                    inputMode="email"
                    value={identifier}
                    onChange={(e) => handleIdentifierChange(e.target.value)}
                    placeholder="Enter admin email or identifier"
                    autoComplete="username"
                    disabled={submitting}
                    className="h-11 border-[var(--card-input-border)] bg-[var(--card-input-bg)] text-foreground placeholder:text-muted-foreground/75 hover:border-primary/50 focus-visible:border-primary focus-visible:ring-primary/30"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="admin-login-password" className="text-foreground">
                      Password
                    </Label>
                    <button
                      type="button"
                      onClick={() => {
                        setResetEmail(identifier.includes("@") ? identifier.trim() : "");
                        handleForgotOpenChange(true);
                      }}
                      className="cursor-pointer text-xs font-medium text-primary hover:opacity-80 hover:underline focus-visible:outline-none focus-visible:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Input
                      id="admin-login-password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      disabled={submitting}
                      className="h-11 border-[var(--card-input-border)] bg-[var(--card-input-bg)] pr-11 text-foreground placeholder:text-muted-foreground/75 hover:border-primary/50 focus-visible:border-primary focus-visible:ring-primary/30"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-3.5 text-muted-foreground transition-colors duration-200 hover:text-foreground"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center pt-0.5">
                  <label className="flex cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-input accent-primary"
                    />
                    Keep me signed in
                  </label>
                </div>

                {challengeState.challengeRequired && (
                  <TurnstileChallengeWidget
                    onTokenChange={handleTurnstileTokenChange}
                    resetNonce={challengeState.turnstileResetNonce}
                  />
                )}

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {successMsg && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{successMsg}</span>
                  </div>
                )}

                <Button
                  type="submit"
                  size="lg"
                  disabled={submitting}
                  className="h-11 w-full bg-primary text-primary-foreground shadow-sm transition-all duration-300 hover:bg-[var(--primary-hover)] hover:shadow-md focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {submitting ? "Verifying Admin Credentials..." : "Sign in to Admin Portal"}
                  <ArrowRight className="h-4 w-4" />
                </Button>

                <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-center text-[11px] leading-relaxed text-muted-foreground">
                  Admin accounts are provisioned strictly by existing institution administrators. Self-registration is disabled.
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        <Dialog
          open={forgotOpen}
          onOpenChange={handleForgotOpenChange}
          title="Password Recovery (Administrator)"
          description="Enter your registered administrator email address to receive a single-use password reset link via Supabase Auth."
          footer={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleForgotOpenChange(false)}
            >
              Close
            </Button>
          }
        >
          <form onSubmit={handleForgotSubmit} className="space-y-3 text-xs" noValidate>
            {resetError && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{resetError}</span>
              </div>
            )}
            {resetMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{resetMsg}</span>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="admin-forgot-reset-email" className="text-xs">
                Registered Administrator Email
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="admin-forgot-reset-email"
                  type="email"
                  autoComplete="email"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  placeholder="admin@institution.edu"
                  className="h-9 pl-8 text-xs"
                  disabled={resetSubmitting}
                  required
                />
              </div>
            </div>
            <Button type="submit" size="sm" className="w-full" disabled={resetSubmitting}>
              {resetSubmitting ? "Sending Recovery Link..." : "Send Password Reset Link"}
            </Button>
          </form>
        </Dialog>
      </main>
    </div>
  );
}
