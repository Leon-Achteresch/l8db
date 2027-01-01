import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  useVirtualizer,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/react-virtual";
import { startTransition, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { IS_CHROMIUM } from "@/lib/platform";

const useIsomorphicLayoutEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;

function virtualizerSnapshot<TScrollElement extends Element, TItemElement extends Element>(
  instance: Virtualizer<TScrollElement, TItemElement>,
) {
  return {
    items: instance.getVirtualItems(),
    width: instance.scrollRect?.width,
    height: instance.scrollRect?.height,
    totalSize: instance.getTotalSize(),
    isScrolling: instance.isScrolling,
  };
}

function flushLayout(element: Element | null) {
  element?.getBoundingClientRect();
}

export function useTransitionVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element,
>(
  options: PartialKeys<
    VirtualizerOptions<TScrollElement, TItemElement>,
    "observeElementRect" | "observeElementOffset" | "scrollToFn"
  > & { useFlushSync?: boolean },
): Virtualizer<TScrollElement, TItemElement> {
  const rerender = useReducer((value: number) => value + 1, 0)[1];
  const snapshot = useRef<ReturnType<typeof virtualizerSnapshot> | null>(null);
  const inLayout = useRef(false);
  const resolvedOptions: VirtualizerOptions<TScrollElement, TItemElement> = {
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    ...options,
    onChange: (instance, sync) => {
      options.onChange?.(instance, sync);
      const next = virtualizerSnapshot(instance);
      const previous = snapshot.current;
      if (
        previous?.items === next.items &&
        previous.width === next.width &&
        previous.height === next.height &&
        previous.totalSize === next.totalSize &&
        previous.isScrolling === next.isScrolling
      )
        return;
      snapshot.current = next;
      if (inLayout.current) rerender();
      else startTransition(rerender);
    },
  };
  const [instance] = useState(() => new Virtualizer<TScrollElement, TItemElement>(resolvedOptions));
  instance.setOptions(resolvedOptions);
  useIsomorphicLayoutEffect(() => instance._didMount(), []);
  const committed = useRef(snapshot.current);
  useIsomorphicLayoutEffect(() => {
    snapshot.current ??= virtualizerSnapshot(instance);
    inLayout.current = true;
    instance._willUpdate();
    inLayout.current = false;
    if (committed.current === snapshot.current) return;
    committed.current = snapshot.current;
    flushLayout(instance.scrollElement);
  });
  return instance;
}

export const useGridVirtualizer: typeof useTransitionVirtualizer = IS_CHROMIUM
  ? useTransitionVirtualizer
  : useVirtualizer;
