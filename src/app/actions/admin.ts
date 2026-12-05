'use server'

import { prisma } from '@/lib/prisma'
import { cookies, headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { hashPassword } from '@/lib/hash'
import { deleteUserPhysicalFiles } from '@/lib/file-delete'
import { signSession } from '@/lib/session'
import { roleToLpGroup, isSuperAdmin, isAdminPanelAccess, hasEmailLogin } from '@/lib/roles'
import { setMinecraftLuckPermsGroup } from '@/lib/minecraft'
import { requireStaff, requireSuperAdmin, currentAdminIdentity, assertCanActOn } from '@/lib/admin-auth'
import { invalidateEconomyConfig } from '@/lib/economyConfig'

async function getDynamicConfig() {
  const host = (await headers()).get('host') || 'craftopia.work'
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1')
  const isDev = process.env.NODE_ENV !== 'production'
  
  const protoHeader = (await headers()).get('x-forwarded-proto')
  const protocol = protoHeader === 'https' ? 'https' : 'http'
  
  return {
    isLocal,
    isDev,
    protocol,
    baseDomain: isLocal ? 'localhost:3000' : 'craftopia.work',
    // 터널 개발 환경(craftopia.work)에서는 서브도메인 간 세션 공유를 위해 쿠키 도메인을 '.craftopia.work'로 설정하고, 순수 localhost인 경우에만 도메인을 생략합니다.
    cookieDomain: isLocal ? undefined : '.craftopia.work'
  }
}

// 공용 회원 상세 모달용 — id/닉네임/이메일 중 하나로 프로필을 해석해 직렬화 반환.
// 게시물·문의·경제 등 유저가 등장하는 어디서든 동일한 상세 모달을 띄우기 위한 조회 진입점(requireStaff 게이트).
export async function getAdminUserProfile(ref: { id?: string | null; name?: string | null; email?: string | null }) {
  try {
    await requireStaff()
    const where = ref.id
      ? { id: ref.id }
      : ref.name
        ? { creator_name: ref.name }
        : ref.email
          ? { email: ref.email }
          : null
    if (!where) return { error: '조회 대상이 지정되지 않았습니다.' }

    const p = await prisma.profile.findFirst({
      where,
      include: { portfolios: { select: { is_published: true } } },
    })
    if (!p) return { error: '해당 사용자를 찾을 수 없습니다. (미가입 또는 삭제된 계정)' }

    const me = await currentAdminIdentity()
    return {
      canSuper: isSuperAdmin(me?.role),
      profile: {
        id: p.id,
        creator_name: p.creator_name,
        display_name: p.display_name,
        avatar_url: p.avatar_url,
        email: p.email,
        role: p.role,
        discord_id: p.discord_id,
        discord_username: p.discord_username,
        minecraft_uuid: p.minecraft_uuid,
        minecraft_username: p.minecraft_username,
        minecraft_nick: p.minecraft_nick,
        two_factor_enabled: p.two_factor_enabled,
        created_at: p.created_at.toISOString(),
        last_seen_at: p.last_seen_at ? p.last_seen_at.toISOString() : null,
        status: p.status,
        suspended_until: p.suspended_until ? p.suspended_until.toISOString() : null,
        muted_until: p.muted_until ? p.muted_until.toISOString() : null,
        portfolio_published: p.portfolios?.is_published ?? false,
      },
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : '조회 실패' }
  }
}

// 카테고리 사용량(각 카테고리를 참조하는 게시물 수) + 미분류(orphan) 집계. (#31)
export async function getCategoryUsage() {
  try {
    await requireSuperAdmin()
    const [cats, grouped, totalProjects] = await Promise.all([
      prisma.category.findMany({ orderBy: { created_at: 'asc' } }),
      prisma.project.groupBy({ by: ['category_id'], _count: { _all: true } }),
      prisma.project.count(),
    ])
    const countByKey = new Map<string, number>()
    for (const g of grouped) if (g.category_id) countByKey.set(g.category_id, g._count._all)
    const knownKeys = new Set<string>()
    const usage = cats.map((c) => {
      // category_id 는 Category.id 또는 (레거시) slug 로 저장돼 있을 수 있어 둘 다 합산.
      const byId = countByKey.get(c.id) ?? 0
      const bySlug = countByKey.get(c.slug) ?? 0
      knownKeys.add(c.id); knownKeys.add(c.slug)
      return { id: c.id, name: c.name, slug: c.slug, count: byId + bySlug }
    })
    // 어떤 카테고리에도 매칭 안 되는 category_id(고아).
    let orphan = 0
    for (const g of grouped) if (g.category_id && !knownKeys.has(g.category_id)) orphan += g._count._all
    return { success: true as const, usage, orphan, totalProjects }
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), usage: [], orphan: 0, totalProjects: 0 }
  }
}

/** 카테고리 병합 — from 의 게시물을 to 로 재배정(category_id) 후 from 삭제. (#31) */
export async function mergeCategoryAction(fromId: string, toId: string) {
  try {
    const admin = await requireSuperAdmin()
    if (fromId === toId) return { error: '같은 카테고리로는 병합할 수 없습니다.' }
    const [from, to] = await Promise.all([
      prisma.category.findUnique({ where: { id: fromId } }),
      prisma.category.findUnique({ where: { id: toId } }),
    ])
    if (!from || !to) return { error: '카테고리를 찾을 수 없습니다.' }
    // from 을 id 또는 slug 로 참조하던 게시물을 모두 to.id 로 재배정.
    const moved = await prisma.project.updateMany({ where: { category_id: { in: [from.id, from.slug] } }, data: { category_id: to.id } })
    await prisma.category.delete({ where: { id: fromId } })
    await prisma.auditLog.create({ data: { admin_name: admin, action: 'CATEGORY_MERGE', target_id: fromId, details: `'${from.name}' → '${to.name}' (게시물 ${moved.count}개 재배정)` } }).catch(() => {})
    revalidatePath('/adminpage/categories')
    return { success: true, message: `'${from.name}' 을(를) '${to.name}' 로 병합했습니다. (게시물 ${moved.count}개 이동)` }
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : '병합 실패' }
  }
}

export async function deleteUserAction(id: string) {
  try {
    const admin = await requireSuperAdmin()
    const user = await prisma.profile.findUnique({ where: { id } })
    if (!user) return { error: '대상 회원을 찾을 수 없습니다.' }

    if (user.creator_name === 'admin') return { error: '슈퍼 관리자 계정은 삭제할 수 없습니다.' }

    // 1. Delete physical files from local storage first (before DB records are gone)
    await deleteUserPhysicalFiles(id)

    // 2. Cascade delete from DB
    await prisma.profile.delete({
      where: { id }
    })

    await prisma.auditLog.create({
      data: { admin_name: admin, action: 'DELETE_USER', target_id: id, details: `Deleted user: ${user.creator_name}` }
    })

    revalidatePath('/adminpage')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: (err instanceof Error ? err.message : undefined) || '서버 처리 중 문제가 발생했습니다.' }
  }
}

const ASSIGNABLE_ROLES = ['user', 'lite', 'creator', 'official', 'manager', 'admin']

export async function updateUserRoleAction(id: string, role: string) {
  try {
    const admin = await requireSuperAdmin()
    // 역할 화이트리스트 검증 — 임의 문자열이 Profile.role 에 저장돼 롤 랭크/권한 판정이 깨지는 것을 막는다.
    if (!ASSIGNABLE_ROLES.includes(role)) {
      return { error: '알 수 없는 역할입니다.' }
    }
    // 슈퍼 관리자 계정의 역할은 변경 불가(자기 강등/타 계정 admin 남발 방지의 최소 방어).
    const existing = await prisma.profile.findUnique({
      where: { id },
      select: { creator_name: true, email: true, password: true, two_factor_enabled: true, two_factor_secret: true },
    })
    if (!existing) return { error: '대상 회원을 찾을 수 없습니다.' }
    if (existing.creator_name === 'admin') return { error: '슈퍼 관리자 계정의 역할은 변경할 수 없습니다.' }
    // 관리자·매니저는 2단계 인증을 켠 경우만 Discord 로 로그인한다 — 이메일 로그인도 2단계 인증도 없는(Discord 로만
    // 가입한) 계정을 올리면 그 사람은 다음 로그인부터 들어올 수 없다.
    if (isAdminPanelAccess(role) && !hasEmailLogin(existing) && !(existing.two_factor_enabled && existing.two_factor_secret)) {
      return { error: 'Discord로만 로그인하는 계정이에요. 관리자·매니저는 2단계 인증이 있어야 Discord로 로그인할 수 있으니, 본인이 먼저 2단계 인증을 켠 뒤에 바꿔 주세요.' }
    }
    // 관리자가 직접 지정한 역할은 '구독이 준 역할'이 아니다 → role_granted_by_sub 표식을 해제한다.
    //   · 표식이 남아 있으면 만료 스윕(subscriptionLifecycle)이 관리자 지정 역할을 구독 상태에 맞춰 되돌려버린다.
    //   · 해제 후에는 구독이 만료돼도 이 역할이 유지된다(=관리자 수동 부여는 영구). 되돌리려면 다시 지정.
    const user = await prisma.profile.update({
      where: { id },
      data: { role, role_granted_by_sub: false }
    })
    
    if (admin) {
      await prisma.auditLog.create({
        data: { admin_name: admin, action: 'UPDATE_ROLE', target_id: id, details: `Changed ${user.creator_name}'s role to ${role}` }
      })
    }

    // 웹 → 인게임: 연동된 계정이면 LuckPerms 그룹도 맞춰 변경(베스트에포트)
    if (user.minecraft_uuid) {
      const group = roleToLpGroup(role)
      if (group) {
        await setMinecraftLuckPermsGroup(user.minecraft_uuid, group).catch((e) =>
          console.warn('web→ingame role sync failed:', e instanceof Error ? e.message : String(e))
        )
      }
    }

    revalidatePath('/adminpage')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

// 🔒 최종 관리자 전용 — 포트폴리오 게시물 영구삭제(복구 불가). 스태프는 발행 토글(숨김)까지만 할 수 있다.
export async function deleteProjectAdminAction(id: string) {
  try {
    const admin = await requireSuperAdmin()
    const project = await prisma.project.findUnique({ where: { id } })
    await prisma.project.delete({
      where: { id }
    })
    
    if (project && admin) {
      await prisma.auditLog.create({
        data: { admin_name: admin, action: 'DELETE_PROJECT', target_id: id, details: `Deleted project: ${project.title}` }
      })
    }
    
    revalidatePath('/adminpage/projects')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function toggleProjectPublishAdminAction(id: string, is_published: boolean) {
  try {
    const admin = await requireStaff()
    const project = await prisma.project.update({
      where: { id },
      data: { is_published }
    })
    
    if (admin) {
      await prisma.auditLog.create({
        data: { admin_name: admin, action: 'TOGGLE_PUBLISH', target_id: id, details: `${is_published ? 'Published' : 'Hid'} project: ${project.title}` }
      })
    }
    
    revalidatePath('/adminpage/projects')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function updateSiteSettingsAction(settings: { key: string, value: string }[]) {
  try {
    await requireSuperAdmin()
    
    // We will upsert each setting
    for (const setting of settings) {
      await prisma.siteSetting.upsert({
        where: { key: setting.key },
        update: { value: setting.value },
        create: { key: setting.key, value: setting.value }
      })
    }

    // 이 액션은 임의 키를 쓸 수 있고 경제 키(blueprint_* 등 갤러리와 공유하는 것 포함)도 여기로 들어올 수 있다
    // → 경제 설정 캐시를 버린다. 관련 없는 키를 저장했어도 손해는 조회 1회뿐이라 조건 없이 부른다.
    invalidateEconomyConfig()

    revalidatePath('/adminpage/settings')
    revalidatePath('/') // Revalidate homepage to apply banner/maintenance mode changes
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function createCategoryAction(name: string, slug: string) {
  try {
    const admin = await requireSuperAdmin()
    const category = await prisma.category.create({
      data: { name, slug }
    })
    
    if (admin) {
      await prisma.auditLog.create({
        data: { admin_name: admin, action: 'CREATE_CATEGORY', target_id: category.id, details: `Created category: ${name} (${slug})` }
      })
    }
    
    revalidatePath('/adminpage/categories')
    return { success: true }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'P2002') return { error: '이미 존재하는 카테고리 이름이거나 슬러그입니다.' }
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function deleteCategoryAction(id: string) {
  try {
    const admin = await requireSuperAdmin()
    const category = await prisma.category.findUnique({ where: { id } })
    await prisma.category.delete({
      where: { id }
    })
    
    if (category && admin) {
      await prisma.auditLog.create({
        data: { admin_name: admin, action: 'DELETE_CATEGORY', target_id: id, details: `Deleted category: ${category.name}` }
      })
    }
    
    revalidatePath('/adminpage/categories')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function createUserAdminAction(formData: FormData) {
  try {
    const admin = await requireSuperAdmin()
    
    const email = formData.get('email') as string
    const password = formData.get('password') as string
    const creatorName = (formData.get('creator_name') as string).toLowerCase()
    const displayName = formData.get('display_name') as string
    const role = (formData.get('role') as string) || 'creator'

    if (!email || !password || !creatorName) {
      return { error: '이메일, 비밀번호, 닉네임(ID)은 필수입니다.' }
    }
    // 역할 화이트리스트 — updateUserRoleAction 과 동일 기준(임의 문자열이 role 에 저장되는 것 차단).
    if (!ASSIGNABLE_ROLES.includes(role)) {
      return { error: '알 수 없는 역할입니다.' }
    }

    // Check if user already exists
    const existing = await prisma.profile.findFirst({
      where: {
        OR: [
          { email },
          { creator_name: creatorName }
        ]
      }
    })

    if (existing) {
      return { error: '이미 존재하는 이메일이거나 닉네임(ID)입니다.' }
    }

    const hashedPassword = await hashPassword(password)

    const newUser = await prisma.profile.create({
      data: {
        email,
        password: hashedPassword,
        creator_name: creatorName,
        display_name: displayName || creatorName,
        role
      }
    })

    // Create default Portfolio
    await prisma.portfolio.create({
      data: {
        creator_id: newUser.id,
        headline: '나의 멋진 포트폴리오',
        about_text: '포트폴리오 소개글을 입력해주세요.',
      }
    })

    // Create default section
    await prisma.portfolioSection.create({
      data: {
        creator_id: newUser.id,
        name: 'Main Projects',
        sort_order: 0,
        is_visible: true
      }
    })

    if (admin) {
      await prisma.auditLog.create({
        data: { 
          admin_name: admin, 
          action: 'CREATE_USER', 
          target_id: newUser.id, 
          details: `Created user: ${newUser.creator_name} (${role})` 
        }
      })
    }
    
    revalidatePath('/adminpage')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: '서버 처리 중 문제가 발생했습니다.' }
  }
}

/**
 * 대행 로그인 — 🔒 최종 관리자 전용.
 * 대상 계정의 세션을 그대로 발급받는 것이라, 스태프에게 열면 "매니저는 타인 데이터를 쓸 수 없다"는
 * server-auth.tryAuth 의 계약이 통째로 우회된다(대행 이후 행위는 감사로그에 대상 유저 이름으로 남는다).
 */
export async function impersonateUserAction(creatorName: string) {
  try {
    const admin = await requireSuperAdmin()

    // 대상 사용자가 존재하는지 확인
    const targetUser = await prisma.profile.findUnique({
      where: { creator_name: creatorName }
    })

    if (!targetUser) {
      return { error: '대상 크리에이터를 찾을 수 없습니다.' }
    }

    // 슈퍼 계정('admin')은 어떤 관리자도 대행 로그인 대상으로 삼을 수 없다.
    await assertCanActOn(targetUser)

    // 쿠키를 해당 크리에이터로 변경하여 강제 세션 가로채기 대리 로그인 가동!
    const { protocol, cookieDomain, isDev } = await getDynamicConfig()
    const cookieStore = await cookies()
    const signedToken = signSession(creatorName, targetUser.token_version)
    cookieStore.set('session', signedToken, { 
      httpOnly: true, 
      secure: isDev ? false : (protocol === 'https'),
      sameSite: 'lax',
      path: '/',
      domain: cookieDomain,
      maxAge: 60 * 60 * 24 * 30 // 30 days
    })

    if (admin) {
      await prisma.auditLog.create({
        data: { 
          admin_name: admin, 
          action: 'IMPERSONATE_USER', 
          target_id: targetUser.id, 
          details: `Admin ${admin} impersonated user: ${creatorName}` 
        }
      })
    }

    return { success: true }
  } catch (err) {
    console.error('Impersonation Error:', err)
    return { error: (err instanceof Error ? err.message : undefined) || '서버 처리 중 문제가 발생했습니다.' }
  }
}

export async function resetUser2FAAction(id: string) {
  try {
    const admin = await requireStaff()
    const user = await prisma.profile.findUnique({ where: { id } })
    if (!user) {
      return { error: '해당 사용자를 찾을 수 없습니다.' }
    }
    // 🔒 대상 보호(C-3): 스태프(manager)가 상위/동급 관리자의 2FA 를 해제해 계정을 탈취하지 못하게 한다.
    await assertCanActOn(user)

    await prisma.profile.update({
      where: { id },
      data: {
        two_factor_secret: null,
        two_factor_enabled: false
      }
    })
    
    if (admin) {
      await prisma.auditLog.create({
        data: { 
          admin_name: admin, 
          action: 'RESET_2FA', 
          target_id: id, 
          details: `Reset 2FA security for user: ${user.creator_name}` 
        }
      })
    }
    
    revalidatePath('/adminpage')
    return { success: true }
  } catch (err) {
    console.error('Admin Action Error:', err)
    return { error: (err instanceof Error ? err.message : undefined) || '서버 처리 중 문제가 발생했습니다.' }
  }
}
