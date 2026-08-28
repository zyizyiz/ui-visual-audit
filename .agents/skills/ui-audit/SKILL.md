---
name: ui-audit
description: Compare and repair a running UI against a configured reference image at pixel level. Use for UI visual audits, screenshot mismatch repair, visual regression work, or pixel-perfect acceptance with the ui-visual-audit CLI.
---

# UI Audit Repair

Treat `ui-audit.config.json` as the acceptance contract. A strict pass means no
differing unmasked pixels for the pinned device, viewport, fonts, locale, app
state, and other configured baseline values.

1. Run `uiva compare --json` and inspect the returned report.
2. Read `diff.png`, `overlay.png`, and `report.json` from its artifact paths.
3. Locate the corresponding UI source and make one coherent edit batch.
4. Run `uiva compare --json` again. Repeat only for exit code `1`, stopping at
   `maxIterations`. Exit code `0` passes; exit code `2` is an environment,
   configuration, capture, or dimension failure that must be resolved first.

## Design reference attachments

When the user supplies a Figma-exported PNG in the conversation, save the
attachment into the target project or pass its existing local path to:

```bash
uiva reference --source /path/to/figma-export.png --screen SCREEN_NAME --json
```

Omit `--screen` for the single-screen reference. The command validates the PNG
against the configured baseline viewport, stores a content-addressed copy under
`design/ui-audit/`, and updates `ui-audit.config.json`. Then run `uiva flow
--json` or `uiva compare --json` and inspect the produced artifacts before
editing.

Do not modify audit artifacts, reference images, strict thresholds, dimensions,
or masks to force a pass. A mask is an explicit user-approved exception, not a
way to suppress a design difference. Never claim pixel-perfect completion
without a fresh `uiva compare` exit code `0`.
