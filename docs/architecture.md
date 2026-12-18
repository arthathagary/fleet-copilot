# From a GPS fix to a grounded answer

## Processing boundaries

```mermaid
sequenceDiagram
  participant S as Simulator
  participant K as Kafka
  participant C as Consumer group
  participant P as PostGIS
  participant W as Worker
  participant R as Redis
  participant A as Fastify
  participant U as Next.js
  S->>K: telemetry.raw keyed by vehicle ID
  K->>C: Partition batch
  C->>K: Await DLQ acknowledgement for malformed events
  C->>P: Lock vehicles, claim IDs, append history, project state and alerts, enqueue cache updates
  P-->>C: COMMIT
  C->>K: Commit contiguous offsets
  W->>P: Read coalesced outbox
  W->>R: Compare versions and set latest
  W->>P: Acknowledge only the written event IDs
  A->>R: Multi-get current state
  A->>P: Read alerts, metrics, missing or stale positions
  A-->>U: Snapshot, then changes every second
  U->>A: Idle vehicles near Sharjah?
  A->>P: Bounded ST_DWithin via fleet_reader
  P-->>A: IDs, sample timestamps and distances
  A-->>U: Answer, references, tool evidence and mode
```

The simulator buffers one tick across Kafka retries. It emits ISO UTC timestamps at millisecond precision. Six partitions preserve key ordering and allow six active group members at most. A consumer processes three partitions concurrently and serialises chunks of at most 500 messages within each partition. A small live batch is expected with 200 vehicles. An unacknowledged offset can be replayed. The DLQ is also at least once, so its consumers should deduplicate by source topic, partition and offset.

The ingestion transaction locks affected vehicles in ID order. A separate event ledger enforces uniqueness across days because a [PostgreSQL partitioned unique constraint](https://www.postgresql.org/docs/current/ddl-partitioning.html) must include the partition key. New samples are ordered by timestamp then UUID. Earlier events remain in raw history and mark their hour for reaggregation. They cannot change live alerts or overwrite the current position. The latest row includes idle start and active rules. A partial unique index guarantees one unresolved incident per vehicle and type.

Speeding starts above 100 km/h and resolves at 95 or below. Idling requires ignition on and speed below 3 km/h for 300 seconds of event time. A boundary point counts as inside the assigned polygon. Gaps between samples count toward idle time. A production rule should also handle devices losing connectivity. The map uses a local schematic coastline, labels, stylised grid and route polylines. Positions and operating zones are simulated, unsuitable for navigation.

PostgreSQL commits independently of Redis. Each vehicle has at most one pending outbox row. A Lua comparison prevents an older version winning a race. The API treats values older than four seconds as stale, reads through to PostgreSQL and repopulates the cache. Redis entries expire after 15 seconds. The outbox recovers after an outage without replaying every coordinate. Under normal operation a recent cached point can briefly trail the database.

Daily UTC partitions cover the replay window and seven future days. The worker refreshes closed dirty hours, then compares raw and aggregate sample counts before dropping expired days. Idle seconds are estimated at two seconds per idle sample. Seven-day raw retention operates at day granularity. Ledger entries get an extra day of replay margin. Hourly summaries and resolved alerts expire after 90 days. The append-heavy table has a covering order for history, GiST geography and BRIN time indexes. Keyset pagination uses a fixed half-open time range with an exclusive timestamp and UUID cursor. Late inserts may appear on a subsequent page or require a fresh search.

## Copilot

A [Gemini function call](https://ai.google.dev/gemini-api/docs/function-calling) identifies a tool and parameters. Only application code can run those tools. Tool schemas reject unknown keys, locations, IDs and out-of-range queries. A dedicated login can select from telemetry, latest state and alerts only. Its default transactions are read-only, with a two-second statement timeout. Each answer permits five tools and up to 25 rows per tool. The API includes evidence and rejects generated vehicle IDs absent from that evidence. Review numeric claims against evidence since model prose can still be wrong. Offline mode recognises the documented phrases and formats database rows deterministically. Provider keys stay on the API. Enabling Gemini sends the question and selected results to Google.

## Scaling beyond the demo

| Devices | Samples/s at 2 s | Samples/day |
|---:|---:|---:|
| 200 | 100 | 8,640,000 |
| 1,000 | 500 | 43,200,000 |
| 10,000 | 5,000 | 432,000,000 |
| 50,000 | 25,000 | 2,160,000,000 |

These are arithmetic demand estimates. At 50,000 devices even seven days means 15.12 billion samples before indexes. Measure row size, WAL, compaction, partition size, cache memory and replication bandwidth before sizing a cluster.

- Deploy brokers across failure domains with replication factor 3, minimum ISR 2 and all-replica acknowledgements. Partition by tenant and device, monitor lag and hot keys and add consumers up to partition count. Repartition via a controlled drain or a versioned topic to avoid reordering existing keys.
- Route a stable hash of tenant and device through virtual shards, each with time partitions. Keep the ledger, status, history, incidents and outbox for one device on the same primary. Scope deduplication by device and event ID or maintain a global registry if cross-device ID collisions must be detected. Batch ledger cleanup and shard by hash to control random-index writes and bloat.
- Read current incidents from the primary. Send bounded history and analytical tools to replicas with explicit lag checks. Synchronous replication reduces potential data loss at higher commit cost. Asynchronous read replicas may trail new alerts. Archive cold history as columnar files in object storage. Maintain regional current-position projections for spatial searches to avoid scattering every request across every shard.
- Replace whole-fleet polling with a delta stream, viewport subscriptions and snapshot reconciliation. Use Redis Cluster with per-slot pipelines and a fan-out layer for stateless SSE replicas. Introduce tenant-scoped keys, authenticated device gateways, server-enforced tenant context, SQL row policies, authorisation for tool calls, TLS and per-tenant rate limits before any shared deployment.
- Monitor p95 event age, incoming rate versus commit rate, consumer lag slope, invalid events, outbox age, replica lag and partition disk headroom. Test broker loss, primary promotion and replay under sustained load before claiming an availability target.

