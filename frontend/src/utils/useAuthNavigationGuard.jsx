import { useCallback, useEffect, useRef, useState } from 'react';
import ConfirmModal from '../components/ConfirmModal';
import { registerNavigationGuard } from './router';

export default function useAuthNavigationGuard(isDirty, { otpPending = false, passwordReset = false } = {}) {
  const dirtyRef = useRef(Boolean(isDirty));
  const pendingRef = useRef(null);
  const [pending, setPending] = useState(null);
  dirtyRef.current = Boolean(isDirty);

  const onBlock = useCallback((action, details) => {
    // Keep the first requested destination while the dialog is open.
    if (pendingRef.current) return;
    const next = { action, details };
    pendingRef.current = next;
    setPending(next);
  }, []);

  useEffect(() => registerNavigationGuard({
    isDirty: () => dirtyRef.current,
    onBlock,
  }), [onBlock]);

  const clear = useCallback(() => {
    dirtyRef.current = false;
  }, []);
  const stay = useCallback(() => {
    pendingRef.current = null;
    setPending(null);
  }, []);
  const leave = useCallback(() => {
    const next = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    next?.action();
  }, []);

  const message = otpPending
    ? 'Your email is not verified yet. You can leave and resume verification later; your pending account will remain available.'
    : passwordReset
      ? 'You have unsaved password reset information. If you leave now, those entries will be lost.'
      : 'You have unsaved information on this form. If you leave now, those entries will be lost.';

  const confirmation = <ConfirmModal
    open={Boolean(pending)}
    title="Leave this page?"
    message={message}
    cancelLabel="Stay Here"
    confirmLabel="Leave Page"
    onClose={stay}
    onConfirm={leave}
  />;

  return { clear, confirmation };
}
