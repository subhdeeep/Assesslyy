import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Edit3, Plus, Search, Trash2, X } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import Loading from '../components/Loading';
import EmptyState from '../components/EmptyState';
import Modal from '../components/Modal';
import { navigate } from '../utils/router';

const emptyForm = {
  type: 'mcq',
  questionText: '',
  difficulty: 'medium',
  correctAnswer: '',
  explanation: '',
  topic: '',
  module: '',
  marks: 1,
  options: [
    { text: '', isCorrect: false },
    { text: '', isCorrect: false },
    { text: '', isCorrect: false },
    { text: '', isCorrect: false },
  ],
};
const needsOptions = (type) => ['mcq', 'multiple_select', 'true_false'].includes(type);
const normalizeChoiceOptions = (options = []) => {
  const normalized = Array.isArray(options)
    ? options.map((option) => ({
        text: option.option_text ?? option.text ?? '',
        isCorrect: Boolean(option.is_correct ?? option.isCorrect),
      }))
    : [];

  while (normalized.length < 4) {
    normalized.push({ text: '', isCorrect: false });
  }

  return normalized.slice(0, 4);
};

export default function QuestionBankPage({ onToast }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [choiceOptionsBackup, setChoiceOptionsBackup] = useState(null);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [createConfirm, setCreateConfirm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [paperTitle, setPaperTitle] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = () => {
    setLoading(true);
    return api
      .get('/question-bank')
      .then((d) => setItems(Array.isArray(d?.questions) ? d.questions : []))
      .catch((e) => onToast(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);
  const visible = useMemo(
    () =>
      items.filter((q) =>
        `${q.question_text} ${q.topic || ''} ${q.module || ''} ${q.type} ${q.source_type}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [items, search],
  );
  const selected = useMemo(
    () => selectedIds.map((id) => items.find((q) => Number(q.id) === Number(id))).filter(Boolean),
    [items, selectedIds],
  );
  const allSelected = visible.length > 0 && visible.every((q) => selectedIds.includes(Number(q.id)));

  const toggle = (id) =>
    setSelectedIds((prev) =>
      prev.includes(Number(id)) ? prev.filter((x) => x !== Number(id)) : [...prev, Number(id)],
    );
  const selectAll = () =>
    setSelectedIds((prev) => {
      const visibleIds = visible.map((q) => Number(q.id));
      const everyVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => prev.includes(id));
      return everyVisibleSelected
        ? prev.filter((id) => !visibleIds.includes(id))
        : [...new Set([...prev, ...visibleIds])];
    });
  const clearSelected = () => setSelectedIds([]);
  const moveSelected = (index, direction) => {
    const next = [...selectedIds];
    const swap = index + direction;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap], next[index]];
    setSelectedIds(next);
  };

  const openAdd = () => {
    setEditing(null);
    setChoiceOptionsBackup(null);
    setForm({ ...emptyForm, options: emptyForm.options.map((x) => ({ ...x })) });
    setOpen(true);
  };

  const openEdit = (q) => {
    const savedOptions = Array.isArray(q.options) && q.options.length ? q.options : [];
    const savedCorrectAnswer = String(q.correct_answer || '');
    const savedCorrectAnswerLower = savedCorrectAnswer.trim().toLowerCase();

    const options =
      q.type === 'true_false'
        ? [
            {
              text: 'True',
              isCorrect:
                savedCorrectAnswerLower === 'true' ||
                savedOptions.some(
                  (x) =>
                    String(x.option_text ?? x.text ?? '')
                      .trim()
                      .toLowerCase() === 'true' && Boolean(x.is_correct ?? x.isCorrect),
                ),
            },
            {
              text: 'False',
              isCorrect:
                savedCorrectAnswerLower === 'false' ||
                savedOptions.some(
                  (x) =>
                    String(x.option_text ?? x.text ?? '')
                      .trim()
                      .toLowerCase() === 'false' && Boolean(x.is_correct ?? x.isCorrect),
                ),
            },
          ]
        : normalizeChoiceOptions(savedOptions).map((option) => ({
            ...option,
            isCorrect:
              option.isCorrect ||
              savedCorrectAnswer
                .split('||')
                .some(
                  (answer) =>
                    answer.trim().toLowerCase() === option.text.trim().toLowerCase() &&
                    option.text.trim() !== '',
                ),
          }));

    setEditing(q);
    setChoiceOptionsBackup(q.type === 'true_false' ? emptyForm.options.map((x) => ({ ...x })) : null);
    setForm({
      type: q.type,
      questionText: q.question_text,
      difficulty: q.difficulty,
      correctAnswer: savedCorrectAnswer,
      explanation: q.explanation || '',
      topic: q.topic || '',
      module: q.module || '',
      marks: Number(q.default_marks || 1),
      options,
    });
    setOpen(true);
  };

  const changeQuestionType = (nextType) => {
    if (nextType === form.type) return;

    if (nextType === 'true_false') {
      // Keep the existing MCQ choices so switching back restores them.
      if (choiceOptionsBackup === null && form.type !== 'true_false') {
        setChoiceOptionsBackup(normalizeChoiceOptions(form.options));
      }
      setForm((current) => ({
        ...current,
        type: nextType,
        correctAnswer: '',
        options: [
          { text: 'True', isCorrect: false },
          { text: 'False', isCorrect: false },
        ],
      }));
      return;
    }

    if (nextType === 'mcq' || nextType === 'multiple_select') {
      const restoredOptions = normalizeChoiceOptions(
        choiceOptionsBackup !== null ? choiceOptionsBackup : form.options,
      );
      const correctAnswer = restoredOptions
        .filter((option) => option.isCorrect && option.text.trim())
        .map((option) => option.text.trim())
        .join(' || ');

      setForm((current) => ({
        ...current,
        type: nextType,
        options: restoredOptions,
        correctAnswer,
      }));
      setChoiceOptionsBackup(null);
      return;
    }

    // Keep any saved MCQ choices in the backup while the teacher switches
    // between written-answer types, and avoid carrying True/False as an answer.
    setForm((current) => ({
      ...current,
      type: nextType,
      correctAnswer: ['mcq', 'multiple_select', 'true_false'].includes(current.type)
        ? ''
        : current.correctAnswer,
    }));
  };

  const save = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        ...form,
        options: needsOptions(form.type) ? form.options : [],
      };
      if (editing) await api.put(`/question-bank/${editing.id}`, payload);
      else await api.post('/question-bank', payload);
      setOpen(false);
      onToast(editing ? 'Question updated' : 'Question added to Question Bank');
      load();
    } catch (e) {
      onToast(e.message);
    }
  };
  const remove = async (id) => {
    if (
      !window.confirm(
        'Permanently delete this question? This cannot be undone. Questions used in papers or student records cannot be deleted.',
      )
    )
      return;
    try {
      const result = await api.delete(`/question-bank/${id}`);
      setSelectedIds((prev) => prev.filter((x) => x !== Number(id)));
      onToast(
        result?.preservedForReferences
          ? 'Question removed from your Question Bank. Existing papers and student records are preserved.'
          : 'Question removed from your Question Bank and permanently deleted.',
      );
      load();
    } catch (e) {
      onToast(e.message);
    }
  };

  const createPaper = async () => {
    if (!selectedIds.length) return;
    const title = paperTitle.trim();
    if (!title) {
      onToast('Enter a question paper title.');
      return;
    }

    setCreating(true);
    try {
      await api.post(
        '/assessments/from-question-bank',
        {
          questionIds: selectedIds,
          title,
        },
        { timeout: 60000 },
      );
      setCreateConfirm(false);
      setSelectedIds([]);
      setPaperTitle('');
      onToast('Question paper draft created with the selected title.');
      navigate('/question-papers');
    } catch (e) {
      onToast(e.message);
    } finally {
      setCreating(false);
    }
  };

  const deleteUnusedQuestions = async () => {
    setDeleting(true);
    try {
      const result = await api.post('/question-bank/bulk-delete', {
        ids: items.map((question) => Number(question.id)),
      });
      setDeleteConfirm(false);
      setSelectedIds([]);
      const removed = Number(result?.removedFromBankCount || 0);
      const permanentlyDeleted = Number(result?.permanentlyDeletedCount || 0);
      const preserved = Number(result?.preservedCount || 0);
      onToast(
        `${removed} question(s) removed from your Question Bank. ${permanentlyDeleted} unused question(s) permanently deleted; ${preserved} question(s) preserved for existing papers or student records.`,
      );
      await load();
    } catch (e) {
      onToast(e.message);
    } finally {
      setDeleting(false);
    }
  };

  const updateOption = (i, patch) =>
    setForm((f) => ({ ...f, options: f.options.map((o, idx) => (idx === i ? { ...o, ...patch } : o)) }));
  return (
    <>
      <PageHeader
        eyebrow="Reusable content"
        title="Question Bank"
        actions={
          <div className="stack-actions-inline">
            <button className="btn btn-secondary" onClick={() => navigate('/ai-question-studio')}>
              <ArrowLeft size={15} /> AI Studio
            </button>
            <button className="btn btn-primary" onClick={openAdd}>
              <Plus size={16} /> Add question
            </button>
          </div>
        }
      />

      <div className="bank-toolbar glass-panel">
        <Search size={16} />
        <input
          className="bank-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search questions, topics, modules, or types..."
        />
        <span>{visible.length} questions</span>
        {visible.length > 0 && (
          <button type="button" className="small-link" onClick={selectAll}>
            {allSelected ? 'Deselect all' : 'Select all'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => setDeleteConfirm(true)}
          disabled={loading || items.length === 0 || deleting}
          title="Remove all questions from your Question Bank while preserving existing paper and student records."
        >
          <Trash2 size={14} /> Delete Questions
        </button>
      </div>

      {selected.length > 0 && (
        <section className="glass-panel selected-paper-box">
          <div className="section-head">
            <div>
              <strong>Selected questions for the next paper</strong>
              <span>{selected.length} selected · order below becomes paper order</span>
            </div>
            <div className="stack-actions-inline">
              <button className="btn btn-secondary" onClick={clearSelected}>
                <X size={14} /> Clear all
              </button>
              <button className="btn btn-primary" onClick={() => setCreateConfirm(true)}>
                <Plus size={14} /> Create Question Paper ({selected.length})
              </button>
            </div>
          </div>
          <div className="selected-paper-list">
            {selected.map((q, i) => (
              <div className="selected-paper-row" key={q.id}>
                <span className="selected-number">{i + 1}</span>
                <div>
                  <strong>{q.question_text}</strong>
                  <span>
                    {q.type.replace('_', ' ')} · {Number(q.default_marks || 1)} mark
                    {Number(q.default_marks || 1) === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="bank-actions">
                  <button
                    className="icon-btn"
                    disabled={i === 0}
                    onClick={() => moveSelected(i, -1)}
                    title="Move up"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={i === selected.length - 1}
                    onClick={() => moveSelected(i, 1)}
                    title="Move down"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button className="icon-btn danger-icon" onClick={() => toggle(q.id)} title="Remove">
                    <X size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {loading ? (
        <Loading />
      ) : visible.length ? (
        <div className="generated-list">
          {visible.map((q, index) => {
            const used = Number(q.usage_count || 0) > 0;
            const checked = selectedIds.includes(Number(q.id));
            return (
              <div
                className={`glass-panel generated-question ${checked ? 'selected-bank-question' : ''}`}
                key={q.id}
              >
                <div className="question-top">
                  <input
                    aria-label={`Select question ${index + 1}`}
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(q.id)}
                  />
                  <span>Q{index + 1}</span>
                  <span className="type-badge">{q.type.replace('_', ' ')}</span>
                  <span className="marks">{Number(q.default_marks || 1)} marks</span>
                  <span className="marks">{q.source_type}</span>
                  <span className="marks">{used ? `Used ${q.usage_count}x` : 'Unused'}</span>
                  <div className="bank-actions">
                    <button className="icon-btn" onClick={() => openEdit(q)} title="Edit">
                      <Edit3 size={14} />
                    </button>
                    <button
                      className="icon-btn danger-icon"
                      disabled={used}
                      onClick={() => remove(q.id)}
                      title={used ? 'Used in a paper' : 'Delete'}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                <p>{q.question_text}</p>
                <div className="question-source-line">
                  <span>{q.topic || 'No topic'}</span>
                  <span>{q.module || 'No module'}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title="Your Question Bank is empty"
          text="Generate questions in AI Studio or add a question manually. Approved questions stay here until you use them in a paper."
        />
      )}

      <Modal
        open={createConfirm}
        title="Create this question paper?"
        onClose={() => !creating && setCreateConfirm(false)}
      >
        <div className="auth-form">
          <p className="muted-text" style={{ textAlign: 'left' }}>
            The {selectedIds.length} selected question(s) will be copied into a new draft in the exact order
            shown above. You can assign the class, exam type, duration, and schedule next.
          </p>
          <label>
            Question paper title
            <input
              className="input"
              value={paperTitle}
              onChange={(event) => setPaperTitle(event.target.value)}
              placeholder="e.g. Machine Learning Unit Test"
              maxLength={220}
              required
              autoFocus
              disabled={creating}
            />
          </label>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCreateConfirm(false)}
              disabled={creating}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={createPaper}
              disabled={creating || !paperTitle.trim()}
            >
              {creating ? 'Creating…' : 'Create Question Paper'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleteConfirm}
        title="Delete Question Bank questions?"
        onClose={() => !deleting && setDeleteConfirm(false)}
      >
        <div className="auth-form">
          <p className="muted-text" style={{ textAlign: 'left' }}>
            This removes all listed questions from your Question Bank. Unused question records are permanently
            deleted. Questions already used in papers or linked to student answers or evaluations are removed
            from the bank but their original records are preserved, so existing papers, submissions, and
            results remain intact.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDeleteConfirm(false)}
              disabled={deleting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={deleteUnusedQuestions}
              disabled={deleting || items.length === 0}
            >
              <Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete Questions'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={open} title={editing ? 'Edit question' : 'Add question'} onClose={() => setOpen(false)}>
        <form className="auth-form" onSubmit={save}>
          <label>
            Question type
            <select className="input" value={form.type} onChange={(e) => changeQuestionType(e.target.value)}>
              <option value="mcq">MCQ</option>
              <option value="multiple_select">Multiple select</option>
              <option value="true_false">True / False</option>
              <option value="fill_blank">Fill in the blank</option>
              <option value="short_answer">Short answer</option>
              <option value="long_answer">Long answer</option>
            </select>
          </label>
          <label>
            Question
            <textarea
              className="input textarea"
              value={form.questionText}
              onChange={(e) => setForm({ ...form, questionText: e.target.value })}
              required
            />
          </label>
          <div className="two-inputs">
            <label>
              Marks
              <input
                className="input"
                type="number"
                min="1"
                value={form.marks}
                onChange={(e) => setForm({ ...form, marks: e.target.value })}
              />
            </label>
            <label>
              Difficulty
              <select
                className="input"
                value={form.difficulty}
                onChange={(e) => setForm({ ...form, difficulty: e.target.value })}
              >
                <option>easy</option>
                <option>medium</option>
                <option>hard</option>
              </select>
            </label>
          </div>
          <div className="two-inputs">
            <label>
              Topic
              <input
                className="input"
                value={form.topic}
                onChange={(e) => setForm({ ...form, topic: e.target.value })}
              />
            </label>
            <label>
              Module / Unit
              <input
                className="input"
                value={form.module}
                onChange={(e) => setForm({ ...form, module: e.target.value })}
              />
            </label>
          </div>
          {needsOptions(form.type) && (
            <div className="manual-options">
              {form.options.map((o, i) => (
                <div className="manual-option-row" key={i}>
                  <input
                    className="input"
                    value={o.text}
                    onChange={(e) => updateOption(i, { text: e.target.value })}
                    placeholder={`Option ${i + 1}`}
                  />
                  <button
                    type="button"
                    className={`check-option ${o.isCorrect ? 'selected' : ''}`}
                    onClick={() =>
                      setForm((f) => {
                        const options = f.options.map((x, idx) =>
                          f.type === 'multiple_select'
                            ? idx === i
                              ? { ...x, isCorrect: !x.isCorrect }
                              : x
                            : { ...x, isCorrect: idx === i },
                        );
                        const correct = options
                          .filter((x) => x.isCorrect)
                          .map((x) => x.text)
                          .filter(Boolean);
                        return { ...f, options, correctAnswer: correct.join(' || ') };
                      })
                    }
                  >
                    {o.isCorrect ? 'Correct' : 'Mark correct'}
                  </button>
                </div>
              ))}
            </div>
          )}
          {!needsOptions(form.type) && (
            <label>
              Correct / expected answer
              <textarea
                className="input textarea"
                value={form.correctAnswer}
                onChange={(e) => setForm({ ...form, correctAnswer: e.target.value })}
              />
            </label>
          )}
          <button className="btn btn-primary wide">{editing ? 'Save changes' : 'Add question'}</button>
        </form>
      </Modal>
    </>
  );
}
