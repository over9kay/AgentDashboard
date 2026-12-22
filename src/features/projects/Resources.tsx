import {useEffect, useLayoutEffect, useRef} from 'react'
import {studio} from '../../../integrations/remote/studio'
import {useOrbit, Heading} from '../../app/client'
import * as chart from 'echarts/core'
import {GridComponent, TooltipComponent} from 'echarts/components'
import {BarChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
chart.use([GridComponent, TooltipComponent, BarChart, CanvasRenderer])
// Engine payload shapes, limited to the fields this file reads.
type Run = {
 id: string
 role: string
 profile?: string
 status: string
 task?: string
 time: number
 finished?: number | null
 tokens?: number
 live?: boolean
 parentRun?: string
 conversationTurn?: unknown
 merge?: string
 mode?: string
 checkStatus?: string
 reviewStatus?: string
}
type Done = Run & {finished: number}
type Board = {runs: Run[]; tasks: {id: string; title: string}[]; used: number; budget: number; limits?: {text: string}}
type Sample = {at: number; cpu: number | null; gpu: number | null; ram: number; total: number}
type Orbit = {
 db: {resources: Sample; boards: Board[]; slots: number}
 b: Board
 send: (op: string) => unknown
 setView: (view: string) => void
 inspectRun: (run: Run) => void
}
const gib = (n: number) => (n / 2 ** 30).toFixed(1) + ' GB'
const fmt = (n: number | undefined) => Math.round(n || 0).toLocaleString()
// The value from the committed render in which key last changed. Effects that
// depend on it run again exactly when they would with key itself as their
// dependency, and read the value of that render.
function useKeyed<T>(key: string, value: T): T {
 const committed = useRef<{key: string; value: T} | null>(null)
 const last = committed.current
 const entry = last && last.key === key ? last : {key, value}
 useLayoutEffect(() => {
  committed.current = entry
 }, [entry])
 return entry.value
}
function Bars({runs}: {runs: Run[]}) {
 const ref = useRef<HTMLDivElement>(null)
 // Redraw when runs are added or report tokens, not on every board update.
 const shown = useKeyed(runs.map(r => r.id + ':' + r.tokens).join(), runs)
 useEffect(() => {
  const el = ref.current
  if (!el) return
  const byAgent = new Map<string, number>()
  for (const r of shown) byAgent.set(r.profile || r.role, (byAgent.get(r.profile || r.role) || 0) + (r.tokens || 0))
  const instance = chart.init(el)
  instance.setOption({
   tooltip: {trigger: 'axis', renderMode: 'richText'},
   grid: {top: 8, left: 130, right: 80, bottom: 24},
   xAxis: {type: 'value', splitLine: {lineStyle: {color: '#23333d'}}, axisLabel: {color: '#adc2cf'}},
   yAxis: {type: 'category', data: [...byAgent.keys()], axisLabel: {color: '#d6e2eb'}},
   series: [
    {
     type: 'bar',
     barMaxWidth: 16,
     data: [...byAgent.values()],
     itemStyle: {color: '#68e9c9', borderRadius: [0, 5, 5, 0]},
     label: {show: true, position: 'right', color: '#9dbbff'}
    }
   ]
  })
  const observer = new ResizeObserver(() => instance.resize())
  observer.observe(el)
  return () => {
   observer.disconnect()
   instance.dispose()
  }
 }, [shown])
 return <div ref={ref} style={{height: Math.max(145, new Set(runs.map(r => r.profile)).size * 36 + 40)}} />
}
export default function Resources() {
 const {db, b, send, setView, inspectRun}: Orbit = useOrbit()
 const s = db.resources
 const done = b.runs.filter((r): r is Done => !!r.finished)
 const merges = b.runs.filter(r => r.role === 'Builder' && r.merge?.trim())
 const verified = merges.filter(r => r.mode === 'verified' && r.checkStatus === 'passed' && r.reviewStatus === 'passed')
 const active = db.boards.flatMap(b => b.runs).filter(r => r.live && !r.parentRun && !r.conversationTurn)
 const metrics = [
  ['Global slots', active.length + ' / ' + db.slots, 'Includes active integrations'],
  ['Project tokens', fmt(b.used), b.budget ? 'of ' + fmt(b.budget) + ' since reset' : 'No quota configured'],
  ['Host CPU', s.cpu == null ? '—' : s.cpu + '%', 'System-wide sample'],
  ['Host GPU', s.gpu == null ? '—' : s.gpu + '%', s.gpu == null ? 'No sample available' : 'System-wide sample'],
  ['Host RAM', gib(s.ram), 'of ' + gib(s.total)],
  ['Verified merges', merges.length ? verified.length + ' / ' + merges.length : 'No merges', 'Project Builder merges'],
  ['Mean duration', done.length ? fmt(done.reduce((n, r) => n + r.finished - r.time, 0) / done.length / 1000) + ' s' : '—', 'Completed attempts']
 ]
 return (
  <>
   <Heading caption="Live machine metrics and token counts reported by Codex. Project limits pause new work, so active turns may exceed the threshold.">
    Resources
   </Heading>
   <div className="metrics">
    {metrics.map(([label, value, note]) => (
     <div key={label} className="panel">
      <small>{label}</small>
      <h2>{value}</h2>
      <small>{note}</small>
     </div>
    ))}
   </div>
   <div className="panel stack">
    <div className="row spread tools">
     <h2>Usage by agent · all runs</h2>
     <button onClick={() => setView('settings')}>Configure limits</button>
    </div>
    {b.runs.length ? <Bars runs={b.runs} /> : <p>Token usage appears after the first run.</p>}
    <div className="row spread tools">
     <p>Latest account limits · {b.limits?.text || 'Not reported yet'}</p>
     <button
      disabled={studio}
      title={studio ? 'Available on the PC' : undefined}
      onClick={() => confirm('Reset the local project token counter? Run history and account limits are unchanged.') && send('resetBudget')}>
      Reset project counter
     </button>
    </div>
   </div>
   <h2 className="section-title">Run usage</h2>
   {b.runs.map(r => (
    <button key={r.id} className="usage" onClick={() => inspectRun(r)}>
     <b>{r.profile || r.role}</b>
     <span>{b.tasks.find(t => t.id === r.task)?.title || r.status}</span>
     <code>{fmt(r.tokens)} tokens</code>
     <span>{fmt(((r.finished || s.at) - r.time) / 1000)} s</span>
    </button>
   ))}
  </>
 )
}
