import type { Dialog } from "radix-ui";
import { type ComponentProps, useCallback, useRef } from "react";
import { returnFocusTo } from "@/lib/keyboard-nav";

type Props = Pick<
  ComponentProps<typeof Dialog.Content>,
  "ref" | "onCloseAutoFocus" | "onPointerDownOutside"
>;

function swallowSecondEnter(content: HTMLElement) {
  const onKeyDown = (event: KeyboardEvent) => {
    const closing = content.isConnected && content.dataset.state === "closed";
    if (event.key === "Enter" && (event.repeat || closing)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else window.removeEventListener("keydown", onKeyDown, true);
  };
  window.addEventListener("keydown", onKeyDown, true);
}

function returnFocus(content: HTMLElement, target: HTMLElement | null) {
  if (!target?.isConnected) return false;
  const now = document.activeElement;
  if (!now || now === document.body || content.contains(now)) returnFocusTo(target);
  return true;
}

export function useModalFocus({ ref, onCloseAutoFocus, onPointerDownOutside }: Props) {
  const origin = useRef<HTMLElement | null>(null);

  const attach = useCallback(
    (content: HTMLDivElement | null) => {
      if (typeof ref === "function") ref(content);
      else if (ref) ref.current = content;
      if (!content) return;
      let lastKey = "";
      const onKeyDown = (event: KeyboardEvent) => {
        lastKey = event.key;
      };
      const observer = new MutationObserver(() => {
        const closed = content.dataset.state === "closed";
        if (closed === content.inert) return;
        if (closed) {
          if (lastKey === "Enter") swallowSecondEnter(content);
          returnFocus(content, origin.current);
          content.inert = true;
        } else {
          content.inert = false;
          content.focus({ preventScroll: true });
        }
      });
      observer.observe(content, { attributeFilter: ["data-state"] });
      content.addEventListener("keydown", onKeyDown, true);
      return () => {
        observer.disconnect();
        content.removeEventListener("keydown", onKeyDown, true);
        if (typeof ref === "function") ref(null);
        else if (ref) ref.current = null;
      };
    },
    [ref],
  );

  return {
    origin,
    content: {
      ref: attach,
      onCloseAutoFocus: (event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented) return;
        if (returnFocus(event.currentTarget as HTMLElement, origin.current)) event.preventDefault();
      },
      onPointerDownOutside: (event) => {
        onPointerDownOutside?.(event);
        if (event.target instanceof Element && event.target.closest("[data-sonner-toaster]"))
          event.preventDefault();
      },
    } satisfies Props,
  };
}
