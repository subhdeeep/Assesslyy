import { useEffect, useState } from 'react';
import { ClipboardCheck, Eye } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import Loading from '../components/Loading';
import EmptyState from '../components/EmptyState';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { formatDateTime } from '../utils/datetime';

export default function EvaluationQueuePage({ onToast }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.get('/evaluations/pending');
      setItems(Array.isArray(data?.submissions) ? data.submissions : []);
    } catch (e) {
      onToast(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return <>
    <PageHeader
      eyebrow="Teacher evaluation"
      title="Evaluation Queue"
      actions={
        <button className="btn btn-secondary" onClick={load}>
          <ClipboardCheck size={15} /> Refresh
        </button>
      }
    />

    {loading ? <Loading /> : items.length ? (
      <div className="glass-panel table-card">
        {items.map(item => (
          <div className="assessment-row" key={item.id}>
            <div className="assessment-icon"><ClipboardCheck size={18} /></div>
            <div className="assessment-main">
              <strong>{item.student_name}</strong>
              <span>
                {item.title} · {item.class_name} · {item.pending_count} written question{Number(item.pending_count) === 1 ? '' : 's'} pending
              </span>
            </div>
            <div className="assessment-due">
              {item.submitted_at ? formatDateTime(item.submitted_at) : 'Submitted'}
            </div>
            <span className="status evaluating">
              {item.pending_count ? 'Needs Marking' : 'Ready'}
            </span>
            <button className="small-link" onClick={() => navigate(`/evaluation/${item.id}`)}>
              <Eye size={13} /> Open
            </button>
          </div>
        ))}
      </div>
    ) : (
      <EmptyState
        title="Nothing waiting for evaluation"
        text="There are no written answers waiting for marks. New submitted attempts that need manual review will appear here."
      />
    )}
  </>;
}
