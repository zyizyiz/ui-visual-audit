import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { runAudit } from "../src/runner.ts";

function solidPng(width: number, height: number, color: [number, number, number, number]): Buffer {
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i += 4) image.data.set(color, i);
  return PNG.sync.write(image);
}

function configOverrides(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    reference: "design/home.png",
    target: { name: "test", adapter: "generic", command: "capture" },
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
    ...overrides,
  };
}

async function setupProject() {
  const cwd = await mkdtemp(join(tmpdir(), "ui-audit-"));
  await mkdir(join(cwd, "design"));
  return cwd;
}

test("writes a deterministic artifact set and JSON report", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify(configOverrides({})));

  const report = await runAudit(cwd, async () => ({
    stdout: solidPng(2, 2, [255, 255, 255, 255]),
    stderr: "",
    code: 0,
  }));

  assert.equal(report.passed, true);
  assert.equal(report.diffPixels, 0);
  for (const p of [report.referencePath, report.currentPath, report.overlayPath, report.diffPath]) {
    await access(p);
  }
  const reportJson = JSON.parse(
    await readFile(join(dirname(report.referencePath), "report.json"), "utf8"),
  );
  assert.equal(reportJson.passed, true);
  assert.equal(reportJson.mode, "tolerant");
  assert.equal(typeof reportJson.referenceSha256, "string");
  assert.equal(typeof reportJson.currentSha256, "string");
  assert.equal(reportJson.maskedPixels, 0);
  assert.deepEqual(reportJson.regions, []);
});

test("rejects a baseline viewport that differs from the reference image", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify(configOverrides({
    baseline: { viewport: { width: 3, height: 2 } },
  })));
  await assert.rejects(
    runAudit(cwd, async () => ({ stdout: solidPng(2, 2, [255, 255, 255, 255]), stderr: "", code: 0 })),
    /baseline viewport/,
  );
});

test("reports a dimension mismatch with passed false and no overlay", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify(configOverrides({})));

  const report = await runAudit(cwd, async () => ({
    stdout: solidPng(3, 3, [255, 255, 255, 255]),
    stderr: "",
    code: 0,
  }));

  assert.equal(report.passed, false);
  assert.equal(report.error?.includes("dimension mismatch"), true);
  assert.equal(report.overlayPath, "");
  assert.equal(report.diffPath, "");
  assert.deepEqual(report.actualDimensions, { width: 3, height: 3 });
});
