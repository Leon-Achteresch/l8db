import { LoaderCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type T3Status, t3Connect } from "@/lib/db/t3";
import { presence } from "@/lib/motion-presets";
import { T3Mark } from "./t3-mark";

export function T3Connect({
  status,
  onStatus,
}: {
  status: T3Status | null;
  onStatus: (status: T3Status) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const message = !status
    ? ""
    : !status.installed
      ? "T3 Code ist nicht installiert."
      : !status.running
        ? (status.error ?? "T3 Code läuft nicht.")
        : "";
  const connect = async () => {
    setPending(true);
    setError("");
    try {
      onStatus(await t3Connect());
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <T3Mark className="size-9 rounded-xl text-[13px]" />
      {status === null ? (
        <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
      ) : message ? (
        <p className="text-[13px] text-muted-foreground">{message}</p>
      ) : (
        <Button size="sm" className="rounded-full" disabled={pending} onClick={connect}>
          {pending && <LoaderCircle className="animate-spin" />}
          Mit T3 Code verbinden
        </Button>
      )}
      <AnimatePresence initial={false}>
        {error && (
          <motion.p
            key="presence"
            {...presence("drop")}
            className="max-w-72 text-xs text-destructive"
          >
            {error}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
