import { afterEach, expect, test } from "bun:test";
import { runFetch } from "../src/lib/extensions/fetch";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function serve(response: () => Response) {
  globalThis.fetch = (async () => response()) as unknown as typeof fetch;
}

test("an oversized streamed body is rejected after about 1 MiB, not after buffering it all", async () => {
  const chunk = new Uint8Array(64 * 1024).fill(97);
  let pulled = 0;
  serve(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulled >= 256 * 1024 * 1024) return controller.close();
            pulled += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }),
      ),
  );
  const start = performance.now();
  const error = await runFetch("https://example.test/big", {}).catch((caught) => caught);
  const elapsedMs = performance.now() - start;
  expect(error).toMatchObject({ code: "ProtocolError" });
  expect(pulled).toBeLessThanOrEqual(1024 * 1024 + 2 * chunk.byteLength);
  expect(elapsedMs).toBeLessThan(500);
});

test("a declared oversized body is rejected before reading", async () => {
  let pulled = 0;
  serve(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulled === 64) return controller.close();
            pulled++;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
        }),
        { headers: { "content-length": String(2 * 1024 * 1024) } },
      ),
  );
  await expect(runFetch("https://example.test/declared", {})).rejects.toMatchObject({
    code: "ProtocolError",
  });
  expect(pulled).toBeLessThanOrEqual(1);
});

test("error statuses, empty bodies and UTF-8 text still reach the extension", async () => {
  serve(() => new Response("kaputt ä", { status: 500, headers: { "x-id": "1" } }));
  expect(await runFetch("https://example.test/fail", {})).toEqual({
    status: 500,
    headers: { "x-id": "1" },
    body: "kaputt ä",
  });
  serve(() => new Response(null, { status: 204 }));
  expect((await runFetch("https://example.test/empty", {})).body).toBe("");
});
