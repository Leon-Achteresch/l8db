import { Maximize2, Minimize2 } from "lucide";
import { EyeIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { toast } from "sonner";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { CreateViewDialog } from "@/features/query/create-view-dialog";
import { QueryResultStatus } from "@/features/query/query-result-status";
import { TableDetailTabBar } from "@/features/table/table-detail-tab-bar";
import { copyText } from "@/lib/clipboard";
import type { QueryResult, TableInfo } from "@/lib/db";
import { useActiveDatabase } from "@/lib/db-selection";
import { type CopyFormat, serializeRows } from "@/lib/export";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useQueryWorkspace } from "@/lib/query-workspace";
import { temporaryViewMode } from "@/lib/session-views";
import {
  resolveTableDetailTab,
  TABLE_DETAIL_TABS,
  type TableDetailTab,
} from "@/lib/table-detail-tabs";
import { showCopiedMessage } from "@/lib/workspace-status";
import { useMaskedQueryResult } from "../query-result-masking";
import type { ResultChartBinding } from "../result-chart/types";
import { ResultOptionsMenu } from "../result-options-menu";
import { QueryResultColumns } from "./query-result-columns";
import { QueryResultData } from "./query-result-data";
import { QueryResultDefinition } from "./query-result-definition";
import { QueryResultJson } from "./query-result-json";
import { useQueryResultViewModel } from "./use-query-result-view-model";

const ResultChartView = lazy(() =>
  import("../result-chart/result-chart-view").then((m) => ({ default: m.ResultChartView })),
);

const RESULT_TABS = TABLE_DETAIL_TABS.filter((tab) =>
  ["data", "columns", "definition"].includes(tab.id),
);

interface QueryResultViewProps {
  text: string;
  runId: string;
  result: QueryResult;
  tables: TableInfo[];
  statusText: string | null;
  statusDetails?: string;
  actions: ReactNode;
  menuItems?: ReactNode;
  chart?: ResultChartBinding;
  maximized: boolean;
  onToggleMaximized: () => void;
  onShowClassic: () => void;
}

export function QueryResultView({
  text,
  runId,
  result,
  tables,
  statusText,
  statusDetails,
  actions,
  menuItems,
  chart,
  maximized,
  onToggleMaximized,
  onShowClassic,
}: QueryResultViewProps) {
  const model = useQueryResultViewModel({ text, runId, result, tables });
  const database = useActiveDatabase();
  const activeTab = resolveTableDetailTab(model.detailTab, RESULT_TABS) || "data";
  const { ref: badgeRef, isNew } = useNewFeatureVisibility<HTMLSpanElement>("query.result-view");
  const resultView = useQueryWorkspace((state) => state.resultView);
  const display = chart?.state.view === "chart" ? "chart" : resultView;
  const { masked } = useMaskedQueryResult(result);
  const [viewDialogOpen, setViewDialogOpen] = useState(false);
  const { connection } = model;
  const canCreateView =
    (model.caps.views || temporaryViewMode(connection?.kind) !== null) &&
    Boolean(connection && !connection.readOnly);
  const openCreateView = canCreateView ? () => setViewDialogOpen(true) : undefined;
  const copy = async (format: CopyFormat) => {
    try {
      await copyText(serializeRows(result.columns, masked?.rows ?? result.rows, format));
      showCopiedMessage("Ergebnis kopiert");
    } catch {
      toast.error("Ergebnisse konnten nicht kopiert werden");
    }
  };

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => model.setDetailTab(value as TableDetailTab)}
      className="flex h-full min-h-0 flex-1 flex-col gap-0 overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 pl-3 pr-2">
        <span
          ref={badgeRef}
          className="flex shrink-0 items-center gap-1.5 text-xs font-medium"
          title={text}
        >
          <EyeIcon className="size-3.5 text-primary" />
          Ergebnis
          {isNew ? <NewBadge /> : null}
        </span>
        <TableDetailTabBar tabs={RESULT_TABS} activeTab={activeTab} />
        <div className="flex shrink-0 items-center gap-1">
          {statusText && (
            <QueryResultStatus
              text={statusText}
              details={statusDetails}
              className="hidden truncate text-[10px] tabular-nums text-muted-foreground md:inline"
            />
          )}
          <ResultOptionsMenu
            chart={chart}
            onCopy={(format) => void copy(format)}
            onCreateView={openCreateView}
          >
            {menuItems}
          </ResultOptionsMenu>
          {actions}
          <Button
            size="sm"
            variant={maximized ? "secondary" : "default"}
            className="h-7 gap-1.5 px-3 text-xs"
            aria-pressed={maximized}
            title={maximized ? "Editor wieder einblenden" : "Ergebnis als View vergrößern"}
            onClick={onToggleMaximized}
          >
            <MorphIcon icon={maximized ? Minimize2 : Maximize2} className="size-3.5" />
            {maximized ? "Verkleinern" : "Vergrößern"}
          </Button>
        </div>
      </div>

      <TabsContent value="data" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {display === "chart" && chart ? (
          <div className="min-h-0 flex-1">
            <Suspense fallback={null}>
              <ResultChartView
                columns={result.columns}
                rows={masked?.rows ?? result.rows}
                binding={chart}
              />
            </Suspense>
          </div>
        ) : display === "json" ? (
          <QueryResultJson result={masked ?? result} />
        ) : (
          <QueryResultData
            model={model}
            text={text}
            columns={result.columns}
            onShowClassic={onShowClassic}
          />
        )}
      </TabsContent>

      <TabsContent value="columns" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <QueryResultColumns
          columns={model.columnDetails}
          origins={model.origins}
          foreignKeys={model.foreignKeys}
          loading={model.metaLoading}
          onOpenTable={(schema, table) =>
            model.handleNavigateToTable(schema, table, undefined, true)
          }
        />
      </TabsContent>

      <TabsContent value="definition" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <QueryResultDefinition text={text} onCreateView={openCreateView} />
      </TabsContent>
      {connection && canCreateView && (
        <CreateViewDialog
          open={viewDialogOpen}
          onOpenChange={setViewDialogOpen}
          sql={text}
          connection={connection}
          database={database}
        />
      )}
    </Tabs>
  );
}
