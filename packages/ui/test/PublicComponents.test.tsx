import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicItemProjection } from '@cesta/export'
import { PublicPlayer } from '../src/public/PublicPlayer.js'
import { PublicProjectApp } from '../src/public/PublicProjectApp.js'
import { PublicProjectMap } from '../src/public/PublicProjectMap.js'

const publicItem: PublicItemProjection = {
  id: 'urn:uuid:019c0000-0000-7000-8000-000000000201',
  projectId: 'urn:uuid:019c0000-0000-7000-8000-000000000202',
  title: 'Rain on zinc roofing',
  summary: 'A short public excerpt.',
  status: 'published',
  visibility: 'public',
  language: 'en',
  tags: ['rain'],
  contributors: [],
  audioAssets: [
    {
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000203',
      role: 'web_preview',
      mimeType: 'audio/ogg',
      fileSizeBytes: 42,
      sha256: 'a'.repeat(64),
    },
  ],
  listeningRecords: [],
  locations: [],
  rights: {
    license: 'CC-BY-4.0',
    publicationAllowed: true,
    publicLocationPolicy: 'hidden',
  },
  createdAt: '2026-08-10T00:00:00.000Z',
  updatedAt: '2026-08-10T00:00:00.000Z',
  publishedAt: '2026-08-10T00:00:00.000Z',
  revision: 3,
}

afterEach(() => vi.unstubAllGlobals())

describe('public embed components', () => {
  it('plays only the supplied public derivative URL and presents its license', () => {
    const { container } = render(
      <PublicPlayer item={publicItem} assetUrl={(id) => `/safe/${id}`} />,
    )

    expect(screen.getByRole('heading', { name: publicItem.title })).toBeInTheDocument()
    expect(container.querySelector('audio')).toHaveAttribute(
      'src',
      `/safe/${publicItem.audioAssets[0]!.id}`,
    )
    expect(screen.getByText('CC BY 4.0')).toBeInTheDocument()
  })

  it('recovers when an unavailable derivative is retried or another Item is selected', async () => {
    const user = userEvent.setup()
    const second = {
      ...publicItem,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000204' as typeof publicItem.id,
      title: 'Another recording',
      audioAssets: [
        {
          ...publicItem.audioAssets[0]!,
          id: 'urn:uuid:019c0000-0000-7000-8000-000000000205' as typeof publicItem.id,
        },
      ],
    }
    const view = render(<PublicPlayer item={publicItem} assetUrl={(id) => `/safe/${id}`} />)
    fireEvent.error(view.container.querySelector('audio')!)
    expect(screen.getByText(/could not be loaded/i)).toBeInTheDocument()
    expect(view.container.querySelector('audio')).toBeNull()
    await user.click(screen.getByRole('button', { name: /retry audio/i }))
    expect(view.container.querySelector('audio')).toHaveAttribute(
      'src',
      `/safe/${publicItem.audioAssets[0]!.id}`,
    )
    fireEvent.error(view.container.querySelector('audio')!)
    view.rerender(<PublicPlayer item={second} assetUrl={(id) => `/safe/${id}`} />)
    expect(view.container.querySelector('audio')).toHaveAttribute(
      'src',
      `/safe/${second.audioAssets[0]!.id}`,
    )
    expect(screen.queryByText(/could not be loaded/i)).not.toBeInTheDocument()
  })

  it('does not initialize a map when publication geometry is absent', () => {
    render(<PublicProjectMap items={[publicItem]} />)
    expect(screen.getByText('No publication geometry is available.')).toBeInTheDocument()
  })

  it('uses one API base for project data and audio while switching public language', async () => {
    const user = userEvent.setup()
    const fetchProject = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          project: {
            title: { en: 'Public sounds', es: 'Sonidos públicos' },
            description: { en: 'Listen here', es: 'Escuche aquí' },
            defaultLanguage: 'en',
            slug: 'public-sounds',
          },
          items: [publicItem],
        },
      }),
    }))
    vi.stubGlobal('fetch', fetchProject)
    const view = render(
      <PublicProjectApp projectId={publicItem.projectId} apiBaseUrl="/custom/v1" />,
    )
    expect(await screen.findByRole('heading', { name: 'Public sounds' })).toBeInTheDocument()
    expect(fetchProject).toHaveBeenCalledWith(
      `/custom/v1/public/projects/${encodeURIComponent(publicItem.projectId)}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(view.container.querySelector('audio')).toHaveAttribute(
      'src',
      `/custom/v1/public/assets/${encodeURIComponent(publicItem.audioAssets[0]!.id)}/content`,
    )
    await user.click(screen.getByRole('button', { name: 'Español' }))
    expect(screen.getByRole('heading', { name: 'Sonidos públicos' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Descargar datos' })).toBeInTheDocument()
    view.rerender(<PublicProjectApp projectId={publicItem.projectId} apiBaseUrl="/another/v1" />)
    await waitFor(() =>
      expect(view.container.querySelector('audio')).toHaveAttribute(
        'src',
        `/another/v1/public/assets/${encodeURIComponent(publicItem.audioAssets[0]!.id)}/content`,
      ),
    )
    expect(screen.getByRole('heading', { name: 'Public sounds' })).toBeInTheDocument()
  })

  it('renders human/machine authorship badges, epistemic summaries, and public visual attachments', () => {
    const richItem: PublicItemProjection = {
      ...publicItem,
      attachments: [
        {
          id: 'urn:uuid:019c0000-0000-7000-8000-000000000299',
          kind: 'image',
          mimeType: 'image/jpeg',
          fileSizeBytes: 2048,
          sha256: 'b'.repeat(64),
          width: 400,
          height: 300,
          caption: 'Zinc roof gutter in heavy rain',
          altText: 'Raindrops splashing on a corrugated roof',
          order: 0,
        },
      ],
      listeningRecords: [
        {
          id: 'urn:uuid:019c0000-0000-7000-8000-000000000288',
          actorKind: 'human',
          body: 'Low rumble before the shower peaked.',
          language: 'en',
          visibility: 'public',
          epistemicSummary: ['heard', 'context'],
          createdAt: '2026-08-10T00:00:00.000Z',
          updatedAt: '2026-08-10T00:00:00.000Z',
        },
        {
          id: 'urn:uuid:019c0000-0000-7000-8000-000000000289',
          actorKind: 'agent',
          body: 'Spectral centroid peaked around 3.2 kHz.',
          language: 'en',
          visibility: 'public',
          epistemicSummary: ['measured'],
          createdAt: '2026-08-10T00:01:00.000Z',
          updatedAt: '2026-08-10T00:01:00.000Z',
        },
      ],
    }

    render(
      <PublicPlayer
        item={richItem}
        assetUrl={(id) => `/safe/audio/${id}`}
        attachmentUrl={(id) => `/safe/attachments/${id}`}
      />,
    )

    expect(screen.getByText('human record')).toBeInTheDocument()
    expect(screen.getByText('machine record')).toBeInTheDocument()
    expect(screen.getByText('Heard')).toBeInTheDocument()
    expect(screen.getByText('Measured')).toBeInTheDocument()
    const image = screen.getByRole('img', { name: 'Raindrops splashing on a corrugated roof' })
    expect(image).toHaveAttribute(
      'src',
      '/safe/attachments/urn:uuid:019c0000-0000-7000-8000-000000000299',
    )
    expect(screen.getByText('Zinc roof gutter in heavy rain')).toBeInTheDocument()
  })
})
