import type { ReactNode } from 'react';
import { LayoutGrid, LockKeyhole } from 'lucide-react';
import { PRODUCT_NAME } from '../../brand';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="dashboard auth-page">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
      >
        Skip to main content
      </a>
      <header className="dashboard-bar auth-topbar">
        <a className="dashboard-brand" href="/" aria-label={`${PRODUCT_NAME} home`}>
          <span className="workspace-logo" aria-hidden="true">
            <LayoutGrid size={18} />
          </span>
          <strong>{PRODUCT_NAME}</strong>
        </a>
        <div className="auth-topbar-note">
          <LockKeyhole size={15} aria-hidden="true" />
          Private team workspace
        </div>
      </header>
      {children}
    </main>
  );
}
