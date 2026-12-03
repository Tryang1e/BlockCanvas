'use client'

import { useAdminUserModal } from './AdminUserModal'

export default function AdminUserButton({ name, className, title = `${name} 사용자 정보 열기` }: {
  name: string
  className?: string
  title?: string
}) {
  const { open } = useAdminUserModal()

  return <button type="button" className={className} title={title} aria-label={title} aria-haspopup="dialog" onClick={() => open({ name })}>
    {name}
  </button>
}
