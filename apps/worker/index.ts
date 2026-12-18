import { setTimeout as wait } from 'node:timers/promises'
import { pool } from '../../packages/database'
import { maintain } from '../../packages/database/maintenance'
import { log, shutdown } from '../../packages/config'
import { sync, connect } from '../../packages/cache'
const redis = connect()
let running = true
shutdown(async () => {
  running = false
  redis.disconnect()
  await pool.end()
})
async function loop(fn: () => Promise<void>, ms: number) {
  while (running) {
    await fn().catch((err) => log.error(err))
    await wait(ms)
  }
}
await Promise.all([loop(maintain, 60000), loop(() => sync(pool, redis), 250)])
