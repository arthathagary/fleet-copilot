import { DockerComposeEnvironment, Wait } from 'testcontainers'
import { it, expect } from 'vitest'
it('processes events with real Kafka, PostGIS and Redis', async () => {
  const stack = await new DockerComposeEnvironment(process.cwd(), [
    'docker-compose.yml',
    'tests/compose.yml',
  ])
    .withBuild()
    .withEnvironment({ RAW_DAYS: '7', VEHICLES: '200', SPEED_LIMIT: '100', IDLE_SECONDS: '300' })
    .withDefaultWaitStrategy(Wait.forSuccessfulCommand('true'))
    .withStartupTimeout(120000)
    .up(['worker'])
  try {
    const runner = stack.getContainer('worker-1')
    const { exitCode, output } = await runner.exec(['pnpm', 'exec', 'tsx', 'tests/pipeline.ts'])
    expect(exitCode, output).toBe(0)
  } finally {
    await stack.down()
  }
}, 300000)
