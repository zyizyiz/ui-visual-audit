import { dirname, join, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { type Exec } from "./capture.ts";
import { runAudit } from "./runner.ts";
import { configFingerprint, readRepairState, writeRepairState, type RepairState } from "./state.ts";
import type { AuditReport } from "./types.ts";

const activeCaptures = new Map<string, AbortController>();
const stateLocks = new Map<string, Promise<unknown>>();

export type RepairTransition =
  | { kind: "completed"; state: RepairState; report: AuditReport }
  | { kind: "prompt"; state: RepairState; report: AuditReport }
  | { kind: "paused"; state: RepairState; error: string }
  | { kind: "exhausted"; state: RepairState };

export async function startAutoRepair(cwd: string, exec: Exec, signal?: AbortSignal): Promise<RepairTransition> {
  const config = await loadConfig(cwd);
  const state = await withStateLock(cwd, async () => {
    const existing = await readRepairState(cwd);
    if (existing?.status === "running") {
      throw new Error("ui-audit: an automatic repair is already running; use /ui-audit stop before starting another");
    }
    const now = new Date().toISOString();
    const created: RepairState = {
      version: 1,
      status: "running",
      cwd,
      targetName: config.target.name,
      reference: config.reference,
      configFingerprint: configFingerprint(config),
      runId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      iteration: 0,
      maxIterations: config.maxIterations,
      phase: "capturing",
      awaitingComparison: false,
      lastReportPath: null,
      lastDiffRatio: null,
      startedAt: now,
      updatedAt: now,
    };
    await writeRepairState(cwd, created);
    return created;
  });
  return runComparison(state, exec, signal);
}

export async function resumeAutoRepair(cwd: string, exec: Exec, signal?: AbortSignal): Promise<RepairTransition> {
  const config = await loadConfig(cwd);
  const resuming = await withStateLock(cwd, async () => {
    const state = await readRepairState(cwd);
    if (!state) throw new Error("ui-audit: no repair state found; start with /ui-audit fix --auto");
    if (state.status !== "paused") throw new Error(`ui-audit: repair is ${state.status}; only paused repairs can resume`);
    if (resolve(state.cwd) !== resolve(cwd)) {
      throw new Error("ui-audit: repair state belongs to a different project; start a new repair");
    }
    if (state.configFingerprint !== configFingerprint(config)) {
      throw new Error("ui-audit: configuration changed since this repair paused; start a new repair");
    }
    const next: RepairState = {
      ...state,
      status: "running",
      phase: "capturing",
      awaitingComparison: false,
      pauseReason: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    await writeRepairState(cwd, next);
    return next;
  });
  return runComparison(resuming, exec, signal);
}

export async function stopAutoRepair(cwd: string): Promise<RepairState> {
  return withStateLock(cwd, async () => {
    const state = await readRepairState(cwd);
    if (!state) throw new Error("ui-audit: no repair state found");
    if (state.status !== "running") throw new Error(`ui-audit: repair is ${state.status}, not running`);
    const paused = pause(state, "stopped by user");
    await writeRepairState(cwd, paused);
    activeCaptures.get(resolve(cwd))?.abort();
    return paused;
  });
}

export async function settleAutoRepair(cwd: string, exec: Exec, signal?: AbortSignal): Promise<RepairTransition | null> {
  const comparing = await withStateLock(cwd, async () => {
    const state = await readRepairState(cwd);
    if (!state || state.status !== "running" || state.phase !== "editing" || !state.awaitingComparison) return null;
    const next: RepairState = {
      ...state,
      phase: "capturing",
      awaitingComparison: false,
      updatedAt: new Date().toISOString(),
    };
    await writeRepairState(cwd, next);
    return next;
  });
  if (!comparing) return null;
  return runComparison(comparing, exec, signal);
}

export async function beginQueuedRepairPrompt(cwd: string): Promise<RepairState | null> {
  return withStateLock(cwd, async () => {
    const state = await readRepairState(cwd);
    if (!state || state.status !== "running" || state.phase !== "queued") return state;
    const editing: RepairState = {
      ...state,
      phase: "editing",
      awaitingComparison: true,
      updatedAt: new Date().toISOString(),
    };
    await writeRepairState(cwd, editing);
    return editing;
  });
}

export async function pauseInterruptedRepair(cwd: string): Promise<RepairState | null> {
  return withStateLock(cwd, async () => {
    const state = await readRepairState(cwd);
    if (!state || state.status !== "running") return state;
    const paused = pause(state, "Pi session restarted before automatic verification");
    await writeRepairState(cwd, paused);
    return paused;
  });
}

async function runComparison(state: RepairState, exec: Exec, signal?: AbortSignal): Promise<RepairTransition> {
  const capturing = {
    ...state,
    status: "running" as const,
    phase: "capturing" as const,
    awaitingComparison: false,
    updatedAt: new Date().toISOString(),
  };
  const controller = new AbortController();
  activeCaptures.set(resolve(capturing.cwd), controller);
  try {
    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const report = await runAudit(capturing.cwd, exec, combinedSignal);
    return commitComparison(capturing, report);
  } catch (err) {
    const message = (err as Error).message;
    return withStateLock(capturing.cwd, async () => {
      const persisted = await readRepairState(capturing.cwd);
      if (!isCurrentCapture(persisted, capturing)) {
        return {
          kind: "paused",
          state: persisted ?? pause(capturing, message),
          error: persisted?.pauseReason ?? message,
        };
      }
      const paused = pause(capturing, message);
      await writeRepairState(capturing.cwd, paused);
      return { kind: "paused", state: paused, error: message };
    });
  } finally {
    if (activeCaptures.get(resolve(capturing.cwd)) === controller) {
      activeCaptures.delete(resolve(capturing.cwd));
    }
  }
}

async function commitComparison(capturing: RepairState, report: AuditReport): Promise<RepairTransition> {
  return withStateLock(capturing.cwd, async () => {
    const persisted = await readRepairState(capturing.cwd);
    if (!isCurrentCapture(persisted, capturing)) {
      return {
        kind: "paused",
        state: persisted ?? pause(capturing, "repair state disappeared during capture"),
        error: persisted?.pauseReason ?? "repair was stopped during capture",
      };
    }
    const updated = {
      ...capturing,
      lastReportPath: join(dirname(report.referencePath), "report.json"),
      lastDiffRatio: report.diffRatio,
      updatedAt: new Date().toISOString(),
      lastError: undefined,
    };

    if (report.passed) {
      const completed: RepairState = { ...updated, status: "completed", phase: "idle", awaitingComparison: false };
      await writeRepairState(capturing.cwd, completed);
      return { kind: "completed", state: completed, report };
    }
    if (report.error) {
      const paused = pause(updated, report.error);
      await writeRepairState(capturing.cwd, paused);
      return { kind: "paused", state: paused, error: report.error };
    }
    if (updated.iteration >= updated.maxIterations) {
      const exhausted: RepairState = { ...updated, status: "exhausted", phase: "idle", awaitingComparison: false };
      await writeRepairState(capturing.cwd, exhausted);
      return { kind: "exhausted", state: exhausted };
    }
    const prompting: RepairState = {
      ...updated,
      iteration: updated.iteration + 1,
      status: "running",
      phase: "queued",
      awaitingComparison: false,
    };
    await writeRepairState(capturing.cwd, prompting);
    return { kind: "prompt", state: prompting, report };
  });
}

function withStateLock<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
  const key = resolve(cwd);
  const previous = stateLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  stateLocks.set(key, next);
  return next.finally(() => {
    if (stateLocks.get(key) === next) stateLocks.delete(key);
  });
}

function isCurrentCapture(persisted: RepairState | null, capture: RepairState): boolean {
  return persisted?.runId === capture.runId && persisted.status === "running" && persisted.phase === "capturing";
}

function pause(state: RepairState, reason: string): RepairState {
  return {
    ...state,
    status: "paused",
    phase: "idle",
    awaitingComparison: false,
    pauseReason: reason,
    lastError: reason,
    updatedAt: new Date().toISOString(),
  };
}
