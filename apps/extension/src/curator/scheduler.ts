import type { CuratorScheduleFrequency } from '@taste-agent/core';
import { db, getCuratorSchedule, getModelSettings, saveCuratorSchedule } from '../storage/db';
import { runCuratorDiscovery } from './runner';

export const CURATOR_ALARM = 'taste-feed-auto-scout';

const FREQUENCY_INTERVAL_MS: Record<Exclude<CuratorScheduleFrequency, 'off'>, number> = {
  daily: 24 * 60 * 60 * 1000,
  '3days': 3 * 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

let autoRunning = false;

/**
 * Updates the Chrome extension toolbar badge with the current unread Taste Feed count.
 */
export async function syncCuratorBadge(): Promise<void> {
  try {
    const count = await db.curatorCandidates.where('status').equals('pending').count();
    await browser.action.setBadgeText({ text: count > 0 ? String(Math.min(99, count)) : '' });
    if (count > 0) {
      await browser.action.setBadgeBackgroundColor({ color: '#E62516' });
    }
  } catch {
    // Ignore when called outside extension context
  }
}

/**
 * Ensures the periodic MV3 alarm is registered so Chrome wakes the Service Worker
 * hourly to check if Auto-Scout is due.
 */
export async function ensureCuratorAlarm(): Promise<void> {
  try {
    const existing = await browser.alarms.get(CURATOR_ALARM);
    if (!existing) {
      await browser.alarms.create(CURATOR_ALARM, {
        delayInMinutes: 2,
        periodInMinutes: 60,
      });
    }
  } catch {
    // Ignore if alarms API unavailable
  }
}

/**
 * Background Auto-Scout check.
 * Guardrails:
 *   - Runs ONLY when `schedule.frequency !== 'off'`
 *   - Runs ONLY when Layer-1 parse API key is configured
 *   - Runs at most once per configured interval (24h / 3d / 7d)
 *   - Records `lastAutoRunAt` even on error so transient failures never retry-loop or burn tokens
 */
export async function maybeRunAutoScout(): Promise<void> {
  if (autoRunning) return;
  const schedule = await getCuratorSchedule();
  if (schedule.frequency === 'off') {
    await syncCuratorBadge();
    return;
  }

  const intervalMs = FREQUENCY_INTERVAL_MS[schedule.frequency];
  const lastMs = schedule.lastAutoRunAt ? Date.parse(schedule.lastAutoRunAt) : 0;
  if (Number.isFinite(lastMs) && lastMs > 0 && Date.now() - lastMs < intervalMs) {
    await syncCuratorBadge();
    return;
  }

  const settings = await getModelSettings();
  if (!settings.parse.apiKey.trim()) {
    return;
  }

  autoRunning = true;
  const now = new Date().toISOString();
  try {
    await runCuratorDiscovery({
      mode: 'capsule',
      capsuleId: schedule.capsuleId,
    });
    await saveCuratorSchedule({
      ...schedule,
      lastAutoRunAt: now,
      lastAutoError: undefined,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await saveCuratorSchedule({
      ...schedule,
      lastAutoRunAt: now,
      lastAutoError: msg.slice(0, 180),
    });
  } finally {
    autoRunning = false;
    await syncCuratorBadge();
  }
}
