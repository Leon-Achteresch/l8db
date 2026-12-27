import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { arm, codeKey, isStuck, release } from "@/lib/dashboard-app/guard";
import type { AppHandle } from "@/lib/dashboard-app/host";
import type { AppCall, AppData, AppState } from "@/lib/dashboard-app/protocol";
import { readTheme, watchTheme } from "@/lib/dashboard-app/theme";

const SETTLED_MS = 1500;
const LOADING: AppData = { columns: [], rows: [], loading: true, error: null, truncated: false };

export type AppStatus = "waiting" | "loading" | "ready" | "failed" | "stuck";

export function useAppFrame({
  container,
  active,
  code,
  names,
  state,
  onCall,
}: {
  container: RefObject<HTMLDivElement | null>;
  active: boolean;
  code: string;
  names: string;
  state: AppState;
  onCall: (call: AppCall) => void;
}) {
  const [status, setStatus] = useState<AppStatus>("waiting");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const handle = useRef<AppHandle | null>(null);
  const data = useRef<Record<string, AppData>>({});
  const latest = useRef({ state, onCall });
  latest.current = { state, onCall };

  const setData = useCallback((name: string, value: AppData) => {
    data.current[name] = value;
    handle.current?.setData(name, value);
  }, []);

  useEffect(() => handle.current?.setState(state), [state]);

  useEffect(() => {
    const element = container.current;
    if (!active || !element) return;
    const key = codeKey(code);
    setError(null);
    if (attempt === 0 && isStuck(key)) {
      setStatus("stuck");
      return;
    }
    setStatus("loading");
    const abort = new AbortController();
    let settle: ReturnType<typeof setTimeout> | undefined;
    let unwatch = () => {};
    const fail = (message: string) => {
      release(key);
      setError(message);
      setStatus("failed");
    };
    void (async () => {
      const { mountApp } = await import("@/lib/dashboard-app/host");
      abort.signal.throwIfAborted();
      await arm(key);
      const wanted = names ? names.split(",") : [];
      const mounted = await mountApp(
        element,
        code,
        {
          data: Object.fromEntries(wanted.map((name) => [name, data.current[name] ?? LOADING])),
          state: latest.current.state,
          theme: readTheme(element),
        },
        (message) => {
          if (abort.signal.aborted) return;
          if (message.type === "rendered") {
            setStatus("ready");
            settle = setTimeout(() => release(key), SETTLED_MS);
          } else if (message.type === "moved") setAttempt((current) => current + 1);
          else if (message.type === "call") latest.current.onCall(message.call);
          else if (message.type === "error") {
            if (message.fatal) fail(message.message);
            else setError(message.message);
          }
        },
        abort.signal,
      );
      if (abort.signal.aborted) {
        mounted.dispose();
        return;
      }
      handle.current = mounted;
      for (const name of wanted) if (data.current[name]) mounted.setData(name, data.current[name]);
      mounted.setState(latest.current.state);
      unwatch = watchTheme(element, mounted.setTheme);
    })().catch((reason) => {
      if (!abort.signal.aborted) fail(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      abort.abort();
      clearTimeout(settle);
      unwatch();
      handle.current?.dispose();
      handle.current = null;
      release(key);
    };
  }, [active, code, names, attempt, container]);

  return {
    status,
    error,
    setData,
    dismiss: () => setError(null),
    restart: () => setAttempt((current) => current + 1),
  };
}
