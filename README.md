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

Embed in any docs site (Docusaurus, MkDocs, Starlight, VitePress, plain HTML):

```html
<script type="module" src="calmview.js"></script>
<calmview-map src="system.architecture.json" deep-links></calmview-map>
```

Style it with `--calmview-*` CSS variables (`--calmview-font`, `--calmview-accent`, …). With `deep-links`, the URL hash keeps the current level, node and flow step, so a page can link to one step of a flow.

## Repo layout

| Path | What |
| --- | --- |
| `commands/map.md` | The `/calmview:map` command: model, validate, render |
| `skills/model/` | Extraction skill, CALM reference notes and the validator (`scripts/check-calm.mjs`) |
| `skills/render/` | Render skill |
| `scripts/render.mjs` | Renders a model to a page or a component |
| `viewer/calmview.js` | The `<calmview-map>` web component, no dependencies |
| `dev/serve.mjs` | Live preview of any models (`node dev/serve.mjs [file or dir ...] [--theme t.json]`), reloading on viewer, model or theme changes |

The design is in [SPEC.md](SPEC.md), and the reasoning behind it in [docs/decisions](docs/decisions/README.md).
