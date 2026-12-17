
import { useEffect, useState } from 'react';
import { Bell, CheckCheck, X } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import { api } from '../services/api';
import { formatDateTime } from '../utils/datetime';
import Loading from '../components/Loading';

function presentNotification(notification) {
  if (notification.type === 'class_archived') {
    return {
      ...notification,
      title: 'Class update',
      message:
        'A class update was recorded. Class history and assigned work remain available.',
    };
  }

  return notification;
}

export default function NotificationsPage({ onToast }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);

  const load = async () => {
    try {
      const data = await api.get('/notifications');
      setItems(
        Array.isArray(data?.notifications) ? data.notifications : [],
      );
    } catch (error) {
      onToast?.(error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    api.post('/notifications/read-all', {}).catch(() => {});
  }, []);

  const markAllRead = async () => {
    try {
      await api.post('/notifications/read-all', {});
      await load();
    } catch (error) {
      onToast?.(error.message);
    }
  };

  const openNotification = (notification) => {
    setSelected(presentNotification(notification));
  };

  return (
    <>
      <PageHeader
        eyebrow="Notifications"
        title="Notifications"
        actions={
          <button className="btn btn-secondary" onClick={markAllRead}>
            <CheckCheck size={16} />
            Mark all read
          </button>
        }
      />

      {loading ? (
        <Loading />
      ) : (
        <div className="glass-panel notification-list">
          {items.length ? (
            items.map((item) => (
              <div
                key={item.id}
                className={`notification-item ${
                  item.read_at ? '' : 'unread'
                }`}
                role="button"
                tabIndex={0}
                onClick={() => openNotification(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    openNotification(item);
                  }
                }}
                style={{ cursor: 'pointer' }}
              >
                <div className="notification-icon">
                  <Bell size={17} />
                </div>

                <div>
                  <strong>{item.title}</strong>
                </div>

                <time>{formatDateTime(item.created_at)}</time>
              </div>
            ))
          ) : (
            <div className="empty-inline">No notifications.</div>
          )}
        </div>
      )}

      {selected && (
        <div
          role="presentation"
          onClick={() => setSelected(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            padding: '20px',
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="notification-modal-title"
            onClick={(event) => event.stopPropagation()}
            className="glass-panel"
            style={{
              width: '100%',
              maxWidth: '480px',
              padding: '24px',
              position: 'relative',
            }}
          >
            <button
              type="button"
              className="icon-btn"
              aria-label="Close notification"
              onClick={() => setSelected(null)}
              style={{ position: 'absolute', right: '16px', top: '16px' }}
            >
              <X size={18} />
            </button>

            <h2 id="notification-modal-title" style={{ paddingRight: '32px' }}>
              {selected.title}
            </h2>

            <p style={{ marginTop: '18px', lineHeight: 1.7 }}>
              {selected.message}
            </p>

            <time
              style={{
                display: 'block',
                marginTop: '22px',
                opacity: 0.65,
                fontSize: '12px',
              }}
            >
              {formatDateTime(selected.created_at)}
            </time>
          </section>
        </div>
      )}
    </>
  );
}
