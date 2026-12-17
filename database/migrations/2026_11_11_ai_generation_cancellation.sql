-- Add an explicit terminal state for teacher-cancelled AI generation jobs.
-- Existing jobs, generated questions, and source PDF references are preserved.
-- A cleared claim token fences late worker writes. The Gemini client aborts
-- its HTTP request where possible, but provider-side work may already be running.
ALTER TABLE ai_generation_jobs
  MODIFY COLUMN status enum('queued','processing','completed','failed','cancelled')
  NOT NULL DEFAULT 'queued';
