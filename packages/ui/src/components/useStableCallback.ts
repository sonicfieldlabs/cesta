import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A function whose identity never changes and which always calls the latest `callback`. Rows and
 * clips wrapped in `memo` receive it so a parent re-render does not re-render every row. Call it
 * from event handlers only, not during render.
 */
export function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(callback)
  useLayoutEffect(() => {
    latest.current = callback
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}
