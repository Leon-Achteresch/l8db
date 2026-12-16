import {
  CLUSTER_GAP,
  CLUSTER_HEADER_HEIGHT,
  CLUSTER_NODE_GAP,
  CLUSTER_PADDING,
  NODE_WIDTH,
} from "@/features/er-diagram/er-diagram-view/constants";
import { estimateNodeHeight } from "@/features/er-diagram/er-diagram-view/node-dimensions";
import type { ErCluster } from "@/lib/er-clusters";
import { erTableKey, erTableKeyOf } from "@/lib/er-focus";

export interface ErClusterFrame {
  cluster: ErCluster;
  position: { x: number; y: number };
  width: number;
  height: number;
  positions: Map<string, { x: number; y: number }>;
}

export function buildClusterFrames(clusters: ErCluster[]): ErClusterFrame[] {
  const frameCount = clusters.length;
  if (frameCount === 0) return [];
  const frames = new Array<ErClusterFrame>(frameCount);
  for (let c = 0; c < frameCount; c++) {
    const cluster = clusters[c];
    const tables = cluster.tables;
    const tableCount = tables.length;
    const columnCapacity = Math.ceil(Math.sqrt(tableCount));
    const positions = new Map<string, { x: number; y: number }>();
    const tableKeys = new Array<string>(tableCount);
    const tableHeights = new Array<number>(tableCount);
    for (let i = 0; i < tableCount; i++) {
      tableKeys[i] = erTableKeyOf(tables[i]);
      tableHeights[i] = estimateNodeHeight(tables[i]);
    }

    const columns: number[][] = [];
    if (cluster.isolated || cluster.foreignKeys.length === 0) {
      for (let start = 0; start < tableCount; start += columnCapacity) {
        const end = Math.min(start + columnCapacity, tableCount);
        const col = new Array<number>(end - start);
        for (let i = start; i < end; i++) col[i - start] = i;
        columns.push(col);
      }
    } else {
      const idxByKey = new Map<string, number>();
      const adj = new Array<number[] | undefined>(tableCount);
      for (let i = 0; i < tableCount; i++) idxByKey.set(tableKeys[i], i);
      for (let i = 0; i < cluster.foreignKeys.length; i++) {
        const fk = cluster.foreignKeys[i];
        const fromIdx = idxByKey.get(erTableKey(fk.from_schema, fk.from_table));
        const toIdx = idxByKey.get(erTableKey(fk.to_schema, fk.to_table));
        if (fromIdx === undefined || toIdx === undefined) continue;
        let fromList = adj[fromIdx];
        if (!fromList) {
          fromList = [];
          adj[fromIdx] = fromList;
        }
        fromList.push(toIdx);
        let toList = adj[toIdx];
        if (!toList) {
          toList = [];
          adj[toIdx] = toList;
        }
        toList.push(fromIdx);
      }
      const distances = new Int32Array(tableCount).fill(-1);
      const queue = new Int32Array(tableCount);
      distances[0] = 0;
      let tail = 1;
      let maxDistance = 0;
      for (let head = 0; head < tail; head++) {
        const curr = queue[head];
        const nextDist = distances[curr] + 1;
        const list = adj[curr];
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const nb = list[i];
          if (distances[nb] !== -1) continue;
          distances[nb] = nextDist;
          if (nextDist > maxDistance) maxDistance = nextDist;
          queue[tail++] = nb;
        }
      }
      const layerBuckets = new Array<number[] | undefined>(maxDistance + 1);
      for (let i = 0; i < tableCount; i++) {
        const dist = distances[i] === -1 ? 0 : distances[i];
        const layer = maxDistance - dist;
        let bucket = layerBuckets[layer];
        if (!bucket) {
          bucket = [];
          layerBuckets[layer] = bucket;
        }
        bucket.push(i);
      }
      for (let l = 0; l <= maxDistance; l++) {
        const bucket = layerBuckets[l];
        if (!bucket) continue;
        for (let start = 0; start < bucket.length; start += columnCapacity) {
          columns.push(bucket.slice(start, start + columnCapacity));
        }
      }
    }

    const colCount = columns.length;
    const columnHeights = new Array<number>(colCount);
    let contentHeight = 0;
    for (let i = 0; i < colCount; i++) {
      const col = columns[i];
      let h = (col.length - 1) * CLUSTER_NODE_GAP;
      for (let j = 0; j < col.length; j++) h += tableHeights[col[j]];
      columnHeights[i] = h;
      if (h > contentHeight) contentHeight = h;
    }
    for (let i = 0; i < colCount; i++) {
      const col = columns[i];
      const x = CLUSTER_PADDING + i * (NODE_WIDTH + CLUSTER_NODE_GAP);
      let y = CLUSTER_HEADER_HEIGHT + CLUSTER_PADDING + (contentHeight - columnHeights[i]) / 2;
      for (let j = 0; j < col.length; j++) {
        const tIdx = col[j];
        positions.set(tableKeys[tIdx], { x, y });
        y += tableHeights[tIdx] + CLUSTER_NODE_GAP;
      }
    }
    frames[c] = {
      cluster,
      position: { x: 0, y: 0 },
      width: Math.max(
        480,
        colCount * (NODE_WIDTH + CLUSTER_NODE_GAP) - CLUSTER_NODE_GAP + CLUSTER_PADDING * 2,
      ),
      height: Math.max(360, contentHeight + CLUSTER_HEADER_HEIGHT + CLUSTER_PADDING * 2),
      positions,
    };
  }

  const gridColumns = Math.ceil(Math.sqrt(frameCount));
  const columnWidths = new Float64Array(gridColumns);
  for (let i = 0; i < frameCount; i++) {
    const col = i % gridColumns;
    if (frames[i].width > columnWidths[col]) columnWidths[col] = frames[i].width;
  }
  let y = 0;
  for (let start = 0; start < frameCount; start += gridColumns) {
    const end = Math.min(start + gridColumns, frameCount);
    let x = 0;
    let rowHeight = 0;
    for (let i = start; i < end; i++) {
      const frame = frames[i];
      frame.position = { x, y };
      x += columnWidths[i - start] + CLUSTER_GAP;
      if (frame.height > rowHeight) rowHeight = frame.height;
    }
    y += rowHeight + CLUSTER_GAP;
  }
  return frames;
}

export function fitClusterLayout(
  frame: ErClusterFrame,
  positions: Map<string, { x: number; y: number }>,
): Map<string, { x: number; y: number }> {
  if (frame.cluster.tables.some((table) => !positions.has(erTableKeyOf(table))))
    return frame.positions;
  const rectangles = frame.cluster.tables.map((table) => ({
    ...positions.get(erTableKeyOf(table)),
    width: NODE_WIDTH,
    height: estimateNodeHeight(table),
  }));
  for (const [index, rectangle] of rectangles.entries()) {
    if (
      rectangle.x === undefined ||
      rectangle.y === undefined ||
      !Number.isFinite(rectangle.x) ||
      !Number.isFinite(rectangle.y) ||
      rectangle.x < 0 ||
      rectangle.y < 0
    )
      return frame.positions;
    for (const other of rectangles.slice(index + 1)) {
      if (other.x === undefined || other.y === undefined) return frame.positions;
      if (
        rectangle.x < other.x + other.width + 24 &&
        other.x < rectangle.x + rectangle.width + 24 &&
        rectangle.y < other.y + other.height + 24 &&
        other.y < rectangle.y + rectangle.height + 24
      )
        return frame.positions;
    }
  }
  const width = Math.max(
    ...frame.cluster.tables.map(
      (table) => (positions.get(erTableKeyOf(table))?.x ?? 0) + NODE_WIDTH,
    ),
  );
  const height = Math.max(
    ...frame.cluster.tables.map(
      (table) => (positions.get(erTableKeyOf(table))?.y ?? 0) + estimateNodeHeight(table),
    ),
  );
  if (
    width > frame.width - CLUSTER_PADDING * 2 ||
    height > frame.height - CLUSTER_HEADER_HEIGHT - CLUSTER_PADDING * 2
  )
    return frame.positions;
  const offsetX = (frame.width - width) / 2;
  const offsetY = CLUSTER_HEADER_HEIGHT + CLUSTER_PADDING;
  return new Map(
    [...positions].map(([id, position]) => [
      id,
      { x: position.x + offsetX, y: position.y + offsetY },
    ]),
  );
}
