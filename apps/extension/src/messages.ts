export type RuntimeMessage = { type: 'queue:kick' } | { type: 'analysis:kick' };

const MESSAGE_TYPES = new Set<string>(['queue:kick', 'analysis:kick']);

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    MESSAGE_TYPES.has(String((value as { type?: unknown }).type))
  );
}

export function kickBookmarkQueue(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'queue:kick' };
  return browser.runtime.sendMessage(message);
}

export function kickAnalysisQueue(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'analysis:kick' };
  return browser.runtime.sendMessage(message);
}
