# 0002. Ship as a Claude Code plugin; Claude writes only the model

- Status: Accepted
- Date: 2026-12-07

## Context

The work needs more than instructions: an extraction skill, a render skill, a validator, a render script, a prebuilt viewer and a one-shot command.

## Decision

- Claude does one job: write and update the model. Validation and rendering are scripts, so the HTML is reproducible and costs no tokens to rebuild.
- Package everything as one Claude Code plugin, built in this repo. The extraction skill (`calmview:model`) is part of it, not a separate skill.

## Consequences

- The committed model is the hand-off point between extraction, validation and rendering.
- The VS Code extension is not part of the plugin, because readers need it without Claude Code.
