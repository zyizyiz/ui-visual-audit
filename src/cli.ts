import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readLatestFlowReport, readLatestReport } from "./artifacts.ts";
import { buildAdapterCommand, createRealExec } from "./capture.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import { stopAutoRepair } from "./repair.ts";
import { importReference } from "./reference.ts";
import { captureCurrent, runAudit, runFlow } from "./runner.ts";
import { readRepairState, repairStatePath } from "./state.ts";
import type { AuditReport, FlowReport } from "./types.ts";

export const CLI_EXIT = { ok: 0, difference: 1, error: 2 } as const;

interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
}
interface ParsedArgs {
  command: string;
  cwd: string;
  json: boolean;
  screen?: string;
  source?: string;
}

function parseArgs(args: string[], processCwd: string): ParsedArgs {
  let command = "help";
  let cwd = processCwd;
  let json = false;
  let screen: string | undefined;
  let source: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") command = "help";
    else if (arg === "--json") json = true;
    else if (arg === "--cwd") {
      const value = args[++i];
      if (!value) throw new Error("ui-audit: --cwd requires a path");
      cwd = value;
    } else if (arg === "--screen") {
      const value = args[++i];
      if (!value) throw new Error("ui-audit: --screen requires a screen name");
      screen = value;
    } else if (arg === "--source") {
      const value = args[++i];
      if (!value) throw new Error("ui-audit: --source requires a PNG path");
      source = value;
    } else if (!arg.startsWith("-") && command === "help") command = arg;
    else throw new Error(`ui-audit: unknown argument ${arg}`);
  }
  return { command, cwd, json, screen, source };
}

export function reportSummary(report: AuditReport): string {
  const lines = [
    `${report.passed ? "PASS" : "FAIL"}: ${(report.diffRatio * 100).toFixed(4)}% differing pixels (${report.mode})`,
    `dimensions: ${report.dimensions.width}x${report.dimensions.height}`,
    `diff pixels: ${report.diffPixels} of ${report.comparedPixels}; masked: ${report.maskedPixels}`,
  ];
  if (report.differingBounds) {
    const b = report.differingBounds;
    lines.push(`differing region: x=${b.x} y=${b.y} w=${b.width} h=${b.height}`);
  }
  if (report.error) lines.push(`error: ${report.error}`);
  lines.push(`report: ${join(dirname(report.referencePath), "report.json")}`);
  if (report.diffPath) lines.push(`diff: ${report.diffPath}`);
  if (report.overlayPath) lines.push(`overlay: ${report.overlayPath}`);
  return lines.join("\n");
}

export function flowSummary(flow: FlowReport): string {
  const passed = flow.screens.filter((screen) => screen.report?.passed).length;
  const lines = [
    `${flow.passed ? "PASS" : "FAIL"}: ${passed}/${flow.screens.length} screens passed`,
  ];
  for (const screen of flow.screens) {
    const report = screen.report;
    const status = report?.passed ? "PASS" : screen.error || report?.error ? "ERROR" : "FAIL";
    const ratio = report ? `${(report.diffRatio * 100).toFixed(4)}%` : "n/a";
    lines.push(`- ${screen.name}: ${status} (${ratio})`);
    if (screen.error) lines.push(`  error: ${screen.error}`);
    if (report?.diffPath) lines.push(`  diff: ${report.diffPath}`);
    if (report?.overlayPath) lines.push(`  overlay: ${report.overlayPath}`);
    if (report) lines.push(`  report: ${join(dirname(report.referencePath), "report.json")}`);
  }
  if (flow.error) lines.push(`error: ${flow.error}`);
  lines.push(`flow report: ${join(flow.flowDir, "flow-report.json")}`);
  return lines.join("\n");
}

function output(io: CliIO, json: boolean, value: unknown, text: string): void {
  io.stdout(json ? JSON.stringify(value, null, 2) : text);
}

async function setup(cwd: string): Promise<Record<string, unknown>> {
  const config = await loadConfig(cwd);
  const referencePath = resolveReferencePath(cwd, config);
  const referenceExists = await access(referencePath).then(() => true).catch(() => false);
  if (!referenceExists) throw new Error(`ui-audit: reference is missing: ${referencePath}`);
  const screenReferences = await Promise.all((config.screens ?? []).map(async (screen) => {
    const path = resolve(cwd, screen.reference);
    const exists = await access(path).then(() => true).catch(() => false);
    if (!exists) throw new Error(`ui-audit: screen reference is missing: ${path}`);
    return { name: screen.name, referencePath: path };
  }));
  const built = config.target.adapter === "ios-idevice"
    ? { command: "idevicescreenshot", args: ["[temporary-output-prefix]"] }
    : buildAdapterCommand(config.target);
  return {
    ready: true,
    referencePath,
    screenReferences,
    adapter: config.target.adapter,
    captureCommand: [built.command, ...built.args].join(" "),
    mode: config.compare.mode,
    timeoutMs: config.target.timeoutMs,
    artifactsDir: resolveArtifactsDir(cwd, config),
  };
}

export async function runCli(
  args: string[],
  io: CliIO = { stdout: console.log, stderr: console.error },
  processCwd = process.cwd(),
): Promise<number> {
  try {
    const parsed = parseArgs(args, processCwd);
    const exec = createRealExec();
    switch (parsed.command) {
      case "help":
        output(io, parsed.json, { commands: ["setup", "reference", "capture", "compare", "flow", "flow-report", "report", "status", "stop"] },
          "Usage: uiva <setup|reference|capture|compare|flow|flow-report|report|status|stop> [--json] [--cwd PATH] [--screen NAME] [reference: --source PNG]");
        return CLI_EXIT.ok;
      case "setup": {
        const result = await setup(parsed.cwd);
        output(io, parsed.json, result, Object.entries(result).map(([key, value]) => `${key}: ${value}`).join("\n"));
        return CLI_EXIT.ok;
      }
      case "reference": {
        if (!parsed.source) throw new Error("ui-audit: reference requires --source PNG");
        const result = await importReference(parsed.cwd, parsed.source, parsed.screen);
        output(io, parsed.json, result, `Imported reference: ${result.referencePath}`);
        return CLI_EXIT.ok;
      }
      case "capture": {
        const result = await captureCurrent(parsed.cwd, exec);
        output(io, parsed.json, result, `Captured: ${result.currentPath}`);
        return CLI_EXIT.ok;
      }
      case "compare": {
        const report = await runAudit(parsed.cwd, exec);
        output(io, parsed.json, report, reportSummary(report));
        return report.error ? CLI_EXIT.error : report.passed ? CLI_EXIT.ok : CLI_EXIT.difference;
      }
      case "flow": {
        const flow = await runFlow(parsed.cwd, exec, undefined, parsed.screen);
        output(io, parsed.json, flow, flowSummary(flow));
        return flow.error ? CLI_EXIT.error : flow.passed ? CLI_EXIT.ok : CLI_EXIT.difference;
      }
      case "flow-report": {
        const flow = await readLatestFlowReport(parsed.cwd);
        output(io, parsed.json, flow, flowSummary(flow));
        return flow.error ? CLI_EXIT.error : flow.passed ? CLI_EXIT.ok : CLI_EXIT.difference;
      }
      case "report": {
        const report = await readLatestReport(parsed.cwd);
        output(io, parsed.json, report, reportSummary(report));
        return report.error ? CLI_EXIT.error : report.passed ? CLI_EXIT.ok : CLI_EXIT.difference;
      }
      case "status": {
        const state = await readRepairState(parsed.cwd);
        const result = { statePath: repairStatePath(parsed.cwd), state };
        output(io, parsed.json, result, state ? `UI audit repair: ${state.status} (${state.iteration}/${state.maxIterations})` : "UI audit repair: no state");
        return CLI_EXIT.ok;
      }
      case "stop": {
        const state = await stopAutoRepair(parsed.cwd);
        output(io, parsed.json, state, `UI audit paused: ${state.pauseReason}`);
        return CLI_EXIT.ok;
      }
      default:
        throw new Error(`ui-audit: unknown command ${parsed.command}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(args.includes("--json") ? JSON.stringify({ error: message }, null, 2) : message);
    return CLI_EXIT.error;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (invokedPath === import.meta.url) process.exitCode = await runCli(process.argv.slice(2));
