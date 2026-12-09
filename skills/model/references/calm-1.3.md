# CALM 1.3 cheat sheet

Schema: `https://calm.finos.org/release/1.3/meta/calm.json`. Docs: https://calm.finos.org

## Document shape

```json
{
  "$schema": "https://calm.finos.org/release/1.3/meta/calm.json",
  "unique-id": "my-system-architecture",
  "name": "My System",
  "description": "…",
  "metadata": { "repository": "https://…", "notes": "…" },
  "nodes": [],
  "relationships": [],
  "flows": []
}
```

All ids are kebab-case and unique across nodes, interfaces, relationships and flows.

## Node

```json
{
  "unique-id": "orders-api",
  "node-type": "service",
  "name": "Orders API",
  "description": "What it does and which package it lives in.",
  "metadata": { "sources": ["services/orders/**"] },
  "interfaces": [{ "unique-id": "orders-api-http", "port": 8080, "description": "…" }]
}
```

`node-type`: `actor`, `ecosystem`, `system`, `service`, `database`, `network`, `ldap`, `webclient`, `data-asset`. (Custom strings are allowed by the schema but avoid them.)

`details` takes only CALM's own keys: `detailed-architecture` (link to another architecture file that zooms into this node) and `required-pattern`. Everything else goes in `metadata` (see `conventions.md`).

Interfaces are free-form objects with a `unique-id`; common keys are `host`, `port`, `url`, `description`.

## Relationship types

```json
{ "unique-id": "a-to-b", "description": "…", "protocol": "HTTPS",
  "relationship-type": { "connects": {
    "source": { "node": "a", "interfaces": ["a-http"] },
    "destination": { "node": "b", "interfaces": ["b-http"] } } } }

{ "unique-id": "user-uses-ui",
  "relationship-type": { "interacts": { "actor": "user", "nodes": ["ui"] } } }

{ "unique-id": "system-composed-of",
  "relationship-type": { "composed-of": { "container": "system", "nodes": ["svc-a", "svc-b"] } } }

{ "unique-id": "svc-deployed-in-cluster",
  "relationship-type": { "deployed-in": { "container": "k8s-cluster", "nodes": ["svc-a"] } } }
```

`interfaces` on source/destination are optional; include them whenever the target node has more than one interface or the edge targets a specific port.

Relationships and flows may also carry a `metadata` object.

`protocol`: `HTTP`, `HTTPS`, `FTP`, `SFTP`, `JDBC`, `WebSocket`, `SocketIO`, `LDAP`, `AMQP`, `TLS`, `mTLS`, `TCP`. For anything else, use `protocol-mapping.md`.

## Flow

```json
{
  "unique-id": "flow-checkout",
  "name": "Checkout",
  "description": "…",
  "transitions": [
    { "relationship-unique-id": "ui-to-orders-api", "sequence-number": 1, "description": "…" },
    { "relationship-unique-id": "orders-api-to-db", "sequence-number": 2, "description": "…",
      "direction": "source-to-destination" }
  ]
}
```

Each transition needs `relationship-unique-id`, `sequence-number` and `description`. `direction` is optional (`source-to-destination` default, or `destination-to-source` for a response leg).

A flow takes only `unique-id`, `name`, `description`, `transitions`, `requirement-url`, `controls` and `metadata`; any other key fails validation. Set `requirement-url` to the test, spec or doc the flow was taken from when it has a stable URL.

## Controls

`controls` map ids to `{ "description", "requirements": [{ "requirement-url", "config" | "config-url" }] }` and may sit at the document, node, relationship or flow level. Only add them when the user provides real requirement URLs.

## Decorators (separate files)

Data that changes on its own schedule or is owned by another team (deployment targets, dashboards, on-call) can go in a `<name>.decorator.json` beside the architecture instead of in node `metadata`: `{ "$schema": "https://calm.finos.org/release/1.3/meta/decorators.json#/defs/decorator", "unique-id", "type", "target": ["<scope>.architecture.json"], "applies-to": [ids], "data": {…} }`. No other top-level keys. This skill doesn't write decorators unless asked.
