import type { AgentCodeLanguage, AgentCodeTokenLines } from "./shared";

const MAX_ENTRIES = 80;
const MAX_CHARS = 256_000;
const entries = new Map<string, { chars: number; lines: AgentCodeTokenLines }>();
let chars = 0;

const keyOf = (language: AgentCodeLanguage, code: string) => `${language}\u0000${code}`;

export function cachedTokens(language: AgentCodeLanguage, code: string) {
  return entries.size ? entries.get(keyOf(language, code))?.lines : undefined;
}

export function cacheTokens(language: AgentCodeLanguage, code: string, lines: AgentCodeTokenLines) {
  const key = keyOf(language, code);
  if (entries.has(key)) return;
  entries.set(key, { chars: code.length, lines });
  chars += code.length;
  for (const [oldest, entry] of entries) {
    if (entries.size <= MAX_ENTRIES && chars <= MAX_CHARS) break;
    entries.delete(oldest);
    chars -= entry.chars;
  }
}
