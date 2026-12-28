-- ============================================================================
-- Migration 0048: Exclude cosmetic short_name from Verification snapshot hash
-- Ensures editing a subject's display short_name (without changing code,
-- full_name, subject_type, credits, category, is_internal, or CAT marks)
-- never invalidates an already-approved Step 06 Verification snapshot.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.compute_workflow_verification_snapshot(
  p_wf public.student_semester_workflows
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cfg record;
  v_cat_marks jsonb := '[]'::jsonb;
  v_current_papers jsonb := '[]'::jsonb;
  v_core_papers jsonb := '[]'::jsonb;
  v_added_papers jsonb := '[]'::jsonb;
  v_deleted_papers jsonb := '[]'::jsonb;
  v_history jsonb := '[]'::jsonb;
  v_core_history jsonb := '[]'::jsonb;
  v_core jsonb;
  v_hash text;
BEGIN
  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(p_wf);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'credits', s.credits,
        'is_internal', s.is_internal,
        'cat1_state', s.cat1_state,
        'cat1_marks', s.cat1_marks,
        'cat2_state', s.cat2_state,
        'cat2_marks', s.cat2_marks,
        'cat3_state', s.cat3_state,
        'cat3_marks', s.cat3_marks
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_cat_marks
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE'
    AND s.is_internal = TRUE;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'short_name', s.short_name,
        'subject_type', s.subject_type,
        'credits', s.credits,
        'category', s.category,
        'is_internal', s.is_internal
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_current_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE';

  -- Hash excludes purely cosmetic short_name while locking every academic attribute
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'subject_type', s.subject_type,
        'credits', s.credits,
        'category', s.category,
        'is_internal', s.is_internal
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_core_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'subject_type', s.subject_type,
        'credits', s.credits
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_added_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE'
    AND s.category = 'CREDIT_ADDITION';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'subject_type', s.subject_type,
        'credits', s.credits
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_deleted_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'REMOVED';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'request_id', r.id,
        'approval_type', r.approval_type,
        'status', r.status,
        'student_remarks', r.student_remarks,
        'reviewer_remarks', r.reviewer_remarks,
        'created_at', r.created_at,
        'reviewed_at', r.reviewed_at
      )
      ORDER BY r.created_at ASC, r.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_history
  FROM public.academic_approval_requests r
  WHERE r.workflow_id = p_wf.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'request_id', r.id,
        'approval_type', r.approval_type,
        'status', r.status,
        'reviewed_at', r.reviewed_at
      )
      ORDER BY r.created_at ASC, r.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_core_history
  FROM public.academic_approval_requests r
  WHERE r.workflow_id = p_wf.id
    AND r.approval_type IN ('SEMESTER_REGISTRATION', 'CREDIT_SUBJECTS')
    AND r.status = 'APPROVED';

  v_core := jsonb_build_object(
    'rule_version', v_cfg.rule_version,
    'cat1_max_marks', v_cfg.cat1_max,
    'cat2_max_marks', v_cfg.cat2_max,
    'cat3_max_marks', v_cfg.cat3_max,
    'ca_max_marks', v_cfg.ca_max,
    'cat_marks', v_cat_marks,
    'current_papers', v_core_papers,
    'requested_added_papers', v_added_papers,
    'requested_deleted_papers', v_deleted_papers,
    'approval_history', v_core_history,
    'reopened_count', p_wf.reopened_count
  );
  v_hash := md5(v_core::text);

  RETURN jsonb_build_object(
    'rule_version', v_cfg.rule_version,
    'cat1_max_marks', v_cfg.cat1_max,
    'cat2_max_marks', v_cfg.cat2_max,
    'cat3_max_marks', v_cfg.cat3_max,
    'ca_max_marks', v_cfg.ca_max,
    'cat1_saved', p_wf.cat1_saved,
    'cat2_saved', p_wf.cat2_saved,
    'cat3_saved', p_wf.cat3_saved,
    'cat_marks', v_cat_marks,
    'current_papers', v_current_papers,
    'requested_added_papers', v_added_papers,
    'requested_deleted_papers', v_deleted_papers,
    'approval_history', v_history,
    'reopened_count', p_wf.reopened_count,
    'snapshot_hash', v_hash
  );
END;
$$;

-- Recompute stored verification hashes across already-approved Verification workflows
-- so they align cleanly with the short_name-independent hash.
UPDATE public.student_semester_workflows wf
   SET verified_snapshot_hash = public.compute_workflow_verification_snapshot(wf)->>'snapshot_hash',
       updated_at = NOW()
 WHERE wf.verification_approved = TRUE
   AND wf.verified_snapshot_hash IS NOT NULL;
