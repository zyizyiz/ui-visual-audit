---
name: ui-audit
description: Compare and repair a running UI against a configured reference image at pixel level. Use for UI visual audits, screenshot mismatch repair, visual regression work, or pixel-perfect acceptance with the ui-visual-audit CLI or Pi extension.
---

# UI Audit Repair

Use the configured `ui-audit.config.json` as the acceptance contract. A strict
pass means no differing unmasked pixels. It applies only to the pinned device,
viewport, fonts, locale, app state, and other baseline values in that config.

## Workflow

1. Run `uiva compare --json` to establish the current evidence. In Pi,
   `ui_audit_compare` is an equivalent native tool.
2. Read `diff.png`, `overlay.png`, and `report.json` from the returned paths.
3. Identify the UI elements inside the reported difference regions.
4. Make one coherent source edit batch. Do not modify the audit artifacts or
   relax the baseline, masks, dimensions, or strict thresholds to force a pass.
5. Run `uiva compare --json` again. Exit code `0` passes, `1` means visual
   differences remain, and `2` means configuration, capture, or environment
   failure. Repeat edits only for exit code `1`, up to `maxIterations`.

In Pi only, for a user-approved unattended loop, call `ui_audit_repair`. It starts an
explicit bounded repair task; after each repair turn, the Extension captures
and compares again. If it pauses because the target is unavailable or the
dimensions are wrong, fix the environment first, then call `ui_audit_resume`.
Call `ui_audit_stop` when the loop should halt.

## Walkthrough flows

When `ui-audit.config.json` defines `screens`, run `uiva flow --json` (or the
`ui_audit_flow` tool) to walk through every screen, navigate with the
configured steps, and compare each against its own reference.
`uiva flow --screen NAME` runs one screen; `uiva flow-report` (or
`ui_audit_flow_latest`) reads the latest flow result without recapturing. Read
each screen's `diff.png`, `overlay.png`, and `report.json`, make one coherent
edit batch, then rerun the flow. `regionsOfInterest` scopes a screen to
specific rectangles; differences outside them are ignored by design, not
masked.
## Design reference attachments

When the user supplies a Figma-exported PNG in the conversation, use the local
attachment path with `uiva reference --source PATH --screen NAME --json`, or
call `ui_audit_reference` with the PNG as base64. Omit the screen name for the
single-screen reference. The importer validates PNG dimensions, saves a
content-addressed reference under `design/ui-audit/`, and updates the project
config. Only after import, run `ui_audit_flow` or `ui_audit_compare`; read the
reference, current, overlay, diff, and report artifacts before editing.

## Failure Handling

- A dimension mismatch is not a styling difference. Correct the device,
  viewport, screenshot route, or reference before editing UI styles.
- Device and capture errors are environment failures. Do not make speculative
  UI changes until a fresh comparison succeeds.
- A mask is an explicit exception for a known dynamic region, not a way to
  suppress design differences. Do not add or enlarge masks unless the user
  explicitly changes the acceptance contract.
- Do not claim pixel-perfect completion without `uiva compare` returning exit
  code `0` (or a passing Pi `ui_audit_compare` result).
