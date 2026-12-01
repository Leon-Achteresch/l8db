import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { Bars } from "../src/features/dashboard/charts/bars";
import { CardChart } from "../src/features/dashboard/charts/card-chart";
import { DataTable } from "../src/features/dashboard/charts/data-table";
import { PivotTable } from "../src/features/dashboard/charts/pivot-table";
import { DashboardInteractionContext } from "../src/features/dashboard/dashboard-interaction";
import {
  actionKey,
  actionProblem,
  actionSql,
  applyCrossFilters,
  type CrossFilter,
  comparisonRange,
  crossField,
  type DashboardAction,
  type DashboardVariable,
  type Dataset,
  DEFAULT_OPTIONS,
  DIM_KEY,
  DIM2_KEY,
  datasetMarginSql,
  datasetSql,
  datasetTotalsSql,
  datasetTrendSql,
  emptyDataset,
  initialValues,
  joinId,
  sanitizeTheme,
  staleFilter,
  themeCss,
  useActionApprovals,
  useCrossFilterStore,
} from "../src/lib/dashboards";
import {
  readsTable,
  tableDialect,
  tableTokenCacheKeys,
  tableTokenCacheUsage,
} from "../src/lib/dashboards/sql-tables";

function dataset(table: string, dimension: string, joined = false): Dataset {
  const base = emptyDataset(table);
  base.simple = {
    ...base.simple,
    schema: "public",
    table,
    dimension: { column: dimension, bucket: "none" },
    metrics: [{ id: "m", agg: "sum", column: "amount", label: "Umsatz" }],
  };
  if (joined) {
    const join = { schema: "public", table: "orders", fromColumn: "order_id", toColumn: "id" };
    base.simple.joins = [{ ...join, id: joinId(null, join), parent: null }];
  }
  return base;
}

test("cross filters over 60 widgets only rebuild the affected queries", async () => {
  const widgets = Array.from({ length: 60 }, (_, index) =>
    index < 20
      ? dataset("orders", `col${index}`)
      : index < 40
        ? dataset("order_items", `col${index}`, true)
        : dataset(`other_${index}`, `col${index}`),
  );
  const filters: CrossFilter[] = ["region", "channel", "segment", "country"].map((column, i) => {
    const source = dataset("orders", column);
    const field = crossField(source, DIM_KEY);
    if (!field) throw new Error("field");
    return { widgetId: `source-${i}`, key: DIM_KEY, field, value: `Wert ${i}`, label: column };
  });
  const baseline = widgets.map((w) => datasetSql(w, "postgres", "30d"));
  let changed = 0;
  let unchanged = 0;
  const timing = await measureScenario(() => {
    changed = 0;
    unchanged = 0;
    widgets.forEach((widget, index) => {
      const filtered = applyCrossFilters(widget, filters, `w${index}`);
      if (filtered === widget) unchanged++;
      const sql = datasetSql(filtered, "postgres", "30d");
      datasetTotalsSql(filtered, "postgres", "30d");
      if (sql !== baseline[index]) changed++;
    });
  }, 21);
  await reportScenario("dashboard-cross-filter-fanout", {
    ...timing,
    widgets: widgets.length,
    filters: filters.length,
    rebuiltQueries: changed,
    untouchedWidgets: unchanged,
  });
  expect(changed).toBe(40);
  expect(unchanged).toBe(20);
  expect(timing.p95Ms).toBeLessThan(25);
});

test("column filters with 500 values each and a custom range only touch matching widgets", async () => {
  const widgets = Array.from({ length: 60 }, (_, index) =>
    index < 20
      ? dataset("orders", `col${index}`)
      : index < 40
        ? dataset("order_items", `col${index}`, true)
        : dataset(`other_${index}`, `col${index}`),
  );
  for (const widget of widgets) widget.simple.dateColumn = "created_at";
  const values = Array.from({ length: 500 }, (_, i) => `Kunde ${i}`);
  const variables: DashboardVariable[] = ["kunde", "art", "region", "kanal", "lager", "team"].map(
    (name, i) => ({
      id: name,
      name,
      label: name,
      type: "select",
      defaultValue: "",
      multiple: true,
      column: { schema: "public", table: i < 3 ? "orders" : "nowhere", column: name },
    }),
  );
  const scope = {
    variables,
    values: Object.fromEntries(variables.map((v) => [v.name, JSON.stringify(values)])),
  };
  const period = "2026-01-01..2026-03-31" as const;
  let filtered = 0;
  let longest = 0;
  const timing = await measureScenario(() => {
    filtered = 0;
    longest = 0;
    for (const widget of widgets) {
      const sql = datasetSql(widget, "oracle", period, scope);
      datasetTrendSql(widget, "oracle", period, scope);
      comparisonRange(period, "previous");
      if (sql.includes(`"kunde" IN (`)) filtered++;
      longest = Math.max(longest, sql.length);
    }
  }, 21);
  await reportScenario("dashboard-column-filter-fanout", {
    ...timing,
    widgets: widgets.length,
    filters: variables.length,
    valuesPerFilter: values.length,
    filteredWidgets: filtered,
    longestSqlChars: longest,
  });
  expect(filtered).toBe(40);
  expect(longest).toBeLessThan(50_000);
  expect(timing.p95Ms).toBeLessThan(60);
});

test("pivot with 60 x 40 cells renders bounded markup quickly", async () => {
  const rows = Array.from({ length: 2400 }, (_, index) => ({
    dim: `Zeile ${Math.floor(index / 40)}`,
    dim2: `Spalte ${index % 40}`,
    m0: (index * 37) % 1000,
  }));
  const shape = {
    dimension: DIM_KEY,
    dimension2: DIM2_KEY,
    metrics: [{ key: "m0", label: "Umsatz", agg: "sum" as const }],
    hasDate: false,
  };
  let cells = 0;
  const timing = await measureScenario(() => {
    const html = renderToStaticMarkup(
      createElement(PivotTable, {
        rows,
        shape,
        options: { ...DEFAULT_OPTIONS, dataBars: true },
      }),
    );
    cells = html.split("<td").length - 1;
  }, 9);
  await reportScenario("dashboard-pivot-render", {
    ...timing,
    sourceRows: rows.length,
    renderedCells: cells,
  });
  expect(cells).toBe(60 * 40 + 60 + 40 + 1);
  expect(timing.p95Ms).toBeLessThan(250);
});

test("thresholds and named colors over 5000 table rows and 50 bars stay cheap", async () => {
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    dim: `Kunde ${index}`,
    m0: (index * 37) % 1000,
  }));
  const shape = {
    dimension: DIM_KEY,
    dimension2: null,
    metrics: [{ key: "m0", label: "Umsatz", agg: "sum" as const }],
    hasDate: false,
  };
  const options = {
    ...DEFAULT_OPTIONS,
    prefix: "$",
    thresholds: Array.from({ length: 10 }, (_, i) => ({ value: i * 100, color: `#00${i}0${i}0` })),
    colors: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`Kunde ${i}`, "#123456"])),
  };
  let colored = 0;
  let named = 0;
  const timing = await measureScenario(() => {
    const table = renderToStaticMarkup(createElement(DataTable, { rows, shape, options }));
    const bars = renderToStaticMarkup(
      createElement(Bars, {
        rows: rows.slice(0, 50),
        shape,
        options: { ...options, thresholds: [] },
      }),
    );
    colored = table.split("color:#00").length - 1;
    named = bars.split("background:#123456").length - 1;
  }, 9);
  await reportScenario("dashboard-appearance-render", {
    ...timing,
    tableRows: rows.length,
    thresholds: options.thresholds.length,
    coloredCells: colored,
    namedBars: named,
  });
  expect(colored).toBeGreaterThan(0);
  expect(colored).toBeLessThanOrEqual(200);
  expect(named).toBe(50);
  expect(timing.p95Ms).toBeLessThan(50);
});

test("formatted BI table over 5000 rows and a 40-value text card stay bounded", async () => {
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    haus: `Haus ${index}`,
    ort: `Ort ${index % 30}`,
    status: index % 3 ? "Available" : "Pending",
    preis: 100_000 + index * 731,
    quote: (index % 100) / 10,
    aktion: index % 7 ? "Keep" : "Turn off",
    stufe: ["Lead", "Besichtigung", "Angebot", "Abschluss"][index % 4],
    notiz: `Rückruf ${index}`,
  }));
  const columns = {
    haus: { label: "Home", sub: "ort" },
    status: { style: "dot" as const, badges: { Pending: "#d97706", Available: "#16a34a" } },
    preis: { prefix: "€", decimals: 0, total: "sum" as const },
    stufe: { style: "steps" as const, stages: ["Lead", "Besichtigung", "Angebot", "Abschluss"] },
    notiz: { detail: true },
    quote: {
      unit: "%",
      decimals: 1,
      thresholds: [
        { value: 0, color: "#e11d48" },
        { value: 5, color: "#16a34a" },
      ],
    },
    aktion: { style: "badge" as const, badges: { "Turn off": "#e11d48" }, row: true },
  };
  const shape = { dimension: null, dimension2: null, metrics: [], hasDate: false };
  const card = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`wert${i}`, i * 1234.5]));
  const template = `## Empfehlung\n|  |  |\n|---|---:|\n${Object.keys(card)
    .map((key) => `| ${key} | {{${key}}} |`)
    .join("\n")}`;
  let cells = 0;
  let tinted = 0;
  let cardRows = 0;
  let marked = 0;
  let footer = "";
  const cardColumns = Object.fromEntries(
    Object.keys(card).map((key) => [key, { thresholds: [{ value: 0, color: "#16a34a" }] }]),
  );
  const timing = await measureScenario(() => {
    const table = renderToStaticMarkup(
      createElement(DataTable, { rows, shape, options: { ...DEFAULT_OPTIONS, columns } }),
    );
    const text = renderToStaticMarkup(
      createElement(CardChart, {
        rows: [card],
        shape,
        options: { ...DEFAULT_OPTIONS, template, columns: cardColumns },
      }),
    );
    cells = table.split("<td").length - 1;
    tinted = table.split("inset 2px").length - 1;
    cardRows = text.split("<tr").length - 1;
    marked = text.split("color:#16a34a").length - 1;
    footer = table.slice(table.indexOf("<tfoot"));
  }, 9);
  await reportScenario("dashboard-bi-page-render", {
    ...timing,
    tableRows: rows.length,
    formattedColumns: Object.keys(columns).length,
    renderedCells: cells,
    tintedRows: tinted,
    cardRows,
    coloredCardValues: marked,
  });
  expect(cells).toBe(40 * 7 + 7);
  expect(marked).toBe(40);
  expect(footer).toContain(
    `€${(5000 * 100_000 + (731 * 4999 * 5000) / 2).toLocaleString("de-DE")}`,
  );
  expect(tinted).toBe(6);
  expect(cardRows).toBe(40);
  expect(timing.p95Ms).toBeLessThan(50);
});

test("theme with a 512 KiB logo validates and compiles quickly", async () => {
  const logo = `data:image/png;base64,${"A".repeat(Math.floor((512 * 1024 * 4) / 3))}`;
  let cssBytes = 0;
  const timing = await measureScenario(() => {
    const theme = sanitizeTheme({
      brand: "ACME",
      logo,
      primary: "#1d4ed8",
      palette: ["#111111", "#222222", "#333333", "#444444"],
      font: "inter",
      card: "elevated",
      radius: 12,
    });
    cssBytes = themeCss(theme).length;
  }, 21);
  await reportScenario("dashboard-theme-compile", { ...timing, logoBytes: logo.length, cssBytes });
  expect(cssBytes).toBeLessThan(4096);
  expect(timing.p95Ms).toBeLessThan(10);
});

test("toggling 1,000 selections keeps one filter per widget and field", async () => {
  const store = useCrossFilterStore.getState();
  const source = dataset("orders", "region");
  const field = crossField(source, DIM_KEY);
  if (!field) throw new Error("field");
  const timing = await measureScenario(() => {
    store.clear("perf");
    for (let i = 0; i < 1000; i++)
      store.toggle("perf", {
        widgetId: `w${i % 10}`,
        key: DIM_KEY,
        field,
        value: `Wert ${i % 7}`,
        label: "x",
      });
  }, 9);
  const retained = useCrossFilterStore.getState().filters.perf.length;
  await reportScenario("dashboard-cross-filter-store", { ...timing, toggles: 1000, retained });
  store.clear("perf");
  expect(retained).toBeLessThanOrEqual(10);
  expect(timing.p95Ms).toBeLessThan(100);
});

test("exact pivot totals add a bounded number of queries per chart", async () => {
  const pivots = Array.from({ length: 60 }, (_, index) => {
    const base = dataset(`table_${index % 12}`, "region");
    base.simple.dimension2 = "product";
    return base;
  });
  const regions = Array.from({ length: 50 }, (_, i) => `Region ${i}`);
  const products = Array.from({ length: 40 }, (_, i) => `Produkt ${i}`);
  let queries = 0;
  const timing = await measureScenario(() => {
    const distinct = new Set<string>();
    for (const pivot of pivots) {
      distinct.add(datasetSql(pivot, "postgres", "30d"));
      distinct.add(datasetTotalsSql(pivot, "postgres", "30d"));
      distinct.add(datasetMarginSql(pivot, "rows", regions, "postgres", "30d"));
      distinct.add(datasetMarginSql(pivot, "columns", products, "postgres", "30d"));
    }
    queries = distinct.size;
  }, 21);
  await reportScenario("dashboard-pivot-totals-queries", {
    ...timing,
    pivots: pivots.length,
    distinctQueries: queries,
  });
  expect(queries).toBe(12 * 4);
  expect(timing.p95Ms).toBeLessThan(25);
});

test("source table detection stays linear for long expert SQL", async () => {
  const sql = `SELECT ${Array.from({ length: 800 }, (_, i) => `customers.x${i}`).join(", ")}, customer_id FROM orders o JOIN customers c ON c.id = o.customer_id`;
  const target = {
    ...emptyDataset("lang"),
    mode: "expert" as const,
    sql,
    mapping: { dimension: "customer_id", dimension2: null, metrics: [], dateColumn: null },
  };
  const source = dataset("customers", "customer_id");
  const field = crossField(source, DIM_KEY);
  if (!field) throw new Error("field");
  const filter: CrossFilter = { widgetId: "s", key: DIM_KEY, field, value: 1, label: "x" };
  let reached = false;
  const timing = await measureScenario(() => {
    reached = applyCrossFilters(target, [filter], "t") !== target;
  }, 21);
  await reportScenario("dashboard-expert-table-detection", {
    ...timing,
    sqlBytes: sql.length,
    references: 800,
  });
  let run = 0;
  let coldReached = false;
  const cold = await measureScenario(() => {
    run++;
    coldReached =
      applyCrossFilters({ ...target, sql: `${sql} -- ${run}` }, [filter], "t") !== target;
  }, 21);
  await reportScenario("dashboard-expert-table-detection-cold", {
    ...cold,
    sqlBytes: sql.length,
    references: 800,
  });
  expect(reached).toBe(true);
  expect(coldReached).toBe(true);
  expect(timing.p95Ms).toBeLessThan(15);
  expect(cold.p95Ms).toBeLessThan(15);
});

test("table token cache stays bounded and keeps recently used statements", async () => {
  const statements = Array.from(
    { length: 300 },
    (_, i) => `SELECT customer_id FROM orders_${i} JOIN customers c ON c.id = ${i}`,
  );
  const timing = await measureScenario(() => {
    for (const sql of statements) readsTable(sql, "customers", "postgres");
  }, 9);
  const size = tableTokenCacheKeys().length;
  const kept = statements[236];
  readsTable(kept, "customers", "postgres");
  readsTable("SELECT 1 FROM fresh_table", "customers", "postgres");
  const keys = tableTokenCacheKeys();
  await reportScenario("dashboard-table-token-cache", {
    ...timing,
    statements: statements.length,
    cachedStatements: size,
  });
  expect(size).toBeLessThanOrEqual(64);
  expect(keys.length).toBe(size);
  expect(keys.some((key) => key.endsWith(kept))).toBe(true);
  expect(keys.some((key) => key.endsWith(statements[237]))).toBe(false);
  expect(keys.some((key) => key.endsWith(statements[238]))).toBe(true);
  expect(timing.p95Ms).toBeLessThan(50);
});

test("large dashboard SQL keeps retained text and tokens bounded without background work", async () => {
  const columns = Array.from({ length: 1000 }, (_, index) => `column_${index}`).join(",");
  const statements = Array.from(
    { length: 128 },
    (_, index) => `SELECT ${columns} FROM enterprise_${index}`,
  );
  const timing = await measureScenario(() => {
    for (const [index, sql] of statements.entries())
      expect(readsTable(sql, `enterprise_${index}`, "postgres")).toBe(true);
  });
  const usage = tableTokenCacheUsage();
  expect(usage.statements).toBeLessThanOrEqual(64);
  expect(usage.textChars).toBeLessThanOrEqual(256 * 1024);
  expect(usage.tokens).toBeLessThanOrEqual(32000);
  const oversized = `SELECT '${"x".repeat(300000)}' FROM oversized_source`;
  expect(readsTable(oversized, "oversized_source", "postgres")).toBe(true);
  expect(tableTokenCacheKeys().some((key) => key.endsWith(oversized))).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(tableTokenCacheUsage()).toEqual(usage);
  expect(timing.p95Ms).toBeLessThan(250);
  await reportScenario("dashboard-sql-cache-memory", {
    statements: 128,
    columns: 1000,
    oversizedSqlChars: oversized.length,
    retained: usage,
    databaseRequests: 0,
    idleMutations: 0,
    ...timing,
  });
});

test("bracket identifiers keep table detection linear on SQL Server", async () => {
  const sql = `SELECT ${Array.from({ length: 800 }, (_, i) => `[c].[x${i}]`).join(", ")} FROM [dbo].[Order Details] [c]`;
  let reached = false;
  let run = 0;
  const timing = await measureScenario(() => {
    run++;
    reached = readsTable(`${sql} -- ${run}`, "dbo.Order Details", "mssql");
  }, 21);
  await reportScenario("dashboard-bracket-table-detection", {
    ...timing,
    sqlBytes: sql.length,
    references: 800,
  });
  expect(reached).toBe(true);
  expect(timing.p95Ms).toBeLessThan(15);
});

test("subscript checks on ODBC grow linearly with SQL size and keep the cache bounded", async () => {
  const build = (count: number) =>
    `SELECT ${Array.from({ length: count }, (_, i) => `t.update[${i}], x${i}.as[']']`).join(", ")} FROM [dbo].[orders] t`;
  const measure = async (count: number) => {
    const sql = build(count);
    let run = 0;
    let reached = false;
    const timing = await measureScenario(() => {
      run++;
      reached = readsTable(`${sql} -- ${count}-${run}`, "orders", "odbc");
    }, 15);
    expect(reached).toBe(true);
    return { ...timing, sqlBytes: sql.length };
  };
  const small = await measure(400);
  const large = await measure(1600);
  const cached = tableTokenCacheKeys().length;
  await reportScenario("dashboard-odbc-subscript-detection", {
    small,
    large,
    growth: large.medianMs / Math.max(small.medianMs, 0.05),
    cachedStatements: cached,
  });
  expect(large.p95Ms).toBeLessThan(80);
  expect(large.medianMs / Math.max(small.medianMs, 0.05)).toBeLessThan(8);
  expect(cached).toBeLessThanOrEqual(64);
});

test("ambiguous spaced brackets on ODBC stay linear", async () => {
  const build = (count: number) =>
    `SELECT ${Array.from({ length: count }, (_, i) => (i % 2 ? `x${i} [it's ${i}]` : `d${i} ['k' || ']']`)).join(", ")}, r FROM orders`;
  const measure = async (count: number) => {
    const sql = build(count);
    let run = 0;
    let reached = false;
    const timing = await measureScenario(() => {
      run++;
      reached = readsTable(`${sql} -- ${count}-${run}`, "orders", "odbc");
    }, 15);
    expect(reached).toBe(true);
    return { ...timing, sqlBytes: sql.length };
  };
  const small = await measure(500);
  const large = await measure(2000);
  await reportScenario("dashboard-odbc-spaced-brackets", {
    small,
    large,
    growth: large.medianMs / Math.max(small.medianMs, 0.05),
  });
  expect(large.p95Ms).toBeLessThan(80);
  expect(large.medianMs / Math.max(small.medianMs, 0.05)).toBeLessThan(8);
});

test("ODBC dialect detection stays cheap for every widget render", async () => {
  const strings = [
    "odbc://u:p@h:5432/db?Driver=PostgreSQL%20Unicode&Server=h",
    "Driver={ODBC Driver 18 for SQL Server};Server=h;Database=d",
    "DSN=Lager",
    `odbc://h/db?${"x=1&".repeat(200)}Driver=Simba%20ODBC%20Driver%20for%20Google%20BigQuery`,
  ];
  let resolved = 0;
  const timing = await measureScenario(() => {
    resolved = 0;
    for (let i = 0; i < 10_000; i++)
      if (tableDialect("odbc", strings[i % 4]) !== "odbc") resolved++;
  }, 9);
  await reportScenario("dashboard-odbc-dialect", { ...timing, calls: 10_000, resolved });
  expect(resolved).toBe(7_500);
  expect(timing.p95Ms).toBeLessThan(60);
});

test("expert-source cross filters and stale-filter pruning stay cheap across 60 widgets", async () => {
  const expert = (index: number) => ({
    ...emptyDataset(`e${index}`),
    id: `e${index}`,
    mode: "expert" as const,
    sql:
      index % 3
        ? "SELECT c.name, SUM(o.total) AS umsatz FROM customers c JOIN orders o ON o.c = c.id GROUP BY c.name"
        : "SELECT p.name, COUNT(*) AS umsatz FROM products p GROUP BY p.name",
    mapping: { dimension: "name", dimension2: null, metrics: ["umsatz"], dateColumn: null },
  });
  const datasets = Array.from({ length: 60 }, (_, i) => expert(i));
  const widgets = datasets.map((dataset, i) => ({
    id: `w${i}`,
    chart: "column" as const,
    datasetId: dataset.id,
    title: "",
    period: "all" as const,
    x: 0,
    y: 0,
    w: 6,
    h: 7,
  }));
  const field = crossField(datasets[1], DIM_KEY, "postgres");
  if (!field) throw new Error("field");
  const filter: CrossFilter = { widgetId: "w1", key: DIM_KEY, field, value: "Acme", label: "x" };
  let reached = 0;
  let stale = 0;
  const timing = await measureScenario(() => {
    reached = 0;
    for (const [index, dataset] of datasets.entries())
      if (applyCrossFilters(dataset, [filter], `w${index}`, "postgres") !== dataset) reached++;
    stale = staleFilter(filter, { widgets, datasets }, "postgres") ? 1 : 0;
  }, 21);
  await reportScenario("dashboard-expert-source-fanout", {
    ...timing,
    widgets: 60,
    reached,
    stale,
  });
  expect(reached).toBe(39);
  expect(stale).toBe(0);
  expect(timing.p95Ms).toBeLessThan(25);
});

test("SQL Server trend queries over CTE expert datasets stay cheap and linear", async () => {
  const build = (ctes: number, index: number) => {
    const list = Array.from(
      { length: ctes },
      (_, i) => `c${i} AS (SELECT d, n FROM t${i} WHERE x = ${index})`,
    ).join(",\n");
    const union = Array.from({ length: ctes }, (_, i) => `SELECT d, n FROM c${i}`).join(
      " UNION ALL ",
    );
    const dataset = {
      ...emptyDataset(`e${index}`),
      mode: "expert" as const,
      sql: `WITH ${list} -- note\n${union} ORDER BY d`,
      mapping: { dimension: null, dimension2: null, metrics: ["n"], dateColumn: "d" },
    };
    return dataset;
  };
  const measure = async (ctes: number) => {
    const datasets = Array.from({ length: 60 }, (_, i) => build(ctes, i));
    let valid = 0;
    let run = 0;
    const timing = await measureScenario(() => {
      run++;
      valid = 0;
      for (const dataset of datasets) {
        const sql = datasetTrendSql(
          { ...dataset, sql: `${dataset.sql} -- ${run}` },
          "mssql",
          "30d",
        );
        if (sql.includes("l8db_t AS (") && !sql.includes("FROM (\nWITH")) valid++;
      }
    }, 9);
    return { ...timing, valid, sqlBytes: datasets[0].sql.length };
  };
  const small = await measure(10);
  const large = await measure(40);
  await reportScenario("dashboard-mssql-trend", {
    small,
    large,
    growth: large.medianMs / Math.max(small.medianMs, 0.05),
  });
  expect(small.valid).toBe(60);
  expect(large.valid).toBe(60);
  expect(large.p95Ms).toBeLessThan(150);
  expect(large.medianMs / Math.max(small.medianMs, 0.05)).toBeLessThan(10);
});

test("literal-heavy expert SQL keeps table detection linear and the token cache bounded", async () => {
  const build = (count: number) =>
    `SELECT region, COUNT(*) AS n FROM orders WHERE code IN (${Array.from({ length: count }, (_, i) => `'C${i}'`).join(", ")}) GROUP BY region`;
  const measure = async (count: number) => {
    const sql = build(count);
    let run = 0;
    let reached = false;
    const timing = await measureScenario(() => {
      run++;
      reached = readsTable(`${sql} -- ${count}-${run}`, "orders", "mssql");
    }, 9);
    expect(reached).toBe(true);
    return { ...timing, sqlBytes: sql.length };
  };
  const small = await measure(2_500);
  const large = await measure(10_000);
  const cached = tableTokenCacheKeys().length;
  await reportScenario("dashboard-literal-heavy-sql", {
    small,
    large,
    growth: large.medianMs / Math.max(small.medianMs, 0.05),
    cachedStatements: cached,
  });
  expect(large.p95Ms).toBeLessThan(120);
  expect(large.medianMs / Math.max(small.medianMs, 0.05)).toBeLessThan(8);
  expect(cached).toBeLessThanOrEqual(64);
});

test("app table with row actions over 5000 rows keeps buttons bounded and builds SQL cheaply", async () => {
  const actions: DashboardAction[] = [
    {
      id: "status",
      name: "Erledigt",
      sql: "UPDATE tickets SET status = {{status}} WHERE id = {{id}} AND mandant = {{mandant}}",
      params: [
        { name: "id", type: "number" },
        { name: "status", type: "select", options: ["offen", "erledigt"] },
      ],
    },
    { id: "ok", name: "Genehmigen", sql: "UPDATE tickets SET ok = true WHERE id = {{id}}" },
    { id: "weg", name: "Löschen", sql: "DELETE FROM tickets WHERE id = {{id}}", danger: true },
  ];
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    id: index + 1,
    title: `Ticket ${index} mit 'Zitat'`,
    status: index % 3 ? "offen" : "erledigt",
  }));
  const shape = { dimension: null, dimension2: null, metrics: [], hasDate: false };
  const options = {
    ...DEFAULT_OPTIONS,
    rowActions: ["status", "Genehmigen", "weg"],
    columns: { id: { hidden: true } },
  };
  const scope = {
    variables: [
      { id: "m", name: "mandant", label: "Mandant", type: "text" as const, defaultValue: "A" },
    ],
    values: {},
  };
  let cells = 0;
  let buttons = 0;
  let statements = 0;
  const render = await measureScenario(() => {
    const table = renderToStaticMarkup(
      createElement(
        DashboardInteractionContext.Provider,
        { value: { dashboardId: "app", presenting: false, goToPage: () => undefined, actions } },
        createElement(DataTable, { rows, shape, options }),
      ),
    );
    cells = table.split("dashboard-row-actions").length - 1;
    buttons = table.split("<button").length - 1;
  }, 9);
  const build = await measureScenario(() => {
    statements = 0;
    for (const row of rows) {
      const values = { ...initialValues(actions[0], row), status: "erledigt" };
      const sql = actionSql(actions[0], values, scope, "postgres");
      if (!actionProblem(sql, "postgres")) statements++;
    }
  }, 5);
  const approvals = await measureScenario(() => {
    useActionApprovals.setState({ approved: {} });
    for (let index = 0; index < 2000; index++)
      useActionApprovals
        .getState()
        .approve(actionKey("c1", null, { sql: `DELETE FROM t WHERE id = ${index}` }));
  }, 3);
  const kept = Object.keys(useActionApprovals.getState().approved).length;
  await reportScenario("dashboard-app-actions", {
    renderMedianMs: render.medianMs,
    renderP95Ms: render.p95Ms,
    buildMedianMs: build.medianMs,
    buildP95Ms: build.p95Ms,
    approvalsMedianMs: approvals.medianMs,
    tableRows: rows.length,
    actionCells: cells,
    renderedButtons: buttons,
    builtStatements: statements,
    keptApprovals: kept,
  });
  expect(cells).toBe(40);
  expect(buttons).toBe(120);
  expect(statements).toBe(5000);
  expect(kept).toBe(500);
  expect(render.p95Ms).toBeLessThan(40);
  expect(build.p95Ms).toBeLessThan(400);
  expect(approvals.p95Ms).toBeLessThan(1500);
});
