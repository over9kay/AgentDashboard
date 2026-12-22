import {useOrbit} from '../app/client'

type Sample = {at: number; cpu: number | null; gpu: number | null; ram: number}
type Resources = Omit<Sample, 'at'> & {total: number; history?: Sample[]}
type Metric = 'cpu' | 'gpu' | 'ram'

function Chart({metric, resources, online}: {metric: Metric; resources: Resources; online: boolean}) {
 const {history = [], total} = resources
 const label = metric.toUpperCase()
 const fill = 'usage-' + metric
 const percent = (sample: Omit<Sample, 'at'>) => {
  const value = sample[metric]
  if (value === null || !Number.isFinite(value) || value < 0) return null
  if (metric === 'ram') return total > 0 ? (100 * value) / total : null
  return value
 }
 const current = online ? percent(resources) : null
 const value = current === null ? '—' : Math.round(current) + '%'
 const memory = metric === 'ram' && current !== null ? (resources.ram / 1e9).toFixed(1) + ' GB' : ''
 const start = Date.now() - 60000
 // Each segment is identified by the time of its first sample. The engine's sample times only increase.
 const segments: {at: number; points: {x: number; y: number}[]}[] = []
 let previous = -Infinity
 for (const sample of history) {
  if (sample.at < start) continue
  const usage = percent(sample)
  if (usage === null) {
   previous = -Infinity
   continue
  }
  if (sample.at - previous > 6000) segments.push({at: sample.at, points: []})
  // A sample without a usable time cannot start a segment, so it is skipped, not drawn.
  const segment = segments.at(-1)
  if (!segment) continue
  const x = Math.min(300, (sample.at - start) / 200)
  segment.points.push({x, y: 100 - Math.min(100, usage)})
  previous = sample.at
 }
 const description = [label, current === null ? 'unavailable' : value, memory, 'last 60 seconds'].filter(Boolean).join(', ')
 return (
  <div title={description + ' · Open Resources'}>
   <div className="reading">
    <b>{label}</b>
    {value}
   </div>
   <svg role="img" aria-label={description} viewBox="0 0 300 100" preserveAspectRatio="none">
    <defs>
     <linearGradient id={fill} x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">
      <stop stopColor="currentColor" stopOpacity=".42" />
      <stop offset="1" stopColor="currentColor" stopOpacity=".04" />
     </linearGradient>
    </defs>
    <path
     d="M0 0H300 M0 50H300 M0 100H300 M50 0V100 M100 0V100 M150 0V100 M200 0V100 M250 0V100"
     stroke="var(--line)"
     fill="none"
     vectorEffect="non-scaling-stroke"
    />
    {segments.map(({at, points}) => {
     const line = 'M' + points.map(p => p.x + ',' + p.y).join(' L')
     return (
      <g key={at}>
       <path d={line + ' V100 H' + points[0].x + ' Z'} fill={'url(#' + fill + ')'} />
       <path
        d={points.length === 1 ? line + ' h0' : line}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
       />
      </g>
     )
    })}
   </svg>
  </div>
 )
}

export default function MonitorStrip() {
 const {db, online, setView} = useOrbit()
 return (
  <button type="button" className="performance-strip" aria-label="Open Resources · system usage over the last 60 seconds" onClick={() => setView('resources')}>
   {(['cpu', 'gpu', 'ram'] as const).map(metric => (
    <Chart key={metric} metric={metric} resources={db.resources} online={online} />
   ))}
  </button>
 )
}
