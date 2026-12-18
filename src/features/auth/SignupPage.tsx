import * as React from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  EyeOff,
  GraduationCap,
  Search,
  UserCheck,
} from "lucide-react";
import {
  INITIAL_LOGIN_CHALLENGE_STATE,
  TurnstileChallengeWidget,
  getTurnstileSiteKey,
  reduceLoginChallengeState,
} from "@/components/auth/TurnstileChallengeWidget";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import {
  checkLiveStudentRegistrationStatus,
  submitLiveStudentRegistration,
} from "@/services/liveRolePortalService";

export function SignupPage({ defaultRole = "student" }: { defaultRole?: "student" | "mentor" }) {
  const location = useLocation();
  const googleSignupState = (
    location.state as {
      googleSignup?: {
        email?: string;
        suggestedName?: string;
        ownershipProofJwt?: string;
      };
    } | null
  )?.googleSignup;
  const liveSupabaseAvailable = isSupabaseConfigured();
  const [role, setRole] = React.useState<"student" | "mentor">(defaultRole);
  const [pageMode, setPageMode] = React.useState<"register" | "status">(() =>
    new URLSearchParams(location.search).get("mode") === "status" ? "status" : "register"
  );
  const [name, setName] = React.useState(() => googleSignupState?.suggestedName?.trim() || "");
  const [idCode, setIdCode] = React.useState("");
  const [regNo, setRegNo] = React.useState("");
  const [dob, setDob] = React.useState("");
  const [father, setFather] = React.useState("");
  const [mother, setMother] = React.useState("");
  const [email, setEmail] = React.useState(() => googleSignupState?.email?.trim() || "");
  const googleVerifiedEmail = googleSignupState?.email?.trim().toLowerCase() || "";
  const googleOwnershipProofJwt = googleSignupState?.ownershipProofJwt?.trim() || "";
  const [programme, setProgramme] = React.useState("B.E.");
  const [dept, setDept] = React.useState("");
  const [batchNo, setBatchNo] = React.useState("");
  const [yearFrom, setYearFrom] = React.useState("2022");
  const [yearTo, setYearTo] = React.useState("2026");
  const [yearLabel, setYearLabel] = React.useState("III Year");
  const [classSection, setClassSection] = React.useState("A");
  const [phone, setPhone] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPwd, setConfirmPwd] = React.useState("");
  const [showPwd, setShowPwd] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState("");
  const [successMsg, setSuccessMsg] = React.useState("");

  // Turnstile verification token
  const turnstileSiteKey = getTurnstileSiteKey();
  const [challengeState, dispatchChallenge] = React.useReducer(
    reduceLoginChallengeState,
    INITIAL_LOGIN_CHALLENGE_STATE
  );

  // Registration status check state
  const [statusRoll, setStatusRoll] = React.useState("");
  const [statusEmail, setStatusEmail] = React.useState("");
  const [statusDob, setStatusDob] = React.useState("");
  const [statusLoading, setStatusLoading] = React.useState(false);
  const [statusResult, setStatusResult] = React.useState<Awaited<
    ReturnType<typeof checkLiveStudentRegistrationStatus>
  > | null>(null);

  React.useEffect(() => {
    setRole(defaultRole);
  }, [defaultRole]);

  React.useEffect(() => {
    document.documentElement.setAttribute("data-portal", role);
  }, [role]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccessMsg("");

    if (!liveSupabaseAvailable) {
      setError(
        "Self-registration is unavailable because Supabase configuration is missing."
      );
      return;
    }

    if (role === "mentor") {
      setError(
        "Mentor and Admin accounts are provisioned directly by your Institutional Admin."
      );
      return;
    }

    if (!name.trim() || !idCode.trim() || !email.trim()) {
      setError("Please complete all required registration fields.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPwd) {
      setError("Passwords do not match.");
      return;
    }

    if (!regNo.trim() || !dob.trim() || !dept.trim() || !batchNo.trim() || !programme.trim()) {
      setError("Reg No, DOB, Programme, Department, and Batch No are required.");
      return;
    }
    if (turnstileSiteKey && !challengeState.turnstileToken) {
      setError("Please complete the verification challenge before submitting.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitLiveStudentRegistration({
        rollNo: idCode.trim().toUpperCase(),
        regNo: regNo.trim().toUpperCase(),
        name: name.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        dob: dob.trim(),
        fatherName: father.trim(),
        motherName: mother.trim(),
        programme: programme.trim(),
        department: dept.trim(),
        academicYears: `${yearFrom.trim() || "2022"}-${yearTo.trim() || "2026"}`,
        yearLabel: yearLabel.trim() || "I Year",
        batchNo: batchNo.trim(),
        section: classSection.trim() || "A",
        password,
        ...(googleOwnershipProofJwt ? { ownershipProofJwt: googleOwnershipProofJwt } : {}),
        ...(challengeState.turnstileToken
          ? { turnstileToken: challengeState.turnstileToken }
          : {}),
      });
      if (googleOwnershipProofJwt) {
        const client = getSupabaseClient();
        await client?.auth.signOut({ scope: "local" }).catch(() => undefined);
      }
      setSuccessMsg(
        `${res.message}${res.mentorAssigned ? " A batch mentor has been assigned." : " Queued for institutional review."}`
      );
      dispatchChallenge({ type: "LOGIN_SUCCEEDED" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to submit registration.");
      dispatchChallenge({ type: "TOKEN_EXPIRED" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setStatusResult(null);
    if (!liveSupabaseAvailable) {
      setError("Registration status lookup requires a live Supabase connection.");
      return;
    }
    if (!statusRoll.trim() || !statusEmail.trim() || !statusDob.trim()) {
      setError("Enter Roll Number, Email, and Date of Birth.");
      return;
    }
    if (turnstileSiteKey && !challengeState.turnstileToken) {
      setError("Please complete the verification challenge first.");
      return;
    }

    setStatusLoading(true);
    try {
      const res = await checkLiveStudentRegistrationStatus({
        rollNo: statusRoll.trim().toUpperCase(),
        email: statusEmail.trim().toLowerCase(),
        dob: statusDob.trim(),
        ...(challengeState.turnstileToken
          ? { turnstileToken: challengeState.turnstileToken }
          : {}),
      });
      setStatusResult(res);
      dispatchChallenge({ type: "LOGIN_SUCCEEDED" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to check registration status.");
      dispatchChallenge({ type: "TOKEN_EXPIRED" });
    } finally {
      setStatusLoading(false);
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
      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8">
        <Link
          to={role === "mentor" ? "/mentor/login" : "/login"}
          className="inline-flex items-center gap-2 text-xs font-medium text-white/85 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sign In
        </Link>
        <ThemeToggle className="border-white/15 bg-white/10 text-white hover:bg-white/20 [&_svg]:text-white" />
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-12 pt-2">
        <Card className="w-full max-w-[600px] overflow-hidden rounded-2xl border border-border/80 bg-card text-card-foreground shadow-2xl">
          {!liveSupabaseAvailable && (
            <div className="p-4 pb-0">
              <div
                role="alert"
                className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
              >
                <div className="font-semibold">Registration Service Temporarily Unavailable</div>
                <p className="mt-0.5 text-[11px] opacity-90">
                  Institutional self-registration is currently offline. Please contact your SGI Administrator or try again later.
                </p>
              </div>
            </div>
          )}
          <div className="h-1 w-full bg-primary" />
          <CardHeader className="space-y-1.5 pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="font-display text-xl font-bold">
                {pageMode === "status"
                  ? "Check Registration Status"
                  : role === "student"
                    ? "Student Self-Registration"
                    : "Mentor Onboarding"}
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => {
                  setError("");
                  setSuccessMsg("");
                  setStatusResult(null);
                  setPageMode((m) => (m === "register" ? "status" : "register"));
                }}
              >
                {pageMode === "register" ? (
                  <>
                    <Search className="h-3.5 w-3.5" />
                    Check Status
                  </>
                ) : (
                  <>
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    New Application
                  </>
                )}
              </Button>
            </div>
            <CardDescription className="text-xs">
              {pageMode === "status"
                ? "Look up pending, approved, or rejected student registration applications."
                : "Submitted student applications require Mentor or Admin approval before portal sign-in is activated."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5">
            {pageMode === "status" ? (
              <form onSubmit={handleCheckStatus} className="space-y-3.5" noValidate>
                {error && (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {error}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Roll Number *</Label>
                    <Input
                      value={statusRoll}
                      onChange={(e) => setStatusRoll(e.target.value)}
                      placeholder="e.g. 22CSE048"
                      className="mt-1 h-9 font-mono text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Date of Birth *</Label>
                    <Input
                      type="date"
                      value={statusDob}
                      onChange={(e) => setStatusDob(e.target.value)}
                      className="mt-1 h-9 text-xs"
                      required
                    />
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Registered Email *</Label>
                  <Input
                    type="email"
                    value={statusEmail}
                    onChange={(e) => setStatusEmail(e.target.value)}
                    placeholder="student@institution.edu"
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
                {turnstileSiteKey && (
                  <TurnstileChallengeWidget
                    resetNonce={challengeState.turnstileResetNonce}
                    onTokenChange={(token: string) =>
                      dispatchChallenge({ type: "TOKEN_UPDATED", token })
                    }
                  />
                )}
                <Button type="submit" disabled={statusLoading} className="h-10 w-full text-xs">
                  {statusLoading ? "Checking..." : "Check Application Status"}
                </Button>
                {statusResult && (
                  <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3.5 text-xs">
                    {!statusResult.found ? (
                      <p className="text-muted-foreground">
                        No matching registration application found for these details.
                      </p>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">Application Status</span>
                          <Badge
                            variant={
                              statusResult.status === "APPROVED"
                                ? "success"
                                : statusResult.status === "REJECTED"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {statusResult.status}
                          </Badge>
                        </div>
                        <p className="text-muted-foreground">
                          Attempt #{statusResult.attemptNumber ?? 1} · Submitted{" "}
                          {statusResult.submittedAt
                            ? formatDateTime12h(statusResult.submittedAt)
                            : "—"}
                        </p>
                        {statusResult.rejectionReason && (
                          <p className="text-destructive">
                            Reason: {statusResult.rejectionReason}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
              </form>
            ) : (
            <>
            <Tabs value={role} onValueChange={(v) => setRole(v as "student" | "mentor")}>
              <TabsList className="grid h-10 w-full grid-cols-2">
                <TabsTrigger value="student" className="text-xs">
                  <GraduationCap className="mr-1.5 h-3.5 w-3.5 text-primary" />
                  Student Signup
                </TabsTrigger>
                <TabsTrigger value="mentor" className="text-xs">
                  <UserCheck className="mr-1.5 h-3.5 w-3.5 text-primary" />
                  Mentor Info
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {role === "mentor" ? (
              <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4 text-xs">
                <p className="font-semibold text-foreground">
                  Admin-Provisioned Mentor Onboarding
                </p>
                <p className="text-muted-foreground">
                  Mentor and Institutional Admin accounts cannot be self-registered publicly. Ask your
                  Institutional Admin to provision your account from the Admin User Directory.
                </p>
                <Button asChild variant="outline" size="sm" className="text-xs">
                  <Link to="/mentor/login">Go to Mentor Sign In</Link>
                </Button>
              </div>
            ) : (
            <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
              {googleVerifiedEmail && (
                <div role="status" className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
                  <strong>Google Email Verified ({googleVerifiedEmail}):</strong> Complete your Student Self-Registration details below. Your account remains pending until Mentor/Admin approval.
                </div>
              )}
              {error && (
                <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </div>
              )}
              {successMsg && (
                <div role="status" className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  {successMsg}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">Full Name *</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full Name" className="mt-1 h-9 text-xs" required />
                </div>
                <div>
                  <Label className="text-xs">
                    {role === "student" ? "Roll Number *" : "Unique Mentor ID *"}
                  </Label>
                  <Input
                    value={idCode}
                    onChange={(e) => setIdCode(e.target.value)}
                    placeholder={role === "student" ? "e.g. 22CSE048" : "e.g. MTR-CSE-014"}
                    className="mt-1 h-9 font-mono text-xs"
                    required
                  />
                </div>
              </div>

              {role === "student" && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">Integrated Reg No *</Label>
                      <Input value={regNo} onChange={(e) => setRegNo(e.target.value)} placeholder="INT22CSE0048" className="mt-1 h-9 font-mono text-xs" />
                    </div>
                    <div>
                      <Label className="text-xs">Date of Birth *</Label>
                      <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} className="mt-1 h-9 text-xs" />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">Father&apos;s Name</Label>
                      <Input value={father} onChange={(e) => setFather(e.target.value)} className="mt-1 h-9 text-xs" />
                    </div>
                    <div>
                      <Label className="text-xs">Mother&apos;s Name</Label>
                      <Input value={mother} onChange={(e) => setMother(e.target.value)} className="mt-1 h-9 text-xs" />
                    </div>
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">Email Address *</Label>
                  <Input
                    type="email"
                    value={googleVerifiedEmail || email}
                    readOnly={Boolean(googleVerifiedEmail)}
                    onChange={(e) => setEmail(e.target.value)}
                    className={`mt-1 h-9 text-xs ${googleVerifiedEmail ? "bg-muted/60 font-medium" : ""}`}
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs">Phone Number *</Label>
                  <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-1 h-9 text-xs" />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">Department *</Label>
                  <Input value={dept} onChange={(e) => setDept(e.target.value)} placeholder="Computer Science & Engineering" className="mt-1 h-9 text-xs" />
                </div>
                <div>
                  <Label className="text-xs">Batch No *</Label>
                  <Input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="e.g. 11TCS20" className="mt-1 h-9 font-mono text-xs" />
                </div>
              </div>

              {role === "student" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <Label className="text-xs">Programme *</Label>
                    <Input value={programme} onChange={(e) => setProgramme(e.target.value)} placeholder="B.E." className="mt-1 h-9 text-xs" />
                  </div>
                  <div>
                    <Label className="text-xs">Year Label *</Label>
                    <Input value={yearLabel} onChange={(e) => setYearLabel(e.target.value)} placeholder="III Year" className="mt-1 h-9 text-xs" />
                  </div>
                  <div>
                    <Label className="text-xs">Section</Label>
                    <Input value={classSection} onChange={(e) => setClassSection(e.target.value)} placeholder="A" className="mt-1 h-9 text-xs" />
                  </div>
                </div>
              )}

              {role === "student" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Year From</Label>
                    <Input type="number" value={yearFrom} onChange={(e) => setYearFrom(e.target.value)} className="mt-1 h-9 text-xs" />
                  </div>
                  <div>
                    <Label className="text-xs">Year To</Label>
                    <Input type="number" value={yearTo} onChange={(e) => setYearTo(e.target.value)} className="mt-1 h-9 text-xs" />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">Password (min 8 characters) *</Label>
                  <div className="relative mt-1">
                    <Input
                      type={showPwd ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="h-9 pr-9 text-xs"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((s) => !s)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground"
                    >
                      {showPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Confirm Password *</Label>
                  <Input
                    type={showPwd ? "text" : "password"}
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    className="mt-1 h-9 text-xs"
                    required
                  />
                </div>
              </div>

              {liveSupabaseAvailable && turnstileSiteKey && (
                <TurnstileChallengeWidget
                  resetNonce={challengeState.turnstileResetNonce}
                  onTokenChange={(token: string) =>
                    dispatchChallenge({ type: "TOKEN_UPDATED", token })
                  }
                />
              )}

              <Button
                type="submit"
                disabled={submitting || !liveSupabaseAvailable}
                className="h-10 w-full text-xs"
              >
                {submitting
                  ? "Submitting Application..."
                  : liveSupabaseAvailable
                    ? "Submit Student Registration Application"
                    : "Self-Registration Unavailable"}
              </Button>
            </form>
            )}
            </>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
