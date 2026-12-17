import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import { useAuth } from '../context/AuthContext';
import PublicLayout from '../components/PublicLayout';
import Loading from '../components/Loading';

export default function JoinClassPage({ token, theme, setTheme, onToast }) {
  const { user } = useAuth();
  const [state, setState] = useState('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) return;
    const route = `/join/${token}`;
    sessionStorage.setItem('assesslyPendingJoin', route);
    if (!user) return;
    if (user.role !== 'student') {
      setState('error');
      setMessage('Only student accounts can join a class.');
      return;
    }
    let active = true;
    setState('loading');
    api.post('/classes/join', { inviteToken: token })
      .then(() => {
        if (!active) return;
        sessionStorage.removeItem('assesslyPendingJoin');
        setState('success');
        setMessage('You joined the class successfully.');
      })
      .catch((e) => {
        if (!active) return;
        setState('error');
        setMessage(e.message);
      });
    return () => { active = false; };
  }, [token, user?.id]);

  if (user && state === 'loading') return <Loading text="Joining class…" />;

  return <PublicLayout theme={theme} setTheme={setTheme} showFooter={false}>
    <main className="auth-page">
      <div className="auth-card glass-panel">
        <div className="auth-brand"><BookOpen size={20} /></div>
        <div className="section-heading centered small">
          <h1>{state === 'success' ? 'Class joined' : 'Join a class'}</h1>
          <p>{user ? message || 'Connecting you to the class…' : 'Sign in as a student to accept this class invitation.'}</p>
        </div>
        {state === 'success' ? (
          <div className="auth-form">
            <div className="form-note"><CheckCircle2 size={16} /> {message}</div>
            <button className="btn btn-primary btn-lg wide" onClick={() => navigate('/classes')}>Go to My Classes <ArrowRight size={17}/></button>
          </div>
        ) : state === 'error' ? (
          <div className="auth-form">
            <div className="form-error">{message}</div>
            <button className="btn btn-secondary wide" onClick={() => navigate('/dashboard')}>Go to Dashboard</button>
          </div>
        ) : (
          <div className="auth-form">
            <div className="form-note"><BookOpen size={16} /> Your invitation has been saved. Sign in or create a student account to continue.</div>
            <button className="btn btn-primary btn-lg wide" onClick={() => navigate('/signin')}>Sign in to join <ArrowRight size={17}/></button>
            <button className="btn btn-secondary wide" onClick={() => navigate('/signup')}>Create student account</button>
          </div>
        )}
      </div>
    </main>
  </PublicLayout>;
}
