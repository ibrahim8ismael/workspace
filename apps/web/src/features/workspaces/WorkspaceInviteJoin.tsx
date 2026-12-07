import { useEffect, useRef, useState } from 'react';
import type { WorkspaceDto } from '@gather/contracts';
import { ApiError, type ApiClient } from '../../lib/api';
import { SubmissionKey } from '../../lib/idempotency';
import { messageForApi } from '../auth/messages';
import { AuthShell } from '../auth/AuthShell';

import { clearWorkspaceInvite, readWorkspaceInvite } from './workspace-invite-storage';

const unavailableMessage =
  'This invitation link is unavailable. Ask a workspace admin for a new link.';

type Props = {
  api: ApiClient;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onCancel: () => void;
  onJoined: (workspace: WorkspaceDto) => void;
  onUnauthorized: (notice?: string) => void;
};

function terminalFailure(caught: unknown) {
  return (
    caught instanceof ApiError &&
    (caught.code === 'invalid_invite_link' || caught.code === 'workspace_membership_revoked')
  );
}

export function WorkspaceInviteJoin({
  api,
  runMutation,
  onCancel,
  onJoined,
  onUnauthorized,
}: Props) {
  const [token] = useState(readWorkspaceInvite);
  const [workspaceName, setWorkspaceName] = useState('');
  const [loading, setLoading] = useState(Boolean(token));
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState(token ? '' : unavailableMessage);
  const [unavailable, setUnavailable] = useState(!token);
  const actionRequest = useRef<AbortController | null>(null);
  const submission = useRef(new SubmissionKey());
  const unauthorized = useRef(onUnauthorized);

  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void api
      .previewWorkspaceInviteLink(token, controller.signal)
      .then(({ workspaceName }) => {
        if (!controller.signal.aborted) setWorkspaceName(workspaceName);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (
          caught instanceof ApiError &&
          (caught.status === 401 || caught.code === 'csrf_rejected')
        ) {
          unauthorized.current('Sign in again to continue joining the workspace.');
          return;
        }
        if (terminalFailure(caught)) {
          clearWorkspaceInvite();
          setUnavailable(true);
        }
        setError(messageForApi(caught));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, previewAttempt, token]);

  useEffect(() => () => actionRequest.current?.abort(), []);

  async function join() {
    if (!workspaceName || !token || unavailable || actionRequest.current) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    const key = submission.current.forPayload(token);
    setError('');
    setJoining(true);
    try {
      const { workspace } = await runMutation(() =>
        api.acceptWorkspaceInviteLink(token, key, controller.signal),
      );
      if (controller.signal.aborted) return;
      clearWorkspaceInvite();
      onJoined(workspace);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (
        caught instanceof ApiError &&
        (caught.status === 401 || caught.code === 'csrf_rejected')
      ) {
        unauthorized.current('Sign in again to continue joining the workspace.');
        return;
      }
      if (terminalFailure(caught)) {
        clearWorkspaceInvite();
        setUnavailable(true);
        setWorkspaceName('');
      }
      setError(messageForApi(caught));
    } finally {
      actionRequest.current = null;
      if (!controller.signal.aborted) setJoining(false);
    }
  }

  return (
    <AuthShell>
      <section id="main-content" className="dashboard-body">
        <div className="dashboard-empty">
          <h1 tabIndex={-1}>{workspaceName ? `Join ${workspaceName}` : 'Join a workspace'}</h1>
          {loading && <p role="status">Checking invitation…</p>}
          {workspaceName && <p>Confirm to join this workspace with your signed-in account.</p>}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="company-overview-actions">
            <button
              className="dashboard-secondary"
              type="button"
              disabled={joining}
              onClick={() => {
                clearWorkspaceInvite();
                onCancel();
              }}
            >
              Back to companies
            </button>
            {workspaceName && (
              <button
                className="dashboard-create"
                type="button"
                disabled={joining}
                onClick={() => void join()}
              >
                {joining ? 'Joining…' : 'Join workspace'}
              </button>
            )}
            {!workspaceName && !loading && !unavailable && (
              <button
                className="dashboard-create"
                type="button"
                onClick={() => {
                  setError('');
                  setLoading(true);
                  setPreviewAttempt((attempt) => attempt + 1);
                }}
              >
                Retry invitation
              </button>
            )}
          </div>
        </div>
      </section>
    </AuthShell>
  );
}
