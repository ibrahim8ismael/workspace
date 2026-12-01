import { createRoot } from 'react-dom/client';
import { config } from 'zod';
import './styles.css';

// Configure Zod before loading the app's schemas so it never probes for eval.
config({ jitless: true });

const params = new URLSearchParams(location.search);
const root = createRoot(document.getElementById('root')!);
if (import.meta.env.DEV && params.get('commons-preview') === '1') {
  void import('./commons-preview/CommonsPreview')
    .then(({ CommonsPreview }) => root.render(<CommonsPreview />))
    .catch(() => root.render(<p role="alert">Could not load the Commons preview.</p>));
} else {
  void import('./src/features/auth/AuthApp')
    .then(({ default: AuthApp }) => root.render(<AuthApp />))
    .catch(() =>
      root.render(<p role="alert">Could not load Open Office. Refresh to try again.</p>),
    );
}
