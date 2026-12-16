import type { NotebookCell, NotebookOutput } from "@/lib/notebook";

export function notebookCounters(outputs: Record<string, NotebookOutput>) {
  const order = Object.entries(outputs)
    .sort(([, a], [, b]) => a.ranAt - b.ranAt)
    .map(([id]) => id);
  return new Map(order.map((id, index) => [id, index + 1]));
}

export function notebookCellProps(
  cell: NotebookCell,
  index: number,
  count: number,
  outputs: Record<string, NotebookOutput>,
  running: Record<string, string | true>,
  counters: Map<string, number>,
) {
  return {
    cell,
    index,
    last: index === count - 1,
    counter:
      cell.type === "sql"
        ? running[cell.id]
          ? "[*]"
          : counters.has(cell.id)
            ? `[${counters.get(cell.id)}]`
            : "[ ]"
        : null,
    running: Boolean(running[cell.id]),
    output: outputs[cell.id],
  };
}
