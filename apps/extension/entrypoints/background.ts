import { ANALYSIS_ALARM, runAnalysisQueue } from '@/src/analysis/analysisQueue';
import { QUEUE_ALARM, runBookmarkQueue } from '@/src/collectors/bookmarkQueue';
import { CURATOR_ALARM, ensureCuratorAlarm, maybeRunAutoScout, syncCuratorBadge } from '@/src/curator/scheduler';
import { registerContextMenus } from '@/src/collectors/contextMenuCapture';
import { handlePointCommand, handlePointPicked } from '@/src/collectors/pointChatBackground';
import type { PickedPayload } from '@/src/collectors/pointPicker';
import { captureVideoKeyframes } from '@/src/collectors/videoKeyframeCapture';
import { HarvestCommandSchema, PointCommandSchema, QuickCaptureSchema, HttpUrlSchema } from '@taste-agent/core';
import { quickCapture } from '@/src/collectors/quickCapture';
import {
  connectHarvest,
  handleHarvestCommand,
  openSocialPlatformTab,
  pauseHarvest,
  resetInterruptedHarvest,
} from '@/src/harvest/background';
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

type SidePanelApi = {
  open(options: { windowId: number }): Promise<void>;
  setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
};

function respond<T>(result: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  return result.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  );
}

export default defineBackground(() => {
  const sidePanel = (globalThis as { chrome?: { sidePanel?: SidePanelApi } }).chrome?.sidePanel;
  void sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

  browser.action.onClicked.addListener((tab) => {
    if (sidePanel && tab.windowId !== undefined && tab.url && HttpUrlSchema.safeParse(tab.url).success) {
      void sidePanel.open({ windowId: tab.windowId }).catch(() => openWorkbench());
    } else {
      void openWorkbench();
    }
  });
  browser.commands.onCommand.addListener((command, tab) => {
    if (command === 'quick-capture' && tab?.windowId !== undefined && sidePanel) {
      void sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
    }
  });

  browser.runtime.onConnect.addListener(connectHarvest);
  registerContextMenus();
  browser.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void pauseHarvest('已暂停，请回到原收藏页再继续', (page) => page.windowId === windowId && page.tabId !== tabId);
  });
  browser.windows.onFocusChanged.addListener((windowId) => {
    void pauseHarvest('已暂停，请回到原收藏页再继续', (page) => page.windowId !== windowId);
  });
  void resetInterruptedHarvest();

  browser.runtime.onMessage.addListener((message: unknown, sender: { url?: string; tab?: { id?: number; windowId?: number; url?: string } }) => {
    if (sender.url === browser.runtime.getURL('/sidepanel.html')) {
      const harvest = HarvestCommandSchema.safeParse(message);
      if (harvest.success) return respond(handleHarvestCommand(harvest.data));
      const capture = QuickCaptureSchema.safeParse(message);
      if (capture.success) return respond(quickCapture(capture.data));
      const point = PointCommandSchema.safeParse(message);
      if (point.success) return respond(handlePointCommand(point.data));
    }
    if (
      typeof message === 'object' &&
      message !== null &&
      (message as { type?: unknown }).type === 'point:picked'
    ) {
      void handlePointPicked(message as PickedPayload, sender.tab);
      return undefined;
    }
    if (!isRuntimeMessage(message)) return undefined;
    if (message.type === 'queue:kick') void runBookmarkQueue();
    if (message.type === 'analysis:kick') void runAnalysisQueue();
    if (message.type === 'curator:sync_badge') void syncCuratorBadge();
    if (message.type === 'social:open') {
      const allowed =
        sender.url === browser.runtime.getURL('/workbench.html') ||
        sender.url === browser.runtime.getURL('/sidepanel.html');
      if (allowed) return respond(openSocialPlatformTab(message.platform, message.windowId));
    }
    if (message.type === 'video:capture_keyframes' && sender.url === browser.runtime.getURL('/workbench.html')) {
      return respond(captureVideoKeyframes(message.assetId, message.windowId));
    }
    return undefined;
  });

  browser.runtime.onStartup.addListener(() => {
    void runBookmarkQueue();
    void runAnalysisQueue();
    void ensureCuratorAlarm();
    void syncCuratorBadge();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === QUEUE_ALARM) void runBookmarkQueue();
    if (alarm.name === ANALYSIS_ALARM) void runAnalysisQueue();
    if (alarm.name === CURATOR_ALARM) void maybeRunAutoScout();
  });

  void runBookmarkQueue();
  void runAnalysisQueue();
  void ensureCuratorAlarm();
  void syncCuratorBadge();
});
