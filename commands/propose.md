---
description: Turn a spec into a few architecture options against this repo's CALM model, compared as tabs on one page
argument-hint: "<spec file> [scope or path]"
---

Propose where a change could live in this repository's architecture, from a spec.

Arguments: $ARGUMENTS

The first is the spec file. The second, if given, is the scope or the model to propose against.

1. **Propose.** Follow the `calmview:propose` skill with that spec. If there is no model for the scope yet, or it is behind HEAD, offer to run `calmview:model` first, as the skill says.
2. **Reply** with the page's path, the option files, one line per option, and the open questions.
