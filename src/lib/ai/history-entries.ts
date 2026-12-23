import type { AiSession } from "./store";

export type AiHistoryEntry = Pick<AiSession, "id" | "title" | "icon" | "failed">;

let entries: AiHistoryEntry[] = [];

export function selectAiHistory({ sessions }: { sessions: AiSession[] }): AiHistoryEntry[] {
  const next = sessions
    .filter((session) => !session.deleted)
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const unchanged =
    next.length === entries.length &&
    next.every(
      ({ id, title, icon, failed }, index) =>
        id === entries[index].id &&
        title === entries[index].title &&
        icon === entries[index].icon &&
        failed === entries[index].failed,
    );
  if (!unchanged)
    entries = next.map(({ id, title, icon, failed }) => ({ id, title, icon, failed }));
  return entries;
}
