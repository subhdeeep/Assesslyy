import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, ClipboardCheck, History, Printer, RefreshCw, Users } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import Loading from '../components/Loading';
import EmptyState from '../components/EmptyState';
import { useAuth } from '../context/AuthContext';
import { navigate } from '../utils/router';
import { formatDateTime, formatDate } from '../utils/datetime';

export default function ResultsPage({ onToast }) {
  const { user } = useAuth();
  const student = user.role === 'student';
  const [results, setResults] = useState([]);
  const [history, setHistory] = useState([]);
  const [pending, setPending] = useState([]);
  const [summary, setSummary] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const request = student
      ? Promise.all([api.get('/results'), api.get('/submissions/history')])
      : Promise.all([api.get('/results/teacher-summary'), api.get('/evaluations/pending')]);

    request
      .then(([primary, secondary]) => {
        if (student) {
          setResults(Array.isArray(primary?.results) ? primary.results : []);
          setHistory(Array.isArray(secondary?.history) ? secondary.history : []);
        } else {
          setSummary(Array.isArray(primary?.assessments) ? primary.assessments : []);
          setPending(Array.isArray(secondary?.submissions) ? secondary.submissions : []);
        }
      })
      .catch(e => onToast(e.message))
      .finally(() => setLoading(false));
  }, [student]);

  if (loading) return <Loading />;

  return student
    ? <StudentResults history={history} results={results} />
    : <TeacherResults summary={summary} pending={pending} />;
}

function StudentResults({ history, results }) {
  const [tab, setTab] = useState('history');
  return <>
    <PageHeader eyebrow="Records & performance" title="Results & history" description="Everything you have attempted, submitted, and received." />
    <div className="tabs-row">
      <button className={tab === 'history' ? 'tab active' : 'tab'} onClick={() => setTab('history')}><History size={15}/> Attempt history</button>
      <button className={tab === 'published' ? 'tab active' : 'tab'} onClick={() => setTab('published')}><CheckCircle2 size={15}/> Published results</button>
    </div>
    {tab === 'history' ? <StudentHistory items={history}/> : <PublishedResults items={results}/>} 
  </>;
}

function TeacherResults({ summary, pending }) {
  const [tab, setTab] = useState('overview');
  return <>
    <PageHeader eyebrow="Evaluation workspace" title="Results & evaluation" description="See how many students submitted each assessment, then open an assessment to inspect individual answers." />
    <div className="tabs-row">
      <button className={tab === 'overview' ? 'tab active' : 'tab'} onClick={() => setTab('overview')}><Users size={15}/> Assessment overview</button>
      <button className={tab === 'pending' ? 'tab active' : 'tab'} onClick={() => setTab('pending')}><ClipboardCheck size={15}/> Pending evaluation</button>
    </div>
    {tab === 'overview' ? <TeacherOverview items={summary}/> : <TeacherPending items={pending}/>} 
  </>;
}

function StudentHistory({ items }) {
  if (!items.length) return <EmptyState title="No attempt records yet" text="Your submitted assessments and their review status will appear here."/>;

  const groups = new Map();
  for (const item of items) {
    const key = String(item.assessment_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  return <div className="record-list student-attempt-groups">{[...groups.entries()].map(([assessmentId, rawAttempts]) => {
    const attempts = [...rawAttempts].sort((a, b) => Number(a.attempt_number) - Number(b.attempt_number));
    const latest = attempts[attempts.length - 1];
    const policy = latest.retake_result_policy || attempts[0].retake_result_policy || 'highest';
    const publishedAttempts = attempts.filter(attempt => attempt.result_id && attempt.published_at);
    const selected = policy === 'latest'
      ? (latest.result_id && latest.published_at ? latest : null)
      : (publishedAttempts.length
        ? [...publishedAttempts].sort((a, b) => Number(b.obtained_marks || 0) - Number(a.obtained_marks || 0) || Number(b.attempt_number) - Number(a.attempt_number))[0]
        : null);
    const retakeAvailable = attempts.some(attempt => Number(attempt.retake_available) === 1);

    return <article className="glass-panel student-attempt-group" key={assessmentId}>
      <div className="student-attempt-group-head">
        <div>
          <span className="record-kicker">{latest.class_name}</span>
          <h3>{latest.title}</h3>
          <div className="record-meta"><span>{attempts.length} attempt(s)</span>{latest.deadline && <span>Original deadline {formatDateTime(latest.deadline)}</span>}</div>
        </div>
        <div className="student-final-score">
          <span>{policy === 'latest' ? 'Latest published score' : 'Highest published score'}</span>
          <strong>{selected ? `${selected.obtained_marks}/${selected.total_marks}` : '—'}</strong>
          {selected && <small>{selected.percentage}% · Attempt #{selected.attempt_number}</small>}
          {!selected && <small>{policy === 'latest' ? 'Latest attempt result pending' : 'Awaiting result'}</small>}
        </div>
      </div>
      {retakeAvailable && <div className="student-retake-notice">
        <RefreshCw size={14}/> Your teacher has granted another attempt. Open My Assessments to start Attempt #{Number(latest.attempt_number || 0) + 1}.
      </div>}
      <div className="student-attempt-history-list">
        {attempts.map(attempt => {
          const inProgress = attempt.status === 'in_progress';
          const isPublished = Boolean(attempt.result_id && attempt.published_at);
          const statusLabel = inProgress ? 'In progress' : isPublished ? 'Result published' : attempt.pending_count ? 'Evaluation pending' : String(attempt.status || 'Submitted').replaceAll('_', ' ');
          return <div className="student-attempt-history-item" key={attempt.id}>
            <div className="student-attempt-history-info">
              <strong>Attempt #{attempt.attempt_number}</strong>
              <span>{attempt.submitted_at ? `Submitted ${formatDateTime(attempt.submitted_at)}` : `Started ${formatDateTime(attempt.started_at)}`}</span>
              <span className={isPublished ? 'attempt-history-score published' : 'attempt-history-score'}>{isPublished ? `${attempt.obtained_marks}/${attempt.total_marks} · ${attempt.percentage}%` : statusLabel}</span>
            </div>
            <div className="student-attempt-history-actions">
              <span className={`status ${isPublished ? 'published' : inProgress ? 'active' : 'draft'}`}>{statusLabel}</span>
              <button className="small-link" onClick={() => navigate(inProgress ? `/assessments/${attempt.assessment_id}` : `/submissions/${attempt.id}`)}>
                {inProgress ? 'Continue' : 'Review'} <ArrowRight size={13}/>
              </button>
            </div>
          </div>;
        })}
      </div>
    </article>;
  })}</div>;
}

function TeacherOverview({ items }) {
  return items.length ? <div className="record-list">{items.map(item => {
    const total = Number(item.total_students || 0);
    const submitted = Number(item.submitted_students || 0);
    const published = Number(item.results_published || 0);
    const waiting = Math.max(0, total - submitted);
    return <article className="glass-panel record-card teacher-result-summary" key={item.id}>
      <div className="record-main">
        <span className="record-kicker">{item.class_name}{item.section ? ` · Sec ${item.section}` : ''}{item.batch_year ? ` · ${item.batch_year}` : ''}</span>
        <h3>{item.title}</h3>
        <div className="record-meta"><span>Submitted {submitted}/{total}</span><span>Waiting {waiting}</span><span>Results published {published}</span></div>
      </div>
      <div className="record-score"><strong>{submitted}/{total}</strong><span>students submitted</span></div>
      <button className="btn btn-primary" onClick={() => navigate(`/assessment-submissions/${item.id}`)}>View students <ArrowRight size={14}/></button>
    </article>;
  })}</div> : <EmptyState title="No assessment results yet" text="Create and publish an assessment to see submission counts here."/>;
}

function TeacherPending({ items }) {
  return items.length ? <div className="record-list">{items.map(item => <article className="glass-panel record-card" key={item.id}>
    <div className="record-main">
      <span className="record-kicker">{item.class_name}</span>
      <h3>{item.title}</h3>
      <div className="record-meta"><span>Student: {item.student_name}</span><span>Submitted {item.submitted_at ? formatDateTime(item.submitted_at) : '—'}</span><span>{item.pending_count} written question(s) pending</span></div>
    </div>
    <div className="record-score"><strong>{item.obtained_marks}/{item.total_marks}</strong><span>Auto/objective score</span></div>
    <button className="btn btn-primary" onClick={() => navigate(`/evaluation/${item.id}`)}>Review answers <ArrowRight size={14}/></button>
  </article>)}</div> : <EmptyState title="Nothing needs evaluation" text="When students submit work, their pending written answers will appear here."/>;
}

function openPrintableResult(r) {
  api.get(`/results/${r.id}/print-data`).then(({ result, questions = [], correctionHistory = [] }) => {
    const win = window.open('', '_blank', 'width=1000,height=800');
    if (!win) {
      alert('Please allow pop-ups to open the printable result.');
      return;
    }

    const studentName = result.student_name || result.student_email || 'Student';
    const institutionName = result.institution_name || 'Assessly';
    const publishedDate = result.published_at ? formatDateTime(result.published_at) : '—';
    const score = `${result.obtained_marks ?? '—'} / ${result.total_marks ?? '—'}`;
    const percentage = Number.isFinite(Number(result.percentage)) ? `${Number(result.percentage).toFixed(2)}%` : '—';
    const logoUrl = safePrintImageUrl(result.institution_logo);

    const metaItems = [
      ['Student name', studentName],
      ['Student code', result.student_code],
      ['Roll number', result.roll_number],
      ['Section', result.student_section],
      ['Class / Semester', result.class_grade_semester],
      ['Academic year', result.academic_year],
      ['Institution', result.institution_name],
      ['Department', result.department_stream],
      ['Subject', result.subject_name],
      ['Teacher', result.teacher_name],
      ['Assessment type', result.assessment_type]
    ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '');

    const rows = questions.map((question, index) => `
      <tr>
        <td class="question-number">${index + 1}</td>
        <td class="question-cell">${escapeHtml(question.question_text).replace(/\n/g, '<br>')}</td>
        <td class="marks-cell"><strong>${escapeHtml(question.awarded_marks ?? '—')}</strong><span> / ${escapeHtml(question.marks)}</span></td>
        <td class="feedback-cell">${escapeHtml(question.feedback || '—').replace(/\n/g, '<br>')}</td>
      </tr>
    `).join('');

    const infoCards = metaItems.map(([label, value]) => `
      <div class="info-item"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>
    `).join('');

    const gradeCard = result.grade
      ? `<div class="score-card"><span>Grade</span><strong>${escapeHtml(result.grade)}</strong></div>`
      : '';
    const remarks = result.remarks
      ? `<section class="remarks"><h2>Teacher remarks</h2><p>${escapeHtml(result.remarks).replace(/\n/g, '<br>')}</p></section>`
      : '';
    const correctionRows = correctionHistory.map(item => `
      <tr>
        <td>${escapeHtml(item.questionNumber || '—')}</td>
        <td>${escapeHtml(Number(item.previousMarks).toFixed(2))} → ${escapeHtml(Number(item.correctedMarks).toFixed(2))}</td>
        <td>${escapeHtml(item.reason || 'Marks corrected after rechecking.')}</td>
        <td>${escapeHtml(item.teacherName || 'Teacher')}<br><span>${escapeHtml(item.createdAt ? formatDateTime(item.createdAt) : '—')}</span></td>
      </tr>
    `).join('');
    const correctionSection = correctionHistory.length
      ? `<section class="revision-section"><div class="section-title"><h2>Mark correction history</h2><span>${correctionHistory.length} revision(s)</span></div><table class="revision-table"><thead><tr><th>Question</th><th>Marks revised</th><th>Reason</th><th>Updated by / date</th></tr></thead><tbody>${correctionRows}</tbody></table></section>`
      : '';
    const logo = logoUrl
      ? `<img class="institution-logo" src="${escapeHtml(logoUrl)}" alt="Institution logo">`
      : `<div class="brand-mark">A</div>`;

    win.document.open();
    win.document.write(`<!doctype html>
      <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>${escapeHtml(result.result_id || 'Assessly Result')}</title>
        <style>
          @page { size: A4; margin: 14mm 13mm 16mm; }
          * { box-sizing: border-box; }
          html, body { margin: 0; padding: 0; color: #17283e; font-family: Arial, Helvetica, sans-serif; font-size: 10pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          body { background: #edf2f7; }
          .report { width: 100%; max-width: 190mm; min-height: 267mm; margin: 24px auto; padding: 15mm 14mm 12mm; background: #fff; box-shadow: 0 12px 42px rgba(13,35,57,.15); }
          .topline { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding-bottom: 17px; border-bottom: 2px solid #168fe5; }
          .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
          .brand-mark { width: 38px; height: 38px; flex: 0 0 38px; display: grid; place-items: center; border-radius: 11px; background: #138fe8; color: #fff; font-size: 21px; font-weight: 800; }
          .institution-logo { width: 42px; height: 42px; object-fit: contain; }
          .brand-copy strong { display: block; font-size: 15pt; letter-spacing: -.4px; }
          .brand-copy span { display: block; margin-top: 3px; color: #718197; font-size: 8pt; }
          .institution { max-width: 58%; text-align: right; font-size: 10pt; font-weight: 700; line-height: 1.4; overflow-wrap: anywhere; }
          .institution small { display: block; margin-top: 3px; color: #748397; font-size: 7.5pt; font-weight: 400; }
          .report-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin: 23px 0 16px; }
          .eyebrow { margin: 0 0 6px; color: #1686d4; font-size: 7.5pt; font-weight: 800; letter-spacing: 1.3px; text-transform: uppercase; }
          h1 { margin: 0; color: #13243a; font-size: 23pt; line-height: 1.15; letter-spacing: -.7px; }
          .assessment-title { margin: 7px 0 0; color: #5c6e84; font-size: 10pt; line-height: 1.5; }
          .result-stamp { flex: 0 0 auto; padding: 7px 10px; border: 1px solid #b9e5d7; border-radius: 999px; background: #effaf6; color: #13845e; font-size: 7pt; font-weight: 800; letter-spacing: .7px; text-transform: uppercase; white-space: nowrap; }
          .summary { display: grid; grid-template-columns: 1.35fr 1fr 1fr ${result.grade ? '0.8fr' : ''}; gap: 9px; margin: 17px 0 18px; }
          .score-card { min-height: 77px; padding: 12px 13px; border: 1px solid #dce5ef; border-radius: 9px; background: #f7fafd; }
          .score-card.primary { border-color: #b9dff8; background: #eef7fe; }
          .score-card span { display: block; color: #708197; font-size: 7pt; font-weight: 800; letter-spacing: .65px; text-transform: uppercase; }
          .score-card strong { display: block; margin-top: 8px; color: #142b45; font-size: 19pt; line-height: 1; }
          .score-card.primary strong { color: #087ecb; font-size: 22pt; }
          .section-title { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 22px 0 9px; }
          .section-title h2, .remarks h2 { margin: 0; color: #1c3048; font-size: 10pt; }
          .section-title span { color: #748397; font-size: 7.5pt; }
          .info-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0; overflow: hidden; border: 1px solid #dce5ef; border-radius: 9px; }
          .info-item { min-height: 55px; padding: 9px 11px; border-right: 1px solid #e3eaf1; border-bottom: 1px solid #e3eaf1; min-width: 0; }
          .info-item:nth-child(3n) { border-right: 0; }
          .info-item:nth-last-child(-n+3) { border-bottom: 0; }
          .info-item span { display: block; color: #77879a; font-size: 6.8pt; font-weight: 700; letter-spacing: .45px; text-transform: uppercase; }
          .info-item strong { display: block; margin-top: 5px; color: #223750; font-size: 8.5pt; line-height: 1.35; overflow-wrap: anywhere; }
          table { width: 100%; margin-top: 10px; border-collapse: collapse; table-layout: fixed; }
          thead { display: table-header-group; }
          tr { break-inside: avoid; page-break-inside: avoid; }
          th { padding: 9px 8px; background: #142b45; color: #fff; font-size: 7.5pt; text-align: left; letter-spacing: .3px; }
          td { padding: 9px 8px; border-bottom: 1px solid #e2e9f0; color: #2e4055; font-size: 8pt; line-height: 1.45; vertical-align: top; overflow-wrap: anywhere; }
          tbody tr:nth-child(even) { background: #f7fafd; }
          th:nth-child(1), td:nth-child(1) { width: 8%; }
          th:nth-child(2), td:nth-child(2) { width: 55%; }
          th:nth-child(3), td:nth-child(3) { width: 15%; }
          th:nth-child(4), td:nth-child(4) { width: 22%; }
          .question-number { color: #1686d4; font-weight: 800; }
          .marks-cell { white-space: nowrap; }
          .marks-cell strong { color: #172e48; }
          .marks-cell span { color: #718197; }
          .feedback-cell { color: #5c6e84; }
          .remarks { margin-top: 18px; padding: 12px 13px; border: 1px solid #dce5ef; border-radius: 9px; background: #fafcfe; break-inside: avoid; }
          .remarks p { margin: 7px 0 0; color: #4d6076; font-size: 8.5pt; line-height: 1.55; }
          .revision-section { margin-top: 18px; break-inside: auto; }
          .revision-table { margin-top: 7px; }
          .revision-table th { background: #eaf2f9; color: #28435f; }
          .revision-table td { font-size: 7.2pt; }
          .revision-table td span { color: #718197; font-size: 6.8pt; }
          .signature-row { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; margin-top: 37px; break-inside: avoid; }
          .signature { padding-top: 7px; border-top: 1px solid #9aa9b8; color: #65768b; font-size: 7.5pt; }
          .signature strong { display: block; margin-bottom: 3px; color: #293e56; font-size: 8pt; }
          .footer { display: flex; justify-content: space-between; gap: 12px; margin-top: 26px; padding-top: 10px; border-top: 1px solid #e0e7ee; color: #8492a3; font-size: 6.8pt; }
          @media screen { .report { min-height: 267mm; } }
          @media print { body { background: #fff; } .report { max-width: none; min-height: 0; margin: 0; padding: 0; box-shadow: none; } .no-print { display: none !important; } }
          @media (max-width: 700px) { .report { margin: 0; padding: 24px; } .summary { grid-template-columns: 1fr 1fr; } .info-grid { grid-template-columns: 1fr 1fr; } .info-item:nth-child(3n) { border-right: 1px solid #e3eaf1; } .info-item:nth-child(2n) { border-right: 0; } .institution { max-width: 52%; } }
        </style>
      </head>
      <body>
        <main class="report">
          <header class="topline">
            <div class="brand">${logo}<div class="brand-copy"><strong>Assessly</strong><span>Academic Assessment Platform</span></div></div>
            <div class="institution">${escapeHtml(institutionName)}<small>Student assessment record</small></div>
          </header>
          <section class="report-heading">
            <div><p class="eyebrow">Official academic record</p><h1>Assessment Result</h1><p class="assessment-title">${escapeHtml(result.title || 'Assessment')} · ${escapeHtml(result.class_name || 'Class not specified')}</p></div>
            <div class="result-stamp">${correctionHistory.length ? 'Revised result' : 'Result published'}</div>
          </section>
          <section class="summary">
            <div class="score-card primary"><span>Final score</span><strong>${escapeHtml(score)}</strong></div>
            <div class="score-card"><span>Percentage</span><strong>${escapeHtml(percentage)}</strong></div>
            <div class="score-card"><span>Attempt</span><strong>#${escapeHtml(result.attempt_number || r.attempt_number || 1)}</strong></div>
            ${gradeCard}
          </section>
          <section>
            <div class="section-title"><h2>Student & assessment details</h2><span>Published ${escapeHtml(publishedDate)}</span></div>
            <div class="info-grid">${infoCards || `<div class="info-item"><span>Student name</span><strong>${escapeHtml(studentName)}</strong></div>`}</div>
          </section>
          <section>
            <div class="section-title"><h2>Question-wise evaluation</h2><span>${questions.length} questions</span></div>
            <table><thead><tr><th>No.</th><th>Question</th><th>Marks</th><th>Teacher feedback</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No question details are available for this result.</td></tr>'}</tbody></table>
          </section>
          ${remarks}
          ${correctionSection}
          <div class="signature-row">
            <div class="signature"><strong>${escapeHtml(result.teacher_name || 'Teacher / Evaluator')}</strong>Teacher / Evaluator</div>
            <div class="signature"><strong>${escapeHtml(institutionName)}</strong>Institution / Academic office</div>
          </div>
          <footer class="footer"><span>Result ID: ${escapeHtml(result.result_id || '—')}</span><span>Generated from Assessly · Keep this report for your records</span></footer>
        </main>
        <script>
          window.addEventListener('load', () => {
            const images = Array.from(document.images);
            Promise.all(images.map(image => image.complete ? Promise.resolve() : new Promise(resolve => { image.onload = resolve; image.onerror = resolve; })))
              .then(() => setTimeout(() => window.print(), 250));
          });
        </script>
      </body></html>`);
    win.document.close();
    win.focus();
  }).catch(e => alert(e.message));
}

function safePrintImageUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value), window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}
function PublishedResults({ items }) {
  if (!items.length) {
    return <EmptyState title="No published results" text="Results will appear here after your teacher publishes them." />;
  }

  return (
    <section className="glass-panel published-results-panel" aria-label="Published assessment results">
      <div className="published-results-scroll">
        <table className="published-results-table">
          <thead>
            <tr>
              <th scope="col">Assessment</th>
              <th scope="col">Published on</th>
              <th scope="col">Score</th>
              <th scope="col">Status</th>
              <th scope="col" className="published-results-actions-heading">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map(result => (
              <tr key={result.id}>
                <td>
                  <div className="published-result-assessment">
                    <strong>{result.title || 'Untitled assessment'}</strong>
                    <span>{result.class_name || 'Class not specified'} · Attempt #{result.attempt_number || 1}</span>
                  </div>
                </td>
                <td>
                  <span className="published-result-date">
                    {result.published_at ? formatDate(result.published_at) : '—'}
                  </span>
                </td>
                <td>
                  <div className="published-result-score">
                    <strong>{result.obtained_marks}/{result.total_marks}</strong>
                    <span>{result.percentage}%</span>
                  </div>
                </td>
                <td>
                  <div className="published-result-status">
                    <span className="status published">Published</span>
                    {Number(result.correction_count || 0) > 0 && (
                      <span className="status corrected">Corrected</span>
                    )}
                  </div>
                </td>
                <td>
                  <div className="published-result-actions">
                    <button
                      className="small-link"
                      onClick={() => result.submission_id && navigate(`/submissions/${result.submission_id}`)}
                      disabled={!result.submission_id}
                    >
                      View <ArrowRight size={13} />
                    </button>
                    <button className="small-link" onClick={() => openPrintableResult(result)}>
                      <Printer size={13} /> Print / PDF
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function escapeHtml(v) { return String(v ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
