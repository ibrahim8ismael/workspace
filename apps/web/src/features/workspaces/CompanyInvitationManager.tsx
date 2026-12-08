import { useEffect, useRef, useState } from 'react';
import { Copy, Link2 } from 'lucide-react';
import type { WorkspaceInviteLink } from '@gather/contracts';
import { ApiClient, ApiError, type OfficeWorkspaceDetail } from '../../lib/api';
import { SubmissionKey } from '../../lib/idempotency';
import { messageForApi } from '../auth/messages';
import { RemovedWorkspaceMembers } from './RemovedWorkspaceMembers';

type Props = {
  api: ApiClient;
  company: OfficeWorkspaceDetail;
  mutationPending: boolean;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onUnauthorized: (notice?: string) => void;
  onMemberRestored?: () => void;
};

type LinkAction = 'issue' | 'disable';

export function CompanyInvitationManager({
  api,
  company,
  mutationPending,
  runMutation,
  onUnauthorized,
  onMemberRestored,
}: Props) {
  const [link, setLink] = useState<WorkspaceInviteLink>();
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState<LinkAction>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [showRemovedMembers, setShowRemovedMembers] = useState(false);
  const actionRequest = useRef<AbortController | null>(null);
  const submission = useRef(new SubmissionKey());
  const linkInput = useRef<HTMLInputElement>(null);
  const unauthorized = useRef(onUnauthorized);

  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .workspaceInviteLink(company.id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setLink(result);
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
  }, [api, company.id, refresh]);

  useEffect(() => () => actionRequest.current?.abort(), []);

  useEffect(() => {
    if (link?.status !== 'active') return;
    const timer = setTimeout(
      () => {
        setLink({ status: 'expired', generation: link.generation });
        setConfirm(undefined);
        setStatus('');
      },
      Math.max(0, Date.parse(link.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [link]);

  function reloadLink() {
    setLoading(true);
    setLink(undefined);
    setError('');
    setStatus('');
    setConfirm(undefined);
    setRefresh((current) => current + 1);
  }

  async function changeLink(action: LinkAction) {
    if (!link || actionRequest.current || mutationPending) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    const expectedGeneration = link.generation;
    const key = submission.current.forPayload({ expectedGeneration, action });
    setWorking(true);
    setError('');
    setStatus('');
    try {
      const result = await runMutation(() =>
        api.changeWorkspaceInviteLink(
          company.id,
          expectedGeneration,
          action,
          key,
          controller.signal,
        ),
      );
      if (controller.signal.aborted) return;
      submission.current.clear();
      setLink(result);
      setConfirm(undefined);
      setStatus(
        result.status === 'active'
          ? 'Invitation link is ready to share.'
          : 'Invitation link disabled.',
      );
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof ApiError) {
        if (!caught.outcomeUnknown) submission.current.clear();
        if (caught.status === 401 || caught.code === 'csrf_rejected') unauthorized.current();
        if (
          caught.code === 'invite_link_changed' ||
          caught.status === 403 ||
          caught.outcomeUnknown
        ) {
          setLink(undefined);
          setConfirm(undefined);
        }
      }
      setError(messageForApi(caught));
    } finally {
      actionRequest.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  async function copyLink() {
    if (link?.status !== 'active' || Date.parse(link.expiresAt) <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setError('');
      setStatus('Invitation link copied.');
    } catch {
      linkInput.current?.select();
      setError('Copy the selected link to share it.');
    }
  }

  const busy = working || loading || mutationPending;

  return (
    <section
      className="dashboard-info-panel invitation-manager"
      aria-labelledby="invitations-title"
    >
      <div className="panel-heading">
        <div>
          <h2 id="invitations-title">Workspace invitation link</h2>
          <p>Share one link to invite people to {company.name} as members.</p>
        </div>
        <button
          type="button"
          className="dashboard-secondary invitation-refresh"
          disabled={busy}
          onClick={reloadLink}
        >
          Refresh
        </button>
      </div>
      {status && (
        <p className="account-message" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {loading && <p role="status">Loading invitation link…</p>}
      {link?.status === 'active' && (
        <div className="dashboard-company-form invitation-create-form">
          <label className="dashboard-label">
            Invitation link
            <input
              ref={linkInput}
              readOnly
              value={link.url}
              onFocus={(event) => event.target.select()}
            />
          </label>
          <p className="invitation-help">
            Anyone who receives the link can join with a verified account while space is available.{' '}
            Expires {new Date(link.expiresAt).toLocaleString()}.
          </p>
          <div className="company-overview-actions">
            <button
              className="dashboard-create"
              type="button"
              disabled={busy}
              onClick={() => void copyLink()}
            >
              <Copy size={16} aria-hidden="true" /> Copy link
            </button>
            <button
              className="dashboard-secondary"
              type="button"
              disabled={busy}
              onClick={() => setConfirm('issue')}
            >
              Replace link
            </button>
            <button
              className="dashboard-secondary"
              type="button"
              disabled={busy}
              onClick={() => setConfirm('disable')}
            >
              Disable link
            </button>
          </div>
          {confirm && (
            <div className="invitation-empty">
              <p>
                {confirm === 'issue'
                  ? 'Replacing the link will invalidate the current URL.'
                  : 'People with this link will lose the ability to join.'}
              </p>
              <div className="company-overview-actions">
                <button
                  className="dashboard-secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm(undefined)}
                >
                  Cancel
                </button>
                <button
                  className="dashboard-create"
                  type="button"
                  disabled={busy}
                  onClick={() => void changeLink(confirm)}
                >
                  {confirm === 'issue' ? 'Confirm replacement' : 'Confirm disable'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {link && link.status !== 'active' && (
        <div className="invitation-empty">
          <p>
            {link.status === 'expired'
              ? 'The invitation link has expired.'
              : 'This workspace has no active invitation link.'}
          </p>
          <button
            className="dashboard-create"
            type="button"
            disabled={busy}
            onClick={() => void changeLink('issue')}
          >
            <Link2 size={16} aria-hidden="true" /> Create link
          </button>
        </div>
      )}
      <button
        className="dashboard-secondary"
        type="button"
        aria-expanded={showRemovedMembers}
        onClick={() => setShowRemovedMembers((visible) => !visible)}
      >
        {showRemovedMembers ? 'Hide removed members' : 'Manage removed members'}
      </button>
      {showRemovedMembers && (
        <RemovedWorkspaceMembers
          api={api}
          workspaceId={company.id}
          mutationPending={mutationPending}
          runMutation={runMutation}
          onUnauthorized={onUnauthorized}
          onMemberRestored={onMemberRestored}
        />
      )}
    </section>
  );
}
