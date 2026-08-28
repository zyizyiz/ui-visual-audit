import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AdapterKind, AuditConfig, CompareConfig, NavigateStep, RegionOfInterest, ScreenConfig, TargetConfig } from "./types.ts";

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
      regionsOfInterest: Array.isArray(compare.regionsOfInterest) ? compare.regionsOfInterest : undefined,
    },
    screens: raw?.screens,
    artifactsDir: raw?.artifactsDir ?? ".ui-audit/runs",
    maxIterations: raw?.maxIterations ?? 8,
  };
}

function validateRatio(label: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`ui-audit: ${label} must be a finite number in [0, 1]`);
  }
}

function validateRect(label: string, rect: unknown): void {
  const r = rect as Partial<RegionOfInterest>;
  if (!r || typeof r !== "object") {
    throw new Error(`ui-audit: ${label} must be an object`);
  }
  if (
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.width) ||
    !Number.isFinite(r.height)
  ) {
    throw new Error(`ui-audit: ${label} must have finite x/y/width/height numbers`);
  }
  if ((r.width as number) <= 0 || (r.height as number) <= 0) {
    throw new Error(`ui-audit: ${label} width/height must be positive`);
  }
}

function validateNavigateStep(label: string, step: unknown): void {
  const s = step as Partial<NavigateStep> & { args?: unknown; command?: unknown };
  if (!s || typeof s !== "object") throw new Error(`ui-audit: ${label} must be an object`);
  switch (s.type) {
    case "tap":
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) {
        throw new Error(`ui-audit: ${label} tap requires finite x/y numbers`);
      }
      return;
    case "swipe":
      if (
        !Number.isFinite(s.x1) ||
        !Number.isFinite(s.y1) ||
        !Number.isFinite(s.x2) ||
        !Number.isFinite(s.y2)
      ) {
        throw new Error(`ui-audit: ${label} swipe requires finite x1/y1/x2/y2 numbers`);
      }
      if (s.durationMs !== undefined && (!Number.isInteger(s.durationMs) || (s.durationMs as number) <= 0)) {
        throw new Error(`ui-audit: ${label} swipe durationMs must be a positive integer`);
      }
      return;
    case "key":
      if (
        !(typeof s.key === "number" && Number.isInteger(s.key)) &&
        !["back", "home", "enter"].includes(s.key as string)
      ) {
        throw new Error(`ui-audit: ${label} key must be an integer keycode or back/home/enter`);
      }
      return;
    case "text":
      if (typeof s.value !== "string" || s.value === "") {
        throw new Error(`ui-audit: ${label} text requires a non-empty value`);
      }
      return;
    case "command":
      if (typeof s.command !== "string" || s.command.trim() === "") {
        throw new Error(`ui-audit: ${label} command requires a non-empty command`);
      }
      if (s.args !== undefined && (!Array.isArray(s.args) || s.args.some((arg) => typeof arg !== "string"))) {
        throw new Error(`ui-audit: ${label} command args must be an array of strings`);
      }
      return;
    default:
      throw new Error(`ui-audit: ${label} has unsupported type "${String(s.type)}"`);
  }
}

function validateScreen(screen: ScreenConfig, index: number): void {
  const label = `config.screens[${index}]`;
  if (!screen || typeof screen !== "object") {
    throw new Error(`ui-audit: ${label} must be an object`);
  }
  if (typeof screen.name !== "string" || screen.name.trim() === "") {
    throw new Error(`ui-audit: ${label}.name must be a non-empty string`);
  }
  if (typeof screen.reference !== "string" || screen.reference.trim() === "") {
    throw new Error(`ui-audit: ${label}.reference must be a non-empty path string`);
  }
  if (screen.navigate !== undefined) {
    if (!Array.isArray(screen.navigate)) {
      throw new Error(`ui-audit: ${label}.navigate must be an array`);
    }
    screen.navigate.forEach((step, stepIndex) => validateNavigateStep(`${label}.navigate[${stepIndex}]`, step));
  }
  if (screen.regionsOfInterest !== undefined) {
    if (!Array.isArray(screen.regionsOfInterest)) {
      throw new Error(`ui-audit: ${label}.regionsOfInterest must be an array`);
    }
    screen.regionsOfInterest.forEach((region, regionIndex) =>
      validateRect(`${label}.regionsOfInterest[${regionIndex}]`, region),
    );
  }
  if (screen.masks !== undefined) {
    if (!Array.isArray(screen.masks)) {
      throw new Error(`ui-audit: ${label}.masks must be an array`);
    }
    screen.masks.forEach((mask, maskIndex) => validateRect(`${label}.masks[${maskIndex}]`, mask));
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
    validateRect(`config.compare.masks[${i}]`, mask);
  }
  if (config.compare.regionsOfInterest !== undefined) {
    if (!Array.isArray(config.compare.regionsOfInterest)) {
      throw new Error("ui-audit: config.compare.regionsOfInterest must be an array");
    }
    for (const [i, region] of config.compare.regionsOfInterest.entries()) {
      validateRect(`config.compare.regionsOfInterest[${i}]`, region);
    }
  }
  if (config.screens !== undefined) {
    if (!Array.isArray(config.screens) || config.screens.length === 0) {
      throw new Error("ui-audit: config.screens must be a non-empty array when present");
    }
    config.screens.forEach((screen, screenIndex) => validateScreen(screen, screenIndex));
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
