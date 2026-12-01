import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Building2,
  CircleUserRound,
  LayoutGrid,
  Plus,
  Search,
  Users,
  X,
} from 'lucide-react';
import type { AccountDto, WorkspaceDto, WorkspaceLayoutPreset } from '@gather/contracts';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  TILE_SIZE_PX,
  WORKSPACE_LAYOUT_PRESETS,
  generateWorkspaceLayoutPreset,
  getWorkspaceLayoutProfile,
} from '@gather/world';
import { WorkspaceMapLayer } from '../../../commons-preview/WorkspaceMapLayer';
import { ApiClient, ApiError } from '../../lib/api';
import { SubmissionKey } from '../../lib/idempotency';
import { messageForApi } from '../auth/messages';
import { AppLink } from '../../routing/AppLink';
import { companyPath, officeAliasPath } from '../../routing/routes';
import { PRODUCT_NAME } from '../../brand';
import { workspaceRoleLabel } from './workspace-role';

type Props = {
  invitationRoute?: boolean;
  invitationToken?: string;
  profileRoute?: boolean;
  onCloseInvitation?: () => void;
  account: AccountDto;
  api: ApiClient;
  workspaces: WorkspaceDto[];
  loading: boolean;
  loadError: string;
  status: string;
  error: string;
  onStatus: (message: string) => void;
  onError: (message: string) => void;
  onWorkspaces: (rows: WorkspaceDto[] | ((current: WorkspaceDto[]) => WorkspaceDto[])) => void;
  onLogout: () => void;
  loggingOut: boolean;
  onRetryWorkspaces: () => void;
  hasMoreWorkspaces: boolean;
  loadingMoreWorkspaces: boolean;
  moreWorkspacesError: string;
  onLoadMoreWorkspaces: () => void;
  onUnauthorized: () => void;
  onOpenSecurity: () => void;
  onOpenProfile: () => void;
  onViewCompany: (workspaceId: string) => void;
  mutationPending: boolean;
  runMutation: <T>(action: () => Promise<T>, refreshMetadata?: boolean) => Promise<T>;
};

function slugFromName(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

function displayError(error: unknown) {
  return error instanceof ApiError ? messageForApi(error) : 'The request could not be completed.';
}

export function WorkspaceHome({
  invitationRoute = false,
  invitationToken = '',
  profileRoute = false,
  onCloseInvitation,
  account,
  api,
  workspaces,
  loading,
  loadError,
  status,
  error,
  onStatus,
  onError,
  onWorkspaces,
  onLogout,
  loggingOut,
  onRetryWorkspaces,
  hasMoreWorkspaces,
  loadingMoreWorkspaces,
  moreWorkspacesError,
  onLoadMoreWorkspaces,
  onUnauthorized,
  onOpenSecurity,
  onOpenProfile,
  onViewCompany,
  mutationPending,
  runMutation,
}: Props) {
  const [companyName, setCompanyName] = useState('');
  const [slug, setSlug] = useState('');
  const [officeTemplate, setOfficeTemplate] = useState<WorkspaceLayoutPreset | 'svg'>(
    'repo-campus-hall',
  );
  const [privateOfficeCount, setPrivateOfficeCount] = useState<number>(
    WORKSPACE_LAYOUT_PRESETS['repo-campus-hall'].defaultPrivateOffices,
  );
  const [inviteCode, setInviteCode] = useState(invitationToken);
  const [companyQuery, setCompanyQuery] = useState('');
  const [dialog, setDialog] = useState<'create' | 'join' | 'delete' | null>(
    invitationRoute ? 'join' : null,
  );
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceDto | null>(null);
  const closeDialog = useCallback(() => {
    setDialog(null);
    setDeleteTarget(null);
    if (invitationRoute) onCloseInvitation?.();
  }, [invitationRoute, onCloseInvitation]);
  const [creating, setCreating] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [createUncertain, setCreateUncertain] = useState(false);
  const [acceptUncertain, setAcceptUncertain] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [ownedWorkspaces, setOwnedWorkspaces] = useState<WorkspaceDto[]>([]);
  const [profileLoading, setProfileLoading] = useState(profileRoute);
  const [profileError, setProfileError] = useState('');
  const [profileRefresh, setProfileRefresh] = useState(0);
  const profileCallbacks = useRef({ onStatus, onWorkspaces, onUnauthorized });
  useEffect(() => {
    profileCallbacks.current = { onStatus, onWorkspaces, onUnauthorized };
  });
  const createKey = useRef(new SubmissionKey());
  const acceptKey = useRef(new SubmissionKey());
  const dialogElement = useRef<HTMLDialogElement>(null);
  const lifecycle = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  const mutating =
    creating || accepting || loading || loggingOut || mutationPending || Boolean(loadError);
  const dialogBusy = creating || accepting || mutationPending;
  const retryDisabled = dialogBusy || loggingOut;

  useEffect(
    () => () => {
      lifecycle.current += 1;
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (!profileRoute) return;
    const controller = new AbortController();
    const current = lifecycle.current;
    controllers.current.add(controller);
    void (async () => {
      try {
        const [{ workspaces: owned }, { deletions }] = await Promise.all([
          api.ownedWorkspaces(controller.signal),
          api.workspaceDeletions(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setOwnedWorkspaces(owned);
        setProfileLoading(false);
        if (!deletions.length || controller.signal.aborted) return;
        profileCallbacks.current.onStatus('Finishing workspace deletion…');
        await Promise.all(
          deletions.map(async ({ deletionId, workspaceId }) => {
            while (!controller.signal.aborted && current === lifecycle.current) {
              await new Promise((resolve) => window.setTimeout(resolve, 1000));
              if (controller.signal.aborted) return;
              try {
                const state = await api.workspaceDeletion(deletionId, controller.signal);
                if (state.status === 'complete') {
                  profileCallbacks.current.onWorkspaces((rows) =>
                    rows.filter((row) => row.id !== workspaceId),
                  );
                  setOwnedWorkspaces((rows) => rows.filter((row) => row.id !== workspaceId));
                  return;
                }
              } catch (caught) {
                if (!controller.signal.aborted) throw caught;
              }
            }
          }),
        );
        if (!controller.signal.aborted) {
          profileCallbacks.current.onStatus('Workspace cleanup is complete.');
        }
      } catch (caught) {
        if (!controller.signal.aborted) {
          setProfileLoading(false);
          if (
            caught instanceof ApiError &&
            (caught.status === 401 || caught.code === 'csrf_rejected')
          ) {
            profileCallbacks.current.onUnauthorized();
          } else {
            setProfileError(displayError(caught));
          }
        }
      } finally {
        controllers.current.delete(controller);
      }
    })();
    return () => controller.abort();
  }, [api, profileRoute, profileRefresh]);

  useEffect(() => {
    if (!dialog) return;
    const element = dialogElement.current;
    if (!element) return;
    const trigger = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [dialog]);

  function expireSession() {
    lifecycle.current += 1;
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
    onUnauthorized();
  }

  const preset = officeTemplate === 'svg' ? undefined : officeTemplate;
  const pilotPreview =
    dialog === 'create'
      ? preset
        ? generateWorkspaceLayoutPreset(
            preset,
            Math.min(
              Math.max(Math.trunc(privateOfficeCount), 1),
              WORKSPACE_LAYOUT_PRESETS[preset].maxPrivateOffices,
            ),
          )
        : DEFAULT_WORKSPACE_LAYOUT
      : [];
  const previewSize = getWorkspaceLayoutProfile(preset, pilotPreview).size;

  async function createCompany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      name: companyName,
      slug,
      officeTemplate,
      ...(officeTemplate !== 'svg' && { privateOfficeCount }),
    };
    const key = createKey.current.forPayload(input);
    const current = lifecycle.current;
    const controller = new AbortController();
    controllers.current.add(controller);
    setCreating(true);
    onError('');
    onStatus('');
    try {
      const result = await runMutation(
        () => api.createWorkspace(input, key, controller.signal),
        true,
      );
      if (current !== lifecycle.current) return;
      createKey.current.clear();
      setCreateUncertain(false);
      setCompanyName('');
      setSlug('');
      setOfficeTemplate('repo-campus-hall');
      setPrivateOfficeCount(WORKSPACE_LAYOUT_PRESETS['repo-campus-hall'].defaultPrivateOffices);
      closeDialog();
      onWorkspaces((rows) => [
        result.workspace,
        ...rows.filter((row) => row.id !== result.workspace.id),
      ]);
      if (profileRoute) {
        setOwnedWorkspaces((rows) => [
          result.workspace,
          ...rows.filter(({ id }) => id !== result.workspace.id),
        ]);
      }
      onStatus(`${result.workspace.name} is ready.`);
    } catch (caught) {
      if (current !== lifecycle.current) return;
      if (caught instanceof ApiError && caught.code === 'stale_response') return;
      if (
        caught instanceof ApiError &&
        (caught.status === 401 || caught.code === 'csrf_rejected')
      ) {
        expireSession();
      } else {
        const uncertain = caught instanceof ApiError && caught.outcomeUnknown;
        setCreateUncertain(uncertain);
        if (!uncertain) createKey.current.clear();
        onError(displayError(caught));
        dialogElement.current?.querySelector<HTMLInputElement>('input')?.focus();
      }
    } finally {
      controllers.current.delete(controller);
      if (current === lifecycle.current) setCreating(false);
    }
  }

  async function acceptInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { token: inviteCode };
    const key = acceptKey.current.forPayload(input);
    const current = lifecycle.current;
    const controller = new AbortController();
    controllers.current.add(controller);
    setAccepting(true);
    onError('');
    onStatus('');
    try {
      const result = await runMutation(
        () => api.acceptInvitation(input, key, controller.signal),
        true,
      );
      if (current !== lifecycle.current) return;
      acceptKey.current.clear();
      setAcceptUncertain(false);
      setInviteCode('');
      closeDialog();
      onWorkspaces((rows) => [
        result.workspace,
        ...rows.filter((row) => row.id !== result.workspace.id),
      ]);
      onStatus(`You joined ${result.workspace.name}.`);
    } catch (caught) {
      if (current !== lifecycle.current) return;
      if (caught instanceof ApiError && caught.code === 'stale_response') return;
      if (
        caught instanceof ApiError &&
        (caught.status === 401 || caught.code === 'csrf_rejected')
      ) {
        expireSession();
      } else {
        const uncertain = caught instanceof ApiError && caught.outcomeUnknown;
        setAcceptUncertain(uncertain);
        if (!uncertain) acceptKey.current.clear();
        onError(displayError(caught));
        dialogElement.current?.querySelector<HTMLInputElement>('input')?.focus();
      }
    } finally {
      controllers.current.delete(controller);
      if (current === lifecycle.current) setAccepting(false);
    }
  }

  async function deleteWorkspace(workspace: WorkspaceDto) {
    if (workspace.role !== 'owner' || deletePending || mutationPending) return;
    closeDialog();
    const current = lifecycle.current;
    const controller = new AbortController();
    controllers.current.add(controller);
    setDeletePending(true);
    onError('');
    onStatus('Starting workspace deletion…');
    try {
      let deletion = await runMutation(() => api.deleteWorkspace(workspace.id, controller.signal));
      if (current !== lifecycle.current) return;
      onWorkspaces((rows) => rows.filter((row) => row.id !== workspace.id));
      setOwnedWorkspaces((rows) => rows.filter((row) => row.id !== workspace.id));
      while (deletion.status !== 'complete') {
        onStatus(`Office access for ${workspace.name} has ended. Removing workspace data…`);
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        if (current !== lifecycle.current) return;
        try {
          deletion = await api.workspaceDeletion(deletion.deletionId, controller.signal);
        } catch (caught) {
          if (controller.signal.aborted) return;
          if (
            caught instanceof ApiError &&
            (caught.status === 401 || caught.code === 'csrf_rejected')
          ) {
            expireSession();
            return;
          }
          setProfileError('Office access has ended. Refresh to check deletion progress.');
          return;
        }
      }
      if (current !== lifecycle.current) return;
      onStatus(`${workspace.name} and its workspace data were deleted.`);
    } catch (caught) {
      if (current !== lifecycle.current) return;
      if (
        caught instanceof ApiError &&
        (caught.status === 401 || caught.code === 'csrf_rejected')
      ) {
        onUnauthorized();
      } else {
        onStatus('');
        onError(displayError(caught));
      }
    } finally {
      controllers.current.delete(controller);
      if (current === lifecycle.current) setDeletePending(false);
    }
  }

  const visibleWorkspaces = (profileRoute ? ownedWorkspaces : workspaces).filter((workspace) =>
    workspace.name.toLocaleLowerCase().includes(companyQuery.trim().toLocaleLowerCase()),
  );

  return (
    <main className="dashboard">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="dashboard-bar">
        <AppLink className="dashboard-brand" to="/companies" aria-label={`${PRODUCT_NAME} home`}>
          <span className="workspace-logo" aria-hidden="true">
            <LayoutGrid size={18} />
          </span>
          <strong>{PRODUCT_NAME}</strong>
        </AppLink>
        <div className="dashboard-account-actions">
          <span className="dashboard-account-name">{account.displayName}</span>
          <AppLink
            to="/account/profile"
            className="dashboard-secondary"
            disabled={mutating}
            onNavigate={onOpenProfile}
          >
            <CircleUserRound size={17} aria-hidden="true" />
            Profile
          </AppLink>
          <AppLink
            to="/account/security"
            className="dashboard-secondary"
            disabled={mutating}
            onNavigate={onOpenSecurity}
          >
            Account security
          </AppLink>
          <button
            className="dashboard-secondary"
            type="button"
            disabled={creating || accepting || loggingOut || mutationPending}
            onClick={onLogout}
          >
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <div id="main-content" className="dashboard-body" tabIndex={-1}>
        <section className="dashboard-heading">
          <div>
            <h1 tabIndex={-1}>
              {invitationRoute
                ? 'Accept a company invitation'
                : profileRoute
                  ? 'Your profile'
                  : 'Your companies'}
            </h1>
            <p>
              {profileRoute
                ? 'Manage the workspaces you own.'
                : 'Choose a company office or join a team with an invitation.'}
            </p>
          </div>
          <div className="dashboard-heading-actions">
            <button
              type="button"
              className="dashboard-create"
              disabled={mutating}
              onClick={() => setDialog('create')}
            >
              <Plus size={17} aria-hidden="true" />
              Create company
            </button>
            {!profileRoute && (
              <button
                type="button"
                className="dashboard-secondary"
                disabled={mutating}
                onClick={() => setDialog('join')}
              >
                Join with invitation
              </button>
            )}
          </div>
        </section>

        {status && (
          <p className="account-message" role="status">
            {status}
          </p>
        )}
        {error && !loadError && !dialog && (
          <p className="account-message is-error" role="alert">
            {error}
          </p>
        )}

        {profileError && (
          <div className="dashboard-empty" role="alert">
            <p>{profileError}</p>
            <button
              type="button"
              className="dashboard-secondary"
              onClick={() => {
                setProfileError('');
                setProfileLoading(true);
                setProfileRefresh((version) => version + 1);
              }}
            >
              Refresh owned workspaces
            </button>
          </div>
        )}
        <div className="dashboard-toolbar">
          <div className="dashboard-tabs">
            <span className="active">
              {profileRoute ? 'Owned workspaces' : 'All companies'}{' '}
              <span>{profileRoute ? ownedWorkspaces.length : workspaces.length}</span>
            </span>
          </div>
          <label className="dashboard-search">
            <Search size={15} aria-hidden="true" />
            <input
              value={companyQuery}
              name="companySearch"
              onChange={(event) => setCompanyQuery(event.target.value)}
              placeholder="Search companies"
              aria-label="Search companies"
            />
          </label>
        </div>

        {loading || (profileRoute && profileLoading) ? (
          <div className="dashboard-empty" role="status">
            <p>{profileRoute ? 'Loading owned workspaces…' : 'Loading companies…'}</p>
          </div>
        ) : loadError ? (
          <div className="dashboard-empty" role="alert">
            <p>{loadError}</p>
            <button
              className="dashboard-create"
              type="button"
              disabled={retryDisabled}
              onClick={onRetryWorkspaces}
            >
              Retry loading companies
            </button>
          </div>
        ) : visibleWorkspaces.length > 0 ? (
          <div className="dashboard-grid">
            {visibleWorkspaces.map((workspace) => (
              <article
                className="dashboard-company-card"
                data-workspace-id={workspace.id}
                key={workspace.id}
              >
                <div className="dashboard-company-art" aria-hidden="true">
                  <Building2 size={32} />
                  <span>{workspace.name.slice(0, 1).toUpperCase()}</span>
                </div>
                <div className="dashboard-company-meta">
                  <div className="dashboard-company-title">
                    <span className="dashboard-company-logo" aria-hidden="true">
                      <Building2 size={16} />
                    </span>
                    <div>
                      <strong>{workspace.name}</strong>
                      <span className="dashboard-company-role">
                        {workspaceRoleLabel(workspace.role)}
                      </span>
                    </div>
                  </div>
                  <span className="dashboard-company-members">
                    <Users size={14} aria-hidden="true" />
                    {workspace.memberCount} {workspace.memberCount === 1 ? 'member' : 'members'}
                  </span>
                  <AppLink
                    className="dashboard-create dashboard-company-open"
                    disabled={mutationPending}
                    to={officeAliasPath(workspace.id)}
                    onNavigate={() => onViewCompany(workspace.id)}
                  >
                    Open office <ArrowRight size={15} aria-hidden="true" />
                  </AppLink>
                  <AppLink className="dashboard-secondary" to={companyPath(workspace.id)}>
                    Company details
                  </AppLink>
                  {profileRoute && workspace.role === 'owner' && (
                    <button
                      className="dashboard-secondary dashboard-delete-action"
                      type="button"
                      disabled={mutating || deletePending}
                      onClick={() => {
                        setDeleteTarget(workspace);
                        setDialog('delete');
                      }}
                    >
                      Delete office
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="dashboard-empty">
            <span className="workspace-logo" aria-hidden="true">
              <Building2 size={22} />
            </span>
            <p>
              {companyQuery
                ? hasMoreWorkspaces
                  ? 'No matches in the companies loaded so far.'
                  : 'No companies match your search.'
                : profileRoute
                  ? 'You do not own a workspace yet.'
                  : 'You have not joined a company yet.'}
            </p>
          </div>
        )}
        {!profileRoute && !loading && !loadError && hasMoreWorkspaces && (
          <div className="dashboard-empty-actions">
            <button
              className="dashboard-secondary"
              type="button"
              disabled={loadingMoreWorkspaces || loggingOut || mutationPending}
              onClick={onLoadMoreWorkspaces}
            >
              {loadingMoreWorkspaces ? 'Loading more companies…' : 'Load more companies'}
            </button>
            {moreWorkspacesError && <p role="alert">{moreWorkspacesError}</p>}
          </div>
        )}
      </div>

      {dialog && (
        <dialog
          className="dashboard-dialog"
          ref={dialogElement}
          aria-labelledby="company-action-title"
          onClick={(event) => {
            if (event.target !== event.currentTarget || dialogBusy) return;
            const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < left ||
              event.clientX > right ||
              event.clientY < top ||
              event.clientY > bottom
            ) {
              closeDialog();
            }
          }}
          onCancel={(event) => {
            event.preventDefault();
            if (!dialogBusy) closeDialog();
          }}
        >
          <button
            className="dashboard-dialog-close"
            type="button"
            aria-label="Close dialog"
            disabled={creating || accepting || mutationPending}
            onClick={closeDialog}
          >
            <X size={17} />
          </button>
          {dialog === 'create' ? (
            <>
              <h2 id="company-action-title">Create a company</h2>
              <p className="dashboard-dialog-lead">
                Set up a company workspace and its first office.
              </p>
              <form
                className="dashboard-company-form"
                onSubmit={(event) => void createCompany(event)}
              >
                <label className="dashboard-label">
                  Company name
                  <input
                    data-initial-focus
                    autoComplete="organization"
                    maxLength={80}
                    minLength={2}
                    name="companyName"
                    disabled={mutating}
                    onChange={(event) => {
                      setCompanyName(event.target.value);
                      if (!slug || slug === slugFromName(companyName))
                        setSlug(slugFromName(event.target.value));
                      setCreateUncertain(false);
                    }}
                    required
                    value={companyName}
                  />
                </label>
                <label className="dashboard-label">
                  Company slug
                  <span className="dashboard-address-field">
                    <input
                      autoComplete="off"
                      maxLength={60}
                      minLength={3}
                      name="companySlug"
                      disabled={mutating}
                      onChange={(event) => {
                        setSlug(event.target.value);
                        setCreateUncertain(false);
                      }}
                      pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                      required
                      value={slug}
                    />
                  </span>
                </label>
                <label className="dashboard-label">
                  Office floor plan
                  <select
                    value={officeTemplate}
                    disabled={mutating}
                    onChange={(event) => {
                      const choice = event.target.value as WorkspaceLayoutPreset | 'svg';
                      setOfficeTemplate(choice);
                      if (choice !== 'svg')
                        setPrivateOfficeCount(
                          WORKSPACE_LAYOUT_PRESETS[choice].defaultPrivateOffices,
                        );
                      setCreateUncertain(false);
                    }}
                  >
                    <option value="repo-campus-hall">Office Campus · open hall</option>
                    <option value="startup">Startup · two wings</option>
                    <option value="corporate">Corporate · three wings</option>
                    <option value="svg">Compact · four modules</option>
                  </select>
                </label>
                {preset && (
                  <label className="dashboard-label">
                    Private offices
                    <input
                      type="number"
                      min={1}
                      max={WORKSPACE_LAYOUT_PRESETS[preset].maxPrivateOffices}
                      value={privateOfficeCount || ''}
                      required
                      disabled={mutating}
                      onChange={(event) => {
                        setPrivateOfficeCount(Number(event.target.value) || 0);
                        setCreateUncertain(false);
                      }}
                    />
                  </label>
                )}
                <svg
                  className="workspace-map-creation-preview"
                  viewBox={`0 0 ${previewSize.width * TILE_SIZE_PX} ${previewSize.height * TILE_SIZE_PX}`}
                  role="img"
                  aria-label="Workspace floor plan preview"
                >
                  <WorkspaceMapLayer placements={pilotPreview} preset={preset} showLabels={false} />
                </svg>
                {error && !loadError && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="dashboard-dialog-actions">
                  <button
                    className="dashboard-secondary"
                    type="button"
                    disabled={creating || mutationPending}
                    onClick={closeDialog}
                  >
                    Cancel
                  </button>
                  <button className="dashboard-create" disabled={mutating} type="submit">
                    <Plus size={16} />
                    {creating ? 'Creating…' : createUncertain ? 'Retry creation' : 'Create company'}
                  </button>
                </div>
              </form>
            </>
          ) : dialog === 'join' ? (
            <>
              <h2 id="company-action-title">Join a company</h2>
              <p className="dashboard-dialog-lead">Enter the invitation code sent to your email.</p>
              <form
                className="dashboard-company-form"
                onSubmit={(event) => void acceptInvite(event)}
              >
                <label className="dashboard-label">
                  Invitation code
                  <input
                    data-initial-focus
                    autoComplete="one-time-code"
                    placeholder="8-character code"
                    maxLength={43}
                    minLength={8}
                    name="token"
                    inputMode="text"
                    spellCheck={false}
                    disabled={mutating}
                    onChange={(event) => {
                      setInviteCode(event.target.value);
                      setAcceptUncertain(false);
                    }}
                    required
                    value={inviteCode}
                  />
                </label>
                {error && !loadError && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="dashboard-dialog-actions">
                  <button
                    className="dashboard-secondary"
                    type="button"
                    disabled={accepting || mutationPending}
                    onClick={closeDialog}
                  >
                    Cancel
                  </button>
                  <button className="dashboard-create" disabled={mutating} type="submit">
                    {accepting ? 'Joining…' : acceptUncertain ? 'Retry joining' : 'Join company'}
                  </button>
                </div>
              </form>
            </>
          ) : deleteTarget ? (
            <>
              <h2 id="company-action-title">Delete {deleteTarget.name}?</h2>
              <p className="dashboard-dialog-lead">
                This permanently deletes the office and its workspace, including maps and messages.
                Everyone loses access, including members already in the office. Invitations will
                stop working. Accounts and other workspaces are kept.
              </p>
              <div className="dashboard-dialog-actions">
                <button
                  data-initial-focus
                  className="dashboard-secondary"
                  type="button"
                  onClick={closeDialog}
                >
                  Cancel
                </button>
                <button
                  className="dashboard-confirm-delete"
                  type="button"
                  onClick={() => void deleteWorkspace(deleteTarget)}
                >
                  Delete office and workspace
                </button>
              </div>
            </>
          ) : null}
        </dialog>
      )}
    </main>
  );
}
