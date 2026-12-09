import { StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { isStableId } from '@cesta/domain'
import { PublicProjectApp } from '@cesta/ui/public'

export function renderPublicApp(root: Root, pathname: string) {
  const id = /^\/public\/projects\/([^/]+)\/?$/u.exec(pathname)?.[1]
  root.render(
    <StrictMode>
      {id && isStableId(id) ? (
        <PublicProjectApp projectId={id} />
      ) : (
        <main className="public-project public-project--message">
          <p role="alert">This public Cesta project is unavailable.</p>
        </main>
      )}
    </StrictMode>,
  )
}
