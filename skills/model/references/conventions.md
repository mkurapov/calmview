# Conventions on top of CALM

These keep output stable across runs and repos, and feed the viewer and the PR diff. They live in `metadata` so the file stays schema-valid. Node `details` is reserved for CALM's own keys (`detailed-architecture`, `required-pattern`).

## Stable ids

Ids must come from the code, never from wording, order or the run. The same repo must produce the same ids every time.

| Thing | Id pattern | Example |
|---|---|---|
| Domain group | the folder that holds the domain, or the name prefix its packages share, kebab-cased, with no suffix; if that clashes with another id, the folder path joined with `-` | `payments` (from `services/payments/` or `packages/payments-*`), `packages-wallet` |
| Deployable unit | its package, service or workload name, kebab-cased | `orders-service` |
| Child API (one per listener) | `<parent>-<role>-api` | `orders-service-admin-api` |
| Module child (monolith fallback) | `<parent>-<module>` | `shop-app-checkout` |
| Interface | `<node>-<protocol or role>` | `orders-service-admin-api-http` |
| Infrastructure | its role, prefixed by the owning unit when not shared | `orders-db`, `event-bus` |
| External system | the vendor or partner, by role | `payment-provider`, `stripe` |
| `connects` | `<source>-to-<destination>`, plus `-<purpose>` when two edges join the same pair | `orders-service-to-event-bus-publish` |
| `interacts` | `<actor>-uses-<node>` | `customer-uses-storefront` |
| `composed-of` | `<container>-composed-of` | `orders-service-composed-of` |
| Flow | `flow-<verb>-<noun>` | `flow-place-order` |

Never rename an existing id unless the thing it names was renamed in code.

## Node metadata

```json
"metadata": {
  "sources": ["services/orders/**", "deploy/helm/orders/**"],
  "kind": "worker",
  "audience": "internal",
  "optional": true,
  "resource": "aws_sqs_queue.orders"
}
```

| Key | Required | Meaning |
|---|---|---|
| `sources` | yes, on every node whose code or config is in this repo | Glob paths, relative to the repo root, that the node owns. Powers repo links and the "affected components" diff. Externals and actors have none. |
| `kind` | when not a plain API | `worker`, `cron`, `function`, `module`, `library`, `domain` (a grouping `system`, see SKILL.md step 3b). The map names the first four under the part's name, so a missing one reads as a plain service |
| `audience` | no, default `public` | `internal` hides the node from published builds |
| `optional` | no | Feature-flagged or disabled by default |
| `resource` | for managed services | The IaC resource id |
| `category` | no | On a top-level external: what kind of provider it is, as the reader would name the group (`Payment providers`, `XRP Ledger`). Externals sharing a category draw as one box (see "External categories") |
| `provisioning` | no | `not-in-repo`: the node is seen only in local dev config (e.g. a compose `postgres`) and production provides it elsewhere (`deployment-sources.md`) |

Relationships may carry `metadata.protocol-detail` (see `protocol-mapping.md`).

## Flow metadata

On the flow:

```json
"metadata": {
  "phases": [{ "from": 1, "name": "Quote" }, { "from": 6, "name": "Authorize" }],
  "squash": ["payments"]
}
```

| Key | Meaning |
|---|---|
| `audience` | As on a node |
| `continues` | `<scope>/<flow-id>`: the flow in another scope that picks up after the last step |
| `phases` | Named stretches, in order, each running from step `from` until the next one starts. Steps before the first belong to none. Names are unique |
| `squash` | Ids of containers the sequence view draws as one lifeline when the flow opens. Steps between two of a container's parts become calls to itself |

On a step (transition):

```json
"metadata": {
  "depth": 2,
  "detail": "Checks the mandate's signature against the key in `cnf`.",
  "messages": [{
    "name": "Payment Mandate (closed)",
    "format": "SD-JWT VC",
    "description": "…",
    "doc": "docs/ap2/payment_mandate.md#examples",
    "example": { "payment_id": "<payment id>" }
  }]
}
```

| Key | Meaning |
|---|---|
| `depth` | 1 when absent. 2 or more for a step that is how the nearest step before it at a lower depth happens: implementation most readers skip. The depth-1 steps must read as the whole story. A flow starts at depth 1, and depth goes up one level at a time. Give a step children only when it is a real call that they carry out |
| `detail` | The longer account the short `description` leaves out. Plain text: a blank line starts a paragraph, backticks mark code. Write it when the label would run past about 12 words; leave it out when the label says it all |
| `messages` | What the step sends; only `name` is required. `format` is a short label (a media type, a token format). `doc` is where it is defined: a repo path with an optional `#anchor`, or a URL. `example` is a JSON value or a string, taken from the source, with placeholders marked (`"<payment id>"`). Never invent a field |

CALM 1.3 accepts `metadata` on a transition: `calm validate --strict` passes with it.

## External categories

A system that calls many outside providers draws a long column of externals with a fan of arrows into it. Tag top-level externals with `"metadata": { "category": "…" }` and the viewer draws each category as one box the reader can open in place, with one arrow per caller. It is the viewer's grouping, not the model's: the externals stay top-level nodes, flows still name them, and other CALM tools ignore the key.

- **When.** Always for cross-cutting externals, the ones that get arrows from almost every unit (error tracking, tracing, analytics, ops chat, notification email and push), as soon as there are two of them. For the rest, when the system has more than about 8 top-level externals; below that the column reads fine untagged.
- **What makes a category.** What the provider does for the system, named as a reader would say it. Use these names where they fit, so the same provider sits in the same box in every model:

  | Category | Examples |
  |---|---|
  | `Telemetry` | Sentry, Honeycomb, Datadog, an OTLP collector, Segment, Mixpanel, PostHog |
  | `Messaging` | Slack, PagerDuty, SendGrid, SES, Twilio, Pusher, Ably |
  | `Payment providers` | on/off-ramps, custodians, payout APIs, card processors, Stripe |
  | `Identity and banking` | Persona, Onfido, Plaid, bank-linking and KYC services |
  | `Platform services` | workflow engines, identity servers, secret stores and access gateways the system runs on (Temporal, Ory Kratos, Vault, Cloudflare Access) |

  One network seen through several endpoints is a category of its own, named after the network (`XRP Ledger` for testnet, mainnet and validator lists).
- **Two or more.** A category with one member draws as the member itself; don't invent a category for one external.
- **Outside party first.** Several externals run by one outside party are still one `system` composed of them (SKILL.md step 3). A category groups different parties that do the same job.
- **Retired: `role: "supporting"`.** Older models tagged cross-cutting externals `"metadata": { "role": "supporting" }` so the viewer could hide them. Replace it with a category (`Telemetry`, `Messaging`) on the next run. Until then the viewer groups them as `Supporting services`.

## Document metadata

```json
"metadata": {
  "repository": "https://github.com/org/repo",
  "scope": "services/orders",
  "generated-from": "a1b2c3d",
  "notes": "Ports from services/orders/config.ts; production protocol from deploy/helm.",
  "stated": [
    "orders-db: production uses a managed Postgres outside this repo (user, 2026-12-09)."
  ],
  "open-questions": [
    "orders-service-to-legacy-crm: target host only in prod secrets; assumed HTTPS."
  ]
}
```

`open-questions` holds every judgment call made without asking: unresolved call targets, assumed protocols, ambiguous groupings. The validator prints them so a human can review. A question the user answered "not sure" in step 3c starts with "For a maintainer:".

`stated` holds the facts the user gave in step 3c (SKILL.md) that the model relies on, one string each: `<id or topic>: <fact> (user, YYYY-MM-DD)`. One fact per entry: a partly sure answer is split into a `stated` entry and a "For a maintainer:" open question. They count as evidence, like `sources`, so a node with no source file can still be traced. Incremental runs keep every entry whose id still exists and don't ask about them again; drop an entry only when the user corrects it or its node is removed.

## Scope and files

- One file per **team scope**. A single-service repo is one scope. In a monorepo, a scope is a team-owned area: use CODEOWNERS when it maps teams to folders, otherwise top-level package folders, otherwise the whole repo.
- File name: `<scope-name>.architecture.json` at the scope's root.
- A node that belongs to another scope (in this repo or another) is an external `system` node with `"details": { "detailed-architecture": "<link>" }`. The link is a relative path inside a monorepo, a URL or git ref across repos.
- A flow that continues in another scope ends at that external node and sets `"metadata": { "continues": "<scope>/<flow-id>" }`.

## Incremental updates

Given changed paths (from `git diff --name-only <base>`), update only:

1. Nodes whose `sources` match a changed path, plus their relationships.
2. New deployable units found under changed paths.
3. Nodes whose every source path no longer exists: remove them, their relationships, and any flow step that used those relationships (note removed flow steps in `open-questions`).

Everything else stays byte-identical. Check with `check-calm.mjs --base <old file> --changed <paths file>`, which fails when a node or connection the changed paths don't touch was edited, renamed or dropped. Something with no `sources` of its own, such as an external, counts as touched when a part connected to it is.

## Walking back

`/calmview:since` sometimes needs the model of an older commit that never had one. Work it out from the current model, in reverse, so that everything untouched is identical and only real changes show up as differences:

1. Check the old commit out in a temporary worktree: `git worktree add --detach <tmp> <commit>`. Remove it when done.
2. Copy the current model. For each changed path, compare the two versions of the code and edit only what was different then:
   - a part whose files didn't exist yet: remove it, its connections and the flow steps that used them;
   - a part whose files are gone now: add it back with the usual id patterns and its old `sources`;
   - an interface, protocol, call or container that differed: put the old value back;
   - a flow that ran differently: put the old steps back.
3. Keep every id, name and description that doesn't have to change. Don't improve wording, regroup parts or fix old mistakes: each would show up as a change that never happened. A mistake that is in both versions stays in both.
4. For each edit, record the changed file that shows it, as `{ "<element id>": ["<path>"] }`, in an evidence file beside the model. No file, no edit.
5. Set `metadata.generated-from` to the old commit.
6. Validate against the old worktree, with the current model as the base: `check-calm.mjs <old model> --root <worktree> --base <current model> --changed <paths file>`.

The result is a working file. Never commit it.
