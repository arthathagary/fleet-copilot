import { z } from 'zod'
import pino from 'pino'
import { readFileSync } from 'node:fs'
export const env = z
  .object({
    BROKER: z.string().default('localhost:9092'),
    REDIS_URL: z.url().default('redis://localhost:6379'),
    RAW_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    VEHICLES: z.coerce.number().int().min(4).max(9999).default(200),
    SPEED_LIMIT: z.coerce.number().min(10).max(180).default(100),
    IDLE_SECONDS: z.coerce.number().int().positive().default(300),
    DEMO_MODE: z.enum(['true', 'false']).default('false'),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_API_KEY: z.string().optional(),
  })
  .parse(process.env)
export const password = process.env.PASSWORD_FILE
  ? readFileSync(process.env.PASSWORD_FILE, 'utf8').trim()
  : process.env.PGPASSWORD
export const log = pino()
export function shutdown(close: () => Promise<unknown>) {
  let closing = false
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
      if (closing) return
      closing = true
      setTimeout(() => process.exit(1), 15000).unref()
      close().then(
        () => process.exit(0),
        (err) => {
          log.error(err)
          process.exit(1)
        },
      )
    })
}
