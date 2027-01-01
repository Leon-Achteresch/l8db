import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { Glob } from "bun";
import { parseSync } from "vite";

type Node = { type: string; [key: string]: unknown };

const SRC = resolve(import.meta.dir, "../src");
const PRIMITIVE = /^components\/(ui|motion|icons|seasonal|beui)\//;
const PORTAL = /(Dialog|DialogContent|MenuContent|PopoverContent|SelectContent|TooltipContent)$/;

function children(node: Node): Node[] {
  return Object.values(node)
    .flat()
    .filter((value): value is Node => typeof (value as Node | null)?.type === "string");
}

function* walk(node: Node, into: (node: Node) => boolean = () => true): Generator<Node> {
  if (!into(node)) return;
  yield node;
  for (const child of children(node)) yield* walk(child, into);
}

const nameOf = (node: unknown) => (node as { name?: string } | null)?.name ?? "";

const files = new Map<string, Node>();
function parse(path: string): Node {
  const known = files.get(path);
  if (known) return known;
  const { program, errors } = parseSync(path, readFileSync(path, "utf8"));
  expect(errors).toEqual([]);
  files.set(path, program as unknown as Node);
  return program as unknown as Node;
}

function resolveModule(from: string, source: string): string | null {
  if (!/^(@\/|\.)/.test(source)) return null;
  const base = source.startsWith("@/")
    ? resolve(SRC, source.slice(2))
    : resolve(dirname(from), source);
  return [`${base}.tsx`, `${base}/index.tsx`].find((path) => existsSync(path)) ?? null;
}

function mark(node: Node): string | undefined {
  if (node.type !== "JSXElement") return undefined;
  const { attributes } = node.openingElement as { attributes: Node[] };
  const found = attributes.find((attribute) => nameOf(attribute.name) === "data-startup");
  if (!found) return undefined;
  const value = found.value as Node;
  return value.type === "Literal" ? String(value.value) : "dynamic";
}

function isLeftOut(node: Node) {
  if (node.type !== "JSXElement") return false;
  const tag = nameOf((node.openingElement as Node).name);
  return PORTAL.test(tag) || ["off", "dynamic"].includes(mark(node) ?? "");
}

function componentsIn(path: string, start: Node, found: Set<string>, unknown: Set<string>) {
  const program = parse(path);
  const modules = new Map<string, string>();
  const locals = new Map<string, Node>();
  for (const node of walk(program)) {
    if (node.type === "ImportDeclaration")
      for (const { local } of node.specifiers as { local: Node }[])
        modules.set(nameOf(local), (node.source as { value: string }).value);
    if (node.type === "FunctionDeclaration") locals.set(nameOf(node.id), node);
    if (node.type !== "VariableDeclarator" || !node.init) continue;
    const lazy = [...walk(node.init as Node)].find((entry) => entry.type === "ImportExpression");
    if (lazy) modules.set(nameOf(node.id), (lazy.source as { value: string }).value);
    else locals.set(nameOf(node.id), node.init as Node);
  }
  const isUnknown = (tag: Node) => {
    const root = nameOf(tag.type === "JSXMemberExpression" ? tag.object : tag);
    const source = modules.get(root);
    if (tag.type !== "JSXMemberExpression" && !/^[A-Z]/.test(root)) return false;
    if (!source) return !locals.has(root);
    return /^(@\/|\.)/.test(source) && (root !== nameOf(tag) || !resolveModule(path, source));
  };
  const seen = new Set<Node>();
  const visit = (root: Node) => {
    if (seen.has(root)) return;
    seen.add(root);
    for (const node of walk(root, (entry) => !isLeftOut(entry))) {
      const name =
        node.type === "JSXOpeningElement"
          ? nameOf(node.name)
          : node.type === "Identifier"
            ? nameOf(node)
            : "";
      if (node.type === "JSXOpeningElement" && isUnknown(node.name as Node))
        unknown.add(relative(SRC, path).replaceAll("\\", "/"));
      const local = locals.get(name);
      if (local && [...walk(local)].some((entry) => entry.type === "JSXElement")) visit(local);
      const source = node.type === "JSXOpeningElement" && modules.get(name);
      const target = source && resolveModule(path, source);
      const file = target && relative(SRC, target).replaceAll("\\", "/");
      if (!file || PRIMITIVE.test(file) || found.has(file)) continue;
      found.add(file);
      componentsIn(target, parse(target), found, unknown);
    }
  };
  visit(start);
}

const marks: Record<string, string[]> = {};
const shown = new Set<string>();
const unknown = new Set<string>();
for (const file of [...new Glob("**/*.tsx").scanSync(SRC)]
  .map((entry) => entry.replaceAll("\\", "/"))
  .sort()) {
  const path = resolve(SRC, file);
  if (!readFileSync(path, "utf8").includes("data-startup")) continue;
  for (const node of walk(parse(path))) {
    const value = mark(node);
    if (value === undefined) continue;
    marks[file] = [...(marks[file] ?? []), value];
    if (value === "") componentsIn(path, node, shown, unknown);
  }
}

const MARKED: Record<string, string[]> = {
  "components/attention-dot.tsx": ["off"],
  "components/seasonal/holiday-accessory.tsx": ["off"],
  "components/seasonal/string-lights.tsx": ["off"],
  "components/seasonal/witch-hat.tsx": ["off"],
  "features/home/atlas/continue-rail.tsx": [""],
  "features/home/atlas/home-atlas.tsx": ["", ""],
  "features/home/atlas/trail-list.tsx": ["off"],
  "features/home/connected-dashboard.tsx": ["box"],
  "features/home/connected-dashboard/home-actions.tsx": [""],
  "features/home/connected-dashboard/home-identity.tsx": [""],
  "features/home/connected-dashboard/recent-queries.tsx": ["box", ""],
  "features/home/inventory-line.tsx": [""],
  "features/shell/app-frame.tsx": ["box", "box"],
  "features/shell/app-header.tsx": [""],
  "features/shell/app-layout.tsx": ["box"],
  "features/shell/app-nav-rail.tsx": [""],
  "features/shell/dynamic-island.tsx": ["dynamic"],
  "features/shell/workspace-layout.tsx": [""],
  "features/sidebar/app-sidebar-panel.tsx": ["", "", "", ""],
  "features/sidebar/app-sidebar-panel/sidebar-footer-actions.tsx": [""],
  "features/sidebar/sidebar-query-error.tsx": ["off"],
};

const SHOWN = [
  "components/attention-dot.tsx",
  "components/connection-status-indicator.tsx",
  "components/elapsed.tsx",
  "components/feature-empty-state/feature-empty-state-clip.tsx",
  "components/feature-empty-state/feature-empty-state.tsx",
  "components/icon-button.tsx",
  "components/icon-menu.tsx",
  "components/illustration.tsx",
  "components/new-badge.tsx",
  "components/provider-logo.tsx",
  "components/provider-logo/thesvg-icon.tsx",
  "components/sidebar-search-input.tsx",
  "features/automation/ai-flash.tsx",
  "features/connections/disconnect-button.tsx",
  "features/discovery/video-tooltips/feature-clip.tsx",
  "features/home/atlas/atlas-map.tsx",
  "features/home/atlas/atlas-tile.tsx",
  "features/home/atlas/schema-pills.tsx",
  "features/home/atlas/search-pill.tsx",
  "features/home/atlas/trail-list.tsx",
  "features/object-admin/object-rename-input.tsx",
  "features/query/saved-query-origin-label.tsx",
  "features/shell/app-header-navigation.tsx",
  "features/shell/app-header-search.tsx",
  "features/shell/app-header-search/palette-clip-preview.tsx",
  "features/shell/app-header-search/search-palette.tsx",
  "features/shell/app-header-window-title.tsx",
  "features/shell/dynamic-island.tsx",
  "features/shell/environment-badge.tsx",
  "features/shell/proxy-user-switch.tsx",
  "features/shell/read-only-badge.tsx",
  "features/shell/table-tabs-sortable-tab.tsx",
  "features/shell/table-tabs.tsx",
  "features/shell/table-tabs/hidden-tabs-menu.tsx",
  "features/shell/table-tabs/shared-tab-link-hotkey.tsx",
  "features/shell/table-tabs/split-group-tab.tsx",
  "features/shell/table-tabs/split-groups-menu.tsx",
  "features/shell/table-tabs/tab-runtime.tsx",
  "features/shell/table-tabs/tab-status-markers.tsx",
  "features/shell/temporary-connection-badge.tsx",
  "features/shell/window-controls.tsx",
  "features/sidebar/app-sidebar-panel/bucket-retention-label.tsx",
  "features/sidebar/app-sidebar-panel/column-row.tsx",
  "features/sidebar/app-sidebar-panel/entity-columns.tsx",
  "features/sidebar/app-sidebar-panel/entity-expand-button.tsx",
  "features/sidebar/app-sidebar-panel/entity-matching-columns.tsx",
  "features/sidebar/app-sidebar-panel/entity-star-button.tsx",
  "features/sidebar/app-sidebar-panel/saved-queries-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-connection-picker-panel.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-connection-picker.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-connection-trigger.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-entity-button.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-entity-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-entity-results.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-extension-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-function-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-matview-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-pick-results.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-principal-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-role-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-scope-selects.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-sequence-list.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-tab-content.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-tree-folder.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-tree.tsx",
  "features/sidebar/compile-invalid-button.tsx",
  "features/sidebar/invalid-marker.tsx",
  "features/sidebar/sidebar-measured-window.tsx",
  "features/sidebar/sidebar-object-select.tsx",
  "features/sidebar/sidebar-object-tabs.tsx",
  "features/sidebar/sidebar-package-list.tsx",
  "features/sidebar/sidebar-package-list/package-matching-members.tsx",
  "features/sidebar/sidebar-package-list/package-node.tsx",
  "features/sidebar/sidebar-package-list/part-node.tsx",
  "features/sidebar/sidebar-procedure-list.tsx",
  "features/sidebar/sidebar-query-error.tsx",
  "features/sidebar/sidebar-synonym-list.tsx",
  "features/sidebar/sidebar-window.tsx",
  "features/storage/sidebar-bucket-list.tsx",
  "features/workbench/investigations-button.tsx",
  "features/workbench/investigations-dialog-button.tsx",
];

const UNKNOWN = [
  "components/feature-empty-state/feature-empty-state.tsx",
  "features/shell/table-tabs-sortable-tab.tsx",
  "features/sidebar/app-sidebar-panel.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-footer-actions.tsx",
  "features/sidebar/app-sidebar-panel/sidebar-tree-folder.tsx",
  "features/sidebar/sidebar-object-tabs.tsx",
];

const HINT =
  'Das Startbild landet auf der Platte. Erlaubt sind nur Namen aus l8db.snapshot und den Tabs, sonst data-startup="off" setzen. Erst danach hier eintragen.';

test("only these places are marked for the saved start view", () => {
  expect(marks, HINT).toEqual(MARKED);
});

test("only these components appear inside the marked places", () => {
  expect([...shown].sort(), HINT).toEqual(SHOWN);
});

test("only here the marked places show something this test cannot follow", () => {
  expect([...unknown].sort(), HINT).toEqual(UNKNOWN);
});
