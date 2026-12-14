---
name: model
description: Parse a codebase and produce a FINOS CALM (Common Architecture Language Model) architecture JSON file — nodes, relationships, interfaces and flows derived from the actual code and deployment config, in any language or deployment style. Use when asked to create, generate, update or extend a CALM / *.architecture.json file, to "model this repo's architecture in CALM", or to refresh the model after code changes.
---

Produce `<scope>.architecture.json` in CALM 1.3 from what the code and deployment config actually say. Every node, port and relationship must be traceable to a source or deployment file (build output and local `.env` files don't count, see `signals-by-stack.md`), or to a fact the user stated in step 3c; never invent endpoints, controls or URLs.

References, in this skill's directory (read the ones the step names):

- `references/calm-1.3.md`: document shape and enums.
- `references/conventions.md`: stable ids, `metadata` keys, scope and files, incremental updates. **Always read.**
- `references/signals-by-stack.md`: entrypoints, listeners, workers and outbound calls per language.
- `references/deployment-sources.md`: what each kind of deployment config tells you.
- `references/protocol-mapping.md`: one fixed mapping for protocols outside CALM's enum, and how to model queues.
- `references/example-rafiki.md`: a Node monorepo with multi-listener services.
- `references/example-event-driven.md`: a polyglot, queue-based system with workers and managed cloud services.

## Mode and scope

1. **Mode.** If the scope's `*.architecture.json` already exists and the user gave changed paths or a base ref, run **incremental** (see `conventions.md`): touch only nodes whose `metadata.sources` match. Otherwise run **full**.
2. **Scope.** One file per team scope (`conventions.md`). In a monorepo with several owners, use the scope the user named; if none, list the candidate scopes (from CODEOWNERS or top-level package folders) and ask. Non-interactive: model the whole repo as one scope and record that in `open-questions`.
3. **Size.** If the scope has more than about 8 deployable units, use a subagent per unit for steps 2–4 when the Agent tool is available. Give each one the unit's paths and these references, and ask for nodes, interfaces and outbound edges as JSON. You merge, wire cross-unit edges and write flows.

## Workflow

### 1. Discover deployable units

A deployable unit is anything that runs as its own process. Sources, in order of trust:

- Deployment config of any kind (`deployment-sources.md`). Each workload is a unit; off-the-shelf images and managed cloud resources are infrastructure or external nodes.
- Entrypoints in code (`signals-by-stack.md`): packages or folders with their own `main`, binary, Dockerfile or Procfile line.
- Libraries with no entrypoint are **not** nodes; they belong to whatever imports them.

For each unit record: paths it owns (these become `metadata.sources`), entrypoint, config file, env vars it reads, ports it exposes, and its `kind` if it has no listener (`worker`, `cron`, `function`).

Local/dev-only units (mock services, seeders, test harnesses) are not nodes. Model what they stand in for instead (e.g. a mock payment API becomes an external `system` for the payment provider).

**No deployable units at all** (a library or SDK repo): stop and tell the user. Offer a minimal model only if they want one: the library as one node with `metadata.kind: "library"` plus the external systems it calls.

### 2. Count listeners per unit (decomposition)

For each unit, find every inbound listener (`signals-by-stack.md`): separate port config keys, separate server-start calls, multiple `ports:` mappings (ignore debugger ports). Then:

- **No listener** (worker, cron, function) → one `service` node with no interfaces and `metadata.kind` set.
- **One listener** → one `service` node; the port goes on it as an interface.
- **More than one listener** → the unit is a container:
  - **Parent** keeps the unit's id, `node-type: service`, and has **no interfaces**. Its description lists its child APIs.
  - **One child** `service` per listener, with exactly one interface carrying the `port`. Name it by role ("Admin GraphQL API"), not by port. Id per `conventions.md`.
  - A `composed-of` relationship: `container` = parent, `nodes` = children. Parent goes in the system-level `composed-of`; children only in their parent's.
  - Feature-flagged listeners are still children, with `"metadata": { "optional": true }`.

Not a split: several route groups or gRPC services on one port; health or metrics endpoints on a port that also serves the API; a debug or admin port nothing else calls (omit it).

**Monolith fallback.** A unit with one listener whose code has several clearly separate domains (top-level modules or routers with their own data or handlers, e.g. `checkout/`, `catalog/`, `accounts/`) gets module children so the viewer has a component level: one `service` child per module with `metadata.kind: "module"`, no interfaces, in the unit's `composed-of`. The listener's interface stays on the parent. Stop at modules; never model classes or files.

If a listener's purpose or audience is unclear: interactive, add it to the step 3c questions with its port and start function; non-interactive, pick the narrower grouping and add an `open-questions` entry.

### 3. Identify infrastructure and externals

- Databases, caches, object stores → `database`, one node per logical store, not per server.
- Brokers → `service` if you run it, `system` if fully managed (`deployment-sources.md`).
- Things the code calls but doesn't own (third-party APIs, identity providers, peers, other teams' services) → `system`, with an interface per distinct endpoint the code is configured with. Another team's modelled service gets `details.detailed-architecture` (`conventions.md`).
- Several externals run by one outside party (a bank's core platform and its identity provider) → group them: one `system` for the party, `composed-of` its systems, no `sources`. The viewer treats a group whose parts are all external as external: outer column, dashed outline. Only group what one party runs; don't mix in actors or your own units (the one exception is the next rule). A view's `external` selector skips grouped systems, so list them by id in its `keep`.
- Software that one operator installs and runs in its own infrastructure (a self-hosted product, such as a payments platform an FSP deploys) → put the top-level system inside that operator's group: add it to the operator's `composed-of`, next to the operator's own systems, and say in the operator's description that the system runs in its infrastructure. Nest only when at least two of these signals agree:
  - Config points at one operator's own systems: one webhook URL, one identity provider URL, one rates or core-banking URL, all belonging to the same party.
  - The dev setup ships a stand-in for that operator (a mock of its platform in docker-compose).
  - Install docs, Helm charts or deployment guides address the operator ("deploy into your cluster").

  Signals against it: tenant ids, per-tenant webhook URLs or per-customer config mean you run the system for many customers (SaaS), so leave it at the top level. When the signals are mixed, leave it at the top level and add an `open-questions` entry (interactive: ask in step 3c). Once nested, the group holds your own units, so the viewer no longer draws it as external. Views must keep the system by id, since the viewer only brings along the top-level container, and set `metadata.start` to the operator's id so readers open on the system and its neighbours (`calmview:render`, Audience views).
- Cross-cutting externals (error tracking, tracing, analytics, ops chat, notification email or push) → tag `"metadata": { "category": "Telemetry" }` or `"Messaging"` once there are two of them. Still model them and their edges. More than about 8 top-level externals → tag the rest by category too, so the map draws one box per kind of provider. See `conventions.md`, "External categories"; replace any `"role": "supporting"` you find with a category.
- People → `actor`, one per distinct role. Separate apps with their own frontends serve different people (a wallet's account holder, a shop's customer), so they get separate actors even if the same person could use both. Browser or mobile apps → `webclient`.

### 3b. Group units by domain

Many repos organise services by domain: bounded contexts, subsystems, product areas. When they do, add a grouping level so the viewer can show domains before services.

**Group when** at least two domains each hold two or more units, and at least two of these signals agree:

- Units share a name prefix or a parent folder per domain (`payments-api`, `payments-worker`; `services/payments/*`).
- Docs name the domains: architecture diagrams, ADRs, a structure guide, "bounded context" or "domain" in the README.
- Each domain has its own store or topics (database name, schema, topic prefix).

One signal alone, such as a shared prefix, is not enough. Never invent a domain the repo doesn't name.

**How to model it:**

- One `system` node per domain, with `metadata.kind: "domain"`. Take its id from the repo's structure only: the folder that holds the domain, or the name prefix its packages share (`services/payments/` or `packages/payments-*` → id `payments`). The name is that folder or prefix too ("Payments"). Only when the repo's docs have their own word for these groups, add it to the name ("Payments bounded context"), so developers see the term they use. Never add a term the docs don't use ("domain", "app"), and never take a name from the user. Its `sources` cover the domain's packages or folders.
- A `composed-of` from each domain to its units and the stores only it uses.
- The top-level system's `composed-of` lists the domains, plus units outside any domain (gateways, edge APIs) and shared infrastructure (one broker or cache used by several domains).
- Domain nodes carry no interfaces and no `connects` edges. Edges stay on the services, so the viewer can roll them up to the domain when zoomed out.
- A unit belongs to exactly one domain. If one fits two, leave it at the top level and add an `open-questions` entry (interactive: ask in step 3c which folder it belongs to).

### 3c. Check with the user

Interactive runs only. A non-interactive run skips this step and uses the `open-questions` fallback everywhere.

Some facts change the model but aren't in the repo: who owns the systems next to it, what production looks like, who will read the model, which journeys matter. Ask about them here, in one round, after steps 1–3b and before wiring. By then each question can name what you found, and the answers still shape steps 4 and 5. Use the client's question tool if it has one, or one plain message.

1. **Offer an opt-out first.** Sum up what you found in one line (units, stores, externals, domains), then offer a model from the code alone. The opt-out is part of the same round, not a round of its own: the first line of the message, or a "code alone" option on every question in the tool. People onboarding often don't know the answers, and that's fine: "code alone" goes straight to step 4 and behaves like a non-interactive run.
2. **Ask only what changes the model and the repo can't settle.** Never ask for ports, protocols or call targets that the code shows. Pick from this list and drop whatever the repo already answers. Order what's left by how many nodes and edges the answer changes, and ask only what fits in one round: one call of the client's question tool, or one short message when there is no tool. Never ask a second round. Each question is a single decision with a single default. Several facts of the same kind (two port mismatches, three stores seen only in compose) may share one question as a short list, each item with its own default. Don't tuck an unrelated item into another question. Whatever doesn't fit goes in `open-questions`.
   - **Neighbour ownership.** For each prebuilt image or configured external that looks like it belongs to the same organisation (same GitHub org or image registry, a compose service with no code here): is it theirs, and does it have its own model file? The answer decides between a plain external and one with `details.detailed-architecture`, and how much of its wiring to draw.
   - **Production gaps.** Stores, brokers or ingress seen only in local dev config; ports or URLs that differ between local and deployment config; call targets set only in local files. Does it exist in production, and where?
   - **Readers.** "Who will read this model, and what do they need from it?" Leave it open: don't offer reader types, and use their own name for each reader. One kind of reader → no views. Several → one view per reader, with the reader who needs everything as the default view (no `keep`). Write the views in the format of `../render/SKILL.md`, section "Audience views" (`keep` selectors, `hide`, `internal`, `labels`, `start`), and set `metadata.public` on the nodes a view selects with `public`. The answer also decides whether module children are worth adding (step 2, monolith fallback).
   - **Flows.** Name 1–5 candidate flows from step 5's sources (end-to-end tests, API definitions, docs) and ask which to keep, change or skip.
   - **Borderline calls already made.** A unit that fits two domains, self-hosted vs SaaS with mixed signals, listeners from step 2 whose purpose is unclear. Never ask whether to group by domain or what to call a group: that comes from the repo's structure alone (step 3b).
3. **Give every question a default** and accept "not sure". Phrase it as what you will do and why ("I'll model Redis as wallet-only, since only the wallet backend reads REDIS_URL"). A bare "ok" accepts every default. Questions they skip count as "not sure".
4. **Record the answers.** Each fact they give goes in the document's `metadata.stated` (`conventions.md`). A stated fact counts as evidence, like a source file: a node that exists only because they said so (a production store, say) has no `sources` but is named in a `stated` entry. A "not sure" keeps the default and becomes an `open-questions` entry addressed to a maintainer ("For a maintainer: …"), so a newcomer ends up with a list of things to ask their team. When an answer is partly sure ("they exist in production, but I don't know where"), split it: one `stated` entry for what they confirmed, one maintainer question for the rest. Never put both in one entry.

**Incremental runs** read `metadata.stated` first and never re-ask what it answers. Ask only about units, stores or externals that are new under the changed paths, and only when the answer changes the model.

### 4. Wire relationships

Trace each outbound call (`signals-by-stack.md`, "Outbound calls"). Attach each `connects` to the **narrowest** node:

- **Inbound** edges target a child API and its interface. Nothing connects *into* a parent that has listener children.
- **Outbound from a request path** (middleware, route handler) → source is that child API (or module child).
- **Outbound from workers, schedulers or shared infrastructure** (DB, cache, webhook dispatch, telemetry) → source is the parent, or the worker node if it is its own process.
- **Queues**: both producer and consumer connect *to* the broker; the topic goes in the description (`protocol-mapping.md`).

Also add `interacts` for each actor → node they use, and `composed-of` for the system and each decomposed unit.

Set `protocol` from `protocol-mapping.md` only; put the real protocol in `metadata.protocol-detail` when the enum has no exact match. Every relationship gets a one-line `description` saying *what* flows over it, not just "calls".

### 5. Flows

Add 1–5 `flows` for the paths a newcomer asks about first. If step 3c settled the list, use it. Otherwise find them in this order: end-to-end or integration tests, OpenAPI / GraphQL / proto definitions, README or docs diagrams, then route handlers. Each transition references an existing relationship id with an ordered `sequence-number` starting at 1. Response legs and queue consumes use `"direction": "destination-to-source"`. A flow that continues in another scope ends at that scope's external node and sets `metadata.continues`. Keep each step's `description` to about one line (12 words or fewer) of what happens; put the checks, keys and bindings behind it in the transition's `metadata.detail` (`conventions.md`). A flow of more than about 10 steps that reads as a few stages (quote, authorize, pay) gets `metadata.phases: [{ "from": <sequence-number>, "name": "…" }]`, each phase running until the next starts; name stages the code or docs already name. When a step is carried out by a run of internal hops (a command over Kafka, handlers, a ledger write), write that step so it reads on its own for a reader outside the system ("Rhyza reserves the funds and prepares the ILP payment") and mark the hops after it `"metadata": { "depth": 2 }`: the viewer folds them under it, and an outside audience view drops them with `"depth": 1`. When the source defines what a step sends (a request or response schema, a signed document, a fixture or test payload), put it on the transition as `metadata.messages` (`conventions.md`): its name, format, where it is defined (`doc`) and an example taken from that source, with placeholders marked; leave steps whose payload the source doesn't define without one.

### 6. Validate

Run the bundled checker from this skill's directory and fix every error:

```bash
node <this-skill-dir>/scripts/check-calm.mjs <file>.architecture.json --root <repo-root>
```

`--root` checks that every `metadata.sources` path exists. In incremental mode also pass `--base <previous file> --changed <file listing changed paths>`; it fails if a node outside the changed paths lost or changed its id.

If the CALM CLI is available and allowed (`which calm`, or `npx @finos/calm-cli`), also run `calm validate -a <file> --strict` and read both `jsonSchemaValidationOutputs` and `spectralSchemaValidationOutputs`: fix every error, and fix or report every warning (`--strict` makes warnings fail). Run it from the file's directory: the CLI resolves relative `detailed-architecture` paths from the working directory. If the CLI isn't available, say so rather than claiming schema validation. Format with the repo's formatter if it has one.

## Output

- File at the scope's root: `<scope>.architecture.json`, `$schema` = `https://calm.finos.org/release/1.3/meta/calm.json`, document `metadata` per `conventions.md` (repository, scope, commit, notes, `open-questions`).
- In the reply: node / relationship / flow counts, the decomposed units and their children, every `stated` fact the model relies on, every `open-questions` entry, what was left out, and whether CALM CLI validation ran.
- Omit `controls` unless the user supplies requirement URLs.
