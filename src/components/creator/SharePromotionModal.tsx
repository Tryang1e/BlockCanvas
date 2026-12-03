'use client'

// 게시물 공유 모달 — 프로젝트 표지(썸네일)로 세로/가로 프로모션 카드를 클라이언트 Canvas로 생성하고,
// 다운로드 / 소셜 공유(X·Facebook) / 플랫폼별(Instagram·TikTok) 다운로드 / 링크 복사를 제공한다.
// 브랜딩은 Patreon 대신 BlockCanvas 아이콘 + BLOCKCANVAS 워드마크(로고 이미지)로 렌더한다.
import { useEffect, useRef, useState, useCallback } from 'react'
import { useHydrated } from '@/lib/client-state'
import { createPortal } from 'react-dom'
import { X, Download, Link as LinkIcon, Check, RectangleHorizontal, RectangleVertical } from 'lucide-react'

interface SharePromotionModalProps {
  open: boolean
  onClose: () => void
  title: string
  thumbnailUrl?: string | null
  creatorName: string
  postUrl?: string
  // 프로모션 카드 생성·다운로드는 포트폴리오 소유자 전용. 외부/비로그인 방문자는 링크 복사만.
  isOwner?: boolean
}

type Orientation = 'landscape' | 'portrait'

// 카드 규격(px) — 소셜 표준 비율
const SIZES = {
  landscape: { w: 1200, h: 675 },   // 16:9 (X/Facebook/OG)
  portrait: { w: 1080, h: 1350 },   // 4:5 (Instagram 피드)
  instagram: { w: 1080, h: 1350 },  // 4:5
  tiktok: { w: 1080, h: 1920 },     // 9:16 (TikTok/Story)
} as const

// 같은 오리진 이미지는 crossOrigin 무해(캔버스 오염 없음). 실패 시 null 로 폴백(카드는 그라데이션으로 렌더).
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null)
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

// URL에서 호스트만 추출 (tryangle.craftopia.work/). 상세 경로는 브랜딩에 노출하지 않는다.
function originLabel(u: string): string {
  try {
    return new URL(u).host + '/'
  } catch {
    return (u || '').replace(/^https?:\/\//, '').split('/')[0] + '/'
  }
}

// 박스를 꽉 채우도록(cover) 중앙 크롭 드로우
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const ir = img.width / img.height
  const br = w / h
  let dw: number, dh: number
  if (ir > br) { dh = h; dw = h * ir } else { dw = w; dh = w / ir }
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
}

// 최대 폭에 맞춰 글자 단위 줄바꿈(한글 친화), maxLines 초과분은 마지막 줄에서 말줄임
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const chars = Array.from((text || '').trim())
  const lines: string[] = []
  let line = ''
  for (let i = 0; i < chars.length; i++) {
    const test = line + chars[i]
    if (ctx.measureText(test).width > maxWidth && line) {
      if (lines.length === maxLines - 1) {
        // 마지막 허용 줄 — 말줄임표가 폭 안에 들어올 때까지 뒤에서 깎는다
        while (line && ctx.measureText(line + '…').width > maxWidth) line = line.slice(0, -1)
        lines.push(line.trim() + '…')
        return lines
      }
      lines.push(line.trim())
      line = chars[i] === ' ' ? '' : chars[i]
    } else {
      line = test
    }
  }
  if (line.trim()) lines.push(line.trim())
  return lines.length ? lines : ['']
}

export default function SharePromotionModal({ open, onClose, title, thumbnailUrl, creatorName, postUrl, isOwner = false }: SharePromotionModalProps) {
  const [orientation, setOrientation] = useState<Orientation>('landscape')
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const hydrated = useHydrated()
  const url = postUrl || (hydrated ? window.location.href : '')
  const previewKey = JSON.stringify([orientation, title, thumbnailUrl, url])
  const previewUrl = preview?.url || ''
  const rendering = open && isOwner && preview?.key !== previewKey

  // 로드한 이미지 캐시 (재렌더 시 재사용)
  const assetsRef = useRef<{ source: string; thumb: HTMLImageElement | null; icon: HTMLImageElement | null; wordmark: HTMLImageElement | null } | null>(null)

  // ESC 로 닫기 + 배경 스크롤 잠금
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, onClose])

  // 실제 카드 1장을 캔버스에 그린다
  const renderCard = useCallback(async (w: number, h: number): Promise<HTMLCanvasElement> => {
    // 자산 로드(최초 1회) — 표지 위에 바로 얹으므로 흰색 로고 사용
    const source = thumbnailUrl || '/default_banner.png'
    let assets = assetsRef.current
    if (!assets || assets.source !== source) {
      const [thumb, icon, wordmark] = await Promise.all([
        loadImage(source),
        loadImage('/logo_icon_white.png'),
        loadImage('/logo_text_white.png'),
      ])
      assets = { source, thumb, icon, wordmark }
      assetsRef.current = assets
    }
    const { thumb, icon, wordmark } = assets

    // 제목 폰트(Pretendard)가 캔버스에 확실히 렌더되도록 로드 대기
    try {
      await document.fonts?.load(`800 ${Math.round(w * 0.06)}px Pretendard`)
      await document.fonts?.ready
    } catch { /* 폰트 로드 실패 시 시스템 폴백 */ }

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!

    const isPortrait = h > w
    const pad = Math.round(w * 0.06)

    // 1) 표지 — 전면 cover. 없으면 브랜드 그라데이션.
    if (thumb) {
      drawCover(ctx, thumb, 0, 0, w, h)
    } else {
      const g = ctx.createLinearGradient(0, 0, w, h)
      g.addColorStop(0, '#1e293b'); g.addColorStop(1, '#0f172a')
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h)
    }

    // 2) 하단 가독성 그라데이션(밴드 없음). 표지 위에 텍스트/로고를 바로 얹되 아래쪽만 은은히 어둡게.
    const gradTop = h * (isPortrait ? 0.5 : 0.4)
    const grad = ctx.createLinearGradient(0, gradTop, 0, h)
    grad.addColorStop(0, 'rgba(0,0,0,0)')
    grad.addColorStop(1, 'rgba(0,0,0,0.82)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)

    // 3) 하단 좌측: 제목(흰색) + 오리진 URL. 하단 우측: 브랜드(흰 아이콘 + 워드마크).
    //    게시물 하단 푸터처럼 표지 위에 얹힌 오버레이 레이아웃.
    const baseY = h - pad // 콘텐츠 하단 기준선

    // 3-a) 우측 브랜드 묶음 (베이스라인에 하단 정렬)
    let brandLeftEdge = w - pad
    {
      const iconH = Math.round(w * (isPortrait ? 0.05 : 0.045))
      const markH = Math.round(iconH * 0.55)
      const gap = Math.round(iconH * 0.34)
      const iconW = icon ? iconH * (icon.width / icon.height) : 0
      const markW = wordmark ? markH * (wordmark.width / wordmark.height) : 0
      const totalW = iconW + (icon && wordmark ? gap : 0) + markW
      let bx = w - pad - totalW
      brandLeftEdge = bx
      const cy = baseY - iconH / 2 // 아이콘 하단을 baseY에 맞춤
      if (icon) {
        ctx.drawImage(icon, bx, cy - iconH / 2, iconW, iconH)
        bx += iconW + gap
      }
      if (wordmark) {
        ctx.drawImage(wordmark, bx, cy - markH / 2, markW, markH)
      }
    }

    // 3-b) 좌측 제목 + URL (아래에서 위로 쌓아 baseY에 하단 정렬)
    {
      const titleMaxW = brandLeftEdge - pad - Math.round(w * 0.03)
      const urlSize = Math.round(w * 0.019)
      let titleSize = Math.round(w * (isPortrait ? 0.05 : 0.044))
      ctx.font = `800 ${titleSize}px Pretendard, system-ui, sans-serif`
      let lines = wrapText(ctx, title || '무제', titleMaxW, 2)
      if (lines.length > 1) {
        titleSize = Math.round(titleSize * 0.82)
        ctx.font = `800 ${titleSize}px Pretendard, system-ui, sans-serif`
        lines = wrapText(ctx, title || '무제', titleMaxW, 2)
      }
      const lineH = Math.round(titleSize * 1.24)

      ctx.textBaseline = 'alphabetic'
      let cursorY = baseY

      // URL (맨 아래, 웜그레이+살짝 트래킹 느낌)
      ctx.font = `600 ${urlSize}px Pretendard, system-ui, sans-serif`
      ctx.fillStyle = 'rgba(255,255,255,0.72)'
      ctx.fillText(originLabel(url), pad, cursorY)
      cursorY -= urlSize + Math.round(h * 0.02)

      // 제목 (마지막 줄부터 위로)
      ctx.font = `800 ${titleSize}px Pretendard, system-ui, sans-serif`
      ctx.fillStyle = '#ffffff'
      ctx.shadowColor = 'rgba(0,0,0,0.35)'
      ctx.shadowBlur = Math.round(w * 0.012)
      ctx.shadowOffsetY = 1
      for (let i = lines.length - 1; i >= 0; i--) {
        ctx.fillText(lines[i], pad, cursorY)
        cursorY -= lineH
      }
      ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
    }

    return canvas
  }, [thumbnailUrl, title, url])

  // 미리보기 갱신 (열림·방향·입력 변경 시). 비소유자는 카드를 생성하지 않는다(다운로드 불가).
  useEffect(() => {
    if (!open || !isOwner) return
    let cancelled = false
    const { w, h } = SIZES[orientation]
    renderCard(w, h)
      .then((canvas) => { if (!cancelled) setPreview({ key: previewKey, url: canvas.toDataURL('image/png') }) })
      .catch(() => { if (!cancelled) setPreview({ key: previewKey, url: '' }) })
    return () => { cancelled = true }
  }, [open, orientation, renderCard, isOwner, previewKey])

  const downloadSize = useCallback(async (key: keyof typeof SIZES, suffix: string) => {
    const { w, h } = SIZES[key]
    const canvas = await renderCard(w, h)
    canvas.toBlob((blob) => {
      if (!blob) return
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = `blockcanvas-${(creatorName || 'post').toLowerCase()}-${suffix}.png`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    }, 'image/png')
  }, [renderCard, creatorName])

  const shareTo = (network: 'x' | 'facebook') => {
    const u = encodeURIComponent(url)
    const text = encodeURIComponent(`${title} — BlockCanvas`)
    const href = network === 'x'
      ? `https://twitter.com/intent/tweet?url=${u}&text=${text}`
      : `https://www.facebook.com/sharer/sharer.php?u=${u}`
    window.open(href, '_blank', 'noopener,noreferrer,width=600,height=640')
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* 클립보드 권한 없음 무시 */ }
  }

  if (!open || typeof document === 'undefined') return null

  // 게시물 하단 푸터(Behance) 언어 — 투명 배경 + 얇은 보더 + 대문자 트래킹, 호버 시 보더/글자 흰색
  const btn = 'flex items-center justify-center gap-2.5 bg-transparent border border-neutral-700 hover:border-white text-neutral-400 hover:text-white hover:scale-[1.015] active:scale-[0.99] transition-all text-[11px] tracking-widest uppercase font-bold cursor-pointer'

  return createPortal(
    <div
      className="fixed inset-0 z-[100000] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-200"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="relative w-full max-w-[960px] max-h-[92vh] overflow-y-auto bg-[#111111] border border-neutral-800/80 rounded-2xl shadow-2xl text-neutral-100 animate-in zoom-in-95 fade-in duration-200">
        {/* 헤더 */}
        <div className="flex items-start justify-between px-7 sm:px-9 pt-7 pb-2">
          <div>
            <p className="text-[10px] font-bold tracking-[0.28em] text-neutral-500 uppercase mb-2">Share</p>
            <h2 className="text-2xl font-extrabold tracking-tight">포스트 공유</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full text-neutral-500 hover:text-white hover:bg-white/10 transition-colors" title="닫기">
            <X size={22} />
          </button>
        </div>

        {/* 프로모션 카드 섹션 — 포트폴리오 소유자에게만 노출. 외부 방문자는 아래 링크 복사만. */}
        {isOwner && (
        <div className="px-7 sm:px-9 pb-7">
          <p className="text-[13px] text-neutral-500 mb-5 leading-relaxed">
            프로젝트 표지로 만든 카드를 내려받아 SNS에 올려보세요. 세로·가로 두 가지로 제공됩니다.
          </p>

          <div className="grid md:grid-cols-[1fr_270px] gap-7">
            {/* 좌: 방향 토글 + 미리보기 */}
            <div className="flex flex-col gap-3">
              <div className="inline-flex self-start border border-neutral-800">
                <button
                  onClick={() => setOrientation('portrait')}
                  className={`px-4 py-2 flex items-center gap-1.5 text-[11px] tracking-widest uppercase font-bold transition-colors ${orientation === 'portrait' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`}
                  title="세로형 카드"
                >
                  <RectangleVertical size={14} /> 세로
                </button>
                <button
                  onClick={() => setOrientation('landscape')}
                  className={`px-4 py-2 flex items-center gap-1.5 text-[11px] tracking-widest uppercase font-bold transition-colors ${orientation === 'landscape' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`}
                  title="가로형 카드"
                >
                  <RectangleHorizontal size={14} /> 가로
                </button>
              </div>

              <div className="relative flex items-center justify-center min-h-[320px] py-2">
                {previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewUrl}
                    alt="프로모션 카드 미리보기"
                    className={`rounded-lg shadow-2xl ${orientation === 'portrait' ? 'max-h-[440px]' : 'w-full max-w-[520px]'}`}
                  />
                ) : (
                  <div className="text-neutral-600 text-sm font-medium">카드 생성 중…</div>
                )}
                {rendering && previewUrl && (
                  <div className="absolute top-4 right-4 w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                )}
              </div>
            </div>

            {/* 우: 액션 버튼 (푸터 스타일) */}
            <div className="flex flex-col gap-2.5">
              <button onClick={() => downloadSize(orientation, orientation === 'portrait' ? 'sero' : 'garo')} className={`${btn} !border-neutral-500 hover:!border-white py-3.5 px-4`}>
                <Download size={15} /> 이미지 저장 · {orientation === 'portrait' ? '세로' : '가로'}
              </button>
              <div className="grid grid-cols-2 gap-2.5">
                <button onClick={() => downloadSize('instagram', 'instagram')} className={`${btn} py-3 px-2`}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" /></svg>
                  Instagram
                </button>
                <button onClick={() => downloadSize('tiktok', 'tiktok')} className={`${btn} py-3 px-2`}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.08-.14 1.62.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z" /></svg>
                  TikTok
                </button>
                <button onClick={() => shareTo('x')} className={`${btn} py-3 px-2`}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
                  X
                </button>
                <button onClick={() => shareTo('facebook')} className={`${btn} py-3 px-2`}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" /></svg>
                  Facebook
                </button>
              </div>
            </div>
          </div>
        </div>
        )}

        {/* 링크 섹션 — 모두에게 노출(외부 방문자는 이 링크 복사만 가능) */}
        <div className={`px-7 sm:px-9 py-6 ${isOwner ? 'border-t border-neutral-800/80' : 'pt-2'}`}>
          <p className="text-[10px] font-bold tracking-[0.24em] text-neutral-500 uppercase mb-3">Post Link</p>
          {!isOwner && (
            <p className="text-[13px] text-neutral-500 mb-4 leading-relaxed -mt-1">
              이 게시물 링크를 복사해 친구·SNS에 공유해보세요.
            </p>
          )}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="flex items-center gap-2.5 flex-1 border border-neutral-800 px-4 py-3 min-w-0">
              <LinkIcon size={15} className="text-neutral-600 shrink-0" />
              <input
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 bg-transparent text-sm text-neutral-400 outline-none truncate"
              />
            </div>
            <button
              onClick={copyLink}
              className={`${btn} shrink-0 px-7 py-3 ${copied ? '!border-white !text-white' : ''}`}
            >
              {copied ? <><Check size={15} /> 복사됨</> : <><LinkIcon size={15} /> 링크 복사</>}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
