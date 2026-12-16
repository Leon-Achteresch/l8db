import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { asWorkbenchTab } from "@/features/shell/as-workbench-tab";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/features/shell/workbench-dialog";
import type { SavedConnection } from "@/lib/connections";
import type { DatagenLocale } from "@/lib/db";
import { appear } from "@/lib/motion-presets";
import { useCapabilities } from "@/lib/providers";
import { DatagenColumnRow } from "./datagen-column-row";
import { DatagenMaskRow } from "./datagen-mask-row";
import { DatagenPreviewTable } from "./datagen-preview-table";
import { type DatagenMode, useTestData } from "./use-test-data";

interface Props {
  connection: SavedConnection;
  database: string | null;
  schema: string;
  table: string;
  readOnly: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: () => void;
}

function numeric(text: string, fallback: number): number {
  const value = Math.round(Number(text));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function TestDataDialogContent({
  connection,
  database,
  schema,
  table,
  readOnly,
  open,
  onOpenChange: setOpen,
  onComplete,
}: Props) {
  const state = useTestData({ open, connection, database, schema, table, onComplete });
  const transactional = useCapabilities(connection.kind).transactions;
  const blocked = readOnly || state.running || state.loading || state.issues.length > 0;

  return (
    <>
      <Dialog
        busy={state.running}
        open={open}
        onOpenChange={(next) => !state.running && setOpen(next)}
      >
        <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Testdaten · {[schema, table].filter(Boolean).join(".")}</DialogTitle>
            <DialogDescription>
              {state.mode === "copy"
                ? "Kopiert vorhandene Zeilen in eine Zieltabelle und ersetzt sensible Spalten durch Maskierungswerte."
                : "Füllt die Tabelle mit erfundenen Daten. Für jede Spalte ist ein passender Generator vorgeschlagen – nur anpassen, was nicht passt. Fremdschlüssel verwenden vorhandene Werte der Elterntabelle."}
            </DialogDescription>
          </DialogHeader>
          <Tabs value={state.mode} onValueChange={(value) => state.setMode(value as DatagenMode)}>
            <TabsList>
              <TabsTrigger value="generate" disabled={state.running}>
                Generieren
              </TabsTrigger>
              <TabsTrigger value="copy" disabled={state.running}>
                Maskierte Kopie
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <AnimatePresence initial={false}>
            {state.mode === "copy" && (
              <motion.div key="presence" {...appear("rise")} className="grid grid-cols-2 gap-3">
                <div className="grid gap-1">
                  <Label htmlFor="datagen-target-schema" className="text-xs">
                    Zielschema
                  </Label>
                  <Input
                    id="datagen-target-schema"
                    value={state.targetSchema}
                    onChange={(event) => state.setTargetSchema(event.target.value)}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="datagen-target-table" className="text-xs">
                    Zieltabelle (gleiche Spaltennamen)
                  </Label>
                  <Input
                    id="datagen-target-table"
                    value={state.targetTable}
                    onChange={(event) => state.setTargetTable(event.target.value)}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="grid gap-1">
              <Label htmlFor="datagen-rows" className="text-xs">
                {state.mode === "copy" ? "Max. Zeilen" : "Zeilen"}
              </Label>
              <Input
                id="datagen-rows"
                type="number"
                min={1}
                value={state.rows}
                onChange={(event) => state.setRows(numeric(event.target.value, state.rows))}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="datagen-batch" className="text-xs">
                Zeilen pro INSERT
              </Label>
              <Input
                id="datagen-batch"
                type="number"
                min={1}
                value={state.batchSize}
                onChange={(event) =>
                  state.setBatchSize(Math.max(1, numeric(event.target.value, state.batchSize)))
                }
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="datagen-seed" className="text-xs">
                Zufalls-Seed
              </Label>
              <Input
                id="datagen-seed"
                type="number"
                min={0}
                value={state.seed}
                onChange={(event) => state.setSeed(numeric(event.target.value, state.seed))}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="datagen-locale" className="text-xs">
                Sprache der Werte
              </Label>
              <Select
                value={state.locale}
                onValueChange={(value) => state.setLocale(value as DatagenLocale)}
              >
                <SelectTrigger id="datagen-locale" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="de">Deutsch</SelectItem>
                  <SelectItem value="en">Englisch</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end justify-between gap-2 pb-2 text-xs font-medium">
              <Label
                htmlFor="datagen-transaction"
                className="text-xs"
                title="Bei einem Fehler wird alles zurückgerollt"
              >
                Alles oder nichts
              </Label>
              <Switch
                id="datagen-transaction"
                checked={transactional && state.transaction}
                onCheckedChange={state.setTransaction}
                disabled={!transactional}
              />
            </div>
          </div>
          <p className="-mt-1 text-[11px] text-muted-foreground">
            Gleicher Seed erzeugt bei jedem Lauf dieselben Werte.
          </p>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border px-3 pb-1">
            {state.mode === "generate" && !state.loading && (
              <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,10rem)_11rem_minmax(0,1fr)_5.5rem] gap-2 border-b bg-background py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                <span>Spalte</span>
                <span>Inhalt</span>
                <span>Einstellungen</span>
                <span title="Anteil der Zeilen, die NULL erhalten">Leer (NULL)</span>
              </div>
            )}
            <AnimatePresence initial={false}>
              {state.loading && (
                <motion.p
                  key="presence"
                  {...appear("rise")}
                  className="py-6 text-center text-xs text-muted-foreground"
                >
                  Lade Spalten…
                </motion.p>
              )}
            </AnimatePresence>
            {!state.loading &&
              state.columns.map((column) =>
                state.mode === "copy" ? (
                  <DatagenMaskRow
                    key={column.name}
                    column={column}
                    mask={state.masks.find((mask) => mask.column === column.name) ?? null}
                    onColumn={(patch) => state.updateColumn(column.name, patch)}
                    onMask={(mask) => state.setMask(column.name, mask)}
                  />
                ) : (
                  <DatagenColumnRow
                    key={column.name}
                    column={column}
                    onChange={(patch) => state.updateColumn(column.name, patch)}
                  />
                ),
              )}
          </div>
          {state.preview && <DatagenPreviewTable preview={state.preview} />}
          <AnimatePresence initial={false}>
            {state.running && (
              <motion.div key="presence" {...appear("rise")} className="space-y-1">
                <Progress value={Math.min(100, (state.progress / Math.max(1, state.rows)) * 100)} />
                <p className="text-xs text-muted-foreground tabular-nums">
                  {state.progress.toLocaleString("de-DE")} / {state.rows.toLocaleString("de-DE")}{" "}
                  Zeilen
                </p>
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {readOnly && (
              <motion.p key="presence" {...appear("rise")} className="text-xs text-amber-600">
                Verbindung ist schreibgeschützt – nur Vorschau möglich.
              </motion.p>
            )}
          </AnimatePresence>
          {[...state.issues, ...(state.error ? [state.error] : [])].map((issue) => (
            <p key={issue} className="text-xs text-destructive">
              {issue}
            </p>
          ))}
          <DialogFooter>
            {state.running ? (
              <Button variant="outline" onClick={state.cancel}>
                Abbrechen
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setOpen(false)}>
                Schließen
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={state.previewing || state.loading || state.issues.length > 0}
              onClick={() => void state.loadPreview()}
            >
              Vorschau (20 Zeilen)
            </Button>
            <Button disabled={blocked} onClick={() => void state.run()}>
              {state.mode === "copy" ? "Kopieren" : "Generieren"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export const TestDataDialog = asWorkbenchTab(
  TestDataDialogContent,
  (props) => `Testdaten · ${props.schema}.${props.table}`,
);
