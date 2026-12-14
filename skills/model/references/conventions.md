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
| `kind` | when not a plain API | `worker`, `cron`, `function`, `module`, `library`, `domain` (a grouping `system`, see SKILL.md step 3b) |
| `audience` | no, default `public` | `internal` hides the node from published builds |
| `optional` | no | Feature-flagged or disabled by default |
| `resource` | for managed services | The IaC resource id |
| `role` | no | `supporting`: an external system no user-facing flow needs (see "Supporting services"). The viewer hides it behind a toggle |
| `provisioning` | no | `not-in-repo`: the node is seen only in local dev config (e.g. a compose `postgres`) and production provides it elsewhere (`deployment-sources.md`) |

Relationships may carry `metadata.protocol-detail` (see `protocol-mapping.md`). Flows may carry `metadata.audience`, `metadata.continues`, `metadata.phases` (`[{ "from": <sequence-number>, "name": "…" }]`, in order, each running until the next) and `metadata.squash` (container ids the sequence view draws as one lifeline when the flow opens). A flow step (transition) may carry `metadata.detail` (the longer account its short `description` leaves out) and `metadata.messages` (`[{ "name", "format", "description", "doc", "example" }]`, only `name` required): what it sends, shown beside the sequence view.

## Supporting services

Some externals get arrows from almost every unit but carry no business meaning: error trackers, tracing, analytics, ops chat. They are modelled like any other external, because where data goes matters (analytics gets user data), and tagged `"metadata": { "role": "supporting" }` so the viewer can hide them by default.

Decide with one test: **if this service is down, does a user-facing flow fail?** Yes → core, leave it untagged. No → supporting. Then check the category list, so the same service gets the same answer on every run:

| Category | Examples | Role |
|---|---|---|
| Error tracking, tracing, logs, metrics | Sentry, Honeycomb, Datadog, New Relic, an OTLP collector | supporting |
| Product analytics | Segment, Mixpanel, Amplitude, PostHog | supporting |
| Ops alerting and chat | Slack, PagerDuty, Opsgenie | supporting |
| Notifications the user doesn't act on to continue | transactional email (SendGrid, SES, Postmark), realtime push (Pusher, Ably) | supporting |
| A code or link the user must receive to continue | SMS verification (Twilio Verify), magic-link or OTP email | core |
| Payment, identity, KYC, custody, ledger, auth | Stripe, Persona, an IdP, a bank | core |

A service in two categories takes the stricter one: if the same email provider sends both receipts and login codes, it is core. Only external `system` nodes (no `sources`) can be supporting; never tag your own units, stores or brokers. Supporting nodes can still appear in flows, and the viewer shows them there.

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

Everything else stays byte-identical. Check with `check-calm.mjs --base <old file> --changed <paths file>`, which fails when an untouched node changes id or disappears.
