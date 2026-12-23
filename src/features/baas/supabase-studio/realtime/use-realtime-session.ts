import { useCallback, useEffect, useRef, useState } from "react";
import {
  type SupabaseRealtimeChange,
  supabaseRealtimeClose,
  supabaseRealtimeOpen,
} from "@/lib/db/supabase-studio-edge";
import { applyPresence, type PresenceState } from "./realtime-presence";

export const MAX_REALTIME_MESSAGES = 500;

export interface RealtimeEntry {
  id: number;
  event: string;
  payload: unknown;
  receivedAt: number;
}

export interface RealtimeConfig {
  channel: string;
  isPrivate: boolean;
  presenceKey: string;
  changes: SupabaseRealtimeChange[];
}

export type RealtimeStatus = "idle" | "connecting" | "open" | "closed";

export function useRealtimeSession(reference: string) {
  const [status, setStatus] = useState<RealtimeStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<RealtimeEntry[]>([]);
  const [presence, setPresence] = useState<PresenceState>({});
  const [paused, setPausedState] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [session, setSession] = useState<string | null>(null);
  const current = useRef<string | null>(null);
  const pausedRef = useRef(false);
  const buffer = useRef<RealtimeEntry[]>([]);
  const skippedBuffer = useRef(0);
  const frame = useRef<number | null>(null);
  const nextId = useRef(0);

  const flush = useCallback(() => {
    frame.current = null;
    if (skippedBuffer.current > 0) {
      const delta = skippedBuffer.current;
      skippedBuffer.current = 0;
      setSkipped((count) => count + delta);
    }
    if (buffer.current.length === 0) return;
    const raw = buffer.current;
    buffer.current = [];
    const startIndex = Math.max(0, raw.length - MAX_REALTIME_MESSAGES);
    const batch: RealtimeEntry[] = new Array(raw.length - startIndex);
    for (let i = raw.length - 1, out = 0; i >= startIndex; i--, out++) batch[out] = raw[i];
    setMessages((previous) => {
      if (batch.length >= MAX_REALTIME_MESSAGES) return batch;
      const keep = MAX_REALTIME_MESSAGES - batch.length;
      if (previous.length <= keep) return batch.concat(previous);
      return batch.concat(previous.slice(0, keep));
    });
  }, []);

  const release = useCallback(() => {
    const id = current.current;
    current.current = null;
    if (id) void supabaseRealtimeClose(id).catch(() => undefined);
  }, []);

  useEffect(
    () => () => {
      release();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [release],
  );

  const stop = useCallback(() => {
    release();
    setSession(null);
    setStatus("closed");
  }, [release]);

  const start = useCallback(
    (config: RealtimeConfig) => {
      release();
      const id = crypto.randomUUID();
      current.current = id;
      setSession(id);
      setError(null);
      setPresence({});
      setStatus("connecting");
      supabaseRealtimeOpen(
        reference,
        id,
        config.channel,
        config.changes,
        config.presenceKey,
        config.isPrivate,
        (event) => {
          if (current.current !== id) return;
          if (event.kind === "status") {
            setStatus(event.status);
            if (event.detail) setError(event.detail);
            if (event.status === "closed") {
              current.current = null;
              setSession(null);
            }
            return;
          }
          if (event.event === "presence_state" || event.event === "presence_diff") {
            setPresence((state) => applyPresence(state, event.event, event.payload));
          }
          if (event.event === "phx_reply" || event.event === "system") {
            const payload = event.payload as { status?: string; response?: { reason?: string } };
            if (payload?.status === "error") {
              setError(payload.response?.reason ?? JSON.stringify(payload));
            }
          }
          if (pausedRef.current) {
            skippedBuffer.current++;
            frame.current ??= requestAnimationFrame(flush);
            return;
          }
          buffer.current.push({
            id: nextId.current++,
            event: event.event,
            payload: event.payload,
            receivedAt: event.received_at,
          });
          if (buffer.current.length > MAX_REALTIME_MESSAGES * 2) {
            buffer.current = buffer.current.slice(-MAX_REALTIME_MESSAGES);
          }
          frame.current ??= requestAnimationFrame(flush);
        },
      ).catch((reason) => {
        if (current.current !== id) return;
        current.current = null;
        setSession(null);
        setError(String(reason));
        setStatus("closed");
      });
    },
    [reference, release, flush],
  );

  const setPaused = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPausedState(value);
    if (!value) {
      skippedBuffer.current = 0;
      setSkipped(0);
    }
  }, []);

  const clear = useCallback(() => {
    buffer.current = [];
    skippedBuffer.current = 0;
    setMessages([]);
    setSkipped(0);
  }, []);

  return {
    status,
    error,
    messages,
    presence,
    paused,
    skipped,
    session,
    start,
    stop,
    setPaused,
    clear,
  };
}
