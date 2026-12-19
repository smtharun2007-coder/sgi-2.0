-- ============================================================================
-- Migration 0038: Announcement Attachments Read Policy on Private sgi-attachments
-- ============================================================================
-- Allows authenticated announcement recipients (Students / Mentors / Admins) to
-- generate short-lived signed URLs for files/images uploaded under
-- `{author_uid}/announcements/...` ONLY when that exact storagePath is attached
-- to a public.announcements row visible to the caller via announcements_select RLS
-- (PUBLISHED, publish_at <= NOW(), expires_at >= NOW(), matching target cohort).
--
-- Preserves all student/mentor/admin isolation rules from 202612060008 and 0019.
-- ============================================================================

DROP POLICY IF EXISTS sgi_attachments_read ON storage.objects;
CREATE POLICY sgi_attachments_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'sgi-attachments'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(storage.objects.name))[1] = auth.uid()::text
      )
      OR (
        public.current_sgi_role() = 'mentor'
        AND EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id::text = (storage.foldername(storage.objects.name))[1]
            AND p.assigned_mentor_id = auth.uid()
        )
      )
      OR (
        public.current_sgi_role() IS NOT NULL
        AND LOWER(COALESCE((storage.foldername(storage.objects.name))[2], '')) = 'announcements'
        AND EXISTS (
          SELECT 1
          FROM public.announcements a
          WHERE a.author_id::text = (storage.foldername(storage.objects.name))[1]
            AND jsonb_typeof(a.attachments) = 'array'
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(a.attachments) AS elem
              WHERE COALESCE(
                      NULLIF(TRIM(elem->>'storagePath'), ''),
                      NULLIF(TRIM(elem->>'previewUrl'), '')
                    ) = storage.objects.name
            )
        )
      )
    )
  );
