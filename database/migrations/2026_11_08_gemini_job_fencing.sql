-- Phase 3: fencing tokens prevent stale workers from overwriting a newer
-- generation attempt. Existing generation history and results are preserved.
ALTER TABLE ai_generation_jobs
  ADD COLUMN claim_token char(36) DEFAULT NULL;
