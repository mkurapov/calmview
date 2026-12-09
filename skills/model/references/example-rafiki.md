# Worked example: decomposing Rafiki

Source: https://github.com/interledger/rafiki (`rafiki.architecture.json` at repo root).

## Discovery

`packages/backend/src/config/app.ts` declares several ports, and `packages/backend/src/index.ts` starts several servers:

| Config key | Default | Start call | Becomes |
|---|---|---|---|
| `openPaymentsPort` | 3003 | `app.startOpenPaymentsServer` | `backend-open-payments-api` |
| `adminPort` | 3001 | `app.startAdminServer` | `backend-admin-api` |
| `connectorPort` | 3002 | `app.startIlpConnectorServer` | `backend-ilp-connector-api` |
| `autoPeeringServerPort` | 3005 | `app.startAutoPeeringServer` (flagged) | child with `metadata.optional: true` |

`packages/auth` is the same shape: auth server (3006), introspection (3007), interaction (3009), admin GraphQL (3003), service API (3011), so it becomes five children.

Port 9229 in docker-compose is the Node debugger, so it is ignored.

## Resulting nodes (abridged)

```json
{ "unique-id": "rafiki-backend", "node-type": "service", "name": "Backend",
  "description": "Core service (packages/backend), composed of the Open Payments resource server API, the Admin GraphQL API and the ILP HTTP connector API. Also owns accounting, payment workers and webhook dispatch." },
{ "unique-id": "backend-open-payments-api", "node-type": "service", "name": "Open Payments Resource Server API",
  "interfaces": [{ "unique-id": "open-payments-http", "port": 3003 }] },
{ "unique-id": "backend-admin-api", "node-type": "service", "name": "Backend Admin GraphQL API",
  "interfaces": [{ "unique-id": "admin-graphql-http", "port": 3001 }] }
```

```json
{ "unique-id": "backend-composed-of",
  "relationship-type": { "composed-of": { "container": "rafiki-backend",
    "nodes": ["backend-open-payments-api", "backend-admin-api", "backend-ilp-connector-api"] } } }
```

## Edge attachment decisions

| Edge | Source → destination | Why |
|---|---|---|
| Client calls Open Payments | client → `backend-open-payments-api` | inbound always hits the child |
| Token introspection | `backend-open-payments-api` → `auth-introspection-api` | made from the resource-server middleware, a request path |
| ILP packets out to a peer | `backend-ilp-connector-api` → peer | made by the connector's outgoing middleware |
| Postgres, Redis, TigerBeetle | `rafiki-backend` → db | shared by all APIs and workers |
| Webhooks to the operator | `rafiki-backend` → operator platform | sent by a background worker |
| Tenant sync to auth service API | `rafiki-backend` → `auth-service-api` | triggered from service layer, not tied to one API |

## Things deliberately not modeled

- `localenv/mock-account-servicing-entity`: a dev stand-in, so it is modeled as the external `ase-platform` system.
- `packages/mock-account-service-lib`, `packages/token-introspection`: libraries with no process.
- `packages/documentation`: a docs site, not part of the runtime.
