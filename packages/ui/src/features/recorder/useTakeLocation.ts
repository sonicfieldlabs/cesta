import { useEffect, useRef, useState } from 'react'
import type { TakeCoordinates } from './takeStore.js'

interface FixState {
  coordinates?: Required<TakeCoordinates>
  previous?: TakeCoordinates
  locating?: boolean
  error?: 'geolocationUnavailable' | 'recorderLocationFailed'
}

/** Only coordinates in the current review may enter the journal or the saved Item. */
export function useTakeLocation() {
  const [fix, setFix] = useState<FixState>({})
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )

  function reset(coordinates?: TakeCoordinates | null) {
    request.current++
    // An old recovery copy without a timestamp cannot establish when it was measured.
    if (!coordinates) setFix({})
    else if (
      coordinates.capturedAt &&
      Number.isFinite(Date.parse(coordinates.capturedAt)) &&
      coordinates.accuracyM !== undefined &&
      Number.isFinite(coordinates.accuracyM) &&
      coordinates.accuracyM >= 0
    ) {
      setFix({
        coordinates: {
          ...coordinates,
          capturedAt: coordinates.capturedAt,
          accuracyM: coordinates.accuracyM,
        },
      })
    } else setFix({ previous: coordinates })
  }

  function capture() {
    const token = ++request.current
    const previous = fix.coordinates ?? fix.previous
    function failed() {
      if (token !== request.current) return
      request.current++
      setFix({ previous, error: 'recorderLocationFailed' })
    }
    try {
      if (!navigator.geolocation) {
        setFix({ previous, error: 'geolocationUnavailable' })
        return
      }
      setFix({ previous, locating: true })
      navigator.geolocation.getCurrentPosition(
        ({ coords, timestamp }) => {
          if (token !== request.current) return
          if (
            !Number.isFinite(new Date(timestamp).getTime()) ||
            !Number.isFinite(coords.accuracy) ||
            coords.accuracy < 0 ||
            !Number.isFinite(coords.latitude) ||
            Math.abs(coords.latitude) > 90 ||
            !Number.isFinite(coords.longitude) ||
            Math.abs(coords.longitude) > 180
          ) {
            failed()
            return
          }
          request.current++
          setFix({
            coordinates: {
              lat: coords.latitude,
              lng: coords.longitude,
              accuracyM: coords.accuracy,
              capturedAt: new Date(timestamp).toISOString(),
            },
          })
        },
        failed,
        { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 },
      )
    } catch {
      failed()
    }
  }
  return { ...fix, capture, reset }
}
