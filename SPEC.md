# SPEC: Calmview, a repo → architecture visualizer

Last updated: 2026-12-09

## Summary

A Claude Code plugin that reads a repository, writes a committed architecture model (FINOS [CALM](https://calm.finos.org/)), and renders it into one standalone HTML file. The model is the product; the HTML is a deterministic view of it. Readers zoom from system context down to components, and step through flows one hop at a time.

## Goals

| Use case | Reader | What they need from the output |
| --- | --- | --- |
| System overview | Anyone who needs to see or explain the system: engineers, product, partners, talks and proposals | What the system looks like at a glance, without reading code or knowing the team |
| Onboarding | New engineer on the team, via the internal wiki | Where each service lives in the repo, what it talks to, how a request moves through it |
| Published docs | External integrators and partner teams | High-level view first, drill-down on demand, step-through of cross-system flows (e.g. a payment across parties) |
| Coming back | An engineer returning after weeks or months | What is different from the system they knew, and why |

Success for v1: run one command in a repo, get a model that passes validation and an HTML file that shows the system clearly at a glance, and that a new engineer can use without the author present.

Decisions behind this spec, with the reasoning, are recorded in [docs/decisions](docs/decisions/README.md).

## Model format

The model is the intermediate representation between the repo and the page, written in FINOS CALM ([0001](docs/decisions/0001-calm-as-intermediate-representation.md)). Diffs compare it by stable id, a script renders it, and incremental runs edit only the nodes whose sources changed.

CALM leaves three gaps that the rest of this spec fills: flows have no branching or message detail (see Flows), there are no views (see Audience views), and models know it less well than C4 or Mermaid (hence the validator and reference notes).

## Pipeline and packaging

Claude does one job: write and update the model. Every later step is a script, so the HTML is reproducible and costs no tokens to rebuild ([0002](docs/decisions/0002-ship-as-a-plugin.md)).

```mermaid
flowchart LR
  repo["Repository<br/>code, compose, Helm, env config"]
  extract["Extract or update<br/>Claude, calmview:model skill"]
  model[("CALM model<br/>name.architecture.json")]
  validate["Validate<br/>check-calm, calm validate"]
  render["Render<br/>model into viewer template"]
  html["Standalone HTML<br/>or web component"]

  repo --> extract --> model --> validate --> render --> html

  classDef accent stroke-width:2px
  class model accent
```

The committed model is the hand-off point: extraction feeds it, and validation and rendering read it.

### Packaging: a plugin

A plugin, because it carries more than instructions: two skills, scripts, a prebuilt viewer and a command. Everything lives in this repo.

The plugin is called **Calmview**: a calm, simple view of how a system fits together. CALM is the model format, not the brand, so user-facing names use the `calmview` prefix (commands and skills `calmview:*`, the `<calmview-map>` element, `--calmview-*` CSS variables, `calmview-*` URL hash keys), and "calm" appears only where it means the format (`check-calm.mjs`, `calm-1.3.md`, `calm validate`).

| Part | Kind | Does |
| --- | --- | --- |
| `calmview:model` | Skill | Writes or updates the model, in full or incremental mode (see Extraction skill) |
| `calmview:render` | Skill | Validates the model, renders it (standalone page or docs component, optionally one audience view), looks at the result in a browser when one is available, and reports the output path and any validation warnings |
| `/calmview:map` | Command | Model, validate and render in one go |
| `scripts/check-calm.mjs` | Script | Structural and convention checks: references, ids, flows, source paths, domain groups, and renamed ids in incremental runs (see Extraction skill, Validator) |
| `scripts/render.mjs` | Script | Inlines the model into the viewer and writes one HTML file; `--component` writes the viewer and model for a docs site instead. Takes `--theme`, `--title` and `--audience` |
| `viewer/calmview.js` | Web component | The drill-down and flow-stepper app, no dependencies |
| `dev/serve.mjs` | Dev tool | Live preview for working on the viewer: loads it from source and reloads on any change to the viewer or a model |
| `vscode/` | VS Code extension | Previews `*.architecture.json` and `*.changes.json` files with the same viewer, live as the file changes; published separately (see VS Code extension) |
| `/calmview:since` | Command | Compares the system at two points in time and renders the changes (see What changed since) |
| `scripts/lib/check.mjs` | Module | The checks themselves, shared by `check-calm.mjs` and the VS Code extension |
| `scripts/lib/page.mjs` | Module | The standalone page, shared by `render.mjs` and the VS Code extension's Export to HTML |
| `scripts/changes.mjs` | Script | Compares two models by id, with the evidence git has for the time between them |

## Model scope

The model has three zoom levels, each a CALM construct the viewer can find without guessing.

| Level | Shows | CALM construct | Source of truth in the repo |
| --- | --- | --- | --- |
| L0 Context | The system, actors, external systems and peers | Top-level `system`, `actor` and external `system` nodes | Docs, config URLs, webhook and peer settings |
| L1 Services | Deployable units, databases, queues | `service` / `database` nodes in the system's `composed-of` | Compose, Helm, Dockerfiles, entrypoints |
| L2 Components | APIs per listener, workers, major modules | Children in a unit's `composed-of`, or a separate file via `detailed-architecture` | Server start calls, port config, routers |

One model file per team scope, owned by that team. In a single-service repo the scope is the whole repo. In a monorepo it is each team-owned area, following CODEOWNERS or top-level package folders; a monorepo owned by one team gets one file at its root. A team models only its own code. Anything outside its scope is an external `system` node, so no team needs context on another team's internals.

When a repo names its own domains (bounded contexts, subsystems, product areas), a domain level sits between L0 and L1. Each domain is a `system` node with `metadata.kind: domain` that holds its services and the stores only it uses. Domain nodes have no interfaces or connections of their own; the viewer rolls their services' connections up to them when zoomed out. The rule for when to group is under Extraction skill, What becomes a node.

### Stitching across repos and teams

Stitching is a separate step for onboarding onto flows that cross teams and repos. Each repo's file stays valid CALM on its own.

- **Links.** An external node that another scope models carries `detailed-architecture` pointing at that model file: a relative path inside a monorepo, a URL or git ref across repos. Stitching works the same either way.
- **Stitch step.** A script, with no LLM involved, follows those links, loads the linked models and merges them into one bundle. The viewer can then drill from one repo's external node into the other repo's model.
- **Cross-repo flows.** Each repo models only its own segment of a flow, ending at its boundary node. A segment names the next one in `metadata.continues` (`<repo>/<flow-id>`), and the stitched bundle plays the segments as one flow.

### Conventions on top of CALM

These go in `metadata` so the file stays schema-valid:

- **Stable ids.** Derived from the code (package or service name plus role), never from order or wording. Incremental runs and comparing models by id (what changed since, reconcile) depend on this more than on anything else.
- **Source paths.** Each node lists the paths it owns (`metadata.sources: ["packages/backend/**"]`). This powers repo links in the viewer and tells incremental runs which nodes a change touches.
- **Public surface.** `metadata.public: true` marks the nodes outsiders call, usually the services with exposed ports. Audience views select on it (see Audience views).

### Flows

1–5 flows per system, chosen as the paths a newcomer asks about first (make a payment, onboard a user). Each transition references an existing relationship. Response legs use `direction: destination-to-source`. Flows that cross systems live in the file of the system that starts them.

#### Keeping a long flow readable

A flow should read as one short story, with everything else a click away. The keys for this are in [conventions.md](skills/model/references/conventions.md), under Flow metadata.

- **Depth.** Some steps are only how another step happens: "Alice's app asks Rhyza for a quote" is the step, and the Payments API and Kafka hops behind it are its implementation. Those are marked as deeper steps and open folded under it. The depth-1 steps must read as the whole story on their own, because many readers never open the rest. Depth follows step order, so there are no parent ids or ranges to keep up to date.
- **Phases.** Named stretches of one flow, such as "Quote", "Authorize" and "Pay", for a flow that stays one story but is long enough to want chapters. They never overlap.
- **Squash.** A flow can name containers whose internals don't matter to it, and each opens as one lifeline. Step numbers, phases and deep links stay the same, and the reader can open them again.
- **Detail.** A step's label is about one line of what happens. The checks, keys and bindings behind it go in a longer account, shown on request.
- **Messages.** A step can carry what it sends: a request, response or signed document, with its format, where it is defined and an example. Examples come from the code, tests, schemas or spec, with placeholders marked; none are invented.

#### Linking flows (not built yet)

Links would let a long path be told as a few short flows, and a shared part (authorize a grant, resolve a wallet address) be written once. Today the model skill writes only `continues` into another scope, and the viewer shows no links.

- **Three kinds.** `continues` names the flow that picks up after the last step, in this file or another scope's. `step-flows` says that one step stands for a whole other flow, which must start and end on the step's two stops or use its relationship. `related` lists flows worth reading next, such as the failure path.
- **One direction, no cycles.** A link is written only on the flow that points, and the viewer works out backlinks. Following `continues` and `step-flows` never leads back to the start.
- **Only where the code shares it.** The skill links flows when the shared part is real in code, such as a reused handler or client call. Otherwise it leaves them unlinked.
- **Views.** A view that drops a flow drops the links into it, and the step that linked to it stays as a plain step.

### Audience views

One CALM file serves every kind of reader. Audiences are views stored in that file, not separate models, so they can't drift from the code. An integrator doesn't need bounded contexts, handlers or Kafka; a developer does.

- **Where views live.** `metadata.views` at the top of the model: a list of views, one marked `default`. A view with no `keep` list is the full model.
- **Rules, not lists.** A view's `keep` list uses selectors: `external` (top-level nodes with no parts), `public`, `type:<node-type>`, or a node id. A new internal service stays out of the integrator view without anyone editing it.
- **Collapse, don't delete.** Nodes a view hides merge into one internal node per container ("\<system> internals"), so connections and flows still make sense. Flow steps between hidden nodes disappear, and repeats merge.
- **Opening containers.** A model or a view can name a container the viewer opens with, so the reader lands on the part the page is about. `metadata.start` sets it for the model, a view's own `start` overrides it, and the `<calmview-map view="…">` attribute overrides both for one embed. The map opens that container in place, along with every container around it. A URL hash still wins: `calmview-open` lists exactly what is open, and a hash without it opens the start containers. The value is a node id with children in the current view; anything else falls through to the next source, then nothing is opened. Likewise `<calmview-map flow="…">` opens the embed on that flow at step 1, so a docs page about one flow can show it inline; a URL hash still wins, and an id the current view lacks opens the map. `render --audience` copies the view's `start` into the published model's `metadata.start`. Example: Rhyza is modelled inside the FSP that runs it, so the Rhyza docs would set `"start": "rhyza"` and open with FSP and Rhyza open, Rhyza's parts and its neighbours visible.
- **Depth.** A view's `depth` (a positive integer) drops flow steps deeper than it, so an integrator view can publish only the story (`"depth": 1`) while the developer view keeps every step, folded. Views don't reword flow steps: a flow's depth-1 steps are written once, for every reader, and the implementation goes under them. One wording per step means nothing to keep in line when the flow changes.
- **Rewording.** A view can rename nodes (`labels`) and rewrite descriptions (`descriptions`) for its reader. Flow steps are left to depth; the validator warns on a view that still has `steps`, which the viewer ignores.
- **Publishing one view.** `render --audience <view id>` applies the view before writing, so hidden nodes aren't in the output at all. In component mode the model is written as `<name>.<view id>.architecture.json`: a build output, never edited or committed.

`views` and `public` are our own keys inside `metadata`, which CALM leaves free-form. Other CALM tools accept the file and ignore them, so a different renderer shows the full model ([0004](docs/decisions/0004-audience-views-in-model-metadata.md)).

## Extraction skill

`calmview:model` reads a repo and writes or updates its CALM model, for any language and any deployment style. This section holds the decisions. The procedure, lookup tables and worked examples live in [the skill](skills/model/SKILL.md) and its [reference files](skills/model/references).

### Principles

- **Evidence only.** Every node, port and relationship traces back to source code, deployment config or a fact the user stated. Build output and local env files never count on their own, because they keep keys the code no longer reads. A call whose target can't be traced becomes an open question, not an invented node.
- **Same code, same model.** Ids come from the code and change only when the thing they name is renamed there. Protocols outside CALM's list go through one fixed mapping, with the real one in `metadata.protocol-detail`. A regenerated model then shows only real changes.
- **Full or incremental.** A full run models the whole scope. Given changed paths or a base ref, an incremental run touches only the nodes whose `metadata.sources` match, and leaves everything else byte-identical.
- **Doubt is written down.** When a run can't ask, it picks the narrower option and logs it in `metadata.open-questions`, which the validator prints and the reply repeats.

### What becomes a node

- **A unit is a process.** Anything that runs on its own is a unit, and deployment config is the most trusted source for finding them. Libraries are not nodes, and a dev-only stand-in is replaced by the system it stands in for. A repo with no units stops and says so.
- **Split by listener.** A unit with two or more inbound listeners becomes a parent with one child API per listener, because each usually serves a different audience. A monolith with clearly separate domains gets module children instead. Splitting stops at modules, never classes or files.
- **Edges attach to the narrowest node.** A call made while handling a request belongs to that API; shared or background work belongs to the parent or worker. Nothing connects into a parent that has listener children. Producers and consumers both connect to the broker.
- **Calls, not imports.** An SDK is an outbound edge only where one of its API methods is called.
- **Domains come from the repo.** Units are grouped when at least two domains each hold two or more units, and at least two signals agree (folders or prefixes, docs, separate stores). One signal is not enough. The name comes from the repo, never from the skill or the user. A unit that fits two domains stays at the top level.

### Judgment calls

Some facts change the model but aren't in the repo: who owns the neighbouring systems, what production looks like, who reads the model, which journeys matter. An interactive run asks about them once, after discovery and before wiring, so each question can name what was found.

- **Opt-out first.** The person running the skill may be onboarding and unable to answer. "Model from the code alone" gives the same result as a non-interactive run.
- **One round, only what the code can't settle.** The questions that change the model most go first, and whatever doesn't fit becomes an open question. Ports, protocols, call targets and domain grouping are never asked about.
- **Every question has a default** and accepts "not sure", which keeps the default and leaves a question for a maintainer.
- **Answers are evidence.** They go in `metadata.stated`, one line per fact, so a node that exists only because the user said so is still traceable. Incremental runs don't ask again.

### Validator

`check-calm.mjs` checks structure and the conventions above; it is not a full schema validation, so the skill also runs `calm validate` when the CALM CLI is available. Errors are things that would break the viewer or a comparison by id, such as unknown ids or an edge into a split parent. Warnings are things a person should look at, such as a node with no source paths. The script holds the full list.

- `--root <repo>` also checks that every source path exists.
- `--base <old file> --changed <paths>` also fails when something the changed paths don't touch was edited, renamed or dropped.

Not built yet: checking flow links (`continues`, `step-flows`, `related`) for unknown ids and cycles.

### Later: from-docs mode (maybe)

A third mode that builds the model from design documents when there is no code yet, or the code lags the design. It models what the team intends to build, not what runs.

Tried on the ILF Cards wiki (2026-12-08). The CALM shape, ids, listener split, flows and validator carried over unchanged. What didn't:

- Units come from component tables and sequence diagrams, so the stack and deployment references don't apply.
- Sources point at documents, so they prove only that a page exists. Repo links and incremental runs lose their meaning.
- Facts are stated, not verified, so more ends up in open questions (10 for ILF Cards).
- Some rules loosened: an SDK and a keystore stayed as nodes because a flow needed them, and one document naming the tiers was enough to group by domain.
- The documents described a target design that differs from what is deployed, so the model has to say which one it shows.

It would need a `metadata.basis` of `"docs"` or `"code"` that the viewer shows, its own reference for reading a wiki, and a step that compares the result by id with a code-based model once code exists. It conflicts with a current non-goal ("the model comes from code and config only"), so adopting it means narrowing that line to code-basis models.

## Renderer

The renderer is a prebuilt viewer template plus a script that inlines the model into it, producing one self-contained HTML file with no network calls. Claude runs the script; it does not write the HTML. The viewer and its layout are our own, not the FINOS visualizer or ELK.js ([0003](docs/decisions/0003-own-viewer-and-layout.md)).

### Principle: start simple, add detail on request

The first view shows only names and arrows. Any other detail stays hidden until the reader asks for it, through one of these levers:

| Lever | What it adds |
| --- | --- |
| Default view | L0, with the model's opening containers open in place (see Audience views): node names, faint unlabelled arrows, no protocols, ports or infrastructure |
| Hover | The first sentence of a node's or edge's description |
| Click (details panel) | Kind, description, interfaces, every connection, source links |
| Open in place | A container's parts, in a frame where its box was; any number open at once |
| Toggles | Infrastructure (databases and brokers; shown only when it would change the current view, so never in a flow, which draws every node it uses), Protocols (edge labels; in a flow, each step's protocol under its arrow, taken from the step's relationship, and left out on a hop to a broker whose name already says it), Changes (on a changes page only: marks what was added, changed and removed; off draws the system as it is now) |
| Categories | Top-level externals sharing `metadata.category` draw as one stacked box per category, named after it, which opens in place like any container, with one arrow per caller into the closed box. A category of one draws as its member. The grouping is the viewer's own: views, the validator and other CALM tools see the externals as written, and flows draw no category bands. Cross-cutting services (telemetry, alerting, notifications) are a category like any other, so they stay on the map as one box instead of hiding behind a toggle; an older model's `metadata.role: "supporting"` externals group as "Supporting services" |
| Audience picker | Switches between the model's audience views; shown only when the model has views |
| Flow mode | The chosen flow, drawn as a sequence diagram |

If a detail doesn't help a first-time reader at L0, it starts hidden.

### Must have (v1)

These are the decisions about what a reader sees and can do. Sizes, thresholds, opacities and motion live in `viewer/calmview.js`; a number appears here only when it is a constraint.

#### Map

- **Open in place.** The map is one level, with no drilling in and no breadcrumbs. Clicking a container opens it where it stands, as a titled frame around its parts. Any number can be open, and they nest. A closed container must look openable, and clicking an open frame selects it. What is open survives switching audience or side of a change, and a link to a hidden node opens the containers around it.
- **Deterministic layout.** Our own layered layout: the same model and view always draw the same picture. A map runs left to right, and turns top to bottom only when it would otherwise scroll sideways. It doesn't flip back and forth near that limit, and selecting something never turns it.
- **Compact layout.** The L0 and L1 views fit a docs content column (about 800 px) without sideways scrolling. A map too wide to fit shrinks only while its text stays readable, then scrolls.
- **Externals at the edges.** Actors and callers sit on the left (or top), and called systems on the right (or bottom).
- **Colour says whose a box is.** The accent marks the system's own boxes; grey marks actors and externals, including a group whose parts are all external. In a flow the accent marks the current step instead.
- **Surprising kinds are named.** A module, worker, cron job or function says so under its name, so it isn't taken for a service of its own that others call. When an open container's parts, databases and brokers aside, are all one such kind, its title says it once ("5 modules"). Nothing else is labelled on the map, there is no toggle, and flows leave it out; the card names every part's kind.
- **Groups never read as components.** A group is a thin outline with no fill; a component is a filled box. A frame that holds only another frame is drawn once, titled "A › B".
- **Arrows can be traced.** An arrow never passes behind a box or frame it has nothing to do with. Calls both ways between two boxes are one line with two heads. Where many edges would cross a frame's side in a tangle, they merge into one arrow per outside box; hovering it names the parts behind it, and selecting it lists their connections.
- **Quiet until asked.** Resting arrows are one even light grey, however many share a stretch. Hovering or selecting lights the related arrows and fades the rest. Hover tips are never clipped and keep clear of the arrows they explain.

#### Flows

- **Always a sequence diagram.** One lifeline per stop in order of first appearance, brokers included, and one numbered row per step with its text above the arrow. Containers are titled bands around their parts' lifeline heads. Phases are headings between rows; clicking one jumps to its first step.
- **Stepping.** Back / Next, the arrow keys or a click on a row move the current step, and the view follows it. The current step is highlighted, walked steps stay readable and coming ones are faded. The position reads `X / Y`, counting only depth-1 steps in Y.
- **Start with the story.** Steps with deeper steps under them open folded, and the bands in `metadata.squash` open squashed. The reader can fold or squash any of them, or all at once, and only the stops of visible rows get lifelines. Back / Next walk the visible rows. Squashing carries over between flows.
- **Step details on request.** A step with `detail` or `messages` carries a small mark. Clicking it, or the Details toggle, opens a panel that follows the current step and shows only what the diagram doesn't: the longer account, then each message with its format, definition link and example. It starts hidden, and a flow with no details has no panel.
- **Readable at any width.** A wide flow shrinks less than a map does, because its step text has to be read, then scrolls sideways with the current step.
- **Linked flows (not built yet).** A linked flow opens on its own, never inline. A step with one shows a "↳ flow name" chip that opens it at step 1, with a link back to the step it came from. The last step of a flow with `continues` offers "Continue: \<flow name\>". Related flows and backlinks are listed under the flow's description. A link into another scope is shown but disabled outside a stitched bundle.

#### Page

- **Toolbar.** It holds the title, the description, the flow picker and the toggles. Every control looks like a button, and one stands out as the next thing to do: *Step through a flow* on the map, *Next* in a flow. Controls the two share don't move between them. With one flow the picker is a button that names it; with none there is no picker. On a phone the toolbar stacks, and *Back* / *Next* get their own row. On a standalone page the toolbar and lifeline heads stay pinned while a flow scrolls; an embed pins them only if the host page opts in.
- **Selection card.** Selecting a node or edge on the map shows its description, interfaces, connections and source links in a card beside it.
- **Side panel.** A flow's step details, and the list of changes on a changes page, dock along the right edge. Opening the panel never resizes a flow, and moves it only if the panel would cover the current step. The reader can resize the panel, and the width is remembered. It stays in view as the diagram scrolls, and drops below only when the two don't fit side by side.
- **Deep links.** The URL hash holds the view state, so a wiki page can link to one step of a flow (see the table below).
- **Accessible motion.** With reduced motion set, the diagram and panels move without animation.
- **Embeddable.** Works opened directly, in an iframe on a wiki, and dropped into a static docs site. Light and dark theme follow the host.

Other pages link with these hash keys, so they keep working once published. The host page's own anchor stays in front (`#explore-the-services&calmview-flow=…`).

| Key | Holds |
| --- | --- |
| `calmview-node` | The selected node's id |
| `calmview-open` | Ids of the containers open on the map; left out when they are the opening ones, empty when all are closed |
| `calmview-flow` | The open flow's id |
| `calmview-step` | The step's number as shown, such as `3` or `2.3`; a folded step unfolds the steps above it |
| `calmview-unfold` | Numbers of the unfolded steps, or `all` |
| `calmview-squash` | The reader's changes to squashing: `a,-b` squashes `a` and opens `b` |
| `calmview-audience` | The audience view's id |
| `calmview-diff`, `calmview-at`, `calmview-stop` | On a changes page only: the tab, the side (`then`) and the walkthrough stop |
| `calmview-view`, `calmview-expand` | Older links only: open one container, or (`1`) every container |

### Fitting into existing docs styling

The viewer takes its look from the host page through a small set of design tokens. It ships no visual identity of its own beyond neutral defaults.

| Output | Where it goes | How it picks up the host's style |
| --- | --- | --- |
| Web component (`<calmview-map src="model.json">`) plus a JS bundle | Docs sites: Docusaurus, MkDocs, Starlight, VitePress, plain HTML | Reads CSS custom properties (`--calmview-font`, `--calmview-fg`, `--calmview-accent`, `--calmview-border`, …), which pass into shadow DOM; `::part()` hooks for finer overrides; fonts and text colour inherit by default |
| Standalone HTML | Wiki pages, attachments, iframes | Tokens baked in at build time from a theme file (`render --theme docs-theme.json`); an iframe can't inherit the host's CSS |

- **Dark mode.** Follows the host's own switch: the `data-theme` attribute or class on `<html>` when one is present, `prefers-color-scheme` otherwise.
- **Typography and spacing.** Inherit from the surrounding text, so the diagram reads as part of the page rather than an embedded app.
- **Theme presets (later).** Token files for common docs themes, plus thin plugin wrappers (e.g. a Docusaurus component or MkDocs plugin) that copy the bundle and model into the build.

Tested on a Starlight docs site: a small Astro component wraps `<calmview-map>` and is marked `not-content` so Markdown styles leave it alone. A few lines in the site's stylesheet map `--calmview-fg`, `--calmview-border`, `--calmview-accent` and the rest to Starlight's `--sl-color-*` tokens, with the lighter accent in dark mode. `render --component` writes the viewer and model into `docs/public/architecture/`. The diagram fits the 720 px content column and flips with the site's theme switch.

### Later

- Search across nodes.
- Filter by tag.
- Sequence view: a narrower layout for flows with more than about 10 lifelines.
- Multi-repo bundle: several model files stitched through `detailed-architecture`.
- Human-edited layout: an edit mode in the viewer exports a committed pins file keyed by node id. Pinned nodes keep their place on re-render; new nodes are auto-placed around them.
- Shared libraries (maybe). Library packages as nodes (`metadata.kind: library`) inside the scope that owns them, with code dependencies in `metadata.depends-on` rather than CALM relationships, since they are imports, not runtime connections. Hidden behind a Libraries toggle, with dotted "uses" arrows. Main benefit: a reader sees which services import a client or domain library. Tried on Rhyza (2026-12-08) and set aside as too busy: libraries everything imports (common types, shared adapters) add about 26 arrows at the system level. Revisit with those left out or merged into one "shared code" node.

## VS Code extension

A small VS Code extension that opens the CALM files the skill writes and renders them with the same `<calmview-map>` component. It gives engineers the diagram next to the code while they edit or review the model, without running `render.mjs` or opening a browser. It adds no rendering of its own: if the page and the extension ever disagree, the viewer is the bug.

### What it does

| Feature | Behaviour |
| --- | --- |
| Preview | "Calmview: Open Preview" (and "Open Preview to the Side") on any `*.architecture.json` or `*.changes.json`, from the command palette, the editor title bar and the explorer context menu. Also offered as a custom editor ("Open With… › Calmview"), registered with `priority: "option"` so it never replaces the JSON editor or fights the FINOS CALM extension for the file. |
| Live update | Re-renders on every edit to the document, not only on save, debounced (~300 ms). Invalid JSON keeps the last good drawing with a banner naming the parse error and line. The current view, selection, flow and step survive a re-render when their ids still exist. |
| Source links | The details panel's source paths open in the workspace instead of on GitHub: a file opens, a folder is revealed in the explorer, a glob opens a quick pick of the matching files. Paths resolve against the checkout the model describes (see Finding the code), then the model file's folder and the workspace root, then the repository on the web. |
| Where am I | With a source file in front, the status bar names the part it belongs to. Clicking it, or "Calmview: Show This File's Part", selects that part in the preview. The most specific `sources` path wins; when several parts name the same file, the reader picks. |
| Branch changes | Parts whose files differ from where the branch left the default branch, committed or not, are marked as changed, also from inside a closed container. A part's details list the files. "Changes" in the toolbar turns the marks off. Follows edits, commits and branch switches. Off in an untrusted workspace, because it runs git. |
| Export to HTML | "Calmview: Export to HTML…" writes the same standalone page as `render.mjs`, from the model as it is in the editor, unsaved edits included. With audience views it asks who the page is for, offering the preview's current one first; an audience page leaves out what that view hides, as `--audience` does. It can then open the page in a browser, at the view the preview was showing. |
| Model links | A node with `detailed-architecture` pointing at a relative path or workspace file has an "Open its architecture" link that opens that file in a new preview. URLs and git refs stay plain links until stitching exists. |
| Reveal in model | "Reveal in model" in the details panel moves the text cursor to the selected node, relationship or flow in the JSON (found by `unique-id`). The reverse, "Show in preview", selects the element under the cursor. |
| Theme | Follows the VS Code colour theme: the extension sets the viewer's `theme` attribute from the webview's `vscode-light` / `vscode-dark` / `vscode-high-contrast` body class, and maps `--calmview-*` tokens to `--vscode-*` theme colours (interface font, foreground, background, focus border, link colour). |
| Audience views | The audience picker works as on the page. A status-bar item shows the active view. |
| Problems | Runs the same checks as `check-calm.mjs` on open and on change, and reports failures and warnings in the Problems panel, placed on the offending element where it can be found. `open-questions` show as information diagnostics. Source paths are only checked when at least one of the model's exists, so a model of code that isn't in the workspace doesn't fill the panel. |

Deep links don't apply inside a webview (there is no URL bar). "Copy Link to This View" in the preview's context menu builds the `#calmview-…` hash for the current state, so a reader can paste it after the published page's URL.

### Finding the code

A model can be kept in another repository than the one it describes. When `metadata.repository` isn't a remote of the checkout that holds the model, the extension looks for one that has it: first where the `calmview.repositories` setting says, then among the open folders and the folders beside them. A repository of the same name under another owner counts as a fork.

### How it reuses the viewer

- **One viewer, bundled.** The extension's build copies `viewer/calmview.js` from this repo into its `media/` folder, so it ships the same version the skill renders with. No fork, no second layout.
- **Model in, no network.** The webview loads the viewer through `asWebviewUri` and passes it the parsed document from a `postMessage`. The content security policy allows only the extension's own scripts and styles; nothing is fetched.
- **Host hooks in the viewer.** Small additions to the component, useful to any host page too (listed at the top of `viewer/calmview.js`):
  - a `calmview-source` event, cancelable, fired when a source link is clicked (with the node id and path); the extension handles it and the default (open the repo URL) runs only when not cancelled. `calmview-model` does the same for a link to another model file;
  - a `calmview-state` event on every view change (view, node, flow, step, audience), with a matching `state` property to restore it, which replaces the URL hash when `deep-links` is off. The state is written as the hash is, so it doubles as the copied link;
  - `swap(model)` for live updates, which keeps the view;
  - a `touched` property with the parts to mark as changed, for a branch being worked on;
  - a `select(id, step)` method for "Show in preview", and a `reveal` attribute that adds the "Reveal in model" links. Both use the ids in the file, also where an audience view merges or renumbers things.
- **Checks shared with the validator.** The check logic lives in `scripts/lib/check.mjs`, which both the script and the extension import, so the CLI and the Problems panel never disagree.

### Scope

- **In:** preview, live update, workspace source links, theme, Problems panel, publishing to the VS Code Marketplace and Open VSX.
- **Out:** editing the model through the diagram (same non-goal as the viewer) and running the extraction skill from VS Code (that is Claude Code's job).
- **Later:** a stitched preview that follows `detailed-architecture` links across workspace folders; the docs-site component (`--component`) and themes (`--theme`) from the extension.

### Packaging

Lives in this repo as `vscode/`, in plain JavaScript with no dependencies. Its build (`vscode/build.mjs`) only copies in the viewer, the checks and the page builder. It's published on its own, not inside the Claude Code plugin, because people who only read models (reviewers, other teams) need it without the plugin. The plugin's `calmview:render` skill mentions it when it reports the output path.

## What changed since

`/calmview:since` draws the same system at two points in time, for someone coming back to a repository. Its design is in [docs/since-spec.md](docs/since-spec.md).

## Milestones

1. **Model:** harden `calmview:model` with stable ids, `metadata.sources`, public-surface marking and incremental mode.
2. **Viewer:** drill-down, flow stepper, details panel, deep links, deterministic layout. Exit: a new engineer walks through one flow unaided.
3. **Publish:** audience views, docs-site and wiki embedding, multi-repo stitching.
4. **VS Code extension:** preview with live update, workspace source links and Problems panel. Exit: a reviewer opens a model in a PR checkout and walks a flow without leaving the editor.

## Non-goals

- Editing the architecture in the viewer. The model is changed through code and Claude, not by dragging boxes.
- Runtime discovery (traces, service mesh data). The committed model comes from code and config only; from-docs models, if adopted, are labelled with `metadata.basis` and never replace it.
- Security `controls`, unless a team supplies real requirement URLs.
- A hosted service. Output is a file; hosting is the wiki's or docs site's job.

## Open questions

- [ ] Does `calm docify` offer anything worth reusing, such as schema parsing or the page shell?
- [ ] Contribute our preview to the FINOS CALM VS Code extension as an alternative renderer, or ship our own extension? Ours first; revisit once the viewer's host hooks settle.
- [ ] How does the stitch step locate other repos' models: a URL or git ref in `detailed-architecture`?
- [ ] Where do cross-system flows live when two repos (and two teams) own the ends?
- [ ] Should flows be extracted from code, or written by a human and only validated by Claude?
- [ ] Should `metadata.views` move to a sidecar file (`<name>.views.json`) so the model stays plain CALM? Check whether CALM has added an official views concept first.
- [ ] Should `calmview:model` infer `metadata.public` from exposed ports and deployment config, and write audience views itself?
- [x] Who keeps a view's reworded flow steps in step when a flow's steps change? No one needs to: views no longer reword steps. Each step has one wording, the depth-1 steps tell the story for every reader, and a view's `depth` drops the rest (2026-12-14).
