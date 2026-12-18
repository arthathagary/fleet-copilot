import { kafka, groupId, publisher, raw } from '../../packages/streaming'
import { handler } from '../../packages/streaming/process'
import { pool } from '../../packages/database'
import { shutdown, log } from '../../packages/config'
const consumer = kafka.consumer({
  groupId,
  maxWaitTimeInMs: 250,
  retry: { initialRetryTime: 500, retries: 10 },
})
const producer = publisher()
consumer.on(consumer.events.CRASH, ({ payload }) => {
  log.error(payload.error)
  if (!payload.restart) process.exit(1)
})
await producer.connect()
await consumer.connect()
await consumer.subscribe({ topic: raw, fromBeginning: true })
await consumer.run({
  autoCommit: false,
  eachBatchAutoResolve: false,
  partitionsConsumedConcurrently: 3,
  eachBatch: handler(pool, producer),
})
shutdown(async () => {
  await consumer.disconnect()
  await producer.disconnect()
  await pool.end()
})
