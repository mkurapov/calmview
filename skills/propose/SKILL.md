---
name: propose
description: Turn a spec for a change (a feature spec, design doc, ticket or RFC, as a file) into a few options for where that change could live in the architecture, each a patch against the repo's CALM model, and render them as one HTML page with the options as tabs. Use when asked to propose, compare or sketch options for a spec or feature, to "show where this could go", or to turn a spec into an architecture proposal.
---

Read a spec, work out two to four real ways to build it in this system, write each one as a proposal option against the current CALM model, and render them together. The reader tabs between the options on one map and sees what each adds, changes and removes in place.

`<plugin>` below is this plugin's root (the folder that holds `scripts/`, `viewer/` and `skills/`); run its scripts from the user's repo by that path. What the page shows is in `<plugin>/docs/proposals-spec.md`.

## 1. Read the spec and find the base

- **The spec.** The file the user names: markdown, text, a ticket export. No file given: ask for one, and stop. Pull out the ask (what must be true when it's done), the hard requirements, the nice-to-haves, and anything it says about where the work should go.
- **The base model.** The one the user names, else the `*.architecture.json` at the repo or scope root (several: ask which scope). None: offer to make one with `calmview:model` first, and stop. A proposal is only as good as the model it patches.
- **Is the base current?** In the repo the model describes, `git diff --name-only <metadata.generated-from> HEAD` lists what changed since it was made. If any of those files match a node's `metadata.sources`, the base is behind: say which parts, and offer to update it incrementally with `calmview:model` before going on. Non-interactive: go on, and say so in the reply.

## 2. Find the options

Read the code around the parts the spec touches, not just the model: handlers, stores, events, how requests flow today. Name the spec's terms by the model's parts ("the service that sends webhooks" is the notifications command handler). Where the code already does part of what the spec asks, or contradicts what the spec says about today, say so in the brief and build the options on what is there.

Then decide the choices that actually matter for this change, the **axes** ("Spent amounts live in", "Limit check runs in", "Concurrent creates"), and pick options that differ on at least one of them. Fewer axes that each option answers differently make a clearer comparison than many.

- **Two to four options.** Each a design someone on the team could argue for. No straw men to make one look good, and no two options that differ only in naming.
- **One sensible option only?** Say so and draft one. A single tab is still a useful picture of the change.
- **Stay within the spec.** Don't add work it doesn't ask for. A nice-to-have may be left out of an option if the option says so in a trade-off.
- **Ground every change.** A part an option changes or calls must exist in the base, or be added by that option. Never invent endpoints, ports or stores the spec and the code don't support; name the gap as an open question instead. A new service whose port isn't known yet gets its interface without one, and an open question.

## 3. Write each option

One file per option, `<letter>-<slug>.proposal.json` (`a-payments-bc.proposal.json`), all in one folder per spec, `proposals/<feature>/` next to the model unless the user names one. `<feature>` is the spec's ticket id or a slug of its title. The letter gives the tab order.

An option is a **patch** against the base, not a copy of it. Each of `nodes`, `relationships` and `flows` is optional and takes `add` (whole new items, shaped like the base's), `change` (by unique-id: its keys are merged into the base item's, a value replaces the base's, an array such as `interfaces` or `transitions` is replaced whole, and `null` deletes a key) and `remove` (unique-ids). `containers` maps a container's id to the new nodes to put in it:

```json
{
  "name": "<System> with <feature>: A: <option name>",
  "metadata": {
    "basis": "proposal",
    "proposal": {
      "feature": "<feature slug, the same in every option>",
      "option": { "id": "a-<slug>", "name": "A: <short name>" },
      "base": { "path": "<base model, relative to this file>", "hash": "sha256:<first 16 hex of the base file's sha256>" },
      "brief": "<the spec's ask in one paragraph, the same in every option>",
      "status": "draft",
      "axes": { "<axis>": "<this option's answer>" },
      "summary": "<two or three sentences: where the change lives and how it works>",
      "tradeoffs": ["Pro: …", "Con: …", "Risk: …"]
    },
    "open-questions": ["a-<slug>: <what this option leaves open>"]
  },
  "nodes": { "add": [ … ], "change": { "<id>": { "description": "…" } }, "remove": [ … ] },
  "containers": { "<container id>": ["<new node id>"] },
  "relationships": { "add": [ … ], "change": { … }, "remove": [ … ] },
  "flows": { "add": [ … ], "change": { … } }
}
```

- **Hash.** `shasum -a 256 <base> | cut -c1-16` (or `sha256sum`). The page warns when the base has moved on since the option was drafted.
- **Axes.** The same keys, in the same order, in every option. They are the comparison. An option that leaves one out answers "Not covered" and says why in a `Con:`.
- **Trade-offs.** Each starts `Pro:`, `Con:` or `Risk:`, one sentence, specific to this system ("payment commands are keyed by payment, so two creates under one grant can both pass the check"), never generic ("adds complexity").
- **Descriptions are changes.** Often all an option does to a part is give it a new job. Change its `description` to say what it will do: copy the base's text word for word and add to it, so the page can show just the added words.
- **New parts.** Follow `calmview:model`'s `references/conventions.md` for ids, `node-type`, `metadata.kind` and interfaces, as if the code existed. Put each new node in its container with `containers` (the container must have a `composed-of` relationship in the base). New nodes have no `metadata.sources` yet.
- **Flows.** Add the flows the spec introduces, shaped like the base's (`sequence-number`, `relationship-unique-id`, `description`, and `direction: "destination-to-source"` for a step against the arrow, such as a consumer taking from a queue), and written as `conventions.md` says. Change an existing flow when the option changes how it runs: `transitions` is replaced as a whole, so give the full list. Every step's relationship must exist in the base or be added by the option.
- **Open questions** start with the option id, so they stay with their option.

## 4. Render

```bash
node <plugin>/scripts/render.mjs <folder> -o <folder>/<feature>.html
```

An option that doesn't fit its base fails the build and names the ids it expected: fix the option (usually a typo in an id, or a relationship the option forgot to add) and run it again until it renders. `--title "<text>"` sets the page title; the default names the feature and the number of options.

If a browser tool is available, open the page and look at it: each tab, Today / With, and one flow an option adds or changes. Every option's changes should be in sight when its tab opens. Otherwise say it wasn't viewed. The page is one self-contained file, ready to share. Don't commit the options or the page unless asked.

## 5. Reply

Give the page's path and the option files, then one line per option (its name and its answer on the axes), the open questions, and, per option, any requirement of the spec it doesn't cover. Mention it if the base was behind, and anything in the spec the code contradicts.
