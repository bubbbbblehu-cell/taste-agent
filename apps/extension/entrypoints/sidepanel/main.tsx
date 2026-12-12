import React from 'react';
import ReactDOM from 'react-dom/client';

function SidePanelApp() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 16 }}>
      <h1 style={{ fontSize: 18, margin: '0 0 8px' }}>Taste Agent</h1>
      <p style={{ fontSize: 13, color: '#555', margin: 0 }}>
        Day 1 骨架已就绪。接下来请按 docs/DEVELOPMENT_PLAN.md 推进采集器、审美胶囊工作台与本地 MCP 同步。
      </p>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>
);
