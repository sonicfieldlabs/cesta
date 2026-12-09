import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { cloneSeedItems } from '@cesta/testing'
import { MediaSurface } from '../src/components/MediaSurface.js'

const fixture = cloneSeedItems().find((item) => item.audioAssets.length > 0)!.audioAssets[0]!

describe('media identity in playback', () => {
  it('seeks the actual asset by keyboard with slider semantics', async () => {
    const user = userEvent.setup()
    render(
      <MediaSurface
        asset={fixture}
        locale="en"
        mediaBaseUrl="/demo"
        sources={{ audioUrl: '/recording.wav' }}
      />,
    )
    const slider = screen.getByRole('slider', { name: 'Seek audio waveform' })
    slider.focus()
    await user.keyboard('{ArrowRight}')
    expect(slider).toHaveAttribute('aria-valuenow', '5000')
    await user.keyboard('{End}')
    expect(slider).toHaveAttribute('aria-valuenow', String(fixture.durationMs))
  })

  it('never substitutes a demonstration asset for an unresolved recording', () => {
    const asset = {
      ...fixture,
      ingestStatus: 'metadata_only' as const,
      storageUri: 'browser-session://missing',
    }
    const { container } = render(
      <MediaSurface asset={asset} locale="en" mediaBaseUrl="/demo" sources={{}} />,
    )
    expect(container.querySelector('audio')?.hasAttribute('src')).toBe(false)
    expect(screen.getByText('Audio file unavailable in this session')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled()
    expect(screen.queryByText('Original preserved')).not.toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
  })
})
