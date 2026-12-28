import TopScrollTable from '@/components/TopScrollTable'
import { useEffect, useRef, useState, useId } from 'react'
import { Link } from 'react-router-dom'
import Layout from '@/components/Layout'
import { api } from '@/services/api'
import { userService } from '@/services'
import type { User } from '@/types'
import { LeadStatusBadge } from '@/components/LeadStatusBadge'
import { LEAD_STATUS_OPTIONS, LEAD_SUB_STATUS_OPTIONS, LEAD_STATUS_LABEL, RAG_LABEL } from '@/constants/clientStatus'
import type { LeadStatus, RagStatus } from '@/constants/clientStatus'

// Sub-statuses grouped under their lead status (some labels repeat, e.g. "Approved").
const SUB_STATUS_GROUPS = (Object.entries(LEAD_SUB_STATUS_OPTIONS) as [LeadStatus, { value: string; label: string }[]][])
  .filter(([, opts]) => opts && opts.length > 0)

// Checkbox dropdown: every tick/untick applies the filter straight away.
function SubStatusFilter({ id, selected, onChange }: { id: string; selected: string[]; onChange: (next: string[]) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value])

  return (
    <div className="relative" ref={ref}>
      <button
        id={id}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard min-w-[13rem] text-left flex items-center justify-between gap-2"
      >
        <span>{selected.length === 0 ? 'All sub-statuses' : `${selected.length} selected`}</span>
        <span aria-hidden="true" className="text-xs">▾</span>
      </button>
      {open && (
        <div
          role="group"
          aria-label="Sub-status filter"
          className="absolute z-20 mt-1 w-72 max-h-80 overflow-y-auto rounded border border-black/20 dark:border-white/20 bg-white dark:bg-slate-800 shadow-lg p-2"
        >
          {selected.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="text-xs text-mustard hover:underline mb-1 px-1">
              Clear selection
            </button>
          )}
          {SUB_STATUS_GROUPS.map(([status, opts]) => (
            <div key={status} className="mb-2">
              <div className="text-xs font-semibold text-black/60 dark:text-slate-400 px-1 py-1">{LEAD_STATUS_LABEL[status] ?? status}</div>
              {opts.map((o) => (
                <label key={o.value} className="flex items-center gap-2 px-1 py-1 text-sm cursor-pointer rounded hover:bg-black/5 dark:hover:bg-white/5">
                  <input
                    type="checkbox"
                    checked={selected.includes(o.value)}
                    onChange={() => toggle(o.value)}
                    className="accent-mustard"
                  />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Subtle row tint by staleness — green stays neutral so only stale rows draw the eye.
const RAG_ROW_CLASS: Record<RagStatus, string> = {
  green: 'hover:bg-black/2 dark:hover:bg-white/2',
  amber: 'bg-amber-50/60 dark:bg-amber-500/[0.06] hover:bg-amber-50 dark:hover:bg-amber-500/10',
  red:   'bg-red-50/60 dark:bg-red-500/[0.06] hover:bg-red-50 dark:hover:bg-red-500/10',
}

interface Client {
  phone_no: string
  name: string
  company_name: string
  email: string
  city: string
  lead_status: LeadStatus
  lead_sub_status: string
  poc: string | null
  sales_poc_name: string
  formulation_poc_name: string
  rag?: RagStatus
  days_in_status: number | null
  created_at: string
}

// "12 Mar 2026 (45 days)" — days counted from the date the client was created.
function leadSince(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000))
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${date} (${days} ${days === 1 ? 'day' : 'days'})`
}

interface PaginatedClients {
  count: number
  results: Client[]
}

const PAGE_SIZE = 50

export default function CRMClientList() {
  const searchId = useId()
  const statusFilterId = useId()
  const subStatusFilterId = useId()
  const pocFilterId = useId()
  const sortId = useId()
  const [clients, setClients] = useState<Client[]>([])
  const [count, setCount] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [subStatusFilter, setSubStatusFilter] = useState<string[]>([])
  const [pocFilter, setPocFilter] = useState('')
  const [sort, setSort] = useState('')
  const [users, setUsers] = useState<User[]>([])
  const [error, setError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    userService.list().then((res) => {
      setUsers(Array.isArray(res) ? res : (res as any).results ?? [])
    })
  }, [])

  const handleExport = async () => {
    setExporting(true)
    const params: Record<string, string> = {}
    if (search.trim()) params.q = search.trim()
    if (statusFilter) params.lead_status = statusFilter
    if (subStatusFilter.length) params.lead_sub_status = subStatusFilter.join(',')
    if (pocFilter) params.poc = pocFilter
    if (sort) params.sort = sort
    try {
      const res = await api.get('/clients/export/', { params, responseType: 'blob' })
      const url = URL.createObjectURL(res.data as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'clients.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      alert('Failed to export the clients.')
    } finally {
      setExporting(false)
    }
  }

  const fetchClients = (p = 1, overrides: { q?: string; status?: string; subStatus?: string[]; poc?: string; sort?: string } = {}) => {
    const q = overrides.q ?? search
    const status = overrides.status ?? statusFilter
    const subStatus = overrides.subStatus ?? subStatusFilter
    const poc = overrides.poc ?? pocFilter
    const order = overrides.sort ?? sort
    setLoading(true)
    const params: Record<string, string | number> = { page: p, page_size: PAGE_SIZE }
    if (q.trim()) params.q = q.trim()
    if (status) params.lead_status = status
    if (subStatus.length) params.lead_sub_status = subStatus.join(',')
    if (poc) params.poc = poc
    if (order) params.sort = order
    api.get<PaginatedClients>('/clients/', { params })
      .then((r) => {
        setClients(r.data.results)
        setCount(r.data.count)
        if (q.trim() || status || subStatus.length || poc) {
          const found = r.data.count
          setStatusMessage(found > 0 ? `${found} client${found !== 1 ? 's' : ''} found.` : 'No clients found.')
          setTimeout(() => setStatusMessage(''), 3000)
        }
      })
      .catch(() => setError('Failed to load clients.'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { fetchClients(page) }, [page])

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
    fetchClients(1)
  }

  const isFiltered = !!(search || statusFilter || subStatusFilter.length || pocFilter)
  const resetFilters = () => {
    setSearch(''); setStatusFilter(''); setSubStatusFilter([]); setPocFilter('')
    setPage(1)
    fetchClients(1, { q: '', status: '', subStatus: [], poc: '' })
  }

  return (
    <Layout title="Clients">
      <div className="space-y-6">
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{statusMessage}</div>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h1 className="text-2xl font-bold text-black dark:text-white">Clients</h1>
          <Link to="/crm/clients/new" className="btn-primary text-sm" aria-label="Add a new client">
            + Add Client
          </Link>
        </div>

        {/* Search */}
        <form onSubmit={handleSearch} role="search" aria-label="Search clients">
          <div className="flex gap-2">
            <label htmlFor={searchId} className="sr-only">Search by name, phone, or POC</label>
            <input
              id={searchId}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, phone, or POC…"
              className="flex-1 border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
            />
            <button type="submit" className="btn-primary text-sm px-4">Search</button>
            {search && (
              <button
                type="button"
                className="btn-secondary text-sm px-4"
                onClick={() => { setSearch(''); setPage(1); fetchClients(1, { q: '' }) }}
                aria-label="Clear search"
              >
                Clear
              </button>
            )}
          </div>
        </form>

        {/* Structured filters */}
        <div className="flex gap-2 flex-wrap items-end">
          <div>
            <label htmlFor={statusFilterId} className="block text-xs text-black/60 dark:text-slate-400 mb-1">Lead Status</label>
            <select
              id={statusFilterId}
              value={statusFilter}
              onChange={(e) => { const v = e.target.value; setStatusFilter(v); setSubStatusFilter([]); setPage(1); fetchClients(1, { status: v, subStatus: [] }) }}
              className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
            >
              <option value="">All statuses</option>
              {LEAD_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={subStatusFilterId} className="block text-xs text-black/60 dark:text-slate-400 mb-1">Sub-status</label>
            <SubStatusFilter
              id={subStatusFilterId}
              selected={subStatusFilter}
              onChange={(next) => { setSubStatusFilter(next); setPage(1); fetchClients(1, { subStatus: next }) }}
            />
          </div>
          <div>
            <label htmlFor={pocFilterId} className="block text-xs text-black/60 dark:text-slate-400 mb-1">POC</label>
            <select
              id={pocFilterId}
              value={pocFilter}
              onChange={(e) => { const v = e.target.value; setPocFilter(v); setPage(1); fetchClients(1, { poc: v }) }}
              className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
            >
              <option value="">All POCs</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={sortId} className="block text-xs text-black/60 dark:text-slate-400 mb-1">Sort by</label>
            <select
              id={sortId}
              value={sort}
              onChange={(e) => { const v = e.target.value; setSort(v); setPage(1); fetchClients(1, { sort: v }) }}
              className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
            >
              <option value="">Recently updated</option>
              <option value="name">Name</option>
              <option value="delay">Delay</option>
            </select>
          </div>
          <button type="button" onClick={handleExport} disabled={exporting} className="btn-primary text-sm px-3 py-2 disabled:opacity-50">
            {exporting ? 'Exporting…' : 'Export to Excel'}
          </button>
          {isFiltered && (
            <button type="button" onClick={resetFilters} className="btn-secondary text-sm px-3 py-2">Reset</button>
          )}
        </div>

        {error && (
          <div role="alert" className="text-red-600 dark:text-red-400 text-sm">{error}</div>
        )}

        {loading ? (
          <div role="status" aria-live="polite" aria-atomic="true" className="text-black/60 dark:text-slate-400 text-sm">
            Loading clients…
          </div>
        ) : clients.length === 0 ? (
          <p role="status" aria-live="polite" aria-atomic="true" className="text-black/60 dark:text-slate-400 text-sm">No clients found.</p>
        ) : (
          <TopScrollTable>
            <table className="w-full text-sm" aria-label="Client list">
              <thead>
                <tr className="bg-black/5 dark:bg-white/5 text-left">
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Name</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Company</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Lead Since</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Sales POC</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Formulation POC</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Lead Status</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/5">
                {clients.map((c) => (
                  <tr
                    key={c.phone_no}
                    className={c.rag ? RAG_ROW_CLASS[c.rag] : 'hover:bg-black/2 dark:hover:bg-white/2'}
                    title={c.rag ? RAG_LABEL[c.rag] : undefined}
                  >
                    <td className="px-4 py-3 font-medium">
                      <Link
                        to={`/crm/clients/${c.phone_no}`}
                        className="text-black dark:text-white hover:underline focus-visible:ring-2 focus-visible:ring-mustard rounded"
                      >
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-black/70 dark:text-slate-300">{c.company_name || '—'}</td>
                    <td className="px-4 py-3 text-black/70 dark:text-slate-300">{leadSince(c.created_at)}</td>
                    <td className="px-4 py-3 text-black/70 dark:text-slate-300">{c.sales_poc_name || '—'}</td>
                    <td className="px-4 py-3 text-black/70 dark:text-slate-300">{c.formulation_poc_name || '—'}</td>
                    <td className="px-4 py-3">
                      <LeadStatusBadge
                        client={c}
                        hideRag
                        onUpdated={(patch) => setClients((prev) => prev.map((x) => x.phone_no === c.phone_no ? { ...x, ...patch, days_in_status: 0 } : x))}
                      />
                      {c.days_in_status != null && (
                        <span className="ml-2 text-xs text-black/60 dark:text-slate-400 whitespace-nowrap">
                          {c.days_in_status} {c.days_in_status === 1 ? 'day' : 'days'}
                        </span>
                      )}
                      {c.rag && c.rag !== 'green' && (
                        <span className="sr-only">, {RAG_LABEL[c.rag]}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        to={`/crm/clients/${c.phone_no}`}
                        className="text-mustard hover:underline focus-visible:ring-2 focus-visible:ring-mustard rounded text-sm"
                        aria-label={`View details for ${c.name}`}
                      >
                        View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TopScrollTable>
        )}

        {count > PAGE_SIZE && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-black/60 dark:text-slate-400" role="status" aria-live="polite">
              Page {page} of {Math.ceil(count / PAGE_SIZE)} · {count} clients
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                className="px-3 py-1.5 rounded border border-black/15 dark:border-white/15 disabled:opacity-40 hover:bg-black/5 dark:hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-mustard"
              >
                ← Prev
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => p + 1)}
                disabled={page >= Math.ceil(count / PAGE_SIZE) || loading}
                className="px-3 py-1.5 rounded border border-black/15 dark:border-white/15 disabled:opacity-40 hover:bg-black/5 dark:hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-mustard"
              >
                Next →
              </button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  )
}
