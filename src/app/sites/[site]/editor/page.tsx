import { parseEditorWidget, type EditorWidget } from '@/types/portfolio'
import EditorCanvas from '@/components/editor/EditorCanvas'
import { prisma } from '@/lib/prisma'
import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { verifySession } from '@/lib/session'
import { canManagePortfolio } from '@/lib/roles'
import { logger } from '@/lib/logger'

export default async function ProjectEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ site: string }>
  searchParams: Promise<{ section_id?: string, project_id?: string }>
}) {
  const { site } = await params
  const { section_id, project_id } = await searchParams
  const creator_name = site.toLowerCase()

  const cookieStore = await cookies()
  const sessionToken = cookieStore.get('session')?.value
  const session = verifySession(sessionToken)
  
  if (session !== site.toLowerCase()) {
    redirect(`/`)
  }

  const profile = await prisma.profile.findUnique({
    where: { creator_name }
  })

  if (!profile || !canManagePortfolio(profile.role)) {
    notFound()
  }

  let initialProject = null
  let initialWidgets = null

  if (project_id) {
    const normalizedProjectId = project_id.trim().toLowerCase()
    
    // findUnique may fail if ID was saved with different casing or has whitespace
    // Trying findFirst as a safer alternative for ID matching in SQLite
    const project = await prisma.project.findFirst({
      where: { 
        OR: [
          { id: normalizedProjectId },
          { id: project_id.trim() }
        ]
      },
      include: {
        widgets: {
          orderBy: { sort_order: 'asc' }
        }
      }
    })

    if (project) {
      initialProject = project
      
      initialWidgets = project.widgets.map(parseEditorWidget).filter((widget): widget is EditorWidget => widget !== null)
      logger.debug(`[Editor] Mapped ${initialWidgets.length} Widgets successfully.`)
    } else {
      logger.debug(`[Editor] Project NOT FOUND: ID=${project_id}`)
    }
  }

  const categories = await prisma.category.findMany({
    orderBy: { sort_order: 'asc' }
  })

  return (
    <div className="min-h-screen bg-white flex flex-col font-sans overflow-hidden">
      {/* Editor Client Component includes global Header overlay to maintain single truth state */}
      <EditorCanvas 
        creatorName={creator_name} 
        sectionId={section_id} 
        initialProject={initialProject}
        initialWidgets={initialWidgets}
        categories={categories}
      />
    </div>
  )
}
