import { useEffect } from "react";
import { NewBadge } from "@/components/new-badge";
import { feedbackAvailable } from "@/lib/feedback";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { markNewFeatureSeen } from "@/lib/new-features";
import { cn } from "@/lib/utils";

interface Props {
  onClick: () => void;
  className?: string;
}

export function MissingButton({ onClick, className }: Props) {
  const { ref, isNew } = useNewFeatureVisibility<HTMLButtonElement>("search.missing");
  const available = feedbackAvailable();
  useEffect(() => {
    if (!available) markNewFeatureSeen("search.missing");
  }, [available]);
  if (!available) return null;
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      Nicht gefunden?
      {isNew ? <NewBadge /> : null}
    </button>
  );
}
