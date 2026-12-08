import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, CircleUserRound, LogOut, Shield } from 'lucide-react';
import type { AccountDto } from '@gather/contracts';
import { AppLink } from '../../routing/AppLink';
import { ApiClient, ApiError } from '../../lib/api';
import { PRODUCT_NAME } from '../../brand';
import { messageForApi } from './messages';

type Props = {
  embedded?: boolean;
  account: AccountDto;
  children?: ReactNode;
  api: ApiClient;
  mutationPending: boolean;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onBack: () => void;
  onAccountUpdated: (account: AccountDto) => void;
  onSignedOut: (notice: string) => void;
  onUnauthorized: () => void;
};

function formatVerifiedDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value));
}

export function AccountProfile({
  embedded = false,
  account,
  children,
  api,
  mutationPending,
  runMutation,
  onBack,
  onAccountUpdated,
  onSignedOut,
  onUnauthorized,
}: Props) {
  const [displayName, setDisplayName] = useState(account.displayName);
  const [editingName, setEditingName] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setStatus('');
    try {
      const updated = await runMutation(() => api.updateProfileName(displayName));
      onAccountUpdated(updated);
      setDisplayName(updated.displayName);
      setEditingName(false);
      setStatus('Your name was updated.');
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'stale_response') return;
      if (caught instanceof ApiError && caught.status === 401) {
        onUnauthorized();
        return;
      }
      setError(messageForApi(caught));
    }
  }

  async function signOut() {
    setError('');
    setStatus('');
    try {
      await runMutation(() => api.logout());
      onSignedOut('You signed out. Sign in again to continue.');
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'stale_response') return;
      if (caught instanceof ApiError && caught.status === 401) {
        onUnauthorized();
        return;
      }
      setError(messageForApi(caught));
    }
  }

  const Container = embedded ? 'div' : 'main';
  return (
    <Container className={embedded ? 'office-popup-account' : 'dashboard'}>
      {!embedded && (
        <>
          <a className="skip-link" href="#main-content">
            Skip to main content
          </a>
          <header className="dashboard-bar">
            <AppLink
              className="dashboard-brand"
              to="/companies"
              aria-label={`${PRODUCT_NAME} home`}
            >
              <span className="workspace-logo" aria-hidden="true">
                <CircleUserRound size={19} />
              </span>
              <strong>{PRODUCT_NAME}</strong>
            </AppLink>
            <div className="dashboard-account-actions">
              <AppLink to="/account/security" className="dashboard-secondary">
                <Shield size={15} aria-hidden="true" />
                Account security
              </AppLink>
              <AppLink to="/companies" className="dashboard-secondary" onNavigate={onBack}>
                <ArrowLeft size={15} aria-hidden="true" />
                Back to companies
              </AppLink>
            </div>
          </header>
        </>
      )}

      <div
        id={embedded ? undefined : 'main-content'}
        className="dashboard-body account-profile-body"
        tabIndex={-1}
      >
        <section className="dashboard-heading">
          <div>
            <h1>Your profile</h1>
            <p>Your account details.</p>
          </div>
        </section>

        {error && (
          <p className="account-message is-error" role="alert">
            {error}
          </p>
        )}
        {status && (
          <p className="account-message" role="status">
            {status}
          </p>
        )}

        <section className="account-profile-card" aria-label="Profile details">
          <div className="account-profile-summary">
            <span className="account-profile-avatar" aria-hidden="true">
              {account.displayName.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <h2>{account.displayName}</h2>
              <p>{account.email}</p>
            </div>
          </div>
          <dl className="account-profile-details">
            <div>
              <dt>Name</dt>
              <dd>
                {editingName ? (
                  <form
                    className="account-profile-name-form"
                    onSubmit={(event) => void saveName(event)}
                  >
                    <label htmlFor="profile-display-name">Display name</label>
                    <input
                      id="profile-display-name"
                      name="displayName"
                      autoFocus
                      autoComplete="name"
                      minLength={2}
                      maxLength={80}
                      required
                      value={displayName}
                      disabled={mutationPending}
                      onChange={(event) => setDisplayName(event.currentTarget.value)}
                    />
                    <span className="account-profile-name-actions">
                      <button
                        className="primary"
                        type="submit"
                        disabled={mutationPending || displayName.trim() === account.displayName}
                      >
                        {mutationPending ? 'Saving…' : 'Save'}
                      </button>
                      <button
                        className="dashboard-secondary"
                        type="button"
                        disabled={mutationPending}
                        onClick={() => {
                          setDisplayName(account.displayName);
                          setEditingName(false);
                          setError('');
                        }}
                      >
                        Cancel
                      </button>
                    </span>
                  </form>
                ) : (
                  <span className="account-profile-name-value">
                    {account.displayName}
                    <button
                      className="dashboard-secondary account-profile-edit"
                      type="button"
                      disabled={mutationPending}
                      onClick={() => {
                        setDisplayName(account.displayName);
                        setEditingName(true);
                        setStatus('');
                      }}
                    >
                      Edit name
                    </button>
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{account.email}</dd>
            </div>
            <div>
              <dt>Email status</dt>
              <dd>
                <time dateTime={account.verifiedAt}>
                  Verified · {formatVerifiedDate(account.verifiedAt)}
                </time>
              </dd>
            </div>
          </dl>
          <div className="account-profile-footer">
            <button
              className="account-profile-signout"
              type="button"
              disabled={mutationPending}
              onClick={() => void signOut()}
            >
              <LogOut size={16} aria-hidden="true" />
              {mutationPending ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </section>
      </div>
      {children}
    </Container>
  );
}
