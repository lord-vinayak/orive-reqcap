import { useEffect, useId, useRef, useState } from 'react'
import Layout from '@/components/Layout'
import DocumentsCell from '@/components/DocumentsCell'
import TopScrollTable from '../components/TopScrollTable'
import { useAuthStore } from '@/store/authStore'
import { sampleTrackerService, userService, clientService } from '@/services'
import { crmApi } from '@/services/crm'
import type { SampleTrackerUploadResult } from '@/services'
import type { SampleTrackerRecord } from '@/types'

const PAGE_SIZE = 50

type DraftRow = Partial<SampleTrackerRecord>

const BLANK_DRAFT: DraftRow = {
  date: null, client_name: '', product_type: '', product_details: '',
  sample_attempt_count: null, sample_approved: '', no_of_samples: null, feedback: '',
  sample_status: 'pending', manufacturer: '', formulation_poc: '',
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  shipped: 'Shipped',
  user_testing: 'User Testing',
}

type Pending = { file: File | null; image: File | null }
const NO_PENDING: Pending = { file: null, image: null }

// File picker for the add/edit row. A row cannot be saved until it has a document and an image.
function AttachPicker({ label, accept, existing, file, onPick, disabled }: {
  label: string
  accept?: string
  existing: number
  file: File | null
  onPick: (f: File | null) => void
  disabled: boolean
}) {
  const id = useId()
  const missing = existing === 0 && !file
  return (
    <div className="space-y-1 min-w-[140px]">
      <label htmlFor={id} className="text-xs font-semibold text-mustard-700 hover:underline cursor-pointer inline-block">
        {file ? `Change ${label.toLowerCase()}` : `Choose ${label.toLowerCase()}`}
      </label>
      <input
        id={id} type="file" accept={accept} className="sr-only" disabled={disabled}
        onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = '' }}
      />
      {file && <div className="text-xs text-black/70 dark:text-slate-300 truncate max-w-[140px]" title={file.name}>{file.name}</div>}
      {existing > 0 && !file && <div className="text-xs text-black/50 dark:text-slate-400">{existing} attached</div>}
      {missing && <div className="text-xs text-red-600 dark:text-red-400">Required</div>}
    </div>
  )
}

function fmtDate(d: string | null) {
  return d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

// ── Row editor — used for both the "add new" row and inline edit ────────────

function RowEditor({
  draft, setDraft, onSave, onCancel, saving, manufacturers, formulationPocs, clientNames,
  pending, setPending, fileCount, imageCount,
}: {
  draft: DraftRow
  setDraft: React.Dispatch<React.SetStateAction<DraftRow>>
  pending: Pending
  setPending: React.Dispatch<React.SetStateAction<Pending>>
  fileCount: number
  imageCount: number
  onSave: () => void
  onCancel: () => void
  saving: boolean
  manufacturers: string[]
  formulationPocs: string[]
  clientNames: string[]
}) {
  const clientListId = useId()
  // A row needs at least one document and one image: already attached, or picked now.
  const canSave = (fileCount > 0 || !!pending.file) && (imageCount > 0 || !!pending.image)
  const [products, setProducts] = useState<Awaited<ReturnType<typeof sampleTrackerService.clientProducts>>>([])

  const fillFrom = (p: { product_type: string; product_details: string }) =>
    setDraft((d) => ({ ...d, product_type: p.product_type, product_details: p.product_details }))

  // Look up the typed client's requirement products (waits for a pause in typing).
  useEffect(() => {
    let cancelled = false
    setProducts([])
    const name = draft.client_name?.trim()
    if (!name) return
    const timer = setTimeout(() => {
      sampleTrackerService.clientProducts(name).then((found) => {
        if (cancelled) return
        setProducts(found)
        // A single product fills an empty row by itself; typed text is never overwritten.
        if (found.length === 1) {
          setDraft((d) => (d.product_type || d.product_details
            ? d
            : { ...d, product_type: found[0].product_type, product_details: found[0].product_details }))
        }
      }).catch(() => {})
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [draft.client_name])

  const set = (field: keyof SampleTrackerRecord) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const isCount = field === 'sample_attempt_count' || field === 'no_of_samples'
    const v = isCount
      ? (e.target.value ? Math.max(0, Math.trunc(Number(e.target.value))) : null)
      : e.target.value
    setDraft({ ...draft, [field]: v })
  }
  const inputCls = 'w-full text-sm border border-black/20 dark:border-white/20 rounded px-2 py-1 bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard'

  return (
    <tr className="bg-mustard/5">
      <td className="px-2 py-2 text-black/40 dark:text-slate-500">—</td>
      <td className="px-2 py-2"><input aria-label="Date" type="date" className={inputCls} value={draft.date ?? ''} onChange={set('date')} /></td>
      <td className="px-2 py-2 min-w-[180px]">
        <input aria-label="Client name" list={clientListId} className={inputCls} value={draft.client_name ?? ''} onChange={set('client_name')} />
        <datalist id={clientListId}>
          {clientNames.map((name) => <option key={name} value={name} />)}
        </datalist>
        {products.length > 0 && (
          <select
            aria-label="Fill from requirement"
            className={`${inputCls} mt-1`}
            value=""
            onChange={(e) => { const p = products.find((x) => x.id === e.target.value); if (p) fillFrom(p) }}
          >
            <option value="">Fill from requirement…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        )}
      </td>
      <td className="px-2 py-2"><input aria-label="Product type" className={inputCls} value={draft.product_type ?? ''} onChange={set('product_type')} /></td>
      <td className="px-2 py-2"><textarea aria-label="Product details" rows={2} className={inputCls} value={draft.product_details ?? ''} onChange={set('product_details')} /></td>
      <td className="px-2 py-2"><input aria-label="Sample version no" type="number" min={0} className={inputCls} value={draft.sample_attempt_count ?? ''} onChange={set('sample_attempt_count')} /></td>
      <td className="px-2 py-2"><input aria-label="No of samples" type="number" min={0} step={1} className={inputCls} value={draft.no_of_samples ?? ''} onChange={set('no_of_samples')} /></td>
      <td className="px-2 py-2 text-xs text-black/50 dark:text-slate-400 align-top whitespace-nowrap">{draft.sample_batch_code || 'Assigned on save'}</td>
      <td className="px-2 py-2">
        <select aria-label="Sample approved" className={inputCls} value={draft.sample_approved ?? ''} onChange={set('sample_approved')}>
          <option value="">—</option>
          <option value="Yes">Yes</option>
          <option value="No">No</option>
          {/* Keep older free-text values selectable so editing a row does not lose them. */}
          {draft.sample_approved && !['Yes', 'No'].includes(draft.sample_approved) && (
            <option value={draft.sample_approved}>{draft.sample_approved}</option>
          )}
        </select>
      </td>
      <td className="px-2 py-2">
        <select aria-label="Sample status" className={inputCls} value={draft.sample_status ?? ''} onChange={set('sample_status')}>
          <option value="">—</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </td>
      <td className="px-2 py-2">
        <select aria-label="Manufacturer" className={inputCls} value={draft.manufacturer ?? ''} onChange={set('manufacturer')}>
          <option value="">—</option>
          {manufacturers.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
          {draft.manufacturer && !manufacturers.includes(draft.manufacturer) && (
            <option value={draft.manufacturer}>{draft.manufacturer}</option>
          )}
        </select>
      </td>
      <td className="px-2 py-2">
        <select aria-label="Formulation POC" className={inputCls} value={draft.formulation_poc ?? ''} onChange={set('formulation_poc')}>
          <option value="">—</option>
          {formulationPocs.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
          {draft.formulation_poc && !formulationPocs.includes(draft.formulation_poc) && (
            <option value={draft.formulation_poc}>{draft.formulation_poc}</option>
          )}
        </select>
      </td>
      <td className="px-2 py-2"><textarea aria-label="User feedback" rows={2} className={inputCls} value={draft.feedback ?? ''} onChange={set('feedback')} /></td>
      <td className="px-2 py-2 align-top">
        <AttachPicker label="Formula sheet (doc)" existing={fileCount} file={pending.file} disabled={saving}
          onPick={(f) => setPending((p) => ({ ...p, file: f }))} />
      </td>
      <td className="px-2 py-2 align-top">
        <AttachPicker label="Sample texture (image)" accept="image/*" existing={imageCount} file={pending.image} disabled={saving}
          onPick={(f) => setPending((p) => ({ ...p, image: f }))} />
      </td>
      <td className="px-2 py-2 whitespace-nowrap align-top">
        <button type="button" onClick={onSave} disabled={saving || !canSave} title={canSave ? undefined : 'Attach a formula sheet and a sample texture first'} className="text-xs font-semibold text-mustard-700 hover:underline disabled:opacity-50 mr-2">
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className="text-xs text-black/50 dark:text-slate-400 hover:underline">
          Cancel
        </button>
      </td>
    </tr>
  )
}

// ── Import section ───────────────────────────────────────────────────────────

function ImportSection({ onImported }: { onImported: () => void }) {
  const fileInputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [result, setResult] = useState<SampleTrackerUploadResult | null>(null)
  const [error, setError] = useState('')

  const handleUpload = async () => {
    if (!file) return
    setUploading(true)
    setResult(null)
    setError('')
    try {
      const res = await sampleTrackerService.bulkUpload(file)
      setResult(res)
      if (inputRef.current) inputRef.current.value = ''
      setFile(null)
      onImported()
    } catch (err: any) {
      setError(err.response?.data?.detail ?? 'Upload failed. Please try again.')
    } finally {
      setUploading(false)
    }
  }

  return (
    <details className="border border-black/10 dark:border-white/10 rounded-lg">
      <summary className="cursor-pointer px-4 py-3 font-medium text-sm text-black dark:text-white select-none">
        Import old sample tracker data from Excel
      </summary>
      <div className="px-4 pb-4 pt-1 space-y-3">
        <p className="text-sm text-black/60 dark:text-slate-300">
          All columns are optional.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor={fileInputId} className="block text-sm font-medium text-black dark:text-white mb-1">Select Excel file</label>
            <input
              id={fileInputId}
              ref={inputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setError('') }}
              className="block w-full text-sm text-black dark:text-white file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-sm file:font-medium file:bg-mustard file:text-black hover:file:bg-mustard/80 cursor-pointer"
            />
          </div>
          <button onClick={handleUpload} disabled={!file || uploading} className="btn-primary text-sm" aria-busy={uploading}>
            {uploading ? 'Importing…' : 'Import'}
          </button>
          <button onClick={() => sampleTrackerService.downloadTemplate()} className="btn-secondary text-sm">
            ↓ Download Template
          </button>
        </div>

        {error && <div role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</div>}

        {result && (
          <div className="text-sm space-y-1" aria-live="polite">
            <p className="text-green-700 dark:text-green-400">{result.created.length} row(s) imported.</p>
            {result.created.some((r) => r.warning) && (
              <div>
                <p className="text-amber-600 dark:text-amber-400 font-medium">Some rows had warnings:</p>
                <ul className="list-disc list-inside text-black/60 dark:text-slate-300">
                  {result.created.filter((r) => r.warning).map((r) => (
                    <li key={r.row}>Row {r.row} ({r.client_name}): {r.warning}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  )
}

// ── Filters ───────────────────────────────────────────────────────────────────

interface Filters { formulation_poc: string; sample_approved: string; sample_status: string; date_from: string; date_to: string }
const NO_FILTERS: Filters = { formulation_poc: '', sample_approved: '', sample_status: '', date_from: '', date_to: '' }
const activeFilters = (f: Filters): Record<string, string> =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v))

// ── Main page ─────────────────────────────────────────────────────────────────

export default function SampleTracker() {
  const searchId = useId()
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'admin'

  const [rows, setRows] = useState<SampleTrackerRecord[]>([])
  const [count, setCount] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [error, setError] = useState('')

  const [adding, setAdding] = useState(false)
  const [addDraft, setAddDraft] = useState<DraftRow>(BLANK_DRAFT)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<DraftRow>({})
  const [addPending, setAddPending] = useState<Pending>(NO_PENDING)
  const [editPending, setEditPending] = useState<Pending>(NO_PENDING)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [manufacturers, setManufacturers] = useState<string[]>([])

  const [formulationPocs, setFormulationPocs] = useState<string[]>([])

  const [clientNames, setClientNames] = useState<string[]>([])

  useEffect(() => {
    clientService.list({ page_size: 500 })
      .then((data) => {
        const clients = Array.isArray(data) ? data : data.results
        setClientNames([...new Set(clients.map((c) => c.name))])
      })
      .catch(() => setError('Failed to load the client list.'))
  }, [])

  // Same list as the Formulation POC dropdown on the new-project screen.
  useEffect(() => {
    userService.list()
      .then((data) => {
        const users = Array.isArray(data) ? data : (data as any).results ?? []
        setFormulationPocs([...new Set<string>(
          users.filter((u: any) => u.role === 'poc_formulation' && u.is_active).map((u: any) => u.name),
        )])
      })
      .catch(() => setError('Failed to load the formulation POC list.'))
  }, [])

  // Read from CRM master data on each visit, so new manufacturers appear here.
  useEffect(() => {
    crmApi.manufacturerDropdown()
      .then((res) => setManufacturers([...new Set(res.data.map((m) => m.company_name))]))
      .catch(() => setError('Failed to load the manufacturer list.'))
  }, [])

  const fetchRows = (q = search, p = page, quiet = false, f: Filters = filters) => {
    if (!quiet) setLoading(true)
    sampleTrackerService.list({ ...(q ? { q } : {}), ...activeFilters(f), page: p, page_size: PAGE_SIZE })
      .then((data) => {
        if (Array.isArray(data)) {
          setRows(data); setCount(data.length)
        } else {
          setRows(data.results); setCount(data.count)
        }
      })
      .catch(() => setError('Failed to load sample tracker records.'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { fetchRows(search, page) }, [page])

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
    fetchRows(search.trim(), 1)
  }

  const handleExport = async () => {
    setError('')
    setExporting(true)
    try {
      await sampleTrackerService.exportExcel(search.trim(), activeFilters(filters))
    } catch {
      setError('Failed to export the sample tracker.')
    } finally {
      setExporting(false)
    }
  }

  const handleAddSave = async () => {
    setError('')
    if (!addPending.file || !addPending.image) {
      setError('Attach a formula sheet and a sample texture to save this row.')
      return
    }
    setSaving(true)
    let created: SampleTrackerRecord
    try {
      created = await sampleTrackerService.create(addDraft)
    } catch (err: any) {
      setError(err.response?.data?.detail ?? 'Could not save row.')
      setSaving(false)
      return
    }
    try {
      await sampleTrackerService.uploadFile(created.id, addPending.file, 'file')
      await sampleTrackerService.uploadFile(created.id, addPending.image, 'image')
    } catch (err: any) {
      const reason = err.response?.data?.detail ?? 'Upload failed.'
      // A row must not exist without both attachments, so take it back out.
      try {
        await sampleTrackerService.remove(created.id)
        setError(`${reason} The row was not saved; fix the problem and press Save again.`)
      } catch {
        setAdding(false)
        setError(`${reason} The row was saved without its attachments; use Edit on it to attach them.`)
        fetchRows()
      }
      setSaving(false)
      return
    }
    setAdding(false)
    setAddDraft(BLANK_DRAFT)
    setAddPending(NO_PENDING)
    setSaving(false)
    fetchRows()
  }

  const startEdit = (row: SampleTrackerRecord) => {
    setEditingId(row.id)
    setEditDraft({ ...row })
    setEditPending(NO_PENDING)
  }

  const handleEditSave = async () => {
    if (!editingId) return
    const current = rows.find((r) => r.id === editingId)
    if (!current) return
    setError('')
    if ((current.file_count === 0 && !editPending.file) || (current.image_count === 0 && !editPending.image)) {
      setError('Attach a formula sheet and a sample texture to save this row.')
      return
    }
    setSaving(true)
    try {
      await sampleTrackerService.update(editingId, editDraft)
    } catch (err: any) {
      setError(err.response?.data?.detail ?? 'Could not save row.')
      setSaving(false)
      return
    }
    try {
      if (editPending.file) await sampleTrackerService.uploadFile(editingId, editPending.file, 'file')
      if (editPending.image) await sampleTrackerService.uploadFile(editingId, editPending.image, 'image')
    } catch (err: any) {
      setError(`${err.response?.data?.detail ?? 'Upload failed.'} The row details were saved; attach the files again and press Save.`)
      fetchRows(search, page, true)
      setSaving(false)
      return
    }
    setEditingId(null)
    setEditPending(NO_PENDING)
    setSaving(false)
    fetchRows(search, page, true)
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm('Delete this sample tracker record? This cannot be undone.')) return
    try {
      await sampleTrackerService.remove(id)
      setRows((prev) => prev.filter((r) => r.id !== id))
      setCount((c) => c - 1)
    } catch {
      setError('Could not delete row.')
    }
  }

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE))
  const headers = [
    'Sr No.', 'Date', 'Client Name', 'Product Type', 'Product Details',
    'Sample Version No.', 'No of Samples', 'Sample Batch Code', 'Sample Approved', 'Sample Status', 'Manufacturer', 'Formulation POC', 'User Feedback', 'Formula Sheet (doc)', 'Sample Texture (image)', 'Actions',
  ]

  return (
    <Layout title="Sample Tracker">
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h1 className="text-2xl font-bold text-black dark:text-white">Sample Tracker</h1>
          <div className="flex gap-2">
            <button type="button" onClick={handleExport} disabled={exporting} className="btn-primary text-sm disabled:opacity-50">
              {exporting ? 'Exporting…' : 'Export to Excel'}
            </button>
            <button
              type="button"
              onClick={() => { setAdding(true); setAddDraft(BLANK_DRAFT); setAddPending(NO_PENDING) }}
              className="btn-primary text-sm"
              disabled={adding}
            >
              + Add Sample
            </button>
          </div>
        </div>

        <ImportSection onImported={() => fetchRows()} />

        <form onSubmit={handleSearch} role="search" aria-label="Search sample tracker records">
          <div className="flex gap-2">
            <label htmlFor={searchId} className="sr-only">Search by client, product type, or product details</label>
            <input
              id={searchId}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by client, product type, or product details…"
              className="flex-1 border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
            />
            <button type="submit" className="btn-primary text-sm px-4">Search</button>
            {search && (
              <button type="button" className="btn-secondary text-sm px-4" onClick={() => { setSearch(''); fetchRows('', 1); setPage(1) }}>
                Clear
              </button>
            )}
          </div>
        </form>

        {/* Filters — every change applies straight away */}
        <div role="group" aria-label="Filter sample tracker" className="flex gap-2 flex-wrap items-end">
          {([
            ['formulation_poc', 'Agent (Formulation POC)', formulationPocs.map((n) => [n, n])],
            ['sample_approved', 'Sample approved', [['Yes', 'Yes'], ['No', 'No']]],
            ['sample_status', 'Sample status', Object.entries(STATUS_LABEL)],
          ] as [keyof Filters, string, string[][]][]).map(([key, label, options]) => (
            <div key={key}>
              <label className="block text-xs text-black/60 dark:text-slate-400 mb-1">{label}</label>
              <select
                value={filters[key]}
                onChange={(e) => { const next = { ...filters, [key]: e.target.value }; setFilters(next); setPage(1); fetchRows(search, 1, false, next) }}
                className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
              >
                <option value="">All</option>
                {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </select>
            </div>
          ))}
          {([['date_from', 'Date from'], ['date_to', 'Date to']] as [keyof Filters, string][]).map(([key, label]) => (
            <div key={key}>
              <label className="block text-xs text-black/60 dark:text-slate-400 mb-1">{label}</label>
              <input
                type="date"
                value={filters[key]}
                onChange={(e) => { const next = { ...filters, [key]: e.target.value }; setFilters(next); setPage(1); fetchRows(search, 1, false, next) }}
                className="border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
              />
            </div>
          ))}
          {Object.values(filters).some(Boolean) && (
            <button type="button" className="btn-secondary text-sm px-3 py-2" onClick={() => { setFilters(NO_FILTERS); setPage(1); fetchRows(search, 1, false, NO_FILTERS) }}>
              Reset filters
            </button>
          )}
        </div>

        {error && <div role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</div>}

        {loading ? (
          <div role="status" aria-live="polite" className="text-sm text-black/60 dark:text-slate-400">Loading…</div>
        ) : (
          <TopScrollTable bodyClassName="max-h-[75vh]">
            <table className="w-full text-sm" aria-label="Sample tracker">
              <thead>
                <tr className="bg-black/5 dark:bg-white/5 text-left">
                  {headers.map((h) => (
                    <th key={h} scope="col" className="sticky top-0 z-[1] bg-[#f2f2f2] dark:bg-slate-800 px-3 py-2 font-semibold text-black dark:text-white whitespace-nowrap">
                      {h}
                      {(h === 'Formula Sheet (doc)' || h === 'Sample Texture (image)') && (
                        <>
                          <span aria-hidden="true"> *</span>
                          <span className="sr-only"> (required)</span>
                        </>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/5">
                {adding && (
                  <RowEditor clientNames={clientNames} manufacturers={manufacturers} formulationPocs={formulationPocs} draft={addDraft} setDraft={setAddDraft} pending={addPending} setPending={setAddPending} fileCount={0} imageCount={0} onSave={handleAddSave} onCancel={() => setAdding(false)} saving={saving} />
                )}
                {rows.length === 0 && !adding ? (
                  <tr><td colSpan={headers.length} className="px-3 py-6 text-center text-black/50 dark:text-slate-400">No sample tracker records found.</td></tr>
                ) : (
                  rows.map((r, i) =>
                    editingId === r.id ? (
                      <RowEditor key={r.id} clientNames={clientNames} manufacturers={manufacturers} formulationPocs={formulationPocs} draft={editDraft} setDraft={setEditDraft} pending={editPending} setPending={setEditPending} fileCount={r.file_count} imageCount={r.image_count} onSave={handleEditSave} onCancel={() => setEditingId(null)} saving={saving} />
                    ) : (
                      <tr key={r.id} className="hover:bg-black/2 dark:hover:bg-white/2">
                        <td className="px-3 py-2 text-black/50 dark:text-slate-400 tabular-nums align-top">{r.serial}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top whitespace-nowrap">{fmtDate(r.date)}</td>
                        <td className="px-3 py-2 font-medium text-black dark:text-white align-top">{r.resample_of && rows[i - 1] && (rows[i - 1].id === r.resample_of || rows[i - 1].resample_of === r.resample_of)
                            ? <span className="text-xs font-normal text-black/50 dark:text-slate-400">Resample</span>
                            : r.client_name || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top">{r.product_type || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top whitespace-pre-wrap">{r.product_details || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top tabular-nums">{r.sample_attempt_count ?? '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top tabular-nums">{r.no_of_samples ?? '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top">{r.sample_batch_code || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top">{r.sample_approved || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top whitespace-nowrap">{STATUS_LABEL[r.sample_status] ?? '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top">{r.manufacturer || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top">{r.formulation_poc || '—'}</td>
                        <td className="px-3 py-2 text-black/70 dark:text-slate-300 align-top whitespace-pre-wrap">{r.feedback || '—'}</td>
                        <td className="px-3 py-2 align-top">
                          <DocumentsCell
                            label="Formula sheet"
                            entityId={r.id}
                            isAdmin={isAdmin}
                            listFiles={(id) => sampleTrackerService.listFiles(id, 'file')}
                            uploadFile={(id, f) => sampleTrackerService.uploadFile(id, f, 'file')}
                            deleteFile={sampleTrackerService.deleteFile}
                            downloadFile={sampleTrackerService.downloadFile}
                            onChanged={() => fetchRows(search, page, true)}
                          />
                        </td>
                        <td className="px-3 py-2 align-top">
                          <DocumentsCell
                            label="Sample texture"
                            accept="image/*"
                            entityId={r.id}
                            isAdmin={isAdmin}
                            listFiles={(id) => sampleTrackerService.listFiles(id, 'image')}
                            uploadFile={(id, f) => sampleTrackerService.uploadFile(id, f, 'image')}
                            deleteFile={sampleTrackerService.deleteFile}
                            downloadFile={sampleTrackerService.downloadFile}
                            onChanged={() => fetchRows(search, page, true)}
                          />
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap align-top">
                          <button type="button" onClick={() => startEdit(r)} className="text-xs font-semibold text-mustard-700 hover:underline mr-3">
                            Edit
                          </button>
                          {isAdmin && (
                            <button type="button" onClick={() => handleDelete(r.id)} className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline">
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  )
                )}
              </tbody>
            </table>
          </TopScrollTable>
        )}

        {count > PAGE_SIZE && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-black/60 dark:text-slate-400" role="status" aria-live="polite">
              Page {page} of {totalPages} · {count} sample tracker records
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}
                className="px-3 py-1.5 rounded border border-black/15 dark:border-white/15 disabled:opacity-40 hover:bg-black/5 dark:hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-mustard">
                ← Prev
              </button>
              <button type="button" onClick={() => setPage((p) => p + 1)} disabled={page >= totalPages || loading}
                className="px-3 py-1.5 rounded border border-black/15 dark:border-white/15 disabled:opacity-40 hover:bg-black/5 dark:hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-mustard">
                Next →
              </button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  )
}
