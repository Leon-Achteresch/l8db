const HOTKEY_ACTION_EVENT = "l8db:hotkey";

interface Registration {
  id: string;
  possible: () => boolean;
}

const registrations = new Set<Registration>();
const watchers = new Set<() => void>();
const always = () => true;
const changed = () => {
  for (const watcher of watchers) watcher();
};

export function emitHotkeyAction(id: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(HOTKEY_ACTION_EVENT, { detail: id }));
}

export function onHotkeyAction(
  id: string,
  handler: () => void,
  possible: () => boolean = always,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const listener = (event: Event) => {
    if ((event as CustomEvent<string>).detail === id) handler();
  };
  const registration = { id, possible };
  window.addEventListener(HOTKEY_ACTION_EVENT, listener);
  registrations.add(registration);
  changed();
  return () => {
    window.removeEventListener(HOTKEY_ACTION_EVENT, listener);
    registrations.delete(registration);
    changed();
  };
}

export function hotkeyActions(): { registered: Set<string>; possible: Set<string> } {
  const registered = new Set<string>();
  const possible = new Set<string>();
  for (const entry of registrations) {
    registered.add(entry.id);
    if (!possible.has(entry.id) && entry.possible()) possible.add(entry.id);
  }
  return { registered, possible };
}

export function watchHotkeyActions(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
