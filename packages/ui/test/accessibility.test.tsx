import { useState } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../src/components/useModalFocusTrap.js'
import { createDefaultEq } from '../src/features/item/audioEq.js'
import { EqModal } from '../src/features/item/EqModal.js'
import { MapPicker } from '../src/features/map/MapPicker.js'
import { boundsCentre, type MapPickerValue } from '../src/features/map/mapPickerUtils.js'
import { CustomExerciseModal } from '../src/features/study/CustomExerciseModal.js'

const t = (key: Parameters<typeof translate>[1]) => translate('en', key)

vi.mock('../src/features/map/MapCanvas.js', async () => {
  const { useEffect, useRef } = await import('react')
  return {
    MapCanvas: ({
      onBoundsChange,
    }: {
      onBoundsChange: (bounds: { west: number; south: number; east: number; north: number }) => void
    }) => {
      // Like the real map: one report once the view has loaded.
      const reported = useRef(false)
      useEffect(() => {
        if (reported.current) return
        reported.current = true
        onBoundsChange({ west: -75.8, south: 6.0, east: -75.6, north: 6.2 })
      }, [onBoundsChange])
      return <div role="application" aria-label="Mock picker map" tabIndex={0} />
    },
  }
})

afterEach(cleanup)

function EqHarness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open EQ
      </button>
      {open && (
        <EqModal
          eq={createDefaultEq()}
          bypassed={false}
          locale="en"
          onChange={() => undefined}
          onToggleBypass={() => undefined}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

describe('modal focus', () => {
  it('moves focus into the EQ dialog, wraps Tab inside it, closes on Escape and returns focus', async () => {
    const user = userEvent.setup()
    render(<EqHarness />)
    const opener = screen.getByRole('button', { name: 'Open EQ' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: t('parametricEq') })
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))

    // Tab through more elements than the dialog holds: focus never leaves it.
    for (let i = 0; i < 60; i += 1) {
      await user.tab()
      expect(dialog).toContainElement(document.activeElement as HTMLElement)
    }
    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('brings focus that left the dialog back on the next Tab', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button type="button">Behind</button>
        <CustomExerciseModal locale="en" onClose={() => undefined} onSubmit={() => undefined} />
      </>,
    )
    const dialog = screen.getByRole('dialog')
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
    screen.getByRole('button', { name: 'Behind' }).focus()
    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('lets only the innermost of two open dialogs answer Escape', async () => {
    const user = userEvent.setup()
    const closeOuter = vi.fn()
    const closeInner = vi.fn()
    function Dialog({ name, onClose }: { name: string; onClose: () => void }) {
      const ref = useModalFocusTrap<HTMLDivElement>(true, onClose)
      return (
        <div ref={ref} role="dialog" aria-modal="true" aria-label={name}>
          <button type="button">{name} action</button>
        </div>
      )
    }
    render(
      <>
        <Dialog name="Outer" onClose={closeOuter} />
        <Dialog name="Inner" onClose={closeInner} />
      </>,
    )
    await user.keyboard('{Escape}')
    expect(closeInner).toHaveBeenCalledOnce()
    expect(closeOuter).not.toHaveBeenCalled()
  })
})

function PickerHarness({ onValue }: { onValue: (value: MapPickerValue) => void }) {
  const [value, setValue] = useState<MapPickerValue>({
    label: '',
    privacy: 'exact',
    role: 'capture',
    source: 'manual',
  })
  return (
    <MapPicker
      value={value}
      locale="en"
      onChange={(next) => {
        setValue(next)
        onValue(next)
      }}
    />
  )
}

describe('map picker keyboard path', () => {
  it('switches geometry with the arrow keys and places points at the map centre', async () => {
    const user = userEvent.setup()
    const values: MapPickerValue[] = []
    render(<PickerHarness onValue={(value) => values.push(value)} />)

    const place = await screen.findByRole('button', { name: t('mapPickerPlaceAtCentre') })
    await waitFor(() => expect(place).toBeEnabled())
    await user.click(place)
    expect(values.at(-1)).toMatchObject({ latitude: 6.1, longitude: -75.7, source: 'manual' })

    const point = screen.getByRole('radio', { name: t('mapPickerPoint') })
    expect(point).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('radio', { name: t('mapPickerRoute') })).toHaveAttribute(
      'tabindex',
      '-1',
    )
    point.focus()
    await user.keyboard('{ArrowRight}')
    const routeRadio = screen.getByRole('radio', { name: t('mapPickerRoute') })
    expect(routeRadio).toHaveAttribute('aria-checked', 'true')
    expect(document.activeElement).toBe(routeRadio)
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(screen.getByRole('radio', { name: t('mapPickerArea') })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await user.keyboard('{ArrowRight}{ArrowRight}')

    const add = screen.getByRole('button', { name: t('mapPickerAddAtCentre') })
    await user.click(add)
    await user.click(add)
    expect(values.at(-1)?.shape).toEqual({
      type: 'LineString',
      coordinates: [
        [-75.7, 6.1],
        [-75.7, 6.1],
      ],
    })
  })

  it('finds the centre of a view across the antimeridian', () => {
    expect(boundsCentre({ west: 170, south: -10, east: 200, north: 10 })).toEqual([-175, 0])
    expect(boundsCentre({ west: -75.8, south: 6, east: -75.6, north: 6.2 })).toEqual([-75.7, 6.1])
  })
})
