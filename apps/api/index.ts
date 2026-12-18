import Fastify from 'fastify'
import cors from '@fastify/cors'
import swagger from '@fastify/swagger'
import { z } from 'zod'
import pg from 'pg'
import type { ServerResponse } from 'node:http'
import { env, password, shutdown, log } from '../../packages/config'
import { pool, readerKey, fields } from '../../packages/database'
import { connect, latest, counters } from '../../packages/cache'
import {
  decode,
  scenario,
  vehicleId,
  type Metrics,
  type Vehicle,
  type Alert,
} from '../../packages/contracts'
import { chat } from '../../packages/ai'
import { kafka, raw, groupId } from '../../packages/streaming'
const app = Fastify({ logger: true, bodyLimit: 16384, disableRequestLogging: true })
await app.register(cors, { origin: ['http://localhost:3000', 'http://127.0.0.1:3000'] })
await app.register(swagger, { openapi: { info: { title: 'Fleet Copilot', version: '1.0.0' } } })
const reader = new pg.Pool({
  user: 'fleet_reader',
  password: readerKey(password!),
  max: 4,
  connectionTimeoutMillis: 3000,
})
reader.on('error', (err) => log.error(err))
const redis = connect(),
  admin = kafka.admin()
const ids: string[] = (
  await pool.query('select vehicle_id from vehicles order by vehicle_id limit $1', [env.VEHICLES])
).rows.map((r) => r.vehicle_id)
const base = '/api/v1'
const metrics: Metrics = { lag: -1 }
let dbAt = 0
app.setErrorHandler((err: Error & { statusCode?: number }, req, res) => {
  if (err instanceof z.ZodError || err.statusCode === 400 || err instanceof SyntaxError)
    return res.code(400).send({ error: 'Invalid request', message: err.message })
  req.log.error(err)
  return res.code(err.statusCode ?? 503).send({ error: 'Request unavailable' })
})
app.get('/openapi.json', async () => app.swagger())
app.get('/health/live', async () => ({ live: true }))
app.get('/health/ready', async (_, res) => {
  await pool.query('select 1')
  const ready = Date.now() - dbAt < 10000
  return res.code(ready ? 200 : 503).send({ ready, cache: redis.status, kafkaLag: metrics.lag })
})
app.get(
  base + '/vehicles',
  async () =>
    (await pool.query('select * from vehicles where vehicle_id=any($1) order by vehicle_id', [ids]))
      .rows,
)
app.get(base + '/vehicles/latest', () => latest(pool, redis, ids))
const history = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
})
const json = (obj: z.ZodObject) => {
  const { $schema, ...out } = z.toJSONSchema(obj, { io: 'input' })
  return out
}
app.get(
  base + '/vehicles/:id/history',
  { schema: { params: json(z.object({ id: vehicleId })), querystring: json(history) } },
  async (req, res) => {
    const id = vehicleId.parse((req.params as { id: string }).id)
    const { from, to, cursor, limit } = history.parse(req.query)
    const range = Date.parse(to) - Date.parse(from)
    if (range <= 0 || range > env.RAW_DAYS * 86400000)
      return res.code(400).send({ error: 'Invalid history range' })
    const [ts, event] = cursor ? decode(cursor) : [null, null]
    const { rows } = await pool.query(
      `select ${fields} from telemetry where vehicle_id=$1 and ts>=$2 and ts<$3 and ($4::timestamptz is null or (ts,event_id)<($4,$5::uuid)) order by ts desc,event_id desc limit $6`,
      [id, from, to, ts, event, limit + 1],
    )
    const more = rows.length > limit
    if (more) rows.pop()
    const last = rows.at(-1)
    return {
      rows,
      next: more ? Buffer.from(JSON.stringify([last.ts, last.event_id])).toString('base64url') : null,
    }
  },
)
const nearby = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radius: z.coerce.number().min(1).max(50000).default(10000),
})
app.get(base + '/vehicles/nearby', { schema: { querystring: json(nearby) } }, async (req) => {
  const { lat, lng, radius } = nearby.parse(req.query)
  return (
    await pool.query(
      `select payload from vehicle_latest where st_dwithin(location,st_setsrid(st_makepoint($1,$2),4326)::geography,$3) limit 500`,
      [lng, lat, radius],
    )
  ).rows.map((x) => x.payload)
})
const filters = z.object({
  type: scenario.optional(),
  vehicle_id: vehicleId.optional(),
  active: z.enum(['true', 'false']).optional(),
  severity: z.enum(['warning', 'critical']).optional(),
})
app.get(base + '/alerts', { schema: { querystring: json(filters) } }, async (req) => {
  const f = filters.parse(req.query)
  return (
    await pool.query(
      `select * from alerts where ($1::text is null or type=$1) and ($2::text is null or vehicle_id=$2) and ($3::boolean is null or (resolved_at is null)=$3) and ($4::text is null or severity=$4) order by triggered_at desc,id desc limit 100`,
      [f.type, f.vehicle_id, f.active, f.severity],
    )
  ).rows
})
app.get(
  base + '/geofences',
  async () =>
    (await pool.query('select name,st_asgeojson(boundary)::json geometry from geofences')).rows,
)
const question = z.object({ question: z.string().trim().min(1).max(500) })
app.post(base + '/copilot/chat', { schema: { body: json(question) } }, (req) =>
  chat(reader, question.parse(req.body).question),
)
const demo = z.object({ type: scenario })
if (env.DEMO_MODE === 'true')
  app.post(base + '/demo/scenarios', { schema: { body: json(demo) } }, async (req) => {
    const { type } = demo.parse(req.body)
    const vehicle_id = ids[3]
    await pool.query(
      `insert into scenarios values($1,$2,now()+make_interval(secs=>$3)) on conflict(vehicle_id) do update set kind=excluded.kind,expires=excluded.expires`,
      [vehicle_id, type, type === 'idling' ? env.IDLE_SECONDS + 40 : 40],
    )
    return { vehicle_id, type }
  })
app.get(base + '/metrics', async () => metrics)
app.get('/metrics', (_, res) =>
  res.type('text/plain; version=0.0.4').send(
    Object.entries(metrics)
      .map(([k, v]) => 'fleet_' + k + ' ' + v)
      .join('\n') + '\n',
  ),
)
const streams = new Set<ServerResponse>()
let previous = new Map<string, string>(),
  alerts: Alert[] = [],
  fleet: Vehicle[] = []
const send = (res: ServerResponse, data: unknown) => {
  if (!res.write('data: ' + JSON.stringify(data) + '\n\n')) res.destroy()
}
app.get(base + '/stream', (req, res) => {
  res.hijack()
  for (const [k, v] of Object.entries(res.getHeaders())) if (v !== undefined) res.raw.setHeader(k, v)
  res.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  streams.add(res.raw)
  res.raw.on('close', () => streams.delete(res.raw))
  send(res.raw, { snapshot: true, fleet, alerts, metrics, demo: env.DEMO_MODE === 'true' })
})
let polling = false
async function poll() {
  if (polling) return
  polling = true
  try {
    const start = performance.now()
    const {
      rows: [stats],
    } =
      await pool.query(`select coalesce(sum(consumed)/10.,0)::float consumed,coalesce(sum(produced)/10.,0)::float produced,
 coalesce(avg(consumed) filter(where consumed>0),0)::float batch,coalesce(avg(latency) filter(where consumed>0),0) ingestion_ms,
 (select count(*)::int from cache_outbox) pending,(select count(*)::int from alerts where resolved_at is null) active,
 (select coalesce(sum(invalid),0)::int from stats) dlq from stats where at>now()-interval '10 seconds'`)
    metrics.query_ms = performance.now() - start
    const current = await latest(pool, redis, ids)
    const recent = (
      await pool.query(
        'select * from alerts order by (resolved_at is null) desc,triggered_at desc,id desc limit 100',
      )
    ).rows
    dbAt = Date.now()
    const changed = current.filter((v) => previous.get(v.vehicle_id) !== v.event_id)
    previous = new Map(current.map((v) => [v.vehicle_id, v.event_id]))
    Object.assign(metrics, stats, {
      cache_pct: (100 * counters.hits) / Math.max(1, counters.requests),
      redis: Number(redis.status === 'ready'),
      freshest_ms: current.length ? Date.now() - Math.max(...current.map((v) => Date.parse(v.ts))) : -1,
    })
    const packet = {
      fleet: changed,
      metrics,
      alerts: JSON.stringify(alerts) === JSON.stringify(recent) ? undefined : recent,
    }
    alerts = recent
    fleet = current
    for (const res of streams) send(res, packet)
  } catch (err) {
    log.error(err)
  } finally {
    polling = false
  }
}
async function lag() {
  try {
    const high = await admin.fetchTopicOffsets(raw)
    const offsets = (await admin.fetchOffsets({ groupId, topics: [raw] }))[0].partitions
    metrics.lag = high.reduce(
      (sum, p) =>
        sum +
        Math.max(
          0,
          +p.high - Math.max(0, Number(offsets.find((x) => x.partition === p.partition)?.offset ?? 0)),
        ),
      0,
    )
  } catch {
    metrics.lag = -1
  }
}
await admin.connect()
await poll()
const timers = [
  setInterval(poll, 1000),
  setInterval(lag, 5000),
  setInterval(() => streams.forEach((s) => s.write(': heartbeat\n\n')), 15000),
]
await app.listen({ host: '0.0.0.0', port: 4000 })
shutdown(async () => {
  timers.forEach(clearInterval)
  streams.forEach((r) => r.end())
  await app.close()
  redis.disconnect()
  await Promise.all([reader.end(), pool.end(), admin.disconnect()])
})
