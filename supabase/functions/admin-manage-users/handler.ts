import {
  cleanHeaderText,
  createReqJsonResponder,
  guardInteractiveOrigin,
  requireActiveAdmin,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

const VALID_ROLES = new Set(["student", "mentor", "admin"]);
const VALID_STATUSES = new Set(["Active", "Inactive", "Suspended"]);
const PROTECTED_UPDATE_FIELDS = new Set([
  "id",
  "role",
  "account_status",
  "identifier",
  "roll_no",
  "mentor_code",
  "created_at",
]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ASCII_IDENTIFIER_RE = /^[!-~]{1,254}$/;

function sanitizeSafeRollbackLogText(raw: unknown): string {
  const cleaned = cleanHeaderText(raw)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\b/g, "[REDACTED_JWT]")
    .replace(/\b(sb_(?:secret|publishable)_[A-Za-z0-9_-]+)\b/gi, "[REDACTED_KEY]")
    .replace(
      /\b(access_token|refresh_token|service_role_key|apikey|password|token|secret)\s*([:=])\s*\S+/gi,
      "$1$2[REDACTED]"
    );
  if (!cleaned) return "Unknown error.";
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

async function resolveActiveMentor(
  adminClient: SupabaseAdminLike,
  mentorCode: string
): Promise<{ id: string; mentor_code: string } | null> {
  const cleanCode = String(mentorCode || "").trim();
  if (!cleanCode) return null;

  const { data: mentor, error } = await adminClient
    .from("profiles")
    .select("id, mentor_code, role, account_status")
    .eq("mentor_code", cleanCode)
    .eq("role", "mentor")
    .eq("account_status", "Active")
    .single();

  if (error || !mentor || mentor.role !== "mentor" || mentor.account_status !== "Active") {
    return null;
  }
  return { id: mentor.id, mentor_code: mentor.mentor_code };
}

export async function handleAdminManageUsers(
  req: Request,
  adminClient: SupabaseAdminLike,
  deps?: { allowedOrigins?: string }
): Promise<Response> {
  const allowedOriginsRaw = deps?.allowedOrigins;
  const originGuard = guardInteractiveOrigin(req, allowedOriginsRaw);
  if (originGuard) return originGuard;
  const jsonResponse = createReqJsonResponder(req, allowedOriginsRaw);

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405);
  }

  try {
    const auth = await requireActiveAdmin(req, adminClient, allowedOriginsRaw);
    if (!auth.ok) return auth.response;
    const callerProfile = auth.profile;

    let body: {
      action?: string;
      payload?: Record<string, any>;
      reason?: string;
    };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    const action = body?.action;
    const payload = body?.payload ?? {};
    const reason = body?.reason ? cleanHeaderText(body.reason) : undefined;

    if (action === "CREATE_USER") {
      const email = cleanHeaderText(payload.email).toLowerCase();
      const password = String(payload.password ?? "");
      const role = cleanHeaderText(payload.role);
      const identifier = cleanHeaderText(payload.identifier);
      const name = cleanHeaderText(payload.name);
      const department = cleanHeaderText(payload.department);
      const batchNo = role === "admin" ? "All" : cleanHeaderText(payload.batch_no) || "All";
      const yearLabel =
        role === "student" ? cleanHeaderText(payload.year_label) || "III Year" : "All";
      const section = role === "student" ? cleanHeaderText(payload.section) || "A" : "All";
      const phone = cleanHeaderText(payload.phone);
      const regNo = payload.reg_no ? cleanHeaderText(payload.reg_no) : null;
      const requestedMentorCode = cleanHeaderText(payload.assigned_mentor_code);
      const currentSemester =
        payload.current_semester !== undefined && payload.current_semester !== null
          ? Number(payload.current_semester)
          : 1;

      if (!email || !EMAIL_RE.test(email)) {
        return jsonResponse({ error: "Valid email address is required." }, 400);
      }
      if (password.length < 8 || password.length > 128) {
        return jsonResponse(
          { error: "Initial password must be between 8 and 128 characters." },
          400
        );
      }
      if (!VALID_ROLES.has(role)) {
        return jsonResponse({ error: "Role must be student, mentor, or admin." }, 400);
      }
      if (!identifier || !name || !department) {
        return jsonResponse({ error: "identifier, name, and department are required." }, 400);
      }
      if (!ASCII_IDENTIFIER_RE.test(identifier) || identifier.includes("%")) {
        return jsonResponse(
          { error: "identifier must use 1–254 non-space ASCII characters without '%'." },
          400
        );
      }
      if (!Number.isInteger(currentSemester) || currentSemester < 1 || currentSemester > 8) {
        return jsonResponse({ error: "current_semester must be between 1 and 8." }, 400);
      }

      let resolvedMentor: { id: string; mentor_code: string } | null = null;
      if (role === "student" && requestedMentorCode) {
        resolvedMentor = await resolveActiveMentor(adminClient, requestedMentorCode);
        if (!resolvedMentor) {
          return jsonResponse(
            { error: `Invalid or inactive mentor code "${requestedMentorCode}".` },
            400
          );
        }
      }

      const authAdmin = adminClient.auth?.admin;
      if (!authAdmin || typeof authAdmin.createUser !== "function") {
        return jsonResponse({ error: "Supabase Auth admin client unavailable." }, 500);
      }

      const { data: createdAuth, error: createErr } = await authAdmin.createUser({
        email,
        password,
        email_confirm: true,
        ban_duration: "none",
        user_metadata: { name, role, identifier },
      });
      if (createErr || !createdAuth.user) {
        return jsonResponse(
          { error: createErr?.message ?? "Unable to create Auth user." },
          400
        );
      }

      const { data: insertedProfile, error: profErr } = await adminClient
        .from("profiles")
        .insert({
          id: createdAuth.user.id,
          role,
          identifier,
          roll_no: role === "student" ? identifier : null,
          reg_no: role === "student" ? regNo : null,
          mentor_code: role === "mentor" ? identifier : null,
          name,
          email,
          phone,
          department,
          batch_no: batchNo,
          year_label: yearLabel,
          section,
          current_semester: currentSemester,
          assigned_mentor_id: role === "student" ? resolvedMentor?.id ?? null : null,
          assigned_mentor_code: role === "student" ? resolvedMentor?.mentor_code ?? null : null,
          account_status: "Active",
        })
        .select()
        .single();

      if (profErr || !insertedProfile) {
        const { error: rollbackErr } = await authAdmin.deleteUser(createdAuth.user.id);
        return jsonResponse(
          {
            error: (profErr as { message?: string } | null)?.message ?? "Profile creation failed.",
            authRollbackCleaned: !rollbackErr,
          },
          rollbackErr ? 500 : 400
        );
      }

      const { error: auditErr } = await adminClient.from("audit_logs").insert({
        action: "USER_CREATED",
        entity_type: "profile",
        entity_id: insertedProfile.identifier,
        actor_id: callerProfile.id,
        actor_identifier: callerProfile.identifier,
        actor_role: "admin",
        updated_value: {
          role: insertedProfile.role,
          identifier: insertedProfile.identifier,
          department: insertedProfile.department,
          batch_no: insertedProfile.batch_no,
          assigned_mentor_code: insertedProfile.assigned_mentor_code,
        },
        reason: reason ?? "Provisioned account from Admin Console",
      });
      if (auditErr) {
        return jsonResponse(
          { error: (auditErr as { message?: string }).message ?? "User created, but audit log failed.", user: insertedProfile },
          500
        );
      }

      return jsonResponse({ user: insertedProfile });
    }

    if (action === "UPDATE_USER") {
      const targetId = cleanHeaderText(payload.targetId ?? payload.id);
      if (!targetId) {
        return jsonResponse({ error: "targetId is required for UPDATE_USER." }, 400);
      }

      const { data: prev, error: prevErr } = await adminClient
        .from("profiles")
        .select("*")
        .eq("id", targetId)
        .single();

      if (prevErr || !prev) {
        return jsonResponse({ error: "Target user profile not found." }, 404);
      }

      for (const key of Object.keys(payload)) {
        if (PROTECTED_UPDATE_FIELDS.has(key) && payload[key] !== undefined && payload[key] !== prev[key]) {
          return jsonResponse(
            {
              error: `Protected field "${key}" cannot be modified via UPDATE_USER.`,
            },
            400
          );
        }
      }

      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };

      if (payload.name !== undefined) {
        const cleanName = cleanHeaderText(payload.name);
        if (!cleanName) return jsonResponse({ error: "Name cannot be empty." }, 400);
        updates.name = cleanName;
      }
      if (payload.department !== undefined) {
        const cleanDept = cleanHeaderText(payload.department);
        if (!cleanDept) return jsonResponse({ error: "Department cannot be empty." }, 400);
        updates.department = cleanDept;
      }
      if (payload.phone !== undefined) updates.phone = cleanHeaderText(payload.phone);
      if (payload.year_label !== undefined) updates.year_label = cleanHeaderText(payload.year_label);
      if (payload.section !== undefined) updates.section = cleanHeaderText(payload.section);
      if (payload.batch_no !== undefined) updates.batch_no = cleanHeaderText(payload.batch_no);
      if (payload.reg_no !== undefined) {
        updates.reg_no = payload.reg_no ? cleanHeaderText(payload.reg_no) : null;
      }
      if (payload.profile_completed !== undefined) {
        updates.profile_completed = Boolean(payload.profile_completed);
      }
      if (payload.current_semester !== undefined) {
        const sem = Number(payload.current_semester);
        if (!Number.isInteger(sem) || sem < 1 || sem > 8) {
          return jsonResponse({ error: "current_semester must be between 1 and 8." }, 400);
        }
        updates.current_semester = sem;
      }

      if (payload.assigned_mentor_code !== undefined) {
        const mentorCodeInput = cleanHeaderText(payload.assigned_mentor_code);
        if (!mentorCodeInput) {
          updates.assigned_mentor_id = null;
          updates.assigned_mentor_code = null;
        } else {
          const mentor = await resolveActiveMentor(adminClient, mentorCodeInput);
          if (!mentor) {
            return jsonResponse(
              { error: `Invalid or inactive mentor code "${mentorCodeInput}".` },
              400
            );
          }
          updates.assigned_mentor_id = mentor.id;
          updates.assigned_mentor_code = mentor.mentor_code;
        }
      }

      const { data: updated, error: updErr } = await adminClient
        .from("profiles")
        .update(updates)
        .eq("id", targetId)
        .select()
        .single();

      if (updErr || !updated) {
        return jsonResponse(
          { error: (updErr as { message?: string } | null)?.message ?? "Unable to update user." },
          400
        );
      }

      const { error: auditErr } = await adminClient.from("audit_logs").insert({
        action: "USER_UPDATED",
        entity_type: "profile",
        entity_id: updated.identifier,
        actor_id: callerProfile.id,
        actor_identifier: callerProfile.identifier,
        actor_role: "admin",
        previous_value: {
          name: prev.name,
          department: prev.department,
          batch_no: prev.batch_no,
          year_label: prev.year_label,
          section: prev.section,
          current_semester: prev.current_semester,
          assigned_mentor_code: prev.assigned_mentor_code,
        },
        updated_value: {
          name: updated.name,
          department: updated.department,
          batch_no: updated.batch_no,
          year_label: updated.year_label,
          section: updated.section,
          current_semester: updated.current_semester,
          assigned_mentor_code: updated.assigned_mentor_code,
        },
        reason: reason ?? "Profile details updated by Admin",
      });
      if (auditErr) {
        return jsonResponse(
          { error: (auditErr as { message?: string }).message ?? "User updated, but audit log failed.", user: updated },
          500
        );
      }

      return jsonResponse({ user: updated });
    }

    if (action === "SET_STATUS") {
      const targetId = cleanHeaderText(payload.targetId);
      const accountStatus = cleanHeaderText(payload.account_status);
      if (!targetId || !VALID_STATUSES.has(accountStatus)) {
        return jsonResponse(
          { error: "Valid targetId and account_status (Active, Inactive, Suspended) required." },
          400
        );
      }
      if (targetId === callerProfile.id && accountStatus !== "Active") {
        return jsonResponse(
          { error: "Administrators cannot deactivate or suspend their own active session." },
          400
        );
      }

      const { data: prev, error: prevErr } = await adminClient
        .from("profiles")
        .select("*")
        .eq("id", targetId)
        .single();
      if (prevErr || !prev) {
        return jsonResponse({ error: "Target user profile not found." }, 404);
      }

      if (prev.account_status === "Pending") {
        return jsonResponse(
          {
            error:
              "Pending registration accounts cannot be modified via SET_STATUS; approve or reject through review-student-registration.",
            code: "REGISTRATION_APPROVAL_REQUIRED",
          },
          409
        );
      }

      const authAdmin = adminClient.auth?.admin;
      if (!authAdmin || typeof authAdmin.updateUserById !== "function") {
        return jsonResponse(
          { error: "Supabase Auth admin updateUserById capability is unavailable." },
          503
        );
      }

      const targetBanPayload =
        accountStatus === "Active"
          ? { ban_duration: "none", email_confirm: true }
          : { ban_duration: "876000h" };
      const rollbackBanPayload =
        prev.account_status === "Active"
          ? { ban_duration: "none" }
          : { ban_duration: "876000h" };

      let authSyncError: string | null = null;
      try {
        const authRes = await authAdmin.updateUserById(targetId, targetBanPayload);
        if (authRes?.error) {
          authSyncError = authRes.error.message ?? "GoTrue account status sync failed.";
        }
      } catch (authErr) {
        authSyncError =
          authErr instanceof Error ? authErr.message : "GoTrue account status sync error.";
      }

      if (authSyncError) {
        return jsonResponse(
          {
            error: `Failed to synchronize authentication status (${authSyncError}). Profile status was not changed.`,
            code: "GOTRUE_STATUS_SYNC_FAILED",
          },
          502
        );
      }

      const { data: updated, error: updErr } = await adminClient
        .from("profiles")
        .update({ account_status: accountStatus, updated_at: new Date().toISOString() })
        .eq("id", targetId)
        .select()
        .single();
      if (updErr || !updated) {
        const dbErrMessage =
          (updErr as { message?: string } | null)?.message ?? "Status update failed.";
        let rollbackSucceeded = false;
        let rollbackErrorMessage: string | null = null;
        try {
          const rollbackRes = await authAdmin.updateUserById(targetId, rollbackBanPayload);
          if (rollbackRes?.error) {
            rollbackErrorMessage =
              rollbackRes.error.message ?? "GoTrue compensating rollback returned an error.";
          } else {
            rollbackSucceeded = true;
          }
        } catch (rollbackErr) {
          rollbackErrorMessage =
            rollbackErr instanceof Error
              ? rollbackErr.message
              : "GoTrue compensating rollback threw an exception.";
        }

        console.error(
          JSON.stringify({
            event: "admin_set_status_profile_update_rollback",
            targetUserId: targetId,
            operation: `SET_STATUS:${prev.account_status}->${accountStatus}`,
            rollbackSucceeded,
            dbError: sanitizeSafeRollbackLogText(dbErrMessage),
            ...(rollbackErrorMessage
              ? { rollbackError: sanitizeSafeRollbackLogText(rollbackErrorMessage) }
              : {}),
          })
        );

        if (!rollbackSucceeded) {
          return jsonResponse(
            {
              error:
                "Profile status update failed and GoTrue compensating rollback failed. Authentication and database account status may be inconsistent and require administrative reconciliation.",
              code: "GOTRUE_ROLLBACK_FAILED",
              reconciliationRequired: true,
            },
            500
          );
        }

        return jsonResponse({ error: dbErrMessage }, 400);
      }

      const { error: auditErr } = await adminClient.from("audit_logs").insert({
        action: `ACCOUNT_${accountStatus.toUpperCase()}`,
        entity_type: "profile",
        entity_id: updated.identifier,
        actor_id: callerProfile.id,
        actor_identifier: callerProfile.identifier,
        actor_role: "admin",
        previous_value: { account_status: prev.account_status },
        updated_value: { account_status: updated.account_status },
        reason: reason ?? "Account status updated by Admin",
      });
      if (auditErr) {
        return jsonResponse(
          { error: (auditErr as { message?: string }).message ?? "Account status updated, but audit log failed.", user: updated },
          500
        );
      }

      return jsonResponse({ user: updated });
    }

    if (action === "REASSIGN_MENTOR") {
      const studentId = cleanHeaderText(payload.studentId);
      const mentorCode = cleanHeaderText(payload.mentorCode);
      if (!studentId || !mentorCode) {
        return jsonResponse({ error: "studentId and mentorCode are required." }, 400);
      }

      const { data: prev, error: prevErr } = await adminClient
        .from("profiles")
        .select("*")
        .eq("id", studentId)
        .single();
      if (prevErr || !prev) {
        return jsonResponse({ error: "Target student profile not found." }, 404);
      }
      if (prev.role !== "student") {
        return jsonResponse({ error: "Mentor reassignment applies only to student profiles." }, 400);
      }

      const mentor = await resolveActiveMentor(adminClient, mentorCode);
      if (!mentor) {
        return jsonResponse(
          { error: `Invalid or inactive mentor code "${mentorCode}".` },
          400
        );
      }

      // Atomic SQL RPC synchronizes profile, open non-finalized semester workflows,
      // eligible pending approval requests, and immutable audit trail in one transaction.
      const { data: rpcRes, error: rpcErr } = await adminClient.rpc(
        "admin_reassign_student_mentor",
        {
          p_actor_id: callerProfile.id,
          p_student_id: studentId,
          p_mentor_code: mentorCode,
          p_reason: reason ?? "Mentor reassignment",
        }
      );

      if (rpcErr) {
        return jsonResponse(
          { error: (rpcErr as { message?: string }).message ?? "Mentor reassignment failed." },
          400
        );
      }
      if (rpcRes && typeof rpcRes === "object" && (rpcRes as Record<string, any>).user) {
        const resObj = rpcRes as Record<string, any>;
        return jsonResponse({
          user: resObj.user,
          syncedWorkflows: resObj.synced_workflows ?? 0,
          syncedRequests: resObj.synced_requests ?? 0,
        });
      }

      const { data: updated, error: updErr } = await adminClient
        .from("profiles")
        .update({
          assigned_mentor_id: mentor.id,
          assigned_mentor_code: mentor.mentor_code,
          updated_at: new Date().toISOString(),
        })
        .eq("id", studentId)
        .select()
        .single();
      if (updErr || !updated) {
        return jsonResponse(
          { error: (updErr as { message?: string } | null)?.message ?? "Mentor reassignment failed." },
          400
        );
      }

      const { error: auditErr } = await adminClient.from("audit_logs").insert({
        action: "MENTOR_REASSIGNED",
        entity_type: "profile",
        entity_id: updated.identifier,
        actor_id: callerProfile.id,
        actor_identifier: callerProfile.identifier,
        actor_role: "admin",
        previous_value: {
          assigned_mentor_id: prev.assigned_mentor_id,
          assigned_mentor_code: prev.assigned_mentor_code,
        },
        updated_value: {
          assigned_mentor_id: updated.assigned_mentor_id,
          assigned_mentor_code: updated.assigned_mentor_code,
        },
        reason: reason ?? "Mentor reassignment",
      });
      if (auditErr) {
        return jsonResponse(
          { error: (auditErr as { message?: string }).message ?? "Mentor reassigned, but audit log failed.", user: updated },
          500
        );
      }

      return jsonResponse({ user: updated });
    }

    return jsonResponse({ error: "Unsupported administrative action." }, 400);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Unhandled server error." },
      500
    );
  }
}
