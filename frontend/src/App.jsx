import { useEffect, useState } from 'react';
import { useAuth } from './context/AuthContext';
import { api } from './services/api';
import { useRoute, navigate } from './utils/router';
import LandingPage from './pages/LandingPage';
import { SignInPage, SignUpPage } from './pages/AuthPages';
import DashboardPage from './pages/DashboardPage';
import ClassesPage from './pages/ClassesPage';
import AssessmentsPage from './pages/AssessmentsPage';
import AssessmentBuilderPage from './pages/AssessmentBuilderPage';
import AIGeneratorPage from './pages/AIGeneratorPage';
import AIHistoryPage from './pages/AIHistoryPage';
import QuestionBankPage from './pages/QuestionBankPage';
import ResultsPage from './pages/ResultsPage';
// import NotificationsPage from './pages/NotificationsPage';
import SettingsPage from './pages/SettingsPage';
import ProfilePage from './pages/ProfilePage';
import AssessmentAttemptPage from './pages/AssessmentAttemptPage';
import SubmissionReviewPage from './pages/SubmissionReviewPage';
import EvaluationPage from './pages/EvaluationPage';
import EvaluationQueuePage from './pages/EvaluationQueuePage';
import AssessmentSubmissionsPage from './pages/AssessmentSubmissionsPage';
import JoinClassPage from './pages/JoinClassPage';
import AppShell from './components/AppShell';
import Toast from './components/Toast';
import Loading from './components/Loading';
import PageErrorBoundary from './components/PageErrorBoundary';
import './styles.css';

const PUBLIC_ROUTES = new Set(['/', '/signin', '/signup']);

export default function App() {
  const { user, loading: authLoading } = useAuth();
  const route = useRoute();
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [content, setContent] = useState(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#07111f' : '#eef7ff');
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(''), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let active = true;
    api
      .get('/public/content')
      .then((data) => active && setContent(data || {}))
      .catch(() => active && setContent({}))
      .finally(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (authLoading) return;
    const isJoinRoute = /^\/join\/[^/]+$/.test(route);
    if (!user && !PUBLIC_ROUTES.has(route) && !isJoinRoute) {
      navigate('/signin');
      return;
    }
    if (user && route === '/notifications') {
      navigate('/dashboard');
      return;
    }
    if (user && PUBLIC_ROUTES.has(route)) {
      navigate('/dashboard');
      return;
    }
    if (
      user?.role === 'student' &&
      ['/ai-generator', '/ai-question-studio', '/ai-history', '/question-bank', '/evaluation-queue'].includes(
        route,
      )
    ) {
      navigate('/dashboard');
    }
  }, [authLoading, user, route]);

  if (authLoading) return <Loading text="Loading Assessly..." />;
  if (route === '/') return <LandingPage content={content || {}} theme={theme} setTheme={setTheme} />;
  const joinMatch = route.match(/^\/join\/([^/]+)$/);
  if (joinMatch)
    return <JoinClassPage token={joinMatch[1]} theme={theme} setTheme={setTheme} onToast={setToast} />;
  if (route === '/signin') return <SignInPage theme={theme} setTheme={setTheme} onToast={setToast} />;
  if (route === '/signup') return <SignUpPage theme={theme} setTheme={setTheme} onToast={setToast} />;

  const builderMatch = route.match(/^\/assessment-builder\/(\d+)$/);
  if (builderMatch && user?.role === 'teacher') {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Assessment builder">
          <AssessmentBuilderPage id={builderMatch[1]} onToast={setToast} />
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }

  const attemptMatch = route.match(/^\/assessments\/(\d+)$/);
  if (attemptMatch && user?.role === 'student') {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Assessment">
          <AssessmentAttemptPage id={attemptMatch[1]} onToast={setToast} />
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }
  const reviewMatch = route.match(/^\/submissions\/(\d+)$/);
  if (reviewMatch && user?.role === 'student') {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Submission review">
          <SubmissionReviewPage id={reviewMatch[1]} onToast={setToast} />
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }
  const assessmentSubmissionsMatch = route.match(/^\/assessment-submissions\/(\d+)$/);
  if (assessmentSubmissionsMatch && user?.role === 'teacher') {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Assessment submissions">
          <AssessmentSubmissionsPage id={assessmentSubmissionsMatch[1]} onToast={setToast} />
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }

  const evaluationMatch = route.match(/^\/evaluation\/(\d+)$/);
  if (evaluationMatch && user?.role === 'teacher') {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Evaluate submission">
          <EvaluationPage id={evaluationMatch[1]} onToast={setToast} />
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }

  const pages = {
    '/dashboard': { title: 'Dashboard', element: <DashboardPage onToast={setToast} /> },
    '/classes': { title: 'My Classes', element: <ClassesPage onToast={setToast} /> },
    '/assessments': {
      title: user?.role === 'teacher' ? 'Question Papers' : 'My Assessments',
      element: <AssessmentsPage onToast={setToast} />,
    },
    '/question-papers': { title: 'Question Papers', element: <AssessmentsPage onToast={setToast} /> },
    '/ai-generator': { title: 'AI Question Studio', element: <AIGeneratorPage onToast={setToast} /> },
    '/ai-question-studio': { title: 'AI Question Studio', element: <AIGeneratorPage onToast={setToast} /> },
    '/ai-history': { title: 'AI History', element: <AIHistoryPage onToast={setToast} /> },
    '/question-bank': { title: 'Question Bank', element: <QuestionBankPage onToast={setToast} /> },
    '/evaluation-queue': { title: 'Evaluation Queue', element: <EvaluationQueuePage onToast={setToast} /> },
    '/results': { title: 'Results & Analytics', element: <ResultsPage onToast={setToast} /> },
    // '/notifications': { title: 'Notifications', element: <NotificationsPage onToast={setToast} /> },
    '/settings': {
      title: 'Settings',
      element: <SettingsPage theme={theme} setTheme={setTheme} onToast={setToast} />,
    },
    '/profile': { title: 'Edit Profile', element: <ProfilePage onToast={setToast} /> },
  };

  const page = pages[route];
  if (!page) {
    return (
      <PageErrorBoundary routeKey={route}>
        <AppShell theme={theme} setTheme={setTheme} pageTitle="Page not found">
          <div className="glass-panel empty-state">
            <strong>Page not found</strong>
            <span>The page you requested does not exist.</span>
            <button className="btn btn-primary" onClick={() => navigate('/dashboard')}>
              Back to Dashboard
            </button>
          </div>
        </AppShell>
        <Toast message={toast} />
      </PageErrorBoundary>
    );
  }
  return (
    <PageErrorBoundary routeKey={route}>
      <AppShell theme={theme} setTheme={setTheme} pageTitle={page.title}>
        {page.element}
      </AppShell>
      <Toast message={toast} />
    </PageErrorBoundary>
  );
}
