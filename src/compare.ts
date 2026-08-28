import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import type { Bounds, CompareConfig, DifferenceRegion, RegionOfInterest } from "./types.ts";

export class DimensionMismatchError extends Error {
  readonly reference: { width: number; height: number };
  readonly actual: { width: number; height: number };

  constructor(
    reference: { width: number; height: number },
    actual: { width: number; height: number },
  ) {
    super(
      `ui-audit: dimension mismatch — reference ${reference.width}x${reference.height} vs current ${actual.width}x${actual.height}`,
    );
    this.name = "DimensionMismatchError";
    this.reference = reference;
    this.actual = actual;
  }
}

export interface CompareResult {
  passed: boolean;
  mode: CompareConfig["mode"];
  diffPixels: number;
  comparedPixels: number;
  regionPixels: number;
  maskedPixels: number;
  maskCoverage: number;
  diffRatio: number;
  differingBounds: Bounds | null;
  regions: DifferenceRegion[];
  regionsOfInterest: RegionOfInterest[];
  dimensions: { width: number; height: number };
  overlayPng: Buffer;
  diffPng: Buffer;
}

export function comparePngs(
  reference: Buffer,
  current: Buffer,
  options: CompareConfig,
): CompareResult {
  const mode = options.mode ?? "strict";
  if (
    mode === "strict" &&
    (options.threshold !== 0 || options.pixelThreshold !== 0 || options.includeAA !== true)
  ) {
    throw new Error(
      "ui-audit: strict comparison requires threshold=0, pixelThreshold=0, and includeAA=true",
    );
  }
  const ref = PNG.sync.read(reference);
  const cur = PNG.sync.read(current);

  if (ref.width !== cur.width || ref.height !== cur.height) {
    throw new DimensionMismatchError(
      { width: ref.width, height: ref.height },
      { width: cur.width, height: cur.height },
    );
  }

  const { width, height } = ref;
  const pixelCount = width * height;
  const rois = options.regionsOfInterest ?? [];

  // `inScope` marks pixels that count toward the score. When regions of
  // interest are configured, only those pixels are in scope; otherwise the
  // whole screenshot is in scope.
  const inScope = new Uint8Array(pixelCount);
  if (rois.length > 0) {
    for (const region of rois) {
      fillRect(inScope, region, width, height, 1);
    }
  } else {
    inScope.fill(1);
  }

  const regionPixels = countPixels(inScope);

  // Masks are explicit exceptions inside the compared area.
  const masked = new Uint8Array(pixelCount);
  for (const m of options.masks) {
    const x0 = Math.max(0, Math.floor(m.x));
    const y0 = Math.max(0, Math.floor(m.y));
    const x1 = Math.min(width, Math.ceil(m.x + m.width));
    const y1 = Math.min(height, Math.ceil(m.y + m.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const index = y * width + x;
        if (inScope[index]) {
          masked[index] = 1;
          inScope[index] = 0;
        }
      }
    }
  }

  const maskedPixels = countPixels(masked);
  const comparedPixels = regionPixels - maskedPixels;

  const diffBuffer = new Uint8Array(pixelCount * 4);
  pixelmatch(ref.data, cur.data, diffBuffer, width, height, {
    threshold: options.pixelThreshold,
    includeAA: options.includeAA,
    diffMask: true,
  });

  // Out-of-scope pixels (outside regions of interest or masked) must not
  // appear as differences in the diff heatmap.
  for (let i = 0; i < pixelCount; i++) {
    if (!inScope[i]) {
      diffBuffer[i * 4] = 0;
      diffBuffer[i * 4 + 1] = 0;
      diffBuffer[i * 4 + 2] = 0;
      diffBuffer[i * 4 + 3] = 0;
    }
  }

  let diffPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const differing = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    if (!inScope[i]) continue;
    if (diffBuffer[i * 4 + 3] !== 0) {
      diffPixels++;
      differing[i] = 1;
      const x = i % width;
      const y = Math.floor(i / width);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const diffRatio = comparedPixels > 0 ? diffPixels / comparedPixels : 0;
  const differingBounds =
    diffPixels > 0
      ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
      : null;

  return {
    passed: comparedPixels > 0 && diffRatio <= options.threshold,
    mode,
    diffPixels,
    comparedPixels,
    regionPixels,
    maskedPixels,
    maskCoverage: regionPixels > 0 ? maskedPixels / regionPixels : 0,
    diffRatio,
    differingBounds,
    regions: findRegions(differing, width, height),
    regionsOfInterest: rois,
    dimensions: { width, height },
    overlayPng: createOverlay(ref, cur),
    diffPng: createDiffPng(diffBuffer, width, height),
  };
}

function fillRect(
  target: Uint8Array,
  rect: RegionOfInterest,
  width: number,
  height: number,
  value: number,
): void {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      target[y * width + x] = value;
    }
  }
}

function countPixels(values: Uint8Array): number {
  let count = 0;
  for (const value of values) count += value;
  return count;
}

function findRegions(differing: Uint8Array, width: number, height: number): DifferenceRegion[] {
  const visited = new Uint8Array(differing.length);
  const regions: DifferenceRegion[] = [];

  for (let start = 0; start < differing.length; start++) {
    if (!differing[start] || visited[start]) continue;

    const queue = [start];
    visited[start] = 1;
    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    for (let cursor = 0; cursor < queue.length; cursor++) {
      const index = queue[cursor];
      const x = index % width;
      const y = Math.floor(index / width);
      area++;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);

      const neighbors = [index - 1, index + 1, index - width, index + width];
      for (const neighbor of neighbors) {
        const sameRow = neighbor === index - 1 || neighbor === index + 1;
        if (
          neighbor >= 0 &&
          neighbor < differing.length &&
          (!sameRow || Math.floor(neighbor / width) === y) &&
          differing[neighbor] &&
          !visited[neighbor]
        ) {
          visited[neighbor] = 1;
          queue.push(neighbor);
        }
      }
    }

    regions.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, area });
  }

  return regions.sort((a, b) => b.area - a.area).slice(0, 100);
}

function createOverlay(a: PNG, b: PNG): Buffer {
  const out = new PNG({ width: a.width, height: a.height });
  for (let i = 0; i < a.data.length; i += 4) {
    out.data[i] = Math.round((a.data[i] + b.data[i]) / 2);
    out.data[i + 1] = Math.round((a.data[i + 1] + b.data[i + 1]) / 2);
    out.data[i + 2] = Math.round((a.data[i + 2] + b.data[i + 2]) / 2);
    out.data[i + 3] = 255;
  }
  return PNG.sync.write(out);
}

function createDiffPng(diffBuffer: Uint8Array, width: number, height: number): Buffer {
  const out = new PNG({ width, height });
  out.data.set(diffBuffer);
  return PNG.sync.write(out);
}
