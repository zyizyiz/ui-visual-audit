import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { runDirName, sanitizeSlug, writeArtifacts } from "./artifacts.ts";
import { captureTarget, runNavigation, type Exec } from "./capture.ts";
import { comparePngs, DimensionMismatchError } from "./compare.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import type { AuditConfig, AuditReport, CompareConfig, FlowReport, FlowScreenResult } from "./types.ts";

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

let runSequence = 0;

function createRunDir(cwd: string, artifactsDir: string, targetName: string, prefix = ""): string {
  runSequence = (runSequence + 1) % 1_000_000;
  return join(
    artifactsDir,
    runDirName(`${prefix}${timestamp()}-${process.pid}-${runSequence.toString().padStart(6, "0")}`, sanitizeSlug(targetName)),
  );
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function captureCurrent(
  cwd: string,
  exec: Exec,
  signal?: AbortSignal,
): Promise<{ currentPath: string }> {
  const config = await loadConfig(cwd);
  const current = await captureTarget(config.target, exec, signal, cwd);
  const runDir = createRunDir(cwd, resolveArtifactsDir(cwd, config), config.target.name);
  await mkdir(runDir, { recursive: true });
  const currentPath = join(runDir, "current.png");
  await writeFile(currentPath, current);
  return { currentPath };
}

export async function runAudit(cwd: string, exec: Exec, signal?: AbortSignal): Promise<AuditReport> {
  const config = await loadConfig(cwd);
  const referencePath = resolveReferencePath(cwd, config);
  const runDir = createRunDir(cwd, resolveArtifactsDir(cwd, config), config.target.name);
  return runSingle(cwd, config, referencePath, config.compare, runDir, exec, signal);
}

export async function runFlow(
  cwd: string,
  exec: Exec,
  signal?: AbortSignal,
  screenFilter?: string,
): Promise<FlowReport> {
  const config = await loadConfig(cwd);
  if (!config.screens || config.screens.length === 0) {
    throw new Error("ui-audit: config.screens is required for flow; add at least one screen");
  }
  const screens = screenFilter
    ? config.screens.filter((screen) => screen.name === screenFilter)
    : config.screens;
  if (screens.length === 0) {
    throw new Error(`ui-audit: no screen named "${screenFilter}" in config.screens`);
  }

  const startedAt = new Date().toISOString();
  const started = Date.now();
  const flowDir = createRunDir(cwd, resolveArtifactsDir(cwd, config), config.target.name, "flow-");
  const results: FlowScreenResult[] = [];
  await mkdir(flowDir, { recursive: true });

  for (const screen of screens) {
    try {
      await runNavigation(config.target, screen.navigate ?? [], exec, signal, cwd);
      const referencePath = resolve(cwd, screen.reference);
      const compare: CompareConfig = {
        ...config.compare,
        regionsOfInterest: screen.regionsOfInterest ?? config.compare.regionsOfInterest,
        masks: [...config.compare.masks, ...(screen.masks ?? [])],
      };
      const screenRunDir = join(flowDir, screenDirectoryName(screen.name));
      const report = await runSingle(cwd, config, referencePath, compare, screenRunDir, exec, signal, startedAt, started);
      results.push({ name: screen.name, report });
      if (report.error) break;
    } catch (err) {
      results.push({ name: screen.name, error: (err as Error).message });
      break;
    }
  }

  const error = results.find((screen) => screen.error)?.error ?? results.find((screen) => screen.report?.error)?.report?.error;
  const flowReport: FlowReport = {
    passed: !error && results.length === screens.length && results.every((screen) => screen.report?.passed),
    flowDir,
    screens: results,
    target: config.target,
    baseline: config.baseline,
    durationMs: Date.now() - started,
    startedAt,
    finishedAt: new Date().toISOString(),
    error,
  };
  await writeFile(join(flowDir, "flow-report.json"), JSON.stringify(flowReport, null, 2));
  return flowReport;
}

function screenDirectoryName(name: string): string {
  return `${sanitizeSlug(name)}-${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
}

async function runSingle(
  cwd: string,
  config: AuditConfig,
  referencePath: string,
  compare: CompareConfig,
  runDir: string,
  exec: Exec,
  signal?: AbortSignal,
  startedAt = new Date().toISOString(),
  started = Date.now(),
): Promise<AuditReport> {
  const reference = await readFile(referencePath);
  const referenceImage = PNG.sync.read(reference);
  if (
    config.baseline?.viewport &&
    (config.baseline.viewport.width !== referenceImage.width || config.baseline.viewport.height !== referenceImage.height)
  ) {
    throw new Error(
      `ui-audit: baseline viewport ${config.baseline.viewport.width}x${config.baseline.viewport.height} does not match reference ${referenceImage.width}x${referenceImage.height}`,
    );
  }
  const current = await captureTarget(config.target, exec, signal, cwd);

  const base = {
    threshold: compare.threshold,
    pixelThreshold: compare.pixelThreshold,
    mode: compare.mode ?? "strict",
    masks: compare.masks,
    baseline: config.baseline,
    target: config.target,
    referenceSha256: sha256(reference),
    currentSha256: sha256(current),
    startedAt,
  };

  try {
    const result = comparePngs(reference, current, compare);
    const paths = await writeArtifacts(runDir, reference, current, result.overlayPng, result.diffPng);
    const finishedAt = new Date().toISOString();
    const report: AuditReport = {
      passed: result.passed,
      ...paths,
      dimensions: result.dimensions,
      actualDimensions: result.dimensions,
      diffPixels: result.diffPixels,
      comparedPixels: result.comparedPixels,
      diffRatio: result.diffRatio,
      differingBounds: result.differingBounds,
      maskedPixels: result.maskedPixels,
      maskCoverage: result.maskCoverage,
      regionPixels: result.regionPixels,
      regionsOfInterest: result.regionsOfInterest,
      regions: result.regions,
      ...base,
      durationMs: Date.now() - started,
      finishedAt,
    };
    await writeFile(join(runDir, "report.json"), JSON.stringify(report, null, 2));
    return report;
  } catch (err) {
    if (err instanceof DimensionMismatchError) {
      const paths = await writeArtifacts(runDir, reference, current, null, null);
      const finishedAt = new Date().toISOString();
      const report: AuditReport = {
        passed: false,
        referencePath: paths.referencePath,
        currentPath: paths.currentPath,
        overlayPath: "",
        diffPath: "",
        dimensions: { width: err.reference.width, height: err.reference.height },
        actualDimensions: { width: err.actual.width, height: err.actual.height },
        diffPixels: 0,
        comparedPixels: 0,
        diffRatio: 1,
        differingBounds: null,
        maskedPixels: 0,
        maskCoverage: 0,
        regionPixels: 0,
        regionsOfInterest: compare.regionsOfInterest ?? [],
        regions: [],
        error: err.message,
        ...base,
        durationMs: Date.now() - started,
        finishedAt,
      };
      await writeFile(join(runDir, "report.json"), JSON.stringify(report, null, 2));
      return report;
    }
    throw err;
  }
}
