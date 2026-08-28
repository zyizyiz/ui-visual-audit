# ui-visual-audit

Agent-neutral CLI and Pi Extension for fixed-baseline UI acceptance. It captures
a device screenshot, compares it with a reference PNG at pixel level, and can
walk through multiple configured screens, navigating between them on-device.
It writes inspectable artifacts and gives Codex, Claude Code, or Pi a
repeatable repair workflow for whole-screen or region-scoped checks.

## Strict Acceptance

The default and recommended mode is `strict`:

```json
{
  "mode": "strict",
  "threshold": 0,
  "pixelThreshold": 0,
  "includeAA": true
}
```

A strict pass means **zero differing pixels outside configured masks**. A
dimension mismatch or a mask covering every pixel always fails. There is no
automatic resize. `tolerant` mode exists only for local development and must be
explicitly selected in the configuration.

Pixel-perfect acceptance is valid only for the pinned baseline: device model,
OS, physical screenshot size, DPR, fonts, app and network state, locale, color
scheme, and animation state. The Extension stores configured baseline values in
every report; it cannot infer or enforce platform state that the device adapter
does not expose.

## Install

```bash
npm install
npm link
uiva --help
```

`ui-visual-audit` and `uiva` are equivalent commands. In another project the
package can be installed as a development dependency and invoked with
`npx ui-visual-audit`. Node.js 22.19 or newer is required.

## Configuration

Create `ui-audit.config.json` from
[`ui-audit.config.example.json`](./ui-audit.config.example.json):

```json
{
  "reference": "design/home.png",
  "target": {
    "name": "android-pixel-7-home",
    "adapter": "android-adb",
    "deviceId": "R5CT1234567",
    "timeoutMs": 30000
  },
  "compare": {
    "mode": "strict",
    "threshold": 0,
    "pixelThreshold": 0,
    "includeAA": true,
    "masks": []
  },
  "artifactsDir": ".ui-audit/runs",
  "maxIterations": 8
}
```

如果 Figma 图片仍在对话附件中，先把它落到目标项目，然后执行：

```bash
uiva reference --source /path/to/figma-export.png --screen profile --json
```

该命令会校验 PNG 和 baseline viewport，保存图片到 `design/ui-audit/`，并
自动更新 `ui-audit.config.json`；省略 `--screen` 时更新顶层单屏 reference。

在 Claude Code、Codex 或 Pi 中，聊天附件本身不会自动变成项目文件；先使用
宿主提供的附件本地路径，或让 Agent 将附件保存到目标项目。Pi 也可直接调用
`ui_audit_reference` 并传入 PNG base64。

注意：`uiva` 是本地链接命令；在新机器上先执行 `npm install` 和 `npm link`。

- `reference` and `artifactsDir` resolve from the project root.
- Mask rectangles use physical screenshot pixels and are explicit acceptance
  exceptions. They are recorded with coverage in `report.json`.
- `regionsOfInterest` restricts comparison to those rectangles only; everything
  outside them is ignored. Use them for partial (region-scoped) checks.
- A configured `baseline.viewport` must equal the reference PNG dimensions.
- `target.timeoutMs` defaults to 30 seconds.

### Capture adapters

- `android-adb`: `adb [-s deviceId] exec-out screencap -p`.
- `ios-idevice`: `idevicescreenshot [-u udid] <temporary-prefix>`. PNG is read
  directly. Older iOS TIFF output is decoded with `utif` and encoded as PNG.
- `generic`: configured command and argument array; it must write PNG bytes to
  stdout.

Commands never run through a shell. iOS temporary screenshot files are removed
after every capture.

### Walkthrough flows

To walk through several screens on the same device, configure a `screens`
array. Each screen has its own reference and optional on-device navigation
steps that run before the capture:

```json
{
  "screens": [
    { "name": "home", "reference": "design/home.png" },
    {
      "name": "profile",
      "reference": "design/profile.png",
      "navigate": [
        { "type": "tap", "x": 540, "y": 1800 },
        { "type": "swipe", "x1": 540, "y1": 1600, "x2": 540, "y2": 800, "durationMs": 300 }
      ],
      "regionsOfInterest": [
        { "x": 0, "y": 200, "width": 1080, "height": 600, "reason": "profile card" }
      ]
    }
  ]
}

在 Claude Code、Codex 或 Pi 中，聊天附件本身不会自动变成项目文件；先使用宿主提供的附件本地路径，或让 Agent 将附件保存到目标项目，再执行上述 `reference` 命令。Pi 也可直接调用 `ui_audit_reference` 并传入 PNG base64。
Navigation steps support `tap`, `swipe`, `key`, `text`, and a passthrough
`command`. `tap`, `swipe`, `key`, and `text` map to `adb shell input` and
require the `android-adb` adapter; the `command` step runs any configured
executable and works with every adapter. `adb shell input text` follows the ADB
convention where `%s` is a space. Each screen may also define its own `masks`.
Screen-level `regionsOfInterest` and `masks` are merged with the top-level
`compare` values.

## CLI

The CLI is the shared interface for Codex, Claude Code, Pi, and humans:

```text
uiva setup
uiva reference --source /path/to/figma-export.png --screen profile --json
uiva compare --json
uiva flow --json
uiva flow --screen profile --json
uiva flow-report
uiva report
uiva status
uiva stop
```

Use `--cwd PATH` to target another project. `compare`, `flow`, `report`, and
`flow-report` return exit code `0` for a pass, `1` for visual differences, and
`2` for configuration, device, capture, invalid image, navigation, or dimension
failures.

## Agent Integrations

- Codex uses `.agents/skills/ui-audit/SKILL.md`.
- Claude Code uses `.claude/skills/ui-audit/SKILL.md`.
- Both run the shared CLI, inspect its artifacts, edit with their normal tools,
  and verify again until exit code `0` or `maxIterations` is reached.
- When a user supplies a Figma or Lanhu URL, the Agent calls the matching MCP
  instead of treating the URL as a PNG: Figma uses `figma/get_figma_data` and
  `figma/download_figma_images`; Lanhu uses `lanhu_get_designs`, then
  `lanhu_get_ai_analyze_design_result` and, when needed, `lanhu_get_design_slices`.
  The selected screen and assets are saved locally before `uiva reference` and
  pixel comparison. Unsupported or ambiguous URLs fail without guessing.

### Pi Extension

Load this package with `pi -e ./src/index.ts`. Pi additionally provides:

```text
/ui-audit setup
/ui-audit capture
/ui-audit compare
/ui-audit flow
/ui-audit flow --screen NAME
/ui-audit report
/ui-audit flow-report
/ui-audit fix
/ui-audit fix --auto
/ui-audit resume
/ui-audit stop
```

- `flow` walks through every configured screen, navigating and comparing each.
  `flow --screen NAME` runs one screen only.
- `fix` queues one repair prompt using the latest report.
- `fix --auto` captures and compares first. If it fails only on pixels, it
  sends the agent one repair prompt. When that Pi agent turn ends, the
  Extension automatically captures and strictly compares again.
- `resume` only resumes a paused automatic repair after the device and UI state
  are ready. It rejects a task if the configuration changed.
- `stop` pauses a running automatic repair.

The same outcomes are available to the model through `ui_audit_compare`,
`ui_audit_flow`, `ui_audit_flow_latest`, `ui_audit_latest`, `ui_audit_repair`,
`ui_audit_resume`, and `ui_audit_stop`.

## Artifacts and Recovery

Each comparison writes a unique directory under `<artifactsDir>` containing:

- `reference.png` and `current.png`
- `overlay.png` (50/50 composite)
- `diff.png` (red differences outside masks and regions of interest)
- `report.json` (score, regions, regions of interest, masks, baseline, hashes,
  timing, and paths)

A flow run writes a `flow-` prefixed directory containing one subdirectory per
screen plus a top-level `flow-report.json`. Each screen subdirectory contains
the same artifact set as a single comparison.

Automatic loop state is atomically persisted at `.ui-audit/state.json`. A Pi
restart pauses a task that was waiting for automatic verification; it never
automatically resumes editing after restart.

## Boundaries

This package does not fetch Figma designs, install or launch an app, log in,
create test data, use OCR/perceptual similarity, or infer CSS changes. It can
navigate between configured screens through device input or commands, but it
does not know app semantics and never edits business source itself. An Agent
reads the evidence and uses its normal editing tools. Supply reference PNGs and
make the application reachable before comparing.

## Development

```bash
npm test
npm run typecheck
npm pack --dry-run
```
