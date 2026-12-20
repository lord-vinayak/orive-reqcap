import TopScrollTable from '@/components/TopScrollTable'
import { useEffect, useId, useRef, useState } from 'react'
import { crmApi } from '@/services/crm'
import type { Invoice, InvoiceType, InvoiceItem, InvoiceCreatePayload, InvoiceStatus, BillingInfo, ServiceKey } from '@/types/crm'
import { INVOICE_TYPE_LABELS, INVOICE_TYPE_COLUMNS, SERVICE_LABELS } from '@/types/crm'

interface Props {
  projectId: string
  projectNo: string
  clientName: string
  clientCompany: string
  billingInfo: BillingInfo | null
  /** When set, the modal opens straight into the form pre-filled from this draft instead of the template picker. */
  draftInvoice?: Invoice | null
  onClose: () => void
  onDone: (invoice: Invoice) => void
  /** Fired after "Save as Draft" — unlike onDone, the modal stays open so the user can keep editing. */
  onDraftSaved: (invoice: Invoice) => void
}

type Step = 'template' | 'form' | 'preview' | 'generating' | 'done'

const INVOICE_TYPES: InvoiceType[] = ['product_simple', 'printing', 'monocarton', 'product_batch', 'final']

const BLANK_ITEM = (): InvoiceItem => ({
  item_name: '', hsn: '', size_ml: 0,
  batch_no: 'NA', exp_date: 'NA', rate_per_item: 0, qty: 0, payable: '',
})

// Which item fields each template uses
const TYPE_ITEM_FIELDS: Record<InvoiceType, (keyof InvoiceItem)[]> = {
  product_batch:  ['item_name', 'batch_no', 'exp_date', 'size_ml', 'hsn', 'rate_per_item', 'qty'],
  product_simple: ['item_name', 'rate_per_item', 'qty'],
  printing:       ['item_name', 'size_ml', 'hsn', 'rate_per_item', 'qty'],
  monocarton:     ['item_name', 'size_ml', 'hsn', 'rate_per_item', 'qty'],
  final:          ['item_name', 'batch_no', 'exp_date', 'size_ml', 'hsn', 'rate_per_item', 'qty'],
}

const ITEM_FIELD_LABELS: Record<keyof InvoiceItem, string> = {
  item_name: 'Item', hsn: 'HSN', size_ml: 'Size (ml)',
  batch_no: 'Batch No', exp_date: 'Exp Date',
  rate_per_item: 'Rate/Item', qty: 'Qty', payable: 'Payable', category: 'Category',
}

// Printing, Advance, and Final print "HSN / SAC" instead of the shared "HSN" label
function fieldLabel(f: keyof InvoiceItem, invoiceType: InvoiceType): string {
  if (f === 'hsn' && (invoiceType === 'printing' || invoiceType === 'monocarton' || invoiceType === 'product_batch' || invoiceType === 'final')) {
    return 'HSN / SAC'
  }
  return ITEM_FIELD_LABELS[f]
}

// Read-only computed columns per type — mirrors COLUMN_SPECS in backend/apps/invoices/pdf_export.py
const TYPE_COMPUTED_FIELDS: Record<InvoiceType, ('Amount' | 'Payable')[]> = {
  product_batch:  ['Amount'],
  product_simple: ['Amount', 'Payable'],
  printing:       ['Amount'],
  monocarton:     ['Amount'],
  final:          ['Amount'],
}

function computeAmount(item: InvoiceItem): number {
  const rate = Number(item.rate_per_item) || 0
  const qty = Number(item.qty) || 0
  return rate * qty
}

// Payable defaults to rate x qty but can be overridden per row; blank means "auto".
function payableValue(item: InvoiceItem): number | string {
  return item.payable === '' || item.payable == null ? computeAmount(item) : item.payable
}

function fmtCurrency(n: number): string {
  return `₹ ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function todayStr() {
  return new Date().toISOString().split('T')[0]
}

// HSN by product category. Prefers the structured body_part/category from the
// Client Costing item (set when a product is added to Billing Info); falls back to
// keyword-matching the item name for freeform rows with no such link (e.g. Printing,
// or a manually typed row). Hair takes priority — a hair wash/shampoo is still 3305,
// not 3401 (face/body wash only).
const HAIR_KEYWORDS = ['hair', 'shampoo', 'conditioner', 'scalp']
const WASH_KEYWORDS = ['wash', 'soap', 'cleanser', 'cleansing', 'cleanse']

function classifyHsn(itemName: string, bodyPart?: string, category?: string): string {
  if (bodyPart) {
    if (bodyPart === 'Hair') return '3305'
    if (category === 'Wash') return '3401'
    return '3304'
  }
  const name = itemName.toLowerCase()
  if (HAIR_KEYWORDS.some((k) => name.includes(k))) return '3305'
  if (WASH_KEYWORDS.some((k) => name.includes(k))) return '3401'
  return '3304'
}

// SAC codes for services — keyed the same as SERVICE_KEYS/SERVICE_LABELS in types/crm.ts.
// batch_testing has no SAC yet, so it's left unmapped (blank until entered manually).
const SAC_BY_SERVICE_KEY: Partial<Record<ServiceKey, string>> = {
  cdsco_registration: '998312',
  content_creation: '998361',
  logo_design: '998391',
  label_mono_carton_design: '998391',
  dermatology_testing: '998346',
  spf_testing: '998346',
  formulation_support: '998393',
  digital_brand_building_support: '998397',
}

// Fallback for a freeform/manually typed service row — match the typed name against
// a known service label so it still gets its SAC code without needing the source key.
function sacForServiceName(name: string): string | undefined {
  const key = (Object.keys(SERVICE_LABELS) as ServiceKey[])
    .find((k) => SERVICE_LABELS[k].toLowerCase() === name.trim().toLowerCase())
  return key ? SAC_BY_SERVICE_KEY[key] : undefined
}

// Sample/Advance/Final pull from Billing Info; Printing stays fully manual
// for now (Part 1 scope — see project CLAUDE.md).
function buildInitialItems(type: InvoiceType, billingInfo: BillingInfo | null): InvoiceItem[] {
  if (!billingInfo) return [BLANK_ITEM()]
  const productItems: InvoiceItem[] = billingInfo.products.map((p) => ({
    ...BLANK_ITEM(),
    item_name: p.item_name,
    hsn: classifyHsn(p.item_name, p.body_part, p.category),
    rate_per_item: p.per_unit_cost,
    qty: p.moq ?? 0,
    size_ml: p.size_ml ?? 0,
    category: 'product',
  }))
  const serviceItems: InvoiceItem[] = billingInfo.services.map((s) => ({
    ...BLANK_ITEM(), item_name: s.label, hsn: SAC_BY_SERVICE_KEY[s.key] ?? '', rate_per_item: s.price, qty: 1, category: 'service',
  }))
  const items =
    type === 'product_simple' ? productItems :
    (type === 'product_batch' || type === 'final') ? [...productItems, ...serviceItems] :
    []
  return items.length ? items : [BLANK_ITEM()]
}

export function GenerateInvoiceModal({
  projectId, projectNo, clientName, clientCompany, billingInfo, draftInvoice, onClose, onDone, onDraftSaved,
}: Props) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<Element | null>(null)

  const [invoiceId, setInvoiceId] = useState<string | null>(draftInvoice?.id ?? null)
  const [step, setStep] = useState<Step>(draftInvoice ? 'form' : 'template')
  const [invoiceType, setInvoiceType] = useState<InvoiceType>(draftInvoice?.invoice_type ?? 'product_simple')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Invoice | null>(null)
  const [savingDraft, setSavingDraft] = useState(false)
  const [draftToast, setDraftToast] = useState('')

  // Header fields
  const [invoiceNumber, setInvoiceNumber] = useState(draftInvoice?.invoice_number ?? '')
  const [invoiceDate, setInvoiceDate] = useState(draftInvoice?.date ?? todayStr())
  const [comment, setComment] = useState(draftInvoice?.comment ?? '')
  const [clientNameField, setClientNameField] = useState(draftInvoice?.client_name || billingInfo?.client_name || clientName)
  const [companyName, setCompanyName] = useState(draftInvoice?.company_name || billingInfo?.company_name || clientCompany)
  const [clientGstin, setClientGstin] = useState(draftInvoice?.client_gstin || billingInfo?.client_gstin || 'N/A')
  const [billingAddress, setBillingAddress] = useState(draftInvoice?.billing_address || billingInfo?.billing_address || 'N/A')
  const [shippingAddress, setShippingAddress] = useState(draftInvoice?.shipping_address || billingInfo?.shipping_address || 'N/A')
  const [ewayBillNo, setEwayBillNo] = useState(draftInvoice?.eway_bill_no ?? 'N/A')

  // GST — derived from billing location choice
  const [gstLocation, setGstLocation] = useState<'within' | 'outside'>(
    Number(draftInvoice?.igst_rate ?? 0) > 0 ? 'outside' : 'within'
  )
  // Monocarton is always taxed at 5%; every other type at 18%.
  const gstRates = invoiceType === 'monocarton'
    ? (gstLocation === 'within'
        ? { sgst: '2.5', cgst: '2.5', igst: '0' }
        : { sgst: '0', cgst: '0', igst: '5' })
    : (gstLocation === 'within'
        ? { sgst: '9', cgst: '9', igst: '0' }
        : { sgst: '0', cgst: '0', igst: '18' })

  // Type-specific
  const [shippingCost, setShippingCost] = useState(draftInvoice?.shipping_cost ?? '0')
  const [advanceRate, setAdvanceRate] = useState(draftInvoice?.advance_rate ?? '0')
  const [advanceReceived, setAdvanceReceived] = useState(draftInvoice?.advance_received ?? '0')
  const [discount, setDiscount] = useState(draftInvoice?.discount ?? '0')
  const [processingChargeRate, setProcessingChargeRate] = useState(draftInvoice?.processing_charge_rate ?? '0')
  const [dispatchFromName, setDispatchFromName] = useState(draftInvoice?.dispatch_from_name || billingInfo?.dispatch_from_name || '')
  const [dispatchFromGstin, setDispatchFromGstin] = useState(draftInvoice?.dispatch_from_gstin || billingInfo?.dispatch_from_gstin || '')
  const [dispatchFromAddress, setDispatchFromAddress] = useState(draftInvoice?.dispatch_from_address || billingInfo?.dispatch_from_address || '')

  // Line items
  const [items, setItems] = useState<InvoiceItem[]>(
    draftInvoice?.items?.length ? draftInvoice.items : [BLANK_ITEM()]
  )

  // Preview
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)

  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }
  }, [previewUrl])

  // Focus trap + Escape
  useEffect(() => {
    previousFocus.current = document.activeElement
    return () => { (previousFocus.current as HTMLElement)?.focus?.() }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'Tab') {
        const el = dialogRef.current
        if (!el || !el.contains(document.activeElement)) return
        const focusable = el.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (!focusable || focusable.length === 0) return
        const first = focusable[0], last = focusable[focusable.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // Item helpers
  const setItem = (idx: number, key: keyof InvoiceItem, val: string) => {
    setItems((prev) => prev.map((it, i) => {
      if (i !== idx) return it
      if (key !== 'item_name') return { ...it, [key]: val }
      // Re-derive HSN/SAC whenever the name changes, so typed rows get it too — still freely editable after.
      const hsn = it.category === 'service' ? (sacForServiceName(val) ?? it.hsn) : classifyHsn(val)
      return { ...it, item_name: val, hsn }
    }))
  }
  const addItem = () => setItems((prev) => [...prev, BLANK_ITEM()])
  const addProductRow = () => setItems((prev) => [...prev, { ...BLANK_ITEM(), category: 'product' }])
  const addServiceRow = () => setItems((prev) => [...prev, { ...BLANK_ITEM(), category: 'service', qty: 1 }])
  const removeItem = (idx: number) => setItems((prev) => prev.filter((_, i) => i !== idx))

  const buildPayload = (status: InvoiceStatus): InvoiceCreatePayload => ({
    project: projectId,
    status,
    invoice_type: invoiceType,
    invoice_number: invoiceNumber,
    date: invoiceDate,
    comment,
    client_name: clientNameField,
    company_name: companyName,
    client_gstin: clientGstin,
    billing_address: billingAddress,
    shipping_address: shippingAddress,
    eway_bill_no: ewayBillNo,
    sgst_rate: gstRates.sgst,
    cgst_rate: gstRates.cgst,
    igst_rate: gstRates.igst,
    shipping_cost: (invoiceType === 'product_simple' || invoiceType === 'final') ? shippingCost : 0,
    advance_rate: (invoiceType === 'product_batch' || invoiceType === 'printing' || invoiceType === 'monocarton') ? advanceRate : 0,
    advance_received: invoiceType === 'final' ? advanceReceived : 0,
    discount: Math.max(0, Number(discount) || 0).toFixed(2),
    processing_charge_rate: (invoiceType === 'product_batch' || invoiceType === 'final') ? processingChargeRate : 0,
    dispatch_from_name: invoiceType === 'final' ? dispatchFromName : '',
    dispatch_from_gstin: invoiceType === 'final' ? dispatchFromGstin : '',
    dispatch_from_address: invoiceType === 'final' ? dispatchFromAddress : '',
    items: items.filter((it) => it.item_name).map((it) => ({ ...it, payable: payableValue(it) })),
  })

  const handlePreview = async () => {
    if (items.every((it) => !it.item_name)) {
      setError('Add at least one item with a name.'); return
    }
    setError('')
    try {
      const res = await crmApi.previewInvoice(buildPayload('final'))
      const url = URL.createObjectURL(res.data as Blob)
      setPreviewUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return url })
      setStep('preview')
    } catch (err: any) {
      setError(err?.response?.data?.detail ?? 'Failed to build preview.')
    }
  }

  const handleConfirm = async () => {
    setError('')
    setStep('generating')
    try {
      const payload = buildPayload('final')
      const inv = invoiceId
        ? await crmApi.updateInvoice(invoiceId, payload)
        : await crmApi.createInvoice(payload)
      setResult(inv.data)
      setStep('done')
    } catch (err: any) {
      setError(err?.response?.data?.detail ?? 'Failed to generate invoice.')
      setStep('preview')
    }
  }

  const handleSaveDraft = async () => {
    setError('')
    setSavingDraft(true)
    try {
      const payload = buildPayload('draft')
      const inv = invoiceId
        ? await crmApi.updateInvoice(invoiceId, payload)
        : await crmApi.createInvoice(payload)
      setInvoiceId(inv.data.id)
      onDraftSaved(inv.data)
      setDraftToast('Draft saved.')
      setTimeout(() => setDraftToast(''), 3000)
    } catch (err: any) {
      setError(err?.response?.data?.detail ?? 'Failed to save draft.')
    } finally {
      setSavingDraft(false)
    }
  }

  const activeFields = TYPE_ITEM_FIELDS[invoiceType]
  const computedFields = TYPE_COMPUTED_FIELDS[invoiceType]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-h-[90vh] flex flex-col ${
          step === 'preview' ? 'max-w-5xl' : 'max-w-3xl'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/10 dark:border-white/10 shrink-0">
          <h2 id={titleId} className="text-lg font-semibold text-black dark:text-white">
            {step === 'template' && 'Select Invoice Type'}
            {step === 'form' && (draftInvoice ? 'Edit Draft Invoice' : 'Invoice Details')}
            {step === 'preview' && 'Preview Invoice'}
            {step === 'generating' && 'Generating Invoice…'}
            {step === 'done' && (result?.status === 'draft' ? 'Draft Saved' : 'Invoice Generated')}
          </h2>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xl leading-none px-1"
            aria-label="Close"
          >×</button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 px-6 py-4">

          {/* Step 1: Template picker */}
          {step === 'template' && (
            <div className="grid grid-cols-2 gap-3">
              {INVOICE_TYPES.map((t) => (
                <button
                  key={t}
                  onClick={() => setInvoiceType(t)}
                  className={`rounded-lg border-2 p-4 text-left transition-colors ${
                    invoiceType === t
                      ? 'border-yellow-500 bg-yellow-50 dark:bg-yellow-900/20'
                      : 'border-gray-200 dark:border-slate-600 hover:border-yellow-300'
                  }`}
                >
                  <p className="font-semibold text-sm text-black dark:text-white mb-1">
                    {INVOICE_TYPE_LABELS[t]}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {INVOICE_TYPE_COLUMNS[t].join(' · ')}
                  </p>
                </button>
              ))}
            </div>
          )}

          {/* Step 2: Form */}
          {step === 'form' && (
            <div className="space-y-5">
              {/* Header fields */}
              <div>
                <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Invoice Header</h3>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Invoice #" value={invoiceNumber} onChange={setInvoiceNumber} />
                  <Field label="Date" type="date" value={invoiceDate} onChange={setInvoiceDate} />
                  <Field label="Client Name" value={clientNameField} onChange={setClientNameField} />
                  <Field label="Company Name" value={companyName} onChange={setCompanyName} />
                  <Field label="GSTIN" value={clientGstin} onChange={setClientGstin} />
                  <Field label="Eway Bill No" value={ewayBillNo} onChange={setEwayBillNo} />
                  <Field label="Billing Address" value={billingAddress} onChange={setBillingAddress} />
                  <Field label="Shipping Address" value={shippingAddress} onChange={setShippingAddress} />
                  <Field label="Tag / Comment" value={comment} onChange={setComment} />
                </div>
              </div>

              {invoiceType === 'final' && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Dispatch From</h3>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Dispatch From — Name" value={dispatchFromName} onChange={setDispatchFromName} />
                    <Field label="Dispatch From — GSTIN" value={dispatchFromGstin} onChange={setDispatchFromGstin} />
                    <Field label="Dispatch From — Address" value={dispatchFromAddress} onChange={setDispatchFromAddress} />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <Field label="Discount (₹, before GST)" value={discount} onChange={setDiscount} type="number" />
              </div>

              {/* GST — printed as tax rows for every invoice type */}
              <div>
                <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Billing Location</h3>
                <div className="flex gap-2">
                  {(['within', 'outside'] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setGstLocation(opt)}
                      className={`flex-1 rounded-lg border-2 py-2 px-3 text-sm font-medium transition-colors ${
                        gstLocation === opt
                          ? 'border-yellow-500 bg-yellow-50 dark:bg-yellow-900/20 text-yellow-700 dark:text-yellow-400'
                          : 'border-gray-200 dark:border-slate-600 text-gray-600 dark:text-gray-300 hover:border-yellow-300'
                      }`}
                      aria-pressed={gstLocation === opt}
                    >
                      {opt === 'within' ? 'Within Haryana' : 'Outside Haryana'}
                      <span className="block text-xs font-normal mt-0.5 opacity-70">
                        {invoiceType === 'monocarton'
                          ? (opt === 'within' ? 'SGST 2.5% + CGST 2.5%' : 'IGST 5%')
                          : (opt === 'within' ? 'SGST 9% + CGST 9%' : 'IGST 18%')}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Type-specific extras */}
              {invoiceType === 'product_simple' && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Extras</h3>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Shipping Cost (₹)" value={shippingCost} onChange={setShippingCost} type="number" />
                  </div>
                </div>
              )}
              {(invoiceType === 'product_batch' || invoiceType === 'printing' || invoiceType === 'monocarton') && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Extras</h3>
                  <div className="grid grid-cols-2 gap-3">
                    {invoiceType === 'product_batch' && (
                      <Field label="Processing Charge Rate (₹/unit)" value={processingChargeRate} onChange={setProcessingChargeRate} type="number" />
                    )}
                    <Field label="Advance to be paid (%)" value={advanceRate} onChange={setAdvanceRate} type="number" />
                  </div>
                </div>
              )}
              {invoiceType === 'final' && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Extras</h3>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Processing Charge Rate (₹/unit)" value={processingChargeRate} onChange={setProcessingChargeRate} type="number" />
                    <Field label="Shipment (₹)" value={shippingCost} onChange={setShippingCost} type="number" />
                    <Field label="Advance Paid (₹)" value={advanceReceived} onChange={setAdvanceReceived} type="number" />
                  </div>
                </div>
              )}

              {/* Line items */}
              {(invoiceType === 'product_batch' || invoiceType === 'final') ? (
                <>
                  <div>
                    <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Product Details</h3>
                    <ItemsTable
                      rows={items.map((item, idx) => ({ item, idx })).filter((r) => r.item.category !== 'service')}
                      fields={activeFields}
                      computedFields={computedFields}
                      invoiceType={invoiceType}
                      setItem={setItem}
                      removeItem={removeItem}
                    />
                    <button
                      onClick={addProductRow}
                      className="mt-2 text-xs text-yellow-600 dark:text-yellow-400 hover:underline"
                    >+ Add product row</button>
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Services</h3>
                    <ItemsTable
                      rows={items.map((item, idx) => ({ item, idx })).filter((r) => r.item.category === 'service')}
                      fields={['item_name', 'hsn', 'rate_per_item', 'qty']}
                      computedFields={['Amount']}
                      invoiceType={invoiceType}
                      setItem={setItem}
                      removeItem={removeItem}
                    />
                    <button
                      onClick={addServiceRow}
                      className="mt-2 text-xs text-yellow-600 dark:text-yellow-400 hover:underline"
                    >+ Add service row</button>
                  </div>
                </>
              ) : (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Line Items</h3>
                  <ItemsTable
                    rows={items.map((item, idx) => ({ item, idx }))}
                    fields={activeFields}
                    computedFields={computedFields}
                    invoiceType={invoiceType}
                    setItem={setItem}
                    removeItem={removeItem}
                  />
                  <button
                    onClick={addItem}
                    className="mt-2 text-xs text-yellow-600 dark:text-yellow-400 hover:underline"
                  >+ Add row</button>
                </div>
              )}

              {error && (
                <p className="text-red-500 text-sm" role="alert">{error}</p>
              )}
            </div>
          )}

          {/* Step 3: Preview */}
          {step === 'preview' && previewUrl && (
            <div className="space-y-2">
              <iframe
                src={previewUrl}
                title="Invoice preview"
                className="w-full h-[70vh] border border-gray-200 dark:border-slate-600 rounded-lg"
              />
              {error && (
                <p className="text-red-500 text-sm" role="alert">{error}</p>
              )}
            </div>
          )}

          {/* Step 3a: Generating */}
          {step === 'generating' && (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <div className="w-8 h-8 border-4 border-yellow-400 border-t-transparent rounded-full animate-spin" />
              <p className="text-sm text-gray-500 dark:text-gray-400">Generating PDF and uploading to Drive…</p>
            </div>
          )}

          {/* Step 3b: Done */}
          {step === 'done' && result && (
            <div className="flex flex-col items-center justify-center py-10 gap-4">
              <div className="w-12 h-12 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center text-2xl">✓</div>
              <p className="font-semibold text-black dark:text-white">{result.invoice_number}</p>
              <p className="text-sm text-gray-500 dark:text-gray-400">{result.invoice_type_label}</p>
              {result.drive_url && (
                <a
                  href={result.drive_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 rounded-lg bg-yellow-500 text-white text-sm font-semibold hover:bg-yellow-600 transition-colors"
                >
                  Open PDF ↗
                </a>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 px-6 py-4 border-t border-black/10 dark:border-white/10 shrink-0">
          {step === 'template' && (
            <>
              <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-gray-300 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700 text-black dark:text-white">
                Cancel
              </button>
              <button
                onClick={async () => {
                  setItems(buildInitialItems(invoiceType, billingInfo))
                  try {
                    const res = await crmApi.nextInvoiceNumber({ invoice_type: invoiceType, date: invoiceDate })
                    setInvoiceNumber(res.data.invoice_number)
                  } catch {
                    // Suggestion is best-effort — the field stays editable either way.
                  }
                  setStep('form')
                }}
                className="px-4 py-2 text-sm rounded-lg bg-yellow-500 text-white font-semibold hover:bg-yellow-600"
              >
                Next →
              </button>
            </>
          )}
          {step === 'form' && (
            <>
              {!draftInvoice && (
                <button onClick={() => { setError(''); setStep('template') }} className="px-4 py-2 text-sm rounded-lg border border-gray-300 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700 text-black dark:text-white">
                  ← Back
                </button>
              )}
              <button
                onClick={handleSaveDraft}
                disabled={savingDraft}
                className="px-4 py-2 text-sm rounded-lg border border-gray-300 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700 text-black dark:text-white disabled:opacity-50"
              >
                {savingDraft ? 'Saving…' : 'Save as Draft'}
              </button>
              <button
                onClick={handlePreview}
                className="px-4 py-2 text-sm rounded-lg bg-yellow-500 text-white font-semibold hover:bg-yellow-600"
              >
                Preview →
              </button>
            </>
          )}
          {step === 'preview' && (
            <>
              <button onClick={() => { setError(''); setStep('form') }} className="px-4 py-2 text-sm rounded-lg border border-gray-300 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700 text-black dark:text-white">
                ← Edit
              </button>
              <button
                onClick={handleConfirm}
                className="px-4 py-2 text-sm rounded-lg bg-yellow-500 text-white font-semibold hover:bg-yellow-600"
              >
                Confirm & Save
              </button>
            </>
          )}
          {step === 'done' && (
            <button
              onClick={() => { onDone(result!); onClose() }}
              className="px-4 py-2 text-sm rounded-lg bg-yellow-500 text-white font-semibold hover:bg-yellow-600"
            >
              Done
            </button>
          )}
        </div>
      </div>

      {draftToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-[60] bg-green-600 text-white text-sm font-medium px-4 py-3 rounded shadow-lg"
        >
          ✓ {draftToast}
        </div>
      )}
    </div>
  )
}

function ItemsTable({
  rows, fields, computedFields, invoiceType, setItem, removeItem,
}: {
  rows: { item: InvoiceItem; idx: number }[]
  fields: (keyof InvoiceItem)[]
  computedFields: ('Amount' | 'Payable')[]
  invoiceType: InvoiceType
  setItem: (idx: number, key: keyof InvoiceItem, val: string) => void
  removeItem: (idx: number) => void
}) {
  return (
    <TopScrollTable className="">
      <table className="w-full text-xs border border-gray-200 dark:border-slate-600 rounded">
        <thead>
          <tr className="bg-yellow-50 dark:bg-yellow-900/20">
            {fields.map((f) => (
              <th key={f} className="px-2 py-1 text-left font-semibold text-yellow-700 dark:text-yellow-400 border-b border-gray-200 dark:border-slate-600 whitespace-nowrap">
                {fieldLabel(f, invoiceType)}
              </th>
            ))}
            {computedFields.map((label) => (
              <th key={label} className="px-2 py-1 text-left font-semibold text-yellow-700 dark:text-yellow-400 border-b border-gray-200 dark:border-slate-600 whitespace-nowrap">
                {label}
              </th>
            ))}
            <th className="px-2 py-1 w-8" />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ item, idx }) => (
            <tr key={idx} className="border-b border-gray-100 dark:border-slate-700 last:border-0">
              {fields.map((f) => (
                <td key={f} className="px-1 py-1">
                  <input
                    className="w-full border border-gray-200 dark:border-slate-600 rounded px-1.5 py-1 text-xs bg-white dark:bg-slate-700 text-black dark:text-white focus:outline-none focus:ring-1 focus:ring-yellow-400 min-w-[60px]"
                    value={String(item[f] ?? '')}
                    onChange={(e) => setItem(idx, f, e.target.value)}
                    type={['rate_per_item', 'qty', 'size_ml'].includes(f) ? 'number' : 'text'}
                    min={0}
                  />
                </td>
              ))}
              {computedFields.map((label) => (
                <td key={label} className="px-1 py-1 whitespace-nowrap">
                  {label === 'Payable' ? (
                    <input
                      className="w-full border border-gray-200 dark:border-slate-600 rounded px-1.5 py-1 text-xs bg-white dark:bg-slate-700 text-black dark:text-white focus:outline-none focus:ring-1 focus:ring-yellow-400 min-w-[70px]"
                      value={String(payableValue(item))}
                      onChange={(e) => setItem(idx, 'payable', e.target.value)}
                      type="number"
                      min={0}
                      aria-label={`Payable for row ${idx + 1}`}
                    />
                  ) : (
                    <span className="px-1 text-gray-700 dark:text-gray-300">{fmtCurrency(computeAmount(item))}</span>
                  )}
                </td>
              ))}
              <td className="px-1 py-1 text-center">
                {rows.length > 1 && (
                  <button
                    onClick={() => removeItem(idx)}
                    className="text-red-400 hover:text-red-600 text-sm leading-none"
                    aria-label="Remove row"
                  >×</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TopScrollTable>
  )
}

function Field({
  label, value, onChange, type = 'text',
}: {
  label: string; value: string; onChange: (v: string) => void; type?: string
}) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-gray-500 dark:text-gray-400 mb-0.5">{label}</label>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full border border-gray-200 dark:border-slate-600 rounded-lg px-3 py-1.5 text-sm bg-white dark:bg-slate-700 text-black dark:text-white focus:outline-none focus:ring-1 focus:ring-yellow-400"
      />
    </div>
  )
}
