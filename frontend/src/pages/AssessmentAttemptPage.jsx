import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Clock3, FileUp, Flag, Send, X } from 'lucide-react';
import { api } from '../services/api';
import Loading from '../components/Loading';
import ConfirmModal from '../components/ConfirmModal';
import { navigate, registerNavigationGuard } from '../utils/router';
import { formatDateTime } from '../utils/datetime';
import { mergeAttemptDraft, readAttemptDraft, writeAttemptDraft } from '../utils/attempt-draft';
import { submitAssessmentWithRetry } from '../utils/submit-with-retry';

const MANUAL_TYPES = new Set(['short_answer', 'long_answer', 'coding']);

// The assessment API returns question_id (the original question ID), while
// older frontend payloads may expose id. Prefer question_id when present.
const getQuestionId = (question) => {
  const value = question?.question_id ?? question?.id;
  return value === undefined || value === null || value === '' ? null : value;
};

const hasAnsweredValue = (answer) => {
  const value = answer?.value;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return value !== undefined && value !== null;
};

function parseAssessmentTimestamp(value) {
  if (!value) return null;
  if (value instanceof Date) return value.getTime();

  const raw = String(value).trim();
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const timestamp = Date.parse(hasTimezone ? normalized : `${normalized}Z`);

  return Number.isFinite(timestamp) ? timestamp : null;
}

export default function AssessmentAttemptPage({ id, onToast }) {
  const [data,setData]=useState(null);
  const [index,setIndex]=useState(0);
  const [answers,setAnswers]=useState({});
  const [loading,setLoading]=useState(true);
  const [loadError,setLoadError]=useState('');
  const [loadRetry,setLoadRetry]=useState(0);
  const [saving,setSaving]=useState(false);
  const [saveError,setSaveError]=useState(false);
  const [submitting,setSubmitting]=useState(false);
  const [autoSubmitFailed,setAutoSubmitFailed]=useState(false);
  const [submitOverview,setSubmitOverview]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [leavePrompt,setLeavePrompt]=useState(false);
  const [retryingNavigation,setRetryingNavigation]=useState(false);
  const [timeLeft,setTimeLeft]=useState(null);
  const [serverOffset,setServerOffset]=useState(0);
  const timersRef=useRef(new Map());
  const pendingRef=useRef(new Map());
  const dirtyRef=useRef(new Map());
  const versionsRef=useRef(new Map());
  const saveChainsRef=useRef(new Map());
  const dataRef=useRef(null);
  const navigationActionRef=useRef(null);
  const flushAllRef=useRef(null);
  const submitInFlightRef=useRef(false);
  const autoSubmitTriggeredRef=useRef(false);
  const submitAttemptRef=useRef(null);

  useEffect(()=>{
    let cancelled=false;
    autoSubmitTriggeredRef.current=false;
    submitInFlightRef.current=false;
    setAutoSubmitFailed(false);
    setLoading(true);
    setLoadError('');
    setData(null);
    dataRef.current=null;
    setAnswers({});
    setIndex(0);
    setTimeLeft(null);

    api.post(`/assessments/${id}/start`,{}).then(d=>{
      if(cancelled)return;
      if(!d?.assessment || !d?.submission?.id || !Array.isArray(d?.questions)){
        throw new Error('The server returned incomplete assessment data.');
      }
      const questionIds = d.questions.map(getQuestionId);
      if (questionIds.some(questionId => questionId === null)) {
        throw new Error('An assessment question is missing its question ID. Please contact your teacher.');
      }
      dataRef.current=d;
      setData(d);
      setServerOffset(Number(d.server_now||Date.now())-Date.now());
      const map={};
      (d.answers||[]).forEach(a=>{
        let value=a.answer_text||a.selected_option||a.code_answer||'';
        try{if(a.answer_text?.startsWith('['))value=JSON.parse(a.answer_text)}catch{}
        if (a.question_id !== undefined && a.question_id !== null) {
          map[String(a.question_id)]={value,attachmentId:a.attachment_id||null,marked:!!a.is_marked_for_review};
        }
      });
      const draft=readAttemptDraft(sessionStorage,d.submission.id);
      const merged=mergeAttemptDraft(map,draft,questionIds);
      setAnswers(merged);
      dirtyRef.current.clear();
      for(const [questionId,answer] of Object.entries(draft)){
        if(!questionIds.some(id=>String(id)===String(questionId)))continue;
        const version=(versionsRef.current.get(String(questionId))||0)+1;
        versionsRef.current.set(String(questionId),version);
        dirtyRef.current.set(String(questionId),{answer,version});
      }
      writeAttemptDraft(sessionStorage,d.submission.id,Object.fromEntries([...dirtyRef.current].map(([questionId,item])=>[questionId,item.answer])));
      if(dirtyRef.current.size)setTimeout(()=>flushAllRef.current?.().catch(()=>{}),0);
    }).catch(async e=>{
      if(cancelled)return;
      const message=e?.message||'Unable to open this assessment. Please try again.';
      setLoadError(message);
      onToast?.(message);
      if(e?.data?.submissionId){
        try{navigate(`/submissions/${e.data.submissionId}`)}catch{}
      } else if(message.toLowerCase().includes('already')||message.toLowerCase().includes('attempt')){
        try{
          const history=await api.get('/submissions/history');
          const found=history?.history?.find(x=>String(x.assessment_id)===String(id));
          if(found&&!cancelled)navigate(`/submissions/${found.id}`);
        }catch{}
      }
    }).finally(()=>{
      if(!cancelled)setLoading(false);
    });

    return ()=>{
      cancelled=true;
      for(const timer of timersRef.current.values())clearTimeout(timer);
      timersRef.current.clear();
    };
  },[id,loadRetry]);

  useEffect(()=>{
    if(!data)return;

    // Timed assessments use the deadline stored for this student's attempt.
    // Self-paced assessments use the published assessment deadline.
    const deadlineValue = Object.prototype.hasOwnProperty.call(data.assessment || {}, 'effective_deadline')
      ? data.assessment.effective_deadline
      : (data.submission?.deadline_at || data.assessment?.deadline);
    const fixedDeadline=parseAssessmentTimestamp(deadlineValue);
    const started=parseAssessmentTimestamp(data.submission?.started_at);
    const duration=Number(data.assessment?.duration_minutes||0);
    const end=fixedDeadline ?? (started!==null && duration>0 ? started+duration*60000 : null);

    if(end===null){setTimeLeft(null);return;}

    const tick=()=>setTimeLeft(Math.max(0,end-(Date.now()+serverOffset)));
    tick(); const timer=setInterval(tick,1000); return()=>clearInterval(timer);
  },[data,serverOffset]);

  const persistAnswer=async(question, answer, version)=>{
    const id=getQuestionId(question);
    if(id===null)throw new Error('Cannot save this answer because its question ID is missing.');
    const questionKey=String(id);
    const payload={
      questionId:id,
      answerText:question.type==='multiple_select'?JSON.stringify(answer.value):(['fill_blank','short_answer','long_answer','coding'].includes(question.type)?String(answer.value||''):null),
      selectedOption:['mcq','true_false'].includes(question.type)?Number(answer.value)||null:null,
      attachmentId:answer.attachmentId||null,
      markedForReview:!!answer.marked
    };
    const previous=saveChainsRef.current.get(questionKey)||Promise.resolve();
    const promise=previous.catch(()=>{}).then(()=>api.post(`/submissions/${dataRef.current.submission.id}/answers`,payload));
    saveChainsRef.current.set(questionKey,promise);
    pendingRef.current.set(questionKey,{promise,version});
    setSaving(true);
    try{
      await promise;
      if(dirtyRef.current.get(questionKey)?.version===version){dirtyRef.current.delete(questionKey);writeAttemptDraft(sessionStorage,dataRef.current.submission.id,Object.fromEntries([...dirtyRef.current].map(([key,item])=>[key,item.answer])))}
      setSaveError(false);
    }catch(e){setSaveError(true);throw e}
    finally{
      if(pendingRef.current.get(questionKey)?.promise===promise)pendingRef.current.delete(questionKey);
      setSaving(pendingRef.current.size>0||timersRef.current.size>0);
    }
    return promise;
  };

  const queueSave=(question,answer,immediate=false)=>{
    const id=getQuestionId(question);
    if(id===null){
      setSaveError(true);
      onToast?.('Cannot save this answer because the question ID is missing. Please reload the assessment.');
      return Promise.resolve(null);
    }
    const questionKey=String(id);
    const oldTimer=timersRef.current.get(questionKey);if(oldTimer){clearTimeout(oldTimer);timersRef.current.delete(questionKey)}
    const version=(versionsRef.current.get(questionKey)||0)+1;
    versionsRef.current.set(questionKey,version);
    dirtyRef.current.set(questionKey,{answer,version});
    writeAttemptDraft(sessionStorage,dataRef.current?.submission?.id,Object.fromEntries([...dirtyRef.current].map(([key,item])=>[key,item.answer])));
    if(immediate){
      setSaving(true);
      const p=persistAnswer(question,answer,version).catch(()=>null);
      return p;
    }
    const timer=setTimeout(()=>{timersRef.current.delete(questionKey);setSaving(true);persistAnswer(question,answer,version).catch(()=>null)},400);
    timersRef.current.set(questionKey,timer);
  };

  const flushAllAnswers=async()=>{
    const currentData=dataRef.current;
    if(!currentData)return;
    const values=[];
    for(const question of currentData.questions){
      const questionId=getQuestionId(question);
      if(questionId===null)continue;
      const questionKey=String(questionId);
      const timer=timersRef.current.get(questionKey);
      if(timer){clearTimeout(timer);timersRef.current.delete(questionKey)}
      const dirty=dirtyRef.current.get(questionKey);
      if(!dirty)continue;
      const pending=pendingRef.current.get(questionKey);
      values.push(pending?.version===dirty.version?pending.promise:persistAnswer(question,dirty.answer,dirty.version));
    }
    await Promise.all(values);
  };
  flushAllRef.current=flushAllAnswers;

  useEffect(()=>registerNavigationGuard({
    isDirty:()=>dirtyRef.current.size>0||pendingRef.current.size>0||timersRef.current.size>0,
    onBlock:(action)=>{
      if(navigationActionRef.current)return;
      navigationActionRef.current=action;
      flushAllRef.current?.().then(()=>{
        if(navigationActionRef.current!==action)return;
        navigationActionRef.current=null;
        action();
      }).catch(()=>setLeavePrompt(true));
    }
  }),[]);

  const retryNavigation=async()=>{
    if(retryingNavigation)return;
    setRetryingNavigation(true);
    try{
      await flushAllRef.current?.();
      const action=navigationActionRef.current;
      navigationActionRef.current=null;
      setLeavePrompt(false);
      action?.();
    }catch{setSaveError(true)}finally{setRetryingNavigation(false)}
  };

  const stayOnAttempt=()=>{navigationActionRef.current=null;setLeavePrompt(false)};

  const submitAttempt=async(automatic=false)=>{
    if(submitInFlightRef.current||!dataRef.current?.submission?.id)return;
    submitInFlightRef.current=true;
    setSubmitting(true);
    setAutoSubmitFailed(false);
    const submissionId=dataRef.current.submission.id;
    try{
      await submitAssessmentWithRetry({
        submissionId,
        flushAnswers:()=>flushAllRef.current?.(),
        submit:id=>api.post(`/submissions/${id}/submit`,{}),
        submitAfterFlushFailure:automatic,
        readState:async id=>(await api.get(`/submissions/${id}`)).submission
      });
      onToast(automatic?'Time is up. Your assessment was submitted.':'Assessment submitted successfully');
      navigate(`/submissions/${submissionId}`);
      return true;
    }catch(e){
      setSubmitting(false);
      if(automatic)setAutoSubmitFailed(true);
      onToast(automatic?`Automatic submission could not be confirmed. Your saved answers are preserved. ${e.message}`:e.message);
      return false;
    }finally{
      submitInFlightRef.current=false;
    }
  };
  submitAttemptRef.current=submitAttempt;

  useEffect(()=>{
    if(timeLeft===0&&data?.submission?.status==='in_progress'&&!autoSubmitTriggeredRef.current){
      autoSubmitTriggeredRef.current=true;
      void submitAttemptRef.current?.(true);
    }
  },[timeLeft,data?.submission?.id,data?.submission?.status]);

  const formatTime=useMemo(()=>{
    if(timeLeft==null)return 'Self paced';
    const totalSeconds=Math.max(0,Math.ceil(timeLeft/1000));
    const hours=Math.floor(totalSeconds/3600);
    const minutes=Math.floor((totalSeconds%3600)/60);
    const seconds=totalSeconds%60;
    return `${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
  },[timeLeft]);
  if(loading)return <Loading text="Opening assessment..."/>;
  if(!data)return (
    <div className="glass-panel empty-state">
      <AlertCircle size={28}/>
      <strong>Unable to open assessment</strong>
      <span>{loadError||'Assessment details could not be loaded.'}</span>
      <div style={{display:'flex',gap:10,justifyContent:'center',flexWrap:'wrap'}}>
        <button className="btn btn-primary" onClick={()=>setLoadRetry(value=>value+1)}>
          Retry
        </button>
        <button className="btn btn-secondary" onClick={()=>navigate('/assessments')}>
          Back to assessments
        </button>
      </div>
    </div>
  );
  const q=data.questions[index];
  if(!q)return <div className="glass-panel empty-state"><strong>No questions in this assessment</strong><span>Ask your teacher to add questions before attempting it.</span><button className="btn btn-secondary" onClick={()=>navigate('/assessments')}>Back to assessments</button></div>;
  const currentQuestionId=getQuestionId(q);
  const current=answers[String(currentQuestionId)]||{value:q.type==='multiple_select'?[]:'',marked:false,attachmentId:null};
  const isObjective=!MANUAL_TYPES.has(q.type);

  const updateLocal=(question,value,marked=current.marked,attachmentId=current.attachmentId)=>{
    const questionId=getQuestionId(question);
    if(questionId===null)return;
    const key=String(questionId);
    const next={...answers,[key]:{value,marked,attachmentId}};
    setAnswers(next); queueSave(question,next[key],false);
  };
  const selectOption=(value)=>{
    const nextValue=q.type==='multiple_select'?(Array.isArray(current.value)?current.value:[]).includes(value)?current.value.filter(x=>x!==value):[...(Array.isArray(current.value)?current.value:[]),value]:value;
    const next={...answers,[String(currentQuestionId)]:{value:nextValue,marked:current.marked,attachmentId:current.attachmentId}};
    setAnswers(next);queueSave(q,next[String(currentQuestionId)],true);
  };
  const clearCurrentAnswer=()=>{
    if(!['mcq','true_false'].includes(q.type) || !hasAnsweredValue(current) || submitting)return;
    const key=String(currentQuestionId);
    const cleared={...current,value:''};
    setAnswers(prev=>({...prev,[key]:cleared}));
    queueSave(q,cleared,true);
  };
  const saveCurrentImmediately=async(answer)=>{setAnswers(prev=>({...prev,[String(currentQuestionId)]:answer}));await queueSave(q,answer,true)};
  const uploadAttachment=async e=>{
    const file=e.target.files?.[0];if(!file)return;const fd=new FormData();fd.append('file',file);
    try{
      if(currentQuestionId===null)throw new Error('This question is missing its ID. Reload the assessment.');
      const result=await api.post(`/files/student-answer/${data.submission.id}/${currentQuestionId}`,fd);
      const key=String(currentQuestionId);
      const next={...answers,[key]:{...current,attachmentId:result.file.id}};
      setAnswers(next);await queueSave(q,next[key],true);onToast('File attached');
    }catch(err){onToast(err.message)}finally{e.target.value=''}
  };
  const goQuestion=async(nextIndex)=>{if(nextIndex===index)return;await saveCurrentImmediately(current);setIndex(nextIndex)};
  const submit=async()=>{
    if(submitInFlightRef.current)return;
    setConfirm(false);
    await submitAttempt(false);
  };
  const answeredCount=data.questions.filter(question=>hasAnsweredValue(answers[String(getQuestionId(question))])).length;
  const questionTotal = data.questions.length;
  const unansweredQuestions = data.questions
    .map((question, questionIndex) => ({ questionId: getQuestionId(question), number: questionIndex + 1 }))
    .filter(item => !hasAnsweredValue(answers[String(item.questionId)]));
  const reviewMarkedCount = data.questions
    .filter(question => Boolean(answers[String(getQuestionId(question))]?.marked)).length;
  const answeredPercent = questionTotal ? Math.round((answeredCount / questionTotal) * 100) : 0;
  const timerTone = timeLeft == null ? 'unlimited' : timeLeft <= 5 * 60 * 1000 ? 'urgent' : timeLeft <= 10 * 60 * 1000 ? 'warning' : 'normal';
  const timerDisplay = timeLeft == null ? 'Self paced' : formatTime;
  const attemptDeadlineValue = Object.prototype.hasOwnProperty.call(data.assessment || {}, 'effective_deadline')
    ? data.assessment.effective_deadline
    : (data.submission?.deadline_at || data.assessment?.deadline);

  return <>
    <style>{`
      .attempt-top-card { align-items: center; min-height: 132px; }
      .attempt-top-actions { min-width: 172px; display: flex; flex-direction: column; align-items: flex-end; justify-content: center; gap: 10px; }
      .attempt-countdown-card { min-width: 158px; display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid rgba(29,159,247,.28); border-radius: 13px; background: rgba(29,159,247,.08); }
      .attempt-countdown-icon { width: 32px; height: 32px; display: grid; place-items: center; flex: 0 0 auto; border-radius: 10px; color: var(--primary); background: rgba(29,159,247,.13); }
      .attempt-countdown-copy { display: grid; gap: 3px; min-width: 0; }
      .attempt-countdown-label { color: var(--muted); font-size: 8px; line-height: 1; font-weight: 900; letter-spacing: .12em; text-transform: uppercase; }
      .attempt-countdown-value { color: var(--text); font-size: 21px; line-height: 1.1; font-weight: 900; letter-spacing: -.035em; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .attempt-countdown-card.warning { border-color: rgba(245,158,11,.4); background: rgba(245,158,11,.09); }
      .attempt-countdown-card.warning .attempt-countdown-icon { color: #fbbf24; background: rgba(245,158,11,.14); }
      .attempt-countdown-card.warning .attempt-countdown-value { color: #fbbf24; }
      .attempt-countdown-card.urgent { border-color: rgba(244,63,94,.48); background: rgba(244,63,94,.1); box-shadow: 0 0 0 3px rgba(244,63,94,.045); }
      .attempt-countdown-card.urgent .attempt-countdown-icon { color: #fb7185; background: rgba(244,63,94,.16); }
      .attempt-countdown-card.urgent .attempt-countdown-value { color: #fb7185; }
      .question-nav-v2 { display: flex; flex-direction: column; min-height: 252px; }
      .question-nav-progress { display: grid; gap: 8px; margin-top: auto; padding-top: 13px; border-top: 1px solid var(--border); }
      .question-nav-progress-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .question-nav-progress-top strong { color: var(--text); font-size: 10px; font-weight: 800; }
      .question-nav-progress-top span { color: var(--muted); font-size: 9px; font-weight: 700; font-variant-numeric: tabular-nums; }
      .question-nav-progress-track { height: 5px; overflow: hidden; border-radius: 999px; background: rgba(148,163,184,.17); }
      .question-nav-progress-fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, #1d9ff7, #30c995); transition: width .2s ease; }
      .attempt-footer-v2 .attempt-clear-answer { min-height: 40px; padding: 9px 12px; font-size: 11px; }
      .attempt-submit-overview-backdrop { position: fixed; inset: 0; z-index: 1200; display: grid; place-items: center; padding: 18px; background: rgba(2,8,23,.62); backdrop-filter: blur(7px); -webkit-backdrop-filter: blur(7px); }
      .attempt-submit-overview { width: min(560px, 100%); max-height: min(90vh, 760px); overflow-y: auto; padding: 23px; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 24px 80px rgba(2,8,23,.32); }
      .attempt-submit-overview-header, .attempt-submit-overview-heading { display: flex; align-items: flex-start; gap: 13px; }
      .attempt-submit-overview-header { justify-content: space-between; margin-bottom: 20px; }
      .attempt-submit-overview-heading { min-width: 0; }
      .attempt-submit-overview-icon { display: grid; place-items: center; width: 40px; height: 40px; flex: 0 0 auto; border-radius: 12px; color: var(--primary); background: rgba(29,159,247,.12); }
      .attempt-submit-eyebrow { display: block; margin-bottom: 5px; color: var(--primary); font-size: 9px; font-weight: 900; letter-spacing: .13em; }
      .attempt-submit-overview h2 { margin: 0; color: var(--text); font-size: 19px; line-height: 1.25; }
      .attempt-submit-overview-header p { margin: 5px 0 0; color: var(--muted); font-size: 11px; line-height: 1.5; }
      .attempt-submit-stats { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 10px; margin-bottom: 15px; }
      .attempt-submit-stat { display: grid; justify-items: start; gap: 5px; min-width: 0; padding: 13px; border: 1px solid var(--border); border-radius: 13px; background: rgba(148,163,184,.055); color: var(--muted); }
      .attempt-submit-stat strong { color: var(--text); font-size: 24px; line-height: 1; font-weight: 900; font-variant-numeric: tabular-nums; }
      .attempt-submit-stat span { font-size: 10px; font-weight: 700; }
      .attempt-submit-stat.answered svg { color: #30c995; }
      .attempt-submit-stat.unanswered svg { color: #fb7185; }
      .attempt-submit-stat.review svg { color: #fbbf24; }
      .attempt-submit-warning, .attempt-submit-success { display: flex; align-items: flex-start; gap: 10px; padding: 13px 14px; border: 1px solid rgba(248,113,113,.3); border-radius: 13px; background: rgba(244,63,94,.075); color: #fb7185; }
      .attempt-submit-warning svg, .attempt-submit-success svg { flex: 0 0 auto; margin-top: 1px; }
      .attempt-submit-warning strong, .attempt-submit-success strong { display: block; color: var(--text); font-size: 11px; }
      .attempt-submit-warning p, .attempt-submit-success p { margin: 4px 0 0; color: var(--muted); font-size: 10px; line-height: 1.5; }
      .attempt-submit-success { border-color: rgba(48,201,149,.3); background: rgba(48,201,149,.07); color: #30c995; }
      .attempt-submit-review-note { display: flex; align-items: center; gap: 8px; margin-top: 12px; color: #d49a32; font-size: 10px; line-height: 1.45; }
      .attempt-submit-review-note svg { flex: 0 0 auto; }
      .attempt-submit-unanswered-list { margin-top: 15px; }
      .attempt-submit-unanswered-list > span { display: block; margin-bottom: 8px; color: var(--muted); font-size: 9px; font-weight: 800; text-transform: uppercase; letter-spacing: .08em; }
      .attempt-submit-unanswered-list > div { display: flex; flex-wrap: wrap; gap: 7px; }
      .attempt-submit-unanswered-list > div span { display: grid; place-items: center; width: 30px; height: 30px; border: 1px solid rgba(248,113,113,.28); border-radius: 9px; color: #fb7185; background: rgba(244,63,94,.07); font-size: 10px; font-weight: 800; }
      .attempt-submit-overview-actions { display: flex; justify-content: space-between; gap: 10px; margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--border); }
      .attempt-submit-overview-actions .btn { min-height: 40px; font-size: 10px; }
      @media (max-width: 520px) { .attempt-submit-overview { padding: 17px; } .attempt-submit-stats { gap: 7px; } .attempt-submit-stat { padding: 10px; } .attempt-submit-stat strong { font-size: 21px; } .attempt-submit-stat span { font-size: 9px; } .attempt-submit-overview-actions { flex-direction: column-reverse; } .attempt-submit-overview-actions .btn { width: 100%; justify-content: center; } }
      @media (max-width: 600px) {
        .attempt-top-card { align-items: stretch; }
        .attempt-top-actions { width: 100%; min-width: 0; flex-direction: row; align-items: center; justify-content: space-between; }
        .attempt-countdown-card { min-width: 145px; }
        .attempt-countdown-value { font-size: 19px; }
        .attempt-footer-v2 .attempt-clear-answer { flex: 1 1 auto; }
      }
    `}</style>
    <div className="attempt-shell">
      <div className="attempt-top-card glass-panel">
        <div>
          <div className="eyebrow">Assessment attempt</div>
          <h1>{data.assessment.title}</h1>
          <div className="attempt-subline">
            <span>{data.assessment.class_name}</span>
            <span>{data.assessment.total_marks} marks</span>
            <span>Attempt #{data.submission.attempt_number || 1}</span>
            {attemptDeadlineValue && <span>Deadline: {formatDateTime(attemptDeadlineValue)}</span>}
          </div>
        </div>

        <div className="attempt-top-actions">
          <div className={`attempt-status ${saving ? 'saving' : ''} ${saveError ? 'error' : ''}`}>
            <span>{saveError ? 'Save failed' : saving ? 'Saving' : 'Saved'}</span>
            {saveError ? (
              <button type="button" className="small-link" onClick={() => flushAllAnswers().catch(() => {})}>
                Retry
              </button>
            ) : (
              <CheckCircle2 size={16} />
            )}
          </div>

          <div className={`attempt-countdown-card ${timerTone}`} role="timer" aria-live="off" aria-label={timeLeft == null ? 'Self-paced assessment' : `Time remaining ${formatTime}`}>
            <span className="attempt-countdown-icon"><Clock3 size={18} /></span>
            <span className="attempt-countdown-copy">
              <span className="attempt-countdown-label">{timeLeft == null ? 'TIME LIMIT' : 'TIME LEFT'}</span>
              <strong className="attempt-countdown-value">{timerDisplay}</strong>
            </span>
          </div>

          {autoSubmitFailed && (
            <button type="button" className="small-link" onClick={() => submitAttemptRef.current?.(true)}>
              Retry submission
            </button>
          )}
        </div>
      </div>
      <div className="attempt-layout-v2">
        <aside className="glass-panel question-nav-v2">
          <div className="question-nav-heading"><strong>Questions</strong><span>{questionTotal}</span></div>
          <div className="question-nav-grid">
            {data.questions.map((x,i)=>{
              const questionId=getQuestionId(x);
              const a=questionId===null?null:answers[String(questionId)];
              const done=hasAnsweredValue(a);
              return <button key={String(questionId ?? `question-${i}`)} className={`${i===index?'active ':''}${done?'done ':''}${a?.marked?'review':''}`} onClick={()=>goQuestion(i)}>{i+1}</button>;
            })}
          </div>
          <div className="question-legend">
            <span><i className="dot done"/> Answered</span>
            <span><i className="dot review"/> Review</span>
            <span><i className="dot"/> Unanswered</span>
          </div>
          <div className="question-nav-progress" aria-label={`${answeredCount} of ${questionTotal} questions answered`}>
            <div className="question-nav-progress-top">
              <strong>{answeredCount}/{questionTotal} answered</strong>
              <span>{answeredPercent}%</span>
            </div>
            <div className="question-nav-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={questionTotal} aria-valuenow={answeredCount} aria-label="Answered questions">
              <div className="question-nav-progress-fill" style={{width:`${answeredPercent}%`}} />
            </div>
          </div>
        </aside>
        <section className="glass-panel attempt-card-v2">
          <div className="attempt-question-header"><div><span className="question-kicker">Question {index+1} of {data.questions.length}</span><span className="question-type">{q.type.replace('_',' ')}</span></div><span className="question-marks">{q.marks} marks</span></div>
          <h2>{q.question_text}</h2>
          {q.type==='mcq'||q.type==='true_false'?<>
            <div className="attempt-options-v2">{q.options.map(o=><button type="button" key={o.id} className={`attempt-choice ${String(current.value)===String(o.id)?'selected':''}`} onClick={()=>selectOption(o.id)}><span className="choice-radio">{String(current.value)===String(o.id)?'✓':''}</span><span>{o.option_text}</span></button>)}</div>

          </>:q.type==='multiple_select'?<div className="attempt-options-v2">{q.options.map(o=><button type="button" key={o.id} className={`attempt-choice ${Array.isArray(current.value)&&current.value.includes(o.id)?'selected':''}`} onClick={()=>selectOption(o.id)}><span className="choice-check">{Array.isArray(current.value)&&current.value.includes(o.id)?'✓':''}</span><span>{o.option_text}</span></button>)}</div>:<textarea className="input attempt-answer-box" value={current.value||''} onChange={e=>updateLocal(q,e.target.value)} onBlur={()=>queueSave(q,current,true)} placeholder="Write your answer clearly. You can review it before submitting."/>}
          {!isObjective&&<div className="answer-attachment"><label className="small-link"><input type="file" hidden onChange={uploadAttachment} accept=".pdf,.doc,.docx,.ppt,.pptx,.zip,.png,.jpg,.jpeg,.webp,.txt,.md,.csv"/><FileUp size={14}/> Attach supporting file</label>{current.attachmentId&&<span className="attachment-chip">File attached</span>}</div>}
          <div className="attempt-footer-v2">
            <button className="btn btn-secondary" disabled={index===0||submitting} onClick={()=>goQuestion(index-1)}><ChevronLeft size={16}/> Previous</button>
            {['mcq','true_false'].includes(q.type) && hasAnsweredValue(current) && (
              <button type="button" className="btn btn-secondary attempt-clear-answer" onClick={clearCurrentAnswer} disabled={submitting} aria-label="Clear selected answer" title="Clear selected answer">
                <X size={14}/> Clear answer
              </button>
            )}
            <button className={`btn btn-secondary ${current.marked?'marked':''}`} disabled={submitting} onClick={()=>saveCurrentImmediately({...current,marked:!current.marked})}><Flag size={15}/>{current.marked?'Marked':'Mark for review'}</button>
            {index<data.questions.length-1?<button className="btn btn-primary" disabled={submitting} onClick={()=>goQuestion(index+1)}>Next <ChevronRight size={16}/></button>:<button className="btn btn-primary" disabled={submitting} onClick={()=>setSubmitOverview(true)}><Send size={16}/> {submitting?'Submitting…':'Submit'}</button>}
          </div>
        </section>
      </div>
    </div>
    {submitOverview && (
      <div
        className="attempt-submit-overview-backdrop"
        role="presentation"
        onMouseDown={event => event.target === event.currentTarget && setSubmitOverview(false)}
      >
        <section
          className="glass-panel attempt-submit-overview"
          role="dialog"
          aria-modal="true"
          aria-labelledby="attempt-submit-overview-title"
        >
          <div className="attempt-submit-overview-header">
            <div className="attempt-submit-overview-heading">
              <span className="attempt-submit-overview-icon"><CheckCircle2 size={19}/></span>
              <div>
                <span className="attempt-submit-eyebrow">FINAL REVIEW</span>
                <h2 id="attempt-submit-overview-title">Review your assessment</h2>
                <p>Check your answers before moving to the final confirmation.</p>
              </div>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close review"
              onClick={() => setSubmitOverview(false)}
            >
              <X size={17}/>
            </button>
          </div>

          <div className="attempt-submit-stats">
            <div className="attempt-submit-stat answered">
              <CheckCircle2 size={17}/>
              <strong>{answeredCount}</strong>
              <span>Answered</span>
            </div>
            <div className={`attempt-submit-stat ${unansweredQuestions.length ? 'unanswered' : 'answered'}`}>
              <AlertCircle size={17}/>
              <strong>{unansweredQuestions.length}</strong>
              <span>Unanswered</span>
            </div>
            <div className={`attempt-submit-stat ${reviewMarkedCount ? 'review' : ''}`}>
              <Flag size={17}/>
              <strong>{reviewMarkedCount}</strong>
              <span>Marked for review</span>
            </div>
          </div>

          {unansweredQuestions.length > 0 ? (
            <div className="attempt-submit-warning" role="status">
              <AlertCircle size={19}/>
              <div>
                <strong>{unansweredQuestions.length} question{unansweredQuestions.length === 1 ? '' : 's'} left unanswered</strong>
                <p>Unanswered questions will be submitted blank. You can return to them now or continue submitting.</p>
              </div>
            </div>
          ) : (
            <div className="attempt-submit-success" role="status">
              <CheckCircle2 size={18}/>
              <div>
                <strong>All questions have an answer</strong>
                <p>Your answers are ready for final confirmation.</p>
              </div>
            </div>
          )}

          {reviewMarkedCount > 0 && (
            <div className="attempt-submit-review-note">
              <Flag size={15}/>
              {reviewMarkedCount} question{reviewMarkedCount === 1 ? '' : 's'} marked for review. Please check them before submitting.
            </div>
          )}

          {unansweredQuestions.length > 0 && (
            <div className="attempt-submit-unanswered-list">
              <span>Unanswered question numbers</span>
              <div>
                {unansweredQuestions.map(item => (
                  <span key={String(item.questionId)}>{item.number}</span>
                ))}
              </div>
            </div>
          )}

          <div className="attempt-submit-overview-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setSubmitOverview(false)}>
              <ChevronLeft size={15}/> Return to assessment
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => { setSubmitOverview(false); setConfirm(true); }}
            >
              Continue to confirmation <ChevronRight size={15}/>
            </button>
          </div>
        </section>
      </div>
    )}
    <ConfirmModal
      open={confirm}
      title="Confirm final submission?"
      message={`You are about to submit ${answeredCount} answered and ${unansweredQuestions.length} unanswered question(s). All pending answers will be saved first. After submission, you cannot change your answers.`}
      cancelLabel="Go back"
      confirmLabel={submitting ? 'Submitting…' : 'Confirm submission'}
      onClose={() => !submitting && setConfirm(false)}
      onConfirm={submit}
      confirmDisabled={submitting}
    />
    <ConfirmModal open={leavePrompt} title="Answers could not be saved" message="Your latest answer is still stored in this browser session. Stay here and retry the save before leaving this assessment." cancelLabel="Stay here" confirmLabel={retryingNavigation?'Saving…':'Retry save'} onClose={stayOnAttempt} onConfirm={retryNavigation} confirmDisabled={retryingNavigation}/>
  </>;
}
