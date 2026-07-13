'use client'

import React, { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { deleteUserAction, updateUserRoleAction, resetUser2FAAction } from '@/app/actions/admin'
import { isSuperAdmin } from '@/lib/roles'
import { RoleBadge, StatusBadge, Badge } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'
import Link from 'next/link'

export default function AdminTable({ profiles, viewerRole }: { profiles: any[]; viewerRole?: string }) {
  const router = useRouter()
  const canSuper = isSuperAdmin(viewerRole)
  const { open: openUser } = useAdminUserModal()
  const [loading, setLoading] = useState<string | null>(null)
  const [isMounted, setIsMounted] = useState(false)

  useEffect(() => {
    setIsMounted(true)
  }, [])

  // 0. URL helper for subdomain routing
  const getFullUrl = (subdomain: string, path: string = '') => {
    if (!isMounted || typeof window === 'undefined') return path
    const host = window.location.host
    const protocol = window.location.protocol
    
    // Remove current subdomain if exists to get base domain
    let baseDomain = host
    if (host.includes('craftopia.work')) {
      baseDomain = 'craftopia.work'
    } else if (host.includes('localhost')) {
      // test.localhost:3000 -> localhost:3000
      const parts = host.split('.')
      if (parts.length > 1) {
        baseDomain = parts[parts.length - 1]
      }
    }
    
    return `${protocol}//${subdomain}.${baseDomain}${path}`
  }
  
  const [modalConfig, setModalConfig] = useState<{
    isOpen: boolean;
    type: 'role' | 'delete' | 'reset2fa' | null;
    targetId: string | null;
    targetName: string | null;
    targetRole: string | null;
    selectedRole: string;
  }>({
    isOpen: false,
    type: null,
    targetId: null,
    targetName: null,
    targetRole: null,
    selectedRole: 'creator'
  })

  const openRoleModal = (id: string, name: string, role: string) => {
    setModalConfig({ isOpen: true, type: 'role', targetId: id, targetName: name, targetRole: role, selectedRole: role })
  }

  const openDeleteModal = (id: string, name: string) => {
    setModalConfig({ isOpen: true, type: 'delete', targetId: id, targetName: name, targetRole: null, selectedRole: '' })
  }

  const openReset2FAModal = (id: string, name: string) => {
    setModalConfig({ isOpen: true, type: 'reset2fa', targetId: id, targetName: name, targetRole: null, selectedRole: '' })
  }

  const closeModal = () => {
    setModalConfig({ isOpen: false, type: null, targetId: null, targetName: null, targetRole: null, selectedRole: '' })
  }

  const confirmAction = async () => {
    if (!modalConfig.targetId) return
    const id = modalConfig.targetId

    try {
      setLoading(id)
      if (modalConfig.type === 'delete') {
        const res = await deleteUserAction(id)
        if (res?.error) alert(`오류: ${res.error}`)
      } else if (modalConfig.type === 'role') {
        const res = await updateUserRoleAction(id, modalConfig.selectedRole)
        if (res?.error) alert(`오류: ${res.error}`)
      } else if (modalConfig.type === 'reset2fa') {
        const res = await resetUser2FAAction(id)
        if (res?.error) {
          alert(`오류: ${res.error}`)
        } else {
          alert('해당 사용자의 2FA 보안 설정이 성공적으로 초기화되었습니다.')
        }
      }
    } catch (err: any) {
      alert(`오류: ${err.message || '서버 통신 실패'}`)
    } finally {
      setLoading(null)
      closeModal()
      router.refresh()
    }
  }

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left align-middle border-collapse">
          <thead className="bg-neutral-50 text-neutral-500 border-b border-neutral-200 text-xs tracking-wide">
            <tr>
              <th className="px-6 py-3 font-semibold">크리에이터 닉네임</th>
              <th className="px-6 py-3 font-semibold">디스코드 / 이메일</th>
              <th className="px-6 py-3 font-semibold">권한 (Role)</th>
              <th className="px-6 py-3 font-semibold">제재 상태</th>
              <th className="px-6 py-3 font-semibold">2차 보안 (2FA)</th>
              <th className="px-6 py-3 font-semibold">가입일</th>
              <th className="px-6 py-3 font-semibold text-right">관리 작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 bg-white text-neutral-600">
            {profiles && profiles.map((profile: any) => (
              <tr key={profile.id} className="hover:bg-blue-50/50 transition-colors">
                  <td className="px-6 py-4">
                    <button
                      onClick={() => openUser({ id: profile.id, name: profile.creator_name })}
                      type="button"
                      className="font-bold text-neutral-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 transition-colors text-left focus:outline-none group flex items-center gap-1.5"
                      title="클릭하여 상세 정보 확인"
                    >
                      <span>{profile.creator_name}</span>
                      <span className="text-neutral-400 font-normal group-hover:text-blue-500 transition-colors">({profile.display_name})</span>
                      <svg className="w-3.5 h-3.5 text-neutral-400 group-hover:text-blue-500 opacity-0 group-hover:opacity-100 transform scale-90 group-hover:scale-100 transition-all duration-300" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </svg>
                    </button>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-xs font-medium text-neutral-900">{profile.discord_username || profile.discord_id || '-'}</div>
                    <div className="text-xs text-neutral-400">{profile.email}</div>
                  </td>
                  <td className="px-6 py-4">
                    <RoleBadge role={profile.role} />
                  </td>
                  <td className="px-6 py-4">
                    <StatusBadge
                      status={profile.status}
                      suspendedUntil={profile.suspended_until}
                      mutedUntil={profile.muted_until}
                    />
                  </td>
                  <td className="px-6 py-4">
                    {profile.two_factor_enabled ? (
                      <div className="flex items-center gap-2">
                        <Badge tone="success" dot>활성화</Badge>
                        <button
                          onClick={() => openReset2FAModal(profile.id, profile.creator_name)}
                          type="button"
                          className="px-1.5 py-0.5 bg-amber-50 hover:bg-amber-100 text-amber-600 border border-amber-200/40 rounded-md text-[9px] font-bold transition-all"
                          title="2FA 강제 초기화"
                        >
                          초기화
                        </button>
                      </div>
                    ) : (
                      <Badge tone="neutral">미설정</Badge>
                    )}
                  </td>
                  <td className="px-6 py-4 tabular-nums text-xs">
                  {isMounted ? new Date(profile.created_at).toLocaleDateString() : ''}
                  </td>
                  <td className="px-6 py-4 text-right space-x-3">
                    <Link
                      href={`/adminpage/users/${profile.id}`}
                      className="text-violet-600 hover:text-violet-800 hover:underline font-bold text-[11px] uppercase"
                    >
                      상세 관리
                    </Link>
                    <a
                      href={getFullUrl(profile.creator_name, '/dashboard')}
                      target="_blank"
                      className="text-neutral-600 hover:text-neutral-900 hover:underline font-bold text-[11px] uppercase"
                    >
                      대시보드
                    </a>
                    {canSuper && (
                      <>
                        <button
                          onClick={() => openRoleModal(profile.id, profile.creator_name, profile.role)}
                          disabled={loading === profile.id}
                          className="text-blue-600 hover:text-blue-800 hover:underline font-bold text-[11px] uppercase disabled:opacity-50"
                        >
                          권한수정
                        </button>
                        <button
                          onClick={() => openDeleteModal(profile.id, profile.creator_name)}
                          disabled={loading === profile.id}
                          className="text-red-500 hover:text-red-700 hover:underline font-bold text-[11px] uppercase disabled:opacity-50"
                        >
                          삭제
                        </button>
                      </>
                    )}
                  </td>
              </tr>
            ))}
          </tbody>
        </table>
        
        {(!profiles || profiles.length === 0) && (
          <div className="p-10 text-center text-neutral-400 font-medium">데이터가 없습니다.</div>
        )}
      </div>

      {/* Custom Modal */}
      {modalConfig.isOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
            <div className={`p-6 border-b ${
              modalConfig.type === 'delete' 
                ? 'border-red-100 bg-red-50' 
                : modalConfig.type === 'reset2fa' 
                  ? 'border-amber-100 bg-amber-50' 
                  : 'border-blue-100 bg-blue-50'
            }`}>
              <h3 className={`text-lg font-black tracking-tight ${
                modalConfig.type === 'delete' 
                  ? 'text-red-600' 
                  : modalConfig.type === 'reset2fa' 
                    ? 'text-amber-700' 
                    : 'text-blue-600'
              }`}>
                {modalConfig.type === 'delete' 
                  ? '계정 영구 삭제' 
                  : modalConfig.type === 'reset2fa' 
                    ? '2차 보안(2FA) 초기화' 
                    : '권한 설정'}
              </h3>
            </div>
            <div className="p-6 text-neutral-700 font-medium text-sm leading-relaxed">
              {modalConfig.type === 'delete' ? (
                <>정말로 <span className="font-bold text-black">{modalConfig.targetName}</span> 사용자를 삭제하시겠습니까?<br/><span className="text-red-500 mt-2 block text-xs font-bold">이 작업은 취소할 수 없으며 모든 데이터가 날아갑니다.</span></>
              ) : modalConfig.type === 'reset2fa' ? (
                <>정말로 <span className="font-bold text-black">{modalConfig.targetName}</span> 사용자의 2차 OTP 보안 설정을 해제(초기화)하시겠습니까?<br/><span className="text-amber-600 mt-2 block text-xs font-bold">초기화 시 해당 사용자는 OTP 2차 인증 없이 비밀번호만으로 즉시 로그인할 수 있게 됩니다.</span></>
              ) : (
                <div className="space-y-4">
                  <p><span className="font-bold text-black">{modalConfig.targetName}</span> 님의 역할을 선택하세요.</p>
                  <div>
                    <label className="block text-xs font-bold text-neutral-500 uppercase tracking-wider mb-2">새로운 권한 (Role)</label>
                    <select
                      value={modalConfig.selectedRole}
                      onChange={(e) => setModalConfig({ ...modalConfig, selectedRole: e.target.value })}
                      className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="official">Official (공식 크리에이터)</option>
                      <option value="creator">Creator (일반 크리에이터)</option>
                      <option value="user">User (일반 사용자)</option>
                      <option value="manager">Manager (중간 관리자/스태프)</option>
                      <option value="admin">Admin (최종 관리자)</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
            <div className="p-4 bg-neutral-50 border-t border-neutral-100 flex justify-end gap-3">
              <button 
                onClick={closeModal}
                disabled={loading !== null}
                className="px-4 py-2 text-sm font-bold text-neutral-500 bg-white border border-neutral-200 hover:bg-neutral-50 rounded-lg transition-colors disabled:opacity-50"
              >
                취소
              </button>
              <button 
                onClick={confirmAction}
                disabled={loading !== null || (modalConfig.type === 'role' && modalConfig.selectedRole === modalConfig.targetRole)}
                className={`px-4 py-2 text-sm font-bold text-white rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 ${
                  modalConfig.type === 'delete' 
                    ? 'bg-red-600 hover:bg-red-700' 
                    : modalConfig.type === 'reset2fa' 
                      ? 'bg-amber-600 hover:bg-amber-700' 
                      : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {loading === modalConfig.targetId ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin block"></span> 처리중...
                  </>
                ) : (
                  modalConfig.type === 'delete' 
                    ? '삭제하기' 
                    : modalConfig.type === 'reset2fa' 
                      ? '초기화하기' 
                      : '저장하기'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
