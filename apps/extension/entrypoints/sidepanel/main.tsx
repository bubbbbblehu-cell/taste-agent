import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/src/workbench/styles.css';
import { Button } from '@/src/workbench/ui';

function SidePanelApp() {
  return (
    <main className="p-5">
      <h1 className="text-[15px] font-semibold tracking-tight">Taste Agent</h1>
      <p className="mt-2 text-[13px] leading-6 text-muted">素材收件箱、书签导入和模型设置都在全屏工作台里。</p>
      <Button
        variant="primary"
        className="mt-4"
        onClick={() => void browser.tabs.create({ url: browser.runtime.getURL('/workbench.html') })}
      >
        打开工作台
      </Button>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>
);
