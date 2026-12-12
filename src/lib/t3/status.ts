import { useEffect, useState } from "react";
import { type T3Status, t3Status } from "@/lib/db/t3";

let cached: T3Status | null = null;
let inflight: Promise<T3Status> | null = null;

export function loadT3Status(force = false): Promise<T3Status> {
  if (!force && inflight) return inflight;
  inflight = t3Status()
    .then((status) => {
      cached = status;
      return status;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useT3Status(active = true) {
  const [status, setStatus] = useState<T3Status | null>(cached);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = () =>
      void loadT3Status()
        .then((next) => {
          if (live) setStatus(next);
        })
        .catch(() => undefined);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [active]);
  return {
    status,
    setStatus: (next: T3Status) => {
      cached = next;
      setStatus(next);
    },
  };
}
