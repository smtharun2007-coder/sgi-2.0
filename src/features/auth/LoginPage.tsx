import * as React from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  Mail,
  TrendingUp,
  UserCheck,
} from "lucide-react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Dialog } from "@/components/ui/dialog";
import { getHomeRouteForRole, isActiveAuthenticatedSession } from "@/features/shared/RolePortalGuard";
import { getAuthPersistencePreference } from "@/lib/authPersistence";
import { requestPasswordRecoveryEmail } from "@/services/supportEmailService";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AuthBrokerError, useMockAuth } from "@/context/MockAuthContext";
import {
  INITIAL_LOGIN_CHALLENGE_STATE,
  TurnstileChallengeWidget,
  getTurnstileSiteKey,
  reduceLoginChallengeState,
} from "@/components/auth/TurnstileChallengeWidget";
import type { UserRole } from "@/types/sgi";

type StudentMentorRole = "student" | "mentor";

function normalizeStudentMentorRole(role?: UserRole): StudentMentorRole {
  return role === "mentor" ? "mentor" : "student";
}

const ROLE_CONFIG: Record<
  StudentMentorRole,
  {
    label: string;
    subtitle: string;
    idLabel: string;
    placeholder: string;
    highlightColors: [string, string, string];
  }
> = {
  student: {
    label: "Student",
    subtitle: "Access your student growth dashboard.",
    idLabel: "Roll Number",
    placeholder: "Enter your roll number",
    highlightColors: ["text-[#EB405F]", "text-[#F4F1F8]", "text-pink-300"],
  },
  mentor: {
    label: "Mentor",
    subtitle: "Access your mentor cohort & approvals console.",
    idLabel: "Mentor ID",
    placeholder: "Enter your mentor ID",
    highlightColors: ["text-[#62B99A]", "text-[#EAF5EF]", "text-emerald-300"],
  },
};

const FEATURE_HIGHLIGHTS = [
  { label: "Academic Progress", icon: BookOpen },
  { label: "Attendance Tracking", icon: CalendarCheck2 },
  { label: "Student Growth", icon: TrendingUp },
] as const;

export function LoginPage({ defaultRole = "student" }: { defaultRole?: StudentMentorRole }) {
  const navigate = useNavigate();
  const { session, authLoading, signInWithCredentials, signInWithGoogle } = useMockAuth();
  const [googleSubmitting, setGoogleSubmitting] = React.useState(false);

  const [role, setRole] = React.useState<StudentMentorRole>(() =>
    normalizeStudentMentorRole(defaultRole)
  );
  const [identifier, setIdentifier] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [rememberMe, setRememberMe] = React.useState(() => getAuthPersistencePreference());
  const [error, setError] = React.useState("");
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

  const roleConfig = ROLE_CONFIG[role];

  React.useEffect(() => {
    setRole(normalizeStudentMentorRole(defaultRole));
  }, [defaultRole]);

  React.useEffect(() => {
    document.documentElement.setAttribute("data-portal", role);
  }, [role]);

  const handleRoleChange = (nextRole: string) => {
    setRole(normalizeStudentMentorRole(nextRole as UserRole));
    setError("");
    dispatchChallenge({ type: "ROLE_CHANGED" });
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

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-xs text-muted-foreground">
        Verifying institutional session...
      </div>
    );
  }

  if (isActiveAuthenticatedSession(session) && session) {
    return <Navigate to={getHomeRouteForRole(session.role)} replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) {
      return;
    }
    if (!identifier.trim() || !password.trim()) {
      setError(`Please enter both your ${roleConfig.idLabel.toLowerCase()} and password.`);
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
    try {
      const authenticated = await signInWithCredentials(
        identifier,
        password,
        role,
        submittedToken || undefined,
        { keepSignedIn: rememberMe }
      );
      dispatchChallenge({ type: "LOGIN_SUCCEEDED" });
      document.documentElement.setAttribute("data-portal", authenticated.role);
      navigate(getHomeRouteForRole(authenticated.role));
    } catch (err) {
      const serverRequestedChallenge = err instanceof AuthBrokerError && err.challengeRequired;
      dispatchChallenge({
        type: "LOGIN_FAILED",
        serverRequestedChallenge,
        hadSubmittedToken: Boolean(submittedToken),
      });
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || googleSubmitting) return;
    setError("");
    if (!signInWithGoogle) {
      setError(
        "Google sign-in is unavailable in this environment. Please use your institutional credentials."
      );
      return;
    }
    setGoogleSubmitting(true);
    try {
      await signInWithGoogle({ keepSignedIn: rememberMe });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to connect to Google Sign-In. Please try again."
      );
      setGoogleSubmitting(false);
    }
  };

  return (
    <div
      data-portal={role}
      className="relative flex min-h-screen w-full flex-col overflow-x-hidden text-white transition-all duration-300"
      style={{
        background:
          "linear-gradient(140deg, var(--portal-bg-start) 0%, var(--portal-bg-mid) 50%, var(--portal-bg-end) 100%)",
      }}
    >
      {/* Role-aware radial ambient glow & subtle grid */}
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

      {/* Minimal Top Bar: SGI Icon + subtle TH GROUPS corner identity + Independent Light/Dark Toggle */}
      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8 sm:py-5">
        <div className="flex items-center gap-2.5">
          <img
            src="/assets/branding/sgi_icon.png"
            alt="SGI Icon"
            className="h-8 w-8 shrink-0 rounded-md object-cover shadow-xs ring-1 ring-white/15"
          />
          <div className="flex flex-col leading-none">
            <span className="font-display text-sm font-semibold tracking-tight text-white/90">
              SGI
            </span>
            <span className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.18em] text-white/55">
              TH GROUPS
            </span>
          </div>
        </div>

        <ThemeToggle className="border-white/15 bg-white/10 text-white transition-colors duration-200 hover:bg-white/20 [&_svg]:text-white" />
      </header>

      {/* Centered Login Stack */}
      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-10 pt-2 sm:px-6">
        {/* Centered Original SGI Icon directly above Welcome Heading */}
        <div className="mb-4 inline-flex items-center justify-center rounded-2xl bg-white/10 p-1 shadow-lg ring-1 ring-white/25 backdrop-blur-xs">
          <img
            src="/assets/branding/sgi_icon.png"
            alt="SGI Icon"
            className="h-[68px] w-[68px] rounded-xl object-cover"
          />
        </div>

        <div className="mb-6 text-center">
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Welcome to SGI
          </h1>
          <p className="mt-1.5 text-sm text-white/75">
            Your academic journey, all in one place.
          </p>
        </div>

        <Card className="w-full max-w-[500px] overflow-hidden rounded-2xl border border-border/80 bg-card text-card-foreground shadow-[0_24px_60px_-15px_rgba(8,10,24,0.58)] transition-colors duration-300 dark:border-white/10">
          <div className="h-1 w-full bg-primary transition-colors duration-300" />
          <CardHeader className="space-y-1.5 px-6 pt-7 pb-5 sm:px-9 sm:pt-8">
            <CardTitle className="font-display text-xl font-bold tracking-tight text-card-foreground transition-colors duration-300 sm:text-2xl">
              Sign in to continue
            </CardTitle>
            <CardDescription className="text-sm text-muted-foreground transition-colors duration-300">
              {roleConfig.subtitle}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-6 px-6 pb-8 sm:px-9 sm:pb-9">
            <Tabs value={role} onValueChange={handleRoleChange}>
              <TabsList className="grid h-11 w-full grid-cols-2 bg-[var(--card-surface-tint)] p-1 text-muted-foreground transition-colors duration-300">
                <TabsTrigger
                  value="student"
                  className="text-xs transition-all duration-200 sm:text-sm data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs data-[state=active]:ring-1 data-[state=active]:ring-primary/25 dark:data-[state=active]:bg-secondary"
                >
                  <GraduationCap className="h-3.5 w-3.5 text-primary transition-colors duration-300" />
                  Student
                </TabsTrigger>
                <TabsTrigger
                  value="mentor"
                  className="text-xs transition-all duration-200 sm:text-sm data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs data-[state=active]:ring-1 data-[state=active]:ring-primary/25 dark:data-[state=active]:bg-secondary"
                >
                  <UserCheck className="h-3.5 w-3.5 text-primary transition-colors duration-300" />
                  Mentor
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label
                  htmlFor="login-identifier"
                  className="text-foreground transition-colors duration-300"
                >
                  {roleConfig.idLabel}
                </Label>
                <Input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => handleIdentifierChange(e.target.value)}
                  placeholder={roleConfig.placeholder}
                  autoComplete="off"
                  className="h-11 border-[var(--card-input-border)] bg-[var(--card-input-bg)] text-foreground placeholder:text-muted-foreground/75 transition-colors duration-300 hover:border-primary/50 focus-visible:border-primary focus-visible:ring-primary/30"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label
                    htmlFor="login-password"
                    className="text-foreground transition-colors duration-300"
                  >
                    Password
                  </Label>
                  <button
                    type="button"
                    onClick={() => {
                      setResetEmail(identifier.includes("@") ? identifier.trim() : "");
                      handleForgotOpenChange(true);
                    }}
                    className="cursor-pointer text-xs font-medium text-primary transition-colors duration-300 hover:opacity-80 hover:underline focus-visible:outline-none focus-visible:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoComplete="off"
                    className="h-11 border-[var(--card-input-border)] bg-[var(--card-input-bg)] pr-11 text-foreground placeholder:text-muted-foreground/75 transition-colors duration-300 hover:border-primary/50 focus-visible:border-primary focus-visible:ring-primary/30"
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
                <label className="flex cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground transition-colors duration-300">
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
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 transition-colors duration-200 dark:text-amber-300">
                  {error}
                </div>
              )}

              <Button
                type="submit"
                size="lg"
                disabled={submitting}
                className="h-11 w-full bg-primary text-primary-foreground shadow-sm transition-all duration-300 hover:bg-[var(--primary-hover)] hover:shadow-md focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {submitting ? "Signing in..." : `Sign in as ${roleConfig.label}`}
                <ArrowRight className="h-4 w-4" />
              </Button>

              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={submitting || googleSubmitting}
                onClick={() => void handleGoogleSignIn()}
                className="h-11 w-full gap-2.5 border-border bg-transparent text-xs font-semibold text-foreground transition-colors duration-300 hover:border-primary/40 hover:bg-secondary"
              >
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                {googleSubmitting ? "Redirecting to Google..." : "Continue with Google"}
              </Button>
            </form>

            {role === "student" && (
              <div className="pt-1 text-center text-xs text-muted-foreground">
                New to SGI?{" "}
                <Link
                  to="/signup"
                  className="font-semibold text-primary hover:underline"
                >
                  Create Student Account
                </Link>
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog
          open={forgotOpen}
          onOpenChange={handleForgotOpenChange}
          title={`Password Recovery (${roleConfig.label})`}
          description="Enter your registered SGI email address to receive a secure password reset link via Supabase Auth."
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
              <Label htmlFor="forgot-reset-email" className="text-xs">
                Registered Email Address
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="forgot-reset-email"
                  type="email"
                  autoComplete="email"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  placeholder="name@institution.edu"
                  className="h-9 pl-8 text-xs"
                  disabled={resetSubmitting}
                  required
                />
              </div>
            </div>
            <Button type="submit" size="sm" className="w-full" disabled={resetSubmitting}>
              {resetSubmitting ? "Sending Recovery Link..." : "Send Password Reset Link"}
            </Button>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              The reset link opens the SGI password reset page and expires automatically after one use.
            </p>
          </form>
        </Dialog>

        {/* Restrained 3 Feature Highlights Below Card */}
        <div className="mt-6 grid w-full max-w-[500px] grid-cols-1 gap-2.5 sm:grid-cols-3">
          {FEATURE_HIGHLIGHTS.map((item, idx) => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-xs font-medium text-white/85 backdrop-blur-xs transition-colors duration-300"
              >
                <Icon className={`h-3.5 w-3.5 shrink-0 ${roleConfig.highlightColors[idx]}`} />
                <span className="truncate">{item.label}</span>
              </div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
