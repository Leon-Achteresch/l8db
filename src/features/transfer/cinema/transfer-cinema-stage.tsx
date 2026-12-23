import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { drawScene } from "./transfer-cinema-draw";
import { startEpisode } from "./transfer-cinema-episodes";
import {
  createLive,
  feedLive,
  type LiveInput,
  liveFinished,
  stepLive,
} from "./transfer-cinema-live";
import { type EpisodeKind, STAGE_H, STAGE_W } from "./transfer-cinema-sim";

export function TransferCinemaStage({
  sourceName,
  targetName,
  input,
  speed = 1,
  paused = false,
  seed = 7,
  episode,
  onFinished,
  className,
}: {
  sourceName: string;
  targetName: string;
  input: LiveInput;
  speed?: number;
  paused?: boolean;
  seed?: number;
  episode?: { kind: EpisodeKind; id: number } | null;
  onFinished?: () => void;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ input, speed, paused, onFinished, episode });
  live.current = { input, speed, paused, onFinished, episode };
  const wakeRef = useRef<
    | ((next: {
        input: LiveInput;
        paused: boolean;
        episode?: { kind: EpisodeKind; id: number } | null;
      }) => void)
    | null
  >(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const scene = createLive(sourceName, targetName, seed);
    let frame = 0;
    let last = performance.now();
    let reported = false;
    let forced = live.current.episode?.id ?? 0;
    const isSettled = () => reported && scene.particles.length === 0;
    const shouldAnimate = () => !document.hidden && !live.current.paused && !isSettled();
    const renderCurrent = () => {
      if (canvas.width <= 0 || canvas.height <= 0) return;
      ctx.setTransform(canvas.width / STAGE_W, 0, 0, canvas.height / STAGE_H, 0, 0);
      drawScene(ctx, scene);
    };
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const nextWidth = Math.round(canvas.clientWidth * ratio);
      const nextHeight = Math.round(canvas.clientHeight * ratio);
      if (nextWidth === canvas.width && nextHeight === canvas.height) return;
      canvas.width = nextWidth;
      canvas.height = nextHeight;
      renderCurrent();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    const tick = (now: number) => {
      frame = 0;
      const current = live.current;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)) * current.speed;
      last = now;
      feedLive(scene, current.input);
      if (current.episode && current.episode.id !== forced && scene.outcome === "running") {
        forced = current.episode.id;
        scene.queue = [];
        startEpisode(scene, current.episode.kind);
      }
      if (!current.paused) {
        const steps = Math.max(1, Math.ceil(dt / (1 / 30)));
        for (let index = 0; index < steps; index++) stepLive(scene, dt / steps);
      }
      renderCurrent();
      if (!reported && liveFinished(scene)) {
        reported = true;
        current.onFinished?.();
      }
      if (shouldAnimate()) frame = requestAnimationFrame(tick);
    };
    const syncLoop = () => {
      if (shouldAnimate()) {
        if (!frame) {
          last = performance.now();
          frame = requestAnimationFrame(tick);
        }
      } else if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const onVisibility = () => {
      syncLoop();
    };
    wakeRef.current = (next) => {
      feedLive(scene, next.input);
      if (next.episode && next.episode.id !== forced && scene.outcome === "running") {
        forced = next.episode.id;
        scene.queue = [];
        startEpisode(scene, next.episode.kind);
      }
      if (next.paused || !shouldAnimate()) renderCurrent();
      syncLoop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!shouldAnimate()) renderCurrent();
    syncLoop();
    return () => {
      wakeRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [sourceName, targetName, seed]);

  useEffect(() => {
    wakeRef.current?.({ input, paused, episode });
  }, [input, paused, episode]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`Animation: ${sourceName} überträgt nach ${targetName}`}
      className={cn("block aspect-video w-full bg-[#f3e6d4]", className)}
    />
  );
}
