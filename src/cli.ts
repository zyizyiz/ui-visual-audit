import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readLatestReport } from "./artifacts.ts";
import { buildAdapterCommand, createRealExec } from "./capture.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import { stopAutoRepair } from "./repair.ts";
import { captureCurrent, runAudit } from "./runner.ts";
import { readRepairState, repairStatePath } from "./state.ts";
import type { AuditReport } from "./types.ts";

export const CLI_EXIT = { ok: 0, difference: 1, error: 2 } as const;

interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
}

interface ParsedArgs {
  command: string;
  cwd: string;
  json: boolean;
}

function parseArgs(args: string[], processCwd: string): ParsedArgs {
  let command = "help";
  let cwd = processCwd;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") command = "help";
    else if (arg === "--json") json = true;
    else if (arg === "--cwd") {
      const value = args[++i];
      if (!value) throw new Error("ui-audit: --cwd requires a path");
      cwd = value;
    } else if (!arg.startsWith("-") && command === "help") command = arg;
    else throw new Error(`ui-audit: unknown argument ${arg}`);
  }
  return { command, cwd, json };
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

function output(io: CliIO, json: boolean, value: unknown, text: string): void {
  io.stdout(json ? JSON.stringify(value, null, 2) : text);
}

async function setup(cwd: string): Promise<Record<string, unknown>> {
  const config = await loadConfig(cwd);
  const referencePath = resolveReferencePath(cwd, config);
  const referenceExists = await access(referencePath).then(() => true).catch(() => false);
  if (!referenceExists) throw new Error(`ui-audit: reference is missing: ${referencePath}`);
  const built = config.target.adapter === "ios-idevice"
    ? { command: "idevicescreenshot", args: ["[temporary-output-prefix]"] }
    : buildAdapterCommand(config.target);
  return {
    ready: true,
    referencePath,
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
        output(io, parsed.json, { commands: ["setup", "capture", "compare", "report", "status", "stop"] },
          "Usage: uiva <setup|capture|compare|report|status|stop> [--json] [--cwd PATH]");
        return CLI_EXIT.ok;
      case "setup": {
        const result = await setup(parsed.cwd);
        output(io, parsed.json, result, Object.entries(result).map(([key, value]) => `${key}: ${value}`).join("\n"));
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
