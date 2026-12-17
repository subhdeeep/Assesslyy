import { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Edit3, Eye, Plus, Sparkles, Users } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import Loading from '../components/Loading';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { useAuth } from '../context/AuthContext';
import { formatDateTime } from '../utils/datetime';

const PUBLISHED_STATUSES = new Set([
  'published',
  'active',
  'closed',
  'evaluated',
  'results_published'
]);

const SETUP_STATUSES = new Set(['draft', 'teacher_reviewed', 'ai_generated']);

export default function AssessmentsPage({ onToast }) {
  const { user } = useAuth();
  const teacher = user?.role === 'teacher';
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [classFilter, setClassFilter] = useState('all');
  const [classes, setClasses] = useState([]);

  const load = async () => {
    setLoading(true);
    try {
      const [assessmentData, classData] = await Promise.all([
        api.get('/assessments'),
        api.get('/classes')
      ]);
      setItems(Array.isArray(assessmentData?.assessments) ? assessmentData.assessments : []);
      setClasses(Array.isArray(classData?.classes) ? classData.classes : []);
    } catch (error) {
      onToast(error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    if (classFilter === 'all') return items;
    return items.filter(item =>
      String(item.class_ids_csv || '').split(',').includes(String(classFilter))
    );
  }, [items, classFilter]);

  const openBuilder = item => navigate(`/assessment-builder/${item.id}`);
  const openSubmissions = item => navigate(`/assessment-submissions/${item.id}`);

  return <>
    <PageHeader
      title={teacher ? 'Question Papers' : 'My Assessments'}
      actions={teacher ? <>
        <button type="button" className="btn btn-secondary" onClick={() => navigate('/ai-question-studio')}>
          <Sparkles size={15}/> AI Question Studio
        </button>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/question-bank')}>
          <Plus size={15}/> Create from Question Bank
        </button>
      </> : null}
    />

    {teacher && <div className="bank-toolbar glass-panel question-papers-filter">
      <span>Class</span>
      <select className="input compact-select" value={classFilter} onChange={event => setClassFilter(event.target.value)}>
        <option value="all">All classes</option>
        {classes.map(item => <option key={item.id} value={item.id}>
          {item.name}{item.section ? ` · ${item.section}` : ''}
        </option>)}
      </select>
      <span>{filtered.length} {filtered.length === 1 ? 'paper' : 'papers'}</span>
    </div>}

    {loading ? <Loading/> : filtered.length ? <div className="glass-panel table-card question-papers-list">
      {filtered.map(item => {
        const deadlinePassed = Boolean(item.deadline) && new Date(item.deadline).getTime() <= Date.now();
        const isSetup = SETUP_STATUSES.has(item.status);
        const isPublished = PUBLISHED_STATUSES.has(item.status);
        const statusLabel = deadlinePassed && !isSetup
          ? 'Closed'
          : String(item.status || 'draft').replaceAll('_', ' ');

        return <article className="assessment-row" key={item.id}>
          <div className="assessment-icon"><ClipboardList size={18}/></div>

          <div className="assessment-main">
            <strong>{item.title}</strong>
            {!teacher && Number(item.attempt_count || 0) > 0 && <span>{item.attempt_count} attempt(s) recorded</span>}
          </div>

          <div className="assessment-due">
            {item.start_at ? formatDateTime(item.start_at) : ''}
          </div>

          <span className={`status ${deadlinePassed && !isSetup ? 'closed' : item.status}`}>
            {statusLabel}
          </span>

          {teacher ? <div className="assessment-row-actions">
            {isSetup ? <button type="button" className="btn btn-primary" onClick={() => openBuilder(item)}>
              <Edit3 size={14}/>{item.status === 'draft' ? 'Set & Publish' : 'Continue setup'}
            </button> : <>
              <button type="button" className="btn btn-secondary" onClick={() => openBuilder(item)}>
                <Eye size={14}/> View paper
              </button>
              {isPublished && <button type="button" className="btn btn-primary" onClick={() => openSubmissions(item)}>
                <Users size={14}/> Submissions ({item.submission_count || 0})
              </button>}
            </>}
          </div> : <div className="assessment-row-actions student-assessment-actions">
            {item.submission_status === 'in_progress' ? <button type="button" className="btn btn-primary" onClick={() => navigate(`/assessments/${item.id}`)}>
              <ClipboardList size={14}/> Continue Attempt #{item.attempt_number || 1}
            </button> : Number(item.retake_available) ? <>
              <span className="status published">Retake available · Attempt #{Number(item.attempt_number || 0) + 1}</span>
              <button type="button" className="btn btn-primary" onClick={() => navigate(`/assessments/${item.id}`)}>
                <ClipboardList size={14}/> Start Attempt #{Number(item.attempt_number || 0) + 1}
              </button>
            </> : ['submitted', 'evaluating', 'evaluated'].includes(item.submission_status) ? <>
              <span className="status draft">Attempt #{item.attempt_number || 1} submitted</span>
              <button type="button" className="btn btn-secondary" onClick={() => navigate(`/submissions/${item.submission_id}`)}>
                <Eye size={14}/> Review submission
              </button>
            </> : <button type="button" className="btn btn-primary" disabled={Boolean(deadlinePassed)} onClick={() => navigate(`/assessments/${item.id}`)}>
              {deadlinePassed ? 'Closed' : 'Start exam'}
            </button>}
          </div>}
        </article>;
      })}
    </div> : <EmptyState title={teacher ? 'No question papers yet' : 'No assessments assigned'}/>}
  </>;
}
