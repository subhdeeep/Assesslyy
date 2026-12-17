import { useState } from 'react';
import {
  BarChart3,
  BookOpen,
  BrainCircuit,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  FileText,
  LayoutDashboard,
  Menu,
  Settings,
  X,
} from 'lucide-react';

import Brand from './Brand';
import ThemeToggle from './ThemeToggle';
import ProfileMenu from './ProfileMenu';
import NotificationBell from './NotificationBell';
import InstallAppButton from './InstallAppButton';
import ConfirmModal from './ConfirmModal';
import { navigate } from '../utils/router';
import { useAuth } from '../context/AuthContext';


const teacherGroups = [
  {
    key: 'overview',
    label: 'Overview',
    items: [['/dashboard', LayoutDashboard, 'Dashboard']],
  },
  {
    key: 'content',
    label: 'Question Creation',
    items: [
      ['/ai-question-studio', BrainCircuit, 'AI Question Studio'],
      ['/question-bank', FileText, 'Question Bank'],
      ['/question-papers', ClipboardList, 'Question Papers'],
    ],
  },
  {
    key: 'delivery',
    label: 'Classes & Delivery',
    items: [['/classes', BookOpen, 'My Classes']],
  },
  {
    key: 'evaluation',
    label: 'Evaluation',
    items: [
      ['/evaluation-queue', ClipboardCheck, 'Evaluation Queue'],
      ['/results', BarChart3, 'Results & Analytics'],
    ],
  },
  {
    key: 'system',
    label: 'System',
    items: [['/settings', Settings, 'Settings']],
  },
];


const studentGroups = [
  {
    key: 'learning',
    label: 'My Learning',
    items: [
      ['/dashboard', LayoutDashboard, 'Dashboard'],
      ['/classes', BookOpen, 'My Classes'],
      ['/assessments', ClipboardList, 'My Assessments'],
      ['/results', BarChart3, 'Results'],
    ],
  },
  {
    key: 'system',
    label: 'System',
    items: [['/settings', Settings, 'Settings']],
  },
];

export default function AppShell({ children, theme, setTheme, pageTitle }) {
  const { user, signOut } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  const groups = user?.role === 'teacher' ? teacherGroups : studentGroups;
  const current = window.location.pathname;

  const initialOpen = groups.reduce(
    (acc, group) => ({
      ...acc,
      [group.key]: group.items.some(([path]) => path === current) || group.key === 'overview',
    }),
    {},
  );

  const [openGroups, setOpenGroups] = useState(initialOpen);

  const go = (path) => {
    navigate(path);
    setMobileOpen(false);
  };

  return (
    <div className="app-layout">
      <aside className={mobileOpen ? 'sidebar open' : 'sidebar'}>
        <div className="sidebar-top">
          <Brand />
          <button className="icon-btn only-mobile" onClick={() => setMobileOpen(false)}>
            <X size={17} />
          </button>
        </div>

        <nav className="sidebar-nav grouped-sidebar-nav">
          {groups.map((group) => (
            <div className="nav-group" key={group.key}>
              <button
                className="nav-group-toggle"
                onClick={() =>
                  setOpenGroups((state) => ({
                    ...state,
                    [group.key]: !state[group.key],
                  }))
                }
              >
                <span>{group.label}</span>
                <ChevronDown
                  size={14}
                  className={openGroups[group.key] ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>

              {openGroups[group.key] && (
                <div className="nav-submenu">
                  {group.items.map(([path, Icon, label]) => (
                    <button
                      key={path}
                      className={current === path ? 'nav-item active' : 'nav-item'}
                      onClick={() => go(path)}
                    >
                      <Icon size={17} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
      </aside>

      <div className="main-area">
        <header className="workspace-header">
          <button className="icon-btn only-mobile" onClick={() => setMobileOpen(true)}>
            <Menu size={18} />
          </button>

          <div className="breadcrumb">
            Assessly <span>/</span> {pageTitle}
          </div>

          <div className="header-actions">
            <InstallAppButton />
            <NotificationBell />
            <ThemeToggle theme={theme} setTheme={setTheme} />
            <ProfileMenu user={user} onLogout={() => setConfirmLogout(true)} />
          </div>
        </header>

        <main className="page-content">{children}</main>
      </div>

      <ConfirmModal
        open={confirmLogout}
        title="Log out?"
        message="You will need to sign in again to access your workspace."
        confirmLabel="Log out"
        danger
        onClose={() => setConfirmLogout(false)}
        onConfirm={() => {
          setConfirmLogout(false);
          signOut();
          navigate('/');
        }}
      />
    </div>
  );
}
