import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import UTIF from "utif";
import type { NavigateStep, TargetConfig } from "./types.ts";

export interface ExecOutput {
  stdout: Buffer;
  stderr: string;
  code: number;
}

export type Exec = (
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs?: number,
  cwd?: string,
) => Promise<ExecOutput>;

const execFileAsync = promisify(execFile) as (
  file: string,
  args: string[],
  options: { cwd?: string; encoding: "buffer"; maxBuffer: number; signal?: AbortSignal; timeout?: number },
) => Promise<{ stdout: Buffer; stderr: Buffer }>;

export function buildAdapterCommand(target: TargetConfig, outputPrefix?: string): { command: string; args: string[] } {
  switch (target.adapter) {
    case "android-adb": {
      const args = target.deviceId ? ["-s", target.deviceId] : [];
      return { command: "adb", args: [...args, "exec-out", "screencap", "-p"] };
    }
    case "ios-idevice": {
      if (!outputPrefix) throw new Error("ui-audit: ios-idevice requires a temporary output prefix");
      const args = target.deviceId ? ["-u", target.deviceId] : [];
      return { command: "idevicescreenshot", args: [...args, outputPrefix] };
    }
    case "generic": {
      if (!target.command || target.command.trim() === "") {
        throw new Error("ui-audit: generic adapter requires a command");
      }
      return { command: target.command, args: target.args ?? [] };
    }
  }
}

const ANDROID_KEYCODES: Record<string, number> = { back: 4, home: 3, enter: 66 };

/** Translate one walkthrough step into a concrete command for the target adapter. */
export function buildNavigationCommand(
  target: TargetConfig,
  step: NavigateStep,
): { command: string; args: string[] } {
  if (step.type === "command") {
    return { command: step.command, args: step.args ?? [] };
  }
  if (target.adapter !== "android-adb") {
    throw new Error(
      `ui-audit: "${step.type}" navigation steps require the android-adb adapter; use a "command" step for ${target.adapter}`,
    );
  }
  const base = target.deviceId ? ["-s", target.deviceId, "shell", "input"] : ["shell", "input"];
  switch (step.type) {
    case "tap":
      return { command: "adb", args: [...base, "tap", String(step.x), String(step.y)] };
    case "swipe": {
      const args = [...base, "swipe", String(step.x1), String(step.y1), String(step.x2), String(step.y2)];
      if (step.durationMs !== undefined) args.push(String(step.durationMs));
      return { command: "adb", args };
    }
    case "key": {
      const keycode = typeof step.key === "number" ? step.key : ANDROID_KEYCODES[step.key];
      return { command: "adb", args: [...base, "keyevent", String(keycode)] };
    }
    case "text":
      return { command: "adb", args: [...base, "text", step.value] };
  }
}
export async function runNavigation(
  target: TargetConfig,
  steps: NavigateStep[],
  exec: Exec,
  signal?: AbortSignal,
  cwd?: string,
): Promise<void> {
  for (const step of steps) {
    const { command, args } = buildNavigationCommand(target, step);
    const result = await exec(command, args, signal, target.timeoutMs, cwd);
    assertNavigationSucceeded(command, result);
  }
}

export async function captureTarget(
  target: TargetConfig,
  exec: Exec,
  signal?: AbortSignal,
  cwd?: string,
): Promise<Buffer> {
  if (target.adapter === "ios-idevice") return captureIosTarget(target, exec, signal, cwd);

  const { command, args } = buildAdapterCommand(target);
  const result = await exec(command, args, signal, target.timeoutMs, cwd);
  assertCaptureSucceeded(command, result);
  if (!result.stdout || result.stdout.length === 0) {
    throw new Error(`ui-audit: capture command "${command}" produced no output`);
  }
  return result.stdout;
}

async function captureIosTarget(
  target: TargetConfig,
  exec: Exec,
  signal?: AbortSignal,
  cwd?: string,
): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), "ui-audit-ios-"));
  const outputPrefix = join(directory, "screenshot");
  try {
    const { command, args } = buildAdapterCommand(target, outputPrefix);
    const result = await exec(command, args, signal, target.timeoutMs, cwd);
    assertCaptureSucceeded(command, result);

    const files = await readdir(directory);
    const filename = files.find((name) => /\.png$/i.test(name)) ?? files.find((name) => /\.tiff?$/i.test(name));
    if (!filename) {
      throw new Error(`ui-audit: ios capture command "${command}" produced no PNG or TIFF file`);
    }

    const screenshot = await readFile(join(directory, filename));
    return /\.tiff?$/i.test(filename) ? tiffToPng(screenshot) : screenshot;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function assertCaptureSucceeded(command: string, result: ExecOutput): void {
  if (result.code !== 0) {
    throw new Error(`ui-audit: capture command "${command}" exited ${result.code}: ${result.stderr.trim()}`);
  }
}

function assertNavigationSucceeded(command: string, result: ExecOutput): void {
  if (result.code !== 0) {
    throw new Error(`ui-audit: navigation command "${command}" exited ${result.code}: ${result.stderr.trim()}`);
  }
}

export function tiffToPng(tiff: Buffer): Buffer {
  try {
    const bytes = Buffer.from(tiff);
    const ifds = UTIF.decode(bytes);
    const image = ifds[0];
    if (!image) throw new Error("missing image frame");
    UTIF.decodeImage(bytes, image);
    const rgba = UTIF.toRGBA8(image);
    if (!image.width || !image.height || rgba.length !== image.width * image.height * 4) {
      throw new Error("invalid decoded image dimensions");
    }
    const png = new PNG({ width: image.width, height: image.height });
    png.data.set(rgba);
    return PNG.sync.write(png);
  } catch (err) {
    throw new Error(`ui-audit: failed to decode iOS TIFF screenshot: ${(err as Error).message}`);
  }
}

/** Binary-safe command executor; Pi's exec decodes stdout as UTF-8. */
export function createRealExec(defaultTimeoutMs = 30_000): Exec {
  return async (command, args, signal, timeoutMs, cwd) => {
    try {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd,
        encoding: "buffer",
        maxBuffer: 64 * 1024 * 1024,
        signal,
        timeout: timeoutMs ?? defaultTimeoutMs,
      });
      return { stdout, stderr: stderr.toString("utf8"), code: 0 };
    } catch (err) {
      const e = err as { code?: unknown; stderr?: unknown; message?: string; killed?: boolean };
      const code = typeof e.code === "number" ? e.code : 1;
      const stderr = Buffer.isBuffer(e.stderr)
        ? e.stderr.toString("utf8")
        : e.stderr
          ? String(e.stderr)
          : e.message ?? "";
      const suffix = e.killed ? " (timed out or aborted)" : "";
      return { stdout: Buffer.alloc(0), stderr: `${stderr}${suffix}`, code };
    }
  };
}
