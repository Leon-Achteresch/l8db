export const DATABASES = [
  { id: "postgres", className: "size-6" },
  { id: "mysql", className: "size-6" },
  { id: "oracle", className: "h-6 w-13" },
  { id: "sqlite", className: "h-6 w-12 dark:invert dark:hue-rotate-180" },
  { id: "mssql", className: "size-6" },
  { id: "mongodb", className: "size-6" },
  { id: "duckdb", className: "size-5.5" },
  { id: "redis", className: "size-6" },
  { id: "snowflake", className: "size-5.5" },
  { id: "clickhouse", className: "size-5" },
] as const;

export const sideOf = (index: number) => (index % 2 ? 1 : -1);
export const rankOf = (index: number) => index >> 1;
