# SPEC: Comparing a proposal's options

Status: built, 2026-12-17, on the two example proposals in [`examples/proposals/`](../examples/proposals). Extends [since-spec.md](since-spec.md), whose page it reuses.

## Summary

A proposal is a few options for one change to a system. The page shows one option at a time on the map, marked as the since page marks what changed: what the option adds, changes and removes, against the model as it is. The options are tabs in the map's toolbar. Every option is laid out on one shared layout, so switching tabs moves nothing and only the marks change. That way the reader sees the difference between two options as marks that come and go in place.

**Success:** a reviewer can tab between the options and say what each one adds and where, without losing their place on the map.

## Using it

```bash
node scripts/render.mjs <option.proposal.json | folder> ... -o <page.html> [--base <model>]
```

- A folder stands for the `*.proposal.json` files in it, in name order, which is the tabs' order.
- The base comes from `--base`, or from each option's `metadata.proposal.base.path`. All options must name the same one.
- An option that no longer fits its base fails the build and names the ids it expected. An option drafted against another version of the base (`base.hash`) still renders, with a warning.

The option files are patches, as before the since page replaced proposals: `nodes`, `relationships` and `flows` each `{ add, change, remove }` by unique-id, and `containers` to place new parts. `metadata.proposal` says what the option is: `option { id, name }`, `status`, `summary`, `tradeoffs` (each starting `Pro:`, `Con:` or `Risk:`), `axes` and `brief`.

## What the reader sees

```
 Grant spent amounts: 3 options for Rhyza
 [A: Payments BC] [B: Resource service] [C: Auth BC]     Changes  Details …  Step through a flow ▾
 [Today | With A]
 ──────────────────────────────────────────────────────────────────────────────────────────────
  map, with A's changes marked                              │ A: Payments BC   draft
                                                            │ The Payments BC keeps a spent …
                                                            │ ▾ 2 pros · 1 con · 1 risk
                                                            │ What it changes
                                                            │  Payments command handler: Checks …
                                                            │ Flows · Open questions
```

- **The tabs** take the place of the since page's Walkthrough / All changes tabs, at the start of the map's toolbar. Each option opens on All changes. There is no walkthrough: the panel's list is short, and the reader compares by switching tabs.
- **Today / With A** is the since page's Then / Now: Today is the base as it is.
- **The panel** opens with the option's name and summary, then its pros, cons and risks, each a section of its own. Then come what it changes, its flows and its open questions, the ones the option adds.
- **The link** keeps the option (`calmview-option=<id>`) with the rest of the map's place. `option="<id>"` on the element picks the one it opens on.
- **Switching tabs** keeps what is open, selected or toggled, as switching Then / Now does. A selected part that the new option doesn't have is let go.
- **In a flow, the tabs stay,** over the flow's title, so a flow the options do differently can be compared without leaving it. Switching keeps the flow and the step open; a step past the end of the new option's version starts the flow again.
  - **The lanes stay too.** A flow has a lifeline for every part that any option's version of it calls, in one order, so none moves when the option changes. The ones this option doesn't call are faint.
  - **Shared steps step back.** A step that every option has, word for word, is faint, so what this option does differently stands out. A flow that no option changes has nothing faint.

### What counts as a change

As on the since page, with one difference: **a new description is a change.** A proposal says what a part will do in its description ("Checks a new outgoing payment against its grant limits"), and that is often all an option changes. When the new description only adds to the old one, the list and the card show the added words.

## How it works

The since page already lays out Then and Now once, from both models merged, and draws only one side's parts. Proposals do the same across options.

1. **Each option becomes a changes file:** the base then, the option (the patch applied) now. `readChanges` compares them with `descriptions` on.
2. **The union.** `proposalOptions` merges each option with what it removes put back (`mergeModels`, side `both`), and lists every part and connection of all of them in one order: the base's first, then each option's, in tab order. A part keeps the container it has where it first appears. A connection counts as the same in two options when it goes between the same parts the same way; one that goes elsewhere under the same id is kept twice.
3. **Padding.** For each option and side, `padToUnion` adds the parts and connections only other options have, then sorts everything into the union's order. Every option now has the same parts, containers and connections in the same order, so the layout, which depends on nothing else, comes out the same. What was added is listed in `others` and never drawn, and its place stays empty.
4. **The same parts shown.** Databases and brokers are hidden unless Infrastructure is on, except where they change. On a proposal a part that any option changes is shown in every option, or a store one option adds would make room only in that option.
5. **The same containers open.** The page opens every container that holds a change in any option, so every option's changes are in sight and switching opens or closes nothing.
6. **The same lanes in a flow.** `optionFlows` lists each flow's steps as the base and every option have it, the base's first, then each option's in tab order. `buildSeq` makes a lifeline for each part those steps call, in that order, then for the open flow's own; a lifeline's place depends on the order and the parts' containers, both the same in every option. It also keeps each option's steps as relationship, direction and text, to tell which ones all options share.

The tests check that every option, on each side, has the same parts, containers and connections in the same order, for a small fixture and both examples. In the browser, every part and container is drawn at the same place in every option of both examples.

## Limits

- **A part that two options put in different containers** is drawn where it first appears, in every option; its card still says when an option moves it. As on the since page, drawing it in both places would take a lot of code for a rare case.
- **Box sizes follow names.** A part that one option renames can be wider in that option, and nudge its neighbours.
- **A flow is wide** when the options call many different parts: it has a lifeline for every one of them, so a flow can be wider than any one option needs.
- **A step that two options word differently** isn't shared, even when it does the same thing.
- **Audience views** are off, as on the since page.
- **The VS Code extension and `dev/serve.mjs`** don't open proposals yet. Only `render.mjs` does.
