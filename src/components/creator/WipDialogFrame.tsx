'use client'

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

export default function WipDialogFrame({ atlas, theme, labelledBy, onClose, children }: {
  atlas: boolean
  theme: CSSProperties
  labelledBy: string
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (!atlas || !element) return
    element.showModal()
    element.querySelector<HTMLInputElement>('[data-wip-autofocus]')?.focus({ preventScroll: true })
    return () => element.close()
  }, [atlas])

  if (atlas) return <dialog ref={dialog} className="at-wip-modal" data-wip-dialog="atlas" data-lenis-prevent="true"
    style={theme} aria-labelledby={labelledBy} onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const box = event.currentTarget.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose()
    }}>
    {children}
  </dialog>

  return <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-sm pointer-events-auto" data-lenis-prevent="true">
    <div className="bg-[#181818] border border-neutral-800 rounded-xl max-w-md w-full mx-4 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col animate-in fade-in zoom-in-95 duration-200 font-sans text-left">
      {children}
    </div>
  </div>
}
