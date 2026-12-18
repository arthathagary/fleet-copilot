'use client'
import L from 'leaflet'
import {
  MapContainer,
  GeoJSON,
  Marker,
  Polyline,
  Tooltip,
  useMap,
  useMapEvents,
  ZoomControl,
} from 'react-leaflet'
import { useEffect, useState, useMemo } from 'react'
import routes from '../../../infrastructure/fixtures/routes.json'
import coast from '../../../infrastructure/fixtures/coast.geojson.json'
import type { Vehicle, Telemetry } from '../../../packages/contracts'
import { LocateFixed } from 'lucide-react'
type GeoJsonObject = GeoJSON.GeoJsonObject
type Props = {
  fleet: Vehicle[]
  focus?: string
  select: (id?: string) => void
  zones: GeoJsonObject[]
  history: Telemetry[]
}
const labels: [number, number, string, string][] = [
  [25.209, 55.196, 'Dubai', 'city'],
  [25.359, 55.313, 'Sharjah', 'city'],
  [25.255, 55.36, 'DXB  ✈', ''],
  [25.115, 55.185, 'AL BARSHA', ''],
  [25.09, 55.375, 'DUBAILAND', ''],
  [25.232, 55.43, 'MIRDIF', ''],
  [25.275, 55.296, 'DEIRA', ''],
  [25.323, 55.49, 'AL SAJAA', ''],
  [25.285, 55.155, 'Arabian Gulf', 'sea'],
  [25.056, 55.15, 'MARINA', ''],
  [25.176, 55.424, 'E311', 'road'],
  [25.148, 55.144, 'E11', 'road'],
]
const bounds: L.LatLngBoundsExpression = [
  [25.02, 55.11],
  [25.38, 55.55],
]
const coords = (points: number[][]) => points.map(([x, y]) => [y, x] as L.LatLngTuple)
function Backdrop() {
  const map = useMap()
  useEffect(() => {
    // A locally rendered schematic street grid clipped by the coastline.
    class Streets extends L.GridLayer {
      createTile({ x, y, z }: L.Coords) {
        const el = document.createElement('canvas')
        el.width = el.height = 256
        const ctx = el.getContext('2d')!
        ctx.fillStyle = '#19283b'
        ctx.fillRect(0, 0, 256, 256)
        ctx.translate(-x * 256, -y * 256)
        const unit = Math.pow(2, z - 10)
        for (const angle of [-0.61, 0.96]) {
          ctx.save()
          ctx.rotate(angle)
          const cx = (x * 256 + 128) * Math.cos(angle) + (y * 256 + 128) * Math.sin(angle),
            cy = -(x * 256 + 128) * Math.sin(angle) + (y * 256 + 128) * Math.cos(angle)
          const spacing = Math.max(7, 10 * unit)
          for (let i = Math.floor((cx - 200) / spacing); i * spacing < cx + 200; i++) {
            ctx.strokeStyle = i % 6 ? '#203249' : '#2a3c54'
            ctx.lineWidth = i % 6 ? 0.7 : 1.5
            ctx.beginPath()
            ctx.moveTo(i * spacing, cy - 220)
            ctx.lineTo(i * spacing, cy + 220)
            ctx.stroke()
          }
          ctx.restore()
        }
        return el
      }
    }
    const grid = new Streets({ pane: 'tilePane' })
    grid.addTo(map)
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(map.getContainer())
    map.fitBounds(bounds, { padding: [22, 22] })
    return () => {
      resize.disconnect()
      grid.remove()
    }
  }, [map])
  return (
    <>
      <GeoJSON
        data={coast as GeoJsonObject}
        style={{ fillColor: '#0a1c30', fillOpacity: 1, color: '#315470', weight: 1 }}
      />
      {routes.map((r, i) => (
        <Polyline
          key={i}
          positions={coords(r)}
          pathOptions={{ weight: 3, color: '#637b96', opacity: 0.56 }}
        />
      ))}
      {labels.map(([lat, lng, text, cls]) => (
        <Marker
          key={text}
          interactive={false}
          position={[lat, lng]}
          zIndexOffset={-2000}
          icon={L.divIcon({ className: 'place ' + cls, html: text, iconSize: [132, 24] })}
        />
      ))}
    </>
  )
}
function Layer({ fleet, focus, select, zones, history }: Props) {
  const map = useMap()
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) })
  const target = fleet.find((v) => v.vehicle_id === focus)
  const found = !!target
  useEffect(() => {
    if (target)
      map.flyTo([target.latitude, target.longitude], Math.max(13, map.getZoom()), { duration: 0.6 })
  }, [focus, found, map])
  const groups = useMemo(() => {
    const groups = new Map<string, Vehicle[]>()
    for (const v of fleet) {
      const p = map.project([v.latitude, v.longitude], zoom)
      const cell =
        zoom >= 13 || focus === v.vehicle_id
          ? v.vehicle_id
          : Math.round(p.x / 38) + ':' + Math.round(p.y / 38)
      const g = groups.get(cell) ?? []
      g.push(v)
      groups.set(cell, g)
    }
    return [...groups.values()]
  }, [fleet, focus, map, zoom])
  return (
    <>
      {zones.map((g, i) => (
        <GeoJSON
          key={i}
          data={g}
          style={{ color: '#5ca5fa', dashArray: '6 7', weight: 1.5, fillOpacity: 0.03 }}
        />
      ))}
      {history.length > 1 && (
        <Polyline positions={history.map((v) => [v.latitude, v.longitude])} color="#8edfff" weight={4} />
      )}
      {groups.map((group) => {
        const v = group[0],
          n = group.length,
          selected = v.vehicle_id === focus
        const center: L.LatLngTuple = [
          group.reduce((sum, x) => sum + x.latitude, 0) / n,
          group.reduce((sum, x) => sum + x.longitude, 0) / n,
        ]
        const status = n > 1 ? 'cluster' : v.status
        const size = n > 1 ? 31 : selected ? 29 : 20
        return (
          <Marker
            key={v.vehicle_id}
            title={n > 1 ? n + ' vehicles' : v.vehicle_id}
            position={center}
            zIndexOffset={selected ? 2000 : 0}
            icon={L.divIcon({
              className: 'pin ' + status + (selected ? ' selected' : ''),
              iconSize: [size, size],
              html:
                n > 1
                  ? String(n)
                  : v.status === 'moving'
                    ? '<svg viewBox="0 0 16 16"><path d="M8 1 14 14 8 11 2 14Z" fill="currentColor"/></svg>'
                    : '<i/>',
            })}
            eventHandlers={{
              click: () => (n === 1 ? select(v.vehicle_id) : map.flyTo(center, zoom + 2)),
            }}
          >
            <Tooltip>
              {n > 1 ? n + ' vehicles · Zoom in' : v.vehicle_id + ' · ' + v.speed_kmh + ' km/h'}
            </Tooltip>
          </Marker>
        )
      })}
      <button
        className="reset"
        title="Fit fleet"
        onClick={() => {
          select()
          map.fitBounds(bounds, { padding: [22, 22] })
        }}
      >
        <LocateFixed size={18} />
      </button>
    </>
  )
}
export default function FleetMap(props: Props) {
  return (
    <MapContainer
      center={[25.2, 55.32]}
      zoom={10}
      minZoom={9}
      maxZoom={16}
      zoomSnap={0.25}
      zoomControl={false}
      attributionControl={false}
      preferCanvas
    >
      <Backdrop />
      <Layer {...props} />
      <ZoomControl position="bottomleft" />
    </MapContainer>
  )
}
