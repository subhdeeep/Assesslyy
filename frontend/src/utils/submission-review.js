export function formatReviewedAnswer(question = {}) {
  const options = Array.isArray(question.options) ? question.options : [];
  if (question.type === 'multiple_select') {
    let selected;
    try {
      selected = Array.isArray(question.answer_text) ? question.answer_text : JSON.parse(question.answer_text || '[]');
    } catch {
      selected = [];
    }
    if (Array.isArray(selected)) {
      const selectedIds = new Set(selected.map(value => String(value)));
      const texts = options.filter(option => selectedIds.has(String(option.id))).map(option => option.option_text);
      if (texts.length) return texts.join(', ');
    }
  }

  if (question.selected_option != null) {
    const selected = options.find(option => String(option.id) === String(question.selected_option));
    if (selected?.option_text) return selected.option_text;
  }

  return question.answer_text || question.code_answer || 'Not answered';
}
