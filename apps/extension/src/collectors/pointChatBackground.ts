import {
  askPointChat,
  canonicalizeUrl,
  detectSocialPlatform,
  PointContextSchema,
  type PointCommand,
  type PointContext,
  type TokenUsage,
} from '@taste-agent/core';
import { db, getModelSettings, recordTokenUsage } from '../storage/db';
import { captureCurrentTab, type CurrentPage } from './activeTab';
import { cropImageBlobToRect } from './extractSocialPost';
import { compressToWebp } from './image';
import { startPointPicker, stopPointPicker, type PickedPayload } from './pointPicker';
import { quickCapture } from './quickCapture';
import { mediaRecord, saveCapture } from './saveAsset';

export const POINT_CHAT_STATE_KEY = 'pointChatState';

export interface PointChatSessionState {
  picking: boolean;
  tabId?: number;
  context?: PointContext;
  error?: string;
}

let pickingTabId: number | undefined;

async function readState(): Promise<PointChatSessionState> {
  const stored = (await browser.storage.session.get(POINT_CHAT_STATE_KEY))[POINT_CHAT_STATE_KEY] as
    | PointChatSessionState
    | undefined;
  return stored ?? { picking: false };
}

async function writeState(next: PointChatSessionState): Promise<void> {
  await browser.storage.session.set({ [POINT_CHAT_STATE_KEY]: next });
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${blob.type || 'image/webp'};base64,${btoa(binary)}`;
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handlePointPicked(
  payload: PickedPayload,
  senderTab?: { id?: number; windowId?: number; url?: string }
): Promise<void> {
  if (senderTab?.id === undefined || senderTab.windowId === undefined) return;
  if (pickingTabId !== undefined && senderTab.id !== pickingTabId) return;
  pickingTabId = undefined;

  const previous = await readState();
  if (payload.cancelled || !payload.rect || !payload.mode) {
    await writeState({ ...previous, picking: false, tabId: undefined, error: undefined });
    return;
  }

  try {
    const page: CurrentPage = {
      tabId: senderTab.id,
      windowId: senderTab.windowId,
      url: senderTab.url ?? payload.url,
    };
    const dataUrl = await captureCurrentTab(page);
    const screenshotBlob = await (await fetch(dataUrl)).blob();
    const cropped = await cropImageBlobToRect(screenshotBlob, payload.rect, payload.viewport);
    const imageDataUrl = await blobToDataUrl(cropped.blob);
    const context = PointContextSchema.parse({
      url: payload.url,
      pageTitle: payload.pageTitle || new URL(payload.url).hostname,
      mode: payload.mode,
      selector: payload.selector,
      tagName: payload.tagName,
      textSnippet: payload.textSnippet,
      styles: payload.styles,
      imageDataUrl,
    });
    await writeState({ picking: false, tabId: senderTab.id, context, error: undefined });
  } catch (err) {
    await writeState({
      ...previous,
      picking: false,
      tabId: undefined,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function appendNote(existing: string | undefined, addition: string): string {
  const clean = addition.trim();
  const base = existing?.trim();
  if (!base) return clean;
  if (base.includes(clean)) return base;
  return `${base}\n${clean}`.slice(0, 2000);
}

export async function handlePointCommand(
  command: PointCommand
): Promise<{ reply?: string; usage?: TokenUsage; message?: string } | void> {
  if (command.type === 'point:start') {
    const tab = await browser.tabs.get(command.tabId).catch(() => undefined);
    if (
      !tab ||
      tab.id === undefined ||
      tab.windowId === undefined ||
      !tab.url ||
      !/^https?:/i.test(tab.url)
    ) {
      throw new Error('请先切到需要指向的普通网页标签页');
    }
    pickingTabId = tab.id;
    const previous = await readState();
    await writeState({ ...previous, picking: true, tabId: tab.id, error: undefined });
    try {
      await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: startPointPicker,
        injectImmediately: true,
      });
    } catch (err) {
      pickingTabId = undefined;
      await writeState({ ...previous, picking: false, tabId: undefined });
      throw new Error(`无法在此页面开启指向模式：${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  if (command.type === 'point:cancel') {
    const targetTab = command.tabId ?? pickingTabId;
    pickingTabId = undefined;
    if (targetTab !== undefined) {
      await browser.scripting
        .executeScript({ target: { tabId: targetTab }, func: stopPointPicker, injectImmediately: true })
        .catch(() => undefined);
    }
    const previous = await readState();
    await writeState({ ...previous, picking: false, tabId: undefined, error: undefined });
    return;
  }

  if (command.type === 'point:clear') {
    pickingTabId = undefined;
    await writeState({ picking: false });
    return;
  }

  if (command.type === 'point:ask') {
    const settings = await getModelSettings();
    const config = settings[command.modelRole];
    if (!config.apiKey.trim() || !config.model.trim()) {
      throw new Error(`请先在工作台设置页填写${command.modelRole === 'parse' ? '解析模型' : '编译模型'}的 API Key`);
    }
    const result = await askPointChat(config, {
      context: command.context,
      history: command.history,
      question: command.question,
    });
    await recordTokenUsage({
      operation: 'point_chat',
      label: command.context.pageTitle,
      config,
      usage: result.usage,
    }).catch(() => undefined);
    return { reply: result.reply, usage: result.usage };
  }

  if (command.type === 'point:save_note') {
    const canonical = canonicalizeUrl(command.url);
    const existing = canonical ? await db.assets.where('canonicalUrl').equals(canonical).first() : undefined;
    if (existing) {
      const nextNote = {
        likes: command.kind === 'likes' ? appendNote(existing.userNote?.likes, command.text) : existing.userNote?.likes,
        dislikes:
          command.kind === 'dislikes' ? appendNote(existing.userNote?.dislikes, command.text) : existing.userNote?.dislikes,
      };
      await db.assets.update(existing.id, { userNote: nextNote });
      return { message: `已追加到「${existing.title}」的${command.kind === 'likes' ? '喜欢' : '避开'}批注` };
    }

    // Try standard quickCapture for regular pages first; fallback to saving the cropped region directly.
    if (command.tabId !== undefined && !detectSocialPlatform(command.url)) {
      try {
        await quickCapture({
          type: 'capture:quick',
          tabId: command.tabId,
          url: command.url,
          likes: command.kind === 'likes' ? command.text : undefined,
          dislikes: command.kind === 'dislikes' ? command.text : undefined,
        });
        return { message: `已收录当前页面并保存${command.kind === 'likes' ? '喜欢' : '避开'}批注` };
      } catch {
        // Fallback below saves the cropped visual context cleanly.
      }
    }

    if (!command.imageDataUrl) {
      throw new Error('未能保存批注，请先收录当前页面');
    }
    const frame = await compressToWebp(command.imageDataUrl);
    const id = crypto.randomUUID();
    const record = mediaRecord(id, frame);
    const social = detectSocialPlatform(command.url);
    const host = new URL(command.url).hostname.replace(/^www\./, '');
    await saveCapture(
      {
        id,
        sourcePlatform: social ?? 'web',
        sourceEntry: social ?? 'quick_capture',
        sourcePath: social ? ['指向对话'] : [host],
        mediaType: 'image',
        canonicalUrl: `local://point/${await sha256Hex(frame.blob)}`,
        sourceUrl: command.url,
        title: command.pageTitle || host,
        userNote: {
          likes: command.kind === 'likes' ? command.text : undefined,
          dislikes: command.kind === 'dislikes' ? command.text : undefined,
        },
        capturedAt: record.createdAt,
        localMedia: {},
        status: 'pending',
        capsuleIds: [],
      },
      [record],
      undefined,
      true
    );
    return { message: `已将指向区域收录并写入${command.kind === 'likes' ? '喜欢' : '避开'}批注` };
  }

  if (command.type === 'point:save_rule') {
    const capsule = await db.capsules.get(command.capsuleId);
    if (!capsule) throw new Error('未找到目标审美胶囊');
    const now = new Date().toISOString();
    const rule = {
      id: crypto.randomUUID(),
      text: command.text.trim(),
      pinned: command.pinned,
      userAuthored: true,
    };
    const nextList = [...capsule.constitution[command.kind], rule];
    await db.capsules.update(capsule.id, {
      constitution: {
        ...capsule.constitution,
        [command.kind]: nextList,
      },
      constitutionUpdatedAt: now,
      updatedAt: now,
    });
    const label = command.kind === 'principles' ? '原则' : '禁令';
    return { message: `已加入「${capsule.name}」的${label}${command.pinned ? '（已锁定）' : ''}` };
  }
}
