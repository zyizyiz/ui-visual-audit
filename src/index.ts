import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readLatestReport } from "./artifacts.ts";
import { buildAdapterCommand, createRealExec } from "./capture.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import { beginQueuedRepairPrompt, pauseInterruptedRepair, resumeAutoRepair, settleAutoRepair, startAutoRepair, stopAutoRepair, type RepairTransition } from "./repair.ts";
import { captureCurrent, runAudit } from "./runner.ts";
import { configFingerprint, readManualFixState, writeManualFixState } from "./state.ts";
import type { AuditReport } from "./types.ts";
import { reportSummary } from "./cli.ts";

function reportPath(report: AuditReport): string {
  return join(dirname(report.referencePath), "report.json");
}

function formatSummary(report: AuditReport): string {
  return reportSummary(report);
}

function buildFixPrompt(report: AuditReport, iteration: number, max: number, automatic: boolean): string {
  const b = report.differingBounds;
  const bounds = b ? `x=${b.x} y=${b.y} w=${b.width} h=${b.height}` : "none";
  return [
    `UI audit repair iteration ${iteration}/${max}.`,
    `Result: FAIL - ${(report.diffRatio * 100).toFixed(4)}% differing pixels in ${report.mode} mode.`,
    `Differing region: ${bounds}.`,
    "",
    "Read these artifacts before editing:",
    `- diff.png: ${report.diffPath}`,
    `- overlay.png: ${report.overlayPath}`,
    `- report.json: ${reportPath(report)}`,
    "",
    "Make one coherent UI edit batch only. Preserve the pinned device, viewport, DPR, fonts, locale, color scheme, app state, and animations.",
    automatic
      ? "When this turn ends, UI Audit will capture and strictly compare again. Do not claim success without that report."
      : "Rerun ui_audit_compare after editing; do not claim success without a passing report.",
  ].join("\n");
}

function transitionMessage(transition: RepairTransition): string {
  switch (transition.kind) {
    case "completed":
      return `UI audit completed.\n${formatSummary(transition.report)}`;
    case "prompt":
      return `UI audit repair ${transition.state.iteration}/${transition.state.maxIterations} queued.\n${formatSummary(transition.report)}`;
    case "paused":
      return `UI audit paused: ${transition.error}`;
    case "exhausted":
      return `UI audit exhausted ${transition.state.maxIterations} repair iterations; inspect ${transition.state.lastReportPath}`;
  }
}

export default function (pi: ExtensionAPI) {
  const exec = createRealExec();
  let settling = false;

  async function queueAutomaticPrompt(transition: RepairTransition): Promise<void> {
    if (transition.kind !== "prompt") return;
    pi.sendUserMessage(
      buildFixPrompt(transition.report, transition.state.iteration, transition.state.maxIterations, true),
      { deliverAs: "followUp" },
    );
  }

  pi.on("agent_end", async (_event, ctx) => {
    if (settling) return;
    settling = true;
    try {
      const transition = await settleAutoRepair(ctx.cwd, exec, ctx.signal);
      if (!transition) return;
      ctx.ui.notify(transitionMessage(transition), transition.kind === "paused" || transition.kind === "exhausted" ? "warning" : "info");
      await queueAutomaticPrompt(transition);
    } finally {
      settling = false;
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    const state = await pauseInterruptedRepair(ctx.cwd);
    if (state?.status === "paused" && state.pauseReason?.includes("restarted")) {
      ctx.ui.notify(`ui-audit: paused interrupted repair; run /ui-audit resume after the device is ready`, "warning");
    }
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    const state = await beginQueuedRepairPrompt(ctx.cwd);
    if (!state) return;
    return {
      systemPrompt: `${ctx.getSystemPrompt()}\n\nUI Audit status: ${state.status}; iteration ${state.iteration}/${state.maxIterations}; latest report ${state.lastReportPath ?? "none"}.`,
    };
  });

  pi.registerTool({
    name: "ui_audit_compare",
    label: "UI Audit Compare",
    description: "Capture and strictly pixel-compare the configured UI target with its reference. Read diff.png, overlay.png, and report.json before editing source.",
    promptSnippet: "Capture and pixel-compare the running UI against the configured reference",
    promptGuidelines: [
      "Use ui_audit_compare after each UI edit batch.",
      "Read diff.png, overlay.png, and report.json before making the next edit.",
      "A strict pass is zero differing pixels outside explicit masks.",
    ],
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal, _onUpdate, ctx) {
      try {
        const report = await runAudit(ctx.cwd, exec, signal);
        return { content: [{ type: "text", text: formatSummary(report) }], details: { report } };
      } catch (err) {
        const message = `ui-audit: ${(err as Error).message}`;
        return { content: [{ type: "text", text: message }], details: { error: (err as Error).message } };
      }
    },
  });

  pi.registerTool({
    name: "ui_audit_stop",
    label: "UI Audit Stop",
    description: "Pause the currently running automatic UI repair and cancel an in-progress capture.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      try {
        const state = await stopAutoRepair(ctx.cwd);
        return {
          content: [{ type: "text", text: `UI audit paused: ${state.pauseReason}` }],
          details: { state },
        };
      } catch (err) {
        const message = `ui-audit: ${(err as Error).message}`;
        return { content: [{ type: "text", text: message }], details: { error: (err as Error).message } };
      }
    },
  });

  pi.registerTool({
    name: "ui_audit_latest",
    label: "UI Audit Latest",
    description: "Load the latest UI audit report without capturing again.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      try {
        const report = await readLatestReport(ctx.cwd);
        return { content: [{ type: "text", text: formatSummary(report) }], details: { report } };
      } catch (err) {
        const message = `ui-audit: ${(err as Error).message}`;
        return { content: [{ type: "text", text: message }], details: { error: (err as Error).message } };
      }
    },
  });

  pi.registerTool({
    name: "ui_audit_repair",
    label: "UI Audit Repair",
    description: "Explicitly start the bounded automatic UI repair loop. It captures, compares, then asks the agent for one edit batch per iteration.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal, _onUpdate, ctx) {
      const transition = await startAutoRepair(ctx.cwd, exec, signal);
      await queueAutomaticPrompt(transition);
      return { content: [{ type: "text", text: transitionMessage(transition) }], details: { transition } };
    },
  });

  pi.registerTool({
    name: "ui_audit_resume",
    label: "UI Audit Resume",
    description: "Resume a paused automatic UI repair only after the device and UI state are ready.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal, _onUpdate, ctx) {
      const transition = await resumeAutoRepair(ctx.cwd, exec, signal);
      await queueAutomaticPrompt(transition);
      return { content: [{ type: "text", text: transitionMessage(transition) }], details: { transition } };
    },
  });

  pi.registerCommand("ui-audit", {
    description: "UI visual audit: setup, capture, compare, report, fix, resume, stop",
    async handler(args, ctx) {
      const [sub, option] = args.trim().split(/\s+/).filter(Boolean);
      const cwd = ctx.cwd;
      const notify = (text: string, level: "info" | "warning" | "error" = "info") => ctx.ui.notify(text, level);

      try {
        switch (sub) {
          case undefined:
          case "help":
            notify([
              "/ui-audit setup       - validate config, reference, and capture command",
              "/ui-audit capture     - capture the target",
              "/ui-audit compare     - capture and compare",
              "/ui-audit report      - show latest report",
              "/ui-audit fix         - queue one repair prompt",
              "/ui-audit fix --auto  - start bounded automatic repair",
              "/ui-audit resume      - resume a paused automatic repair",
              "/ui-audit stop        - pause automatic repair",
            ].join("\n"));
            return;

          case "setup": {
            const config = await loadConfig(cwd);
            const referencePath = resolveReferencePath(cwd, config);
            const refExists = await access(referencePath).then(() => true).catch(() => false);
            const command = config.target.adapter === "ios-idevice"
              ? "idevicescreenshot [temporary-output-prefix]"
              : (() => {
                const built = buildAdapterCommand(config.target);
                return `${built.command} ${built.args.join(" ")}`;
              })();
            notify([
              `reference: ${referencePath}${refExists ? " (ok)" : " (MISSING)"}`,
              `adapter: ${config.target.adapter}`,
              `capture command: ${command}`,
              `mode: ${config.compare.mode}; timeout: ${config.target.timeoutMs}ms`,
              `artifacts: ${resolveArtifactsDir(cwd, config)}`,
            ].join("\n"));
            return;
          }

          case "capture":
            notify(`Captured: ${(await captureCurrent(cwd, exec)).currentPath}`);
            return;

          case "compare": {
            const report = await runAudit(cwd, exec);
            notify(formatSummary(report), report.passed ? "info" : "warning");
            return;
          }

          case "report":
            notify(formatSummary(await readLatestReport(cwd)));
            return;

          case "fix": {
            if (option === "--auto") {
              const transition = await startAutoRepair(cwd, exec);
              notify(transitionMessage(transition), transition.kind === "paused" ? "warning" : "info");
              await queueAutomaticPrompt(transition);
              return;
            }
            const report = await readLatestReport(cwd);
            const config = await loadConfig(cwd);
            const previous = await readManualFixState(cwd);
            const fingerprint = configFingerprint(config);
            const manualFixIteration = previous?.configFingerprint === fingerprint ? previous.iteration : 0;
            if (manualFixIteration >= config.maxIterations) {
              notify(`ui-audit: reached max iterations (${config.maxIterations}); review manually`, "error");
              return;
            }
            const nextIteration = manualFixIteration + 1;
            await writeManualFixState(cwd, { version: 1, configFingerprint: fingerprint, iteration: nextIteration });
            pi.sendUserMessage(buildFixPrompt(report, nextIteration, config.maxIterations, false));
            notify(`Queued repair prompt ${nextIteration}/${config.maxIterations}`);
            return;
          }

          case "resume": {
            const transition = await resumeAutoRepair(cwd, exec);
            notify(transitionMessage(transition), transition.kind === "paused" ? "warning" : "info");
            await queueAutomaticPrompt(transition);
            return;
          }

          case "stop":
            notify(`UI audit paused: ${(await stopAutoRepair(cwd)).pauseReason}`, "warning");
            return;

          default:
            notify(`Unknown subcommand "${sub}". Try /ui-audit help`, "error");
        }
      } catch (err) {
        notify(`ui-audit: ${(err as Error).message}`, "error");
      }
    },
  });
}
