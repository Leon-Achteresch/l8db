import { expect, test } from "bun:test";

test("Daueranzeigen pulsieren nur begrenzt oft, weil ein einzelner Punkt sonst 10 % CPU kostet", async () => {
  const css = await Bun.file("src/index.css").text();
  for (const name of ["ping", "bounce", "seasonal-twinkle"]) {
    const value = css.match(new RegExp(`--animate-${name}:([^;]+);`))?.[1];
    expect(value).toBeDefined();
    expect(value).not.toContain("infinite");
  }
});
