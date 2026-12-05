import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { WIKI_CATEGORIES, WIKI_PAGES, findWikiPage, searchWiki, wikiHref } = await import('../../src/lib/wiki/catalog.ts')
const { WIKI_TOURS, WIKI_TOUR_PLACEMENTS } = await import('../../src/lib/wiki/tours.ts')
const { WIKI_MEDIA_SIZES } = await import('../../src/lib/wiki/media.ts')
const { unified } = await import('unified')
const { default: remarkParse } = await import('remark-parse')
const { default: sharp } = await import('sharp')

type SearchEntry = Parameters<typeof searchWiki>[0][number]
const docsRoot = fileURLToPath(new URL('../../docs/', import.meta.url))
const wikiAssetsRoot = fileURLToPath(new URL('../../public/wiki/', import.meta.url))

function documentPath(file: string): string {
  assert.ok(!path.isAbsolute(file), `절대 경로가 등록됨: ${file}`)
  assert.doesNotMatch(file, /\\|:/, `문서 경로는 상대 URL 형식이어야 함: ${file}`)
  assert.ok(file.split('/').every((part) => part && part !== '.' && part !== '..'), `경로 우회: ${file}`)
  const resolved = path.resolve(docsRoot, file)
  const relative = path.relative(docsRoot, resolved)
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), `docs 밖의 파일: ${file}`)
  return resolved
}

function readDocuments() {
  return WIKI_PAGES.map((page) => ({ page, markdown: readFileSync(documentPath(page.file), 'utf8') }))
}

// 명령어의 <인자>나 코드 예제를 HTML·문서 링크로 오인하지 않는다.
function proseOnly(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^ {0,3}\1[ \t]*(?:\r?\n|$)/gm, '')
    .replace(/(`+)[^\r\n]*?\1/g, '')
}

function markdownImages(markdown: string) {
  const matches = proseOnly(markdown).matchAll(/!\[((?:\\.|[^\]\\\r\n])*)\]\(\s*(?:<([^>\r\n]+)>|([^\s()]+))(?:\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'))?\s*\)/g)
  return Array.from(matches, (match) => ({ alt: match[1], src: match[2] ?? match[3], title: match[4] ?? match[5] }))
}

function assertWikiAsset(href: string): void {
  const pathname = href.split(/[?#]/)[0]
  const match = /^\/wiki\/(screenshots|diagrams)\/(.+)$/.exec(pathname)
  assert.ok(match, `위키 이미지 경로가 아님: ${href}`)
  const [, folder, file] = match
  assert.doesNotMatch(file, /[%\\:\u0000]/, `인코딩·역슬래시·절대 경로를 허용하지 않음: ${href}`)
  assert.ok(file.split('/').every((part) => part && part !== '.' && part !== '..'), `이미지 경로 우회: ${href}`)
  assert.equal(path.extname(file), folder === 'screenshots' ? '.webp' : '.svg', `위키 자산 형식: ${href}`)
  const root = path.join(wikiAssetsRoot, folder)
  const resolved = path.resolve(root, file)
  const relative = path.relative(root, resolved)
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), `자산 폴더 밖의 파일: ${href}`)
  const stats = statSync(resolved)
  assert.ok(stats.isFile() && stats.size > 0, `비어 있거나 파일이 아닌 자산: ${href}`)
  const actualRelative = path.relative(path.join(realpathSync(wikiAssetsRoot), folder), realpathSync(resolved))
  assert.ok(actualRelative && actualRelative !== '..' && !actualRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(actualRelative), `자산 폴더 밖을 가리키는 링크: ${href}`)
}

function entry(slug: string, values: Partial<SearchEntry> = {}): SearchEntry {
  return { slug, title: '안내', description: '', category: 'building', keywords: [], text: '', ...values }
}

const slugs = (entries: SearchEntry[]) => entries.map((item) => item.slug)

type HeadingNode = { type: string; value?: string; children?: HeadingNode[] }
function headingText(node: HeadingNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value ?? ''
  return node.children?.map(headingText).join('') ?? ''
}

function assertPointInImage(point: { x: number; y: number }, image: { width: number; height: number }, label: string) {
  assert.ok(Number.isFinite(point.x) && point.x >= 0 && point.x <= image.width, `${label}: 이미지 밖의 x 좌표`)
  assert.ok(Number.isFinite(point.y) && point.y >= 0 && point.y <= image.height, `${label}: 이미지 밖의 y 좌표`)
}

describe('위키 카탈로그와 경로 허용 목록', () => {
  test('19개 문서는 고유한 slug와 실제 Markdown 파일을 가진다', () => {
    assert.equal(WIKI_PAGES.length, 19)
    assert.equal(new Set(WIKI_PAGES.map((page) => page.slug)).size, WIKI_PAGES.length)
    assert.equal(new Set(WIKI_PAGES.map((page) => page.file)).size, WIKI_PAGES.length)
    for (const page of WIKI_PAGES) {
      assert.match(page.slug, /^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/, page.slug)
      assert.ok(page.file.endsWith('.md'), page.file)
      assert.ok(statSync(documentPath(page.file)).isFile(), page.file)
      assert.ok(readFileSync(documentPath(page.file), 'utf8').trim(), `빈 문서: ${page.file}`)
    }
  })

  test('모든 문서는 유효한 카테고리와 탐색·검색용 메타데이터를 가진다', () => {
    const categoryIds = WIKI_CATEGORIES.map((category) => category.id)
    assert.deepEqual([...categoryIds].sort(), ['account', 'building', 'community', 'getting-started', 'reference', 'website'])
    assert.equal(new Set(categoryIds).size, categoryIds.length)
    for (const category of WIKI_CATEGORIES) {
      assert.ok(category.title.trim() && category.description.trim(), category.id)
      assert.ok(WIKI_PAGES.some((page) => page.category === category.id), `빈 카테고리: ${category.id}`)
    }
    for (const page of WIKI_PAGES) {
      assert.ok(categoryIds.includes(page.category), page.slug)
      assert.equal(page.slug.split('/')[0], page.category, page.slug)
      assert.equal(page.file.split('/')[0], page.category, page.file)
      assert.ok(page.title.trim() && page.description.trim(), page.slug)
      assert.ok(page.keywords.length > 0 && page.keywords.every((keyword) => keyword.trim()), page.slug)
    }
  })

  test('위키 홈과 등록된 문서의 URL을 만든다', () => {
    assert.equal(wikiHref(''), '/wiki')
    for (const page of WIKI_PAGES) {
      assert.equal(wikiHref(page.slug), `/wiki/${page.slug}`)
      assert.equal(findWikiPage(wikiHref(page.slug).slice('/wiki/'.length)), page)
    }
  })

  test('등록된 slug만 정확히 일치시켜 반환한다', () => {
    for (const page of WIKI_PAGES) assert.equal(findWikiPage(page.slug), page)
    assert.equal(findWikiPage(''), undefined, '위키 홈은 문서 파일이 아니다')
    assert.equal(findWikiPage('missing/page'), undefined)
    assert.equal(findWikiPage('README.md'), undefined)
  })

  test('상대·절대 경로, 인코딩된 우회와 유사한 slug를 문서로 해석하지 않는다', () => {
    const rejected = [
      '..', '../README', '../../package.json', 'building/../../package.json',
      'building/../community/coins', './building', '/building', '/wiki/building',
      'C:\\Windows\\win.ini', 'building\\plots', '%2e%2e/README.md',
      'building%2fplots', 'building%252fplots', 'building/%2e%2e/community/coins',
      'building/plots.md', 'building/plots/extra', 'building/plots/',
      'building/plots?download=1', 'building/plots#section-1',
      ' building/plots', 'building/plots ', 'BUILDING/PLOTS',
      'building/plots\0', 'building／plots', '__proto__', 'constructor',
    ]
    for (const slug of rejected) assert.equal(findWikiPage(slug), undefined, JSON.stringify(slug))
  })
})

describe('위키 Markdown 문서', () => {
  test('GitBook 전용 문법 없이 제목 하나와 지원하는 Markdown만 사용한다', () => {
    for (const { page, markdown } of readDocuments()) {
      const prose = proseOnly(markdown)
      assert.doesNotMatch(markdown, /^\uFEFF?---\s*(?:\r?\n|$)/, `frontmatter: ${page.file}`)
      assert.doesNotMatch(markdown, /{%|%}/, `GitBook directive: ${page.file}`)
      assert.doesNotMatch(prose, /<\/?[a-z][^>]*>/i, `HTML: ${page.file}`)
      assert.doesNotMatch(prose, /^\s*\|[^\r\n]*\|\s*$/m, `표: ${page.file}`)
      assert.doesNotMatch(prose, /^#{4,}\s/m, `지원하지 않는 제목 단계: ${page.file}`)
      assert.equal((prose.match(/^#\s+.+$/gm) ?? []).length, 1, `H1: ${page.file}`)
    }
  })

  test('로컬 /wiki 링크는 문서·홈 또는 실제 이미지 자산에 도착한다', () => {
    let checked = 0
    for (const { page, markdown } of readDocuments()) {
      // 인라인 링크와 Markdown 참조 링크 정의를 함께 검사한다.
      const destinations = proseOnly(markdown).matchAll(/(?:\]\(\s*|^\s{0,3}\[[^\]\r\n]+\]:\s*)(?:<([^>\r\n]+)>|([^\s)]+))/gm)
      for (const match of destinations) {
        const href = match[1] ?? match[2]
        if (!/^\/wiki(?:\/|[?#]|$)/.test(href)) continue
        checked++
        if (/^\/wiki\/(?:screenshots|diagrams)(?:\/|[?#]|$)/.test(href)) {
          assertWikiAsset(href)
          continue
        }
        const pathname = href.split(/[?#]/)[0].replace(/\/$/, '')
        if (pathname === '/wiki') continue
        const slug = pathname.slice('/wiki/'.length)
        assert.ok(findWikiPage(slug), `${page.file}: 잘못된 위키 링크 ${href}`)
      }
      assert.doesNotMatch(proseOnly(markdown), /\]\([^)]*\.md(?:[?#][^)]*)?\)/, `옛 Markdown 파일 링크: ${page.file}`)
    }
    assert.ok(checked > 0, '문서의 위키 링크를 실제로 검사해야 한다')
  })

  test('따옴표로 감싼 이미지 캡션은 파일 경로와 분리해서 읽는다', () => {
    const markdown = [
      '![월드 상세 탭](/wiki/screenshots/world-tabs.webp "개요 · 멤버 · 환경 설정 · 지도")',
      '![저장 순서](</wiki/diagrams/profile-save.svg> \'"변경사항 저장하기"를 누르는 순서\')',
      '![캡션 없는 그림](/wiki/diagrams/build-tabs.svg)',
    ].join('\n\n')
    assert.deepEqual(markdownImages(markdown), [
      { alt: '월드 상세 탭', src: '/wiki/screenshots/world-tabs.webp', title: '개요 · 멤버 · 환경 설정 · 지도' },
      { alt: '저장 순서', src: '/wiki/diagrams/profile-save.svg', title: '"변경사항 저장하기"를 누르는 순서' },
      { alt: '캡션 없는 그림', src: '/wiki/diagrams/build-tabs.svg', title: undefined },
    ])
  })

  test('본문 이미지에는 대체 텍스트가 있고 공개 자산 폴더 안에 실제 파일이 있다', () => {
    let screenshots = 0
    for (const { page, markdown } of readDocuments()) {
      const images = markdownImages(markdown)
      assert.equal(images.length, (proseOnly(markdown).match(/(?<!\\)!\[/g) ?? []).length, `검사하지 못한 이미지 문법: ${page.file}`)
      for (const image of images) {
        assert.ok(image.alt.trim(), `빈 이미지 alt: ${page.file} (${image.src})`)
        assertWikiAsset(image.src)
        if (image.src.startsWith('/wiki/screenshots/')) screenshots++
      }
    }
    assert.ok(screenshots > 0, '실제 UI 사진을 검사해야 한다')
  })
})

describe('위키 실제 화면 안내 데이터', () => {
  test('안내 ID, 설명, 단계와 제스처가 실제 표시 가능한 값이다', () => {
    const entries = Object.entries(WIKI_TOURS)
    assert.ok(entries.length > 0, '실제 화면 안내가 등록되어야 한다')
    const ids = new Set<string>()
    for (const [key, tour] of entries) {
      assert.equal(tour.id, key, `안내 키와 ID 불일치: ${key}`)
      assert.match(tour.id, /^[a-z0-9-]+$/, `안내 ID: ${key}`)
      assert.ok(!ids.has(tour.id), `중복 안내 ID: ${tour.id}`)
      ids.add(tour.id)
      assert.ok(tour.title.trim(), `빈 안내 제목: ${key}`)
      if (tour.description !== undefined) assert.ok(tour.description.trim(), `빈 안내 설명: ${key}`)
      if (tour.tone !== undefined) assert.ok(['neutral', 'plots', 'schematic', 'world'].includes(tour.tone), `지원하지 않는 안내 색상: ${key}`)
      assert.ok(tour.steps.length > 0, `단계가 없는 안내: ${key}`)
      for (const [index, step] of tour.steps.entries()) {
        const label = `${key} ${index + 1}단계`
        assert.ok(step.title.trim() && step.description.trim(), `빈 단계 제목/설명: ${label}`)
        assert.ok(['click', 'drag', 'type', 'scroll'].includes(step.gesture ?? 'click'), `지원하지 않는 제스처: ${label}`)
        if (step.dragMode !== undefined) {
          assert.ok(['selection', 'move'].includes(step.dragMode), `지원하지 않는 드래그 유형: ${label}`)
          assert.equal(step.gesture, 'drag', `드래그가 아닌 단계의 드래그 유형: ${label}`)
        }
        if (step.linkLabel !== undefined) assert.ok(step.linkLabel.trim() && step.href?.trim(), `목적지가 없는 링크 설명: ${label}`)
        if (step.href !== undefined) {
          assert.match(step.href, /^(?:\/(?!\/)|https:\/\/)/, `지원하지 않는 링크: ${label}`)
          if (/^\/wiki(?:\/|[?#]|$)/.test(step.href)) {
            const pathname = step.href.split(/[?#]/)[0].replace(/\/$/, '')
            assert.ok(pathname === '/wiki' || findWikiPage(pathname.slice('/wiki/'.length)), `없는 위키 문서 링크: ${label} ${step.href}`)
          }
        }
      }
    }
  })

  test('단계 이미지의 경로·대체 텍스트·크기가 실제 WebP 파일과 일치한다', async () => {
    const dimensions = new Map<string, { width: number; height: number }>()
    for (const [tourId, tour] of Object.entries(WIKI_TOURS)) {
      for (const [index, step] of tour.steps.entries()) {
        const label = `${tourId} ${index + 1}단계`
        const { image } = step
        assert.match(image.src, /^\/wiki\/screenshots\/[^?#]+\.webp$/, `안내에는 실제 화면 사진을 사용한다: ${label}`)
        assertWikiAsset(image.src)
        assert.ok(image.alt.trim(), `빈 이미지 대체 텍스트: ${label}`)
        assert.ok(Number.isSafeInteger(image.width) && image.width > 0 && Number.isSafeInteger(image.height) && image.height > 0, `유효하지 않은 이미지 크기: ${label}`)
        if (!dimensions.has(image.src)) {
          const metadata = await sharp(path.join(wikiAssetsRoot, image.src.slice('/wiki/'.length))).metadata()
          assert.equal(metadata.format, 'webp', `실제 파일이 WebP가 아님: ${image.src}`)
          assert.ok(metadata.width && metadata.height, `크기를 읽을 수 없는 이미지: ${image.src}`)
          dimensions.set(image.src, { width: metadata.width, height: metadata.height })
        }
        assert.deepEqual({ width: image.width, height: image.height }, dimensions.get(image.src), `실제 이미지와 좌표 기준 크기 불일치: ${label}`)
        const sharedSize = WIKI_MEDIA_SIZES[image.src]
        if (sharedSize) assert.deepEqual(sharedSize, dimensions.get(image.src), `본문 이미지 크기 목록과 안내 불일치: ${image.src}`)
      }
    }
  })

  test('강조 영역과 포인터 경로가 해당 스크린샷 안에 들어간다', () => {
    for (const [tourId, tour] of Object.entries(WIKI_TOURS)) {
      for (const [index, step] of tour.steps.entries()) {
        const label = `${tourId} ${index + 1}단계`
        const { target, image } = step
        assertPointInImage(target, image, `${label} 시작점`)
        assert.ok(Number.isFinite(target.width) && target.width > 0 && Number.isFinite(target.height) && target.height > 0, `비어 있는 강조 영역: ${label}`)
        assertPointInImage({ x: target.x + target.width, y: target.y + target.height }, image, `${label} 끝점`)
        if (step.from) assertPointInImage(step.from, image, `${label} 포인터 출발점`)
        if (step.to) assertPointInImage(step.to, image, `${label} 포인터 도착점`)
      }
    }
  })

  test('등록된 문서의 실제 H2에 안내를 배치하고 없는 안내나 중복 배치를 참조하지 않는다', () => {
    const usedTours = new Set<string>()
    const parser = unified().use(remarkParse)
    for (const [slug, placements] of Object.entries(WIKI_TOUR_PLACEMENTS)) {
      const page = findWikiPage(slug)
      assert.ok(page, `없는 문서에 안내 배치: ${slug}`)
      const tree = parser.parse(readFileSync(documentPath(page.file), 'utf8'))
      const headings = tree.children.filter(node => node.type === 'heading' && node.depth === 2).map(headingText)
      const uniquePlacements = new Set<string>()
      assert.ok(placements.length > 0, `안내가 없는 배치 목록: ${slug}`)
      for (const placement of placements) {
        assert.ok(Object.hasOwn(WIKI_TOURS, placement.tourId), `없는 안내 참조: ${slug} ${placement.tourId}`)
        assert.equal(headings.filter(heading => heading === placement.heading).length, 1, `정확히 한 H2와 일치해야 함: ${slug} ${placement.heading}`)
        const key = `${placement.heading}\u0000${placement.tourId}`
        assert.ok(!uniquePlacements.has(key), `중복 안내 배치: ${slug} ${placement.tourId}`)
        uniquePlacements.add(key)
        usedTours.add(placement.tourId)
      }
    }
    assert.deepEqual([...usedTours].sort(), Object.keys(WIKI_TOURS).sort(), '등록했지만 어느 문서에도 표시되지 않는 안내')
  })
})

describe('위키 검색', () => {
  test('한국어 검색어는 제목·키워드·설명·본문에서 찾는다', () => {
    const entries = [
      entry('title', { title: '월드 관리' }),
      entry('keyword', { keywords: ['월드'] }),
      entry('description', { description: '월드 안내' }),
      entry('body', { text: '개인 월드를 만들어요' }),
      entry('unrelated', { text: '다른 내용' }),
    ]
    assert.deepEqual(slugs(searchWiki(entries, '월드')), ['title', 'keyword', 'description', 'body'])
  })

  test('공백으로 나눈 검색어는 서로 다른 필드에 있어도 모두 일치해야 한다', () => {
    const entries = [
      entry('both', { title: '월드 관리', keywords: ['백업'] }),
      entry('title-only', { title: '월드 관리' }),
      entry('keyword-only', { keywords: ['백업'] }),
      entry('body-both', { text: '월드의 백업을 내려받습니다' }),
    ]
    assert.deepEqual(slugs(searchWiki(entries, ' \t월드\n  백업　')), ['both', 'body-both'])
  })

  test('제목 일치, 키워드 일치, 본문 일치 순으로 결과를 정렬한다', () => {
    const entries = [
      entry('body', { text: '코인'.repeat(20) }),
      entry('keyword', { keywords: ['코인'] }),
      entry('title', { title: '코인 안내' }),
    ]
    assert.deepEqual(slugs(searchWiki(entries, '코인')), ['title', 'keyword', 'body'])
  })

  test('점수가 같은 검색 결과는 입력된 문서 순서를 유지한다', () => {
    const entries = ['third', 'first', 'second'].map((slug) => entry(slug, { title: '설정' }))
    assert.deepEqual(slugs(searchWiki(entries, '설정')), ['third', 'first', 'second'])
  })

  test('검색어와 모든 검색 필드에 Unicode 호환 정규화와 대소문자 처리를 적용한다', () => {
    const entries = [entry('normalized', {
      title: 'ＭＩＮＥＣＲＡＦＴ',
      keywords: ['ＳＣＨＥＭ'],
      description: '연동'.normalize('NFD'),
      text: 'ＡＸＩＯＭ',
    })]
    assert.deepEqual(slugs(searchWiki(entries, 'minecraft schem 연동 axiom')), ['normalized'])
    assert.deepEqual(slugs(searchWiki(entries, 'ｍｉｎｅｃｒａｆｔ SCHEM 연동 ＡＸＩＯＭ')), ['normalized'])
  })

  test('분해된 한글 검색어로도 완성형 한글 문서를 찾는다', () => {
    const entries = [entry('korean', { title: '계정 연결' })]
    assert.deepEqual(slugs(searchWiki(entries, '연결'.normalize('NFD'))), ['korean'])
  })

  test('빈 검색과 공백만 있는 검색은 문서 전체를 반환하지 않는다', () => {
    const entries = [entry('any', { title: '안내' })]
    for (const query of ['', ' ', '\t\r\n', '\u3000\u00a0']) {
      assert.deepEqual(searchWiki(entries, query), [], JSON.stringify(query))
    }
  })

  test('일치하는 문서가 없거나 검색 대상이 비어 있으면 빈 결과를 반환한다', () => {
    assert.deepEqual(searchWiki([entry('any', { title: '건축' })], '없는검색어'), [])
    assert.deepEqual(searchWiki([], '건축'), [])
  })

  test('검색은 원본 문서와 순서를 변경하지 않고 일치한 항목을 반환한다', () => {
    const entries = [entry('body', { text: '플롯' }), entry('title', { title: '플롯' })]
    const before = structuredClone(entries)
    const results = searchWiki(entries, '플롯')
    assert.deepEqual(entries, before)
    assert.equal(results[0], entries[1])
    assert.equal(results[1], entries[0])
    assert.notEqual(results, entries)
  })

  test('실제 문서에서 핵심 한국어 주제와 여러 단어 검색이 해당 안내로 이어진다', () => {
    const entries = readDocuments().map(({ page, markdown }) => ({ ...page, text: markdown }))
    for (const [query, target] of [
      ['플롯', 'building/plots'],
      ['스키매틱', 'building/schematics'],
      ['월드 백업', 'building/world-cloud'],
      ['친구 차단', 'reference/commands'],
    ]) {
      const results = searchWiki(entries, query)
      assert.equal(results[0]?.slug, target, query)
      assert.ok(results.every((result) => findWikiPage(result.slug)), query)
    }
  })
})
