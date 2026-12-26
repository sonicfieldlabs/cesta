import { useLayoutEffect, useRef, type ReactNode } from 'react'

interface Tabs<T extends string> {
  id: string
  values: readonly T[]
  value: T
}

interface TabListProps<T extends string> extends Tabs<T> {
  label: string
  className: string
  tabClassName?: string
  onChange: (next: T) => void | boolean
  children: (value: T) => ReactNode
}

export function TabList<T extends string>({
  id,
  values,
  value,
  label,
  className,
  tabClassName,
  onChange,
  children,
}: TabListProps<T>) {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const container = list.current
    const selected = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!container || !selected) return
    const reveal = () => {
      const bounds = container.getBoundingClientRect()
      const tab = selected.getBoundingClientRect()
      if (tab.left < bounds.left) container.scrollLeft += tab.left - bounds.left
      else if (tab.right > bounds.right) container.scrollLeft += tab.right - bounds.right
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(container)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [value, values.length])

  function activate(next: T) {
    // An editor may reject the switch to protect a draft.
    const target = onChange(next) === false ? value : next
    document.getElementById(`${id}-tab-${target}`)?.focus()
  }

  return (
    <div ref={list} role="tablist" aria-label={label} className={className}>
      {values.map((entry, index) => (
        <button
          key={entry}
          type="button"
          role="tab"
          id={`${id}-tab-${entry}`}
          aria-controls={`${id}-panel-${entry}`}
          aria-selected={value === entry}
          tabIndex={value === entry ? 0 : -1}
          data-selected={value === entry}
          className={tabClassName}
          onClick={() => activate(entry)}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return
            let next: number
            switch (event.key) {
              case 'ArrowRight':
                next = (index + 1) % values.length
                break
              case 'ArrowLeft':
                next = (index + values.length - 1) % values.length
                break
              case 'Home':
                next = 0
                break
              case 'End':
                next = values.length - 1
                break
              default:
                return
            }
            event.preventDefault()
            activate(values[next]!)
          }}
        >
          {children(entry)}
        </button>
      ))}
    </div>
  )
}

// Keep all aria-controls targets present without mounting inactive editors or media.
export function TabPanels<T extends string>({
  id,
  values,
  value,
  className,
  children,
}: Tabs<T> & { className?: string; children: ReactNode }) {
  return values.map((entry) => (
    <div
      key={entry}
      role="tabpanel"
      id={`${id}-panel-${entry}`}
      aria-labelledby={`${id}-tab-${entry}`}
      hidden={entry !== value}
      tabIndex={entry === value ? 0 : -1}
      className={entry === value ? className : undefined}
    >
      {entry === value && children}
    </div>
  ))
}
