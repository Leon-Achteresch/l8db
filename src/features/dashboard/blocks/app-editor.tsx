import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { IconButton } from "@/components/icon-button";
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
import {
  APP_DATA_NAME,
  type Dataset,
  emptyDataset,
  MAX_APP_CODE,
  MAX_APP_DATA,
  useDashboardsStore,
  usedDatasetIds,
} from "@/lib/dashboards";
import { SqlEditor } from "../sql-editor";
import { BlockField } from "./block-field";

interface DataDraft {
  name: string;
  dataset: Dataset;
}

const CODE = -1;

export function AppEditor({
  dashboardId,
  widgetId,
  onClose,
}: {
  dashboardId: string;
  widgetId: string;
  onClose: () => void;
}) {
  const [initial] = useState(() => {
    const dashboard = useDashboardsStore.getState().dashboards.find((d) => d.id === dashboardId);
    const widget = dashboard?.widgets.find((w) => w.id === widgetId);
    const data = Object.entries(widget?.block?.data ?? {}).flatMap(([name, id]): DataDraft[] => {
      const dataset = dashboard?.datasets.find((entry) => entry.id === id);
      return dataset ? [{ name, dataset }] : [];
    });
    return { title: widget?.title ?? "", code: widget?.block?.code ?? "", data };
  });
  const [title, setTitle] = useState(initial.title);
  const [code, setCode] = useState(initial.code);
  const [data, setData] = useState(initial.data);
  const [tab, setTab] = useState(CODE);
  const [error, setError] = useState("");
  const open = data[tab];
  const patchDraft = (patch: Partial<DataDraft>) =>
    setData((list) => list.map((entry, index) => (index === tab ? { ...entry, ...patch } : entry)));
  const names = data.map((entry) => entry.name);
  const invalid = names.find(
    (name, index) => !APP_DATA_NAME.test(name) || names.indexOf(name) !== index,
  );
  const save = async () => {
    try {
      const { compileApp } = await import("@/lib/dashboard-app/compile");
      if (code.length > MAX_APP_CODE) throw new Error("Der Code ist größer als 256 KB.");
      compileApp(code);
    } catch (reason) {
      setTab(CODE);
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    useDashboardsStore.getState().update(dashboardId, (dashboard) => {
      const before = new Set(
        usedDatasetIds(dashboard.widgets.filter((widget) => widget.id === widgetId)),
      );
      const widgets = dashboard.widgets.map((widget) =>
        widget.id === widgetId && widget.block
          ? {
              ...widget,
              title: title.trim(),
              block: {
                ...widget.block,
                code,
                data: Object.fromEntries(data.map((entry) => [entry.name, entry.dataset.id])),
              },
            }
          : widget,
      );
      const used = usedDatasetIds(widgets);
      const own = new Map(data.map((entry) => [entry.dataset.id, entry.dataset]));
      const kept = dashboard.datasets
        .filter((dataset) => used.has(dataset.id) || !before.has(dataset.id))
        .map((dataset) => own.get(dataset.id) ?? dataset);
      const known = new Set(kept.map((dataset) => dataset.id));
      return {
        widgets,
        datasets: [...kept, ...[...own.values()].filter((dataset) => !known.has(dataset.id))],
      };
    });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[85vh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>App bearbeiten</DialogTitle>
          <DialogDescription className="sr-only">Code und Daten der App</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            aria-label="Name der App"
            placeholder="Name"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            className="mr-3 h-8 w-52 text-xs"
          />
          {["Code", ...names].map((name, index) => (
            <Button
              key={index === 0 ? "code" : data[index - 1].dataset.id}
              size="sm"
              variant={tab === index - 1 ? "secondary" : "ghost"}
              aria-pressed={tab === index - 1}
              onClick={() => setTab(index - 1)}
            >
              {name || "Ohne Name"}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={data.length >= MAX_APP_DATA}
            onClick={() => {
              let n = data.length + 1;
              while (names.includes(`daten${n}`)) n++;
              const name = `daten${n}`;
              setData((list) => [
                ...list,
                { name, dataset: { ...emptyDataset(name), mode: "expert" } },
              ]);
              setTab(data.length);
            }}
          >
            <PlusIcon /> Daten
          </Button>
        </div>
        {open && (
          <div className="flex flex-wrap items-end gap-3">
            <BlockField label="Name im Code">
              <Input
                value={open.name}
                aria-invalid={!APP_DATA_NAME.test(open.name)}
                onChange={(event) =>
                  patchDraft({
                    name: event.target.value,
                    dataset: { ...open.dataset, name: event.target.value },
                  })
                }
                className="h-8 w-44 font-mono text-xs"
              />
            </BlockField>
            {open.dataset.mode === "expert" && (
              <BlockField label="Datumsspalte für den Zeitraum">
                <Input
                  value={open.dataset.mapping.dateColumn ?? ""}
                  onChange={(event) =>
                    patchDraft({
                      dataset: {
                        ...open.dataset,
                        mapping: {
                          ...open.dataset.mapping,
                          dateColumn: event.target.value.trim() || null,
                        },
                      },
                    })
                  }
                  className="h-8 w-52 font-mono text-xs"
                />
              </BlockField>
            )}
            <IconButton
              variant="ghost"
              size="icon-sm"
              aria-label="Daten entfernen"
              onClick={() => {
                setData((list) => list.filter((_, index) => index !== tab));
                setTab(CODE);
              }}
            >
              <Trash2Icon />
            </IconButton>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-hidden rounded-lg bg-muted/40">
          {!open && (
            <SqlEditor
              key="code"
              language="mongodb"
              value={code}
              onChange={(next) => {
                setCode(next);
                setError("");
              }}
              className="h-full"
            />
          )}
          {open?.dataset.mode === "expert" && (
            <SqlEditor
              key={open.dataset.id}
              value={open.dataset.sql}
              onChange={(sql) =>
                setData((list) =>
                  list.map((entry) =>
                    entry.dataset.id === open.dataset.id
                      ? { ...entry, dataset: { ...entry.dataset, sql } }
                      : entry,
                  ),
                )
              }
              className="h-full"
            />
          )}
          {open?.dataset.mode === "simple" && (
            <p className="grid h-full place-items-center text-sm text-muted-foreground">
              Baukasten-Abfrage auf {open.dataset.simple.table}
            </p>
          )}
        </div>
        {(error || invalid !== undefined) && (
          <p role="alert" className="text-xs text-destructive">
            {error || `„${invalid}“: Namen eindeutig, nur Buchstaben, Ziffern und _`}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={invalid !== undefined} onClick={() => void save()}>
            Übernehmen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
