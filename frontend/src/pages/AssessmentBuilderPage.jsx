import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Eye, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Minus, Plus, Send, Trash2, X } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import Loading from '../components/Loading';
import ConfirmModal from '../components/ConfirmModal';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { formatDateTime, localDateTimeToISO, parseDuration, toDateTimeLocal } from '../utils/datetime';

const examTypes = [
  ['QUICK_TEST','Quick Test'],['CLASS_TEST','Class Test'],['QUIZ','Quiz'],['ASSIGNMENT','Assignment'],['HOMEWORK','Homework'],['MIDTERM','Mid-Term / Internal'],['END_TERM','End-Term / Semester'],['PRACTICAL','Practical / Lab'],['VIVA','Viva / Oral'],['CODING','Coding Test'],['DESCRIPTIVE','Descriptive Exam'],['PROJECT','Project']
];

export default function AssessmentBuilderPage({ id, onToast }) {
  const [data,setData]=useState(null),[classes,setClasses]=useState([]),[loading,setLoading]=useState(true),[confirmOpen,setConfirmOpen]=useState(false),[publishing,setPublishing]=useState(false),[classSearch,setClassSearch]=useState('');
  const [editAllMarksOpen,setEditAllMarksOpen]=useState(false),[bulkMarks,setBulkMarks]=useState({}),[savingBulkMarks,setSavingBulkMarks]=useState(false);
  const [durationTimerOpen,setDurationTimerOpen]=useState(false),[durationDraft,setDurationDraft]=useState({hours:0,minutes:30});
  const [dateTimePickerOpen,setDateTimePickerOpen]=useState(false),[dateTimeDraft,setDateTimeDraft]=useState({date:'',hour:10,minute:0,period:'AM'}),[calendarMonth,setCalendarMonth]=useState(new Date());
  const [savedTitle,setSavedTitle]=useState('');
  const [savingTitle,setSavingTitle]=useState(false);
  const savedTitleRef=useRef('');
  const titleSavePromiseRef=useRef(null);

  const load=async()=>{setLoading(true);try{const [assessment,classData]=await Promise.all([api.get(`/assessments/${id}`),api.get('/classes')]);setData(assessment);const initialTitle=String(assessment?.assessment?.title||'');savedTitleRef.current=initialTitle;setSavedTitle(initialTitle);setClasses(Array.isArray(classData?.classes)?classData.classes:[])}catch(e){onToast(e.message)}finally{setLoading(false)}};
  useEffect(()=>{load()},[id]);

  const selectedClasses=(data?.assessment?.class_ids||[]).map(Number);
  const selectedClassRows=classes.filter(c=>selectedClasses.includes(Number(c.id)));
  const filteredClasses=useMemo(()=>classes.filter(c=>`${c.name} ${c.section||''} ${c.class_code||''} ${c.batch_year||''}`.toLowerCase().includes(classSearch.toLowerCase())),[classes,classSearch]);
  const questions=data?.questions||[];
  const computedMarks=questions.reduce((sum,q)=>sum+Number(q.marks||0),0);

  const saveDraftTitle=async()=>{
    const title=String(data?.assessment?.title||'').trim();
    if(!title)return true;
    if(title===savedTitleRef.current)return true;

    // If blur and an explicit save happen together, await the same request.
    if(titleSavePromiseRef.current){
      try{await titleSavePromiseRef.current;}catch{}
      if(title===savedTitleRef.current)return true;
    }

    setSavingTitle(true);
    const request=api.patch(`/assessments/${id}/title`,{title});
    titleSavePromiseRef.current=request;
    try{
      await request;
      savedTitleRef.current=title;
      setSavedTitle(title);
      return true;
    }catch(error){
      onToast(`Could not save question paper title: ${error.message}`);
      return false;
    }finally{
      if(titleSavePromiseRef.current===request)titleSavePromiseRef.current=null;
      setSavingTitle(false);
    }
  };

  const saveTitleAndNotify=async()=>{
    const saved=await saveDraftTitle();
    if(saved)onToast('Question paper title saved.');
  };

  const backToQuestionPapers=async()=>{
    const saved=await saveDraftTitle();
    if(saved)navigate('/question-papers');
  };

  const toggleClass=idValue=>setData(d=>{const current=(d.assessment.class_ids||[]).map(Number);const next=current.includes(Number(idValue))?current.filter(x=>x!==Number(idValue)):[...current,Number(idValue)];return {...d,assessment:{...d.assessment,class_ids:next}}});
  const updateQuestions=next=>setData(d=>({...d,questions:next,assessment:{...d.assessment,total_marks:next.reduce((sum,q)=>sum+Number(q.marks||0),0)}}));
  const moveQuestion=async(index,direction)=>{
    const next=[...questions]; const target=index+direction; if(target<0||target>=next.length)return;
    [next[index],next[target]]=[next[target],next[index]]; updateQuestions(next);
    try{await api.post(`/assessments/${id}/questions/reorder`,{questionIds:next.map(q=>q.question_id)});onToast('Question order updated.')}catch(e){onToast(e.message);await load();}
  };
  const changeMarks=async(q,value)=>{
    const marks=Number(value); if(!Number.isFinite(marks)||marks<=0)return onToast('Marks must be greater than zero.');
    try{await api.patch(`/assessments/${id}/questions/${q.question_id}`,{marks}); updateQuestions(questions.map(item=>item.question_id===q.question_id?{...item,marks}:item));}catch(e){onToast(e.message)}
  };

  const openBulkMarksEditor=()=>{
    setBulkMarks(Object.fromEntries(questions.map(q=>[String(q.question_id),String(q.marks??1)])));
    setEditAllMarksOpen(true);
  };
  const saveAllMarks=async()=>{
    const changes=questions.map((q,index)=>({
      questionId:q.question_id,
      questionNumber:index+1,
      marks:Number(bulkMarks[String(q.question_id)])
    }));
    const invalid=changes.find(change=>!Number.isFinite(change.marks)||change.marks<=0);
    if(invalid)return onToast(`Enter marks greater than zero for Q${invalid.questionNumber}.`);
    const changed=changes.filter((change,index)=>change.marks!==Number(questions[index].marks));
    if(!changed.length){setEditAllMarksOpen(false);return onToast('No mark changes to save.');}

    setSavingBulkMarks(true);
    let savedCount=0;
    try{
      for(const change of changed){
        await api.patch(`/assessments/${id}/questions/${change.questionId}`,{marks:change.marks});
        savedCount+=1;
      }
      updateQuestions(questions.map(q=>({...q,marks:Number(bulkMarks[String(q.question_id)])})));
      setEditAllMarksOpen(false);
      onToast(`Marks updated for ${savedCount} question(s).`);
    }catch(e){
      await load();
      onToast(savedCount?`Updated ${savedCount} question(s) before an error. The latest marks have been refreshed.`:e.message);
    }finally{setSavingBulkMarks(false);}
  };
  const deleteQuestion=async(q)=>{if(!window.confirm('Remove this question from the paper?'))return;try{await api.delete(`/assessments/${id}/questions/${q.question_id}`);await load();onToast('Question removed from the paper.')}catch(e){onToast(e.message)}};

  const derivedDeadline=()=>{
    const start=data?.assessment?.start_at; const duration=parseDuration(data?.assessment?.duration_minutes);
    if(!start||!duration)return null;
    const date=new Date(start); if(Number.isNaN(date.getTime()))return null;
    return new Date(date.getTime()+duration*60000).toISOString();
  };
  const durationValue=()=>{
    const value=data?.assessment?.duration_minutes;
    if(!value)return '00:30';
    if(String(value).includes(':'))return String(value);
    const minutes=Number(value)||0;
    return `${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
  };

  const openDurationTimer=()=>{
    const currentMinutes=parseDuration(durationValue())||30;
    setDurationDraft({hours:Math.floor(currentMinutes/60),minutes:currentMinutes%60});
    setDurationTimerOpen(true);
  };
  const adjustDuration=(delta)=>{
    const current=(Number(durationDraft.hours)||0)*60+(Number(durationDraft.minutes)||0);
    const next=Math.max(0,Math.min(59999,current+delta));
    setDurationDraft({hours:Math.floor(next/60),minutes:next%60});
  };
  const applyDuration=()=>{
    const totalMinutes=(Number(durationDraft.hours)||0)*60+(Number(durationDraft.minutes)||0);
    if(totalMinutes<=0)return onToast('Set a duration of at least one minute.');
    const hours=String(Math.floor(totalMinutes/60)).padStart(2,'0');
    const minutes=String(totalMinutes%60).padStart(2,'0');
    setData(d=>({...d,assessment:{...d.assessment,duration_minutes:`${hours}:${minutes}`} }));
    setDurationTimerOpen(false);
  };
  const durationPreviewLabel=()=>{
    const h=Number(durationDraft.hours)||0;
    const m=Number(durationDraft.minutes)||0;
    const parts=[];
    if(h)parts.push(`${h} hour${h===1?'':'s'}`);
    if(m)parts.push(`${m} minute${m===1?'':'s'}`);
    return parts.length?parts.join(' '):'No time selected';
  };

  const datePad=value=>String(value).padStart(2,'0');
  const localDateString=date=>`${date.getFullYear()}-${datePad(date.getMonth()+1)}-${datePad(date.getDate())}`;
  const dateFromLocalString=value=>{
    const [year,month,day]=String(value||'').split('-').map(Number);
    return year&&month&&day?new Date(year,month-1,day,12,0,0,0):new Date();
  };
  const displayDate=value=>value?new Intl.DateTimeFormat(undefined,{weekday:'long',day:'numeric',month:'long'}).format(dateFromLocalString(value)):'Choose a date';
  const displayMonth=date=>new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric'}).format(date);
  const time24=()=>{
    const hour=(Number(dateTimeDraft.hour)%12)+(dateTimeDraft.period==='PM'?12:0);
    return `${datePad(hour)}:${datePad(dateTimeDraft.minute)}`;
  };
  const displayTime=()=>`${datePad(dateTimeDraft.hour)}:${datePad(dateTimeDraft.minute)} ${dateTimeDraft.period}`;
  const openDateTimePicker=()=>{
    let localValue=toDateTimeLocal(data?.assessment?.start_at);
    if(!localValue){
      const initial=new Date(Date.now()+60*60*1000);
      initial.setMinutes(Math.ceil(initial.getMinutes()/5)*5,0,0);
      localValue=`${localDateString(initial)}T${datePad(initial.getHours())}:${datePad(initial.getMinutes())}`;
    }
    const [date,time='10:00']=localValue.split('T');
    const [hour24,minute]=time.slice(0,5).split(':').map(Number);
    const safeHour=Number.isFinite(hour24)?hour24:10;
    const safeMinute=Number.isFinite(minute)?minute:0;
    setDateTimeDraft({date,hour:safeHour%12||12,minute:safeMinute,period:safeHour>=12?'PM':'AM'});
    setCalendarMonth(dateFromLocalString(date));
    setDateTimePickerOpen(true);
  };
  const adjustDateTime=({hours=0,minutes=0}={})=>{
    if(!dateTimeDraft.date)return;
    const current=new Date(`${dateTimeDraft.date}T${time24()}`);
    if(Number.isNaN(current.getTime()))return;
    current.setMinutes(current.getMinutes()+hours*60+minutes);
    const nextHour24=current.getHours();
    const nextDate=localDateString(current);
    setDateTimeDraft(d=>({...d,date:nextDate,hour:nextHour24%12||12,minute:current.getMinutes(),period:nextHour24>=12?'PM':'AM'}));
    setCalendarMonth(new Date(current.getFullYear(),current.getMonth(),1));
  };
  const applyDateTime=()=>{
    if(!dateTimeDraft.date)return onToast('Choose the exam date.');
    const nextValue=`${dateTimeDraft.date}T${time24()}`;
    if(Number.isNaN(new Date(nextValue).getTime()))return onToast('Choose a valid exam date and time.');
    setData(d=>({...d,assessment:{...d.assessment,start_at:nextValue}}));
    setDateTimePickerOpen(false);
  };
  const calendarDays=()=>{
    const year=calendarMonth.getFullYear(),month=calendarMonth.getMonth();
    const firstDay=new Date(year,month,1).getDay();
    const count=new Date(year,month+1,0).getDate();
    return Array.from({length:firstDay+count},(_,index)=>index<firstDay?null:index-firstDay+1);
  };

  const publish=async()=>{
    if(!data?.assessment?.title?.trim())return onToast('Enter a paper title.');
    if(!selectedClasses.length)return onToast('Select at least one class or section.');
    const duration=parseDuration(data.assessment.duration_minutes);
    if(!duration)return onToast('Duration must use HH:MM, for example 01:30.');
    if(!data.assessment.start_at)return onToast('Select the exam date and time.');
    if(computedMarks<=0)return onToast('Add at least one question with positive marks.');
    const deadline=derivedDeadline();
    if(!deadline)return onToast('Could not calculate the assessment deadline. Check the start time and duration.');

    setPublishing(true);
    try{
      await api.post(`/assessments/${id}/publish`,{
        title:data.assessment.title.trim(),
        type:data.assessment.assessment_type_code||'QUIZ',
        classIds:selectedClasses,
        startAt:localDateTimeToISO(data.assessment.start_at),
        deadline,
        durationMinutes:duration,
        allowEarlyAccess:Boolean(data.assessment.allow_early_access),
        negativeMarking:Boolean(data.assessment.negative_marking),
        resultVisibility:data.assessment.result_visibility||'teacher_publish'
      });
      setConfirmOpen(false);
      onToast('Question paper published successfully.');
      navigate('/question-papers');
    }catch(e){onToast(e.message)}finally{setPublishing(false)}
  };

  if(loading)return <Loading text="Loading question paper…"/>;
  if(!data)return null;

  const editableStatuses = new Set(['draft','teacher_reviewed','ai_generated']);
  const isEditable = editableStatuses.has(data.assessment.status);

  // Published/closed papers open in a read-only preview. This keeps the same
  // question snapshots visible without exposing draft editing controls.
  if(!isEditable){
    const statusLabel=String(data.assessment.status||'published').replaceAll('_',' ');
    const targetClasses=Array.isArray(data.assessment.target_classes)?data.assessment.target_classes:[];
    return <>
      <PageHeader
        eyebrow="Question paper preview"
        title={data.assessment.title||'Question Paper'}
        actions={<div className="stack-actions-inline">
          <button className="btn btn-secondary" onClick={()=>navigate('/question-papers')}><ArrowLeft size={16}/> Back to Question Papers</button>
          <button className="btn btn-primary" onClick={()=>navigate(`/assessment-submissions/${id}`)}><Eye size={15}/> View submissions</button>
        </div>}
      />

      <section className="glass-panel" style={{padding:18,marginBottom:14}}>
        <div className="section-head" style={{padding:'0 0 14px'}}>
          <div><strong>Paper overview</strong><span>Read-only view of the published question paper.</span></div>
          <span className={`status ${data.assessment.status==='closed'?'closed':'published'}`}>{statusLabel}</span>
        </div>
        <div className="stats-grid" style={{gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',marginBottom:14}}>
          <div className="stat-card glass-panel"><span>Exam type</span><strong style={{fontSize:17}}>{data.assessment.assessment_type_name||data.assessment.assessment_type_code||'—'}</strong></div>
          <div className="stat-card glass-panel"><span>Full marks</span><strong>{computedMarks}</strong></div>
          <div className="stat-card glass-panel"><span>Duration</span><strong>{durationValue()}</strong></div>
          <div className="stat-card glass-panel"><span>Exam date & time</span><strong style={{fontSize:14}}>{data.assessment.start_at?formatDateTime(data.assessment.start_at):'Not set'}</strong></div>
          {data.assessment.deadline&&<div className="stat-card glass-panel"><span>Submission deadline</span><strong style={{fontSize:14}}>{formatDateTime(data.assessment.deadline)}</strong></div>}
        </div>
        <div className="selected-class-summary" style={{marginBottom:0}}>
          <strong>Assigned class / section</strong>
          {targetClasses.length?targetClasses.map(c=><span key={c.id}>{c.name}{c.class_code?` · ${c.class_code}`:''}{c.section?` · Section ${c.section}`:''}{c.batch_year?` · ${c.batch_year}`:''}</span>):<span>{data.assessment.class_name||'Class information unavailable'}</span>}
        </div>
      </section>

      <section className="glass-panel form-card paper-preview-card">
        <div className="section-head">
          <div><strong>Question paper</strong><span>{questions.length} question{questions.length===1?'':'s'}</span></div>
          <div className="builder-summary"><strong>{computedMarks} marks</strong></div>
        </div>
        {questions.length?<div className="generated-list">{questions.map((q,i)=><article className="generated-question" key={q.assessment_question_id||q.id||q.question_id}>
          <div className="question-top">
            <span>Q{i+1}</span>
            <span className="type-badge">{String(q.type||'short_answer').replaceAll('_',' ')}</span>
            <span className="marks">{Number(q.marks||0)} mark{Number(q.marks||0)===1?'':'s'}</span>
          </div>
          <p>{q.question_text||q.snapshot_question_text||'Question text unavailable.'}</p>
          {Array.isArray(q.options)&&q.options.length>0&&<div className="question-options-preview">{q.options.map((option,index)=><span key={option.id||option.option_id||index}>{String.fromCharCode(65+index)}. {option.option_text||option.text||''}</span>)}</div>}
        </article>)}</div>:<div className="empty-inline">No questions were returned for this paper.</div>}
      </section>

    </>;
  }

  return <>
    <PageHeader eyebrow="Question paper setup" title="Assessment Builder" actions={<div className="stack-actions-inline"><button className="btn btn-secondary" onClick={backToQuestionPapers}><ArrowLeft size={16}/> Back to Question Papers</button><button className="btn btn-primary" onClick={saveTitleAndNotify} disabled={savingTitle||!String(data.assessment.title||'').trim()}>{savingTitle?'Saving…':'Save title'}</button></div>}/>
    <div className="builder-layout">
      <section className="glass-panel form-card">
        <div className="section-head"><div><strong>1. Paper details</strong></div></div>
        <div className="auth-form">
          <label>Paper title<input className="input" value={data.assessment.title||''} onChange={e=>setData(d=>({...d,assessment:{...d.assessment,title:e.target.value}}))} onBlur={()=>{void saveDraftTitle();}} placeholder="e.g. Machine Learning Internal Test" maxLength={220} required/><span className="helper-text">{savingTitle?'Saving title…':String(data.assessment.title||'').trim()===savedTitle?'Saved':'Unsaved title changes'}</span></label>
          <div className="two-inputs"><label>Exam type<select className="input" value={data.assessment.assessment_type_code||'QUIZ'} onChange={e=>setData(d=>({...d,assessment:{...d.assessment,assessment_type_code:e.target.value}}))}>{examTypes.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label>Full marks<input className="input" type="number" min="1" value={computedMarks||1} readOnly title="Full marks are calculated from the question marks."/></label></div>
          <div className="two-inputs"><label>Duration (HH:MM)<button type="button" className="input duration-input-trigger" onClick={openDurationTimer} aria-haspopup="dialog" aria-expanded={durationTimerOpen} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openDurationTimer();}}}><span>{durationValue()}</span><Clock3 size={17}/></button></label><label>Exam date & time<button type="button" className="input datetime-picker-trigger" onClick={openDateTimePicker} aria-haspopup="dialog" aria-expanded={dateTimePickerOpen}><span>{data.assessment.start_at?`${formatDateTime(data.assessment.start_at)}`:'Select date & time'}</span><CalendarDays size={17}/></button></label></div>
          <label style={{display:'flex',alignItems:'flex-start',gap:12,padding:'13px 14px',border:'1px solid var(--border-color, rgba(128,128,128,0.22))',borderRadius:12,cursor:'pointer'}}>
            <input
              type="checkbox"
              checked={Boolean(data.assessment.allow_early_access)}
              onChange={e=>setData(d=>({...d,assessment:{...d.assessment,allow_early_access:e.target.checked}}))}
              style={{marginTop:4}}
            />
            <span style={{display:'grid',gap:4}}>
              <strong>Allow Early Access</strong>
              <span style={{fontSize:13,opacity:0.72,lineHeight:1.5}}>
                Students can start immediately after publication, even before the scheduled start. Each student's configured duration begins when they start their own attempt.
              </span>
            </span>
          </label>
        </div>
      </section>
      <section className="glass-panel form-card">
        <div className="section-head"><div><strong>2. Select class / section</strong></div></div>
        <div className="bank-toolbar"><input className="bank-search" value={classSearch} onChange={e=>setClassSearch(e.target.value)} placeholder="Search by class name, code, section, or batch..."/><span>{selectedClasses.length} selected</span></div>
        <div className="multi-class-picker class-picker-large">{filteredClasses.length?filteredClasses.map(c=>{const checked=selectedClasses.includes(Number(c.id));return <label className={`class-check-card ${checked?'selected':''}`} key={c.id}><input type="checkbox" checked={checked} onChange={()=>toggleClass(c.id)}/><div><strong>{c.name}</strong><span>Code: {c.class_code||'—'} · Section: {c.section||'—'}{c.batch_year?` · Batch: ${c.batch_year}`:''}</span></div>{checked?<CheckCircle2 size={16}/>:null}</label>}):<div className="empty-state plain"><strong>No classes found</strong><span>Create a class first, then come back here.</span></div>}</div>
        {selectedClassRows.length>0&&<div className="selected-class-summary"><strong>Selected</strong>{selectedClassRows.map(c=><span key={c.id}>{c.name} · Code {c.class_code||'—'} · Sec {c.section||'—'}</span>)}</div>}
      </section>
    </div>
    <section className="glass-panel form-card paper-preview-card">
      <div className="section-head"><div><strong>3. Final question paper</strong></div><div className="stack-actions-inline"><button className="btn btn-secondary" type="button" onClick={editAllMarksOpen?()=>setEditAllMarksOpen(false):openBulkMarksEditor} disabled={!questions.length}>{editAllMarksOpen?'Close mark editor':'Edit all Marks'}</button><div className="builder-summary"><strong>{computedMarks} marks</strong></div></div></div>
      {editAllMarksOpen&&<div className="glass-panel bulk-marks-editor">
        <div className="section-head"><div><strong>Edit marks for all questions</strong></div><div className="stack-actions-inline"><button className="btn btn-secondary" type="button" onClick={()=>setEditAllMarksOpen(false)} disabled={savingBulkMarks}>Cancel</button><button className="btn btn-primary" type="button" onClick={saveAllMarks} disabled={savingBulkMarks}>{savingBulkMarks?'Saving…':'Save all marks'}</button></div></div>
        <div className="generated-list bulk-marks-list">
          {questions.map((q, i) => (
            <div
              className="selected-paper-row bulk-mark-row"
              key={q.assessment_question_id || q.question_id || q.id}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) 150px',
                alignItems: 'center',
                columnGap: '20px',
                width: '100%',
                minWidth: 0,
                boxSizing: 'border-box',
                padding: '16px',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '46px minmax(0, 1fr)',
                  alignItems: 'start',
                  columnGap: '8px',
                  minWidth: 0,
                  width: '100%',
                }}
              >
                <strong
                  style={{
                    fontSize: '16px',
                    lineHeight: 1.6,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Q{i + 1}.
                </strong>
                <span
                  style={{
                    display: 'block',
                    minWidth: 0,
                    fontSize: '16px',
                    lineHeight: 1.6,
                    fontWeight: 500,
                    whiteSpace: 'normal',
                    overflowWrap: 'anywhere',
                    wordBreak: 'normal',
                  }}
                >
                  {q.question_text}
                </span>
              </div>
              <label
                className="marks"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'auto minmax(72px, 100px)',
                  alignItems: 'center',
                  justifyContent: 'end',
                  gap: '8px',
                  minWidth: 0,
                  margin: 0,
                  whiteSpace: 'nowrap',
                  fontSize: '13px',
                  fontWeight: 600,
                }}
              >
                Marks
                <input
                  className="input compact-input"
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={bulkMarks[String(q.question_id)] ?? ''}
                  onChange={(e) => setBulkMarks((current) => ({
                    ...current,
                    [String(q.question_id)]: e.target.value,
                  }))}
                  disabled={savingBulkMarks}
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '15px' }}
                />
              </label>
            </div>
          ))}
        </div>
      </div>}
      <div className="generated-list">{questions.map((q,i)=><article className="generated-question" key={q.assessment_question_id||q.id}><div className="question-top"><span>Q{i+1}</span><span className="type-badge">{String(q.type||'short_answer').replace('_',' ')}</span><label className="marks">Marks <input className="input compact-input" type="number" min="1" step="0.5" value={q.marks} onChange={e=>changeMarks(q,e.target.value)}/></label><span className="question-order-actions"><button className="icon-btn" type="button" title="Move up" onClick={()=>moveQuestion(i,-1)} disabled={i===0}><ArrowUp size={14}/></button><button className="icon-btn" type="button" title="Move down" onClick={()=>moveQuestion(i,1)} disabled={i===questions.length-1}><ArrowDown size={14}/></button><button className="icon-btn danger" type="button" title="Remove" onClick={()=>deleteQuestion(q)}><Trash2 size={14}/></button></span></div><p>{q.question_text}</p>{q.options?.length>0&&<div className="question-options-preview">{q.options.map(o=><span key={o.id}>{o.option_text}</span>)}</div>}</article>)}</div>
      <div className="publish-strip"><div><strong>Ready to publish?</strong></div><button className="btn btn-primary" onClick={()=>setConfirmOpen(true)} disabled={publishing||!questions.length||!selectedClasses.length||computedMarks<=0}><Send size={15}/> Set &amp; Publish</button></div>
    </section>
    {durationTimerOpen&&<div className="modal-backdrop duration-timer-backdrop" onMouseDown={()=>setDurationTimerOpen(false)}>
      <section className="modal-card glass-panel duration-timer-modal" role="dialog" aria-modal="true" aria-labelledby="duration-timer-title" onMouseDown={e=>e.stopPropagation()}>
        <button type="button" className="modal-close icon-btn" aria-label="Close duration timer" onClick={()=>setDurationTimerOpen(false)}><X size={17}/></button>
        <div className="duration-timer-heading"><span><Clock3 size={17}/> EXAM TIMER</span><h3 id="duration-timer-title">Set exam duration</h3><p>Choose how much time students will receive for this paper.</p></div>
        <div className="duration-timer-preview">
          <div className="duration-timer-ring"><Clock3 size={23}/><strong>{String(durationDraft.hours).padStart(2,'0')}:{String(durationDraft.minutes).padStart(2,'0')}:00</strong><span>HH : MM : SS</span></div>
          <div className="duration-timer-explainer"><strong>Countdown preview</strong><span>Students will see a timer starting from <b>{String(durationDraft.hours).padStart(2,'0')}:{String(durationDraft.minutes).padStart(2,'0')}:00</b>.</span><small>Preview only. This does not start an exam.</small></div>
        </div>
        <div className="duration-adjust-grid">
          <div className="duration-adjust-card"><span>HOURS</span><div><button type="button" className="icon-btn duration-adjust-button" aria-label="Decrease hours" onClick={()=>adjustDuration(-60)}><Minus size={16}/></button><strong>{String(durationDraft.hours).padStart(2,'0')}</strong><button type="button" className="icon-btn duration-adjust-button" aria-label="Increase hours" onClick={()=>adjustDuration(60)}><Plus size={16}/></button></div></div>
          <div className="duration-adjust-card"><span>MINUTES</span><div><button type="button" className="icon-btn duration-adjust-button" aria-label="Decrease minutes" onClick={()=>adjustDuration(-5)}><Minus size={16}/></button><strong>{String(durationDraft.minutes).padStart(2,'0')}</strong><button type="button" className="icon-btn duration-adjust-button" aria-label="Increase minutes" onClick={()=>adjustDuration(5)}><Plus size={16}/></button></div></div>
        </div>
        <div className="duration-presets"><span>QUICK SETUP</span><div>{[[15,'15 min'],[30,'30 min'],[45,'45 min'],[60,'1 hour'],[90,'1.5 hours'],[120,'2 hours']].map(([minutes,label])=><button type="button" key={minutes} className="duration-preset" onClick={()=>setDurationDraft({hours:Math.floor(minutes/60),minutes:minutes%60})}>{label}</button>)}</div></div>
        <div className="duration-selected-summary"><span>Selected duration</span><strong>{durationPreviewLabel()}</strong></div>
        <div className="modal-actions duration-timer-actions"><button type="button" className="btn btn-secondary" onClick={()=>setDurationTimerOpen(false)}>Cancel</button><button type="button" className="btn btn-primary" onClick={applyDuration}>Use this duration</button></div>
      </section>
    </div>}
    {dateTimePickerOpen&&<div className="modal-backdrop date-time-picker-backdrop" onMouseDown={()=>setDateTimePickerOpen(false)}>
      <section className="modal-card glass-panel date-time-picker-modal" role="dialog" aria-modal="true" aria-labelledby="date-time-picker-title" onMouseDown={e=>e.stopPropagation()}>
        <button type="button" className="modal-close icon-btn" aria-label="Close date and time picker" onClick={()=>setDateTimePickerOpen(false)}><X size={17}/></button>
        <div className="duration-timer-heading"><span><CalendarDays size={17}/> EXAM SCHEDULE</span><h3 id="date-time-picker-title">Choose exam date & time</h3><p>Select when students should begin their assessment.</p></div>
        <div className="date-time-picker-preview">
          <div className="date-time-preview-ring"><CalendarDays size={22}/><strong>{dateTimeDraft.date?datePad(dateFromLocalString(dateTimeDraft.date).getDate()):'—'}</strong><span>{dateTimeDraft.date?new Intl.DateTimeFormat(undefined,{month:'short',year:'numeric'}).format(dateFromLocalString(dateTimeDraft.date)):'DATE'}</span><b>{displayTime()}</b></div>
          <div className="duration-timer-explainer"><strong>{displayDate(dateTimeDraft.date)}</strong><span>Your question paper is scheduled to start at <b>{displayTime()}</b>.</span><small>Uses your device's local time zone.</small></div>
        </div>
        <div className="date-time-picker-grid">
          <div className="date-calendar-panel">
            <div className="date-calendar-heading"><button type="button" className="icon-btn" aria-label="Previous month" onClick={()=>setCalendarMonth(d=>new Date(d.getFullYear(),d.getMonth()-1,1))}><ChevronLeft size={16}/></button><strong>{displayMonth(calendarMonth)}</strong><button type="button" className="icon-btn" aria-label="Next month" onClick={()=>setCalendarMonth(d=>new Date(d.getFullYear(),d.getMonth()+1,1))}><ChevronRight size={16}/></button></div>
            <div className="date-calendar-weekdays">{['Su','Mo','Tu','We','Th','Fr','Sa'].map(day=><span key={day}>{day}</span>)}</div>
            <div className="date-calendar-days">{calendarDays().map((day,index)=>day?<button type="button" key={`${calendarMonth.getFullYear()}-${calendarMonth.getMonth()}-${day}`} className={`date-calendar-day ${dateTimeDraft.date===localDateString(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),day))?'selected':''} ${localDateString(new Date())===localDateString(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),day))?'today':''}`} onClick={()=>setDateTimeDraft(d=>({...d,date:localDateString(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),day))}))}>{day}</button>:<span className="date-calendar-empty" key={`empty-${index}`}/>)}</div>
            <button type="button" className="date-calendar-today" onClick={()=>{const today=new Date();setDateTimeDraft(d=>({...d,date:localDateString(today)}));setCalendarMonth(new Date(today.getFullYear(),today.getMonth(),1));}}>Today</button>
          </div>
          <div className="date-time-clock-panel">
            <div className="date-time-clock-heading"><Clock3 size={15}/><span>START TIME</span></div>
            <div className="date-time-time-readout"><strong>{displayTime()}</strong><span>24-hour value: {time24()}</span></div>
            <div className="date-time-adjust-grid">
              <div className="date-time-adjust-card"><span>HOUR</span><div><button type="button" className="icon-btn duration-adjust-button" aria-label="Decrease hour" onClick={()=>adjustDateTime({hours:-1})}><Minus size={15}/></button><strong>{datePad(dateTimeDraft.hour)}</strong><button type="button" className="icon-btn duration-adjust-button" aria-label="Increase hour" onClick={()=>adjustDateTime({hours:1})}><Plus size={15}/></button></div></div>
              <div className="date-time-adjust-card"><span>MINUTE</span><div><button type="button" className="icon-btn duration-adjust-button" aria-label="Decrease minute" onClick={()=>adjustDateTime({minutes:-5})}><Minus size={15}/></button><strong>{datePad(dateTimeDraft.minute)}</strong><button type="button" className="icon-btn duration-adjust-button" aria-label="Increase minute" onClick={()=>adjustDateTime({minutes:5})}><Plus size={15}/></button></div></div>
            </div>
            <div className="date-time-period-switch"><button type="button" className={dateTimeDraft.period==='AM'?'active':''} onClick={()=>setDateTimeDraft(d=>({...d,period:'AM'}))}>AM</button><button type="button" className={dateTimeDraft.period==='PM'?'active':''} onClick={()=>setDateTimeDraft(d=>({...d,period:'PM'}))}>PM</button></div>
            <div className="date-time-quick-times"><span>QUICK TIMES</span><div>{[['09:00','09:00 AM'],['10:00','10:00 AM'],['12:00','12:00 PM'],['14:00','02:00 PM'],['16:00','04:00 PM']].map(([time,label])=><button type="button" key={time} onClick={()=>{const [h,m]=time.split(':').map(Number);setDateTimeDraft(d=>({...d,hour:h%12||12,minute:m,period:h>=12?'PM':'AM'}));}}>{label}</button>)}</div></div>
          </div>
        </div>
        <div className="duration-selected-summary"><span>Selected exam schedule</span><strong>{displayDate(dateTimeDraft.date)} · {displayTime()}</strong></div>
        <div className="modal-actions duration-timer-actions"><button type="button" className="btn btn-secondary" onClick={()=>setDateTimePickerOpen(false)}>Cancel</button><button type="button" className="btn btn-primary" onClick={applyDateTime}>Use this date & time</button></div>
      </section>
    </div>}
    <ConfirmModal open={confirmOpen} title="Set & publish this question paper?" message={`This will publish “${data.assessment.title || 'Question Paper'}” to ${selectedClasses.length} selected class/section${selectedClasses.length===1?'':'s'} for ${formatDateTime(data.assessment.start_at)}. Students will have one attempt.`} confirmLabel={publishing?'Publishing…':'Set & Publish'} onClose={()=>!publishing&&setConfirmOpen(false)} onConfirm={publish}/>
  </>;
}
