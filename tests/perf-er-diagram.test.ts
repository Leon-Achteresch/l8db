import { expect, test } from "bun:test";
import { buildClusterFrames } from "../src/features/er-diagram/er-diagram-view/cluster-layout";
import { buildRoutedEdges } from "../src/features/er-diagram/er-diagram-view/route-edges";
import type { ERSchema, ForeignKeyInfo } from "../src/lib/db";
import { buildErClusters } from "../src/lib/er-clusters";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

function schema(size: number): ERSchema {
  const names = Array.from({ length: size }, (_, i) => `table_${String(i).padStart(4, "0")}`);
  const foreignKey = (name: string, column: string, target: string): ForeignKeyInfo => ({
    constraint_name: `${name}_${column}_fk`,
    from_schema: "public",
    from_table: name,
    from_column: column,
    to_schema: "public",
    to_table: target,
    to_column: "id",
  });
  return {
    tables: names.map((name) => ({
      schema: "public",
      name,
      columns: ["id", "parent_id", "ref_id", "col_0", "col_1", "col_2", "col_3", "col_4"].map(
        (column) => ({
          name: column,
          data_type: column.endsWith("id") ? "integer" : "text",
          is_primary_key: column === "id",
          is_nullable: column !== "id",
        }),
      ),
    })),
    foreign_keys: names
      .slice(1)
      .flatMap((name, i) => [
        foreignKey(name, "parent_id", names[Math.floor(i / 3)]),
        ...(i % 2 === 1 ? [foreignKey(name, "ref_id", names[(i * 7919) % (i + 1)])] : []),
      ]),
  };
}

for (const size of [500, 2000, 6000])
  test(`ER-Übersicht mit ${size} Tabellen baut Cluster und Verbindungen begrenzt auf`, async () => {
    const input = schema(size);
    let links = 0;
    let longestId = 0;
    let fadedLinks = 0;
    const timing = await measureScenario(() => {
      const frames = buildClusterFrames(buildErClusters(input).clusters);
      const edges = buildRoutedEdges(frames, new Map(), new Set(), new Set(), false);
      links = edges.length;
      longestId = Math.max(...edges.map((edge) => edge.id.length));
      fadedLinks = edges.filter((edge) => edge.style?.opacity !== undefined).length;
    });
    const values = {
      tables: size,
      foreignKeys: input.foreign_keys.length,
      links,
      longestIdChars: longestId,
      medianMs: timing.medianMs,
      p95Ms: timing.p95Ms,
    };
    console.log(`perf er-overview: ${JSON.stringify(values)}`);
    await reportScenario(`er-overview-${size}`, values);
    expect(links).toBeGreaterThan(0);
    expect(longestId).toBeLessThan(200);
    expect(fadedLinks).toBe(0);
    expect(timing.medianMs).toBeLessThan(30 + size * 0.06);
    expect(timing.p95Ms).toBeLessThan(60 + size * 0.12);
  });
