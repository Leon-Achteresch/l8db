import * as React from "react";
import { focusOrigin } from "@/lib/keyboard-nav";

export function DialogFocusOrigin({ origin }: { origin: React.RefObject<HTMLElement | null> }) {
  React.useState(() => {
    origin.current = focusOrigin();
  });
  return null;
}
