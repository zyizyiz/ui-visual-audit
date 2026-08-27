import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AdapterKind, AuditConfig, CompareConfig, TargetConfig } from "./types.ts";

const ADAPTERS = new Set<AdapterKind>(["generic", "android-adb", "ios-idevice"]);
type RawAuditConfig = Omit<Partial<AuditConfig>, "compare"> & {
  compare?: Partial<CompareConfig>;
};

export function normalizeConfig(raw: RawAuditConfig | undefined): AuditConfig {
  const compare = (raw?.compare ?? {}) as Partial<CompareConfig>;
  const mode = compare.mode ?? "strict";
  return {
    reference: raw?.reference ?? "",
    target: {
      name: raw?.target?.name ?? "",
      adapter: raw?.target?.adapter ?? "generic",
      command: raw?.target?.command,
      args: raw?.target?.args ?? [],
      deviceId: raw?.target?.deviceId,
      timeoutMs: raw?.target?.timeoutMs ?? 30_000,
    } satisfies TargetConfig,
    baseline: raw?.baseline,
    compare: {
      mode,
      threshold: compare.threshold ?? 0,
      pixelThreshold: compare.pixelThreshold ?? 0,
      includeAA: compare.includeAA ?? true,
      masks: Array.isArray(compare.masks) ? compare.masks : [],
    },
    artifactsDir: raw?.artifactsDir ?? ".ui-audit/runs",
    maxIterations: raw?.maxIterations ?? 8,
  };
}

function validateRatio(label: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`ui-audit: ${label} must be a finite number in [0, 1]`);
  }
}

export function validateConfig(config: AuditConfig, _cwd?: string): void {
  if (typeof config.reference !== "string" || config.reference.trim() === "") {
    throw new Error("ui-audit: config.reference must be a non-empty path string");
  }
  if (typeof config.target?.name !== "string" || config.target.name.trim() === "") {
    throw new Error("ui-audit: config.target.name must be a non-empty string");
  }
  if (!ADAPTERS.has(config.target.adapter)) {
    throw new Error(
      `ui-audit: unsupported adapter "${config.target.adapter}" (expected ${[...ADAPTERS].join(", ")})`,
    );
  }
  if (
    config.target.adapter === "generic" &&
    (typeof config.target.command !== "string" || config.target.command.trim() === "")
  ) {
    throw new Error("ui-audit: generic adapter requires config.target.command");
  }
  if (!Array.isArray(config.target.args) || config.target.args.some((arg) => typeof arg !== "string")) {
    throw new Error("ui-audit: config.target.args must be an array of strings");
  }
  if (
    config.target.timeoutMs !== undefined &&
    (!Number.isInteger(config.target.timeoutMs) || config.target.timeoutMs <= 0)
  ) {
    throw new Error("ui-audit: config.target.timeoutMs must be a positive integer");
  }
  validateRatio("config.compare.threshold", config.compare.threshold);
  validateRatio("config.compare.pixelThreshold", config.compare.pixelThreshold);
  if (config.compare.mode !== "strict" && config.compare.mode !== "tolerant") {
    throw new Error("ui-audit: config.compare.mode must be strict or tolerant");
  }
  if (
    config.compare.mode === "strict" &&
    (config.compare.threshold !== 0 || config.compare.pixelThreshold !== 0 || config.compare.includeAA !== true)
  ) {
    throw new Error(
      "ui-audit: strict comparison requires threshold=0, pixelThreshold=0, and includeAA=true",
    );
  }
  if (!Array.isArray(config.compare?.masks)) {
    throw new Error("ui-audit: config.compare.masks must be an array");
  }
  for (const [i, mask] of config.compare.masks.entries()) {
    if (
      !Number.isFinite(mask.x) ||
      !Number.isFinite(mask.y) ||
      !Number.isFinite(mask.width) ||
      !Number.isFinite(mask.height)
    ) {
      throw new Error(`ui-audit: mask[${i}] must have finite x/y/width/height numbers`);
    }
    if (mask.width <= 0 || mask.height <= 0) {
      throw new Error(`ui-audit: mask[${i}] width/height must be positive`);
    }
  }
  if (config.baseline) {
    const baseline = config.baseline;
    for (const key of [
      "deviceModel",
      "osVersion",
      "appState",
      "locale",
      "animationState",
      "networkState",
    ] as const) {
      if (baseline[key] !== undefined && (typeof baseline[key] !== "string" || baseline[key].trim() === "")) {
        throw new Error(`ui-audit: baseline.${key} must be a non-empty string`);
      }
    }
    if (baseline.viewport &&
      (!Number.isInteger(baseline.viewport.width) || baseline.viewport.width <= 0 ||
       !Number.isInteger(baseline.viewport.height) || baseline.viewport.height <= 0)) {
      throw new Error("ui-audit: baseline.viewport width/height must be positive integers");
    }
    if (baseline.devicePixelRatio !== undefined &&
      (!Number.isFinite(baseline.devicePixelRatio) || baseline.devicePixelRatio <= 0)) {
      throw new Error("ui-audit: baseline.devicePixelRatio must be positive");
    }
    if (baseline.fontAssets !== undefined &&
      (!Array.isArray(baseline.fontAssets) || baseline.fontAssets.some((font) => typeof font !== "string" || font.trim() === ""))) {
      throw new Error("ui-audit: baseline.fontAssets must be non-empty path strings");
    }
    if (baseline.colorScheme !== undefined && !["light", "dark"].includes(baseline.colorScheme)) {
      throw new Error("ui-audit: baseline.colorScheme must be light or dark");
    }
  }
  if (!Number.isInteger(config.maxIterations) || config.maxIterations <= 0) {
    throw new Error("ui-audit: config.maxIterations must be a positive integer");
  }
  if (typeof config.artifactsDir !== "string" || config.artifactsDir.trim() === "") {
    throw new Error("ui-audit: config.artifactsDir must be a non-empty path string");
  }
}

export async function loadConfig(cwd: string): Promise<AuditConfig> {
  const path = join(cwd, "ui-audit.config.json");
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    throw new Error(`ui-audit: cannot read config at ${path}: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object") {
    throw new Error(`ui-audit: config at ${path} must be a JSON object`);
  }
  const config = normalizeConfig(raw as Partial<AuditConfig>);
  validateConfig(config);
  return config;
}

export function resolveReferencePath(cwd: string, config: AuditConfig): string {
  return resolve(cwd, config.reference);
}

export function resolveArtifactsDir(cwd: string, config: AuditConfig): string {
  return resolve(cwd, config.artifactsDir);
}
