import { describe, expect, test } from "bun:test";
import { convexConnectionString } from "../src/features/baas/convex-studio/data/convex-data-utils";
import { validatorTemplate } from "../src/features/baas/convex-studio/functions/convex-validator";

describe("convex studio utils", () => {
  test("deployments map to a convex connection string", () => {
    const base = {
      profileId: "team a",
      projectId: 7,
      deploymentName: "happy/cat",
      title: "x",
      url: null,
    };
    expect(convexConnectionString({ ...base, selfHosted: false })).toBe(
      "convex://team%20a/7/happy%2Fcat",
    );
    expect(convexConnectionString({ ...base, selfHosted: true })).toBe(
      "convex://team%20a/0/happy%2Fcat",
    );
  });

  test("templates use Convex JSON for int64 and bytes", () => {
    expect(
      validatorTemplate({
        type: "object",
        value: {
          count: { fieldType: { type: "int64" } },
          raw: { fieldType: { type: "bytes" } },
          ratio: { fieldType: { type: "float64" } },
        },
      }),
    ).toEqual({ count: { $integer: "AAAAAAAAAAA=" }, raw: { $bytes: "" }, ratio: 0 });
  });
});
