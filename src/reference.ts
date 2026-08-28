import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { PNG } from "pngjs";
import { loadConfig, normalizeConfig, validateConfig } from "./config.ts";
import type { AuditConfig } from "./types.ts";

export interface ReferenceImportResult {
  configPath: string;
  reference: string;
  referencePath: string;
  screen?: string;
  dimensions: { width: number; height: number };
  sha256: string;
}

export async function importReference(
  cwd: string,
  source: string,
  screen?: string,
): Promise<ReferenceImportResult> {
  return importReferenceBuffer(cwd, await readFile(resolve(cwd, source)), screen);
}

export async function importReferenceBuffer(
  cwd: string,
  image: Buffer,
  screen?: string,
): Promise<ReferenceImportResult> {
  const config = await loadConfig(cwd);
  const png = readPng(image);
  if (
    config.baseline?.viewport &&
    (config.baseline.viewport.width !== png.width || config.baseline.viewport.height !== png.height)
  ) {
    throw new Error(
      `ui-audit: imported reference ${png.width}x${png.height} does not match baseline viewport ${config.baseline.viewport.width}x${config.baseline.viewport.height}`,
    );
  }

  const configPath = join(cwd, "ui-audit.config.json");
  const raw = await readRawConfig(configPath);
  const filename = `${referenceSlug(screen ?? "reference")}-${sha256(image).slice(0, 8)}.png`;
  const referencePath = join(cwd, "design", "ui-audit", filename);
  const reference = relative(cwd, referencePath).split("\\").join("/");
  updateReference(raw, reference, screen);
  validateConfig(normalizeConfig(raw as Partial<AuditConfig>));

  await mkdir(dirname(referencePath), { recursive: true });
  await writeAtomically(referencePath, image);
  await writeAtomically(configPath, `${JSON.stringify(raw, null, 2)}\n`);

  return {
    configPath,
    reference,
    referencePath,
    screen,
    dimensions: { width: png.width, height: png.height },
    sha256: sha256(image),
  };
}

function readPng(image: Buffer): PNG {
  try {
    return PNG.sync.read(image);
  } catch (err) {
    throw new Error(`ui-audit: imported reference must be a valid PNG: ${(err as Error).message}`);
  }
}

async function readRawConfig(path: string): Promise<Record<string, unknown>> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("must be a JSON object");
    }
    return raw as Record<string, unknown>;
  } catch (err) {
    throw new Error(`ui-audit: cannot update config at ${path}: ${(err as Error).message}`);
  }
}

function updateReference(raw: Record<string, unknown>, reference: string, screen?: string): void {
  if (!screen) {
    raw.reference = reference;
    return;
  }

  const screens = Array.isArray(raw.screens) ? [...raw.screens] : [];
  const index = screens.findIndex(
    (entry) => entry && typeof entry === "object" && (entry as { name?: unknown }).name === screen,
  );
  if (index === -1) {
    screens.push({ name: screen, reference });
  } else {
    screens[index] = { ...(screens[index] as Record<string, unknown>), reference };
  }
  raw.screens = screens;
}

function referenceSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "reference";
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeAtomically(path: string, content: Buffer | string): Promise<void> {
  const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, path);
}
