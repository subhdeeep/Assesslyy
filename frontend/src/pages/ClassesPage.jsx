import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, ClipboardList, Copy, MoreVertical, Plus, Users, UserMinus, Search, X } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import EmptyState from '../components/EmptyState';
import Loading from '../components/Loading';
import Modal from '../components/Modal';
import ConfirmModal from '../components/ConfirmModal';
import { navigate } from '../utils/router';

const CLASS_TYPE_OPTIONS = [
  { value: 'school', label: 'School' },
  { value: 'college', label: 'College / University' },
  { value: 'coaching', label: 'Coaching / Tuition' },
  { value: 'private', label: 'Private / Individual' },
  { value: 'other', label: 'Other' }
];

const emptyForm = { name: '', subject: '', department: '', semester: '', gradeLevel: '', groupName: '', studentReference: '', classCode: '', section: '', batchYear: '', description: '' };

const typeLabel = value => value==='other'||!value?'Class':CLASS_TYPE_OPTIONS.find(x => x.value === value)?.label || 'Class';
const formatCreatedAt = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const parseHistoryValue = value => { if(!value)return {}; if(typeof value==='object')return value; try{return JSON.parse(value)}catch{return {}} };
const historySummary = entry => {
  const data=parseHistoryValue(entry.new_value), old=parseHistoryValue(entry.old_value);
  if(entry.action==='class_created')return `Class created${data.name?`: ${data.name}`:''}.`;
  if(entry.action==='class_updated'){
    const labels={name:'name',description:'description',subject:'subject',department:'department',semester:'semester',grade_level:'grade level',group_name:'group',student_reference:'learner',section:'section',batch_year:'year / batch'};
    const changed=Object.keys(labels).filter(key=>String(old[key]??'')!==String(data[key]??'')).map(key=>labels[key]);
    return changed.length?`Updated ${changed.join(', ')}.`:'Class details updated.';
  }
  if(entry.action==='student_joined')return `${data.studentName||'A student'} joined the class.`;
  if(entry.action==='student_added')return `${data.studentName||'A student'} was added to the class.`;
  if(entry.action==='student_removed')return `${data.studentName||'A student'} was removed from the class.`;
  if(entry.action==='assessment_published')return `Assessment published: ${data.title||'Untitled assessment'}.`;
  if(entry.action==='class_deleted')return `Class deleted${old.name?`: ${old.name}`:''}.`;
  return ['class_created','class_updated','student_joined','student_added','student_removed','assessment_published','class_deleted'].includes(entry.action)
    ? String(entry.action).replaceAll('_',' ')
    : 'Class activity recorded.';
};

const frontendBase = () => window.location.origin;

export default function ClassesPage({ onToast }) {
  const { user } = useAuth();
  const [classes,setClasses]=useState([]),[loading,setLoading]=useState(true),[open,setOpen]=useState(false),[form,setForm]=useState(emptyForm),[inviteLink,setInviteLink]=useState(''),[copied,setCopied]=useState(''),[studentQuery,setStudentQuery]=useState(''),[studentMatches,setStudentMatches]=useState([]),[studentSearchDone,setStudentSearchDone]=useState(false),[studentSearchLoading,setStudentSearchLoading]=useState(false),[addingStudent,setAddingStudent]=useState(false);
  const [members,setMembers]=useState(null),[membersLoading,setMembersLoading]=useState(false),[selectedClass,setSelectedClass]=useState(null);
  const [openClassMenu,setOpenClassMenu]=useState(null);
  const [classToDelete,setClassToDelete]=useState(null),[deletingClass,setDeletingClass]=useState(false),[deleteImpactLoading,setDeleteImpactLoading]=useState(false);
  const [editingClass,setEditingClass]=useState(null),[editForm,setEditForm]=useState(emptyForm),[savingEdit,setSavingEdit]=useState(false);
  const [historyClass,setHistoryClass]=useState(null),[classHistory,setClassHistory]=useState([]),[historyLoading,setHistoryLoading]=useState(false);
  const [searchCode,setSearchCode]=useState(''),[searching,setSearching]=useState(false),[searchResult,setSearchResult]=useState([]);
  const load=()=>{setLoading(true);api.get('/classes').then(d=>setClasses(Array.isArray(d?.classes)?d.classes:[])).catch(e=>onToast(e.message)).finally(()=>setLoading(false))};
  useEffect(()=>{load()},[]);
  useEffect(()=>{const dismiss=e=>{if(!e.target.closest('.class-actions-menu-wrap'))setOpenClassMenu(null)};document.addEventListener('click',dismiss);return()=>document.removeEventListener('click',dismiss)},[]);
  const create=async e=>{
    e.preventDefault();
    try{
      const payload={...form,section:String(form.section||'').trim().toUpperCase(),batchYear:String(form.batchYear||'').trim()};
      const r=await api.post('/classes',payload);
      setForm({...emptyForm});
      setOpen(false);
      onToast(r.code?`Class created. Code: ${r.code}`:'Class created. Copy the student invite link from the class card.');
      load();
    }catch(e){onToast(e.message)}
  };
  const join=async e=>{e.preventDefault();try{await api.post('/classes/join',{inviteLink});setInviteLink('');setOpen(false);onToast('Joined class');load()}catch(e){onToast(e.message)}};
  const search=async e=>{e?.preventDefault();const normalized=searchCode.trim();if(!normalized){setSearchResult([]);return}setSearching(true);try{const d=await api.get(`/classes/search?q=${encodeURIComponent(normalized)}`);setSearchResult(Array.isArray(d.classes)?d.classes:[])}catch(e){setSearchResult([]);onToast(e.message)}finally{setSearching(false)}};
  const clearSearch=()=>{setSearchCode('');setSearchResult([])};
  const inviteUrl = c => `${frontendBase()}/join/${c.invite_token}`;
  const copyInvite=async c=>{try{await navigator.clipboard.writeText(inviteUrl(c));setCopied(`invite-${c.id}`);setTimeout(()=>setCopied(''),1500);onToast('Invite link copied')}catch{onToast('Could not copy the invite link')}};
  const manage=async c=>{setSelectedClass(c);setStudentQuery('');setStudentMatches([]);setStudentSearchDone(false);setMembersLoading(true);try{const d=await api.get(`/classes/${c.id}/members`);setMembers(d.members||[]);if(d.class)setSelectedClass(current=>current?.id===c.id?{...current,...d.class}:current)}catch(e){onToast(e.message);setMembers([])}finally{setMembersLoading(false)}};
  const startEdit=classInfo=>{setOpenClassMenu(null);setEditingClass(classInfo);setEditForm({name:classInfo.name||'',subject:classInfo.subject||'',section:classInfo.section||'',batchYear:classInfo.batch_year||'',description:classInfo.description||''})};
  const saveEdit=async e=>{e.preventDefault();if(!editingClass)return;setSavingEdit(true);try{await api.put(`/classes/${editingClass.id}`,{...editForm,section:String(editForm.section||'').trim().toUpperCase(),batchYear:String(editForm.batchYear||'').trim()});setEditingClass(null);onToast('Class details updated.');load();if(String(selectedClass?.id)===String(editingClass.id))manage({...selectedClass,...editForm})}catch(error){onToast(error.message)}finally{setSavingEdit(false)}};
  const openHistory=async classInfo=>{setOpenClassMenu(null);setHistoryClass(classInfo);setClassHistory([]);setHistoryLoading(true);try{const data=await api.get(`/classes/${classInfo.id}/history`);setClassHistory(Array.isArray(data?.history)?data.history:[])}catch(error){onToast(error.message)}finally{setHistoryLoading(false)}};
  const requestDeleteClass=async classInfo=>{setOpenClassMenu(null);setDeleteImpactLoading(true);try{const data=await api.get(`/classes/${classInfo.id}/deletion-impact`);setClassToDelete({...classInfo,...data.impact})}catch(error){onToast(error.message)}finally{setDeleteImpactLoading(false)}};
  const deleteClass=async()=>{
    if(!classToDelete||deletingClass)return;
    setDeletingClass(true);
    try{
      await api.delete(`/classes/${classToDelete.id}`);
      if(String(selectedClass?.id)===String(classToDelete.id)){setSelectedClass(null);setMembers(null)}
      setClassToDelete(null);onToast('Class deleted. Student accounts were kept.');load();
    }catch(e){onToast(e.message)}finally{setDeletingClass(false)}
  };
  const searchStudents=async e=>{e.preventDefault();if(!selectedClass||!studentQuery.trim())return;setStudentSearchLoading(true);setStudentSearchDone(false);try{const data=await api.get(`/classes/${selectedClass.id}/students/search?q=${encodeURIComponent(studentQuery.trim())}`);setStudentMatches(Array.isArray(data?.students)?data.students:[]);setStudentSearchDone(true)}catch(error){setStudentMatches([]);onToast(error.message)}finally{setStudentSearchLoading(false)}};
  const addStudent=async student=>{if(!selectedClass||addingStudent)return;setAddingStudent(true);try{const data=await api.post(`/classes/${selectedClass.id}/members`,{studentId:student.id});onToast(`${data.student?.full_name||'Student'} added to the class.`);manage(selectedClass)}catch(error){onToast(error.message)}finally{setAddingStudent(false)}};
  const remove=async studentId=>{if(!confirm('Remove this student from the class?'))return;try{await api.delete(`/classes/${selectedClass.id}/members/${studentId}`);onToast('Student removed');manage(selectedClass)}catch(e){onToast(e.message)}};

  return <>
    <PageHeader eyebrow={user.role==='teacher'?'Teaching workspace':'Courses'} title={user.role==='teacher'?'My Classes':'My Courses'} description={user.role==='teacher'?'Create classes, share private invitation links, manage members, and run multiple assessments.':'Join classes through invitation links and access work assigned by your teachers.'} actions={<button className="btn btn-primary" onClick={()=>setOpen(true)}><Plus size={16}/>{user.role==='teacher'?'New class':'Join class'}</button>}/>

    {user.role==='teacher'&&<div className="glass-panel bank-toolbar class-search-toolbar">
      <form className="class-search" onSubmit={search}>
        <Search size={15}/><input className="input" value={searchCode} onChange={e=>setSearchCode(e.target.value.toUpperCase())} placeholder="Search your classes by class code" maxLength={20}/>
        {searchCode&&<button type="button" className="icon-btn" onClick={clearSearch} title="Clear search"><X size={14}/></button>}
        <button className="btn btn-secondary" disabled={searching}>{searching?'Searching...':'Search'}</button>
      </form>
      {searchResult.length>0&&<div className="class-search-results">{searchResult.map(item=><button type="button" className="class-search-result" key={item.id} onClick={()=>manage(item)}><div><strong>{item.name}</strong><span>{item.class_code||'No class code'} • {item.section||'No section'} • {item.batch_year||'No year/batch'}</span></div><ArrowRight size={15}/></button>)}</div>}
    </div>}


    {loading?<div className="glass-panel"><Loading/></div>:classes.length?<div className="class-grid">{classes.map(c=>user.role==='teacher'?<div className="glass-panel class-card class-card-teacher" key={c.id}>
      <div className="class-card-top"><div className="class-icon"><BookOpen size={18}/></div><div className="class-actions-menu-wrap">
        <button type="button" className="icon-btn class-actions-trigger" aria-label={`Options for ${c.name}`} aria-haspopup="menu" aria-expanded={openClassMenu===String(c.id)} onClick={()=>setOpenClassMenu(current=>current===String(c.id)?null:String(c.id))}><MoreVertical size={17}/></button>
        {openClassMenu===String(c.id)&&<div className="class-actions-menu" role="menu">
          <button type="button" role="menuitem" onClick={()=>startEdit(c)}>Edit class</button>
          <button type="button" role="menuitem" onClick={()=>openHistory(c)}>History</button>
          <button type="button" role="menuitem" onClick={()=>{setOpenClassMenu(null);manage(c)}}>Manage students</button>
          <button type="button" role="menuitem" className="class-menu-danger" onClick={()=>requestDeleteClass(c)}>Delete class</button>
        </div>}
      </div></div>
      <strong>{c.name}</strong><span className="class-type-label">{typeLabel(c.class_type)}{c.subject?` • ${c.subject}`:''}</span>
      <span>{c.description||'No description'}</span>
      <div className="class-details"><span>Section: <b>{c.section||'—'}</b></span><span>Year / Batch: <b>{c.batch_year||'—'}</b></span></div>
      <div className="class-info"><div><Users size={14}/> {c.student_count||0} students</div><div><ClipboardList size={14}/> {c.assessment_count||0} assessments</div></div>
      <div className="class-card-actions"><button className="small-link" onClick={()=>navigate('/assessments')}>View assessments <ArrowRight size={13}/></button><button type="button" className="small-link" onClick={()=>copyInvite(c)}><Copy size={13}/>{copied===`invite-${c.id}`?'Copied':'Copy link'}</button></div>
    </div>:<div className="glass-panel class-card class-card-student" key={c.id}>
      <div className="class-card-student-title"><div className="class-icon"><BookOpen size={18}/></div><strong>{c.name}</strong></div>
      <span className="class-type-label">{typeLabel(c.class_type)}{c.subject?` • ${c.subject}`:''}</span>
      {c.description&&<p className="class-student-description">{c.description}</p>}
      <div className="class-details">{[
        ['Department', c.department], ['Semester', c.semester], ['Grade / Level', c.grade_level], ['Group', c.group_name],
        ['Student / Learner', c.student_reference], ['Section', c.section], ['Year / Batch', c.batch_year], ['Assessments', c.assessment_count||0]
      ].filter(([, value])=>value!==undefined&&value!==null&&value!=='').map(([label,value])=><span key={label}>{label}: <b>{value}</b></span>)}</div>
      {c.teacher_name&&<div className="class-teacher">Teacher: {c.teacher_name}</div>}
      <div className="class-student-meta"><span>Created {formatCreatedAt(c.created_at)}</span><span>{c.assessment_count||0} assessments</span></div>
    </div>)}</div>:<EmptyState title={user.role==='teacher'?'Create your first class':'No classes yet'} text={user.role==='teacher'?'Create a class and share its private invitation link with students.':'Ask your teacher for a private class invitation link.'} action={user.role==='teacher'?<button className="btn btn-primary" onClick={()=>setOpen(true)}>Create class</button>:user.role==='student'?<button className="btn btn-primary" onClick={()=>setOpen(true)}>Join class</button>:null}/>} 

    <Modal open={open} title={user.role==='teacher'?'Create class':'Join a class'} onClose={()=>setOpen(false)}>{user.role==='teacher'?<form className="auth-form class-create-form" onSubmit={create}>
      <label>Class name<input className="input" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required maxLength={190} placeholder="e.g. Data Structures"/></label>
      <label>Subject<input className="input" value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})} maxLength={190} placeholder="e.g. Computer Science"/></label>
      <div className="two-inputs"><label>Section<input className="input" value={form.section} onChange={e=>setForm({...form,section:e.target.value.toUpperCase()})} maxLength={80} placeholder="e.g. A"/></label><label>Academic year<input className="input" value={form.batchYear} onChange={e=>setForm({...form,batchYear:e.target.value.replace(/[^0-9-]/g,'').slice(0,7)})} placeholder="2026-27" pattern="\d{4}-\d{2}"/></label></div>
      <label>Description<textarea className="input textarea compact-textarea" value={form.description} onChange={e=>setForm({...form,description:e.target.value})} placeholder="Add helpful class details"/></label>
      <button className="btn btn-primary wide">Create class</button>
    </form>:<form className="auth-form" onSubmit={join}><label>Class invitation link<input className="input" type="url" value={inviteLink} onChange={e=>setInviteLink(e.target.value)} required placeholder="https://your-site/join/invitation-token"/></label><button className="btn btn-primary wide">Join class</button></form>}</Modal>

    <Modal open={!!editingClass} title={editingClass?`Edit ${editingClass.name}`:'Edit class'} onClose={()=>{if(!savingEdit)setEditingClass(null)}}>
      {editingClass&&<form className="auth-form class-create-form" onSubmit={saveEdit}>
        <label>Class name<input className="input" value={editForm.name} onChange={e=>setEditForm({...editForm,name:e.target.value})} required maxLength={190}/></label>
        <label>Subject<input className="input" value={editForm.subject} onChange={e=>setEditForm({...editForm,subject:e.target.value})} maxLength={190}/></label>
        <div className="two-inputs"><label>Section<input className="input" value={editForm.section} onChange={e=>setEditForm({...editForm,section:e.target.value.toUpperCase()})} maxLength={80}/></label><label>Academic year<input className="input" value={editForm.batchYear} onChange={e=>setEditForm({...editForm,batchYear:e.target.value.replace(/[^0-9-]/g,'').slice(0,7)})} pattern="\d{4}-\d{2}"/></label></div>
        <label>Description<textarea className="input textarea compact-textarea" value={editForm.description} onChange={e=>setEditForm({...editForm,description:e.target.value})}/></label>
        <button className="btn btn-primary wide" disabled={savingEdit}>{savingEdit?'Saving…':'Save changes'}</button>
      </form>}
    </Modal>

    <Modal open={!!historyClass} title={historyClass?`${historyClass.name} history`:'Class history'} onClose={()=>setHistoryClass(null)}>
      {historyLoading?<Loading/>:classHistory.length?<div className="class-history-list">{classHistory.map(entry=><article className="class-history-item" key={entry.id}><span className="class-history-marker"/><div><strong>{historySummary(entry)}</strong><span>{formatCreatedAt(entry.created_at)}</span></div></article>)}</div>:<EmptyState title="No class history yet" text="Class updates, student changes, and published assessments will appear here."/>}
    </Modal>

    <Modal open={!!selectedClass} title={selectedClass ? selectedClass.name : 'Manage students'} onClose={()=>{setSelectedClass(null);setMembers(null);setStudentQuery('');setStudentMatches([]);setStudentSearchDone(false)}}>
      {selectedClass&&<div className="class-manage-panel">
        <div className="class-manage-members">
          <div className="section-mini-head"><strong>Students</strong><span>{members?.filter(m=>m.status==='active').length||0} enrolled</span></div>
          <>
            <form className="student-search-form" onSubmit={searchStudents}>
              <input className="input" value={studentQuery} onChange={e=>{setStudentQuery(e.target.value);setStudentMatches([]);setStudentSearchDone(false)}} placeholder="Search by roll number or student ID" required/>
              <button className="btn btn-primary" disabled={studentSearchLoading||!studentQuery.trim()}>{studentSearchLoading?'Searching…':'Search'}</button>
            </form>
            <span className="helper-text">Search for a verified Assessly student using their roll number or student ID.</span>
            {studentMatches.length>0&&<div className="student-search-results">{studentMatches.map(student=><div className="student-search-result" key={student.id}>
              <div><strong>{student.full_name}</strong><span>Roll number: {student.roll_number||'—'} · Student ID: {student.student_code||'—'} · Account ID: {student.id}</span></div>
              <button type="button" className="btn btn-secondary" disabled={student.member_status==='active'||addingStudent} onClick={()=>addStudent(student)}>{student.member_status==='active'?'Enrolled':addingStudent?'Adding…':'Add student'}</button>
            </div>)}</div>}
            {studentSearchDone&&!studentMatches.length&&<div className="form-note">No verified students found with that roll number or student ID.</div>}
          </>
          {membersLoading?<Loading/>:members?.filter(m=>m.status==='active').length?<div className="member-list">{members.filter(m=>m.status==='active').map(m=><div className="member-row" key={m.student_id}><div><strong>{m.full_name}</strong><span>Roll number: {m.roll_number||'—'} · Student ID: {m.student_code||'—'} · Account ID: {m.student_id} · {m.email}</span></div><button className="icon-btn danger-icon" title="Remove student" onClick={()=>remove(m.student_id)}><UserMinus size={15}/></button></div>)}</div>:<EmptyState title="No active students" text="Search by roll number or student ID, or share the invite link from the class card."/>}
        </div>
      </div>}
    </Modal>
    <ConfirmModal
      open={!!classToDelete}
      title={classToDelete ? `Delete “${classToDelete.name}”?` : 'Delete class?'}
      message={Number(classToDelete?.assessmentCount||0)>0||Number(classToDelete?.submissionCount||0)>0||Number(classToDelete?.resultCount||0)>0
        ? `This class has ${classToDelete.assessmentCount||0} associated assessment(s), ${classToDelete.submissionCount||0} submission(s), and ${classToDelete.resultCount||0} result(s). Classes with academic history cannot be deleted; the class, memberships, and records will remain intact.`
        : `This permanently deletes the class and removes ${classToDelete?.memberCount||0} student membership(s). Student accounts remain. This action cannot be undone.`}
      confirmLabel={deletingClass ? 'Deleting…' : 'Delete class'}
      onConfirm={deleteClass}
      onClose={()=>{if(!deletingClass)setClassToDelete(null)}}
      danger
      confirmDisabled={deletingClass||deleteImpactLoading||Number(classToDelete?.assessmentCount||0)>0||Number(classToDelete?.submissionCount||0)>0||Number(classToDelete?.resultCount||0)>0}
    />
  </>;
}
