import type { Telemetry, Scenario } from '../contracts'
import routes from '../../infrastructure/fixtures/routes.json'
import { randomUUID } from 'node:crypto'
export const places = { Sharjah: [55.389, 25.346], Dubai: [55.27, 25.205] }
export const idFor = (i: number) => 'DXB-' + String(i).padStart(4, '0')
export function sample(i: number, tick: number, ts = new Date(), trigger?: Scenario): Telemetry {
  const route = routes[(i - 1) % routes.length]
  const permanent = i <= 3
  const idle = permanent || trigger === 'idling' || (!trigger && i > 4 && (tick + i * 37) % 300 < 38)
  const stopped = !idle && !trigger && i > 4 && i % 11 === 0
  const cruise = 34 + ((i * 13) % 54)
  const speed = idle || stopped ? 0 : trigger === 'speeding' ? 128 : cruise
  const lengths = route
    .slice(1)
    .map(([x, y], j) => Math.hypot((x - route[j][0]) * 100, (y - route[j][1]) * 111))
  const length = lengths.reduce((a, b) => a + b)
  const active = (n: number) => Math.floor(n / 300) * 262 + Math.max(0, (n % 300) - 38)
  const seconds = 2 * (i <= 4 ? tick : active(tick + i * 37) - active(i * 37))
  let d = Math.abs(
    length - ((length + i * 6.183 + (stopped ? 0 : (seconds * cruise) / 3600)) % (2 * length)),
  )
  let j = 0
  while (j < lengths.length - 1 && d > lengths[j]) d -= lengths[j++]
  let [longitude, latitude] = route[j].map((v, k) => v + ((route[j + 1][k] - v) * d) / lengths[j])
  if (permanent) {
    longitude = 55.36 + i * 0.014
    latitude = 25.323 + i * 0.009
  }
  if (trigger === 'geofence') {
    longitude = 55.565
    latitude = 25.305
  }
  return {
    schema_version: 1,
    event_id: randomUUID(),
    vehicle_id: idFor(i),
    ts: ts.toISOString(),
    longitude,
    latitude,
    speed_kmh: speed,
    fuel_pct: +Math.max(1, 99 - ((i * 17) % 91) - (stopped ? 0 : tick * 0.002)).toFixed(2),
    status: idle ? 'idle' : stopped ? 'stopped' : 'moving',
    ignition: !stopped,
  }
}
export type State = { idle_since: string | null; active: Scenario[] }
export function transition(prev: State, e: Telemetry, inside: boolean, limit = 100, seconds = 300) {
  const idle_since = e.ignition && e.speed_kmh < 3 ? (prev.idle_since ?? e.ts) : null
  const idle_seconds = idle_since ? (Date.parse(e.ts) - Date.parse(idle_since)) / 1000 : 0
  const active: Scenario[] = []
  if (e.speed_kmh > limit - (prev.active.includes('speeding') ? 5 : 0)) active.push('speeding')
  if (idle_seconds >= seconds) active.push('idling')
  if (!inside) active.push('geofence')
  return {
    idle_since,
    idle_seconds,
    active,
    open: active.filter((a) => !prev.active.includes(a)),
    close: prev.active.filter((a) => !active.includes(a)),
  }
}
