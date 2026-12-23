import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { modelText } from "../src/lib/monaco/model-text";
import { foldSqlModel, lintPlsqlModel } from "../src/lib/monaco/sql-analysis-runner";

const lines = Array.from({ length: 50_000 }, (_, index) => `SELECT ${index} AS wert FROM dual;`);

function countingModel() {
  let version = 1;
  let reads = 0;
  return {
    getValue: () => {
      reads++;
      return lines.join("\n");
    },
    getVersionId: () => version,
    isDisposed: () => false,
    edit: () => {
      lines[version % lines.length] += " ";
      version++;
    },
    reads: () => reads,
  };
}

test("all consumers of one editor version share a single full-text copy", async () => {
  const model = countingModel();
  const first = modelText(model);
  const shared = await measureScenario(() => {
    for (let consumer = 0; consumer < 6; consumer++) expect(modelText(model)).toBe(first);
  }, 15);
  expect(model.reads()).toBe(1);
  for (let edit = 1; edit <= 20; edit++) {
    model.edit();
    for (let consumer = 0; consumer < 6; consumer++) modelText(model);
    expect(model.reads()).toBe(edit + 1);
  }
  expect(modelText(model)).toBe(modelText(model));
  expect(modelText(model)).not.toBe(first);
  await reportScenario("monaco-model-text", {
    characters: first.length,
    consumers: 6,
    edits: 20,
    fullTextReads: model.reads(),
    shared,
    budgets: { fullTextReadsPerVersion: 1, sharedP95Ms: 2 },
  });
  expect(shared.p95Ms).toBeLessThan(2);
});

test("lint and folding of the same version read the model once", async () => {
  const text = "BEGIN\n  NULL;\nEND;\n/\n".repeat(200);
  let reads = 0;
  const model = {
    getValue: () => {
      reads++;
      return text;
    },
    getVersionId: () => 1,
    isDisposed: () => false,
  };
  await lintPlsqlModel(model);
  await foldSqlModel(model, { isCancellationRequested: false });
  expect(reads).toBe(1);
});
