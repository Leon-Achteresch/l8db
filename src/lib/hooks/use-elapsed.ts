import { useEffect, useState } from "react";

export function useElapsed(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(tick, 1000 - (Math.max(0, current - since) % 1000));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [since]);
  return Math.max(0, now - since);
}
