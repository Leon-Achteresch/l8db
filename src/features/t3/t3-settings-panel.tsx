import { ExternalLink, LoaderCircle, Unplug } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { t3Connect, t3Disconnect, t3Open } from "@/lib/db/t3";
import { appear } from "@/lib/motion-presets";
import { useT3Status } from "@/lib/t3/status";

export function T3SettingsPanel({ onChange }: { onChange: () => void }) {
  const { status, setStatus } = useT3Status();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: typeof t3Connect) => {
    setPending(true);
    setError("");
    try {
      setStatus(await action());
      onChange();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  };
  if (!status) return <LoaderCircle className="size-4 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-2">
      {!status.installed ? (
        <p className="rounded-xl bg-amber-500/[0.08] px-2.5 py-2 text-amber-700 dark:text-amber-300">
          T3 Code wurde nicht gefunden.
        </p>
      ) : !status.running ? (
        <p className="rounded-xl bg-amber-500/[0.08] px-2.5 py-2 text-amber-700 dark:text-amber-300">
          {status.error ?? "T3 Code läuft nicht."}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {status.connected ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() => void run(t3Disconnect)}
          >
            {pending ? <LoaderCircle className="animate-spin" /> : <Unplug />}
            Trennen
          </Button>
        ) : (
          <Button
            size="xs"
            disabled={pending || !status.running}
            onClick={() => void run(t3Connect)}
          >
            {pending && <LoaderCircle className="animate-spin" />}
            Verbinden
          </Button>
        )}
        <AnimatePresence initial={false}>
          {status.running && (
            <PresenceButton
              key="presence"
              exit={false}
              size="xs"
              variant="ghost"
              onClick={() => void t3Open().catch((reason) => setError(String(reason)))}
            >
              <ExternalLink />
              T3 Code öffnen
            </PresenceButton>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence initial={false}>
        {error && (
          <motion.p key="presence" {...appear("drop")} className="text-destructive">
            {error}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
