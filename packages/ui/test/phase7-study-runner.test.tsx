import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CANONICAL_EXERCISES } from '../src/features/study/canonicalExercises.js'
import { ExerciseRunner } from '../src/features/study/ExerciseRunner.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderRunner(onClose = vi.fn()) {
  render(
    <ExerciseRunner
      exercise={CANONICAL_EXERCISES[0]!}
      projects={[]}
      items={[]}
      locale="en"
      lexiconIndex={new Map()}
      onClose={onClose}
    />,
  )
  return onClose
}

describe('exercise runner', () => {
  it('closes at once with nothing typed, and asks first when a response was typed', () => {
    const onClose = renderRunner()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    cleanup()

    const guarded = renderRunner()
    const response = screen.getAllByRole('textbox').find((node) => node.tagName === 'TEXTAREA')!
    fireEvent.change(response, { target: { value: 'Two doves and a compressor.' } })

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(guarded).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Discard the response')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()

    fireEvent.click(screen.getByRole('presentation'))
    expect(guarded).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close exercise' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(guarded).toHaveBeenCalledOnce()
  })

  it('counts elapsed wall-clock time, not timer ticks', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(new Date('2026-12-08T10:00:00.000Z'))
    renderRunner()
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }))
    // A backgrounded tab may run no interval at all for a while; the clock still catches up.
    vi.setSystemTime(new Date('2026-12-08T10:01:30.000Z'))
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(screen.getByText(/Elapsed: 01:30/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    vi.setSystemTime(new Date('2026-12-08T10:05:00.000Z'))
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.getByText(/Elapsed: 01:30/)).toBeInTheDocument()
  })
})
