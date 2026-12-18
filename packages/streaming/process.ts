import type { EachBatchPayload, Producer } from 'kafkajs'
import type pg from 'pg'
import { event, type Telemetry } from '../contracts'
import { setTimeout as wait } from 'node:timers/promises'
import { env, log } from '../config'
import { ingest } from '../database/ingest'
import { dlq } from './index'
export function parse(data: string, key: string, now = Date.now()) {
  const e = event.parse(JSON.parse(data))
  if (key !== e.vehicle_id || Number(key.slice(4)) < 1 || Number(key.slice(4)) > env.VEHICLES)
    throw Error('Unknown or mismatched vehicle')
  if (Date.parse(e.ts) < now - env.RAW_DAYS * 86400000 || Date.parse(e.ts) > now + 60000)
    throw Error('Timestamp outside retention or clock tolerance')
  return e
}
export function handler(db: pg.Pool, producer: Producer, dead = dlq) {
  return async ({
    batch,
    resolveOffset,
    heartbeat,
    commitOffsetsIfNecessary,
    isRunning,
    isStale,
  }: EachBatchPayload) => {
    const { topic, partition, messages } = batch
    for (let start = 0; start < messages.length; start += 500) {
      if (!isRunning() || isStale()) return
      const chunk = messages.slice(start, start + 500)
      const valid: Telemetry[] = [],
        rejected = []
      for (const msg of chunk) {
        const payload = msg.value?.toString() ?? '',
          key = msg.key?.toString() ?? ''
        try {
          valid.push(parse(payload, key))
        } catch (error) {
          rejected.push({
            key: topic + ':' + partition + ':' + msg.offset,
            value: JSON.stringify({
              topic,
              partition,
              offset: msg.offset,
              key,
              payload,
              error: String(error).slice(0, 500),
            }),
          })
        }
      }
      let failed = false
      const beat = setInterval(
        () =>
          heartbeat().catch(() => {
            failed = true
          }),
        2500,
      )
      try {
        if (rejected.length) await producer.send({ topic: dead, messages: rejected })
        for (let attempt = 0; ; attempt++) {
          try {
            await ingest(db, valid, rejected.length)
            break
          } catch (error) {
            if (!isRunning() || isStale() || failed || attempt >= 5) throw error
            const delay = 250 * 2 ** attempt
            log.warn({ error, delay, partition }, 'Retrying uncommitted telemetry')
            await wait(delay)
          }
        }
        await heartbeat()
        if (failed || isStale() || !isRunning()) throw Error('Lost partition ownership')
        const offset = chunk.at(-1)!.offset
        resolveOffset(offset)
        await commitOffsetsIfNecessary({
          topics: [{ topic, partitions: [{ partition, offset: String(BigInt(offset) + 1n) }] }],
        })
      } finally {
        clearInterval(beat)
      }
    }
  }
}
