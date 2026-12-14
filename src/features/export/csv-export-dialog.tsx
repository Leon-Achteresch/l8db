import { CopyIcon, LoaderIcon, TrashIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useActiveCapabilities } from "@/lib/db-selection";
import { appear, presence } from "@/lib/motion-presets";
import { ColumnMaskList } from "./csv-export-dialog/column-mask-list";
import { CsvOptionsFields } from "./csv-export-dialog/csv-options-fields";
import { type CsvExportDialogProps, PREVIEW_ROWS } from "./csv-export-dialog/types";
import { useCsvExport } from "./csv-export-dialog/use-csv-export";

export function CsvExportDialog({
  open,
  onOpenChange,
  columns,
  rows,
  defaultFileName,
  fullExport,
}: CsvExportDialogProps) {
  const {
    applyTemplate,
    busy,
    confirmed,
    fullMode,
    fullSupported,
    handleCancelExport,
    handleDeleteTemplate,
    handleCopy,
    handleExport,
    handleSaveTemplate,
    limitValid,
    maskFor,
    maxRows,
    needsConfirm,
    optionError,
    options,
    preview,
    progressRows,
    setConfirmed,
    setFullMode,
    setMaskMode,
    setMaskText,
    setMaxRows,
    setTemplateName,
    templateId,
    templateName,
    templates,
    totalRows,
    update,
  } = useCsvExport({ open, onOpenChange, columns, rows, defaultFileName, fullExport });
  const { terms } = useActiveCapabilities();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>CSV exportieren</DialogTitle>
          <DialogDescription>
            {totalRows !== null && totalRows > rows.length
              ? `${rows.length} von ${totalRows} ${terms.rows} geladen`
              : `${rows.length} geladene ${rows.length === 1 ? terms.row : terms.rows}`}
            , {columns.length} {columns.length === 1 ? terms.column : terms.columns}.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <div className="grid gap-1.5">
            <Label htmlFor="csv-template">Vorlage</Label>
            <div className="flex gap-2">
              <Select value={templateId} onValueChange={applyTemplate}>
                <SelectTrigger id="csv-template" size="sm" className="flex-1">
                  <SelectValue placeholder="Keine Vorlage" />
                </SelectTrigger>
                <SelectContent searchable>
                  {templates.length === 0 ? (
                    <SelectItem value="__none__" disabled>
                      Keine Vorlagen gespeichert
                    </SelectItem>
                  ) : (
                    templates.map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                size="sm"
                onClick={handleDeleteTemplate}
                disabled={!templateId}
                aria-label="Vorlage löschen"
              >
                <TrashIcon className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="csv-template-name">Als Vorlage speichern</Label>
            <div className="flex gap-2">
              <Input
                id="csv-template-name"
                value={templateName}
                placeholder="Name"
                onChange={(event) => setTemplateName(event.target.value)}
              />
              <Button variant="outline" size="sm" onClick={handleSaveTemplate}>
                Speichern
              </Button>
            </div>
          </div>
        </div>

        <CsvOptionsFields options={options} update={update} />

        <ColumnMaskList
          columns={columns}
          maskFor={maskFor}
          setMaskMode={setMaskMode}
          setMaskText={setMaskText}
        />

        <AnimatePresence initial={false}>
          {fullSupported && (
            <motion.div
              key="presence"
              {...presence("rise")}
              className="grid gap-2 rounded-md border p-3"
            >
              <div className="flex items-center justify-between">
                <Label htmlFor="csv-full">Alle gefilterten {terms.rows} exportieren</Label>
                <Switch
                  id="csv-full"
                  checked={fullMode}
                  onCheckedChange={(checked) => {
                    setFullMode(checked);
                    setConfirmed(false);
                  }}
                  aria-label={`Alle gefilterten ${terms.rows} exportieren`}
                />
              </div>
              {fullMode && (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="csv-max-rows">Zeilenlimit</Label>
                    <Input
                      id="csv-max-rows"
                      value={maxRows}
                      inputMode="numeric"
                      onChange={(event) => setMaxRows(event.target.value)}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {totalRows === null
                      ? "Die Zeilenzahl ist nicht genau bekannt. Der Export streamt direkt aus der Datenbank in die Datei."
                      : `${totalRows} ${terms.rows} entsprechen dem aktuellen Filter.`}
                  </p>
                  <AnimatePresence initial={false}>
                    {needsConfirm && (
                      <motion.div
                        key="presence"
                        {...appear("rise")}
                        className="flex items-center justify-between"
                      >
                        <Label htmlFor="csv-confirm" className="text-xs">
                          Großen Export bestätigen
                        </Label>
                        <Switch
                          id="csv-confirm"
                          checked={confirmed}
                          onCheckedChange={setConfirmed}
                          aria-label="Großen Export bestätigen"
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <AnimatePresence initial={false}>
                    {busy && (
                      <motion.div
                        key="presence"
                        {...appear("rise")}
                        className="flex items-center justify-between"
                      >
                        <span className="text-xs text-muted-foreground">
                          {progressRows} Zeilen geschrieben
                        </span>
                        <Button variant="outline" size="sm" onClick={handleCancelExport}>
                          Abbrechen
                        </Button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="grid gap-1.5">
          <Label>Vorschau (erste {PREVIEW_ROWS} Zeilen)</Label>
          {optionError ? (
            <p className="text-xs text-destructive">{optionError}</p>
          ) : (
            <pre className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre">
              {preview || "(keine Zeilen)"}
            </pre>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Schließen
          </Button>
          {!fullMode && (
            <Button variant="outline" onClick={handleCopy} disabled={busy || Boolean(optionError)}>
              <CopyIcon className="size-3.5" />
              Kopieren
            </Button>
          )}
          <Button
            onClick={() => void handleExport()}
            disabled={
              busy ||
              Boolean(optionError) ||
              (fullMode && !limitValid) ||
              (needsConfirm && !confirmed)
            }
            disabledReason={
              busy
                ? "Export läuft bereits"
                : (optionError ??
                  (fullMode && !limitValid ? "Ungültiges Zeilenlimit" : "Export zuerst bestätigen"))
            }
          >
            {busy && <LoaderIcon className="size-3.5 animate-spin" />}
            Exportieren
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export type { FullTableExportSource } from "./csv-export-dialog/types";
