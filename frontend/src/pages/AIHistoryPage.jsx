import { useEffect, useRef, useState } from 'react';
import { Eye, FileText, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { pdfCleanupErrorMessage } from '../utils/pdf-cleanup';

const overlayStyle = {
  position: 'fixed',
  inset: 0,
  zIndex: 1200,
  display: 'grid',
  placeItems: 'center',
  padding: 18,
  background: 'rgba(3, 10, 20, 0.78)',
  backdropFilter: 'blur(8px)',
};

const viewerStyle = {
  width: 'min(1080px, 96vw)',
  height: 'min(90vh, 920px)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  borderRadius: 18,
};

const deleteDialogStyle = {
  width: 'min(440px, 94vw)',
  padding: 24,
  borderRadius: 18,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function formatDate(value) {
  if (!value) return 'Date unavailable';

  // MySQL DATETIME values are stored as the database's Kolkata wall-clock time.
  // mysql2 may serialize them with a trailing Z; do not shift that wall-clock
  // value by another 5 hours 30 minutes in the browser.
  const raw = value instanceof Date ? value.toISOString() : String(value).trim();
  const mysqlDateTime = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/
  );

  if (mysqlDateTime) {
    const [, year, month, day, hour, minute, second = '0'] = mysqlDateTime;
    const date = new Date(Date.UTC(
      Number(year), Number(month) - 1, Number(day),
      Number(hour), Number(minute), Number(second)
    ));
    if (Number.isNaN(date.getTime())) return 'Date unavailable';

    const formatted = new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone: 'UTC',
    }).format(date);
    return `${formatted} IST`;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return `${new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(date)} IST`;
}

function questionText(question) {
  return question?.question || question?.questionText || 'Question text unavailable';
}

function answerText(question) {
  const answer = question?.correctAnswer ?? question?.answer ?? '';
  if (Array.isArray(answer)) return answer.join(', ');
  if (typeof answer === 'object' && answer !== null) return JSON.stringify(answer);
  return String(answer);
}

// Builds a print-style document view from the saved generation result.
// This is displayed inside an iframe and does not download a file.
function buildQuestionPreviewHtml(job) {
  const questions = Array.isArray(job?.questions) ? job.questions : [];
  const title = escapeHtml(job?.request?.paperTitle || 'Untitled question set');
  const createdAt = escapeHtml(formatDate(job?.createdAt));

  const questionMarkup = questions.map((question, index) => {
    const marks = question?.marks == null ? '' : `${escapeHtml(question.marks)} marks`;
    const options = Array.isArray(question?.options) && question.options.length
      ? `<ol type="A">${question.options.map((option) => `<li>${escapeHtml(option)}</li>`).join('')}</ol>`
      : '';
    const answer = answerText(question);
    const suggestedAnswer = answer
      ? `<div class="answer"><strong>Suggested answer:</strong> ${escapeHtml(answer)}</div>`
      : '';
    const explanation = question?.explanation
      ? `<div class="explanation"><strong>Explanation:</strong> ${escapeHtml(question.explanation)}</div>`
      : '';

    return `
      <section class="question">
        <div class="question-heading">
          <strong>Q${index + 1}.</strong>
          ${marks ? `<span>${marks}</span>` : ''}
        </div>
        <div class="question-text">${escapeHtml(questionText(question)).replace(/\n/g, '<br>')}</div>
        ${options}
        ${suggestedAnswer}
        ${explanation}
      </section>
    `;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; background: #e9edf3; color: #172033; font-family: Arial, Helvetica, sans-serif; }
    body { padding: 28px 16px; }
    .paper { width: min(820px, 100%); min-height: 1050px; margin: 0 auto; padding: 58px 64px; background: #fff; box-shadow: 0 8px 34px rgba(15, 23, 42, .16); }
    .paper-header { text-align: center; border-bottom: 2px solid #26364b; padding-bottom: 22px; margin-bottom: 28px; }
    .brand { color: #52647a; font-size: 11px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; }
    h1 { margin: 12px 0 8px; font-size: 25px; line-height: 1.3; }
    .meta { color: #64748b; font-size: 12px; }
    .question { margin: 0 0 27px; break-inside: avoid; page-break-inside: avoid; }
    .question-heading { display: flex; align-items: baseline; gap: 12px; margin-bottom: 8px; }
    .question-heading strong { font-size: 15px; }
    .question-heading span { margin-left: auto; color: #64748b; font-size: 12px; white-space: nowrap; }
    .question-text { font-size: 14px; line-height: 1.75; white-space: normal; }
    ol { margin: 10px 0 0 28px; padding-left: 18px; font-size: 13px; line-height: 1.8; }
    .answer { margin: 12px 0 0 30px; font-size: 12px; line-height: 1.6; color: #334155; }
    .explanation { margin: 6px 0 0 30px; font-size: 11px; line-height: 1.6; color: #64748b; }
    .footer { margin-top: 40px; padding-top: 12px; border-top: 1px solid #cbd5e1; color: #64748b; text-align: center; font-size: 10px; }
    @media (max-width: 640px) { body { padding: 0; } .paper { min-height: 100vh; padding: 28px 22px; box-shadow: none; } h1 { font-size: 21px; } }
    @media print { html, body { background: #fff; } body { padding: 0; } .paper { width: 100%; min-height: 0; margin: 0; padding: 18mm; box-shadow: none; } }
  </style>
</head>
<body>
  <main class="paper">
    <header class="paper-header">
      <div class="brand">Assessly · Question Set</div>
      <h1>${title}</h1>
      <div class="meta">${questions.length} questions · ${createdAt}</div>
    </header>
    ${questionMarkup || '<p>No saved questions are available for this generation.</p>'}
    <footer class="footer">Generated with Assessly</footer>
  </main>
</body>
</html>`;
}

export default function AIHistoryPage({ onToast }) {
  const [files, setFiles] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewer, setViewer] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const viewerRequestRef = useRef(0);

  const loadHistory = async () => {
    setLoading(true);
    try {
      const [filesData, jobsData] = await Promise.all([
        api.get('/files'),
        api.get('/ai/history'),
      ]);
      setFiles(Array.isArray(filesData?.files) ? filesData.files : []);
      setHistory(Array.isArray(jobsData?.history) ? jobsData.history : []);
    } catch (error) {
      onToast(error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  useEffect(() => () => {
    if (viewer?.url) URL.revokeObjectURL(viewer.url);
  }, [viewer?.url]);

  const closeViewer = () => {
    viewerRequestRef.current += 1;
    setViewer(null);
  };

  const viewFile = async (file) => {
    const requestId = ++viewerRequestRef.current;
    setViewer({ type: 'loading', title: file.original_name });
    try {
      const pdfBlob = await api.blob(`/files/${encodeURIComponent(file.id)}/preview`);
      if (requestId !== viewerRequestRef.current) return;
      if (pdfBlob.type && pdfBlob.type !== 'application/pdf') {
        throw new Error('The preview endpoint did not return a PDF file.');
      }
      const url = URL.createObjectURL(pdfBlob);
      setViewer({ type: 'pdf', title: file.original_name, url });
    } catch (error) {
      if (requestId !== viewerRequestRef.current) return;
      setViewer(null);
      onToast(error.message || 'Could not open this PDF.');
    }
  };

  const viewGeneration = (job) => {
    if (job.status !== 'completed' || !Array.isArray(job.questions) || !job.questions.length) {
      onToast('No generated questions are available to view.');
      return;
    }
    setViewer({
      type: 'generated-pdf-preview',
      title: job.request?.paperTitle || 'Untitled question set',
      html: buildQuestionPreviewHtml(job),
    });
  };

  const requestDeleteFile = (file) => setDeleteTarget({ type: 'file', item: file });
  const requestDeleteGeneration = (job) => setDeleteTarget({ type: 'generation', item: job });

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (deleteTarget.type === 'file') {
        await api.delete(`/files/${encodeURIComponent(deleteTarget.item.id)}`);
        onToast('PDF scheduled for safe cleanup.');
      } else {
        await api.delete(`/ai/history/${encodeURIComponent(deleteTarget.item.id)}`);
        onToast('Question set deleted from AI history.');
      }
      setDeleteTarget(null);
      await loadHistory();
    } catch (error) {
      onToast(deleteTarget.type === 'file' ? pdfCleanupErrorMessage(error) : error.message);
    } finally {
      setDeleting(false);
    }
  };

  const confirmClearAll = async () => {
    if (clearingAll || (!files.length && !history.length)) return;

    setClearingAll(true);
    try {
      // The backend refuses to clear while a generation job is queued or processing.
      await api.delete('/ai/history');

      let failedFiles = 0;
      const batchSize = 5;
      for (let index = 0; index < files.length; index += batchSize) {
        const batch = files.slice(index, index + batchSize);
        const results = await Promise.allSettled(
          batch.map((file) => api.delete(`/files/${encodeURIComponent(file.id)}`)),
        );
        failedFiles += results.filter((result) => result.status === 'rejected').length;
      }

      sessionStorage.removeItem('assessly.ai-selected-file-id');
      sessionStorage.removeItem('assessly.ai-history.restore');
      setClearAllOpen(false);
      closeViewer();
      await loadHistory();

      if (failedFiles > 0) {
        onToast(`AI generation history cleared. ${failedFiles} PDF(s) could not be scheduled for cleanup; retry their individual deletion.`);
      } else {
        onToast('AI history cleared. Uploaded PDFs have been scheduled for safe cleanup. Saved Question Bank questions were preserved.');
      }
    } catch (error) {
      onToast(error.message || 'Could not clear AI history.');
    } finally {
      setClearingAll(false);
    }
  };

  const historyGroups = (() => {
    const fileIds = new Set(files.map((file) => String(file.id)));
    const jobsBySource = new Map();

    for (const job of history) {
      const sourceKey = job.sourceFileId != null
        ? `id:${String(job.sourceFileId)}`
        : `name:${String(job.sourceFileName || 'unknown')}`;
      const current = jobsBySource.get(sourceKey) || [];
      current.push(job);
      jobsBySource.set(sourceKey, current);
    }

    const groups = files.map((file) => ({
      key: `file:${String(file.id)}`,
      file,
      sourceFileName: file.original_name,
      jobs: jobsBySource.get(`id:${String(file.id)}`) || [],
    }));

    const orphanGroups = new Map();
    for (const job of history) {
      const hasFileId = job.sourceFileId != null;
      if (hasFileId && fileIds.has(String(job.sourceFileId))) continue;

      const key = hasFileId
        ? `id:${String(job.sourceFileId)}`
        : `name:${String(job.sourceFileName || 'unknown')}`;
      const group = orphanGroups.get(key) || {
        key: `orphan:${key}`,
        file: null,
        sourceFileName: job.sourceFileName || 'Source PDF unavailable',
        jobs: [],
      };
      group.jobs.push(job);
      orphanGroups.set(key, group);
    }

    return [...groups, ...orphanGroups.values()];
  })();

  return (
    <>
      <PageHeader
        eyebrow="AI Question Studio"
        title="AI history"
        actions={(
          <div className="ai-history-header-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => setClearAllOpen(true)}
              disabled={loading || clearingAll || (!files.length && !history.length)}
              style={{
                color: '#fb7185',
                borderColor: 'rgba(248,113,113,.42)',
                background: 'rgba(244,63,94,.09)',
              }}
            >
              <Trash2 size={14} /> Clear all
            </button>
            <button className="btn btn-secondary" onClick={loadHistory} disabled={loading || clearingAll}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button className="btn btn-primary" onClick={() => navigate('/ai-question-studio')} disabled={clearingAll}>
              <Sparkles size={15} /> Generate questions
            </button>
          </div>
        )}
      />

      <section className="glass-panel ai-history-panel">

        {loading ? (
          <div className="ai-history-loading">Loading…</div>
        ) : historyGroups.length ? (
          <div className="ai-history-table-wrap">
            <table className="ai-history-table">
              <thead>
                <tr>
                  <th scope="col">Uploaded PDFs</th>
                  <th scope="col">Generated question sets</th>
                </tr>
              </thead>
              <tbody>
                {historyGroups.map((group) => (
                  <tr key={group.key}>
                    <td className="ai-history-table-source">
                      {group.file ? (
                        <article className="ai-history-row ai-history-pdf-row">
                          <FileText size={18} />
                          <div>
                            <strong>{group.file.original_name}</strong>
                            <span>
                              {(Number(group.file.size_bytes || 0) / 1024 / 1024).toFixed(2)} MB ·{' '}
                              {formatDate(group.file.created_at)} · Record #{group.file.id}
                            </span>
                          </div>
                          <div className="stack-actions-inline">
                            <button
                              className="icon-btn"
                              type="button"
                              title="View PDF"
                              aria-label={`View ${group.file.original_name}`}
                              onClick={() => viewFile(group.file)}
                            >
                              <Eye size={15} />
                            </button>
                            <button
                              className="icon-btn danger-icon"
                              type="button"
                              title="Delete PDF"
                              aria-label={`Delete ${group.file.original_name}`}
                              onClick={() => requestDeleteFile(group.file)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </article>
                      ) : (
                        <article className="ai-history-row ai-history-pdf-row ai-history-missing-file">
                          <FileText size={18} />
                          <div>
                            <strong>{group.sourceFileName || 'Source PDF unavailable'}</strong>
                            <span>Source PDF unavailable</span>
                          </div>
                        </article>
                      )}
                    </td>
                    <td className="ai-history-table-generations">
                      {group.jobs.length ? (
                        <div className="ai-history-pair-generations">
                          {group.jobs.map((job) => {
                            const canView = job.status === 'completed'
                              && Array.isArray(job.questions)
                              && job.questions.length > 0;
                            return (
                              <article className="ai-history-row ai-generation-row ai-history-generation-item" key={job.id}>
                                <Sparkles size={18} />
                                <div>
                                  <strong>{job.request?.paperTitle || 'Untitled question set'}</strong>
                                  <span>
                                    {job.questionCount || 0} questions · {formatDate(job.createdAt)}
                                  </span>
                                  <span className={`status ${job.status === 'completed' ? 'evaluated' : job.status === 'failed' ? 'closed' : 'draft'}`}>
                                    {job.status}{job.model ? ` · ${job.model}` : ''}
                                  </span>
                                </div>
                                <div className="stack-actions-inline">
                                  <button
                                    className="icon-btn"
                                    type="button"
                                    title={canView ? 'View question set PDF' : 'No generated questions to view'}
                                    aria-label={`View ${job.request?.paperTitle || 'question set'}`}
                                    disabled={!canView}
                                    onClick={() => viewGeneration(job)}
                                  >
                                    <Eye size={15} />
                                  </button>
                                  <button
                                    className="icon-btn danger-icon"
                                    type="button"
                                    title="Delete question set"
                                    aria-label={`Delete ${job.request?.paperTitle || 'question set'}`}
                                    disabled={deleting && deleteTarget?.type === 'generation' && deleteTarget.item.id === job.id}
                                    onClick={() => requestDeleteGeneration(job)}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="ai-history-no-generations">—</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="ai-history-empty">No AI history yet.</div>
        )}

        <style>{`
          .ai-history-header-actions {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 10px;
            flex-wrap: wrap;
          }
          .ai-history-table-wrap {
            width: 100%;
            overflow-x: auto;
          }
          .ai-history-table {
            width: 100%;
            min-width: 680px;
            border-collapse: collapse;
            table-layout: fixed;
          }
          .ai-history-table th,
          .ai-history-table td {
            width: 50%;
            padding: 12px 14px;
            text-align: left;
            vertical-align: middle;
            border-bottom: 1px solid var(--border-color, rgba(148,163,184,.16));
          }
          .ai-history-table th {
            padding: 16px 14px;
            color: var(--text-primary, inherit);
            font-size: 15px;
            line-height: 1.4;
            font-weight: 700;
            text-align: center;
            vertical-align: middle;
          }
          .ai-history-table th + th,
          .ai-history-table td + td {
            border-left: 1px solid var(--border-color, rgba(148,163,184,.2));
          }
          .ai-history-table tbody tr:last-child td {
            border-bottom: 0;
          }
          .ai-history-table-source,
          .ai-history-table-generations {
            min-width: 0;
          }
          .ai-history-pdf-row,
          .ai-history-generation-item {
            min-width: 0;
            min-height: 64px;
            margin: 0;
            padding: 8px 0;
            border: 0;
          }
          .ai-history-pair-generations {
            display: flex;
            flex-direction: column;
          }
          .ai-history-generation-item + .ai-history-generation-item {
            border-top: 1px solid var(--border-color, rgba(148,163,184,.12));
          }
          .ai-history-no-generations,
          .ai-history-empty,
          .ai-history-loading {
            padding: 18px 4px;
            color: var(--text-muted, #94a3b8);
            font-size: 13px;
          }
          .ai-history-missing-file { opacity: .72; }
          @media (max-width: 760px) {
            .ai-history-table { min-width: 640px; }
            .ai-history-table th,
            .ai-history-table td { padding-left: 10px; padding-right: 10px; }
          }
        `}</style>
      </section>

      {viewer && (
        <div
          style={overlayStyle}
          role="presentation"
          onMouseDown={(event) => event.target === event.currentTarget && closeViewer()}
        >
          <section
            className="glass-panel"
            role="dialog"
            aria-modal="true"
            aria-label={viewer.title || 'History viewer'}
            style={viewerStyle}
          >
            <header style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 20px', borderBottom: '1px solid var(--border-color, rgba(148,163,184,.2))' }}>
              <strong style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {viewer.title || 'PDF preview'}
              </strong>
              <button className="icon-btn" type="button" aria-label="Close viewer" title="Close" onClick={closeViewer}>
                <X size={17} />
              </button>
            </header>

            {viewer.type === 'loading' && (
              <div style={{ padding: 32, textAlign: 'center' }}>Opening PDF…</div>
            )}

            {viewer.type === 'pdf' && (
              <iframe
                title={viewer.title}
                src={viewer.url}
                style={{ width: '100%', flex: 1, minHeight: 0, border: 0, background: '#fff' }}
              />
            )}

            {viewer.type === 'generated-pdf-preview' && (
              <iframe
                title={`${viewer.title} PDF preview`}
                srcDoc={viewer.html}
                style={{ width: '100%', flex: 1, minHeight: 0, border: 0, background: '#e9edf3' }}
              />
            )}
          </section>
        </div>
      )}

      {deleteTarget && (
        <div
          style={overlayStyle}
          role="presentation"
          onMouseDown={(event) => event.target === event.currentTarget && !deleting && setDeleteTarget(null)}
        >
          <section
            className="glass-panel"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ai-history-delete-title"
            style={deleteDialogStyle}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div style={{ width: 44, height: 44, display: 'grid', placeItems: 'center', borderRadius: 12, color: '#fb7185', background: 'rgba(244,63,94,.14)' }}>
                <Trash2 size={21} />
              </div>
              <div>
                <h3 id="ai-history-delete-title" style={{ margin: 0 }}>
                  Delete {deleteTarget.type === 'file' ? 'uploaded PDF' : 'question set'}?
                </h3>
              </div>
            </div>
            <p style={{ lineHeight: 1.6 }}>
              {deleteTarget.type === 'file'
                ? `Are you sure you want to delete “${deleteTarget.item.original_name}”? The PDF will be scheduled for safe cleanup. Generated question sets will remain in your history.`
                : `Are you sure you want to delete “${deleteTarget.item.request?.paperTitle || 'Untitled question set'}” from your AI history? The uploaded PDF will remain available.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22 }}>
              <button className="btn btn-secondary" type="button" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button
                className="btn btn-secondary"
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                style={{ background: '#dc3545', borderColor: '#dc3545', color: '#fff' }}
              >
                <Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </section>
        </div>
      )}

      {clearAllOpen && (
        <div
          style={overlayStyle}
          role="presentation"
          onMouseDown={(event) => event.target === event.currentTarget && !clearingAll && setClearAllOpen(false)}
        >
          <section
            className="glass-panel"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ai-history-clear-title"
            style={deleteDialogStyle}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div style={{ width: 44, height: 44, display: 'grid', placeItems: 'center', borderRadius: 12, color: '#fb7185', background: 'rgba(244,63,94,.14)' }}>
                <Trash2 size={21} />
              </div>
              <div>
                <h3 id="ai-history-clear-title" style={{ margin: 0 }}>Clear all AI history?</h3>
              </div>
            </div>
            <p style={{ lineHeight: 1.65 }}>
              This will remove all uploaded PDFs from AI History and delete all generated question-set history. Uploaded PDFs will be scheduled for safe cleanup, not immediately erased.
            </p>
            <p style={{ lineHeight: 1.65, marginTop: 10 }}>
              Questions already saved to your Question Bank, existing question papers, student submissions, and results will remain untouched. This action cannot be undone for the AI history entries.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22 }}>
              <button
                className="btn btn-secondary"
                type="button"
                disabled={clearingAll}
                onClick={() => setClearAllOpen(false)}
              >
                Cancel
              </button>
              <button
                className="btn btn-secondary"
                type="button"
                disabled={clearingAll}
                onClick={confirmClearAll}
                style={{ background: '#dc3545', borderColor: '#dc3545', color: '#fff' }}
              >
                <Trash2 size={14} /> {clearingAll ? 'Clearing…' : 'Clear all'}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
