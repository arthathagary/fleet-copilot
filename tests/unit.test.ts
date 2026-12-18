import { describe, it, expect, vi } from 'vitest'
import type pg from 'pg'
import type { EachBatchPayload, Producer } from 'kafkajs'
import { parse, handler } from '../packages/streaming/process'
import { transition, sample, type State } from '../packages/domain'
import { decode, event } from '../packages/contracts'
import { chat, execute } from '../packages/ai'
const idle = sample(1, 0),
  moving = sample(4, 0)
const state: State = { idle_since: null, active: [] }
describe('telemetry contracts', () => {
  it('generates 200 valid vehicles and rejects invalid readings', () => {
    for (let i = 1; i <= 200; i++) expect(event.parse(sample(i, 1)).vehicle_id).toBeTruthy()
    expect(() => parse(JSON.stringify({ ...idle, latitude: 300 }), idle.vehicle_id)).toThrow()
    expect(() => parse(JSON.stringify(idle), moving.vehicle_id)).toThrow()
    expect(() => parse(JSON.stringify(idle), idle.vehicle_id, Date.now() + 100 * 86400000)).toThrow()
  })
  it('validates cursors', () => {
    const tuple = [idle.ts, idle.event_id]
    expect(decode(Buffer.from(JSON.stringify(tuple)).toString('base64url'))).toEqual(tuple)
    expect(() => decode('bad')).toThrow()
  })
  it('does not acknowledge a failed DLQ publication', async () => {
    const commit = vi.fn()
    const payload = {
      batch: { topic: 'raw', partition: 0, messages: [{ key: null, value: null, offset: '10' }] },
      isRunning: () => true,
      isStale: () => false,
      commitOffsetsIfNecessary: commit,
    } as unknown as EachBatchPayload
    const producer = { send: vi.fn().mockRejectedValue(Error('offline')) } as unknown as Producer
    await expect(handler({} as pg.Pool, producer)(payload)).rejects.toThrow('offline')
    expect(commit).not.toHaveBeenCalled()
  })
})
describe('alert transitions', () => {
  it('uses hysteresis and resolves a single speeding incident', () => {
    const start = transition(state, { ...moving, speed_kmh: 101 }, true)
    expect(start.open).toEqual(['speeding'])
    const next = transition(start, { ...moving, speed_kmh: 96 }, true)
    expect(next.open).toEqual([])
    expect(transition(next, { ...moving, speed_kmh: 95 }, true).close).toEqual(['speeding'])
  })
  it('measures idling using event time and resets on movement', () => {
    const start = transition(state, idle, true)
    expect(
      transition(start, { ...idle, ts: new Date(Date.parse(idle.ts) + 299999).toISOString() }, true)
        .open,
    ).toEqual([])
    const alert = transition(
      start,
      { ...idle, ts: new Date(Date.parse(idle.ts) + 300000).toISOString() },
      true,
    )
    expect(alert.open).toEqual(['idling'])
    expect(transition(alert, moving, true).idle_since).toBeNull()
  })
  it('tracks geofence exits and re-entry', () => {
    const outside = transition(state, moving, false)
    expect(outside.open).toEqual(['geofence'])
    expect(transition(outside, moving, false).open).toEqual([])
    expect(transition(outside, moving, true).close).toEqual(['geofence'])
  })
})
describe('copilot', () => {
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [{ vehicle_id: 'DXB-0001', matches: 1, idle_minutes: 5 }] })
  const db = { query } as unknown as pg.Pool
  it('rejects unknown tools, invalid radii and arbitrary arguments', async () => {
    await expect(execute(db, 'sql', {})).rejects.toThrow()
    await expect(execute(db, 'find_idle_vehicles', { city: 'Dubai', radius_km: 999 })).rejects.toThrow()
    await expect(execute(db, 'get_fleet_summary', { sql: 'DELETE' })).rejects.toThrow()
  })
  it('returns structured evidence and uses bound spatial parameters', async () => {
    const provider = vi
      .fn()
      .mockResolvedValueOnce({
        functionCalls: [{ name: 'find_idle_vehicles', args: { city: 'Sharjah' } }],
        candidates: [{ content: { role: 'model' } }],
      })
      .mockResolvedValueOnce({ text: 'DXB-0001 is idle.' })
    const r = await chat(db, 'idle near Sharjah?', provider)
    expect(r.mode).toBe('gemini')
    expect(r.vehicles).toEqual(['DXB-0001'])
    expect(query.mock.calls.at(-1)![1]).toEqual([55.389, 25.346, 10000, 0])
  })
  it('limits tool calls and supports keyless fallback', async () => {
    const provider = vi.fn().mockResolvedValue({
      functionCalls: [{ name: 'get_fleet_summary' }],
      candidates: [{ content: {} }],
    })
    const r = await chat(db, 'delete records', provider)
    expect(provider).not.toHaveBeenCalled()
    const capped = await chat(db, 'fleet summary', provider)
    expect(capped.evidence).toHaveLength(5)
    expect(provider.mock.calls.length).toBeLessThanOrEqual(6)
    expect(r.mode).toBe('offline')
    expect(r.evidence).toEqual([])
    expect(
      (
        await chat(db, 'Idle near Sharjah?', async () => {
          throw Error()
        })
      ).answer,
    ).toContain('10 km')
  })
})
