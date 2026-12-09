# Protocol mapping

CALM's `protocol` enum is `HTTP`, `HTTPS`, `FTP`, `SFTP`, `JDBC`, `WebSocket`, `SocketIO`, `LDAP`, `AMQP`, `TLS`, `mTLS`, `TCP`. Many real protocols are not in it. Use this table every time, so the same code always maps to the same value; put the real protocol in the relationship's `metadata.protocol-detail`.

| What the code uses | `protocol` | `metadata.protocol-detail` |
|---|---|---|
| REST / JSON over HTTP, internal plaintext | `HTTP` | — |
| REST / JSON, TLS in production | `HTTPS` | — |
| GraphQL | `HTTP` / `HTTPS` (as above) | `GraphQL` |
| gRPC, plaintext | `HTTP` | `gRPC` |
| gRPC with TLS | `HTTPS` | `gRPC` |
| WebSocket | `WebSocket` | — |
| Socket.IO | `SocketIO` | — |
| Service mesh with strict mutual TLS (Istio, Linkerd) | `mTLS` | the app-level protocol, e.g. `HTTP` |
| RabbitMQ, ActiveMQ (AMQP) | `AMQP` | — |
| Kafka | `TCP` | `Kafka` |
| NATS | `TCP` | `NATS` |
| MQTT | `TCP` | `MQTT` |
| Redis | `TCP` | `Redis` |
| SQL database through JDBC (Java / Kotlin) | `JDBC` | the engine, e.g. `PostgreSQL` |
| SQL database through any other driver | `TCP` | the engine, e.g. `PostgreSQL` |
| MongoDB, Cassandra, other native drivers | `TCP` | the engine |
| AWS / GCP / Azure SDK calls (S3, SQS, DynamoDB, Pub/Sub) | `HTTPS` | the service, e.g. `AWS SQS` |
| SMTP | `TCP` | `SMTP` |
| LDAP | `LDAP` | — |
| SFTP / FTP | `SFTP` / `FTP` | — |

## HTTP or HTTPS

Use what production does. Signals for TLS: an `https://` default in config, TLS termination at an ingress or load balancer in IaC, or a cloud service URL. A call that leaves the cluster to a third party is `HTTPS`. If only local config exists, use `HTTP` and add an `open-questions` entry.

## Queues and topics

Model the broker as a node. Every `connects` edge points from the side that opens the connection to the broker:

- Producer → broker: description "publishes `orders.created`".
- Consumer → broker: description "consumes `orders.created`".

In a flow, the consume step uses `"direction": "destination-to-source"`, so the step reads as the message moving from the broker to the consumer.
