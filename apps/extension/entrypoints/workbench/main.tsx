import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from '@/src/workbench/App';
import '@/src/workbench/styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
