import { api } from './api'
import type {
  Client, Requirement, RequirementProduct, Note, FileRecord, ClientFile, ClientNote,
  CatalogItem, Proposal, ProposalItem, User, ProposalDocument, BatchRecord, BatchRecordFile, IngredientRecord, PackagingRecord, PackagingClient, PackagingClientFile,
  SampleTrackerRecord, SampleTrackerFile, BMRTrackerRecord, BMRTrackerFile,
} from '@/types'
import type { LeadBucket, PipelineSnapshotKey } from '@/constants/clientStatus'

export interface SendEmailPayload {
  to_email: string
  save_email: boolean
  proposal_doc_ids?: string[]
}

export interface SendEmailResult {
  sent_at: string
  sent_to: string
  subject: string
  sent_by_name: string
}

export interface BulkUploadRow {
  row: number
  name: string
  phone: string
  warning?: string
}

export interface BulkUploadSkipRow extends BulkUploadRow {
  reason: string
}

export interface BulkUploadResult {
  created: BulkUploadRow[]
  skipped: BulkUploadSkipRow[]
}

export interface WelcomeEmailResult {
  sent: string[]
  skipped: { phone_no: string; reason: string }[]
}

export interface EmailLogAttachment {
  filename: string
  drive_url: string
  drive_file_id: string
}

export interface EmailLog {
  id: string
  email_type: string
  email_type_label: string
  recipient_email: string
  subject: string
  sent_by_name: string
  sent_at: string
  attachments: EmailLogAttachment[]
  project: string | null
  project_no: string | null
}

export const clientService = {
  list: async (params: { q?: string; poc?: string; lead_status?: string; lead_sub_status?: string; lead_bucket?: string; created_after?: string; created_before?: string; page_size?: number; page?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: Client[] } | Client[]>('/clients/', { params })).data,

  /** Client counts grouped into the 5 lead-status buckets used on the dashboard pie chart. */
  getLeadBucketCounts: async (): Promise<Record<LeadBucket, number>> =>
    (await api.get<Record<LeadBucket, number>>('/clients/lead-bucket-counts/')).data,

  /** Client counts for the dashboard's 9 pipeline-checkpoint cards. */
  getPipelineSnapshotCounts: async (): Promise<Record<PipelineSnapshotKey, number>> =>
    (await api.get<Record<PipelineSnapshotKey, number>>('/clients/pipeline-snapshot-counts/')).data,
  get: async (phone: string) => (await api.get<Client>(`/clients/${phone}/`)).data,
  create: async (data: Partial<Client>) => (await api.post<Client>('/clients/', data)).data,
  update: async (phone: string, data: Partial<Client>) =>
    (await api.put<Client>(`/clients/${phone}/`, data)).data,
  patch: async (phone: string, data: Partial<Client>) =>
    (await api.patch<Client>(`/clients/${phone}/`, data)).data,

  /** Upload an Excel file; returns per-row created/skipped breakdown. */
  bulkUpload: async (file: File): Promise<BulkUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<BulkUploadResult>('/clients/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  /** Send a welcome or reminder email to the given clients (by phone_no). JSON — no attachments. */
  sendWelcomeEmail: async (phoneNos: string[], emailType: 'welcome' | 'reminder_1' | 'reminder_2' | 'closure' = 'welcome'): Promise<WelcomeEmailResult> =>
    (await api.post<WelcomeEmailResult>('/clients/send-welcome-email/', { phone_nos: phoneNos, email_type: emailType })).data,

  /** Render an email's subject + HTML body without sending it. */
  previewProjectEmail: async (
    phoneNo: string,
    emailType: string,
    extraCtx: Record<string, string> = {},
  ): Promise<{ subject: string; html_body: string }> =>
    (await api.post('/clients/preview-email/', { phone_no: phoneNo, email_type: emailType, extra_ctx: extraCtx })).data,

  /** Send a project email (multipart — supports file attachments and extra template fields). */
  sendProjectEmail: async (
    phoneNo: string,
    emailType: string,
    projectId: string,
    files: File[],
    extraCtx: Record<string, string> = {},
    invoiceIds: string[] = [],
    subjectOverride = '',
    htmlBodyOverride = '',
  ): Promise<WelcomeEmailResult> => {
    const form = new FormData()
    form.append('phone_nos', JSON.stringify([phoneNo]))
    form.append('email_type', emailType)
    form.append('project_id', projectId)
    form.append('extra_ctx', JSON.stringify(extraCtx))
    form.append('invoice_ids', JSON.stringify(invoiceIds))
    if (subjectOverride) form.append('subject_override', subjectOverride)
    if (htmlBodyOverride) form.append('html_body_override', htmlBodyOverride)
    files.forEach((f) => form.append('files', f))
    return (await api.post<WelcomeEmailResult>('/clients/send-welcome-email/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  /** Send a free-form email (no template) with an optional HTML body and file attachments. */
  sendCustomEmail: async (
    phoneNo: string,
    subject: string,
    htmlBody: string,
    files: File[] = [],
  ): Promise<WelcomeEmailResult> => {
    const form = new FormData()
    form.append('phone_nos', JSON.stringify([phoneNo]))
    form.append('email_type', 'custom')
    form.append('subject_override', subject)
    form.append('html_body_override', htmlBody)
    files.forEach((f) => form.append('files', f))
    return (await api.post<WelcomeEmailResult>('/clients/send-welcome-email/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  /** Fetch email history for a client. */
  getEmailHistory: async (phone: string): Promise<EmailLog[]> =>
    (await api.get<EmailLog[]>(`/clients/${phone}/email-history/`)).data,

  /** Bulk-update lead_status (and optionally lead_sub_status) for the given clients. */
  bulkUpdateLeadStatus: async (phoneNos: string[], leadStatus: string, leadSubStatus = ''): Promise<{ updated: number }> =>
    (await api.patch<{ updated: number }>('/clients/bulk-update-status/', { phone_nos: phoneNos, lead_status: leadStatus, lead_sub_status: leadSubStatus })).data,

  /** Download the blank upload template .xlsx */
  downloadTemplate: () =>
    api.get('/clients/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'client_upload_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),

  /** Standalone files attached to the client — not tied to any requirement or project. */
  listFiles: async (phone: string) => (await api.get<ClientFile[]>(`/clients/${phone}/files/`)).data,
  uploadFile: async (phone: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    const { data } = await api.post<ClientFile>(`/clients/${phone}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  deleteFile: async (fileId: string) => api.delete(`/clients/files/${fileId}/`),

  /** Standalone notes attached to the client — not tied to any requirement or project. */
  listNotes: async (phone: string) => (await api.get<ClientNote[]>(`/clients/${phone}/notes/`)).data,
  addNote: async (phone: string, text: string) =>
    (await api.post<ClientNote>(`/clients/${phone}/notes/`, { text })).data,
  deleteNote: async (noteId: string) => api.delete(`/clients/notes/${noteId}/`),
}

export const requirementService = {
  list: async (params: Record<string, string | number> = {}) =>
    (await api.get<{ count: number; next: string | null; results: Requirement[] } | Requirement[]>('/requirements/', { params })).data,
  listForClient: async (phone: string) =>
    (await api.get<{ results: Requirement[] } | Requirement[]>('/requirements/', { params: { client_phone: phone } })).data,
  get: async (id: string) => (await api.get<Requirement>(`/requirements/${id}/`)).data,
  create: async (data: Partial<Requirement>) => (await api.post<Requirement>('/requirements/', data)).data,
  patch: async (id: string, data: Partial<Requirement>) => (await api.patch<Requirement>(`/requirements/${id}/`, data)).data,
  addProduct: async (id: string, data: Partial<RequirementProduct> = {}) =>
    (await api.post<RequirementProduct>(`/requirements/${id}/products/`, data)).data,
  updateProduct: async (reqId: string, pid: string, data: Partial<RequirementProduct>) =>
    (await api.patch<RequirementProduct>(`/requirements/${reqId}/products/${pid}/`, data)).data,
  deleteProduct: async (reqId: string, pid: string) =>
    api.delete(`/requirements/${reqId}/products/${pid}/`),
}

export const notesService = {
  list: async (reqId: string) => (await api.get<Note[]>(`/requirements/${reqId}/notes/`)).data,
  add: async (reqId: string, text: string) =>
    (await api.post<Note>(`/requirements/${reqId}/notes/`, { text })).data,
  update: async (id: string, text: string) =>
    (await api.patch<Note>(`/notes/${id}/`, { text })).data,
  delete: async (id: string) => api.delete(`/notes/${id}/`),
}

/** Marker prefix used to identify auto-generated mirror notes
 *  (packaging notes / color details / fragrance details from product rows). */
export const AUTO_NOTE_MARKER_RE = /^\[AUTO\|([^|]+)\|([^\]]+)\]\s*/

export function buildAutoNoteText(rowId: string, field: string, rowNumber: number, value: string, bodyPart: string, category: string, subCategory: string) {
  const label = field === 'packaging_notes'  ? 'Packaging notes'
             : field === 'color_details'     ? 'Color details'
             : field === 'fragrance_details' ? 'Fragrance details'
             : field
  const bp = bodyPart || 'N/A'
  const cat = category || 'N/A'
  const sub = subCategory || 'N/A'
  return `[AUTO|${rowId}|${field}] #${rowNumber} | ${bp} | ${cat} | ${sub} — ${label}: ${value}`
}

export const fileService = {
  list: async (reqId: string) => (await api.get<FileRecord[]>(`/requirements/${reqId}/files/`)).data,
  upload: async (reqId: string, file: File, productId?: string) => {
    const form = new FormData()
    form.append('file', file)
    if (productId) form.append('product_id', productId)
    const { data } = await api.post<FileRecord>(`/requirements/${reqId}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  delete: async (id: string) => api.delete(`/files/${id}/`),
}

export const proposalDocService = {
  list: async (reqId: string): Promise<ProposalDocument[]> =>
    (await api.get<ProposalDocument[]>(`/requirements/${reqId}/proposal-documents/`)).data,

  upload: async (reqId: string, file: File): Promise<ProposalDocument> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<ProposalDocument>(`/requirements/${reqId}/proposal-documents/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },
}

export const catalogService = {
  search: async (params: Record<string, string | string[]>) => {
    const { data } = await api.get<{ results: CatalogItem[] } | CatalogItem[]>('/catalog/', {
      params,
      paramsSerializer: (p) => {
        const parts: string[] = []
        for (const [k, v] of Object.entries(p)) {
          if (Array.isArray(v)) {
            v.forEach((item) => parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(item)}`))
          } else if (v !== '' && v !== undefined && v !== null) {
            parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v as string)}`)
          }
        }
        return parts.join('&')
      },
    })
    return Array.isArray(data) ? data : data.results
  },
  facets: async (params: Record<string, string> = {}) =>
    (await api.get<{ body_parts: string[]; product_types: string[]; sub_product_types: string[]; key_benefits: string[]; rate_categories: string[] }>(
      '/catalog/facets/', { params })).data,
  create: async (data: Partial<CatalogItem>) => (await api.post<CatalogItem>('/catalog/', data)).data,
  update: async (id: string, data: Partial<CatalogItem>) => (await api.patch<CatalogItem>(`/catalog/${id}/`, data)).data,
  delete: async (id: string) => api.delete(`/catalog/${id}/`),
  importXlsx: async (file: File) => {
    const form = new FormData()
    form.append('file', file)
    const { data } = await api.post('/catalog/import_xlsx/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  downloadTemplate: async () => {
    const response = await api.get('/catalog/download_template/', { responseType: 'blob' })
    return response.data as Blob
  },
}

export const proposalService = {
  /** Get the latest proposal for a requirement (creates one if none exist). */
  getForRequirement: async (reqId: string) =>
    (await api.get<Proposal>(`/requirements/${reqId}/proposal/`)).data,
  /** List ALL proposals for a requirement, newest first. */
  listForRequirement: async (reqId: string) =>
    (await api.get<Proposal[]>(`/requirements/${reqId}/proposals/`)).data,
  /** Create a fresh blank proposal alongside existing ones. */
  createNew: async (reqId: string) =>
    (await api.post<Proposal>(`/requirements/${reqId}/proposals/new/`)).data,
  /** Add a catalog-linked item. The backend snapshots catalog fields and injects cost defaults. */
  addItem: async (proposalId: string, catalogItemId: string) =>
    (await api.post<ProposalItem>(`/proposals/${proposalId}/items/`, { catalog_item: catalogItemId })).data,
  /** Add a freeform (non-catalog) item. The backend injects cost defaults for any fields not supplied. */
  addFreeformItem: async (proposalId: string, snapshot: Partial<ProposalItem['catalog_data']>) =>
    (await api.post<ProposalItem>(`/proposals/${proposalId}/items/`, { snapshot })).data,
  /** Update any snapshot field of an existing Client Costing item. */
  updateItem: async (itemId: string, patch: Partial<ProposalItem['catalog_data']>) =>
    (await api.patch<ProposalItem>(`/proposal-items/${itemId}/`, { snapshot: patch })).data,
  removeItem: async (itemId: string) => api.delete(`/proposal-items/${itemId}/`),
  exportXlsx: async (proposalId: string) => {
    const response = await api.get(`/proposals/${proposalId}/export/`, { responseType: 'blob' })
    return response.data as Blob
  },
  sendEmail: async (proposalId: string, payload: SendEmailPayload): Promise<SendEmailResult> =>
    (await api.post<SendEmailResult>(`/proposals/${proposalId}/send-email/`, payload)).data,
  /** Render the Client Costing email's subject + HTML body without sending it. */
  previewEmail: async (proposalId: string): Promise<{ subject: string; html_body: string }> =>
    (await api.get(`/proposals/${proposalId}/preview-email/`)).data,
}

export const audioService = {
  extract: async (transcript: string) =>
    (await api.post<{ fields: Partial<RequirementProduct> }>('/audio/extract/', { transcript })).data,
}

export const userService = {
  list: async () => (await api.get<{ results: User[] } | User[]>('/users/')).data,
  create: async (data: Partial<User> & { password?: string }) =>
    (await api.post<User>('/users/', data)).data,
  update: async (id: string, data: Partial<User>) => (await api.patch<User>(`/users/${id}/`, data)).data,
  delete: async (id: string) => api.delete(`/users/${id}/`),
}

export interface BatchUploadRow {
  row: number
  client_name: string
  batch_number: string
  warning?: string
}

export interface BatchUploadSkipRow {
  row: number
  client_name: string
  batch_number: string
  reason: string
}

export interface BatchUploadResult {
  created: BatchUploadRow[]
  skipped: BatchUploadSkipRow[]
}

export const batchRecordService = {
  list: async (params: { q?: string; page?: number; page_size?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: BatchRecord[] } | BatchRecord[]>('/batch-records/', { params })).data,
  create: async (data: Partial<BatchRecord>) => (await api.post<BatchRecord>('/batch-records/', data)).data,
  update: async (id: string, data: Partial<BatchRecord>) =>
    (await api.patch<BatchRecord>(`/batch-records/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/batch-records/${id}/`),

  bulkUpload: async (file: File): Promise<BatchUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<BatchUploadResult>('/batch-records/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  downloadTemplate: () =>
    api.get('/batch-records/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'batch_register_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),

  listFiles: async (id: string) =>
    (await api.get<BatchRecordFile[]>(`/batch-records/${id}/files/`)).data,
  uploadFile: async (id: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    const { data } = await api.post<BatchRecordFile>(`/batch-records/${id}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  deleteFile: async (id: string, fileId: string) => api.delete(`/batch-records/${id}/files/${fileId}/`),
}

export interface IngredientUploadRow {
  row: number
  client_name: string
  vendor_name: string
  warning?: string
}

export interface IngredientUploadSkipRow {
  row: number
  client_name: string
  vendor_name: string
  reason: string
}

export interface IngredientUploadResult {
  created: IngredientUploadRow[]
  skipped: IngredientUploadSkipRow[]
}

export interface PackagingUploadRow {
  row: number
  product_name: string
  warning?: string
}

export interface PackagingUploadResult {
  created: PackagingUploadRow[]
  skipped: []
}

export const packagingRecordService = {
  list: async (params: { q?: string; page?: number; page_size?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: PackagingRecord[] } | PackagingRecord[]>('/packaging-records/', { params })).data,
  create: async (data: Partial<PackagingRecord>) => (await api.post<PackagingRecord>('/packaging-records/', data)).data,
  update: async (id: string, data: Partial<PackagingRecord>) =>
    (await api.patch<PackagingRecord>(`/packaging-records/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/packaging-records/${id}/`),

  bulkUpload: async (file: File): Promise<PackagingUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<PackagingUploadResult>('/packaging-records/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  downloadTemplate: () =>
    api.get('/packaging-records/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'packaging_inventory_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),
}

export interface PackagingClientUploadRow {
  row: number
  client_name: string
  warning?: string
}

export interface PackagingClientUploadResult {
  created: PackagingClientUploadRow[]
  skipped: []
}

export const packagingClientService = {
  list: async (params: { q?: string; page?: number; page_size?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: PackagingClient[] } | PackagingClient[]>('/packaging-clients/', { params })).data,
  create: async (data: Partial<PackagingClient>) => (await api.post<PackagingClient>('/packaging-clients/', data)).data,
  update: async (id: string, data: Partial<PackagingClient>) =>
    (await api.patch<PackagingClient>(`/packaging-clients/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/packaging-clients/${id}/`),

  bulkUpload: async (file: File): Promise<PackagingClientUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<PackagingClientUploadResult>('/packaging-clients/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  downloadTemplate: () =>
    api.get('/packaging-clients/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'packaging_clients_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),

  listFiles: async (id: string) =>
    (await api.get<PackagingClientFile[]>(`/packaging-clients/${id}/files/`)).data,
  uploadFile: async (id: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    const { data } = await api.post<PackagingClientFile>(`/packaging-clients/${id}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  deleteFile: async (id: string, fileId: string) => api.delete(`/packaging-clients/${id}/files/${fileId}/`),
}

export interface SampleTrackerUploadRow {
  row: number
  client_name: string
  warning?: string
}

export interface SampleTrackerUploadResult {
  created: SampleTrackerUploadRow[]
  skipped: []
}

export const sampleTrackerService = {
  clientProducts: async (name: string) =>
    (await api.get<{ id: string; label: string; product_type: string; product_details: string }[]>('/sample-tracker/client-products/', { params: { name } })).data,
  list: async (params: { q?: string; page?: number; page_size?: number; formulation_poc?: string; sample_status?: string; sample_approved?: string; date_from?: string; date_to?: string } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: SampleTrackerRecord[] } | SampleTrackerRecord[]>('/sample-tracker/', { params })).data,
  create: async (data: Partial<SampleTrackerRecord>) => (await api.post<SampleTrackerRecord>('/sample-tracker/', data)).data,
  update: async (id: string, data: Partial<SampleTrackerRecord>) =>
    (await api.patch<SampleTrackerRecord>(`/sample-tracker/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/sample-tracker/${id}/`),

  bulkUpload: async (file: File): Promise<SampleTrackerUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<SampleTrackerUploadResult>('/sample-tracker/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  exportExcel: async (q?: string, filters: Record<string, string> = {}) => {
    const res = await api.get('/sample-tracker/export/', { params: { ...(q ? { q } : {}), ...filters }, responseType: 'blob' })
    const url = URL.createObjectURL(res.data as Blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'sample_tracker.xlsx'
    a.click()
    URL.revokeObjectURL(url)
  },

  downloadTemplate: () =>
    api.get('/sample-tracker/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'sample_tracker_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),

  listFiles: async (id: string, kind?: 'file' | 'image') =>
    (await api.get<SampleTrackerFile[]>(`/sample-tracker/${id}/files/`, { params: kind ? { kind } : {} })).data,
  uploadFile: async (id: string, file: File, kind: 'file' | 'image' = 'file') => {
    const form = new FormData()
    form.append('file', file)
    form.append('kind', kind)
    const { data } = await api.post<SampleTrackerFile>(`/sample-tracker/${id}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  deleteFile: async (id: string, fileId: string) => api.delete(`/sample-tracker/${id}/files/${fileId}/`),
  // Files kept on the server need the login token, so they are fetched and saved from here, not linked.
  downloadFile: async (id: string, file: SampleTrackerFile) => {
    const res = await api.get(`/sample-tracker/${id}/files/${file.id}/download/`, { responseType: 'blob' })
    const url = URL.createObjectURL(res.data as Blob)
    const a = document.createElement('a')
    a.href = url
    a.download = file.filename
    a.click()
    URL.revokeObjectURL(url)
  },
}

export interface BMRTrackerUploadRow {
  row: number
  client_name: string
  warning?: string
}

export interface BMRTrackerUploadResult {
  created: BMRTrackerUploadRow[]
  skipped: []
}

export const bmrTrackerService = {
  list: async (params: { q?: string; page?: number; page_size?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: BMRTrackerRecord[] } | BMRTrackerRecord[]>('/bmr-tracker/', { params })).data,
  create: async (data: Partial<BMRTrackerRecord>) => (await api.post<BMRTrackerRecord>('/bmr-tracker/', data)).data,
  update: async (id: string, data: Partial<BMRTrackerRecord>) =>
    (await api.patch<BMRTrackerRecord>(`/bmr-tracker/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/bmr-tracker/${id}/`),

  bulkUpload: async (file: File): Promise<BMRTrackerUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<BMRTrackerUploadResult>('/bmr-tracker/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  downloadTemplate: () =>
    api.get('/bmr-tracker/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'bmr_tracker_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),

  listFiles: async (id: string) =>
    (await api.get<BMRTrackerFile[]>(`/bmr-tracker/${id}/files/`)).data,
  uploadFile: async (id: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    const { data } = await api.post<BMRTrackerFile>(`/bmr-tracker/${id}/files/`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  },
  deleteFile: async (id: string, fileId: string) => api.delete(`/bmr-tracker/${id}/files/${fileId}/`),
}

export const ingredientRecordService = {
  list: async (params: { q?: string; page?: number; page_size?: number } = {}) =>
    (await api.get<{ count: number; next: string | null; previous: string | null; results: IngredientRecord[] } | IngredientRecord[]>('/ingredient-records/', { params })).data,
  create: async (data: Partial<IngredientRecord>) => (await api.post<IngredientRecord>('/ingredient-records/', data)).data,
  update: async (id: string, data: Partial<IngredientRecord>) =>
    (await api.patch<IngredientRecord>(`/ingredient-records/${id}/`, data)).data,
  remove: async (id: string) => api.delete(`/ingredient-records/${id}/`),

  bulkUpload: async (file: File): Promise<IngredientUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    return (await api.post<IngredientUploadResult>('/ingredient-records/bulk-upload/', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })).data
  },

  downloadTemplate: () =>
    api.get('/ingredient-records/upload-template/', { responseType: 'blob' }).then((r) => {
      const url = URL.createObjectURL(new Blob([r.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = 'ingredient_inventory_template.xlsx'
      a.click()
      URL.revokeObjectURL(url)
    }),
}
