import { setTimeout as wait } from 'node:timers/promises'
import { env, log, shutdown } from '../../packages/config'
import { pool } from '../../packages/database'
import { sample, idFor } from '../../packages/domain'
import { publisher, raw } from '../../packages/streaming'
const p = publisher()
await p.connect()
let tick = 0,
  running = true
shutdown(async () => {
  running = false
  await p.disconnect()
  await pool.end()
})
while (running) {
  const start = Date.now()
  const triggers = await pool
    .query('select * from scenarios where expires>now()')
    .catch(() => ({ rows: [] }))
  const messages = Array.from({ length: env.VEHICLES }, (_, j) => {
    const key = idFor(j + 1),
      scenario = triggers.rows.find((x) => x.vehicle_id === key)
    const event = sample(j + 1, tick, new Date(start), scenario?.kind)
    if (scenario?.kind === 'speeding') event.speed_kmh = Math.max(event.speed_kmh, env.SPEED_LIMIT + 10)
    return { key, value: JSON.stringify(event) }
  })
  // Only seed the historical start of idle incidents for previously unseen vehicles.
  if (!tick) {
    const existing = await pool.query('select vehicle_id from vehicle_latest')
    for (let i = 1; i <= 3; i++)
      if (!existing.rows.some((r) => r.vehicle_id === idFor(i)))
        messages.unshift({
          key: idFor(i),
          value: JSON.stringify(sample(i, 0, new Date(start - (env.IDLE_SECONDS + 1) * 1000))),
        })
  }
  let delay = 500
  while (running) {
    try {
      await p.send({ topic: raw, messages })
      break
    } catch (err) {
      log.error({ err, delay }, 'Kafka unavailable, holding one tick')
      await wait(delay)
      delay = Math.min(10000, delay * 2)
    }
  }
  await pool
    .query('insert into stats(produced) values($1)', [messages.length])
    .catch((err) => log.warn(err))
  tick++
  await wait(Math.max(0, 2000 - (Date.now() - start)))
}
