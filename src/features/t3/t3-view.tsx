import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { presence } from "@/lib/motion-presets";
import { useT3Shell } from "@/lib/t3/shell";
import { useT3Status } from "@/lib/t3/status";
import { T3Connect } from "./t3-connect";
import { T3NewThread } from "./t3-new-thread";
import { T3ThreadList } from "./t3-thread-list";
import { T3ThreadView } from "./t3-thread-view";

export function T3View({
  threadId,
  onThread,
}: {
  threadId: string | null;
  onThread: (id: string | null) => void;
}) {
  const { status, setStatus } = useT3Status();
  const ready = Boolean(status?.installed && status.running && status.connected);
  const { shell, error, loadingOlder, loadOlder, retry } = useT3Shell(ready);
  const [project, setProject] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  if (!ready) return <T3Connect status={status} onStatus={setStatus} />;
  if (creating)
    return (
      <T3NewThread
        projects={shell.projects}
        project={project}
        onProject={setProject}
        onBack={() => setCreating(false)}
        onStarted={(id) => {
          setCreating(false);
          onThread(id);
        }}
      />
    );
  if (threadId)
    return <T3ThreadView key={threadId} threadId={threadId} onBack={() => onThread(null)} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AnimatePresence initial={false}>
        {error && (
          <motion.button
            key="presence"
            {...presence("drop")}
            type="button"
            onClick={retry}
            className="mx-3 mb-2 cursor-pointer rounded-lg bg-destructive/10 px-2 py-1.5 text-left text-xs text-destructive hover:bg-destructive/15"
          >
            {error} · Erneut versuchen
          </motion.button>
        )}
      </AnimatePresence>
      <T3ThreadList
        shell={shell}
        project={project}
        activeId={threadId}
        loadingOlder={loadingOlder}
        onProject={setProject}
        onPick={onThread}
        onNew={() => setCreating(true)}
        onOlder={() => void loadOlder()}
      />
    </div>
  );
}
