import { useEffect, useMemo, useState } from 'react';
import { Bell, Save, ShieldCheck, UserRound } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';

export default function SettingsPage({ onToast }) {
  const { user, updateUser } = useAuth();
  const [form, setForm] = useState({
    fullName: '',
    roleId: '',
    email: '',
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notificationPrefs, setNotificationPrefs] = useState({ new_assessment: true, deadline_reminder: true, result_published: true, teacher_feedback: true, submission_received: true });
  const [notificationSaving, setNotificationSaving] = useState(false);

  const roleLabel = useMemo(
    () => user?.role === 'teacher' ? 'Teacher ID' : 'Student ID',
    [user?.role]
  );

  useEffect(() => {
    api.get('/profile')
      .then(({ profile = {} }) => setForm({
        fullName: profile.full_name || '',
        roleId: user?.role === 'teacher' ? (profile.employee_id || '') : (profile.student_code || ''),
        email: user?.email || '',
        currentPassword: '',
        newPassword: '',
        confirmPassword: ''
      }))
      .catch(e => onToast(e.message))
      .finally(() => setLoading(false));
    api.get('/settings/notifications').then(({ preferences = {} }) => setNotificationPrefs({ new_assessment: !!preferences.new_assessment, deadline_reminder: !!preferences.deadline_reminder, result_published: !!preferences.result_published, teacher_feedback: !!preferences.teacher_feedback, submission_received: preferences.submission_received === undefined ? true : !!preferences.submission_received })).catch(e => onToast(e.message));
  }, [user?.email, user?.role]);

  const sensitiveChange = Boolean(form.newPassword || form.email.trim() !== (user?.email || '').trim());


  const saveNotificationPrefs = async () => {
    setNotificationSaving(true);
    try {
      const data = await api.put('/settings/notifications', notificationPrefs);
      setNotificationPrefs(data.preferences || notificationPrefs);
      onToast('Notification preferences updated.');
    } catch (e) { onToast(e.message); } finally { setNotificationSaving(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    if (form.newPassword && form.newPassword !== form.confirmPassword) {
      onToast('New password and confirmation do not match.');
      return;
    }
    if (form.newPassword && form.newPassword.length < 8) {
      onToast('New password must be at least 8 characters.');
      return;
    }
    if (sensitiveChange && !form.currentPassword) {
      onToast('Enter your current password to change email or password.');
      return;
    }

    setSaving(true);
    try {
      const data = await api.put('/profile', {
        fullName: form.fullName,
        roleId: form.roleId,
        email: form.email,
        currentPassword: form.currentPassword || undefined,
        newPassword: form.newPassword || undefined
      });
      if (data.token) sessionStorage.setItem('assesslyToken', data.token);
      updateUser(data.user);
      setForm(prev => ({ ...prev, email: data.user.email, currentPassword: '', newPassword: '', confirmPassword: '' }));
      onToast('Account settings updated successfully.');
    } catch (e) {
      onToast(e.message);
    } finally {
      setSaving(false);
    }
  };

  return <>
    <PageHeader
      eyebrow="Account"
      title="Settings"
      description="Update the account information used to identify you across Assessly."
    />

    <form className="glass-panel form-card account-settings-card" onSubmit={save}>
      <div className="account-settings-intro">
        <div className="account-settings-icon"><UserRound size={20} /></div>
        <div>
          <strong>Account details</strong>
          <span>Your name, {roleLabel.toLowerCase()}, email, and password are managed here.</span>
        </div>
      </div>

      <div className="two-inputs">
        <label>
          Full name
          <input className="input" value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} required />
        </label>
        <label>
          {roleLabel}
          <input className="input" value={form.roleId} onChange={e => setForm({ ...form, roleId: e.target.value })} placeholder={user?.role === 'teacher' ? 'EMP-001' : 'STU-001'} />
        </label>
      </div>

      <label>
        Email address
        <input className="input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required />
      </label>

      <div className="account-security-note">
        <ShieldCheck size={17} />
        <span>Changing your email or password requires your current password.</span>
      </div>

      <label>
        Current password
        <input className="input" type="password" value={form.currentPassword} onChange={e => setForm({ ...form, currentPassword: e.target.value })} placeholder={sensitiveChange ? 'Required for email/password changes' : 'Only needed for email/password changes'} />
      </label>

      <div className="two-inputs">
        <label>
          New password
          <input className="input" type="password" minLength="8" value={form.newPassword} onChange={e => setForm({ ...form, newPassword: e.target.value })} placeholder="Leave blank to keep current password" />
        </label>
        <label>
          Confirm new password
          <input className="input" type="password" minLength="8" value={form.confirmPassword} onChange={e => setForm({ ...form, confirmPassword: e.target.value })} placeholder="Repeat new password" />
        </label>
      </div>

      <button className="btn btn-primary" disabled={loading || saving}>
        <Save size={16} /> {saving ? 'Saving...' : 'Save changes'}
      </button>
    </form>

    <section className="glass-panel form-card account-settings-card">
      <div className="account-settings-intro">
        <div className="account-settings-icon"><Bell size={20} /></div>
        <div><strong>Notification preferences</strong><span>Choose which in-app notifications you want to receive.</span></div>
      </div>
      <div className="notification-preferences-grid">
        {[['new_assessment','New assessments'],['deadline_reminder','Deadline reminders'],['result_published','Results published'],['teacher_feedback','Teacher feedback'],['submission_received','Submission notifications']].map(([key,label]) => <label className="preference-toggle" key={key}><input type="checkbox" checked={!!notificationPrefs[key]} onChange={e => setNotificationPrefs(prev => ({ ...prev, [key]: e.target.checked }))} /><span>{label}</span></label>)}
      </div>
      <button type="button" className="btn btn-secondary" onClick={saveNotificationPrefs} disabled={notificationSaving}><Bell size={16} /> {notificationSaving ? 'Saving…' : 'Save notification settings'}</button>
    </section>
  </>;
}
