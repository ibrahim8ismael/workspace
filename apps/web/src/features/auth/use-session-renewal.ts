import { useEffect, useEffectEvent } from 'react';
import type { SessionDto } from '../../lib/api';
import { effectiveSessionDeadline } from './session-clock';

const renewalWindowMs = 55 * 60_000;
const retryIntervalMs = 15_000;
const activityEvents = ['pointerdown', 'keydown', 'input', 'wheel'] as const;

export function useSessionRenewal(
  session: SessionDto | null,
  officeConnected: boolean,
  renew: (id: string, signal: AbortSignal) => Promise<boolean>,
) {
  const sessionId = session?.id;
  const canRenew = useEffectEvent((lastActivity: number, now: number) => {
    const deadline = effectiveSessionDeadline(session);
    return (
      session !== null &&
      (officeConnected || now - lastActivity < 5 * 60_000) &&
      deadline !== null &&
      deadline > now &&
      deadline - now <= renewalWindowMs &&
      Date.parse(session.idleExpiresAt) < Date.parse(session.absoluteExpiresAt)
    );
  });
  const extend = useEffectEvent(renew);

  useEffect(() => {
    const id = sessionId;
    if (!id) return;
    const controller = new AbortController();
    let lastActivity = -Infinity;
    let pending = false;
    let lastAttempt = -Infinity;
    const check = () => {
      const now = Date.now();
      if (pending || now - lastAttempt < retryIntervalMs || !canRenew(lastActivity, now)) return;
      pending = true;
      lastAttempt = now;
      void extend(id, controller.signal)
        .then((renewed) => {
          if (renewed && lastActivity <= now) lastActivity = -Infinity;
        })
        .finally(() => {
          pending = false;
        });
    };
    function recordActivity(event: Event) {
      if (!event.isTrusted) return;
      lastActivity = Date.now();
      check();
    }
    for (const event of activityEvents) {
      window.addEventListener(event, recordActivity, { capture: true, passive: true });
    }
    window.addEventListener('online', check);
    const timer = window.setInterval(check, retryIntervalMs);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', check);
      for (const event of activityEvents) window.removeEventListener(event, recordActivity, true);
    };
  }, [sessionId]);
}
