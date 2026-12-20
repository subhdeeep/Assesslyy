import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Circle,
  Clock3,
  Pencil,
  Eye,
  EyeOff,
  History,
  FileDown,
  FileText,
  Image as ImageIcon,
  LockKeyhole,
  Save,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import PageHeader from '../components/PageHeader';
import Loading from '../components/Loading';
import ConfirmModal from '../components/ConfirmModal';
import { api } from '../services/api';
import { navigate } from '../utils/router';

const AUTO_TYPES = new Set(['mcq', 'true_false', 'multiple_select', 'fill_blank']);
const MAX_TEXT_PREVIEW = 1_000_000;

function getAttachmentPreviewKind(attachment) {
  const mime = String(attachment?.mime_type || '')
    .toLowerCase()
    .split(';')[0]
    .trim();
  const name = String(attachment?.original_name || '').toLowerCase();
  const extension = name.includes('.') ? name.split('.').pop() : '';

  if (
    ['image/png', 'image/jpeg', 'image/webp'].includes(mime) ||
    ['png', 'jpg', 'jpeg', 'webp'].includes(extension)
  )
    return 'image';
  if (mime === 'application/pdf' || extension === 'pdf') return 'pdf';
  if (['text/plain', 'text/markdown', 'text/csv'].includes(mime) || ['txt', 'md', 'csv'].includes(extension))
    return 'text';
  return null;
}

export default function EvaluationPage({ id, onToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [statusOverrides, setStatusOverrides] = useState({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    setStatusOverrides({});
    api
      .get(`/submissions/${id}`)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        if (active) onToast(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  const save = async (question, marks, feedback, reason = '') => {
    setSaving(question.id);
    try {
      await api.put(
        `/evaluations/submissions/${id}/questions/${question.id}`,
        {
          awardedMarks: marks,
          feedback,
          reason,
        },
        {
          timeout: 60000,
          timeoutMessage: 'Saving correction timed out. Check the saved marks before retrying.',
        },
      );
      setStatusOverrides((current) => ({ ...current, [question.id]: 'marked' }));
      onToast(reason ? 'Correction saved and result recalculated' : 'Marks saved');
      try {
        const refreshed = await api.get(`/submissions/${id}`);
        setData(refreshed);
      } catch {
        // The mark save has already succeeded; leave the local completion state intact.
      }
      return true;
    } catch (error) {
      onToast(error.message);
      return false;
    } finally {
      setSaving(null);
    }
  };

  const publish = async () => {
    try {
      await api.post(`/evaluations/submissions/${id}/publish-result`, {});
      onToast('Result published');
      const refreshed = await api.get(`/submissions/${id}`);
      setData(refreshed);
    } catch (error) {
      onToast(error.message);
    }
  };

  if (loading) return <Loading text="Loading submission for evaluation..." />;
  if (!data) return null;

  const questionStatuses = data.questions.map((question, index) => ({
    question,
    index,
    status: statusOverrides[question.id] || getPersistedQuestionStatus(question),
  }));
  const completed = questionStatuses.filter(
    (item) => item.status === 'marked' || item.status === 'auto',
  ).length;
  const pending = questionStatuses.filter((item) => item.status === 'pending').length;
  const unsaved = questionStatuses.filter((item) => item.status === 'unsaved').length;
  const totalQuestions = questionStatuses.length;

  const jumpToQuestion = (index) => {
    document
      .getElementById(`evaluation-question-${index + 1}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <PageHeader
        eyebrow="Teacher evaluation"
        title={`Evaluate ${data.submission.student_name}`}
        description={`${data.submission.title} · ${data.submission.class_name} · Attempt #${data.submission.attempt_number}`}
        actions={
          <div className="header-actions">
            <button className="btn btn-secondary" onClick={() => navigate('/results')}>
              <ArrowLeft size={16} /> Back to results
            </button>
            <button
              className="btn btn-primary"
              disabled={pending > 0 || unsaved > 0 || !!data.result}
              onClick={() => setConfirm(true)}
            >
              <Send size={16} />
              {data.result ? 'Result published' : 'Publish result'}
            </button>
          </div>
        }
      />

      <section className="evaluation-progress glass-panel" aria-label="Evaluation progress">
        <div className="evaluation-progress-heading">
          <div>
            <strong>Question status</strong>
            <span>
              {completed} of {totalQuestions} questions completed
            </span>
          </div>
          <strong className="evaluation-progress-total">
            {completed}/{totalQuestions}
          </strong>
        </div>
        <div
          className="evaluation-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={totalQuestions || 1}
          aria-valuenow={completed}
          aria-label="Completed questions"
        >
          <span style={{ width: `${totalQuestions ? (completed / totalQuestions) * 100 : 0}%` }} />
        </div>
        <div className="evaluation-progress-summary">
          <span className="is-complete">
            <CheckCircle2 size={13} /> {completed} Completed
          </span>
          <span className="is-pending">
            <Clock3 size={13} /> {pending} Pending
          </span>
          <span className="is-unsaved">
            <Pencil size={13} /> {unsaved} Unsaved
          </span>
        </div>
        <div
          className={`evaluation-question-map${totalQuestions > 50 ? ' is-scrollable' : ''}`}
          role="group"
          aria-label="Jump to a question"
        >
          {questionStatuses.map(({ question, index, status }) => (
            <button
              key={question.id}
              type="button"
              className={`evaluation-question-chip status-${status}`}
              onClick={() => jumpToQuestion(index)}
              title={`Question ${index + 1}: ${getQuestionStatusLabel(status)}`}
              aria-label={`Go to question ${index + 1}, ${getQuestionStatusLabel(status)}`}
            >
              <span>Q{index + 1}</span>
              <QuestionStatusIcon status={status} />
            </button>
          ))}
        </div>
        <div className="evaluation-progress-legend">
          <span className="legend-marked">
            <CheckCircle2 size={12} /> Marked
          </span>
          <span className="legend-auto">
            <LockKeyhole size={12} /> Auto-graded
          </span>
          <span className="legend-unsaved">
            <Pencil size={12} /> Unsaved
          </span>
          <span className="legend-pending">
            <Circle size={12} /> Pending
          </span>
        </div>
      </section>

      <div className="evaluation-list">
        {data.questions.map((question, index) => {
          const objective = AUTO_TYPES.has(question.type);
          const answer =
            question.answer_text ||
            question.code_answer ||
            (question.selected_option ? `Option ${question.selected_option}` : 'Not answered');
          const questionStatus = questionStatuses[index].status;

          return (
            <article
              className="glass-panel evaluation-card"
              id={`evaluation-question-${index + 1}`}
              key={question.id}
            >
              <div className="evaluation-head">
                <div>
                  <span className="question-kicker">Question {index + 1}</span>
                  <span className="question-type">{question.type.replace('_', ' ')}</span>
                  <QuestionStatusBadge status={questionStatus} />
                </div>
                <span className="question-marks">Max {Number(question.marks).toFixed(2)}</span>
              </div>

              <h3>{question.question_text}</h3>

              <div className="student-answer">
                <span>Student answer</span>
                <div>{answer}</div>
              </div>

              {question.attachment && (
                <StudentAttachmentPreview attachment={question.attachment} onToast={onToast} />
              )}
              <QuestionCorrectionHistory
                items={(data.correctionHistory || []).filter(
                  (item) => Number(item.questionId) === Number(question.id),
                )}
                maxMarks={question.marks}
              />

              {objective ? (
                <div className="auto-grade-box">
                  <CheckCircle2 size={17} />
                  <div>
                    <strong>Automatically graded</strong>
                    <span>
                      {question.graded
                        ? `${question.awarded_marks}/${question.marks} awarded`
                        : 'Awaiting auto-grade'}
                    </span>
                  </div>
                  <LockKeyhole size={15} />
                </div>
              ) : (
                <ManualEvaluation
                  q={question}
                  submissionId={id}
                  saving={saving === question.id}
                  onSave={save}
                  onStatusChange={(questionId, status) =>
                    setStatusOverrides((current) => ({ ...current, [questionId]: status }))
                  }
                  onToast={onToast}
                />
              )}
            </article>
          );
        })}
      </div>

      <ConfirmModal
        open={confirm}
        title="Publish result?"
        message="The student will receive the result notification and see the published score in their records."
        confirmLabel="Publish result"
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          setConfirm(false);
          await publish();
        }}
      />
    </>
  );
}

function isQuestionGraded(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function getPersistedQuestionStatus(question) {
  if (!isQuestionGraded(question.graded)) return 'pending';
  return question.is_auto_graded || AUTO_TYPES.has(question.type) ? 'auto' : 'marked';
}

function getQuestionStatusLabel(status) {
  return (
    { marked: 'Marked', auto: 'Auto-graded', unsaved: 'Unsaved changes', pending: 'Pending' }[status] ||
    'Pending'
  );
}

function QuestionStatusIcon({ status }) {
  if (status === 'marked') return <CheckCircle2 size={14} aria-hidden="true" />;
  if (status === 'auto') return <LockKeyhole size={13} aria-hidden="true" />;
  if (status === 'unsaved') return <Pencil size={13} aria-hidden="true" />;
  return <Circle size={13} aria-hidden="true" />;
}

function QuestionStatusBadge({ status }) {
  return (
    <span className={`evaluation-status-badge status-${status}`}>
      <QuestionStatusIcon status={status} /> {getQuestionStatusLabel(status)}
    </span>
  );
}

function QuestionCorrectionHistory({ items, maxMarks }) {
  if (!items?.length) return null;
  return (
    <details className="correction-history">
      <summary>
        <History size={14} /> Correction history ({items.length})
      </summary>
      <div className="correction-history-list">
        {items.map((item) => (
          <article className="correction-history-item" key={item.id}>
            <div className="correction-history-top">
              <strong>
                {Number(item.previousMarks).toFixed(2)} → {Number(item.correctedMarks).toFixed(2)}{' '}
                <span>/ {Number(maxMarks).toFixed(2)}</span>
              </strong>
              <time>{formatCorrectionDate(item.createdAt)}</time>
            </div>
            <p>{item.reason || 'Marks corrected after rechecking.'}</p>
            {String(item.previousFeedback || '') !== String(item.correctedFeedback || '') && (
              <div className="correction-feedback-diff">
                <span>Previous feedback: {item.previousFeedback || 'None'}</span>
                <span>Updated feedback: {item.correctedFeedback || 'None'}</span>
              </div>
            )}
            <small>Updated by {item.teacherName}</small>
          </article>
        ))}
      </div>
    </details>
  );
}

function formatCorrectionDate(value) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
}

function StudentAttachmentPreview({ attachment, onToast }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const expectedKind = getAttachmentPreviewKind(attachment);

  useEffect(
    () => () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    },
    [preview?.url],
  );

  const openPreview = async () => {
    setOpen(true);
    if (preview || loading) return;

    setLoading(true);
    setError('');
    try {
      const blob = await api.blob(`/files/${attachment.id}/preview`, { timeout: 60000 });
      const actualKind = getAttachmentPreviewKind({
        mime_type: blob.type || attachment.mime_type,
        original_name: attachment.original_name,
      });

      if (!actualKind)
        throw new Error('Preview is not available for this file type. Download the file to open it.');

      if (actualKind === 'text') {
        const contents = await blob.text();
        setPreview({
          kind: 'text',
          text: contents.slice(0, MAX_TEXT_PREVIEW),
          truncated: contents.length > MAX_TEXT_PREVIEW,
        });
      } else {
        setPreview({ kind: actualKind, url: URL.createObjectURL(blob) });
      }
    } catch (previewError) {
      setError(previewError.message || 'Could not preview this attachment.');
    } finally {
      setLoading(false);
    }
  };

  const downloadAttachment = async () => {
    try {
      await api.download(`/files/${attachment.id}/download`);
    } catch (downloadError) {
      onToast(downloadError.message || 'Download failed.');
    }
  };

  return (
    <>
      <div className="attachment-preview-row">
        <span>
          Student attachment: <strong>{attachment.original_name}</strong>
        </span>
        <div className="attachment-preview-actions">
          {expectedKind ? (
            <button className="small-link" type="button" onClick={open ? () => setOpen(false) : openPreview}>
              {open ? <EyeOff size={13} /> : <Eye size={13} />}
              {open ? 'Hide preview' : 'Preview'}
            </button>
          ) : (
            <span className="attachment-preview-unavailable">Preview unavailable for this format</span>
          )}
          <button className="small-link" type="button" onClick={downloadAttachment}>
            <FileDown size={13} /> Download
          </button>
        </div>
      </div>

      {open && (
        <section className="attachment-inline-preview" aria-label={`Preview of ${attachment.original_name}`}>
          <div className="attachment-inline-preview-head">
            <span>
              {expectedKind === 'image' ? <ImageIcon size={14} /> : <FileText size={14} />}
              Preview · {attachment.original_name}
            </span>
            <button
              className="small-link"
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close attachment preview"
            >
              <X size={14} /> Close
            </button>
          </div>

          {loading ? (
            <div className="attachment-preview-state">Loading attachment preview…</div>
          ) : error ? (
            <div className="attachment-preview-state attachment-preview-error">{error}</div>
          ) : preview?.kind === 'image' ? (
            <div className="attachment-preview-image-wrap">
              <img
                className="attachment-preview-image"
                src={preview.url}
                alt={`Student attachment ${attachment.original_name}`}
              />
            </div>
          ) : preview?.kind === 'pdf' ? (
            <iframe
              className="attachment-preview-pdf"
              title={`PDF preview: ${attachment.original_name}`}
              src={preview.url}
            />
          ) : preview?.kind === 'text' ? (
            <div className="attachment-preview-text-wrap">
              <pre className="attachment-preview-text">{preview.text}</pre>
              {preview.truncated && (
                <p className="attachment-preview-truncated">
                  Preview limited to the first 1 MB of text. Download the file to see the full content.
                </p>
              )}
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}

function ManualEvaluation({ q, submissionId, saving, onSave, onStatusChange, onToast }) {
  const [marks, setMarks] = useState(q.awarded_marks ?? 0);
  const [feedback, setFeedback] = useState(q.feedback || '');
  const [suggestion, setSuggestion] = useState(
    q.ai_suggested_marks === null || q.ai_suggested_marks === undefined
      ? null
      : {
          suggestedMarks: Number(q.ai_suggested_marks),
          feedback: q.ai_suggested_feedback || '',
          rationale: '',
        },
  );
  const [suggesting, setSuggesting] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionReason, setCorrectionReason] = useState('');

  const reportDraftStatus = (nextMarks, nextFeedback) => {
    const originalMarks = Number(q.awarded_marks ?? 0);
    const marksUnchanged = nextMarks !== '' && Number(nextMarks) === originalMarks;
    const feedbackUnchanged = String(nextFeedback ?? '') === String(q.feedback || '');
    const nextStatus =
      marksUnchanged && feedbackUnchanged ? (isQuestionGraded(q.graded) ? 'marked' : 'pending') : 'unsaved';
    onStatusChange?.(q.id, nextStatus);
  };

  const requestSuggestion = async () => {
    setSuggesting(true);
    try {
      const result = await api.post(`/evaluations/submissions/${submissionId}/questions/${q.id}/suggest`, {});
      setSuggestion(result.suggestion);
      onToast('AI suggestion ready. Review it before applying.');
    } catch (error) {
      onToast(error.message);
    } finally {
      setSuggesting(false);
    }
  };

  const useSuggestion = () => {
    if (!suggestion) return;
    setMarks(String(suggestion.suggestedMarks));
    setFeedback(suggestion.feedback || '');
    onStatusChange?.(q.id, 'unsaved');
  };

  const hasSavedValueChanges =
    marks !== '' &&
    (Number(marks) !== Number(q.awarded_marks ?? 0) ||
      String(feedback || '').trim() !== String(q.feedback || '').trim());
  const isCorrection = isQuestionGraded(q.graded) && hasSavedValueChanges;

  const handleSaveClick = () => {
    if (isCorrection) {
      setCorrectionReason('');
      setCorrectionOpen(true);
      return;
    }
    onSave(q, marks, feedback, '');
  };

  const confirmCorrection = async () => {
    const saved = await onSave(q, marks, feedback, correctionReason);
    if (saved) {
      setCorrectionOpen(false);
      setCorrectionReason('');
    }
  };

  return (
    <div className="manual-evaluation">
      {!q.attachment && (
        <button
          className="btn btn-secondary ai-suggest-button"
          type="button"
          disabled={suggesting || saving}
          onClick={requestSuggestion}
        >
          <Sparkles size={15} />
          {suggesting ? 'Generating suggestion…' : 'Suggest marks with AI'}
        </button>
      )}

      {suggestion && (
        <div className="ai-mark-suggestion">
          <div>
            <span>AI suggested mark</span>
            <strong>
              {suggestion.suggestedMarks} / {q.marks}
            </strong>
          </div>
          {suggestion.feedback && <p>{suggestion.feedback}</p>}
          {suggestion.rationale && <small>{suggestion.rationale}</small>}
          <button className="small-link" type="button" onClick={useSuggestion}>
            Use suggestion as a draft
          </button>
          <small>Not saved yet. Review or edit the marks and feedback, then select Save marks.</small>
        </div>
      )}

      <div className="two-inputs">
        <label>
          Awarded marks
          <input
            className="input"
            type="number"
            min="0"
            max={q.marks}
            step="0.5"
            value={marks}
            onChange={(event) => {
              const value = event.target.value;
              setMarks(value);
              reportDraftStatus(value, feedback);
            }}
          />
        </label>
        <label>
          Feedback
          <input
            className="input"
            value={feedback}
            onChange={(event) => {
              const value = event.target.value;
              setFeedback(value);
              reportDraftStatus(marks, value);
            }}
            placeholder="Optional feedback"
          />
        </label>
      </div>
      <button
        className="btn btn-primary"
        disabled={saving || (isQuestionGraded(q.graded) && !hasSavedValueChanges)}
        onClick={handleSaveClick}
      >
        <Save size={15} />
        {saving ? 'Saving...' : isCorrection ? 'Save correction' : 'Save marks'}
      </button>

      {correctionOpen && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="glass-panel modal-card correction-confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`correction-title-${q.id}`}
          >
            <h3 id={`correction-title-${q.id}`}>Confirm mark correction</h3>
            <p>
              You are changing marks that were already saved. The student's published result will be
              recalculated, and this correction will be added to the permanent history.
            </p>
            <div className="correction-diff">
              <div>
                <span>Previous</span>
                <strong>
                  {Number(q.awarded_marks ?? 0).toFixed(2)} / {Number(q.marks).toFixed(2)}
                </strong>
              </div>
              <div>
                <span>New marks</span>
                <strong>
                  {Number(marks || 0).toFixed(2)} / {Number(q.marks).toFixed(2)}
                </strong>
              </div>
            </div>
            <label className="correction-reason-label">
              Reason for correction
              <textarea
                className="input textarea"
                rows="3"
                maxLength="500"
                value={correctionReason}
                onChange={(event) => setCorrectionReason(event.target.value)}
                placeholder="Explain why these marks or feedback are being revised."
              />
            </label>
            <div className="modal-actions">
              <button
                className="btn btn-secondary"
                type="button"
                disabled={saving}
                onClick={() => setCorrectionOpen(false)}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={saving || correctionReason.trim().length < 5}
                onClick={confirmCorrection}
              >
                <Save size={14} />
                {saving ? 'Saving...' : 'Confirm & save correction'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
