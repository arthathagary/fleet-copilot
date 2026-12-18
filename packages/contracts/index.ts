import { z } from 'zod'
export const vehicleId = z.string().regex(/^DXB-[0-9]{4}$/)
export const event = z
  .object({
    schema_version: z.literal(1),
    event_id: z.uuid(),
    vehicle_id: vehicleId,
    ts: z.iso.datetime({ precision: 3 }),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    speed_kmh: z.number().min(0).max(300),
    fuel_pct: z.number().min(0).max(100),
    ignition: z.boolean(),
    status: z.enum(['moving', 'idle', 'stopped']),
  })
  .strict()
  .refine(
    (e) => e.status === (!e.ignition ? 'stopped' : e.speed_kmh < 3 ? 'idle' : 'moving'),
    'Inconsistent status',
  )
export const scenario = z.enum(['speeding', 'idling', 'geofence'])
export type Scenario = z.infer<typeof scenario>
export type Telemetry = z.infer<typeof event>
export type Vehicle = Telemetry & { idle_since: string | null }
export type Alert = {
  id: string
  vehicle_id: string
  type: Scenario
  severity: string
  triggered_at: string
  resolved_at: string | null
  details: { speed_kmh: number; idle_seconds: number; zone: string }
}
export type Metrics = Record<string, number>
export type Answer = {
  mode: 'offline' | 'gemini'
  answer: string
  vehicles: string[]
  evidence: {
    tool: string
    args: Record<string, unknown>
    rows: Record<string, unknown>[]
    at: string
  }[]
}
export const cursor = z.tuple([z.iso.datetime({ precision: 3 }), z.uuid()])
export function decode(value: string) {
  return cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString()))
}
