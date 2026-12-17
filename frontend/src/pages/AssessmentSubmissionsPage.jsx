import { useEffect, useState } from 'react';
import { ArrowLeft, Clock3, Eye, History, Mail, RefreshCw, StopCircle, UserCheck } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import Loading from '../components/Loading';
import EmptyState from '../components/EmptyState';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { formatDateTime } from '../utils/datetime';
import Modal from '../components/Modal';

export default function AssessmentSubmissionsPage({ id, onToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [reminderSubject, setReminderSubject] = useState('');
  const [reminderMessage, setReminderMessage] = useState('');
  const [endExamOpen, setEndExamOpen] = useState(false);
  const [endingExam, setEndingExam] = useState(false);
  const [retakeWarning, setRetakeWarning] = useState(null);
  const [retakeConfirm, setRetakeConfirm] = useState(null);
  const [retakeBusy, setRetakeBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setData(await api.get(`/evaluations/assessment/${id}/submissions`));
    } catch (e) {
      onToast(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [id]);

  if (loading) return <Loading text="Loading class submissions..." />;
  if (!data) return null;

  const submitted = data.submissions.filter(s => (s.attempts || []).some(attempt => ['submitted', 'evaluating', 'evaluated'].includes(attempt.submission_status))).length;
  const published = data.submissions.filter(s => (s.attempts || []).some(attempt => attempt.result_id)).length;
  const notSubmitted = data.submissions.filter(s => !(s.attempts || []).some(attempt => ['submitted', 'evaluating', 'evaluated'].includes(attempt.submission_status))).length;
  const eligibleForRetake = data.submissions.filter(student => Number(student.attempt_count || 0) > 0 && student.submission_status !== 'in_progress' && !Number(student.retake_available)).length;
  const completedStatus = status => ['submitted', 'evaluating', 'evaluated'].includes(status);

  const requestIndividualRetake = student => {
    setRetakeWarning({ type: 'individual', studentId: student.student_id, studentName: student.student_name, nextAttempt: Number(student.attempt_number || 0) + 1 });
  };

  const requestRetakeAll = () => {
    if (!eligibleForRetake) return;
    setRetakeWarning({ type: 'all', eligibleCount: eligibleForRetake });
  };

  const continueRetakeConfirmation = () => {
    setRetakeConfirm(retakeWarning);
    setRetakeWarning(null);
  };

  const confirmRetake = async () => {
    if (!retakeConfirm || retakeBusy) return;
    setRetakeBusy(true);
    try {
      const result = retakeConfirm.type === 'all'
        ? await api.post(`/evaluations/assessment/${id}/retake-all`, {})
        : await api.post(`/evaluations/assessment/${id}/retake`, { studentId: retakeConfirm.studentId });
      setRetakeConfirm(null);
      if (retakeConfirm.type === 'all') {
        onToast?.(`Retake granted to ${Number(result.granted || 0)} student(s). ${Number(result.skippedInProgress || 0)} in progress, ${Number(result.skippedAlreadyAvailable || 0)} already had a retake, ${Number(result.skippedNoAttempt || 0)} had not attempted.`);
      } else {
        onToast?.(`${retakeConfirm.studentName} can now start Attempt #${result.attemptNumber}.`);
      }
      await load();
    } catch (error) {
      onToast?.(error.message || 'Unable to grant the retake.');
    } finally {
      setRetakeBusy(false);
    }
  };


  const endExamNow = async () => {
    setEndingExam(true);
    try {
      const result = await api.post(`/assessments/${id}/end`, {});
      setEndExamOpen(false);
      onToast?.(`Exam ended. ${Number(result?.endedAttempts || 0)} active attempt(s) submitted.`);
      await load();
    } catch (error) {
      onToast?.(error.message || 'Unable to end this exam.');
    } finally {
      setEndingExam(false);
    }
  };

  const sendReminders = async event => {
    event.preventDefault();
    setSendingReminder(true);
    try {
      const result = await api.post(
        `/evaluations/assessment/${id}/reminders`,
        { subject: reminderSubject, message: reminderMessage },
        {
          timeout: 120000,
          timeoutMessage: 'Reminder delivery timed out. Check your SMTP logs before retrying to avoid sending duplicate emails.'
        }
      );
      onToast(`Reminder emails sent: ${result.sent}. Failed: ${result.failed}.`);
      setReminderOpen(false);
    } catch (error) {
      onToast(error.message);
    } finally {
      setSendingReminder(false);
    }
  };

  const openReminder = () => {
    setReminderSubject(`Assessment Reminder: ${data.assessment.title} – Submission Pending`);
    setReminderMessage(
      `Dear {{studentName}},\n\n` +
      `This is a friendly reminder regarding your upcoming assessment, {{assessmentTitle}}.\n\n` +
      `ASSESSMENT DETAILS\n` +
      `Assessment: {{assessmentTitle}}\n` +
      `Available From: {{startTime}}\n` +
      `Submission Deadline: {{deadline}}\n\n` +
      `We encourage you to begin your assessment on time and ensure that your answers are completed and submitted before the deadline.\n\n` +
      `Please log in to your Assessly student portal to access the assessment and complete your submission.\n\n` +
      `If you have already submitted your assessment, please disregard this reminder.\n\n` +
      `We wish you the very best with your assessment. Stay focused, plan your time well, and have a productive day!\n\n` +
      `Best Regards,\n{{teacherName}}\nAssessly – Academic Assessment Platform`
    );
    setReminderOpen(true);
  };

  return <>
    <PageHeader
      eyebrow="Assessment submissions"
      title={data.assessment.title}
      actions={<>
        <button className="btn btn-secondary" onClick={() => navigate('/assessments')}>
          <ArrowLeft size={16} /> Back to assessments
        </button>
        {eligibleForRetake > 0 && <button className="btn btn-secondary" onClick={requestRetakeAll}>
          <RefreshCw size={15} /> Retake all ({eligibleForRetake})
        </button>}
        {notSubmitted > 0 && <button className="btn btn-primary" onClick={openReminder}>
          <Mail size={15} /> Remind pending students ({notSubmitted})
        </button>}
      </>}
    />

    <div className="evaluation-toolbar glass-panel">
      <div><span>Students</span><strong>{data.submissions.length}</strong></div>
      <div><span>Submitted</span><strong>{submitted}</strong></div>
      <div><span>Not submitted</span><strong>{notSubmitted}</strong></div>
      <div><span>Results published</span><strong>{published}</strong></div>
      <div className="assessment-end-action" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
        {['published', 'active'].includes(data.assessment.status) ? (
          <button className="btn btn-danger" type="button" onClick={() => setEndExamOpen(true)}>
            <StopCircle size={16} /> End exam
          </button>
        ) : data.assessment.status === 'closed' ? (
          <span className="status draft">Exam ended</span>
        ) : null}
      </div>
    </div>

    {data.submissions.length ? <div className="record-list">{data.submissions.map(student => {
      const submittedStatus = completedStatus(student.submission_status);
      const pending = Number(student.pending_count || 0);
      const attempts = Array.isArray(student.attempts) ? student.attempts : [];
      const orderedAttempts = [...attempts].sort((a, b) => Number(b.attempt_number) - Number(a.attempt_number));
      const latestAttempt = orderedAttempts[0] || null;
      const publishedAttempts = attempts.filter(attempt => attempt.result_id && attempt.published_at);
      const selectedAttempt = data.assessment.retake_result_policy === 'latest'
        ? (latestAttempt?.result_id && latestAttempt?.published_at ? latestAttempt : null)
        : (publishedAttempts.length
          ? [...publishedAttempts].sort((a, b) => Number(b.obtained_marks || 0) - Number(a.obtained_marks || 0) || Number(b.attempt_number) - Number(a.attempt_number))[0]
          : null);
      const nextAttempt = Number(student.attempt_number || 0) + 1;
      return <article className="glass-panel record-card teacher-submission-card" key={student.student_id}>
        <div className="record-main">
          <span className="record-kicker"><UserCheck size={13} /> {student.email}</span>
          <h3>{student.student_name}</h3>
          <div className="record-meta">
            <span>{student.attempt_count || 0} attempt(s)</span>
            <span>{student.submitted_at ? `Latest submitted ${formatDateTime(student.submitted_at)}` : 'Not submitted yet'}</span>
          </div>
          {attempts.length > 1 && <details className="student-attempt-history">
            <summary><History size={13}/> View attempt history ({attempts.length})</summary>
            <div className="student-attempt-history-list">
              {attempts.map(attempt => <div className="student-attempt-history-item" key={attempt.submission_id}>
                <div>
                  <strong>Attempt #{attempt.attempt_number}</strong>
                  <span>{attempt.submitted_at ? formatDateTime(attempt.submitted_at) : 'In progress'}</span>
                  <span>{attempt.result_id ? `${attempt.obtained_marks}/${data.assessment.total_marks} · ${attempt.percentage}%` : attempt.pending_count ? `${attempt.pending_count} written answer(s) pending` : attempt.submission_status}</span>
                </div>
                {completedStatus(attempt.submission_status) && <button type="button" className="small-link" onClick={() => navigate(`/evaluation/${attempt.submission_id}`)}>
                  Review <Eye size={12}/>
                </button>}
              </div>)}
            </div>
          </details>}
        </div>
        <div className="record-score">
          {selectedAttempt ? <>
            <strong>{selectedAttempt.obtained_marks}/{data.assessment.total_marks}</strong>
            <span>{data.assessment.retake_result_policy === 'latest' ? 'Latest published score' : 'Highest published score'} · Attempt #{selectedAttempt.attempt_number}</span>
          </> : submittedStatus ? <>
            <strong>{student.graded_score ?? student.auto_score ?? 0}</strong>
            <span>{pending ? `${pending} written pending` : 'Ready for result'}</span>
          </> : <>
            <strong>—</strong>
            <span>Waiting for submission</span>
          </>}
        </div>
        <div className="teacher-submission-actions">
          {submittedStatus
            ? <button className="btn btn-primary" onClick={() => navigate(`/evaluation/${student.submission_id}`)}>
                <Eye size={14} /> Review latest
              </button>
            : <span className="status draft"><Clock3 size={13} /> {student.submission_status === 'in_progress' ? 'In progress' : 'Not submitted'}</span>}
          {Number(student.retake_available) ? <span className="status published">Attempt #{nextAttempt} available</span>
            : submittedStatus && <button type="button" className="btn btn-secondary" onClick={() => requestIndividualRetake(student)}>
                <RefreshCw size={14}/> Allow retake
              </button>}
        </div>
      </article>;
    })}</div> : <EmptyState title="No students in this class" text="Students who join this class will appear here for this assessment." />}

    <Modal open={Boolean(retakeWarning)} title={retakeWarning?.type === 'all' ? 'Warning: grant retake to the class?' : 'Warning: grant an additional attempt?'} onClose={() => !retakeBusy && setRetakeWarning(null)}>
      {retakeWarning && <div className="auth-form">
        {retakeWarning.type === 'all' ? <>
          <p className="helper-text">You are about to grant one additional attempt to {retakeWarning.eligibleCount} eligible student(s) in this assessment.</p>
          <ul className="retake-warning-list">
            <li>Only students who have already submitted an attempt will receive a retake.</li>
            <li>Students with an attempt currently in progress will be skipped.</li>
            <li>Students who already have an unused retake permission will not receive a duplicate.</li>
            <li>Every previous submission and mark will remain preserved.</li>
            <li>An in-app notification will be created according to each student's notification preferences.</li>
          </ul>
        </> : <>
          <p className="helper-text">You are about to grant <strong>{retakeWarning.studentName}</strong> permission to start Attempt #{retakeWarning.nextAttempt}.</p>
          <ul className="retake-warning-list">
            <li>This permission applies only to this student.</li>
            <li>Their previous answers and marks will remain preserved.</li>
            <li>An in-app notification will be created according to the student's notification preferences.</li>
          </ul>
        </>}
        <div className="stack-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary" type="button" onClick={() => setRetakeWarning(null)}>Cancel</button>
          <button className="btn btn-primary" type="button" onClick={continueRetakeConfirmation}>Continue</button>
        </div>
      </div>}
    </Modal>

    <Modal open={Boolean(retakeConfirm)} title="Confirm retake permission" onClose={() => !retakeBusy && setRetakeConfirm(null)}>
      {retakeConfirm && <div className="auth-form">
        <p className="helper-text">{retakeConfirm.type === 'all'
          ? `Confirm granting one extra attempt to ${retakeConfirm.eligibleCount} eligible student(s). This action will be recorded. In-app notifications follow each student's notification preferences.`
          : `Confirm granting Attempt #${retakeConfirm.nextAttempt} to ${retakeConfirm.studentName}. This action will be recorded. In-app notifications follow the student's notification preferences.`}</p>
        <div className="stack-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary" type="button" onClick={() => setRetakeConfirm(null)} disabled={retakeBusy}>Go back</button>
          <button className="btn btn-primary" type="button" onClick={confirmRetake} disabled={retakeBusy}>
            <RefreshCw size={14}/> {retakeBusy ? 'Granting…' : 'Confirm and grant'}
          </button>
        </div>
      </div>}
    </Modal>

    <Modal open={endExamOpen} title="End this exam now?" onClose={() => !endingExam && setEndExamOpen(false)}>
      <div className="auth-form">
        <p className="helper-text">
          This will immediately close the exam for every student. Any in-progress attempt will be submitted automatically,
          and students who have not started will no longer be able to access it. This action cannot be undone.
        </p>
        <div className="stack-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-secondary" type="button" onClick={() => setEndExamOpen(false)} disabled={endingExam}>
            Cancel
          </button>
          <button className="btn btn-danger" type="button" onClick={endExamNow} disabled={endingExam}>
            <StopCircle size={15} /> {endingExam ? 'Ending exam…' : 'Confirm end exam'}
          </button>
        </div>
      </div>
    </Modal>

    <Modal open={reminderOpen} title="Email students who have not submitted" onClose={() => setReminderOpen(false)}>
      <form className="auth-form reminder-form" onSubmit={sendReminders}>
        <p className="helper-text">
          A separate email will be sent to each enrolled student who has not submitted this assessment.
          Personalize the message with the placeholders below.
        </p>
        <label>
          Email subject
          <input className="input" value={reminderSubject} onChange={event => setReminderSubject(event.target.value)} maxLength={180} required />
        </label>
        <label>
          Message
          <textarea className="input textarea" rows={12} value={reminderMessage} onChange={event => setReminderMessage(event.target.value)} maxLength={5000} required />
        </label>
        <div className="reminder-placeholders">
          <strong>Available placeholders</strong>
          <code>{'{{studentName}}'}</code>
          <code>{'{{assessmentTitle}}'}</code>
          <code>{'{{startTime}}'}</code>
          <code>{'{{deadline}}'}</code>
          <code>{'{{teacherName}}'}</code>
        </div>
        <button className="btn btn-primary wide" disabled={sendingReminder}>
          {sendingReminder ? 'Sending emails…' : `Send reminder to ${notSubmitted} student(s)`}
        </button>
      </form>
    </Modal>
  </>;
}
