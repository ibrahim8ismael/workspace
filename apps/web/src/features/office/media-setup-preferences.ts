import { useCallback, useEffect, useMemo, useState } from 'react';

export type MediaInput = 'microphone' | 'camera';

function setupKey(accountId: string, input: MediaInput) {
  return `gather-space:media-setup:v1:${encodeURIComponent(accountId)}:${input}`;
}

function hasSetup(accountId: string, input: MediaInput) {
  try {
    return window.localStorage.getItem(setupKey(accountId, input)) === 'complete';
  } catch {
    return false;
  }
}

async function browserPermission(input: MediaInput) {
  try {
    return await navigator.permissions?.query({ name: input as PermissionName });
  } catch {
    return undefined;
  }
}

export async function currentMediaPermission(input: MediaInput) {
  return (await browserPermission(input))?.state;
}

export function useMediaSetup(accountId: string, input: MediaInput, onPermissionLost: () => void) {
  const [rememberedAccount, setRememberedAccount] = useState<string | null>(null);
  const [state, setState] = useState<PermissionState>();
  const saved = useMemo(() => hasSetup(accountId, input), [accountId, input]);
  const remembered = rememberedAccount === accountId || saved;

  useEffect(() => {
    let disposed = false;
    let permission: PermissionStatus | undefined;
    let previous: PermissionState | undefined;
    const update = () => {
      const next = permission?.state;
      setState(next);
      if (previous === 'granted' && next !== 'granted') onPermissionLost();
      previous = next;
    };
    void browserPermission(input).then((result) => {
      if (disposed) return;
      permission = result;
      update();
      permission?.addEventListener('change', update);
    });
    return () => {
      disposed = true;
      permission?.removeEventListener('change', update);
    };
  }, [input, onPermissionLost]);

  const remember = useCallback(() => {
    setRememberedAccount(accountId);
    try {
      window.localStorage.setItem(setupKey(accountId, input), 'complete');
    } catch {
      // Capture remains available when browser storage is blocked.
    }
  }, [accountId, input]);

  const message =
    state === 'denied'
      ? `Allow ${input} access in your browser settings, then try again.`
      : state === 'prompt' && remembered
        ? `Browser ${input} access is needed again. Turn it on to retry.`
        : state === 'granted' && remembered
          ? `Your ${input} setup is saved. Turn it on when you’re ready.`
          : '';

  return { remember, remembered, message };
}
