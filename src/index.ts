import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readLatestFlowReport, readLatestReport } from "./artifacts.ts";
import { buildAdapterCommand, createRealExec } from "./capture.ts";
import { loadConfig, resolveArtifactsDir, resolveReferencePath } from "./config.ts";
import { beginQueuedRepairPrompt, pauseInterruptedRepair, resumeAutoRepair, settleAutoRepair, startAutoRepair, stopAutoRepair, type RepairTransition } from "./repair.ts";
import { importReference, importReferenceBuffer } from "./reference.ts";
import { captureCurrent, runAudit, runFlow } from "./runner.ts";
import { configFingerprint, readManualFixState, writeManualFixState } from "./state.ts";
import { designMcpGuidance, findDesignUrls, type DesignSource } from "./design-source.ts";
import type { AuditReport, FlowReport } from "./types.ts";
import { flowSummary, reportSummary } from "./cli.ts";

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
  const attachedReferences = new Map<string, Buffer>();
  const attachedDesignSources = new Map<string, DesignSource[]>();
  let settling = false;

  async function queueAutomaticPrompt(transition: RepairTransition): Promise<void> {
    if (transition.kind !== "prompt") return;
    pi.sendUserMessage(
      buildFixPrompt(transition.report, transition.state.iteration, transition.state.maxIterations, true),
      { deliverAs: "followUp" },
    );
  }

  pi.on("message_start", async (event, ctx) => {
    if (event.message.role !== "user" || !Array.isArray(event.message.content)) return;
    const images = event.message.content.filter(
      (content): content is { type: "image"; data: string; mimeType: string } =>
        content.type === "image" && content.mimeType === "image/png",
    );
    const image = images[images.length - 1];
    const cwdKey = resolve(ctx.cwd);
    if (image) attachedReferences.set(cwdKey, Buffer.from(image.data, "base64"));
    const text = event.message.content
      .filter((content): content is { type: "text"; text: string } => content.type === "text")
      .map((content) => content.text)
      .join("\n");
    const sources = findDesignUrls(text);
    if (sources.length > 0) attachedDesignSources.set(cwdKey, sources);
  });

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
    const additions: string[] = [];
    if (state) {
      additions.push(`UI Audit status: ${state.status}; iteration ${state.iteration}/${state.maxIterations}; latest report ${state.lastReportPath ?? "none"}.`);
    }
    const cwdKey = resolve(ctx.cwd);
    if (attachedReferences.has(cwdKey)) {
      additions.push("UI Audit: a user-attached PNG is available as a design reference. Call ui_audit_reference before comparing.");
    }
    const designSources = attachedDesignSources.get(cwdKey);
    if (designSources) {
      additions.push(...designSources.map(designMcpGuidance));
      additions.push("Do not edit application source until MCP design data, the screen image, and assets are saved locally and reference dimensions match the configured baseline.");
    }
    if (additions.length === 0) return;
    return { systemPrompt: `${ctx.getSystemPrompt()}\n\n${additions.join("\n")}` };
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
    name: "ui_audit_reference",
    label: "UI Audit Reference",
    description: "Save a supplied Figma-exported PNG as the project reference. If pngBase64 is omitted, consume the latest PNG image attached by the user in this session. The image must match the pinned baseline viewport when configured. Pass screen to update or create that walkthrough screen.",
    parameters: Type.Object({
      pngBase64: Type.Optional(Type.String()),
      screen: Type.Optional(Type.String()),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const cwdKey = resolve(ctx.cwd);
        const image = params.pngBase64
          ? Buffer.from(params.pngBase64, "base64")
          : attachedReferences.get(cwdKey);
        if (!image) {
          throw new Error("no PNG attachment found; attach a Figma PNG or pass pngBase64");
        }
        const result = await importReferenceBuffer(ctx.cwd, image, params.screen);
        attachedReferences.delete(cwdKey);
        return {
          content: [{ type: "text", text: `Imported reference: ${result.referencePath}` }],
          details: { result },
        };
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
    name: "ui_audit_flow",
    label: "UI Audit Flow",
    description: "Capture and pixel-compare every configured screen in order, navigating between screens, and always write a top-level flow report. Pass an optional screen name to run only that screen.",
    parameters: Type.Object({ screen: Type.Optional(Type.String()) }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      try {
        const flow = await runFlow(ctx.cwd, exec, signal, params.screen);
        return { content: [{ type: "text", text: flowSummary(flow) }], details: { flow } };
      } catch (err) {
        const message = `ui-audit: ${(err as Error).message}`;
        return { content: [{ type: "text", text: message }], details: { error: (err as Error).message } };
      }
    },
  });

  pi.registerTool({
    name: "ui_audit_flow_latest",
    label: "UI Audit Flow Latest",
    description: "Load the latest flow report without capturing or navigating again.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      try {
        const flow = await readLatestFlowReport(ctx.cwd);
        return { content: [{ type: "text", text: flowSummary(flow) }], details: { flow } };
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
    description: "UI visual audit: setup, reference, capture, compare, flow, report, fix, resume, stop",
    async handler(args, ctx) {
      const [sub, option, ...rest] = args.trim().split(/\s+/).filter(Boolean);
      const cwd = ctx.cwd;
      const notify = (text: string, level: "info" | "warning" | "error" = "info") => ctx.ui.notify(text, level);

      try {
        switch (sub) {
          case "help":
            notify([
              "/ui-audit setup         - validate config, reference, and capture command",
              "/ui-audit reference     - import a Figma PNG with --source PATH [--screen NAME]",
              "/ui-audit capture       - capture the target",
              "/ui-audit compare       - capture and compare",
              "/ui-audit flow          - walk through and compare all screens",
              "/ui-audit flow --screen - run one configured screen",
              "/ui-audit report        - show latest report",
              "/ui-audit flow-report   - show latest flow report",
              "/ui-audit fix           - queue one repair prompt",
              "/ui-audit fix --auto    - start bounded automatic repair",
              "/ui-audit resume        - resume a paused automatic repair",
              "/ui-audit stop          - pause automatic repair",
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

          case "reference": {
            const sourceIndex = option === "--source" ? 0 : rest.indexOf("--source") + 1;
            const source = option === "--source" ? rest[0] : sourceIndex > 0 ? rest[sourceIndex] : undefined;
            const screenIndex = rest.indexOf("--screen");
            const screen = screenIndex >= 0 ? rest[screenIndex + 1] : undefined;
            if (!source) {
              notify("Usage: /ui-audit reference --source path/to/figma-export.png [--screen NAME]", "error");
              return;
            }
            const result = await importReference(cwd, source, screen);
            notify(`Imported reference: ${result.referencePath}`);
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

          case "flow": {
            const screen = option === "--screen" ? rest[0] : undefined;
            const flow = await runFlow(cwd, exec, undefined, screen);
            notify(flowSummary(flow), flow.passed ? "info" : "warning");
            return;
          }

          case "flow-report":
            notify(flowSummary(await readLatestFlowReport(cwd)));
            return;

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
