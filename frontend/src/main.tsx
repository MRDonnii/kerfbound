import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { restoreDrafts } from './state/doc';
import { startMachine } from './state/machine';
import { handleKey } from './state/shortcuts';
import './styles.css';

void restoreDrafts();
startMachine();
window.addEventListener('keydown', handleKey);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
