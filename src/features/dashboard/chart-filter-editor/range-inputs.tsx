import { AnimatePresence, motion } from "motion/react";
import { DateInput } from "@/components/date-input";
import { Input } from "@/components/ui/input";
import { isDateType } from "@/lib/dashboards";
import { appear } from "@/lib/motion-presets";
import type { ChartFilterField } from "../chart-filter-editor";

export function ChartFilterRangeInputs({
  field,
  lower,
  upper,
  setLower,
  setUpper,
  boundsValid,
}: {
  field: ChartFilterField;
  lower: string;
  upper: string;
  setLower: (value: string) => void;
  setUpper: (value: string) => void;
  boundsValid: boolean;
}) {
  const date = isDateType(field.dataType);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        <label htmlFor="range-from" className="space-y-1 text-xs">
          <span>Von (einschließlich)</span>
          {date ? (
            <DateInput
              id="range-from"
              aria-label="Filter von"
              value={lower}
              onValueChange={setLower}
              placeholder="Keine Untergrenze"
            />
          ) : (
            <Input
              id="range-from"
              aria-label="Filter von"
              type="number"
              value={lower}
              onChange={(e) => setLower(e.target.value)}
              placeholder="Keine Untergrenze"
            />
          )}
        </label>
        <label htmlFor="range-to" className="space-y-1 text-xs">
          <span>Bis (einschließlich)</span>
          {date ? (
            <DateInput
              id="range-to"
              aria-label="Filter bis"
              value={upper}
              onValueChange={setUpper}
              placeholder="Keine Obergrenze"
            />
          ) : (
            <Input
              id="range-to"
              aria-label="Filter bis"
              type="number"
              value={upper}
              onChange={(e) => setUpper(e.target.value)}
              placeholder="Keine Obergrenze"
            />
          )}
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Du kannst eine Grenze frei lassen. Gefiltert werden die einzelnen Datensätze, bevor ihre
        Werte zusammengefasst werden.
      </p>
      <AnimatePresence initial={false}>
        {!boundsValid && (
          <motion.p
            key="presence"
            {...appear("drop")}
            role="alert"
            className="text-xs text-destructive"
          >
            Die Untergrenze muss kleiner oder gleich der Obergrenze sein.
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
