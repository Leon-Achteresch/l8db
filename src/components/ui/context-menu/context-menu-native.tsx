import * as React from "react";
import { createPortal } from "react-dom";
import { ContextMenuCollectContext, ContextMenuLazyContext } from "./context-menu-lazy";

export function ContextMenuNative({
  onCloseAutoFocus,
  children,
}: {
  onCloseAutoFocus?: (event: Event) => void;
  children?: React.ReactNode;
}) {
  const lazy = React.useContext(ContextMenuLazyContext);
  const [container] = React.useState(() => document.createElement("div"));
  const latest = React.useRef({ lazy, onCloseAutoFocus });
  latest.current = { lazy, onCloseAutoFocus };
  const shown = React.useRef<object | null>(null);
  const request = lazy?.request;

  React.useLayoutEffect(() => {
    if (!request || shown.current === request) return;
    shown.current = request;
    void import("@/lib/native-menu-collect")
      .then(({ openNativeMenu }) => openNativeMenu(container, request))
      .catch(() => "html" as const)
      .then((outcome) => {
        const { lazy, onCloseAutoFocus } = latest.current;
        if (outcome === "html") return lazy?.mount(request);
        if (outcome === "again") return lazy?.arm({ ...request });
        lazy?.close();
        setTimeout(() =>
          onCloseAutoFocus?.(new Event("focusScope.autoFocusOnUnmount", { cancelable: true })),
        );
      });
  }, [container, request]);

  return createPortal(
    <ContextMenuCollectContext.Provider value>{children}</ContextMenuCollectContext.Provider>,
    container,
  );
}
