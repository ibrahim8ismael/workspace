import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { AppLink } from '../../routing/AppLink';
import { companySettingsPath, officePath, type OfficePage } from '../../routing/routes';
import { ArrowLeft, ArrowRight, Building2, LayoutGrid, Settings, Users } from 'lucide-react';
import type { AccountDto } from '@gather/contracts';
import type { ReactNode, RefObject } from 'react';
import { ApiClient, ApiError, type OfficeWorkspaceDetail } from '../../lib/api';
import { messageForApi } from '../auth/messages';
import { canOpenOfficePreview } from './company-overview-view';
import { PRODUCT_NAME } from '../../brand';
import type { AccountSettingsTab, OfficePanel } from './use-office-panel';
import { SpaceSettings } from './SpaceSettings';
import { workspaceRoleLabel } from './workspace-role';

const LazyCompanyOfficePreview = lazy(() =>
  import('./CompanyOfficePreview').then(({ CompanyOfficePreview }) => ({
    default: CompanyOfficePreview,
  })),
);

type DetailSnapshot = {
  workspaceId: string;
  detail: OfficeWorkspaceDetail | null;
  loading: boolean;
  error: string;
};

type Props = {
  account: AccountDto;
  api: ApiClient;
  workspaceId: string;
  page?: OfficePage | 'overview' | 'alias';
  requestedOfficeId?: string;
  mutationPending: boolean;
  mutationLock: RefObject<boolean>;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onBackToCompanies: () => void;
  onOpenSecurity: () => void;
  renderAccountSettings: (tab: AccountSettingsTab) => ReactNode;
  onReauthenticate: (password: string) => Promise<AccountDto | null>;
  onWorkspaceUpdated: (workspace: OfficeWorkspaceDetail) => void;
  onLeft: () => void;
  onUnauthorized: (notice?: string) => void;
  onOfficeConnectionChange: (connected: boolean) => void;
};

export function CompanyOverview({
  account,
  api,
  workspaceId,
  page = 'entry',
  requestedOfficeId,
  mutationPending,
  mutationLock,
  runMutation,
  onBackToCompanies,
  onOpenSecurity,
  renderAccountSettings,
  onReauthenticate,
  onWorkspaceUpdated,
  onLeft,
  onUnauthorized,
  onOfficeConnectionChange,
}: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const [snapshot, setSnapshot] = useState<DetailSnapshot | null>(null);
  const requestGeneration = useRef(0);
  const requestController = useRef<AbortController | null>(null);
  const lastRefreshAt = useRef(0);
  const refreshRef = useRef<(deferLoading?: boolean) => Promise<void>>(() => Promise.resolve());
  const unauthorizedRef = useRef(onUnauthorized);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const visibleSnapshot = snapshot?.workspaceId === workspaceId ? snapshot : null;
  const detail = visibleSnapshot?.detail ?? null;
  const canManageWorkspace = detail?.role === 'owner' || detail?.role === 'admin';
  const loading = visibleSnapshot?.loading ?? true;
  const error = visibleSnapshot?.error ?? '';
  useEffect(() => {
    unauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  const cancelRequest = useCallback(() => {
    requestGeneration.current += 1;
    requestController.current?.abort();
    requestController.current = null;
  }, []);

  const refresh = useCallback(
    async (deferLoading = false) => {
      const generation = ++requestGeneration.current;
      requestController.current?.abort();
      const controller = new AbortController();
      requestController.current = controller;
      lastRefreshAt.current = Date.now();
      if (!deferLoading) {
        setSnapshot((current) => ({
          workspaceId,
          detail: current?.workspaceId === workspaceId ? current.detail : null,
          loading: true,
          error: '',
        }));
      }

      try {
        const result = await api.workspaceDetail(workspaceId, controller.signal);
        if (generation !== requestGeneration.current) return;
        if (result.id !== workspaceId) throw new Error('Company response mismatch');
        setSnapshot({ workspaceId, detail: result, loading: false, error: '' });
      } catch (caught) {
        if (generation !== requestGeneration.current || controller.signal.aborted) return;
        if (caught instanceof ApiError && caught.code === 'stale_response') return;
        if (
          caught instanceof ApiError &&
          ((caught.status === 401 && caught.code !== 'invalid_credentials') ||
            caught.code === 'csrf_rejected')
        ) {
          unauthorizedRef.current('Your session changed. Sign in again to continue.');
        } else if (caught instanceof ApiError && (caught.status === 403 || caught.status === 404)) {
          setSnapshot({
            workspaceId,
            detail: null,
            loading: false,
            error: 'Company not found or access denied.',
          });
        } else {
          setSnapshot({
            workspaceId,
            detail: null,
            loading: false,
            error: messageForApi(caught),
          });
        }
      } finally {
        if (generation === requestGeneration.current) requestController.current = null;
      }
    },
    [api, workspaceId],
  );

  useEffect(() => {
    lastRefreshAt.current = Date.now();
    void Promise.resolve().then(() => refresh(true));
    return cancelRequest;
  }, [cancelRequest, refresh]);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    const refreshIfNeeded = () => {
      if (document.visibilityState === 'hidden' || mutationLock.current) return;
      if (Date.now() - lastRefreshAt.current < 30_000) return;
      void refreshRef.current();
    };
    window.addEventListener('focus', refreshIfNeeded);
    document.addEventListener('visibilitychange', refreshIfNeeded);
    return () => {
      window.removeEventListener('focus', refreshIfNeeded);
      document.removeEventListener('visibilitychange', refreshIfNeeded);
    };
  }, [mutationLock]);

  useEffect(() => {
    titleRef.current?.focus();
  }, [loading, error, page]);
  if (detail && requestedOfficeId && requestedOfficeId !== detail.officeId) {
    return (
      <main className="dashboard">
        <section id="main-content" className="dashboard-body">
          <h1 tabIndex={-1}>Office not found or access denied</h1>
          <AppLink to="/companies">Back to companies</AppLink>
        </section>
      </main>
    );
  }
  if (detail && page === 'alias')
    return <Navigate replace to={officePath(workspaceId, detail.officeId, 'entry')} />;
  const legacyPanels: Partial<Record<OfficePage, OfficePanel>> = {
    chat: 'messages',
    activity: 'activity',
    invitations: canManageWorkspace ? 'invitations' : 'profile',
    settings: canManageWorkspace ? 'workspace' : 'profile',
  };
  if (detail && requestedOfficeId && page !== 'overview' && page !== 'alias') {
    const panel = legacyPanels[page];
    if (panel || page === 'calendar') {
      const entry = officePath(workspaceId, detail.officeId, 'entry');
      return <Navigate replace to={panel ? `${entry}?panel=${panel}` : entry} />;
    }
  }

  function renderWorkspaceSettings(workspace: OfficeWorkspaceDetail, embedded = false) {
    return (
      <SpaceSettings
        key={workspaceId}
        embedded={embedded}
        account={account}
        api={api}
        workspace={workspace}
        mutationPending={mutationPending}
        runMutation={runMutation}
        onReauthenticate={onReauthenticate}
        onUnauthorized={onUnauthorized}
        onBack={() => navigate(officePath(workspaceId, workspace.officeId, 'entry'))}
        onLeft={onLeft}
        onUpdated={(updated) => {
          setSnapshot((current) =>
            current?.workspaceId === workspaceId ? { ...current, detail: updated } : current,
          );
          onWorkspaceUpdated(updated);
        }}
      />
    );
  }

  if (detail && page === 'settings') return renderWorkspaceSettings(detail);
  if (detail && page !== 'overview' && canOpenOfficePreview(detail, workspaceId, false, error)) {
    return (
      <Suspense
        fallback={
          <div className="app-shell" role="status">
            Loading office…
          </div>
        }
      >
        <LazyCompanyOfficePreview
          key={`${account.id}:${detail.id}`}
          routePage={page === 'alias' ? 'entry' : page}
          onNavigatePage={(next, replace = false) =>
            navigate(
              {
                pathname: officePath(workspaceId, detail.officeId, next),
                search: page === 'entry' && next === 'office' ? location.search : '',
              },
              { replace },
            )
          }
          account={account}
          api={api}
          detail={detail}
          mutationPending={mutationPending}
          runMutation={runMutation}
          onUnauthorized={onUnauthorized}
          onOfficeConnectionChange={onOfficeConnectionChange}
          onBack={onBackToCompanies}
          renderAccountSettings={renderAccountSettings}
          renderWorkspaceSettings={() => renderWorkspaceSettings(detail, true)}
        />
      </Suspense>
    );
  }

  return (
    <main className="dashboard" data-workspace-id={workspaceId}>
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
          <AppLink to="/account/profile" className="dashboard-secondary">
            Profile
          </AppLink>
          <AppLink
            to="/account/security"
            className="dashboard-secondary"
            disabled={mutationPending}
            onNavigate={onOpenSecurity}
          >
            Account security
          </AppLink>
          <AppLink
            to="/companies"
            className="dashboard-secondary"
            disabled={mutationPending}
            onNavigate={onBackToCompanies}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            Back to companies
          </AppLink>
        </div>
      </header>

      <div id="main-content" className="dashboard-body company-overview-content" tabIndex={-1}>
        <section className="dashboard-heading">
          <div>
            <h1 ref={titleRef} tabIndex={-1}>
              {loading ? 'Loading company…' : detail ? detail.name : 'Could not open company'}
            </h1>
          </div>
        </section>

        {!loading && detail && page === 'overview' && (
          <section
            className="dashboard-info-panel company-overview-panel"
            aria-label="Company office"
          >
            <span className="dashboard-company-logo" aria-hidden="true">
              <Building2 size={18} />
            </span>
            <p className="dashboard-company-members">
              <Users size={16} aria-hidden="true" />
              {detail.memberCount} {detail.memberCount === 1 ? 'member' : 'members'} ·{' '}
              {workspaceRoleLabel(detail.role)}
            </p>
            <div className="company-overview-actions">
              <AppLink
                className="dashboard-create"
                disabled={mutationPending}
                to={officePath(workspaceId, detail.officeId, 'entry')}
              >
                Open office <ArrowRight size={16} aria-hidden="true" />
              </AppLink>
              <AppLink
                className="dashboard-secondary"
                disabled={mutationPending}
                to={companySettingsPath(workspaceId)}
              >
                <Settings size={16} aria-hidden="true" />
                {canManageWorkspace ? 'Space settings' : 'Membership'}
              </AppLink>
            </div>
          </section>
        )}
        {error && (
          <p className="account-message is-error" role="alert">
            {error}
          </p>
        )}

        {loading ? (
          <section className="dashboard-info-panel company-detail-state" role="status">
            {page === 'overview' ? 'Loading company details…' : 'Opening office…'}
          </section>
        ) : error ? (
          <section className="dashboard-info-panel company-detail-state">
            <button
              className="dashboard-create"
              type="button"
              disabled={mutationPending}
              onClick={() => void refresh()}
            >
              Try again
            </button>
          </section>
        ) : null}
      </div>
    </main>
  );
}
