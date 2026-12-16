import { combineTotal, DIM_KEY, fmtValue, toLabel, toNumber } from "@/lib/dashboards";
import { accent, type ChartProps, dimAttr, dimensionLabels } from "./chart-utils";

export function PivotTable({
  rows,
  shape,
  options,
  totals: exact,
  interactive = false,
}: ChartProps) {
  const metric = shape.metrics[0]?.key ?? "";
  const rowKey = shape.dimension ?? "";
  const colKey = shape.dimension2 ?? "";
  const yIndex = new Map<string, number>();
  const xIndex = new Map<string, number>();
  const yLabels: string[] = [];
  const yRaw: unknown[] = [];
  const xLabels: string[] = [];
  const xRaw: unknown[] = [];
  const rowCount = rows.length;
  const rowIds = new Int32Array(rowCount);
  const colIds = new Int32Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const row = rows[i];
    const y = toLabel(row[rowKey]);
    let ri = yIndex.get(y);
    if (ri === undefined) {
      ri = yLabels.length;
      yIndex.set(y, ri);
      yLabels.push(y);
      yRaw.push(row[rowKey]);
    }
    rowIds[i] = ri;
    const x = toLabel(row[colKey]);
    let ci = xIndex.get(x);
    if (ci === undefined) {
      ci = xLabels.length;
      xIndex.set(x, ci);
      xLabels.push(x);
      xRaw.push(row[colKey]);
    }
    colIds[i] = ci;
  }
  const numRows = yLabels.length;
  const numCols = xLabels.length;
  const grid = new Float64Array(numRows * numCols);
  const present = new Uint8Array(numRows * numCols);
  const measure = shape.metrics[0];
  const queried = exact && !exact.complete ? exact : null;
  const needFallbackTotals = Boolean(options.totals && !queried);
  const fastSumTotals =
    needFallbackTotals && (measure?.agg === undefined || measure.agg === "sum");
  const rowSums = fastSumTotals ? new Float64Array(numRows) : null;
  const rowCounts = fastSumTotals ? new Uint32Array(numRows) : null;
  const colSums = fastSumTotals ? new Float64Array(numCols) : null;
  const colCounts = fastSumTotals ? new Uint32Array(numCols) : null;
  let grandSum = 0;
  let grandCount = 0;
  const rowValues: unknown[][] | null =
    needFallbackTotals && !fastSumTotals ? Array.from({ length: numRows }, () => []) : null;
  const colValues: unknown[][] | null =
    needFallbackTotals && !fastSumTotals ? Array.from({ length: numCols }, () => []) : null;
  const allValues: unknown[] | null = needFallbackTotals && !fastSumTotals ? [] : null;

  for (let i = 0; i < rowCount; i++) {
    const ri = rowIds[i];
    const ci = colIds[i];
    const raw = rows[i][metric];
    const num = toNumber(raw);
    const slot = ri * numCols + ci;
    grid[slot] += num;
    present[slot] = 1;
    if (fastSumTotals) {
      if (raw !== null && raw !== undefined && Number.isFinite(Number(raw))) {
        const v = Number(raw);
        if (rowSums && rowCounts && colSums && colCounts) {
          rowSums[ri] += v;
          rowCounts[ri] += 1;
          colSums[ci] += v;
          colCounts[ci] += 1;
        }
        grandSum += v;
        grandCount += 1;
      }
    } else if (rowValues && colValues && allValues) {
      rowValues[ri].push(raw);
      colValues[ci].push(raw);
      allValues.push(raw);
    }
  }
  let max = 1;
  for (let slot = 0; slot < grid.length; slot++) {
    if (present[slot]) {
      const abs = Math.abs(grid[slot]);
      if (abs > max) max = abs;
    }
  }
  const margin = (list: ChartProps["rows"] | null | undefined) =>
    list ? new Map(list.map((row) => [toLabel(row[DIM_KEY]), row[metric]])) : null;
  const exactRows = margin(queried?.rows);
  const exactColumns = margin(queried?.columns);
  const show = (value: unknown) =>
    value === null || value === undefined ? "–" : fmtValue(toNumber(value), options);
  const fallback = (values: unknown[] | undefined) => show(combineTotal(measure, values ?? []));
  const rowTotal = (ri: number, y: string) => {
    if (queried?.pending) return "…";
    if (exactRows) return show(exactRows.get(y));
    if (queried) return "–";
    if (fastSumTotals && rowSums && rowCounts)
      return rowCounts[ri] > 0 ? show(rowSums[ri]) : "–";
    return fallback(rowValues?.[ri]);
  };
  const columnTotal = (ci: number, x: string) => {
    if (queried?.pending) return "…";
    if (exactColumns) return show(exactColumns.get(x));
    if (queried) return "–";
    if (fastSumTotals && colSums && colCounts)
      return colCounts[ci] > 0 ? show(colSums[ci]) : "–";
    return fallback(colValues?.[ci]);
  };
  const grandTotal = queried?.pending
    ? "…"
    : queried
      ? show(queried.grand?.[metric])
      : fastSumTotals
        ? grandCount > 0
          ? show(grandSum)
          : "–"
        : fallback(allValues ?? undefined);
  const totalLabel = exact
    ? "Gesamt"
    : measure?.agg === undefined
      ? "Summe (geladen)"
      : "Gesamt (geladen)";
  const totalHint = exact
    ? "Über alle Zeilen der Abfrage mit Filtern und Zeitraum berechnet"
    : "Aus den geladenen Zeilen berechnet (Zeilenlimit des Datensatzes)";
  const base = accent(options);
  const xNames = dimensionLabels(xLabels);
  const yNames = dimensionLabels(yLabels);
  const yAttrs = yRaw.map(dimAttr);
  const xAttrs = xRaw.map(dimAttr);
  const head = "sticky top-0 z-10 border-b bg-card px-2.5 py-1.5 font-medium text-muted-foreground";
  const showBars = Boolean(options.dataBars);
  const invMax = 62 / max;
  return (
    <div className="h-full overflow-auto">
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead>
          <tr>
            <th className={`${head} left-0 z-20 text-left`} />
            {xLabels.map((x, i) => (
              <th
                key={x}
                data-dim2={xAttrs[i]}
                tabIndex={interactive ? 0 : undefined}
                title={xNames.long[i]}
                className={`${head} max-w-36 truncate text-right`}
              >
                {xNames.short[i]}
              </th>
            ))}
            {options.totals && (
              <th title={totalHint} className={`${head} text-right text-foreground`}>
                {totalLabel}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {yLabels.map((y, r) => {
            const rowOffset = r * numCols;
            const yAttr = yAttrs[r];
            const yLong = yNames.long[r];
            return (
              <tr key={y} className="border-b border-border/50">
                <th
                  scope="row"
                  data-dim={yAttr}
                  tabIndex={interactive ? 0 : undefined}
                  title={yLong}
                  className="sticky left-0 max-w-44 truncate bg-card px-2.5 py-1.5 text-left font-normal text-muted-foreground"
                >
                  {yNames.short[r]}
                </th>
                {xLabels.map((x, c) => {
                  const slot = rowOffset + c;
                  const has = present[slot] !== 0;
                  const value = has ? grid[slot] : undefined;
                  const background =
                    showBars && value
                      ? `color-mix(in oklab, ${base} ${Math.round(8 + Math.abs(value) * invMax)}%, transparent)`
                      : undefined;
                  return (
                    <td
                      key={x}
                      data-dim={yAttr}
                      data-dim2={xAttrs[c]}
                      title={`${yLong} × ${xNames.long[c]}`}
                      className="px-2.5 py-1.5 text-right"
                      style={background ? { background } : undefined}
                    >
                      {value === undefined ? "–" : fmtValue(value, options)}
                    </td>
                  );
                })}
                {options.totals && (
                  <td className="px-2.5 py-1.5 text-right font-medium">{rowTotal(r, y)}</td>
                )}
              </tr>
            );
          })}
        </tbody>
        {options.totals && (
          <tfoot>
            <tr className="font-medium">
              <th
                className="sticky bottom-0 left-0 bg-card px-2.5 py-1.5 text-left"
                title={totalHint}
              >
                {totalLabel}
              </th>
              {xLabels.map((x, c) => (
                <td key={x} className="sticky bottom-0 bg-card px-2.5 py-1.5 text-right">
                  {columnTotal(c, x)}
                </td>
              ))}
              <td className="sticky bottom-0 bg-card px-2.5 py-1.5 text-right">{grandTotal}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
