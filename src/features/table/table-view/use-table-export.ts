import { useHotkey } from "@tanstack/react-hotkeys";
import type { SortingState } from "@tanstack/react-table";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { copyWithToast } from "@/lib/clipboard";
import type { useActiveConnection } from "@/lib/connections";
import type { TableData } from "@/lib/db";
import { hashFeatureValue, recordFeatureEvent } from "@/lib/discovery/events";
import { buildInsertStatements, UnsupportedValueError } from "@/lib/export";
import type { DataExportFormat } from "@/lib/export-formats";
import { useHotkeyAction, useResolvedHotkey } from "@/lib/hotkeys";
import { applyMasks, type ColumnMask } from "@/lib/masking";
import { behindModal } from "@/lib/open-layers";
import { useTableExportRequest } from "@/lib/table-export-request";
import { useWorkspacePane } from "@/lib/workspace-pane";

type Options = {
  schema: string;
  table: string;
  filter: string;
  filterRaw: boolean;
  sorting: SortingState;
  isView: boolean;
  totalCount: number | null | undefined;
  data: TableData | undefined;
  connection: ReturnType<typeof useActiveConnection>;
  masks?: ColumnMask[];
  inDrawer: boolean;
};

export function useTableExport({
  schema,
  table,
  filter,
  filterRaw,
  sorting,
  isView,
  totalCount,
  data,
  connection,
  masks = [],
  inDrawer,
}: Options) {
  const [exporting, setExporting] = useState(false);
  const [csvExportOpen, setCsvExportOpen] = useState(false);
  const [xlsxExportOpen, setXlsxExportOpen] = useState(false);
  const [dataExportFormat, setDataExportFormat] = useState<DataExportFormat | null>(null);
  const pane = useWorkspacePane();
  const gridExportHotkey = useResolvedHotkey("grid.export");
  useHotkey(
    gridExportHotkey,
    (event) => {
      if (pane && !pane.focused) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      event.preventDefault();
      setCsvExportOpen(true);
    },
    {
      enabled: () => !behindModal(inDrawer ? document.querySelector("[data-fk-drawer]") : null),
      ignoreInputs: false,
    },
  );
  useHotkeyAction("grid.export", () => setCsvExportOpen(true));
  const exportRequest = useTableExportRequest((state) => state.request);
  useEffect(() => {
    if (exportRequest?.schema !== schema || exportRequest.table !== table) return;
    useTableExportRequest.setState({ request: null });
    setCsvExportOpen(true);
  }, [exportRequest, schema, table]);

  const exportColumns = useMemo(
    () => (data?.columns ?? []).filter((c) => c !== "__ctid__"),
    [data],
  );

  const getExportRows = useCallback(() => {
    const cols = exportColumns;
    return (data?.rows ?? []).map((row) => {
      const source = row as Record<string, unknown>;
      const obj: Record<string, unknown> = {};
      for (const c of cols) obj[c] = source[c] ?? null;
      return obj;
    });
  }, [data, exportColumns]);
  const exportRows = useMemo(
    () => (csvExportOpen || xlsxExportOpen || dataExportFormat ? getExportRows() : []),
    [csvExportOpen, xlsxExportOpen, dataExportFormat, getExportRows],
  );

  const fullExportSource = useMemo(
    () => ({
      schema,
      table,
      filter,
      filterRaw,
      orderBy: sorting[0]?.id ?? null,
      orderDesc: sorting[0]?.desc ?? false,
      isView,
      totalRows: totalCount ?? null,
    }),
    [schema, table, filter, filterRaw, sorting, isView, totalCount],
  );

  const handleExport = async (format: "json" | "sql", copy = false) => {
    if (!data) return;
    setExporting(true);
    try {
      const exportRows = applyMasks(exportColumns, getExportRows(), masks);
      const ext = format === "json" ? "json" : "sql";
      let content: string;
      if (format === "json") {
        content = JSON.stringify(exportRows, null, 2);
      } else {
        content = buildInsertStatements({
          schema,
          table,
          columns: exportColumns,
          rows: exportRows,
          kind: connection?.kind,
        });
      }
      if (copy) {
        await copyWithToast(content, format === "json" ? "JSON" : "INSERT-SQL");
        return;
      }
      const filePath = await save({
        defaultPath: `${table}.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!filePath) return;
      await writeTextFile(filePath, content);
      recordFeatureEvent("export.done", {
        target: hashFeatureValue(`${schema}.${table}`),
        format,
      });
      toast.success(`Exportiert nach ${filePath.split("/").pop()}`);
    } catch (err) {
      if (err instanceof UnsupportedValueError) {
        toast.error(`Export abgebrochen – ${err.message}`);
      } else {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setExporting(false);
    }
  };

  return {
    exporting,
    csvExportOpen,
    setCsvExportOpen,
    xlsxExportOpen,
    dataExportFormat,
    setXlsxExportOpen,
    setDataExportFormat,
    exportColumns,
    exportRows,
    fullExportSource,
    handleExport,
  };
}
