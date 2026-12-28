import { useEffect, useState } from 'react'
import { api } from '@/services/api'

interface Lifecycle {
  tag: string
  orders: number
  received: number
  average_gap_days: number | null
  days_since_last_order: number | null
  overdue: boolean
}

export default function ClientLifecycleStrip({ clientPhone }: { clientPhone: string }) {
  const [data, setData] = useState<Lifecycle | null>(null)

  useEffect(() => {
    setData(null)
    api.get<Lifecycle>(`/clients/${clientPhone}/lifecycle/`)
      .then((r) => setData(r.data))
      .catch(() => {})
  }, [clientPhone])

  if (!data) return null

  return (
    <section
      aria-label="Client lifecycle"
      className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded border border-black/10 dark:border-white/10 bg-white dark:bg-slate-800 px-4 py-3"
    >
      <span className="px-2 py-0.5 rounded-full border border-mustard text-xs font-semibold text-black dark:text-white">
        {data.tag}
      </span>
      <Figure label="Orders" value={String(data.orders)} />
      <Figure label="Received" value={`₹${data.received.toLocaleString('en-IN')}`} />
      <Figure label="Orders every" value={data.average_gap_days === null ? '—' : `~${data.average_gap_days} days`} />
      <Figure label="Last order" value={data.days_since_last_order === null ? '—' : `${data.days_since_last_order} days ago`} />
      {data.overdue && (
        <span className="px-2 py-0.5 rounded-full border text-xs font-semibold bg-red-50 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-700">
          Overdue
        </span>
      )}
    </section>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wide text-black/60 dark:text-slate-400">{label}</div>
      <div className="text-sm font-medium text-black dark:text-white">{value}</div>
    </div>
  )
}
