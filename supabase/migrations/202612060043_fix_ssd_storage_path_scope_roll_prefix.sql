-- ============================================================================
-- Migration 0043: Align chk_ssd_storage_path_scope with Roll-Scoped Upload Paths
-- ============================================================================
-- Migration 0040 updated register_verified_academic_document_server() and
-- upload-academic-document to accept roll-scoped object names such as
-- `<uid>/academics/sem-4/2026-2027/ca-mark-sheet/25csr326_sem4_ca-mark-sheet_<ts>_<uuid>.pdf`,
-- while public.student_semester_documents.chk_ssd_storage_path_scope (from 0017)
-- still rejected any prefix before the 13-digit timestamp.
--
-- Align chk_ssd_storage_path_scope with ACADEMIC_STORAGE_PATH_RE / handler.ts.
-- ============================================================================

ALTER TABLE public.student_semester_documents
  DROP CONSTRAINT IF EXISTS chk_ssd_storage_path_scope;

ALTER TABLE public.student_semester_documents
  ADD CONSTRAINT chk_ssd_storage_path_scope
    CHECK (
      storage_path NOT LIKE '%..%'
      AND storage_path ~* '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/([a-z0-9][a-z0-9._-]{1,64}_)?[0-9]{13}_[0-9a-f-]{8,36}\.(pdf|jpg|jpeg|png)$'
    );
