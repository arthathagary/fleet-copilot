import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { migrate, pool } from '../packages/database'
import { ingest } from '../packages/database/ingest'
import { sample, idFor } from '../packages/domain'
import { env, password } from '../packages/config'
import { kafka, topics, publisher } from '../packages/streaming'
import { handler } from '../packages/streaming/process'
import { connect, latest, write } from '../packages/cache'
const db = new pg.Pool({ database: 'fleet_benchmark', password })
const mode = process.argv[2]
async function seed() {
  await db.query(`drop table if exists baseline;
 truncate telemetry,vehicle_latest,event_ledger,alerts,cache_outbox,dirty_hours,telemetry_hourly,stats;
 create table baseline(like telemetry);
 insert into baseline select gen_random_uuid(),'DXB-'||lpad((1+i%200)::text,4,'0'),date_trunc('day',now())-interval '2 days'+i*interval '0.16 seconds',
 st_setsrid(st_makepoint(55.1+((i*17)%431)*.001,25.03+((i*23)%349)*.001),4326)::geography,
 i%85,i%100,true,'moving' from generate_series(1,1000000)i;
 insert into telemetry select * from baseline;
 analyze baseline;analyze telemetry;`)
  console.log('Prepared 1,000,000 identical rows in each relation.')
}
async function queries() {
  const filters = {
    history: `vehicle_id='DXB-0042' and ts>=current_date-1 and ts<current_date order by ts desc,event_id desc limit 100`,
    spatial: `st_dwithin(location,st_setsrid(st_makepoint(55.389,25.346),4326)::geography,500)`,
    time: `ts>=current_date-1 and ts<(current_date-1)+interval '5 minutes'`,
  }
  for (const [name, where] of Object.entries(filters))
    for (const table of ['baseline', 'telemetry']) {
      const query = `select * from ${table} where ${where}`
      await db.query(query)
      const result = await db.query('explain (analyze,buffers) ' + query)
      console.log(name, table, '\n' + result.rows.map((r) => r['QUERY PLAN']).join('\n'))
    }
}
async function cache() {
  const redis = connect(env.REDIS_URL.replace(/\/$/, '') + '/10')
  try {
    const vehicles = Array.from({ length: env.VEHICLES }, (_, i) => sample(i + 1, 1))
    await ingest(db, vehicles)
    const load = async () =>
      (await db.query('select payload from vehicle_latest')).rows.map((r) => r.payload)
    await write(redis, await load())
    for (const name of ['postgres', 'redis']) {
      const durations = []
      const ids = vehicles.map((v) => v.vehicle_id)
      for (let i = 0; i < 100; i++) {
        const start = performance.now()
        if (name === 'redis') await latest(db, redis, ids)
        else await load()
        durations.push(performance.now() - start)
      }
      console.log(name, 'p95 ms', durations.sort((a, b) => a - b)[94])
    }
  } finally {
    redis.disconnect()
  }
}
async function stream(replay: boolean) {
  const rate = Number(process.env.RATE || 200),
    seconds = Number(process.env.DURATION || 15)
  if (!Number.isInteger(rate) || rate <= 0 || !Number.isInteger(seconds) || seconds <= 0)
    throw Error('Expected positive integer rate and duration')
  const topic = 'bench.' + randomUUID(),
    dead = topic + '.dlq'
  const p = publisher(),
    consumer = kafka.consumer({ groupId: topic }),
    admin = kafka.admin()
  await topics(kafka, [topic, dead])
  await p.connect()
  await consumer.connect()
  await admin.connect()
  try {
    await consumer.subscribe({ topic, fromBeginning: true })
    await consumer.run({
      eachBatchAutoResolve: false,
      autoCommit: false,
      partitionsConsumedConcurrently: 3,
      eachBatch: handler(db, p, dead),
    })
    const initial = Number((await db.query('select count(*) n from event_ledger')).rows[0].n)
    const start = performance.now()
    const expected = replay ? 200 : rate * seconds
    let sent = 0
    while (sent < expected) {
      const size = Math.min(expected - sent, replay ? 200 : Math.min(500, Math.ceil(rate / 10)))
      const messages = Array.from({ length: size }, (_, i) => {
        const index = sent + i
        const id = 1 + (index % env.VEHICLES)
        return { key: idFor(id), value: JSON.stringify(sample(id, Math.floor(index / env.VEHICLES))) }
      })
      await p.send({ topic, messages: replay ? [...messages, ...messages] : messages })
      sent += size
      if (!replay) await wait(Math.max(0, start + (sent / rate) * 1000 - performance.now()))
    }
    const high = await admin.fetchTopicOffsets(topic)
    for (;;) {
      const positions = (await admin.fetchOffsets({ groupId: topic, topics: [topic] }))[0].partitions
      const lag = high.reduce(
        (a, p) =>
          a +
          Number(p.high) -
          Math.max(0, Number(positions.find((x) => x.partition === p.partition)?.offset ?? 0)),
        0,
      )
      if (!lag) break
      if (performance.now() - start > (seconds + 60) * 1000)
        throw Error('Ingestion timed out with lag ' + lag)
      await wait(100)
    }
    const elapsed = (performance.now() - start) / 1000
    const accepted = Number((await db.query('select count(*) n from event_ledger')).rows[0].n) - initial
    console.log({ sent: replay ? 400 : sent, accepted, elapsed, eps: accepted / elapsed })
    if (accepted !== expected) throw Error('Incorrect number of unique events')
  } finally {
    await consumer.disconnect()
    await p.disconnect()
    await admin.deleteTopics({ topics: [topic, dead] })
    await admin.disconnect()
  }
}
try {
  if (!(await pool.query("select 1 from pg_database where datname='fleet_benchmark'")).rowCount)
    await pool.query('create database fleet_benchmark')
  await migrate(db)
  switch (mode) {
    case 'seed':
      await seed()
      break
    case 'queries':
      await queries()
      break
    case 'cache':
      await cache()
      break
    case 'replay':
    case 'ingest':
      await stream(mode === 'replay')
      break
    default:
      throw Error('Unknown benchmark')
  }
} finally {
  await Promise.all([db.end(), pool.end()])
}
