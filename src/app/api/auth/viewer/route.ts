import { cookies } from 'next/headers'
import { verifySessionFull } from '@/lib/session'
import { canManagePortfolio } from '@/lib/roles'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
}

// A display-only projection of the current session. Existing protected routes
// continue to perform their own authorization.
export async function GET() {
  try {
    const token = (await cookies()).get('session')?.value
    const session = verifySessionFull(token)
    if (!session) return Response.json({ viewer: null }, { headers })

    // Guests and invalid/expired sessions never initialize the database client.
    const { prisma } = await import('@/lib/prisma')
    const profile = await prisma.profile.findUnique({
      where: { creator_name: session.name },
      select: {
        creator_name: true,
        display_name: true,
        avatar_url: true,
        role: true,
        token_version: true,
      },
    })
    if (!profile || profile.token_version !== session.version) {
      return Response.json({ viewer: null }, { headers })
    }

    return Response.json({
      viewer: {
        handle: profile.creator_name,
        name: profile.display_name?.trim() || profile.creator_name,
        avatar: profile.avatar_url,
        canManagePortfolio: canManagePortfolio(profile.role),
      },
    }, { headers })
  } catch {
    return Response.json({ error: 'VIEWER_UNAVAILABLE' }, { status: 503, headers })
  }
}
