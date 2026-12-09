# 0004. Store audience views in the model's metadata

- Status: Accepted (revisit if CALM adds views)
- Date: 2026-12-08

## Context

Integrators, partner teams and developers need different amounts of the same system. Separate models per audience would drift from the code and from each other. CALM has no views concept.

## Decision

- Keep one model per scope and store audience views in it, under `metadata.views`, with one marked `default`.
- Views select nodes by rule (`external`, `public`, `type:<node-type>`, node id), not by list, so a new internal service stays out of the integrator view without anyone editing it.
- Hidden nodes collapse into one "\<system> internals" node per container rather than disappearing.
- `render --audience <view>` applies a view at build time, so hidden nodes aren't in a published page at all.

## Consequences

- `views` and `public` are our own keys inside `metadata`, which CALM leaves free-form. Other CALM tools accept the file and ignore them, and a different renderer shows the full model.
- Still open (see spec): moving views to a sidecar file so the model stays plain CALM, and who keeps a view's reworded flow steps in step when the flow changes.
