import '@fontsource-variable/atkinson-hyperlegible-next';
import './index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AppRoutes } from './App.tsx';
import { ROUTER_OPTIONS } from './lib/router.ts';
import { createQueryClient } from './lib/queryClient.ts';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('index.html is missing the #root element');
}

const queryClient = createQueryClient();

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Page changes render at once, not as React transitions: see ROUTER_OPTIONS. */}
      <BrowserRouter {...ROUTER_OPTIONS}>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
