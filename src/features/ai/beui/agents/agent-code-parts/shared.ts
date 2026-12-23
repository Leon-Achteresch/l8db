import { useEffect, useMemo, useRef, useState } from "react";
import type { HighlighterCore } from "shiki/core";
import { createAgentCodeTokenizer } from "./incremental-tokens";
import { cachedTokens, cacheTokens } from "./token-cache";

export type AgentCodeLanguage = "bash" | "diff" | "json" | "text" | "tsx" | "typescript" | "sql";
export interface AgentCodeToken {
  content: string;
  offset: number;
  light?: string;
  dark?: string;
}
export type AgentCodeTokenLines = AgentCodeToken[][];
export interface AgentCodeProps {
  code: string;
  language?: AgentCodeLanguage;
  className?: string;
}
export interface AgentCodeLineProps {
  code: string;
  tokens?: AgentCodeToken[];
  className?: string;
}
const highlighters = new Map<AgentCodeLanguage, HighlighterCore>();
const loading = new Map<AgentCodeLanguage, Promise<HighlighterCore>>();
export function getAgentCodeHighlighter(language: AgentCodeLanguage) {
  let pending = loading.get(language);
  if (!pending) {
    pending = import("./highlighter")
      .then((module) => module.createAgentCodeHighlighter(language))
      .then((highlighter) => {
        highlighters.set(language, highlighter);
        return highlighter;
      });
    loading.set(language, pending);
  }
  return pending;
}
export function useAgentCodeTokens(code: string, language: AgentCodeLanguage) {
  const [, setLoaded] = useState(0);
  const highlighter = highlighters.get(language);
  const tokenize = useMemo(
    () => highlighter && createAgentCodeTokenizer(highlighter, language),
    [highlighter, language],
  );
  const lines = useMemo(
    () => (tokenize ? (cachedTokens(language, code) ?? tokenize(code)) : null),
    [tokenize, language, code],
  );
  const latest = useRef({ language, code, lines });
  useEffect(() => {
    latest.current = { language, code, lines };
  });
  useEffect(
    () => () => {
      const { language, code, lines } = latest.current;
      if (lines) cacheTokens(language, code, lines);
    },
    [],
  );
  useEffect(() => {
    if (highlighter) return;
    let cancelled = false;
    getAgentCodeHighlighter(language)
      .then(() => {
        if (!cancelled) setLoaded((value) => value + 1);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [highlighter, language]);
  return lines;
}
