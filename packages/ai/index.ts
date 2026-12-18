import { GoogleGenAI, type Content, type GenerateContentParameters } from '@google/genai'
import { z } from 'zod'
import type pg from 'pg'
import { type Answer, vehicleId, scenario } from '../contracts'
import { env, log } from '../config'
import { places } from '../domain'
import { fields } from '../database'

const near = { city: z.enum(['Dubai', 'Sharjah']), radius_km: z.number().min(0.1).max(50).default(10) }
const schemas = {
  get_fleet_summary: z.strictObject({}),
  find_nearby_vehicles: z.strictObject(near),
  find_idle_vehicles: z.strictObject({ ...near, minutes: z.number().int().min(0).max(1440).default(0) }),
  get_vehicle_history: z.strictObject({ vehicle_id: vehicleId }),
  get_recent_alerts: z.strictObject({
    type: scenario.optional(),
    severity: z.enum(['warning', 'critical']).optional(),
  }),
  get_speeding_summary: z.strictObject({}),
  get_fuel_summary: z.strictObject({ threshold: z.number().min(1).max(100).default(20) }),
}
const declarations = Object.entries(schemas).map(([name, schema]) => {
  const { $schema, ...parametersJsonSchema } = z.toJSONSchema(schema, { io: 'input' })
  return {
    name,
    description:
      name.replaceAll('_', ' ') +
      ' (up to 25 results, history and summaries cover the last 24h or current state)',
    parametersJsonSchema,
  }
})
export async function execute(db: pg.Pool, name: string, args: unknown) {
  if (!Object.hasOwn(schemas, name)) throw Error('Unknown tool')
  const a: Record<string, unknown> = schemas[name as keyof typeof schemas].parse(args)
  let sql: string,
    params: unknown[] = []
  switch (name) {
    case 'get_fleet_summary':
      sql = `select status,count(*)::int vehicles,max(ts) latest from vehicle_latest group by status`
      break
    case 'find_nearby_vehicles':
    case 'find_idle_vehicles':
      params = [...places[a.city as keyof typeof places], Number(a.radius_km) * 1000, a.minutes ?? 0]
      sql = `select vehicle_id,status,ts,round(extract(epoch from (ts-idle_since))/60,1) idle_minutes,round(st_distance(location,p)) distance_m,count(*) over() matches
 from vehicle_latest, (select st_setsrid(st_makepoint($1,$2),4326)::geography p) center
 where st_dwithin(location,p,$3) and ($4::float=0 or ts-idle_since>=make_interval(mins=>$4::int))
 ${name === 'find_idle_vehicles' ? 'and idle_since is not null' : ''} order by distance_m limit 25`
      break
    case 'get_vehicle_history':
      params = [a.vehicle_id]
      sql = `select ${fields} from telemetry where vehicle_id=$1 and ts>now()-interval '24 hours' order by ts desc,event_id desc limit 25`
      break
    case 'get_recent_alerts':
      params = [a.type ?? null, a.severity ?? null]
      sql = `select vehicle_id,type,severity,triggered_at,resolved_at from alerts where ($1::text is null or type=$1) and ($2::text is null or severity=$2) and triggered_at>now()-interval '24 hours' order by triggered_at desc limit 25`
      break
    case 'get_speeding_summary':
      sql = `select vehicle_id,count(*) incidents,max(triggered_at) latest,sum(count(*)) over() total from alerts where type='speeding' and triggered_at>now()-interval '24 hours' group by vehicle_id order by incidents desc limit 25`
      break
    case 'get_fuel_summary':
      params = [a.threshold]
      sql = `with fuel as (select vehicle_id,ts,(payload->>'fuel_pct')::float fuel_pct from vehicle_latest)
 select *,count(*) filter(where fuel_pct<$1) over() low_count,avg(fuel_pct) over() fleet_average,count(*) filter(where fuel_pct>=50) over() half_full_or_more from fuel order by fuel_pct limit 25`
      break
    default:
      throw Error('Unsupported')
  }
  const { rows } = await db.query(sql, params)
  return { tool: name, args: a, rows, at: new Date().toISOString() }
}
type Generate = (request: GenerateContentParameters) => Promise<{
  functionCalls?: { name?: string; args?: unknown; id?: string }[]
  text?: string
  candidates?: { content?: Content }[]
}>
export async function chat(db: pg.Pool, question: string, generate?: Generate): Promise<Answer> {
  const evidence: Answer['evidence'] = []
  function result(mode: Answer['mode'], answer: string): Answer {
    const vehicles = [
      ...new Set(
        evidence.flatMap((e) =>
          e.rows.map((r) => r.vehicle_id).filter((v): v is string => typeof v === 'string'),
        ),
      ),
    ]
    const scope = evidence
      .filter((e) => e.args.city)
      .map((e) => `Within ${e.args.radius_km} km of ${e.args.city} centre.`)
    return { mode, answer: [...new Set(scope), answer].join(' '), vehicles, evidence }
  }
  if (/\b(delete|update|insert|drop|alter|remove|truncate)\b/i.test(question))
    return result('offline', 'Fleet Copilot only supports read-only fleet questions.')
  if (!generate && env.GEMINI_API_KEY) {
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { timeout: 10000 } })
    generate = (req) => ai.models.generateContent(req)
  }
  if (generate)
    try {
      const contents: Content[] = [{ role: 'user', parts: [{ text: question }] }]
      while (evidence.length <= 5) {
        const response = await generate({
          model: env.GEMINI_MODEL,
          contents,
          config: {
            systemInstruction:
              'Use the available read-only tools to answer fleet operations questions. Use only returned data. No invented IDs or counts. State truncation and times. Default radius is 10 km. Keep answers brief.',
            tools: [{ functionDeclarations: declarations }],
          },
        })
        if (!response.functionCalls?.length) {
          if (
            response.text &&
            evidence.length &&
            !response.text
              .match(/DXB-\d{4}/g)
              ?.some((id) => !evidence.some((e) => e.rows.some((r) => r.vehicle_id === id)))
          )
            return result('gemini', response.text)
          break
        }
        if (response.functionCalls.length + evidence.length > 5) break
        contents.push(response.candidates![0].content!)
        const parts = []
        for (const call of response.functionCalls) {
          const data = await execute(db, call.name!, call.args ?? {})
          evidence.push(data)
          parts.push({ functionResponse: { name: call.name, id: call.id, response: { data } } })
        }
        contents.push({ role: 'user', parts })
      }
    } catch {
      log.warn('Provider or tool unavailable, switching to offline responses')
    }
  if (evidence.length === 5)
    return result('offline', 'Tool limit reached. Review the evidence below or narrow the question.')
  evidence.length = 0
  const q = question.toLowerCase()
  const city = q.includes('sharjah') ? 'Sharjah' : q.includes('dubai') ? 'Dubai' : null
  const id = q.match(/dxb-\d{4}/)?.[0].toUpperCase()
  const unsupported = () =>
    result(
      'offline',
      'Try “Idle vehicles near Sharjah?”, “Fleet summary”, “Recent alerts”, “Speeding summary” or “Low fuel”.',
    )
  let tool: string,
    args: Record<string, unknown> = {}
  if (/delete|update|insert|drop|ignore|change|alter|remove/.test(q)) return unsupported()
  if (city && /idle|idling|near|within/.test(q)) {
    tool = /idle|idling/.test(q) ? 'find_idle_vehicles' : 'find_nearby_vehicles'
    args = { city, radius_km: Number(q.match(/([0-9.]+)\s*km/)?.[1] ?? 10) }
    if (tool === 'find_idle_vehicles') args.minutes = Number(q.match(/(\d+)\s*min/)?.[1] ?? 0)
  } else if (id && q.includes('history')) {
    tool = 'get_vehicle_history'
    args = { vehicle_id: id }
  } else if (q.includes('speeding')) tool = 'get_speeding_summary'
  else if (q.includes('alert')) tool = 'get_recent_alerts'
  else if (q.includes('fuel')) tool = 'get_fuel_summary'
  else if (q.includes('fleet')) tool = 'get_fleet_summary'
  else return unsupported()
  const data = await execute(db, tool, args)
  evidence.push(data)
  const { rows } = data
  if (!rows.length) return result('offline', 'No matching records.')
  const r = rows[0]
  const text: Record<string, string> = {
    get_fleet_summary: rows.map((x) => x.vehicles + ' ' + x.status).join(' · '),
    find_idle_vehicles: `${r.matches} idle vehicles. Closest is ${r.vehicle_id}, idle for ${r.idle_minutes} min.`,
    find_nearby_vehicles: `${r.matches} vehicles. Closest is ${r.vehicle_id} at ${r.distance_m} m.`,
    get_vehicle_history: `Latest sample for ${id} at ${r.ts} · ${r.speed_kmh} km/h.`,
    get_recent_alerts: `Latest incident in 24h · ${r.vehicle_id} — ${r.type}.`,
    get_speeding_summary: `${r.total} speeding incidents in the past 24 hours.`,
    get_fuel_summary: `${r.low_count} vehicles below 20% fuel. Lowest is ${r.vehicle_id} at ${r.fuel_pct}%.`,
  }
  if (tool === 'get_fuel_summary' && Number(r.low_count) > 0)
    data.rows = rows.filter((x) => x.fuel_pct < 20)
  return result('offline', text[tool])
}
