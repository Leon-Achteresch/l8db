import type { Edge } from "@xyflow/react";
import type { ErClusterFrame } from "@/features/er-diagram/er-diagram-view/cluster-layout";
import {
  CLUSTER_GAP,
  HEADER_HEIGHT,
  NODE_WIDTH,
  ROW_HEIGHT,
} from "@/features/er-diagram/er-diagram-view/constants";
import {
  type ErObstacle,
  type ErPoint,
  routeRelationship,
} from "@/features/er-diagram/er-diagram-view/route-relationship";
import type { TableNodeType } from "@/features/er-diagram/er-diagram-view/types";
import type { ForeignKeyInfo } from "@/lib/db";
import { erForeignKeyKey } from "@/lib/er-clusters";
import { erTableKey } from "@/lib/er-focus";

type TableEndpoint = { node: TableNodeType; frame: ErClusterFrame };
type Connection = {
  id: string;
  sourceId: string;
  targetId: string;
  sourceHandle: string;
  targetHandle: string;
  sourceColumn: string;
  targetColumn: string;
  label: string;
  source?: TableEndpoint;
  target?: TableEndpoint;
  sourceFrame: ErClusterFrame;
  targetFrame: ErClusterFrame;
  foreignKeys: ForeignKeyInfo[];
};

const LABEL_STYLE = { fontSize: 10, fill: "var(--color-muted-foreground)" };
const LABEL_BG_STYLE = { fill: "var(--color-card)", fillOpacity: 0.9 };
const MARKER_END = {
  type: "arrowclosed" as const,
  color: "var(--color-primary)",
  width: 16,
  height: 16,
};

const EDGE_STYLE = {
  stroke: "var(--color-primary)",
  strokeWidth: 1.4,
  strokeOpacity: 0.8,
  vectorEffect: "non-scaling-stroke",
} as const;
const ACTIVE_STYLE = { ...EDGE_STYLE, strokeWidth: 2.5 };
const DIMMED_STYLE = {
  stroke: EDGE_STYLE.stroke,
  strokeWidth: EDGE_STYLE.strokeWidth,
  opacity: 0.2,
  vectorEffect: EDGE_STYLE.vectorEffect,
};

type RoutedEdge = Edge<{
  points: ErPoint[];
  highlighted: boolean;
  label: string;
  count: number;
  foreignKeys: ForeignKeyInfo[];
}>;

const dimmedEdges = new WeakMap<RoutedEdge, RoutedEdge>();

function dimEdge(edge: RoutedEdge): RoutedEdge {
  const known = dimmedEdges.get(edge);
  if (known) return known;
  const dimmed = { ...edge, style: DIMMED_STYLE };
  dimmedEdges.set(edge, dimmed);
  return dimmed;
}

export function highlightEdges(
  edges: RoutedEdge[],
  selected: Set<string>,
  exporting: boolean,
): RoutedEdge[] {
  if (selected.size === 0) return edges;
  return edges.map((edge) => {
    const { data } = edge;
    const highlighted = data?.foreignKeys.some(
      (fk) =>
        selected.has(erTableKey(fk.from_schema, fk.from_table)) ||
        selected.has(erTableKey(fk.to_schema, fk.to_table)),
    );
    if (data && highlighted)
      return {
        ...edge,
        data: { ...data, highlighted },
        style: exporting ? EDGE_STYLE : ACTIVE_STYLE,
      };
    return exporting ? edge : dimEdge(edge);
  });
}

function routeCacheKey(clusterId: string, a: ErPoint, b: ErPoint): string {
  return `${clusterId}\0${a.x},${a.y}\0${b.x},${b.y}`;
}

function endpoint(node: TableNodeType, columnName: string, source: boolean): ErPoint {
  const column = Math.max(
    0,
    node.data.columns.findIndex((entry) => entry.name === columnName),
  );
  return {
    x: node.position.x + (source ? NODE_WIDTH + 4 : -4),
    y: node.position.y + HEADER_HEIGHT + column * (ROW_HEIGHT + 1) + ROW_HEIGHT / 2,
  };
}

function appendTranslated(target: ErPoint[], points: ErPoint[], frame: ErClusterFrame): void {
  const ox = frame.position.x;
  const oy = frame.position.y;
  for (let i = 0; i < points.length; i++) {
    target.push({ x: points[i].x + ox, y: points[i].y + oy });
  }
}

export function buildRoutedEdges(
  frames: ErClusterFrame[],
  loaded: Map<string, TableNodeType[]>,
  expanded: Set<string>,
  selected: Set<string>,
  exporting: boolean,
  routeCache = new Map<string, ErPoint[]>(),
): RoutedEdge[] {
  const nodes = new Map<string, TableEndpoint>();
  const schemaTableFrames = new Map<string, Map<string, ErClusterFrame>>();
  const obstacles = new Map<string, ErObstacle[]>();
  const columnRight = new Map<number, number>();
  const rowBottom = new Map<number, number>();
  const hasExpanded = expanded.size > 0;

  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    const tables = frame.cluster.tables;
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t];
      let byName = schemaTableFrames.get(table.schema);
      if (!byName) {
        byName = new Map<string, ErClusterFrame>();
        schemaTableFrames.set(table.schema, byName);
      }
      byName.set(table.name, frame);
    }
    const right = frame.position.x + frame.width;
    const prevRight = columnRight.get(frame.position.x);
    if (prevRight === undefined || right > prevRight) columnRight.set(frame.position.x, right);
    const bottom = frame.position.y + frame.height;
    const prevBottom = rowBottom.get(frame.position.y);
    if (prevBottom === undefined || bottom > prevBottom) rowBottom.set(frame.position.y, bottom);

    if (!hasExpanded || !expanded.has(frame.cluster.id)) continue;
    const loadedTables = loaded.get(frame.cluster.id) ?? [];
    const obs = new Array<ErObstacle>(loadedTables.length);
    for (let i = 0; i < loadedTables.length; i++) {
      const node = loadedTables[i];
      obs[i] = {
        x: node.position.x,
        y: node.position.y,
        width: NODE_WIDTH,
        height: node.height ?? HEADER_HEIGHT,
      };
      nodes.set(node.id, { node, frame });
    }
    obstacles.set(frame.cluster.id, obs);
  }

  const seenFk = new Set<ForeignKeyInfo>();
  const seenConstraints = new Set<string>();
  const detailConnections = new Map<string, Connection>();
  const clusterLinks = new Map<string, Map<string, Connection>>();
  const connectionList: Connection[] = [];

  for (let f = 0; f < frames.length; f++) {
    const fks = frames[f].cluster.relatedForeignKeys;
    for (let i = 0; i < fks.length; i++) {
      const fk = fks[i];
      if (seenFk.has(fk)) continue;
      seenFk.add(fk);
      const sourceFrameLookup = schemaTableFrames.get(fk.from_schema)?.get(fk.from_table);
      const targetFrameLookup = schemaTableFrames.get(fk.to_schema)?.get(fk.to_table);
      let sourceTableId = "";
      let targetTableId = "";
      let source: TableEndpoint | undefined;
      let target: TableEndpoint | undefined;
      if (hasExpanded) {
        sourceTableId = erTableKey(fk.from_schema, fk.from_table);
        targetTableId = erTableKey(fk.to_schema, fk.to_table);
        source = nodes.get(sourceTableId);
        target = nodes.get(targetTableId);
      }
      const sourceFrame = source?.frame ?? sourceFrameLookup;
      const targetFrame = target?.frame ?? targetFrameLookup;
      if (!sourceFrame || !targetFrame || (!source && !target && sourceFrame === targetFrame)) {
        continue;
      }
      const constraintKey = erForeignKeyKey(fk);
      if (source && target) {
        const existing = detailConnections.get(constraintKey);
        if (existing) {
          existing.label += `, ${fk.from_column} → ${fk.to_column}`;
          continue;
        }
        const conn: Connection = {
          id: constraintKey,
          sourceId: sourceTableId,
          targetId: targetTableId,
          sourceHandle: `${fk.from_column}-source`,
          targetHandle: `${fk.to_column}-target`,
          sourceColumn: fk.from_column,
          targetColumn: fk.to_column,
          label: `${fk.from_column} → ${fk.to_column}`,
          source,
          target,
          sourceFrame,
          targetFrame,
          foreignKeys: [fk],
        };
        detailConnections.set(constraintKey, conn);
        connectionList.push(conn);
        continue;
      }
      if (seenConstraints.has(constraintKey)) continue;
      seenConstraints.add(constraintKey);
      const fromLinkId = source?.node.id ?? sourceFrame.cluster.id;
      const toLinkId = target?.node.id ?? targetFrame.cluster.id;
      let targets = clusterLinks.get(fromLinkId);
      let existing = targets?.get(toLinkId);
      if (existing) {
        existing.foreignKeys.push(fk);
      } else {
        if (!targets) {
          targets = new Map<string, Connection>();
          clusterLinks.set(fromLinkId, targets);
        }
        existing = {
          id: `cluster-link:${JSON.stringify([fromLinkId, toLinkId])}`,
          sourceId: fromLinkId,
          targetId: toLinkId,
          sourceHandle: source ? `${fk.from_column}-source` : "cluster-source",
          targetHandle: target ? `${fk.to_column}-target` : "cluster-target",
          sourceColumn: fk.from_column,
          targetColumn: fk.to_column,
          label: "",
          source,
          target,
          sourceFrame,
          targetFrame,
          foreignKeys: [fk],
        };
        targets.set(toLinkId, existing);
        connectionList.push(existing);
      }
    }
  }

  const previousLocal = new Map<string, ErPoint[][]>();
  const edges: RoutedEdge[] = [];
  for (let i = 0; i < connectionList.length; i++) {
    const conn = connectionList[i];
    const { source, target, sourceFrame, targetFrame, foreignKeys } = conn;
    const from = source
      ? endpoint(source.node, conn.sourceColumn, true)
      : { x: sourceFrame.width + 4, y: sourceFrame.height / 2 };
    const to = target
      ? endpoint(target.node, conn.targetColumn, false)
      : { x: -4, y: targetFrame.height / 2 };
    let points: ErPoint[];
    if (sourceFrame === targetFrame) {
      const routes = previousLocal.get(sourceFrame.cluster.id) ?? [];
      const key = routeCacheKey(sourceFrame.cluster.id, from, to);
      const route =
        routeCache.get(key) ??
        routeRelationship(from, to, obstacles.get(sourceFrame.cluster.id) ?? [], routes);
      if (!route) continue;
      routeCache.set(key, route);
      routes.push(route);
      previousLocal.set(sourceFrame.cluster.id, routes);
      points = [];
      appendTranslated(points, route, sourceFrame);
    } else {
      const sourceExit = { x: sourceFrame.width + CLUSTER_GAP / 3, y: from.y };
      const targetEntry = { x: -CLUSTER_GAP / 3, y: to.y };
      const sourceObs = obstacles.get(sourceFrame.cluster.id);
      const targetObs = obstacles.get(targetFrame.cluster.id);
      let outgoing: ErPoint[] | null;
      if (!sourceObs || sourceObs.length === 0) {
        outgoing = [from, sourceExit];
      } else {
        const outgoingKey = routeCacheKey(sourceFrame.cluster.id, from, sourceExit);
        outgoing = routeCache.get(outgoingKey) ?? routeRelationship(from, sourceExit, sourceObs);
        if (outgoing) routeCache.set(outgoingKey, outgoing);
      }
      if (!outgoing) continue;
      let incoming: ErPoint[] | null;
      if (!targetObs || targetObs.length === 0) {
        incoming = [targetEntry, to];
      } else {
        const incomingKey = routeCacheKey(targetFrame.cluster.id, targetEntry, to);
        incoming = routeCache.get(incomingKey) ?? routeRelationship(targetEntry, to, targetObs);
        if (incoming) routeCache.set(incomingKey, incoming);
      }
      if (!incoming) continue;
      const globalFromY = sourceExit.y + sourceFrame.position.y;
      const globalToY = targetEntry.y + targetFrame.position.y;
      let hash = 0;
      const id = conn.id;
      for (let k = 0; k < id.length; k++) hash = (hash * 31 + id.charCodeAt(k)) | 0;
      const lane = ((Math.abs(hash) % 5) - 2) * 12;
      const sourceX =
        (columnRight.get(sourceFrame.position.x) ?? sourceFrame.position.x + sourceFrame.width) +
        CLUSTER_GAP / 2 +
        lane;
      const targetX = targetFrame.position.x - CLUSTER_GAP / 2 + lane;
      const channelY =
        (rowBottom.get(sourceFrame.position.y) ?? sourceFrame.position.y + sourceFrame.height) +
        CLUSTER_GAP / 2 +
        lane;
      points = [];
      appendTranslated(points, outgoing, sourceFrame);
      points.push(
        { x: sourceX, y: globalFromY },
        { x: sourceX, y: channelY },
        { x: targetX, y: channelY },
        { x: targetX, y: globalToY },
      );
      appendTranslated(points, incoming, targetFrame);
    }
    const label =
      source && target
        ? `${conn.sourceId}: ${conn.label} (${conn.targetId})`
        : `${source?.node.data.label ?? sourceFrame.cluster.label} → ${target?.node.data.label ?? targetFrame.cluster.label} · ${foreignKeys.length} FK`;
    edges.push({
      id: conn.id,
      source: conn.sourceId,
      target: conn.targetId,
      sourceHandle: conn.sourceHandle,
      targetHandle: conn.targetHandle,
      type: "erRelationship",
      animated: false,
      label: undefined,
      labelStyle: LABEL_STYLE,
      labelBgStyle: LABEL_BG_STYLE,
      markerEnd: MARKER_END,
      ariaLabel: label,
      data: { points, highlighted: false, label, count: foreignKeys.length, foreignKeys },
      style: EDGE_STYLE,
      selectable: false,
      deletable: false,
    });
  }
  return highlightEdges(edges, selected, exporting);
}
