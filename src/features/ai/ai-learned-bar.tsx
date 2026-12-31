import { RotateCcw, ThumbsDown, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AiLearned, AiLearnedStatus } from "@/lib/db/ai";
import { cn } from "@/lib/utils";

const LABEL = {
  answer: "Ohne KI",
  candidate: "",
  active: "Gemerkt",
  blocked: "Gesperrt",
};

export function AiLearnedBar({
  learned,
  disabled,
  onAskAi,
  onChange,
}: {
  learned: AiLearned;
  disabled: boolean;
  onAskAi: () => void;
  onChange: (status: AiLearnedStatus) => void;
}) {
  const answer = learned.state === "answer";
  const action = "h-7 gap-1.5 rounded-full px-2.5 text-xs font-normal";
  return (
    <section aria-label="Gelernte Antwort" className="pt-1">
      <div className="flex flex-wrap items-center gap-1">
        {LABEL[learned.state] && (
          <span
            className={cn(
              "mr-1 inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium tabular-nums",
              learned.state === "blocked"
                ? "bg-muted text-muted-foreground"
                : "bg-primary/10 text-primary",
            )}
          >
            <Zap className="size-3.5" />
            {LABEL[learned.state]}
            {answer && ` · 0 Tokens · ${learned.ms ?? 0} ms`}
          </span>
        )}
        {learned.state === "candidate" && (
          <Button
            size="sm"
            variant="secondary"
            className={action}
            onClick={() => onChange("active")}
          >
            <Zap className="size-3.5" />
            Stimmt, künftig ohne KI
          </Button>
        )}
        {answer && (
          <Button
            size="sm"
            variant="ghost"
            className={action}
            disabled={disabled}
            onClick={onAskAi}
          >
            <RotateCcw className="size-3.5" />
            Mit KI neu fragen
          </Button>
        )}
        {learned.state !== "blocked" && (
          <Button size="sm" variant="ghost" className={action} onClick={() => onChange("blocked")}>
            <ThumbsDown className="size-3.5" />
            Stimmt nicht
          </Button>
        )}
      </div>
    </section>
  );
}
