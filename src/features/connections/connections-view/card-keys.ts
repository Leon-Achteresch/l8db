import type { KeyboardEvent } from "react";
import { type AtlasDirection, nextAtlasTile } from "@/features/home/atlas/atlas-layout";
import { ignoresList, stepIndex, typedMatch } from "@/lib/keyboard-nav";

const MAX_FRAMES = 30;

const cardsIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-card]")];

function focusCard(root: HTMLElement, index: number, frames = MAX_FRAMES) {
  const card = cardsIn(root)[index];
  if (!card) return;
  card.scrollIntoView({ block: "nearest" });
  if (card.tabIndex < 0 && card.matches("article")) card.focus({ preventScroll: true });
  else if (frames > 0) requestAnimationFrame(() => focusCard(root, index, frames - 1));
}

export function cardGridKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (ignoresList(event)) return;
  const root = event.currentTarget;
  const cards = cardsIn(root);
  const current = cards.indexOf(event.target as HTMLElement);
  if (current < 0) return;
  const next = event.key.startsWith("Arrow")
    ? nextAtlasTile(
        cards.map((card) => {
          const { x, y, width, height } = card.getBoundingClientRect();
          return { x, y, w: width, h: height };
        }),
        current,
        event.key as AtlasDirection,
      )
    : (stepIndex(current, cards.length, event.key, "vertical") ??
      typedMatch(
        event,
        cards.map((card) => card.dataset.card ?? ""),
        current,
      ));
  if (next === null) return;
  event.preventDefault();
  focusCard(root, next);
}
