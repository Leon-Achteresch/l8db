const MODAL = ':is([aria-modal="true"], [data-modal]):not([data-state="closed"])';

let known: { modal: Element | null } | undefined;

export function openModal(): Element | null {
  if (known) return known.modal;
  const open = [...document.querySelectorAll(MODAL)].filter((layer) => !layer.closest("[inert]"));
  known = { modal: open.at(-1) ?? null };
  queueMicrotask(() => {
    known = undefined;
  });
  return known.modal;
}

export function behindModal(element?: Element | null): boolean {
  const modal = openModal();
  return modal !== null && !(element && modal.contains(element));
}

export const inFront = () => !behindModal();

const WHOLE_WINDOW = /^(view\.zoom|window\.new$)/;

export const isLive = (command: string) => WHOLE_WINDOW.test(command) || inFront();
