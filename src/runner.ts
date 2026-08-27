import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { runDirName, sanitizeSlug, writeArtifacts } from "./artifacts.ts";
import { captureTarget, type Exec } from "./capture.ts";
import { comparePngs, DimensionMismatchError } from "./compare.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import type { AuditReport } from "./types.ts";

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

let runSequence = 0;

function createRunDir(cwd: string, artifactsDir: string, targetName: string): string {
  runSequence = (runSequence + 1) % 1_000_000;
  return join(
    artifactsDir,
    runDirName(`${timestamp()}-${process.pid}-${runSequence.toString().padStart(6, "0")}`, sanitizeSlug(targetName)),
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
  const current = await captureTarget(config.target, exec, signal);
  const runDir = createRunDir(cwd, resolveArtifactsDir(cwd, config), config.target.name);
  await mkdir(runDir, { recursive: true });
  const currentPath = join(runDir, "current.png");
  await writeFile(currentPath, current);
  return { currentPath };
}

export async function runAudit(cwd: string, exec: Exec, signal?: AbortSignal): Promise<AuditReport> {
  const config = await loadConfig(cwd);
  const referencePath = resolveReferencePath(cwd, config);
  const startedAt = new Date().toISOString();
  const started = Date.now();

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
  const current = await captureTarget(config.target, exec, signal);

  const runDir = createRunDir(cwd, resolveArtifactsDir(cwd, config), config.target.name);

  const base = {
    threshold: config.compare.threshold,
    pixelThreshold: config.compare.pixelThreshold,
    mode: config.compare.mode ?? "strict",
    masks: config.compare.masks,
    baseline: config.baseline,
    target: config.target,
    referenceSha256: sha256(reference),
    currentSha256: sha256(current),
    startedAt,
  };

  try {
    const result = comparePngs(reference, current, config.compare);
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
