# UI Visual Audit Extension Specification

**Status:** Draft for implementation
**Date:** 2026-08-26

## Goal

Build a Pi extension that compares a fixed-device screenshot of the running UI with an exported design reference, produces pixel-level artifacts and a machine-readable report, and gives the coding agent enough structured evidence to edit the UI and repeat the check until the configured threshold is met.

## Acceptance Criteria

1. A user can configure one target device and one reference PNG, then run one Pi command to capture the running UI and compare it with the reference.
2. The comparison refuses to silently resize images. It reports dimension mismatches, differing pixel count, ratio, bounding box, and artifact paths.
3. The extension writes a reference/current/overlay/diff/report artifact set under a deterministic run directory.
4. Dynamic regions can be masked by configured rectangles, and masked pixels do not affect the score.
5. The model can call the comparison tool, inspect the report and images through the existing Pi file tools, edit the project, and rerun the comparison.
6. A pass is declared only when `diffRatio <= threshold` and dimensions match.
7. The workflow has a bounded iteration count and never performs an unbounded autonomous edit loop.
8. Unit tests cover image comparison, masks, dimension mismatch, config validation, and command capture failure.

## Scope

### In scope for the first implementation

- Project-local Pi package with a TypeScript Extension.
- Reference PNG files exported from Figma or another design tool.
- Capture adapters:
  - generic executable adapter that captures PNG bytes to stdout;
  - Android `adb exec-out screencap -p` preset;
  - iOS `idevicescreenshot` preset when `libimobiledevice` is installed.
- Pixel comparison using PNG decoding and `pixelmatch`.
- 50/50 overlay, red diff heatmap, JSON report, and terminal summary.
- Configured rectangular masks for status bars, clocks, cursors, video, and other dynamic areas.
- Pi tools and slash commands for setup, capture, comparison, and report display.
- A guided repair command that sends the latest report to the model; code edits remain visible and bounded by the normal Pi workflow.

### Out of scope for the first implementation

- Direct Figma API access or automatic export from a Figma URL.
- Real-device installation, app launch, login, or test-data setup. Navigation
  between configured screens is supported through device input/command steps.
- iOS capture without an installed command-line adapter.
- Perceptual similarity, OCR, semantic layout inference, or automatic CSS mutation.
- Claiming universal "perfect" rendering across operating systems, fonts, GPU drivers, and device pixel ratios.

## Fixed Baseline Requirements

A run must pin the platform, device model, OS version, viewport/screenshot dimensions, device pixel ratio, font assets, app state, locale, color scheme, and animation/network state. The report must include those values when available. A pixel-perfect pass is valid only for that pinned baseline.

## Configuration

The project file is `ui-audit.config.json`:

```json
{
  "reference": "design/home.png",
  "target": {
    "name": "android-pixel-7-home",
    "adapter": "android-adb",
    "deviceId": "emulator-5554"
  },
  "compare": {
    "threshold": 0.001,
    "pixelThreshold": 0.1,
    "includeAA": false,
    "masks": [
      { "x": 0, "y": 0, "width": 1080, "height": 96, "reason": "status bar" }
    ]
  },
  "artifactsDir": ".ui-audit/runs",
  "maxIterations": 8
}
```

`reference` and `artifactsDir` resolve relative to the project root. `threshold` is the maximum differing-pixel ratio. `pixelThreshold` is passed to `pixelmatch`. Coordinates are physical screenshot pixels, not logical CSS pixels.

## Artifacts

Each run is written to `.ui-audit/runs/<timestamp>-<slug>/`:

- `reference.png`: copied reference image used by the run.
- `current.png`: raw screenshot captured from the target.
- `overlay.png`: reference and current composited at 50% opacity.
- `diff.png`: red heatmap of unmasked differing pixels.
- `report.json`: complete structured report.

The report shape is:

```ts
interface AuditReport {
  passed: boolean;
  referencePath: string;
  currentPath: string;
  overlayPath: string;
  diffPath: string;
  dimensions: { width: number; height: number };
  actualDimensions: { width: number; height: number };
  diffPixels: number;
  comparedPixels: number;
  diffRatio: number;
  threshold: number;
  pixelThreshold: number;
  differingBounds: { x: number; y: number; width: number; height: number } | null;
  masks: Mask[];
  target: TargetConfig;
  durationMs: number;
  error?: string;
}
```

## Pi Surface

Commands:

- `/ui-audit setup`: validate config, reference PNG, executable availability, and target connectivity.
- `/ui-audit capture`: capture the target and write the current artifact.
- `/ui-audit compare`: capture, compare, write all artifacts, and print the summary.
- `/ui-audit report`: print the latest report and artifact locations.
- `/ui-audit fix`: send a bounded repair prompt containing the latest report, diff bounds, and exact artifact paths.

LLM-callable tools:

- `ui_audit_compare`: run a capture and comparison; returns the complete compact report and artifact paths.
- `ui_audit_latest`: load the latest report without recapturing.

The tool description must tell the model to inspect `diff.png` and `overlay.png` using the existing `read` tool before editing, preserve the configured baseline, make one coherent edit batch, and rerun `ui_audit_compare` after each batch.

## Safety and Failure Rules

- Missing config, missing reference, unsupported adapter, capture exit failure, invalid PNG, and dimension mismatch are explicit errors.
- No automatic image resize unless a future config field explicitly opts in; the first version does not provide that field.
- `maxIterations` limits guided repair prompts. The extension reports a blocked state when the limit is reached.
- The extension never edits source files itself. It only captures, compares, reports, and prompts the model. Source changes use Pi's normal `edit`/`write` tools.
- Device commands are spawned with argument arrays, not shell interpolation.

## Non-Functional Requirements

- Node.js 20 or newer.
- TypeScript loaded directly by Pi's extension loader.
- Runtime dependencies listed in `dependencies`, not `devDependencies`, for package installation.
- Tool output is compact and bounded; full details remain in `report.json`.
- No network dependency during capture or comparison.
