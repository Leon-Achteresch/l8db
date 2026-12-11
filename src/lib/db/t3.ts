import { Channel, invoke } from "@tauri-apps/api/core";

export interface T3Status {
  installed: boolean;
  running: boolean;
  connected: boolean;
  version: string | null;
  environmentId: string | null;
  error: string | null;
}

export interface T3Project {
  id: string;
  title: string;
  root: string;
}

export interface T3ThreadSummary {
  id: string;
  projectId: string;
  title: string;
  status: string;
  running: boolean;
  waiting: boolean;
  model: string;
  provider: string;
  updatedAt: string;
  settledAt: string | null;
  pinned: boolean;
  error: string | null;
}

export type T3ShellEvent =
  | { kind: "snapshot"; projects: T3Project[]; threads: T3ThreadSummary[]; older: string | null }
  | { kind: "projects"; projects: T3Project[] }
  | { kind: "projectRemoved"; id: string }
  | { kind: "thread"; thread: T3ThreadSummary }
  | { kind: "removed"; id: string }
  | { kind: "resync" };

export interface T3Question {
  id?: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string }[];
}

export interface T3Item {
  id: string;
  runId: string;
  ordinal: number;
  kind:
    | "user"
    | "assistant"
    | "reasoning"
    | "command"
    | "file"
    | "tool"
    | "subagent"
    | "approval"
    | "question"
    | "plan"
    | "error"
    | "notice";
  status: string;
  title: string;
  text: string;
  detail: string;
  requestId?: string;
  options?: { decision: string; label: string }[];
  questions?: T3Question[];
  answer?: Record<string, string>;
  open: boolean;
}

export interface T3ThreadMeta {
  id: string;
  projectId: string;
  title: string;
  status: string;
  model: string;
  provider: string;
  runtimeMode: string;
  running?: boolean;
  waiting?: boolean;
  hidden?: number;
}

export type T3ThreadEvent =
  | { kind: "snapshot"; thread: T3ThreadMeta; items: T3Item[]; hidden: number }
  | { kind: "item"; item: T3Item }
  | { kind: "text"; id: string; offset: number; chunk: string }
  | { kind: "thread"; thread: T3ThreadMeta };

export type T3Decision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";

export const t3Status = () => invoke<T3Status>("t3_status");
export const t3Connect = () => invoke<T3Status>("t3_connect");
export const t3Disconnect = () => invoke<T3Status>("t3_disconnect");
export const t3Projects = () => invoke<T3Project[]>("t3_projects");

export function t3WatchShell(watchId: string, onEvent: (event: T3ShellEvent) => void) {
  const events = new Channel<T3ShellEvent>();
  events.onmessage = onEvent;
  return invoke<void>("t3_watch_shell", { watchId, events });
}

export function t3WatchThread(
  watchId: string,
  threadId: string,
  onEvent: (event: T3ThreadEvent) => void,
) {
  const events = new Channel<T3ThreadEvent>();
  events.onmessage = onEvent;
  return invoke<void>("t3_watch_thread", { watchId, threadId, events });
}

export const t3Unwatch = (watchId: string) => invoke<void>("t3_unwatch", { watchId });
export const t3OlderThreads = (settledAt: string, threadId?: string) =>
  invoke<{
    threads: T3ThreadSummary[];
    next: { settledAt: string; threadId: string } | null;
    more: boolean;
  }>("t3_older_threads", { settledAt, threadId: threadId ?? null, limit: 50 });
export const t3Launch = (projectId: string, text: string, title?: string, plan?: boolean) =>
  invoke<string>("t3_launch", { projectId, text, title: title ?? null, plan: plan ?? false });
export const t3Handoff = (cwd: string, text: string, title: string) =>
  invoke<string>("t3_handoff", { cwd, text, title });
export const t3Send = (threadId: string, text: string, queue = false) =>
  invoke<void>("t3_send", { threadId, text, queue });
export const t3Respond = (
  threadId: string,
  requestId: string,
  response: { decision: T3Decision } | { answers: Record<string, string | string[]> } | null,
) =>
  invoke<void>("t3_respond", {
    threadId,
    requestId,
    decision: response && "decision" in response ? response.decision : null,
    answers: response && "answers" in response ? response.answers : null,
  });
export const t3Stop = (threadId: string) => invoke<void>("t3_stop", { threadId });
export const t3Open = (threadId?: string) =>
  invoke<void>("t3_open", { threadId: threadId ?? null });
