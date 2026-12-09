# Worked example: a polyglot, queue-based system

A made-up repo, used to show the rules on a shape unlike Rafiki: Go and Python services, Kafka, a worker with no listener, a scheduled job, and managed AWS resources from Terraform. It is not a real project.

## Repo

```
services/storefront-api/   Go, cmd/storefront/main.go, http.ListenAndServe(":8080") + grpc.NewServer() on :9090
services/fulfilment/       Python, celery worker consuming Kafka topic orders.placed, no listener
services/reports/          Python, k8s CronJob, nightly
web/                       React SPA, built to S3 + CloudFront
deploy/helm/               one chart per service, Kafka via the Strimzi operator CRD
deploy/terraform/          aws_db_instance.orders, aws_s3_bucket.reports, aws_cloudfront_distribution.web
CODEOWNERS                 /services/storefront-api @team-shop, /services/fulfilment @team-ops, …
```

## Discovery and decomposition

| Unit | Signal | Listeners | Becomes |
|---|---|---|---|
| `storefront-api` | `cmd/storefront/main.go`, Helm `Deployment` | 2: HTTP :8080, gRPC :9090 | parent `storefront-api` + children `storefront-api-public-api` (HTTP) and `storefront-api-internal-api` (gRPC) |
| `fulfilment` | Helm `Deployment`, `celery -A fulfilment worker` | 0 | `fulfilment`, `metadata.kind: "worker"` |
| `reports` | Helm `CronJob` | 0 | `reports`, `metadata.kind: "cron"` |
| `web` | `package.json` build, S3 + CloudFront in Terraform | — | `storefront-web`, `node-type: webclient` |
| Kafka | Strimzi `Kafka` CRD in Helm | — | `event-bus`, `node-type: service` (run in-cluster) |
| Postgres | `aws_db_instance.orders` | — | `orders-db`, `database`, `metadata.resource` set |
| S3 bucket | `aws_s3_bucket.reports` | — | `reports-store`, `database` |
| Shipping carrier | `SHIPPING_API_URL` in fulfilment config | — | `shipping-carrier`, `system` |

CODEOWNERS splits the repo into team scopes. Run for `@team-shop`, the file is `services/storefront-api/storefront.architecture.json`, and `fulfilment` becomes an external `system` with `details.detailed-architecture: "../fulfilment/fulfilment.architecture.json"`. Run with no scope and non-interactively, the whole repo is one file and that choice goes in `open-questions`.

## Relationships (abridged)

```json
{ "unique-id": "storefront-api-public-api-to-event-bus-publish", "protocol": "TCP",
  "description": "Publishes orders.placed after checkout.",
  "metadata": { "protocol-detail": "Kafka" },
  "relationship-type": { "connects": {
    "source": { "node": "storefront-api-public-api" },
    "destination": { "node": "event-bus" } } } },
{ "unique-id": "fulfilment-to-event-bus-consume", "protocol": "TCP",
  "description": "Consumes orders.placed.",
  "metadata": { "protocol-detail": "Kafka" },
  "relationship-type": { "connects": {
    "source": { "node": "fulfilment" },
    "destination": { "node": "event-bus" } } } },
{ "unique-id": "storefront-api-to-orders-db", "protocol": "TCP",
  "description": "Reads and writes orders and carts.",
  "metadata": { "protocol-detail": "PostgreSQL" },
  "relationship-type": { "connects": {
    "source": { "node": "storefront-api" },
    "destination": { "node": "orders-db" } } } }
```

## Edge attachment decisions

| Edge | Source → destination | Why |
|---|---|---|
| Browser calls checkout | `storefront-web` → `storefront-api-public-api` | inbound always hits the child |
| Publish `orders.placed` | `storefront-api-public-api` → `event-bus` | made in the checkout handler, a request path |
| Consume `orders.placed` | `fulfilment` → `event-bus` | consumers connect to the broker; flow step uses `destination-to-source` |
| Orders database | `storefront-api` → `orders-db` | shared by both APIs |
| Book shipment | `fulfilment` → `shipping-carrier` | worker is its own process |
| Nightly export | `reports` → `orders-db`, `reports` → `reports-store` | cron is its own process |

## Flow

`flow-place-order`: (1) web → public API `POST /checkout`; (2) public API → orders-db write; (3) public API → event-bus publish; (4) event-bus → fulfilment, `direction: destination-to-source`; (5) fulfilment → shipping-carrier book.

## Things deliberately not modeled

- `services/*/tests/docker-compose.test.yml` with LocalStack: dev-only.
- The Strimzi operator itself: platform, not part of this system.
- Prometheus `/metrics` on :8080: same listener as the API, not a split.
