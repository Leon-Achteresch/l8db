import { useEffect, useRef, useState } from "react";
import {
  type T3Item,
  type T3ThreadEvent,
  type T3ThreadMeta,
  t3Unwatch,
  t3WatchThread,
} from "@/lib/db/t3";

export const T3_MAX_ITEMS = 400;

export interface T3ThreadState {
  ready: boolean;
  meta: T3ThreadMeta | null;
  items: T3Item[];
  hidden: number;
}

export const EMPTY_T3_THREAD: T3ThreadState = { ready: false, meta: null, items: [], hidden: 0 };

function lastIndex(items: T3Item[], id: string) {
  for (let index = items.length - 1; index >= 0; index -= 1)
    if (items[index].id === id) return index;
  return -1;
}

export function applyT3Thread(state: T3ThreadState, event: T3ThreadEvent): T3ThreadState {
  switch (event.kind) {
    case "snapshot":
      return { ready: true, meta: event.thread, items: event.items, hidden: event.hidden };
    case "thread":
      return { ...state, meta: event.thread };
    case "item": {
      const index = lastIndex(state.items, event.item.id);
      if (index >= 0) {
        const items = state.items.slice();
        items[index] = event.item;
        return { ...state, items };
      }
      let position = state.items.length;
      while (position > 0 && state.items[position - 1].ordinal > event.item.ordinal) position -= 1;
      const items = [...state.items.slice(0, position), event.item, ...state.items.slice(position)];
      const overflow = Math.max(0, items.length - T3_MAX_ITEMS);
      return {
        ...state,
        items: overflow ? items.slice(overflow) : items,
        hidden: state.hidden + overflow,
      };
    }
    case "text": {
      const index = lastIndex(state.items, event.id);
      if (index < 0) return state;
      const item = state.items[index];
      if (event.offset > item.text.length) return state;
      const items = state.items.slice();
      items[index] = { ...item, text: item.text.slice(0, event.offset) + event.chunk };
      return { ...state, items };
    }
    default:
      return state;
  }
}

let watchCounter = 0;

export function useT3Thread(threadId: string | null) {
  const [thread, setThread] = useState<T3ThreadState>(EMPTY_T3_THREAD);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  useEffect(() => {
    if (!threadId) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let pending: T3ThreadEvent[] = [];
    let frame = 0;
    const flush = () => {
      frame = 0;
      const batch = pending;
      pending = [];
      if (live && batch.length)
        setThread((state) => batch.reduce((next, event) => applyT3Thread(next, event), state));
    };
    const watchId = `t3-thread-${++watchCounter}-${attempt}`;
    void t3WatchThread(watchId, threadId, (event) => {
      if (!live) return;
      failures.current = 0;
      pending.push(event);
      if (event.kind === "snapshot") flush();
      else if (!frame) frame = requestAnimationFrame(flush);
    })
      .then(() => {
        if (live) setError("Verbindung zu T3 Code beendet.");
      })
      .catch((reason) => {
        if (!live) return;
        setError(String(reason));
        failures.current += 1;
        if (failures.current <= 5)
          retry = setTimeout(() => setAttempt((value) => value + 1), 1500 * failures.current);
      });
    return () => {
      live = false;
      if (frame) cancelAnimationFrame(frame);
      if (retry) clearTimeout(retry);
      void t3Unwatch(watchId).catch(() => undefined);
    };
  }, [threadId, attempt]);
  return {
    thread,
    error,
    retry: () => {
      failures.current = 0;
      setAttempt((value) => value + 1);
    },
  };
}
