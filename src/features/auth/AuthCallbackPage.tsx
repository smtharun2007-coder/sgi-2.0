import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  Loader2,
  ShieldAlert,
  UserPlus,
  XCircle,
} from "lucide-react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useMockAuth, type GoogleOAuthResolutionResult } from "@/context/MockAuthContext";
import { getHomeRouteForRole } from "@/features/shared/RolePortalGuard";

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const { resolveGoogleOAuthCallback } = useMockAuth();
  const [status, setStatus] = React.useState<"loading" | "resolved">("loading");
  const [result, setResult] = React.useState<GoogleOAuthResolutionResult | null>(null);
  const startedRef = React.useRef(false);

  React.useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    document.documentElement.setAttribute("data-portal", "student");

    const run = async () => {
      if (!resolveGoogleOAuthCallback) {
        setResult({
          outcome: "ERROR",
          message: "Google OAuth resolution is not available in this session context.",
        });
        setStatus("resolved");
        return;
      }

      try {
        const res = await resolveGoogleOAuthCallback();
        if (res.outcome === "APPROVED" && res.session) {
          document.documentElement.setAttribute("data-portal", res.session.role);
          navigate(getHomeRouteForRole(res.session.role), { replace: true });
          return;
        }
        if (res.outcome === "NEEDS_REGISTRATION") {
          navigate("/signup", {
            replace: true,
            state: {
              googleSignup: {
                email: res.email ?? "",
                suggestedName: res.suggestedName ?? "",
                ownershipProofJwt: res.ownershipProofJwt ?? "",
              },
            },
          });
          return;
        }
        setResult(res);
      } catch (err) {
        setResult({
          outcome: "ERROR",
          message:
            err instanceof Error
              ? err.message
              : "Unexpected error while completing Google sign-in.",
        });
      } finally {
        setStatus("resolved");
      }
    };

    void run();
  }, [navigate, resolveGoogleOAuthCallback]);

  const outcome = result?.outcome ?? "ERROR";
  const isPending = outcome === "PENDING_REGISTRATION";
  const isRejected = outcome === "REJECTED_REGISTRATION";
  const isAdminBlocked = outcome === "ADMIN_GOOGLE_BLOCKED";
  const isSignupDisabled = outcome === "SIGNUP_DISABLED";

  return (
    <div
      data-portal="student"
      className="relative flex min-h-screen w-full flex-col overflow-x-hidden text-white"
      style={{
        background:
          "linear-gradient(140deg, var(--portal-bg-start) 0%, var(--portal-bg-mid) 50%, var(--portal-bg-end) 100%)",
      }}
    >
      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8">
        <Link
          to="/login"
          className="inline-flex items-center gap-2 text-xs font-medium text-white/85 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sign In
        </Link>
        <ThemeToggle className="border-white/15 bg-white/10 text-white hover:bg-white/20 [&_svg]:text-white" />
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-12">
        <Card className="w-full max-w-[480px] overflow-hidden rounded-2xl border border-border/80 bg-card text-card-foreground shadow-2xl">
          <div className="h-1 w-full bg-primary" />
          <CardHeader className="space-y-2 pb-4">
            <div className="flex items-center gap-2.5">
              {status === "loading" ? (
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
              ) : isPending ? (
                <Clock className="h-5 w-5 text-amber-500" />
              ) : isRejected ? (
                <XCircle className="h-5 w-5 text-destructive" />
              ) : isAdminBlocked ? (
                <ShieldAlert className="h-5 w-5 text-primary" />
              ) : isSignupDisabled ? (
                <UserPlus className="h-5 w-5 text-amber-500" />
              ) : (
                <AlertCircle className="h-5 w-5 text-destructive" />
              )}
              <CardTitle className="font-display text-lg font-bold">
                {status === "loading"
                  ? "Verifying Google Account..."
                  : isPending
                    ? "Registration Pending Approval"
                    : isRejected
                      ? "Registration Application Rejected"
                      : isAdminBlocked
                        ? "Administrator Google Sign-In Blocked"
                        : isSignupDisabled
                          ? "Self-Registration Disabled"
                          : outcome === "CANCELLED"
                            ? "Google Sign-In Cancelled"
                            : "Unable to Complete Google Sign-In"}
              </CardTitle>
            </div>
            <CardDescription className="text-xs">
              {status === "loading"
                ? "Checking your verified identity, registration governance, and active SGI portal access..."
                : result?.message || "Please verify your account status below."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4 text-xs">
            {status === "resolved" && result?.registration && (
              <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3.5">
                {result.registration.rollNo && (
                  <div>
                    <span className="text-muted-foreground">Roll Number:</span>{" "}
                    <span className="font-mono font-semibold text-foreground">
                      {result.registration.rollNo}
                    </span>
                  </div>
                )}
                {result.registration.status && (
                  <div>
                    <span className="text-muted-foreground">Application Status:</span>{" "}
                    <span className="font-semibold text-foreground">
                      {result.registration.status}
                    </span>
                  </div>
                )}
                {result.registration.rejectionReason && (
                  <div className="text-destructive">
                    <strong>Reason:</strong> {result.registration.rejectionReason}
                  </div>
                )}
              </div>
            )}

            {status === "resolved" && (
              <div className="flex flex-wrap gap-2 pt-1">
                {isPending && (
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link to="/signup?mode=status">Check Registration Status</Link>
                  </Button>
                )}
                {isRejected && (
                  <Button asChild size="sm" className="text-xs">
                    <Link to="/signup">Resubmit Application</Link>
                  </Button>
                )}
                {isAdminBlocked && (
                  <Button asChild size="sm" className="text-xs">
                    <Link to="/admin/login">Go to Admin Login</Link>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={isPending || isRejected || isAdminBlocked ? "ghost" : "default"}
                  onClick={() => navigate("/login", { replace: true })}
                  className="text-xs"
                >
                  Return to Sign In
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
