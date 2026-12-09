# Deployment sources

Deployment config is the most trusted source for what runs. Read every source the repo has; they often overlap (compose for local, Helm for prod). When they disagree, model production and note the difference in `metadata`.

| Source | Files | A node is | Infrastructure and externals from |
|---|---|---|---|
| Docker Compose | `docker-compose*.yml`, `compose*.yaml` | each service with a `build:` (yours) | services with only `image:`, classified by role (see "Local compose") |
| Kubernetes | `Deployment`, `StatefulSet`, `CronJob`, `Job` manifests | each workload | `Service` names, `ExternalName` services, operators' CRDs (e.g. `Kafka`, `PostgresCluster`) |
| Helm | `Chart.yaml`, `values*.yaml`, `templates/` | each workload template | subchart dependencies in `Chart.yaml` |
| Kustomize | `kustomization.yaml` | resources it includes | patches that add sidecars or env vars |
| Terraform / OpenTofu | `*.tf` | `aws_ecs_service`, `aws_lambda_function`, `google_cloud_run_service`, `azurerm_*_app`, … | `aws_db_instance`, `aws_sqs_queue`, `aws_s3_bucket`, `google_pubsub_topic`, … |
| Pulumi | `Pulumi.yaml` + program | the same resource kinds, in code | the same |
| AWS CDK | `cdk.json` + stacks | `Function`, `FargateService`, `ApplicationLoadBalancedFargateService` | `Table`, `Queue`, `Bucket`, `DatabaseInstance` |
| Serverless Framework | `serverless.yml` | each service; each function with its own trigger is a child | `resources:` block |
| AWS SAM | `template.yaml` with `Transform: AWS::Serverless` | each `AWS::Serverless::Function` | `AWS::Serverless::SimpleTable`, other `AWS::*` resources |
| ECS | task definition JSON | each container definition | env vars pointing at managed services |
| Fly.io | `fly.toml` | the app; each `[processes]` entry | `[[services]]` ports |
| Google Cloud Run / App Engine | `service.yaml`, `app.yaml` | each service | env vars |
| Heroku-style | `Procfile` | each process line (`web`, `worker`, `release` is not a node) | add-ons in `app.json` |
| Nomad | `*.nomad`, `*.hcl` jobs | each task group | `service` stanzas |
| systemd | `*.service` units | each unit | `ExecStart` arguments |

## Local compose

A compose file used for local development is good evidence of what the system **depends on** and weak evidence of how production is **laid out**.

- **Use it for dependencies:** backing stores, brokers, sibling services, the env vars each service reads, container ports, and the service names that outbound hostnames resolve to (`signals-by-stack.md`). Ignore host-side port mappings.
- **Production config wins on topology.** When Helm, Kubernetes, Terraform or another production source exists, it decides which units run and how. Compose only adds dependencies that the production config leaves out.
- **Classify `image:` services by role, not by whether they are built here:**
  - Off-the-shelf infrastructure (`postgres`, `redis`, `kafka`, `minio`) → `database`, or a `service` for a broker you run.
  - A prebuilt image of a system your org owns (for example `ghcr.io/<org>/<product>-*`), or one the code calls on its main paths → an external `system` with `details.detailed-architecture` when its model exists (`conventions.md`). Not infrastructure, and not dropped.
  - A mock or stub → the external `system` it stands in for.
- **A store or broker found only in local compose is still a node** if the code connects to it, because production needs one too. Set `"metadata": { "provisioning": "not-in-repo" }` and add an `open-questions` entry asking how production provides it.

## Managed services

A managed cloud resource is a node even though it has no code in the repo:

- Data stores (RDS, Cloud SQL, DynamoDB, Firestore, S3, GCS) → `database`, one per logical store.
- Brokers and queues (SQS, SNS, Pub/Sub, EventBridge, MSK, Service Bus) → `service` for a broker you run, `system` for a fully managed one.
- Third-party APIs (Stripe, Twilio, an identity provider) → `system`.

Name them by role ("Orders database"), not by resource id, and put the resource id in `metadata.resource`.

## Dev-only config

Ignore anything that exists only for local development or tests: mock servers, seeders, `docker-compose.test.yml`, `localstack`, `mailhog`, local reverse proxies and ingress (Traefik, nginx or Caddy present only in compose), debugger ports (9229, 5005, 2345). Model what a mock stands in for as an external `system`. If the production config has its own ingress, model that one instead.
