import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../lib/api';
import { ApiError } from '../../lib/api';
import { SubmissionKey } from '../../lib/idempotency';
import { messageForApi } from '../auth/messages';

type Props = {
  api: ApiClient;
  workspaceId: string;
  mutationPending: boolean;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onUnauthorized: () => void;
  onMemberRestored?: (() => void) | undefined;
};

type Member = { userId: string; displayName: string };

export function RemovedWorkspaceMembers({
  api,
  workspaceId,
  mutationPending,
  runMutation,
  onUnauthorized,
  onMemberRestored,
}: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [next, setNext] = useState<string>();
  const [page, setPage] = useState<{ after?: string }>({});
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string>();
  const [confirm, setConfirm] = useState<Member>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const unauthorized = useRef(onUnauthorized);
  const request = useRef<AbortController | null>(null);
  const submission = useRef(new SubmissionKey());

  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .removedWorkspaceMembers(workspaceId, page.after, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setMembers((current) => (page.after ? [...current, ...result.members] : result.members));
        setNext(result.next);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof ApiError && caught.status === 401) unauthorized.current();
        else setError(messageForApi(caught));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, page, workspaceId]);

  useEffect(() => () => request.current?.abort(), []);

  async function restore(member: Member) {
    if (request.current || mutationPending) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(member.userId);
    setStatus('');
    setError('');
    const key = submission.current.forPayload(member.userId);
    try {
      await runMutation(() =>
        api.restoreWorkspaceMember(workspaceId, member.userId, key, controller.signal),
      );
      if (controller.signal.aborted) return;
      submission.current.clear();
      setMembers((rows) => rows.filter(({ userId }) => userId !== member.userId));
      setConfirm(undefined);
      setStatus(`${member.displayName} can access the workspace again.`);
      onMemberRestored?.();
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof ApiError && (caught.status === 401 || caught.code === 'csrf_rejected'))
        unauthorized.current();
      else setError(messageForApi(caught));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(undefined);
    }
  }

  return (
    <div className="invitation-empty">
      <h3>Removed members</h3>
      {loading && <p role="status">Loading removed members…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !members.length && <p>No members to restore on this page.</p>}
      {!!members.length && (
        <ul className="invitation-list" aria-label="Removed workspace members">
          {members.map((member) => (
            <li className="invitation-row" key={member.userId}>
              <span>{member.displayName}</span>{' '}
              <button
                className="dashboard-secondary"
                type="button"
                disabled={mutationPending || !!pending}
                onClick={() => setConfirm(member)}
                aria-label={`Restore access for ${member.displayName}`}
              >
                Restore access
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <div>
          <p>Restore access for {confirm.displayName} as a member?</p>
          <button
            className="dashboard-secondary"
            type="button"
            disabled={!!pending}
            onClick={() => setConfirm(undefined)}
          >
            Cancel
          </button>{' '}
          <button
            className="dashboard-create"
            type="button"
            disabled={mutationPending || !!pending}
            onClick={() => void restore(confirm)}
          >
            Confirm restore
          </button>
        </div>
      )}
      {next && (
        <button
          className="dashboard-secondary"
          type="button"
          disabled={loading}
          onClick={() => {
            setError('');
            setLoading(true);
            setPage({ after: next });
          }}
        >
          Load more
        </button>
      )}
    </div>
  );
}
