export type ThemePreference = 'light' | 'dark' | 'system'

const THEME_STORAGE_KEY = 'cesta.theme'

export function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') return 'system'
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  } catch {
    // localStorage can be unavailable in private, embedded, or policy-restricted contexts.
    return 'system'
  }
}

export function storeTheme(preference: ThemePreference) {
  if (typeof window !== 'undefined') {
    try {
      if (preference === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY)
      else window.localStorage.setItem(THEME_STORAGE_KEY, preference)
    } catch {
      // The active theme still applies for this session when persistence is blocked or full.
    }
  }
  applyTheme(preference)
}

export function applyTheme(preference: ThemePreference) {
  if (typeof document === 'undefined') return
  if (preference === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', preference)
}

/** Applied before the first render so the shell never flashes the wrong theme. */
export function applyStoredTheme() {
  applyTheme(readStoredTheme())
}
