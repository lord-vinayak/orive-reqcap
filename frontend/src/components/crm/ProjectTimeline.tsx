import { useEffect, useState } from 'react'
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts'
import { api } from '@/services/api'

interface TimelineEvent {
  date: string
  label: string
  detail: string
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

const JUMP_COLORS = ['#f97316', '#8b5cf6', '#06b6d4', '#eab308', '#ef4444']
const OTHER_COLOR = '#9ca3af'
const TOP_JUMPS = 5

interface Jump { name: string; value: number; color: string }

// Days between each pair of neighbouring events: the longest few, the rest grouped.
function longestJumps(events: TimelineEvent[]): Jump[] {
  const jumps = events.slice(1)
    .map((e, i) => ({ name: `${events[i].label} → ${e.label}`, value: daysBetween(events[i].date, e.date) }))
    .filter((j) => j.value > 0)
    .sort((a, b) => b.value - a.value)
  const top: Jump[] = jumps.slice(0, TOP_JUMPS).map((j, i) => ({ ...j, color: JUMP_COLORS[i] }))
  const rest = jumps.slice(TOP_JUMPS).reduce((sum, j) => sum + j.value, 0)
  if (rest > 0) top.push({ name: `Other jumps (${jumps.length - TOP_JUMPS})`, value: rest, color: OTHER_COLOR })
  return top
}

function JumpChart({ events }: { events: TimelineEvent[] }) {
  const jumps = longestJumps(events)
  const total = jumps.reduce((sum, j) => sum + j.value, 0)
  const unit = (n: number) => `${n} day${n === 1 ? '' : 's'}`

  return (
    <section aria-labelledby="timeline-jumps-title" className="rounded-lg border border-black/10 dark:border-white/10 p-4 lg:sticky lg:top-4 self-start">
      <h3 id="timeline-jumps-title" className="text-sm font-semibold text-black dark:text-white">Longest jumps between steps</h3>
      {jumps.length === 0 ? (
        <p className="mt-2 text-sm text-black/60 dark:text-slate-400">No gaps between steps yet.</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-black/60 dark:text-slate-400">
            Longest: {jumps[0].name}, {unit(jumps[0].value)}
          </p>
          <div className="relative">
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={jumps} cx="50%" cy="50%" innerRadius={68} outerRadius={100}
                  paddingAngle={jumps.length > 1 ? 2 : 0} dataKey="value" labelLine={false} isAnimationActive>
                  {jumps.map((j, i) => <Cell key={i} fill={j.color} stroke="none" style={{ outline: 'none' }} />)}
                </Pie>
                <Tooltip
                  formatter={(value, name) => {
                    const v = typeof value === 'number' ? value : Number(value ?? 0)
                    return [`${unit(v)} (${Math.round((v / total) * 100)}%)`, String(name ?? '')]
                  }}
                  contentStyle={{ borderRadius: '0.5rem', border: '1px solid rgba(0,0,0,0.1)', fontSize: '0.8125rem' }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="text-3xl font-bold text-black dark:text-white leading-none">{total}</span>
              <span className="text-xs text-black/50 dark:text-slate-400 mt-1">days</span>
            </div>
          </div>
          <ul className="mt-2 space-y-1.5">
            {jumps.map((j, i) => (
              <li key={i} className="flex items-start gap-2 text-xs text-black dark:text-white">
                <span aria-hidden="true" className="mt-1 w-2.5 h-2.5 shrink-0 rounded-full" style={{ backgroundColor: j.color }} />
                <span className="flex-1">{j.name}</span>
                <span className="whitespace-nowrap text-black/60 dark:text-slate-400">{unit(j.value)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export function ProjectTimeline({ projectId }: { projectId: string }) {
  const [events, setEvents] = useState<TimelineEvent[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    api.get<TimelineEvent[]>(`/crm/projects/${projectId}/timeline/`)
      .then((r) => setEvents(r.data))
      .catch(() => setError(true))
  }, [projectId])

  if (error) return <p role="alert" className="text-sm text-red-600 dark:text-red-400">Failed to load the timeline.</p>
  if (!events) return <p role="status" className="text-sm text-black/60 dark:text-slate-400">Loading timeline…</p>

  return (
    <div className="grid gap-8 lg:grid-cols-2">
    <ol className="border-l border-black/15 dark:border-white/15 ml-2 space-y-4">
      {events.map((e, i) => {
        const gap = i > 0 ? daysBetween(events[i - 1].date, e.date) : 0
        return (
          <li key={i} className="relative pl-5">
            <span aria-hidden="true" className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full bg-mustard" />
            <div className="text-xs text-black/60 dark:text-slate-400">
              {new Date(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
              {gap > 0 && ` · ${gap} day${gap === 1 ? '' : 's'} later`}
            </div>
            <div className="text-sm font-medium text-black dark:text-white">{e.label}</div>
            {e.detail && <div className="text-xs text-black/60 dark:text-slate-400">{e.detail}</div>}
          </li>
        )
      })}
    </ol>
    <JumpChart events={events} />
    </div>
  )
}
