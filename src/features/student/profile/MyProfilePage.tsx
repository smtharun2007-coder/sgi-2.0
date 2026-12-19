import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  BellRing,
  Camera,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  Palette,
  Phone,
  Shield,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MentorAvatarBadge,
  ProfilePortraitFrame,
  StudentSignatureFrame,
} from "@/features/shared/ProfileMediaElements";
import { useMockAuth } from "@/context/MockAuthContext";
import { useTheme } from "@/context/ThemeContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  getResolvedStudentProfile,
  getStudentMedia,
  MOCK_PROFILE,
} from "@/services/mockStudentDatabase";
import {
  fetchLiveStudentAndMentorIdentity,
  persistStudentPhotoUpload,
  persistStudentProfileContact,
  persistStudentSignatureUpload,
} from "@/services/profileMediaService";

export function parseAcademicYearRange(raw: string): { from: string; to: string } {
  const matches = String(raw ?? "").match(/\b\d{4}\b/g) ?? [];
  if (matches.length >= 2) {
    return { from: matches[0] ?? "", to: matches[1] ?? "" };
  }
  if (matches.length === 1) {
    return { from: matches[0] ?? "", to: "" };
  }
  return { from: "", to: "" };
}

export function MyProfilePage() {
  const { session, updateSessionProfile, changePassword, signOutMock } = useMockAuth();
  const { theme } = useTheme();
  const navigate = useNavigate();

  const isLiveSupabase = session?.authMode === "supabase";
  const allowMockPreview = !isLiveSupabase && isPreviewAuthEnabled();
  const {
    data: liveIdentity,
    loading: identityLoading,
    error: identityError,
  } = usePortalQuery(
    () => fetchLiveStudentAndMentorIdentity(session),
    [session?.userId, session?.authMode, session?.identifier, session?.name]
  );

  const initialRoll =
    session?.role === "student" ? session.identifier : allowMockPreview ? MOCK_PROFILE.rollNo : "";
  const initialResolved = allowMockPreview
    ? getResolvedStudentProfile({ rollNo: initialRoll })
    : { photoUrl: null, signatureUrl: null };
  const initialMedia = allowMockPreview ? getStudentMedia(initialRoll) : {};

  const [fullName, setFullName] = React.useState(
    allowMockPreview ? MOCK_PROFILE.name : (session?.name ?? "")
  );
  const [dob, setDob] = React.useState(allowMockPreview ? "2004-08-14" : "");
  const [fatherName, setFatherName] = React.useState(
    allowMockPreview ? MOCK_PROFILE.fatherName : ""
  );
  const [motherName, setMotherName] = React.useState(
    allowMockPreview ? MOCK_PROFILE.motherName : ""
  );
  const [department, setDepartment] = React.useState(
    allowMockPreview ? MOCK_PROFILE.department : (session?.department ?? "")
  );
  const [batchNo, setBatchNo] = React.useState(allowMockPreview ? MOCK_PROFILE.batchNo : "");
  const [yearFrom, setYearFrom] = React.useState(allowMockPreview ? "2022" : "");
  const [yearTo, setYearTo] = React.useState(allowMockPreview ? "2026" : "");
  const [classSection, setClassSection] = React.useState(
    allowMockPreview ? MOCK_PROFILE.classSection : ""
  );
  const [email, setEmail] = React.useState(
    allowMockPreview ? MOCK_PROFILE.email : (session?.email ?? "")
  );
  const [phone, setPhone] = React.useState(allowMockPreview ? MOCK_PROFILE.phone : "");

  const [photoPreview, setPhotoPreview] = React.useState<string | null>(
    initialResolved.photoUrl
  );
  const [signaturePreview, setSignaturePreview] = React.useState<string | null>(
    initialResolved.signatureUrl
  );
  const [signatureName, setSignatureName] = React.useState<string>(
    initialMedia.signatureName ??
      (initialResolved.signatureUrl
        ? "Uploaded student signature"
        : "No signature uploaded yet")
  );
  const [uploadError, setUploadError] = React.useState("");
  const [savedNotice, setSavedNotice] = React.useState("");
  const [uploadingMedia, setUploadingMedia] = React.useState(false);

  // Password Change state
  const [currentPwd, setCurrentPwd] = React.useState("");
  const [newPwd, setNewPwd] = React.useState("");
  const [confirmPwd, setConfirmPwd] = React.useState("");
  const [showPwd, setShowPwd] = React.useState(false);
  const [pwdError, setPwdError] = React.useState("");
  const [pwdSuccess, setPwdSuccess] = React.useState("");

  React.useEffect(() => {
    if (!liveIdentity) return;
    const s = liveIdentity.student;
    setFullName(s.name);
    if (s.dob) setDob(s.dob);
    if (s.fatherName) setFatherName(s.fatherName);
    if (s.motherName) setMotherName(s.motherName);
    if (s.department) setDepartment(s.department);
    if (s.batchNo) setBatchNo(s.batchNo);
    if (s.classSection) setClassSection(s.classSection);
    const parsedRange = parseAcademicYearRange(s.academicYears);
    if (parsedRange.from) setYearFrom(parsedRange.from);
    if (parsedRange.to) setYearTo(parsedRange.to);
    if (s.email) setEmail(s.email);
    if (s.phone) setPhone(s.phone);
    setPhotoPreview(s.photoUrl);
    setSignaturePreview(s.signatureUrl);
    setSignatureName(s.signatureName);
  }, [liveIdentity]);

  const studentName =
    liveIdentity?.source === "supabase"
      ? liveIdentity.student.name
      : session?.role === "student"
        ? session.name
        : fullName;
  const rollNo =
    liveIdentity?.student.rollNo ||
    (session?.role === "student" ? session.identifier : allowMockPreview ? MOCK_PROFILE.rollNo : "—");
  const regNo = liveIdentity?.student.regNo || (allowMockPreview ? MOCK_PROFILE.regNo : "—");
  const currentAcademicYear =
    liveIdentity?.student.currentAcademicYear || (allowMockPreview ? MOCK_PROFILE.currentAcademicYear : "");
  const currentSemester =
    liveIdentity?.student.currentSemester || (allowMockPreview ? MOCK_PROFILE.currentSemester : 0);
  const leapTier =
    liveIdentity?.source === "supabase"
      ? liveIdentity.student.leapTier
      : allowMockPreview
        ? MOCK_PROFILE.leapTier
        : "Not Assigned";
  const mentorInfo = liveIdentity?.mentor;

  const initials = studentName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError("");
    setSavedNotice("");
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    try {
      const res = await persistStudentPhotoUpload({ session, rollNo, file });
      setPhotoPreview(res.previewUrl);
      updateSessionProfile({ avatarUrl: res.storedPath ?? res.previewUrl });
      setSavedNotice(
        res.persistedInSupabase
          ? "Profile photograph uploaded to private Supabase Storage and linked to your profile."
          : "Profile photograph updated in local preview."
      );
      window.setTimeout(() => setSavedNotice(""), 3500);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Unable to update profile photograph."
      );
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleSignatureChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError("");
    setSavedNotice("");
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    try {
      const res = await persistStudentSignatureUpload({ session, rollNo, file });
      setSignaturePreview(res.previewUrl);
      setSignatureName(res.displayName);
      setSavedNotice(
        res.persistedInSupabase
          ? "Student signature uploaded to private Supabase Storage and saved to your profile."
          : "Student signature updated in local preview."
      );
      window.setTimeout(() => setSavedNotice(""), 3500);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Unable to update student signature."
      );
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedNotice("");
    if (!email.includes("@")) {
      setUploadError("Please enter a valid student email address.");
      return;
    }
    setUploadError("");
    try {
      const res = await persistStudentProfileContact({
        session,
        name: fullName,
        phone,
      });
      updateSessionProfile({ name: fullName.trim() });
      setSavedNotice(
        res.persistedInSupabase
          ? "Profile details saved to Supabase."
          : "Personal contact & preferences updated in local UI preview."
      );
      window.setTimeout(() => setSavedNotice(""), 3000);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to save profile.");
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError("");
    setPwdSuccess("");
    if (!currentPwd) {
      setPwdError("Enter your current password.");
      return;
    }
    if (newPwd.length < 8) {
      setPwdError("New password must be at least 8 characters.");
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError("New password confirmation does not match.");
      return;
    }
    try {
      const msg = await changePassword(currentPwd, newPwd);
      setCurrentPwd("");
      setNewPwd("");
      setConfirmPwd("");
      setPwdSuccess(msg);
      window.setTimeout(() => setPwdSuccess(""), 4000);
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : "Unable to update password.");
    }
  };

  return (
    <AppShell
      title="My Profile & Settings"
      subtitle={`Student Identity, Mentor Assignment, Security & Preferences · ${
        isLiveSupabase ? "Live Supabase Profile" : "Mock Preview"
      }`}
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "My Profile" }]}
    >
      <div className="space-y-6">
        {identityLoading && (
          <div role="status" className="rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
            Loading live student identity and private media links...
          </div>
        )}
        {identityError && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            {identityError}
          </div>
        )}
        {/* Top Identity Strip */}
        <Card className="overflow-hidden border-border/90">
          <div
            className="h-1.5 w-full"
            style={{
              background:
                "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
            }}
          />
          <CardContent className="flex flex-col gap-5 p-6 sm:p-7 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-5">
              <ProfilePortraitFrame
                src={photoPreview}
                alt={`Portrait photograph of ${studentName}`}
                initials={initials}
                className="h-24 w-24 sm:h-28 sm:w-28"
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-xl font-bold text-foreground sm:text-2xl">
                    {studentName}
                  </h2>
                  <Badge variant="default" className="font-mono">
                    {rollNo}
                  </Badge>
                  {leapTier && (
                    <Badge variant="warning" className="font-mono">
                      LEAP · {leapTier}
                    </Badge>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground sm:text-sm">
                  {department} &middot; {classSection} &middot; Semester {currentSemester}
                  {currentAcademicYear ? ` (${currentAcademicYear})` : ""}
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs text-destructive hover:bg-destructive/10"
              onClick={() => {
                signOutMock();
                navigate("/login");
              }}
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </Button>
          </CardContent>
        </Card>

        {uploadError && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            {uploadError}
          </div>
        )}
        {savedNotice && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {savedNotice}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Official Read-Only Academic & Family Records */}
          <Card className="min-w-0 xl:col-span-6">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Shield className="h-4 w-4 text-primary" />
                Official Academic &amp; Identity Records
              </CardTitle>
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Lock className="h-3 w-3" />
                Read-only
              </span>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label className="text-[11px] text-muted-foreground">Roll Number (Locked)</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs font-semibold">
                  {rollNo}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Integrated Number (Locked)</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs font-semibold">
                  {regNo}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Department &amp; Class</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {department} ({classSection})
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Academic Batch &amp; Duration</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  Batch {batchNo} &middot; {yearFrom} – {yearTo}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Date of Birth</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {dob}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Current Academic Year</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {currentAcademicYear || "—"}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Father&apos;s Name</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {fatherName}
                </div>
              </div>
              <div>
                <Label className="text-[11px] text-muted-foreground">Mother&apos;s Name</Label>
                <div className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {motherName}
                </div>
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center gap-3.5 rounded-xl border border-border bg-muted/35 p-4">
                  <MentorAvatarBadge
                    src={mentorInfo?.photoUrl}
                    alt={mentorInfo?.name || "Assigned Faculty Mentor"}
                    size="sm"
                  />
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Assigned Faculty Mentor
                    </div>
                    <div className="text-sm font-semibold text-foreground">
                      {mentorInfo?.name || "Assigned Mentor unavailable"} ({mentorInfo?.mentorId || mentorInfo?.mentorCode || "—"})
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {mentorInfo?.email || mentorInfo?.loadError || "—"}
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Editable Contact, Profile Fields & Media Preview (update_profile.php parity) */}
          <Card className="min-w-0 xl:col-span-6">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Update Profile Details &amp; Media</CardTitle>
            </CardHeader>
            <CardContent>
              {isLiveSupabase && (
                <p className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                  Institutional identity attributes (DOB, parent names, department, class, batch, and email) are managed read-only by Institutional Admin. You may update your display name, mobile phone, profile photo, and student signature below.
                </p>
              )}
              <form onSubmit={handleSaveContact} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="profName" className="text-xs">Full Name</Label>
                    <Input
                      id="profName"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="mt-1 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="profDob" className="text-xs">Date of Birth</Label>
                    <Input
                      id="profDob"
                      type="date"
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 text-xs"
                      required={!isLiveSupabase}
                    />
                  </div>
                  <div>
                    <Label htmlFor="profFather" className="text-xs">Father&apos;s Name</Label>
                    <Input
                      id="profFather"
                      value={fatherName}
                      onChange={(e) => setFatherName(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="profMother" className="text-xs">Mother&apos;s Name</Label>
                    <Input
                      id="profMother"
                      value={motherName}
                      onChange={(e) => setMotherName(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="profDept" className="text-xs">Department</Label>
                    <Input
                      id="profDept"
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="profClass" className="text-xs">Class / Section</Label>
                    <Input
                      id="profClass"
                      value={classSection}
                      onChange={(e) => setClassSection(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="profBatch" className="text-xs">Batch No</Label>
                    <Input
                      id="profBatch"
                      value={batchNo}
                      onChange={(e) => setBatchNo(e.target.value)}
                      readOnly={isLiveSupabase}
                      disabled={isLiveSupabase}
                      className="mt-1 font-mono text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label htmlFor="profYFrom" className="text-xs">Year From</Label>
                      <Input
                        id="profYFrom"
                        type="number"
                        value={yearFrom}
                        onChange={(e) => setYearFrom(e.target.value)}
                        readOnly={isLiveSupabase}
                        disabled={isLiveSupabase}
                        className="mt-1 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <Label htmlFor="profYTo" className="text-xs">Year To</Label>
                      <Input
                        id="profYTo"
                        type="number"
                        value={yearTo}
                        onChange={(e) => setYearTo(e.target.value)}
                        readOnly={isLiveSupabase}
                        disabled={isLiveSupabase}
                        className="mt-1 font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="profEmail" className="text-xs">
                      Personal / Student Email
                    </Label>
                    <div className="relative mt-1">
                      <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="profEmail"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        readOnly={isLiveSupabase}
                        disabled={isLiveSupabase}
                        className="pl-9 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="profPhone" className="text-xs">
                      Mobile Number
                    </Label>
                    <div className="relative mt-1">
                      <Phone className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="profPhone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="pl-9 text-xs"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-dashed border-border bg-muted/25 p-3">
                    <Label htmlFor="photoFile" className="flex items-center gap-1.5 text-xs">
                      <Camera className="h-3.5 w-3.5 text-primary" />
                      Profile Photo (max 2 MB)
                    </Label>
                    <Input
                      id="photoFile"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={uploadingMedia}
                      onChange={handlePhotoChange}
                      className="mt-2 h-9 text-xs file:mr-2 file:text-xs"
                    />
                  </div>
                  <div className="rounded-xl border border-dashed border-border bg-muted/25 p-3">
                    <Label htmlFor="sigFile" className="text-xs">
                      Student Signature (max 1 MB)
                    </Label>
                    <Input
                      id="sigFile"
                      type="file"
                      accept="image/png,image/jpeg"
                      disabled={uploadingMedia}
                      onChange={handleSignatureChange}
                      className="mt-2 h-9 text-xs file:mr-2 file:text-xs"
                    />
                    <div className="mt-2">
                      <StudentSignatureFrame
                        src={signaturePreview}
                        alt={`Signature preview for ${studentName}`}
                        className="h-12 w-40"
                      />
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                      {signatureName}
                    </div>
                  </div>
                </div>

                <Button type="submit" size="sm" className="gap-1.5 text-xs" disabled={uploadingMedia}>
                  <Check className="h-3.5 w-3.5" />
                  {uploadingMedia ? "Uploading Media..." : "Save Changes"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Password Change UI */}
          <Card className="min-w-0 xl:col-span-6">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <KeyRound className="h-4 w-4 text-primary" />
                Change Password
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handlePasswordChange} className="space-y-3.5" noValidate>
                {pwdError && (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {pwdError}
                  </div>
                )}
                {pwdSuccess && (
                  <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    {pwdSuccess}
                  </div>
                )}
                <div>
                  <Label htmlFor="currPwd" className="text-xs">
                    Current Password
                  </Label>
                  <div className="relative mt-1">
                    <Input
                      id="currPwd"
                      type={showPwd ? "text" : "password"}
                      value={currentPwd}
                      onChange={(e) => setCurrentPwd(e.target.value)}
                      className="pr-9 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((s) => !s)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground"
                      aria-label={showPwd ? "Hide passwords" : "Show passwords"}
                    >
                      {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="newPwd" className="text-xs">
                      New Password
                    </Label>
                    <Input
                      id="newPwd"
                      type={showPwd ? "text" : "password"}
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="confPwd" className="text-xs">
                      Confirm New Password
                    </Label>
                    <Input
                      id="confPwd"
                      type={showPwd ? "text" : "password"}
                      value={confirmPwd}
                      onChange={(e) => setConfirmPwd(e.target.value)}
                      className="mt-1 text-xs"
                    />
                  </div>
                </div>
                <Button type="submit" variant="outline" size="sm" className="text-xs">
                  Update Password
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Theme & Notification Preferences */}
          <Card className="min-w-0 xl:col-span-6">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <BellRing className="h-4 w-4 text-primary" />
                Appearance &amp; Mandatory Notifications
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-border bg-muted/30 px-4 py-3">
                <div className="flex items-center gap-2.5 text-xs">
                  <Palette className="h-4 w-4 text-primary" />
                  <div>
                    <div className="font-semibold text-foreground">
                      Theme Mode ({theme === "dark" ? "Dark" : "Light"})
                    </div>
                    <div className="text-muted-foreground">
                      Persists automatically across page refresh
                    </div>
                  </div>
                </div>
                <ThemeToggle />
              </div>

              <div className="rounded-lg border border-border/80 bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">Compulsory Notifications Active: </span>
                Academic &amp; CAT updates, Attendance threshold warnings (&lt; 80% / &lt; 60%), 1st-of-month
                attendance reports, OD, SAP, LEAP, and institutional announcements are delivered mandatorily.
              </div>

              <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 px-4 py-3 text-xs">
                <div>
                  <div className="font-semibold text-foreground">
                    Website Sound &amp; Notification Preferences
                  </div>
                  <div className="text-muted-foreground">
                    Configure portal sound alerts and saved category settings
                  </div>
                </div>
                <Button asChild variant="outline" size="sm" className="h-8 text-xs">
                  <Link to="/notifications">Open Notification Centre</Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
