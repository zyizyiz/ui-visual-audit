import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { comparePngs } from "../src/compare.ts";

type RGBA = [number, number, number, number];

const WHITE: RGBA = [255, 255, 255, 255];
const RED: RGBA = [255, 0, 0, 255];

function pngFromPixels(width: number, height: number, pixels: RGBA[]): Buffer {
  const image = new PNG({ width, height });
  pixels.forEach((c, i) => image.data.set(c, i * 4));
  return PNG.sync.write(image);
}

test("passes when only masked pixels differ", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const current = pngFromPixels(2, 1, [RED, WHITE]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [{ x: 0, y: 0, width: 1, height: 1 }],
  });
  assert.equal(result.diffPixels, 0);
  assert.equal(result.comparedPixels, 1);
  assert.equal(result.passed, true);
});

test("detects differing pixels outside masks", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const current = pngFromPixels(2, 1, [WHITE, RED]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [],
  });
  assert.equal(result.diffPixels, 1);
  assert.equal(result.comparedPixels, 2);
  assert.equal(result.passed, false);
});

test("passes identical images with a zero diff and emits artifacts", () => {
  const reference = pngFromPixels(2, 2, [WHITE, WHITE, WHITE, WHITE]);
  const current = pngFromPixels(2, 2, [WHITE, WHITE, WHITE, WHITE]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [],
  });
  assert.equal(result.passed, true);
  assert.equal(result.diffPixels, 0);
  assert.equal(result.differingBounds, null);
  assert.ok(result.overlayPng.length > 0);
  assert.ok(result.diffPng.length > 0);
});

test("reports dimension mismatch instead of resizing", () => {
  assert.throws(
    () =>
      comparePngs(pngFromPixels(1, 1, [WHITE]), pngFromPixels(2, 1, [WHITE, WHITE]), {
        mode: "tolerant",
        threshold: 0,
        pixelThreshold: 0.1,
        includeAA: false,
        masks: [],
      }),
    /dimension mismatch/i,
  );
});

test("fails when masks leave no pixels to compare", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const result = comparePngs(reference, reference, {
    threshold: 0,
    pixelThreshold: 0,
    includeAA: true,
    masks: [{ x: 0, y: 0, width: 2, height: 1 }],
  });
  assert.equal(result.passed, false);
  assert.equal(result.comparedPixels, 0);
  assert.equal(result.maskedPixels, 2);
  assert.equal(result.maskCoverage, 1);
});

test("reports up to one hundred largest connected difference regions", () => {
  const reference = pngFromPixels(6, 2, Array.from({ length: 12 }, () => WHITE));
  const current = pngFromPixels(6, 2, [
    RED, RED, WHITE, RED, WHITE, WHITE,
    RED, RED, WHITE, WHITE, WHITE, RED,
  ]);
  const result = comparePngs(reference, current, {
    threshold: 0,
    pixelThreshold: 0,
    includeAA: true,
    masks: [],
  });
  assert.deepEqual(result.regions, [
    { x: 0, y: 0, width: 2, height: 2, area: 4 },
    { x: 3, y: 0, width: 1, height: 1, area: 1 },
    { x: 5, y: 1, width: 1, height: 1, area: 1 },
  ]);
});

test("passes when differences fall outside regions of interest", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const current = pngFromPixels(2, 1, [RED, WHITE]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [],
    regionsOfInterest: [{ x: 1, y: 0, width: 1, height: 1 }],
  });
  assert.equal(result.diffPixels, 0);
  assert.equal(result.comparedPixels, 1);
  assert.equal(result.regionPixels, 1);
  assert.equal(result.passed, true);
});

test("detects differences inside regions of interest", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const current = pngFromPixels(2, 1, [WHITE, RED]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [],
    regionsOfInterest: [{ x: 1, y: 0, width: 1, height: 1 }],
  });
  assert.equal(result.diffPixels, 1);
  assert.equal(result.comparedPixels, 1);
  assert.equal(result.regionPixels, 1);
  assert.equal(result.passed, false);
});

test("applies masks inside regions of interest", () => {
  const reference = pngFromPixels(2, 1, [WHITE, WHITE]);
  const current = pngFromPixels(2, 1, [WHITE, RED]);
  const result = comparePngs(reference, current, {
    mode: "tolerant",
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [{ x: 1, y: 0, width: 1, height: 1 }],
    regionsOfInterest: [{ x: 1, y: 0, width: 1, height: 1 }],
  });
  assert.equal(result.diffPixels, 0);
  assert.equal(result.maskedPixels, 1);
  assert.equal(result.comparedPixels, 0);
  assert.equal(result.passed, false);
});
