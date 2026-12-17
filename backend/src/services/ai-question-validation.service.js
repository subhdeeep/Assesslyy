export const OBJECTIVE_QUESTION_TYPES = new Set([
  'mcq',
  'multiple_select',
  'true_false',
  'fill_blank'
]);

// Coding remains a recognised subjective type for existing assessment data,
// but it is deliberately excluded from AI_GENERATION_TYPES below for now.
export const SUBJECTIVE_QUESTION_TYPES = new Set([
  'short_answer',
  'long_answer',
  'coding'
]);

export const AI_QUESTION_TYPES = new Set([
  ...OBJECTIVE_QUESTION_TYPES,
  'short_answer',
  'long_answer'
]);

export const AI_GENERATION_TYPES = new Set([
  ...AI_QUESTION_TYPES,
  'mixed'
]);

const MIXED_TYPE_SEQUENCE = [
  'mcq',
  'short_answer',
  'multiple_select',
  'long_answer',
  'true_false',
  'fill_blank'
];

function validationError(code, message, status = 502, context = {}) {
  return Object.assign(new Error(message), {
    status,
    code: context.generation ? 'GEMINI_QUESTION_VALIDATION' : 'AI_QUESTION_VALIDATION',
    validation: { code, ...context }
  });
}

function answerValues(value) {
  const values = Array.isArray(value)
    ? value
    : String(value ?? '').split(/\s*\|\|\s*/);

  return values.map((item) => {
    if (item && typeof item === 'object') {
      return String(item.text ?? item.value ?? item.option ?? item.label ?? '').trim();
    }
    return String(item ?? '').trim();
  }).filter(Boolean);
}

function uniqueAnswers(values) {
  const seen = new Set();
  return values.filter((value) => {
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function firstUseful(...values) {
  return values.find((value) =>
    value !== undefined &&
    value !== null &&
    !(typeof value === 'string' && value.trim() === '') &&
    !(Array.isArray(value) && value.length === 0)
  );
}

function normalizedOptions(value) {
  if (!Array.isArray(value)) return [];
  return value.map((option) => {
    if (option && typeof option === 'object') {
      return String(option.text ?? option.option_text ?? option.value ?? option.option ?? option.label ?? '').trim();
    }
    return String(option ?? '').trim();
  });
}

function resolveOptionAnswer(answer, options) {
  const exact = options.find((item) => item.toLocaleLowerCase() === answer.toLocaleLowerCase());
  if (exact) return exact;

  const letter = answer.match(/^(?:option|choice)?\s*\(?([a-d])\)?[.):]?$/i)?.[1]?.toLocaleUpperCase();
  if (letter && options.length === 4) return options[letter.charCodeAt(0) - 65];
  return null;
}

function normalizeOptionAnswer(value, options, type, status, context) {
  const answers = answerValues(value);
  if (!answers.length) {
    throw validationError(
      'MISSING_CORRECT_ANSWER',
      `${type} questions are missing the required correct_answer field.`,
      status,
      { ...context, missingFields: ['correct_answer'] }
    );
  }

  const resolved = answers.map((answer) => {
    const option = resolveOptionAnswer(answer, options);
    if (!option) {
      throw validationError(
        'CORRECT_ANSWER_NOT_IN_OPTIONS',
        `The correct_answer for ${type.replace('_', ' ')} question ${context.questionIndex} does not match any option.`,
        status,
        { ...context, invalidAnswerReference: true }
      );
    }
    return option;
  });

  const unique = uniqueAnswers(resolved);
  if (type === 'mcq' && unique.length !== 1) {
    throw validationError(
      'MCQ_CORRECT_ANSWER_COUNT',
      `MCQ question ${context.questionIndex} must have exactly one correct answer.`,
      status,
      context
    );
  }
  return unique.join(' || ');
}

function normalizeQuestion(question, expectedType, status = 502, context = {}) {
  if (!question || typeof question !== 'object' || Array.isArray(question)) {
    throw validationError('QUESTION_NOT_OBJECT', `Question ${context.questionIndex} must be a JSON object.`, status, context);
  }

  const suppliedType = String(firstUseful(question.type, question.question_type) || '').trim();
  if (!suppliedType) {
    throw validationError(
      'MISSING_QUESTION_TYPE',
      `Question ${context.questionIndex} is missing the required type field.`,
      status,
      { ...context, missingFields: ['type'] }
    );
  }
  if (suppliedType !== expectedType) {
    throw validationError(
      'QUESTION_TYPE_MISMATCH',
      `Question ${context.questionIndex} has type ${suppliedType.replace('_', ' ')}; expected ${expectedType.replace('_', ' ')}.`,
      status,
      context
    );
  }

  const questionText = String(firstUseful(question.question, question.question_text) || '').trim();
  if (!questionText) {
    throw validationError(
      'MISSING_QUESTION_TEXT',
      `Question ${context.questionIndex} is missing the required question_text field.`,
      status,
      { ...context, missingFields: ['question_text'] }
    );
  }

  const marks = Number(question.marks);
  if (context.generation && (!Number.isFinite(marks) || marks <= 0)) {
    throw validationError(
      'QUESTION_MARKS_INVALID',
      `Question ${context.questionIndex} must include a positive numeric marks value.`,
      status,
      {
        ...context,
        missingFields: question.marks === undefined || question.marks === null || question.marks === ''
          ? ['marks']
          : []
      }
    );
  }

  const normalized = {
    type: expectedType,
    question: questionText,
    marks: Number.isFinite(marks) && marks > 0 ? marks : 1,
    difficulty: ['easy', 'medium', 'hard'].includes(question.difficulty) ? question.difficulty : 'medium',
    options: [],
    correctAnswer: '',
    explanation: String(question.explanation || '').trim()
  };

  // Short and long answers retain a suggested/reference answer for the
  // teacher's review. Coding remains recognised here for legacy records but
  // is not offered or accepted by the AI generation workflow.
  if (expectedType === 'short_answer' || expectedType === 'long_answer') {
    const referenceAnswer = firstUseful(
      question.correctAnswer,
      question.correct_answer,
      question.referenceAnswer,
      question.reference_answer,
      question.suggestedAnswer,
      question.suggested_answer,
      question.expectedAnswer,
      question.expected_answer,
      question.answer
    );
    normalized.correctAnswer = String(referenceAnswer ?? '').trim();
    if (!normalized.correctAnswer) {
      throw validationError(
        'SUBJECTIVE_ANSWER_MISSING',
        `${expectedType.replace('_', ' ')} question ${context.questionIndex} must include a suggested/reference answer.`,
        status,
        { ...context, missingFields: ['correct_answer'] }
      );
    }
    return normalized;
  }

  if (expectedType === 'coding') return normalized;

  if (expectedType === 'true_false') {
    const answer = String(firstUseful(question.correctAnswer, question.correct_answer, question.answer) ?? '')
      .trim()
      .toLocaleLowerCase();
    if (!['true', 'false'].includes(answer)) {
      throw validationError(
        'TRUE_FALSE_ANSWER_INVALID',
        `True / False question ${context.questionIndex} must include a boolean correct_answer.`,
        status,
        { ...context, missingFields: answer ? [] : ['correct_answer'] }
      );
    }
    normalized.options = ['True', 'False'];
    normalized.correctAnswer = answer === 'true' ? 'True' : 'False';
    return normalized;
  }

  if (expectedType === 'fill_blank') {
    const primary = answerValues(firstUseful(question.correctAnswer, question.correct_answer, question.answer));
    const alternatives = answerValues(firstUseful(question.acceptedAlternatives, question.accepted_alternatives));
    const answers = uniqueAnswers([...primary, ...alternatives]);
    if (!answers.length) {
      throw validationError(
        'FILL_BLANK_ANSWER_MISSING',
        `Fill in the blank question ${context.questionIndex} is missing its required suggested answer.`,
        status,
        { ...context, missingFields: ['correct_answer'] }
      );
    }
    normalized.correctAnswer = answers.join(' || ');
    return normalized;
  }

  const rawOptions = firstUseful(question.options, question.choices);
  const options = normalizedOptions(rawOptions);
  if (
    !Array.isArray(rawOptions) ||
    options.length !== 4 ||
    options.some((option) => !option) ||
    new Set(options.map((option) => option.toLocaleLowerCase())).size !== 4
  ) {
    const missing = !Array.isArray(rawOptions);
    throw validationError(
      missing ? 'OPTIONS_MISSING' : 'OPTIONS_INVALID',
      `${expectedType === 'mcq' ? 'MCQ' : 'Multiple-select'} question ${context.questionIndex} must have four distinct, non-empty options.`,
      status,
      { ...context, missingFields: missing ? ['options'] : [] }
    );
  }

  normalized.options = options;
  normalized.correctAnswer = normalizeOptionAnswer(
    firstUseful(question.correctAnswer, question.correct_answer, question.answer, question.answers),
    options,
    expectedType,
    status,
    context
  );
  return normalized;
}

export function plannedQuestionTypes(questionType, number) {
  const count = Math.max(1, Math.min(30, Number(number) || 10));
  if (!AI_GENERATION_TYPES.has(questionType)) {
    throw validationError('UNSUPPORTED_GENERATION_TYPE', 'Choose a supported question type.', 400);
  }
  if (questionType !== 'mixed') return Array(count).fill(questionType);
  return Array.from({ length: count }, (_, index) => MIXED_TYPE_SEQUENCE[index % MIXED_TYPE_SEQUENCE.length]);
}

export function requireSingleSourceFileId(sourceFileIds) {
  if (!Array.isArray(sourceFileIds) || sourceFileIds.length !== 1) {
    throw validationError('SOURCE_FILE_COUNT_INVALID', 'Each generation request must contain exactly one PDF.', 400);
  }
  const fileId = Number(sourceFileIds[0]);
  if (!Number.isSafeInteger(fileId) || fileId <= 0) {
    throw validationError('SOURCE_FILE_ID_INVALID', 'Upload and select one PDF before generating questions.', 400);
  }
  return fileId;
}

function questionArrayFrom(parsed, depth = 0) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object' || depth >= 3) return null;
  if (Array.isArray(parsed.questions)) return parsed.questions;
  if (Array.isArray(parsed.items)) return parsed.items;
  for (const wrapper of ['data', 'result', 'output', 'response']) {
    const nested = questionArrayFrom(parsed[wrapper], depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function normalizeGeneratedQuestions(parsed, { number, questionType }) {
  const plan = plannedQuestionTypes(questionType, number);
  const questions = questionArrayFrom(parsed);
  if (!questions) {
    throw validationError(
      'QUESTION_LIST_MISSING',
      'Gemini response is missing the required questions array.',
      502,
      { generation: true, missingFields: ['questions'] }
    );
  }
  if (questions.length !== plan.length) {
    throw validationError(
      'QUESTION_COUNT_MISMATCH',
      `Gemini returned ${questions.length}; exactly ${plan.length} questions were requested.`,
      502,
      { generation: true, expectedCount: plan.length, receivedCount: questions.length }
    );
  }
  return plan.map((type, index) => normalizeQuestion(
    questions[index],
    type,
    502,
    { generation: true, questionIndex: index + 1, questionType: type }
  ));
}

export function normalizeAiQuestionForStorage(question) {
  const type = String(question?.type || '').trim();
  if (!AI_QUESTION_TYPES.has(type)) {
    throw validationError('UNSUPPORTED_QUESTION_TYPE', 'Choose a supported question type for every question.', 400);
  }
  return normalizeQuestion(question, type, 400, { questionIndex: '?', questionType: type });
}
