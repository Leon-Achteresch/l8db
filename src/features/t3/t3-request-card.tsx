import { CircleHelp, LoaderCircle, ShieldQuestion } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type T3Decision, type T3Item, t3Respond } from "@/lib/db/t3";
import { appear, presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";

const FALLBACK: { decision: T3Decision; label: string }[] = [
  { decision: "accept", label: "Erlauben" },
  { decision: "acceptForSession", label: "Für diesen Thread erlauben" },
  { decision: "decline", label: "Ablehnen" },
];
const LABELS: Record<string, string> = {
  accept: "Erlauben",
  acceptForSession: "Für diesen Thread",
  acceptAlways: "Immer erlauben",
  decline: "Ablehnen",
  cancel: "Abbrechen",
};

export function T3RequestCard({ threadId, item }: { threadId: string; item: T3Item }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const requestId = item.requestId ?? "";
  const send = async (key: string, response: Parameters<typeof t3Respond>[2]) => {
    setPending(key);
    setError("");
    try {
      await t3Respond(threadId, requestId, response);
    } catch (reason) {
      setError(String(reason));
      setPending(null);
    }
  };
  if (item.kind === "approval") {
    const known = (item.options ?? []).filter((option) => Object.hasOwn(LABELS, option.decision));
    const options = known.length ? known : FALLBACK;
    return (
      <fieldset className="space-y-2 rounded-2xl bg-amber-500/10 p-3">
        <legend className="sr-only">{item.title}</legend>
        <p className="flex items-center gap-1.5 text-[13px] font-medium">
          <ShieldQuestion className="size-4 text-amber-600 dark:text-amber-400" />
          {item.title}
        </p>
        <AnimatePresence initial={false}>
          {item.text && (
            <motion.pre
              key="presence"
              {...appear("rise")}
              className="max-h-40 overflow-auto rounded-lg bg-background/70 p-2 font-mono text-[12px] whitespace-pre-wrap"
            >
              {item.text}
            </motion.pre>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {item.detail && (
            <motion.p key="presence" {...appear("rise")} className="text-xs text-muted-foreground">
              {item.detail}
            </motion.p>
          )}
        </AnimatePresence>
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option.decision}
              size="sm"
              variant={option.decision === "accept" ? "default" : "secondary"}
              className="h-7 rounded-full"
              disabled={pending !== null}
              onClick={() =>
                void send(option.decision, { decision: option.decision as T3Decision })
              }
            >
              {pending === option.decision && <LoaderCircle className="animate-spin" />}
              {option.label || LABELS[option.decision]}
            </Button>
          ))}
        </div>
        <AnimatePresence initial={false}>
          {error && (
            <motion.p key="presence" {...presence("drop")} className="text-xs text-destructive">
              {error}
            </motion.p>
          )}
        </AnimatePresence>
      </fieldset>
    );
  }
  const questions = item.questions ?? [];
  const keyOf = (index: number) =>
    questions[index]?.id ?? questions[index]?.question ?? String(index);
  const complete = questions.every(
    (_, index) => picked[keyOf(index)]?.length || custom[keyOf(index)]?.trim(),
  );
  const submit = () => {
    const answers: Record<string, string> = {};
    questions.forEach((_, index) => {
      const key = keyOf(index);
      answers[key] = custom[key]?.trim() || (picked[key] ?? []).join(", ");
    });
    void send("answer", { answers });
  };
  return (
    <fieldset className="space-y-3 rounded-2xl bg-muted/50 p-3">
      <legend className="sr-only">Rückfrage</legend>
      {questions.map((question, index) => {
        const key = keyOf(index);
        return (
          <div key={key} className="space-y-1.5">
            <p className="flex items-start gap-1.5 text-[13px] font-medium">
              <CircleHelp className="mt-0.5 size-4 shrink-0 text-primary" />
              {question.question}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(question.options ?? []).map((option) => {
                const on = picked[key]?.includes(option.label) ?? false;
                return (
                  <button
                    key={option.label}
                    type="button"
                    title={option.description}
                    aria-pressed={on}
                    disabled={pending !== null}
                    onClick={() =>
                      setPicked((state) => {
                        const current = state[key] ?? [];
                        const next = question.multiSelect
                          ? on
                            ? current.filter((label) => label !== option.label)
                            : [...current, option.label]
                          : on
                            ? []
                            : [option.label];
                        return { ...state, [key]: next };
                      })
                    }
                    className={cn(
                      "cursor-pointer rounded-full bg-background px-2.5 py-1 text-[12px] outline-none transition-colors hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60",
                      on && "bg-primary text-primary-foreground hover:bg-primary/90",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <input
              value={custom[key] ?? ""}
              disabled={pending !== null}
              onChange={(event) => setCustom((state) => ({ ...state, [key]: event.target.value }))}
              placeholder="Eigene Antwort"
              aria-label={`Eigene Antwort: ${question.question}`}
              className="h-7 w-full rounded-lg bg-background px-2 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        );
      })}
      <div className="flex gap-1.5">
        <Button
          size="sm"
          className="h-7 rounded-full"
          disabled={!complete || pending !== null}
          onClick={submit}
        >
          {pending === "answer" && <LoaderCircle className="animate-spin" />}
          Antworten
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 rounded-full"
          disabled={pending !== null}
          onClick={() => void send("dismiss", null)}
        >
          Überspringen
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {error && (
          <motion.p key="presence" {...presence("drop")} className="text-xs text-destructive">
            {error}
          </motion.p>
        )}
      </AnimatePresence>
    </fieldset>
  );
}
