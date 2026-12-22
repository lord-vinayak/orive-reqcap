import TopScrollTable from '@/components/TopScrollTable'
import { useEffect, useState } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import Layout from '@/components/Layout'
import { api } from '@/services/api'
import { crmApi } from '@/services/crm'
import type { CRMProjectList, Invoice } from '@/types/crm'
import { INVOICE_TYPE_LABELS } from '@/types/crm'
import { ProgressBar } from '@/components/crm/ProgressBar'
import { StatusBadge } from '@/components/crm/StatusBadge'
import { LeadStatusBadge } from '@/components/LeadStatusBadge'
import { PipelineStatusBadge } from '@/components/PipelineStatusBadge'
import ClientLifecycleStrip from '@/components/crm/ClientLifecycleStrip'
import ClientFilesSection from '@/components/crm/ClientFilesSection'
import ClientNotesSection from '@/components/crm/ClientNotesSection'
import ComposeEmailModal from '@/components/ComposeEmailModal'
import { PIPELINE_LEAD_STATUS_COLOR, type LeadStatus } from '@/constants/clientStatus'
import { useAuthStore } from '@/store/authStore'

interface Client {
  phone_no: string
  name: string
  company_name: string
  email: string
  city: string
  gst_details: string
  physical_address: string
  lead_status: LeadStatus
  lead_sub_status: string
  poc: string | null
  poc_name?: string
}

interface Requirement {
  id: string
  title: string
  status: string
  created_at: string
}

export default function CRMClientDetail() {
  const { phoneNo } = useParams<{ phoneNo: string }>()
  const navigate = useNavigate()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')

  const [client, setClient] = useState<Client | null>(null)
  const [crmProjects, setCrmProjects] = useState<CRMProjectList[]>([])
  const [requirements, setRequirements] = useState<Requirement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showCompose, setShowCompose] = useState(false)
  const [emailToast, setEmailToast] = useState('')

  useEffect(() => {
    if (!phoneNo) return
    Promise.all([
      api.get<Client>(`/clients/${phoneNo}/`),
      crmApi.listProjects({ client: phoneNo }),
      api.get<{ results: Requirement[] }>('/requirements/', { params: { client_phone: phoneNo } }),
    ])
      .then(([clientRes, projectsRes, reqRes]) => {
        setClient(clientRes.data)
        setCrmProjects(projectsRes.data.results)
        setRequirements(reqRes.data.results)
      })
      .catch(() => setError('Failed to load client details.'))
      .finally(() => setLoading(false))
  }, [phoneNo])


  const handleDeleteProject = async (id: string, projectNo: string) => {
    if (!confirm(`Delete project ${projectNo}? This cannot be undone.`)) return
    try {
      await crmApi.deleteProject(id)
      setCrmProjects((prev) => prev.filter((p) => p.id !== id))
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to delete project.')
    }
  }

  if (loading) {
    return (
      <Layout title="Client">
        <div role="status" aria-live="polite" aria-atomic="true" className="text-black/60 dark:text-slate-300 text-sm">
          Loading client details…
        </div>
      </Layout>
    )
  }

  if (error || !client) {
    return (
      <Layout title="Client">
        <div role="alert" className="text-red-600 dark:text-red-400 text-sm">
          {error || 'Client not found.'}
        </div>
      </Layout>
    )
  }

  // Clients with several projects get one pill per project, numbered P1, P2… oldest first.
  const byAge = [...crmProjects].sort((a, b) => a.created_at.localeCompare(b.created_at))
  const projectTag = (id: string) => `P${byAge.findIndex((p) => p.id === id) + 1}`
  const multiProject = byAge.length > 1

  return (
    <Layout title={client.name}>
      <div className="space-y-8">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-black dark:text-white">{client.name}</h1>
            <div className="mt-1 flex items-center gap-2 flex-wrap">
              {multiProject ? byAge.map((p) => (
                <Link
                  key={p.id}
                  to={`/crm/projects/${p.id}`}
                  title={p.project_no}
                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs font-medium capitalize hover:opacity-80 focus-visible:ring-2 focus-visible:ring-mustard ${PIPELINE_LEAD_STATUS_COLOR.new_lead}`}
                >
                  {projectTag(p.id)} · {p.project_stage.replace(/_/g, ' ')}
                </Link>
              )) : (
                <PipelineStatusBadge leadStatus={client.lead_status} />
              )}
              <LeadStatusBadge
                client={client}
                onUpdated={(patch) => setClient((prev) => prev ? { ...prev, ...patch } : prev)}
              />
            </div>
          </div>
          <div className="flex gap-2">
            {crmProjects.length === 1 ? (
              <Link
                to={`/crm/projects/${crmProjects[0].id}`}
                className="btn-secondary text-sm"
                aria-label={`Open existing project ${crmProjects[0].project_no}`}
              >
                Open Existing Project →
              </Link>
            ) : crmProjects.length > 1 ? (
              <a
                href="#crm-projects-heading"
                className="btn-secondary text-sm"
                aria-label={`Open existing projects for ${client.name}`}
              >
                Open Existing Projects →
              </a>
            ) : null}
            <Link
              to={`/crm/projects/new?client=${client.phone_no}`}
              className="btn-primary text-sm"
              aria-label={`Create a new project for ${client.name}`}
            >
              + New Project
            </Link>
            {/* Cross-link to Requirement Capturing Tool */}
            <Link
              to={`/requirements/search?phone=${client.phone_no}`}
              className="btn-secondary text-sm"
              aria-label={`View requirements for ${client.name} in the Requirement Capturing Tool`}
            >
              View Requirements →
            </Link>
            <button
              type="button"
              onClick={() => setShowCompose(true)}
              className="btn-secondary text-sm"
              aria-label={`Send email to ${client.name}`}
            >
              ✉ Send Email
            </button>
          </div>
        </div>

        <ClientLifecycleStrip clientPhone={client.phone_no} />

        {/* Client details */}
        <section aria-labelledby="client-details-heading">
          <h2 id="client-details-heading" className="text-lg font-semibold text-black dark:text-white mb-3">
            Client Details
          </h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-4">
            <DetailField label="Phone No" value={client.phone_no} />
            <DetailField label="Email" value={client.email} />
            <DetailField label="Company" value={client.company_name} />
            <DetailField label="City" value={client.city} />
            <DetailField label="Point of Contact" value={client.poc_name ?? ''} />
            <DetailField label="GST Details" value={client.gst_details} />
            {client.physical_address && (
              <div className="col-span-full">
                <DetailField label="Address" value={client.physical_address} />
              </div>
            )}
          </dl>
        </section>

        {/* CRM Projects */}
        <section aria-labelledby="crm-projects-heading">
          <div className="flex items-center justify-between mb-3">
            <h2 id="crm-projects-heading" className="text-lg font-semibold text-black dark:text-white">
              Projects ({crmProjects.length})
            </h2>
          </div>
          {crmProjects.length === 0 ? (
            <p className="text-black/60 dark:text-slate-300 text-sm">No CRM projects for this client yet.</p>
          ) : (
            <div className="space-y-3">
              {crmProjects.map((p) => (
                <div key={p.id} className="flex items-center gap-2">
                  <Link
                    to={`/crm/projects/${p.id}`}
                    className="flex flex-1 min-w-0 items-center gap-4 p-4 rounded border border-black/10 dark:border-white/10 hover:border-mustard focus-visible:ring-2 focus-visible:ring-mustard transition-colors bg-white dark:bg-slate-800"
                    aria-label={`${multiProject ? `${projectTag(p.id)}, ` : ''}Project ${p.project_no}, stage: ${p.project_stage.replace(/_/g, ' ')}, ${p.progress_percentage}% complete`}
                  >
                    {multiProject && (
                      <span className={`shrink-0 px-2 py-0.5 rounded-full border text-xs font-medium ${PIPELINE_LEAD_STATUS_COLOR.new_lead}`}>
                        {projectTag(p.id)}
                      </span>
                    )}
                    <div className="font-medium text-black dark:text-white w-36 shrink-0">{p.project_no}</div>
                    <div className="text-sm text-black/60 dark:text-slate-300 capitalize w-32 shrink-0">
                      {p.project_stage.replace(/_/g, ' ')}
                    </div>
                    <div className="flex-1 min-w-0">
                      <ProgressBar value={p.progress_percentage} size="sm" />
                    </div>
                    <StatusBadge hasDelays={p.has_delays} />
                  </Link>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(p.id, p.project_no)}
                      className="shrink-0 text-xs text-red-700 dark:text-red-400 underline-offset-2 hover:underline px-2"
                      aria-label={`Delete project ${p.project_no}`}
                    >
                      delete
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Requirements (from Requirement Capturing Tool) */}
        <section aria-labelledby="requirements-heading">
          <h2 id="requirements-heading" className="text-lg font-semibold text-black dark:text-white mb-3">
            Requirements ({requirements.length})
          </h2>
          {requirements.length === 0 ? (
            <p className="text-black/60 dark:text-slate-300 text-sm">No requirements captured yet.</p>
          ) : (
            <TopScrollTable>
              <table className="w-full text-sm" aria-label="Requirements for this client">
                <thead>
                  <tr className="bg-black/5 dark:bg-white/5 text-left">
                    <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Title</th>
                    <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Status</th>
                    <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Created</th>
                    <th scope="col" className="px-4 py-3 font-semibold text-black dark:text-white">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5 dark:divide-white/5">
                  {requirements.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-medium">
                        <Link
                          to={`/requirements/${r.id}`}
                          className="text-black dark:text-white hover:underline focus-visible:ring-2 focus-visible:ring-mustard rounded"
                          aria-label={`Open requirement: ${r.title}`}
                        >
                          {r.title}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-black/60 dark:text-slate-300 capitalize">{r.status}</td>
                      <td className="px-4 py-3 text-black/60 dark:text-slate-300 text-xs">
                        {new Date(r.created_at).toLocaleDateString('en-IN')}
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          to={`/requirements/${r.id}`}
                          className="text-mustard hover:underline focus-visible:ring-2 focus-visible:ring-mustard rounded text-sm"
                          aria-label={`Open requirement: ${r.title}`}
                        >
                          Open →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TopScrollTable>
          )}
        </section>

        {/* ── Invoices ── */}
        <ClientInvoicesSection clientPhone={client.phone_no} />

        {/* ── Standalone client files ── */}
        <ClientFilesSection clientPhone={client.phone_no} />

        {/* ── Standalone client notes ── */}
        <ClientNotesSection clientPhone={client.phone_no} />
      </div>

      {showCompose && (
        <ComposeEmailModal
          clientPhone={client.phone_no}
          clientName={client.name}
          clientEmail={client.email}
          onClose={() => setShowCompose(false)}
          onSent={() => {
            setShowCompose(false)
            setEmailToast(`Email sent to ${client.name}.`)
            setTimeout(() => setEmailToast(''), 4000)
          }}
        />
      )}

      {emailToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 bg-green-600 text-white text-sm font-medium px-4 py-3 rounded shadow-lg"
        >
          ✓ {emailToast}
        </div>
      )}
    </Layout>
  )
}

function ClientInvoicesSection({ clientPhone }: { clientPhone: string }) {
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    crmApi.listInvoices({ client_phone: clientPhone })
      .then((r) => setInvoices(r.data.results))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [clientPhone])

  return (
    <section className="mt-8 bg-white dark:bg-slate-800 rounded-xl border border-black/10 dark:border-white/10 p-6">
      <h2 className="text-base font-semibold text-black dark:text-white mb-4">Invoices</h2>
      {loading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-gray-400 dark:text-slate-500">No invoices for this client yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-black/10 dark:border-white/10">
              <th className="pb-2 font-medium">Invoice #</th>
              <th className="pb-2 font-medium">Type</th>
              <th className="pb-2 font-medium">Date</th>
              <th className="pb-2 font-medium">PDF</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv) => (
              <tr key={inv.id} className="border-b border-black/5 dark:border-white/5 last:border-0">
                <td className="py-2 font-mono text-xs">{inv.invoice_number}</td>
                <td className="py-2 text-xs text-gray-600 dark:text-gray-300">{INVOICE_TYPE_LABELS[inv.invoice_type]}</td>
                <td className="py-2 text-xs text-gray-600 dark:text-gray-300">
                  {new Date(inv.date).toLocaleDateString('en-IN')}
                </td>
                <td className="py-2">
                  {inv.drive_url ? (
                    <a href={inv.drive_url} target="_blank" rel="noopener noreferrer"
                       className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
                      Open ↗
                    </a>
                  ) : <span className="text-xs text-gray-400">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-black/70 dark:text-slate-300 uppercase tracking-wide">{label}</dt>
      <dd className="mt-0.5 text-sm text-black dark:text-white">{value || '—'}</dd>
    </div>
  )
}
