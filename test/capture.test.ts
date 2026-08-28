import test from "node:test";
import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PNG } from "pngjs";
import UTIF from "utif";
import { buildAdapterCommand, buildNavigationCommand, captureTarget, runNavigation, tiffToPng } from "../src/capture.ts";

function pngBytes(): Buffer {
  const image = new PNG({ width: 1, height: 1 });
  image.data.set([12, 34, 56, 255]);
  return PNG.sync.write(image);
}

test("builds the android adb command with a device id", () => {
  assert.deepEqual(
    buildAdapterCommand({ name: "x", adapter: "android-adb", deviceId: "emulator-5554" }),
    { command: "adb", args: ["-s", "emulator-5554", "exec-out", "screencap", "-p"] },
  );
});

test("builds the ios idevicescreenshot command with a file prefix", () => {
  assert.deepEqual(
    buildAdapterCommand({ name: "x", adapter: "ios-idevice", deviceId: "abc123" }, "/tmp/capture"),
    { command: "idevicescreenshot", args: ["-u", "abc123", "/tmp/capture"] },
  );
});

test("builds a generic command from config", () => {
  assert.deepEqual(
    buildAdapterCommand({
      name: "x",
      adapter: "generic",
      command: "capture",
      args: ["--device", "one"],
    }),
    { command: "capture", args: ["--device", "one"] },
  );
});

test("passes the project cwd to generic capture commands", async () => {
  let capturedCwd = "";
  const output = await captureTarget(
    { name: "generic", adapter: "generic", command: "capture" },
    async (_command, _args, _signal, _timeoutMs, cwd) => {
      capturedCwd = cwd ?? "";
      return { stdout: Buffer.from("png-bytes"), stderr: "", code: 0 };
    },
    undefined,
    "/tmp/project",
  );
  assert.deepEqual(output, Buffer.from("png-bytes"));
  assert.equal(capturedCwd, "/tmp/project");
});

test("captures stdout through argv without shell interpolation", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const output = await captureTarget(
    { name: "generic", adapter: "generic", command: "capture", args: ["--device", "one"] },
    async (command, args) => {
      calls.push({ command, args });
      return { stdout: Buffer.from("png-bytes"), stderr: "", code: 0 };
    },
  );
  assert.deepEqual(calls, [{ command: "capture", args: ["--device", "one"] }]);
  assert.deepEqual(output, Buffer.from("png-bytes"));
});

test("rejects a non-zero capture exit", async () => {
  await assert.rejects(
    captureTarget(
      { name: "generic", adapter: "generic", command: "capture" },
      async () => ({ stdout: Buffer.alloc(0), stderr: "boom", code: 1 }),
    ),
    /exited 1/,
  );
});

test("rejects empty capture output", async () => {
  await assert.rejects(
    captureTarget(
      { name: "generic", adapter: "generic", command: "capture" },
      async () => ({ stdout: Buffer.alloc(0), stderr: "", code: 0 }),
    ),
    /no output/,
  );
});

test("reads an iOS PNG file and removes its temporary directory", async () => {
  let prefix = "";
  const output = await captureTarget(
    { name: "ios", adapter: "ios-idevice", deviceId: "abc123" },
    async (_command, args) => {
      prefix = args.at(-1) ?? "";
      await writeFile(`${prefix}.png`, pngBytes());
      return { stdout: Buffer.alloc(0), stderr: "", code: 0 };
    },
  );

  assert.deepEqual(output, pngBytes());
  await assert.rejects(access(dirname(prefix)));
});

test("converts TIFF screenshots to PNG", () => {
  const rgba = new Uint8Array([12, 34, 56, 255]);
  const tiff = Buffer.from(UTIF.encodeImage(rgba, 1, 1));
  const png = PNG.sync.read(tiffToPng(tiff));
  assert.deepEqual([...png.data], [...rgba]);
});

test("rejects an iOS capture that writes no image file", async () => {
  await assert.rejects(
    captureTarget(
      { name: "ios", adapter: "ios-idevice" },
      async () => ({ stdout: Buffer.alloc(0), stderr: "", code: 0 }),
    ),
    /no PNG or TIFF file/,
  );
});

test("builds a tap navigation command for android", () => {
  assert.deepEqual(
    buildNavigationCommand(
      { name: "x", adapter: "android-adb", deviceId: "emulator-5554" },
      { type: "tap", x: 100, y: 200 },
    ),
    { command: "adb", args: ["-s", "emulator-5554", "shell", "input", "tap", "100", "200"] },
  );
});

test("builds a swipe navigation command with duration", () => {
  assert.deepEqual(
    buildNavigationCommand(
      { name: "x", adapter: "android-adb" },
      { type: "swipe", x1: 0, y1: 0, x2: 100, y2: 200, durationMs: 300 },
    ),
    { command: "adb", args: ["shell", "input", "swipe", "0", "0", "100", "200", "300"] },
  );
});

test("maps named keys to android keycodes", () => {
  assert.deepEqual(
    buildNavigationCommand({ name: "x", adapter: "android-adb" }, { type: "key", key: "back" }),
    { command: "adb", args: ["shell", "input", "keyevent", "4"] },
  );
});

test("passes command navigation steps through unchanged", () => {
  assert.deepEqual(
    buildNavigationCommand({ name: "x", adapter: "ios-idevice" }, { type: "command", command: "echo", args: ["hi"] }),
    { command: "echo", args: ["hi"] },
  );
});

test("rejects structured navigation for non-android adapters", () => {
  assert.throws(
    () => buildNavigationCommand({ name: "x", adapter: "ios-idevice" }, { type: "tap", x: 0, y: 0 }),
    /require the android-adb adapter/,
  );
});

test("runs navigation steps in order and rejects non-zero exits", async () => {
  const calls: string[] = [];
  await assert.rejects(
    runNavigation(
      { name: "x", adapter: "android-adb" },
      [
        { type: "tap", x: 1, y: 2 },
        { type: "key", key: "home" },
      ],
      async (_command, args) => {
        calls.push(args.join(" "));
        return { stdout: Buffer.alloc(0), stderr: "boom", code: 1 };
      },
    ),
    /exited 1/,
  );
  assert.deepEqual(calls, ["shell input tap 1 2"]);
});
