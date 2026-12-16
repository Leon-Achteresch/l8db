import { memo, type RefObject } from "react";
import { PanelErrorBoundary } from "@/components/error-boundary/panel-error-boundary";
import {
  type NotebookCell,
  type NotebookCellType,
  type NotebookOutput,
  useNotebookStore,
} from "@/lib/notebook";
import { MarkdownCell } from "./markdown-cell";
import { NotebookCellFrame } from "./notebook-cell-frame";
import { SqlCell } from "./sql-cell";
import type { useNotebookRunner } from "./use-notebook-runner";
import { VariablesCell } from "./variables-cell";

type NotebookRunner = ReturnType<typeof useNotebookRunner>;

const store = useNotebookStore.getState;

const update = (id: string, next: (cell: NotebookCell) => NotebookCell) =>
  store().updateCell(id, next);

export const NotebookCellView = memo(function NotebookCellView({
  cell,
  index,
  last,
  counter,
  running,
  output,
  connectionId,
  divider,
  runner,
  onFocusCell,
}: {
  cell: NotebookCell;
  index: number;
  last: boolean;
  counter: string | null;
  running: boolean;
  output: NotebookOutput | undefined;
  connectionId: string | null;
  divider: boolean;
  runner: RefObject<NotebookRunner>;
  onFocusCell: (id: string) => void;
}) {
  const add = (type: NotebookCellType) => onFocusCell(store().addCell(type, index + 1));
  const duplicate = () => {
    const id = store().addCell(cell.type, index + 1);
    update(id, () => ({ ...structuredClone(cell), id, pageBreak: undefined }));
    onFocusCell(id);
  };
  return (
    <NotebookCellFrame
      id={cell.id}
      type={cell.type}
      counter={counter}
      first={index === 0}
      last={last}
      pageBreak={Boolean(cell.pageBreak)}
      divider={divider}
      run={
        cell.type === "sql"
          ? {
              running,
              onRun: () => void runner.current.runCell(cell.id),
              onRunFrom: () => void runner.current.runFrom(cell.id),
              onCancel: () => runner.current.cancel(),
            }
          : undefined
      }
      onTogglePageBreak={() => update(cell.id, (c) => ({ ...c, pageBreak: !c.pageBreak }))}
      onMove={(delta) => {
        store().moveCell(cell.id, delta);
        onFocusCell(cell.id);
      }}
      onDuplicate={duplicate}
      onRemove={() => store().removeCell(cell.id)}
      onAdd={add}
    >
      <PanelErrorBoundary label="Die Zelle" source="notebook-cell" resetKeys={[cell, output]}>
        {cell.type === "markdown" ? (
          <MarkdownCell
            source={cell.source}
            onChange={(source) =>
              update(cell.id, (c) => (c.type === "markdown" ? { ...c, source } : c))
            }
          />
        ) : cell.type === "variables" ? (
          <VariablesCell
            variables={cell.variables}
            onChange={(variables) =>
              update(cell.id, (c) => (c.type === "variables" ? { ...c, variables } : c))
            }
          />
        ) : (
          <SqlCell
            cell={cell}
            connectionId={connectionId}
            output={output}
            running={running}
            onRun={() => void runner.current.runCell(cell.id)}
            onRunAll={() => {
              if (Object.keys(store().running).length === 0) void runner.current.runAll();
            }}
            onCancel={() => runner.current.cancel()}
          />
        )}
      </PanelErrorBoundary>
    </NotebookCellFrame>
  );
});
