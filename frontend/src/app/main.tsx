import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardEventsProvider } from '@/features/dashboard-sync/dashboard-events';
import { DashboardErrorBoundary } from './dashboard-error-boundary';
import { App } from './app';
import '@/styles/dashboard.css';

const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false, networkMode: 'always' } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DashboardErrorBoundary>
      <QueryClientProvider client={client}>
        <DashboardEventsProvider>
          <App />
        </DashboardEventsProvider>
      </QueryClientProvider>
    </DashboardErrorBoundary>
  </StrictMode>,
);
