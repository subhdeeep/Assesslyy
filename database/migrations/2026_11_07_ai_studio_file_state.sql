-- Phase 2: explicit teacher PDF upload lifecycle.
-- Apply after the Phase 1 migration. Existing file rows remain in place and
-- are still object-verified by the application before use. This migration
-- does not delete records or Supabase objects.

ALTER TABLE files
  ADD COLUMN status enum('pending','ready','failed') NOT NULL DEFAULT 'ready',
  ADD KEY idx_files_owner_status_type (owner_id,status,mime_type,created_at);
