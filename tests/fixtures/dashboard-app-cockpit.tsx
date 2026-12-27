import { AnimatedNumber, Chart, useData, useFilter } from "l8db";
import { ArrowDownRight, ArrowUpRight, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";

type Month = { monat: string; kategorie: string; umsatz: number; bestellungen: number };
type Customer = {
  kunde: string;
  segment: string;
  land: string;
  umsatz: number;
  bestellungen: number;
  zuletzt: string;
};

const SEGMENTS = ["", "Mittelstand", "Industrie", "Handel", "Behörde"];
const euro = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const label = (month: string) =>
  new Date(`${month}T00:00:00`).toLocaleDateString("de-DE", { month: "short" });

function sum<T>(rows: T[], pick: (row: T) => number) {
  return rows.reduce((total, row) => total + pick(row), 0);
}

function Delta({ now, before }: { now: number; before: number }) {
  const change = before ? ((now - before) / before) * 100 : 0;
  const Icon = change >= 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium ${
        change >= 0 ? "bg-up/10 text-up" : "bg-down/10 text-down"
      }`}
    >
      <Icon className="size-3" />
      {Math.abs(change).toLocaleString("de-DE", { maximumFractionDigits: 1 })} %
    </span>
  );
}

export default function Cockpit() {
  const sales = useData("umsatz");
  const customers = useData("kunden");
  const [segment, setSegment] = useFilter("segment");
  const [month, setMonth] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Customer | null>(null);

  const rows = sales.rows as Month[];
  const months = useMemo(() => [...new Set(rows.map((row) => row.monat))].sort(), [rows]);
  const totals = useMemo(
    () =>
      months.map((key) =>
        sum(
          rows.filter((row) => row.monat === key),
          (row) => row.umsatz,
        ),
      ),
    [months, rows],
  );
  const active = month && months.includes(month) ? month : (months.at(-2) ?? "");
  const index = months.indexOf(active);
  const peak = Math.max(1, ...totals);
  const current = rows.filter((row) => row.monat === active);
  const ranking = [...current].sort((a, b) => b.umsatz - a.umsatz);
  const list = (customers.rows as Customer[]).filter((row) =>
    row.kunde.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <main className="relative flex h-full overflow-hidden text-[13px]">
      <div className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-muted-foreground">
              Umsatz im{" "}
              {active &&
                new Date(`${active}T00:00:00`).toLocaleDateString("de-DE", {
                  month: "long",
                  year: "numeric",
                })}
            </p>
            <div className="mt-1 flex items-center gap-3">
              <AnimatedNumber
                value={Math.round(totals[index] ?? 0)}
                suffix=" €"
                className="text-4xl font-semibold tracking-tight"
              />
              <Delta now={totals[index] ?? 0} before={totals[index - 1] ?? 0} />
            </div>
          </div>
          <fieldset className="flex rounded-full bg-foreground/5 p-1" aria-label="Segment">
            {SEGMENTS.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={segment === name}
                onClick={() => setSegment(name)}
                className="relative rounded-full px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:text-foreground"
              >
                {segment === name && (
                  <motion.span
                    layoutId="segment"
                    className="absolute inset-0 rounded-full bg-card shadow-sm dark:bg-foreground/15"
                    transition={{ type: "spring", bounce: 0.18, duration: 0.45 }}
                  />
                )}
                <span className="relative">{name || "Alle"}</span>
              </button>
            ))}
          </fieldset>
        </header>

        <section className="flex h-52 shrink-0 items-end gap-1.5" aria-label="Monate">
          {months.map((key, i) => (
            <button
              key={key}
              type="button"
              data-month={key}
              aria-pressed={key === active}
              title={`${euro.format(totals[i])} €`}
              onClick={() => setMonth(key)}
              className="group flex h-full min-w-0 flex-1 flex-col justify-end gap-2"
            >
              <motion.span
                initial={{ height: 0 }}
                animate={{ height: `${(totals[i] / peak) * 100}%` }}
                transition={{ type: "spring", bounce: 0.15, duration: 0.7, delay: i * 0.015 }}
                className={`block w-full rounded-lg transition-colors ${
                  key === active ? "bg-primary" : "bg-foreground/10 group-hover:bg-foreground/20"
                }`}
              />
              <span
                className={`truncate text-[10px] ${key === active ? "font-semibold" : "text-muted-foreground"}`}
              >
                {label(key)}
              </span>
            </button>
          ))}
        </section>

        <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
          <section>
            <h2 className="mb-3 font-semibold">Kategorien</h2>
            <ul className="space-y-3">
              {ranking.map((row) => (
                <motion.li key={row.kategorie} layout className="space-y-1.5">
                  <div className="flex justify-between">
                    <span>{row.kategorie}</span>
                    <span className="font-medium">{euro.format(row.umsatz)} €</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-foreground/5">
                    <motion.div
                      className="h-full rounded-full bg-primary"
                      animate={{ width: `${(row.umsatz / (ranking[0]?.umsatz || 1)) * 100}%` }}
                    />
                  </div>
                </motion.li>
              ))}
            </ul>
          </section>
          <section className="min-w-0">
            <h2 className="mb-3 font-semibold">Verlauf nach Kategorie</h2>
            <Chart
              type="area"
              data={rows}
              x="monat"
              y="umsatz"
              series="kategorie"
              height={230}
              options={{ unit: "€" }}
            />
          </section>
        </div>

        <section>
          <div className="mb-2 flex items-center justify-between gap-4">
            <h2 className="font-semibold">Kunden</h2>
            <label className="flex items-center gap-2 rounded-full bg-foreground/5 px-3 py-1.5">
              <Search className="size-3.5 text-muted-foreground" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Suchen"
                className="w-36 bg-transparent text-xs outline-none"
              />
            </label>
          </div>
          <ul>
            {list.slice(0, 12).map((row) => (
              <li key={row.kunde}>
                <button
                  type="button"
                  onClick={() => setOpen(row)}
                  className="grid w-full grid-cols-[1fr_7rem_5rem_7rem] items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-foreground/5"
                >
                  <span className="font-medium">{row.kunde}</span>
                  <span className="text-muted-foreground">{row.segment}</span>
                  <span className="text-muted-foreground">{row.land}</span>
                  <span className="text-right font-medium">{euro.format(row.umsatz)} €</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <AnimatePresence>
        {open && (
          <motion.aside
            key="detail"
            aria-label="Kundendetails"
            initial={{ x: 360, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 360, opacity: 0 }}
            transition={{ type: "spring", bounce: 0.1, duration: 0.45 }}
            className="absolute inset-y-3 right-3 w-80 rounded-3xl bg-card p-6 shadow-2xl shadow-black/15"
          >
            <button
              type="button"
              aria-label="Schließen"
              onClick={() => setOpen(null)}
              className="absolute top-4 right-4 rounded-full p-1.5 hover:bg-foreground/5"
            >
              <X className="size-4" />
            </button>
            <p className="text-xs text-muted-foreground">
              {open.segment} · {open.land}
            </p>
            <h3 className="mt-1 text-xl font-semibold tracking-tight">{open.kunde}</h3>
            <dl className="mt-6 grid grid-cols-2 gap-4">
              <div>
                <dt className="text-xs text-muted-foreground">Umsatz</dt>
                <dd className="mt-0.5 text-lg font-semibold">{euro.format(open.umsatz)} €</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Bestellungen</dt>
                <dd className="mt-0.5 text-lg font-semibold">{open.bestellungen}</dd>
              </div>
            </dl>
            <Chart
              type="bars"
              data={list.slice(0, 6)}
              x="kunde"
              y="umsatz"
              height={220}
              className="mt-6"
              options={{ unit: "€" }}
            />
          </motion.aside>
        )}
      </AnimatePresence>
    </main>
  );
}
