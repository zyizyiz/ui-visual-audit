import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { beginQueuedRepairPrompt, pauseInterruptedRepair, resumeAutoRepair, settleAutoRepair, startAutoRepair, stopAutoRepair } from "../src/repair.ts";
import { readManualFixState, readRepairState, writeManualFixState } from "../src/state.ts";
import type { Exec } from "../src/capture.ts";

function png(color: [number, number, number, number]): Buffer {
  return pngSized(1, 1, color);
}

function pngSized(width: number, height: number, color: [number, number, number, number]): Buffer {
  const image = new PNG({ width, height });
  for (let index = 0; index < image.data.length; index += 4) image.data.set(color, index);
  return PNG.sync.write(image);
}

async function setup(maxIterations = 2): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "ui-audit-repair-"));
  await mkdir(join(cwd, "design"));
  await writeFile(join(cwd, "design", "home.png"), png([255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "fixture", adapter: "generic", command: "capture" },
    compare: { mode: "strict", threshold: 0, pixelThreshold: 0, includeAA: true, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations,
  }));
  return cwd;
}

function output(image: Buffer): Exec {
  return async () => ({ stdout: image, stderr: "", code: 0 });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("completes an automatic repair immediately when the strict audit passes", async () => {
  const cwd = await setup();
  const result = await startAutoRepair(cwd, output(png([255, 255, 255, 255])));
  assert.equal(result.kind, "completed");
  assert.equal((await readRepairState(cwd))?.status, "completed");
});

test("prompts once then completes after agent-settled verification", async () => {
  const cwd = await setup();
  const started = await startAutoRepair(cwd, output(png([255, 0, 0, 255])));
  assert.equal(started.kind, "prompt");
  assert.equal(started.state.iteration, 1);
  assert.equal((await settleAutoRepair(cwd, output(png([255, 255, 255, 255])))), null);
  assert.equal((await beginQueuedRepairPrompt(cwd))?.phase, "editing");
  const settled = await settleAutoRepair(cwd, output(png([255, 255, 255, 255])));
  assert.equal(settled?.kind, "completed");
});

test("pauses instead of prompting after capture errors or dimension reports", async () => {
  const cwd = await setup();
  const failed: Exec = async () => ({ stdout: Buffer.alloc(0), stderr: "device offline", code: 1 });
  const result = await startAutoRepair(cwd, failed);
  assert.equal(result.kind, "paused");
  assert.match(result.error, /device offline/);

  const dimensionCwd = await setup();
  const dimension = await startAutoRepair(dimensionCwd, output(pngSized(2, 1, [255, 255, 255, 255])));
  assert.equal(dimension.kind, "paused");
});

test("exhausts after the configured number of automatic repair prompts", async () => {
  const cwd = await setup(1);
  const different = output(png([255, 0, 0, 255]));
  assert.equal((await startAutoRepair(cwd, different)).kind, "prompt");
  await beginQueuedRepairPrompt(cwd);
  const result = await settleAutoRepair(cwd, different);
  assert.equal(result?.kind, "exhausted");
  assert.equal((await readRepairState(cwd))?.status, "exhausted");
});

test("stops, resumes, and rejects resumes after configuration drift", async () => {
  const cwd = await setup(3);
  const different = output(png([255, 0, 0, 255]));
  await startAutoRepair(cwd, different);
  assert.equal((await stopAutoRepair(cwd)).status, "paused");
  const resumed = await resumeAutoRepair(cwd, different);
  assert.equal(resumed.kind, "prompt");

  await stopAutoRepair(cwd);
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "fixture", adapter: "generic", command: "capture" },
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0, includeAA: true, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 3,
  }));
  await assert.rejects(resumeAutoRepair(cwd, different), /configuration changed/);
});

test("does not replace a running automatic repair", async () => {
  const cwd = await setup();
  const different = output(png([255, 0, 0, 255]));
  await startAutoRepair(cwd, different);
  await assert.rejects(startAutoRepair(cwd, different), /already running/);
});

test("rejects a paused repair state copied to another project", async () => {
  const source = await setup();
  await startAutoRepair(source, output(png([255, 0, 0, 255])));
  await stopAutoRepair(source);
  const destination = await setup();
  await mkdir(join(destination, ".ui-audit"));
  await writeFile(
    join(destination, ".ui-audit", "state.json"),
    await readFile(join(source, ".ui-audit", "state.json")),
  );
  await assert.rejects(resumeAutoRepair(destination, output(png([255, 0, 0, 255]))), /different project/);
});

test("persists manual repair counts by configuration fingerprint", async () => {
  const cwd = await setup();
  await writeManualFixState(cwd, { version: 1, configFingerprint: "abc", iteration: 2 });
  assert.deepEqual(await readManualFixState(cwd), { version: 1, configFingerprint: "abc", iteration: 2 });
});

test("pauses an interrupted repair instead of continuing after a session restart", async () => {
  const cwd = await setup();
  await startAutoRepair(cwd, output(png([255, 0, 0, 255])));
  const paused = await pauseInterruptedRepair(cwd);
  assert.equal(paused?.status, "paused");
  assert.match(paused?.pauseReason ?? "", /restarted/);
});

test("pauses a repair interrupted during its first capture", async () => {
  const cwd = await setup();
  const pending = deferred<{ stdout: Buffer; stderr: string; code: number }>();
  const captureStarted = deferred<void>();
  const started = startAutoRepair(cwd, async () => {
    captureStarted.resolve();
    return pending.promise;
  });
  await captureStarted.promise;
  const paused = await pauseInterruptedRepair(cwd);
  assert.equal(paused?.status, "paused");
  pending.resolve({ stdout: png([255, 0, 0, 255]), stderr: "", code: 0 });
  assert.equal((await started).kind, "paused");
});

test("stop wins over a delayed automatic verification", async () => {
  const cwd = await setup();
  await startAutoRepair(cwd, output(png([255, 0, 0, 255])));
  await beginQueuedRepairPrompt(cwd);
  const pending = deferred<{ stdout: Buffer; stderr: string; code: number }>();
  const settled = settleAutoRepair(cwd, async () => pending.promise);
  await new Promise((resolve) => setImmediate(resolve));
  await stopAutoRepair(cwd);
  pending.resolve({ stdout: png([255, 0, 0, 255]), stderr: "", code: 0 });
  assert.equal((await settled)?.kind, "paused");
  assert.equal((await readRepairState(cwd))?.status, "paused");
});

test("stop wins when capture finishes immediately before its result commits", async () => {
  const cwd = await setup();
  await startAutoRepair(cwd, output(png([255, 0, 0, 255])));
  await beginQueuedRepairPrompt(cwd);
  const settled = settleAutoRepair(cwd, async () => {
    queueMicrotask(() => { void stopAutoRepair(cwd); });
    return { stdout: png([255, 0, 0, 255]), stderr: "", code: 0 };
  });
  assert.equal((await settled)?.kind, "paused");
  assert.equal((await readRepairState(cwd))?.status, "paused");
});
