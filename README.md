# ui-visual-audit

Agent-neutral CLI and Pi Extension for fixed-baseline UI acceptance. It captures
a device screenshot, compares it with a reference PNG at pixel level, writes
inspectable artifacts, and gives Codex, Claude Code, or Pi a repeatable repair
workflow.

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
    "deviceId": "emulator-5554",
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

- `reference` and `artifactsDir` resolve from the project root.
- Mask rectangles use physical screenshot pixels and are explicit acceptance
  exceptions. They are recorded with coverage in `report.json`.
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

## CLI

The CLI is the shared interface for Codex, Claude Code, Pi, and humans:

```text
uiva setup
uiva capture
uiva compare --json
uiva report
uiva status
uiva stop
```

Use `--cwd PATH` to target another project. `compare` and `report` return exit
code `0` for a pass, `1` for visual differences, and `2` for configuration,
device, capture, invalid image, or dimension failures.

## Agent Integrations

- Codex uses `.agents/skills/ui-audit/SKILL.md`.
- Claude Code uses `.claude/skills/ui-audit/SKILL.md`.
- Both run the shared CLI, inspect its artifacts, edit with their normal tools,
  and verify again until exit code `0` or `maxIterations` is reached.

### Pi Extension

Load this package with `pi -e ./src/index.ts`. Pi additionally provides:

```text
/ui-audit setup
/ui-audit capture
/ui-audit compare
/ui-audit report
/ui-audit fix
/ui-audit fix --auto
/ui-audit resume
/ui-audit stop
```

- `fix` queues one repair prompt using the latest report.
- `fix --auto` captures and compares first. If it fails only on pixels, it
  sends the agent one repair prompt. When that Pi agent turn ends, the
  Extension automatically captures and strictly compares again.
- `resume` only resumes a paused automatic repair after the device and UI state
  are ready. It rejects a task if the configuration changed.
- `stop` pauses a running automatic repair.

The same outcomes are available to the model through `ui_audit_compare`,
`ui_audit_latest`, `ui_audit_repair`, `ui_audit_resume`, and `ui_audit_stop`.

The Extension never edits project source itself. A repair prompt requires the
agent to inspect `diff.png`, `overlay.png`, and `report.json`, then make one
coherent edit batch. The extension limits these prompts to `maxIterations` and
does not issue a new one after a capture failure, invalid image, or dimension
mismatch.

## Artifacts and Recovery

Each comparison writes a unique directory under `<artifactsDir>` containing:

- `reference.png` and `current.png`
- `overlay.png` (50/50 composite)
- `diff.png` (red differences outside masks)
- `report.json` (score, regions, masks, baseline, hashes, timing, and paths)

Automatic loop state is atomically persisted at `.ui-audit/state.json`. A Pi
restart pauses a task that was waiting for automatic verification; it never
automatically resumes editing after restart.

## Boundaries

This package does not fetch Figma designs, install or launch an app, log in,
navigate, create test data, use OCR/perceptual similarity, or infer CSS
changes. It never edits business source itself; an Agent reads the evidence and
uses its normal editing tools. Supply a reference PNG and make the application
reach the pinned screen before comparing.

## Development

```bash
npm test
npm run typecheck
npm pack --dry-run
```
