-- ============================================================================
-- Migration 0050: Grant SELECT to service_role for report issuance checks &
-- revoke unsealed pre-fix PENDING drafts from initial deployment
-- ============================================================================

GRANT SELECT ON TABLE public.student_academics TO service_role;
GRANT SELECT ON TABLE public.sap_submissions TO service_role;

UPDATE public.issued_reports
   SET approval_status = 'REVOKED',
       revoked_at = NOW(),
       revocation_reason = 'Superseded: pre-fix unsealed reservation prior to service_role grant & PDF compression fix'
 WHERE pdf_sha256 IS NULL
   AND sealed_at IS NULL
   AND approval_status = 'PENDING';
