export interface FrameCoalescer {
  schedule: () => void;
  flush: () => void;
  now: () => void;
  cancel: () => void;
}

export function createFrameCoalescer(run: () => void): FrameCoalescer {
  let frame: number | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  return {
    schedule: () => {
      if (frame !== null) return;
      if (typeof requestAnimationFrame !== "function") return run();
      frame = requestAnimationFrame(() => {
        frame = null;
        run();
      });
    },
    flush: () => {
      if (frame === null) return;
      cancel();
      run();
    },
    now: () => {
      cancel();
      run();
    },
    cancel,
  };
}
