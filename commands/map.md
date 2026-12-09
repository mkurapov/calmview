---
description: Model this repo's architecture in CALM, validate it, and render it as an interactive page
argument-hint: "[scope or path] [--component <dir>] [--audience <view id>]"
---

Map this repository's architecture in one go: write or update the model, then render it.

Arguments: $ARGUMENTS

1. **Model.** Follow the `calmview:model` skill. Use the scope or path in the arguments if one is given. If a `*.architecture.json` for that scope already exists, run in incremental mode. Keep the skill's check-in with the user (step 3c) unless this run is non-interactive.
2. **Validate.** Run the skill's checker and fix every error before going on. Warnings and open questions don't block rendering.
3. **Render.** Follow the `calmview:render` skill on the model from step 1. Default output is a standalone HTML page next to the model. Pass `--component <dir>` or `--audience <view id>` through to `render.mjs` if they're in the arguments.
4. **Reply** with the model path, the page or component path, and any warnings and open questions from validation.
