import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import * as React from "react";
import { DialogFocusOrigin } from "@/components/ui/dialog/dialog-focus-origin";
import { useModalFocus } from "@/components/ui/use-modal-focus";
import { cn } from "@/lib/utils";
import { AlertDialogOverlay } from "./alert-dialog-overlay";
import { AlertDialogPortal } from "./alert-dialog-portal";

export function AlertDialogContent({
  className,
  size = "default",
  children,
  ref,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
  size?: "default" | "sm";
}) {
  const { origin, content } = useModalFocus({ ref, onCloseAutoFocus });
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        data-modal=""
        data-size={size}
        className={cn(
          "group/alert-dialog-content fixed top-1/2 left-1/2 z-50 grid w-full grid-cols-1 -translate-x-1/2 -translate-y-1/2 gap-6 rounded-xl bg-popover p-6 text-popover-foreground ring-1 ring-foreground/10 ease-smooth-out data-open:duration-250 data-closed:duration-150 outline-none data-[size=default]:max-w-xs data-[size=sm]:max-w-xs data-[size=default]:sm:max-w-lg data-open:animate-in data-open:fade-in-0 data-open:zoom-in-96 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-96",
          className,
        )}
        ref={content.ref}
        onCloseAutoFocus={content.onCloseAutoFocus}
        {...props}
      >
        <DialogFocusOrigin origin={origin} />
        {children}
      </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
  );
}
