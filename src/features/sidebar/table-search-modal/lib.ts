import type { Condition } from "./types";

export function createId(): string {
  return crypto.randomUUID();
}

export function emptyCondition(column = ""): Condition {
  return { id: createId(), column, operator: "eq", value: "" };
}
