'use client'

import { useSyncExternalStore } from 'react'

type Preference = 'system' | 'play' | 'pause'
const KEY = 'atlas-background-motion'
const EVENT = 'atlas-background-motion-change'
const QUERY = '(prefers-reduced-motion: reduce)'
let fallbackPreference: Preference = 'system'

function readPreference(): Preference {
  try {
    const value = sessionStorage.getItem(KEY)
    return value === 'play' || value === 'pause' ? value : fallbackPreference
  } catch { return fallbackPreference }
}

function subscribePreference(notify: () => void) {
  window.addEventListener(EVENT, notify)
  window.addEventListener('storage', notify)
  return () => { window.removeEventListener(EVENT, notify); window.removeEventListener('storage', notify) }
}

function subscribeMedia(notify: () => void) {
  const media = window.matchMedia(QUERY)
  media.addEventListener('change', notify)
  return () => media.removeEventListener('change', notify)
}

/** A visitor may opt into background motion without changing system or section motion. */
export function useAtlasBackgroundMotion() {
  const preference = useSyncExternalStore(subscribePreference, readPreference, () => 'system' as Preference)
  // The server cannot know the media preference. Keep motion off until resolved,
  // but don't mistake that temporary safe state for an actual reduced-motion choice.
  const mediaPreference = useSyncExternalStore<boolean | null>(subscribeMedia, () => window.matchMedia(QUERY).matches, () => null)
  const motionPreferenceReady = mediaPreference !== null
  const reduced = mediaPreference ?? true
  const paused = preference === 'pause' || (preference === 'system' && reduced)

  const toggle = () => {
    const next = paused ? 'play' : 'pause'
    fallbackPreference = next
    try { sessionStorage.setItem(KEY, next) } catch { /* The tab can still control motion without storage. */ }
    window.dispatchEvent(new Event(EVENT))
  }

  return { preference, reduced, motionPreferenceReady, paused, toggle, allowMotion: motionPreferenceReady && (!reduced || preference !== 'system') }
}
