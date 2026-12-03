import { useEffect, useMemo, useRef, useState } from 'react';
import type { OfficeDesk } from '@gather/contracts';
import { containsTile, pixelToTile } from '@gather/world';
import { ApiError, type ApiClient } from '../../lib/api';

export const deskDisplay = {
  available: { text: 'Available', color: '#15534a' },
  yours: { text: 'Yours', color: '#184d94' },
  claimed: { text: 'Claimed', color: '#474251' },
} satisfies Record<OfficeDesk['status'], { text: string; color: string }>;

export function availableDeskAt(
  desks: readonly OfficeDesk[],
  position: { x: number; y: number } | undefined,
) {
  if (!position || desks.some((desk) => desk.status === 'yours')) return undefined;
  const tile = pixelToTile(position);
  return desks.find((desk) => desk.status === 'available' && containsTile(desk.claimArea, tile));
}

const emptyDesks: readonly OfficeDesk[] = [];
const claimErrors: Readonly<Record<string, string>> = {
  desk_claimed: 'This desk has already been claimed.',
  desk_already_claimed: 'Release your current desk before claiming another.',
  outside_desk_area: 'Walk into this desk area to claim it.',
  desk_unavailable: 'This desk is no longer available.',
  map_version_mismatch: 'The office layout changed. Reconnect to load the current desks.',
};

export function useDeskClaims(
  api: ApiClient,
  workspaceId: string,
  officeId: string,
  mapVersion: string | undefined,
  participationId: string | null,
  mapVisible: boolean,
) {
  const scope = useMemo(
    () => (mapVersion && participationId ? { api, workspaceId, officeId, mapVersion } : null),
    [api, workspaceId, officeId, mapVersion, participationId],
  );
  const [state, setState] = useState<{
    scope: typeof scope;
    desks: readonly OfficeDesk[];
    refreshFailed?: boolean;
  }>();
  const [action, setAction] = useState<{
    scope: typeof scope;
    pending: boolean;
    message: string;
  }>();
  const session = useRef<{
    scope: typeof scope;
    signal: AbortSignal;
    refresh: (supersede?: boolean) => Promise<void>;
    mutating: boolean;
    retry?: { target: string; key: string };
  } | null>(null);
  const visible = useRef(mapVisible);

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    let request = 0;
    let loading = false;
    const refresh = async (supersede = false) => {
      if (loading && !supersede) return;
      const sequence = ++request;
      loading = true;
      try {
        const result = await scope.api.officeDesks(
          scope.workspaceId,
          scope.officeId,
          scope.mapVersion,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          sequence !== request ||
          result.workspaceId !== scope.workspaceId ||
          result.officeId !== scope.officeId ||
          result.mapVersion !== scope.mapVersion
        )
          return;
        setState({ scope, desks: result.desks });
      } catch {
        if (controller.signal.aborted || sequence !== request) return;
        setState((previous) => ({
          scope,
          desks: previous?.scope === scope ? previous.desks : emptyDesks,
          refreshFailed: true,
        }));
      } finally {
        if (sequence === request) loading = false;
      }
    };
    session.current = { scope, signal: controller.signal, refresh, mutating: false };
    const refreshVisible = () => {
      if (visible.current && document.visibilityState === 'visible') void refresh();
    };
    void refresh();
    const interval = window.setInterval(refreshVisible, 5000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
      session.current = null;
    };
  }, [scope]);

  useEffect(() => {
    visible.current = mapVisible;
    if (mapVisible && document.visibilityState === 'visible') void session.current?.refresh();
  }, [mapVisible]);

  async function changeClaim(desk: OfficeDesk) {
    const current = session.current;
    if (
      !scope ||
      !current ||
      current.scope !== scope ||
      current.mutating ||
      desk.status === 'claimed'
    )
      return;
    const { workspaceId, officeId, mapVersion, api } = scope;
    const target = desk.status === 'yours' ? desk.claimId : desk.seatId;
    const key = current.retry?.target === target ? current.retry.key : crypto.randomUUID();
    current.mutating = true;
    setAction({ scope, pending: true, message: '' });
    let message: string;
    try {
      if (desk.status === 'available') {
        await api.claimOfficeDesk(
          workspaceId,
          officeId,
          mapVersion,
          desk.seatId,
          key,
          current.signal,
        );
        message = `${desk.label} is yours.`;
      } else {
        const result = await api.releaseOfficeDesk(
          workspaceId,
          officeId,
          mapVersion,
          desk.seatId,
          desk.claimId,
          key,
          current.signal,
        );
        message = result.released ? `${desk.label} released.` : 'This claim has already ended.';
      }
      delete current.retry;
    } catch (error) {
      if (error instanceof ApiError && error.status === null) current.retry = { target, key };
      else delete current.retry;
      message =
        (error instanceof ApiError && claimErrors[error.code]) ||
        'Could not update the desk. Try again.';
    }
    await current.refresh(true);
    current.mutating = false;
    if (!current.signal.aborted) setAction({ scope, pending: false, message });
  }

  return {
    desks: scope && state?.scope === scope ? state.desks : emptyDesks,
    refreshFailed: state?.scope === scope && state.refreshFailed,
    retryRefresh: () => void session.current?.refresh(),
    pending: action?.scope === scope && action.pending,
    message: action?.scope === scope ? action.message : '',
    changeClaim,
  };
}
