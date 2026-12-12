import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
} from 'react'
import { claimAudioFocus, type AudioFocusClaim } from './audioFocus.js'

/** Native controls, including remote Play, participate in the workstation transport. */
export const FocusedAudio = forwardRef<HTMLAudioElement, ComponentPropsWithoutRef<'audio'>>(
  function FocusedAudio({ onPlay, ...props }, ref) {
    const element = useRef<HTMLAudioElement>(null)
    const claim = useRef<AudioFocusClaim | null>(null)
    useImperativeHandle(ref, () => element.current!, [])
    useLayoutEffect(() => {
      const audio = element.current!
      function release() {
        claim.current?.release()
        claim.current = null
      }
      const events = ['pause', 'ended', 'error', 'emptied']
      for (const event of events) audio.addEventListener(event, release)
      return () => {
        for (const event of events) audio.removeEventListener(event, release)
        if (!audio.paused) audio.pause()
        release()
      }
    }, [props.src])
    return (
      <audio
        {...props}
        ref={element}
        onPlay={(event) => {
          const audio = event.currentTarget
          claim.current = claimAudioFocus('media', () => audio.pause(), { source: audio })
          if (!claim.current) {
            audio.pause()
            return
          }
          onPlay?.(event)
        }}
      />
    )
  },
)
