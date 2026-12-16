import {
  cleanHeaderText,
  handleCorsPreflight,
  jsonResponse,
  requireCronSecret,
  type SupabaseAdminLike,
} from "../_shared/security.ts";

function getInstitutionTimeParts(now: Date): { year: number; month: number; day: number; monthKey: string } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const formatted = formatter.format(now); // YYYY-MM-DD
  const [y, m, d] = formatted.split("-").map(Number);
  return {
    year: y,
    month: m,
    day: d,
    monthKey: `${y}-${String(m).padStart(2, "0")}`,
  };
}

function roundPct(attended: number, conducted: number): number {
  if (conducted <= 0) return 0;
  return Math.round((attended / conducted) * 1000) / 10;
}

export async function handleScheduledAttendanceMonitor(
  req: Request,
  deps: { adminClient: SupabaseAdminLike; cronSecret: string; now?: Date }
): Promise<Response> {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405, req);
  }

  const cronAuth = requireCronSecret(req, deps.cronSecret);
  if (!cronAuth.ok) return cronAuth.response;

  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const ist = getInstitutionTimeParts(now);
  let jobMode = "DAILY_AND_MONTHLY_CHECK";

  try {
    const body = await req.json().catch(() => ({}));
    if (body && typeof body.mode === "string" && body.mode.trim()) {
      jobMode = cleanHeaderText(body.mode);
    }

    const { data: leaseRaw, error: leaseErr } = await deps.adminClient.rpc(
      "claim_cron_job_lease",
      { p_job_key: "ATTENDANCE_MONITOR", p_ttl_seconds: 600 }
    );
    if (leaseErr) {
      throw new Error((leaseErr as { message?: string }).message ?? "Unable to claim attendance monitor lease.");
    }
    const leaseClaimed =
      typeof leaseRaw === "object" && leaseRaw !== null
        ? Boolean((leaseRaw as { claimed?: unknown }).claimed)
        : leaseRaw !== false;
    const leaseToken =
      typeof leaseRaw === "object" &&
      leaseRaw !== null &&
      typeof (leaseRaw as { lease_token?: unknown }).lease_token === "string"
        ? String((leaseRaw as { lease_token: string }).lease_token)
        : null;

    if (!leaseClaimed) {
      return jsonResponse(
        {
          ok: true,
          status: "SKIPPED",
          reason: "LOCKED_BY_ACTIVE_RUN",
          institutionDateIst: `${ist.monthKey}-${String(ist.day).padStart(2, "0")}`,
          thresholdAlertsSent: 0,
          monthlyReportsGenerated: 0,
          skippedStudents: 0,
          errorCount: 0,
        },
        200,
        req
      );
    }

    let leaseReleaseAttempted = false;
    const releaseLeaseSafely = async (): Promise<string | null> => {
      leaseReleaseAttempted = true;
      try {
        const { data: released, error: relErr } = await deps.adminClient.rpc(
          "release_cron_job_lease",
          {
            p_job_key: "ATTENDANCE_MONITOR",
            ...(leaseToken ? { p_lease_token: leaseToken } : {}),
          }
        );
        if (relErr) {
          return (relErr as { message?: string }).message ?? "Cron lease release failed.";
        }
        if (released === false && leaseToken) {
          return "Lease release rejected: fence token superseded or expired.";
        }
        return null;
      } catch (relEx) {
        return relEx instanceof Error ? relEx.message : "Cron lease release threw exception.";
      }
    };

    try {
    const { data: openSemesters, error: semErr } = await deps.adminClient
      .from("semesters")
      .select("department, semester_no, academic_year_label, batch_no")
      .eq("status", "OPEN");

    if (semErr) {
      throw new Error((semErr as { message?: string }).message ?? "Unable to query open semesters.");
    }

    const openSemesterMap = new Map<string, string>();
    for (const s of openSemesters ?? []) {
      if (s.department) {
        openSemesterMap.set(`${s.department}:${s.batch_no}:${s.semester_no}`, s.academic_year_label);
      }
      if (!openSemesterMap.has(`${s.batch_no}:${s.semester_no}`)) {
        openSemesterMap.set(`${s.batch_no}:${s.semester_no}`, s.academic_year_label);
      }
    }

    // Batch-load active subjects across open semesters once instead of per-student N+1 queries
    const { data: allSubjects, error: allSubErr } = await deps.adminClient
      .from("subjects")
      .select("code, full_name, short_name, department, batch_no, semester_no")
      .eq("is_active", true);
    if (allSubErr) {
      throw new Error((allSubErr as { message?: string }).message ?? "Unable to query active subjects.");
    }
    const subjectsByTerm = new Map<string, Map<string, string>>();
    for (const sub of allSubjects ?? []) {
      const tKey = `${sub.department}:${sub.batch_no}:${sub.semester_no}`;
      const map = subjectsByTerm.get(tKey) ?? new Map<string, string>();
      map.set(String(sub.code).toUpperCase(), sub.full_name || sub.short_name || sub.code);
      subjectsByTerm.set(tKey, map);
    }

    let thresholdAlertsSent = 0;
    let monthlyReportsGenerated = 0;
    let skippedStudents = 0;
    let errorCount = 0;
    const errorSummaries: string[] = [];

    const recordError = (msg: string) => {
      errorCount += 1;
      if (errorSummaries.length < 10) {
        errorSummaries.push(msg.slice(0, 120));
      }
    };

    const pageSize = 200;
    let offset = 0;

    for (;;) {
      let stuQuery = deps.adminClient
        .from("profiles")
        .select("id, identifier, roll_no, name, batch_no, department, current_semester")
        .eq("role", "student")
        .eq("account_status", "Active");
      if (typeof stuQuery.order === "function") {
        stuQuery = stuQuery.order("id", { ascending: true });
      }
      const { data: pageStudents, error: stuErr } =
        typeof stuQuery.range === "function"
          ? await stuQuery.range(offset, offset + pageSize - 1)
          : await stuQuery;

      if (stuErr) {
        throw new Error((stuErr as { message?: string }).message ?? "Unable to query active students.");
      }

      const batchStudents = Array.isArray(pageStudents) ? pageStudents : [];
      if (batchStudents.length === 0) break;

      const batchIds = batchStudents.map((s: any) => s.id).filter(Boolean);
      let marksByStudent = new Map<string, any[]>();
      let alertsByStudent = new Map<string, any[]>();

      if (batchIds.length > 0) {
        const fetchAllPaged = async (
          buildBaseQuery: () => any,
          errLabel: string
        ): Promise<any[]> => {
          const acc: any[] = [];
          const seenIds = new Set<string>();
          const subPageSize = 1000;
          let subOffset = 0;

          for (;;) {
            let q = buildBaseQuery();
            if (typeof q.order === "function") {
              q = q.order("id", { ascending: true });
            }
            const { data: pageData, error: pageErr } =
              typeof q.range === "function"
                ? await q.range(subOffset, subOffset + subPageSize - 1)
                : await q;

            if (pageErr) {
              throw new Error((pageErr as { message?: string }).message ?? errLabel);
            }

            const rows = Array.isArray(pageData) ? pageData : [];
            for (const row of rows) {
              const rowId = (row as { id?: unknown }).id;
              if (rowId !== undefined && rowId !== null) {
                const key = String(rowId);
                if (seenIds.has(key)) continue;
                seenIds.add(key);
              }
              acc.push(row);
            }

            if (typeof q.range !== "function" || rows.length < subPageSize) {
              break;
            }
            subOffset += subPageSize;
          }
          return acc;
        };

        const [batchMarks, batchAlerts] = await Promise.all([
          fetchAllPaged(
            () =>
              deps.adminClient
                .from("attendance_records")
                .select(
                  "id, student_id, mark_status, attendance_sessions!inner(id, session_date, period_no, half_day_slot, semester_no, batch_no, subject_code, status)"
                )
                .in("student_id", batchIds)
                .not("attendance_sessions.status", "in", '("CANCELLED","HOLIDAY")'),
            "Batched attendance_records query failed."
          ),
          fetchAllPaged(
            () =>
              deps.adminClient
                .from("attendance_threshold_alerts")
                .select("*")
                .in("student_id", batchIds),
            "Batched attendance_threshold_alerts query failed."
          ),
        ]);

        for (const m of batchMarks) {
          const sid = String((m as any).student_id ?? "");
          if (!sid) continue;
          const list = marksByStudent.get(sid) ?? [];
          list.push(m);
          marksByStudent.set(sid, list);
        }
        for (const a of batchAlerts) {
          const sid = String((a as any).student_id ?? "");
          if (!sid) continue;
          const list = alertsByStudent.get(sid) ?? [];
          list.push(a);
          alertsByStudent.set(sid, list);
        }
      }

      for (const stu of batchStudents) {
        const academicYear =
          (stu.department
            ? openSemesterMap.get(`${stu.department}:${stu.batch_no}:${stu.current_semester}`)
            : undefined) ?? openSemesterMap.get(`${stu.batch_no}:${stu.current_semester}`);
        if (!academicYear) {
          skippedStudents += 1;
          continue;
        }

        const subjectNameMap =
          subjectsByTerm.get(`${stu.department}:${stu.batch_no}:${stu.current_semester}`) ??
          new Map<string, string>();

        const rawMarks = (marksByStudent.get(stu.id) ?? []).filter((m: any) => {
          const sess = m?.attendance_sessions;
          const st = String(sess?.status || "").toUpperCase();
          return (
            st !== "CANCELLED" &&
            st !== "HOLIDAY" &&
            Number(sess?.semester_no) === Number(stu.current_semester) &&
            String(sess?.batch_no) === String(stu.batch_no)
          );
        });

        if (rawMarks.length === 0) {
          skippedStudents += 1;
          continue;
        }

        // Group eligible periods into Half-Day units: MORNING (AM_H1/AM_OTHER) & AFTERNOON (PM_H5/PM_OTHER)
        const halfDayGroups = new Map<string, { slot: "MORNING" | "AFTERNOON"; records: any[] }>();
        for (const rec of rawMarks) {
          const sess = rec.attendance_sessions;
          const rawSlot = String(sess.half_day_slot || "");
          const block =
            rawSlot === "AM_H1" || rawSlot === "AM_OTHER" || Number(sess.period_no) <= 4
              ? "MORNING"
              : "AFTERNOON";
          const groupKey = `${sess.session_date}__${block}`;
          const grp = halfDayGroups.get(groupKey) ?? { slot: block, records: [] };
          grp.records.push(rec);
          halfDayGroups.set(groupKey, grp);
        }

        let overallConducted = 0;
        let overallAttended = 0;
        const subjectTotals = new Map<string, { attended: number; conducted: number }>();

        for (const grp of halfDayGroups.values()) {
          const orderedRecs = grp.records
            .slice()
            .sort(
              (a: any, b: any) =>
                Number(a.attendance_sessions.period_no ?? 99) -
                Number(b.attendance_sessions.period_no ?? 99)
            );
          const expectedAnchor = grp.slot === "MORNING" ? "AM_H1" : "PM_H5";
          const fallbackPeriod = grp.slot === "MORNING" ? 1 : 5;
          const primaryAnchor = orderedRecs.find(
            (r: any) =>
              r.attendance_sessions.half_day_slot === expectedAnchor ||
              Number(r.attendance_sessions.period_no) === fallbackPeriod
          );
          const fallbackRec = orderedRecs.find((r: any) => {
            const st = String(r.mark_status || "").toUpperCase();
            return st === "PRESENT" || st === "OD" || st === "ABSENT";
          });
          const anchorRec = primaryAnchor ?? fallbackRec;
          if (!anchorRec) continue;

          const anchorStatus = String(anchorRec.mark_status || "").toUpperCase();
          if (anchorStatus !== "PRESENT" && anchorStatus !== "OD" && anchorStatus !== "ABSENT") {
            continue;
          }

          const isHalfDayPresentOrOd = anchorStatus === "PRESENT" || anchorStatus === "OD";
          overallConducted += 1;
          if (isHalfDayPresentOrOd) overallAttended += 1;

          for (const rec of grp.records) {
            const code = String(rec.attendance_sessions.subject_code || "").toUpperCase();
            if (!code) continue;
            const prev = subjectTotals.get(code) ?? { attended: 0, conducted: 0 };
            prev.conducted += 1;
            if (isHalfDayPresentOrOd) prev.attended += 1;
            subjectTotals.set(code, prev);
          }
        }

        if (overallConducted === 0) {
          skippedStudents += 1;
          continue;
        }

        const overallPct = roundPct(overallAttended, overallConducted);
        const studentRoll = stu.roll_no || stu.identifier;

        const existingAlerts = (alertsByStudent.get(stu.id) ?? []).filter(
          (a: any) => Number(a.semester_no) === Number(stu.current_semester)
        );

        const alertByScope = new Map<string, any>();
        for (const a of existingAlerts) {
          alertByScope.set(a.metric_scope, a);
        }

        const pendingNotifications: any[] = [];
        const armedRollbackTargets: Array<{ scope: string; prevRow: any }> = [];

        // 1. Cumulative Overall (< 80%) alert + recovery disarm
        const existingOverall = alertByScope.get("OVERALL_80");
        if (overallPct < 80) {
          if (!existingOverall || !existingOverall.is_active_breach) {
            const nextEpoch = (existingOverall?.breach_epoch ?? 0) + 1;
            const { error: upErr } = await deps.adminClient
              .from("attendance_threshold_alerts")
              .upsert(
                {
                  student_id: stu.id,
                  student_roll: studentRoll,
                  academic_year: academicYear,
                  semester_no: stu.current_semester,
                  metric_scope: "OVERALL_80",
                  threshold_pct: 80,
                  last_pct: overallPct,
                  attended_count: overallAttended,
                  conducted_count: overallConducted,
                  is_active_breach: true,
                  breach_epoch: nextEpoch,
                  last_notified_at: nowIso,
                  resolved_at: null,
                  updated_at: nowIso,
                },
                { onConflict: "student_id,semester_no,metric_scope" }
              );

            if (upErr) {
              recordError(`OVERALL_80 upsert failed (${upErr.message ?? "db error"})`);
            } else {
              armedRollbackTargets.push({ scope: "OVERALL_80", prevRow: existingOverall ?? null });
              pendingNotifications.push({
                recipient_id: stu.id,
                recipient_role: "student",
                notification_type: "Attendance Alerts",
                related_record_id: `SEM${stu.current_semester}:OVERALL_80`,
                dedupe_key: `ATT_WARN_OVERALL:${stu.id}:SEM${stu.current_semester}:E${nextEpoch}`,
                delivery_status: "DELIVERED",
                title: `Overall Attendance Alert (${overallPct.toFixed(1)}% < 80%)`,
                message_plain: `Semester ${stu.current_semester} cumulative overall attendance is ${overallPct.toFixed(
                  1
                )}% (${overallAttended}/${overallConducted} half-day units). Minimum requirement is 80%.`,
                category: "Attendance Alerts",
                target_path: "/attendance",
              });
            }
          }
        } else if (existingOverall?.is_active_breach) {
          const { error: recErr } = await deps.adminClient
            .from("attendance_threshold_alerts")
            .update({
              is_active_breach: false,
              last_pct: overallPct,
              attended_count: overallAttended,
              conducted_count: overallConducted,
              resolved_at: nowIso,
              updated_at: nowIso,
            })
            .eq("id", existingOverall.id);
          if (recErr) {
            recordError(`OVERALL_80 recovery update failed (${recErr.message ?? "db error"})`);
          }
        }

        // 2. Subject-wise (< 60%) alert + recovery disarm
        const subjectBreakdown: Array<{
          si: number;
          subjectCode: string;
          subjectName: string;
          conducted: number;
          attended: number;
          percentage: number;
          status: "Eligible" | "Below 60%";
        }> = [];
        const warnings: string[] = [];
        if (overallPct < 80) {
          warnings.push(`Overall cumulative attendance ${overallPct.toFixed(1)}% is below 80%.`);
        }

        let siCounter = 1;
        for (const [code, counts] of Array.from(subjectTotals.entries()).sort(([a], [b]) => a.localeCompare(b))) {
          if (counts.conducted <= 0) continue;
          const subPct = roundPct(counts.attended, counts.conducted);
          const subName = subjectNameMap.get(code) || code;
          const isBelow60 = subPct < 60;

          subjectBreakdown.push({
            si: siCounter++,
            subjectCode: code,
            subjectName: subName,
            conducted: counts.conducted,
            attended: counts.attended,
            percentage: subPct,
            status: isBelow60 ? "Below 60%" : "Eligible",
          });

          const scopeId = `SUBJECT_60:${code}`;
          const prevSub = alertByScope.get(scopeId);
          if (isBelow60) {
            warnings.push(`${code} (${subName}) cumulative attendance ${subPct.toFixed(1)}% is below 60%.`);
            if (!prevSub || !prevSub.is_active_breach) {
              const nextEpoch = (prevSub?.breach_epoch ?? 0) + 1;
              const { error: subUpErr } = await deps.adminClient
                .from("attendance_threshold_alerts")
                .upsert(
                  {
                    student_id: stu.id,
                    student_roll: studentRoll,
                    academic_year: academicYear,
                    semester_no: stu.current_semester,
                    metric_scope: scopeId,
                    subject_code: code,
                    subject_name: subName,
                    threshold_pct: 60,
                    last_pct: subPct,
                    attended_count: counts.attended,
                    conducted_count: counts.conducted,
                    is_active_breach: true,
                    breach_epoch: nextEpoch,
                    last_notified_at: nowIso,
                    resolved_at: null,
                    updated_at: nowIso,
                  },
                  { onConflict: "student_id,semester_no,metric_scope" }
                );

              if (subUpErr) {
                recordError(`${scopeId} upsert failed (${subUpErr.message ?? "db error"})`);
              } else {
                armedRollbackTargets.push({ scope: scopeId, prevRow: prevSub ?? null });
                pendingNotifications.push({
                  recipient_id: stu.id,
                  recipient_role: "student",
                  notification_type: "Attendance Alerts",
                  related_record_id: `SEM${stu.current_semester}:${scopeId}`,
                  dedupe_key: `ATT_WARN_SUB:${stu.id}:SEM${stu.current_semester}:${code}:E${nextEpoch}`,
                  delivery_status: "DELIVERED",
                  title: `Subject Attendance Alert: ${code} (${subPct.toFixed(1)}% < 60%)`,
                  message_plain: `Semester ${stu.current_semester} attendance for ${code} (${subName}) is ${subPct.toFixed(
                    1
                  )}% (${counts.attended}/${counts.conducted} classes). Minimum subject threshold is 60%.`,
                  category: "Attendance Alerts",
                  target_path: "/attendance",
                });
              }
            }
          } else if (prevSub?.is_active_breach) {
            const { error: subRecErr } = await deps.adminClient
              .from("attendance_threshold_alerts")
              .update({
                is_active_breach: false,
                last_pct: subPct,
                attended_count: counts.attended,
                conducted_count: counts.conducted,
                resolved_at: nowIso,
                updated_at: nowIso,
              })
              .eq("id", prevSub.id);
            if (subRecErr) {
              recordError(`${scopeId} recovery update failed (${subRecErr.message ?? "db error"})`);
            }
          }
        }

        if (pendingNotifications.length > 0) {
          const { data: insertedCount, error: notifErr } = await deps.adminClient.rpc(
            "insert_deduped_notifications",
            { p_rows: pendingNotifications }
          );
          if (notifErr) {
            recordError(`notification RPC failed (${notifErr.message ?? "db error"})`);
            for (const rb of armedRollbackTargets) {
              await deps.adminClient
                .from("attendance_threshold_alerts")
                .update({
                  is_active_breach: false,
                  breach_epoch: rb.prevRow?.breach_epoch ?? 0,
                  updated_at: nowIso,
                })
                .eq("student_id", stu.id)
                .eq("semester_no", stu.current_semester)
                .eq("metric_scope", rb.scope);
            }
          } else {
            thresholdAlertsSent += Number(insertedCount ?? 0);
          }
        }

        // 3. 1st-of-month private cumulative semester report
        if (ist.day === 1 || jobMode === "FORCE_MONTHLY_REPORT") {
          const repBuilder = deps.adminClient
            .from("monthly_attendance_reports")
            .upsert(
              {
                student_id: stu.id,
                student_roll: studentRoll,
                academic_year: academicYear,
                semester_no: stu.current_semester,
                reporting_month: ist.monthKey,
                overall_conducted: overallConducted,
                overall_attended: overallAttended,
                overall_pct: overallPct,
                requirement_pct: 80,
                subject_breakdown: subjectBreakdown,
                warnings,
                report_markdown: `Monthly Cumulative Attendance (${ist.monthKey}) · Sem ${stu.current_semester}: ${overallPct.toFixed(
                  1
                )}% (${overallAttended}/${overallConducted} half-day units)`,
                delivery_status: "DELIVERED",
              },
              { onConflict: "student_id,semester_no,reporting_month", ignoreDuplicates: true }
            );
          const { data: insertedRep, error: repErr } =
            typeof (repBuilder as any).select === "function"
              ? await (repBuilder as any).select("id")
              : await repBuilder;
          if (repErr) {
            recordError(`monthly_attendance_reports upsert failed (${repErr.message ?? "db error"})`);
          } else if (!Array.isArray(insertedRep) || insertedRep.length > 0) {
            monthlyReportsGenerated += 1;
          }
        }
      }

      if (typeof stuQuery.range !== "function" || batchStudents.length < pageSize) {
        break;
      }
      offset += pageSize;
    }

    const leaseReleaseErr = await releaseLeaseSafely();
    if (leaseReleaseErr) {
      recordError(`Lease release failed: ${leaseReleaseErr}`);
    }

    const processedTotal = thresholdAlertsSent + monthlyReportsGenerated;
    const status =
      errorCount > 0 ? (processedTotal > 0 ? "PARTIAL" : "FAILED") : "SUCCESS";

    const summaryText = `Thresholds sent: ${thresholdAlertsSent}, Monthly reports: ${monthlyReportsGenerated}, Skipped: ${skippedStudents}, Errors: ${errorCount}${
      errorSummaries.length > 0 ? ` [${errorSummaries.join("; ")}]` : ""
    }`;

    const { error: runLogErr } = await deps.adminClient.from("scheduled_job_runs").insert({
      job_name: jobMode,
      reporting_key: ist.monthKey,
      status,
      processed_count: processedTotal,
      skipped_count: skippedStudents,
      error_count: errorCount,
      summary: summaryText.slice(0, 500),
    });

    if (runLogErr) {
      return jsonResponse(
        {
          ok: false,
          status: "FAILED",
          telemetryRecorded: false,
          institutionDateIst: `${ist.monthKey}-${String(ist.day).padStart(2, "0")}`,
          thresholdAlertsSent,
          monthlyReportsGenerated,
          skippedStudents,
          errorCount: errorCount + 1,
          error: "Scheduled job telemetry recording failed.",
        },
        500,
        req
      );
    }

    return jsonResponse(
      {
        ok: errorCount === 0,
        status,
        telemetryRecorded: true,
        institutionDateIst: `${ist.monthKey}-${String(ist.day).padStart(2, "0")}`,
        thresholdAlertsSent,
        monthlyReportsGenerated,
        skippedStudents,
        errorCount,
      },
      errorCount > 0 && (status === "FAILED" || Boolean(leaseReleaseErr)) ? 500 : 200,
      req
    );
    } finally {
      if (!leaseReleaseAttempted) {
        const fallbackErr = await releaseLeaseSafely();
        if (fallbackErr) {
          console.error("scheduled-attendance-monitor finally lease release warning:", fallbackErr);
        }
      }
    }
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "Scheduled monitor error.";
    try {
      await deps.adminClient.from("scheduled_job_runs").insert({
        job_name: jobMode,
        reporting_key: ist.monthKey,
        status: "FAILED",
        processed_count: 0,
        skipped_count: 0,
        error_count: 1,
        summary: safeMsg.slice(0, 300),
      });
    } catch {
      // ignore logging error
    }
    return jsonResponse({ error: safeMsg }, 500, req);
  }
}
