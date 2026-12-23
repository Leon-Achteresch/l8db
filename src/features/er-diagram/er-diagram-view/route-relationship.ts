export interface ErPoint {
  x: number;
  y: number;
}

export interface ErObstacle extends ErPoint {
  width: number;
  height: number;
}

export function segmentHitsObstacle(
  from: ErPoint,
  to: ErPoint,
  obstacle: ErObstacle,
  padding = 8,
): boolean {
  if (from.y === to.y)
    return (
      from.y > obstacle.y - padding &&
      from.y < obstacle.y + obstacle.height + padding &&
      Math.max(from.x, to.x) > obstacle.x - padding &&
      Math.min(from.x, to.x) < obstacle.x + obstacle.width + padding
    );
  return (
    from.x > obstacle.x - padding &&
    from.x < obstacle.x + obstacle.width + padding &&
    Math.max(from.y, to.y) > obstacle.y - padding &&
    Math.min(from.y, to.y) < obstacle.y + obstacle.height + padding
  );
}

function simplify(points: ErPoint[]): ErPoint[] {
  const result: ErPoint[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    const before = result.at(-2);
    if (previous?.x === point.x && previous.y === point.y) continue;
    if (
      before &&
      previous &&
      ((before.x === previous.x && previous.x === point.x) ||
        (before.y === previous.y && previous.y === point.y))
    )
      result.pop();
    result.push(point);
  }
  return result;
}

const UNKNOWN = -1;
const BLOCKED = -2;

interface HeapEntry {
  state: number;
  cost: number;
  priority: number;
}

function pushHeap(heap: HeapEntry[], entry: HeapEntry): void {
  let index = heap.length;
  heap.push(entry);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent].priority <= entry.priority) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = entry;
}

function popHeap(heap: HeapEntry[]): HeapEntry | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!last || heap.length === 0) return first;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (child + 1 < heap.length && heap[child + 1].priority < heap[child].priority) child++;
    if (heap[child].priority >= last.priority) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = last;
  return first;
}

interface RouteLine {
  at: number;
  from: number;
  to: number;
}

function splitLines(routes: ErPoint[][]) {
  const vertical: RouteLine[] = [];
  const horizontal: RouteLine[] = [];
  for (const route of routes) {
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1];
      const b = route[i];
      if (a.x === b.x) vertical.push({ at: a.x, from: Math.min(a.y, b.y), to: Math.max(a.y, b.y) });
      if (a.y === b.y)
        horizontal.push({ at: a.y, from: Math.min(a.x, b.x), to: Math.max(a.x, b.x) });
    }
  }
  return { vertical, horizontal };
}

function countCrossings(lines: RouteLine[], a: number, b: number, at: number): number {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.at > low && line.at < high && at > line.from && at < line.to) count++;
  }
  return count;
}

export function routeRelationship(
  source: ErPoint,
  target: ErPoint,
  obstacles: ErObstacle[],
  previousRoutes: ErPoint[][] = [],
): ErPoint[] | null {
  const start = { x: source.x + 24, y: source.y };
  const end = { x: target.x - 24, y: target.y };
  if (obstacles.length === 0 && previousRoutes.length === 0) {
    if (start.y === end.y) {
      return source.x === target.x ? [source] : [source, target];
    }
    return simplify([source, start, { x: end.x, y: start.y }, end, target]);
  }
  const xs = [
    ...new Set([
      start.x,
      end.x,
      ...obstacles.flatMap((rect) => [rect.x - 24, rect.x + rect.width + 24]),
    ]),
  ].sort((a, b) => a - b);
  const ys = [
    ...new Set([
      start.y,
      end.y,
      ...obstacles.flatMap((rect) => [rect.y - 24, rect.y + rect.height + 24]),
    ]),
  ].sort((a, b) => a - b);
  const columns = xs.length;
  const states = columns * ys.length * 2;
  const startState = (ys.indexOf(start.y) * columns + xs.indexOf(start.x)) * 2;
  const endCell = ys.indexOf(end.y) * columns + xs.indexOf(end.x);
  const costs = new Float64Array(states).fill(Number.POSITIVE_INFINITY);
  const parents = new Int32Array(states).fill(-1);
  const crossings = new Int32Array(states).fill(UNKNOWN);
  const lines = splitLines(previousRoutes);
  const heap: HeapEntry[] = [];
  costs[startState] = 0;
  pushHeap(heap, { state: startState, cost: 0, priority: 0 });
  for (let current = popHeap(heap); current; current = popHeap(heap)) {
    const { state, cost } = current;
    if (cost !== costs[state]) continue;
    const cell = state >> 1;
    if (cell === endCell) {
      const points = [target, end];
      for (let step = state; step !== -1; step = parents[step]) {
        const visited = step >> 1;
        points.push({ x: xs[visited % columns], y: ys[Math.floor(visited / columns)] });
      }
      points.push(source);
      return simplify(points.reverse());
    }
    const column = cell % columns;
    const row = Math.floor(cell / columns);
    for (let side = 0; side < 4; side++) {
      const direction = side >> 1;
      const offset = side % 2 === 0 ? -1 : 1;
      const x = direction === 0 ? column + offset : column;
      const y = direction === 0 ? row : row + offset;
      if (x < 0 || x >= columns || y < 0 || y >= ys.length) continue;
      const nextCell = y * columns + x;
      const next = nextCell * 2 + direction;
      const from = { x: xs[column], y: ys[row] };
      const to = { x: xs[x], y: ys[y] };
      const base =
        cost +
        Math.abs(from.x - to.x) +
        Math.abs(from.y - to.y) +
        (state % 2 !== direction ? 24 : 0);
      if (base >= costs[next]) continue;
      const segment = Math.min(cell, nextCell) * 2 + direction;
      if (crossings[segment] === UNKNOWN)
        crossings[segment] = obstacles.some((obstacle) => segmentHitsObstacle(from, to, obstacle))
          ? BLOCKED
          : direction === 0
            ? countCrossings(lines.vertical, from.x, to.x, from.y)
            : countCrossings(lines.horizontal, from.y, to.y, from.x);
      if (crossings[segment] === BLOCKED) continue;
      const total = base + crossings[segment] * 400;
      if (total >= costs[next]) continue;
      costs[next] = total;
      parents[next] = state;
      pushHeap(heap, {
        state: next,
        cost: total,
        priority: total + Math.abs(to.x - end.x) + Math.abs(to.y - end.y),
      });
    }
  }
  return null;
}

export function relationshipPath(points: ErPoint[]): string {
  let path = "";
  for (let i = 0; i < points.length; i++)
    path += `${i === 0 ? "M" : " L"}${points[i].x},${points[i].y}`;
  return path;
}
