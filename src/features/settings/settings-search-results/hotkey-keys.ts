const KEY_NAMES: Record<string, string> = {
  "⌘": "mod",
  "⌃": "mod",
  cmd: "mod",
  command: "mod",
  ctrl: "mod",
  control: "mod",
  strg: "mod",
  meta: "mod",
  "⇧": "shift",
  umschalt: "shift",
  "⌥": "alt",
  option: "alt",
  opt: "alt",
  "↵": "enter",
  return: "enter",
  "⌫": "backspace",
  "␣": "space",
  leertaste: "space",
  esc: "escape",
  "↑": "arrowup",
  up: "arrowup",
  "↓": "arrowdown",
  down: "arrowdown",
  "←": "arrowleft",
  left: "arrowleft",
  "→": "arrowright",
  right: "arrowright",
};
const MODIFIERS = new Set(["mod", "shift", "alt"]);
const FUNCTION_KEY = /^f([1-9]|1\d|2[0-4])$/;

export function parseKeys(text: string): Set<string> | null {
  const keys = new Set(
    text
      .toLowerCase()
      .replace(/[⌘⌃⇧⌥↵⌫␣↑↓←→]/g, " $& ")
      .split(/[\s+]+/)
      .filter(Boolean)
      .map((part) => KEY_NAMES[part] ?? part),
  );
  const plain = [...keys].filter((key) => !MODIFIERS.has(key));
  if (plain.length !== 1) return null;
  return keys.size > 1 || FUNCTION_KEY.test(plain[0]) ? keys : null;
}

export function matchesKeys(wanted: ReadonlySet<string>, bound: ReadonlySet<string>) {
  return [...wanted].every((key) => bound.has(key));
}
