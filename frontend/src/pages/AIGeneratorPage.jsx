import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FileText, History, Save, Sparkles, UploadCloud, CheckCircle2, Trash2 } from 'lucide-react';

import PageHeader from '../components/PageHeader';

import ConfirmModal from '../components/ConfirmModal';

import { api } from '../services/api';

import { navigate } from '../utils/router';

import { clearTeacherPdfSelection, getReadyTeacherPdfs, selectExistingTeacherPdf } from '../utils/ai-files';

import { pdfCleanupErrorMessage } from '../utils/pdf-cleanup';

import { uploadSignedPdf, uploadTeacherPdf } from '../services/teacher-pdf-upload';

const types = [
  ['mixed', 'Mixed'],

  ['mcq', 'MCQ'],

  ['multiple_select', 'Multiple select'],

  ['true_false', 'True / False'],

  ['fill_blank', 'Fill in the blank'],

  ['short_answer', 'Short answer'],

  ['long_answer', 'Long answer'],
];

const objectiveTypes = new Set(['mcq', 'multiple_select', 'true_false', 'fill_blank']);

const initial = {
  paperTitle: '',

  number: 10,

  questionType: 'mixed',

  topic: '',

  module: '',
};

export default function AIGeneratorPage({ onToast }) {
  const [form, setForm] = useState(initial);

  const [sourceFile, setSourceFile] = useState(null);

  const [reviewSourceFileId, setReviewSourceFileId] = useState(null);

  const [teacherFiles, setTeacherFiles] = useState([]);

  const [questions, setQuestions] = useState([]);

  const [selected, setSelected] = useState(new Set());

  const [saved, setSaved] = useState(new Set());

  const [uploading, setUploading] = useState(false);

  const [generating, setGenerating] = useState(false);

  const [deletePrompt, setDeletePrompt] = useState(false);

  const [deletingFile, setDeletingFile] = useState(false);

  const [saving, setSaving] = useState(false);

  const [activeGenerationJobId, setActiveGenerationJobId] = useState(null);

  const [cancellingGeneration, setCancellingGeneration] = useState(false);

  const [uploadFeedback, setUploadFeedback] = useState(null);

  const [uploadProgress, setUploadProgress] = useState(0);

  const [generationFeedback, setGenerationFeedback] = useState(null);

  const inputRef = useRef(null);

  const operationRef = useRef(false);

  const uploadRunRef = useRef(0);

  const fileLoadRunRef = useRef(0);

  const [uploadingFileName, setUploadingFileName] = useState('');

  const isProcessing = uploading || generating;

  useEffect(() => {
    let active = true;

    const loadRun = ++fileLoadRunRef.current;

    api

      .get('/files')

      .then((data) => {
        if (!active || loadRun !== fileLoadRunRef.current) return;

        const files = getReadyTeacherPdfs(data?.files);

        setTeacherFiles(files);

        const savedJob = sessionStorage.getItem('assessly.ai-history.restore');

        if (!savedJob) {
          // Start each fresh AI Studio visit with no PDF selected.

          // Previously uploaded PDFs remain stored on the server but are not shown here.

          sessionStorage.removeItem('assessly.ai-selected-file-id');

          setSourceFile(null);

          return;
        }

        try {
          const job = JSON.parse(savedJob);

          const restoredFile = selectExistingTeacherPdf(files, job.sourceFileId);

          setSourceFile(restoredFile);

          if (restoredFile) sessionStorage.setItem('assessly.ai-selected-file-id', String(restoredFile.id));

          setForm({
            paperTitle: job.request?.paperTitle || '',

            number: job.request?.number || job.questionCount || 10,

            questionType: job.request?.questionType || 'mixed',

            topic: job.request?.topic || '',

            module: job.request?.module || '',
          });

          setQuestions(Array.isArray(job.questions) ? job.questions : []);

          setReviewSourceFileId(job.sourceFileId || null);

          setSelected(new Set());

          setSaved(new Set());

          onToast('Previous AI generation restored for review.');
        } catch {
          onToast('That saved AI generation could not be restored.');
        } finally {
          sessionStorage.removeItem('assessly.ai-history.restore');
        }
      })

      .catch((error) => {
        if (!active) return;

        onToast(`Could not load your uploaded PDFs: ${error.message}`);
      });

    return () => {
      active = false;
    };
  }, []);

  const refreshTeacherFiles = useCallback(async () => {
    const loadRun = ++fileLoadRunRef.current;

    const data = await api.get('/files');

    const files = getReadyTeacherPdfs(data?.files);

    if (loadRun === fileLoadRunRef.current) {
      setTeacherFiles(files);

      const selectedId = sessionStorage.getItem('assessly.ai-selected-file-id');

      if (selectedId) {
        const availableFile = selectExistingTeacherPdf(files, selectedId);

        if (availableFile) {
          setSourceFile(availableFile);
        } else {
          sessionStorage.removeItem('assessly.ai-selected-file-id');

          setSourceFile(null);

          setUploadFeedback({
            type: 'error',

            message: 'This PDF is no longer available. Please upload it again.',
          });
        }
      }
    }

    return files;
  }, []);

  useEffect(() => {
    const checkPdfAvailability = () => {
      if (document.visibilityState !== 'visible' || !sessionStorage.getItem('assessly.ai-selected-file-id')) {
        return;
      }

      refreshTeacherFiles().catch(() => {});
    };

    const timer = window.setInterval(checkPdfAvailability, 30000);

    window.addEventListener('focus', checkPdfAvailability);

    document.addEventListener('visibilitychange', checkPdfAvailability);

    return () => {
      clearInterval(timer);

      window.removeEventListener('focus', checkPdfAvailability);

      document.removeEventListener('visibilitychange', checkPdfAvailability);
    };
  }, [refreshTeacherFiles]);

  const selectedCount = selected.size;

  const selectedSavedCount = useMemo(
    () => [...selected].filter((i) => saved.has(i)).length,

    [selected, saved],
  );

  const upload = async (event) => {
    const file = event.target.files?.[0];

    event.target.value = '';

    if (!file) return;

    if (operationRef.current) return;

    const previousSource = sourceFile;

    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setUploadFeedback({ type: 'error', message: 'Only PDF files are accepted.' });

      onToast('Only PDF files are accepted.');

      return;
    }

    operationRef.current = true;

    const uploadRun = ++uploadRunRef.current;

    const controller = new AbortController();

    setUploading(true);

    setUploadProgress(0);

    setUploadingFileName(file.name);

    setUploadFeedback({ type: 'processing', message: `Uploading ${file.name}…` });

    try {
      const task = uploadTeacherPdf(file, {
        signal: controller.signal,

        createIntent: (selectedFile) =>
          api.post(
            '/files/upload-intents',

            {
              originalName: selectedFile.name,

              mimeType: selectedFile.type || 'application/pdf',

              sizeBytes: selectedFile.size,
            },

            { timeout: 15000 },
          ),

        uploadSigned: (signedUrl, selectedFile, signal) =>
          uploadSignedPdf(signedUrl, selectedFile, {
            signal,

            onProgress: setUploadProgress,
          }),

        complete: (fileId) =>
          api

            .post(
              `/files/${encodeURIComponent(fileId)}/complete`,

              {},

              { timeout: 15000, signal: controller.signal },
            )

            .then((data) => data.file),

        cancelPending: (fileId) => api.post(`/files/${encodeURIComponent(fileId)}/cancel`, {}),
      });

      const uploaded = await task;

      if (!uploaded) throw new Error('PDF upload completed but no file record was returned.');

      if (controller.signal.aborted || uploadRun !== uploadRunRef.current) {
        // Cancellation may race with a successful completion response. Keep

        // any ready object in the teacher's file list; never turn the × into

        // an implicit permanent deletion action.

        await refreshTeacherFiles().catch(() => {});

        return;
      }

      if (previousSource?.id && String(previousSource.id) !== String(uploaded.id)) {
        try {
          await api.post(`/files/${encodeURIComponent(previousSource.id)}/schedule-cleanup`, {});
        } catch {
          /* Keep the previous source when cleanup is unsafe or unavailable. */
        }
      }

      setSourceFile(uploaded);

      sessionStorage.setItem('assessly.ai-selected-file-id', String(uploaded.id));

      setTeacherFiles((current) => [
        uploaded,

        ...current.filter((item) => String(item.id) !== String(uploaded.id)),
      ]);

      await refreshTeacherFiles().catch(() => {});

      setUploadFeedback({ type: 'success', message: `${file.name} uploaded and ready for generation.` });

      onToast('PDF uploaded.');
    } catch (e) {
      if (!controller.signal.aborted) {
        const files = await refreshTeacherFiles().catch(() => teacherFiles);

        const recovered = selectExistingTeacherPdf(files, e.fileId);

        if (recovered) {
          setSourceFile(recovered);

          sessionStorage.setItem('assessly.ai-selected-file-id', String(recovered.id));

          setUploadFeedback({
            type: 'success',

            message: `${recovered.original_name} is ready. The upload was verified after a connection interruption.`,
          });

          onToast('PDF upload was verified and is ready.');

          return;
        }

        setUploadFeedback({
          type: 'error',

          message: e.uploadStage ? `${e.uploadStage}: ${e.message}` : e.message,
        });

        onToast(e.message);
      }
    } finally {
      if (uploadRun === uploadRunRef.current) {
        setUploadingFileName('');

        setUploadProgress(0);

        operationRef.current = false;

        setUploading(false);
      }
    }
  };

  const deleteSourceFile = async () => {
    if (!sourceFile?.id || deletingFile) return;

    const current = sourceFile;

    setDeletingFile(true);

    try {
      await api.delete(`/files/${encodeURIComponent(current.id)}`);

      setTeacherFiles((files) => files.filter((file) => String(file.id) !== String(current.id)));

      clearTeacherPdfSelection(sessionStorage, setSourceFile);

      setDeletePrompt(false);

      setGenerationFeedback(null);

      // Show a red confirmation message instead of the old green message.

      setUploadFeedback({
        type: 'error',

        message: `${current.original_name} removed from AI Studio. Safe deletion has been scheduled.`,
      });

      await refreshTeacherFiles().catch(() => {});

      onToast('PDF removed successfully. Safe cleanup scheduled.');
    } catch (error) {
      onToast(pdfCleanupErrorMessage(error));
    } finally {
      setDeletingFile(false);
    }
  };

  const generate = async () => {
    if (operationRef.current) return;

    if (!sourceFile?.id || !selectExistingTeacherPdf(teacherFiles, sourceFile.id))
      return onToast('Select a ready PDF first.');

    if (!form.paperTitle.trim()) return onToast('Enter a question paper title.');

    const number = Math.max(1, Math.min(30, Number(form.number) || 10));

    operationRef.current = true;

    setActiveGenerationJobId(null);

    setCancellingGeneration(false);

    setGenerating(true);

    setGenerationFeedback({ type: 'processing', message: 'Preparing the selected PDF for Gemini…' });

    setUploadFeedback(null);

    const generationRequest = {
      paperTitle: form.paperTitle.trim(),

      number,

      questionType: form.questionType,

      topic: form.topic.trim(),

      module: form.module.trim(),

      sourceFileIds: [String(sourceFile.id)],
    };

    const fingerprint = JSON.stringify(generationRequest);

    let savedRequest;

    try {
      savedRequest = JSON.parse(sessionStorage.getItem('assessly.ai-generation-request') || 'null');
    } catch {}

    const idempotencyKey =
      savedRequest?.fingerprint === fingerprint
        ? savedRequest.key
        : globalThis.crypto?.randomUUID?.() ||
          'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
            const random = (Math.random() * 16) | 0;

            return (char === 'x' ? random : (random & 0x3) | 0x8).toString(16);
          });

    sessionStorage.setItem(
      'assessly.ai-generation-request',

      JSON.stringify({ fingerprint, key: idempotencyKey }),
    );

    let generationJobId = null;

    try {
      const job = await api.post(
        '/ai/generate-questions',

        {
          ...generationRequest,

          idempotencyKey,
        },

        { timeout: 15000 },
      );

      generationJobId = job.jobId;

      setActiveGenerationJobId(job.jobId);

      let result = null;

      let cancellationObserved = false;
      let consecutivePollFailures = 0;

      for (let attempt = 0; attempt < 360; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));

        try {
          result = await api.get(`/ai/generate-questions/${encodeURIComponent(job.jobId)}`, {
            timeout: 30000,
          });

          consecutivePollFailures = 0;
        } catch (pollError) {
          const retryable = !pollError.status || pollError.status >= 500;

          if (!retryable || ++consecutivePollFailures > 5) {
            throw pollError;
          }

          setGenerationFeedback({
            type: 'processing',
            message: 'Connection interrupted. Checking generation status again...',
          });

          continue;
        }

        if (result?.status === 'queued')
          setGenerationFeedback({ type: 'processing', message: 'Your PDF is queued for Gemini processing…' });
        else if (result?.status === 'processing')
          setGenerationFeedback({
            type: 'processing',

            message: 'Gemini is processing the PDF and generating questions…',
          });

        if (result?.status === 'cancelled') {
          cancellationObserved = true;

          sessionStorage.removeItem('assessly.ai-generation-request');

          setGenerationFeedback({
            type: 'info',

            message: 'Generation cancelled. Your PDF and previous reviewed questions are kept.',
          });

          break;
        }

        if (result?.status === 'completed') break;

        if (result?.status === 'failed') throw new Error(result.message || 'Question generation failed.');
      }

      if (cancellationObserved) return;

      if (!result || result.status !== 'completed') {
        throw new Error('Question generation is taking longer than expected. Please wait or try again.');
      }

      sessionStorage.removeItem('assessly.ai-generation-request');

      const generatedQuestions = Array.isArray(result?.questions) ? result.questions : [];

      if (!generatedQuestions.length) {
        throw new Error(
          'Gemini completed the request but returned no usable questions. Check the backend terminal for the [AI] diagnostic.',
        );
      }

      setQuestions(generatedQuestions);

      setReviewSourceFileId(sourceFile.id);

      setSelected(new Set());

      setSaved(new Set());

      setGenerationFeedback({
        type: 'success',

        message: `${generatedQuestions.length} questions generated. Review them before adding them to your Question Bank.`,
      });

      onToast(`${generatedQuestions.length} questions generated from the PDF.`);

      const updatedFiles = await refreshTeacherFiles().catch(() => null);

      const updatedSource = selectExistingTeacherPdf(updatedFiles || teacherFiles, sourceFile.id);

      if (updatedSource) setSourceFile(updatedSource);
    } catch (e) {
      if (e?.data?.status === 'failed') sessionStorage.removeItem('assessly.ai-generation-request');

      generationJobId ||= e?.data?.jobId;

      const message = generationJobId ? `${e.message} (Job ID: ${generationJobId})` : e.message;

      setGenerationFeedback({ type: 'error', message });

      onToast(message);
    } finally {
      operationRef.current = false;

      setGenerating(false);

      setActiveGenerationJobId(null);

      setCancellingGeneration(false);
    }
  };

  const cancelGeneration = async () => {
    if (!activeGenerationJobId || cancellingGeneration) return;

    setCancellingGeneration(true);

    setGenerationFeedback({ type: 'processing', message: 'Stopping generation…' });

    try {
      const result = await api.post(
        `/ai/generate-questions/${encodeURIComponent(activeGenerationJobId)}/cancel`,

        {},
      );

      if (result?.status === 'cancelled') {
        setGenerationFeedback({
          type: 'info',

          message: 'Generation cancelled. Your PDF and previous reviewed questions are kept.',
        });
      }
    } catch (error) {
      setCancellingGeneration(false);

      onToast(error.message || 'Could not stop question generation.');
    }
  };

  const updateQuestion = (index, patch) =>
    setQuestions((items) => items.map((item, i) => (i === index ? { ...item, ...patch } : item)));

  const updateOption = (questionIndex, optionIndex, text) => {
    const item = questions[questionIndex];

    const previousText = item.options[optionIndex];

    const answers = String(item.correctAnswer || '')
      .split(/\s*\|\|\s*/)

      .filter(Boolean)

      .map((answer) => (answer.toLocaleLowerCase() === previousText.toLocaleLowerCase() ? text : answer));

    updateQuestion(questionIndex, {
      options: item.options.map((option, index) => (index === optionIndex ? text : option)),

      correctAnswer: answers.join(' || '),
    });
  };

  const setCorrectOption = (questionIndex, optionIndex, checked) => {
    const item = questions[questionIndex];

    const option = item.options[optionIndex];

    const current = String(item.correctAnswer || '')
      .split(/\s*\|\|\s*/)

      .filter(Boolean);

    const answers =
      item.type === 'multiple_select'
        ? checked
          ? [...current, option]
          : current.filter((value) => value.toLocaleLowerCase() !== option.toLocaleLowerCase())
        : [option];

    updateQuestion(questionIndex, { correctAnswer: [...new Set(answers)].join(' || ') });
  };

  const toggle = (index) =>
    setSelected((prev) => {
      const next = new Set(prev);

      if (next.has(index)) next.delete(index);
      else next.add(index);

      return next;
    });

  const selectAll = () => {
    const unsaved = questions.map((_, i) => i).filter((i) => !saved.has(i));

    setSelected(selectedCount === unsaved.length ? new Set() : new Set(unsaved));
  };

  const saveSelected = async () => {
    const indexes = [...selected].filter((index) => !saved.has(index));

    if (!indexes.length) return onToast('Select at least one unsaved question.');

    const allQuestionsSaved = saved.size + indexes.length >= questions.length;

    setSaving(true);

    try {
      const data = await api.post('/ai/save-to-bank', {
        questions: indexes.map((index) => questions[index]).filter(Boolean),

        topic: form.topic.trim(),

        module: form.module.trim(),

        sourceType: 'pdf',

        sourceFileId: reviewSourceFileId,

        allQuestionsSaved,
      });

      setSaved((prev) => new Set([...prev, ...indexes]));

      setSelected(new Set());

      const updatedFiles = await refreshTeacherFiles().catch(() => null);

      const updatedSource = selectExistingTeacherPdf(updatedFiles || teacherFiles, sourceFile?.id);

      if (updatedSource) setSourceFile(updatedSource);

      onToast(`${data.saved || indexes.length} question(s) added to the Question Bank.`);
    } catch (e) {
      onToast(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="AI question studio"

        title="Generate questions from a PDF"

        actions={
          <div
            style={{
              display: 'flex',

              alignItems: 'center',

              gap: '10px',

              flexWrap: 'wrap',
            }}
          >
            <a className="btn btn-secondary" href="/ai-history">
              <History size={15} /> AI History
            </a>

            <button className="btn btn-secondary" onClick={() => navigate('/question-bank')}>
              <FileText size={15} /> Open Question Bank
            </button>
          </div>
        }
      />

      <div className="ai-studio-layout">
        <section className="glass-panel ai-studio-card">
          <div className="ai-studio-header">
            <div className="ai-studio-icon">
              <Sparkles size={18} />
            </div>

            <div>
              <strong>1. Upload PDF</strong>
            </div>
          </div>

          <div
            className={`pdf-dropzone ${isProcessing ? 'is-disabled' : ''}`}

            role="button"

            tabIndex={isProcessing ? -1 : 0}

            aria-disabled={isProcessing}

            onClick={() => !isProcessing && inputRef.current?.click()}

            onKeyDown={(event) => {
              if (!isProcessing && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();

                inputRef.current?.click();
              }
            }}
          >
            <UploadCloud size={28} />

            <strong>
              {uploading
                ? 'Uploading PDF…'
                : generating
                  ? 'PDF is being processed…'
                  : sourceFile
                    ? 'Upload another PDF'
                    : 'Upload study PDF'}
            </strong>

            <span>One PDF per upload · PDF only</span>

            <input
              ref={inputRef}

              type="file"

              accept="application/pdf,.pdf"

              hidden

              disabled={isProcessing}

              onChange={upload}
            />
          </div>

          {uploading && (
            <div className="ai-upload-progress" role="status" aria-live="polite">
              <div>
                <span>Uploading PDF</span>

                <strong>{uploadProgress}%</strong>
              </div>

              <progress max="100" value={uploadProgress} aria-label="PDF upload progress" />
            </div>
          )}

          {uploadFeedback && (
            <div
              className={`form-note ai-operation-message ${uploadFeedback.type}`}

              role={uploadFeedback.type === 'error' ? 'alert' : 'status'}
            >
              {uploadFeedback.type === 'success' && <CheckCircle2 size={15} />}

              <span>{uploadFeedback.message}</span>
            </div>
          )}

          {(sourceFile || uploadingFileName) && (
            <div className="selected-source">
              <FileText size={16} />

              <div>
                <strong>{uploading ? uploadingFileName : sourceFile.original_name}</strong>

                {!uploading && <span>Ready for question generation.</span>}
              </div>

              {!uploading && <CheckCircle2 size={16} />}

              <div className="selected-source-actions">
                {sourceFile && !uploading && (
                  <button
                    type="button"

                    className="selected-source-delete"

                    aria-label="Schedule PDF cleanup"

                    title="Schedule PDF cleanup"

                    disabled={generating || deletingFile}

                    onClick={() => setDeletePrompt(true)}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="section-divider" />

          <div className="section-mini-head">
            <strong>2. Generation settings</strong>
          </div>

          <div className="auth-form">
            <label>
              Paper title
              <input
                className="input"

                value={form.paperTitle}

                required

                aria-required="true"

                onChange={(e) => setForm({ ...form, paperTitle: e.target.value })}

                placeholder="e.g. Machine Learning – Module 2 Test"
              />
            </label>

            <div className="two-inputs">
              <label>
                Number of questions
                <input
                  className="input"

                  type="number"

                  min="1"

                  max="30"

                  value={form.number}

                  onChange={(e) => setForm({ ...form, number: e.target.value })}
                />
              </label>

              <label>
                Question type
                <select
                  className="input"

                  value={form.questionType}

                  onChange={(e) => setForm({ ...form, questionType: e.target.value })}
                >
                  {types.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="two-inputs">
              <label>
                Topic (optional)
                <input
                  className="input"

                  value={form.topic}

                  onChange={(e) => setForm({ ...form, topic: e.target.value })}

                  placeholder="e.g. Supervised learning"
                />
              </label>

              <label>
                Module / Unit (optional)
                <input
                  className="input"

                  value={form.module}

                  onChange={(e) => setForm({ ...form, module: e.target.value })}

                  placeholder="e.g. Module 2"
                />
              </label>
            </div>

            <button
              className="btn btn-primary wide"

              onClick={generate}

              disabled={
                isProcessing ||
                !sourceFile?.id ||
                !selectExistingTeacherPdf(teacherFiles, sourceFile.id) ||
                !form.paperTitle.trim()
              }
            >
              {generating ? (
                'Processing PDF and generating…'
              ) : (
                <>
                  <Sparkles size={15} /> Generate questions
                  {form.questionType === 'mixed' || objectiveTypes.has(form.questionType)
                    ? ' + suggested answers'
                    : ''}
                </>
              )}
            </button>

            {generating && (
              <button
                type="button"

                className="btn btn-secondary wide"

                onClick={cancelGeneration}

                disabled={!activeGenerationJobId || cancellingGeneration}
              >
                {cancellingGeneration ? 'Stopping…' : 'Stop generation'}
              </button>
            )}

            {generationFeedback && (
              <div
                className={`form-note ai-operation-message ${generationFeedback.type}`}

                role={generationFeedback.type === 'error' ? 'alert' : 'status'}
              >
                {generationFeedback.type === 'success' && <CheckCircle2 size={15} />}

                <span>{generationFeedback.message}</span>
              </div>
            )}
          </div>
        </section>

        <section className="glass-panel ai-review-card">
          <div className="section-mini-head">
            <strong>3. Review AI questions</strong>

            {questions.length > 0 && (
              <div className="ai-selection-actions">
                <button className="small-link" onClick={selectAll}>
                  {selectedCount ? 'Clear selection' : 'Select all unsaved'}
                </button>

                <button
                  className="btn btn-secondary"

                  onClick={saveSelected}

                  disabled={saving || selectedCount === 0 || selectedSavedCount === selectedCount}
                >
                  <Save size={14} />{' '}
                  {saving
                    ? 'Saving…'
                    : `Add selected to Question Bank${selectedCount ? ` (${selectedCount})` : ''}`}
                </button>
              </div>
            )}
          </div>

          {questions.length ? (
            <div className="generated-list editable-ai-list">
              {questions.map((q, i) => {
                const correctAnswers = String(q.correctAnswer || '')
                  .split(/\s*\|\|\s*/)

                  .filter(Boolean);

                return (
                  <article className="generated-question" key={`${i}-${q.question.slice(0, 18)}`}>
                    <div className="question-top">
                      <input
                        type="checkbox"

                        checked={saved.has(i) || selected.has(i)}

                        disabled={saved.has(i)}

                        onChange={() => toggle(i)}

                        aria-label={`Select question ${i + 1}`}
                      />

                      <span>Q{i + 1}</span>

                      <span className="type-badge">{q.type.replace('_', ' ')}</span>

                      {saved.has(i) && <span className="saved-badge">In Question Bank</span>}
                    </div>

                    <textarea
                      className="input textarea ai-question-edit"
                      aria-label={`Edit question ${i + 1}`}
                      value={q.question || ''}
                      rows={2}
                      wrap="soft"
                      onChange={(e) => updateQuestion(i, { question: e.target.value })}
                      style={{
                        height: '64px',
                        minHeight: '64px',
                        maxHeight: '180px',
                        resize: 'vertical',
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                        lineHeight: 1.5,
                      }}
                    />

                    {['mcq', 'multiple_select'].includes(q.type) && (
                      <div className="ai-options-edit">
                        {q.options.map((option, j) => (
                          <div className="ai-option-edit-row" key={j}>
                            <label className="ai-correct-toggle">
                              <input
                                type={q.type === 'mcq' ? 'radio' : 'checkbox'}

                                name={`correct-option-${i}`}

                                checked={correctAnswers.some(
                                  (answer) => answer.toLocaleLowerCase() === option.toLocaleLowerCase(),
                                )}

                                onChange={(e) => setCorrectOption(i, j, e.target.checked)}

                                aria-label={`${q.type === 'mcq' ? 'Correct answer' : 'Correct option'} ${j + 1}`}
                              />

                              <span>{q.type === 'mcq' ? 'Correct' : 'Select'}</span>
                            </label>

                            <input
                              className="input"

                              value={option}

                              onChange={(e) => updateOption(i, j, e.target.value)}

                              aria-label={`Edit option ${j + 1}`}

                              placeholder={`Option ${j + 1}`}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'true_false' && (
                      <div className="ai-options-edit">
                        {q.options.map((option, j) => (
                          <label className="ai-correct-toggle ai-true-false-choice" key={option}>
                            <input
                              type="radio"

                              name={`correct-option-${i}`}

                              checked={correctAnswers.some(
                                (answer) => answer.toLocaleLowerCase() === option.toLocaleLowerCase(),
                              )}

                              onChange={() => setCorrectOption(i, j, true)}
                            />

                            <span>{option}</span>
                          </label>
                        ))}
                      </div>
                    )}

                    {q.type === 'fill_blank' && (
                      <label>
                        Correct answer
                        <input
                          className="input"

                          value={q.correctAnswer || ''}

                          onChange={(e) => updateQuestion(i, { correctAnswer: e.target.value })}

                          placeholder="Answer || accepted alternative"
                        />
                      </label>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="empty-state plain ai-empty">
              <div className="empty-icon">
                <Sparkles size={25} />
              </div>

              <strong>No questions generated yet</strong>
            </div>
          )}
        </section>
      </div>

      <ConfirmModal
        open={deletePrompt}

        title="Schedule PDF cleanup?"

        message="The source PDF will be removed after a safety delay when no AI job or retry still needs it. AI history and saved questions are preserved."

        cancelLabel="Keep PDF"

        confirmLabel={deletingFile ? 'Scheduling…' : 'Schedule cleanup'}

        danger

        confirmDisabled={deletingFile}

        onClose={() => !deletingFile && setDeletePrompt(false)}

        onConfirm={deleteSourceFile}
      />
    </>
  );
}
