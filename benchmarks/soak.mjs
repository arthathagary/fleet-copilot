// Run on host against Compose. SSE arrival approximates client latency before paint.
const base = 'http://127.0.0.1:4000/api/v1/'
const duration = Number(process.env.SECONDS_TO_RUN || 900)
const responses = [],
  latencies = [],
  throughput = [],
  lags = []
const start = Date.now()
const stream = await fetch(base + 'stream')
let buf = ''
const ids = new Set()
for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
  buf += chunk
  const frames = buf.split('\n\n')
  buf = frames.pop()
  for (const frame of frames) {
    if (!frame.startsWith('data: ')) continue
    const { snapshot, fleet, metrics } = JSON.parse(frame.slice(6))
    if (snapshot) continue
    for (const v of fleet) {
      latencies.push(Date.now() - Date.parse(v.ts))
      ids.add(v.vehicle_id)
    }
    throughput.push(metrics.consumed)
    lags.push(metrics.lag)
    if (throughput.length % 5 === 0) {
      const before = performance.now()
      const result = await fetch(base + 'vehicles/latest')
      if (!result.ok || (await result.json()).length !== 200) throw Error('Missing vehicles')
      responses.push(performance.now() - before)
    }
  }
  if (Date.now() - start >= duration * 1000) break
}
const p95 = (arr) => arr.sort((a, b) => a - b)[Math.ceil(arr.length * 0.95) - 1]
console.log({
  seconds: (Date.now() - start) / 1000,
  vehicles: ids.size,
  events: latencies.length,
  samples: throughput.length,
  average_eps: throughput.reduce((a, b) => a + b, 0) / throughput.length,
  peak_lag: Math.max(...lags),
  end_lag: lags.at(-1),
  sse_ms: p95(latencies),
  latest_ms: p95(responses),
})
