import type { ReactNode } from 'react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserRouter, Navigate, useLocation, useNavigate } from 'react-router';
import { AppLink } from '../../routing/AppLink';
import { parseRoute, safeReturnTo, isProtected, officeAliasPath } from '../../routing/routes';
import type { AccountDto, WorkspaceDto } from '@gather/contracts';
import { workspaceInviteLinkPath } from '@gather/contracts';
import { PRODUCT_NAME } from '../../brand';
import { ApiClient, ApiError } from '../../lib/api';
import { clearLegacyAuthStorage } from '../../lib/legacy-storage';
import { messageForApi } from './messages';
import { WorkspaceHome } from '../workspaces/WorkspaceHome';
import { CompanyOverview } from '../workspaces/CompanyOverview';
import { AccountSecurity } from './AccountSecurity';
import { AccountProfile } from './AccountProfile';
import { useSessionGuard } from './use-session-guard';
import './account.css';
import './auth-flow.css';
import { AuthShell } from './AuthShell';
import { WorkspaceInviteJoin } from '../workspaces/WorkspaceInviteJoin';
import {
  captureWorkspaceInvite,
  clearWorkspaceInvite,
} from '../workspaces/workspace-invite-storage';

const AuthFlow = lazy(() => import('./AuthFlow'));

type AccountState = 'loading' | 'signed-out' | 'signed-in';

function CheckingAccount() {
  return (
    <AuthShell>
      <div id="main-content" className="dashboard-body" tabIndex={-1}>
        <div className="dashboard-empty">
          <p role="status">Checking your account…</p>
        </div>
      </div>
    </AuthShell>
  );
}

export default function AuthApp() {
  return (
    <BrowserRouter>
      <RoutedApp />
    </BrowserRouter>
  );
}

function RoutedApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const route = parseRoute(location.pathname);
  const inviteFragment = route.kind === 'workspace-invite-link' ? location.hash : '';
  useEffect(() => {
    if (!inviteFragment) return;
    captureWorkspaceInvite(inviteFragment);
    navigate(workspaceInviteLinkPath, { replace: true });
  }, [inviteFragment, navigate]);
  const screen =
    route.kind === 'security'
      ? 'security'
      : route.kind === 'profile'
        ? 'profile'
        : ['company', 'company-settings', 'office', 'office-alias'].includes(route.kind)
          ? 'company'
          : 'companies';
  const selectedCompanyId = 'workspaceId' in route ? route.workspaceId : null;
  const api = useMemo(() => new ApiClient(), []);
  const generation = useRef(0);
  const [state, setState] = useState<AccountState>('loading');
  const [explicitSignOut, setExplicitSignOut] = useState(false);
  const [account, setAccount] = useState<AccountDto | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [workspaceCursor, setWorkspaceCursor] = useState<string>();
  const [loadingMoreWorkspaces, setLoadingMoreWorkspaces] = useState(false);
  const [moreWorkspacesError, setMoreWorkspacesError] = useState('');
  const moreWorkspacesRequest = useRef<AbortController | null>(null);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);
  const [status, setStatus] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceLoadError, setWorkspaceLoadError] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [canRetryBoot, setCanRetryBoot] = useState(false);
  const [mutationPending, setMutationPending] = useState(false);
  const [officeConnected, setOfficeConnected] = useState(false);
  const mutationLock = useRef(false);
  const mutationGeneration = useRef(0);
  const sessionGuard = useSessionGuard(
    account?.id ?? null,
    state === 'signed-in',
    api,
    (notice) => signedOut(notice),
    mutationLock,
    officeConnected,
  );

  useEffect(
    () => () => {
      moreWorkspacesRequest.current?.abort();
      mutationGeneration.current += 1;
      mutationLock.current = false;
      api.clearSessionMemory();
    },
    [api],
  );

  useEffect(() => {
    const currentRoute = parseRoute(location.pathname);
    const titles: Record<string, string> = {
      '/login': 'Sign in',
      '/register': 'Create account',
      '/verify-email': 'Verify email',
      '/resend-verification': 'Resend verification',
      '/forgot-password': 'Forgot password',
      '/reset-password': 'Reset password',
      '/account/security': 'Account security',
      '/account/profile': 'Profile',
      '/companies': 'Companies',
      '/invitations/accept': 'Accept invitation',
      [workspaceInviteLinkPath]: 'Join workspace',
    };
    const officeTitles = {
      entry: 'Enter office',
      office: 'Office map',
      chat: 'Office messages',
      calendar: 'Office calendar',
      activity: 'Office activity',
      invitations: 'Office invitations',
      settings: 'Space settings',
    };
    document.title = `${titles[location.pathname] ?? (currentRoute.kind === 'office' ? officeTitles[currentRoute.page] : currentRoute.kind === 'company' ? 'Company' : currentRoute.kind === 'company-settings' ? 'Space settings' : currentRoute.kind === 'office-alias' ? 'Opening office' : currentRoute.kind === 'home' ? 'Home' : 'Page not found')} · ${PRODUCT_NAME}`;
    const frame = requestAnimationFrame(() => {
      if (currentRoute.kind === 'auth') return;
      const heading = document.querySelector<HTMLElement>('h1');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname, state]);

  useEffect(() => {
    const current = ++generation.current;
    try {
      clearLegacyAuthStorage(window.localStorage);
    } catch {
      // The account flow does not depend on browser storage.
    }
    void (async () => {
      let found: AccountDto;
      try {
        found = await api.me();
      } catch (error) {
        if (current !== generation.current) return;
        setAccount(null);
        setWorkspaces([]);
        setWorkspaceCursor(undefined);
        setState('signed-out');
        const unauthorized = error instanceof ApiError && error.status === 401;
        if (!unauthorized) setStatus(messageForApi(error));
        setCanRetryBoot(!unauthorized);
        return;
      }
      if (current !== generation.current) return;
      setAccount(found);
      setState('signed-in');
      setLoadingWorkspaces(true);
      try {
        const page = await api.workspaces();
        if (current === generation.current) {
          setWorkspaces(page.workspaces);
          setWorkspaceCursor(page.nextCursor);
        }
      } catch (error) {
        if (current !== generation.current) return;
        if (error instanceof ApiError && error.status === 401) {
          setAccount(null);
          setWorkspaces([]);
          setWorkspaceCursor(undefined);
          setState('signed-out');
        } else setWorkspaceError(messageForApi(error));
        if (!(error instanceof ApiError && error.status === 401))
          setWorkspaceLoadError(messageForApi(error));
      } finally {
        if (current === generation.current) setLoadingWorkspaces(false);
      }
    })();
    return () => {
      generation.current += 1;
    };
  }, [api, bootAttempt]);

  async function signedIn(found: AccountDto) {
    const current = ++generation.current;
    setExplicitSignOut(false);
    setAccount(found);
    setWorkspaces([]);
    setWorkspaceCursor(undefined);
    setMoreWorkspacesError('');
    setState('signed-in');
    navigate(safeReturnTo(new URLSearchParams(location.search).get('returnTo')), { replace: true });
    setLoadingWorkspaces(true);
    setStatus('');
    setWorkspaceError('');
    setWorkspaceLoadError('');
    try {
      const page = await api.workspaces();
      if (current === generation.current) {
        setWorkspaces(page.workspaces);
        setWorkspaceCursor(page.nextCursor);
      }
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof ApiError && error.status === 401) {
        api.clearSessionMemory();
        setAccount(null);
        setWorkspaces([]);
        setWorkspaceCursor(undefined);
        setState('signed-out');
      } else {
        setWorkspaceError(messageForApi(error));
        setWorkspaceLoadError(messageForApi(error));
      }
    } finally {
      if (current === generation.current) setLoadingWorkspaces(false);
    }
  }

  function signedOut(notice = '') {
    generation.current += 1;
    moreWorkspacesRequest.current?.abort();
    moreWorkspacesRequest.current = null;
    setWorkspaceCursor(undefined);
    setLoadingMoreWorkspaces(false);
    setMoreWorkspacesError('');
    mutationGeneration.current += 1;
    mutationLock.current = false;
    api.clearSessionMemory();
    sessionGuard.reset();
    setAccount(null);
    setWorkspaces([]);
    setLoadingWorkspaces(false);
    setStatus(notice);
    setWorkspaceError('');
    setWorkspaceLoadError('');
    setCanRetryBoot(false);
    setMutationPending(false);
    setState('signed-out');
  }

  async function runMutation<T>(action: () => Promise<T>, refreshMetadata = false): Promise<T> {
    if (mutationLock.current) throw new ApiError('mutation_in_progress', 409);
    mutationLock.current = true;
    const current = ++mutationGeneration.current;
    const lifecycle = generation.current;
    setMutationPending(true);
    sessionGuard.invalidatePendingReads();
    try {
      const result = await action();
      if (refreshMetadata) await sessionGuard.refresh();
      if (generation.current !== lifecycle) throw new ApiError('stale_response', null, true);
      return result;
    } catch (caught) {
      if (generation.current !== lifecycle) throw new ApiError('stale_response', null, true);
      throw caught;
    } finally {
      if (mutationGeneration.current === current) {
        mutationLock.current = false;
        setMutationPending(false);
      }
    }
  }

  async function reauthenticate(password: string): Promise<AccountDto | null> {
    const expectedAccountId = account?.id;
    if (!expectedAccountId) return null;
    const current = generation.current;
    sessionGuard.invalidatePendingReads();
    try {
      const verified = await api.reauthenticate({ password });
      if (current !== generation.current) return null;
      if (verified.id !== expectedAccountId) {
        signedOut('Your signed-in account changed. Sign in again to continue.');
        return null;
      }
      setAccount(verified);
      const accepted = await sessionGuard.acceptReauthenticatedSession();
      if (current !== generation.current || !accepted) return null;
      return verified;
    } catch (caught) {
      if (
        current !== generation.current ||
        (caught instanceof ApiError && caught.code === 'stale_response')
      )
        return null;
      if (
        caught instanceof ApiError &&
        ((caught.status === 401 && caught.code !== 'invalid_credentials') ||
          caught.code === 'csrf_rejected')
      )
        signedOut('Your session changed. Sign in again to continue.');
      throw caught;
    }
  }

  async function retryWorkspaces(joined?: WorkspaceDto) {
    const current = ++generation.current;
    setLoadingWorkspaces(true);
    setWorkspaceLoadError('');
    setWorkspaceError('');
    try {
      const page = await api.workspaces();
      if (current === generation.current) {
        setWorkspaces(
          joined && !page.workspaces.some(({ id }) => id === joined.id)
            ? [joined, ...page.workspaces]
            : page.workspaces,
        );
        setWorkspaceCursor(page.nextCursor);
      }
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof ApiError && error.status === 401) signedOut();
      else {
        setWorkspaceLoadError(messageForApi(error));
        setWorkspaceError(messageForApi(error));
      }
    } finally {
      if (current === generation.current) setLoadingWorkspaces(false);
    }
  }

  async function loadMoreWorkspaces() {
    if (!workspaceCursor || moreWorkspacesRequest.current) return;
    const current = generation.current;
    const controller = new AbortController();
    moreWorkspacesRequest.current = controller;
    setLoadingMoreWorkspaces(true);
    setMoreWorkspacesError('');
    try {
      const page = await api.workspaces(controller.signal, workspaceCursor);
      if (current !== generation.current || controller.signal.aborted) return;
      setWorkspaces((rows) => {
        const known = new Set(rows.map(({ id }) => id));
        return [...rows, ...page.workspaces.filter(({ id }) => !known.has(id))];
      });
      setWorkspaceCursor(page.nextCursor);
    } catch (error) {
      if (current !== generation.current || controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) signedOut();
      else setMoreWorkspacesError(messageForApi(error));
    } finally {
      if (moreWorkspacesRequest.current === controller) {
        moreWorkspacesRequest.current = null;
        if (current === generation.current) setLoadingMoreWorkspaces(false);
      }
    }
  }

  function openCompany(workspaceId: string) {
    if (mutationLock.current) return;
    navigate(officeAliasPath(workspaceId));
    setStatus('');
    setWorkspaceError('');
  }

  function backToCompanies() {
    if (mutationLock.current) return;
    navigate('/companies');
  }

  function openSecurity() {
    if (mutationLock.current) return;
    navigate('/account/security');
  }
  function retryBoot() {
    generation.current += 1;
    setStatus('');
    setCanRetryBoot(false);
    setState('loading');
    setBootAttempt((attempt) => attempt + 1);
  }

  if (route.kind === 'redirect') return <Navigate replace to={route.to + location.search} />;
  if (route.kind === 'home')
    return (
      <Navigate replace to={(state === 'signed-in' ? '/companies' : '/login') + location.search} />
    );
  if (route.kind === 'not-found')
    return (
      <AuthShell>
        <section id="main-content" className="dashboard-body">
          <h1 tabIndex={-1}>Page not found</h1>
          <p>This address does not match a page.</p>
          <AppLink to={account ? '/companies' : '/login'}>Return home</AppLink>
        </section>
      </AuthShell>
    );
  if (state === 'loading' || inviteFragment) return <CheckingAccount />;
  if (state === 'signed-out' && isProtected(route))
    return (
      <Navigate
        replace
        to={
          explicitSignOut
            ? '/login'
            : `/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`
        }
      />
    );
  if (
    state === 'signed-in' &&
    route.kind === 'auth' &&
    ['login', 'register', 'verify'].includes(route.view)
  )
    return (
      <Navigate replace to={safeReturnTo(new URLSearchParams(location.search).get('returnTo'))} />
    );
  if (state === 'signed-out' || route.kind === 'auth')
    return (
      <Suspense fallback={<CheckingAccount />}>
        <AuthFlow
          key={location.pathname + location.search}
          api={api}
          onLogin={signedIn}
          onPasswordReset={signedOut}
          initialNotice={status}
          initialRetry={canRetryBoot}
          onRetry={retryBoot}
          onCancelInvitation={
            safeReturnTo(new URLSearchParams(location.search).get('returnTo')) ===
            workspaceInviteLinkPath
              ? () => {
                  clearWorkspaceInvite();
                  navigate('/login', { replace: true });
                }
              : undefined
          }
        />
      </Suspense>
    );
  if (!account) return null;

  if (route.kind === 'workspace-invite-link')
    return (
      <WorkspaceInviteJoin
        api={api}
        key={account.id}
        runMutation={runMutation}
        onCancel={() => navigate('/companies', { replace: true })}
        onUnauthorized={signedOut}
        onJoined={(workspace) => {
          setWorkspaces((rows) => [workspace, ...rows.filter((row) => row.id !== workspace.id)]);
          void retryWorkspaces(workspace);
          navigate(officeAliasPath(workspace.id), { replace: true });
        }}
      />
    );

  function renderSecurity(currentAccount: AccountDto, embedded = false) {
    return (
      <AccountSecurity
        account={currentAccount}
        embedded={embedded}
        api={api}
        sessions={sessionGuard.sessions}
        currentSession={sessionGuard.currentSession}
        sessionsLoading={sessionGuard.loading}
        sessionsError={sessionGuard.error}
        mutationPending={mutationPending}
        runMutation={runMutation}
        onRefreshSessions={() => void sessionGuard.refresh()}
        onBack={backToCompanies}
        onReauthenticate={reauthenticate}
        onSignedOut={(notice) => {
          signedOut(notice);
          navigate('/login', { replace: true });
        }}
        onUnauthorized={() => signedOut('Your session changed. Sign in again to continue.')}
      />
    );
  }

  function renderProfile(currentAccount: AccountDto, embedded = false, children?: ReactNode) {
    return (
      <AccountProfile
        account={currentAccount}
        embedded={embedded}
        api={api}
        mutationPending={mutationPending}
        runMutation={runMutation}
        onBack={backToCompanies}
        onAccountUpdated={setAccount}
        onSignedOut={(notice) => {
          setExplicitSignOut(true);
          signedOut(notice);
        }}
        onUnauthorized={() => signedOut('Your session changed. Sign in again to continue.')}
      >
        {children}
      </AccountProfile>
    );
  }

  if (screen === 'company' && selectedCompanyId)
    return (
      <CompanyOverview
        key={selectedCompanyId}
        account={account}
        api={api}
        workspaceId={selectedCompanyId}
        page={
          route.kind === 'company'
            ? 'overview'
            : route.kind === 'company-settings'
              ? 'settings'
              : route.kind === 'office-alias'
                ? 'alias'
                : route.kind === 'office'
                  ? route.page
                  : 'entry'
        }
        requestedOfficeId={route.kind === 'office' ? route.officeId : undefined}
        mutationPending={mutationPending}
        mutationLock={mutationLock}
        runMutation={runMutation}
        onBackToCompanies={backToCompanies}
        onOpenSecurity={openSecurity}
        renderAccountSettings={(tab) =>
          tab === 'profile' ? renderProfile(account, true) : renderSecurity(account, true)
        }
        onReauthenticate={reauthenticate}
        onWorkspaceUpdated={(updated) =>
          setWorkspaces((rows) =>
            rows.map((row) => (row.id === updated.id ? { ...row, name: updated.name } : row)),
          )
        }
        onLeft={() => {
          setWorkspaces((rows) => rows.filter((row) => row.id !== selectedCompanyId));
          backToCompanies();
        }}
        onUnauthorized={signedOut}
        onOfficeConnectionChange={setOfficeConnected}
      />
    );

  if (screen === 'security') return renderSecurity(account);

  const workspaceHome = (
    <WorkspaceHome
      key={location.pathname + location.search}
      invitationRoute={route.kind === 'invitation'}
      profileRoute={route.kind === 'profile'}
      invitationToken={new URLSearchParams(location.search).get('token') ?? ''}
      onCloseInvitation={backToCompanies}
      api={api}
      workspaces={workspaces}
      loading={loadingWorkspaces}
      status={status}
      error={workspaceError}
      loadError={workspaceLoadError}
      onStatus={setStatus}
      onError={setWorkspaceError}
      onWorkspaces={setWorkspaces}
      onRetryWorkspaces={() => void retryWorkspaces()}
      hasMoreWorkspaces={Boolean(workspaceCursor)}
      loadingMoreWorkspaces={loadingMoreWorkspaces}
      moreWorkspacesError={moreWorkspacesError}
      onLoadMoreWorkspaces={() => void loadMoreWorkspaces()}
      onUnauthorized={signedOut}
      onViewCompany={openCompany}
      mutationPending={mutationPending}
      runMutation={runMutation}
    />
  );
  return screen === 'profile' ? renderProfile(account, false, workspaceHome) : workspaceHome;
}
