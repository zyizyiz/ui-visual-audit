import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import type { AuditConfig, AuditReport, FlowReport } from "./types.ts";

export function sanitizeSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "target";
}

export function runDirName(timestamp: string, slug: string): string {
  return `${timestamp}-${slug}`;
}

export async function writeArtifacts(
  runDir: string,
  referenceBuffer: Buffer,
  currentBuffer: Buffer,
  overlayBuffer: Buffer | null,
  diffBuffer: Buffer | null,
): Promise<{ referencePath: string; currentPath: string; overlayPath: string; diffPath: string }> {
  await mkdir(runDir, { recursive: true });
  const referencePath = join(runDir, "reference.png");
  const currentPath = join(runDir, "current.png");
  const overlayPath = join(runDir, "overlay.png");
  const diffPath = join(runDir, "diff.png");

  await writeFile(referencePath, referenceBuffer);
  await writeFile(currentPath, currentBuffer);
  if (overlayBuffer) await writeFile(overlayPath, overlayBuffer);
  if (diffBuffer) await writeFile(diffPath, diffBuffer);

  return { referencePath, currentPath, overlayPath, diffPath };
}

export async function readLatestReport(cwd: string): Promise<AuditReport> {
  const config = await loadConfig(cwd);
  const runsDir = resolve(cwd, config.artifactsDir);
  let entries;
  try {
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch {
    throw new Error(`ui-audit: no runs directory at ${runsDir}; run /ui-audit compare first`);
  }

  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  for (let i = dirs.length - 1; i >= 0; i--) {
    const reportPath = join(runsDir, dirs[i], "report.json");
    try {
      return JSON.parse(await readFile(reportPath, "utf8")) as AuditReport;
    } catch {
      // Skip run directories without a valid report.
    }
  }
  throw new Error(`ui-audit: no report.json found under ${runsDir}`);
}

export async function readLatestFlowReport(cwd: string): Promise<FlowReport> {
  const config = await loadConfig(cwd);
  const runsDir = resolve(cwd, config.artifactsDir);
  let entries;
  try {
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch {
    throw new Error(`ui-audit: no runs directory at ${runsDir}; run /ui-audit flow first`);
  }

  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  for (let i = dirs.length - 1; i >= 0; i--) {
    const reportPath = join(runsDir, dirs[i], "flow-report.json");
    try {
      return JSON.parse(await readFile(reportPath, "utf8")) as FlowReport;
    } catch {
      // Skip run directories without a valid flow report.
    }
  }
  throw new Error(`ui-audit: no flow-report.json found under ${runsDir}`);
}
