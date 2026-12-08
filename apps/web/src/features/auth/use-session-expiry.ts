import { useEffect, useRef } from 'react';
import type { SessionDto } from '../../lib/api';
import { effectiveSessionDeadline } from './session-clock';

/** Recheck the server at expiry because another tab may have renewed the session. */
export function useSessionExpiry(session: SessionDto | null, onExpire: () => void) {
  const deadline = effectiveSessionDeadline(session);
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);
  useEffect(() => {
    if (deadline === null) return;
    let nextCheckAt = deadline;
    const update = () => {
      const now = Date.now();
      if (now < nextCheckAt) return;
      nextCheckAt = now + 15_000;
      onExpireRef.current();
    };
    update();
    const timer = window.setInterval(update, 1000);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [deadline]);
}
