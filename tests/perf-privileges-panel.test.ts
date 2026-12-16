import { describe, expect, mock, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  applyPrivilegeChange,
  createDebouncedTask,
  restorePrivilegeEntry,
} from "../src/features/users/users-view/privilege-updates";
import type { PrivilegeChange, RolePrivileges, TablePrivileges } from "../src/lib/db";

const realRows = (await import("../src/features/users/users-view/table-priv-rows")).TablePrivRows;
const realRow = (await import("../src/features/users/users-view/table-priv-row")).TablePrivRow;

const captured = new Map<string, Record<string, unknown>>();

async function capturingRows() {
  mock.module("../src/features/users/users-view/table-priv-row", () => ({
    TablePrivRow: (props: Record<string, unknown> & { tp: TablePrivileges }) => {
      captured.set(props.tp.table, props);
      return createElement("tr", null);
    },
  }));
  const module = await import(
    `../src/features/users/users-view/table-priv-rows?capture=${Date.now()}`
  );
  return module.TablePrivRows as (props: never) => ReactNode;
}

function tables(count: number): TablePrivileges[] {
  return Array.from({ length: count }, (_, index) => ({
    schema: "SCOTT",
    table: `ORDERS_${index}`,
    object_type: index % 10 === 0 ? "view" : index % 25 === 0 ? "sequence" : "table",
    select: index % 2 === 0,
    insert: index % 3 === 0,
    update: false,
    delete: false,
    truncate: false,
    references: false,
    trigger: index % 7 === 0,
  }));
}

const onToggle = () => undefined;

function render(rows: (props: never) => ReactNode, list: TablePrivileges[], pending: Set<string>) {
  return renderToStaticMarkup(
    createElement(
      "table",
      null,
      createElement(rows, {
        tables: list,
        roleName: "SCOTT",
        pendingChanges: pending,
        onToggle,
      } as never),
    ),
  );
}

describe("Performancebudget: Rollenrechte", () => {
  test("3.000 Tabellen rendern höchstens 120 Zeilen", () => {
    expect((realRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
    const list = tables(3_000);
    const start = performance.now();
    const html = render(realRows, list, new Set());
    const elapsed = performance.now() - start;
    const rows = html.split("<tr").length - 1;
    console.info(`Rollenrechte 3.000 Tabellen: ${rows} <tr>, ${elapsed.toFixed(1)} ms`);
    expect(rows).toBeLessThanOrEqual(120);
    expect(html).toContain("ORDERS_0");
    expect(html).not.toContain("ORDERS_2999");
    expect(elapsed).toBeLessThan(150);
    expect(render(realRows, tables(100), new Set()).split("<tr").length - 1).toBe(100);
  });

  test("ein Umschalten ändert die Props genau einer Zeile", async () => {
    const rows = await capturingRows();
    let data: RolePrivileges = { schemas: [], tables: tables(60) };
    render(rows, data.tables, new Set());
    const before = new Map(captured);
    const change: PrivilegeChange = {
      grant: true,
      privilege: "UPDATE",
      object_type: "table",
      schema: "SCOTT",
      table: "ORDERS_7",
      role_name: "SCOTT",
    };
    data = applyPrivilegeChange(data, change);
    captured.clear();
    render(rows, data.tables, new Set(["table:SCOTT:ORDERS_7:UPDATE"]));
    const changed = [...captured].filter(([table, props]) => {
      const previous = before.get(table) ?? {};
      return Object.keys(props).some((key) => !Object.is(props[key], previous[key]));
    });
    expect(changed.map(([table]) => table)).toEqual(["ORDERS_7"]);
    expect(captured.get("ORDERS_7")?.pendingPrivs).toBe("UPDATE");
    expect((captured.get("ORDERS_7")?.tp as TablePrivileges | undefined)?.update).toBe(true);
  });

  test("optimistische Änderung und Rücknahme betreffen nur das Zielobjekt", () => {
    const original: RolePrivileges = {
      schemas: [{ schema: "SCOTT", usage: false, create: true }],
      tables: tables(30),
    };
    const all: PrivilegeChange = {
      grant: true,
      privilege: "ALL PRIVILEGES",
      object_type: "sequence",
      schema: "SCOTT",
      table: "ORDERS_25",
      role_name: "SCOTT",
    };
    const granted = applyPrivilegeChange(original, all);
    expect(granted.tables[25]).toMatchObject({ select: true, update: true, insert: false });
    expect(granted.tables.filter((tp, index) => tp !== original.tables[index])).toHaveLength(1);
    const usage: PrivilegeChange = {
      grant: true,
      privilege: "USAGE",
      object_type: "schema",
      schema: "SCOTT",
      role_name: "SCOTT",
    };
    const withUsage = applyPrivilegeChange(granted, usage);
    expect(withUsage.schemas[0]).toEqual({ schema: "SCOTT", usage: true, create: true });
    const restored = restorePrivilegeEntry(withUsage, original, all);
    expect(restored.tables[25]).toBe(original.tables[25]);
    expect(restorePrivilegeEntry(restored, original, usage)).toEqual(original);
  });

  test("20 schnelle Umschaltungen in unter 1 s lösen höchstens 2 Aktualisierungen aus", async () => {
    let invalidations = 0;
    const refresh = createDebouncedTask(() => {
      invalidations += 1;
    }, 500);
    const started = performance.now();
    for (let toggle = 0; toggle < 20; toggle++) {
      refresh.schedule();
      await Bun.sleep(40);
    }
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(invalidations).toBe(0);
    await Bun.sleep(560);
    expect(invalidations).toBeLessThanOrEqual(2);
    expect(invalidations).toBe(1);
    refresh.schedule();
    refresh.flush();
    refresh.flush();
    expect(invalidations).toBe(2);
    refresh.schedule();
    refresh.cancel();
    await Bun.sleep(520);
    expect(invalidations).toBe(2);
  });
});
