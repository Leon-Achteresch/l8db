import { PlusIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { appear } from "@/lib/motion-presets";
import {
  emptyLifecycleRule,
  type LifecycleRule,
  lifecycleXml,
  parseLifecycle,
} from "@/lib/storage/s3";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { LifecycleRuleEditor } from "./lifecycle-rule-editor";
import { SettingsCard } from "./settings-card";
import { lifecycleDeletions } from "./storage-risks";
import { useBucketConfig } from "./use-bucket-config";

export function LifecycleSettings({ bucket }: { bucket: string }) {
  const config = useBucketConfig(bucket, "lifecycle");
  const [rules, setRules] = useState<LifecycleRule[]>([]);
  const [confirming, setConfirming] = useState(false);
  const deletions = lifecycleDeletions(rules);
  const removingAll = !rules.length && !!config.data;
  const save = () =>
    rules.length
      ? config.save(lifecycleXml(rules), "Lebenszyklus gespeichert")
      : config.remove("Lebenszyklus entfernt");

  useEffect(() => {
    setRules(parseLifecycle(config.data));
  }, [config.data]);

  return (
    <SettingsCard
      title="Lebenszyklus (Lifecycle)"
      description="Automatisches Löschen, Aufräumen alter Versionen und Speicherklassen-Übergänge."
      loading={config.loading}
      error={config.error}
      unsupported={config.unsupported}
    >
      <AnimatePresence initial={false}>
        {rules.length === 0 && (
          <motion.p key="presence" {...appear("rise")} className="text-xs text-muted-foreground">
            Keine Regeln.
          </motion.p>
        )}
      </AnimatePresence>
      {rules.map((rule, index) => (
        <LifecycleRuleEditor
          key={index}
          rule={rule}
          disabled={config.readOnly}
          onChange={(next) => setRules(rules.map((r, i) => (i === index ? next : r)))}
          onRemove={() => setRules(rules.filter((_, i) => i !== index))}
        />
      ))}
      <AnimatePresence initial={false}>
        {!config.readOnly && (
          <motion.div key="presence" {...appear("rise")} className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRules([...rules, emptyLifecycleRule(rules.length)])}
            >
              <PlusIcon /> Regel
            </Button>
            <Button
              size="sm"
              disabled={config.busy}
              onClick={() => (deletions.length || removingAll ? setConfirming(true) : void save())}
            >
              {removingAll ? "Alle Regeln entfernen" : "Speichern"}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
      <ConfirmActionDialog
        open={confirming}
        title={removingAll ? "Alle Regeln entfernen?" : "Automatisch löschen?"}
        description={
          removingAll ? (
            `Der Lebenszyklus von „${bucket}“ wird gelöscht.`
          ) : (
            <ul className="grid gap-0.5">
              {deletions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )
        }
        confirmLabel={removingAll ? "Entfernen" : "Regeln speichern"}
        onOpenChange={setConfirming}
        onConfirm={async () => {
          await save();
        }}
      />
    </SettingsCard>
  );
}
