import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { InkDefs } from './components/Ink';
import { registerServiceWorker } from './lib/push';
import './styles.css';

// Push-only service worker (turn alerts). No caching; see public/sw.js.
registerServiceWorker();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <InkDefs />
    <App />
  </React.StrictMode>,
);
