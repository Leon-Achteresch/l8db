export const SQL_TEMPLATE_LABELS = {
  select: "SELECT-Anweisung",
  insert: "INSERT-Vorlage",
  update: "UPDATE-Vorlage",
  columns: "Spaltenliste",
} as const;

export type SqlTemplate = keyof typeof SQL_TEMPLATE_LABELS;
