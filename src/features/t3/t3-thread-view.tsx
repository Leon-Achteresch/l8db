import { ArrowLeft, ExternalLink, LoaderCircle, RotateCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "@/components/icon-button";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { t3Open, t3Send, t3Stop } from "@/lib/db/t3";
import { appear } from "@/lib/motion-presets";
import { useT3Thread } from "@/lib/t3/thread";
import { T3Composer } from "./t3-composer";
import { T3ItemView } from "./t3-item-view";
import { T3StatusIcon } from "./t3-status-icon";

const WINDOW = 120;

export function T3ThreadView({ threadId, onBack }: { threadId: string; onBack: () => void }) {
  const { thread, error, retry } = useT3Thread(threadId);
  const [shown, setShown] = useState(WINDOW);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  });
  const meta = thread.meta;
  const running = Boolean(meta?.running);
  const items = thread.items.slice(-shown);
  const earlier = thread.items.length - items.length + thread.hidden;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <IconButton
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label="Zur Thread-Liste"
          onClick={onBack}
        >
          <ArrowLeft className="size-4" />
        </IconButton>
        {meta && (
          <T3StatusIcon status={meta.status} running={meta.running} waiting={meta.waiting} />
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {meta?.title || "Thread"}
        </span>
        <AnimatePresence initial={false}>
          {meta?.model && (
            <motion.span
              key="presence"
              {...appear("fade")}
              className="hidden truncate text-[11px] text-muted-foreground sm:inline"
            >
              {meta.model}
            </motion.span>
          )}
        </AnimatePresence>
        <IconButton
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label="In T3 Code öffnen"
          onClick={() => void t3Open(threadId)}
        >
          <ExternalLink className="size-3.5" />
        </IconButton>
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-2"
      >
        <AnimatePresence initial={false}>
          {!thread.ready && !error && (
            <motion.div
              key="presence"
              {...appear("rise")}
              className="grid flex-1 place-items-center"
            >
              <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {earlier > 0 && (
            <PresenceButton
              key="presence"
              exit={false}
              variant="ghost"
              size="sm"
              className="self-center text-muted-foreground"
              disabled={thread.items.length <= items.length}
              onClick={() => {
                pinned.current = false;
                setShown((value) => value + WINDOW);
              }}
            >
              {thread.items.length > items.length
                ? "Frühere anzeigen"
                : `${earlier} frühere nur in T3 Code`}
            </PresenceButton>
          )}
        </AnimatePresence>
        {items.map((item) => (
          <T3ItemView key={item.id} item={item} threadId={threadId} />
        ))}
        {running && !thread.items.some((item) => item.status === "running") && (
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
        )}
        <AnimatePresence initial={false}>
          {error && (
            <motion.div
              key="presence"
              {...appear("drop")}
              className="flex items-center gap-2 text-xs text-destructive"
            >
              <span className="min-w-0 flex-1">{error}</span>
              <Button size="sm" variant="ghost" className="h-7" onClick={retry}>
                <RotateCw />
                Erneut
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <T3Composer
        placeholder={running ? "Nachricht an den laufenden Agenten" : "Antworten"}
        running={running}
        disabled={!thread.ready}
        onSend={async (text, queue) => {
          pinned.current = true;
          await t3Send(threadId, text, queue);
        }}
        onStop={() => t3Stop(threadId)}
      />
    </div>
  );
}
