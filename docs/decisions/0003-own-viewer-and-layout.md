# 0003. Build our own viewer and layout

- Status: Accepted
- Date: 2026-12-07 (layout details revised up to 2026-12-09)

## Context

The page needs drill-down, flow stepping and a compact, stable drawing, in one file with no network calls. Existing options:

- The FINOS CALM VS Code extension's visualizer has no flow stepping and draws sparse, verbose diagrams.
- `calm docify` generates a docs site from a model; parts of it (schema parsing, page shell) may be reusable.
- ELK.js gives good layered layouts but is a large dependency.

## Decision

- Build our own viewer as a dependency-free web component, `<calmview-map>`. Borrow from `calm docify` only where it fits (still an open question in the spec).
- Write our own layered layout code instead of using ELK.js, so the output stays one file and the same model always draws the same picture.
- Draw edges as smooth curves. Orthogonal routing was tried and reverted.

## Consequences

- We own layout quality. The compactness rules (fixed box sizes, externals at the edges, packing unconnected nodes into columns) live in the viewer.
- Our VS Code extension hosts this same viewer instead of the FINOS visualizer.
