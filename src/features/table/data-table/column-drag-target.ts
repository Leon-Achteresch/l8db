export type ColumnDragLayout = {
  widths: number[];
  pinnedCount: number;
  from: number;
  scrollLeft: number;
};

const STICK = 6;
const UNPIN_MARGIN = 16;
const SCROLL_EDGE = 56;
const SCROLL_SPEED = 1.2;

function columnStarts(widths: number[]): number[] {
  const starts = [0];
  for (const width of widths) starts.push(starts[starts.length - 1] + width);
  return starts;
}

export function columnRestLeft(
  { widths, pinnedCount, scrollLeft }: ColumnDragLayout,
  index: number,
): number {
  return columnStarts(widths)[index] - (index < pinnedCount ? 0 : scrollLeft);
}

export function columnPinnedWidth(
  { widths, pinnedCount, from }: ColumnDragLayout,
  to: number,
): number {
  const rest = columnStarts(widths)[pinnedCount];
  if (from >= pinnedCount && to < pinnedCount) return rest + widths[from];
  if (from < pinnedCount && to >= pinnedCount) return rest - widths[from];
  return rest;
}

export function columnDragBounds({
  widths,
  pinnedCount,
  from,
  scrollLeft,
}: ColumnDragLayout): [number, number] {
  const total = columnStarts(widths)[widths.length];
  const min = widths[0];
  const max = total - widths[from] - (pinnedCount < widths.length ? scrollLeft : 0);
  return [min, Math.max(min, max)];
}

export function columnDragTarget(
  { widths, pinnedCount, from, scrollLeft }: ColumnDragLayout,
  left: number,
  previous = from,
): number {
  const starts = columnStarts(widths);
  const boundary = starts[pinnedCount];
  const lastPinned = pinnedCount - 1;
  const lastPinnedMiddle = starts[lastPinned] + widths[lastPinned] / 2;
  const shownMiddle = (index: number) => starts[index] + widths[index] / 2 - scrollLeft;
  let firstShown = pinnedCount;
  while (firstShown < widths.length - 1 && starts[firstShown + 1] - scrollLeft <= boundary)
    firstShown++;
  const middle = (index: number) => {
    if (index < pinnedCount) return starts[index] + widths[index] / 2;
    if (from < pinnedCount)
      return Math.max(shownMiddle(Math.max(index, firstShown)), boundary + UNPIN_MARGIN);
    const shown = shownMiddle(index);
    return index < from && shown < boundary ? lastPinnedMiddle : shown;
  };
  const right = left + widths[from];
  let to = from;
  while (to + 1 < widths.length && right > middle(to + 1) - (to + 1 <= previous ? STICK : 0)) to++;
  if (to !== from) return to;
  while (to > 1 && left < middle(to - 1) + (to - 1 >= previous ? STICK : 0)) to--;
  return to;
}

export function columnDropLeft(
  { widths, pinnedCount, from, scrollLeft }: ColumnDragLayout,
  to: number,
): number {
  const starts = columnStarts(widths);
  const start = to > from ? starts[to + 1] - widths[from] : starts[to];
  return start - (to < pinnedCount ? 0 : scrollLeft);
}

export function columnEdgeScroll(pointer: number, start: number, end: number): number {
  const depth =
    pointer < start + SCROLL_EDGE
      ? pointer - start - SCROLL_EDGE
      : pointer > end - SCROLL_EDGE
        ? pointer - end + SCROLL_EDGE
        : 0;
  const ratio = Math.max(-1, Math.min(1, depth / SCROLL_EDGE));
  return Math.sign(ratio) * ratio * ratio * SCROLL_SPEED;
}
