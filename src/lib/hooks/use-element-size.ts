import { useLayoutEffect, useRef, useState } from "react";

function readContentSize(element: HTMLElement) {
  const style = getComputedStyle(element);
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  return {
    width: Math.max(0, Math.round(element.clientWidth - padX)),
    height: Math.max(0, Math.round(element.clientHeight - padY)),
  };
}

export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const initial = readContentSize(element);
    if (initial.width > 0 || initial.height > 0) {
      setSize((previous) =>
        previous.width === initial.width && previous.height === initial.height ? previous : initial,
      );
    }
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}
