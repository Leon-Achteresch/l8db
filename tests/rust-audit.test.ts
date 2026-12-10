import { describe, expect, test } from "bun:test";
import { addedLines, newFindings } from "../scripts/rust-audit";

const diff = `diff --git a/src-tauri/src/a.rs b/src-tauri/src/a.rs
--- a/src-tauri/src/a.rs
+++ b/src-tauri/src/a.rs
@@ -3 +3 @@
-old
+new
@@ -10,0 +11,2 @@
+one
+two
@@ -20,2 +22,0 @@
-gone
-gone
diff --git a/src-tauri/src/b.rs b/src-tauri/src/b.rs
--- a/src-tauri/src/b.rs
+++ /dev/null
@@ -1,2 +0,0 @@
-x
-y
`;

const finding = (file: string, line: number) => ({
  file,
  line,
  rule: "PROD_UNWRAP",
  severity: "error",
  message: "",
});

describe("rust audit", () => {
  test("collects only added lines per file", () => {
    const added = addedLines(diff);
    expect([...(added.get("src-tauri/src/a.rs") ?? [])]).toEqual([3, 11, 12]);
    expect(added.has("src-tauri/src/b.rs")).toBe(false);
  });

  test("keeps findings on added lines and in untracked files", () => {
    const found = newFindings(
      [
        finding("src/a.rs", 3),
        finding("src/a.rs", 4),
        finding("src/a.rs", 12),
        finding("src/c.rs", 99),
      ],
      addedLines(diff),
      new Set(["src-tauri/src/c.rs"]),
      "src-tauri",
    );
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/a.rs:3",
      "src/a.rs:12",
      "src/c.rs:99",
    ]);
  });
});
