import * as React from "react";
import { CheckCircle2, KeyRound, ShieldCheck, UserCircle2 } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useMockAuth } from "@/context/MockAuthContext";
import { validateAnnouncementImageFile } from "@/domain/announcementSanitizer";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import { recordAdminAuditLog } from "@/services/adminGovernanceStore";
import {
  fetchLiveOwnProfileDetails,
  updateLiveOwnProfileFields,
} from "@/services/liveRolePortalService";

export function AdminProfilePage() {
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

  const [name, setName] = React.useState(
    session?.name ?? (isLiveSupabase ? "" : "Academic Operations Lead")
  );
  const [department, setDepartment] = React.useState(
    session?.department ?? (isLiveSupabase ? "" : "Institutional Governance")
  );
  const [email, setEmail] = React.useState(
    session?.email ?? (isLiveSupabase ? "" : "admin@thgroups.edu")
  );
  const [avatarUrl, setAvatarUrl] = React.useState<string | null>(session?.avatarUrl ?? null);

  React.useEffect(() => {
    if (!liveProfile) return;
    setName(liveProfile.name);
    setDepartment(liveProfile.department);
    setEmail(liveProfile.email);
    setAvatarUrl(liveProfile.avatarUrl);
  }, [liveProfile]);

  const [currentPwd, setCurrentPwd] = React.useState("");
  const [newPwd, setNewPwd] = React.useState("");
  const [confirmPwd, setConfirmPwd] = React.useState("");

  const [feedback, setFeedback] = React.useState("");
  const [errorMsg, setErrorMsg] = React.useState("");

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback("");
    setErrorMsg("");
    if (isLiveSupabase) {
      if (!session?.userId) return;
      if (!name.trim()) {
        setErrorMsg("Display name cannot be empty.");
        return;
      }
      setSavingProfile(true);
      try {
        const res = await updateLiveOwnProfileFields({
          userId: session.userId,
          name,
          avatarFile,
          ownerIdentifier: session.identifier,
        });
        updateSessionProfile({ name: res.name, ...(res.avatarUrl ? { avatarUrl: res.avatarUrl } : {}) });
        if (res.avatarUrl) setAvatarUrl(res.avatarUrl);
        setAvatarFile(null);
        await reloadLive();
        setFeedback("Admin profile saved to Supabase.");
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to save admin profile.");
      } finally {
        setSavingProfile(false);
      }
      return;
    }
    if (!canMutate) {
      setErrorMsg("Admin profile metadata edits require live Supabase profile wiring and are disabled in Read-only Preview.");
      return;
    }
    if (!name.trim()) {
      setErrorMsg("Display name cannot be empty.");
      return;
    }

    updateSessionProfile({
      name: name.trim(),
      department: department.trim(),
      email: email.trim(),
      avatarUrl,
    });
    recordAdminAuditLog({
      action: "ADMIN_PROFILE_UPDATED",
      entityType: "PROFILE",
      entityId: session?.identifier ?? "ADMIN-001",
      actorIdentifier: session?.identifier ?? "ADMIN-001",
      actorRole: "admin",
      updatedValue: `${name.trim()} (${department.trim()})`,
      reason: "Permitted profile details updated (role unchanged)",
    });
    setFeedback("Admin profile updated. Account privileges remain read-only.");
  };

  const handleAvatarUpload = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    if (!isLiveSupabase && !canMutate) {
      setErrorMsg("Admin avatar uploads require live Supabase Storage wiring and are disabled in Read-only Preview.");
      return;
    }
    setErrorMsg("");
    try {
      validateAnnouncementImageFile(file);
      if (file.size > 2 * 1024 * 1024) {
        throw new Error("Admin avatar must not exceed 2 MB.");
      }
      if (isLiveSupabase) {
        setAvatarFile(file);
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          setAvatarUrl(reader.result);
        }
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Invalid profile photo.");
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback("");
    setErrorMsg("");
    if (newPwd !== confirmPwd) {
      setErrorMsg("New password and confirmation do not match.");
      return;
    }
    try {
      const msg = await changePassword(currentPwd, newPwd);
      setCurrentPwd("");
      setNewPwd("");
      setConfirmPwd("");
      setFeedback(msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update password.");
    }
  };

  if (isLiveSupabase && liveLoading && !liveProfile) {
    return (
      <AppShell portal="admin" title="Admin Profile & Account Settings">
        <Skeleton className="h-96 w-full rounded-2xl" />
      </AppShell>
    );
  }
  if (isLiveSupabase && liveError) {
    return (
      <AppShell portal="admin" title="Admin Profile & Account Settings">
        <ErrorState message={liveError} onRetry={() => void reloadLive()} />
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="admin"
      title="Admin Profile & Account Settings"
      subtitle="Permitted Account Details, Password Management & Active Session Metadata"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "Admin Profile" },
      ]}
    >
      <div className="space-y-6">
        {!isLiveSupabase && !canMutate && (
          <ReadOnlyPreviewBanner
            moduleName="Admin Profile Metadata"
            description="Admin display name/avatar mutations are preview-only and disabled in live/production sessions. Password updates continue using live Supabase Auth."
          />
        )}
        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          <Card className="lg:col-span-7">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <UserCircle2 className="h-4 w-4 text-primary" />
                  Administrator Profile Information
                </span>
                <Badge variant="outline" className="gap-1 text-xs">
                  <ShieldCheck className="h-3 w-3 text-primary" />
                  Role: {session?.role?.toUpperCase() ?? "ADMIN"} (Read-Only)
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveProfile} className="space-y-4 text-xs">
                <div className="flex items-center gap-4">
                  <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-border bg-muted font-bold text-primary">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt={name} className="h-full w-full object-cover" />
                    ) : (
                      name
                        .split(" ")
                        .slice(0, 2)
                        .map((p) => p[0])
                        .join("")
                        .toUpperCase()
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="adm-avatar" className="text-xs">
                      Update Profile Photo (PNG/JPG/WEBP, max 2 MB)
                    </Label>
                    <Input
                      id="adm-avatar"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={!isLiveSupabase && !canMutate}
                      onChange={handleAvatarUpload}
                      className="text-xs"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Administrator ID</Label>
                    <Input value={liveProfile?.identifier ?? session?.identifier ?? "—"} disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Assigned Role (Locked)</Label>
                    <Input value="admin (Institutional Governance)" disabled />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Display Name</Label>
                    <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!isLiveSupabase && !canMutate} required />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Department / Division</Label>
                    <Input value={department} onChange={(e) => setDepartment(e.target.value)} disabled={!canMutate} />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-xs">Email Address</Label>
                    <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!canMutate} />
                  </div>
                </div>

                <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-[11px] text-muted-foreground">
                  Session Authentication:{" "}
                  <strong className="text-foreground">
                    {session?.authMode === "supabase" ? "Supabase Auth JWT" : "Local Preview Session"}
                  </strong>{" "}
                  · Last sign-in:{" "}
                  {session?.lastLoginAt
                    ? formatDateTime12h(session.lastLoginAt)
                    : "Active session"}
                </div>

                <Button type="submit" size="sm" disabled={(!isLiveSupabase && !canMutate) || savingProfile} className="text-xs">
                  {savingProfile
                    ? "Saving..."
                    : isLiveSupabase
                      ? "Save Profile to Supabase"
                      : "Save Permitted Details"}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="lg:col-span-5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <KeyRound className="h-4 w-4 text-primary" />
                Change Account Password
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handlePasswordChange} className="space-y-3 text-xs">
                <div className="space-y-1">
                  <Label className="text-xs">Current Password</Label>
                  <Input
                    type="password"
                    value={currentPwd}
                    onChange={(e) => setCurrentPwd(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">New Password (min 8 chars)</Label>
                  <Input
                    type="password"
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Confirm New Password</Label>
                  <Input
                    type="password"
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    required
                  />
                </div>
                <Button type="submit" size="sm" variant="outline" className="w-full text-xs">
                  Update Password
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
