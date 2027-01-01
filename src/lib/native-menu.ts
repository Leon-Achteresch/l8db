import {
  type HotkeyChord as Hotkey,
  KEY_DISPLAY_SYMBOLS,
  MAC_MODIFIER_SYMBOLS,
  parseHotkey,
} from "@tanstack/react-hotkeys";

const SYMBOLS = new Map<string, string>([
  ...Object.entries(KEY_DISPLAY_SYMBOLS).map(([key, symbol]) => [symbol, key] as const),
  ...Object.entries(MAC_MODIFIER_SYMBOLS).map(([key, symbol]) => [symbol, `${key}+`] as const),
]);

export const chordFromHint = (hint: string): string =>
  Array.from(hint.replace(/\s/g, ""), (char) => SYMBOLS.get(char) ?? char).join("");

export function nativeKey(chord: string): string | undefined {
  const { ctrl, alt, shift, meta, key } = parseHotkey(chord as Hotkey, "mac");
  if (!key || !(ctrl || alt || meta || /^F\d+$/.test(key))) return undefined;
  return [ctrl && "Ctrl", alt && "Alt", shift && "Shift", meta && "Cmd", key]
    .filter(Boolean)
    .join("+");
}

let disarm = () => {};

export function repairNextPointerDown(): void {
  disarm();
  let delivered = false;
  const onPointerDown = () => {
    delivered = true;
  };
  const onMouseDown = (event: MouseEvent) => {
    disarm();
    if (delivered) return;
    const { button, clientX, clientY, screenX, screenY } = event;
    const { altKey, ctrlKey, metaKey, shiftKey } = event;
    const accepted = event.target?.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button,
        buttons: button === 2 ? 2 : 1,
        clientX,
        clientY,
        screenX,
        screenY,
        altKey,
        ctrlKey,
        metaKey,
        shiftKey,
      }),
    );
    if (accepted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("mousedown", onMouseDown, true);
  disarm = () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("mousedown", onMouseDown, true);
  };
}
