import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { appear } from "@/lib/motion-presets";
import { type PolicyPreset, policyPreset } from "@/lib/storage/s3";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { SettingsCard } from "./settings-card";
import { isPublicPolicy } from "./storage-risks";
import { useBucketConfig } from "./use-bucket-config";

const PRESETS: [PolicyPreset, string][] = [
  ["private", "Privat (Policy entfernen)"],
  ["public-read", "Öffentlich lesbar"],
  ["public-list", "Öffentlich lesbar + auflistbar"],
  ["public-read-write", "Öffentlich lesen und schreiben"],
];

function pretty(text: string | null): string {
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function PolicySettings({ bucket }: { bucket: string }) {
  const config = useBucketConfig(bucket, "policy");
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  const [pending, setPending] = useState<"public" | "remove" | null>(null);
  const writable = /PutObject|DeleteObject|"s3:\*"|"Action"\s*:\s*\[?\s*"\*"/.test(draft);

  useEffect(() => {
    setDraft(pretty(config.data));
  }, [config.data]);

  function save() {
    if (!draft.trim()) {
      setPending("remove");
      return;
    }
    try {
      JSON.parse(draft);
      setInvalid(null);
    } catch (error) {
      setInvalid(error instanceof Error ? error.message : String(error));
      return;
    }
    if (isPublicPolicy(draft)) setPending("public");
    else void config.save(draft, "Policy gespeichert");
  }

  return (
    <SettingsCard
      title="Bucket-Policy"
      description={
        config.data ? "Eine Policy ist gesetzt." : "Keine Policy – nur authentifizierter Zugriff."
      }
      loading={config.loading}
      error={config.error}
      unsupported={config.unsupported}
      actions={
        !config.readOnly && (
          <Select
            value=""
            onValueChange={(value) => {
              const preset = policyPreset(bucket, value as PolicyPreset);
              if (preset === null) setPending("remove");
              else setDraft(preset);
            }}
          >
            <SelectTrigger size="sm" className="w-44" aria-label="Vorlage">
              <SelectValue placeholder="Vorlage…" />
            </SelectTrigger>
            <SelectContent>
              {PRESETS.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
    >
      <Textarea
        aria-label="Policy JSON"
        className="min-h-40 font-mono text-xs"
        value={draft}
        readOnly={config.readOnly}
        placeholder='{ "Version": "2012-10-17", "Statement": [] }'
        onChange={(event) => setDraft(event.target.value)}
      />
      <AnimatePresence initial={false}>
        {invalid && (
          <motion.p
            key="presence"
            {...appear("drop")}
            className="text-xs text-destructive"
            title={invalid}
          >
            Kein gültiges JSON.
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {!config.readOnly && (
          <motion.div key="presence" {...appear("rise")} className="flex gap-2">
            <Button size="sm" onClick={save} disabled={config.busy}>
              Policy speichern
            </Button>
            <AnimatePresence initial={false}>
              {config.data && (
                <PresenceButton
                  key="presence"
                  size="sm"
                  variant="outline"
                  onClick={() => setPending("remove")}
                  disabled={config.busy}
                >
                  Entfernen
                </PresenceButton>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      <ConfirmActionDialog
        open={pending !== null}
        title={pending === "public" ? "Bucket öffentlich machen?" : "Policy entfernen?"}
        description={
          pending === "public"
            ? writable
              ? `Jeder im Internet kann Objekte in „${bucket}“ lesen, hochladen und löschen.`
              : `Jeder im Internet kann Objekte in „${bucket}“ lesen.`
            : "Zugriffe, die nur die Policy erlaubt, schlagen danach fehl."
        }
        confirmLabel={pending === "public" ? "Öffentlich speichern" : "Entfernen"}
        onOpenChange={(open) => !open && setPending(null)}
        onConfirm={async () => {
          if (pending === "public") await config.save(draft, "Policy gespeichert");
          else await config.remove("Policy entfernt");
        }}
      />
    </SettingsCard>
  );
}
