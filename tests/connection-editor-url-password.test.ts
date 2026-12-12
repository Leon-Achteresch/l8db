import { expect, mock, test } from "bun:test";

mock.module("@tauri-apps/api/core", () => ({
  invoke: async () => null,
  transformCallback: () => 1,
}));

const { createConnectionUrlActions } = await import(
  "../src/features/connections/connection-editor/connection-url-actions"
);
const { extractUrlPassword, scrubUrlPassword } = await import("../src/lib/secrets");

const postgres = {
  id: "postgres",
  kind: "postgres",
  file_based: false,
  capabilities: { ssl: false },
};
const oracle = { id: "oracle", kind: "oracle", file_based: false, capabilities: { ssl: false } };
const redis = { id: "redis", kind: "redis", file_based: false, capabilities: { ssl: false } };

function makeUrl(
  value: string,
  password: string,
  kind: "postgres" | "oracle" | "redis" = "postgres",
) {
  const info = { postgres, oracle, redis }[kind];
  return createConnectionUrlActions({
    mode: "string",
    value,
    kind,
    providers: [postgres, oracle, redis],
    info,
    password,
  } as unknown as Parameters<typeof createConnectionUrlActions>[0]).makeUrl();
}

test("the editor shows the URL without the password and restores it on save", () => {
  const pasted = "postgresql://app:s3cr%40t@db.example.com:5432/orders";
  const shown = scrubUrlPassword(pasted);
  expect(shown).not.toContain("s3cr");
  expect(extractUrlPassword(makeUrl(shown, extractUrlPassword(pasted) ?? ""))).toBe("s3cr@t");
});

test("a password still typed into the URL wins over the password field", () => {
  expect(extractUrlPassword(makeUrl("postgresql://app:neu@db.example.com/orders", "alt"))).toBe(
    "neu",
  );
});

test("an empty password field leaves the URL without a password", () => {
  expect(extractUrlPassword(makeUrl("postgresql://app@db.example.com/orders", ""))).toBeNull();
});

test("key-value strings get the password back in place of the placeholder", () => {
  const pasted = "User Id=SCOTT;Password=tiger;Data Source=db.example.com:1521/ORCL";
  const shown = scrubUrlPassword(pasted);
  expect(shown).not.toContain("tiger");
  expect(extractUrlPassword(makeUrl(shown, "tiger", "oracle"))).toBe("tiger");
});

test("a cleared password never sends the placeholder", () => {
  expect(() =>
    makeUrl(
      scrubUrlPassword("User Id=SCOTT;Password=tiger;Data Source=db.example.com:1521/ORCL"),
      "",
      "oracle",
    ),
  ).toThrow();
});

test("the password field also applies to URLs and key-value strings without one", () => {
  expect(extractUrlPassword(makeUrl("redis://db.example.com:6379/0", "pw", "redis"))).toBe("pw");
  expect(
    extractUrlPassword(
      makeUrl("User Id=SCOTT;Data Source=db.example.com:1521/ORCL", "pw", "oracle"),
    ),
  ).toBe("pw");
});
