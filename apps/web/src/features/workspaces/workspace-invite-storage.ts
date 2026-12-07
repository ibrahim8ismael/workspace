import { workspaceInviteTokenSchema } from '@gather/contracts';

const storageKey = 'gather.pendingWorkspaceInvite';
let pendingToken: string | undefined;

export function clearWorkspaceInvite() {
  pendingToken = undefined;
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // A storage-restricted tab can still complete this flow in memory.
  }
}

export function captureWorkspaceInvite(fragment: string) {
  clearWorkspaceInvite();
  const token = workspaceInviteTokenSchema.safeParse(
    new URLSearchParams(fragment.slice(1)).get('token'),
  );
  if (!token.success) return;
  pendingToken = token.data;
  try {
    sessionStorage.setItem(storageKey, token.data);
  } catch {
    // Keep the token in memory until the tab is reloaded.
  }
}

export function readWorkspaceInvite() {
  if (pendingToken) return pendingToken;
  try {
    return workspaceInviteTokenSchema.safeParse(sessionStorage.getItem(storageKey)).data;
  } catch {
    return undefined;
  }
}
