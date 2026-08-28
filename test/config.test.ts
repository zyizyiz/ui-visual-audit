import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig, validateConfig } from "../src/config.ts";
import type { AuditConfig } from "../src/types.ts";

function baseConfig(): AuditConfig {
  return {
    reference: "reference.png",
    target: { name: "test", adapter: "generic", command: "capture", args: [] },
    compare: { mode: "tolerant", threshold: 0.001, pixelThreshold: 0.1, includeAA: false, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  };
}

test("rejects thresholds outside the valid range", () => {
  assert.throws(
    () =>
      validateConfig({
        ...baseConfig(),
        compare: { ...baseConfig().compare, threshold: 1.1 },
      }),
    /threshold/,
  );
});

test("rejects a missing reference value", () => {
  assert.throws(() => validateConfig({ ...baseConfig(), reference: "" }), /reference/);
});

test("rejects an unknown adapter", () => {
  assert.throws(
    () =>
      validateConfig({
        ...baseConfig(),
        target: { name: "t", adapter: "unknown-adapter" as never },
      }),
    /unsupported adapter/,
  );
});

test("rejects a generic adapter without a command", () => {
  assert.throws(
    () => validateConfig({ ...baseConfig(), target: { name: "t", adapter: "generic" } }),
    /generic adapter/,
  );
});

test("rejects malformed masks", () => {
  assert.throws(
    () =>
      validateConfig({
        ...baseConfig(),
        compare: {
          ...baseConfig().compare,
          masks: [{ x: 0, y: 0, width: 0, height: 10 }],
        },
      }),
    /mask/,
  );
});

test("rejects non-positive maxIterations", () => {
  assert.throws(() => validateConfig({ ...baseConfig(), maxIterations: 0 }), /maxIterations/);
});

test("accepts a valid generic configuration", () => {
  assert.doesNotThrow(() => validateConfig(baseConfig()));
});

test("defaults an omitted compare block to strict zero-tolerance comparison", () => {
  assert.deepEqual(normalizeConfig({ compare: {} }).compare, {
    mode: "strict",
    threshold: 0,
    pixelThreshold: 0,
    includeAA: true,
    masks: [],
    regionsOfInterest: undefined,
  });
});

test("rejects strict comparison settings that permit differences", () => {
  assert.throws(
    () => validateConfig({
      ...baseConfig(),
      compare: { ...baseConfig().compare, mode: "strict", threshold: 0.001 },
    }),
    /strict comparison/,
  );
});

test("accepts capture timeouts and rejects invalid timeout values", () => {
  assert.doesNotThrow(() => validateConfig({
    ...baseConfig(),
    target: { ...baseConfig().target, timeoutMs: 1_000 },
  }));
  assert.throws(
    () => validateConfig({
      ...baseConfig(),
      target: { ...baseConfig().target, timeoutMs: 0 },
    }),
    /timeoutMs/,
  );
});

test("accepts a valid screens configuration", () => {
  assert.doesNotThrow(() =>
    validateConfig({
      ...baseConfig(),
      screens: [
        { name: "home", reference: "design/home.png", navigate: [{ type: "tap", x: 0, y: 0 }] },
        {
          name: "profile",
          reference: "design/profile.png",
          regionsOfInterest: [{ x: 0, y: 0, width: 10, height: 10 }],
          masks: [{ x: 0, y: 0, width: 2, height: 2 }],
        },
      ],
    }),
  );
});

test("rejects malformed navigation steps", () => {
  assert.throws(
    () =>
      validateConfig({
        ...baseConfig(),
        screens: [{ name: "home", reference: "design/home.png", navigate: [{ type: "tap" } as never] }],
      }),
    /navigate\[0\] tap requires finite x\/y/,
  );
});

test("rejects malformed regions of interest", () => {
  assert.throws(
    () =>
      validateConfig({
        ...baseConfig(),
        compare: { ...baseConfig().compare, regionsOfInterest: [{ x: 0, y: 0, width: 0, height: 10 }] },
      }),
    /regionsOfInterest\[0\] width\/height must be positive/,
  );
});

test("rejects a screens array that is empty", () => {
  assert.throws(
    () => validateConfig({ ...baseConfig(), screens: [] }),
    /non-empty array/,
  );
});
