import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProviders } from './app/providers';
import { App } from './App';
import './styles/index.css';

const root = document.getElementById('root');

if (!root) {
  throw new Error('找不到應用程式根節點');
}

createRoot(root).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
);
