import { Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { type AiLearnedQuestion, aiLearnedDelete, aiLearnedList, aiLearnedSet } from "@/lib/db/ai";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";

export function AiLearnedQuestions({
  connectionId,
  open,
}: {
  connectionId: string;
  open: boolean;
}) {
  const [questions, setQuestions] = useState<AiLearnedQuestion[]>([]);
  const feature = useNewFeatureVisibility<HTMLElement>(
    open ? "ai.chat.plus.knowledge.learned" : undefined,
  );
  useEffect(() => {
    setQuestions([]);
    if (!open) return;
    let live = true;
    void aiLearnedList(connectionId)
      .then((entries) => {
        if (live) setQuestions(entries);
      })
      .catch((error) => toast.error(String(error)));
    return () => {
      live = false;
    };
  }, [open, connectionId]);
  const change = (task: Promise<void>, next: AiLearnedQuestion[]) =>
    void task.then(() => setQuestions(next)).catch((error) => toast.error(String(error)));
  return (
    <section ref={feature.ref} className="space-y-1" aria-label="Gelernte Fragen">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <Zap className="size-3.5 text-primary" />
        Gelernte Fragen
        {feature.isNew && <NewBadge />}
      </h3>
      {!questions.length && (
        <p className="text-xs text-muted-foreground">
          Bestätige im Chat eine Antwort mit „Stimmt, künftig ohne KI“.
        </p>
      )}
      {questions.map((question) => (
        <details key={question.id} className="rounded-lg px-2 py-1.5 hover:bg-muted/40">
          <summary className="flex cursor-pointer items-center gap-3 text-xs">
            <span className="min-w-0 flex-1 truncate font-medium">{question.title}</span>
            <span className="tabular-nums text-muted-foreground">{question.uses}×</span>
            <Switch
              size="sm"
              aria-label={`${question.title} ohne KI beantworten`}
              checked={question.status === "active"}
              onClick={(event) => event.stopPropagation()}
              onCheckedChange={(checked) => {
                const status = checked ? "active" : "blocked";
                change(
                  aiLearnedSet(connectionId, question.id, status),
                  questions.map((entry) =>
                    entry.id === question.id ? { ...entry, status } : entry,
                  ),
                );
              }}
            />
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              aria-label={`${question.title} löschen`}
              onClick={(event) => {
                event.preventDefault();
                change(
                  aiLearnedDelete(connectionId, question.id),
                  questions.filter((entry) => entry.id !== question.id),
                );
              }}
            >
              <Trash2 className="size-3" />
            </Button>
          </summary>
          <pre className="mt-2 overflow-x-auto rounded-md bg-muted/50 p-2 font-mono text-[11px] whitespace-pre-wrap">
            {question.sql}
          </pre>
        </details>
      ))}
    </section>
  );
}
