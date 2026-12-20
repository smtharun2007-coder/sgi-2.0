import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MOCK_MENTOR_PROFILE } from "@/services/mockRoleDatabase";
import {
  getResolvedStudentProfile,
  getStudentMedia,
  MOCK_PROFILE,
  saveStudentMedia,
} from "@/services/mockStudentDatabase";
import {
  resolvePrivateStorageImageUrl,
  uploadPrivateStorageFile,
} from "@/services/supabaseStorage";
import type { MockUserSession } from "@/types/sgi";

export interface ResolvedDashboardStudentMedia {
  id: string;
  name: string;
  rollNo: string;
  regNo: string;
  department: string;
  programme: string;
  classSection: string;
  batchNo: string;
  academicYears: string;
  currentAcademicYear: string;
  currentSemester: number;
  dob: string;
  fatherName: string;
  motherName: string;
  email: string;
  phone: string;
  leapTier: string;
  photoUrl: string | null;
  signatureUrl: string | null;
  signatureName: string;
  photoError: string | null;
  signatureError: string | null;
}

export interface ResolvedMentorCard {
  id: string;
  mentorId: string;
  mentorCode: string;
  name: string;
  department: string;
  batchNo: string;
  email: string;
  phone: string;
  photoUrl: string | null;
  photoError: string | null;
  loadError: string | null;
}

export interface StudentAndMentorIdentityResult {
  source: "supabase" | "mock";
  student: ResolvedDashboardStudentMedia;
  mentor: ResolvedMentorCard | null;
  profileLoadError: string | null;
}

const STUDENT_SELF_PROFILE_COLUMNS =
  "id, role, identifier, roll_no, reg_no, name, email, phone, department, programme, year_label, section, class_section, batch_no, academic_years, current_semester, dob, father_name, mother_name, assigned_mentor_id, assigned_mentor_code, avatar_url, signature_path";

export interface BatchSemesterRow {
  semester_no: number | string;
  academic_year_label?: string | null;
  batch_no?: string | null;
  department?: string | null;
  status?: string | null;
}

export function pickActiveBatchSemesterRow(
  rows: BatchSemesterRow[],
  batchNo: string,
  department?: string | null
): { semesterNo: number; academicYearLabel: string } | null {
  const normBatch = batchNo.trim().toUpperCase();
  if (!normBatch) return null;
  const normDept = String(department ?? "").trim().toUpperCase();

  const openMatches = rows
    .filter(
      (r) =>
        String(r.status ?? "").trim().toUpperCase() === "OPEN" &&
        String(r.batch_no ?? "").trim().toUpperCase() === normBatch &&
        Number.isFinite(Number(r.semester_no))
    )
    .sort((a, b) => Number(b.semester_no) - Number(a.semester_no));

  if (openMatches.length === 0) return null;
  const deptPreferred = normDept
    ? openMatches.find(
        (r) => String(r.department ?? "").trim().toUpperCase() === normDept
      )
    : undefined;
  const winner = deptPreferred ?? openMatches[0];
  return {
    semesterNo: Number(winner.semester_no),
    academicYearLabel: String(winner.academic_year_label ?? "").trim(),
  };
}

export async function resolveActiveBatchSemester(
  client: SupabaseClient,
  params: {
    batchNo: string;
    department?: string | null;
    fallbackSemester: number;
    fallbackAcademicYear: string;
  }
): Promise<{
  semesterNo: number;
  academicYearLabel: string;
  fromOpenSemester: boolean;
}> {
  const cleanBatch = params.batchNo.trim();
  if (!cleanBatch) {
    return {
      semesterNo: params.fallbackSemester,
      academicYearLabel: params.fallbackAcademicYear,
      fromOpenSemester: false,
    };
  }
  try {
    const { data, error } = await client
      .from("semesters")
      .select("semester_no, academic_year_label, batch_no, department, status")
      .eq("status", "OPEN")
      .order("semester_no", { ascending: false });
    if (!error && Array.isArray(data)) {
      const picked = pickActiveBatchSemesterRow(
        data as BatchSemesterRow[],
        cleanBatch,
        params.department
      );
      if (picked) {
        return {
          semesterNo: picked.semesterNo,
          academicYearLabel: picked.academicYearLabel || params.fallbackAcademicYear,
          fromOpenSemester: true,
        };
      }
    }
  } catch {
    // Non-fatal fallback for mocked tests or transient schema unavailability
  }
  return {
    semesterNo: params.fallbackSemester,
    academicYearLabel: params.fallbackAcademicYear,
    fromOpenSemester: false,
  };
}

export async function fetchLiveStudentAndMentorIdentity(
  session: MockUserSession | null | undefined
): Promise<StudentAndMentorIdentityResult> {
  const client =
    session?.authMode === "supabase" && isSupabaseConfigured()
      ? getSupabaseClient()
      : null;

  if (client && session?.userId) {
    const { data: profileRow, error: profileErr } = await client
      .from("profiles")
      .select(STUDENT_SELF_PROFILE_COLUMNS)
      .eq("id", session.userId)
      .single();

    if (profileErr || !profileRow) {
      return {
        source: "supabase",
        profileLoadError:
          profileErr?.message ??
          "Unable to load student profile record from Supabase.",
        student: {
          id: session.userId,
          name: session.name,
          rollNo: session.identifier,
          regNo: "Unavailable",
          department: session.department,
          programme: "B.E. / B.Tech",
          classSection: "A",
          batchNo: session.batch,
          academicYears: "",
          currentAcademicYear: "",
          currentSemester: 5,
          dob: "",
          fatherName: "",
          motherName: "",
          email: session.email ?? "",
          phone: "",
          leapTier: "",
          photoUrl: null,
          signatureUrl: null,
          signatureName: "Unavailable",
          photoError: profileErr?.message ?? "Student profile unavailable.",
          signatureError: profileErr?.message ?? "Signature unavailable.",
        },
        mentor: session.mentorCode
          ? {
              id: "",
              mentorId: session.mentorCode,
              mentorCode: session.mentorCode,
              name: session.mentorName ?? "",
              department: session.department,
              batchNo: session.batch,
              email: "",
              phone: "",
              photoUrl: null,
              photoError: null,
              loadError: profileErr?.message ?? null,
            }
          : null,
      };
    }

    const row = profileRow as Record<string, any>;
    const batchNoStr = String(row.batch_no ?? session.batch ?? "");
    const deptStr = String(row.department ?? session.department ?? "");
    const fallbackSem = Number(row.current_semester ?? 5) || 5;
    const fallbackYear = String(row.year_label ?? "");

    const [photoRes, sigRes, mentorRpcRes, activeBatchSem, leapTierRes] = await Promise.all([
      resolvePrivateStorageImageUrl("sgi-avatars", row.avatar_url),
      resolvePrivateStorageImageUrl("sgi-avatars", row.signature_path),
      client.rpc("get_my_assigned_mentor_card"),
      resolveActiveBatchSemester(client, {
        batchNo: batchNoStr,
        department: deptStr,
        fallbackSemester: fallbackSem,
        fallbackAcademicYear: fallbackYear,
      }),
      Promise.resolve(
        client.from("profiles").select("leap_tier").eq("id", session.userId).maybeSingle()
      ).catch(() => ({ data: null, error: null })),
    ]);

    const resolvedLeapTier =
      !leapTierRes.error &&
      leapTierRes.data &&
      typeof (leapTierRes.data as Record<string, unknown>).leap_tier === "string"
        ? String((leapTierRes.data as Record<string, unknown>).leap_tier)
        : "";

    let mentorCard: ResolvedMentorCard | null = null;
    if (mentorRpcRes.error) {
      const codeFallback =
        typeof row.assigned_mentor_code === "string" && row.assigned_mentor_code.trim()
          ? row.assigned_mentor_code.trim()
          : session.mentorCode ?? "";
      mentorCard =
        row.assigned_mentor_id || codeFallback
          ? {
              id: String(row.assigned_mentor_id ?? ""),
              mentorId: codeFallback,
              mentorCode: codeFallback,
              name: session.mentorName ?? "",
              department: String(row.department ?? session.department ?? ""),
              batchNo: String(row.batch_no ?? session.batch ?? ""),
              email: "",
              phone: "",
              photoUrl: null,
              photoError: null,
              loadError: mentorRpcRes.error.message,
            }
          : null;
    } else if (mentorRpcRes.data && typeof mentorRpcRes.data === "object") {
      const m = mentorRpcRes.data as Record<string, any>;
      if (m.found) {
        const mentorPhotoRes = await resolvePrivateStorageImageUrl(
          "sgi-avatars",
          typeof m.avatar_url === "string" ? m.avatar_url : null
        );
        mentorCard = {
          id: String(m.id ?? ""),
          mentorId: String(m.mentor_id ?? m.mentor_code ?? ""),
          mentorCode: String(m.mentor_code ?? m.mentor_id ?? ""),
          name: String(m.name ?? ""),
          department: String(m.department ?? ""),
          batchNo: String(m.batch_no ?? ""),
          email: String(m.email ?? ""),
          phone: String(m.phone ?? ""),
          photoUrl: mentorPhotoRes.url,
          photoError: mentorPhotoRes.error,
          loadError: null,
        };
      } else {
        const fallbackCode = String(m.mentor_code ?? row.assigned_mentor_code ?? "");
        mentorCard = fallbackCode
          ? {
              id: String(row.assigned_mentor_id ?? ""),
              mentorId: fallbackCode,
              mentorCode: fallbackCode,
              name: session.mentorName ?? "",
              department: String(row.department ?? ""),
              batchNo: String(row.batch_no ?? ""),
              email: "",
              phone: "",
              photoUrl: null,
              photoError: null,
              loadError:
                m.reason === "MENTOR_UNAVAILABLE"
                  ? "Assigned mentor record or photo is currently unavailable."
                  : null,
            }
          : null;
      }
    }

    const sigPath = typeof row.signature_path === "string" ? row.signature_path.trim() : "";
    const sigBaseName = sigPath ? sigPath.split("/").pop() ?? sigPath : "No signature uploaded yet";

    return {
      source: "supabase",
      profileLoadError: null,
      student: {
        id: String(row.id ?? session.userId),
        name: String(row.name ?? session.name),
        rollNo: String(row.roll_no ?? row.identifier ?? session.identifier),
        regNo: String(row.reg_no ?? "Not assigned"),
        department: String(row.department ?? session.department),
        programme: String(row.programme ?? "B.E. / B.Tech"),
        classSection: String(row.class_section ?? row.section ?? "A"),
        batchNo: batchNoStr,
        academicYears: String(row.academic_years ?? ""),
        currentAcademicYear: activeBatchSem.fromOpenSemester
          ? activeBatchSem.academicYearLabel || fallbackYear
          : fallbackYear,
        currentSemester: activeBatchSem.semesterNo,
        dob: String(row.dob ?? ""),
        fatherName: String(row.father_name ?? ""),
        motherName: String(row.mother_name ?? ""),
        email: String(row.email ?? session.email ?? ""),
        phone: String(row.phone ?? ""),
        leapTier: resolvedLeapTier,
        photoUrl: photoRes.url,
        signatureUrl: sigRes.url,
        signatureName: sigBaseName,
        photoError: photoRes.error,
        signatureError: sigRes.error,
      },
      mentor: mentorCard,
    };
  }

  // Mock preview mode fallback (zero hardcoded stock photos)
  const resolvedRoll = session?.role === "student" ? session.identifier : MOCK_PROFILE.rollNo;
  const resolved = getResolvedStudentProfile({
    name: session?.role === "student" ? session.name : undefined,
    rollNo: resolvedRoll,
  });
  const storedMedia = getStudentMedia(resolved.rollNo);

  return {
    source: "mock",
    profileLoadError: null,
    student: {
      id: resolved.id,
      name: resolved.name,
      rollNo: resolved.rollNo,
      regNo: resolved.regNo,
      department: resolved.department,
      programme: resolved.programme,
      classSection: resolved.classSection,
      batchNo: resolved.batchNo,
      academicYears: resolved.academicYears,
      currentAcademicYear: resolved.currentAcademicYear,
      currentSemester: resolved.currentSemester,
      dob: resolved.dob,
      fatherName: resolved.fatherName,
      motherName: resolved.motherName,
      email: resolved.email,
      phone: resolved.phone,
      leapTier: resolved.leapTier,
      photoUrl: resolved.photoUrl,
      signatureUrl: resolved.signatureUrl,
      signatureName:
        storedMedia.signatureName ??
        (resolved.signatureUrl ? "Uploaded student signature" : "No signature uploaded yet"),
      photoError: null,
      signatureError: null,
    },
    mentor:
      resolved.mentorName || resolved.mentorId
        ? {
            id: MOCK_MENTOR_PROFILE.id,
            mentorId: resolved.mentorId || MOCK_MENTOR_PROFILE.mentorId,
            mentorCode: resolved.mentorId || MOCK_MENTOR_PROFILE.mentorId,
            name: resolved.mentorName || MOCK_MENTOR_PROFILE.name,
            department: MOCK_MENTOR_PROFILE.department,
            batchNo: MOCK_MENTOR_PROFILE.batchNo,
            email: resolved.mentorEmail || MOCK_MENTOR_PROFILE.email,
            phone: MOCK_MENTOR_PROFILE.phone,
            photoUrl: resolved.mentorPhotoUrl?.trim() || MOCK_MENTOR_PROFILE.photoUrl?.trim() || null,
            photoError: null,
            loadError: null,
          }
        : null,
  };
}

export async function persistStudentPhotoUpload(params: {
  session: MockUserSession | null | undefined;
  rollNo: string;
  file: File;
}): Promise<{ previewUrl: string; storedPath: string | null; persistedInSupabase: boolean }> {
  const { session, rollNo, file } = params;
  const client =
    session?.authMode === "supabase" && isSupabaseConfigured() && session.userId
      ? getSupabaseClient()
      : null;

  if (client && session?.userId) {
    const uploaded = await uploadPrivateStorageFile({
      file,
      bucket: "sgi-avatars",
      folderPrefix: session.userId,
      ownerIdentifier: rollNo,
      fileCategory: "profile-photo",
      maxBytes: 2 * 1024 * 1024,
    });
    if (!uploaded.storedInSupabase) {
      throw new Error("Unable to upload profile photograph to private Supabase Storage bucket (sgi-avatars).");
    }
    const { error: updateErr } = await client
      .from("profiles")
      .update({
        avatar_url: uploaded.storagePath,
        updated_at: new Date().toISOString(),
      })
      .eq("id", session.userId);
    if (updateErr) {
      throw new Error(updateErr.message);
    }
    return {
      previewUrl: uploaded.previewUrl,
      storedPath: uploaded.storagePath,
      persistedInSupabase: true,
    };
  }

  const uploaded = await uploadPrivateStorageFile({
    file,
    bucket: "sgi-avatars",
    folderPrefix: rollNo,
    ownerIdentifier: rollNo,
    fileCategory: "profile-photo",
    maxBytes: 2 * 1024 * 1024,
  });
  saveStudentMedia(rollNo, { photoUrl: uploaded.previewUrl });
  return {
    previewUrl: uploaded.previewUrl,
    storedPath: null,
    persistedInSupabase: false,
  };
}

export async function persistStudentSignatureUpload(params: {
  session: MockUserSession | null | undefined;
  rollNo: string;
  file: File;
}): Promise<{
  previewUrl: string;
  displayName: string;
  storedPath: string | null;
  persistedInSupabase: boolean;
}> {
  const { session, rollNo, file } = params;
  const displayName = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  const client =
    session?.authMode === "supabase" && isSupabaseConfigured() && session.userId
      ? getSupabaseClient()
      : null;

  if (client && session?.userId) {
    // 0009 trigger enforces `^<uuid>/signatures/[A-Za-z0-9._/-]+$` inside private sgi-avatars bucket
    const uploaded = await uploadPrivateStorageFile({
      file,
      bucket: "sgi-avatars",
      folderPrefix: `${session.userId}/signatures`,
      ownerIdentifier: rollNo,
      fileCategory: "signature",
      maxBytes: 1 * 1024 * 1024,
    });
    if (!uploaded.storedInSupabase) {
      throw new Error("Unable to upload student signature to private Supabase Storage bucket (sgi-avatars).");
    }
    const { error: updateErr } = await client
      .from("profiles")
      .update({
        signature_path: uploaded.storagePath,
        updated_at: new Date().toISOString(),
      })
      .eq("id", session.userId);
    if (updateErr) {
      throw new Error(updateErr.message);
    }
    return {
      previewUrl: uploaded.previewUrl,
      displayName,
      storedPath: uploaded.storagePath,
      persistedInSupabase: true,
    };
  }

  const uploaded = await uploadPrivateStorageFile({
    file,
    bucket: "sgi-avatars",
    folderPrefix: `${rollNo}/signatures`,
    ownerIdentifier: rollNo,
    fileCategory: "signature",
    maxBytes: 1 * 1024 * 1024,
  });
  saveStudentMedia(rollNo, {
    signatureUrl: uploaded.previewUrl,
    signatureName: displayName,
  });
  return {
    previewUrl: uploaded.previewUrl,
    displayName,
    storedPath: null,
    persistedInSupabase: false,
  };
}

export async function persistStudentProfileContact(params: {
  session: MockUserSession | null | undefined;
  name: string;
  phone: string;
}): Promise<{ persistedInSupabase: boolean }> {
  const { session, name, phone } = params;
  const client =
    session?.authMode === "supabase" && isSupabaseConfigured() && session.userId
      ? getSupabaseClient()
      : null;

  if (client && session?.userId) {
    const { error } = await client
      .from("profiles")
      .update({
        name: name.trim(),
        phone: phone.trim(),
        profile_completed: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", session.userId);
    if (error) {
      throw new Error(error.message);
    }
    return { persistedInSupabase: true };
  }

  return { persistedInSupabase: false };
}
