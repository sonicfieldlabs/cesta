import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react'

class ArchiveList {
  readonly fields = new Map<string, unknown>()
  scroll?: { top: number; left: number }[]
  focus?: string

  rememberScroll(elements: Element[]) {
    this.scroll = elements.map((element) => ({ top: element.scrollTop, left: element.scrollLeft }))
  }

  rememberAction(action: HTMLElement | null) {
    this.focus = action?.dataset.archiveOpen
    if (action?.dataset.archiveItem) this.fields.set('selectedId', action.dataset.archiveItem)
  }
}

// Mounted workstation only. Queries and filter values never go into URLs,
// browser history, persistent storage, or another Library's lists.
export function archiveLists(scope: string) {
  return {
    scope,
    library: new ArchiveList(),
    sounds: new ArchiveList(),
    listening: new ArchiveList(),
  }
}

export const ArchiveListContext = createContext<ArchiveList | null>(null)

export function useListField<T>(key: string, initial: T | (() => T)) {
  const list = useContext(ArchiveListContext)
  const [value, setValue] = useState<T>(() => {
    if (list?.fields.has(key)) return list.fields.get(key) as T
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  useLayoutEffect(() => {
    list?.fields.set(key, value)
  }, [key, list, value])
  return [value, setValue] as const
}

export function useListPosition<T extends HTMLElement>() {
  const list = useContext(ArchiveListContext)
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const root = ref.current
    if (!root || !list) return
    const scrollers = () => [
      document.scrollingElement ?? document.documentElement,
      ...root.querySelectorAll('.library-panel, .item-table-wrap, .inspector-scroll'),
    ]
    if (list.scroll) {
      scrollers().forEach((element, index) => {
        const position = list.scroll?.[index]
        if (!position) return
        element.scrollTop = position.top
        element.scrollLeft = position.left
      })
    }
    if (list.focus) {
      // A filtered-out or deleted result must not transfer focus to another Item's action.
      const target =
        [...root.querySelectorAll<HTMLElement>('[data-archive-open]')].find(
          (element) => element.dataset.archiveOpen === list.focus,
        ) ?? root.querySelector<HTMLInputElement>('.search-field input')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    return () => list.rememberScroll(scrollers())
  }, [list])

  function onClickCapture(event: MouseEvent<T>) {
    if (!list || !(event.target instanceof Element)) return
    const action = event.target.closest<HTMLElement>('[data-archive-open]')
    list.rememberAction(action)
  }
  return { ref, onClickCapture }
}
