const flushers = new Set<() => void>();

export function trackPendingEdits(flush: () => void) {
  flushers.add(flush);
  return () => {
    flushers.delete(flush);
  };
}

export function flushPendingEdits() {
  for (const flush of flushers) flush();
}
