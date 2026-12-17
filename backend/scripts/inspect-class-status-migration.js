import 'dotenv/config';
import mysql from 'mysql2/promise';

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
  const [statusColumns] = await connection.execute(`SELECT column_type,is_nullable
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='classes'
      AND column_name='status' LIMIT 1`);
  const statusColumn = statusColumns[0] || null;
  const [classIndexes] = await connection.execute(`SELECT index_name,column_name
    FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='classes'
    ORDER BY index_name,seq_in_index`);
  const [classForeignKeys] = await connection.execute(`SELECT constraint_name,column_name,referenced_table_name,
      referenced_column_name FROM information_schema.key_column_usage
    WHERE table_schema=DATABASE() AND table_name='classes' AND referenced_table_name IS NOT NULL`);
  const [dependentForeignKeys] = await connection.execute(`SELECT kcu.table_name,kcu.constraint_name,kcu.column_name,
      rc.delete_rule FROM information_schema.key_column_usage kcu
    JOIN information_schema.referential_constraints rc ON rc.constraint_schema=kcu.constraint_schema
      AND rc.constraint_name=kcu.constraint_name AND rc.table_name=kcu.table_name
    WHERE kcu.constraint_schema=DATABASE() AND kcu.referenced_table_name='classes'`);
  const [statuses] = await connection.execute('SELECT status,COUNT(*) AS count FROM classes GROUP BY status ORDER BY status');
  const [[membershipCount]] = await connection.execute('SELECT COUNT(*) AS count FROM class_members');
  const [[assessmentCount]] = await connection.execute(`SELECT COUNT(DISTINCT linked.assessment_id) AS count FROM (
      SELECT class_id,assessment_id FROM assessment_classes
      UNION SELECT class_id,id AS assessment_id FROM assessments WHERE class_id IS NOT NULL
    ) linked`);
  const [[submissionCount]] = await connection.execute(`SELECT COUNT(DISTINCT s.id) AS count FROM submissions s
    JOIN assessments a ON a.id=s.assessment_id WHERE a.class_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM assessment_classes ac WHERE ac.assessment_id=a.id)`);
  const [[resultCount]] = await connection.execute(`SELECT COUNT(DISTINCT r.id) AS count FROM results r
    JOIN submissions s ON s.id=r.submission_id JOIN assessments a ON a.id=s.assessment_id
    WHERE a.class_id IS NOT NULL OR EXISTS (SELECT 1 FROM assessment_classes ac WHERE ac.assessment_id=a.id)`);
  const [[archiveAuditCount]] = await connection.execute(`SELECT COUNT(*) AS count FROM audit_logs
    WHERE entity_type='class' AND action IN ('class_archived','class_restored')`);
  const [sampleClasses] = await connection.execute('SELECT id FROM classes ORDER BY id LIMIT 1');
  let deletionImpactQueryVerified = false;
  if (sampleClasses[0]) {
    await connection.execute(`SELECT COUNT(DISTINCT linked.assessment_id) assessment_count,COUNT(DISTINCT cm.id) member_count,
        COUNT(DISTINCT s.id) submission_count,COUNT(DISTINCT r.id) result_count
      FROM classes c
      LEFT JOIN (
        SELECT assessment_id FROM assessment_classes WHERE class_id=?
        UNION SELECT id AS assessment_id FROM assessments WHERE class_id=?
      ) linked ON 1=1
      LEFT JOIN submissions s ON s.assessment_id=linked.assessment_id
      LEFT JOIN results r ON r.submission_id=s.id
      LEFT JOIN class_members cm ON cm.class_id=c.id
      WHERE c.id=?`, [sampleClasses[0].id, sampleClasses[0].id, sampleClasses[0].id]);
    deletionImpactQueryVerified = true;
  }
  console.log(JSON.stringify({
    database: process.env.DB_NAME || 'assessly',
    classStatusColumn: statusColumn || null,
    classIndexes,
    classForeignKeys,
    dependentForeignKeys,
    classesByStatus: statuses,
    deletionImpactQueryVerified,
    relatedRecordCounts: {
      memberships: Number(membershipCount.count),
      assessmentsAttachedToAnyClass: Number(assessmentCount.count),
      submissionsForClassAssessments: Number(submissionCount.count),
      resultsForClassAssessments: Number(resultCount.count),
      historicalArchiveAuditRows: Number(archiveAuditCount.count),
    },
    readOnly: true,
  }, null, 2));
} catch (error) {
  console.error(`Class status inspection failed: ${String(error?.message || 'database query failed').slice(0, 300)}`);
  process.exitCode = 1;
} finally {
  await connection.end();
}
