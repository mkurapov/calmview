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

CALM leaves three gaps that the rest of this spec fills: flows have no branching or message detail (see Linking flows), there are no views (see Audience views), and models know it less well than C4 or Mermaid (hence the validator and reference notes).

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
| `vscode/` | VS Code extension | Previews `*.architecture.json` files with the same viewer, live as the file changes; published separately (see VS Code extension) |
| `/calmview:since` | Command | Compares the system at two points in time and renders the changes (see What changed since) |
| `scripts/changes.mjs` | Script | Compares two models by id, with the evidence git has for the time between them |

## Model scope

The model has three zoom levels, each a CALM construct the viewer can find without guessing.

| Level | Shows | CALM construct | Source of truth in the repo |
| --- | --- | --- | --- |
| L0 Context | The system, actors, external systems and peers | Top-level `system`, `actor` and external `system` nodes | Docs, config URLs, webhook and peer settings |
| L1 Services | Deployable units, databases, queues | `service` / `database` nodes in the system's `composed-of` | Compose, Helm, Dockerfiles, entrypoints |
| L2 Components | APIs per listener, workers, major modules | Children in a unit's `composed-of`, or a separate file via `detailed-architecture` | Server start calls, port config, routers |

One model file per team scope, owned by that team. In a single-service repo the scope is the whole repo. In a monorepo it is each team-owned area, following CODEOWNERS or top-level package folders; a monorepo owned by one team gets one file at its root. A team models only its own code. Anything outside its scope is an external `system` node, so no team needs context on another team's internals.

When a repo names its own domains (bounded contexts, subsystems, product areas), a domain level sits between L0 and L1. Each domain is a `system` node with `metadata.kind: domain` that holds its services and the stores only it uses. Domain nodes have no interfaces or connections of their own; the viewer rolls their services' connections up to them when zoomed out. The rule for when to group is under Extraction skill, Domain grouping.

### Stitching across repos and teams

Stitching is a separate step for onboarding onto flows that cross teams and repos. Each repo's file stays valid CALM on its own.

- **Links.** An external node that another scope models carries `detailed-architecture` pointing at that model file: a relative path inside a monorepo, a URL or git ref across repos. Stitching works the same either way.
- **Stitch step.** A script, with no LLM involved, follows those links, loads the linked models and merges them into one bundle. The viewer can then drill from one repo's external node into the other repo's model.
- **Cross-repo flows.** Each repo models only its own segment of a flow, ending at its boundary node. A segment names the next one in `metadata.continues` (`<repo>/<flow-id>`), and the stitched bundle plays the segments as one flow.

### Conventions on top of CALM

These go in `metadata` so the file stays schema-valid:

- **Stable ids.** Derived from the code (package or service name plus role), never from order or wording. Incremental runs and comparing models by id (what changed since, reconcile) depend on this more than on anything else.
- **Source paths.** Each node lists the paths it owns (`metadata.sources: ["packages/backend/**"]`). This powers repo links in the viewer and tells incremental runs which nodes a change touches.
- **Flow step detail.** Each transition's `description` names the message ("POST /incoming-payments"); optional `metadata` per flow adds `actor-lane` hints and a one-line outcome.
- **Public surface.** `metadata.public: true` marks the nodes outsiders call, usually the services with exposed ports. Audience views select on it (see Audience views).

### Flows

1–5 flows per system, chosen as the paths a newcomer asks about first (make a payment, onboard a user). Each transition references an existing relationship. Response legs use `direction: destination-to-source`. Flows that cross systems live in the file of the system that starts them.

#### Linking flows

Flows can link to each other, so a long path is told as a few short flows instead of one 30-step flow, and a shared part (authorize a grant, resolve a wallet address) is written once and reused.

- **Continues.** A flow names the flow that picks up after its last step in `metadata.continues`. A bare id (`flow-settle-payment`) points into the same file; `<scope>/<flow-id>` points into another scope's model, as in Stitching across repos and teams.
- **Step detail.** A step can stand for a whole other flow: "get a grant" in the payment flow expands into `flow-request-grant`. CALM transitions take no `metadata`, so these links sit on the flow, keyed by sequence number: `"metadata": { "step-flows": { "3": "flow-request-grant" } }`. The linked flow must start and end on the same two stops as the step, or the step's relationship must be on its path.
- **Detail.** A step's label stays short, about one line of what happens ("Agent sends the closed mandates"); the longer account goes in `metadata.detail` on the transition: the checks a party makes, the keys it signs with, how the step binds to earlier ones. Plain text; a blank line starts a new paragraph and backticks mark code. Shown in the step's Details panel, under the label. Write it when the label would otherwise run past about 12 words; leave it out when the label says it all.
- **Messages.** What a step sends: the request, response or signed document that crosses the relationship, such as a mandate, a token or a receipt. These sit on the transition itself: `"metadata": { "messages": [ { "name": "Payment Mandate (closed)", "format": "SD-JWT VC", "description": "…", "doc": "docs/ap2/payment_mandate.md#examples", "example": { … } } ] }`. Only `name` is required. `format` is a short label (a media type, a token format, "not defined by the spec"), `doc` is a repo path with an optional `#anchor`, or a URL, for where the message is defined, and `example` is a JSON value or a string, shown as written. Take examples from the code, tests, schemas or spec the model is built from, and mark placeholder values as such (`"<payment id>"`); never invent a field. CALM 1.3's transition schema doesn't forbid extra keys, and `calm validate --strict` accepts `metadata` there (checked with the AP2 example, 2026-12-14), so unlike `step-flows` these need no keying by sequence number. Views copy a step with its messages when they keep or reword it. The validator checks that each message has a name and that `format`, `description` and `doc` are strings.
- **Phases.** Named stretches of one flow, such as "Quote", "Authorize", "Pay" in a 21-step payment: `"metadata": { "phases": [ { "from": 1, "name": "Quote" }, { "from": 6, "name": "Authorize" } ] }`. A phase starts at step `from` and runs until the next phase starts, so phases never overlap; steps before the first phase belong to none. Use them when a flow stays one story but is long enough to want chapters; when a stretch is worth reading on its own, make it a linked flow instead. A view moves `from` to the first step it keeps at or after it, and drops a phase left with no steps. The validator checks that `from` is a step of the flow, that phases are in order, and that names are unique.
- **Depth.** Some steps are how another step happens, which most readers can skip: in "Alice pays Bob on Dassie", "Alice's app asks Rhyza for a quote" is the step, and Rhyza's Payments API, Kafka and the STREAM probe behind it are its implementation. Mark those with `"metadata": { "depth": 2 }` on the transition (a step without one is depth 1). A step belongs to the nearest step before it with a lower depth, so there are no parent ids or ranges to keep up to date; depth 3 nests under a depth-2 step the same way. Write the depth-1 steps so they read as a whole story on their own, for the reader who never opens the rest, and give a step children only when it is a real call (a relationship) that the children carry out. A stretch another flow already tells ("as in Send a remote payment") goes in as deeper steps too, short ones, rather than as text between steps: flows have no notes. The sequence view opens with only depth-1 steps and numbers children under their parent (2.1, 2.2, …), so the top-level numbers stay put. A view can cap the depth it shows (see Audience views). The validator checks that `depth` is a positive integer, that a flow starts at depth 1, and that depth goes up one level at a time.
- **Squash.** A flow can name containers whose internals don't matter to it, drawn as one lifeline when it opens: `"metadata": { "squash": ["payments-bc"] }`. Steps between two of its parts become calls to itself, so step numbers, phases and deep links stay the same. The reader can squash or open any band in the viewer either way. The validator checks that each id is a node with parts.
- **Related.** `metadata.related: [<flow-id>, …]` lists flows worth reading next that are not a continuation, such as the failure path of a happy-path flow.
- **One direction.** Links are written only on the flow that points; the viewer works out backlinks. A flow can be linked from several flows.
- **No cycles.** Following `continues` and step links from any flow never comes back to it. The validator checks this.
- **Views.** A view that drops a flow drops the links into it; a step whose linked flow is dropped stays as a plain step.

The extraction skill writes links only when the shared part is real in code (a shared client call, a reused handler, a test helper that several end-to-end tests call); otherwise it leaves flows unlinked.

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

The extraction skill, `calmview:model`, reads a repo and writes or updates its CALM model. It works for any language and any deployment style. Every node, port and relationship must trace back to a file: it never invents endpoints, URLs or controls.

### Modes and scope

| Mode | When | What it touches |
| --- | --- | --- |
| Full | No model yet, or a rebuild is asked for | The whole scope |
| Incremental | A model exists and changed paths or a base ref are given | Nodes whose `metadata.sources` match a changed path, plus their relationships. Everything else stays byte-identical. |

- **Scope.** One file per team scope (see Model scope). In a monorepo, the skill uses the scope the user names. If none is named, it lists the candidate scopes from CODEOWNERS or top-level package folders and asks. When it can't ask, it models the whole repo and logs that choice.
- **Size.** With more than about 8 deployable units, it runs one subagent per unit. The main run merges the results, adds the edges between units and writes the flows.

### Workflow

1. **Discover deployable units.** A unit is anything that runs as its own process. Deployment config is the most trusted source: Compose, Kubernetes, Helm, Kustomize, Terraform, Pulumi, CDK, Serverless, SAM, ECS, Fly, Cloud Run, Procfile, Nomad, systemd. Next come code entrypoints such as `main`, binaries and Dockerfile `CMD`s.
   - Libraries with no entrypoint are not nodes.
   - Dev-only units (mock servers, seeders, LocalStack) are replaced by the system they stand in for.
   - A repo with no units at all (a library or SDK) stops and reports that.
2. **Decompose by listener.** Count the inbound listeners in each unit and apply the rule in the next table.
3. **Add infrastructure and externals.**
   - Databases and object stores → `database`, one node per logical store.
   - Brokers → `service` if self-run, `system` if fully managed.
   - Third parties and other teams' services → `system`. Another team's modelled service links to its model through `detailed-architecture`.
   - Several externals run by one outside party → one `system` for the party, `composed-of` them.
   - People → `actor`, one per role: separate apps with their own frontends get separate actors. Browser and mobile apps → `webclient`.
4. **Group by domain.** When the repo names its domains, add a domain level between the system and its units (see Domain grouping).
   - **Check with the user** (interactive runs only, see Judgment calls). One batch of questions about what the repo can't settle, before any wiring.
5. **Wire relationships.** Trace each outbound call and attach it to the narrowest node (table below). Every edge gets a one-line description of what flows over it.
6. **Write flows.** 1–5 flows, found in this order: end-to-end tests, OpenAPI / GraphQL / proto definitions, README diagrams, route handlers.
7. **Validate.** Run the bundled checker, plus `calm validate` when the CALM CLI is available.

### Decomposition rule

| Listeners in a unit | Modelled as |
| --- | --- |
| 0 (worker, cron, function) | One `service` node, no interfaces, `metadata.kind` set |
| 1 | One `service` node with the port as its interface. A monolith with clearly separate domains also gets module children (`metadata.kind: module`). Module splitting stops at modules, never classes or files. |
| 2 or more | A parent with no interfaces, and one child API per listener, each with one interface, joined by `composed-of`. Feature-flagged listeners get `metadata.optional`. |

Not a split: several route groups or gRPC services on one port, health or metrics endpoints on the API's port, and debugger ports.

### Domain grouping

Many repos organise services by domain. When they do, the model gets a level that shows domains before services. The rule came from a repo whose bounded contexts each hold several services and their own database.

- **Group when** at least two domains each hold two or more units, and at least two signals agree: a shared name prefix or a folder per domain; docs that name the domains (architecture diagrams, decision records, a structure guide); a store or topic prefix per domain. One signal alone isn't enough, and the skill never invents a domain the repo doesn't name.
- **Model** each domain as a `system` node with `metadata.kind: domain`, with its id taken from the folder that holds it or the prefix its packages share (`services/payments/` or `packages/payments-*` → `payments`). Its name is the same, plus the docs' own word for these groups when they have one ("Payments bounded context"); never a term the repo doesn't use, and never one from the user. It is `composed-of` its units and the stores only it uses. The top level lists the domains, units outside any domain (gateways, edge APIs) and shared infrastructure.
- **Edges stay on the services.** Domain nodes carry no interfaces and no `connects` edges, so the viewer can roll edges up to the domain when zoomed out.
- **One domain per unit.** A unit that fits two stays at the top level, with an open question.

### Edge attachment

| Edge | Attaches to |
| --- | --- |
| Inbound | The child API and its interface. Nothing connects into a parent that has listener children. |
| Outbound from a request path (middleware, handler) | That child API or module |
| Outbound from workers, schedulers, shared infrastructure | The parent, or the worker node when it runs as its own process |
| Queue publish and consume | Both sides connect to the broker. The topic goes in the description. A consume step in a flow uses `destination-to-source`. |

### Finding calls in any stack

The skill ships a table of signals for each stack: Node/TS, Python, Go, Java/Kotlin, Rust, .NET and Ruby. The table covers how each stack starts a process, opens a listener and runs a worker. Outbound calls are traced in this order:

1. Config values (`*_URL`, `*_HOST`, `*_TOPIC`, `.env.example`, Helm values)
2. Service-discovery hostnames that match a Compose or Kubernetes service
3. SDK clients (AWS, GCP, Stripe, …)
4. Generated clients (gRPC stubs, OpenAPI clients)
5. Message producers

Three rules keep this honest:

- **Evidence.** Source code, deployment config and config schemas count. Build output (`dist/`, `.next/`) and local env files (`.env`, `.env.local`) never count on their own, because they keep keys the code no longer reads. A key in `.env.example` must be confirmed by code that reads it.
- **Direct env reads.** Grep for `process.env.`, `os.Getenv` and the like across the source, not only the central config file. Clients often read their own URL.
- **Calls, not imports.** An SDK becomes an outbound edge only where an API method is called. An SDK used only to verify webhooks means an inbound edge from the provider and no outbound one.

If a call's target can't be traced to any of these, it goes into `open-questions` rather than becoming an invented node.

### Protocol mapping

CALM's protocol list has no entries for gRPC, Kafka or Redis, among others. The skill always uses one fixed mapping, so the same code always produces the same value and a regenerated model doesn't churn. The real protocol goes in `metadata.protocol-detail`.

| In code | `protocol` | `protocol-detail` |
| --- | --- | --- |
| REST, GraphQL | `HTTP`, or `HTTPS` if TLS in production | `GraphQL` when used |
| gRPC | `HTTP` / `HTTPS` | `gRPC` |
| Kafka, NATS, MQTT, Redis | `TCP` | the protocol name |
| RabbitMQ | `AMQP` | — |
| SQL via JDBC / other drivers | `JDBC` / `TCP` | the engine |
| Cloud SDK calls | `HTTPS` | the service, e.g. `AWS SQS` |
| Strict mesh mTLS | `mTLS` | the app protocol |

### Id patterns

| Thing | Pattern |
| --- | --- |
| Unit | its package or workload name, e.g. `orders-service` |
| Child API / module | `<parent>-<role>-api` / `<parent>-<module>` |
| Domain group | the domain's folder or shared package prefix, no suffix (`payments`); the folder path joined with `-` if that clashes |
| Interface | `<node>-<protocol or role>` |
| Connection | `<source>-to-<destination>[-<purpose>]` |
| Flow | `flow-<verb>-<noun>` |

Ids are never renamed unless the thing they name was renamed in code.

### Judgment calls

Some facts change the model but aren't in the repo: who owns the neighbouring systems, what production looks like, who reads the model, which journeys matter. An interactive run asks about them once, after discovery and before wiring, so each question names what was found:

- **Opt-out first.** The person running the skill may be onboarding and unable to answer. "Model from the code alone" gives the same result as a non-interactive run.
- **Only what the code can't settle.** Neighbour ownership, gaps in production config, the model's readers (an open question, using the project's own names for them, never a fixed list; several readers become one audience view each), which candidate flows to keep, and the borderline nesting and listener calls. Whether to group by domain, and what a group is called, come from the repo's structure alone and are never asked. Never ports, protocols or call targets the code shows. No fixed number: the most model-changing questions that fit in one round (one call of the client's question tool, or one short message), never a second round. Each question is one decision with one default; facts of the same kind may share a question as a list. The rest go to open questions.
- **Every question has a default** and accepts "not sure". A "not sure" keeps the default and becomes an open question addressed to a maintainer.
- **Answers are evidence.** They go in `metadata.stated`, one line per fact (a partly sure answer is split into a stated fact and a maintainer question), so a node that exists only because the user said so is still traceable. Incremental runs never re-ask what `stated` answers.

A non-interactive run, such as in CI, skips the questions, picks the narrower option and logs it in the document's `metadata.open-questions`. The validator prints that list and the `stated` facts, and the reply repeats both.

### Validator

`check-calm.mjs` is a structural check, not a full schema validation. It fails on:

- duplicate or unknown ids
- interfaces that don't exist
- inbound edges into a split parent
- connections to or from a domain group node, and domain group nodes with interfaces
- protocols outside the allowed list
- empty `composed-of` / `interacts` lists, and flows with no steps
- bad flow `direction` values
- a step `detail` that isn't non-empty text, step `messages` that aren't an array, or a message with no `name` or a non-string `format`, `description` or `doc`
- flow `phases` whose `from` isn't a step number of the flow, out of order, or with a missing or repeated name
- flow links (`continues`, `step-flows`, `related`) to flow ids that don't exist in the file, `step-flows` keys that aren't a step number of the flow, and cycles through `continues` and `step-flows`
- duplicate step numbers
- unreadable JSON

It warns on:

- ids that aren't kebab-case
- nodes not in any relationship
- gaps in step numbers
- non-CALM keys in `details`
- nodes in the repo with no source paths
- domain group nodes that aren't `system` nodes
- a `step-flows` link whose flow neither matches the step's two stops nor uses the step's relationship
- cross-scope links (`<scope>/<flow-id>`), which it can't resolve without the stitch step

Two flags add checks:

- `--root <repo>` checks that every source path exists.
- `--base <old file> --changed <paths>` fails when a node whose sources didn't change was renamed or dropped. This keeps incremental runs from churning ids.

### Bundled reference material

| File | Contents |
| --- | --- |
| `SKILL.md` | The workflow above |
| `calm-1.3.md` | CALM document shape and enums |
| `conventions.md` | Id patterns, metadata keys, scope and files, incremental rules |
| `signals-by-stack.md` | Entrypoints, listeners, workers, outbound calls per language |
| `deployment-sources.md` | What each kind of deployment config yields |
| `protocol-mapping.md` | The fixed protocol table and queue modelling |
| `example-rafiki.md` | Worked example: a Node monorepo with multi-listener services |
| `example-event-driven.md` | Worked example (made-up): Go and Python services on Kafka, with a worker, a cron job and Terraform-managed AWS resources |
| `scripts/check-calm.mjs` | The validator |

### Later: from-docs mode (maybe)

A third mode that builds the model from design documents (a wiki, ADRs, a design doc) when there is no code yet or the code lags the design. It models what the team intends to build, not what runs.

Tried on the ILF Cards wiki (2026-12-08), starting from `overview.md`. The CALM shape, id patterns, `open-questions`, protocol mapping, the listener split, domain grouping, flows and the validator all carried over unchanged. The parts that didn't:

- **Discovery.** Units come from the documents' component tables, entity pages and sequence diagrams, not from deployment config or entrypoints. `signals-by-stack.md` and `deployment-sources.md` don't apply.
- **Sources.** `metadata.sources` points at document pages, so `--root` only proves the pages exist, not that the code matches them. Repo links and incremental runs lose their meaning for these nodes.
- **Facts are stated, not verified.** Ports, protocols and call targets are what the text says. Anything the text leaves out (how a webhook reaches a service, which API funds a payment) goes in `open-questions`. ILF Cards needed 10.
- **Rules that loosened.** Library and on-device components (an SDK, a keystore) stayed as nodes because a flow needed them. A document naming the tiers was accepted as enough evidence for domain grouping, where code mode wants two signals.
- **Target vs deployed.** The documents described the target design (two ASEs), while the running environment differs (the Test Wallet plays both). The model's notes have to say which one it shows.

What the mode would need:

- A document-level `metadata.basis: "docs"` (versus `"code"`), so the viewer and readers can tell the two apart, for example with a "from design docs" badge.
- Its own reference: where to look in a wiki (overview, component and entity pages, flow pages), and how to read sequence diagrams into relationships and flows.
- A reconcile step: when the code exists, run code mode and compare by id. Differences show where docs and code disagree. That makes this mode a cheap starting point, not a replacement.

It conflicts with a current non-goal ("the model comes from code and config only"), so adopting it means narrowing that line to code-basis models.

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
| Web component (`<calmview-map src="model.json">`) plus a JS bundle | Docs sites: Docusaurus, MkDocs, Starlight, VitePress, plain HTML | Reads CSS custom properties (`--calmview-font`, `--calmview-fg`, `--calmview-accent`, `--calmview-border`, `--calmview-radius`, …), which pass into shadow DOM; `::part()` hooks for finer overrides; fonts and text colour inherit by default |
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
| Preview | "CALM: Open Preview" (and "Open Preview to the Side") on any `*.architecture.json`, from the command palette, the editor title bar and the explorer context menu. Also offered as a custom editor ("Open With… › CALM Viewer"), registered with `priority: "option"` so it never replaces the JSON editor or fights the FINOS CALM extension for the file. |
| Live update | Re-renders on every edit to the document, not only on save, debounced (~300 ms). Invalid JSON keeps the last good drawing with a banner naming the parse error and line. The current view, selection, flow and step survive a re-render when their ids still exist. |
| Source links | The details panel's source paths open in the workspace instead of on GitHub: a plain path reveals the file or folder in the explorer, a glob opens a quick pick of the matching files. Paths resolve against the folder that holds the model file, falling back to the workspace root. |
| Model links | A node with `detailed-architecture` pointing at a relative path or workspace file gets an "Open model" action that opens that file in a new preview. URLs and git refs stay plain links until stitching exists. |
| Reveal in model | "Reveal in model" in the details panel moves the text cursor to the selected node, relationship or flow in the JSON (found by `unique-id`). The reverse, "Show in preview", selects the element under the cursor. |
| Theme | Follows the VS Code colour theme: the extension sets the viewer's `theme` attribute from the webview's `vscode-light` / `vscode-dark` / `vscode-high-contrast` body class, and maps `--calmview-*` tokens to `--vscode-*` theme colours (editor font, foreground, background, focus border, link colour). |
| Audience views | The audience picker works as on the page. A status-bar item shows the active view. |
| Problems | Runs the same checks as `check-calm.mjs` on open and on change, and reports failures and warnings in the Problems panel, placed on the offending element where it can be found. `open-questions` show as information diagnostics. |

Deep links don't apply inside a webview (there is no URL bar). "Copy Link to This View" in the preview's context menu builds the `#calmview-…` hash for the current state, so a reader can paste it after the published page's URL.

### How it reuses the viewer

- **One viewer, bundled.** The extension's build copies `viewer/calmview.js` from this repo into its `media/` folder, so it ships the same version the skill renders with. No fork, no second layout.
- **Model in, no network.** The webview loads the viewer through `asWebviewUri` and sets `el.model` from a `postMessage` with the parsed document. The content security policy allows only the extension's own scripts and styles; nothing is fetched.
- **Host hooks the viewer needs.** Three small additions to the component, useful to any host page too:
  - a `calmview-source` event, cancelable, fired when a source link is clicked (with the node id and path); the extension handles it and the default (open the repo URL) runs only when not cancelled;
  - a `calmview-state` event on every view change (view, node, flow, step, audience), with a matching `state` property to restore it, which replaces the URL hash when `deep-links` is off;
  - a `select(id)` method for "Show in preview".
- **Checks shared with the validator.** The check logic moves out of `check-calm.mjs` into a module both the script and the extension import, so the CLI and the Problems panel never disagree.

### Scope

- **In:** preview, live update, workspace source links, theme, Problems panel, publishing to the VS Code Marketplace and Open VSX.
- **Out:** editing the model through the diagram (same non-goal as the viewer) and running the extraction skill from VS Code (that is Claude Code's job).
- **Later:** a stitched preview that follows `detailed-architecture` links across workspace folders; a "Render to HTML" command that runs `render.mjs` with the same flags as the skill.

### Packaging

Lives in this repo as `vscode/`, with its own `package.json` and build. It's published on its own, not inside the Claude Code plugin, because people who only read models (reviewers, other teams) need it without the plugin. The plugin's `calmview:render` skill mentions it when it reports the output path.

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
