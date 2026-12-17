
import { Bell, CheckCheck, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import { formatDateTime } from '../utils/datetime';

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

export default function NotificationBell() {
  const [count, setCount] = useState(0);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [error, setError] = useState('');
  const panelRef = useRef(null);

  const refreshCount = async () => {
    try {
      const data = await api.get('/notifications/unread-count');
      setCount(Number(data?.count || 0));
    } catch {
      // Keep the previous count if the request fails.
    }
  };

  const loadNotifications = async () => {
    setLoading(true);
    setError('');

    try {
      const data = await api.get('/notifications');
      setItems(
        Array.isArray(data?.notifications) ? data.notifications : [],
      );
    } catch (err) {
      setError(err.message || 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshCount();

    const timer = setInterval(refreshCount, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;

    const handleOutsideClick = (event) => {
      if (!panelRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleEscape = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('pointerdown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const togglePanel = async () => {
    const next = !open;
    setOpen(next);

    if (next) {
      await loadNotifications();
    }
  };

  const toggleNotification = async (item) => {
    setExpandedId((current) =>
      current === item.id ? null : item.id,
    );

    if (!item.read_at) {
      try {
        await api.patch(`/notifications/${item.id}/read`, {});

        setItems((current) =>
          current.map((notification) =>
            notification.id === item.id
              ? { ...notification, read_at: new Date().toISOString() }
              : notification,
          ),
        );

        refreshCount();
      } catch (err) {
        setError(err.message || 'Unable to update notification.');
      }
    }
  };

  const deleteNotification = async (id) => {
    try {
      setError('');
      await api.delete(`/notifications/${id}`);

      setItems((current) =>
        current.filter((notification) => notification.id !== id),
      );

      setExpandedId((current) => (current === id ? null : current));
      refreshCount();
    } catch (err) {
      setError(err.message || 'Unable to delete notification.');
    }
  };

  const markAllRead = async () => {
    try {
      setError('');
      await api.post('/notifications/read-all', {});

      setItems((current) =>
        current.map((item) => ({
          ...item,
          read_at: item.read_at || new Date().toISOString(),
        })),
      );

      setCount(0);
    } catch (err) {
      setError(err.message || 'Unable to mark notifications as read.');
    }
  };

  return (
    <div ref={panelRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className={
          count
            ? 'icon-btn has-dot notification-bell'
            : 'icon-btn notification-bell'
        }
        onClick={togglePanel}
        title="Notifications"
        aria-label="Notifications"
        aria-expanded={open}
      >
        <Bell size={17} />
      </button>

      {open && (
        <div
          className="glass-panel"
          style={{
            position: 'absolute',
            top: 'calc(100% + 12px)',
            right: 0,
            width: 'min(410px, calc(100vw - 28px))',
            maxHeight: 'min(70vh, 560px)',
            overflowY: 'auto',
            zIndex: 1200,
            padding: 0,
            boxShadow: '0 18px 55px rgba(0,0,0,0.25)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '16px',
              borderBottom: '1px solid var(--border-color, rgba(128,128,128,0.2))',
              position: 'sticky',
              top: 0,
              zIndex: 1,
              background: 'var(--panel-bg, var(--surface, transparent))',
            }}
          >
            <strong>Notifications</strong>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="icon-btn"
                title="Mark all as read"
                aria-label="Mark all as read"
                onClick={markAllRead}
              >
                <CheckCheck size={17} />
              </button>

              <button
                type="button"
                className="icon-btn"
                title="Close"
                aria-label="Close notifications"
                onClick={() => setOpen(false)}
              >
                <X size={17} />
              </button>
            </div>
          </div>

          {error && (
            <p style={{ padding: '12px 16px', color: 'var(--danger, #dc4444)' }}>
              {error}
            </p>
          )}

          {loading ? (
            <p style={{ padding: 20, textAlign: 'center' }}>Loading...</p>
          ) : items.length === 0 ? (
            <p style={{ padding: 24, textAlign: 'center', opacity: 0.7 }}>
              No notifications.
            </p>
          ) : (
            items.map((original) => {
              const item = presentNotification(original);
              const expanded = expandedId === item.id;

              return (
                <div
                  key={item.id}
                  style={{
                    padding: '14px 16px',
                    borderBottom:
                      '1px solid var(--border-color, rgba(128,128,128,0.15))',
                    background: item.read_at
                      ? 'transparent'
                      : 'rgba(100,120,255,0.06)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 12,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleNotification(original)}
                      aria-expanded={expanded}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        textAlign: 'left',
                        background: 'transparent',
                        color: 'inherit',
                        border: 0,
                        padding: 0,
                        cursor: 'pointer',
                      }}
                    >
                      <strong style={{ fontSize: 14 }}>
                        {item.title}
                        {!item.read_at && (
                          <span
                            style={{
                              display: 'inline-block',
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              background: '#e05252',
                              marginLeft: 8,
                              verticalAlign: 'middle',
                            }}
                          />
                        )}
                      </strong>

                      <time style={{ fontSize: 11, opacity: 0.65 }}>
                        {formatDateTime(item.created_at)}
                      </time>
                    </button>

                    <button
                      type="button"
                      className="icon-btn"
                      title="Delete notification"
                      aria-label="Delete notification"
                      onClick={() => deleteNotification(item.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>

                  {expanded && (
                    <p
                      style={{
                        margin: '12px 0 0',
                        fontSize: 13,
                        lineHeight: 1.65,
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {item.message}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
