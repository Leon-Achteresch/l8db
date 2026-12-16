"use client";

import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { CollapsibleMotion } from "./collapsible-motion";

type ContentProps = React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent>;

export function CollapsibleContent({ children, ...props }: ContentProps) {
  return (
    <CollapsiblePrimitive.CollapsibleContent forceMount asChild {...props}>
      <CollapsibleMotion>{children}</CollapsibleMotion>
    </CollapsiblePrimitive.CollapsibleContent>
  );
}
