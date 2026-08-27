# UI Visual Audit Pi Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a project-local Pi package that captures a pinned device screenshot, compares it pixel-by-pixel with a reference PNG, emits inspectable artifacts, and supports a bounded model-guided repair loop.

**Architecture:** Keep capture, configuration, comparison, artifacts, and Pi integration in separate modules. The core comparison is pure and testable; the extension orchestrates it through Pi commands and LLM-callable tools. Device adapters return PNG bytes and never edit project source files.

**Tech Stack:** TypeScript, Pi Extension API, `pngjs`, `pixelmatch`, Node.js built-ins, Node test runner with `tsx`.

**Spec:** `docs/superpowers/specs/2026-08-26-ui-visual-audit.md`

## Global Constraints

- Node.js 20 or newer.
- Runtime dependencies listed in `dependencies`, not `devDependencies`, for package installation.
- No automatic image resize; dimensions must match exactly.
- Coordinates are physical screenshot pixels.
- The extension never edits source files itself.
- Device commands use argument arrays, not shell interpolation.
- `maxIterations` bounds guided repair prompts.
- Tool output stays compact; full details are written to `report.json`.

---

### Task 1: Package Scaffolding and Core Types

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `src/types.ts`
- Create: `src/config.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Produces `Mask`, `TargetConfig`, `CompareConfig`, `AuditConfig`, `AuditReport`.
- Produces `loadConfig(cwd: string): Promise<AuditConfig>` and `validateConfig(config, cwd): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "../src/config.js";

test("rejects thresholds outside the valid range", async () => {
  await assert.rejects(
    validateConfig({
      reference: "reference.png",
      target: { name: "test", adapter: "generic", command: "capture" },
      compare: { threshold: 1.1, pixelThreshold: 0.1, includeAA: false, masks: [] },
      artifactsDir: ".ui-audit/runs",
      maxIterations: 2,
    }, process.cwd()),
    /threshold/,
  );
});

test("accepts a valid generic configuration without touching the network", async () => {
  await assert.doesNotReject(validateConfig({
    reference: "reference.png",
    target: { name: "test", adapter: "generic", command: "capture", args: [] },
    compare: { threshold: 0.001, pixelThreshold: 0.1, includeAA: false, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  }, process.cwd()));
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npm test -- --test-name-pattern='threshold|generic configuration'`
Expected: FAIL because the config module and types do not exist.

- [ ] **Step 3: Implement package metadata and config validation**

`package.json` must expose the Pi package entry point and runtime dependencies:

```json
{
  "name": "pi-ui-visual-audit",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "dependencies": { "pixelmatch": "^6.0.0", "pngjs": "^7.0.0" },
  "devDependencies": { "tsx": "^4.19.0", "typescript": "^5.7.0" },
  "scripts": { "test": "tsx --test test/**/*.test.ts", "typecheck": "tsc --noEmit" },
  "pi": { "extensions": ["./src/index.ts"] }
}
```

Define `loadConfig()` to read `ui-audit.config.json`, parse JSON, resolve defaults, and call `validateConfig()`. Validation must reject missing reference, unknown adapters, non-finite thresholds outside `[0, 1]`, non-positive `maxIterations`, malformed masks, and generic targets without a command.

- [ ] **Step 4: Run the focused test and verify it passes**

Run: `npm test -- --test-name-pattern='threshold|generic configuration'`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json tsconfig.json .gitignore src/types.ts src/config.ts test/config.test.ts
git commit -m "feat: scaffold UI visual audit extension"
```

---

### Task 2: Capture Adapters and PNG Comparison Engine

**Files:**
- Create: `src/capture.ts`
- Create: `src/compare.ts`
- Test: `test/compare.test.ts`
- Test: `test/capture.test.ts`

**Interfaces:**
- Consumes `TargetConfig`, `CompareConfig`, and `AuditReport` types from Task 1.
- Produces `captureTarget(target, exec): Promise<Buffer>`.
- Produces `comparePngs(reference: Buffer, current: Buffer, options): CompareResult`.
- Produces `createOverlay(referenceImage, currentImage): PNG` and `createDiffImage(diffPixels, width, height): PNG`.

- [ ] **Step 1: Write failing comparison and capture tests**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { comparePngs } from "../src/compare.js";
import { captureTarget } from "../src/capture.js";

function png(width: number, height: number, color: [number, number, number, number]) {
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i += 4) image.data.set(color, i);
  return PNG.sync.write(image);
}

test("passes identical PNGs and ignores configured mask pixels", () => {
  const reference = png(2, 1, [255, 255, 255, 255]);
  const current = png(2, 1, [255, 0, 0, 255]);
  const result = comparePngs(reference, current, {
    threshold: 0,
    pixelThreshold: 0.1,
    includeAA: false,
    masks: [{ x: 0, y: 0, width: 1, height: 1 }],
  });
  assert.equal(result.diffPixels, 0);
  assert.equal(result.comparedPixels, 1);
  assert.equal(result.passed, true);
});

test("reports dimension mismatch instead of resizing", () => {
  assert.throws(() => comparePngs(png(1, 1, [0, 0, 0, 255]), png(2, 1, [0, 0, 0, 255]), {
    threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [],
  }), /dimensions/i);
});

test("captures stdout through argv without shell interpolation", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const output = await captureTarget(
    { name: "generic", adapter: "generic", command: "capture", args: ["--device", "one"] },
    async (command, args) => {
      calls.push({ command, args });
      return { stdout: Buffer.from("png"), stderr: "", code: 0 };
    },
  );
  assert.deepEqual(calls, [{ command: "capture", args: ["--device", "one"] }]);
  assert.deepEqual(output, Buffer.from("png"));
});
```

- [ ] **Step 2: Run focused tests and verify they fail**

Run: `npm test -- --test-name-pattern='identical PNGs|dimension mismatch|captures stdout'`
Expected: FAIL because capture and comparison implementations do not exist.

- [ ] **Step 3: Implement capture adapters**

`captureTarget()` accepts a small injected executor so tests do not spawn devices. Adapter commands:

- `generic`: configured `command` and `args`.
- `android-adb`: `adb`, `[-s, deviceId, "exec-out", "screencap", "-p"]` when `deviceId` is set, otherwise omit `-s`.
- `ios-idevice`: `idevicescreenshot`, `[-u, deviceId, "-"]` when `deviceId` is set, otherwise `["-"]`.

Reject non-zero exit codes and empty stdout with errors that include the adapter and stderr. Use `pi.exec` from the integration layer, but keep the adapter function executor-agnostic.

- [ ] **Step 4: Implement the comparison engine**

Decode both PNGs with `PNG.sync.read()`. Require equal dimensions. Build a boolean mask for every configured rectangle, clip rectangles to the image bounds for comparison, and exclude those pixels from `comparedPixels`. Run `pixelmatch` with `pixelThreshold` and `includeAA`, then restore masked diff pixels to transparent/black in the diff output. Compute `diffRatio`, `passed`, and the inclusive differing bounding box. Return overlay and diff PNG objects for artifact writing.

- [ ] **Step 5: Run focused tests and verify they pass**

Run: `npm test -- --test-name-pattern='identical PNGs|dimension mismatch|captures stdout'`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/capture.ts src/compare.ts test/compare.test.ts test/capture.test.ts
git commit -m "feat: add device capture and pixel comparison"
```

---

### Task 3: Artifact Runner and Report Persistence

**Files:**
- Create: `src/artifacts.ts`
- Create: `src/runner.ts`
- Test: `test/runner.test.ts`

**Interfaces:**
- Consumes `loadConfig()`, `captureTarget()`, and `comparePngs()`.
- Produces `runAudit(cwd: string, exec: Exec): Promise<AuditReport>`.
- Produces `readLatestReport(cwd: string): Promise<AuditReport>`.

- [ ] **Step 1: Write failing runner tests**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { runAudit } from "../src/runner.js";

function solidPng(color: [number, number, number, number]) {
  const image = new PNG({ width: 1, height: 1 });
  image.data.set(color);
  return PNG.sync.write(image);
}

test("writes deterministic artifact set and JSON report", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "ui-audit-"));
  await mkdir(join(cwd, "design"));
  await writeFile(join(cwd, "design", "home.png"), solidPng([255, 255, 255, 255]));
  await writeFile(join(cwd, "ui-audit.config.json"), JSON.stringify({
    reference: "design/home.png",
    target: { name: "test", adapter: "generic", command: "capture" },
    compare: { threshold: 0, pixelThreshold: 0.1, includeAA: false, masks: [] },
    artifactsDir: ".ui-audit/runs",
    maxIterations: 2,
  }));
  const report = await runAudit(cwd, async () => ({ stdout: solidPng([255, 255, 255, 255]), stderr: "", code: 0 }));
  assert.equal(report.passed, true);
  assert.equal(report.diffPixels, 0);
  for (const path of [report.referencePath, report.currentPath, report.overlayPath, report.diffPath]) {
    assert.equal((await import("node:fs/promises")).access(path).then(() => true), true);
  }
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npm test -- --test-name-pattern='artifact set'`
Expected: FAIL because runner modules do not exist.

- [ ] **Step 3: Implement artifact persistence**

Create a run directory named `<UTC timestamp>-<target slug>`, copy the reference PNG, write current/overlay/diff with `PNG.sync.write()`, and write `report.json` with two-space JSON. Use absolute artifact paths in the report so Pi and the model can inspect them directly. Ensure parent directories exist.

- [ ] **Step 4: Implement the runner**

Load and validate config, read the reference, capture current bytes, compare them, persist artifacts, and return the report. Capture and image errors must produce a report with `passed: false` only when image dimensions/contents can still be persisted; config and capture failures should throw with actionable messages and no fake pass. `readLatestReport()` must locate the newest `report.json` by lexical run directory order and reject when no run exists.

- [ ] **Step 5: Run focused tests and verify they pass**

Run: `npm test -- --test-name-pattern='artifact set'`
Expected: PASS. Then run `npm run typecheck`.

- [ ] **Step 6: Commit**

```bash
git add src/artifacts.ts src/runner.ts test/runner.test.ts
git commit -m "feat: persist UI audit artifacts and reports"
```

---

### Task 4: Pi Extension Commands, Tools, and Bounded Repair Prompt

**Files:**
- Create: `src/index.ts`
- Test: `test/extension.test.ts`
- Modify: `README.md`
- Create: `ui-audit.config.example.json`

**Interfaces:**
- Consumes `runAudit()` and `readLatestReport()`.
- Registers `/ui-audit` with `setup`, `capture`, `compare`, `report`, and `fix` subcommands.
- Registers `ui_audit_compare` and `ui_audit_latest` tools.

- [ ] **Step 1: Write failing command/tool registration tests**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import extension from "../src/index.js";

test("registers the UI audit command and model tools", () => {
  const commands: string[] = [];
  const tools: string[] = [];
  const pi = {
    registerCommand(name: string) { commands.push(name); },
    registerTool(definition: { name: string }) { tools.push(definition.name); },
  } as never;
  extension(pi);
  assert.deepEqual(commands, ["ui-audit"]);
  assert.deepEqual(tools.sort(), ["ui_audit_compare", "ui_audit_latest"]);
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npm test -- --test-name-pattern='registers the UI audit'`
Expected: FAIL because the extension entry point does not exist.

- [ ] **Step 3: Implement the extension entry point**

Use `Type.Object({})` for both no-argument tools. Inject `pi.exec` into `runAudit()` as `(command, args) => pi.exec(command, args)`, converting `stdout` to a `Buffer` and checking `code`. Keep tool responses compact: status, ratio, dimensions, diff count, bounds, and artifact paths. Use `ctx.ui.notify()` only when `ctx.hasUI` is true.

`setup` validates config and reports target/reference readiness. `capture` may call the runner only to produce `current.png`; `compare` calls `runAudit`. `report` loads and prints latest JSON. `fix` loads the latest report, checks an in-memory iteration counter against `maxIterations`, and calls `pi.sendUserMessage()` with a bounded repair prompt containing the report path, diff path, overlay path, diff bounds, and instructions to inspect artifacts, make one coherent edit batch, and rerun `ui_audit_compare`.

Do not invoke `pi.sendUserMessage()` from the tools. The tools return evidence to the model; only the explicit `/ui-audit fix` command queues a repair prompt.

- [ ] **Step 4: Add example configuration and README**

Document installation/local loading, the fixed-baseline requirement, config fields, adapters, commands, tools, artifact paths, masks, and the fact that “pixel perfect” is scoped to one pinned environment. Include:

```bash
pi -e ./src/index.ts
/ui-audit setup
/ui-audit compare
```

- [ ] **Step 5: Run focused tests and verification**

Run: `npm test -- --test-name-pattern='registers the UI audit'`
Expected: PASS.

Run: `npm run typecheck`.
Expected: PASS.

Run: `pi --no-session -p -e ./src/index.ts 'list the available UI audit tools'`.
Expected: Pi starts with the extension and reports the registered tool names without crashing.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts test/extension.test.ts README.md ui-audit.config.example.json
git commit -m "feat: expose UI audit workflow through Pi"
```

---

### Task 5: End-to-End Local Fixture Verification

**Files:**
- Create: `test/fixtures/capture-fixture.mjs`
- Modify: `README.md` only if a command needs clarification.

**Interfaces:**
- Consumes the generic capture adapter and fixture PNG reference.
- Verifies the complete command-independent runner path.

- [ ] **Step 1: Create a fixture executable**

The fixture must write a known 2x2 PNG to stdout using only Node built-ins and a checked-in base64 payload, with an optional `--different` flag that writes a second payload.

- [ ] **Step 2: Add an end-to-end test**

Run the runner against a temporary config using `process.execPath` and the fixture path. Assert an identical run passes, a different run fails with a nonzero ratio, and all five report artifact files exist.

- [ ] **Step 3: Run the complete verification suite**

Run:

```bash
npm test
npm run typecheck
```

Expected: all tests pass and TypeScript reports no errors.

- [ ] **Step 4: Commit**

```bash
git add test/fixtures test README.md
git commit -m "test: verify UI audit workflow end to end"
```

## Self-Review Checklist

- Spec coverage: config validation is Task 1; capture and exact comparison are Task 2; artifact/report persistence is Task 3; Pi surface and bounded repair prompt are Task 4; full local workflow is Task 5.
- No automatic source mutation: enforced in Task 4.
- No silent resize: enforced in Task 2.
- Masked pixels excluded from score: enforced in Task 2.
- Explicit failure behavior: enforced in Tasks 1-3.
- Bounded repair loop: enforced in Task 4.
- Type consistency: `TargetConfig`, `CompareConfig`, `AuditReport`, `runAudit`, and `readLatestReport` are the shared interfaces across tasks.
