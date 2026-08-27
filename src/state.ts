import { mkdir, rename, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { AuditConfig } from "./types.ts";

export type RepairStatus = "running" | "paused" | "completed" | "exhausted";
export type RepairPhase = "idle" | "capturing" | "queued" | "editing";

export interface RepairState {
  version: 1;
  status: RepairStatus;
  cwd: string;
  targetName: string;
  reference: string;
  configFingerprint: string;
  runId: string;
  iteration: number;
  maxIterations: number;
  phase: RepairPhase;
  awaitingComparison: boolean;
  lastReportPath: string | null;
  lastDiffRatio: number | null;
  pauseReason?: string;
  lastError?: string;
  startedAt: string;
  updatedAt: string;
}

export function repairStatePath(cwd: string): string {
  return join(cwd, ".ui-audit", "state.json");
}

export async function readRepairState(cwd: string): Promise<RepairState | null> {
  try {
    const parsed = JSON.parse(await readFile(repairStatePath(cwd), "utf8")) as unknown;
    return isRepairState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function writeRepairState(cwd: string, state: RepairState): Promise<void> {
  const path = repairStatePath(cwd);
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(join(cwd, ".ui-audit"), { recursive: true });
  await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(tempPath, path);
}

export interface ManualFixState {
  version: 1;
  configFingerprint: string;
  iteration: number;
}

function manualFixStatePath(cwd: string): string {
  return join(cwd, ".ui-audit", "manual-fix.json");
}

export async function readManualFixState(cwd: string): Promise<ManualFixState | null> {
  try {
    const value = JSON.parse(await readFile(manualFixStatePath(cwd), "utf8")) as Partial<ManualFixState>;
    return value.version === 1 && typeof value.configFingerprint === "string" && Number.isInteger(value.iteration)
      ? value as ManualFixState
      : null;
  } catch {
    return null;
  }
}

export async function writeManualFixState(cwd: string, state: ManualFixState): Promise<void> {
  const path = manualFixStatePath(cwd);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(join(cwd, ".ui-audit"), { recursive: true });
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

export function configFingerprint(config: AuditConfig): string {
  const canonical = stableStringify(config);
  return createHash("sha256").update(canonical).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function isRepairState(value: unknown): value is RepairState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<RepairState>;
  return (
    state.version === 1 &&
    typeof state.status === "string" &&
    ["running", "paused", "completed", "exhausted"].includes(state.status) &&
    typeof state.cwd === "string" &&
    typeof state.targetName === "string" &&
    typeof state.reference === "string" &&
    typeof state.configFingerprint === "string" &&
    typeof state.runId === "string" &&
    Number.isInteger(state.iteration) &&
    Number.isInteger(state.maxIterations) &&
    typeof state.phase === "string" &&
    ["idle", "capturing", "queued", "editing"].includes(state.phase) &&
    typeof state.awaitingComparison === "boolean" &&
    (state.lastReportPath === null || typeof state.lastReportPath === "string") &&
    (state.lastDiffRatio === null || typeof state.lastDiffRatio === "number") &&
    typeof state.startedAt === "string" &&
    typeof state.updatedAt === "string"
  );
}
