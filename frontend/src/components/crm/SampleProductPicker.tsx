import { useState } from 'react'
import { Modal } from '@/components/crm/Modal'
import type { SampleProduct } from '@/types/crm'

interface Props {
  products: SampleProduct[]
  onConfirm: (ids: string[]) => void
  onClose: () => void
}

export function SampleProductPicker({ products, onConfirm, onClose }: Props) {
  const [chosen, setChosen] = useState<string[]>([])
  const toggle = (id: string) =>
    setChosen((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])

  return (
    <Modal title="Add to Sample Tracker" onClose={onClose}>
      <fieldset className="space-y-2">
        <legend className="text-sm text-black/60 dark:text-slate-400 mb-2">
          Choose which requirement products to add.
        </legend>
        {products.map((p) => (
          <label key={p.id} className="flex gap-3 items-start rounded border border-black/10 dark:border-white/10 p-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 accent-mustard"
              checked={chosen.includes(p.id)}
              onChange={() => toggle(p.id)}
            />
            <span className="text-sm">
              <span className="block font-medium text-black dark:text-white">{p.product_type || '—'}</span>
              <span className="block text-black/60 dark:text-slate-400">{p.product_details}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex justify-end gap-2 mt-5">
        <button type="button" onClick={onClose} className="btn-secondary text-sm px-4">Cancel</button>
        <button
          type="button"
          onClick={() => onConfirm(chosen)}
          disabled={chosen.length === 0}
          className="btn-primary text-sm px-4 disabled:opacity-40"
        >
          Add
        </button>
      </div>
    </Modal>
  )
}
