import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Wraps a wide table so its horizontal scrollbar sits above it instead of below.
 *  The bar stays at the top of the window while you scroll down a long table. */
interface Props {
  children: ReactNode
  /** Classes for the outer box. Pass '' for no border. */
  className?: string
  /** Set when the table also scrolls up and down inside a limited height, e.g. 'max-h-48'. */
  bodyClassName?: string
}

export default function TopScrollTable({
  children, className = 'rounded border border-black/10 dark:border-white/10', bodyClassName,
}: Props) {
  const barRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ content: 0, visible: 0 })

  // Keep the bar's length matched to the table, including when rows or the window change.
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => setSize({ content: body.scrollWidth, visible: body.clientWidth })
    const observer = new ResizeObserver(measure)
    const watch = () => {
      observer.observe(body)
      if (body.firstElementChild) observer.observe(body.firstElementChild)
      measure()
    }
    // The content can be swapped later, e.g. a "Loading" line replaced by the table.
    const swaps = new MutationObserver(watch)
    swaps.observe(body, { childList: true })
    watch()
    return () => { observer.disconnect(); swaps.disconnect() }
  }, [])

  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft
  }

  return (
    <div className={className}>
      <div
        ref={barRef}
        className="top-scrollbar sticky top-0 z-10 bg-white dark:bg-slate-900"
        hidden={size.content <= size.visible}
        onScroll={() => follow(barRef.current, bodyRef.current)}
        tabIndex={-1}
        aria-hidden="true"
      >
        <div style={{ width: size.content, height: 1 }} />
      </div>
      <div
        ref={bodyRef}
        className={bodyClassName ? `overflow-auto no-x-scrollbar ${bodyClassName}` : 'overflow-x-auto no-scrollbar'}
        onScroll={() => follow(bodyRef.current, barRef.current)}
      >
        {children}
      </div>
    </div>
  )
}
