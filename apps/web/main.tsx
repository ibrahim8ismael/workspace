import { createRoot } from 'react-dom/client';
import { config } from 'zod';
import './styles.css';

// Configure Zod before loading the app's schemas so it never probes for eval.
config({ jitless: true });

const params = new URLSearchParams(location.search);
const root = createRoot(document.getElementById('root')!);
if (
  (import.meta.env.DEV || import.meta.env.VITE_GATHER_MAP_PREVIEW === 'true') &&
  params.get('gather-map-preview') === '1'
) {
  void import('./src/gather-preview/GatherMapPreview')
    .then(({ GatherMapPreview }) => root.render(<GatherMapPreview />))
    .catch((error: unknown) => {
      console.error('Could not load the Gather map preview.', error);
      root.render(<p role="alert">Could not load the Gather map preview.</p>);
    });
} else if (import.meta.env.DEV && params.get('commons-preview') === '1') {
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
