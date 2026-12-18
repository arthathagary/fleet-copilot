import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'
import pg from 'pg'
import { pool, readerKey } from '../packages/database'
import { password } from '../packages/config'
import { maintain } from '../packages/database/maintenance'
import { ingest } from '../packages/database/ingest'
import { sample } from '../packages/domain'
import { connect, sync, latest, write } from '../packages/cache'
import { kafka, publisher, raw, dlq, groupId } from '../packages/streaming'
import { handler } from '../packages/streaming/process'
import { chat } from '../packages/ai'
const redis = connect()
const p = publisher(),
  c = kafka.consumer({ groupId }),
  admin = kafka.admin()
const reader = new pg.Pool({ user: 'fleet_reader', password: readerKey(password!) })
try {
  await once(redis, 'ready')
  await p.connect()
  await admin.connect()
  await c.connect()
  const midnight = new Date()
  midnight.setUTCHours(0, 0, 0, 0)
  const old = sample(4, 1, new Date(+midnight - 1000))
  const newer = sample(4, 2, midnight, 'speeding')
  const latestEvent = sample(4, 3, new Date(+midnight + 1000), 'speeding')
  // Emulate crash after commit, before acknowledging the same records in Kafka.
  assert.equal(await ingest(pool, [old, newer]), 2)
  await p.send({
    topic: raw,
    messages: [old, newer, newer, latestEvent, null].map((e) => ({
      key: old.vehicle_id,
      value: JSON.stringify(e),
    })),
  })
  await c.subscribe({ topic: raw, fromBeginning: true })
  await c.run({ eachBatchAutoResolve: false, autoCommit: false, eachBatch: handler(pool, p) })
  for (let i = 0; i < 150; i++) {
    const offsets = await admin.fetchOffsets({ groupId, topics: [raw] })
    if (offsets[0].partitions.some((p) => p.offset === '5')) break
    await wait(100)
  }
  assert.equal(
    (await admin.fetchTopicOffsets(dlq)).reduce((a, x) => a + Number(x.high), 0),
    1,
  )
  assert.equal((await pool.query('select count(*)::int n from telemetry')).rows[0].n, 3)
  assert.equal((await pool.query('select count(distinct tableoid)::int n from telemetry')).rows[0].n, 2)
  assert.equal((await pool.query('select count(*)::int n from alerts')).rows[0].n, 1)
  await ingest(pool, [sample(4, 2, new Date(+midnight - 500), 'geofence')])
  assert.equal(
    (await pool.query('select payload from vehicle_latest')).rows[0].payload.event_id,
    latestEvent.event_id,
  )
  await sync(pool, redis)
  await write(redis, [{ ...old, idle_since: null }])
  assert.equal(
    JSON.parse((await redis.get('fleet:vehicle:DXB-0004:latest'))!).event_id,
    latestEvent.event_id,
  )
  redis.disconnect()
  const normal = sample(4, 4, new Date(+midnight + 2000))
  await ingest(pool, [normal, sample(1, 0)])
  assert.equal((await latest(pool, redis, [normal.vehicle_id]))[0].event_id, normal.event_id)
  assert.equal(
    (await pool.query('select count(*)::int n from alerts where resolved_at is null')).rows[0].n,
    0,
  )
  assert.equal((await pool.query('select count(*)::int n from cache_outbox')).rows[0].n, 2)
  const recovered = connect()
  try {
    await once(recovered, 'ready')
    await sync(pool, recovered)
    assert.equal((await pool.query('select count(*)::int n from cache_outbox')).rows[0].n, 0)
  } finally {
    recovered.disconnect()
  }
  await maintain()
  assert.equal(
    Number(
      (await pool.query('select sum(samples) n from telemetry_hourly where bucket<$1', [midnight]))
        .rows[0].n,
    ),
    2,
  )
  assert.ok((await chat(reader, 'idle near Sharjah?')).vehicles.includes('DXB-0001'))
  await assert.rejects(reader.query('delete from alerts'))
} finally {
  redis.disconnect()
  await Promise.allSettled([
    c.disconnect(),
    p.disconnect(),
    admin.disconnect(),
    pool.end(),
    reader.end(),
  ])
}
