import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { runAudit, runFlow } from "../src/runner.ts";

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

test("runs a flow across configured screens and writes a flow report", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "design", "profile.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "test", adapter: "generic", command: "capture" },
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    screens: [
      { name: "home", reference: "design/home.png" },
      { name: "profile", reference: "design/profile.png", navigate: [{ type: "command", command: "nav", args: ["profile"] }] },
    ],
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  }));

  const calls: Array<{ command: string; args: string[] }> = [];
  const flow = await runFlow(cwd, async (command, args) => {
    calls.push({ command, args });
    if (command === "nav") return { stdout: Buffer.alloc(0), stderr: "", code: 0 };
    return { stdout: solidPng(2, 2, [255, 255, 255, 255]), stderr: "", code: 0 };
  });

  assert.equal(flow.passed, true);
  assert.deepEqual(flow.screens.map((screen) => screen.name), ["home", "profile"]);
  assert.deepEqual(calls, [
    { command: "capture", args: [] },
    { command: "nav", args: ["profile"] },
    { command: "capture", args: [] },
  ]);
  const flowReport = JSON.parse(await readFile(join(flow.flowDir, "flow-report.json"), "utf8"));
  assert.equal(flowReport.passed, true);
  for (const screen of flow.screens) {
    if (!screen.report) throw new Error(`missing report for ${screen.name}`);
    await access(screen.report.referencePath);
    await access(screen.report.currentPath);
  }
});

test("runs only the requested screen when a filter is supplied", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "design", "profile.png"), solidPng(2, 2, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "test", adapter: "generic", command: "capture" },
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    screens: [
      { name: "home", reference: "design/home.png" },
      { name: "profile", reference: "design/profile.png", navigate: [{ type: "command", command: "nav" }] },
    ],
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  }));

  const flow = await runFlow(cwd, async () => ({
    stdout: solidPng(2, 2, [255, 255, 255, 255]),
    stderr: "",
    code: 0,
  }), undefined, "profile");

  assert.deepEqual(flow.screens.map((screen) => screen.name), ["profile"]);
});

test("persists a top-level flow report when navigation fails", async () => {
  const cwd = await setupProject();
  await writeFile(join(cwd, "design", "home.png"), solidPng(1, 1, [255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "test", adapter: "generic", command: "capture" },
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    screens: [
      { name: "home", reference: "design/home.png" },
      { name: "profile", reference: "design/home.png", navigate: [{ type: "command", command: "nav" }] },
    ],
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  }));

  const flow = await runFlow(cwd, async (command) => {
    if (command === "nav") return { stdout: Buffer.alloc(0), stderr: "device unavailable", code: 1 };
    return { stdout: solidPng(1, 1, [255, 255, 255, 255]), stderr: "", code: 0 };
  });

  assert.equal(flow.passed, false);
  assert.match(flow.error ?? "", /exited 1/);
  assert.equal(flow.screens.length, 2);
  assert.equal(flow.screens[1].report, undefined);
  assert.match(flow.screens[1].error ?? "", /exited 1/);
  const persisted = JSON.parse(await readFile(join(flow.flowDir, "flow-report.json"), "utf8"));
  assert.equal(persisted.passed, false);
  assert.match(persisted.error, /exited 1/);
});
