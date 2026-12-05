'use client'

import { useCallback, useSyncExternalStore } from 'react'

const subscribeToHydration = () => () => {}
const hydratedSnapshot = () => true
const serverSnapshot = () => false

/** Keep server and hydration renders identical before enabling browser-only UI. */
export function useHydrated() {
  return useSyncExternalStore(subscribeToHydration, hydratedSnapshot, serverSnapshot)
}

/** Subscribe to the browser's media state instead of copying it into an effect. */
export function useMediaQuery(query: string, serverValue = false) {
  const subscribe = useCallback((notify: () => void) => {
    const media = window.matchMedia?.(query)
    if (!media) return () => {}
    media.addEventListener('change', notify)
    return () => media.removeEventListener('change', notify)
  }, [query])
  const getSnapshot = useCallback(() => window.matchMedia?.(query).matches ?? serverValue, [query, serverValue])
  const getServerSnapshot = useCallback(() => serverValue, [serverValue])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

const subscribeToVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}
const visibleSnapshot = () => !document.hidden
const visibleServerSnapshot = () => true

export function usePageVisible() {
  return useSyncExternalStore(subscribeToVisibility, visibleSnapshot, visibleServerSnapshot)
}

const subscribeToViewport = (notify: () => void) => {
  window.addEventListener('resize', notify)
  return () => window.removeEventListener('resize', notify)
}
const viewportSnapshot = () => `${window.innerWidth}:${window.innerHeight}`
const viewportServerSnapshot = () => '0:0'

export function useViewportSize() {
  const snapshot = useSyncExternalStore(subscribeToViewport, viewportSnapshot, viewportServerSnapshot)
  const [width, height] = snapshot.split(':').map(Number)
  return { width, height }
}
