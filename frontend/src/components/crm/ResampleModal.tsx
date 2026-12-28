import { useEffect, useRef, useState } from 'react'
import type { ResampleSample } from '@/types/crm'

interface Props {
  cycleFrom: number
  mode?: 'resample' | 'reject'
  onConfirm: (reason: string, sampleIds?: string[], sampleFeedback?: Record<string, string>) => Promise<void>
  /** Resample only: the booked samples to tick. */
  loadSamples?: () => Promise<ResampleSample[]>
  onClose: () => void
}

export default function ResampleModal({ cycleFrom, mode = 'resample', onConfirm, onClose, loadSamples }: Props) {
  // null while loading
  const [samples, setSamples] = useState<ResampleSample[] | null>(loadSamples ? null : [])
  const [chosen, setChosen] = useState<string[]>([])
  const [reason, setReason] = useState('')
  // Feedback typed for each ticked sample, keyed by sample id.
  const [feedback, setFeedback] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    loadSamples?.()
      .then(setSamples)
      .catch(() => setError('Could not load the booked samples. Close this and try again.'))
  }, [])

  const toggle = (id: string) =>
    setChosen((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  const needsChoice = samples === null || (samples.length > 0 && chosen.length === 0)

  const handleConfirm = async () => {
    if (!reason.trim()) {
      setError('Please enter a reason before confirming.')
      textareaRef.current?.focus()
      return
    }
    setError('')
    setSaving(true)
    try {
      const sampleFeedback = Object.fromEntries(
        chosen.map((id) => [id, (feedback[id] ?? '').trim()]).filter(([, text]) => text),
      )
      await onConfirm(reason.trim(), chosen.length ? chosen : undefined, chosen.length ? sampleFeedback : undefined)
    } catch {
      setError('Failed to submit. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="resample-title">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl p-6 space-y-4">

        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center shrink-0" aria-hidden="true">
            <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" aria-hidden="true" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
            </svg>
          </div>
          <div>
            <h2 id="resample-title" className="text-base font-bold text-black dark:text-white">
              {mode === 'reject' ? 'Confirm Sample Rejected — No Resample' : `Confirm Resample — Cycle ${cycleFrom + 1}`}
            </h2>
            <p className="text-sm text-black/60 dark:text-slate-400 mt-0.5">
              {mode === 'reject'
                ? 'This ends the sample phase — no further resample cycle will be started. Enter the reason below.'
                : 'This will start a new development cycle. Enter the reason below — it will be visible to all team members.'}
            </p>
          </div>
        </div>

        {samples && samples.length > 0 && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-black/70 dark:text-slate-300 mb-2">
              Samples to resample <span aria-hidden="true" className="text-red-500">*</span>
            </legend>
            {samples.map((s) => (
              <div
                key={s.id}
                className={`rounded-lg border p-4 ${chosen.includes(s.id) ? 'border-mustard bg-mustard/5' : 'border-black/10 dark:border-white/10'}`}
              >
                <label className="flex gap-3 items-start cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5 accent-mustard"
                    checked={chosen.includes(s.id)}
                    onChange={() => toggle(s.id)}
                  />
                  <span className="text-base">
                    <span className="block font-semibold text-black dark:text-white">{s.product_type || '—'} · {s.sample_batch_code}</span>
                    <span className="block text-sm text-black/60 dark:text-slate-400">{s.product_details}</span>
                  </span>
                </label>
                {chosen.includes(s.id) && (
                  <div className="mt-3 pl-8">
                    <label htmlFor={`feedback-${s.id}`} className="block text-xs font-semibold text-black/60 dark:text-slate-400 mb-1">
                      Feedback for this sample
                    </label>
                    <textarea
                      id={`feedback-${s.id}`}
                      value={feedback[s.id] ?? ''}
                      onChange={(e) => setFeedback((prev) => ({ ...prev, [s.id]: e.target.value }))}
                      rows={3}
                      placeholder="What was wrong with this sample?"
                      className="w-full text-sm border border-black/20 dark:border-white/20 rounded-lg px-3 py-2 bg-white dark:bg-slate-800 text-black dark:text-white placeholder-black/30 dark:placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-mustard resize-y"
                    />
                  </div>
                )}
              </div>
            ))}
          </fieldset>
        )}
        {samples && samples.length === 0 && loadSamples && (
          <p className="text-xs text-black/60 dark:text-slate-400">No Sample Tracker rows are linked to this project, so none will be added.</p>
        )}

        <div>
          <label htmlFor="resample-reason" className="block text-xs font-semibold text-black/60 dark:text-slate-400 mb-1">
            Reason {mode === 'reject' ? 'for rejection' : 'for resampling'} <span aria-hidden="true" className="text-red-500">*</span>
          </label>
          <textarea
            id="resample-reason"
            ref={textareaRef}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            autoFocus
            rows={4}
            aria-required="true"
            placeholder={mode === 'reject' ? 'e.g. Client no longer wants to proceed with this product…' : 'e.g. Texture too thick, client requested lighter consistency…'}
            className="w-full text-sm border border-black/20 dark:border-white/20 rounded-lg px-3 py-2 bg-white dark:bg-slate-800 text-black dark:text-white placeholder-black/30 dark:placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-mustard resize-none"
          />
        </div>

        {error && <p className="text-xs text-red-500" role="alert">{error}</p>}

        <div className="flex gap-3 pt-1">
          <button
            onClick={onClose}
            disabled={saving}
            className="flex-1 py-2.5 text-sm border border-black/20 dark:border-white/20 rounded-xl text-black dark:text-white hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-mustard"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={saving || !reason.trim() || needsChoice}
            className="flex-1 py-2.5 text-sm bg-amber-600 hover:bg-amber-700 text-white font-medium rounded-xl disabled:opacity-40 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2"
          >
            {saving ? 'Submitting…' : mode === 'reject' ? 'Confirm Rejection' : 'Confirm Resample'}
          </button>
        </div>
      </div>
    </div>
  )
}
