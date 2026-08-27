import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { createRealExec } from "../src/capture.ts";
import { runAudit } from "../src/runner.ts";

const fixture = fileURLToPath(new URL("./fixtures/capture-fixture.mjs", import.meta.url));

function referencePng(): Buffer {
  const p = new PNG({ width: 2, height: 2 });
  p.data.fill(255);
  return PNG.sync.write(p);
}

function makeConfig(target: Record<string, unknown>): Record<string, unknown> {
  return {
    reference: "design/ref.png",
    target,
    compare: { mode: "tolerant", threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 8,
  };
}

test("end-to-end: identical capture passes and a different capture fails", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "ui-audit-e2e-"));
  await mkdir(join(cwd, "design"));
  await writeFile(join(cwd, "design", "ref.png"), referencePng());

  const exec = createRealExec();
  const generic = (extra: string[]) => ({
    name: "fixture",
    adapter: "generic",
    command: process.execPath,
    args: [fixture, ...extra],
  });

  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify(makeConfig(generic([]))));
  const pass = await runAudit(cwd, exec);
  assert.equal(pass.passed, true);
  assert.equal(pass.diffPixels, 0);

  await writeFile(
    join(cwd, "ui-audit.config.json"),
    JSON.stringify(makeConfig(generic(["--different"]))),
  );
  const fail = await runAudit(cwd, exec);
  assert.equal(fail.passed, false);
  assert.ok(fail.diffRatio > 0);
  assert.ok(fail.differingBounds);

  const reportJson = JSON.parse(
    await readFile(join(dirname(fail.referencePath), "report.json"), "utf8"),
  );
  assert.equal(reportJson.passed, false);
});
