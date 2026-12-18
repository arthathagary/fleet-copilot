import pg from 'pg'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { password, env, log } from '../config'
export const readerKey = (secret: string) =>
  createHmac('sha256', secret).update('fleet_reader').digest('hex')
export const pool = new pg.Pool({ password, connectionTimeoutMillis: 3000, statement_timeout: 15000 })
pool.on('error', (err) => log.error(err))
export async function tx<T>(db: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await db.connect()
  try {
    await c.query('begin')
    const result = await fn(c)
    await c.query('commit')
    return result
  } catch (e) {
    await c.query('rollback').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}
export async function partitions(db: pg.Pool) {
  await db.query(`do $$ declare d date; begin
 for n in -${env.RAW_DAYS}..7 loop
 d:=current_date+n;
 execute format('create table if not exists %I partition of telemetry for values from (%L) to (%L)','telemetry_'||to_char(d,'YYYY_MM_DD'),d,d+1);
 end loop;end $$`)
}
export async function migrate(db = pool, secret = password) {
  if (!secret) throw Error('Missing PostgreSQL password')
  await tx(db, async (c) => {
    await c.query(
      readFileSync(new URL('../../infrastructure/postgres/001.sql', import.meta.url), 'utf8'),
    )
    await c.query(`alter role fleet_reader password '${readerKey(secret)}'`)
    await c.query(
      `insert into vehicles select 'DXB-'||lpad(i::text,4,'0'),'D '||(40000+i),case when i%3=0 then 'Tanker' else 'Truck' end,'Emirates Municipal','Metro corridor' from generate_series(1,$1::int)i on conflict do nothing`,
      [env.VEHICLES],
    )
  })
  await partitions(db)
}
export const fields = `vehicle_id,event_id,ts,speed_kmh,fuel_pct,status,ignition,st_x(location::geometry) longitude,st_y(location::geometry) latitude`
