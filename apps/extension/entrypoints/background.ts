import { ANALYSIS_ALARM, runAnalysisQueue } from '@/src/analysis/analysisQueue';
import { QUEUE_ALARM, runBookmarkQueue } from '@/src/collectors/bookmarkQueue';
import { isRuntimeMessage } from '@/src/messages';

async function openWorkbench(): Promise<void> {
  const url = browser.runtime.getURL('/workbench.html');
  try {
    // Match by prefix instead of a tabs.query url pattern: chrome-extension:// is not
    // accepted as a match pattern on every Chrome version.
    const existing = (await browser.tabs.query({})).find((tab) => tab.url?.startsWith(url));
    if (existing?.id !== undefined) {
      await browser.tabs.update(existing.id, { active: true });
      if (existing.windowId !== undefined) {
        await browser.windows.update(existing.windowId, { focused: true });
      }
      return;
    }
  } catch (err) {
    console.warn('[taste-agent] Could not focus an existing workbench tab', err);
  }
  await browser.tabs.create({ url });
}

type SidePanelApi = { setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void> };

export default defineBackground(() => {
  // The toolbar icon opens the workbench; it must never be captured by the side panel.
  const sidePanel = (globalThis as { chrome?: { sidePanel?: SidePanelApi } }).chrome?.sidePanel;
  void sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

  browser.action.onClicked.addListener(() => {
    void openWorkbench();
  });

  browser.runtime.onMessage.addListener((message: unknown) => {
    if (!isRuntimeMessage(message)) return undefined;
    if (message.type === 'queue:kick') void runBookmarkQueue();
    if (message.type === 'analysis:kick') void runAnalysisQueue();
    return undefined;
  });

  browser.runtime.onStartup.addListener(() => {
    void runBookmarkQueue();
    void runAnalysisQueue();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === QUEUE_ALARM) void runBookmarkQueue();
    if (alarm.name === ANALYSIS_ALARM) void runAnalysisQueue();
  });

  void runBookmarkQueue();
  void runAnalysisQueue();
});
