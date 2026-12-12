export type RuntimeMessage = { type: 'queue:kick' };

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'queue:kick';
}

export function kickBookmarkQueue(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'queue:kick' };
  return browser.runtime.sendMessage(message);
}
