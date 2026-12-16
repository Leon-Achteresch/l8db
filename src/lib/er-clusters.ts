import { CLUSTER_MAX_TABLES } from "@/features/er-diagram/er-diagram-view/constants";
import type { ERSchema, ERTable, ForeignKeyInfo } from "@/lib/db";
import { createErClusterLabel } from "@/lib/er-cluster-label";
import { erTableKeyOf } from "@/lib/er-focus";

export interface ErCluster {
  id: string;
  label: string;
  tables: ERTable[];
  foreignKeys: ForeignKeyInfo[];
  relatedForeignKeys: ForeignKeyInfo[];
  isolated: boolean;
}

export interface ErClusterLink {
  id: string;
  source: string;
  target: string;
  foreignKeys: ForeignKeyInfo[];
}

const COLLATOR = new Intl.Collator();

function isPlainJsonSegment(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x22 || code === 0x5c || (code >= 0xd800 && code <= 0xdfff)) {
      return false;
    }
  }
  return true;
}

export function erForeignKeyKey(fk: ForeignKeyInfo): string {
  if (
    isPlainJsonSegment(fk.from_schema) &&
    isPlainJsonSegment(fk.from_table) &&
    isPlainJsonSegment(fk.constraint_name)
  ) {
    return `["${fk.from_schema}","${fk.from_table}","${fk.constraint_name}"]`;
  }
  return JSON.stringify([fk.from_schema, fk.from_table, fk.constraint_name]);
}

export function buildErClusters(schema: ERSchema): {
  clusters: ErCluster[];
  links: ErClusterLink[];
} {
  const tableMap = new Map<string, ERTable>();
  for (let i = 0; i < schema.tables.length; i++) {
    const table = schema.tables[i];
    tableMap.set(erTableKeyOf(table), table);
  }
  const keys = [...tableMap.keys()].sort();
  const count = keys.length;
  if (count === 0) return { clusters: [], links: [] };

  const tableList = new Array<ERTable>(count);
  const schemaTableToIdx = new Map<string, Map<string, number>>();
  for (let i = 0; i < count; i++) {
    const key = keys[i];
    const table = tableMap.get(key) as ERTable;
    tableList[i] = table;
    let byName = schemaTableToIdx.get(table.schema);
    if (!byName) {
      byName = new Map<string, number>();
      schemaTableToIdx.set(table.schema, byName);
    }
    byName.set(table.name, i);
  }

  const fkEntries: {
    fk: ForeignKeyInfo;
    key: string;
    fromIdx: number;
    toIdx: number;
  }[] = [];
  for (let i = 0; i < schema.foreign_keys.length; i++) {
    const fk = schema.foreign_keys[i];
    const fromIdx = schemaTableToIdx.get(fk.from_schema)?.get(fk.from_table);
    if (fromIdx === undefined) continue;
    const toIdx = schemaTableToIdx.get(fk.to_schema)?.get(fk.to_table);
    if (toIdx === undefined) continue;
    fkEntries.push({ fk, key: erForeignKeyKey(fk), fromIdx, toIdx });
  }
  fkEntries.sort(
    (a, b) =>
      (a.key === b.key ? 0 : COLLATOR.compare(a.key, b.key)) ||
      (a.fk.from_column === b.fk.from_column
        ? 0
        : COLLATOR.compare(a.fk.from_column, b.fk.from_column)) ||
      (a.fk.to_column === b.fk.to_column ? 0 : COLLATOR.compare(a.fk.to_column, b.fk.to_column)),
  );

  const neighbors = new Array<Map<number, number> | undefined>(count);
  const seenConstraints = new Set<string>();
  const linked = new Uint8Array(count);
  for (let i = 0; i < fkEntries.length; i++) {
    const entry = fkEntries[i];
    const { fromIdx, toIdx, key: constraint } = entry;
    linked[fromIdx] = 1;
    linked[toIdx] = 1;
    if (seenConstraints.has(constraint) || fromIdx === toIdx) continue;
    seenConstraints.add(constraint);
    let fromAdj = neighbors[fromIdx];
    if (!fromAdj) {
      fromAdj = new Map<number, number>();
      neighbors[fromIdx] = fromAdj;
    }
    fromAdj.set(toIdx, (fromAdj.get(toIdx) ?? 0) + 1);
    let toAdj = neighbors[toIdx];
    if (!toAdj) {
      toAdj = new Map<number, number>();
      neighbors[toIdx] = toAdj;
    }
    toAdj.set(fromIdx, (toAdj.get(fromIdx) ?? 0) + 1);
  }

  const degree = new Int32Array(count);
  const communityDegree = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const adj = neighbors[i];
    if (!adj) continue;
    let sum = 0;
    for (const weight of adj.values()) sum += weight;
    degree[i] = sum;
    communityDegree[i] = sum;
  }

  const componentDegree = new Int32Array(count);
  const visited = new Uint8Array(count);
  const membersQueue = new Int32Array(count);
  for (let start = 0; start < count; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    let tail = 0;
    membersQueue[tail++] = start;
    let total = 0;
    for (let head = 0; head < tail; head++) {
      const member = membersQueue[head];
      total += degree[member];
      const adj = neighbors[member];
      if (!adj) continue;
      for (const neighbor of adj.keys()) {
        if (visited[neighbor]) continue;
        visited[neighbor] = 1;
        membersQueue[tail++] = neighbor;
      }
    }
    for (let j = 0; j < tail; j++) componentDegree[membersQueue[j]] = total;
  }

  const parent = new Int32Array(count);
  const sizes = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    parent[i] = i;
    sizes[i] = 1;
  }

  const root = (idx: number): number => {
    let current = idx;
    while (parent[current] !== current) current = parent[current];
    let walk = idx;
    while (walk !== current) {
      const next = parent[walk];
      parent[walk] = current;
      walk = next;
    }
    return current;
  };

  const pairs: { from: number; to: number; strength: number }[] = [];
  for (let from = 0; from < count; from++) {
    const adj = neighbors[from];
    if (!adj) continue;
    const fromDeg = degree[from] || 1;
    for (const [to, weight] of adj) {
      if (from < to) {
        pairs.push({
          from,
          to,
          strength: weight / Math.sqrt(fromDeg * (degree[to] || 1)),
        });
      }
    }
  }
  pairs.sort(
    (a, b) =>
      b.strength - a.strength ||
      (a.from === b.from ? 0 : COLLATOR.compare(keys[a.from], keys[b.from])) ||
      (a.to === b.to ? 0 : COLLATOR.compare(keys[a.to], keys[b.to])),
  );

  for (let i = 0; i < pairs.length; i++) {
    const { from, to } = pairs[i];
    const left = root(from);
    const right = root(to);
    if (left === right) continue;
    const size = sizes[left] + sizes[right];
    if (size > CLUSTER_MAX_TABLES) continue;
    const weight = neighbors[left]?.get(right) ?? 0;
    const expected =
      (communityDegree[left] * communityDegree[right]) / (componentDegree[from] || 1);
    if (weight <= expected) continue;
    const first = Math.min(left, right);
    const second = Math.max(left, right);
    parent[second] = first;
    sizes[first] = size;
    communityDegree[first] += communityDegree[second];
    const firstNeighbors = neighbors[first];
    const secondNeighbors = neighbors[second];
    firstNeighbors?.delete(second);
    if (secondNeighbors) {
      for (const [neighbor, edgeWeight] of secondNeighbors) {
        const neighborRoot = root(neighbor);
        if (neighborRoot === first) continue;
        const combined = (firstNeighbors?.get(neighborRoot) ?? 0) + edgeWeight;
        firstNeighbors?.set(neighborRoot, combined);
        const neighborMap = neighbors[neighborRoot];
        if (neighborMap) {
          neighborMap.delete(second);
          neighborMap.set(first, combined);
        }
      }
      neighbors[second] = undefined;
    }
  }

  const groupList: number[][] = [];
  const linkedGroupIdx = new Int32Array(count).fill(-1);
  const isolatedCounts = new Map<string, number>();
  const isolatedGroups = new Map<string, number[]>();
  for (let idx = 0; idx < count; idx++) {
    if (linked[idx]) {
      const r = root(idx);
      let gIdx = linkedGroupIdx[r];
      if (gIdx < 0) {
        gIdx = groupList.length;
        linkedGroupIdx[r] = gIdx;
        groupList.push([idx]);
      } else {
        groupList[gIdx].push(idx);
      }
    } else {
      const schemaName = tableList[idx].schema;
      const isoIdx = isolatedCounts.get(schemaName) ?? 0;
      isolatedCounts.set(schemaName, isoIdx + 1);
      const chunkKey = `${schemaName}\u0000${Math.floor(isoIdx / CLUSTER_MAX_TABLES)}`;
      let members = isolatedGroups.get(chunkKey);
      if (!members) {
        members = [idx];
        isolatedGroups.set(chunkKey, members);
        groupList.push(members);
      } else {
        members.push(idx);
      }
    }
  }

  const clusters = new Array<ErCluster>(groupList.length);
  const labelCounts = new Map<string, number>();
  const tableClusterByIdx = new Array<ErCluster>(count);
  for (let index = 0; index < groupList.length; index++) {
    const memberIndices = groupList[index];
    const firstIdx = memberIndices[0];
    if (memberIndices.length > 1) {
      memberIndices.sort((a, b) => degree[b] - degree[a] || COLLATOR.compare(keys[a], keys[b]));
    }
    const len = memberIndices.length;
    const sortedMembers = new Array<ERTable>(len);
    const memberDegrees = new Array<number>(len);
    let isolated = true;
    for (let i = 0; i < len; i++) {
      const mIdx = memberIndices[i];
      sortedMembers[i] = tableList[mIdx];
      memberDegrees[i] = degree[mIdx];
      if (linked[mIdx]) isolated = false;
    }
    let label = createErClusterLabel(sortedMembers, memberDegrees, index, isolated);
    const labelCount = (labelCounts.get(label) ?? 0) + 1;
    labelCounts.set(label, labelCount);
    if (labelCount > 1) label += ` · ${labelCount}`;
    const cluster: ErCluster = {
      id: `cluster:${keys[firstIdx]}`,
      label,
      tables: sortedMembers,
      foreignKeys: [],
      relatedForeignKeys: [],
      isolated,
    };
    clusters[index] = cluster;
    for (let i = 0; i < len; i++) tableClusterByIdx[memberIndices[i]] = cluster;
  }

  const links: ErClusterLink[] = [];
  const linkLookup = new Map<ErCluster, Map<ErCluster, ErClusterLink>>();
  for (let i = 0; i < fkEntries.length; i++) {
    const { fk, fromIdx, toIdx } = fkEntries[i];
    const from = tableClusterByIdx[fromIdx];
    const to = tableClusterByIdx[toIdx];
    if (!from || !to) continue;
    from.relatedForeignKeys.push(fk);
    if (from === to) {
      from.foreignKeys.push(fk);
      continue;
    }
    to.relatedForeignKeys.push(fk);
    let targets = linkLookup.get(from);
    if (!targets) {
      targets = new Map<ErCluster, ErClusterLink>();
      linkLookup.set(from, targets);
    }
    let link = targets.get(to);
    if (link) {
      link.foreignKeys.push(fk);
    } else {
      link = {
        id: JSON.stringify([from.id, to.id]),
        source: from.id,
        target: to.id,
        foreignKeys: [fk],
      };
      targets.set(to, link);
      links.push(link);
    }
  }
  return { clusters, links };
}
