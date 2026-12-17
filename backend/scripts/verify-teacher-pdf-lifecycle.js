import 'dotenv/config';
import mysql from 'mysql2/promise';

const requiredStatuses = ['pending', 'ready', 'processing', 'generated', 'saved', 'cleanup_pending', 'deleted', 'failed'];
const connection = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'assessly',
  charset: 'utf8mb4',
  timezone: 'Z',
  ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true' ? { rejectUnauthorized: true } : undefined,
});

try {
  const [columns] = await connection.execute(`SELECT column_name,column_type,is_nullable
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='files'
      AND column_name IN ('status','cleanup_after')`);
  const status = columns.find(column => column.column_name === 'status');
  const cleanupAfter = columns.find(column => column.column_name === 'cleanup_after');
  const [indexes] = await connection.execute(`SELECT index_name FROM information_schema.statistics
    WHERE table_schema=DATABASE() AND table_name='files' AND index_name='idx_files_cleanup_due'`);
  const [foreignKeys] = await connection.execute(`SELECT rc.delete_rule
    FROM information_schema.referential_constraints rc
    WHERE rc.constraint_schema=DATABASE() AND rc.table_name='ai_generation_jobs'
      AND rc.constraint_name='fk_ai_generation_jobs_file'`);
  const [aiColumns] = await connection.execute(`SELECT column_name,is_nullable FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='ai_generation_jobs'
      AND column_name IN ('source_file_id','source_file_name')`);
  const sourceId = aiColumns.find(column => column.column_name === 'source_file_id');
  const sourceName = aiColumns.find(column => column.column_name === 'source_file_name');
  const missingStatuses = requiredStatuses.filter(value => !status?.column_type?.includes(`'${value}'`));
  const checks = [
    ['files.status lifecycle values', missingStatuses.length === 0],
    ['files.cleanup_after column', Boolean(cleanupAfter)],
    ['files.idx_files_cleanup_due index', indexes.length > 0],
    ['AI source-file FK uses SET NULL', foreignKeys[0]?.delete_rule === 'SET NULL'],
    ['AI source_file_id is nullable', sourceId?.is_nullable === 'YES'],
    ['AI source_file_name is preserved', Boolean(sourceName)],
  ];
  for (const [name, passed] of checks) console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
} catch (error) {
  console.error(`Schema verification failed: ${String(error?.message || 'database error').slice(0, 300)}`);
  process.exitCode = 1;
} finally {
  await connection.end();
}
