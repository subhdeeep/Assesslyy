import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, CircleAlert, FileCheck2, FileDown, History } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import Loading from '../components/Loading';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { formatDateTime } from '../utils/datetime';
import { formatReviewedAnswer } from '../utils/submission-review';

export default function SubmissionReviewPage({ id, onToast }) {
  const [data,setData]=useState(null),[loading,setLoading]=useState(true);
  useEffect(()=>{api.get(`/submissions/${id}`).then(setData).catch(e=>onToast(e.message)).finally(()=>setLoading(false))},[id]);
  if(loading)return <Loading text="Loading your submission..."/>; if(!data)return null;
  const published=!!data.result;
  return <>
    <PageHeader eyebrow="Submission record" title={data.submission.title} description={`${data.submission.class_name} · Submitted ${data.submission.submitted_at?formatDateTime(data.submission.submitted_at):'—'}`} actions={<button className="btn btn-secondary" onClick={()=>navigate('/results')}><ArrowLeft size={16}/> Back to records</button>}/>
    <div className="submission-summary glass-panel"><div><span>Status</span><strong>{data.submission.status.replace('_',' ')}</strong></div><div><span>Questions</span><strong>{data.questions.length}</strong></div>{data.result?<div><span>Result</span><strong>{data.result.obtained_marks}/{data.result.total_marks} · {data.result.percentage}%</strong></div>:<div><span>Result</span><strong>Waiting for publication</strong></div>}</div>
    {published && data.correctionHistory?.length > 0 && <section className="glass-panel student-correction-history">
      <div className="student-correction-history-heading"><History size={17}/><div><strong>Mark & feedback correction history</strong><span>Your teacher revised marks on this attempt. Earlier values are retained for transparency.</span></div></div>
      <div className="correction-history-list">
        {data.correctionHistory.map(item => <article className="correction-history-item" key={item.id}>
          <div className="correction-history-top">
            <strong>Question {item.questionNumber || '—'} · {Number(item.previousMarks).toFixed(2)} → {Number(item.correctedMarks).toFixed(2)}</strong>
            <time>{formatDateTime(item.createdAt)}</time>
          </div>
          {item.questionText && <p className="correction-history-question">{item.questionText}</p>}
          <p>{item.reason || 'Marks corrected after rechecking.'}</p>
          {String(item.previousFeedback || '') !== String(item.correctedFeedback || '') && <div className="correction-feedback-diff">
            <span>Previous feedback: {item.previousFeedback || 'None'}</span>
            <span>Updated feedback: {item.correctedFeedback || 'None'}</span>
          </div>}
          <small>Corrected by {item.teacherName}</small>
        </article>)}
      </div>
    </section>}
    <div className="review-list">{data.questions.map((q,i)=>{
      const answer=formatReviewedAnswer(q);
      const objective=['mcq','true_false','multiple_select','fill_blank'].includes(q.type);
      return <article className="glass-panel review-card" key={q.id}><div className="review-q-top"><div><span className="question-kicker">Question {i+1}</span><span className="question-type">{q.type.replace('_',' ')}</span></div><span className="question-marks">{q.graded?`${q.awarded_marks}/${q.marks}`:`${q.marks} marks`}</span></div><h3>{q.question_text}</h3><div className="review-answer"><span>Your answer</span><div>{answer}</div></div>{objective&&published&&q.options?.length>0&&<div className="review-correct"><CheckCircle2 size={15}/><span>Correct answer: {q.options.filter(o=>o.is_correct).map(o=>o.option_text).join(', ') || '—'}</span></div>}{q.attachment&&<div className="review-feedback"><FileDown size={15}/><div><strong>Attachment</strong><button className="small-link" onClick={()=>api.download(`/files/${q.attachment.id}/download`)}>{q.attachment.original_name}</button></div></div>}{q.feedback&&<div className="review-feedback"><FileCheck2 size={15}/><div><strong>Teacher feedback</strong><p>{q.feedback}</p></div></div>}{!published&&!q.graded&&<div className="review-waiting"><CircleAlert size={15}/> Teacher review is pending.</div>}</article>})}</div>
  </>;
}
