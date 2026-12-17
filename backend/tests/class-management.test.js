import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectClassDeletionImpact, studentHasAssessmentClass, studentHasInProgressAssessment } from '../src/services/class-management.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('class list returns every teacher class without status filtering, including legacy statuses before migration', async () => {
  const routes = await fs.readFile(path.join(root, 'backend/src/routes/classes.routes.js'), 'utf8');
  const list = routes.slice(routes.indexOf("router.get('/',"), routes.indexOf("router.post('/',"));
  assert.match(list, /WHERE c\.teacher_id=\? GROUP BY c\.id/);
  assert.doesNotMatch(list, /(?:WHERE|AND)\s+c\.status|req\.query\.status|activeOnly/);
  assert.match(list, /WHERE cm\.student_id=\? AND cm\.status='active'/);
});

test('class menu contains only edit, history, manage students and delete actions', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/ClassesPage.jsx'), 'utf8');
  const menuStart = page.indexOf('class-actions-menu" role="menu"');
  const menuEnd = page.indexOf('</div>}', menuStart);
  const menu = page.slice(menuStart, menuEnd);
  for (const action of ['Edit class', 'History', 'Manage students', 'Delete class']) assert.match(menu, new RegExp(action, 'i'));
  assert.doesNotMatch(menu, /archive|restore/i);
  assert.doesNotMatch(page, /class-status-filter|class-archived-badge|No archived classes|archived classes will appear/i);
  assert.match(page, /api\.get\('\/classes'\)/);
  assert.match(page, /api\.get\(`\/classes\/\$\{classInfo\.id\}\/deletion-impact`\)/);
});

test('class routes do not expose archive/restore APIs or gate legitimate management by class status', async () => {
  const routes = await fs.readFile(path.join(root, 'backend/src/routes/classes.routes.js'), 'utf8');
  assert.doesNotMatch(routes, /router\.(?:post|put|patch|delete)\('\/:id\/(?:archive|restore)'/);
  assert.doesNotMatch(routes, /status='archived'|status=\?['\"]/);
  assert.match(routes, /router\.get\('\/:id\/deletion-impact', requireRole\('teacher'\)/);
  assert.match(routes, /SELECT id FROM classes WHERE id=\? AND teacher_id=\?/);
  assert.match(routes, /class has academic history and cannot be deleted/);
  assert.match(routes, /SELECT \* FROM classes WHERE id=\? AND teacher_id=\? FOR UPDATE/);
  assert.match(routes, /UPDATE classes SET name=.*WHERE id=\? AND teacher_id=\?/s);
  assert.match(routes, /INSERT INTO audit_logs\(user_id,entity_type,entity_id,action,old_value,new_value\)/);
});

test('students retain access through active membership without class-status gating', async () => {
  let statement = '';
  const allowed = await studentHasAssessmentClass(async sql => {
    statement = sql.replace(/\s+/g, ' ');
    return [{ id: 12 }];
  }, 33, 21);
  assert.equal(allowed, true);
  assert.match(statement, /class_members cm ON cm\.class_id=c\.id AND cm\.student_id=\? AND cm\.status='active'/i);
  assert.doesNotMatch(statement, /c\.status/i);

  const attempts = await studentHasInProgressAssessment(async sql => {
    assert.match(sql, /status='in_progress'/);
    return [{ id: 44 }];
  }, 33, 21);
  assert.equal(attempts, true);
  const classRoutes = await fs.readFile(path.join(root, 'backend/src/routes/classes.routes.js'), 'utf8');
  assert.match(classRoutes, /router\.get\('\/:id\/history', requireRole\('teacher'\)/);
  assert.match(classRoutes, /router\.post\('\/:id\/members', requireRole\('teacher'\)/);
  assert.match(classRoutes, /router\.get\('\/:id\/students\/search', requireRole\('teacher'\)/);
});

test('assessment workflows no longer filter classes by the obsolete status', async () => {
  const routes = await fs.readFile(path.join(root, 'backend/src/routes/assessments.routes.js'), 'utf8');
  assert.doesNotMatch(routes, /classes[^`\n]*status='active'|c\.status='active'/i);
  assert.match(routes, /studentHasAssessmentClass\(query, a\.id, req\.user\.id\)/);
  assert.doesNotMatch(routes, /c\.status='archived'|c\.status='active'/);
  const submissions = await fs.readFile(path.join(root, 'backend/src/routes/submissions.routes.js'), 'utf8');
  assert.doesNotMatch(submissions, /c\.status|class is archived/i);
  const ai = await fs.readFile(path.join(root, 'backend/src/routes/ai.routes.js'), 'utf8');
  assert.match(ai, /SELECT id FROM classes WHERE id=\? AND teacher_id=\? FOR UPDATE/);
  assert.doesNotMatch(ai, /classes WHERE id=\? AND teacher_id=\? AND status='active'/);
});

test('delete-impact checks memberships, direct and assigned assessments, submissions and results', async () => {
  let statement = '';
  let params = [];
  const impact = await inspectClassDeletionImpact(async (sql, values) => {
    statement = sql.replace(/\s+/g, ' ');
    params = values;
    return [[{ assessment_count: '2', member_count: '4', submission_count: '7', result_count: '3' }], []];
  }, 12);
  assert.deepEqual(impact, { assessmentCount: 2, memberCount: 4, submissionCount: 7, resultCount: 3 });
  assert.match(statement, /FROM assessment_classes WHERE class_id=\?/i);
  assert.match(statement, /FROM assessments WHERE class_id=\?/i);
  assert.match(statement, /LEFT JOIN class_members cm ON cm\.class_id=c\.id/i);
  assert.match(statement, /LEFT JOIN submissions s ON s\.assessment_id=linked\.assessment_id/i);
  assert.match(statement, /LEFT JOIN results r ON r\.submission_id=s\.id/i);
  assert.deepEqual(params, [12, 12, 12]);
});

test('class deletion confirmation describes membership loss and blocks academic history', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/ClassesPage.jsx'), 'utf8');
  assert.match(page, /student membership\(s\).*Student accounts remain/s);
  assert.match(page, /associated assessment\(s\).*submission\(s\).*result\(s\)/s);
  assert.match(page, /confirmDisabled=\{deletingClass\|\|deleteImpactLoading\|\|Number\(classToDelete\?\.assessmentCount\|\|0\)>0\|\|Number\(classToDelete\?\.submissionCount\|\|0\)>0\|\|Number\(classToDelete\?\.resultCount\|\|0\)>0\}/);
  const routes = await fs.readFile(path.join(root, 'backend/src/routes/classes.routes.js'), 'utf8');
  assert.match(routes, /impact\.assessmentCount>0\|\|impact\.submissionCount>0\|\|impact\.resultCount>0/);
});

test('legacy class audit rows remain queryable and old actions are displayed generically', async () => {
  const routes = await fs.readFile(path.join(root, 'backend/src/routes/classes.routes.js'), 'utf8');
  assert.match(routes, /FROM audit_logs WHERE entity_type='class' AND entity_id=\? ORDER BY created_at DESC/);
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/ClassesPage.jsx'), 'utf8');
  assert.match(page, /Class activity recorded\./);
  assert.doesNotMatch(page, /Class archived\. Enrolled students were notified|Class restored\./);
  const notifications = await fs.readFile(path.join(root, 'frontend/src/pages/NotificationsPage.jsx'), 'utf8');
  assert.match(notifications, /notification\.type === 'class_archived'/);
  assert.match(notifications, /title: 'Class update'/);
  assert.doesNotMatch(notifications, /Your class was archived|was archived by the teacher/i);
});

test('legacy class migration only normalizes archived rows and preserves related records and audit history', async () => {
  const migration = await fs.readFile(path.join(root, 'database/migrations/2026_11_10_remove_class_archive_functionality.sql'), 'utf8');
  assert.match(migration, /UPDATE classes SET status='active' WHERE status='archived'/i);
  assert.doesNotMatch(migration, /DROP\s+TABLE|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE/i);
  const schema = await fs.readFile(path.join(root, 'database/assessly.sql'), 'utf8');
  assert.match(schema, /`status` enum\('active','archived'\) NOT NULL DEFAULT 'active'/);
  assert.match(schema, /class_members_ibfk_1[^;]*REFERENCES `classes` \(`id`\) ON DELETE CASCADE/is);
  assert.match(schema, /assessment_classes_ibfk_2[^;]*REFERENCES `classes` \(`id`\) ON DELETE CASCADE/is);
});

test('class archive routes are absent from the HTTP documentation', async () => {
  const docs = await fs.readFile(path.join(root, 'docs/API.md'), 'utf8');
  assert.doesNotMatch(docs, /POST \/classes\/:id\/(?:archive|restore)/i);
  assert.match(docs, /GET \/classes\/:id\/deletion-impact/);
  const runner = await fs.readFile(path.join(root, 'backend/scripts/migrations.js'), 'utf8');
  assert.match(runner, /2026_11_10_remove_class_archive_functionality\.sql/);
  assert.match(runner, /SELECT COUNT\(\*\) AS count FROM classes WHERE status='archived'/);
});
