import { type RefObject, useRef, useState } from "react";

import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function DataTableHeaderName({
  name,
  isFk = false,
  className,
}: {
  name: string;
  isFk?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  const shown = useRef(false);
  if (open) shown.current = true;

  return (
    <>
      <span
        ref={ref}
        className={cn(
          "min-w-0 truncate font-mono font-semibold text-[12px] tracking-tight",
          isFk ? "text-blue-600 dark:text-blue-400" : "text-foreground/80",
          className,
        )}
        onPointerEnter={() => {
          const el = ref.current;
          if (el && el.scrollWidth > el.clientWidth) setOpen(true);
        }}
        onPointerLeave={() => setOpen(false)}
        onPointerDown={() => setOpen(false)}
      >
        {name}
      </span>
      {shown.current && (
        <Popover open={open}>
          <PopoverAnchor virtualRef={ref as RefObject<HTMLSpanElement>} />
          <PopoverContent
            align="start"
            side="bottom"
            sideOffset={6}
            className="pointer-events-none w-auto max-w-sm gap-0 p-2 font-mono text-xs font-semibold"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            {name}
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
