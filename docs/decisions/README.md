# Decisions

Records of decisions behind [SPEC.md](../../SPEC.md): what was chosen, why, and what was tried. The spec says what the tool does; these say why it does it that way. Work that was tried and set aside, or not yet decided, stays in the spec under Later and Future.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-calm-as-intermediate-representation.md) | Keep an intermediate representation, in CALM | Accepted |
| [0002](0002-ship-as-a-plugin.md) | Ship as a Claude Code plugin; Claude writes only the model | Accepted |
| [0003](0003-own-viewer-and-layout.md) | Build our own viewer and layout | Accepted |
| [0004](0004-audience-views-in-model-metadata.md) | Store audience views in the model's metadata | Accepted |

## Adding one

Copy the shape of an existing record: title, status, date, then Context, Decision and Consequences. Number them in order and never reuse a number. When a decision is replaced, mark the old one `Superseded by NNNN` instead of editing it away.
