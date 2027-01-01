import { Dialog as SheetPrimitive } from "radix-ui";
import type * as React from "react";
import { useTransitionOpen } from "@/lib/hooks/use-transition-open";
import { SheetModalContext } from "./sheet-modal-context";

export function Sheet({
  open,
  defaultOpen,
  onOpenChange,
  modal = true,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Root>) {
  const [isOpen, setOpen] = useTransitionOpen(open, defaultOpen, onOpenChange);
  return (
    <SheetModalContext value={modal}>
      <SheetPrimitive.Root
        data-slot="sheet"
        {...props}
        modal={modal}
        open={isOpen}
        onOpenChange={setOpen}
      />
    </SheetModalContext>
  );
}
