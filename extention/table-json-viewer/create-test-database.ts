import { Database } from "bun:sqlite";
import { mkdir, open, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export async function createTestDatabase(output: string) {
  const path = resolve(output);
  const sql = await readFile(new URL("./MESSAGE_ITEMS.sql", import.meta.url), "utf8");
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, "wx");
  await file.close();
  const db = new Database(":memory:");
  try {
    db.query("ATTACH DATABASE ? AS APPDATA").run(path);
    db.transaction(() => {
      db.run(`CREATE TABLE APPDATA.MESSAGE_ITEMS (
        REF INTEGER PRIMARY KEY,
        DOCUMENT_ID INTEGER NOT NULL,
        POSITION_NO INTEGER NOT NULL,
        LEVEL INTEGER NOT NULL,
        IS_OBJECT TEXT,
        NODE_NAME TEXT NOT NULL,
        NODE_VALUE TEXT,
        NODE_ATTR TEXT,
        NODE_CONTENT TEXT
      )`);
      db.run("CREATE INDEX APPDATA.MESSAGE_ITEMS_DOCUMENT ON MESSAGE_ITEMS (DOCUMENT_ID, POSITION_NO)");
      db.exec(sql);
    })();
    const result = db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM APPDATA.MESSAGE_ITEMS")
      .get();
    return { path, rows: result?.count ?? 0 };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const result = await createTestDatabase(
    process.argv[2] ?? "test-artifacts/table-json-viewer.sqlite",
  );
  console.log(
    `${result.path}\n${result.rows} Zeilen · Tabelle MESSAGE_ITEMS · Filter DOCUMENT_ID = 8292`,
  );
}
