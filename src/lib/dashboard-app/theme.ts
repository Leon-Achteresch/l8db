import type { AppTheme } from "./protocol";

const VARIABLES = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
  "radius",
  "db-hue",
  "dash-accent",
  "dash-compare",
  "dash-compare-mark",
  "dash-grid",
  "dash-axis",
  "dash-track",
  "dash-up",
  "dash-down",
  "dash-other",
  ...Array.from({ length: 8 }, (_, index) => `dash-color-${index + 1}`),
];

export function readTheme(element: Element): AppTheme {
  const dark = document.documentElement.classList.contains("dark");
  const style = getComputedStyle(element);
  const values = VARIABLES.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])
    .filter(([, value]) => value)
    .map(([name, value]) => `--${name}:${value}`);
  return {
    dark,
    css: `:root{${[...values, `--app-font:${style.fontFamily}`, `color-scheme:${dark ? "dark" : "light"}`].join(";")}}`,
  };
}

export function watchTheme(element: Element, onChange: (theme: AppTheme) => void): () => void {
  let last = readTheme(element);
  let frame = 0;
  const check = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const next = readTheme(element);
      if (next.css === last.css && next.dark === last.dark) return;
      last = next;
      onChange(next);
    });
  };
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const surface = element.closest<HTMLElement>("[data-dashboard-design]");
  if (surface) {
    observer.observe(surface, { attributes: true, attributeFilter: ["style"] });
    const sheet = document.querySelector(
      `style[data-dashboard-style="${CSS.escape(surface.dataset.dashboardDesign ?? "")}"]`,
    );
    if (sheet) observer.observe(sheet, { childList: true, characterData: true, subtree: true });
  }
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
