import { createContext, type RefObject } from "react";

export type ContextMenuPoint = { x: number; y: number };

export const ContextMenuLazyContext = createContext<{
  live: boolean;
  eager: boolean;
  pending: RefObject<ContextMenuPoint | null>;
  request: ContextMenuPoint | null;
  arm: (point: ContextMenuPoint) => void;
  mount: (point: ContextMenuPoint) => void;
  close: () => void;
} | null>(null);

export const ContextMenuCollectContext = createContext(false);
