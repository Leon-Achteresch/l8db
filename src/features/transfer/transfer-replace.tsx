import { AnimatePresence, motion } from "motion/react";
import { NewBadge } from "@/components/new-badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { TransferContent, TransferPlan } from "@/lib/db";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";

export function TransferReplace({
  plan,
  replace,
  whole,
  content,
  onReplace,
}: {
  plan: TransferPlan | null;
  replace: boolean;
  whole: boolean;
  content: TransferContent;
  onReplace: (value: boolean) => void;
}) {
  const label =
    content === "data"
      ? "Zieltabellen vorher leeren"
      : whole
        ? "Ziel vollständig überschreiben"
        : "Vorhandene Objekte überschreiben";
  const feature = useNewFeatureVisibility<HTMLElement>("transfer.replace");
  const replaced = plan?.replace ? plan.replaced : [];
  return (
    <section
      ref={feature.ref}
      className={
        replace
          ? "rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-xs"
          : "rounded-xl border bg-card p-4 text-xs"
      }
    >
      <div className="flex items-center gap-2">
        <Switch id="transfer-replace" size="sm" checked={replace} onCheckedChange={onReplace} />
        <Label htmlFor="transfer-replace" className="text-xs font-semibold">
          {label}
        </Label>
        {feature.isNew && <NewBadge />}
      </div>
      <AnimatePresence initial={false}>
        {plan && !plan.atomic && replace && (
          <motion.p key="presence" {...appear("rise")} className="mt-2 text-muted-foreground">
            {plan.secured
              ? "Alter Stand wird bis zum Erfolg gesichert."
              : "Lässt sich nicht zurückrollen."}
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {replace && plan?.replace && (
          <motion.div key="presence" {...appear("rise")} className="mt-2">
            <p className="font-medium text-destructive">
              {replaced.length
                ? `${replaced.length} Objekte im Ziel werden gelöscht`
                : "Das Zielschema ist leer"}
            </p>
            <AnimatePresence initial={false}>
              {replaced.length > 0 && (
                <motion.ul
                  key="presence"
                  {...presence("rise")}
                  className="mt-1.5 max-h-40 overflow-y-auto font-mono break-all text-muted-foreground"
                >
                  {replaced.slice(0, 200).map((object) => (
                    <li key={object}>{object}</li>
                  ))}
                  {replaced.length > 200 && <li>… und {replaced.length - 200} weitere</li>}
                </motion.ul>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
