import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

const GENERATION_LIMIT = 1024;
let activeCache = new Map<string, string>();
let previousCache = new Map<string, string>();

function mergeCached(input: string): string {
  const hit = activeCache.get(input);
  if (hit !== undefined) return hit;
  const prev = previousCache.get(input);
  if (prev !== undefined) {
    if (activeCache.size >= GENERATION_LIMIT) {
      previousCache = activeCache;
      activeCache = new Map();
    }
    activeCache.set(input, prev);
    return prev;
  }
  const merged = twMerge(input);
  if (activeCache.size >= GENERATION_LIMIT) {
    previousCache = activeCache;
    activeCache = new Map();
  }
  activeCache.set(input, merged);
  return merged;
}

export function cn(...inputs: ClassValue[]) {
  const len = inputs.length;
  if (len === 0) return "";
  if (len === 1) {
    const first = inputs[0];
    if (!first) return "";
    const resolved = typeof first === "string" ? first : clsx(first);
    return resolved ? mergeCached(resolved) : "";
  }
  let joined = "";
  for (let i = 0; i < len; i++) {
    const item = inputs[i];
    if (!item) continue;
    if (typeof item === "string") {
      joined = joined ? `${joined} ${item}` : item;
    } else {
      const resolved = clsx(inputs);
      return resolved ? mergeCached(resolved) : "";
    }
  }
  return joined ? mergeCached(joined) : "";
}
