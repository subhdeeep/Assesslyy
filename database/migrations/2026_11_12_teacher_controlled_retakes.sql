-- Teacher-controlled, per-student assessment retakes.
-- Run once on an existing Assessly database after taking a backup.

ALTER TABLE assessments
  ADD COLUMN retake_result_policy ENUM('highest','latest') NOT NULL DEFAULT 'highest';

ALTER TABLE submissions
  ADD COLUMN deadline_at DATETIME DEFAULT NULL AFTER started_at,
  ADD COLUMN deadline_override TINYINT(1) NOT NULL DEFAULT 0 AFTER deadline_at;

CREATE TABLE assessment_retake_grants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  assessment_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  attempt_number INT NOT NULL,
  granted_by BIGINT UNSIGNED NOT NULL,
  grant_scope ENUM('individual','all') NOT NULL DEFAULT 'individual',
  granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at DATETIME DEFAULT NULL,
  used_submission_id BIGINT UNSIGNED DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_assessment_student_retake (assessment_id,student_id,attempt_number),
  KEY idx_retake_student_available (student_id,used_at),
  KEY idx_retake_assessment (assessment_id),
  CONSTRAINT assessment_retake_grants_ibfk_1 FOREIGN KEY (assessment_id) REFERENCES assessments(id) ON DELETE CASCADE,
  CONSTRAINT assessment_retake_grants_ibfk_2 FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT assessment_retake_grants_ibfk_3 FOREIGN KEY (granted_by) REFERENCES users(id),
  CONSTRAINT assessment_retake_grants_ibfk_4 FOREIGN KEY (used_submission_id) REFERENCES submissions(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
