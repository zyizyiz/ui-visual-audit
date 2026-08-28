import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { CLI_EXIT, runCli } from "../src/cli.ts";

const fixture = fileURLToPath(new URL("./fixtures/capture-fixture.mjs", import.meta.url));

function png(): Buffer {
  const image = new PNG({ width: 2, height: 2 });
  image.data.fill(255);
  return PNG.sync.write(image);
}

async function project(different = false): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "uiva-cli-"));
  await mkdir(join(cwd, "design"));
  await writeFile(join(cwd, "design", "reference.png"), png());
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/reference.png",
    target: {
      name: "fixture",
      adapter: "generic",
      command: process.execPath,
      args: [fixture, ...(different ? ["--different"] : [])],
    },
    compare: { mode: "strict", threshold: 0, pixelThreshold: 0, includeAA: true, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 3,
  }));
  return cwd;
}

function output() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, io: { stdout: (value: string) => stdout.push(value), stderr: (value: string) => stderr.push(value) } };
}

test("CLI compare returns 0 for an exact match", async () => {
  const cwd = await project();
  const result = output();
  assert.equal(await runCli(["compare"], result.io, cwd), CLI_EXIT.ok);
  assert.match(result.stdout[0], /^PASS:/);
});

test("CLI compare returns 1 and JSON for pixel differences", async () => {
  const cwd = await project(true);
  const result = output();
  assert.equal(await runCli(["compare", "--json"], result.io, cwd), CLI_EXIT.difference);
  const report = JSON.parse(result.stdout[0]);
  assert.equal(report.passed, false);
  assert.ok(report.diffPixels > 0);
});

test("CLI returns 2 for configuration errors", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "uiva-cli-error-"));
  const result = output();
  assert.equal(await runCli(["compare", "--json"], result.io, cwd), CLI_EXIT.error);
  assert.match(JSON.parse(result.stderr[0]).error, /cannot read config/);
});

test("CLI compare returns 2 for a dimension mismatch report", async () => {
  const cwd = await project();
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/reference.png",
    target: { name: "fixture", adapter: "generic", command: process.execPath, args: [fixture, "--size", "3"] },
    compare: { mode: "strict", threshold: 0, pixelThreshold: 0, includeAA: true, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 3,
  }));
  const result = output();
  assert.equal(await runCli(["compare", "--json"], result.io, cwd), CLI_EXIT.error);
  assert.match(JSON.parse(result.stdout[0]).error, /dimension mismatch/);
});

test("CLI help and status have machine-readable output", async () => {
  const cwd = await project();
  const help = output();
  assert.equal(await runCli(["--help", "--json"], help.io, cwd), CLI_EXIT.ok);
  assert.ok(JSON.parse(help.stdout[0]).commands.includes("compare"));

  const status = output();
  assert.equal(await runCli(["status", "--json"], status.io, cwd), CLI_EXIT.ok);
  assert.equal(JSON.parse(status.stdout[0]).state, null);
});

test("CLI flow runs from the configured project cwd", async () => {
  const cwd = await project();
  await writeFile(join(cwd, "design", "second.png"), png());
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/reference.png",
    target: {
      name: "fixture",
      adapter: "generic",
      command: process.execPath,
      args: [fixture],
    },
    compare: { mode: "strict", threshold: 0, pixelThreshold: 0, includeAA: true, masks: [] },
    screens: [
      { name: "home", reference: "design/reference.png" },
      { name: "second", reference: "design/second.png", navigate: [{ type: "command", command: process.execPath, args: ["-e", "process.exit(0)"] }] },
    ],
    artifactsDir: ".ui-audit/runs",
    maxIterations: 3,
  }));
  const result = output();
  assert.equal(await runCli(["flow", "--json"], result.io, cwd), CLI_EXIT.ok);
  const flow = JSON.parse(result.stdout[0]);
  assert.equal(flow.passed, true);
  assert.equal(flow.screens.length, 2);
});

test("CLI reference imports a PNG and binds it to a screen", async () => {
  const cwd = await project();
  const source = join(cwd, "figma-export.png");
  await writeFile(source, png());
  const result = output();
  assert.equal(await runCli(["reference", "--source", "figma-export.png", "--screen", "profile", "--json"], result.io, cwd), CLI_EXIT.ok);
  const imported = JSON.parse(result.stdout[0]);
  assert.equal(imported.screen, "profile");
  const config = JSON.parse(await readFile(join(cwd, "ui-audit.config.json"), "utf8"));
  assert.equal(config.screens[0].name, "profile");
  assert.equal(config.screens[0].reference, imported.reference);
});
