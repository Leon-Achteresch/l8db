import { expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import { createBufferedJsonStorage } from "../src/lib/buffered-storage";

const TYPING_MS = 1200;
const DELAY_MS = 20;

async function type(costMs: number) {
  const values = new Map<string, string>();
  let writes = 0;
  const storage = createBufferedJsonStorage<{ sql: string }>(
    () => ({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        writes++;
        values.set(key, value);
      },
      removeItem: (key) => void values.delete(key),
    }),
    DELAY_MS,
  );
  let latest = "";
  const started = performance.now();
  for (let index = 0; performance.now() - started < TYPING_MS; index++) {
    latest = `SELECT ${index}`;
    const sql = latest;
    storage.setItem("tabs", {
      state: {
        sql,
        toJSON() {
          const until = performance.now() + costMs;
          while (performance.now() < until);
          return { sql };
        },
      } as { sql: string },
    });
    await Bun.sleep(5);
  }
  const during = writes;
  storage.dispose();
  expect(JSON.parse(values.get("tabs") ?? "{}").state.sql).toBe(latest);
  return during;
}

test("expensive tab states are written less often while typing and never lost on close", async () => {
  const [cheap, expensive] = [await type(0), await type(10)];
  const busyShare = (expensive * 10) / TYPING_MS;
  await reportScenario("buffered-storage-backoff", {
    typingMs: TYPING_MS,
    delayMs: DELAY_MS,
    cheapWrites: cheap,
    expensiveWrites: expensive,
    busyShare,
    limits: { busyShare: 0.08 },
  });
  expect(cheap).toBeGreaterThan(20);
  expect(expensive).toBeGreaterThanOrEqual(2);
  expect(busyShare).toBeLessThanOrEqual(0.08);
});
