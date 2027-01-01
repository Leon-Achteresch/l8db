import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { nativeMenusEnabled } from "@/lib/native-menu-mode";
import { ContextMenuLazyContext, type ContextMenuPoint } from "./context-menu-lazy";

export function ContextMenu({
  eager = false,
  children,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Root> & { eager?: boolean }) {
  const [live, setLive] = React.useState(() => eager && !nativeMenusEnabled());
  const [request, setRequest] = React.useState<ContextMenuPoint | null>(null);
  const pending = React.useRef<ContextMenuPoint | null>(null);
  const openChanged = React.useRef(onOpenChange);
  openChanged.current = onOpenChange;
  const lazy = React.useMemo(() => {
    const mount = (point: ContextMenuPoint) => {
      pending.current = point;
      setRequest(null);
      setLive(true);
    };
    return {
      live,
      eager,
      pending,
      request,
      mount,
      arm: (point: ContextMenuPoint) => {
        if (!nativeMenusEnabled()) return mount(point);
        setRequest(point);
        openChanged.current?.(true);
      },
      close: () => {
        setRequest(null);
        openChanged.current?.(false);
      },
    };
  }, [live, eager, request]);
  return (
    <ContextMenuLazyContext.Provider value={lazy}>
      {live ? (
        <ContextMenuPrimitive.Root data-slot="context-menu" onOpenChange={onOpenChange} {...props}>
          {children}
        </ContextMenuPrimitive.Root>
      ) : (
        children
      )}
    </ContextMenuLazyContext.Provider>
  );
}
