import {
  BracesIcon,
  ChartColumnIcon,
  CopyIcon,
  EyeIcon,
  FileSpreadsheetIcon,
  HashIcon,
  MoreHorizontal,
  SheetIcon,
  TableIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  IconMenu,
  IconMenuContent,
  IconMenuItem,
  IconMenuRadioItem,
  IconMenuSeparator,
  IconMenuSubContent,
  IconMenuSubTrigger,
} from "@/components/icon-menu";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuRadioGroup,
  DropdownMenuSub,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TimestampDisplayMenu } from "@/features/table/timestamp-display-menu";
import { afterPaint } from "@/lib/after-paint";
import { COPY_FORMATS, type CopyFormat } from "@/lib/export";
import { useHasNewFeatures } from "@/lib/new-features";
import { useQueryWorkspace } from "@/lib/query-workspace";
import type { ResultChartBinding } from "./result-chart/types";

const COPY_FORMAT_ICONS: Record<CopyFormat, typeof CopyIcon> = {
  json: BracesIcon,
  csv: FileSpreadsheetIcon,
  tsv: SheetIcon,
  markdown: HashIcon,
};

export function ResultOptionsMenu({
  chart,
  onCopy,
  onCreateView,
  children,
}: {
  chart?: ResultChartBinding;
  onCopy: (format: CopyFormat) => void;
  onCreateView?: () => void;
  children?: ReactNode;
}) {
  const timeNew = useHasNewFeatures("query.results.timestamps");
  const numbersNew = useHasNewFeatures("query.results.numbers");
  const resultView = useQueryWorkspace((state) => state.resultView);
  const chartView = chart?.state.view === "chart";
  const showGrid = (view: "table" | "json") => {
    useQueryWorkspace.getState().update({ resultView: view });
    if (chart && chartView) chart.onChange({ ...chart.state, view: "grid" });
  };
  return (
    <IconMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          className="relative size-7"
          variant="ghost"
          aria-label="Ergebnisoptionen"
        >
          <MoreHorizontal className="size-4" />
          {(timeNew || numbersNew) && <NewBadge className="absolute -right-1 -top-1" />}
        </Button>
      </DropdownMenuTrigger>
      <IconMenuContent>
        <TimestampDisplayMenu />
        <DropdownMenuRadioGroup
          value={chartView ? "chart" : resultView}
          onValueChange={(value) =>
            afterPaint(() =>
              value === "chart" && chart
                ? chart.onChange({ ...chart.state, view: "chart" })
                : showGrid(value as "table" | "json"),
            )
          }
        >
          <IconMenuRadioItem icon={<TableIcon />} label="Tabelle" value="table" />
          <IconMenuRadioItem icon={<BracesIcon />} label="JSON" value="json" />
          {chart && <IconMenuRadioItem icon={<ChartColumnIcon />} label="Diagramm" value="chart" />}
        </DropdownMenuRadioGroup>
        <IconMenuSeparator />
        <DropdownMenuSub>
          <IconMenuSubTrigger icon={<CopyIcon />} label="Kopieren" />
          <IconMenuSubContent>
            {COPY_FORMATS.map((format) => {
              const Icon = COPY_FORMAT_ICONS[format.value];
              return (
                <IconMenuItem
                  key={format.value}
                  icon={<Icon />}
                  label={`Als ${format.label}`}
                  onSelect={() => onCopy(format.value)}
                />
              );
            })}
          </IconMenuSubContent>
        </DropdownMenuSub>
        {onCreateView && (
          <>
            <IconMenuSeparator />
            <IconMenuItem icon={<EyeIcon />} label="Als View speichern…" onSelect={onCreateView} />
          </>
        )}
        {children && (
          <>
            <IconMenuSeparator />
            {children}
          </>
        )}
      </IconMenuContent>
    </IconMenu>
  );
}
