import { pasteText } from "@/lib/clipboard";
import { onHotkeyAction } from "@/lib/hotkeys/actions";
import { behindModal } from "@/lib/open-layers";
import { hasSharedTabLink, useSharedTabRequest } from "@/lib/shared-tab-request";

const EDITABLE =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='grid'], [role='treegrid'], [data-grid-scroll], [data-tour='data-grid'], .cm-editor, .monaco-editor";
const KEY_PASTE_EDITABLE =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor, .cm-editor';
const PALETTE_INPUT = "[role='dialog'] input[role='combobox']";

function isElement(target: EventTarget | null): target is Element {
  return typeof (target as Element | null)?.closest === "function";
}

export function sharedTabPasteText(target: EventTarget | null, text: string): string | null {
  if (!hasSharedTabLink(text)) return null;
  const element = isElement(target) ? target : null;
  if (!element?.closest(EDITABLE)) return text;
  return element.matches(PALETTE_INPUT) && /^l8db:\/\/tab\/[A-Za-z0-9_-]+\/?$/i.test(text.trim())
    ? text
    : null;
}

function handlePaste(event: ClipboardEvent) {
  if (event.defaultPrevented) return;
  const text = sharedTabPasteText(event.target, event.clipboardData?.getData("text/plain") ?? "");
  if (text === null) return;
  event.preventDefault();
  if (isElement(event.target) && event.target.matches(PALETTE_INPUT))
    event.target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  void import("@/lib/shared-tab-open").then(({ openSharedTabLinkText }) =>
    openSharedTabLinkText(text),
  );
}

function handlePasteKeyDown(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== "v" || !(event.metaKey || event.ctrlKey)) return;
  if (event.altKey || event.shiftKey || useSharedTabRequest.getState().pending) return;
  if (behindModal()) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(KEY_PASTE_EDITABLE) || target?.closest('[role="dialog"]')) return;
  void pasteText()
    .then(async (text) => {
      if (!hasSharedTabLink(text)) return;
      const [{ parseSharedTabLink }, { requestSharedTab }] = await Promise.all([
        import("@/lib/shared-tabs"),
        import("@/lib/shared-tab-open"),
      ]);
      const shared = await parseSharedTabLink(text);
      if (shared) requestSharedTab(shared, "link");
    })
    .catch(() => undefined);
}

export function listenForSharedTabLinks(): () => void {
  document.addEventListener("paste", handlePaste);
  window.addEventListener("keydown", handlePasteKeyDown);
  const off = onHotkeyAction("tab.openLink", () => {
    void import("@/lib/shared-tab-open").then(({ openLinkFromClipboard }) =>
      openLinkFromClipboard(),
    );
  });
  return () => {
    document.removeEventListener("paste", handlePaste);
    window.removeEventListener("keydown", handlePasteKeyDown);
    off();
  };
}
