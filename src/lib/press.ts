import type { MouseEvent } from "react";

const CONTROL = 'a, button, input, textarea, select, [role="button"]';

function pressedOnRow({ currentTarget, ctrlKey, metaKey, detail, target }: MouseEvent) {
  const control = (target as Element).closest(CONTROL);
  return (
    detail > 0 &&
    !ctrlKey &&
    !metaKey &&
    currentTarget.contains(target as Node) &&
    (!control || control.contains(currentTarget))
  );
}

export function onLinkPress<T extends Element>(run: (event: MouseEvent<T>) => void) {
  return {
    ...onPress(run),
    onClick: (event: MouseEvent<T>) => {
      if (pressedOnRow(event)) event.preventDefault();
    },
  };
}

export function onPress<T extends Element>(run: (event: MouseEvent<T>) => void) {
  return {
    "data-press": "",
    onMouseDown: (event: MouseEvent<T>) => {
      if (event.button !== 0 || !pressedOnRow(event)) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && !event.currentTarget.contains(active)) active.blur();
      run(event);
    },
    onClick: (event: MouseEvent<T>) => {
      if (!pressedOnRow(event)) run(event);
    },
  };
}
