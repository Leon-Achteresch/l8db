import { CopyIcon } from "lucide-react";
import { IconButton } from "@/components/icon-button";
import { copyWithToast } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

export function CopyButton({
  text,
  label,
  className,
}: {
  text: string | (() => string) | null | undefined;
  label: string;
  className?: string;
}) {
  return (
    <IconButton
      size="icon-sm"
      variant="ghost"
      className={cn("text-muted-foreground", className)}
      aria-label={`${label} kopieren`}
      disabled={!text}
      onClick={() => text && void copyWithToast(typeof text === "function" ? text() : text, label)}
    >
      <CopyIcon className="size-3.5" />
    </IconButton>
  );
}
