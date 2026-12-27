import { readFileSync } from "node:fs";
import { type Dashboard, type Dataset, emptyDataset, type Widget } from "../../src/lib/dashboards";

const text = (file: string) => readFileSync(`${import.meta.dir}/${file}`, "utf8");

export const COCKPIT = text("dashboard-app-cockpit.tsx");
export const HTML_APP = text("dashboard-app-html.html");

export const APP_SQL = {
  umsatz: `select date_trunc('month', o.created_at)::date as monat, o.category as kategorie, sum(o.total) as umsatz, count(*) as bestellungen
from orders o join customers c on c.id = o.customer_id
where ({{segment}} is null or c.segment = {{segment}}) and o.created_at >= date_trunc('month', current_date) - interval '17 months'
group by 1, 2 order by 1, 2`,
  kunden: `select c.name as kunde, c.segment, c.country as land, sum(o.total) as umsatz, count(*) as bestellungen, max(o.created_at)::date as zuletzt
from orders o join customers c on c.id = o.customer_id
where ({{segment}} is null or c.segment = {{segment}})
group by 1, 2, 3 order by umsatz desc limit 200`,
  laender:
    "select c.country as land, sum(o.total) as umsatz from orders o join customers c on c.id = o.customer_id group by 1",
};

function dataset(name: keyof typeof APP_SQL): Dataset {
  return { ...emptyDataset(name), id: `d-${name}`, mode: "expert", sql: APP_SQL[name] };
}

function app(id: string, page: string, code: string, names: (keyof typeof APP_SQL)[]): Widget {
  return {
    id,
    chart: "table",
    datasetId: null,
    title: id,
    period: "all",
    page,
    block: {
      type: "app",
      code,
      data: Object.fromEntries(names.map((name) => [name, `d-${name}`])),
    },
    x: 0,
    y: 0,
    w: 12,
    h: 14,
  };
}

export function appDashboard(database: string): Dashboard {
  const probe = `import { useEffect, useState } from "react";
export default function Probe() {
  const [result, setResult] = useState("");
  useEffect(() => {
    const checks = {
      fetch: () => fetch("https://example.com"),
      parent: () => parent.document.title,
      storage: () => localStorage.length,
      cookie: () => { document.cookie = "a=1"; if (!document.cookie) throw new Error("leer"); },
      tauri: () => { if (!("__TAURI_INTERNALS__" in window)) throw new Error("fehlt"); },
      rtc: () => new RTCPeerConnection(),
      image: () => new Promise((resolve, reject) => { const image = new Image(); image.onload = resolve; image.onerror = () => reject(new Error("blockiert")); image.src = "https://example.com/x.png"; }),
    };
    Promise.all(Object.entries(checks).map(async ([name, run]) => {
      try { await run(); return name + ":offen"; } catch { return name + ":zu"; }
    })).then((list) => setResult(list.join(" ")));
  }, []);
  return <output className="p-6">{result}</output>;
}`;
  return {
    id: "apps",
    connectionId: "c1",
    database,
    name: "Vertrieb",
    datasets: [dataset("umsatz"), dataset("kunden"), dataset("laender")],
    widgets: [
      app("Cockpit", "main", COCKPIT, ["umsatz", "kunden"]),
      { ...app("Länder", "land", HTML_APP, ["laender"]), w: 6, h: 10 },
      { ...app("Probe", "land", probe, []), x: 6, w: 6, h: 4 },
      {
        ...app(
          "Defekt",
          "land",
          "export default function App() { return <b>{useDaten()}</b>; }",
          [],
        ),
        x: 6,
        y: 4,
        w: 6,
        h: 6,
      },
    ],
    variables: [{ id: "v1", name: "segment", label: "Segment", type: "text", defaultValue: "" }],
    pages: [
      { id: "main", name: "Cockpit" },
      { id: "land", name: "Länder" },
    ],
    refreshSec: 0,
    locked: true,
    createdAt: 1,
  };
}
