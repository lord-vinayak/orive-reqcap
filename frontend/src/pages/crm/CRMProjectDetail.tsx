import TopScrollTable from '@/components/TopScrollTable'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Layout from '@/components/Layout'
import { crmApi } from '@/services/crm'
import { useAuthStore } from '@/store/authStore'
import type { CRMProject, ProjectNote, StageStatusResponse, StageStatusItem, ProjectPayment, InternalTeamMember, TaskItem, Invoice, BillingInfo, SampleProduct } from '@/types/crm'
import { INVOICE_TYPE_LABELS } from '@/types/crm'
import { GenerateInvoiceModal } from '@/components/crm/GenerateInvoiceModal'
import { BillingInfoModal } from '@/components/crm/BillingInfoModal'
import { ProgressBar } from '@/components/crm/ProgressBar'
import { MilestoneTable } from '@/components/crm/MilestoneTable'
import { VendorSidePanel } from '@/components/crm/VendorSidePanel'
import { PaymentSidePanel } from '@/components/crm/PaymentSidePanel'
import { SamplePhaseView } from '@/components/crm/SamplePhaseView'
import { OrderPhaseView } from '@/components/crm/OrderPhaseView'
import { useTaskSocket } from '@/hooks/useTaskSocket'
import { LeadStatusBadge } from '@/components/LeadStatusBadge'
import { SendEmailModal } from '@/components/crm/SendEmailModal'
import { SampleProductPicker } from '@/components/crm/SampleProductPicker'
import { ProjectTimeline } from '@/components/crm/ProjectTimeline'
import { EmailHistoryPanel } from '@/components/crm/EmailHistoryPanel'
import { getPipelineLeadStatus, PIPELINE_LEAD_STATUS_LABEL } from '@/constants/clientStatus'
import type { LeadStatus } from '@/constants/clientStatus'

// Any stage can be completed in any order — just flip is_complete on the
// target stage, wherever it appears. No lock chain to recompute.
function patchStageIn(stages: StageStatusItem[], key: string, complete: boolean): StageStatusItem[] {
  return stages.map((s) => (s.key === key ? { ...s, is_complete: complete } : s))
}

function patchStage(status: StageStatusResponse, key: string, complete: boolean): StageStatusResponse {
  const sp = status.sample_phase
  const preLoop = patchStageIn(sp.pre_loop, key, complete)
  const loopCycles = sp.loop_cycles.map((lc) => ({ ...lc, stages: patchStageIn(lc.stages, key, complete) }))
  const postApproval = patchStageIn(sp.post_approval, key, complete)

  const sections = status.order_phase.sections.map((sec) => {
    const stages = patchStageIn(sec.stages, key, complete)
    const is_section_complete = stages.every((s) => s.is_complete)
    return { ...sec, stages, is_section_complete }
  })

  return {
    ...status,
    sample_phase: { ...sp, pre_loop: preLoop, loop_cycles: loopCycles, post_approval: postApproval },
    order_phase: { ...status.order_phase, sections },
  }
}

export default function CRMProjectDetail() {
  const { id } = useParams<{ id: string }>()
  const [project, setProject] = useState<CRMProject | null>(null)
  const [stageStatus, setStageStatus] = useState<StageStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activePhase, setActivePhase] = useState<'sample' | 'order'>('sample')
  const [activeStageKey, setActiveStageKey] = useState<string | null>(null)
  const [showTimeline, setShowTimeline] = useState(false)
  const [notesView, setNotesView] = useState<'stage' | 'all'>('stage')
  const [filesView, setFilesView] = useState<'stage' | 'all'>('stage')
  const [vendorPanelOpen, setVendorPanelOpen] = useState(false)
  const [paymentPanelOpen, setPaymentPanelOpen] = useState(false)
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false)
  const [billingInfo, setBillingInfo] = useState<BillingInfo | null>(null)
  const [billingInfoLoaded, setBillingInfoLoaded] = useState(false)
  const [billingInfoModalOpen, setBillingInfoModalOpen] = useState(false)
  const [pendingInvoiceAfterBilling, setPendingInvoiceAfterBilling] = useState(false)
  const [payments, setPayments] = useState<ProjectPayment[]>([])
  const [actionSaving, setActionSaving] = useState(false)
  const [teamMembers, setTeamMembers] = useState<InternalTeamMember[]>([])
  const [uploadError, setUploadError] = useState('')
  const [emailModalOpen, setEmailModalOpen] = useState(false)
  const [emailHistoryOpen, setEmailHistoryOpen] = useState(false)
  const [sampleChoices, setSampleChoices] = useState<SampleProduct[] | null>(null)
  const checkingSample = useRef(false)
  const pendingStages = useRef(0)
  const [savingStageKeys, setSavingStageKeys] = useState<Set<string>>(new Set())
  const phaseInitialized = useRef(false)

  const fetchProject = () => {
    if (!id) return
    return crmApi.getProject(id)
      .then((r) => setProject(r.data))
      .catch(() => setError('Failed to load project.'))
  }

  const fetchStageStatus = () => {
    if (!id) return
    return crmApi.getStageStatus(id)
      .then((r) => {
        setStageStatus(r.data)
        // Only snap the tab to the project's phase on first load — now that any
        // stage in either phase can be completed anytime, re-syncing on every
        // refetch would yank the user to the Order tab mid-edit as soon as the
        // project auto-flips to phase='order'.
        if (!phaseInitialized.current) {
          phaseInitialized.current = true
          setActivePhase(r.data.phase)
        }
      })
  }

  const fetchPayments = () => {
    if (!id) return
    crmApi.listProjectPayments(id).then((r) => {
      const data = Array.isArray(r.data) ? r.data : (r.data as any).results ?? []
      setPayments(data)
    })
  }

  const fetchBillingInfo = () => {
    if (!id) return
    crmApi.getBillingInfo(id).then((r) => {
      setBillingInfo(r.data.results[0] ?? null)
      setBillingInfoLoaded(true)
    })
  }

  useEffect(() => {
    if (!id) return
    phaseInitialized.current = false
    Promise.all([fetchProject(), fetchStageStatus(), fetchPayments()])
      .finally(() => setLoading(false))
    fetchBillingInfo()
    crmApi.allTeamMembers().then((r) => {
      const arr = Array.isArray(r.data) ? r.data : (r.data as any).results ?? []
      setTeamMembers(arr)
    })
  }, [id])

  const handleAddInvoiceClick = () => {
    if (billingInfo) { setInvoiceModalOpen(true); return }
    setPendingInvoiceAfterBilling(true)
    setBillingInfoModalOpen(true)
  }

  const handleBillingInfoSaved = (info: BillingInfo) => {
    setBillingInfo(info)
    setBillingInfoModalOpen(false)
    if (pendingInvoiceAfterBilling) {
      setPendingInvoiceAfterBilling(false)
      setInvoiceModalOpen(true)
    }
  }

  // WS: when a task is assigned/updated by anyone, refresh stage status.
  // Skip if stage saves are in-flight — they already reconcile on completion.
  useTaskSocket((_task: TaskItem) => {
    if (pendingStages.current === 0) fetchStageStatus()
  })

  const refresh = async () => {
    await Promise.all([fetchProject(), fetchStageStatus()])
  }

  // ── Stage action handlers ──────────────────────────────────────────────────

  // Booking a sample with several requirement products asks which ones to track first.
  const handleCompleteStage = async (key: string, complete: boolean) => {
    if (!id) return
    if (key !== 'sample_booked' || !complete) return saveStage(key, complete)
    if (checkingSample.current) return
    checkingSample.current = true
    try {
      const { data } = await crmApi.sampleProducts(id)
      if (data.length > 1) setSampleChoices(data)
      else await saveStage(key, complete)
    } catch {
      window.alert('Could not load the requirement products. Sample Booked was not ticked.')
    } finally {
      checkingSample.current = false
    }
  }

  const saveStage = async (key: string, complete: boolean, productIds?: string[]) => {
    if (!id) return
    if (savingStageKeys.has(key)) return // this stage's own request is already in flight
    // Functional form: concurrent calls chain on latest state, not stale closure
    setStageStatus((prev) => prev ? patchStage(prev, key, complete) : prev)
    pendingStages.current++
    setSavingStageKeys((prev) => new Set(prev).add(key))
    try {
      await crmApi.completeStage(id, key, complete, productIds)
    } catch {
      // reconcile fetch below will revert to server truth on error
    } finally {
      pendingStages.current--
      setSavingStageKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      // Single authoritative fetch once all concurrent ticks have settled
      if (pendingStages.current === 0) fetchStageStatus()
    }
  }

  const handleCompleteSection = async (sectionKey: string) => {
    if (!id) return
    setActionSaving(true)
    try {
      const res = await crmApi.completeSectionStages(id, sectionKey)
      setStageStatus(res.data)
    } finally {
      setActionSaving(false)
    }
  }

  const handleApproveSample = async (approved: boolean | 'other', reason?: string, sampleIds?: string[], sampleFeedback?: Record<string, string>) => {
    if (!id) return
    setActionSaving(true)
    try {
      const res = await crmApi.approveSample(id, approved, reason, sampleIds, sampleFeedback)
      setStageStatus(res.data)
      await fetchProject()
    } finally {
      setActionSaving(false)
    }
  }

  const handleSetOrderGate = async (data: { order_booking_steps: Record<string, boolean>; order_booked: boolean }) => {
    if (!id) return
    setActionSaving(true)
    try {
      const res = await crmApi.setOrderGate(id, data)
      setStageStatus(res.data)
      if (data.order_booked) setActivePhase('order')
      await fetchProject()
    } finally {
      setActionSaving(false)
    }
  }

  const handleResetBatch = async () => {
    if (!id) return
    setActionSaving(true)
    try {
      const res = await crmApi.resetBatch(id)
      setStageStatus(res.data)
      await fetchProject()
    } finally {
      setActionSaving(false)
    }
  }

  const handleAssignStage = async (stageKey: string, memberId: string, comment?: string) => {
    if (!id) return
    await crmApi.assignStage(id, stageKey, memberId, comment ? { comment } : undefined)
    await fetchStageStatus()
  }

  const handleUploadStageFile = async (stageKey: string, file: File) => {
    if (!id) return
    setUploadError('')
    try {
      await crmApi.uploadStageFile(id, stageKey, file)
      await refresh()
    } catch (err: unknown) {
      const detail = (err as any)?.response?.data?.detail
      setUploadError(detail || 'File upload failed. Check server logs for details.')
    }
  }

  // ── Loading / error states ──────────────────────────────────────────────────

  if (loading) {
    return (
      <Layout title="Project">
        <div role="status" aria-live="polite" className="text-black/60 dark:text-slate-300 text-sm">
          Loading project…
        </div>
      </Layout>
    )
  }

  if (error || !project) {
    return (
      <Layout title="Project">
        <div role="alert" className="text-red-600 dark:text-red-400 text-sm">
          {error || 'Project not found.'}
        </div>
      </Layout>
    )
  }

  const delayedCount = project.delayed_count
  const atRiskCount = project.at_risk_count
  const progress = stageStatus?.progress

  // Notes filtered for the active stage key (shown in the right sidebar area)
  const activeStageNotes = activeStageKey
    ? project.notes.filter((n) => n.stage_key === activeStageKey)
    : []
  const allNotes = [...project.notes].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )
  const allFiles = [...project.files].sort(
    (a, b) => new Date(a.uploaded_at).getTime() - new Date(b.uploaded_at).getTime()
  )

  return (
    <Layout title={project.project_no}>
      <div className="space-y-6">

        {/* ── Header ── */}
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <h1 className="text-2xl font-bold text-black dark:text-white">{project.project_no}</h1>
            <p className="text-sm text-black/60 dark:text-slate-300 mt-0.5">
              <Link to={`/crm/clients/${project.client}`} className="hover:underline text-mustard">
                {project.client_name}
              </Link>
              {project.client_company && ` · ${project.client_company}`}
            </p>
            <div className="mt-1.5">
              <LeadStatusBadge
                client={{ phone_no: project.client_phone, lead_status: project.client_lead_status as LeadStatus, lead_sub_status: project.client_lead_sub_status }}
                onUpdated={(patch) => setProject((prev) => prev ? { ...prev, client_lead_status: patch.lead_status, client_lead_sub_status: patch.lead_sub_status } : prev)}
              />
            </div>
          </div>
          <div className="text-sm text-black/60 dark:text-slate-300 text-right shrink-0">
            <div>
              Project stage:{' '}
              <span className="font-medium">
                {PIPELINE_LEAD_STATUS_LABEL[getPipelineLeadStatus(project.client_lead_status)]}
              </span>
            </div>
            <div className="mt-0.5">Started: {new Date(project.start_date).toLocaleDateString('en-IN')}</div>
          </div>
        </div>

        {/* ── Header actions ── */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setEmailModalOpen(true)}
            className="btn-secondary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
            </svg>
            Send Email
          </button>
          <button
            type="button"
            onClick={() => setEmailHistoryOpen(true)}
            className="btn-secondary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            Email History
          </button>

          <span className="w-px h-6 bg-black/10 dark:bg-white/10" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setPaymentPanelOpen(true)}
            className="btn-secondary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18.75a60.07 60.07 0 0115.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 013 6h-.75m0 0v-.375c0-.621.504-1.125 1.125-1.125H20.25M2.25 6v9m18-10.5v.75c0 .414.336.75.75.75h.75m-1.5-1.5h.375c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125h-.375m1.5-1.5H21a.75.75 0 00-.75.75v.75m0 0H3.75m0 0h-.375a1.125 1.125 0 01-1.125-1.125V15m1.5 1.5v-.75A.75.75 0 003 15h-.75M15 10.5a3 3 0 11-6 0 3 3 0 016 0zm3 0h.008v.008H18V10.5zm-12 0h.008v.008H6V10.5z" />
            </svg>
            Payments
          </button>
          <button
            type="button"
            onClick={() => setVendorPanelOpen(true)}
            className="btn-secondary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z" />
            </svg>
            Vendors
          </button>

          <span className="w-px h-6 bg-black/10 dark:bg-white/10" aria-hidden="true" />

          <button
            type="button"
            onClick={() => { setPendingInvoiceAfterBilling(false); setBillingInfoModalOpen(true) }}
            className="btn-secondary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
            disabled={!billingInfoLoaded}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.216.456a1.125 1.125 0 01-1.37-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138-.75-.43-.99l-1.004-.828a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.213-1.281z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            {billingInfo ? 'Edit Billing Info' : 'Billing Info'}
          </button>
          <button
            type="button"
            onClick={handleAddInvoiceClick}
            className="btn-primary text-sm flex items-center gap-1.5"
            aria-haspopup="dialog"
            disabled={!billingInfoLoaded}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
            </svg>
            Add Invoice
          </button>
        </div>

        {/* ── Red flags ── */}
        {(delayedCount > 0 || atRiskCount > 0) && (
          <section aria-labelledby="flags-heading" className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <h2 id="flags-heading" className="font-semibold text-red-700 dark:text-red-300 mb-2 flex items-center gap-2">
              <span aria-hidden="true">🚩</span> Flags
            </h2>
            <ul className="space-y-1 text-sm">
              {delayedCount > 0 && (
                <li className="text-red-700 dark:text-red-300">
                  {delayedCount} milestone{delayedCount > 1 ? 's' : ''} delayed
                </li>
              )}
              {atRiskCount > 0 && (
                <li className="text-amber-700 dark:text-amber-300">
                  {atRiskCount} milestone{atRiskCount > 1 ? 's' : ''} at risk (within 2 days)
                </li>
              )}
            </ul>
          </section>
        )}

        {/* ── Upload error ── */}
        {uploadError && (
          <div role="alert" className="flex items-start gap-3 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-700 dark:text-red-300">
            <span className="shrink-0">⚠️</span>
            <span className="flex-1">{uploadError}</span>
            <button
              type="button"
              onClick={() => setUploadError('')}
              aria-label="Dismiss error"
              className="shrink-0 text-red-400 hover:text-red-600 dark:hover:text-red-200"
            >
              ✕
            </button>
          </div>
        )}

        {/* ── Progress bars ── */}
        {progress && (
          <section aria-labelledby="progress-heading" className="space-y-2">
            <h2 id="progress-heading" className="sr-only">Project progress</h2>
            <ProgressBar
              value={progress.overall_pct}
              label={`Overall Progress — ${progress.overall_pct}%`}
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs text-black/50 dark:text-slate-300 mb-1">
                  Sample Phase ({progress.sample_done}/{progress.sample_total})
                </p>
                <ProgressBar
                  value={Math.round((progress.sample_done / progress.sample_total) * 100)}
                  size="sm"
                />
              </div>
              <div>
                <p className="text-xs text-black/50 dark:text-slate-300 mb-1">
                  Order Phase ({progress.order_done}/{progress.order_total})
                </p>
                <ProgressBar
                  value={Math.round((progress.order_done / progress.order_total) * 100)}
                  size="sm"
                />
              </div>
            </div>
          </section>
        )}

        {/* ── Phase tabs ── */}
        {stageStatus && (
          <nav aria-label="Project phase" role="tablist" className="flex border-b border-black/10 dark:border-white/10">
            {(['sample', 'order'] as const).map((phase) => (
              <button
                key={phase}
                id={`phase-tab-${phase}`}
                role="tab"
                aria-selected={!showTimeline && activePhase === phase}
                aria-controls={`phase-panel-${phase}`}
                onClick={() => { setShowTimeline(false); setActivePhase(phase) }}
                className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors focus-visible:ring-2 focus-visible:ring-mustard ${
                  !showTimeline && activePhase === phase
                    ? 'border-mustard text-mustard'
                    : 'border-transparent text-black/60 dark:text-slate-300 hover:text-black dark:hover:text-white hover:border-black/20'
                }`}
              >
                {phase === 'sample' ? 'Sample Phase' : 'Order Phase'}
              </button>
            ))}
            <button
              role="tab"
              aria-selected={showTimeline}
              aria-controls={`phase-panel-${activePhase}`}
              onClick={() => setShowTimeline(true)}
              className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors focus-visible:ring-2 focus-visible:ring-mustard ${
                showTimeline
                  ? 'border-mustard text-mustard'
                  : 'border-transparent text-black/60 dark:text-slate-300 hover:text-black dark:hover:text-white hover:border-black/20'
              }`}
            >
              Timeline
            </button>
          </nav>
        )}

        {/* ── Main content grid ── */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Left: Phase view */}
          <div
            className="lg:col-span-2"
            role="tabpanel"
            id={`phase-panel-${activePhase}`}
            aria-labelledby={`phase-tab-${activePhase}`}
            tabIndex={0}
          >
            {showTimeline && <ProjectTimeline projectId={project.id} />}
            {!showTimeline && stageStatus && activePhase === 'sample' && (
              <SamplePhaseView
                stageStatus={stageStatus}
                projectId={project.id}
                activeStageKey={activeStageKey}
                setActiveStageKey={setActiveStageKey}
                onCompleteStage={handleCompleteStage}
                onApproveSample={handleApproveSample}
                loadResampleSamples={() => crmApi.resampleSamples(id!).then((r) => r.data)}
                onSetOrderGate={handleSetOrderGate}
                saving={actionSaving}
                savingStageKeys={savingStageKeys}
                teamMembers={teamMembers}
                onAssign={handleAssignStage}
                onUpload={handleUploadStageFile}
                files={project.files}
              />
            )}
            {!showTimeline && stageStatus && activePhase === 'order' && (
              <OrderPhaseView
                stageStatus={stageStatus}
                activeStageKey={activeStageKey}
                setActiveStageKey={setActiveStageKey}
                onCompleteStage={handleCompleteStage}
                onCompleteSection={handleCompleteSection}
                onResetBatch={handleResetBatch}
                saving={actionSaving}
                savingStageKeys={savingStageKeys}
                teamMembers={teamMembers}
                onAssign={handleAssignStage}
                onUpload={handleUploadStageFile}
              />
            )}
          </div>

          {/* Right: Project info + notes/files for active stage */}
          <div className="space-y-4">
            <ProjectInfoPanel project={project} onRefresh={fetchProject} />

            {project.milestones.length > 0 && (
              <MilestoneTable milestones={project.milestones} projectId={project.id} onRefresh={fetchProject} />
            )}

            {/* Active stage notes + files panel */}
            {activeStageKey && (
              <ActiveStagePanel
                stageKey={activeStageKey}
                projectId={project.id}
                notes={activeStageNotes}
                files={project.files.filter((f) => f.stage_key === activeStageKey)}
                onRefresh={refresh}
              />
            )}
          </div>
        </div>

        {/* ── Consolidated Notes ── */}
        <section aria-labelledby="notes-heading">
          <div className="flex items-center justify-between mb-3">
            <h2 id="notes-heading" className="text-lg font-semibold text-black dark:text-white">All Notes</h2>
            <div role="group" aria-label="Notes view toggle" className="flex border border-black/10 dark:border-white/10 rounded overflow-hidden">
              {(['stage', 'all'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setNotesView(v)}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-mustard ${
                    notesView === v ? 'bg-mustard text-black' : 'text-black/60 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                  aria-pressed={notesView === v}
                >
                  {v === 'stage' ? 'By Stage' : 'Timeline'}
                </button>
              ))}
            </div>
          </div>

          {notesView === 'stage' ? (
            <div className="space-y-3">
              {/* Group notes by stage key */}
              {Array.from(new Set(project.notes.map((n) => n.stage_key || ''))).map((stageKey) => {
                const stageNotes = project.notes.filter((n) => (n.stage_key || '') === stageKey)
                const label = stageKey ? stageKey.replace(/_c[23]$/, '').replace(/_/g, ' ') : 'Project level'
                return (
                  <details key={stageKey || '__project__'} className="border border-black/10 dark:border-white/10 rounded-lg">
                    <summary className="px-4 py-3 cursor-pointer font-medium text-black dark:text-white text-sm select-none hover:bg-black/2 dark:hover:bg-white/2 capitalize">
                      {label} ({stageNotes.length})
                    </summary>
                    <div className="px-4 pb-4 space-y-2">
                      {stageNotes.map((note) => <NoteItem key={note.id} note={note} />)}
                    </div>
                  </details>
                )
              })}
              {project.notes.length === 0 && (
                <p className="text-black/60 dark:text-slate-300 text-sm">No notes yet.</p>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {allNotes.length === 0 && (
                <p className="text-black/60 dark:text-slate-300 text-sm">No notes yet.</p>
              )}
              {allNotes.map((note) => (
                <div key={note.id} className="flex gap-3">
                  <div className="text-xs text-mustard font-medium w-32 shrink-0 pt-1 capitalize">
                    {note.stage_key ? note.stage_key.replace(/_c[23]$/, '').replace(/_/g, ' ') : 'Project'}
                  </div>
                  <NoteItem note={note} />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ── Consolidated Files ── */}
        <section aria-labelledby="files-heading">
          <div className="flex items-center justify-between mb-3">
            <h2 id="files-heading" className="text-lg font-semibold text-black dark:text-white">All Files</h2>
            <div role="group" aria-label="Files view toggle" className="flex border border-black/10 dark:border-white/10 rounded overflow-hidden">
              {(['stage', 'all'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setFilesView(v)}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-mustard ${
                    filesView === v ? 'bg-mustard text-black' : 'text-black/60 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                  aria-pressed={filesView === v}
                >
                  {v === 'stage' ? 'By Stage' : 'Timeline'}
                </button>
              ))}
            </div>
          </div>

          {filesView === 'stage' ? (
            <div className="space-y-3">
              {Array.from(new Set(project.files.map((f) => f.stage_key || ''))).map((stageKey) => {
                const stageFiles = project.files.filter((f) => (f.stage_key || '') === stageKey)
                const label = stageKey ? stageKey.replace(/_c[23]$/, '').replace(/_/g, ' ') : 'Project level'
                return (
                  <details key={stageKey || '__project__'} className="border border-black/10 dark:border-white/10 rounded-lg">
                    <summary className="px-4 py-3 cursor-pointer font-medium text-black dark:text-white text-sm select-none hover:bg-black/2 dark:hover:bg-white/2 capitalize">
                      {label} ({stageFiles.length})
                    </summary>
                    <div className="px-4 pb-4 space-y-2">
                      {stageFiles.map((file) => <FileItem key={file.id} file={file} />)}
                    </div>
                  </details>
                )
              })}
              {project.files.length === 0 && (
                <p className="text-black/60 dark:text-slate-300 text-sm">No files yet.</p>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {allFiles.length === 0 && (
                <p className="text-black/60 dark:text-slate-300 text-sm">No files yet.</p>
              )}
              {allFiles.map((file) => (
                <div key={file.id} className="flex gap-3">
                  <div className="text-xs text-mustard font-medium w-32 shrink-0 pt-1 capitalize">
                    {file.stage_key ? file.stage_key.replace(/_c[23]$/, '').replace(/_/g, ' ') : 'Project'}
                  </div>
                  <FileItem file={file} />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ── P&L ── */}
        <PLSection payments={payments} />

        {/* ── Key Learnings ── */}
        <KeyLearningsSection projectId={project.id} />

        {/* ── Invoices ── */}
        <InvoicesSection
          projectId={project.id}
          projectNo={project.project_no}
          clientName={project.client_name}
          clientCompany={project.client_company ?? ''}
          modalOpen={invoiceModalOpen}
          setModalOpen={setInvoiceModalOpen}
          billingInfo={billingInfo}
        />
      </div>

      {billingInfoModalOpen && (
        <BillingInfoModal
          projectId={project.id}
          clientPhone={project.client}
          requirementId={project.source_requirement}
          existing={billingInfo}
          onClose={() => { setBillingInfoModalOpen(false); setPendingInvoiceAfterBilling(false) }}
          onSaved={handleBillingInfoSaved}
        />
      )}

      {vendorPanelOpen && (
        <VendorSidePanel
          project={project}
          onClose={() => setVendorPanelOpen(false)}
          onSaved={(updated) => {
            setProject((prev) => prev ? { ...prev, ...updated } : prev)
            setVendorPanelOpen(false)
          }}
        />
      )}

      {paymentPanelOpen && (
        <PaymentSidePanel
          projectId={project.id}
          projectClientName={project.client_name}
          onClose={() => setPaymentPanelOpen(false)}
          onChanged={fetchPayments}
        />
      )}

      {sampleChoices && (
        <SampleProductPicker
          products={sampleChoices}
          onClose={() => setSampleChoices(null)}
          onConfirm={(ids) => { setSampleChoices(null); saveStage('sample_booked', true, ids) }}
        />
      )}

      {emailModalOpen && (
        <SendEmailModal
          clientPhone={project.client_phone}
          clientName={project.client_name}
          projectId={project.id}
          onClose={() => setEmailModalOpen(false)}
          onDone={() => setEmailModalOpen(false)}
        />
      )}

      {emailHistoryOpen && (
        <EmailHistoryPanel
          clientPhone={project.client_phone}
          clientName={project.client_name}
          onClose={() => setEmailHistoryOpen(false)}
        />
      )}
    </Layout>
  )
}

// ── Active stage notes / files panel ──────────────────────────────────────────

function ActiveStagePanel({
  stageKey, projectId, notes, files, onRefresh,
}: {
  stageKey: string
  projectId: string
  notes: ProjectNote[]
  files: import('@/types/crm').ProjectFile[]
  onRefresh: () => void
}) {
  const textareaId = useId()
  const [noteText, setNoteText] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const displayKey = stageKey.replace(/_c[23]$/, '').replace(/_/g, ' ')

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!noteText.trim()) return
    setSubmitting(true)
    try {
      await crmApi.addNote({ project: projectId, stage_key: stageKey, text: noteText.trim() })
      setNoteText('')
      onRefresh()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section
      aria-labelledby="active-stage-heading"
      className="bg-white dark:bg-slate-800 border border-mustard/30 rounded-lg p-4 space-y-3"
    >
      <h3 id="active-stage-heading" className="font-semibold text-sm text-black dark:text-white capitalize">
        {displayKey}
      </h3>

      {files.length > 0 && (
        <div>
          <p className="text-xs font-medium text-black/50 dark:text-slate-300 mb-1.5">Attachments ({files.length})</p>
          <ul className="space-y-1">
            {files.map((f) => (
              <li key={f.id}>
                <a
                  href={f.drive_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-mustard hover:underline flex items-center gap-1"
                >
                  <span aria-hidden="true">📎</span> {f.filename}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notes.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-black/50 dark:text-slate-300">Notes ({notes.length})</p>
          {notes.map((note) => <NoteItem key={note.id} note={note} />)}
        </div>
      )}

      <form onSubmit={handleAddNote} className="space-y-1.5">
        <label htmlFor={textareaId} className="sr-only">Add a note for {displayKey}</label>
        <textarea
          id={textareaId}
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          placeholder="Add a note…"
          rows={2}
          disabled={submitting}
          className="w-full border border-black/15 dark:border-white/15 rounded px-2 py-1.5 text-xs bg-white dark:bg-slate-700 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard resize-none"
        />
        <button
          type="submit"
          disabled={submitting || !noteText.trim()}
          className="btn-primary text-xs py-1 px-3 disabled:opacity-50"
        >
          {submitting ? 'Saving…' : 'Add Note'}
        </button>
      </form>
    </section>
  )
}

// ── Project Info panel ─────────────────────────────────────────────────────────

function ProjectInfoPanel({ project, onRefresh }: { project: CRMProject; onRefresh: () => void }) {
  const dateInputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [dateValue, setDateValue] = useState(project.sample_booked_date ?? '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const startEdit = () => {
    setDateValue(project.sample_booked_date ?? '')
    setSaveError('')
    setEditing(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  const handleSave = async () => {
    setSaving(true)
    setSaveError('')
    try {
      await crmApi.updateProject(project.id, { sample_booked_date: dateValue || null } as any)
      setEditing(false)
      onRefresh()
    } catch {
      setSaveError('Failed to save. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section
      aria-labelledby="project-meta-heading"
      className="bg-white dark:bg-slate-800 border border-black/10 dark:border-white/10 rounded-lg p-4 space-y-3"
    >
      <h2 id="project-meta-heading" className="font-semibold text-black dark:text-white">Project Info</h2>
      <dl className="space-y-2 text-sm">
        <MetaField label="Products" value={project.no_of_products?.toString() ?? '—'} />
        <MetaField label="MOQ" value={project.moq?.toString() ?? '—'} />
        <MetaField label="Manufacturer" value={project.manufacturers?.length ? project.manufacturers.map((m) => m.company_name).join(', ') : '—'} />
        {project.vendor_assignments?.length
          ? Object.entries(
              project.vendor_assignments.reduce<Record<string, string[]>>((acc, va) => {
                acc[va.category_name] = [...(acc[va.category_name] ?? []), va.company_name]
                return acc
              }, {})
            ).map(([cat, names]) => (
              <MetaField key={cat} label={cat} value={names.join(', ')} />
            ))
          : <MetaField label="Vendors" value="—" />
        }
        <MetaField label="Sales POC" value={project.sales_poc_name ?? '—'} />
        <MetaField label="Formulation POC" value={project.formulation_poc_name ?? '—'} />

        {/* Sample Booked Date */}
        <div>
          <div className="flex justify-between items-center gap-2">
            <dt className="text-black/50 dark:text-slate-300 shrink-0">Sample Booked</dt>
            {!editing && (
              <dd className="flex items-center gap-2">
                <span className="font-medium text-black dark:text-white text-right">
                  {project.sample_booked_date ?? <span className="text-black/50 dark:text-slate-300 font-normal">Not set</span>}
                </span>
                <button
                  onClick={startEdit}
                  className="text-xs text-mustard hover:underline focus-visible:ring-1 focus-visible:ring-mustard rounded"
                  aria-label={project.sample_booked_date ? 'Edit sample booked date' : 'Set sample booked date'}
                >
                  {project.sample_booked_date ? 'Edit' : 'Set date'}
                </button>
              </dd>
            )}
          </div>
          {editing && (
            <div className="mt-2 space-y-1">
              <label htmlFor={dateInputId} className="sr-only">Sample booked date</label>
              <div className="flex items-center gap-2">
                <input
                  id={dateInputId}
                  ref={inputRef}
                  type="date"
                  value={dateValue}
                  onChange={(e) => setDateValue(e.target.value)}
                  className="flex-1 border border-mustard rounded px-2 py-1 text-xs bg-white dark:bg-slate-700 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
                  disabled={saving}
                />
                <button onClick={handleSave} disabled={saving} className="btn-primary text-xs py-1 px-2">
                  {saving ? '…' : 'Save'}
                </button>
                <button onClick={() => setEditing(false)} disabled={saving} className="btn-secondary text-xs py-1 px-2">
                  Cancel
                </button>
              </div>
              {saveError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{saveError}</p>}
            </div>
          )}
        </div>
      </dl>
    </section>
  )
}

// ── Shared components ──────────────────────────────────────────────────────────

function NoteItem({ note }: { note: ProjectNote }) {
  return (
    <article
      className="bg-black/3 dark:bg-white/3 rounded p-3 text-sm"
      aria-label={`Note by ${note.added_by_name || 'Unknown'}`}
    >
      <p className="text-black dark:text-white">{note.text}</p>
      <footer className="text-xs text-black/50 dark:text-slate-300 mt-1.5">
        <span>{note.added_by_name || note.added_by_email || 'Unknown'}</span>
        <span className="mx-1">·</span>
        <time dateTime={note.created_at}>
          {new Date(note.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
        </time>
      </footer>
    </article>
  )
}

function FileItem({ file }: { file: import('@/types/crm').ProjectFile }) {
  return (
    <article
      className="bg-black/3 dark:bg-white/3 rounded p-3 text-sm flex items-center justify-between gap-3"
      aria-label={`File uploaded by ${file.uploaded_by_name || 'Unknown'}`}
    >
      <a
        href={file.drive_url}
        target="_blank"
        rel="noopener noreferrer"
        className="text-mustard hover:underline flex items-center gap-1.5 min-w-0"
      >
        <span className="truncate" title={file.filename}>{file.filename}</span>
      </a>
      <footer className="text-xs text-black/50 dark:text-slate-300 shrink-0 text-right">
        <span>{file.uploaded_by_name || 'Unknown'}</span>
        <span className="mx-1">·</span>
        <time dateTime={file.uploaded_at}>
          {new Date(file.uploaded_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
        </time>
      </footer>
    </article>
  )
}

function MetaField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-black/50 dark:text-slate-300">{label}</dt>
      <dd className="font-medium text-black dark:text-white text-right">{value}</dd>
    </div>
  )
}

// ── P&L Section ───────────────────────────────────────────────────────────────

function PLSection({ payments }: { payments: import('@/types/crm').ProjectPayment[] }) {
  const [open, setOpen] = useState(false)
  const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  if (payments.length === 0) {
    return (
      <section aria-labelledby="pl-heading">
        <button type="button" onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-sm font-semibold text-black dark:text-white hover:text-mustard transition-colors"
          aria-expanded={open}>
          <svg className={`w-4 h-4 shrink-0 transition-transform duration-200 ${open ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
          P&L Summary <span className="text-xs font-normal text-black/40 dark:text-slate-300">(no payments yet)</span>
        </button>
      </section>
    )
  }

  const bySubType: Record<string, { label: string; paid: number; received: number; payable: number; receivable: number }> = {}
  // A settled payable/receivable already has its own paid/received entry, so it is no longer pending.
  const counted = payments.filter((p) => !p.is_settled)
  for (const p of payments) {
    const key = p.sub_type
    if (!bySubType[key]) bySubType[key] = { label: p.sub_type_display, paid: 0, received: 0, payable: 0, receivable: 0 }
  }
  for (const p of counted) bySubType[p.sub_type][p.direction] += Number(p.amount)
  const rows = Object.entries(bySubType).map(([key, vals]) => ({
    key, label: vals.label,
    paid: vals.paid, received: vals.received, payable: vals.payable, receivable: vals.receivable,
    net: vals.received - vals.paid,
  }))
  const totalPaid = counted.filter((p) => p.direction === 'paid').reduce((s, p) => s + Number(p.amount), 0)
  const totalReceived = counted.filter((p) => p.direction === 'received').reduce((s, p) => s + Number(p.amount), 0)
  const totalPayable = counted.filter((p) => p.direction === 'payable').reduce((s, p) => s + Number(p.amount), 0)
  const totalReceivable = counted.filter((p) => p.direction === 'receivable').reduce((s, p) => s + Number(p.amount), 0)
  const totalNet = totalReceived - totalPaid

  return (
    <section aria-labelledby="pl-heading">
      <button type="button" onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 text-lg font-semibold text-black dark:text-white hover:text-mustard transition-colors mb-3"
        aria-expanded={open} id="pl-heading">
        <svg className={`w-4 h-4 shrink-0 transition-transform duration-200 ${open ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        P&L Summary
        {!open && (
          <span className={`text-sm font-medium ml-1 ${totalNet >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
            {totalNet >= 0 ? '+' : ''}₹{fmt(totalNet)}
          </span>
        )}
      </button>
      {open && (
        <TopScrollTable className="rounded-lg border border-black/10 dark:border-white/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-black/5 dark:bg-white/5 text-left">
                <th className="px-4 py-2 font-semibold text-black/70 dark:text-slate-300">Sub Type</th>
                <th className="px-4 py-2 font-semibold text-red-600 dark:text-red-400 text-right">Paid (₹)</th>
                <th className="px-4 py-2 font-semibold text-green-600 dark:text-green-400 text-right">Received (₹)</th>
                <th className="px-4 py-2 font-semibold text-amber-600 dark:text-amber-400 text-right">Payable (₹)</th>
                <th className="px-4 py-2 font-semibold text-blue-600 dark:text-blue-400 text-right">Receivable (₹)</th>
                <th className="px-4 py-2 font-semibold text-black/70 dark:text-slate-300 text-right">Net (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5 dark:divide-white/5">
              {rows.map((r) => (
                <tr key={r.key} className="hover:bg-black/2 dark:hover:bg-white/2">
                  <td className="px-4 py-2 text-black dark:text-white">{r.label}</td>
                  <td className="px-4 py-2 text-right text-red-600 dark:text-red-400 tabular-nums">{r.paid > 0 ? fmt(r.paid) : '—'}</td>
                  <td className="px-4 py-2 text-right text-green-600 dark:text-green-400 tabular-nums">{r.received > 0 ? fmt(r.received) : '—'}</td>
                  <td className="px-4 py-2 text-right text-amber-600 dark:text-amber-400 tabular-nums">{r.payable > 0 ? fmt(r.payable) : '—'}</td>
                  <td className="px-4 py-2 text-right text-blue-600 dark:text-blue-400 tabular-nums">{r.receivable > 0 ? fmt(r.receivable) : '—'}</td>
                  <td className={`px-4 py-2 text-right tabular-nums font-medium ${r.net >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    {r.net >= 0 ? '+' : ''}{fmt(r.net)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-black/5 dark:bg-white/5 border-t-2 border-black/20 dark:border-white/20 font-semibold">
                <td className="px-4 py-2 text-black dark:text-white">Total</td>
                <td className="px-4 py-2 text-right text-red-600 dark:text-red-400 tabular-nums">{fmt(totalPaid)}</td>
                <td className="px-4 py-2 text-right text-green-600 dark:text-green-400 tabular-nums">{fmt(totalReceived)}</td>
                <td className="px-4 py-2 text-right text-amber-600 dark:text-amber-400 tabular-nums">{fmt(totalPayable)}</td>
                <td className="px-4 py-2 text-right text-blue-600 dark:text-blue-400 tabular-nums">{fmt(totalReceivable)}</td>
                <td className={`px-4 py-2 text-right tabular-nums text-base ${totalNet >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                  {totalNet >= 0 ? '+' : ''}₹{fmt(totalNet)}
                </td>
              </tr>
            </tfoot>
          </table>
        </TopScrollTable>
      )}
    </section>
  )
}

// ── Key Learnings Section ──────────────────────────────────────────────────────

function KeyLearningsSection({ projectId }: { projectId: string }) {
  const inputId = useId()
  const [learnings, setLearnings] = useState<import('@/types/crm').KeyLearning[]>([])
  const [newText, setNewText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [similarLearnings, setSimilarLearnings] = useState<import('@/types/crm').KeyLearning[]>([])
  const [showSimilar, setShowSimilar] = useState(false)

  const fetchLearnings = () =>
    crmApi.listKeyLearnings(projectId).then((r) => setLearnings(r.data.results))

  useEffect(() => { fetchLearnings() }, [projectId])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newText.trim()) return
    setSubmitting(true)
    await crmApi.addKeyLearning({ project: projectId, text: newText.trim() })
    setNewText('')
    await fetchLearnings()
    setSubmitting(false)
  }

  const handleShowSimilar = async () => {
    if (!showSimilar) {
      const res = await crmApi.getSimilarLearnings(projectId)
      setSimilarLearnings(res.data)
    }
    setShowSimilar((v) => !v)
  }

  return (
    <section aria-labelledby="learnings-heading">
      <div className="flex items-center justify-between mb-3">
        <h2 id="learnings-heading" className="text-lg font-semibold text-black dark:text-white">Key Learnings</h2>
        <button
          onClick={handleShowSimilar}
          className="btn-secondary text-xs"
          aria-expanded={showSimilar}
          aria-controls="similar-learnings"
        >
          {showSimilar ? 'Hide' : 'View'} Similar Learnings
        </button>
      </div>

      {showSimilar && (
        <div id="similar-learnings" className="mb-4 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
          <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-2">
            Learnings from similar projects (same client / manufacturer)
          </h3>
          {similarLearnings.length === 0 ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">No similar learnings found.</p>
          ) : (
            <ul className="space-y-2">
              {similarLearnings.map((l) => (
                <li key={l.id} className="text-sm text-amber-900 dark:text-amber-200 border-l-2 border-amber-400 pl-3">
                  {l.text}
                  <div className="text-xs text-amber-600 dark:text-amber-500 mt-0.5">
                    {l.created_by_name} · {new Date(l.created_at).toLocaleDateString('en-IN')}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {learnings.length > 0 && (
        <ul className="space-y-2 mb-4">
          {learnings.map((l) => (
            <li key={l.id} className="text-sm border-l-2 border-mustard pl-3 py-1 text-black dark:text-white">
              {l.text}
              <div className="text-xs text-black/50 dark:text-slate-300 mt-0.5">
                {l.created_by_name} · {new Date(l.created_at).toLocaleDateString('en-IN')}
              </div>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleAdd} className="flex gap-2">
        <label htmlFor={inputId} className="sr-only">Add a key learning</label>
        <input
          id={inputId}
          type="text"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          placeholder="Add a key learning…"
          className="flex-1 border border-black/20 dark:border-white/20 rounded px-3 py-2 text-sm bg-white dark:bg-slate-800 text-black dark:text-white focus:outline-none focus:ring-2 focus:ring-mustard"
          disabled={submitting}
        />
        <button type="submit" className="btn-primary text-sm" disabled={submitting || !newText.trim()}>
          Add
        </button>
      </form>
    </section>
  )
}

// ── Invoices Section ──────────────────────────────────────────────────────────

function InvoicesSection({
  projectId, projectNo, clientName, clientCompany, modalOpen, setModalOpen, billingInfo,
}: {
  projectId: string; projectNo: string; clientName: string; clientCompany: string
  modalOpen: boolean; setModalOpen: (v: boolean) => void; billingInfo: BillingInfo | null
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [loading, setLoading] = useState(true)
  const [draftToEdit, setDraftToEdit] = useState<Invoice | null>(null)
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')

  const fetchInvoices = async () => {
    try {
      const res = await crmApi.listInvoices({ project: projectId })
      setInvoices(res.data.results)
    } catch {
      // ignore
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { fetchInvoices() }, [projectId])

  const upsertInvoice = (inv: Invoice) => {
    setInvoices((prev) => {
      const exists = prev.some((p) => p.id === inv.id)
      return exists ? prev.map((p) => (p.id === inv.id ? inv : p)) : [inv, ...prev]
    })
  }

  const handlePdf = async (inv: Invoice) => {
    try {
      const res = await crmApi.downloadInvoicePdf(inv.id)
      const url = URL.createObjectURL(res.data as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${inv.invoice_number.replace(/\//g, '-')}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      alert('Failed to download the PDF file.')
    }
  }

  const handleExcel = async (inv: Invoice) => {
    try {
      const res = await crmApi.downloadInvoiceXlsx(inv.id)
      const url = URL.createObjectURL(res.data as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${inv.invoice_number.replace(/\//g, '-')}.xlsx`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      alert('Failed to download the Excel file.')
    }
  }

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this invoice? This cannot be undone.')) return
    try {
      await crmApi.deleteInvoice(id)
      setInvoices((prev) => prev.filter((inv) => inv.id !== id))
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to delete invoice.')
    }
  }

  return (
    <section className="mt-8 bg-white dark:bg-slate-800 rounded-xl border border-black/10 dark:border-white/10 p-6">
      <div className="mb-4">
        <h2 className="text-base font-semibold text-black dark:text-white">Invoices</h2>
      </div>

      {loading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-gray-400 dark:text-slate-500">No invoices generated yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-black/10 dark:border-white/10">
              <th className="pb-2 font-medium">Invoice #</th>
              <th className="pb-2 font-medium">Status</th>
              <th className="pb-2 font-medium">Type</th>
              <th className="pb-2 font-medium">Date</th>
              <th className="pb-2 font-medium">Comment</th>
              <th className="pb-2 font-medium">Generated by</th>
              <th className="pb-2 font-medium">PDF</th>
              <th className="pb-2 font-medium">Excel</th>
              <th className="pb-2 font-medium"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv) => (
              <tr key={inv.id} className="border-b border-black/5 dark:border-white/5 last:border-0">
                <td className="py-2 font-mono text-xs">{inv.invoice_number}</td>
                <td className="py-2">
                  {inv.status === 'draft' ? (
                    <span className="inline-block text-xs font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400">
                      Draft
                    </span>
                  ) : (
                    <span className="text-xs text-gray-400">Final</span>
                  )}
                </td>
                <td className="py-2 text-xs text-gray-600 dark:text-gray-300">{INVOICE_TYPE_LABELS[inv.invoice_type]}</td>
                <td className="py-2 text-xs text-gray-600 dark:text-gray-300">
                  {new Date(inv.date).toLocaleDateString('en-IN')}
                </td>
                <td className="py-2 text-xs text-gray-600 dark:text-gray-300">{inv.comment || '—'}</td>
                <td className="py-2 text-xs text-gray-500 dark:text-gray-400">{inv.created_by_name ?? '—'}</td>
                <td className="py-2">
                  {inv.status === 'final' ? (
                    <button
                      type="button"
                      onClick={() => handlePdf(inv)}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      aria-label={`Download invoice ${inv.invoice_number} as PDF`}
                    >
                      Download
                    </button>
                  ) : <span className="text-xs text-gray-400">—</span>}
                </td>
                <td className="py-2">
                  {inv.status === 'final' ? (
                    <button
                      type="button"
                      onClick={() => handleExcel(inv)}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      aria-label={`Download invoice ${inv.invoice_number} as Excel`}
                    >
                      Download
                    </button>
                  ) : <span className="text-xs text-gray-400">—</span>}
                </td>
                <td className="py-2">
                  <div className="flex items-center gap-3">
                    {inv.status === 'draft' && (
                      <button
                        type="button"
                        onClick={() => setDraftToEdit(inv)}
                        className="text-xs text-mustard underline-offset-2 hover:underline"
                        aria-label={`Continue editing draft invoice ${inv.invoice_number}`}
                      >
                        continue
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDelete(inv.id)}
                        className="text-xs text-red-700 dark:text-red-400 underline-offset-2 hover:underline"
                        aria-label={`Delete invoice ${inv.invoice_number}`}
                      >
                        delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(modalOpen || draftToEdit) && (
        <GenerateInvoiceModal
          projectId={projectId}
          projectNo={projectNo}
          clientName={clientName}
          clientCompany={clientCompany}
          billingInfo={billingInfo}
          draftInvoice={draftToEdit}
          onClose={() => { setModalOpen(false); setDraftToEdit(null) }}
          onDone={(inv) => {
            upsertInvoice(inv)
            setModalOpen(false)
            setDraftToEdit(null)
          }}
          onDraftSaved={upsertInvoice}
        />
      )}
    </section>
  )
}
