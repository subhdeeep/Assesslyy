import { useEffect, useState } from 'react';
import { Bell, Save, ShieldCheck, UserRound } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import './SettingsPage.css';

const notificationOptions = [
  ['new_assessment', 'New assessments'],
  ['deadline_reminder', 'Deadline reminders'],
  ['result_published', 'Results published'],
  ['teacher_feedback', 'Teacher feedback'],
  ['submission_received', 'Submission notifications'],
];

export default function SettingsPage({ onToast }) {
  const { user, updateUser } = useAuth();

  const [form, setForm] = useState({
    fullName: '',
    roleId: '',
    email: '',
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notificationSaving, setNotificationSaving] = useState(false);

  const [notificationPrefs, setNotificationPrefs] = useState({
    new_assessment: true,
    deadline_reminder: true,
    result_published: true,
    teacher_feedback: true,
    submission_received: true,
  });

  const roleLabel = user?.role === 'teacher' ? 'Teacher ID' : 'Student ID';

  const sensitiveChange = Boolean(form.newPassword) || form.email.trim() !== (user?.email || '').trim();

  const updateField = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  useEffect(() => {
    api
      .get('/profile')
      .then(({ profile = {} }) => {
        setForm({
          fullName: profile.full_name || '',
          roleId: user?.role === 'teacher' ? profile.employee_id || '' : profile.student_code || '',
          email: user?.email || '',
          currentPassword: '',
          newPassword: '',
          confirmPassword: '',
        });
      })
      .catch((e) => onToast(e.message))
      .finally(() => setLoading(false));

    api
      .get('/settings/notifications')
      .then(({ preferences = {} }) => {
        setNotificationPrefs({
          new_assessment: !!preferences.new_assessment,
          deadline_reminder: !!preferences.deadline_reminder,
          result_published: !!preferences.result_published,
          teacher_feedback: !!preferences.teacher_feedback,
          submission_received:
            preferences.submission_received === undefined ? true : !!preferences.submission_received,
        });
      })
      .catch((e) => onToast(e.message));
  }, [user?.email, user?.role]);

  const save = async (e) => {
    e.preventDefault();

    if (form.newPassword && form.newPassword !== form.confirmPassword) {
      return onToast('New password and confirmation do not match.');
    }

    if (form.newPassword && form.newPassword.length < 8) {
      return onToast('New password must be at least 8 characters.');
    }

    if (sensitiveChange && !form.currentPassword) {
      return onToast('Enter your current password to continue.');
    }

    setSaving(true);

    try {
      const data = await api.put('/profile', {
        fullName: form.fullName,
        roleId: form.roleId,
        email: form.email,
        currentPassword: form.currentPassword || undefined,
        newPassword: form.newPassword || undefined,
      });

      if (data.token) {
        sessionStorage.setItem('assesslyToken', data.token);
      }

      updateUser(data.user);

      setForm((prev) => ({
        ...prev,
        email: data.user.email,
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      }));

      onToast('Account settings updated successfully.');
    } catch (e) {
      onToast(e.message);
    } finally {
      setSaving(false);
    }
  };

  const saveNotificationPrefs = async () => {
    setNotificationSaving(true);

    try {
      const data = await api.put('/settings/notifications', notificationPrefs);
      setNotificationPrefs(data.preferences || notificationPrefs);
      onToast('Notification preferences updated.');
    } catch (e) {
      onToast(e.message);
    } finally {
      setNotificationSaving(false);
    }
  };

  return (
    <div className="settings-page">
      <PageHeader
        eyebrow="Account"
        title="Settings"
        description="Manage your account and notification preferences."
      />

      <div className="settings-content">
        {/* Account details */}
        <form className="settings-card" onSubmit={save}>
          <div className="settings-heading">
            <div className="settings-icon">
              <UserRound size={21} />
            </div>
            <div>
              <h2>Account details</h2>
              <p>Manage your personal information.</p>
            </div>
          </div>

          <div className="settings-fields">
            <label className="settings-field">
              <span>Full name</span>
              <input
                value={form.fullName}
                onChange={(e) => updateField('fullName', e.target.value)}
                placeholder="Enter your name"
                required
              />
            </label>

            <label className="settings-field">
              <span>{roleLabel}</span>
              <input
                value={form.roleId}
                onChange={(e) => updateField('roleId', e.target.value)}
                placeholder={user?.role === 'teacher' ? 'EMP-001' : 'STU-001'}
              />
            </label>

            <label className="settings-field settings-full-width">
              <span>Email address</span>
              <input
                type="email"
                value={form.email}
                onChange={(e) => updateField('email', e.target.value)}
                placeholder="Enter your email"
                required
              />
            </label>
          </div>

          <div className="settings-divider" />

          <div className="settings-heading settings-security-heading">
            <div className="settings-icon">
              <ShieldCheck size={21} />
            </div>
            <div>
              <h2>Password & security</h2>
              <p>Leave password fields empty if you do not want to change it.</p>
            </div>
          </div>

          {sensitiveChange && (
            <label className="settings-field settings-full-width">
              <span>Current password</span>
              <input
                type="password"
                autoComplete="current-password"
                value={form.currentPassword}
                onChange={(e) => updateField('currentPassword', e.target.value)}
                placeholder="Enter your current password"
                required
              />
            </label>
          )}

          <div className="settings-fields">
            <label className="settings-field">
              <span>New password</span>
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={form.newPassword}
                onChange={(e) => updateField('newPassword', e.target.value)}
                placeholder="At least 8 characters"
              />
            </label>

            <label className="settings-field">
              <span>Confirm password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={form.confirmPassword}
                onChange={(e) => updateField('confirmPassword', e.target.value)}
                placeholder="Repeat new password"
              />
            </label>
          </div>

          <div className="settings-actions">
            <button type="submit" className="settings-button settings-primary" disabled={loading || saving}>
              <Save size={16} />
              {loading ? 'Loading...' : saving ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </form>

        {/* Notification preferences */}
        <section className="settings-card">
          <div className="settings-heading">
            <div className="settings-icon">
              <Bell size={21} />
            </div>
            <div>
              <h2>Notification preferences</h2>
              <p>Choose which notifications you want to receive.</p>
            </div>
          </div>

          <div className="settings-preferences">
            {notificationOptions.map(([key, label]) => (
              <label className="settings-preference" key={key}>
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={!!notificationPrefs[key]}
                  onChange={(e) =>
                    setNotificationPrefs((prev) => ({
                      ...prev,
                      [key]: e.target.checked,
                    }))
                  }
                />
              </label>
            ))}
          </div>

          <div className="settings-actions">
            <button
              type="button"
              className="settings-button settings-secondary"
              onClick={saveNotificationPrefs}
              disabled={notificationSaving}
            >
              <Save size={16} />
              {notificationSaving ? 'Saving...' : 'Save preferences'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
