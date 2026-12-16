import { ArrowUp, ListPlus, LoaderCircle, Square } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { IconButton } from "@/components/icon-button";
import { presence } from "@/lib/motion-presets";

export function T3Composer({
  placeholder,
  running,
  disabled,
  onSend,
  onStop,
}: {
  placeholder: string;
  running: boolean;
  disabled?: boolean;
  onSend: (text: string, queue: boolean) => Promise<void>;
  onStop?: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submit = async (queue: boolean) => {
    const value = text.trim();
    if (!value || pending) return;
    setPending(true);
    setError("");
    try {
      await onSend(value, queue);
      setText("");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="shrink-0 px-3 pt-1 pb-3">
      <div className="rounded-2xl bg-muted/60 p-2 focus-within:ring-2 focus-within:ring-ring">
        <textarea
          value={text}
          rows={2}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit(running && !event.altKey);
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="max-h-40 w-full resize-none bg-transparent px-1 text-[13px] leading-5 outline-none placeholder:text-muted-foreground"
        />
        <div className="flex items-center justify-end gap-1">
          {running && onStop && (
            <IconButton
              size="icon"
              variant="ghost"
              className="size-7 rounded-full"
              aria-label="Lauf stoppen"
              onClick={() => void onStop().catch((reason) => setError(String(reason)))}
            >
              <Square className="size-3.5 fill-current" />
            </IconButton>
          )}
          {running && (
            <IconButton
              size="icon"
              variant="secondary"
              className="size-7 rounded-full"
              aria-label="Danach senden"
              title="Danach senden (Enter)"
              disabled={!text.trim() || pending || disabled}
              onClick={() => void submit(true)}
            >
              <ListPlus className="size-3.5" />
            </IconButton>
          )}
          <IconButton
            size="icon"
            className="size-7 rounded-full"
            aria-label={running ? "Sofort senden" : "Senden"}
            title={running ? "Sofort senden (Alt+Enter)" : "Senden (Enter)"}
            disabled={!text.trim() || pending || disabled}
            onClick={() => void submit(false)}
          >
            {pending ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <ArrowUp className="size-3.5" />
            )}
          </IconButton>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {error && (
          <motion.p
            key="presence"
            {...presence("drop")}
            className="mt-1 px-1 text-xs text-destructive"
          >
            {error}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
