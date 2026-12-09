# Signals by stack

Where to look for processes, listeners and outbound calls. Grep for these, then read the surrounding code to confirm. A match in a test, example or script folder does not count.

**What counts as evidence.** Source code, deployment config and checked-in config schemas. Build output (`dist/`, `build/`, `.next/`, `target/`, `*.d.ts` next to compiled code) and local env files (`.env`, `.env.local`, `.env.development`) are never evidence on their own: they go stale and keep keys the code no longer reads. `.env.example` is a hint; confirm each key in source code that reads it before adding a node or edge.

## Entrypoints (what runs as a process)

| Stack | Signals |
|---|---|
| Node / TS | `bin`, `main`, `start` in `package.json`; `node dist/index.js` in a Dockerfile `CMD` |
| Python | `if __name__ == "__main__"`, `[project.scripts]` in `pyproject.toml`, `uvicorn` / `gunicorn` / `celery` / `python -m` in a Dockerfile or Procfile |
| Go | `package main` with `func main()` (usually under `cmd/<name>/`) |
| Java / Kotlin | `@SpringBootApplication`, `public static void main`, `mainClass` in Gradle/Maven, a fat-jar `ENTRYPOINT` |
| Rust | `src/main.rs` or `[[bin]]` in `Cargo.toml` |
| .NET | `Program.cs` with `WebApplication.CreateBuilder` or `Host.CreateDefaultBuilder` |
| Ruby | `config.ru`, `bin/rails server`, `sidekiq` in a Procfile |
| Any | `CMD` / `ENTRYPOINT` in a Dockerfile, each line of a Procfile, each service in IaC (see `deployment-sources.md`) |

## Inbound listeners

| Stack | Signals |
|---|---|
| Node / TS | `.listen(`, `createServer(`, Koa / Express / Fastify / Hapi / Nest `app.listen`, Apollo `startStandaloneServer`, `new grpc.Server()` + `bindAsync` |
| Python | `uvicorn.run`, FastAPI / Flask / Django apps behind gunicorn, `aiohttp.web.run_app`, `grpc.server(` + `add_insecure_port` / `add_secure_port` |
| Go | `http.ListenAndServe`, `http.Server{Addr:`, `net.Listen(`, `grpc.NewServer()` + `Serve(` |
| Java / Kotlin | `server.port` / `management.server.port` in `application.yml`, `@RestController`, `ServerBuilder.forPort` (gRPC), Netty `bind(` |
| Rust | `axum::serve`, `TcpListener::bind`, `HttpServer::new(...).bind` (actix), `tonic::transport::Server` |
| .NET | `app.Run()`, `UseUrls` / `ASPNETCORE_URLS`, Kestrel `Listen` |
| Any | multiple `*_PORT` / `*Port` config keys; `ports:` / `containerPort` in compose or k8s |

A gRPC server that registers several services on one port is **one** listener. Name the child by the service group it serves; list the gRPC services in its description.

## Processes with no listener

These are still nodes (`service`, no interfaces). Set `metadata.kind`.

| Kind | Signals |
|---|---|
| `worker` (queue consumer) | Kafka `consumer.subscribe`, `@KafkaListener`, RabbitMQ `basic_consume` / `@RabbitListener`, SQS `ReceiveMessage` loops, Celery / Sidekiq / BullMQ workers, NATS `Subscribe` |
| `cron` | `CronJob` in k8s, `schedule:` in serverless / GitHub Actions deploy jobs, `node-cron`, `APScheduler`, Spring `@Scheduled` in a process of its own |
| `function` | Lambda / Cloud Functions / Azure Functions handlers, `functions:` in `serverless.yml`, `AWS::Serverless::Function` |

A worker loop that runs **inside** an API process is not a separate node. Say so in the parent's description and attach its outbound edges to the parent (see the attachment rule in SKILL.md).

## Outbound calls

Trace from the call site back to the target, in this order:

1. **Config value**: an env var or config key holding a URL, host or topic (`*_URL`, `*_HOST`, `*_ENDPOINT`, `*_TOPIC`, `*_QUEUE`). Check the config schema and Helm values, and also grep for direct reads anywhere in source (`process.env.`, `os.environ`, `os.getenv`, `os.Getenv`, `System.getenv`, `std::env::var`, `Environment.GetEnvironmentVariable`, `ENV[`). Clients often read their URL directly instead of through the central config file, so a key missing from the schema is not proof the call doesn't exist.
2. **Service-discovery names**: hostnames like `http://orders:8080` or `orders.default.svc.cluster.local` match a compose service or k8s `Service` name.
3. **SDK clients**: `new S3Client`, `boto3.client("sqs")`, `stripe.`, `twilio.`, Google Cloud client libraries. The target is the managed service or third party, even with no URL in config. An imported SDK is not a call: add the outbound edge only where an API method is invoked (`stripe.paymentIntents.create`, `s3.send(`).
   - **Webhook-only use.** When the SDK is used only to verify inbound requests (`stripe.webhooks.constructEvent`, `Webhook.verify`, `svix`, `twilio.validateRequest`), the edge goes the other way: provider → your webhook route, and there is **no** outbound edge.
4. **Generated clients**: gRPC stubs (`NewOrdersClient`, `OrdersStub`), OpenAPI-generated clients. The target is whatever serves that proto or spec.
5. **Message producers**: `producer.send`, `basic_publish`, `SendMessage`, `Publish(`. The target is the broker, and the topic or queue name goes in the description.

If a call's target cannot be resolved to any node, record it in `open-questions` (see `conventions.md`) instead of inventing a node.
