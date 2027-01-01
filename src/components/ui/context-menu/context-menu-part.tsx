import type * as React from "react";
import { type MenuPartKind, type MenuPartProps, menuParts } from "@/lib/native-menu-mode";

export function ContextMenuPart({
  kind,
  children,
  ref,
  ...props
}: MenuPartProps & {
  kind: MenuPartKind;
  children?: React.ReactNode;
  ref?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      data-menu-part={kind}
      ref={(node) => {
        if (node) menuParts.set(node, props);
        if (typeof ref === "function") return ref(node);
        if (ref) ref.current = node;
      }}
    >
      {children}
    </div>
  );
}
