import * as React from "react";
import {
  Camera,
  Check,
  KeyRound,
  Lock,
  Mail,
  Phone,
  Send,
  UserCheck,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  fetchLiveOwnProfileDetails,
  updateLiveOwnProfileFields,
} from "@/services/liveRolePortalService";
import { MOCK_MENTOR_PROFILE } from "@/services/mockRoleDatabase";

const GRADE_SCALE = [
  { band: "9.0 – 10.0", grade: "O (Excellent)" },
  { band: "8.0 – 8.9", grade: "A (Very Good)" },
  { band: "7.0 – 7.9", grade: "B (Good)" },
  { band: "6.0 – 6.9", grade: "C (Average)" },
  { band: "Below 6.0", grade: "D (Needs Improvement)" },
];

export function MentorProfileSupportPage() {
  const { session, updateSessionProfile, changePassword } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveProfile,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session ? fetchLiveOwnProfileDetails(session) : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [avatarFile, setAvatarFile] = React.useState<File | null>(null);
  const [savingProfile, setSavingProfile] = React.useState(false);

  const displayMentorId = isLiveSupabase
    ? (liveProfile?.identifier || session?.identifier || "—")
    : MOCK_MENTOR_PROFILE.mentorId;
  const [name, setName] = React.useState(
    session?.name ?? (isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.name)
  );
  const [email, setEmail] = React.useState(
    session?.email ?? (isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.email)
  );
  const [dept, setDept] = React.useState(
    session?.department ?? (isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.department)
  );
  const [batchNo, setBatchNo] = React.useState(
    session?.batch ?? (isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.batchNo)
  );
  const [phone, setPhone] = React.useState(isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.phone);
  const [photoPreview, setPhotoPreview] = React.useState<string | null>(null);
  const [photoErr, setPhotoErr] = React.useState("");
  const [saved, setSaved] = React.useState(false);

  React.useEffect(() => {
    if (!liveProfile) return;
    setName(liveProfile.name);
    setEmail(liveProfile.email);
    setDept(liveProfile.department);
    setBatchNo(liveProfile.batchNo);
    setPhone(liveProfile.phone);
    setPhotoPreview(liveProfile.avatarUrl);
  }, [liveProfile]);

  // Change password (mentor_update_profile.php parity)
  const [currPwd, setCurrPwd] = React.useState("");
  const [newPwd, setNewPwd] = React.useState("");
  const [confPwd, setConfPwd] = React.useState("");
  const [pwdMsg, setPwdMsg] = React.useState<{ text: string; ok: boolean } | null>(null);

  // Support / Contact form (mentor_contact.php parity)
  const [subject, setSubject] = React.useState("");
  const [supportBody, setSupportBody] = React.useState("");
  const [supportSent, setSupportSent] = React.useState(false);

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPhotoErr("");
    if (!isLiveSupabase && !canMutate) {
      setPhotoErr("Mentor photo uploads are disabled in Read-only Preview.");
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setPhotoErr("Profile photo must be 2 MB or smaller.");
      return;
    }
    setAvatarFile(file);
    const reader = new FileReader();
    reader.onload = () => setPhotoPreview(String(reader.result));
    reader.readAsDataURL(file);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLiveSupabase) {
      if (!session?.userId) return;
      setPhotoErr("");
      setSavingProfile(true);
      try {
        const res = await updateLiveOwnProfileFields({
          userId: session.userId,
          name,
          phone,
          avatarFile,
        });
        updateSessionProfile({ name: res.name });
        if (res.avatarUrl) setPhotoPreview(res.avatarUrl);
        setAvatarFile(null);
        setSaved(true);
        await reloadLive();
        window.setTimeout(() => setSaved(false), 3000);
      } catch (err) {
        setPhotoErr(err instanceof Error ? err.message : "Failed to save Mentor profile.");
      } finally {
        setSavingProfile(false);
      }
      return;
    }
    if (!canMutate) {
      setPhotoErr("Mentor profile edits are disabled in Read-only Preview.");
      return;
    }
    if (photoErr) return;
    setSaved(true);
    window.setTimeout(() => setSaved(false), 3000);
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currPwd) {
      setPwdMsg({ text: "Enter your current password.", ok: false });
      return;
    }
    if (newPwd.length < 8) {
      setPwdMsg({ text: "New password must be at least 8 characters.", ok: false });
      return;
    }
    if (newPwd !== confPwd) {
      setPwdMsg({ text: "New passwords do not match.", ok: false });
      return;
    }
    if (isLiveSupabase) {
      try {
        const msg = await changePassword(currPwd, newPwd);
        setCurrPwd("");
        setNewPwd("");
        setConfPwd("");
        setPwdMsg({ text: msg, ok: true });
      } catch (err) {
        setPwdMsg({
          text: err instanceof Error ? err.message : "Unable to update password.",
          ok: false,
        });
      }
      return;
    }
    if (!canMutate) {
      setPwdMsg({ text: "Mock password change is disabled in live/production sessions.", ok: false });
      return;
    }
    setCurrPwd("");
    setNewPwd("");
    setConfPwd("");
    setPwdMsg({ text: "Password changed successfully (Mock local validation).", ok: true });
    window.setTimeout(() => setPwdMsg(null), 4000);
  };

  if (isLiveSupabase && liveLoading && !liveProfile) {
    return (
      <AppShell portal="mentor" title="Mentor Profile, About SGI & Support">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }
  if (isLiveSupabase && liveError) {
    return (
      <AppShell portal="mentor" title="Mentor Profile, About SGI & Support">
        <ErrorState message={liveError} onRetry={() => void reloadLive()} />
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="mentor"
      title="Mentor Profile, About SGI & Support"
      subtitle="Faculty Profile, Photo Upload (<= 2 MB), Password Change, SGI Guide & Support"
      breadcrumbs={[{ label: "Mentor Portal", to: "/mentor/dashboard" }, { label: "Profile & Support" }]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && !canMutate && (
          <ReadOnlyPreviewBanner moduleName="Mentor Profile & Support Preview" />
        )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="space-y-6 xl:col-span-6">
          {/* Update Profile (mentor_update_profile.php) */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <UserCheck className="h-4 w-4 text-primary" />
                Update Mentor Profile
              </CardTitle>
              <Badge variant="outline" className="gap-1 text-[10px]">
                <Lock className="h-3 w-3" />
                Mentor ID Locked
              </Badge>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSave} className="space-y-3.5">
                {photoErr && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {photoErr}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-[11px] text-muted-foreground">Mentor ID</Label>
                    <Input
                      value={displayMentorId}
                      readOnly
                      className="mt-1 bg-muted/40 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="mName" className="text-xs">Full Name</Label>
                    <Input
                      id="mName"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={!canMutate}
                      className="mt-1 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="mDept" className="text-xs">Department</Label>
                    <Input
                      id="mDept"
                      value={dept}
                      onChange={(e) => setDept(e.target.value)}
                      disabled={!canMutate}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="mBatch" className="text-xs">Batch No</Label>
                    <Input
                      id="mBatch"
                      value={batchNo}
                      onChange={(e) => setBatchNo(e.target.value)}
                      disabled={!canMutate}
                      className="mt-1 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="mEmail" className="text-xs">Faculty Email</Label>
                    <div className="relative mt-1">
                      <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="mEmail"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        disabled={!canMutate}
                        className="pl-9 text-xs"
                        required
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="mPhone" className="text-xs">Phone Number</Label>
                    <div className="relative mt-1">
                      <Phone className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="mPhone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        disabled={!canMutate}
                        className="pl-9 text-xs"
                      />
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-dashed border-border bg-muted/20 p-3">
                  <Label htmlFor="mPhoto" className="flex items-center gap-1.5 text-xs">
                    <Camera className="h-3.5 w-3.5 text-primary" />
                    Update Profile Photo (max 2 MB)
                  </Label>
                  <div className="mt-2 flex items-center gap-3">
                    {photoPreview && (
                      <img
                        src={photoPreview}
                        alt="Mentor Preview"
                        className="h-12 w-12 rounded-lg border border-border object-cover"
                      />
                    )}
                    <Input
                      id="mPhoto"
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoChange}
                      disabled={!isLiveSupabase && !canMutate}
                      className="h-9 text-xs file:mr-2 file:text-xs"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={(!isLiveSupabase && !canMutate) || savingProfile}
                    className="gap-1.5 text-xs"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {savingProfile
                      ? "Saving..."
                      : isLiveSupabase
                        ? "Save Profile to Supabase"
                        : "Save Changes (Preview)"}
                  </Button>
                  {saved && (
                    <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {isLiveSupabase ? "Profile updated in Supabase" : "Profile saved in local preview"}
                    </span>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Change Password (mentor_update_profile.php) */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <KeyRound className="h-4 w-4 text-primary" />
                Change Password
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handlePasswordChange} className="space-y-3">
                {pwdMsg && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      pwdMsg.ok
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-destructive/30 bg-destructive/10 text-destructive"
                    }`}
                  >
                    {pwdMsg.text}
                  </div>
                )}
                <div>
                  <Label htmlFor="mCurrPwd" className="text-xs">Current Password</Label>
                  <Input
                    id="mCurrPwd"
                    type="password"
                      value={currPwd}
                      onChange={(e) => setCurrPwd(e.target.value)}
                      disabled={!isLiveSupabase && !canMutate}
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="mNewPwd" className="text-xs">New Password (min 8 chars)</Label>
                      <Input
                        id="mNewPwd"
                        type="password"
                        value={newPwd}
                        onChange={(e) => setNewPwd(e.target.value)}
                        disabled={!isLiveSupabase && !canMutate}
                        className="mt-1 text-xs"
                      />
                    </div>
                    <div>
                      <Label htmlFor="mConfPwd" className="text-xs">Confirm New Password</Label>
                      <Input
                        id="mConfPwd"
                        type="password"
                        value={confPwd}
                        onChange={(e) => setConfPwd(e.target.value)}
                        disabled={!isLiveSupabase && !canMutate}
                        className="mt-1 text-xs"
                      />
                    </div>
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={!isLiveSupabase && !canMutate}
                    className="text-xs"
                  >
                    {isLiveSupabase ? "Change Password" : "Change Password (Preview)"}
                  </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 xl:col-span-6">
          {/* About SGI + Analysis + Grade Scale (mentor_about.php) */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">About SGI &amp; Grading Scale</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs text-muted-foreground">
              <ul className="list-disc space-y-1 pl-4">
                <li><strong>Academic (40%)</strong> – CAT scores, GPA, and CGPA performance.</li>
                <li><strong>Skills (20%)</strong> – Credit courses, coding platforms, and normal courses.</li>
                <li><strong>Projects (10%)</strong> – Mini projects, main projects, and other contributions.</li>
                <li><strong>Activities (20%)</strong> – Hackathons, competitions, workshops, and participations.</li>
                <li><strong>Discipline (10%)</strong> – Attendance record and GPA improvement trend.</li>
              </ul>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>SGI Score</TableHead>
                    <TableHead>Grade</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {GRADE_SCALE.map((g) => (
                    <TableRow key={g.band}>
                      <TableCell className="font-mono text-xs font-semibold">{g.band}</TableCell>
                      <TableCell className="text-xs">{g.grade}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Mentor Contact / Support Form (mentor_contact.php) */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Send className="h-4 w-4 text-primary" />
                Contact Institutional Support
              </CardTitle>
            </CardHeader>
            <CardContent>
              {isLiveSupabase && (
                <div className="mb-3 rounded-lg border border-border bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
                  Support ticket creation (`support_requests`) is currently student-scoped by Supabase RLS and the `send-support-email` Edge Function. Contact your Institutional Admin directly for mentor assistance.
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!canMutate) return;
                  setSupportSent(true);
                  setSubject("");
                  setSupportBody("");
                  window.setTimeout(() => setSupportSent(false), 3000);
                }}
                className="space-y-3"
              >
                <div>
                  <Label htmlFor="mSub" className="text-xs">Subject</Label>
                  <Input
                    id="mSub"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Approval / Batch / LEAP query..."
                    className="mt-1 h-9 text-xs"
                    disabled={!canMutate}
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="mMsg" className="text-xs">Message</Label>
                  <Textarea
                    id="mMsg"
                    value={supportBody}
                    onChange={(e) => setSupportBody(e.target.value)}
                    placeholder="Describe mentor queue or batch issue..."
                    className="mt-1 text-xs"
                    disabled={!canMutate}
                    required
                  />
                </div>
                <Button type="submit" size="sm" disabled={!canMutate} className="text-xs">
                  Send Mentor Support Request (Preview)
                </Button>
                {supportSent && (
                  <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    Support query queued in mock preview.
                  </div>
                )}
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
      </div>
    </AppShell>
  );
}
