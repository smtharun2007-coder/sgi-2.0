import * as React from "react";
import {
  CheckCircle2,
  Edit3,
  Eye,
  FileText,
  Link2,
  Megaphone,
  Paperclip,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useMockAuth } from "@/context/MockAuthContext";
import { usePortalQuery } from "@/hooks/usePortalQuery";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import { getSupabaseClient, isPreviewAuthEnabled } from "@/lib/supabase";
import {
  deleteLiveAnnouncementRpc,
  deleteLiveCustomPortalTypeRpc,
  fetchLiveAnnouncementsForViewer,
  fetchLiveAnnouncementTargetingOptions,
  fetchLiveCustomPortalTypes,
  saveLiveAnnouncementRpc,
  saveLiveCustomPortalTypeRpc,
  type SavedPortalCategoryType,
} from "@/services/liveStudentPortalService";
import {
  normalizeAnnouncementContentToHtml,
  validateAnnouncementAttachmentFile,
  validateGoogleDriveAttachmentUrl,
  validateLiveAnnouncementStorageAttachmentFile,
} from "@/domain/announcementSanitizer";
import {
  AnnouncementCard,
  toViewableAnnouncementAttachment,
} from "@/features/shared/AnnouncementCard";
import {
  removePrivateStorageFile,
  uploadPrivateStorageFile,
} from "@/services/supabaseStorage";
import {
  DocumentInlineDownloadTrigger,
  DocumentPreviewModal,
  type ViewableDocument,
} from "@/features/shared/DocumentViewer";
import { RichTextEditor } from "@/features/shared/RichTextEditor";
import {
  canMutatePreviewModule,
  ReadOnlyPreviewBanner,
} from "@/features/shared/PreviewReadOnlyGuard";
import {
  deleteAnnouncement,
  isAnnouncementVisibleToMentor,
  loadAnnouncements,
  publishDraftAnnouncement,
  saveAnnouncement,
  subscribeAnnouncements,
  type AnnouncementActor,
} from "@/services/announcementStore";
import {
  MOCK_ADMIN_USERS,
  MOCK_BATCH_SEMESTER_LIFECYCLE,
  MOCK_MENTOR_PROFILE,
  MOCK_MENTOR_STUDENTS,
} from "@/services/mockRoleDatabase";
import type {
  AnnouncementAttachment,
  AnnouncementPriority,
  AnnouncementStatus,
  AnnouncementTargetRole,
  MentorAnnouncementItem,
} from "@/types/sgi";

interface AnnouncementManagerProps {
  portalRole: "admin" | "mentor";
}

const DEFAULT_ANNOUNCEMENT_BADGE_COLOR = "#3B82F6";

const DEPARTMENTS = [
  "All",
  "Computer Science & Engineering",
  "Information Technology",
  "Electronics & Communication Engineering",
  "Artificial Intelligence & Data Science",
  "Mechanical Engineering",
];

const BATCH_NUMBERS: string[] = [
  "All",
  ...Array.from(
    new Set(
      [
        MOCK_MENTOR_PROFILE.batchNo,
        ...MOCK_MENTOR_STUDENTS.map((s) => s.batchNo),
        ...MOCK_ADMIN_USERS.map((u) => u.batchNo),
        ...MOCK_BATCH_SEMESTER_LIFECYCLE.map((b) => b.batchCode),
      ].filter((code): code is string => Boolean(code) && code.trim().toLowerCase() !== "all")
    )
  ),
];
const YEARS = ["All", "I Year", "II Year", "III Year", "IV Year"];
const SECTIONS = ["All", "A", "B", "C", "CSE-A", "CSE-B"];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error(`Unable to read ${file.name}.`));
      }
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

export function AnnouncementManager({ portalRole }: AnnouncementManagerProps) {
  const { session } = useMockAuth();
  const isLiveSupabase = session?.authMode === "supabase" || !isPreviewAuthEnabled();
  const canMutate = !isLiveSupabase && canMutatePreviewModule(session);
  const canCompose = isLiveSupabase ? Boolean(session?.userId) : canMutate;
  const topComposerRef = React.useRef<HTMLDivElement | null>(null);

  const {
    data: liveAnnouncements,
    loading: liveLoading,
    error: liveError,
    reload: reloadLive,
  } = usePortalQuery(
    () => (isLiveSupabase ? fetchLiveAnnouncementsForViewer() : Promise.resolve([])),
    [isLiveSupabase, session?.userId, session?.authMode]
  );

  const { data: liveTargeting } = usePortalQuery(
    () =>
      isLiveSupabase
        ? fetchLiveAnnouncementTargetingOptions(session)
        : Promise.resolve(null),
    [isLiveSupabase, session?.userId, session?.role]
  );

  const [broadcastBusyId, setBroadcastBusyId] = React.useState<string | null>(null);
  const [savingLive, setSavingLive] = React.useState(false);
  const [deletingType, setDeletingType] = React.useState(false);

  const {
    data: liveCustomTypesBundle,
    reload: reloadLiveCustomTypes,
  } = usePortalQuery(
    () =>
      isLiveSupabase
        ? fetchLiveCustomPortalTypes("ANNOUNCEMENT")
        : Promise.resolve({ types: [] as SavedPortalCategoryType[], schemaAvailable: true }),
    [isLiveSupabase, session?.userId, session?.role]
  );

  const [previewSavedTypes, setPreviewSavedTypes] = React.useState<
    Array<{ type: string; color: string }>
  >([]);

  const departmentChoices = React.useMemo(() => {
    if (!isLiveSupabase) return DEPARTMENTS;
    return ["All", ...(liveTargeting?.departments ?? [])];
  }, [isLiveSupabase, liveTargeting?.departments]);

  const batchChoices = React.useMemo(() => {
    if (!isLiveSupabase) return BATCH_NUMBERS;
    return ["All", ...(liveTargeting?.batches ?? [])];
  }, [isLiveSupabase, liveTargeting?.batches]);

  const cohortStudentsList = React.useMemo(() => {
    if (!isLiveSupabase) {
      return MOCK_MENTOR_STUDENTS.map((s) => ({
        id: s.id,
        rollNo: s.rollNo,
        name: s.name,
      }));
    }
    return (liveTargeting?.cohortStudents ?? []).map((s) => ({
      id: s.id,
      rollNo: s.rollNo,
      name: s.name,
    }));
  }, [isLiveSupabase, liveTargeting?.cohortStudents]);

  const actor: AnnouncementActor = React.useMemo(
    () => ({
      role: portalRole,
      id:
        session?.identifier ||
        (isLiveSupabase
          ? ""
          : portalRole === "admin"
            ? "ADM-KEC-001"
            : MOCK_MENTOR_PROFILE.mentorId),
      name:
        session?.name ||
        (isLiveSupabase
          ? ""
          : portalRole === "admin"
            ? "Institutional Admin"
            : MOCK_MENTOR_PROFILE.name),
    }),
    [isLiveSupabase, portalRole, session?.name, session?.identifier]
  );

  const [announcements, setAnnouncements] = React.useState<MentorAnnouncementItem[]>(() =>
    isLiveSupabase ? [] : loadAnnouncements()
  );

  React.useEffect(() => {
    if (isLiveSupabase) return;
    const sync = () => setAnnouncements(loadAnnouncements());
    sync();
    return subscribeAnnouncements(sync);
  }, [isLiveSupabase]);

  const activeSourceList = React.useMemo(
    () => (isLiveSupabase ? liveAnnouncements ?? [] : announcements),
    [isLiveSupabase, liveAnnouncements, announcements]
  );

  const savedTypes = React.useMemo<Array<{ type: string; color: string }>>(
    () =>
      isLiveSupabase
        ? (liveCustomTypesBundle?.types ?? []).map((t) => ({ type: t.type, color: t.color }))
        : previewSavedTypes,
    [isLiveSupabase, liveCustomTypesBundle?.types, previewSavedTypes]
  );

  // Composer state
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [viewMode, setViewMode] = React.useState<"edit" | "preview">("edit");
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [typeSelect, setTypeSelect] = React.useState<string>("__custom");
  const [typeCustom, setTypeCustom] = React.useState("");
  const [badgeColor, setBadgeColor] = React.useState<string>(DEFAULT_ANNOUNCEMENT_BADGE_COLOR);
  const [priority, setPriority] = React.useState<AnnouncementPriority>("Normal");
  const hasInitializedTypesRef = React.useRef(false);

  React.useEffect(() => {
    if (!isLiveSupabase || !liveCustomTypesBundle || hasInitializedTypesRef.current) return;
    hasInitializedTypesRef.current = true;
    if (liveCustomTypesBundle.types.length > 0 && !editingId && !typeCustom) {
      setTypeSelect(liveCustomTypesBundle.types[0].type);
      setBadgeColor(liveCustomTypesBundle.types[0].color);
    }
  }, [editingId, isLiveSupabase, liveCustomTypesBundle, typeCustom]);

  // Audience & targeting
  const [targetRole, setTargetRole] = React.useState<AnnouncementTargetRole>(
    portalRole === "admin" ? "All" : "Students"
  );
  const [recipientScope, setRecipientScope] =
    React.useState<MentorAnnouncementItem["recipientScope"]>(
      portalRole === "admin" ? "Institutional" : "All Assigned Students"
    );
  const [targetDepartment, setTargetDepartment] = React.useState<string>(
    portalRole === "admin"
      ? "All"
      : isLiveSupabase
        ? session?.department || "All"
        : MOCK_MENTOR_PROFILE.department
  );
  const [targetBatch, setTargetBatch] = React.useState<string>("All");
  const [targetYear, setTargetYear] = React.useState<string>("All");
  const [targetSection, setTargetSection] = React.useState<string>("All");
  const [selectedRolls, setSelectedRolls] = React.useState<string[]>(() =>
    isLiveSupabase ? [] : MOCK_MENTOR_STUDENTS.map((s) => s.rollNo)
  );

  // Dates & attachments
  const [publishAt, setPublishAt] = React.useState("");
  const [expiresAt, setExpiresAt] = React.useState("");
  const [attachments, setAttachments] = React.useState<AnnouncementAttachment[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = React.useState(false);
  const [driveLinkUrl, setDriveLinkUrl] = React.useState("");
  const [driveLinkLabel, setDriveLinkLabel] = React.useState("");
  const [customBatchNo, setCustomBatchNo] = React.useState("");

  // Feedback & list filters
  const [formError, setFormError] = React.useState("");
  const [feedbackMessage, setFeedbackMessage] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"ALL" | AnnouncementStatus>("ALL");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [previewDoc, setPreviewDoc] = React.useState<ViewableDocument | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState<MentorAnnouncementItem | null>(null);

  React.useEffect(() => {
    if (!isLiveSupabase || !liveTargeting) return;
    if (portalRole === "mentor" && !editingId) {
      setTargetDepartment(liveTargeting.mentorDepartment || "All");
      setSelectedRolls((prev) =>
        prev.length > 0 ? prev : liveTargeting.cohortStudents.map((s) => s.rollNo)
      );
    }
  }, [editingId, isLiveSupabase, liveTargeting, portalRole]);

  const resetComposer = (overrideSavedTypes?: Array<{ type: string; color: string }>) => {
    const typesList = overrideSavedTypes ?? savedTypes;
    setEditingId(null);
    setViewMode("edit");
    setTitle("");
    setBody("");
    if (typesList.length > 0) {
      setTypeSelect(typesList[0].type);
      setBadgeColor(typesList[0].color);
    } else {
      setTypeSelect("__custom");
      setBadgeColor(DEFAULT_ANNOUNCEMENT_BADGE_COLOR);
    }
    setTypeCustom("");
    setPriority("Normal");
    setTargetRole(portalRole === "admin" ? "All" : "Students");
    setRecipientScope(portalRole === "admin" ? "Institutional" : "All Assigned Students");
    setTargetDepartment(
      portalRole === "admin"
        ? "All"
        : isLiveSupabase
          ? liveTargeting?.mentorDepartment || session?.department || "All"
          : MOCK_MENTOR_PROFILE.department
    );
    setTargetBatch("All");
    setCustomBatchNo("");
    setTargetYear("All");
    setTargetSection("All");
    setSelectedRolls(cohortStudentsList.map((s) => s.rollNo));
    setPublishAt("");
    setExpiresAt("");
    setAttachments([]);
    setDriveLinkUrl("");
    setDriveLinkLabel("");
    setFormError("");
  };

  const resolvedTypeLabel =
    typeSelect === "__custom" ? typeCustom.trim() || "Custom Notice" : typeSelect;

  const handleTypeChange = (value: string) => {
    setTypeSelect(value);
    if (value !== "__custom") {
      setTypeCustom("");
      const matched = savedTypes.find((t) => t.type === value);
      if (matched) setBadgeColor(matched.color);
    }
  };

  const handleDeleteAnnouncementType = async () => {
    if (!canCompose || typeSelect === "__custom" || deletingType || savingLive) return;
    const targetType = typeSelect;
    setFormError("");
    setFeedbackMessage("");
    if (isLiveSupabase) {
      setDeletingType(true);
      try {
        await deleteLiveCustomPortalTypeRpc({
          scope: "ANNOUNCEMENT",
          typeName: targetType,
        });
        const remaining = savedTypes.filter((t) => t.type !== targetType);
        if (remaining.length > 0) {
          setTypeSelect(remaining[0].type);
          setBadgeColor(remaining[0].color);
        } else {
          setTypeSelect("__custom");
          setBadgeColor(DEFAULT_ANNOUNCEMENT_BADGE_COLOR);
        }
        await reloadLiveCustomTypes();
        setFeedbackMessage(`Deleted announcement type "${targetType}".`);
      } catch (err) {
        setFormError(
          err instanceof Error ? err.message : "Failed to delete announcement type."
        );
      } finally {
        setDeletingType(false);
      }
      return;
    }

    const remaining = previewSavedTypes.filter((t) => t.type !== targetType);
    setPreviewSavedTypes(remaining);
    if (remaining.length > 0) {
      setTypeSelect(remaining[0].type);
      setBadgeColor(remaining[0].color);
    } else {
      setTypeSelect("__custom");
      setBadgeColor(DEFAULT_ANNOUNCEMENT_BADGE_COLOR);
    }
    setFeedbackMessage(`Deleted announcement type "${targetType}".`);
  };

  const handleTargetRoleChange = (nextRole: AnnouncementTargetRole) => {
    setTargetRole(nextRole);
    if (nextRole === "Mentors") {
      setRecipientScope("Mentors Only");
    } else if (nextRole === "Students") {
      setRecipientScope("Students");
    } else {
      setRecipientScope("Institutional");
    }
  };

  const toggleRoll = (rollNo: string) => {
    setSelectedRolls((prev) =>
      prev.includes(rollNo) ? prev.filter((r) => r !== rollNo) : [...prev, rollNo]
    );
  };

  const handleFileUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(ev.target.files ?? []);
    ev.target.value = "";
    if (files.length === 0) return;
    if (!canCompose) {
      setFormError("Announcement attachment uploads are disabled in Read-only Preview.");
      return;
    }

    setFormError("");
    if (isLiveSupabase) {
      if (!session?.userId) {
        setFormError("Authenticated session required to upload announcement attachments.");
        return;
      }
      setUploadingAttachment(true);
      const added: AnnouncementAttachment[] = [];
      try {
        for (const file of files) {
          try {
            validateLiveAnnouncementStorageAttachmentFile(file);
            const stored = await uploadPrivateStorageFile({
              file,
              bucket: "sgi-attachments",
              folderPrefix: `${session.userId}/announcements`,
              ownerIdentifier: session.identifier,
              fileCategory: "announcement",
              maxBytes: 5 * 1024 * 1024,
              previewEnabled: false,
            });
            added.push({
              id: `ATT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              name: stored.fileName || file.name,
              type: file.type.startsWith("image/") ? "image" : "document",
              storagePath: stored.storagePath,
              previewUrl: stored.previewUrl,
              sizeBytes: stored.sizeBytes,
              mimeType: stored.mimeType,
            });
          } catch (err) {
            setFormError(
              err instanceof Error ? err.message : `Unable to upload ${file.name}.`
            );
          }
        }
        if (added.length > 0) {
          setAttachments((prev) => [...prev, ...added].slice(0, 8));
        }
      } finally {
        setUploadingAttachment(false);
      }
      return;
    }

    const added: AnnouncementAttachment[] = [];
    for (const file of files) {
      try {
        validateAnnouncementAttachmentFile(file);
        const dataUrl = await readFileAsDataUrl(file);
        added.push({
          id: `ATT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          name: file.name,
          type: file.type.startsWith("image/") ? "image" : "document",
          previewUrl: dataUrl,
          sizeBytes: file.size,
          mimeType: file.type,
        });
      } catch (err) {
        setFormError(err instanceof Error ? err.message : `Unable to attach ${file.name}.`);
      }
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added].slice(0, 8));
    }
  };

  const handleAddDriveLink = () => {
    setFormError("");
    if (!canCompose) {
      setFormError("Adding Drive links is disabled in Read-only Preview.");
      return;
    }
    try {
      const validated = validateGoogleDriveAttachmentUrl(driveLinkUrl);
      const isGoogleDoc = /docs\.google\.com/i.test(validated);
      const label =
        driveLinkLabel.trim() ||
        (isGoogleDoc ? "Google Docs Attachment" : "Google Drive Attachment");
      setAttachments((prev) =>
        [
          ...prev,
          {
            id: `ATT-DRV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            name: label,
            type: "document" as const,
            previewUrl: validated,
          },
        ].slice(0, 8)
      );
      setDriveLinkUrl("");
      setDriveLinkLabel("");
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Enter a valid Google Drive link."
      );
    }
  };

  const resolvedBatchNo =
    targetBatch === "__custom" ? customBatchNo.trim() || "All" : targetBatch;

  const handleSave = async (status: AnnouncementStatus) => {
    setFormError("");
    setFeedbackMessage("");
    if (!canCompose) {
      setFormError("Announcement publishing and drafts are disabled in Read-only Preview.");
      return;
    }
    if (typeSelect === "__custom" && !typeCustom.trim()) {
      setFormError("Please enter a name for the custom announcement type.");
      return;
    }
    if (
      portalRole === "mentor" &&
      recipientScope === "Selected Cohort" &&
      selectedRolls.length === 0
    ) {
      setFormError("Select at least one student roll number for cohort announcements.");
      return;
    }
    if (publishAt && expiresAt && new Date(expiresAt) <= new Date(publishAt)) {
      setFormError("Expiry date & time must be after the publish date & time.");
      return;
    }

    if (isLiveSupabase) {
      const sanitizedHtml = normalizeAnnouncementContentToHtml(body);
      const plainCheck = sanitizedHtml.replace(/<[^>]+>/g, " ").trim();
      if (!title.trim()) {
        setFormError("Announcement title is required.");
        return;
      }
      if (!plainCheck) {
        setFormError("Announcement body content cannot be empty.");
        return;
      }

      const mentorCohortRolls =
        portalRole === "mentor"
          ? recipientScope === "Selected Cohort"
            ? selectedRolls
            : cohortStudentsList.map((s) => s.rollNo)
          : [];

      if (portalRole === "mentor" && mentorCohortRolls.length === 0) {
        setFormError("No active students are currently assigned to your mentor cohort.");
        return;
      }

      setSavingLive(true);
      try {
        const creatingCustomType = typeSelect === "__custom";
        const res = await saveLiveAnnouncementRpc({
          id: editingId,
          title: title.trim(),
          bodySanitized: sanitizedHtml,
          categoryType: resolvedTypeLabel,
          badgeColor,
          priority,
          status,
          targetRole: portalRole === "mentor" ? "Students" : targetRole,
          targetDepartments: [targetDepartment || "All"],
          targetBatches: [resolvedBatchNo || "All"],
          targetYears: [targetYear || "All"],
          targetSections: [targetSection || "All"],
          recipientRolls: mentorCohortRolls,
          attachments,
          publishAt: publishAt || null,
          expiresAt: expiresAt || null,
        });
        let nextTypes = savedTypes;
        if (
          creatingCustomType &&
          resolvedTypeLabel &&
          liveCustomTypesBundle?.schemaAvailable !== false
        ) {
          const savedType = await saveLiveCustomPortalTypeRpc({
            scope: "ANNOUNCEMENT",
            typeName: resolvedTypeLabel,
            badgeColor,
          }).catch(() => null);
          if (
            savedType &&
            !savedTypes.some(
              (t) => t.type.toLowerCase() === savedType.type.toLowerCase()
            )
          ) {
            nextTypes = [...savedTypes, { type: savedType.type, color: savedType.color }];
          }
          await reloadLiveCustomTypes();
        }
        const savedTitle = title.trim();
        resetComposer(nextTypes);
        await reloadLive();
        setFeedbackMessage(
          res.status === "DRAFT"
            ? `Draft "${savedTitle}" saved in Supabase.`
            : `Announcement "${savedTitle}" published in Supabase (${res.dispatchedCount} notification(s) sent).`
        );
      } catch (err) {
        setFormError(
          err instanceof Error
            ? err.message
            : "Failed to save announcement in Supabase."
        );
      } finally {
        setSavingLive(false);
      }
      return;
    }

    try {
      let nextTypes = previewSavedTypes;
      if (
        typeSelect === "__custom" &&
        resolvedTypeLabel &&
        !previewSavedTypes.some(
          (t) => t.type.toLowerCase() === resolvedTypeLabel.toLowerCase()
        )
      ) {
        nextTypes = [...previewSavedTypes, { type: resolvedTypeLabel, color: badgeColor }];
        setPreviewSavedTypes(nextTypes);
      }
      const saved = saveAnnouncement(
        {
          id: editingId ?? undefined,
          title,
          body,
          type: resolvedTypeLabel,
          color: badgeColor,
          recipientScope,
          status,
          priority,
          targetRole: portalRole === "mentor" ? "Students" : targetRole,
          targetDepartment,
          targetBatch: resolvedBatchNo,
          targetYear,
          targetSection,
          recipientRolls: recipientScope === "Selected Cohort" ? selectedRolls : [],
          publishAt: publishAt || undefined,
          expiresAt: expiresAt || undefined,
          attachments,
        },
        actor
      );
      resetComposer(nextTypes);
      setFeedbackMessage(
        status === "DRAFT"
          ? `Draft "${saved.title}" saved successfully.`
          : `Announcement "${saved.title}" published successfully.`
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save announcement.");
    }
  };

  const handleStartEdit = (item: MentorAnnouncementItem) => {
    setFormError("");
    setFeedbackMessage("");
    setEditingId(item.id);
    setViewMode("edit");
    setTitle(item.title);
    setBody(normalizeAnnouncementContentToHtml(item.body));
    const matchesKnown = savedTypes.some((t) => t.type === item.type);
    if (matchesKnown) {
      setTypeSelect(item.type);
      setTypeCustom("");
    } else {
      setTypeSelect("__custom");
      setTypeCustom(item.type);
    }
    setBadgeColor(item.color || "#3B82F6");
    setPriority(item.priority ?? "Normal");
    setTargetRole(item.targetRole ?? "Students");
    setRecipientScope(item.recipientScope);
    setTargetDepartment(item.targetDepartment || "All");
    const itemBatch = item.targetBatch || "All";
    if (batchChoices.includes(itemBatch)) {
      setTargetBatch(itemBatch);
      setCustomBatchNo("");
    } else {
      setTargetBatch("__custom");
      setCustomBatchNo(itemBatch);
    }
    setTargetYear(item.targetYear || "All");
    setTargetSection(item.targetSection || "All");
    setSelectedRolls(
      item.recipientRolls && item.recipientRolls.length > 0
        ? item.recipientRolls
        : cohortStudentsList.map((s) => s.rollNo)
    );
    setPublishAt(item.publishAt ? item.publishAt.slice(0, 16) : "");
    setExpiresAt(item.expiresAt ? item.expiresAt.slice(0, 16) : "");
    setAttachments(item.attachments ?? []);
    topComposerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handlePublishDraft = async (item: MentorAnnouncementItem) => {
    setFormError("");
    setFeedbackMessage("");
    if (!canCompose) {
      setFormError("Publishing announcement drafts is disabled in Read-only Preview.");
      return;
    }
    if (isLiveSupabase) {
      setSavingLive(true);
      try {
        const res = await saveLiveAnnouncementRpc({
          id: item.id,
          title: item.title,
          bodySanitized: normalizeAnnouncementContentToHtml(item.body),
          categoryType: item.type || "General Notice",
          badgeColor: item.color || "#3B82F6",
          priority: item.priority ?? "Normal",
          status: "PUBLISHED",
          targetRole: portalRole === "mentor" ? "Students" : item.targetRole ?? "All",
          targetDepartments: [item.targetDepartment || "All"],
          targetBatches: [item.targetBatch || "All"],
          targetYears: [item.targetYear || "All"],
          targetSections: [item.targetSection || "All"],
          recipientRolls: item.recipientRolls ?? [],
          attachments: item.attachments ?? [],
          publishAt: item.publishAt ?? null,
          expiresAt: item.expiresAt ?? null,
        });
        await reloadLive();
        setFeedbackMessage(
          `Draft "${item.title}" published in Supabase (${res.dispatchedCount} notification(s) sent).`
        );
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Failed to publish draft in Supabase.");
      } finally {
        setSavingLive(false);
      }
      return;
    }
    try {
      const published = publishDraftAnnouncement(item.id, actor);
      setFeedbackMessage(`Draft "${published.title}" published to recipients.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to publish draft.");
    }
  };

  const previewAnnouncement: MentorAnnouncementItem = {
    id: editingId ?? "PREVIEW",
    title: title.trim() || "Untitled Announcement",
    body: body || "<p></p>",
    type: resolvedTypeLabel,
    color: badgeColor,
    recipientScope,
    attachmentsCount: attachments.length,
    createdAtLabel: publishAt ? `Scheduled · ${formatDateTime12h(publishAt)}` : "Preview · Just now",
    status: editingId ? "PUBLISHED" : "DRAFT",
    priority,
    targetRole: portalRole === "mentor" ? "Students" : targetRole,
    targetDepartment,
    targetBatch: resolvedBatchNo,
    targetYear,
    targetSection,
    recipientRolls: recipientScope === "Selected Cohort" ? selectedRolls : [],
    publishAt: publishAt || undefined,
    expiresAt: expiresAt || undefined,
    attachments,
    authorName: actor.name,
    authorRole: portalRole,
  };

  const visibleList = React.useMemo(() => {
    const portalScoped = isLiveSupabase
      ? activeSourceList
      : portalRole === "admin"
        ? activeSourceList
        : activeSourceList.filter((item) =>
            isAnnouncementVisibleToMentor(item, MOCK_MENTOR_PROFILE)
          );

    return portalScoped.filter((item) => {
      const itemStatus = item.status ?? "PUBLISHED";
      if (statusFilter !== "ALL" && itemStatus !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          item.title.toLowerCase().includes(q) ||
          item.type.toLowerCase().includes(q) ||
          (item.authorName ?? "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activeSourceList, isLiveSupabase, portalRole, searchQuery, statusFilter]);

  const canManage = (item: MentorAnnouncementItem) => {
    if (isLiveSupabase) {
      if (portalRole === "admin") return true;
      return item.authorRole === "mentor" && (!item.authorId || item.authorId === session?.userId);
    }
    return portalRole === "admin" || item.authorRole !== "admin";
  };

  const handleLiveDispatchNotifications = async (announcementId: string) => {
    const client = getSupabaseClient();
    if (!client) return;
    setFormError("");
    setFeedbackMessage("");
    setBroadcastBusyId(announcementId);
    try {
      const { error, data } = await client.functions.invoke("admin-institution-ops", {
        body: {
          operation: "PUBLISH_ANNOUNCEMENT_NOTIFICATIONS",
          announcementId,
        },
      });
      if (error) throw new Error(error.message);
      const dispatched = Number((data as { dispatchedCount?: number } | null)?.dispatchedCount ?? 0);
      setFeedbackMessage(
        `Dispatched notifications for announcement (${dispatched} recipient(s) notified).`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Failed to dispatch announcement notifications."
      );
    } finally {
      setBroadcastBusyId(null);
    }
  };

  if (isLiveSupabase && liveLoading && !liveAnnouncements) {
    return <Skeleton className="h-96 w-full rounded-2xl" />;
  }

  if (isLiveSupabase && liveError) {
    return <ErrorState message={liveError} onRetry={() => void reloadLive()} />;
  }

  return (
    <div className="space-y-6" ref={topComposerRef}>
      {!canCompose && (
        <ReadOnlyPreviewBanner moduleName="Announcements Broadcast Manager" />
      )}
      {/* Composer & Live Preview Card */}
      <Card>
        <CardHeader className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Megaphone className="h-4 w-4 text-primary" />
              {editingId ? "Edit Announcement" : "Compose Rich-Text Announcement"}
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Format notices with headings, lists, links, colours, attachments, and preview before publishing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {editingId && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => resetComposer()}
                className="gap-1.5 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Cancel Edit
              </Button>
            )}
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              <Button
                type="button"
                size="sm"
                variant={viewMode === "edit" ? "default" : "ghost"}
                onClick={() => setViewMode("edit")}
                className="h-7 gap-1.5 px-3 text-xs"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit
              </Button>
              <Button
                type="button"
                size="sm"
                variant={viewMode === "preview" ? "default" : "ghost"}
                onClick={() => setViewMode("preview")}
                className="h-7 gap-1.5 px-3 text-xs"
              >
                <Eye className="h-3.5 w-3.5" />
                Preview
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-5 pt-5">
          {feedbackMessage && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {feedbackMessage}
              </span>
              <button
                type="button"
                onClick={() => setFeedbackMessage("")}
                aria-label="Dismiss status message"
                className="rounded p-0.5 hover:bg-emerald-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {formError && (
            <div className="rounded-lg border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-700 dark:text-rose-300">
              {formError}
            </div>
          )}

          {viewMode === "preview" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
                <span className="font-medium text-foreground">
                  Live Recipient Preview — exact formatted view shown to Students & Mentors
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setViewMode("edit")}
                  className="h-7 gap-1.5 text-xs"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Return to Editing
                </Button>
              </div>
              <AnnouncementCard
                announcement={previewAnnouncement}
                isPreview
                onPreviewDoc={setPreviewDoc}
              />
            </div>
          ) : (
            <div className="space-y-4">
              {/* Row 1: Title, Type, Priority */}
              <div className="grid gap-4 md:grid-cols-12">
                <div className="space-y-1.5 md:col-span-6">
                  <Label htmlFor="ann-title">Announcement Title</Label>
                  <Input
                    id="ann-title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., CAT-II Schedule & Lab Viva Verification"
                  />
                </div>

                <div className="space-y-1.5 md:col-span-3">
                  <Label htmlFor="ann-type">Category / Type</Label>
                  <div className="flex items-center gap-1.5">
                    <select
                      id="ann-type"
                      value={typeSelect}
                      disabled={!canCompose || savingLive || deletingType}
                      onChange={(e) => handleTypeChange(e.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {savedTypes.map((t) => (
                        <option key={t.type} value={t.type}>
                          {t.type}
                        </option>
                      ))}
                      <option value="__custom">+ Create new type…</option>
                    </select>
                    {typeSelect !== "__custom" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        disabled={!canCompose || savingLive || deletingType}
                        onClick={() => void handleDeleteAnnouncementType()}
                        aria-label={`Delete announcement type ${typeSelect}`}
                        title={`Delete "${typeSelect}" type`}
                        className="h-9 w-9 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 md:col-span-3">
                  <Label htmlFor="ann-priority">Priority</Label>
                  <select
                    id="ann-priority"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as AnnouncementPriority)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="Normal">Normal</option>
                    <option value="Important">Important</option>
                    <option value="Urgent">Urgent</option>
                  </select>
                </div>
              </div>

              {typeSelect === "__custom" && (
                <div className="grid gap-3 rounded-lg border border-dashed border-border bg-muted/30 p-3 sm:grid-cols-12">
                  <div className="space-y-1 sm:col-span-8">
                    <Label htmlFor="ann-custom-type" className="text-xs">
                      Custom Announcement Type Name
                    </Label>
                    <Input
                      id="ann-custom-type"
                      value={typeCustom}
                      onChange={(e) => setTypeCustom(e.target.value)}
                      placeholder="e.g., Placement Drive"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-4">
                    <Label htmlFor="ann-custom-color" className="text-xs">
                      Badge Colour
                    </Label>
                    <div className="flex items-center gap-2">
                      <input
                        id="ann-custom-color"
                        type="color"
                        value={badgeColor}
                        onChange={(e) => setBadgeColor(e.target.value)}
                        className="h-9 w-12 cursor-pointer rounded border border-input bg-background p-0.5"
                      />
                      <span className="font-mono text-xs text-muted-foreground">{badgeColor}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Row 2: Audience Targeting */}
              <div className="grid gap-3 rounded-lg border border-border/70 bg-muted/20 p-3.5 sm:grid-cols-2 lg:grid-cols-5">
                {portalRole === "admin" ? (
                  <div className="space-y-1">
                    <Label htmlFor="ann-target-role" className="text-xs">
                      Target Audience
                    </Label>
                    <select
                      id="ann-target-role"
                      value={targetRole}
                      onChange={(e) =>
                        handleTargetRoleChange(e.target.value as AnnouncementTargetRole)
                      }
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="All">All (Students & Mentors)</option>
                      <option value="Students">Students Only</option>
                      <option value="Mentors">Mentors Only</option>
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="ann-mentor-scope" className="text-xs">
                      Target Audience
                    </Label>
                    <select
                      id="ann-mentor-scope"
                      value={recipientScope}
                      onChange={(e) =>
                        setRecipientScope(
                          e.target.value as MentorAnnouncementItem["recipientScope"]
                        )
                      }
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="All Assigned Students">All Assigned Students</option>
                      <option value="Selected Cohort">Selected Cohort</option>
                    </select>
                  </div>
                )}

                <div className="space-y-1">
                  <Label htmlFor="ann-dept" className="text-xs">
                    Department
                  </Label>
                  <select
                    id="ann-dept"
                    value={targetDepartment}
                    onChange={(e) => setTargetDepartment(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {departmentChoices.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="ann-batch" className="text-xs">
                    Batch No
                  </Label>
                  <select
                    id="ann-batch"
                    value={targetBatch}
                    onChange={(e) => {
                      setTargetBatch(e.target.value);
                      if (e.target.value !== "__custom") {
                        setCustomBatchNo("");
                      }
                    }}
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {batchChoices.map((batch) => (
                      <option key={batch} value={batch}>
                        {batch === "All" ? "All Batches" : batch}
                      </option>
                    ))}
                    <option value="__custom">+ Enter custom Batch No…</option>
                  </select>
                  {targetBatch === "__custom" && (
                    <Input
                      aria-label="Custom Batch No"
                      value={customBatchNo}
                      onChange={(e) => setCustomBatchNo(e.target.value)}
                      placeholder="e.g. 11TCS20"
                      className="mt-1.5 h-8 font-mono text-xs"
                    />
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="ann-year" className="text-xs">
                    Year
                  </Label>
                  <select
                    id="ann-year"
                    value={targetYear}
                    onChange={(e) => setTargetYear(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {YEARS.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="ann-section" className="text-xs">
                    Section
                  </Label>
                  <select
                    id="ann-section"
                    value={targetSection}
                    onChange={(e) => setTargetSection(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {SECTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {portalRole === "mentor" && recipientScope === "Selected Cohort" && (
                <div className="space-y-2 rounded-lg border border-border/70 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      Select Cohort Students ({selectedRolls.length} selected)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedRolls(
                          selectedRolls.length === cohortStudentsList.length
                            ? []
                            : cohortStudentsList.map((s) => s.rollNo)
                        )
                      }
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      {selectedRolls.length === cohortStudentsList.length
                        ? "Clear all"
                        : "Select all"}
                    </button>
                  </div>
                  {cohortStudentsList.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No active assigned students found in your cohort.
                    </p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      {cohortStudentsList.map((stu) => {
                        const checked = selectedRolls.includes(stu.rollNo);
                        return (
                          <label
                            key={stu.id}
                            className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5 text-xs hover:bg-muted/40"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRoll(stu.rollNo)}
                              className="h-3.5 w-3.5 accent-primary"
                            />
                            <span className="truncate font-medium">{stu.rollNo}</span>
                            <span className="truncate text-muted-foreground">{stu.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Row 3: Rich Text Content */}
              <div className="space-y-1.5">
                <Label>Announcement Content (Rich Text)</Label>
                <RichTextEditor
                  value={body}
                  onChange={setBody}
                  placeholder="Write formatted announcement content with headings, bold text, lists, links, or embedded images..."
                />
              </div>

              {/* Row 4: Publish / Expiry & Attachments (Files + Google Drive Links) */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ann-publish-at" className="text-xs">
                    Publish Date & Time (Optional)
                  </Label>
                  <Input
                    id="ann-publish-at"
                    type="datetime-local"
                    value={publishAt}
                    onChange={(e) => setPublishAt(e.target.value)}
                    className="text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-expires-at" className="text-xs">
                    Expiry Date & Time (Optional)
                  </Label>
                  <Input
                    id="ann-expires-at"
                    type="datetime-local"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="text-xs"
                  />
                </div>
              </div>

              <div className="grid gap-4 rounded-lg border border-border/70 bg-muted/20 p-3.5 md:grid-cols-12">
                <div className="space-y-1.5 md:col-span-5">
                  <Label htmlFor="ann-attachments" className="text-xs">
                    {isLiveSupabase
                      ? "Upload Image / PDF from Computer (max 5 MB each)"
                      : "Upload File Attachments (max 5 MB each)"}
                  </Label>
                  <Input
                    id="ann-attachments"
                    type="file"
                    multiple
                    disabled={!canCompose || uploadingAttachment}
                    accept={
                      isLiveSupabase
                        ? ".png,.jpg,.jpeg,.webp,.gif,.pdf"
                        : ".png,.jpg,.jpeg,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
                    }
                    onChange={handleFileUpload}
                    className="text-xs"
                  />
                  {uploadingAttachment && (
                    <p className="text-[11px] text-muted-foreground">
                      Uploading file to private Storage...
                    </p>
                  )}
                </div>

                <div className="space-y-1.5 md:col-span-7">
                  <Label htmlFor="ann-drive-url" className="flex items-center gap-1.5 text-xs">
                    <Link2 className="h-3.5 w-3.5 text-primary" />
                    Attach Google Drive / Docs Link (Previewed in portal)
                  </Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="ann-drive-url"
                      value={driveLinkUrl}
                      onChange={(e) => setDriveLinkUrl(e.target.value)}
                      placeholder="https://drive.google.com/file/d/..."
                      className="flex-1 text-xs"
                    />
                    <Input
                      aria-label="Google Drive attachment label"
                      value={driveLinkLabel}
                      onChange={(e) => setDriveLinkLabel(e.target.value)}
                      placeholder="Label (optional)"
                      className="sm:w-40 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!canCompose}
                      onClick={handleAddDriveLink}
                      className="shrink-0 gap-1 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Drive Link
                    </Button>
                  </div>
                </div>
              </div>

              {attachments.length > 0 && (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Paperclip className="h-3.5 w-3.5" />
                    Attached Files ({attachments.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((att) => (
                      <div key={att.id ?? att.name} className="inline-flex items-center gap-1">
                        <DocumentInlineDownloadTrigger
                          doc={toViewableAnnouncementAttachment(
                            att,
                            "Announcement Attachment"
                          )}
                          onPreview={setPreviewDoc}
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={!canCompose}
                          onClick={() => {
                            if (isLiveSupabase && att.storagePath && !editingId) {
                              void removePrivateStorageFile("sgi-attachments", att.storagePath);
                            }
                            setAttachments((prev) =>
                              prev.filter((item) => (item.id ?? item.name) !== (att.id ?? att.name))
                            );
                          }}
                          title={`Remove ${att.name}`}
                          className="h-6 w-6 text-muted-foreground hover:text-rose-600"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Submit bar */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-4">
            {viewMode === "edit" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setViewMode("preview")}
                className="gap-1.5 text-xs"
              >
                <Eye className="h-3.5 w-3.5" />
                Live Preview
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canCompose || savingLive}
              onClick={() => void handleSave("DRAFT")}
              className="gap-1.5 text-xs"
            >
              <Save className="h-3.5 w-3.5" />
              {savingLive ? "Saving..." : "Save Draft"}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canCompose || savingLive}
              onClick={() => void handleSave("PUBLISHED")}
              className="gap-1.5 text-xs"
            >
              <Send className="h-3.5 w-3.5" />
              {savingLive
                ? "Publishing..."
                : editingId
                  ? "Update & Publish"
                  : "Publish Announcement"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Announcements Feed */}
      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" />
            <CardTitle className="text-base">
              {portalRole === "admin"
                ? `Institutional & Department Notices (${visibleList.length})`
                : `Announcements Feed (${visibleList.length})`}
            </CardTitle>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/30 p-0.5">
              {(["ALL", "PUBLISHED", "DRAFT"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    statusFilter === status
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {status === "ALL" ? "All" : status === "PUBLISHED" ? "Published" : "Drafts"}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title or type..."
                className="h-8 pl-8 text-xs"
              />
            </div>

            {isLiveSupabase && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void reloadLive()}
                className="h-8 text-xs"
              >
                Refresh
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {visibleList.length === 0 ? (
            <EmptyState
              icon={Megaphone}
              title="No matching announcements"
              description="Create a new announcement above or switch filters to view drafts and published notices."
            />
          ) : (
            visibleList.map((item) => {
              const manageable = canManage(item) && canCompose;
              return (
                <div key={item.id} className="space-y-2">
                  <AnnouncementCard
                    announcement={item}
                    showStatus
                    onPreviewDoc={setPreviewDoc}
                    onEdit={manageable ? handleStartEdit : undefined}
                    onDelete={manageable ? setConfirmDelete : undefined}
                    onPublishDraft={manageable ? (ann) => void handlePublishDraft(ann) : undefined}
                  />
                  {isLiveSupabase &&
                    portalRole === "admin" &&
                    (item.status ?? "PUBLISHED") === "PUBLISHED" && (
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={broadcastBusyId === item.id}
                          onClick={() => void handleLiveDispatchNotifications(item.id)}
                          className="h-7 gap-1.5 text-[11px]"
                        >
                          <Send className="h-3 w-3" />
                          {broadcastBusyId === item.id
                            ? "Dispatching Notifications..."
                            : "Dispatch In-App / Push Notifications"}
                        </Button>
                      </div>
                    )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <DocumentPreviewModal doc={previewDoc} onClose={() => setPreviewDoc(null)} />

      <Dialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
        title="Delete Announcement"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmDelete(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={savingLive}
              onClick={async () => {
                if (confirmDelete && canCompose) {
                  if (isLiveSupabase) {
                    setSavingLive(true);
                    try {
                      await deleteLiveAnnouncementRpc(confirmDelete.id);
                      if (editingId === confirmDelete.id) {
                        resetComposer();
                      }
                      await reloadLive();
                      setFeedbackMessage(`Deleted "${confirmDelete.title}" from Supabase.`);
                    } catch (err) {
                      setFormError(
                        err instanceof Error ? err.message : "Unable to delete announcement in Supabase."
                      );
                    } finally {
                      setSavingLive(false);
                    }
                  } else {
                    try {
                      deleteAnnouncement(confirmDelete.id, actor);
                      if (editingId === confirmDelete.id) {
                        resetComposer();
                      }
                      setFeedbackMessage(`Deleted "${confirmDelete.title}".`);
                    } catch (err) {
                      setFormError(
                        err instanceof Error ? err.message : "Unable to delete announcement."
                      );
                    }
                  }
                }
                setConfirmDelete(null);
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-xs text-muted-foreground">
          Are you sure you want to delete{" "}
          <strong className="text-foreground">{confirmDelete?.title}</strong>? This action removes it
          from all recipient feeds.
        </p>
      </Dialog>
    </div>
  );
}
