import 'leaflet/dist/leaflet.css'
import './style.css'
export const metadata = {
  title: 'Fleet Copilot · Operations',
  description: 'Simulated municipal fleet telemetry across Dubai and Sharjah',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
