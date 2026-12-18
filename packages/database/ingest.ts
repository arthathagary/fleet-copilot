import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { Telemetry, Alert, Vehicle } from '../contracts'
import { transition, type State } from '../domain'
import { env } from '../config'
import { tx } from './index'

type Latest = Vehicle & State
// A Kafka partition is processed serially. Lock vehicle rows as well for overlapping rebalances.
export async function ingest(db: pg.Pool, events: Telemetry[], invalid = 0) {
  return tx(db, async (c) => {
    const unique = [...new Map(events.map((e) => [e.event_id, e])).values()]
    const ids = unique.map((e) => e.vehicle_id)
    await c.query(
      'select vehicle_id from vehicles where vehicle_id=any($1) order by vehicle_id for update',
      [ids],
    )
    const claimed = await c.query(
      `insert into event_ledger(event_id) select unnest($1::uuid[]) on conflict do nothing returning event_id`,
      [unique.map((e) => e.event_id)],
    )
    const accepted = new Set(claimed.rows.map((r) => r.event_id))
    const fresh = unique
      .filter((e) => accepted.has(e.event_id))
      .sort((a, b) => a.ts.localeCompare(b.ts) || a.event_id.localeCompare(b.event_id))
    if (fresh.length) {
      const points = await c.query(
        `with inserted as (
 insert into telemetry select event_id,vehicle_id,ts,st_setsrid(st_makepoint(longitude,latitude),4326)::geography,speed_kmh,fuel_pct,ignition,status
 from jsonb_to_recordset($1) as t(event_id uuid,vehicle_id text,ts timestamptz,longitude float,latitude float,speed_kmh real,fuel_pct real,ignition boolean,status text)
 returning *)
 select i.event_id,v.zone,st_covers(g.boundary,i.location::geometry) inside from inserted i join vehicles v using(vehicle_id) join geofences g on g.name=v.zone`,
        [JSON.stringify(fresh)],
      )
      const zones = new Map(points.rows.map((r) => [r.event_id, r]))
      const previous = await c.query(
        'select payload,active from vehicle_latest where vehicle_id=any($1)',
        [ids],
      )
      const state = new Map<string, Latest>(
        previous.rows.map((r) => [r.payload.vehicle_id, { ...r.payload, active: r.active }]),
      )
      const changes = new Map<string, Latest>()
      const opened: Alert[] = [],
        closed: { vehicle_id: string; type: string; ts: string }[] = []
      const pending = new Map<string, Alert>()
      for (const e of fresh) {
        const id = e.vehicle_id,
          old = state.get(id)
        if (old && e.ts + e.event_id <= old.ts + old.event_id) continue
        const zone = zones.get(e.event_id)
        const next = transition(
          old ?? { idle_since: null, active: [] },
          e,
          zone.inside,
          env.SPEED_LIMIT,
          env.IDLE_SECONDS,
        )
        for (const type of next.close) {
          const local = pending.get(id + type)
          if (local) {
            local.resolved_at = e.ts
            pending.delete(id + type)
          } else closed.push({ vehicle_id: id, type, ts: e.ts })
        }
        for (const type of next.open) {
          const alert: Alert = {
            vehicle_id: id,
            id: randomUUID(),
            type,
            severity: type === 'idling' ? 'warning' : 'critical',
            triggered_at: e.ts,
            resolved_at: null,
            details: { zone: zone.zone, speed_kmh: e.speed_kmh, idle_seconds: next.idle_seconds },
          }
          opened.push(alert)
          pending.set(id + type, alert)
        }
        const updated = { ...e, active: next.active, idle_since: next.idle_since }
        changes.set(id, updated)
        state.set(id, updated)
      }
      if (closed.length)
        await c.query(
          `update alerts a set resolved_at=x.ts from jsonb_to_recordset($1)x(vehicle_id text,type text,ts timestamptz)
 where a.vehicle_id=x.vehicle_id and a.type=x.type and a.resolved_at is null`,
          [JSON.stringify(closed)],
        )
      if (opened.length)
        await c.query('insert into alerts select * from jsonb_populate_recordset(null::alerts,$1)', [
          JSON.stringify(opened),
        ])
      if (changes.size)
        await c.query(
          `with changed as (
 insert into vehicle_latest as v select vehicle_id,ts,event_id,st_setsrid(st_makepoint(longitude,latitude),4326)::geography,status,idle_since,active,payload
 from jsonb_to_recordset($1)t(vehicle_id text,ts timestamptz,event_id uuid,longitude float,latitude float,status text,idle_since timestamptz,active text[],payload jsonb)
 on conflict(vehicle_id) do update set ts=excluded.ts,event_id=excluded.event_id,location=excluded.location,status=excluded.status,idle_since=excluded.idle_since,active=excluded.active,payload=excluded.payload
 returning vehicle_id,event_id)
 insert into cache_outbox select * from changed on conflict(vehicle_id) do update set event_id=excluded.event_id`,
          [
            JSON.stringify(
              [...changes.values()].map(({ active, ...payload }) => ({ ...payload, active, payload })),
            ),
          ],
        )
      await c.query(
        `insert into dirty_hours select distinct date_trunc('hour',x) from unnest($1::timestamptz[])x order by 1 on conflict(bucket) do update set bucket=excluded.bucket`,
        [fresh.map((e) => e.ts)],
      )
    }
    await c.query('insert into stats(consumed,invalid,latency) values($1,$2,$3)', [
      fresh.length,
      invalid,
      fresh.length ? Date.now() - Date.parse(fresh[0].ts) : 0,
    ])
    return fresh.length
  })
}
