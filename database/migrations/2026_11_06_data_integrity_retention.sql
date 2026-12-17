-- Phase 1 data-integrity migration (MySQL/InnoDB).
-- Take a normal backup and apply manually; this file has not been run here.
-- No tables or business records are deleted.
--
-- Class deletion consequences (documented, not changed in this phase):
--   * class_members and assessment_classes rows cascade with the class.
--   * assessments.class_id is set to NULL by fk_assessments_class_stability.
--   * assessments, their submissions, answers, marks, and results remain.
--
-- Before applying the student attachment constraint, run this preflight and
-- confirm it returns no rows. If it returns rows, stop and investigate those
-- specific references; this migration deliberately does not rewrite answers.
--   SELECT sa.id,sa.submission_id,sa.question_id,sa.attachment_id
--   FROM student_answers sa LEFT JOIN files f ON f.id=sa.attachment_id
--   WHERE sa.attachment_id IS NOT NULL AND f.id IS NULL;
-- The attachment objects are not deleted or accessed by this migration.

ALTER TABLE ai_generation_jobs
  ADD COLUMN source_file_name varchar(255) DEFAULT NULL;

UPDATE ai_generation_jobs j
LEFT JOIN files f ON f.id=j.source_file_id
SET j.source_file_name=COALESCE(f.original_name, 'Source PDF')
WHERE j.source_file_name IS NULL;

ALTER TABLE ai_generation_jobs
  MODIFY COLUMN source_file_name varchar(255) NOT NULL,
  DROP FOREIGN KEY fk_ai_generation_jobs_file,
  MODIFY COLUMN source_file_id bigint(20) UNSIGNED DEFAULT NULL,
  ADD CONSTRAINT fk_ai_generation_jobs_file
    FOREIGN KEY (source_file_id) REFERENCES files(id) ON DELETE SET NULL;

ALTER TABLE student_answers
  ADD KEY idx_student_answers_attachment (attachment_id),
  ADD CONSTRAINT fk_student_answers_attachment
    FOREIGN KEY (attachment_id) REFERENCES files(id) ON DELETE SET NULL;

-- Completed AI jobs remain permanent teacher history. Jobs left queued or
-- processing beyond seven days are marked failed by the application; no row is
-- removed automatically. Any history row can be removed by its teacher.
