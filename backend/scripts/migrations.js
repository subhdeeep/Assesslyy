import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import mysql from 'mysql2/promise';

const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'database',
  'migrations',
);
const [command = 'status', requestedFile] = process.argv.slice(2);

function checksum(sql) {
  return createHash('sha256').update(sql).digest('hex');
}

async function columnExists(connection, table, column) {
  const [rows] = await connection.execute(
    `
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name=? AND column_name=? LIMIT 1
  `,
    [table, column],
  );
  return rows.length > 0;
}

async function indexExists(connection, table, index) {
  const [rows] = await connection.execute(
    `
    SELECT 1 FROM information_schema.statistics
    WHERE table_schema=DATABASE() AND table_name=? AND index_name=? LIMIT 1
  `,
    [table, index],
  );
  return rows.length > 0;
}

async function foreignKeyDeleteRule(connection, table, constraint) {
  const [rows] = await connection.execute(
    `
    SELECT delete_rule FROM information_schema.referential_constraints
    WHERE constraint_schema=DATABASE() AND table_name=? AND constraint_name=? LIMIT 1
  `,
    [table, constraint],
  );
  return rows[0]?.delete_rule || null;
}

async function schemaEffect(connection, file) {
  if (file === '2026_11_05_disable_monetization.sql') {
    const [[plans]] = await connection.query('SELECT COUNT(*) count FROM platform_plans WHERE is_active<>0');
    const [[subs]] = await connection.query(
      "SELECT COUNT(*) count FROM subscriptions WHERE status IN ('active','trialing')",
    );
    return Number(plans.count) === 0 && Number(subs.count) === 0 ? 'applied' : 'pending';
  }
  if (file === '2026_11_06_data_integrity_retention.sql') {
    const sourceName = await columnExists(connection, 'ai_generation_jobs', 'source_file_name');
    const sourceNull =
      sourceName &&
      (await (async () => {
        const [rows] = await connection.execute(
          `SELECT is_nullable FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='ai_generation_jobs' AND column_name='source_file_name' LIMIT 1`,
        );
        return rows[0]?.is_nullable === 'NO';
      })());
    const sourceRule = await foreignKeyDeleteRule(
      connection,
      'ai_generation_jobs',
      'fk_ai_generation_jobs_file',
    );
    const attachmentRule = await foreignKeyDeleteRule(
      connection,
      'student_answers',
      'fk_student_answers_attachment',
    );
    const attachmentIndex = await indexExists(
      connection,
      'student_answers',
      'idx_student_answers_attachment',
    );
    const effects = [
      sourceName && sourceNull,
      sourceRule === 'SET NULL',
      attachmentRule === 'SET NULL',
      attachmentIndex,
    ];
    return effects.every(Boolean) ? 'applied' : effects.some(Boolean) ? 'partial' : 'pending';
  }
  if (file === '2026_11_07_ai_studio_file_state.sql') {
    const column = await columnExists(connection, 'files', 'status');
    const index = await indexExists(connection, 'files', 'idx_files_owner_status_type');
    return column && index ? 'applied' : column || index ? 'partial' : 'pending';
  }
  if (file === '2026_11_08_gemini_job_fencing.sql') {
    return (await columnExists(connection, 'ai_generation_jobs', 'claim_token')) ? 'applied' : 'pending';
  }
  if (file === '2026_11_09_temporary_teacher_pdf_lifecycle.sql') {
    const cleanupColumn = await columnExists(connection, 'files', 'cleanup_after');
    const cleanupIndex = await indexExists(connection, 'files', 'idx_files_cleanup_due');
    const [statusRows] = await connection.execute(
      `SELECT column_type FROM information_schema.columns
       WHERE table_schema=DATABASE() AND table_name='files' AND column_name='status' LIMIT 1`,
    );
    const statusType = statusRows[0]?.column_type || '';
    const lifecycle = ['processing', 'generated', 'saved', 'cleanup_pending', 'deleted']
      .every((status) => statusType.includes(`'${status}'`));
    const complete = cleanupColumn && cleanupIndex && lifecycle;
    return complete ? 'applied' : cleanupColumn || cleanupIndex || lifecycle ? 'partial' : 'pending';
  }
  if (file === '2026_11_10_remove_class_archive_functionality.sql') {
    const [rows] = await connection.execute(
      "SELECT COUNT(*) AS count FROM classes WHERE status='archived'",
    );
    return Number(rows[0]?.count || 0) === 0 ? 'applied' : 'pending';
  }
  if (file === '2026_11_11_ai_generation_cancellation.sql') {
    const [rows] = await connection.execute(
      `SELECT column_type FROM information_schema.columns
       WHERE table_schema=DATABASE() AND table_name='ai_generation_jobs' AND column_name='status' LIMIT 1`,
    );
    if (!rows.length) return 'unknown';
    return String(rows[0].column_type || '').includes("'cancelled'") ? 'applied' : 'pending';
  }
  if (file === '2026_11_12_teacher_controlled_retakes.sql') {
    const requiredColumns = [
      ['assessments', 'retake_result_policy'],
      ['submissions', 'deadline_at'],
      ['submissions', 'deadline_override'],
      ['assessment_retake_grants', 'assessment_id'],
      ['assessment_retake_grants', 'student_id'],
      ['assessment_retake_grants', 'attempt_number'],
      ['assessment_retake_grants', 'granted_by'],
      ['assessment_retake_grants', 'grant_scope'],
      ['assessment_retake_grants', 'granted_at'],
      ['assessment_retake_grants', 'used_at'],
      ['assessment_retake_grants', 'used_submission_id'],
    ];
    const columnStates = await Promise.all(
      requiredColumns.map(([table, column]) => columnExists(connection, table, column)),
    );
    const [tables] = await connection.execute(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema=DATABASE() AND table_name='assessment_retake_grants' LIMIT 1`,
    );
    const uniqueGrantIndex = await indexExists(
      connection,
      'assessment_retake_grants',
      'uniq_assessment_student_retake',
    );
    const [foreignKeys] = await connection.execute(
      `SELECT COUNT(*) AS count FROM information_schema.referential_constraints
       WHERE constraint_schema=DATABASE() AND table_name='assessment_retake_grants'
         AND constraint_name IN (
           'assessment_retake_grants_ibfk_1','assessment_retake_grants_ibfk_2',
           'assessment_retake_grants_ibfk_3','assessment_retake_grants_ibfk_4'
         )`,
    );
    const complete = columnStates.every(Boolean) && tables.length > 0 && uniqueGrantIndex && Number(foreignKeys[0]?.count || 0) === 4;
    const any = columnStates.some(Boolean) || tables.length > 0;
    return complete ? 'applied' : any ? 'partial' : 'pending';
  }
  return 'unknown';
}

async function main() {
  if (!['status', 'apply'].includes(command) || (command === 'apply' && !requestedFile)) {
    throw new Error('Usage: node backend/scripts/migrations.js status | apply <migration.sql>');
  }

  const files = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  if (command === 'apply' && !files.includes(requestedFile))
    throw new Error('Choose an existing versioned migration filename.');

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'assessly',
    charset: 'utf8mb4',
    timezone: 'Z',
    ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true' ? { rejectUnauthorized: true } : undefined,
    multipleStatements: true,
  });

  try {
    const [historyTable] = await connection.execute(`
      SELECT 1 FROM information_schema.tables
      WHERE table_schema=DATABASE() AND table_name='schema_migrations' LIMIT 1
    `);
    let recorded = new Map();
    if (historyTable.length) {
      const [rows] = await connection.execute('SELECT filename,checksum FROM schema_migrations');
      recorded = new Map(rows.map((row) => [row.filename, row.checksum]));
    }

    const states = [];
    for (const file of files) {
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      const hash = checksum(sql);
      const storedHash = recorded.get(file);
      if (storedHash && storedHash !== hash)
        throw new Error(`Migration checksum changed after application: ${file}`);
      const effect = await schemaEffect(connection, file);
      states.push({ file, hash, effect, recorded: Boolean(storedHash) });
    }

    if (command === 'status') {
      console.log(`Database: ${process.env.DB_NAME || 'assessly'}`);
      console.log(
        historyTable.length
          ? 'Migration history table: present'
          : 'Migration history table: absent (existing schema will be inspected)',
      );
      for (const state of states) console.log(`${state.file}: ${state.recorded ? 'recorded' : state.effect}`);
      return;
    }

    const targetIndex = states.findIndex((state) => state.file === requestedFile);
    for (const earlier of states.slice(0, targetIndex)) {
      if (!earlier.recorded && earlier.effect !== 'applied')
        throw new Error(`Apply or reconcile earlier migration first: ${earlier.file} (${earlier.effect}).`);
    }
    const target = states[targetIndex];
    if (target.effect === 'partial' || target.effect === 'unknown')
      throw new Error(`Schema is ${target.effect} for ${requestedFile}; stop for manual schema review.`);

    await connection.execute(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename varchar(255) NOT NULL PRIMARY KEY,
        checksum char(64) NOT NULL,
        applied_at timestamp NOT NULL DEFAULT current_timestamp()
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    if (target.recorded) {
      console.log(`${requestedFile} is already recorded; no changes made.`);
      return;
    }

    if (target.effect === 'pending') {
      const sql = await fs.readFile(path.join(migrationsDir, requestedFile), 'utf8');
      await connection.query(sql);
    }
    await connection.execute('INSERT INTO schema_migrations(filename,checksum) VALUES(?,?)', [
      requestedFile,
      target.hash,
    ]);
    console.log(
      `${requestedFile} ${target.effect === 'applied' ? 'recorded from verified schema state' : 'applied and recorded'}.`,
    );
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(`Migration command stopped: ${String(error?.message || 'database error').slice(0, 500)}`);
  process.exitCode = 1;
});
