import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';

export type OfficePanel =
  'messages' | 'activity' | 'profile' | 'security' | 'workspace' | 'invitations';
export type AccountSettingsTab = Extract<OfficePanel, 'profile' | 'security'>;

export function useOfficePanel(canManageWorkspace: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const closing = useRef(false);
  useLayoutEffect(() => {
    closing.current = false;
  }, [location.key]);
  const params = new URLSearchParams(location.search);
  const requested = params.get('panel');
  let panel: OfficePanel | null = null;

  switch (requested) {
    case 'messages':
    case 'activity':
    case 'profile':
    case 'security':
      panel = requested;
      break;
    case 'workspace':
    case 'invitations':
      panel = canManageWorkspace ? requested : 'profile';
      break;
  }

  function showPanel(next: OfficePanel) {
    params.set('panel', next);
    navigate(
      { pathname: location.pathname, search: params.toString() },
      {
        replace: Boolean(panel),
        state: panel ? location.state : { officePanel: true },
      },
    );
  }

  function closePanel() {
    if (closing.current) return;
    closing.current = true;
    if (location.state?.officePanel) {
      navigate(-1);
    } else {
      params.delete('panel');
      navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    }
  }

  return { panel, showPanel, closePanel };
}
