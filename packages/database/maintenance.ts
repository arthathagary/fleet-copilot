import { pool, partitions, tx } from './index'
import { env } from '../config'
export async function maintain() {
  await partitions(pool)
  for (let n = 0; n < 48; n++) {
    const done = await tx(pool, async (c) => {
      const { rows } = await c.query(
        "select bucket from dirty_hours where bucket<date_trunc('hour',now()) order by bucket limit 1 for update skip locked",
      )
      if (!rows.length) return true
      const args = [rows[0].bucket]
      await c.query(
        `insert into telemetry_hourly select $1::timestamptz,vehicle_id,count(*),avg(speed_kmh),avg(fuel_pct),2*count(*) filter(where status='idle')
 from telemetry where ts>=$1::timestamptz and ts<$1::timestamptz+interval '1 hour' group by vehicle_id
 on conflict(bucket,vehicle_id) do update set samples=excluded.samples,avg_speed=excluded.avg_speed,avg_fuel=excluded.avg_fuel,idle_seconds=excluded.idle_seconds`,
        args,
      )
      await c.query('delete from dirty_hours where bucket=$1', args)
      return false
    })
    if (done) break
  }
  const old = await pool.query(
    `select relname from pg_class join pg_inherits on inhrelid=oid where inhparent='telemetry'::regclass and relname < 'telemetry_'||to_char(current_date-$1::int,'YYYY_MM_DD')`,
    [env.RAW_DAYS],
  )
  for (const { relname } of old.rows) {
    if (!/^telemetry_[0-9]{4}_[0-9]{2}_[0-9]{2}$/.test(relname)) continue
    const day = relname.slice(10).replaceAll('_', '-')
    const check = await pool.query(
      `select (select count(*) from ${relname})=coalesce(sum(samples),0) ok from telemetry_hourly where bucket>=$1::date and bucket<$1::date+1`,
      [day],
    )
    if (check.rows[0].ok) await pool.query('drop table ' + relname)
  }
  await pool.query(
    `delete from event_ledger where ctid in (select ctid from event_ledger where processed_at<now()-make_interval(days=>$1) limit 50000)`,
    [env.RAW_DAYS + 1],
  )
  await pool.query(
    `delete from alerts where resolved_at<now()-interval '90 days';delete from telemetry_hourly where bucket<current_date-90;delete from stats where at<now()-interval '15 minutes'`,
  )
}
