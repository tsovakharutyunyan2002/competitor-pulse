import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Overview } from './overview/Overview.tsx';
import { REFRESH_MS } from './shared/api.ts';
import './styles.css';
import { Timeline } from './timeline/Timeline.tsx';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchInterval: REFRESH_MS } } });

function App() {
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <img src="/logo.svg" alt="" width="32" height="32" />
          CompetitorPulse
        </Link>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/competitors/:id" element={<Timeline />} />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
