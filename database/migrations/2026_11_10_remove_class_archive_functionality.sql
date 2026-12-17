-- Normalize any previously archived classes after removing archive controls.
-- This updates class availability only. It preserves class IDs, invite tokens,
-- memberships, assessments, submissions, results, and audit logs.
-- The migration runner does not apply this automatically at server startup.

UPDATE classes SET status='active' WHERE status='archived';
