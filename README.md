# Fleet Copilot

A local, single-fleet interview demo for VOLTRO / FAMS. All positions, vehicles, loads and incidents are simulated. The map is a bundled schematic of Dubai and Sharjah. No provider key or hosted tiles are required after the initial build.

![Fleet Copilot dashboard with a simulated fleet](docs/overview.png)

## Start the demo

Install Docker with Compose v2 or later, then run from this directory.

```sh
docker compose up --build
```

Open [Fleet overview](http://localhost:3000) once [API readiness](http://localhost:4000/health/ready) returns 200. The first build downloads the images and packages. The PostGIS image uses amd64 emulation on Apple Silicon. Ports 3000 and 4000 must be free. Docker generates a local database password and keeps it in a project volume. No credentials are required on first start.

Use `docker compose up -d --build --wait` for a background run, `docker compose logs -f consumer worker api` for logs, and `docker compose down` to stop while preserving data. **Stop the simulator after your walkthrough** with `docker compose stop simulator` if leaving other services running. At 100 events/s raw history alone grows by 8.64 million records per day, plus indexes, Kafka logs and the ledger. For a small disk set `RAW_DAYS=1` before starting. Removing volumes with `docker compose down -v` permanently deletes this project's samples, credentials and benchmark database.

Optional configuration is in [.env.example](.env.example). Copy to `.env` and set `GEMINI_API_KEY` only to use the live provider. The model is configurable via `GEMINI_MODEL`, defaulting to [Gemini 3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models). The API falls back to deterministic SQL answers on provider failure. The mode is shown with each response. Set `DEMO_MODE=false` to disable scenario controls. The app has no login and is bound to the local machine. Do not expose it on a public network.

## Two-minute walkthrough

| Time | Action |
|---|---|
| 0:00 | Show the 200 vehicles and filter by status. Search for DXB-0042, inspect speed and fuel, then fit the map. |
| 0:20 | Open Performance. Explain the ten-second moving ingestion rate, database query duration and Kafka lag. |
| 0:40 | Return to Overview → Run scenario → Speeding. Open the new DXB-0004 incident. |
| 1:00 | Ask **Which vehicles are idle near Sharjah?** The tool uses a 10 km radius by default. |
| 1:25 | Expand evidence, check distance and timestamp, then click an ID to locate it. |
| 1:40 | Show [recorded query plans](docs/explain.txt) and discuss [sharding, replication and backpressure](docs/architecture.md). |

Three vehicles start with a simulated five-minute idle history near Sharjah. Additional scenarios target DXB-0004. A speeding or geofence override lasts 40 seconds. The idle scenario waits for the configured idle threshold and then holds for 40 more seconds. A new scenario replaces that vehicle's previous override. Try “Fleet summary”, “Recent alerts”, “Speeding summary”, “Low fuel”, “History DXB-0042” or “Vehicles within 5 km of Dubai”.

## System design

```mermaid
flowchart LR
  Sim[Simulator] -->|vehicle ID| K[Kafka telemetry.raw]
  K --> C[Batch consumer]
  C -->|Invalid| D[Kafka telemetry.dlq]
  C -->|One transaction| P[(PostgreSQL + PostGIS)]
  P -->|Outbox| W[Cache and retention worker]
  W --> R[(Redis)]
  P --> A[Fastify API]
  R --> A
  A -->|REST + SSE| U[Next.js and Leaflet]
  U -->|Questions| A
  A <--> G[Optional Gemini]
  A -->|Read-only SQL tools| P
```

Each application is a separate process. Shared TypeScript contracts and business rules live in `packages`. The workspace pins dependencies centrally. Compose provisions one broker, six keyed partitions, a 24-hour log, PostGIS, Redis and an idempotent initialiser. The API broadcasts changes every second through one shared polling loop. [Architecture notes](docs/architecture.md) explain ordering, retries, daily partitions, downsampling, AI guardrails and the capacity model for 50,000 vehicles.

### HTTP interface

[OpenAPI JSON](http://localhost:4000/openapi.json) · [Prometheus metrics](http://localhost:4000/metrics) · [Liveness](http://localhost:4000/health/live)

Paths below use `http://localhost:4000/api/v1`. All are GET except the two POST operations.

| Path | Parameters or output |
|---|---|
| `/vehicles`, `/vehicles/latest` | Metadata and latest positions |
| `/vehicles/:id/history` | Required UTC ISO `from` and `to`, optional `limit` (1–500) and opaque `cursor`. Reuse the same bounds with the returned `next`. |
| `/vehicles/nearby` | `lat`, `lng` and `radius` in metres, default 10,000 |
| `/alerts`, `/geofences` | Filter alerts by `vehicle_id`, `type`, `severity` and `active`. Geofences return GeoJSON geometries. |
| `/metrics`, `/stream` | Current indicators and server-sent snapshots followed by changes |
| POST `/demo/scenarios` | JSON `{"type":"speeding"}`, `idling` or `geofence` |
| POST `/copilot/chat` | JSON `{"question":"Idle vehicles near Sharjah?"}` returns answer, mode, vehicles and evidence |

Metrics show per-process cache hits, average ingestion latency based on the oldest event in each batch, the SQL duration of the dashboard statistics query, and invalid messages over the past 15 minutes. Lag is sampled every five seconds. A negative lag value means unavailable. Redis failure degrades reads to PostgreSQL.

## Verification

Use Node 24 and pnpm 10.34.10 for host development. Docker must be running for integration tests. Start the full Compose stack for browser and soak tests.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm integration
pnpm exec playwright install chromium
pnpm e2e
node benchmarks/soak.mjs
```

The integration test starts an isolated Compose project via Testcontainers. It checks a replay after a simulated commit/ack crash, a malformed record, cross-midnight partitions, incident suppression, out-of-order events, read-only SQL, aggregate refresh and Redis disconnect/recovery. Browser tests use the default 200-vehicle configuration and trigger a speeding incident. With Chrome installed, `PW_CHANNEL=chrome pnpm e2e` also works.

### Reproduce the benchmarks

Run the commands below with Compose running. They use `fleet_benchmark`, unique benchmark topics and Redis logical database 10. They share hardware with the live demo. Seed resets benchmark tables only. Run the SQL comparison immediately after seeding, before adding other samples.

```sh
docker compose exec api pnpm bench:seed
docker compose exec api pnpm bench:queries
docker compose exec api pnpm bench:replay
docker compose exec api pnpm bench:cache
docker compose exec -e RATE=500 -e DURATION=15 api pnpm bench:ingest
```

### Measurements from this checkout

Apple M2, 8 GB host RAM, Docker Desktop with eight virtual CPUs and about 3.8 GiB RAM. PostgreSQL 17 + PostGIS 3.5 under amd64 emulation. These figures describe this machine and simulated workload.

| 15-minute run, default fleet | Result |
|---|---:|
| Distinct vehicles / received updates | 200 / 90,000 |
| Mean of reported ingestion rates | 100.006 events/s |
| Highest sampled Kafka lag / final lag | 0 / 0 |
| GPS timestamp to SSE receipt, p95 | 1,159 ms |
| Latest-state HTTP read, p95 | 37.94 ms |

The host measured SSE delivery before browser paint. This is a proxy for dashboard latency. The process sampled 900 frames over 900.247 seconds. Point-in-time lag sampling can miss short spikes.

| SQL workload on identical 1M-row data | Unindexed heap | Partitioned and indexed |
|---|---:|---:|
| Latest 100 samples for one vehicle in one day | 121.477 ms | 0.212 ms |
| 500 m spatial search | 1,540.721 ms | 197.969 ms |
| Five-minute time range | 158.047 ms | 136.032 ms |

Single `EXPLAIN (ANALYZE, BUFFERS)` runs after a warm-up per query. [Full plans](docs/explain.txt) include planning time, rows, buffers and filtering. The history plan eliminated 14 partitions and read 104 shared buffers with an ordered index scan. The spatial search used GiST on populated partitions. The BRIN time scan still rechecked many heap blocks, so its improvement was smaller.

- Replay delivered 400 messages and persisted 200 distinct events. The separate integration test verifies raw rows and active incident counts.
- 15-second producer targets of 500, 1,000, 2,000 and 4,000 events/s yielded approximately 500, 999, 1,998 and 3,995 accepted events/s including drain. The highest run accepted 60,000 events in 15.018 seconds. These are short tests of ingestion, excluding the worker and UI on the benchmark topic. The maximum sustainable rate and the 25,000 events/s scale-out target remain unproven.
- For 100 reads of 200 positions, PostgreSQL p95 was 1.422 ms and Redis p95 was 1.599 ms. The small hot table was competitive with Redis including JSON parsing. The cache can offload reads, but this measurement shows no latency win at demo size.

# fleet-copilot
