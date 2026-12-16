import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { memo, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { InlineError } from "@/components/motion/inline-error";
import { PresenceButton } from "@/components/motion/presence-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { appear, presence } from "@/lib/motion-presets";
import "@/index.css";

const ROWS = Array.from({ length: 500 }, (_, index) => index);
const FIELDS = Array.from({ length: 60 }, (_, index) => index);
const ERRORS = Array.from({ length: 24 }, (_, index) => index);
const SLOTS = Array.from({ length: 8 }, (_, index) => index);

function ViewSlot({ slot, extended }: { slot: number; extended: boolean }) {
  return (
    <div className="flex h-32 flex-col items-start gap-1 text-xs">
      <AnimatePresence initial={false}>
        {extended && (
          <motion.div
            key="presence"
            data-kind="rise"
            {...presence("rise")}
            className="rounded-md bg-muted/40 p-1"
          >
            Abschnitt {slot}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {extended && (
          <motion.p key="presence" data-kind="rise" {...presence("rise")}>
            Hinweis {slot}
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {extended && (
          <motion.p key="presence" data-kind="appear" {...appear("rise")}>
            Stand {slot}
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {extended && (
          <PresenceButton key="presence" data-kind="pop" size="sm" variant="outline">
            Aktion
          </PresenceButton>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {extended && (
          <motion.span key="presence" data-kind="fade" {...presence("fade")}>
            {slot} Zeilen
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

const Row = memo(function Row({
  row,
  checked,
  onToggle,
}: {
  row: number;
  checked: boolean;
  onToggle: (row: number, checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-xs">
      <Checkbox checked={checked} onCheckedChange={(next) => onToggle(row, next === true)} />
      {row}
    </label>
  );
});

function App() {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [failed, setFailed] = useState(false);
  const [extended, setExtended] = useState(false);
  const [tick, setTick] = useState(0);
  const all = selected.size === ROWS.length;
  const toggle = useCallback((row: number, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(row);
      else next.delete(row);
      return next;
    });
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <main className="flex h-dvh flex-col gap-3 overflow-hidden bg-background p-4 text-foreground">
        <button
          type="button"
          data-testid="reset"
          className="sr-only"
          onClick={() => {
            setSelected(new Set());
            setFailed(false);
            setExtended(false);
          }}
        >
          Zurücksetzen
        </button>
        <Collapsible>
          <CollapsibleTrigger data-testid="collapsible-trigger" className="text-sm">
            Erweitert
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-3">
            <div
              data-testid="collapsible"
              className="grid gap-2"
              style={{ gridTemplateColumns: "repeat(8, minmax(0, 1fr))" }}
            >
              {FIELDS.map((field) => (
                <input key={field} className="h-7 rounded-md bg-muted px-2 text-xs" />
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
        <Tabs defaultValue="rows" className="min-h-0 flex-1">
          <TabsList>
            <TabsTrigger value="rows">Zeilen</TabsTrigger>
            <TabsTrigger value="form">Formular</TabsTrigger>
            <TabsTrigger value="view">Ansicht</TabsTrigger>
          </TabsList>
          <TabsContent value="rows" className="flex min-h-0 flex-col gap-2">
            <div className="flex h-8 items-center gap-2">
              <button
                type="button"
                data-testid="select-all"
                className="text-xs underline"
                onClick={() => setSelected(all ? new Set() : new Set(ROWS))}
              >
                Alle
              </button>
              <AnimatePresence initial={false}>
                {selected.size > 0 && (
                  <motion.div
                    key="selection"
                    data-testid="selection"
                    className="rounded-lg bg-muted/40 px-3 py-1 text-xs"
                    {...presence("rise")}
                  >
                    {selected.size} ausgewählt
                  </motion.div>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {selected.size > 0 && (
                  <motion.span
                    key="dot"
                    data-testid="dot"
                    className="size-2 rounded-full bg-amber-500"
                    {...presence("pop")}
                  />
                )}
              </AnimatePresence>
            </div>
            <div
              className="grid min-h-0 flex-1 content-start gap-1 overflow-auto"
              style={{ gridTemplateColumns: "repeat(10, minmax(0, 1fr))" }}
            >
              {ROWS.map((row) => (
                <Row key={row} row={row} checked={selected.has(row)} onToggle={toggle} />
              ))}
            </div>
          </TabsContent>
          <TabsContent value="form" className="min-h-0 overflow-auto">
            <button
              type="button"
              data-testid="toggle-errors"
              className="text-xs underline"
              onClick={() => setFailed(!failed)}
            >
              Prüfen
            </button>
            <div
              className="grid gap-2 pt-2"
              style={{ gridTemplateColumns: "repeat(6, minmax(0, 1fr))" }}
            >
              {ERRORS.map((field) => (
                <div key={field} className="flex h-12 flex-col gap-1">
                  <input className="h-7 rounded-md bg-muted px-2 text-xs" />
                  <InlineError className="text-xs text-destructive">
                    {failed ? `Feld ${field} fehlt` : null}
                  </InlineError>
                </div>
              ))}
            </div>
          </TabsContent>
          <TabsContent value="view" className="min-h-0 overflow-auto">
            <div className="flex gap-3 text-xs">
              <button
                type="button"
                data-testid="toggle-view"
                onClick={() => setExtended(!extended)}
              >
                Modus
              </button>
              <button type="button" data-testid="tick" onClick={() => setTick(tick + 1)}>
                Stand {tick}
              </button>
            </div>
            <div
              className="grid gap-2 pt-2"
              style={{ gridTemplateColumns: "repeat(8, minmax(0, 1fr))" }}
            >
              {SLOTS.map((slot) => (
                <ViewSlot key={slot} slot={slot} extended={extended} />
              ))}
            </div>
          </TabsContent>
        </Tabs>
      </main>
    </MotionConfig>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
