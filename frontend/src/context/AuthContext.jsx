import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
const AuthContext = createContext(null);
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ACTIVITY_SYNC_MS = 10 * 1000;
const LAST_ACTIVITY_KEY = 'assesslyLastActivity';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null),
    [loading, setLoading] = useState(true),
    [subscription, setSubscription] = useState(null),
    [subscriptionLoading, setSubscriptionLoading] = useState(false);
  const lastActivityRef = useRef(Date.now());
  const signOutRef = useRef(() => {});

  const clearSession = () => {
    sessionStorage.removeItem('assesslyToken');
    sessionStorage.removeItem('assesslyUser');
    sessionStorage.removeItem(LAST_ACTIVITY_KEY);
    sessionStorage.removeItem('assessly.ai-selected-file-id');
    setUser(null);
    setSubscription(null);
  };
  signOutRef.current = clearSession;

  const refreshSubscription = async () => {
    if (!user) {
      setSubscription(null);
      return null;
    }
    setSubscriptionLoading(true);
    try {
      const data = await api.get('/subscriptions/me');
      setSubscription(data);
      return data;
    } finally {
      setSubscriptionLoading(false);
    }
  };

  useEffect(() => {
    // Authentication is intentionally session-scoped. Legacy persistent tokens are ignored and removed.
    localStorage.removeItem('assesslyToken');
    localStorage.removeItem('assesslyUser');
    localStorage.removeItem(LAST_ACTIVITY_KEY);
    const token = sessionStorage.getItem('assesslyToken');
    if (!token) {
      sessionStorage.removeItem('assessly.ai-selected-file-id');
      setLoading(false);
      return;
    }
    api
      .get('/auth/me')
      .then((d) => setUser(d.user))
      .catch(() => clearSession())
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!user) {
      setSubscription(null);
      return undefined;
    }
    // Premium/subscription checks are intentionally disabled during the current free testing phase.
    setSubscription({ plan: 'free', premium: false, unlimited: true });
    return undefined;
  }, [user?.id]);

  useEffect(() => {
    if (!user) return undefined;
    const markActivity = () => {
      const now = Date.now();
      lastActivityRef.current = now;
      sessionStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    };
    const initial = Number(sessionStorage.getItem(LAST_ACTIVITY_KEY));
    lastActivityRef.current = Number.isFinite(initial) && initial > 0 ? initial : Date.now();
    sessionStorage.setItem(LAST_ACTIVITY_KEY, String(lastActivityRef.current));

    let lastWritten = lastActivityRef.current;
    const onActivity = () => {
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastWritten >= ACTIVITY_SYNC_MS) {
        lastWritten = now;
        sessionStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      }
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
    events.forEach((event) => window.addEventListener(event, onActivity, { passive: true }));

    const timer = setInterval(() => {
      const sharedLast = Number(sessionStorage.getItem(LAST_ACTIVITY_KEY));
      const last =
        Number.isFinite(sharedLast) && sharedLast > 0
          ? Math.max(lastActivityRef.current, sharedLast)
          : lastActivityRef.current;
      lastActivityRef.current = last;
      if (Date.now() - last >= IDLE_TIMEOUT_MS) {
        clearSession();
        window.dispatchEvent(new Event('assessly:session-timeout'));
      }
    }, 1000);

    return () => {
      events.forEach((event) => window.removeEventListener(event, onActivity));
      clearInterval(timer);
    };
  }, [user]);

  const signIn = async (payload) => {
    const data = await api.post('/auth/signin', payload);
    sessionStorage.removeItem('assessly.ai-selected-file-id');
    sessionStorage.setItem('assesslyToken', data.token);
    sessionStorage.setItem('assesslyUser', JSON.stringify(data.user));
    sessionStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    setUser(data.user);
    return data;
  };
  const signUp = async (payload) => api.post('/auth/signup', payload);
  const completeVerification = async (payload) => {
    const data = await api.post('/auth/verify-email', payload);
    sessionStorage.removeItem('assessly.ai-selected-file-id');
    sessionStorage.setItem('assesslyToken', data.token);
    sessionStorage.setItem('assesslyUser', JSON.stringify(data.user));
    sessionStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    setUser(data.user);
    return data;
  };
  const signOut = () => clearSession();
  const updateUser = (next) => {
    setUser(next);
    sessionStorage.setItem('assesslyUser', JSON.stringify(next));
  };
  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        subscription,
        subscriptionLoading,
        refreshSubscription,
        signIn,
        signUp,
        completeVerification,
        signOut,
        updateUser,
        idleTimeoutMinutes: 15,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
export function useAuth() {
  return useContext(AuthContext);
}
