import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { I18nProvider } from './i18n/I18nContext';
import '@fontsource-variable/bricolage-grotesque';
import './styles/index.css';

// A rollout has to be visible without the user clearing storage. The worker is
// built with skipWaiting + clientsClaim, so a new build activates as soon as it
// installs; `controllerchange` then fires and we reload once to pick up the new
// index.html and its hashed assets. The reloading guard stops the loop that
// clientsClaim would otherwise cause on first-ever install.
let reloading = false;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
}
registerSW({ immediate: true });

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>
);
