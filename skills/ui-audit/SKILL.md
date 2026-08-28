---
name: ui-audit
description: Compare and repair a running UI against a configured reference image at pixel level. Use for UI visual audits, screenshot mismatch repair, visual regression work, or pixel-perfect acceptance with the ui-visual-audit CLI or Pi extension.
---

# UI Audit Repair

Use the configured `ui-audit.config.json` as the acceptance contract. A strict pass means no differing unmasked pixels. It applies only to the pinned device, viewport, fonts, locale, app state, and other baseline values in that config.

## Workflow

1. Run `uiva compare --json` (or `ui_audit_compare` in Pi) to establish current evidence.
2. Read `diff.png`, `overlay.png`, and `report.json` from the returned paths.
3. Identify the UI elements inside the reported difference regions.
4. Make one coherent source edit batch. Do not modify audit artifacts or relax the baseline, masks, dimensions, or strict thresholds to force a pass.
5. Run `uiva compare --json` again. Exit code `0` passes, `1` means visual differences remain, and `2` means configuration, capture, or environment failure. Repeat edits only for exit code `1`, up to `maxIterations`.

In Pi only, for a user-approved unattended loop, call `ui_audit_repair`. Resume paused work with `ui_audit_resume` only after the device and UI state are ready; call `ui_audit_stop` to halt it.

## Walkthrough flows

When `ui-audit.config.json` defines `screens`, run `uiva flow --json` (or the `ui_audit_flow` tool) to walk through every screen, navigate between screens, and compare each against its own reference. `uiva flow --screen NAME` runs one screen; `uiva flow-report` (or `ui_audit_flow_latest`) reads the latest flow without recapturing. Read every screen's artifacts before editing, then rerun the flow.

## Design references

For a PNG attachment, import it with:

```bash
uiva reference --source PATH --screen SCREEN_NAME --json
```

Omit `--screen` for a single-screen reference. In Pi, call `ui_audit_reference` with `pngBase64` or use the latest attached PNG. The importer validates dimensions, stores a content-addressed copy under `design/ui-audit/`, and updates the config.

### Figma URLs

When the user provides a Figma URL, parse `/file/` or `/design/` for `fileKey` and decode `node-id` (`1234-5678` becomes `1234:5678`). Call `figma/get_figma_data` with the exact `fileKey` and `nodeId` when present. Use the returned frame dimensions and layout to select the screen, then call `figma/download_figma_images` for the screen/frame and all image/icon nodes. Save the PNG and assets locally, import the screen PNG, and only then compare.

Use Figma layout data as the implementation specification and PNG/diff artifacts as visual evidence. Do not guess a node, use a full-file canvas, resize the reference, or leave remote asset URLs in source.

### Lanhu / 蓝湖 URLs

For a Lanhu UI design URL, remove `docId` and call `lanhu_get_designs` first. Select an exact design name or index, then call `lanhu_get_ai_analyze_design_result` for the design image and HTML/CSS specification. If assets are present, call `lanhu_get_design_slices`, download every referenced asset to the project's local assets directory, and never keep Lanhu CDN URLs in generated code. Save the selected design image locally, import it, and run `uiva compare` or `uiva flow`.

Lanhu HTML/CSS is authoritative for implementation; design tokens supplement missing properties; the image is for visual verification. Preserve dimensions, clipping, gradients, fonts, spacing, element completeness, and local asset paths.

Reject unsupported or ambiguous URLs instead of guessing. Fix MCP authentication, permission, missing design/node, download, or dimension failures before editing application source. A URL alone is not an acceptance reference: completion still requires a local PNG and a fresh strict comparison with exit code `0`.

## Failure Handling

- A dimension mismatch is not a styling difference. Correct the device, viewport, screenshot route, or reference before editing UI styles.
- Device and capture errors are environment failures. Do not make speculative UI changes until a fresh comparison succeeds.
- A mask is an explicit exception for a known dynamic region, not a way to suppress design differences. Do not add or enlarge masks unless the user explicitly changes the acceptance contract.
- Do not claim pixel-perfect completion without a passing `uiva compare` or `ui_audit_compare` result.
