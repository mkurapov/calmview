---
name: render
description: Render a FINOS CALM architecture file (*.architecture.json) into an interactive view of the system — a standalone HTML page for a wiki, or a <calmview-map> web component for a docs site — with drill-down by level, flow stepping, a details panel and deep links. Use when asked to render, visualise, preview, publish or embed a CALM model or architecture diagram.
---

Render a CALM model with the bundled viewer. Claude does not write or edit the HTML: `scripts/render.mjs` inlines the model into `viewer/calmview.js`, so the same model always gives the same page.

Paths below are relative to this plugin's root (the folder that holds `scripts/` and `viewer/`).

## 1. Find and check the model

- Use the file the user names; otherwise look for `*.architecture.json` at the repo or scope root. None found: offer to create one with the `calmview:model` skill, and stop.
- Validate first with the checker bundled in the `calmview:model` skill, and fix errors before rendering:

  ```bash
  node <model-skill-dir>/scripts/check-calm.mjs <model>.architecture.json --root <repo-root>
  ```

  Warnings and open questions don't block rendering; mention them in the reply.

## 2. Pick the output

| The user wants | Command | Output |
|---|---|---|
| A page to open, attach or put on a wiki (default) | `node scripts/render.mjs <model> -o <out>.html` | One self-contained HTML file: viewer and model inlined, no network calls |
| To show what changed between two points in time | `node scripts/render.mjs <name>.changes.json -o <out>.html` | The same kind of page, with the changes marked. The changes file comes from `scripts/changes.mjs`; `/calmview:since` does the whole job. `--diff all\|tour` pins one way of showing them |
| To compare a proposal's options | `node scripts/render.mjs <folder of *.proposal.json> -o <out>.html` | The options as tabs over the base model, each on one shared layout. `calmview:propose` writes the options from a spec and renders them |
| To embed in a docs site (Docusaurus, MkDocs, Starlight, VitePress, plain HTML) | `node scripts/render.mjs <model> --component <dir>` | `calmview.js` and the model JSON in `<dir>`, plus the embed snippet printed to stdout |

Options for both:

- `--title "<text>"`: page title (standalone pages). Default: the model's `name` plus "architecture".
- `--audience <view id>`: publish one audience view only (see *Audience views*). Use it for pages written for one kind of reader: hidden nodes are left out of the output entirely, and the page has no audience picker. With `--component`, the model is written as `<name>.<view id>.architecture.json`.
- `--step-width <px>`: how wide a flow step's text may run before it wraps in the sequence view (default 480 on pages; `step-width="…"` on `<calmview-map>`, default 270). Pages are up to 1600px wide.
- `--theme <theme.json>`: design tokens to match a site's look, e.g. `{"accent": "#7c3aed", "font": "Inter, sans-serif", "radius": "6px", "dark": {"accent": "#a78bfa"}}`. Keys become `--calmview-<key>` CSS variables.

Default output location: `<model-name>.html` next to the model, unless the user names one. Don't commit output unless asked.

## 3. Check the result

If a browser tool is available, open the page and look at it: top level, one container opened in place, one flow if the model has flows. Otherwise say it wasn't viewed.

## 4. Reply

Give the output path, the node / relationship / flow counts the script printed, and for `--component` the embed snippet. Mention validator warnings or open questions that affect what the page shows.

## Audience views

One model, several readers. Someone calling the system from outside needs its public surface; someone working on it needs the internals. Don't make a second CALM file per reader, since it drifts from the code. Add views to the model instead:

- Mark the nodes outsiders call with `"metadata": {"public": true}` (the public APIs; usually the services with exposed ports).
- Add `metadata.views` at the top of the model. A view with no `keep` is the full model. A view with `keep` shows only the nodes its selectors pick (`external`: top-level nodes with no parts, `public`, `type:<node-type>`, or a node id) plus their top-level container. `external` skips the parts of a group of externals, so keep those by id: the group comes along as their container. When the system is nested inside its operator's group, keep the system by id too; otherwise the operator becomes the top-level container and the system's internals collapse into a box named after the operator. Set `metadata.start` to the operator's id (a view can override it with its own `start`) so the viewer opens with the operator open in place and the system visible inside it. Everything else collapses into one *internal* node per container, so connections and flows still make sense.

```json
"views": [
  { "unique-id": "full", "name": "Full", "default": true },
  { "unique-id": "external", "name": "External",
    "keep": ["external", "public"],
    "internal": { "name": "<system> internals", "description": "…" },
    "labels": { "<node id>": "<shorter name>" },
    "descriptions": { "<node, relationship, flow or model id>": "…" },
    "depth": 1 }
]
```

`hide` (node or flow ids) forces items out; `"internal": false` drops hidden nodes instead of combining them. In a view, flow steps between hidden nodes disappear and repeats merge, so an outside reader steps through only the calls that cross the boundary. Views don't reword steps: write each flow's depth-1 steps so they read for every audience ("Rhyza reserves the funds and prepares the ILP payment", not "Admin API calls the Payments API"), mark the implementation under them `"metadata": { "depth": 2 }`, and give the outside view `"depth": 1`.

The viewer shows an audience picker when the model has views, and keeps the choice in the URL (`calmview-audience=<id>`). `audience="<id>"` on `<calmview-map>` pins one view and hides the picker, but the full model is still in the page; use `--audience` when readers must not see the internals. `view="<node id>"` on `<calmview-map>` opens one embed with that container (and the ones around it) open in place, overriding `metadata.start` and the view's `start`.

## What the viewer does

For explaining the page to users, or choosing what to put in the model:

- **Starts simple.** Opens at the top level: names and arrows only. Databases and message brokers are hidden until *Infrastructure* is on; protocol labels appear with *Protocols*.
- **Open in place.** The map is one level, with no breadcrumbs. Clicking a node with `composed-of` children opens it where it stands, as a frame around its parts (the ⌄ arrow closes it); a closed one is drawn as a stack with a soft outline, in flows too. Connections roll up to the nearest visible node. Any number of containers can be open at once.
- **Kinds.** Parts with `metadata.kind` `module`, `worker`, `cron` or `function` say so under their name on the map. An open container whose parts are all one of these says it once by its title ("5 modules"). Other kinds show only in the details.
- **Details.** Hover shows the first sentence of the description. Click shows the details panel: kind, description, interfaces, every connection, and source links built from `metadata.sources`, `metadata.repository` and `metadata.generated-from`.
- **Flows.** *Step through a flow* lays the flow out top to bottom in order of first appearance, with message brokers as a bar alongside. Use Back / Next or the arrow keys; the active hop is highlighted. On rendered pages, the toolbar, lifeline heads and the phase being read stay pinned at the top and each step scrolls up to just under them, even in a flow short enough to fit the window; on a phone, only the toolbar's Back / Next row pins. Embeds don't pin by default, since pinning over someone else's article is intrusive; add `pin-steps` to `<calmview-map>` to opt in, with `--calmview-sticky-top` (the site's sticky header height) and `--calmview-bg` (the page colour) set to match the site.
- **Step details.** When a flow's steps carry `metadata.detail` (the longer account behind a short step label) or `metadata.messages` (the requests, responses or signed documents they send), those steps get a small mark after their label. Clicking it, or *Details* in the toolbar, opens a side panel that follows the current step with that text and each message's format, a Definition link and its example as highlighted JSON. It is hidden until asked for. On a map with changes, the same toggle hides and shows the list of them.
- **Deep links.** View state lives in the URL hash (`#calmview-node=<id>&calmview-open=<id>,…&calmview-flow=<id>&calmview-step=<n>`), so a wiki page can link to one step of a flow.
- **Theming.** Takes fonts and colours from the host page through `--calmview-*` CSS variables, and follows the host's light or dark mode (a `data-theme` or `dark` class on `<html>`, else the OS setting). `theme="light|dark"` on the element forces one.
- **Externals.** Actors and external systems sit in the outer columns, callers left and called systems right. On the map, the system's own boxes are tinted with the accent colour; actors and external systems are grey. In a flow the accent marks the current step instead, and every other lifeline head is grey. External systems have muted text in both. A group whose parts are all external (one outside party's systems) counts as external too: it sits at the edge, and its box is grey. Arrows both ways between two boxes are one line with a head at each end. When several parts of an open container call the same outside systems, each system gets one arrow from the container's frame; hovering or clicking it shows the parts behind it.
- **Layout.** Deterministic: the same model always draws the same picture. Each level is laid out left to right, or top to bottom when left to right would scroll sideways (for example after opening a wide container), and turns back only once left to right fits with room to spare.
