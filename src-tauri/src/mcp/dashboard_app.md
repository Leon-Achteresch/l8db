App blocks (type app): you write the interface, l8db runs it sandboxed inside the dashboard with live, read-only data. Use it for anything the chart types cannot do: cockpits, master-detail, drill-down, boards, timelines, custom SVG, animated stories, tools with search and tabs.

Spec: {"type": "app", "title": "Cockpit", "code": "...", "data": {"umsatz": {"sql": "SELECT ...", "dateColumn": "tag"}, "kunden": "SELECT ..."}}
- Alone on a page with w 12 the app fills the whole page (own scrolling); otherwise it sits in the grid like a chart (w, h; variant card adds a card).
- data: up to 12 named queries (sql or builder, optional connection). Aggregate in SQL, keep results under 5000 rows. {{variable}} works as in charts and re-runs the query when the filter changes. dateColumn makes the dashboard period apply.
- update_chart changes only what you send: edits [{"find": "...", "replace": "..."}] patches the code, data merges by name. get with chart=<id> returns the code.
- Saving renders the app once with its query results (sensitive columns redacted) and reports errors, visible text and overflow. Fix every ✗ before you finish.

React (preferred, TypeScript allowed): one file, export default the component. Available imports, nothing else, no network, no localStorage:
- react (all hooks), react-dom (createPortal)
- motion/react (motion, AnimatePresence, layout animations, springs)
- lucide-react (all icons)
- l8db:
  - useData(name) -> {rows, columns, loading, error, truncated}. rows are objects by column alias; columns whose values all look like numbers are numbers (for codes such as zip or version use String(v)), dates are "YYYY-MM-DD" or ISO strings, NULL is null. On filter changes loading is true while the old rows stay visible. rows is [] at first: always handle empty and loading.
  - useFilter(name) -> [value, setValue, {label, type, options, multiple}] reads and sets a dashboard variable ("" = no filter; multiple: value is a JSON array, pass an array). If the app uses setValue for every variable, l8db hides its own filter bar on that page.
  - usePeriod() -> [period, setPeriod]: null, "7d", "30d", "90d", "quarter", "year", "12m", "all" or "YYYY-MM-DD..YYYY-MM-DD"; applies to data with dateColumn.
  - usePage() -> [pageId, goToPage, pages]; useTheme() -> {dark}; openUrl("https://...") asks the user first.
  - <Chart type data x y series labels options height legend className/>: l8db's own charts. type = any chart type (area, line, column, bars, donut, sankey, heatmap, treemap, ...), data = rows, x = category column, y = column or [columns], series = column that splits series, labels = {column: "Label"}, options as in chart_types (unit, decimals, stacked, colors, thresholds, horizontal, ...), height default 240.
  - <AnimatedNumber value={1234} suffix=" €" className/> rolls to new values.
HTML instead: code starts with "<". Inline <style> and <script> work, CDN files do not load. Global l8db: l8db.onData(name, rows => ...), l8db.data(name), l8db.filter(name), l8db.setFilter(name, value), l8db.setPeriod(p), l8db.goToPage(id), l8db.onChange(state => ...).

Styling: Tailwind CSS v4 is built in, including arbitrary values, dark: and animate-in. Use the theme tokens so the page follows light/dark and the user's theme: bg-background, bg-card, bg-muted, text-foreground, text-muted-foreground, bg-primary, text-primary-foreground, border-border, chart-1..chart-8 (fill-chart-1, bg-chart-2), text-up / text-down for good/bad, rounded-lg..3xl. In style and SVG attributes the same tokens are var(--color-primary), var(--color-chart-1), ... Never hardcode white or black surfaces.

Design bar (make it look like a current product, not a report):
- One clear idea per page: a large headline figure or main visual first, details on demand. Do not rebuild a grid of equal cards.
- Few borders and boxes; structure with space, type size and weight, and quiet tints (bg-foreground/5). One accent color, gray for the rest, color only for meaning.
- Type: big number text-4xl to text-6xl font-semibold tracking-tight, body text-[13px], labels text-xs text-muted-foreground. Little text, in the user's language. Format numbers with Intl.NumberFormat("de-DE") or the user's locale.
- Real interaction: hover and pressed states, selection that updates everything, search, sortable lists, a detail panel sliding in (AnimatePresence), pill segmented controls with layoutId, keyboard focus, aria-labels.
- Motion with purpose: springs 0.3 to 0.6 s, bars growing in, shared layout; no endless animations (they cost battery).
- Fit: the root is h-full; scroll inside with overflow-y-auto; children of a flex column with a fixed height need shrink-0; use min-w-0 and truncate; check about 700 to 1600 px width.

Example:
import { motion } from "motion/react";
import { useState } from "react";
import { AnimatedNumber, Chart, useData } from "l8db";
export default function App() {
  const { rows, loading } = useData("umsatz");
  const [picked, setPicked] = useState<string | null>(null);
  const total = rows.filter((r) => !picked || r.region === picked).reduce((sum, r) => sum + r.umsatz, 0);
  const regions = [...new Set(rows.map((r) => r.region))];
  if (loading && !rows.length) return null;
  return (
    <main className="h-full overflow-y-auto p-8">
      <p className="text-xs font-medium text-muted-foreground">Umsatz {picked ?? "gesamt"}</p>
      <AnimatedNumber value={total} suffix=" €" className="text-5xl font-semibold tracking-tight" />
      <div className="mt-6 flex gap-1">
        {regions.map((region) => (
          <button key={region} type="button" onClick={() => setPicked(picked === region ? null : region)} className="relative rounded-full px-3 py-1.5 text-xs font-medium">
            {picked === region && <motion.span layoutId="pill" className="absolute inset-0 rounded-full bg-primary/15" />}
            <span className="relative">{region}</span>
          </button>
        ))}
      </div>
      <Chart type="area" data={rows} x="monat" y="umsatz" series="region" height={320} className="mt-8" options={{ unit: "€" }} />
    </main>
  );
}
