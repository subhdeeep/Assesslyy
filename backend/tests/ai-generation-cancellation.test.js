import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatReviewedAnswer } from '../../frontend/src/utils/submission-review.js';
import { pdfCleanupErrorMessage } from '../../frontend/src/utils/pdf-cleanup.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('AI generation cancellation is versioned and detectable without applying migrations at startup', async () => {
  const migration = await fs.readFile(path.join(root, 'database/migrations/2026_11_11_ai_generation_cancellation.sql'), 'utf8');
  const runner = await fs.readFile(path.join(root, 'backend/scripts/migrations.js'), 'utf8');
  const server = await fs.readFile(path.join(root, 'backend/src/server.js'), 'utf8');
  assert.match(migration, /enum\('queued','processing','completed','failed','cancelled'\)/);
  assert.doesNotMatch(migration, /\b(DROP|DELETE|TRUNCATE)\b/i);
  assert.match(runner, /2026_11_11_ai_generation_cancellation\.sql/);
  assert.match(runner, /includes\("'cancelled'"\)/);
  assert.doesNotMatch(server, /migrations\.js|schema_migrations|runMigrations/i);
});

test('AI Studio can cancel a job and clearing the selected PDF is not permanent deletion', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/AIGeneratorPage.jsx'), 'utf8');
  assert.match(page, /Stop generation/);
  assert.match(page, /\/cancel/);
  assert.match(page, /Upload another PDF/);
  assert.match(page, /clearTeacherPdfSelection\(sessionStorage, setSourceFile\)/);
  assert.doesNotMatch(page, /Existing PDFs/);
  const clearHandler = page.match(/const removeSourceFile = async \(\) => \{([\s\S]*?)\n  \};/)?.[1] || '';
  assert.doesNotMatch(clearHandler, /api\.delete\(/);
  assert.match(page, /ConfirmModal open=\{deletePrompt\}/);
  const historyPage = await fs.readFile(path.join(root, 'frontend/src/pages/AIHistoryPage.jsx'), 'utf8');
  assert.doesNotMatch(historyPage, /files\.length\s*\/\s*5/);
});

test('students only receive published marks in submission history and review results', async () => {
  const submissions = await fs.readFile(path.join(root, 'backend/src/routes/submissions.routes.js'), 'utf8');
  const assessments = await fs.readFile(path.join(root, 'backend/src/routes/assessments.routes.js'), 'utf8');
  const results = await fs.readFile(path.join(root, 'backend/src/routes/results.routes.js'), 'utf8');
  const reviewPage = await fs.readFile(path.join(root, 'frontend/src/pages/SubmissionReviewPage.jsx'), 'utf8');
  assert.match(submissions, /LEFT JOIN results r ON r\.submission_id=s\.id AND r\.published_at IS NOT NULL/);
  assert.match(submissions, /LEFT JOIN results r ON r\.submission_id=s\.id AND r\.student_id=\? AND r\.published_at IS NOT NULL/);
  assert.match(submissions, /includeAnswers \|\| submission\.result_id \? ',is_correct' : ''/);
  assert.match(submissions, /s\.status='in_progress'/);
  assert.match(assessments, /You already used your one allowed attempt/);
  assert.match(results, /r\.published_at IS NOT NULL/);
  assert.match(reviewPage, /objective&&published&&q\.options/);
  assert.match(reviewPage, /formatReviewedAnswer\(q\)/);
});

test('student review displays selected option text, including multiple-select answers', () => {
  const options = [
    { id: 10, option_text: 'First answer' },
    { id: 11, option_text: 'Second answer' }
  ];
  assert.equal(formatReviewedAnswer({ type: 'mcq', selected_option: 11, options }), 'Second answer');
  assert.equal(formatReviewedAnswer({ type: 'true_false', selected_option: 10, options }), 'First answer');
  assert.equal(formatReviewedAnswer({ type: 'multiple_select', answer_text: '[10,11]', options }), 'First answer, Second answer');
  assert.equal(formatReviewedAnswer({ type: 'short_answer', answer_text: 'Written response', options }), 'Written response');
  assert.equal(formatReviewedAnswer({ options: [] }), 'Not answered');
});

test('PDF cleanup conflict is presented as a protected, recoverable state', () => {
  const message = pdfCleanupErrorMessage(Object.assign(new Error('conflict'), { status: 409 }));
  assert.match(message, /still in use/);
  assert.match(message, /has not been deleted/);
  assert.match(message, /failed AI history entry/);
  assert.equal(pdfCleanupErrorMessage(new Error('storage unavailable')), 'storage unavailable');
});
