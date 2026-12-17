import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAiQuestionForStorage,
  normalizeGeneratedQuestions,
  plannedQuestionTypes,
  requireSingleSourceFileId
} from '../src/services/ai-question-validation.service.js';
import { matchesAcceptedAnswer } from '../src/services/submission.service.js';

const fourOptions = ['Choice A', 'Choice B', 'Choice C', 'Choice D'];

test('single-file validation accepts one valid id and rejects zero or multiple ids', () => {
  assert.equal(requireSingleSourceFileId(['42']), 42);
  assert.throws(() => requireSingleSourceFileId([]), { status: 400 });
  assert.throws(() => requireSingleSourceFileId([42, 43]), /exactly one PDF/);
  assert.throws(() => requireSingleSourceFileId(['invalid']), { status: 400 });
});

test('MCQ generation requires four options and one matching correct answer', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'mcq', question: 'Which choice is correct?', marks: 2, difficulty: 'easy',
    options: fourOptions, correctAnswer: 'Choice B', explanation: 'It matches the source.'
  }] }, { number: 1, questionType: 'mcq' });
  assert.equal(question.correctAnswer, 'Choice B');
  assert.equal(question.options.length, 4);
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{
    type: 'mcq', question: 'Invalid answer?', marks: 1, options: fourOptions, correctAnswer: 'Choice X'
  }] }, { number: 1, questionType: 'mcq' }), error => error.validation?.code === 'CORRECT_ANSWER_NOT_IN_OPTIONS' && error.validation.invalidAnswerReference === true);
});

test('snake_case Gemini fields and letter references normalize without weakening answer validation', () => {
  const [question] = normalizeGeneratedQuestions({ data: { questions: [{
    type: 'mcq', question_text: 'Which choice is correct?', marks: 2,
    options: fourOptions, correct_answer: 'Option B'
  }] } }, { number: 1, questionType: 'mcq' });
  assert.equal(question.question, 'Which choice is correct?');
  assert.equal(question.correctAnswer, 'Choice B');
  assert.deepEqual(question.options, fourOptions);
});

test('MCQ diagnostics identify a missing correct_answer field', () => {
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{
    type: 'mcq', question_text: 'Choose one.', marks: 1, options: fourOptions
  }] }, { number: 1, questionType: 'mcq' }), error => {
    assert.equal(error.validation?.code, 'MISSING_CORRECT_ANSWER');
    assert.equal(error.validation?.questionIndex, 1);
    assert.deepEqual(error.validation?.missingFields, ['correct_answer']);
    return true;
  });
});

test('MCQ diagnostics identify missing options and invalid answer references', () => {
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{
    type: 'mcq', question_text: 'Choose one.', marks: 1, correct_answer: 'Choice A'
  }] }, { number: 1, questionType: 'mcq' }), error => error.validation?.code === 'OPTIONS_MISSING' && error.validation.missingFields.includes('options'));
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{
    type: 'mcq', question_text: 'Choose one.', marks: 1, options: fourOptions, correct_answer: 'Not an option'
  }] }, { number: 1, questionType: 'mcq' }), error => error.validation?.code === 'CORRECT_ANSWER_NOT_IN_OPTIONS' && error.validation.questionType === 'mcq');
});

test('generation rejects missing or mismatched question types and non-exact question counts', () => {
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{ question_text: 'No type.' }] }, { number: 1, questionType: 'mcq' }), error => error.validation?.code === 'MISSING_QUESTION_TYPE');
  assert.throws(() => normalizeGeneratedQuestions({ questions: [{ type: 'short_answer', question_text: 'Wrong type.' }] }, { number: 1, questionType: 'mcq' }), error => error.validation?.code === 'QUESTION_TYPE_MISMATCH');
  assert.throws(() => normalizeGeneratedQuestions({ questions: [
    { type: 'short_answer', question_text: 'One.' }, { type: 'short_answer', question_text: 'Two.' }
  ] }, { number: 1, questionType: 'short_answer' }), error => error.validation?.code === 'QUESTION_COUNT_MISMATCH' && error.validation.receivedCount === 2);
});

test('generated questions require a positive numeric marks value', () => {
  for (const marks of [undefined, 0, -1, 'not-a-number']) {
    const question = { type: 'short_answer', question_text: 'Explain the concept.' };
    if (marks !== undefined) question.marks = marks;
    assert.throws(() => normalizeGeneratedQuestions({ questions: [question] }, { number: 1, questionType: 'short_answer' }), error =>
      error.validation?.code === 'QUESTION_MARKS_INVALID' && error.validation.missingFields.includes('marks') === (marks === undefined));
  }
  const [valid] = normalizeGeneratedQuestions({ questions: [{ type: 'short_answer', question_text: 'Explain the concept.', marks: 2 }] }, { number: 1, questionType: 'short_answer' });
  assert.equal(valid.marks, 2);
});

test('multiple-select stores one or more matching correct options', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'multiple_select', question: 'Select the valid choices.', marks: 1, options: fourOptions,
    correctAnswer: 'Choice A || Choice D'
  }] }, { number: 1, questionType: 'multiple_select' });
  assert.equal(question.correctAnswer, 'Choice A || Choice D');
});

test('multiple-select accepts an array of exact correct option texts', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'multiple_select', question_text: 'Select the valid choices.', marks: 1, options: fourOptions,
    correct_answer: ['Choice A', 'Choice D']
  }] }, { number: 1, questionType: 'multiple_select' });
  assert.equal(question.correctAnswer, 'Choice A || Choice D');
});

test('true/false uses the existing two-option answer-key structure', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'true_false', question: 'A true statement.', marks: 1, correctAnswer: true
  }] }, { number: 1, questionType: 'true_false' });
  assert.deepEqual(question.options, ['True', 'False']);
  assert.equal(question.correctAnswer, 'True');
});

test('fill-in-the-blank keeps accepted alternatives in the existing answer field', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'fill_blank', question: 'Water freezes at ___ °C.', marks: 1, correctAnswer: '0',
    acceptedAlternatives: ['zero', '0.0']
  }] }, { number: 1, questionType: 'fill_blank' });
  assert.equal(question.correctAnswer, '0 || zero || 0.0');
  assert.equal(matchesAcceptedAnswer(' ZERO ', question.correctAnswer), true);
  assert.equal(matchesAcceptedAnswer('10', question.correctAnswer), false);
});

test('subjective types do not retain answer keys, options, or explanations', () => {
  const [question] = normalizeGeneratedQuestions({ questions: [{
    type: 'coding', question: 'Write a program that sorts a list.', marks: 5,
    correctAnswer: 'Reference source code', explanation: 'Expected solution steps.',
    options: fourOptions
  }] }, { number: 1, questionType: 'coding' });
  assert.equal(question.type, 'coding');
  assert.equal(question.correctAnswer, '');
  assert.equal(question.explanation, '');
  assert.deepEqual(question.options, []);
  assert.deepEqual(normalizeAiQuestionForStorage(question), question);
});

test('mixed generation follows a balanced per-question type plan', () => {
  assert.deepEqual(plannedQuestionTypes('mixed', 4), ['mcq', 'short_answer', 'multiple_select', 'long_answer']);
  const [mcq, written, multi] = normalizeGeneratedQuestions({ questions: [
    { type: 'mcq', question: 'Choose one.', marks: 1, options: fourOptions, correctAnswer: 'Choice A' },
    { type: 'short_answer', question: 'Explain the idea.', marks: 1, correctAnswer: 'Must be discarded.', explanation: 'Also discarded.' },
    { type: 'multiple_select', question: 'Choose all.', marks: 1, options: fourOptions, correctAnswer: 'Choice B || Choice C' }
  ] }, { number: 3, questionType: 'mixed' });
  assert.deepEqual([mcq.type, written.type, multi.type], ['mcq', 'short_answer', 'multiple_select']);
  assert.equal(written.correctAnswer, '');
  assert.equal(written.explanation, '');
  assert.equal(multi.correctAnswer, 'Choice B || Choice C');
});
