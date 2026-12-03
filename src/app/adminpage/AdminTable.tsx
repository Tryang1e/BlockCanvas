'use client'

import { useId, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import type { Profile } from '@prisma/client'
import { ChevronLeft, ChevronRight, ExternalLink, RotateCcw, Search, Users, X } from 'lucide-react'
import { deleteUserAction, updateUserRoleAction, resetUser2FAAction } from '@/app/actions/admin'
import { isSuperAdmin, roleLabel, type WebRole } from '@/lib/roles'
import { RoleBadge, StatusBadge, Badge, Button, EmptyState } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'
import { useAdminCreatorHref } from '@/components/admin/useAdminCreatorHref'
import styles from './AdminTable.module.css'

type AdminProfile = Pick<Profile,
  'id' | 'creator_name' | 'display_name' | 'email' | 'discord_id' | 'discord_username' |
  'minecraft_username' | 'minecraft_nick' | 'minecraft_uuid' | 'role' | 'status' |
  'suspended_until' | 'muted_until' | 'two_factor_enabled' | 'created_at'
>
type SortOrder = 'newest' | 'oldest' | 'name'
const PAGE_SIZE = 20
const ROLES: WebRole[] = ['user', 'lite', 'creator', 'official', 'manager', 'admin']
const nameOrder = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' })
const normalize = (value: string) => value.normalize('NFKC').toLowerCase()

export default function AdminTable({ profiles, viewerRole }: { profiles: AdminProfile[]; viewerRole?: string }) {
  const router = useRouter()
  const canSuper = isSuperAdmin(viewerRole)
  const { open: openUser } = useAdminUserModal()
  const [loading, setLoading] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [role, setRole] = useState('all')
  const [sort, setSort] = useState<SortOrder>('newest')
  const [page, setPage] = useState(1)
  const creatorHref = useAdminCreatorHref()
  const tableRegion = useRef<HTMLDivElement>(null)
  const id = useId()

  const filteredProfiles = useMemo(() => {
    const terms = normalize(query).trim().split(/\s+/).filter(Boolean)
    return profiles.filter((profile) => {
      if (role !== 'all' && profile.role.toLowerCase() !== role) return false
      if (!terms.length) return true
      const searchable = normalize([
        profile.creator_name, profile.display_name, profile.email, profile.discord_username,
        profile.discord_id, profile.minecraft_username, profile.minecraft_nick, profile.minecraft_uuid,
      ].filter(Boolean).join(' '))
      return terms.every((term) => searchable.includes(term))
    }).sort((a, b) => {
      if (sort === 'name') return nameOrder.compare(a.creator_name, b.creator_name) || a.id.localeCompare(b.id)
      const difference = new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      return (sort === 'oldest' ? -difference : difference) || nameOrder.compare(a.creator_name, b.creator_name)
    })
  }, [profiles, query, role, sort])

  const roleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const profile of profiles) {
      const key = profile.role.toLowerCase()
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return counts
  }, [profiles])
  const pageCount = Math.max(1, Math.ceil(filteredProfiles.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const firstIndex = (currentPage - 1) * PAGE_SIZE
  const visibleProfiles = filteredProfiles.slice(firstIndex, firstIndex + PAGE_SIZE)
  const hasFilters = !!query.trim() || role !== 'all'
  const hasChanges = !!query || role !== 'all' || sort !== 'newest'

  function resetFilters() {
    setQuery('')
    setRole('all')
    setSort('newest')
    setPage(1)
  }

  function changePage(next: number) {
    setPage(next)
    tableRegion.current?.focus({ preventScroll: true })
    tableRegion.current?.scrollIntoView({ block: 'start', behavior: 'auto' })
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
    } catch (err: unknown) {
      alert(`오류: ${err instanceof Error ? err.message : '서버 통신 실패'}`)
    } finally {
      setLoading(null)
      closeModal()
      router.refresh()
    }
  }

  return (
    <>
      <div className={styles.directory}>
        <div className={styles.toolbar}>
          <div className={styles.searchField}>
            <label htmlFor={`${id}-query`}>회원 검색</label>
            <div className={styles.searchInput}>
              <Search size={16} aria-hidden="true" />
              <input
                id={`${id}-query`}
                type="search"
                value={query}
                onChange={(event) => { setQuery(event.target.value); setPage(1) }}
                placeholder="닉네임, 이메일, 디스코드, 마인크래프트"
                autoComplete="off"
              />
              {query && <button type="button" aria-label="검색어 지우기" onClick={() => { setQuery(''); setPage(1) }}><X size={15} aria-hidden="true" /></button>}
            </div>
          </div>
          <div className={styles.selectField}>
            <label htmlFor={`${id}-role`}>역할</label>
            <select id={`${id}-role`} value={role} onChange={(event) => { setRole(event.target.value); setPage(1) }}>
              <option value="all">전체 역할</option>
              {ROLES.map((value) => <option key={value} value={value}>{roleLabel(value)} ({roleCounts.get(value) || 0})</option>)}
            </select>
          </div>
          <div className={styles.selectField}>
            <label htmlFor={`${id}-sort`}>정렬</label>
            <select id={`${id}-sort`} value={sort} onChange={(event) => { setSort(event.target.value as SortOrder); setPage(1) }}>
              <option value="newest">최근 가입순</option>
              <option value="oldest">오래된 가입순</option>
              <option value="name">닉네임순</option>
            </select>
          </div>
          <Button type="button" variant="ghost" size="sm" className={styles.resetButton} onClick={resetFilters} disabled={!hasChanges}>
            <RotateCcw size={13} aria-hidden="true" />초기화
          </Button>
        </div>

        <div className={styles.resultBar}>
          <p role="status" aria-live="polite" aria-atomic="true">
            {hasFilters ? <><strong>검색 결과 {filteredProfiles.length.toLocaleString('ko-KR')}명</strong><span> / 전체 {profiles.length.toLocaleString('ko-KR')}명</span></> : <strong>전체 {profiles.length.toLocaleString('ko-KR')}명</strong>}
          </p>
          {filteredProfiles.length > 0 && <span>{firstIndex + 1}–{Math.min(firstIndex + PAGE_SIZE, filteredProfiles.length)}번째 · {PAGE_SIZE}명씩</span>}
        </div>

        {visibleProfiles.length ? <>
          <p className={styles.scrollHint}>표가 잘리면 좌우로 스크롤해 관리 작업을 확인하세요.</p>
          <div ref={tableRegion} className={styles.tableScroll} tabIndex={0} role="region" aria-label="회원 목록 표, 좌우로 스크롤할 수 있습니다">
            <table className={styles.table}>
              <caption className={styles.srOnly}>회원 정보와 관리 작업. {currentPage} / {pageCount}페이지</caption>
              <colgroup>
                <col className={styles.memberColumn} /><col className={styles.contactColumn} /><col className={styles.roleColumn} />
                <col className={styles.statusColumn} /><col className={styles.securityColumn} /><col className={styles.dateColumn} /><col className={styles.actionColumn} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">회원 닉네임</th>
                  <th scope="col">디스코드 / 이메일</th>
                  <th scope="col">역할</th>
                  <th scope="col">제재 상태</th>
                  <th scope="col">2차 보안 (2FA)</th>
                  <th scope="col">가입일</th>
                  <th scope="col">관리 작업</th>
                </tr>
              </thead>
              <tbody>
                {visibleProfiles.map((profile) => (
                  <tr key={profile.id}>
                    <td>
                      <button
                        onClick={() => openUser({ id: profile.id, name: profile.creator_name })}
                        type="button"
                        className={styles.memberButton}
                        aria-label={`${profile.creator_name} 회원 상세 정보 보기`}
                        title={profile.creator_name}
                      >
                        <span className={styles.memberName}>{profile.creator_name}</span>
                        {profile.display_name && <span className={styles.displayName}>{profile.display_name}</span>}
                      </button>
                      {(profile.minecraft_nick || profile.minecraft_username) && <span className={styles.minecraftName} title={profile.minecraft_username || undefined}>MC · {profile.minecraft_nick || profile.minecraft_username}</span>}
                    </td>
                    <td>
                      <div className={styles.discordName}>{profile.discord_username || profile.discord_id || '연동 안 됨'}</div>
                      <div className={styles.email}>{profile.email || '이메일 없음'}</div>
                    </td>
                    <td><RoleBadge role={profile.role} /></td>
                    <td><StatusBadge status={profile.status} suspendedUntil={profile.suspended_until} mutedUntil={profile.muted_until} /></td>
                    <td>
                      {profile.two_factor_enabled ? (
                        <div className={styles.security}>
                          <Badge tone="success" dot>활성화</Badge>
                          <button
                            onClick={() => openReset2FAModal(profile.id, profile.creator_name)}
                            disabled={loading === profile.id}
                            type="button"
                            className={styles.resetSecurity}
                            title="2FA 강제 초기화"
                          >초기화</button>
                        </div>
                      ) : <Badge tone="neutral">미설정</Badge>}
                    </td>
                    <td className={styles.date}>{new Date(profile.created_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}</td>
                    <td>
                      <div className={styles.actions}>
                        <Link href={`/adminpage/users/${profile.id}`} className={styles.primaryAction}>상세 관리</Link>
                        <a href={creatorHref(profile.creator_name, 'dashboard')} target="_blank" rel="noopener noreferrer">대시보드<ExternalLink size={11} aria-hidden="true" /></a>
                        {canSuper && <>
                          <button type="button" onClick={() => openRoleModal(profile.id, profile.creator_name, profile.role)} disabled={loading === profile.id}>권한 수정</button>
                          <button type="button" className={styles.deleteAction} onClick={() => openDeleteModal(profile.id, profile.creator_name)} disabled={loading === profile.id}>삭제</button>
                        </>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.pagination}>
            <span>{currentPage} / {pageCount}페이지</span>
            <nav aria-label="회원 목록 페이지">
              <Button type="button" variant="secondary" size="sm" disabled={currentPage === 1} onClick={() => changePage(currentPage - 1)}>
                <ChevronLeft size={14} aria-hidden="true" />이전
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={currentPage === pageCount} onClick={() => changePage(currentPage + 1)}>
                다음<ChevronRight size={14} aria-hidden="true" />
              </Button>
            </nav>
          </div>
        </> : (
          <EmptyState
            icon={<Users size={28} />}
            title={hasFilters ? '조건에 맞는 회원이 없습니다.' : '아직 등록된 회원이 없습니다.'}
            description={hasFilters ? '검색어를 줄이거나 역할을 전체로 바꿔 보세요.' : '가입한 회원이 여기에 표시됩니다.'}
            action={hasChanges ? <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>검색·필터 초기화</Button> : undefined}
          />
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
                      <option value="lite">Lite (라이트 · 포트폴리오 없음)</option>
                      <option value="user">User (일반 사용자)</option>
                      <option value="manager">Manager (중간 관리자/스태프)</option>
                      <option value="admin">Admin (최종 관리자)</option>
                    </select>
                    <p className="mt-1.5 text-[11px] text-neutral-400">수동 지정한 역할은 구독 만료와 무관하게 유지됩니다(구독 승격 표식 해제). 기간제로 주려면 유저 상세의 구독 관리를 이용하세요.</p>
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
