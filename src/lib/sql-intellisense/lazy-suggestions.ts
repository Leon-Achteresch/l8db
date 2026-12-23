import type { ColumnInfo, DatabaseKind, TableInfo } from "@/lib/db";
import { quoteIdent } from "./hover";
import { searchMask } from "./search-mask";
import type { Suggestion } from "./types";

const LISTED_TABLES = 40;

export class ColumnGroupSuggestion implements Suggestion {
  readonly letters: number;
  readonly starts: number;
  private readonly first: ColumnInfo;
  private rest: ColumnInfo[] | null = null;
  private readonly dialect: DatabaseKind | undefined;

  constructor(first: ColumnInfo, dialect: DatabaseKind | undefined) {
    const mask = searchMask(first.name);
    this.letters = mask.letters;
    this.starts = mask.starts;
    this.first = first;
    this.dialect = dialect;
  }

  static of(columns: ColumnInfo[], dialect: DatabaseKind | undefined): ColumnGroupSuggestion {
    const group = new ColumnGroupSuggestion(columns[0], dialect);
    for (let i = 1; i < columns.length; i++) group.add(columns[i]);
    return group;
  }

  add(column: ColumnInfo): void {
    if (this.rest) this.rest.push(column);
    else this.rest = [column];
  }

  get columns(): ColumnInfo[] {
    return this.rest ? [this.first, ...this.rest] : [this.first];
  }

  get label(): string {
    return this.first.name;
  }

  get kind(): "column" {
    return "column";
  }

  get detail(): string {
    const { first, rest } = this;
    if (!rest) return `${first.data_type} · ${first.schema}.${first.table}`;
    const types = new Set([first.data_type]);
    for (const column of rest) types.add(column.data_type);
    return `${[...types].join(" | ")} · ${rest.length + 1} Tabellen`;
  }

  get documentation(): string | undefined {
    if (!this.rest) return undefined;
    const listed = [this.first, ...this.rest.slice(0, LISTED_TABLES - 1)].map(
      (column) => `${column.schema}.${column.table}`,
    );
    const remaining = this.rest.length + 1 - listed.length;
    return remaining > 0 ? `${listed.join("\n")}\n… ${remaining} weitere` : listed.join("\n");
  }

  get insertText(): string {
    return quoteIdent(this.first.name, this.dialect);
  }

  get sortText(): string {
    return `3_${this.first.name}`;
  }

  get afterDot(): boolean {
    return false;
  }
}

export type RelationPlacement = "table" | "qualified" | "general" | "dot";

const RELATION_SORT = { table: 2, general: 1, dot: 0 } as const;

export class RelationSuggestion implements Suggestion {
  readonly letters: number;
  readonly starts: number;
  readonly label: string;
  readonly kind: "table" | "view";
  private readonly table: TableInfo;
  private readonly placement: RelationPlacement;
  private readonly dialect: DatabaseKind | undefined;

  constructor(
    table: TableInfo,
    kind: "table" | "view",
    placement: RelationPlacement,
    dialect: DatabaseKind | undefined,
  ) {
    this.label = placement === "qualified" ? `${table.schema}.${table.name}` : table.name;
    const mask = searchMask(this.label);
    this.letters = mask.letters;
    this.starts = mask.starts;
    this.kind = kind;
    this.table = table;
    this.placement = placement;
    this.dialect = dialect;
  }

  get detail(): string {
    return this.placement === "qualified" ? this.kind : `${this.kind} · ${this.table.schema}`;
  }

  get insertText(): string {
    const name = quoteIdent(this.table.name, this.dialect);
    return this.placement === "qualified"
      ? `${quoteIdent(this.table.schema, this.dialect)}.${name}`
      : name;
  }

  get sortText(): string {
    const { schema, name } = this.table;
    return this.placement === "qualified"
      ? `1_${schema}_${name}`
      : `${RELATION_SORT[this.placement]}_${name}`;
  }

  get afterDot(): boolean {
    return this.placement === "dot";
  }
}
