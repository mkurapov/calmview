# Calmview

A calm view of software architecture.

Calmview is a Claude Code plugin. Claude reads a repository and writes an architecture model from what the code and deployment config actually say, and a script renders that model into an interactive page. Readers start at the system overview, drill down to services and components, and step through flows one hop at a time.

The model is the product: a committed `*.architecture.json` in [FINOS CALM](https://calm.finos.org/). The page is a fixed view of it, so the same model always gives the same page.

## Use it

Load the plugin in Claude Code:

```bash
claude --plugin-dir /path/to/calmview
```

Then, in the repo you want mapped, run:

```
/calmview:map
```

It writes or updates the model, validates it, and renders it to a standalone page. Add a scope or path to map part of a monorepo, `--component <dir>` to get a docs-site component instead, or `--audience <view id>` to publish one audience view.

To run one step on its own, ask Claude:

- **"Model this repo's architecture"** runs `calmview:model`. It writes or updates `<scope>.architecture.json`, citing a source file for every node, and validates it.
- **"Render the architecture"** runs `calmview:render`. It writes one self-contained HTML file for a wiki, or a web component for a docs site.

## Render without Claude

```bash
node scripts/render.mjs system.architecture.json -o system.html
```

| Option | Does |
| --- | --- |
| `--component <dir>` | Writes `calmview.js` and the model for a docs site, and prints the embed snippet |
| `--audience <view id>` | Publishes one audience view only, such as an integrator view |
| `--theme <theme.json>` | Design tokens to match a site, e.g. `{"accent": "#7c3aed"}` |
| `--title <text>` | Page title |
| `--step-width <px>` | How wide a flow step's text may run before it wraps (default 480; the bare component uses 270) |

## See what changed

Coming back to a repo after a while? In Claude Code, run:

```
/calmview:since "3 months ago"
```

It renders the current map with what was added, changed and removed since then, and a short list of the changes that matter, each linked to its commits. It takes a date, tag or commit, and starts from your last commit when you give none.

With two models you already have, no Claude needed:

```bash
node scripts/changes.mjs --from v1.4.0 --to main --then old.json --now new.json -o system.changes.json
node scripts/render.mjs system.changes.json -o changes.html
```

The page shows the changes two ways: a walkthrough of one change at a time, or all changes marked on one map. `--diff <tour|all>` pins one. To try them on a made-up shop, run `node dev/fixtures/shop.mjs`, then `node dev/serve.mjs` and pick `shop.changes`.

## Compare a proposal's options

A proposal is a few options for one change, each a patch against the current model (`<option>.proposal.json`, with `metadata.basis: "proposal"`). To have Claude draft the options from a spec and render them, run:

```
/calmview:propose path/to/spec.md
```

To render options you already have:

```bash
node scripts/render.mjs examples/proposals/grant-spent-amounts -o proposals.html
```

The options are tabs in the map's toolbar, each marking what it adds, changes and removes, with its pitch and trade-offs in the side panel. Every option is laid out with the parts of all the others, so a part stays where it is when you switch tabs and only the marks change. The tabs stay over a flow too, on lanes that don't move, with the steps every option shares drawn faint. Today / With A switches to the model as it is. The design is in [docs/proposals-spec.md](docs/proposals-spec.md).

## Preview in VS Code

The extension in [`vscode/`](vscode/README.md) shows the map next to the JSON, live as you edit, with the validator's findings in the Problems panel, and exports the same page `render.mjs` writes. It isn't on the Marketplace yet; build and install it with:

```bash
cd vscode && npm run package && code --install-extension calmview-0.1.0.vsix
```

## Embed

Embed in any docs site (Docusaurus, MkDocs, Starlight, VitePress, plain HTML):

```html
<script type="module" src="calmview.js"></script>
<calmview-map src="system.architecture.json" deep-links></calmview-map>
```

Add `pin-steps` to keep the toolbar, lifeline heads and current phase pinned while stepping through a flow, scrolling each step to the top, as rendered pages do (on a phone, only the toolbar's Back / Next row pins); on a site with a sticky header, set `--calmview-sticky-top` to its height and `--calmview-bg` to the page colour. Style it with `--calmview-*` CSS variables (`--calmview-font`, `--calmview-accent`, …). With `deep-links`, the URL hash keeps the current level, node and flow step, so a page can link to one step of a flow.

## Repo layout

| Path | What |
| --- | --- |
| `commands/map.md` | The `/calmview:map` command: model, validate, render |
| `commands/since.md` | The `/calmview:since` command: what changed between two points in time |
| `skills/model/` | Extraction skill, CALM reference notes and the validator (`scripts/check-calm.mjs`) |
| `skills/render/` | Render skill |
| `scripts/render.mjs` | Renders a model to a page or a component |
| `scripts/changes.mjs` | Compares two models and the commits between them |
| `scripts/lib/check.mjs` | The validator's checks, shared with the VS Code extension |
| `scripts/lib/page.mjs` | The standalone page, shared by `render.mjs` and the VS Code extension |
| `scripts/lib/proposals.mjs` | Reads a proposal's options and their base for `render.mjs` |
| `vscode/` | The VS Code extension |
| `viewer/calmview.js` | The `<calmview-map>` web component, no dependencies |
| `dev/serve.mjs` | Live preview of any models (`node dev/serve.mjs [file or dir ...] [--theme t.json]`), reloading on viewer, model or theme changes |
| `dev/*.test.mjs` | Tests: `node --test dev/*.test.mjs` |

The design is in [SPEC.md](SPEC.md), and the reasoning behind it in [docs/decisions](docs/decisions/README.md).
