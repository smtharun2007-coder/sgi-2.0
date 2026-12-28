import * as React from "react";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Code2,
  ExternalLink,
  FolderGit2,
  ShieldCheck,
  Users,
  XCircle,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import {
  decideLiveCodingManualClaim,
  fetchLiveRoleCodingBundle,
  triggerLiveAdminCodingSync,
} from "@/services/liveRolePortalService";
import { resolveLiveAttachmentSignedUrl } from "@/services/liveStudentPortalService";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  ClaimStatusBadge,
  PlatformDetailCard,
  SyncStatusBadge,
  formatSyncTimestamp,
} from "@/features/shared/CodingProfileWidgets";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { KpiCard } from "@/features/student/dashboard/components/KpiCard";
import {
  createEmptyCodingProfilesState,
  getStudentPlatformRecords,
  loadCodingProfilesState,
  reviewManualCodingClaim,
  subscribeCodingProfiles,
} from "@/services/codingProfileStore";
import {
  MOCK_ADMIN_USERS,
  MOCK_MENTOR_PROFILE,
  MOCK_MENTOR_STUDENTS,
} from "@/services/mockRoleDatabase";
import type { CodingClaimStatus, CodingManualClaim } from "@/types/coding";

export function MentorCodingProfilesPage() {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);

  const {
    data: liveCodingBundle,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () =>
      isLiveSupabase && session
        ? fetchLiveRoleCodingBundle(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const [liveBusy, setLiveBusy] = React.useState(false);

  const mentorId =
    session?.role === "mentor" ? session.identifier : isLiveSupabase ? "" : MOCK_MENTOR_PROFILE.mentorId;

  const [storeState, setStoreState] = React.useState(() =>
    isLiveSupabase ? createEmptyCodingProfilesState() : loadCodingProfilesState()
  );
  React.useEffect(() => {
    if (isLiveSupabase) return;
    setStoreState(loadCodingProfilesState());
    return subscribeCodingProfiles(() => setStoreState(loadCodingProfilesState()));
  }, [isLiveSupabase]);

  // Strictly scope to students assigned to this Mentor
  const assignedStudents = React.useMemo(() => {
    if (isLiveSupabase) return [];
    const adminAssignedRolls = new Set(
      MOCK_ADMIN_USERS.filter(
        (u) =>
          u.role === "student" &&
          u.mentorAssigned?.trim().toUpperCase() === mentorId.trim().toUpperCase()
      ).map((u) => u.identifier.trim().toUpperCase())
    );

    if (mentorId.trim().toUpperCase() === MOCK_MENTOR_PROFILE.mentorId.toUpperCase()) {
      return MOCK_MENTOR_STUDENTS;
    }

    return MOCK_ADMIN_USERS.filter((u) =>
      adminAssignedRolls.has(u.identifier.trim().toUpperCase())
    ).map((u) => ({
      id: u.id,
      rollNo: u.identifier,
      name: u.name,
      department: u.department,
      classSection: u.department,
      batchNo: u.batchNo,
    }));
  }, [mentorId]);

  const [selectedRollNo, setSelectedRollNo] = React.useState<string>(
    () => assignedStudents[0]?.rollNo ?? ""
  );
  React.useEffect(() => {
    if (
      assignedStudents.length > 0 &&
      !assignedStudents.some((s) => s.rollNo === selectedRollNo)
    ) {
      setSelectedRollNo(assignedStudents[0].rollNo);
    }
  }, [assignedStudents, selectedRollNo]);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [claimFilter, setClaimFilter] = React.useState<"ALL" | CodingClaimStatus>(
    "Student Submitted"
  );
  const [reviewModal, setReviewModal] = React.useState<{
    claim: CodingManualClaim;
    decision: "Mentor Verified" | "Rejected";
  } | null>(null);
  const [remarksInput, setRemarksInput] = React.useState("");
  const [reviewError, setReviewError] = React.useState("");
  const [feedback, setFeedback] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);

  const filteredStudents = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return assignedStudents;
    return assignedStudents.filter(
      (s) =>
        s.rollNo.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.classSection.toLowerCase().includes(q)
    );
  }, [assignedStudents, searchQuery]);

  const assignedClaims = React.useMemo(
    () =>
      storeState.claims.filter(
        (c) =>
          c.assignedMentorId.trim().toUpperCase() === mentorId.trim().toUpperCase()
      ),
    [storeState.claims, mentorId]
  );

  const filteredClaims = React.useMemo(() => {
    if (claimFilter === "ALL") return assignedClaims;
    return assignedClaims.filter((c) => c.status === claimFilter);
  }, [assignedClaims, claimFilter]);

  const pendingClaimsCount = assignedClaims.filter(
    (c) => c.status === "Student Submitted"
  ).length;

  let connectedPlatformAccounts = 0;
  let attentionNeededCount = 0;
  assignedStudents.forEach((stu) => {
    const recs = getStudentPlatformRecords(storeState, stu.rollNo);
    recs.forEach((r) => {
      if (r.profileUrl) connectedPlatformAccounts += 1;
      if (r.syncStatus === "Sync Failed" || r.syncStatus === "Data Unavailable") {
        attentionNeededCount += 1;
      }
    });
  });

  const selectedStudent = assignedStudents.find((s) => s.rollNo === selectedRollNo);
  const selectedRecords = React.useMemo(
    () => (selectedStudent ? getStudentPlatformRecords(storeState, selectedStudent.rollNo) : []),
    [selectedStudent, storeState]
  );

  const handleConfirmReview = () => {
    if (!reviewModal) return;
    setReviewError("");
    if (!canMutate) {
      setReviewError("Manual coding claim verification is disabled in Read-only Preview.");
      return;
    }
    try {
      const updated = reviewManualCodingClaim({
        claimId: reviewModal.claim.id,
        mentorId,
        decision: reviewModal.decision,
        remarks: remarksInput,
      });
      setFeedback(
        `${updated.platform} claim for ${updated.studentRollNo} marked as ${updated.status}.`
      );
      setReviewModal(null);
      setRemarksInput("");
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : "Failed to save verification decision.");
    }
  };

  if (isLiveSupabase) {
    if (liveLoading && !liveCodingBundle) {
      return (
        <AppShell portal="mentor" title="Cohort Coding Profiles">
          <Skeleton className="h-96 w-full rounded-2xl" />
        </AppShell>
      );
    }
    if (liveError) {
      return (
        <AppShell portal="mentor" title="Cohort Coding Profiles">
          <ErrorState message={liveError} onRetry={() => void reloadLive()} />
        </AppShell>
      );
    }

    const liveStudents = liveCodingBundle?.students ?? [];
    const liveProfiles = liveCodingBundle?.profiles ?? [];
    const liveClaims = liveCodingBundle?.claims ?? [];
    const pendingClaims = liveClaims.filter((c) => c.status === "Student Submitted");
    const filteredLiveStudents = liveStudents.filter((s) => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      return s.rollNo.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
    });
    const filteredLiveClaims =
      claimFilter === "ALL" ? liveClaims : liveClaims.filter((c) => c.status === claimFilter);
    const activeLiveStudent =
      liveStudents.find((s) => s.rollNo === selectedRollNo) ?? liveStudents[0] ?? null;

    const handleLiveClaimDecision = async () => {
      if (!reviewModal) return;
      setReviewError("");
      if (reviewModal.decision === "Rejected" && remarksInput.trim().length < 3) {
        setReviewError("Provide rejection remarks (min 3 characters).");
        return;
      }
      setLiveBusy(true);
      try {
        await decideLiveCodingManualClaim({
          claimId: reviewModal.claim.id,
          decision: reviewModal.decision,
          remarks: remarksInput,
          reviewerIdentifier: session?.identifier ?? "MENTOR",
        });
        setFeedback(`${reviewModal.claim.platform} claim updated to ${reviewModal.decision}.`);
        setReviewModal(null);
        setRemarksInput("");
        await reloadLive();
      } catch (err) {
        setReviewError(err instanceof Error ? err.message : "Failed to save verification decision.");
      } finally {
        setLiveBusy(false);
      }
    };

    const openLiveEvidence = async (claim: CodingManualClaim) => {
      const signed = await resolveLiveAttachmentSignedUrl(claim.evidenceUrl, "sgi-attachments");
      if (!signed) {
        setReviewError("Unable to resolve signed evidence URL.");
        return;
      }
      setPreviewDoc({
        name: claim.evidenceName || `${claim.platform}_evidence`,
        url: signed,
        kind: /\.(png|jpe?g|webp)$/i.test(claim.evidenceName) ? "image" : "document",
        subtitle: `${claim.studentRollNo} · ${claim.statisticLabel}`,
      });
    };

    return (
      <AppShell
        portal="mentor"
        title="Cohort Coding Profiles"
        subtitle={`Live Cohort Sync & Manual Proof Verification · Mentor ${session?.identifier ?? ""}`}
        breadcrumbs={[
          { label: "Mentor Portal", to: "/mentor/dashboard" },
          { label: "Coding Profiles" },
        ]}
      >
        <div className="space-y-6">
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard label="Assigned Students" value={`${liveStudents.length}`} subtext="Live cohort roster" icon={Users} />
            <KpiCard label="Connected Profiles" value={`${liveProfiles.length}`} subtext="LeetCode, HackerRank, CodeChef, W3Schools & GitHub" icon={Code2} />
            <KpiCard label="Manual Claims" value={`${liveClaims.length}`} subtext={`${pendingClaims.length} pending review`} icon={Award} />
            <KpiCard label="Pending Queue" value={`${pendingClaims.length}`} subtext="Student verification proofs" icon={ShieldCheck} />
          </section>

          {feedback && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {feedback}
            </div>
          )}

          <Tabs defaultValue="cohort">
            <TabsList className="w-full flex-wrap justify-start sm:w-auto">
              <TabsTrigger value="cohort">Assigned Students ({liveStudents.length})</TabsTrigger>
              <TabsTrigger value="claims">Manual Verification Queue ({pendingClaims.length} pending)</TabsTrigger>
            </TabsList>

            <TabsContent value="cohort" className="mt-4 space-y-6">
              <Card>
                <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <CardTitle className="text-base">Cohort Coding Profile Connectivity</CardTitle>
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search roll no or student name..."
                    className="h-8 w-full text-xs sm:w-64"
                  />
                </CardHeader>
                <CardContent className="px-0 pb-2">
                  {filteredLiveStudents.length === 0 ? (
                    <div className="p-4">
                      <EmptyState
                        icon={Users}
                        title="No assigned students found"
                        description="Students assigned to you in Supabase will appear here."
                      />
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Roll No</TableHead>
                          <TableHead>Student</TableHead>
                          <TableHead>Platforms</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredLiveStudents.map((stu) => {
                          const recs = liveProfiles.filter((p) => p.studentRollNo === stu.rollNo);
                          return (
                            <TableRow key={stu.id}>
                              <TableCell className="font-mono text-xs font-semibold">{stu.rollNo}</TableCell>
                              <TableCell className="text-xs font-medium">{stu.name}</TableCell>
                              <TableCell className="text-xs">
                                {recs.length === 0 ? (
                                  <span className="text-muted-foreground">No profiles connected</span>
                                ) : (
                                  <div className="flex flex-wrap gap-1.5">
                                    {recs.map((r) => (
                                      <Badge key={r.platform} variant="outline" className="text-[10px]">
                                        {r.platform}: {r.syncStatus}
                                      </Badge>
                                    ))}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-[11px]"
                                    onClick={() => setSelectedRollNo(stu.rollNo)}
                                  >
                                    Inspect
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={liveBusy}
                                    className="h-7 text-[11px]"
                                    onClick={async () => {
                                      setLiveBusy(true);
                                      try {
                                        await triggerLiveAdminCodingSync({ studentId: stu.id });
                                        await reloadLive();
                                        setFeedback(`Triggered coding sync for ${stu.rollNo}.`);
                                      } catch (err) {
                                        setReviewError(err instanceof Error ? err.message : "Sync failed.");
                                      } finally {
                                        setLiveBusy(false);
                                      }
                                    }}
                                  >
                                    Sync
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              {activeLiveStudent && (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-foreground">
                    Cached Snapshots — {activeLiveStudent.name} ({activeLiveStudent.rollNo})
                  </h3>
                  {liveProfiles.filter((p) => p.studentRollNo === activeLiveStudent.rollNo).length === 0 ? (
                    <EmptyState
                      title="No coding profiles linked yet"
                      description="This student has not linked LeetCode, HackerRank, CodeChef, W3Schools, or GitHub profiles yet."
                    />
                  ) : (
                    liveProfiles
                      .filter((p) => p.studentRollNo === activeLiveStudent.rollNo)
                      .map((rec) => (
                        <PlatformDetailCard
                          key={rec.platform}
                          record={rec}
                          editable={false}
                          nowMs={Date.now()}
                          draftUrl={rec.profileUrl ?? ""}
                          onDraftUrlChange={() => undefined}
                          onConnect={() => undefined}
                          onRefresh={() => undefined}
                          onDisconnect={() => undefined}
                        />
                      ))
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="claims" className="mt-4 space-y-4">
              <Card>
                <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <CardTitle className="text-base">
                    Student Achievement Claims ({filteredLiveClaims.length})
                  </CardTitle>
                  <select
                    value={claimFilter}
                    onChange={(e) => setClaimFilter(e.target.value as any)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="Student Submitted">Pending Review</option>
                    <option value="Mentor Verified">Verified</option>
                    <option value="Rejected">Rejected</option>
                  </select>
                </CardHeader>
                <CardContent className="space-y-3">
                  {filteredLiveClaims.length === 0 ? (
                    <EmptyState
                      icon={ShieldCheck}
                      title="No coding claims matching filter"
                      description="Manual student achievement claims submitted from the student portal will appear here."
                    />
                  ) : (
                    filteredLiveClaims.map((claim) => (
                      <div
                        key={claim.id}
                        className="space-y-2 rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-primary">{claim.studentRollNo}</span>
                            <span className="font-semibold">{claim.studentName}</span>
                            <Badge variant="outline">{claim.platform}</Badge>
                            <ClaimStatusBadge status={claim.status} />
                          </div>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {formatSyncTimestamp(claim.submittedAt)}
                          </span>
                        </div>
                        <div>
                          <strong>{claim.statisticLabel}:</strong> {claim.claimedValue}
                        </div>
                        <p className="text-muted-foreground">{claim.explanation}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px]"
                            onClick={() => void openLiveEvidence(claim)}
                          >
                            View Evidence
                          </Button>
                          {claim.status === "Student Submitted" ? (
                            <div className="flex gap-2">
                              <Button
                                type="button"
                                size="sm"
                                className="h-7 gap-1 text-xs"
                                onClick={() => {
                                  setReviewError("");
                                  setRemarksInput("");
                                  setReviewModal({ claim, decision: "Mentor Verified" });
                                }}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Verify
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                className="h-7 gap-1 text-xs"
                                onClick={() => {
                                  setReviewError("");
                                  setRemarksInput("");
                                  setReviewModal({ claim, decision: "Rejected" });
                                }}
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </Button>
                            </div>
                          ) : (
                            claim.mentorRemarks && (
                              <span className="text-[11px] text-muted-foreground">
                                Remarks: <strong className="text-foreground">{claim.mentorRemarks}</strong>
                              </span>
                            )
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>

        <Dialog
          open={Boolean(reviewModal)}
          onOpenChange={(open) => !open && setReviewModal(null)}
          title={
            reviewModal?.decision === "Mentor Verified"
              ? "Verify Coding Profile Achievement"
              : "Reject Coding Profile Claim"
          }
          footer={
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setReviewModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant={reviewModal?.decision === "Rejected" ? "destructive" : "default"}
                size="sm"
                disabled={liveBusy}
                onClick={() => void handleLiveClaimDecision()}
              >
                {liveBusy ? "Saving..." : `Confirm ${reviewModal?.decision}`}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            {reviewError && (
              <div className="rounded border border-rose-300 bg-rose-500/10 p-2 text-rose-700">
                {reviewError}
              </div>
            )}
            <p className="text-muted-foreground">
              {reviewModal?.claim.studentName} ({reviewModal?.claim.studentRollNo}) ·{" "}
              {reviewModal?.claim.platform} —{" "}
              <strong className="text-foreground">{reviewModal?.claim.claimedValue}</strong>
            </p>
            <div className="space-y-1">
              <Label htmlFor="live-mentor-claim-remarks" className="text-xs">
                Mentor Remarks {reviewModal?.decision === "Rejected" ? "(Required)" : "(Optional)"}
              </Label>
              <Textarea
                id="live-mentor-claim-remarks"
                value={remarksInput}
                onChange={(e) => setRemarksInput(e.target.value)}
                placeholder="Enter verification notes or feedback..."
                rows={3}
                className="text-xs"
              />
            </div>
          </div>
        </Dialog>

        <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      </AppShell>
    );
  }

  return (
    <AppShell
      portal="mentor"
      title="Cohort Coding Profiles"
      subtitle={`Read-Only Cohort Sync Status & Manual Proof Verification · Mentor ${mentorId}`}
      breadcrumbs={[
        { label: "Mentor Portal", to: "/mentor/dashboard" },
        { label: "Coding Profiles" },
      ]}
    >
      <div className="space-y-6">
        {!canMutate && (
          <ReadOnlyPreviewBanner moduleName="Cohort Coding Profiles Preview" />
        )}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            label="Assigned Students"
            value={`${assignedStudents.length}`}
            subtext="Scoped strictly to cohort"
            badgeText={mentorId}
            badgeTone="neutral"
            icon={Users}
          />
          <KpiCard
            label="Connected Profiles"
            value={`${connectedPlatformAccounts}`}
            subtext="Across LeetCode, HackerRank, CodeChef, W3Schools, GitHub"
            badgeText="Read-Only Mentor View"
            badgeTone="positive"
            icon={Code2}
          />
          <KpiCard
            label="Sync Alerts / Unavailable"
            value={`${attentionNeededCount}`}
            subtext="Failed or restricted platform fetches"
            badgeText={attentionNeededCount > 0 ? "Review Needed" : "Healthy"}
            badgeTone={attentionNeededCount > 0 ? "neutral" : "positive"}
            icon={AlertTriangle}
          />
          <KpiCard
            label="Pending Claim Reviews"
            value={`${pendingClaimsCount}`}
            subtext="Student-submitted achievement evidence"
            badgeText={pendingClaimsCount > 0 ? "Action Required" : "Queue Clear"}
            badgeTone={pendingClaimsCount > 0 ? "neutral" : "positive"}
            icon={ShieldCheck}
          />
        </section>

        {feedback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </div>
        )}

        <Tabs defaultValue="cohort">
          <TabsList className="w-full flex-wrap justify-start sm:w-auto">
            <TabsTrigger value="cohort">
              Assigned Students ({assignedStudents.length})
            </TabsTrigger>
            <TabsTrigger value="claims">
              Manual Verification Queue ({pendingClaimsCount} pending)
            </TabsTrigger>
          </TabsList>

          <TabsContent value="cohort" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-base">
                  Cohort Coding Profile Connectivity
                </CardTitle>
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search roll no or student name..."
                  className="h-8 w-full sm:w-64 text-xs"
                />
              </CardHeader>
              <CardContent className="px-0 pb-2">
                {filteredStudents.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      icon={Users}
                      title="No assigned students found"
                      description="Only students mapped to your Mentor ID appear in this list."
                    />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Roll No</TableHead>
                        <TableHead>Student</TableHead>
                        <TableHead>LeetCode</TableHead>
                        <TableHead>HackerRank</TableHead>
                        <TableHead>CodeChef</TableHead>
                        <TableHead>W3Schools</TableHead>
                        <TableHead>GitHub</TableHead>
                        <TableHead>Last Sync</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredStudents.map((stu) => {
                        const recs = getStudentPlatformRecords(storeState, stu.rollNo);
                        const lc = recs.find((r) => r.platform === "LeetCode")!;
                        const hr = recs.find((r) => r.platform === "HackerRank")!;
                        const cc = recs.find((r) => r.platform === "CodeChef")!;
                        const w3 = recs.find((r) => r.platform === "W3Schools")!;
                        const gh = recs.find((r) => r.platform === "GitHub")!;
                        const latestSync =
                          [
                            lc.lastSuccessfulSyncAt,
                            hr.lastSuccessfulSyncAt,
                            cc.lastSuccessfulSyncAt,
                            w3.lastSuccessfulSyncAt,
                            gh.lastSuccessfulSyncAt,
                          ]
                            .filter(Boolean)
                            .sort()
                            .pop() ?? null;

                        return (
                          <TableRow key={stu.id}>
                            <TableCell className="font-mono text-xs font-semibold">
                              {stu.rollNo}
                            </TableCell>
                            <TableCell className="text-xs font-medium">
                              <div>{stu.name}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {stu.classSection} · Batch {stu.batchNo}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="space-y-1">
                                <SyncStatusBadge status={lc.syncStatus} />
                                {lc.leetcode?.totalSolved !== null &&
                                  lc.leetcode?.totalSolved !== undefined && (
                                    <div className="font-mono text-[11px]">
                                      {lc.leetcode.totalSolved} solved
                                    </div>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="space-y-1">
                                <SyncStatusBadge status={hr.syncStatus} />
                                {hr.hackerrank?.totalBadges !== null &&
                                  hr.hackerrank?.totalBadges !== undefined && (
                                    <div className="font-mono text-[11px]">
                                      {hr.hackerrank.totalBadges} badges
                                      {hr.hackerrank.totalCertifications !== null &&
                                      hr.hackerrank.totalCertifications !== undefined
                                        ? ` · ${hr.hackerrank.totalCertifications} certs`
                                        : ""}
                                    </div>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="space-y-1">
                                <SyncStatusBadge status={cc.syncStatus} />
                                {cc.codechef?.currentRating !== null &&
                                  cc.codechef?.currentRating !== undefined && (
                                    <div className="font-mono text-[11px]">
                                      {cc.codechef.currentRating}
                                      {cc.codechef.stars ? ` (${cc.codechef.stars})` : ""}
                                    </div>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="space-y-1">
                                <SyncStatusBadge status={w3.syncStatus} />
                                {w3.w3schools?.totalCourses !== null &&
                                  w3.w3schools?.totalCourses !== undefined && (
                                    <div className="font-mono text-[11px]">
                                      {w3.w3schools.totalCourses} courses
                                    </div>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="space-y-1">
                                <SyncStatusBadge status={gh.syncStatus} />
                                {gh.github?.publicRepoCount !== null &&
                                  gh.github?.publicRepoCount !== undefined && (
                                    <div className="font-mono text-[11px]">
                                      {gh.github.publicRepoCount} repos
                                    </div>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="font-mono text-[11px] text-muted-foreground">
                              {formatSyncTimestamp(latestSync)}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                type="button"
                                size="sm"
                                variant={
                                  selectedRollNo === stu.rollNo ? "default" : "outline"
                                }
                                onClick={() => setSelectedRollNo(stu.rollNo)}
                                className="h-7 text-xs"
                              >
                                {selectedRollNo === stu.rollNo ? "Inspecting" : "Inspect"}
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            {selectedStudent && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card px-4 py-3">
                  <div>
                    <h2 className="text-sm font-bold text-foreground">
                      {selectedStudent.name} ({selectedStudent.rollNo})
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Read-only synchronized statistics · Mentors cannot modify student profile URLs
                    </p>
                  </div>
                  <Badge variant="outline" className="text-xs">
                    {selectedStudent.classSection} · Batch {selectedStudent.batchNo}
                  </Badge>
                </div>

                {selectedRecords.map((rec) => (
                  <PlatformDetailCard
                    key={`${selectedStudent.rollNo}-${rec.platform}`}
                    record={rec}
                    editable={false}
                  />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="claims" className="mt-4 space-y-4">
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Award className="h-4 w-4 text-primary" />
                  Manual Evidence Review Queue ({filteredClaims.length})
                </CardTitle>
                <div className="inline-flex rounded-lg border border-border bg-muted/30 p-0.5">
                  {(["Student Submitted", "Mentor Verified", "Rejected", "ALL"] as const).map(
                    (f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setClaimFilter(f)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          claimFilter === f
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {f === "ALL" ? "All" : f}
                      </button>
                    )
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {filteredClaims.length === 0 ? (
                  <EmptyState
                    icon={FolderGit2}
                    title="No matching verification submissions"
                    description="Student-submitted proofs for restricted HackerRank, LeetCode, or GitHub statistics will appear here for review."
                  />
                ) : (
                  filteredClaims.map((claim) => (
                    <div
                      key={claim.id}
                      className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-foreground">
                            {claim.studentRollNo}
                          </span>
                          <span className="font-medium text-foreground">{claim.studentName}</span>
                          <Badge variant="outline">{claim.platform}</Badge>
                          <ClaimStatusBadge status={claim.status} />
                        </div>
                        <a
                          href={claim.profileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                        >
                          Open External Profile
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>

                      <div className="grid gap-1 sm:grid-cols-2">
                        <div>
                          Statistic: <strong className="text-foreground">{claim.statisticLabel}</strong>
                        </div>
                        <div>
                          Claimed Value: <strong className="text-foreground">{claim.claimedValue}</strong>
                        </div>
                      </div>
                      <p className="text-muted-foreground">{claim.explanation}</p>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                        <DocumentInlineDownloadTrigger
                          doc={{
                            name: claim.evidenceName,
                            url: claim.evidenceUrl,
                            kind: claim.evidenceUrl.startsWith("data:image/") ? "image" : "document",
                            subtitle: `${claim.studentRollNo} · ${claim.platform}`,
                          }}
                          onPreview={setPreviewDoc}
                        />

                        {claim.status === "Student Submitted" ? (
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="default"
                              disabled={!canMutate}
                              onClick={() => {
                                setReviewModal({ claim, decision: "Mentor Verified" });
                                setRemarksInput("");
                                setReviewError("");
                              }}
                              className="h-7 gap-1 text-xs"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Verify &amp; Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={!canMutate}
                              onClick={() => {
                                setReviewModal({ claim, decision: "Rejected" });
                                setRemarksInput("");
                                setReviewError("");
                              }}
                              className="h-7 gap-1 text-xs"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                          </div>
                        ) : (
                          claim.mentorRemarks && (
                            <span className="text-[11px] text-muted-foreground">
                              Remarks: <strong className="text-foreground">{claim.mentorRemarks}</strong>
                            </span>
                          )
                        )}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog
        open={Boolean(reviewModal)}
        onOpenChange={(open) => {
          if (!open) setReviewModal(null);
        }}
        title={
          reviewModal?.decision === "Mentor Verified"
            ? "Verify Coding Profile Achievement"
            : "Reject Coding Profile Claim"
        }
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setReviewModal(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={reviewModal?.decision === "Rejected" ? "destructive" : "default"}
              size="sm"
              disabled={!canMutate}
              onClick={handleConfirmReview}
            >
              Confirm {reviewModal?.decision}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {reviewError && (
            <div className="rounded border border-rose-300 bg-rose-500/10 p-2 text-rose-700">
              {reviewError}
            </div>
          )}
          <p className="text-muted-foreground">
            {reviewModal?.claim.studentName} ({reviewModal?.claim.studentRollNo}) ·{" "}
            {reviewModal?.claim.platform} —{" "}
            <strong className="text-foreground">{reviewModal?.claim.claimedValue}</strong>
          </p>
          <div className="space-y-1">
            <Label htmlFor="mentor-claim-remarks" className="text-xs">
              Mentor Remarks {reviewModal?.decision === "Rejected" ? "(Required)" : "(Optional)"}
            </Label>
            <Textarea
              id="mentor-claim-remarks"
              value={remarksInput}
              onChange={(e) => setRemarksInput(e.target.value)}
              placeholder="Enter verification notes or feedback..."
              rows={3}
              className="text-xs"
            />
          </div>
        </div>
      </Dialog>

      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />
    </AppShell>
  );
}
