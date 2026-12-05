export const HISTORY_LIMIT = 100;

const GROUP_WINDOW_MS = 400;

export function groupRapidEdits<T extends (...args: never[]) => void>(handleSet: T): T {
  let last = Number.NEGATIVE_INFINITY;
  return ((...args: Parameters<T>) => {
    const now = Date.now();
    if (now - last >= GROUP_WINDOW_MS) handleSet(...args);
    last = now;
  }) as T;
}
