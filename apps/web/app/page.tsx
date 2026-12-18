'use client'
import dynamic from 'next/dynamic'
import { useState, useEffect, useRef } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  Activity,
  ArrowUpRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Truck,
  Map as MapIcon,
  Layers,
  Navigation,
  Pause,
  Square,
  TriangleAlert,
  Radio,
  Clock3,
  Sparkles,
  X,
  FlaskConical,
  Search,
  MapPin,
  Database,
  MoveRight,
} from 'lucide-react'
import { ResponsiveContainer, AreaChart, Area, YAxis, Tooltip, CartesianGrid } from 'recharts'
type GeoJsonObject = GeoJSON.GeoJsonObject
import type { Alert, Answer, Metrics, Vehicle, Telemetry, Scenario } from '../../../packages/contracts'
import { Button } from '../components/ui/button'
const FleetMap = dynamic(() => import('../components/map'), { ssr: false })
const api = 'http://127.0.0.1:4000/api/v1/'
const queryClient = new QueryClient()
async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(
    api + path,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
  if (!res.ok) throw Error('Request failed')
  return res.json()
}
const types = { idling: 'Prolonged idling', speeding: 'Speeding', geofence: 'Geofence exit' }
const time = (ts: string) =>
  new Date(ts).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dubai',
    hour: '2-digit',
    minute: '2-digit',
  })
function Graph({ data, field, color }: { data: object[]; field: string; color: string }) {
  return (
    <div style={{ height: 76, width: '100%' }}>
      <ResponsiveContainer
        width="100%"
        height="100%"
        minWidth={0}
        initialDimension={{ width: 250, height: 76 }}
      >
        <AreaChart data={data} margin={{ left: 0, right: 0, top: 5, bottom: 0 }}>
          <defs>
            <linearGradient id={field} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="#24344a" strokeDasharray="3 5" />
          <YAxis hide domain={['auto', 'auto']} />
          <Tooltip
            contentStyle={{
              background: '#101c2c',
              border: '1px solid #304158',
              borderRadius: 8,
              fontSize: 12,
            }}
            labelFormatter={() => ''}
          />
          <Area
            type="monotone"
            dataKey={field}
            stroke={color}
            strokeWidth={2}
            fill={'url(#' + field + ')'}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
function Performance({ samples, full }: { samples: Metrics[]; full: boolean }) {
  const metrics = samples.at(-1)
  const graphs = [
    ['consumed', 'Ingestion rate', 'evt/s', '#42dcbb'],
    ['query_ms', 'Query latency', 'ms', '#7caaff'],
    ['lag', 'Consumer lag', 'events', '#b191fb'],
    ['cache_pct', 'Cache hit rate', '%', '#64d9ee'],
    ['produced', 'Production rate', 'evt/s', '#42dcbb'],
    ['ingestion_ms', 'Ingestion latency', 'ms', '#7caaff'],
    ['batch', 'Mean batch', 'events', '#b191fb'],
    ['pending', 'Pending cache writes', 'rows', '#64d9ee'],
    ['dlq', 'Dead letters · 15 min', 'events', '#ffa05e'],
    ['freshest_ms', 'Newest position age', 'ms', '#7caaff'],
  ]
  return (
    <section className="performance">
      {graphs.slice(0, full ? 10 : 4).map(([field, title, unit, color]) => (
        <article key={field} className="card">
          <div className="row muted">
            {title}
            <Activity size={15} color={color} />
          </div>
          <h3>
            {metrics && metrics[field] >= 0 ? Number(metrics[field].toFixed(1)) : '–'}{' '}
            <small>{unit}</small>
          </h3>
          <Graph data={samples} field={field} color={color} />
        </article>
      ))}
    </section>
  )
}
function Chat({ select }: { select: (id: string) => void }) {
  const [q, set] = useState(''),
    [busy, wait] = useState(false),
    [messages, save] = useState<{ question: string; response: Answer }[]>([]),
    [error, fail] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [messages, busy])
  async function ask(question: string) {
    if (!question.trim() || busy) return
    wait(true)
    fail(false)
    set('')
    try {
      const response = await request<Answer>('copilot/chat', { question })
      save((m) => [...m, { question, response }])
    } catch {
      fail(true)
      set(question)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="chat">
      <div className="scroll">
        {!messages.length && (
          <>
            <p>Ask about vehicles, incidents or fuel levels.</p>
            {['Idle vehicles near Sharjah?', 'Show recent alerts', 'Fleet summary'].map((s) => (
              <button className="suggest" key={s} onClick={() => ask(s)}>
                {s}
                <ArrowUpRight size={14} />
              </button>
            ))}
          </>
        )}
        {messages.map(({ question, response: r }, i) => (
          <div key={i}>
            <p className="prompt">{question}</p>
            <b className="mode">{r.mode === 'offline' ? 'Offline · SQL tools' : 'Gemini · SQL tools'}</b>
            <p>{r.answer}</p>
            <div className="refs">
              {r.vehicles.map((id) => (
                <button key={id} onClick={() => select(id)}>
                  {id}
                </button>
              ))}
            </div>
            {r.evidence.length > 0 && (
              <details>
                <summary>View evidence ({r.evidence.length})</summary>
                <pre>{JSON.stringify(r.evidence, null, 2)}</pre>
              </details>
            )}
          </div>
        ))}
        {busy && <p>Checking fleet data…</p>}
        {error && <p>Couldn’t query the fleet. Try again.</p>}
        <div ref={end} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          ask(q)
        }}
      >
        <input
          aria-label="Ask Copilot"
          placeholder="Ask Copilot…"
          value={q}
          maxLength={500}
          onChange={(e) => set(e.target.value)}
        />
        <button aria-label="Send" disabled={busy || !q.trim()}>
          <ArrowUp size={17} />
        </button>
      </form>
    </div>
  )
}
function Dashboard() {
  const [fleet, setFleet] = useState<Vehicle[]>([]),
    [alerts, setAlerts] = useState<Alert[]>([]),
    [samples, setSamples] = useState<Metrics[]>([])
  const [connected, online] = useState(false),
    [demo, setDemo] = useState(false),
    [showMenu, menu] = useState(false),
    [perf, tab] = useState(false)
  const [filter, change] = useState('All'),
    [search, find] = useState(''),
    [focus, choose] = useState<string>(),
    [zones, toggle] = useState(false)
  const [historyMode, all] = useState(false),
    [notice, notify] = useState('')
  useEffect(() => {
    const stream = new EventSource(api + 'stream')
    const state = new Map<string, Vehicle>()
    let last = 0
    const timer = setInterval(() => {
      if (Date.now() - last > 5000) online(false)
    }, 2000)
    stream.onerror = () => online(false)
    stream.onmessage = (e) => {
      const p = JSON.parse(e.data)
      last = Date.now()
      online(p.metrics.freshest_ms >= 0 && p.metrics.freshest_ms < 6000)
      if (p.snapshot) {
        state.clear()
        setDemo(p.demo)
      }
      for (const v of p.fleet) state.set(v.vehicle_id, v)
      setFleet([...state.values()])
      if (p.alerts) setAlerts(p.alerts)
      setSamples((a) => [...a.slice(-59), p.metrics])
    }
    return () => {
      clearInterval(timer)
      stream.close()
    }
  }, [])
  const metrics = samples.at(-1)
  const fences = useQuery({
    queryKey: ['zones'],
    queryFn: () => request<{ geometry: GeoJsonObject }[]>('geofences'),
  })
  const history = useQuery({
    queryKey: ['history', focus],
    enabled: !!focus,
    refetchInterval: 5000,
    queryFn: async () => {
      const to = new Date(),
        from = new Date(+to - 3600000)
      return (
        await request<{ rows: Telemetry[] }>(
          'vehicles/' +
            focus +
            '/history?from=' +
            from.toISOString() +
            '&to=' +
            to.toISOString() +
            '&limit=500',
        )
      ).rows.reverse()
    },
  })
  const incidents = useQuery({
    queryKey: ['incidents', focus],
    enabled: !!focus,
    refetchInterval: 5000,
    queryFn: () => request<Alert[]>('alerts?vehicle_id=' + focus),
  })
  const selected = fleet.find((v) => v.vehicle_id === focus)
  const visible = fleet.filter(
    (v) => (filter === 'All' || v.status === filter) && v.vehicle_id.includes(search.toUpperCase()),
  )
  const select = (id?: string) => {
    choose(id)
    if (id) {
      change('All')
      find('')
      tab(false)
    }
  }
  const list = alerts.filter((a) => historyMode || !a.resolved_at)
  async function trigger(type: Scenario) {
    menu(false)
    try {
      const result = await request<{ vehicle_id: string }>('demo/scenarios', { type })
      notify(
        result.vehicle_id +
          ' · ' +
          types[type] +
          ' simulation started' +
          (type === 'idling' ? ' · waiting for idle threshold' : ''),
      )
    } catch {
      notify('Scenario unavailable')
    }
    setTimeout(() => notify(''), 6000)
  }
  const cards = [
    ['Fleet size', fleet.length, Truck, '#8eb6ff'],
    ['Moving', fleet.filter((x) => x.status === 'moving').length, Navigation, '#4bdaba'],
    ['Idle', fleet.filter((x) => x.status === 'idle').length, Pause, '#f9bc60'],
    ['Stopped', fleet.filter((x) => x.status === 'stopped').length, Square, '#a4b3c8'],
    ['Active alerts', metrics?.active, TriangleAlert, '#ff847f'],
    ['Events/sec', metrics?.consumed, Activity, '#b4a1ff'],
  ] as const
  return (
    <>
      <header>
        <div className="wrap">
          <div className="brand">
            <span>
              <Navigation size={20} fill="currentColor" />
            </span>
            Fleet Copilot
          </div>
          <nav>
            {['Overview', 'Performance'].map((s, i) => (
              <button key={s} className={perf === !!i ? 'active' : ''} onClick={() => tab(!!i)}>
                {i ? <Activity size={16} /> : <MapIcon size={16} />}
                {s}
              </button>
            ))}
          </nav>
          <div className="right">
            <span className={'live ' + (!connected ? 'off' : '')}>
              <i />
              {connected ? 'Live' : 'Connecting'}
            </span>
            <span className="sim">Simulated fleet</span>
            <span className="avatar">OP</span>
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="row top">
          <div>
            <h1>{perf ? 'System performance' : 'Fleet overview'}</h1>
            <div className="sub">
              <MapPin size={14} />
              Dubai & Sharjah <span>·</span> UAE time (UTC+4)
            </div>
          </div>
          <div className="actions">
            {demo && (
              <>
                <Button onClick={() => menu(!showMenu)}>
                  <FlaskConical size={15} />
                  Run scenario
                  <ChevronDown size={14} />
                </Button>
                {showMenu && (
                  <div className="menu card">
                    {(Object.keys(types) as Scenario[]).map((t) => (
                      <button key={t} onClick={() => trigger(t)}>
                        {types[t]}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            <Button
              variant="default"
              onClick={() => {
                tab(false)
                setTimeout(() => document.querySelector<HTMLInputElement>('.chat input')?.focus(), 50)
              }}
            >
              <Sparkles size={16} />
              Ask Copilot
            </Button>
          </div>
        </div>
        {notice && <div className="notice">{notice}</div>}
        {!perf && (
          <>
            <section className="cards">
              {cards.map(([s, v, Icon, color]) => (
                <article className="card" key={s}>
                  <div className="stat" style={{ background: color + '16', color }}>
                    <Icon size={19} />
                  </div>
                  <div>
                    <span className="muted">{s}</span>
                    <h2>{v ?? '–'}</h2>
                  </div>
                </article>
              ))}
            </section>
            <section className="layout">
              <article className="card map">
                <div className="row tools">
                  <h4>
                    <Radio size={17} color="#58dabc" />
                    Live fleet
                  </h4>
                  <div className="flex items-center gap-2">
                    <label>
                      <Search size={14} />
                      <input
                        placeholder="Find vehicle"
                        aria-label="Find vehicle"
                        value={search}
                        onChange={(e) => {
                          find(e.target.value)
                          choose(undefined)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && visible[0]) select(visible[0].vehicle_id)
                        }}
                      />
                    </label>
                    <select
                      aria-label="Status"
                      value={filter}
                      onChange={(e) => {
                        change(e.target.value)
                        choose(undefined)
                      }}
                    >
                      {['All', 'moving', 'idle', 'stopped'].map((v) => (
                        <option value={v} key={v}>
                          {v === 'All' ? 'All statuses' : v}
                        </option>
                      ))}
                    </select>
                    <Button
                      aria-label="Geofences"
                      title="Geofences"
                      variant={zones ? 'default' : 'outline'}
                      onClick={() => toggle(!zones)}
                    >
                      <Layers size={15} />
                    </Button>
                  </div>
                </div>
                <div className="canvas">
                  <FleetMap
                    fleet={visible}
                    select={select}
                    focus={focus}
                    history={history.data ?? []}
                    zones={zones ? (fences.data?.map((x) => x.geometry) ?? []) : []}
                  />
                  {search && (
                    <div className="results">
                      {!visible.length
                        ? 'No matches'
                        : visible.slice(0, 5).map((v) => (
                            <button key={v.vehicle_id} onClick={() => select(v.vehicle_id)}>
                              {v.vehicle_id} · {v.status}
                            </button>
                          ))}
                    </div>
                  )}
                  {selected && (
                    <aside className="drawer card">
                      <div className="row">
                        <h4>{selected.vehicle_id}</h4>
                        <button aria-label="Close details" onClick={() => select()}>
                          <X size={18} />
                        </button>
                      </div>
                      <p>
                        {selected.status} · {time(selected.ts)}
                      </p>
                      <h4>{selected.speed_kmh} km/h</h4>
                      <Graph field="speed_kmh" color="#42dcbb" data={history.data ?? []} />
                      <h4>{selected.fuel_pct}% fuel</h4>
                      <Graph field="fuel_pct" color="#7caaff" data={history.data ?? []} />
                      <h4>Incident timeline</h4>
                      {incidents.data?.length ? (
                        incidents.data.map((a) => (
                          <p key={a.id}>
                            {types[a.type]} · {time(a.triggered_at)} ·{' '}
                            {a.resolved_at ? 'Closed' : 'Active'}
                          </p>
                        ))
                      ) : (
                        <p>No incidents</p>
                      )}
                    </aside>
                  )}
                </div>
                <footer>
                  <div>
                    {['Moving', 'Idle', 'Stopped'].map((s) => (
                      <span key={s}>
                        <i className={s.toLowerCase()} />
                        {s}
                      </span>
                    ))}
                  </div>
                  <span>{visible.length} visible · Schematic map</span>
                </footer>
              </article>
              <div className="side">
                <article className="card alerts">
                  <div className="row">
                    <h4>
                      Alerts <em>{metrics?.active ?? 0}</em>
                    </h4>
                    <button onClick={() => all(!historyMode)}>
                      {historyMode ? 'Active only' : 'Recent'} <ChevronRight size={13} />
                    </button>
                  </div>
                  <div className="scroll">
                    {!list.length && <p>No active alerts</p>}
                    {list.map((a) => (
                      <button key={a.id} className="incident" onClick={() => select(a.vehicle_id)}>
                        <span className={a.severity}>
                          {a.type === 'idling' ? <Clock3 size={16} /> : <TriangleAlert size={16} />}
                        </span>
                        <div>
                          <strong>{types[a.type]}</strong>
                          <small>
                            {a.vehicle_id} ·{' '}
                            {a.resolved_at
                              ? 'Resolved'
                              : a.type === 'idling'
                                ? Math.floor(a.details.idle_seconds / 60) + ' min'
                                : a.type === 'speeding'
                                  ? a.details.speed_kmh + ' km/h'
                                  : a.details.zone}
                          </small>
                        </div>
                        <time>{time(a.triggered_at)}</time>
                      </button>
                    ))}
                  </div>
                </article>
                <article className="card assistant">
                  <h4>
                    <Sparkles color="#afa2ff" size={17} />
                    AI Copilot
                  </h4>
                  <Chat select={select} />
                </article>
              </div>
            </section>
            <div className="row lower">
              <h4>
                <Database size={16} />
                System performance
              </h4>
              <button onClick={() => tab(true)}>
                View all <MoveRight size={15} />
              </button>
            </div>
          </>
        )}
        {perf && (
          <p className="muted mb-4">
            Last 60 samples · Rates averaged over 10 seconds · Redis{' '}
            {metrics?.redis ? 'connected' : 'fallback'} · Kafka lag sampled every 5 seconds
          </p>
        )}
        <Performance samples={samples} full={perf} />
      </main>
    </>
  )
}
export default function Page() {
  return (
    <QueryClientProvider client={queryClient}>
      <Dashboard />
    </QueryClientProvider>
  )
}
