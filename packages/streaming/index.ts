import { Kafka, logLevel, Partitioners } from 'kafkajs'
import { env } from '../config'
export const raw = 'telemetry.raw',
  dlq = 'telemetry.dlq',
  groupId = 'telemetry-ingestion-v1'
export function client(broker = env.BROKER) {
  return new Kafka({ clientId: 'fleet', brokers: [broker], logLevel: logLevel.ERROR })
}
export const kafka = client()
export const publisher = (k = kafka) =>
  k.producer({ createPartitioner: Partitioners.DefaultPartitioner, allowAutoTopicCreation: false })
export async function topics(k = kafka, names = [raw, dlq]) {
  const admin = k.admin()
  await admin.connect()
  try {
    await admin.createTopics({
      waitForLeaders: true,
      topics: names.map((topic) => ({
        topic,
        numPartitions: 6,
        replicationFactor: 1,
        configEntries: [{ name: 'retention.ms', value: '86400000' }],
      })),
    })
  } finally {
    await admin.disconnect()
  }
}
