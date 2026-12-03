'use client'

import { useSyncExternalStore } from 'react'
import { adminCreatorHref, type AdminCreatorDestination } from '@/lib/adminUserLinks'

const subscribe = () => () => {}
const browserOrigin = () => window.location.origin
const serverOrigin = () => ''

export function useAdminCreatorHref() {
  const origin = useSyncExternalStore(subscribe, browserOrigin, serverOrigin)
  return (creatorName: string, destination: AdminCreatorDestination) =>
    adminCreatorHref(creatorName, destination, origin)
}
