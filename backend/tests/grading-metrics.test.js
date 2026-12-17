import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateResultMetrics, gradeSubmission } from '../src/services/submission.service.js';

test('result metrics clamp negative marking totals at zero and use the shared grade scale', () => {
  assert.deepEqual(calculateResultMetrics(20, -2.5), {
    obtained: 0,
    total: 20,
    percentage: 0,
    grade: 'F'
  });
  assert.deepEqual(calculateResultMetrics(20, 18), {
    obtained: 18,
    total: 20,
    percentage: 90,
    grade: 'A+'
  });
});

test('result metrics handle zero or invalid totals consistently', () => {
  assert.deepEqual(calculateResultMetrics(0, 5), {
    obtained: 5,
    total: 0,
    percentage: 0,
    grade: 'F'
  });
  assert.deepEqual(calculateResultMetrics('invalid', -1), {
    obtained: 0,
    total: 0,
    percentage: 0,
    grade: 'F'
  });
});

test('objective grading uses saved keys and leaves subjective answers for manual marking', async () => {
  const writes = [];
  const questions = [
    { assessment_question_id: 11, question_id: 1, marks: 2, type: 'mcq', selected_option: 101, negative_marking: 1 },
    { assessment_question_id: 12, question_id: 2, marks: 2, type: 'multiple_select', answer_text: '[201,202]', negative_marking: 0 },
    { assessment_question_id: 13, question_id: 3, marks: 2, type: 'fill_blank', answer_text: '  HTTP ', correct_answer: 'http || HyperText Transfer Protocol', negative_marking: 0 },
    { assessment_question_id: 14, question_id: 4, marks: 5, type: 'short_answer', negative_marking: 0 },
    { assessment_question_id: 15, question_id: 5, marks: 2, type: 'mcq', selected_option: 999, negative_marking: 1 }
  ];
  const conn = {
    async execute(sql, params) {
      if (/^\s*SELECT aq\.id assessment_question_id/.test(sql)) return [questions];
      if (/SELECT id FROM assessment_question_options/.test(sql)) {
        const keys = { 11: [101], 12: [201, 202], 13: [], 15: [105] };
        return [(keys[params[0]] || []).map(id => ({ id }))];
      }
      writes.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
  };

  const result = await gradeSubmission(conn, 77, 9);
  assert.deepEqual(result, { objectiveScore: 5.5, manualCount: 1 });
  assert.equal(writes.filter(write => write.sql.includes('VALUES(?,?,?,?,?,1,1)')).length, 4);
  assert.equal(writes.some(write => /VALUES\(\?,\?,\?,\?,0,0,0\)/.test(write.sql)), true);
  assert.equal(writes.some(write => write.params.includes(-0.5)), true);
});
