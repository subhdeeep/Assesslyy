-- Temporary teacher PDF lifecycle. This is an additive, non-destructive
-- migration: file IDs and rows are preserved; no Supabase objects are touched.
-- Apply using the reviewed migration runner after verifying earlier migrations.

ALTER TABLE files
  MODIFY COLUMN status enum('pending','ready','processing','generated','saved','cleanup_pending','deleted','failed') NOT NULL DEFAULT 'ready',
  ADD COLUMN cleanup_after datetime DEFAULT NULL,
  ADD KEY idx_files_cleanup_due (status,cleanup_after);
