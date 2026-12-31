import { create } from "zustand";
import type { ChatContextItem } from "@/lib/ai/chat-context";
import { sanitizeAiRich } from "@/lib/ai/rich-core";
import { readAiSessions, writeAiSessions } from "@/lib/ai/session-db";
import type { AiMessage, AiProfile, AiProvider, AiServer } from "@/lib/db/ai";
import { syncAcrossWindows } from "@/lib/window-sync";
import { type AiSpend, cleanSpend } from "./spend";

export const AI_PROVIDERS: { id: AiProvider; name: string; binary: string; cli: boolean }[] = [
  { id: "codex", name: "Codex", binary: "codex", cli: true },
  { id: "claude", name: "Claude Code", binary: "claude", cli: true },
  { id: "gemini-cli", name: "Gemini CLI", binary: "gemini", cli: true },
  { id: "opencode", name: "OpenCode", binary: "opencode", cli: true },
  { id: "copilot", name: "GitHub Copilot", binary: "copilot", cli: true },
  { id: "openai", name: "OpenAI · API", binary: "", cli: false },
  { id: "anthropic", name: "Anthropic · API", binary: "", cli: false },
  { id: "google", name: "Google · API", binary: "", cli: false },
  { id: "compatible", name: "OpenAI-compatible · API", binary: "", cli: false },
  { id: "ollama", name: "Ollama · Lokal", binary: "", cli: false },
  { id: "lmstudio", name: "LM Studio · Lokal", binary: "", cli: false },
];
export const AI_LOCAL_ENDPOINTS: Partial<Record<AiProvider, string>> = {
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
};
export interface AiSession {
  id: string;
  title: string;
  icon?: string;
  profileId: string;
  nativeId: string | null;
  cwd: string;
  messages: AiMessage[];
  leafId?: string;
  nativeLeafId?: string;
  connectionIds: string[];
  updatedAt: number;
  deleted?: boolean;
  failed?: boolean;
  usage?: Record<string, unknown>;
  usageModel?: string;
  usageRequestedModel?: string;
  spend?: AiSpend;
  spendSeen?: AiSpend;
  summary?: { upTo: string; count: number; text: string };
}
export interface StoredProfile extends AiProfile {
  updatedAt: number;
}
export interface StoredServer extends AiServer {
  updatedAt: number;
  deleted?: boolean;
}
interface AiData {
  profiles: StoredProfile[];
  sessions: AiSession[];
  servers: StoredServer[];
}
interface AiState extends AiData {
  persistenceError: string;
  open: boolean;
  width: number;
  setWidth: (width: number) => void;
  profileId: string;
  sessionId: string | null;
  setOpen: (open: boolean) => void;
  minimized: boolean;
  setMinimized: (minimized: boolean) => void;
  pendingPrompt: string;
  ask: (prompt: string, context?: ChatContextItem[]) => void;
  pendingDraft: string;
  draft: (text: string) => void;
  pendingContext: ChatContextItem[];
  attach: (item: ChatContextItem) => void;
  selectProfile: (id: string) => void;
  selectSession: (id: string | null) => void;
  saveProfile: (profile: AiProfile) => void;
  saveSession: (session: AiSession) => void;
  saveServer: (server: AiServer, deleted?: boolean) => void;
}
const KEY = "l8db.ai";
const WIDTH_KEY = "l8db.ai.panel-width";
const PROFILE_KEY = "l8db.ai.profile";
const isKnownProvider = (id: unknown) => AI_PROVIDERS.some((provider) => provider.id === id);
function readProfile(): string {
  try {
    const value = localStorage.getItem(PROFILE_KEY);
    return value && isKnownProvider(value) ? value : "codex";
  } catch {
    return "codex";
  }
}
function readWidth(): number {
  try {
    const value = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(value) && value >= 320 ? Math.min(760, value) : 420;
  } catch {
    return 420;
  }
}
export function mergeAiRecords<T extends { id: string; updatedAt: number }>(
  local: T[],
  incoming: T[],
): T[] {
  const entries = new Map(local.map((entry) => [entry.id, entry]));
  for (const entry of incoming) {
    if (entry.updatedAt > (entries.get(entry.id)?.updatedAt ?? -1)) entries.set(entry.id, entry);
  }
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
}
const sanitizedRich = new WeakSet<object>();
function sanitizeRich(rich: NonNullable<AiMessage["rich"]>) {
  if (sanitizedRich.has(rich)) return rich;
  const result = sanitizeAiRich(rich);
  for (const block of result) Object.freeze(block);
  sanitizedRich.add(Object.freeze(result));
  return result;
}
const sanitizedMessages = new WeakMap<AiMessage, AiMessage>();
const sanitizedSessions = new WeakSet<AiSession>();
function sanitizeSession(input: AiSession & { connectionId?: unknown }): AiSession {
  if (sanitizedSessions.has(input)) return input;
  const { connectionId, ...session } = input;
  const ids = Array.isArray(session.connectionIds) ? session.connectionIds : [];
  const messages = session.messages;
  const outMessages = new Array<AiMessage>(messages.length);
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const cached = sanitizedMessages.get(message);
    if (cached) {
      outMessages[index] = cached;
      continue;
    }
    const result = sanitizeMessage(message, index);
    if (message.id !== undefined) {
      sanitizedMessages.set(message, result);
      sanitizedMessages.set(result, result);
    }
    outMessages[index] = result;
  }
  const result: AiSession = {
    ...session,
    ...(isKnownProvider(session.profileId) ? {} : { profileId: readProfile(), nativeId: null }),
    connectionIds:
      typeof connectionId === "string" && !ids.includes(connectionId)
        ? [connectionId, ...ids]
        : ids,
    messages: outMessages,
  };
  sanitizedSessions.add(result);
  return result;
}
function sanitizeMessage(message: AiMessage, index: number): AiMessage {
  const out: AiMessage = {
    id: message.id ?? `m${index}`,
    role: message.role,
    text: message.text,
  };
  if (message.parentId !== undefined) out.parentId = message.parentId;
  if (message.rich) out.rich = sanitizeRich(message.rich);
  if (typeof message.reasoning === "string" && message.reasoning) out.reasoning = message.reasoning;
  if (typeof message.error === "string" && message.error) out.error = message.error;
  if (message.stopped) out.stopped = true;
  if (typeof message.learned?.id === "string") out.learned = message.learned;
  if (typeof message.createdAt === "number") out.createdAt = message.createdAt;
  if (typeof message.durationMs === "number") out.durationMs = message.durationMs;
  if (message.spend && typeof message.spend === "object") out.spend = cleanSpend(message.spend);
  if (Array.isArray(message.attachments) && message.attachments.length)
    out.attachments = message.attachments.slice(0, 10);
  if (Array.isArray(message.images) && message.images.length) {
    out.images = message.images
      .filter((image) => typeof image?.id === "string" && typeof image.name === "string")
      .slice(0, 10)
      .map(({ thumb, ...image }) =>
        typeof thumb === "string" && thumb.startsWith("data:image/") && thumb.length < 20_000
          ? { ...image, thumb }
          : image,
      );
  }
  if (Array.isArray(message.documents) && message.documents.length) {
    out.documents = message.documents
      .filter((entry) => typeof entry?.id === "string" && typeof entry.name === "string")
      .slice(0, 10)
      .map((entry) => ({ ...entry, chars: Number(entry.chars) || 0 }));
  }
  if (typeof message.context === "string" && message.context) out.context = message.context;
  if (Array.isArray(message.contextLabels) && message.contextLabels.length) {
    out.contextLabels = message.contextLabels
      .filter((label) => typeof label === "string")
      .slice(0, 20);
  }
  return out;
}
function readData(value: string | null): AiData {
  try {
    const data = JSON.parse(value ?? "{}");
    return {
      profiles: Array.isArray(data.profiles)
        ? data.profiles.filter((profile: StoredProfile) => isKnownProvider(profile?.provider))
        : [],
      sessions: Array.isArray(data.sessions)
        ? data.sessions.map((session: AiSession) => sanitizeSession(session))
        : [],
      servers: Array.isArray(data.servers) ? data.servers : [],
    };
  } catch {
    return { profiles: [], sessions: [], servers: [] };
  }
}
function readStorage(): AiData {
  try {
    return readData(localStorage.getItem(KEY));
  } catch {
    return readData(null);
  }
}
const defaults: StoredProfile[] = AI_PROVIDERS.map((provider) => ({
  id: provider.id,
  provider: provider.id,
  binary: provider.binary,
  home: "",
  endpoint: AI_LOCAL_ENDPOINTS[provider.id] ?? "",
  model: "",
  effort: "",
  mode: "",
  updatedAt: 0,
}));
let { sessions: legacySessions, ...initial } = readStorage();
export const useAiStore = create<AiState>((set) => ({
  ...initial,
  sessions: [],
  persistenceError: "",
  profiles: mergeAiRecords(defaults, initial.profiles),
  open: false,
  width: readWidth(),
  setWidth: (width) => {
    const value = Math.min(760, Math.max(320, width));
    set({ width: value });
    try {
      localStorage.setItem(WIDTH_KEY, String(value));
    } catch {
      return;
    }
  },
  profileId: readProfile(),
  sessionId: null,
  setOpen: (open) => {
    if (open) void ensureAiSessionsLoaded();
    set({ open, minimized: false });
  },
  minimized: false,
  setMinimized: (minimized) => set({ minimized }),
  pendingPrompt: "",
  ask: (pendingPrompt, pendingContext = []) => {
    void ensureAiSessionsLoaded();
    set({ pendingPrompt, pendingContext, open: true, minimized: false });
  },
  pendingDraft: "",
  draft: (text) => {
    void ensureAiSessionsLoaded();
    set((state) => ({
      pendingDraft: state.pendingDraft ? `${state.pendingDraft}\n\n${text}` : text,
      open: true,
      minimized: false,
    }));
  },
  pendingContext: [],
  attach: (item) => {
    void ensureAiSessionsLoaded();
    set((state) => ({
      pendingContext: [...state.pendingContext.filter((entry) => entry.id !== item.id), item],
      open: true,
      minimized: false,
    }));
  },
  selectProfile: (profileId) => {
    set({ profileId, sessionId: null });
    try {
      localStorage.setItem(PROFILE_KEY, profileId);
    } catch {
      return;
    }
  },
  selectSession: (sessionId) => {
    if (sessionId) void ensureAiSessionsLoaded();
    set({ sessionId });
  },
  saveProfile: (profile) =>
    set((state) => ({
      profiles: mergeAiRecords(state.profiles, [
        {
          ...profile,
          updatedAt: Math.max(Date.now(), ...state.profiles.map((entry) => entry.updatedAt + 1)),
        },
      ]),
    })),
  saveSession: (session) => {
    void ensureAiSessionsLoaded();
    set((state) => ({
      sessions: mergeAiRecords(state.sessions, [
        {
          ...sanitizeSession(session),
          updatedAt: Math.max(
            session.updatedAt,
            Date.now(),
            (state.sessions.find((entry) => entry.id === session.id)?.updatedAt ?? 0) + 1,
          ),
        },
      ]),
    }));
  },
  saveServer: (server, deleted) =>
    set((state) => ({
      servers: mergeAiRecords(state.servers, [
        {
          ...server,
          deleted,
          updatedAt: Math.max(Date.now(), ...state.servers.map((entry) => entry.updatedAt + 1)),
        },
      ]),
    })),
}));
const SESSIONS_KEY = "l8db.ai.sessions";
const PENDING_KEY = "l8db.ai.pending";
const RECENT_KEY = "l8db.ai.recent-profile";
const STORAGE_ERROR =
  "AI-Daten konnten nicht lokal gespeichert werden. Lösche bei vollem Speicher ein altes Gespräch.";
const SAVE_DELAY = 150;
const SAVE_GAP = 500;
const RELEASE_DELAY = 60_000;
const dirty = new Set<string>();
const writing = new Set<string>();
let applyingRemote = false;
let localFailed = false;
let sessionsFailed = false;
let loadFailed = false;
let loading: Promise<void> | undefined;
let loaded = false;
let holders = 0;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> = Promise.resolve();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const savedAt = new Map<string, number>();
function schedulePersist() {
  if (persistTimer) return;
  const now = Date.now();
  const waits = [...dirty].map((id) => (savedAt.get(id) ?? 0) + SAVE_GAP - now);
  const wait = waits.length ? Math.min(SAVE_GAP, ...waits) : 0;
  persistTimer = setTimeout(persistData, Math.max(SAVE_DELAY, wait));
}
function report() {
  const persistenceError = localFailed || sessionsFailed || loadFailed ? STORAGE_ERROR : "";
  if (useAiStore.getState().persistenceError !== persistenceError)
    useAiStore.setState({ persistenceError });
}
function applySessions(incoming: AiSession[]) {
  const sessions = incoming.flatMap((session) => {
    try {
      return [sanitizeSession(session)];
    } catch {
      return [];
    }
  });
  if (!sessions.length) return;
  applyingRemote = true;
  try {
    useAiStore.setState((state) => ({ sessions: mergeAiRecords(state.sessions, sessions) }));
  } finally {
    applyingRemote = false;
  }
}
function readPending(): AiSession[] {
  try {
    return readData(localStorage.getItem(PENDING_KEY)).sessions;
  } catch {
    return [];
  }
}
async function importSessions() {
  const pending = readPending();
  if (!legacySessions.length && !pending.length) return;
  const failed = await writeAiSessions([...legacySessions, ...pending]);
  if (failed.length) throw new Error("AI-Verlauf konnte nicht übernommen werden");
  localStorage.removeItem(PENDING_KEY);
  legacySessions = [];
  persistData();
}
async function loadSessions() {
  applySessions(legacySessions);
  await importSessions();
  const general: AiSession[] = [];
  const stored = (await readAiSessions()).map((session) => {
    if (!("connectionId" in session)) return session;
    try {
      const migrated = { ...sanitizeSession(session), updatedAt: session.updatedAt + 1 };
      sanitizedSessions.add(migrated);
      general.push(migrated);
      return migrated;
    } catch {
      return session;
    }
  });
  applySessions(stored);
  loaded = true;
  rememberRecentProfile();
  if (general.length) await writeAiSessions(general).catch(() => undefined);
}
async function attempt(task: () => Promise<void>) {
  try {
    await task();
    loadFailed = false;
  } catch {
    loadFailed = true;
  }
  report();
}
export function ensureAiSessionsLoaded(): Promise<void> {
  loading ??= attempt(loadSessions);
  return loading;
}
export function holdAiSessions(): () => void {
  holders++;
  clearTimeout(releaseTimer);
  void ensureAiSessionsLoaded();
  return () => {
    holders--;
    if (!holders) releaseTimer = setTimeout(releaseSessions, RELEASE_DELAY);
  };
}
function releaseSessions() {
  void loading?.then(() => {
    if (holders || !loaded) return;
    loaded = false;
    loading = undefined;
    useAiStore.setState((state) => ({
      sessions: state.sessions.filter(
        ({ id }) => id === state.sessionId || dirty.has(id) || writing.has(id),
      ),
    }));
  });
}
export function lastAiSession(sessions: AiSession[], profileId?: string): AiSession | null {
  let last: AiSession | null = null;
  for (const session of sessions) {
    if (session.deleted || (profileId && session.profileId !== profileId)) continue;
    if (!last || session.updatedAt > last.updatedAt) last = session;
  }
  return last;
}
function rememberRecentProfile() {
  const value = lastAiSession(useAiStore.getState().sessions)?.profileId ?? "";
  try {
    if (localStorage.getItem(RECENT_KEY) !== value) localStorage.setItem(RECENT_KEY, value);
  } catch {
    return;
  }
}
export function recentAiProfileId(): string | undefined {
  let stored: string | null = null;
  if (!loaded) {
    try {
      stored = localStorage.getItem(RECENT_KEY);
      if (stored === null) holdAiSessions()();
    } catch {
      stored = null;
    }
  }
  return stored || lastAiSession(useAiStore.getState().sessions)?.profileId;
}
function flushSessions(): Promise<void> {
  flushing = flushing.then(async () => {
    if (loadFailed) await attempt(loading ? loadSessions : importSessions);
    if (dirty.size) {
      for (const id of dirty) {
        writing.add(id);
        savedAt.set(id, Date.now());
      }
      dirty.clear();
      let failed: string[];
      try {
        failed = await writeAiSessions(
          useAiStore.getState().sessions.filter((entry) => writing.has(entry.id)),
        );
      } catch {
        failed = [...writing];
      }
      for (const id of failed) {
        dirty.add(id);
        savedAt.delete(id);
      }
      const saved = [...writing].filter((id) => !dirty.has(id));
      writing.clear();
      sessionsFailed = failed.length > 0;
      if (saved.length) notifyWindows(saved);
    }
    report();
  });
  return flushing;
}
function notifyWindows(ids: string[]) {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify({ ids, at: Math.random() }));
  } catch {
    return;
  }
}
function persistOnHide() {
  const ids = new Set([...dirty, ...writing]);
  persistData();
  if (!ids.size) return;
  try {
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({
        sessions: useAiStore.getState().sessions.filter((entry) => ids.has(entry.id)),
      }),
    );
  } catch {
    return;
  }
}
function persistData() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = undefined;
  void flushSessions();
  try {
    const state = useAiStore.getState();
    const other = readStorage();
    const value = JSON.stringify({
      profiles: mergeAiRecords(state.profiles, other.profiles),
      servers: mergeAiRecords(state.servers, other.servers),
      ...(legacySessions.length ? { sessions: other.sessions } : {}),
    });
    if (localStorage.getItem(KEY) !== value) localStorage.setItem(KEY, value);
    localFailed = false;
  } catch {
    localFailed = true;
  }
  if (loaded) rememberRecentProfile();
  report();
}
useAiStore.subscribe((state, previous) => {
  if (state.sessions !== previous.sessions && !applyingRemote) {
    const before = new Map(previous.sessions.map((entry) => [entry.id, entry]));
    for (const entry of state.sessions) if (before.get(entry.id) !== entry) dirty.add(entry.id);
  }
  if (state.profiles === previous.profiles && state.servers === previous.servers && !dirty.size)
    return;
  schedulePersist();
});
void attempt(importSessions);
export async function aiUploadIds(): Promise<string[] | null> {
  await ensureAiSessionsLoaded();
  if (loadFailed) return null;
  return [
    ...new Set(
      useAiStore
        .getState()
        .sessions.flatMap((session) =>
          session.messages
            .flatMap((message) => [...(message.images ?? []), ...(message.documents ?? [])])
            .map((upload) => upload.id),
        ),
    ),
  ];
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function")
  window.addEventListener("pagehide", persistOnHide);
syncAcrossWindows(KEY, (value) => {
  const incoming = readData(value);
  useAiStore.setState((state) => ({
    profiles: mergeAiRecords(state.profiles, incoming.profiles),
    servers: mergeAiRecords(state.servers, incoming.servers),
  }));
  if (loading) applySessions(incoming.sessions);
});
syncAcrossWindows(SESSIONS_KEY, (value) => {
  if (!loading) return;
  try {
    const ids: unknown = JSON.parse(value ?? "{}").ids;
    if (Array.isArray(ids))
      void readAiSessions(ids.filter((id) => typeof id === "string"))
        .then(applySessions)
        .catch(() => {
          loadFailed = true;
          schedulePersist();
        });
  } catch {
    return;
  }
});

syncAcrossWindows(WIDTH_KEY, () => useAiStore.setState({ width: readWidth() }));
