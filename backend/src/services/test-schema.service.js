import { query } from '../config/db.js';

/**
 * Local-only compatibility repair for the temporary development/testing mode.
 * This is intentionally disabled in production so the application never
 * silently changes a production database schema.
 */
export async function ensureTestSchema() {
  const isProduction = String(process.env.NODE_ENV || 'development').toLowerCase() === 'production';
  const enabled = !isProduction && String(process.env.ASSESSLY_TEST_MODE || 'false').toLowerCase() === 'true';
  if (!enabled) return;

  const dbName = process.env.DB_NAME || 'assessly';

  const [classIdColumn] = await query(
    `SELECT IS_NULLABLE
       FROM information_schema.columns
      WHERE table_schema=? AND table_name='assessments' AND column_name='class_id'
      LIMIT 1`,
    [dbName]
  );

  if (classIdColumn && classIdColumn.IS_NULLABLE !== 'YES') {
    console.warn('[TEST MODE] Applying schema repair: assessments.class_id -> NULL');
    await query('ALTER TABLE assessments MODIFY class_id BIGINT UNSIGNED NULL');
  }

  const [defaultMarksColumn] = await query(
    `SELECT COLUMN_NAME
       FROM information_schema.columns
      WHERE table_schema=? AND table_name='question_bank' AND column_name='default_marks'
      LIMIT 1`,
    [dbName]
  );

  if (!defaultMarksColumn) {
    console.warn('[TEST MODE] Applying schema repair: question_bank.default_marks');
    await query('ALTER TABLE question_bank ADD COLUMN default_marks DECIMAL(8,2) NOT NULL DEFAULT 1');
  }

  await query(`
    CREATE TABLE IF NOT EXISTS assessment_classes (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      assessment_id BIGINT UNSIGNED NOT NULL,
      class_id BIGINT UNSIGNED NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_assessment_class (assessment_id,class_id),
      FOREIGN KEY (assessment_id) REFERENCES assessments(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      INDEX idx_assessment_classes_class (class_id)
    )
  `);

  await query(`
    INSERT IGNORE INTO assessment_classes(assessment_id,class_id)
    SELECT id,class_id
      FROM assessments
     WHERE class_id IS NOT NULL
  `);
}
