import Redis from 'ioredis'
import type pg from 'pg'
import { env, log } from '../config'
import type { Vehicle } from '../contracts'
export function connect(url = env.REDIS_URL) {
  const r = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 0, commandTimeout: 500 })
  r.on('error', (err) => log.warn(err.message))
  return r
}
const key = (id: string) => 'fleet:vehicle:' + id + ':latest'
const update = `local current=redis.call('GET',KEYS[1])
if current then
 local old=cjson.decode(current)
 if old.ts..old.event_id > ARGV[1] then return 0 end
end
redis.call('SET',KEYS[1],ARGV[2],'EX',15)
return 1`
export async function write(r: Redis, rows: Vehicle[]) {
  const p = r.pipeline()
  for (const e of rows) p.eval(update, 1, key(e.vehicle_id), e.ts + e.event_id, JSON.stringify(e))
  const result = await p.exec()
  if (!result || result.some(([err]) => err)) throw Error('Cache write failed')
}
export async function sync(db: pg.Pool, r: Redis) {
  if (r.status !== 'ready') return
  const result = await db.query(
    'select payload from cache_outbox join vehicle_latest using(vehicle_id,event_id) limit 500',
  )
  const rows: Vehicle[] = result.rows.map((x) => x.payload)
  if (!rows.length) return
  await write(r, rows)
  await db.query('delete from cache_outbox where event_id=any($1::uuid[])', [
    rows.map((e) => e.event_id),
  ])
}
export const counters = { hits: 0, requests: 0 }
export async function latest(db: pg.Pool, r: Redis, ids: string[]) {
  if (!ids.length) return []
  const values = r.status === 'ready' ? await r.mget(...ids.map(key)).catch(() => []) : []
  const found = new Map<string, Vehicle>()
  for (const v of values)
    if (v) {
      try {
        const e = JSON.parse(v)
        if (Date.now() - Date.parse(e.ts) < 4000) found.set(e.vehicle_id, e)
      } catch {}
    }
  counters.requests += ids.length
  counters.hits += found.size
  const missing = ids.filter((id) => !found.has(id))
  if (missing.length) {
    const result = await db.query('select payload from vehicle_latest where vehicle_id=any($1)', [
      missing,
    ])
    const rows: Vehicle[] = result.rows.map((x) => x.payload)
    rows.forEach((e) => found.set(e.vehicle_id, e))
    if (rows.length && r.status === 'ready') void write(r, rows).catch((err) => log.warn(err))
  }
  return Array.from(found.values())
}
