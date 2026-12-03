'use client'

import { useEditor, EditorContent, NodeViewWrapper, ReactNodeViewRenderer, NodeViewProps } from '@tiptap/react'
import { BubbleMenu, FloatingMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import { Link } from '@tiptap/extension-link'
import { FontFamily } from '@tiptap/extension-font-family'
import { TextStyle } from '@tiptap/extension-text-style'
import { Extension, Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, NodeSelection, type Selection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Slice, Fragment, DOMParser as ProseMirrorDOMParser, type Node as ProseMirrorNode, type DOMOutputSpec } from '@tiptap/pm/model'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    // AnimatedText Mark is completely removed.
    animatedTextGroup: {
      insertAnimatedTextGroup: (options: AnimatedTextAttributes) => ReturnType,
    }
    columnBlock: {
      insertTwoColumns: () => ReturnType,
      insertColumns: (ratio: '50-50' | '30-70' | '70-30' | '40-60' | '60-40' | '33-33-33') => ReturnType,
      setColumnsLayout: (ratio: '50-50' | '30-70' | '70-30' | '40-60' | '60-40' | '33-33-33') => ReturnType,
    }
    marquee: {
      insertMarquee: (options?: MarqueeAttributes) => ReturnType,
    }
  }
}

import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Heading1,
  Heading2,
  Link as LinkIcon,
  Image as ImageIcon,
  MousePointerSquareDashed,
  Columns2,
  GripVertical,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  List as ListIcon,
  ListOrdered,
  Palette,
  Plus,
  X
} from 'lucide-react'
import { hexToHsb, hsbToHex, normalizeToHex } from '@/lib/color-convert'
import { SLIDE_VARIANTS, SLIDE_TRANSITION } from '@/components/ui/ImageSliderView'
import SlideReorderStrip from '@/components/editor/SlideReorderStrip'
import { useEffect, useLayoutEffect, useCallback, useState, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import Image from '@tiptap/extension-image'
import { Node, mergeAttributes } from '@tiptap/core'
import { motion, AnimatePresence } from 'framer-motion'
import { TextRotate, TextMorph, TypingText, SplittingText, SlidingText, ShimmeringText, RollingText, HighlightText, GradientText, ScrambleText, WaveText, NeonText } from '@/components/ui/animate-ui'
import { DefaultButton, FlipButton, RippleButton, LiquidButton, GlowButton, ShineButton } from '@/components/ui/animate-ui'
import MarqueeBlock from '@/components/ui/MarqueeBlock'
import { trackSessionUpload } from '@/lib/upload-tracker'
import Tooltip from '@/components/ui/Tooltip'
import { safeStorage } from '@/lib/storage'
import { useHydrated } from '@/lib/client-state'


type AnimatedTextAttributes = {
  texts?: string | string[]; animationType?: string; textSize?: string;
  isBold?: boolean; isItalic?: boolean; fontFamily?: string; align?: string;
}
type MarqueeAttributes = {
  items?: string | string[]; speed?: number; reverse?: boolean; textSize?: string;
  isBold?: boolean; fontFamily?: string; textColor?: string; variant?: string;
}

// Selection subclasses can come from a second bundled ProseMirror copy.
// The documented node member identifies NodeSelection without instanceof.
function getSelectedNode(selection: Selection): ProseMirrorNode | undefined {
  return 'node' in selection ? (selection as NodeSelection).node : undefined
}

function selectEditorNode({ editor, getPos }: NodeViewProps) {
  const position = getPos()
  if (typeof position === 'number') editor.commands.setNodeSelection(position)
}

function subscribeFloatingGuide(onChange: () => void) {
  window.addEventListener('bc:guide-floating-menu-seen', onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener('bc:guide-floating-menu-seen', onChange)
    window.removeEventListener('storage', onChange)
  }
}
const getFloatingGuideSeen = () => !!safeStorage.getItem('guide-seen:floating-menu')
const getServerGuideSeen = () => true

function ToolbarButton({ onClick, isActive, children, title }: {
  onClick: React.MouseEventHandler<HTMLButtonElement>; isActive?: boolean;
  children: React.ReactNode; title: string;
}) {
  return (
    <Tooltip text={title} position="top">
      <button onMouseDown={e => e.preventDefault()} onClick={onClick} type="button"
        className={`p-1.5 sm:p-2 rounded hover:bg-neutral-800 transition-colors flex items-center justify-center ${isActive ? 'bg-neutral-800 text-blue-400' : 'text-neutral-400 hover:text-white'}`}>
        {children}
      </button>
    </Tooltip>
  )
}

const ImageSizeInputs = ({ editor }: { editor: Editor }) => {
  const [naturalWidth, setNaturalWidth] = useState<string>('')

  useEffect(() => {
    const updateSize = () => {
      setTimeout(() => {
        const { view, state } = editor
        if ('node' in state.selection) {
          const node = getSelectedNode(state.selection)
          if (node && (node.type.name === 'customImage' || node.type.name === 'image')) {
            const dom = view.nodeDOM(state.selection.from) as HTMLImageElement
            if (dom && dom.tagName === 'IMG') {
              setNaturalWidth(dom.clientWidth.toString())
            } else if (dom) {
              const img = dom.querySelector('img')
              if (img) {
                setNaturalWidth(img.clientWidth.toString())
              }
            }
          }
        }
      }, 0)
    }

    editor.on('selectionUpdate', updateSize)
    updateSize()

    return () => {
      editor.off('selectionUpdate', updateSize)
    }
  }, [editor])

  const attrs = editor.getAttributes('customImage')

  return (
    <>
      <div className="flex items-center gap-1">
        <span className="text-[10px] text-neutral-400 px-1">가로</span>
        <input
          type="number"
          value={attrs.width || ''}
          onChange={e => editor.chain().updateImageAttrs({ width: e.target.value }).run()}
          placeholder={naturalWidth || "자동"}
          title="이미지 가로 폭(px)"
          className="w-12 px-1 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none placeholder:text-neutral-600"
        />
      </div>
      <div className="flex items-center gap-1">
        <span className="text-[10px] text-neutral-400 px-1">세로</span>
        <input
          type="number"
          value={attrs.height || ''}
          onChange={e => editor.chain().updateImageAttrs({ height: e.target.value }).run()}
          placeholder="560 (기본)"
          title="이미지 세로 높이(px) — 값을 지우면 기본 560px로 돌아갑니다"
          className="w-16 px-1 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none placeholder:text-neutral-600"
        />
      </div>
    </>
  )
}

const ImageLinkInput = ({ editor }: { editor: Editor }) => {
  const attrs = editor.getAttributes('customImage')
  const [localUrl, setLocalUrl] = useState(attrs.href || '')

  const [previousHref, setPreviousHref] = useState(attrs.href)
  if (previousHref !== attrs.href) {
    setPreviousHref(attrs.href)
    setLocalUrl(attrs.href || '')
  }

  const handleBlur = () => {
    let finalUrl = localUrl.trim()
    if (finalUrl && !finalUrl.match(/^https?:\/\//)) {
      finalUrl = `https://${finalUrl}`
      setLocalUrl(finalUrl)
    }
    if (!finalUrl) {
      editor.chain().focus().updateImageAttrs({ href: undefined }).run()
    } else {
      editor.chain().focus().updateImageAttrs({ href: finalUrl }).run()
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleBlur()
        ; (e.target as HTMLElement).blur()
    }
  }

  return (
    <div className="flex items-center gap-2 w-full bg-[#1e1e1e] border border-neutral-700/60 rounded px-2 py-1 mt-1">
      <LinkIcon size={12} className="text-neutral-400 shrink-0" />
      <input
        type="text"
        value={localUrl}
        onChange={e => setLocalUrl(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        placeholder="링크 (https://...)"
        className="w-full text-[11px] font-bold bg-transparent text-neutral-300 outline-none placeholder:text-neutral-600"
      />
    </div>
  )
}

// 버블 메뉴용 글자색 컨트롤 — 배경 테마색 피커(ThemeColorEditor)와 동일한 HSB 슬라이더 UI
const TEXT_COLOR_SWATCHES = [
  '#171717', '#737373', '#dc2626', '#ea580c', '#f59e0b', '#16a34a', '#2563eb', '#7c3aed', '#ffffff',
]

// ⚠ 팝업은 반드시 버블 메뉴 밖(에디터 루트)에서 렌더해야 한다 — 팝업 조작으로 에디터가 블러되면
// 버블 메뉴가 숨는데, 메뉴 내부에서 팝업을 그리면 팝업까지 같이 죽는다 (링크 팝업 promptState와 동일 패턴).
const TextColorPopup = ({ editor, coords, onClose }: { editor: Editor, coords: { top: number; bottom: number; left: number; from: number; to: number }, onClose: () => void }) => {
  const seed = normalizeToHex(editor.getAttributes('textStyle').color || '') || '#171717'
  const [hsb, setHsb] = useState(() => hexToHsb(seed))
  const [hexInput, setHexInput] = useState(seed)
  // 현재 미리보기/적용 색 (state.selection 이 붕괴돼도 화면에 실시간으로 보여줄 진실값)
  const [previewColor, setPreviewColor] = useState(seed)
  const popupRef = useRef<HTMLDivElement>(null)
  // 실제 위치 — 선택 텍스트 '아래'가 기본이지만, 팝업이 화면 밖으로 넘치면 선택 '위'로 뒤집는다.
  // (아래로 뜨면 선택한 글자가 팝업에 가리지 않아 실시간 색 변화를 눈으로 확인할 수 있다)
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: coords.bottom, left: coords.left })

  useLayoutEffect(() => {
    const el = popupRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const margin = 8
    let top = coords.bottom + margin
    // 아래로 넘치면 선택 위쪽에 배치
    if (top + rect.height > vh - margin) {
      const above = coords.top - margin - rect.height
      top = above >= margin ? above : Math.max(margin, vh - margin - rect.height)
    }
    let left = coords.left
    if (left + rect.width > vw - margin) left = vw - margin - rect.width
    if (left < margin) left = margin
    setPos({ top, left })
  }, [coords.top, coords.bottom, coords.left])

  // 스크롤/바깥 클릭 시 자동 닫기 (다른 위젯 팝업과 동일한 UX)
  useEffect(() => {
    const handleScroll = () => onClose()
    const handleClickOutside = (e: MouseEvent) => {
      if (popupRef.current && popupRef.current.contains(e.target as globalThis.Node)) return
      const target = e.target as HTMLElement
      if (target.closest('[data-action="open-text-color"]')) return
      onClose()
    }
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true })
    document.addEventListener('mousedown', handleClickOutside, { capture: true })
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true })
      document.removeEventListener('mousedown', handleClickOutside, { capture: true })
    }
  }, [onClose])

  const applyColor = (hex: string) => {
    setHexInput(hex)
    setPreviewColor(hex)
    // ⚠ 핵심: 슬라이더를 만지면 포커스가 팝업으로 넘어가 에디터의 state.selection 이 붕괴한다.
    //   그래서 focus()에 의존하거나 현재 selection 에 적용하면 색이 엉뚱한 한 글자에만 박힌다.
    //   팝업 열 때 캡처한 원래 범위(coords.from~to)에 setTextSelection 으로 명시 지정 후 적용한다.
    //   focus() 는 쓰지 않는다(스크롤→팝업 자동닫힘 유발). 포커스가 없으면 파란 선택 하이라이트도
    //   사라져 색 변화가 오히려 또렷하게 보인다.
    editor.chain().setTextSelection({ from: coords.from, to: coords.to }).setTextColor(hex).run()
  }

  const handleHsbChange = (h: number, s: number, b: number) => {
    setHsb({ h, s, b })
    applyColor(hsbToHex(h, s, b))
  }

  const currentColor = normalizeToHex(editor.getAttributes('textStyle').color || '') || null

  return (
    <>
      {typeof document !== 'undefined' && createPortal(
        <div
          ref={popupRef}
          className="fixed bg-[#252525] border border-neutral-700/60 rounded-xl shadow-2xl p-4 w-[260px] flex flex-col gap-3 z-[99999] cursor-default text-left animate-in fade-in zoom-in-95 duration-150 font-sans text-neutral-200"
          style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
          data-lenis-prevent="true"
          contentEditable={false}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono font-black text-neutral-300 tracking-wider uppercase">글자 색상 (HSB)</span>
            <button
              type="button"
              onClick={onClose}
              className="text-[10px] text-neutral-400 hover:text-white bg-transparent border-0 cursor-pointer font-bold"
            >
              ✕
            </button>
          </div>

          {/* 실시간 미리보기 — 선택 하이라이트에 가려도 여기서 현재 색을 밝은/어두운 배경 양쪽에서 확인 */}
          <div className="flex rounded-lg overflow-hidden border border-white/10">
            <div className="flex-1 bg-white flex items-center justify-center py-2.5">
              <span style={{ color: previewColor }} className="text-sm font-extrabold tracking-tight">가나다 Aa 12</span>
            </div>
            <div className="flex-1 bg-neutral-950 flex items-center justify-center py-2.5">
              <span style={{ color: previewColor }} className="text-sm font-extrabold tracking-tight">가나다 Aa 12</span>
            </div>
          </div>

          {/* HSB Sliders — 배경 테마색 피커와 동일 조작감 */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] font-mono font-bold text-neutral-400">
                <span>색상 (Hue)</span>
                <span className="text-white font-extrabold">{hsb.h}°</span>
              </div>
              <input
                type="range" min="0" max="360" value={hsb.h}
                onChange={e => handleHsbChange(parseInt(e.target.value, 10), hsb.s, hsb.b)}
                className="w-full h-2 rounded-lg appearance-none cursor-pointer"
                style={{ background: 'linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)' }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] font-mono font-bold text-neutral-400">
                <span>채도 (Saturation)</span>
                <span className="text-white font-extrabold">{hsb.s}%</span>
              </div>
              <input
                type="range" min="0" max="100" value={hsb.s}
                onChange={e => handleHsbChange(hsb.h, parseInt(e.target.value, 10), hsb.b)}
                className="w-full h-2 rounded-lg appearance-none cursor-pointer"
                style={{ background: `linear-gradient(to right, ${hsbToHex(hsb.h, 0, hsb.b)}, ${hsbToHex(hsb.h, 100, hsb.b)})` }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] font-mono font-bold text-neutral-400">
                <span>명도 (Brightness)</span>
                <span className="text-white font-extrabold">{hsb.b}%</span>
              </div>
              <input
                type="range" min="0" max="100" value={hsb.b}
                onChange={e => handleHsbChange(hsb.h, hsb.s, parseInt(e.target.value, 10))}
                className="w-full h-2 rounded-lg appearance-none cursor-pointer"
                style={{ background: `linear-gradient(to right, #000000, ${hsbToHex(hsb.h, hsb.s, 100)})` }}
              />
            </div>
          </div>

          {/* Swatches */}
          <div className="flex items-center gap-1.5 flex-wrap border-t border-white/5 pt-2.5">
            {TEXT_COLOR_SWATCHES.map(hex => (
              <button
                key={hex}
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  setHsb(hexToHsb(hex))
                  applyColor(hex)
                }}
                className={`w-5 h-5 rounded-full border transition-all cursor-pointer ${hexInput.toLowerCase() === hex ? 'border-white ring-2 ring-blue-500 scale-110' : 'border-white/15 hover:border-white/50 hover:scale-105'}`}
                style={{ backgroundColor: hex }}
                title={hex}
              />
            ))}
          </div>

          {/* HEX 입력 + 미리보기 + 기본색 복귀 */}
          <div className="flex items-center gap-2 border-t border-white/5 pt-2.5">
            <span className="w-5 h-5 rounded-full border border-white/20 shrink-0" style={{ backgroundColor: hexInput }} />
            <input
              type="text"
              value={hexInput}
              onChange={e => setHexInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  const norm = normalizeToHex(hexInput)
                  if (norm) {
                    setHsb(hexToHsb(norm))
                    applyColor(norm)
                  }
                }
              }}
              onBlur={() => {
                const norm = normalizeToHex(hexInput)
                if (norm && norm !== currentColor) {
                  setHsb(hexToHsb(norm))
                  applyColor(norm)
                }
              }}
              placeholder="#RRGGBB"
              className="flex-1 min-w-0 px-2 py-1 text-[11px] font-mono font-bold bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 outline-none focus:border-blue-500 uppercase"
            />
            <button
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                editor.chain().setTextSelection({ from: coords.from, to: coords.to }).unsetTextColor().run()
                onClose()
              }}
              className="px-2 py-1 text-[10px] font-bold text-neutral-400 hover:text-white bg-neutral-800 hover:bg-neutral-700 rounded cursor-pointer transition-colors whitespace-nowrap"
              title="글자색 제거 (기본색으로)"
            >
              기본색
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}

// --- Custom FontSize Extension ---
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fontSize: {
      setFontSize: (size: string) => ReturnType
      unsetFontSize: () => ReturnType
    }
    textColor: {
      setTextColor: (color: string) => ReturnType
      unsetTextColor: () => ReturnType
    }
    imageSlider: {
      insertImageSlider: (options: { images: string[], height?: string }) => ReturnType
    }
    textMetrics: {
      setLetterSpacing: (value: string) => ReturnType
      unsetLetterSpacing: () => ReturnType
      setTextScaleX: (value: string) => ReturnType
      unsetTextScaleX: () => ReturnType
    }
  }
}

export const FontSize = Extension.create({
  name: 'fontSize',
  addOptions() {
    return { types: ['textStyle'] }
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: element => element.style.fontSize?.replace(/['"]+/g, ''),
            renderHTML: attributes => {
              if (!attributes.fontSize) return {}
              return { style: `font-size: ${attributes.fontSize}` }
            },
          },
        },
      },
    ]
  },
  addCommands() {
    return {
      setFontSize: fontSize => ({ chain }) => {
        return chain().setMark('textStyle', { fontSize }).run()
      },
      unsetFontSize: () => ({ chain }) => {
        return chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run()
      },
    }
  },
})

// --- 자간(letter-spacing) · 장평(가로 폭 배율) Extension — FontSize와 동일 패턴 ---
// ⚠ 장평은 font-stretch 로는 안 먹는다. 한글 웹폰트는 폭 축(wdth)을 가진 가변폰트가 거의 없어
//    브라우저가 조용히 무시한다. 그래서 실제로 글자를 눌러/늘려 주는 transform: scaleX 를 쓴다.
//    (transform 은 인라인 요소에 안 먹으므로 display:inline-block 을 같이 준다)
export const TextMetrics = Extension.create({
  name: 'textMetrics',
  addOptions() {
    return { types: ['textStyle'] }
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          letterSpacing: {
            default: null,
            parseHTML: element => element.style.letterSpacing || null,
            renderHTML: attributes => {
              if (!attributes.letterSpacing) return {}
              return { style: `letter-spacing: ${attributes.letterSpacing}` }
            },
          },
          textScaleX: {
            default: null,
            parseHTML: element => {
              const m = element.style.transform?.match(/scaleX\(([^)]+)\)/)
              return m ? m[1] : null
            },
            renderHTML: attributes => {
              if (!attributes.textScaleX) return {}
              return {
                style: `display: inline-block; transform: scaleX(${attributes.textScaleX}); transform-origin: left center`,
              }
            },
          },
        },
      },
    ]
  },
  addCommands() {
    return {
      setLetterSpacing: value => ({ chain }) => chain().setMark('textStyle', { letterSpacing: value }).run(),
      unsetLetterSpacing: () => ({ chain }) => chain().setMark('textStyle', { letterSpacing: null }).removeEmptyTextStyle().run(),
      setTextScaleX: value => ({ chain }) => chain().setMark('textStyle', { textScaleX: value }).run(),
      unsetTextScaleX: () => ({ chain }) => chain().setMark('textStyle', { textScaleX: null }).removeEmptyTextStyle().run(),
    }
  },
})

// --- Custom TextColor Extension (textStyle 마크에 color 속성 부여 — FontSize와 동일 패턴) ---
export const TextColor = Extension.create({
  name: 'textColor',
  addOptions() {
    return { types: ['textStyle'] }
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          color: {
            default: null,
            parseHTML: element => element.style.color?.replace(/['"]+/g, '') || null,
            renderHTML: attributes => {
              if (!attributes.color) return {}
              return { style: `color: ${attributes.color}` }
            },
          },
        },
      },
    ]
  },
  addCommands() {
    return {
      setTextColor: color => ({ chain }) => {
        return chain().setMark('textStyle', { color }).run()
      },
      unsetTextColor: () => ({ chain }) => {
        return chain().setMark('textStyle', { color: null }).removeEmptyTextStyle().run()
      },
    }
  },
})

// --- Custom Image Extension ---
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    customImage: {
      setImageAlign: (align: 'left' | 'center' | 'right') => ReturnType
      updateImageAttrs: (options: { width?: string, height?: string, href?: string }) => ReturnType
    }
    buttonLink: {
      insertButtonLink: (options: { href: string, text: string, bgColor?: string, textColor?: string, buttonWidth?: string, buttonHeight?: string, textSize?: string, fontFamily?: string, isBold?: boolean, isItalic?: boolean, align?: string, buttonStyle?: string }) => ReturnType
    }
  }
}

export const CustomImage = Image.extend({
  name: 'customImage',
  inline() {
    return false
  },
  group: 'block',
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: element => element.getAttribute('width') || element.style.width?.replace('px', ''),
      },
      height: {
        default: '560',
        parseHTML: element => element.getAttribute('height') || element.style.height?.replace('px', '') || '560',
      },
      align: {
        default: 'center',
        parseHTML: element => element.getAttribute('data-align') || 'center',
      },
      href: {
        default: null,
        parseHTML: element => {
          // If the image is wrapped in an anchor, get its href
          if (element.parentElement?.tagName.toLowerCase() === 'a') {
            return element.parentElement.getAttribute('href');
          }
          return element.getAttribute('data-href'); // fallback
        }
      }
    }
  },
  parseHTML() {
    return [
      {
        tag: 'a[href] img',
      },
      {
        tag: 'img[src]',
      },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    const { href, align, width, height, ...rest } = HTMLAttributes;

    let alignClass = '!block !mx-auto !my-6 rounded-xl max-w-full h-auto shadow-sm border border-neutral-100';
    if (align === 'left') {
      alignClass = 'float-left mr-6 mb-4 max-w-[90%] sm:max-w-[40%] lg:max-w-[400px] rounded-xl shadow-sm border border-neutral-100';
    } else if (align === 'right') {
      alignClass = 'float-right ml-6 mb-4 max-w-[90%] sm:max-w-[40%] lg:max-w-[400px] rounded-xl shadow-sm border border-neutral-100';
    }

    let style = '';
    if (width) {
      style += `width: ${width}px;`;
    } else {
      style += 'width: auto;';
    }

    const finalHeight = height || '560';
    style += `height: ${finalHeight}px;`;
    style += 'object-fit: cover; object-position: center;';

    const imgAttributes = mergeAttributes(this.options.HTMLAttributes, rest, {
      class: alignClass,
      'data-align': align || 'center',
      'data-href': href, // save it for parsing
      width: width || null,
      height: finalHeight,
      style: style
    });

    const imgHTML: DOMOutputSpec = ['img', imgAttributes];

    if (href) {
      return ['a', { href, target: '_blank', rel: 'noopener noreferrer' }, imgHTML];
    }
    return imgHTML;
  },
  addCommands() {
    return {
      ...this.parent?.(),
      setImageAlign: (align) => ({ commands }) => {
        return commands.updateAttributes('customImage', { align })
      },
      updateImageAttrs: (options) => ({ commands }) => {
        return commands.updateAttributes('customImage', options)
      }
    }
  }
})

// --- Image Slider Extension (여러 이미지를 한 자리에서 넘겨 보는 슬라이드 블록) ---
const ImageSliderNodeView = (props: NodeViewProps) => {
  const { node, updateAttributes, selected, deleteNode } = props
  const selectNode = () => selectEditorNode(props)
  const { images, height, autoplay } = node.attrs

  let parsed: string[] = []
  try {
    const arr = JSON.parse(images || '[]')
    if (Array.isArray(arr)) parsed = arr.filter((s: unknown) => typeof s === 'string' && s)
  } catch { /* 손상된 attrs는 빈 슬라이드로 */ }

  const [current, setCurrent] = useState(0)
  const [slideDir, setSlideDir] = useState(1) // 마지막 이동 방향 — 슬라이드 애니메이션 방향 결정
  const [isUploading, setIsUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const count = parsed.length
  const idx = count === 0 ? 0 : Math.min(current, count - 1)

  const setImages = (arr: string[]) => updateAttributes({ images: JSON.stringify(arr) })

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return
    setIsUploading(true)
    try {
      const uploaded: string[] = []
      for (const file of files) {
        const formData = new FormData()
        formData.append('file', file)
        const response = await fetch('/api/upload', { method: 'POST', body: formData })
        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          throw new Error(errorData?.error || '이미지 업로드에 실패했습니다.')
        }
        const data = await response.json()
        trackSessionUpload(data.url)
        uploaded.push(data.url)
      }
      setImages([...parsed, ...uploaded])
      setCurrent(parsed.length) // 새로 추가한 첫 장으로 이동
    } catch (error) {
      console.error('Slider image upload failed:', error)
      alert(error instanceof Error ? error.message : '이미지 업로드에 실패했습니다.')
    } finally {
      setIsUploading(false)
      e.target.value = ''
    }
  }

  const goTo = (target: number) => {
    setSlideDir(target > idx ? 1 : -1)
    setCurrent(target)
  }

  // 썸네일 스트립에서 넘어오는 순서 변경 — 한 장을 뽑아 그 자리에 끼운다(자리 맞바꾸기가 아니다)
  const reorder = (from: number, to: number) => {
    const next = [...parsed]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setImages(next)
  }

  const removeAt = (i: number) => {
    setImages(parsed.filter((_, j) => j !== i))
    // 앞쪽 장을 지우면 보던 사진이 한 칸 당겨진다 — 그 사진을 계속 보여 준다
    setCurrent(Math.max(0, Math.min(i < idx ? idx - 1 : idx, count - 2)))
  }

  const appliedHeight = Math.max(120, parseInt(height, 10) || 560)

  return (
    <NodeViewWrapper
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        if (e.target === e.currentTarget && typeof selectNode === 'function') {
          e.preventDefault()
          selectNode()
        }
      }}
      className={`mt-10 mb-4 py-4 px-4 border rounded-xl shadow-sm block relative group/sliderwrapper transition-colors ${selected ? 'border-blue-400 bg-blue-50/10 z-20' : 'border-neutral-200 bg-neutral-50 z-auto'}`}
      data-image-slider
    >
      {/* Premium Floating Block Toolbar (다른 위젯 블록과 동일한 이름 있는 그룹 스코프) */}
      <div
        className="absolute -top-10 left-2 flex items-center gap-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg p-1.5 shadow-xl opacity-0 group-hover/sliderwrapper:opacity-100 transition-all z-40 select-none scale-95 group-hover/sliderwrapper:scale-100 w-max whitespace-nowrap"
        contentEditable={false}
      >
        <div
          className="w-5 h-5 flex items-center justify-center cursor-grab active:cursor-grabbing text-neutral-400 hover:text-white relative"
          data-drag-handle
          title="드래그해서 블록 이동"
        >
          <GripVertical size={14} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        </div>
        <span className="text-[10px] text-neutral-200 font-bold px-1 select-none">이미지 슬라이드 ({count === 0 ? '비어있음' : `${idx + 1}/${count}`})</span>
        <button
          onClick={() => fileRef.current?.click()}
          type="button"
          disabled={isUploading}
          className="text-[10px] text-blue-400 hover:text-blue-300 bg-blue-950/40 hover:bg-blue-900/60 border border-blue-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors flex items-center gap-1"
        >
          {isUploading ? <span className="w-2.5 h-2.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" /> : <Plus size={10} />}
          이미지 추가
        </button>
        <button
          onClick={deleteNode}
          type="button"
          className="text-[10px] text-red-400 hover:text-red-300 bg-red-950/40 hover:bg-red-900/60 border border-red-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          블록 삭제
        </button>
      </div>

      <input type="file" accept="image/*" multiple onChange={handleUpload} className="hidden" ref={fileRef} />

      {count === 0 ? (
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="w-full h-40 flex flex-col items-center justify-center gap-2 text-neutral-400 hover:text-neutral-600 border-2 border-dashed border-neutral-300 rounded-xl cursor-pointer transition-colors bg-white"
          contentEditable={false}
        >
          <ImageIcon size={24} />
          <span className="text-xs font-bold">클릭해서 슬라이드 이미지를 추가하세요</span>
        </button>
      ) : (
        <div
          className="relative select-none overflow-hidden rounded-xl border border-neutral-100 shadow-sm"
          style={{ height: `${appliedHeight}px` }}
          contentEditable={false}
        >
          <AnimatePresence initial={false} custom={slideDir}>
            <motion.img
              key={`${idx}-${parsed[idx]}`}
              src={parsed[idx]}
              alt={`슬라이드 ${idx + 1}`}
              custom={slideDir}
              variants={SLIDE_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={SLIDE_TRANSITION}
              className="absolute inset-0 w-full h-full"
              style={{ objectFit: 'cover', objectPosition: 'center' }}
              draggable={false}
            />
          </AnimatePresence>
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={() => { setSlideDir(-1); setCurrent((idx - 1 + count) % count) }}
                className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/45 hover:bg-black/70 text-white flex items-center justify-center transition-colors cursor-pointer z-10"
                title="이전 이미지"
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                onClick={() => { setSlideDir(1); setCurrent((idx + 1) % count) }}
                className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/45 hover:bg-black/70 text-white flex items-center justify-center transition-colors cursor-pointer z-10"
                title="다음 이미지"
              >
                <ChevronRight size={18} />
              </button>
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-black/35 rounded-full px-2.5 py-1.5 z-10">
                {parsed.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => { setSlideDir(i > idx ? 1 : -1); setCurrent(i) }}
                    className={`rounded-full transition-all cursor-pointer ${i === idx ? 'w-4 h-1.5 bg-white' : 'w-1.5 h-1.5 bg-white/50 hover:bg-white/80'}`}
                    title={`${i + 1}번 이미지로`}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 썸네일 스트립 — 순서 변경·장 이동·삭제를 여기서 다 한다 (에디터 전용) */}
      {count > 0 && (
        <div className="mt-2.5" contentEditable={false}>
          <SlideReorderStrip
            images={parsed}
            active={idx}
            onActiveChange={goTo}
            onReorder={reorder}
            onRemove={removeAt}
            disabled={isUploading}
          />
        </div>
      )}

      {/* 슬라이드 설정 행 (에디터 전용 — 발행물에는 노출되지 않음) */}
      {count > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-1.5 px-1" contentEditable={false}>
          <span className="text-[10px] text-neutral-500 font-bold">세로(px)</span>
          <input
            type="number"
            value={height || ''}
            min={120}
            onChange={e => updateAttributes({ height: e.target.value })}
            className="w-16 px-1.5 py-0.5 text-[10px] font-bold border border-neutral-200 bg-white text-neutral-600 rounded outline-none focus:border-blue-400"
          />
          <span className="text-[10px] text-neutral-500 font-bold ml-1">자동재생</span>
          <select
            value={autoplay || '0'}
            onChange={e => updateAttributes({ autoplay: e.target.value })}
            className="px-1.5 py-0.5 text-[10px] font-bold border border-neutral-200 bg-white text-neutral-600 rounded outline-none cursor-pointer"
          >
            <option value="0">끄기</option>
            <option value="3">3초</option>
            <option value="5">5초</option>
            <option value="8">8초</option>
          </select>
        </div>
      )}
    </NodeViewWrapper>
  )
}

export const ImageSlider = Node.create({
  name: 'imageSlider',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      images: {
        default: '[]',
        parseHTML: element => element.getAttribute('data-images') || '[]',
      },
      height: {
        default: '560',
        parseHTML: element => element.getAttribute('data-height') || '560',
      },
      autoplay: {
        default: '0',
        parseHTML: element => element.getAttribute('data-autoplay') || '0',
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="image-slider"]' }]
  },

  renderHTML({ node }) {
    let first = ''
    try {
      const arr = JSON.parse(node.attrs.images || '[]')
      if (Array.isArray(arr) && typeof arr[0] === 'string') first = arr[0]
    } catch { /* 폴백 이미지 없이 렌더 */ }

    const attrs = {
      'data-type': 'image-slider',
      'data-images': node.attrs.images,
      'data-height': node.attrs.height || '560',
      'data-autoplay': node.attrs.autoplay || '0',
      class: 'my-6 block',
    }

    // 스크립트 미동작/SEO용 정적 폴백: 첫 이미지 1장 (HTMLRenderer가 실제로는 슬라이더 컴포넌트로 교체)
    if (first) {
      return ['div', attrs, ['img', {
        src: first,
        class: 'rounded-xl max-w-full mx-auto',
        style: `height: ${parseInt(node.attrs.height, 10) || 560}px; object-fit: cover; object-position: center;`,
      }]]
    }
    return ['div', attrs]
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageSliderNodeView)
  },

  addCommands() {
    return {
      insertImageSlider: (options) => ({ commands }) => {
        return commands.insertContent({
          type: this.name,
          attrs: {
            images: JSON.stringify(options.images || []),
            height: options.height || '560',
          },
        })
      },
    }
  },
})

// --- Columns Extension ---
export const ColumnBlock = Node.create({
  name: 'columnBlock',
  group: 'block',
  content: 'column+',
  isolating: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      layout: {
        default: '50-50',
        parseHTML: element => element.getAttribute('data-layout') || '50-50',
        renderHTML: attributes => {
          return {
            'data-layout': attributes.layout,
          }
        }
      }
    }
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-type="column-block"]',
      },
      {
        tag: 'div.columns-drag-handle-tab',
        ignore: true,
      }
    ]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'column-block',
      class: 'w-full my-6 relative'
    }), 
      ['div', {
        class: 'columns-drag-handle-tab absolute -top-[19px] left-3 bg-blue-600 text-white text-[9px] font-black px-2.5 py-1 rounded-t-md cursor-grab select-none z-30 uppercase tracking-widest hover:bg-blue-750 active:cursor-grabbing',
        contenteditable: 'false',
        'data-drag-handle': ''
      }, '⠿ Columns Block'],
      ['div', { class: 'column-block-content-hole' }, 0]
    ]
  },
  addCommands() {
    return {
      insertTwoColumns: () => ({ commands }) => {
        return commands.insertColumns('50-50');
      },
      insertColumns: (ratio) => ({ tr, dispatch }) => {
        if (dispatch) {
          const schema = this.editor.schema;
          let columns: ProseMirrorNode[] = [];
          
          let layoutPreset = '50-50';
          if (ratio === '50-50') {
            layoutPreset = '50-50';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          } else if (ratio === '30-70') {
            layoutPreset = '30-70';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          } else if (ratio === '70-30') {
            layoutPreset = '70-30';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          } else if (ratio === '40-60') {
            layoutPreset = '40-60';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          } else if (ratio === '60-40') {
            layoutPreset = '60-40';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          } else if (ratio === '33-33-33') {
            layoutPreset = '33-33-33';
            columns = [
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
              schema.nodes.column.create({ width: 'flex-1' }, schema.nodes.paragraph.create()),
            ];
          }

          const node = this.type.create({ layout: layoutPreset }, columns);
          tr.replaceSelectionWith(node);
        }
        return true
      },
      setColumnsLayout: (ratio) => ({ commands }) => {
        return commands.updateAttributes('columnBlock', { layout: ratio })
      }
    }
  }
})

export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  addAttributes() {
    return {
      width: {
        default: 'flex-1',
        parseHTML: element => element.getAttribute('data-width') || 'flex-1',
        renderHTML: attributes => {
          return {
            'data-width': attributes.width,
          }
        }
      }
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="column"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-type': 'column',
      class: 'min-w-0 transition-all relative group'
    }), 0]
  },
})

// --- Custom ButtonLink Extension ---
export const ButtonLinkNodeView = (props: NodeViewProps) => {
  const { node, updateAttributes, selected, getPos, editor, deleteNode } = props;
  const selectNode = () => selectEditorNode(props);
  const { href, text, bgColor, textColor, buttonWidth, buttonHeight, textSize, fontFamily, isBold, isItalic, buttonStyle, align } = node.attrs;

  const [isEditing, setIsEditing] = useState(false);
  const [editHref, setEditHref] = useState(href || '');
  const [editText, setEditText] = useState(text || '');
  const [editStyle, setEditStyle] = useState(buttonStyle || 'default');
  const [editBgColor, setEditBgColor] = useState(bgColor || '#171717');
  const [editTextColor, setEditTextColor] = useState(textColor || '#ffffff');
  const [editButtonWidth, setEditButtonWidth] = useState(buttonWidth || '');
  const [editButtonHeight, setEditButtonHeight] = useState(buttonHeight || '');
  const [editTextSize, setEditTextSize] = useState(textSize || '14');
  const [editAlign, setEditAlign] = useState(align || 'center');
  const [editFontFamily, setEditFontFamily] = useState(fontFamily || '');
  const [editIsBold, setEditIsBold] = useState(isBold || false);
  const [editIsItalic, setEditIsItalic] = useState(isItalic || false);

  const mounted = useHydrated()

  const [coords, setCoords] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  // 스크롤 시 자동 닫기 훅
  useEffect(() => {
    if (!isEditing) return;
    const handleScroll = () => {
      setIsEditing(false);
    };
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [isEditing]);

  // 바깥 클릭(Click Outside) 시 자동 닫기 훅
  useEffect(() => {
    if (!isEditing || !editor) return;

    const handleClickOutside = (e: MouseEvent) => {
      const popupEl = document.querySelector('[data-button-popup="true"]');
      if (popupEl && popupEl.contains(e.target as globalThis.Node)) {
        return;
      }
      // 수정 버튼 클릭 시 닫히는 오작동 방지 (버튼 클릭은 handleEdit가 우선함)
      const target = e.target as HTMLElement;
      if (target.closest('[data-action="edit-button-link"]')) {
        return;
      }
      setIsEditing(false);
    };

    document.addEventListener('mousedown', handleClickOutside, { capture: true });

    return () => {
      document.removeEventListener('mousedown', handleClickOutside, { capture: true });
    };
  }, [isEditing, editor]);

  const buttonRef = useRef<HTMLDivElement>(null);

  const handleEdit = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (typeof getPos === 'function' && editor) {
      const pos = getPos();
      if (typeof pos === 'number') {
        editor.chain().focus().setNodeSelection(pos).run();
      }
    }
    setEditHref(href || '');
    setEditText(text || '');
    setEditStyle(buttonStyle || 'default');
    setEditBgColor(bgColor || '#171717');
    setEditTextColor(textColor || '#ffffff');
    setEditButtonWidth(buttonWidth || '');
    setEditButtonHeight(buttonHeight || '');
    setEditTextSize(textSize || '14');
    setEditAlign(align || 'center');
    setEditFontFamily(fontFamily || '');
    setEditIsBold(isBold || false);
    setEditIsItalic(isItalic || false);

    const rect = e.currentTarget.getBoundingClientRect();
    setCoords({
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height
    });
    setIsEditing(true);
  }

  const handleSave = () => {
    updateAttributes({
      href: editHref, text: editText, buttonStyle: editStyle, bgColor: editBgColor,
      textColor: editTextColor, buttonWidth: editButtonWidth, buttonHeight: editButtonHeight,
      textSize: editTextSize, align: editAlign, fontFamily: editFontFamily, isBold: editIsBold, isItalic: editIsItalic
    });
    setIsEditing(false);
  }

  const renderButton = () => {
    const styleObj: React.CSSProperties = { backgroundColor: bgColor, color: textColor, textDecoration: 'none', fontSize: `${textSize}px` };
    if (buttonWidth) styleObj.width = `${buttonWidth}px`;
    if (buttonHeight) styleObj.height = `${buttonHeight}px`;
    if (fontFamily) styleObj.fontFamily = fontFamily;
    if (isBold) styleObj.fontWeight = 'bold';
    if (isItalic) styleObj.fontStyle = 'italic';

    const preventClick = (e: React.MouseEvent<HTMLElement>) => e.preventDefault();

    switch (buttonStyle) {
      case 'flip':
        return <FlipButton href={href} style={styleObj} onClick={preventClick}>{text}</FlipButton>;
      case 'ripple':
        return <RippleButton href={href} style={styleObj} onClick={preventClick}>{text}</RippleButton>;
      case 'liquid':
        return <LiquidButton href={href} style={styleObj} onClick={preventClick}>{text}</LiquidButton>;
      case 'glow':
        return <GlowButton href={href} style={styleObj} onClick={preventClick}>{text}</GlowButton>;
      case 'shine':
        return <ShineButton href={href} style={styleObj} onClick={preventClick}>{text}</ShineButton>;

      default:
        return <DefaultButton href={href} style={styleObj} onClick={preventClick}>{text}</DefaultButton>;
    }
  }

  return (
    <NodeViewWrapper 
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          if (typeof selectNode === 'function') {
            selectNode()
          } else if (editor && typeof getPos === 'function') {
            const pos = getPos()
            if (typeof pos === 'number') {
              editor.commands.setNodeSelection(pos)
            }
          }
        }
      }}
      className={`mt-10 mb-4 py-8 px-4 border rounded-xl shadow-sm block relative group/btnwrapper transition-colors ${editAlign === 'left' ? 'text-left' : editAlign === 'right' ? 'text-right' : 'text-center'
        } ${isEditing
          ? 'border-blue-500 bg-blue-50/20 z-30 shadow-md'
          : selected
            ? 'border-blue-400 bg-blue-50/10 z-20'
            : 'border-neutral-200 bg-neutral-50 z-auto'
        }`}
      data-button-link
      data-style={buttonStyle}
    >
      <div ref={buttonRef} className="inline-block">
        {renderButton()}
      </div>

      {/* Premium Floating Block Toolbar */}
      <div 
        className="absolute -top-10 left-2 flex items-center gap-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg p-1.5 shadow-xl opacity-0 group-hover/btnwrapper:opacity-100 transition-all z-40 select-none scale-95 group-hover/btnwrapper:scale-100 w-max whitespace-nowrap" 
        contentEditable={false}
      >
        <div
          className="w-5 h-5 flex items-center justify-center cursor-grab active:cursor-grabbing text-neutral-400 hover:text-white relative"
          data-drag-handle
          title="드래그해서 블록 이동"
        >
          <GripVertical size={14} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        </div>
        <span className="text-[10px] text-neutral-200 font-bold px-1 select-none">버튼 링크 (Button Link)</span>
        <button
          onClick={handleEdit}
          type="button"
          className="text-[10px] text-blue-400 hover:text-blue-300 bg-blue-950/40 hover:bg-blue-900/60 border border-blue-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          수정
        </button>
        <button
          onClick={deleteNode}
          type="button"
          className="text-[10px] text-red-400 hover:text-red-300 bg-red-950/40 hover:bg-red-900/60 border border-red-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          삭제
        </button>
      </div>

      {/* 수정 모달 */}
      {isEditing && mounted && typeof document !== 'undefined' && coords && createPortal(
        <div
          data-button-popup="true"
          className="fixed bg-[#252525] border border-neutral-700/60 rounded-xl shadow-2xl p-4 w-max min-w-[340px] flex flex-col gap-3 z-[99999] cursor-default text-left origin-top animate-in fade-in zoom-in-95 duration-150 font-sans text-neutral-200"
          style={{
            top: `${coords.top - window.scrollY + coords.height + 8}px`,
            left: `${coords.left - window.scrollX + coords.width / 2}px`,
            transform: 'translateX(-50%)',
          }}
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
          onKeyPress={e => e.stopPropagation()}
          data-lenis-prevent="true"
          contentEditable={false}
        >
          <div className="text-xs font-bold text-neutral-300">버튼 링크 설정</div>

          <div className="flex flex-col gap-2">
            <input value={editText} onChange={e => { setEditText(e.target.value); updateAttributes({ text: e.target.value }); }} placeholder="버튼 텍스트" className="w-full p-2 text-xs bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 focus:outline-none focus:border-neutral-500" />
            <input value={editHref} onChange={e => { setEditHref(e.target.value); updateAttributes({ href: e.target.value }); }} placeholder="연결할 링크 (URL)" className="w-full p-2 text-xs bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 focus:outline-none focus:border-neutral-500" />
          </div>

          <div className="flex justify-between items-center mt-1 gap-2">
            <div className="flex gap-1.5 items-center">
              <select value={editStyle} onChange={e => { setEditStyle(e.target.value); updateAttributes({ buttonStyle: e.target.value }); }} className="px-1.5 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer max-w-[80px] truncate">
                <option value="default">기본</option>
                <option value="flip">플립</option>
                <option value="ripple">물결</option>
                <option value="liquid">액체</option>
                <option value="glow">글로우</option>
                <option value="shine">샤인</option>
              </select>

              <div className="flex items-center gap-0.5 border border-neutral-700/60 bg-[#1e1e1e] rounded px-1 shrink-0 h-[22px]">
                <span className="text-[9px] text-neutral-400 pl-0.5 scale-90">배경</span>
                <input type="color" value={editBgColor} onChange={e => { setEditBgColor(e.target.value); updateAttributes({ bgColor: e.target.value }); }} className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0" title="배경색상" />
              </div>
              <div className="flex items-center gap-0.5 border border-neutral-700/60 bg-[#1e1e1e] rounded px-1 shrink-0 h-[22px]">
                <span className="text-[9px] text-neutral-400 pl-0.5 scale-90">글자</span>
                <input type="color" value={editTextColor} onChange={e => { setEditTextColor(e.target.value); updateAttributes({ textColor: e.target.value }); }} className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0" title="텍스트색상" />
              </div>

              <div className="w-[1px] h-4 bg-neutral-600 mx-0.5" />
              <button type="button" title="왼쪽 정렬" onClick={() => { setEditAlign('left'); updateAttributes({ align: 'left' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'left' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignLeft size={12} /></button>
              <button type="button" title="가운데 정렬" onClick={() => { setEditAlign('center'); updateAttributes({ align: 'center' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'center' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignCenter size={12} /></button>
              <button type="button" title="오른쪽 정렬" onClick={() => { setEditAlign('right'); updateAttributes({ align: 'right' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'right' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignRight size={12} /></button>
            </div>
          </div>

          <div className="flex items-center gap-3 mt-1">
            <span className="text-[10px] text-neutral-400 font-bold shrink-0">버튼 크기(px)</span>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-neutral-500">너비</span>
              <input
                type="number"
                value={editButtonWidth}
                onChange={e => { setEditButtonWidth(e.target.value); updateAttributes({ buttonWidth: e.target.value }); }}
                placeholder="자동"
                min="0"
                className="w-16 px-1.5 py-0.5 text-[10px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none focus:border-neutral-500 placeholder:text-neutral-600"
              />
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-neutral-500">높이</span>
              <input
                type="number"
                value={editButtonHeight}
                onChange={e => { setEditButtonHeight(e.target.value); updateAttributes({ buttonHeight: e.target.value }); }}
                placeholder="자동"
                min="0"
                className="w-16 px-1.5 py-0.5 text-[10px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none focus:border-neutral-500 placeholder:text-neutral-600"
              />
            </div>
          </div>

          <div className="flex justify-between items-center mt-1 gap-2 border-t border-neutral-800 pt-2">
            <div className="flex gap-1.5 items-center">
              <select value={editFontFamily} onChange={e => { setEditFontFamily(e.target.value); updateAttributes({ fontFamily: e.target.value }); }} title="폰트" className="px-1.5 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer max-w-[80px] truncate">
                <option value="">기본 글꼴</option>
                <option value="'Jua', sans-serif" style={{ fontFamily: "'Jua', sans-serif" }}>주아체</option>
                <option value="'Nanum Myeongjo', serif" style={{ fontFamily: "'Nanum Myeongjo', serif" }}>명조체</option>
                <option value="'Nanum Pen Script', cursive" style={{ fontFamily: "'Nanum Pen Script', cursive" }}>손글씨</option>
                <option value="'Noto Sans KR', sans-serif" style={{ fontFamily: "'Noto Sans KR', sans-serif" }}>고딕체</option>
                {EXTRA_FONTS.map(f => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
              </select>

              <button type="button" title="굵게" onClick={() => { setEditIsBold(!editIsBold); updateAttributes({ isBold: !editIsBold }); }} className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-serif font-bold ${editIsBold ? 'bg-blue-600 text-white' : 'bg-[#1e1e1e] text-neutral-400 border border-neutral-700/60'} transition-colors`}>B</button>
              <button type="button" title="기울임" onClick={() => { setEditIsItalic(!editIsItalic); updateAttributes({ isItalic: !editIsItalic }); }} className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-serif italic ${editIsItalic ? 'bg-blue-600 text-white' : 'bg-[#1e1e1e] text-neutral-400 border border-neutral-700/60'} transition-colors`}>I</button>

              <div className="flex items-center gap-0.5">
                <span className="text-[9px] text-neutral-500 scale-90">크기</span>
                <input type="number" value={editTextSize} onChange={e => { setEditTextSize(e.target.value); updateAttributes({ textSize: e.target.value }); }} className="w-8 px-0.5 py-0.5 text-[10px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none" min="8" max="72" />
              </div>
            </div>
            <div className="flex gap-1 shrink-0">
              <button type="button" onClick={() => setIsEditing(false)} className="px-3 py-1.5 text-[11px] font-bold text-neutral-400 hover:text-white transition-colors whitespace-nowrap">닫기</button>
              <button type="button" onClick={handleSave} className="px-3 py-1.5 text-[11px] font-bold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors shadow-sm whitespace-nowrap">적용</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </NodeViewWrapper>
  )
}

export const ButtonLink = Node.create({
  name: 'buttonLink',
  group: 'block',
  inline: false,
  selectable: true,
  atom: true,
  // 툴바의 ⠿ 드래그 핸들(data-drag-handle)은 spec.draggable이 true여야만 동작한다 (없으면 죽은 UI)
  draggable: true,
  priority: 1000,

  addNodeView() {
    return ReactNodeViewRenderer(ButtonLinkNodeView)
  },

  addAttributes() {
    return {
      href: { default: null, parseHTML: element => element.getAttribute('href') },
      text: { default: 'Button', parseHTML: element => element.getAttribute('data-text') || element.textContent || 'Button' },
      bgColor: { default: '#171717', parseHTML: element => element.getAttribute('data-bg-color') || element.style?.backgroundColor || '#171717' },
      textColor: { default: '#ffffff', parseHTML: element => element.getAttribute('data-text-color') || '#ffffff' },
      buttonWidth: { default: '', parseHTML: element => element.getAttribute('data-button-width') || '' },
      buttonHeight: { default: '', parseHTML: element => element.getAttribute('data-button-height') || '' },
      textSize: { default: '14', parseHTML: element => element.getAttribute('data-text-size') || '14' },
      fontFamily: { default: '', parseHTML: element => element.getAttribute('data-font-family') || '' },
      isBold: { default: false, parseHTML: element => element.getAttribute('data-is-bold') === 'true' },
      isItalic: { default: false, parseHTML: element => element.getAttribute('data-is-italic') === 'true' },
      buttonStyle: { default: 'default', parseHTML: element => element.getAttribute('data-style') || 'default' },
      align: { default: 'center', parseHTML: element => element.getAttribute('data-align') || 'center' }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-button-link]',
      },
      {
        tag: 'a[data-button-link]',
      }
    ]
  },

  renderHTML({ node }) {
    const { href, text, bgColor, textColor, buttonWidth, buttonHeight, textSize, fontFamily, isBold, isItalic, buttonStyle, align } = node.attrs;

    const baseDataAttrs = {
      'data-button-link': '',
      'data-style': buttonStyle,
      'data-bg-color': bgColor,
      'data-text-color': textColor,
      'data-button-width': buttonWidth,
      'data-button-height': buttonHeight,
      'data-text-size': textSize,
      'data-font-family': fontFamily,
      'data-is-bold': isBold ? 'true' : 'false',
      'data-is-italic': isItalic ? 'true' : 'false',
      'data-text': text,
      'data-align': align || 'center'
    };

    const alignClass = align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center';

    // We output a simple fallback for the HTML payload, which HTMLRenderer replaces anyway
    return ['div', mergeAttributes(baseDataAttrs, { class: `my-4 block ${alignClass}` }),
      ['a', { href: href, target: '_blank', class: "inline-block !text-white px-8 py-3.5 rounded-full font-bold text-sm" }, text]
    ]
  },

  addCommands() {
    return {
      insertButtonLink: (options) => ({ commands }) => {
        return commands.insertContent({
          type: this.name,
          attrs: options,
        })
      },
    }
  },
})

// AnimatedText Mark removed


// --- Custom AnimatedTextGroup Extension ---
const AnimatedTextGroupNodeView = (props: NodeViewProps) => {
  const { node, updateAttributes, selected, deleteNode, editor, getPos } = props
  const selectNode = () => selectEditorNode(props)
  const { texts, animationType, textSize, isBold, isItalic, fontFamily, align } = node.attrs;
  const parsedTexts = Array.isArray(texts) ? texts : (typeof texts === 'string' ? JSON.parse(texts || '[""]') : [""]);

  const [isEditing, setIsEditing] = useState(false);
  const [editTexts, setEditTexts] = useState<string[]>(parsedTexts);
  const [editSize, setEditSize] = useState(textSize || 'text-xl');
  const [editBold, setEditBold] = useState(isBold ?? true);
  const [editItalic, setEditItalic] = useState(isItalic ?? false);
  const [editFont, setEditFont] = useState(fontFamily || 'inherit');
  const [editAlign, setEditAlign] = useState(align || 'center');
  const [editAnimationType, setEditAnimationType] = useState(animationType || 'rotating');

  const [coords, setCoords] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  const mounted = useHydrated()

  // 스크롤 시 자동 닫기 훅
  useEffect(() => {
    if (!isEditing) return;
    const handleScroll = () => {
      setIsEditing(false);
    };
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [isEditing]);

  // 바깥 클릭(Click Outside) 시 자동 닫기 훅
  useEffect(() => {
    if (!isEditing || !editor) return;

    const handleClickOutside = (e: MouseEvent) => {
      const popupEl = document.querySelector('[data-animated-popup="true"]');
      if (popupEl && popupEl.contains(e.target as globalThis.Node)) {
        return;
      }
      // 수정 버튼 클릭 시 닫히는 오작동 방지 (버튼 클릭은 handleEdit가 우선함)
      const target = e.target as HTMLElement;
      if (target.closest('[data-action="edit-animated-text"]')) {
        return;
      }
      setIsEditing(false);
    };

    document.addEventListener('mousedown', handleClickOutside, { capture: true });

    return () => {
      document.removeEventListener('mousedown', handleClickOutside, { capture: true });
    };
  }, [isEditing, editor]);

  const handleEdit = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (typeof getPos === 'function' && editor) {
      const pos = getPos();
      if (typeof pos === 'number') {
        editor.chain().focus().setNodeSelection(pos).run();
      }
    }
    setEditTexts(parsedTexts);
    setEditSize(textSize || 'text-xl');
    setEditBold(isBold ?? true);
    setEditItalic(isItalic ?? false);
    setEditFont(fontFamily || 'inherit');
    setEditAlign(align || 'center');
    setEditAnimationType(animationType || 'rotating');

    const rect = e.currentTarget.getBoundingClientRect();
    setCoords({
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height
    });
    setIsEditing(true);
  }

  const handleSave = () => {
    const newTexts = editTexts.map(s => s.trim()).filter(s => s);
    if (newTexts.length > 0) {
      updateAttributes({
        texts: JSON.stringify(newTexts),
        animationType: editAnimationType,
        textSize: editSize,
        isBold: editBold,
        isItalic: editItalic,
        fontFamily: editFont,
        align: editAlign
      });
    }
    setIsEditing(false);
  }

  const appliedClass = `${isBold !== false ? 'font-bold' : ''} ${isItalic ? 'italic' : ''} whitespace-pre-wrap break-words max-w-full`;

  // 변환 로직: 기존 Tailwind 클래스가 남아있을 경우 rem 단위로 변환
  const actualFontSize = editSize.includes('rem') || editSize.includes('px') ? editSize : (
    editSize === 'text-sm' ? '0.875rem' :
      editSize === 'text-base' ? '1rem' :
        editSize === 'text-xl' ? '1.25rem' :
          editSize === 'text-2xl' ? '1.5rem' :
            editSize === 'text-4xl' ? '2.25rem' : '1.25rem'
  );

  const appliedStyle: React.CSSProperties = {
    userSelect: 'none',
    fontFamily: fontFamily !== 'inherit' ? fontFamily : undefined,
    fontSize: actualFontSize
  };

  return (
    <NodeViewWrapper 
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          if (typeof selectNode === 'function') {
            selectNode()
          } else if (editor && typeof getPos === 'function') {
            const pos = getPos()
            if (typeof pos === 'number') {
              editor.commands.setNodeSelection(pos)
            }
          }
        }
      }}
      /* 편집화면 전용 여백(발행은 HTMLRenderer 가 따로 그린다).
         mt 는 호버 툴바(-top-10)가 앉을 자리라 조금은 필요하지만, 예전 mt-10+mb-4+py-8 은
         블록 두 개를 세로로 놓으면 사이가 56px 씩 벌어졌다. */
      className={`mt-5 mb-2 py-3 px-4 border rounded-xl shadow-sm block relative group/atgwrapper transition-colors ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'
        } ${isEditing
          ? 'border-blue-500 bg-blue-50/20 z-30 shadow-md'
          : selected
            ? 'border-blue-400 bg-blue-50/10 z-20'
            : 'border-neutral-200 bg-neutral-50 z-auto'
        }`}
      data-animated-group={animationType}
      style={appliedStyle}
    >
      {/* Premium Floating Block Toolbar — 이름 있는 그룹(atgwrapper)으로 스코프.
          무명 group-hover는 조상 아무 .group(에디터 루트·위젯 블록 래퍼)에나 반응해
          문서 내 모든 애니메이션 텍스트 툴바가 동시에 켜지던 버그의 원인이었다. */}
      <div
        className="absolute -top-10 left-2 flex items-center gap-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg p-1.5 shadow-xl opacity-0 group-hover/atgwrapper:opacity-100 transition-all z-40 select-none scale-95 group-hover/atgwrapper:scale-100 w-max whitespace-nowrap"
        contentEditable={false}
      >
        <div
          className="w-5 h-5 flex items-center justify-center cursor-grab active:cursor-grabbing text-neutral-400 hover:text-white relative"
          data-drag-handle
          title="드래그해서 블록 이동"
        >
          <GripVertical size={14} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        </div>
        <span className="text-[10px] text-neutral-200 font-bold px-1 select-none">텍스트 애니메이션 (Animate UI)</span>
        <button
          onClick={handleEdit}
          type="button"
          className="text-[10px] text-blue-400 hover:text-blue-300 bg-blue-950/40 hover:bg-blue-900/60 border border-blue-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          수정
        </button>
        <button
          onClick={deleteNode}
          type="button"
          className="text-[10px] text-red-400 hover:text-red-300 bg-red-950/40 hover:bg-red-900/60 border border-red-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          삭제
        </button>
      </div>

      {isEditing && mounted && typeof document !== 'undefined' && coords && createPortal(
        <div
          data-animated-popup="true"
          className="fixed bg-[#252525] border border-neutral-700/60 rounded-xl shadow-2xl p-4 w-max min-w-[340px] flex flex-col gap-3 z-[99999] cursor-default text-left origin-top animate-in fade-in zoom-in-95 duration-150 font-sans text-neutral-200"
          style={{
            top: `${coords.top - window.scrollY + coords.height + 8}px`,
            left: `${coords.left - window.scrollX + coords.width / 2}px`,
            transform: 'translateX(-50%)',
          }}
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
          onKeyPress={e => e.stopPropagation()}
          data-lenis-prevent="true"
          contentEditable={false}
        >
          <div className="text-xs font-bold text-neutral-300 flex items-center justify-between gap-4">
            <span>텍스트 내용 수정</span>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-neutral-500 font-bold scale-90">효과:</span>
              <select
                value={editAnimationType}
                onChange={e => {
                  setEditAnimationType(e.target.value);
                  updateAttributes({ animationType: e.target.value });
                }}
                className="px-1 py-0.5 text-[10px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer"
              >
                <option value="rotating">회전 (Rotating)</option>
                <option value="morphing">변형 (Morphing)</option>
                <option value="typing">타이핑 (Typing)</option>
                <option value="splitting">글자쪼개기 (Splitting)</option>
                <option value="sliding">슬라이딩 (Sliding)</option>
                <option value="shimmering">반짝임 (Shimmering)</option>
                <option value="rolling">롤링 (Rolling)</option>
                <option value="highlight">강조 (Highlight)</option>
                <option value="gradient">그라데이션 (Gradient)</option>
                <option value="scramble">해킹체 (Scramble)</option>
                <option value="wave">물결 (Wave)</option>
                <option value="neon">네온 (Neon)</option>
              </select>
            </div>
          </div>
          {editAnimationType === 'rotating' || editAnimationType === 'morphing' ? (
            <textarea
              value={editTexts.join('\n')}
              onChange={(e) => setEditTexts(e.target.value.split('\n'))}
              className="w-full h-24 p-2 text-xs bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 focus:outline-none focus:border-neutral-500 resize-none font-sans"
              placeholder="여러 줄 입력..."
            />
          ) : (
            <input
              value={editTexts[0] || ''}
              onChange={(e) => setEditTexts([e.target.value])}
              className="w-full p-2 text-xs bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 focus:outline-none focus:border-neutral-500"
              placeholder="텍스트 입력"
            />
          )}
          <div className="flex justify-between items-center mt-1 gap-2">
            <div className="flex gap-1.5">
              <select
                value={editSize}
                onChange={e => { setEditSize(e.target.value); updateAttributes({ textSize: e.target.value }); }}
                title="글자 크기"
                className="px-1.5 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer"
              >
                <option value="0.75rem">12</option>
                <option value="0.875rem">14</option>
                <option value="1rem">16</option>
                <option value="1.125rem">18</option>
                <option value="1.25rem">20</option>
                <option value="1.5rem">24</option>
                <option value="1.875rem">30</option>
                <option value="2.25rem">36</option>
                <option value="3rem">48</option>
                <option value="4rem">64</option>
                <option value="5rem">80</option>
                <option value="6rem">96</option>
              </select>
              <select
                value={editFont}
                onChange={e => { setEditFont(e.target.value); updateAttributes({ fontFamily: e.target.value }); }}
                title="폰트"
                className="px-1.5 py-1 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer max-w-[90px] truncate"
              >
                <option value="inherit">기본 폰트</option>
                <option value='"Noto Sans KR", sans-serif' style={{ fontFamily: '"Noto Sans KR", sans-serif' }}>고딕</option>
                <option value='"Nanum Myeongjo", serif' style={{ fontFamily: '"Nanum Myeongjo", serif' }}>명조</option>
                <option value='"Nanum Pen Script", cursive' style={{ fontFamily: '"Nanum Pen Script", cursive' }}>손글씨</option>
                <option value='"Jua", sans-serif' style={{ fontFamily: '"Jua", sans-serif' }}>주아</option>
                {EXTRA_FONTS.map(f => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
              </select>
              <button type="button" title="굵게" onClick={() => { setEditBold(!editBold); updateAttributes({ isBold: !editBold }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editBold ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><Bold size={12} /></button>
              <button type="button" title="기울임" onClick={() => { setEditItalic(!editItalic); updateAttributes({ isItalic: !editItalic }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editItalic ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><Italic size={12} /></button>
              <div className="w-[1px] h-4 bg-neutral-600 mx-1 self-center" />
              <button type="button" title="왼쪽 정렬" onClick={() => { setEditAlign('left'); updateAttributes({ align: 'left' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'left' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignLeft size={12} /></button>
              <button type="button" title="가운데 정렬" onClick={() => { setEditAlign('center'); updateAttributes({ align: 'center' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'center' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignCenter size={12} /></button>
              <button type="button" title="오른쪽 정렬" onClick={() => { setEditAlign('right'); updateAttributes({ align: 'right' }); }} className={`p-1 rounded flex items-center justify-center transition-colors ${editAlign === 'right' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'} border`}><AlignRight size={12} /></button>
            </div>
            <div className="flex gap-1 shrink-0">
              <button type="button" onClick={deleteNode} className="px-2.5 py-1.5 text-[11px] font-bold text-red-400 hover:text-red-300 hover:bg-red-400/10 rounded transition-colors whitespace-nowrap">삭제</button>
              <button type="button" onClick={() => setIsEditing(false)} className="px-3 py-1.5 text-[11px] font-bold text-neutral-400 hover:text-white transition-colors whitespace-nowrap">취소</button>
              <button type="button" onClick={handleSave} className="px-3 py-1.5 text-[11px] font-bold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors shadow-sm whitespace-nowrap">적용</button>
            </div>
          </div>
        </div>,
        document.body
      )}



      {animationType === 'rotating' && (
        <span className={`${appliedClass} inline-flex align-bottom relative bg-white px-4 py-1 rounded shadow-sm`}>
          <TextRotate texts={parsedTexts} className={`w-full ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'} min-w-[120px]`} />
        </span>
      )}

      {animationType === 'morphing' && (
        <span className={`${appliedClass} relative inline-block bg-white px-4 py-1 rounded shadow-sm overflow-hidden min-w-[120px]`}>
          <TextMorph texts={parsedTexts} className={`w-full ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'}`} />
        </span>
      )}

      {animationType === 'typing' && <span className={`${appliedClass}`}><TypingText text={parsedTexts[0]} /></span>}
      {animationType === 'splitting' && <span className={`${appliedClass}`}><SplittingText text={parsedTexts[0]} /></span>}
      {animationType === 'sliding' && <span className={`${appliedClass}`}><SlidingText text={parsedTexts[0]} /></span>}
      {animationType === 'shimmering' && <span className={`${appliedClass}`}><ShimmeringText text={parsedTexts[0]} /></span>}
      {animationType === 'rolling' && <span className={`${appliedClass}`}><RollingText text={parsedTexts[0]} /></span>}
      {animationType === 'highlight' && <span className={`${appliedClass}`}><HighlightText text={parsedTexts[0]} /></span>}
      {animationType === 'gradient' && <span className={`${appliedClass}`}><GradientText text={parsedTexts[0]} /></span>}
      {animationType === 'scramble' && <span className={`${appliedClass}`}><ScrambleText text={parsedTexts[0]} /></span>}
      {animationType === 'wave' && <span className={`${appliedClass}`}><WaveText text={parsedTexts[0]} /></span>}
      {animationType === 'neon' && <span className={`${appliedClass}`}><NeonText text={parsedTexts[0]} /></span>}
    </NodeViewWrapper>
  )
}

export const AnimatedTextGroup = Node.create({
  name: 'animatedTextGroup',
  group: 'block',
  atom: true,
  draggable: true,

  addNodeView() {
    return ReactNodeViewRenderer(AnimatedTextGroupNodeView)
  },

  addAttributes() {
    return {
      texts: {
        default: '["Hello", "World"]',
        parseHTML: element => element.getAttribute('data-texts') || '["Hello", "World"]'
      },
      animationType: {
        default: 'rotating',
        parseHTML: element => element.getAttribute('data-animated-group') || 'rotating'
      },
      textSize: {
        default: 'text-xl',
        parseHTML: element => element.getAttribute('data-text-size') || 'text-xl'
      },
      isBold: {
        default: true,
        parseHTML: element => element.getAttribute('data-is-bold') === 'true'
      },
      isItalic: {
        default: false,
        parseHTML: element => element.getAttribute('data-is-italic') === 'true'
      },
      fontFamily: {
        default: 'inherit',
        parseHTML: element => element.getAttribute('data-font-family') || 'inherit'
      },
      align: {
        default: 'center',
        parseHTML: element => element.getAttribute('data-align') || 'center'
      }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-animated-group]'
      }
    ]
  },

  renderHTML({ node }) {
    const { texts, animationType, textSize, isBold, isItalic, fontFamily, align } = node.attrs;
    const parsedTexts = Array.isArray(texts) ? texts : (typeof texts === 'string' ? JSON.parse(texts || '[""]') : [""]);
    const baseAttrs = {
      'data-animated-group': animationType,
      'data-texts': JSON.stringify(parsedTexts),
      'data-text-size': textSize || '1.25rem',
      'data-is-bold': isBold ?? true,
      'data-is-italic': isItalic ?? false,
      'data-font-family': fontFamily || 'inherit',
      'data-align': align || 'center'
    };
    const appliedClass = `${isBold !== false ? 'font-bold' : ''} ${isItalic ? 'italic' : ''} whitespace-pre-wrap break-words max-w-full`;

    const actualFontSize = textSize.includes('rem') || textSize.includes('px') ? textSize : (
      textSize === 'text-sm' ? '0.875rem' :
        textSize === 'text-base' ? '1rem' :
          textSize === 'text-xl' ? '1.25rem' :
            textSize === 'text-2xl' ? '1.5rem' :
              textSize === 'text-4xl' ? '2.25rem' : '1.25rem'
    );

    let styleStr = '';
    if (fontFamily !== 'inherit') styleStr += `font-family: ${fontFamily}; `;
    styleStr += `font-size: ${actualFontSize};`;
    const appliedStyle = styleStr;

    if (animationType === 'rotating') {
      const items = parsedTexts.map((text: string) => ['div', { class: 'h-[1.5em] flex items-center justify-center whitespace-nowrap' }, text]);
      items.push(['div', { class: 'h-[1.5em] flex items-center justify-center whitespace-nowrap' }, parsedTexts[0]]); // loop

      return ['div', mergeAttributes(baseAttrs, { class: `my-4 block ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'}` }),
        ['span', { class: `${appliedClass} inline-flex flex-col h-[1.5em] overflow-hidden align-bottom relative px-4 py-1 rounded shadow-sm`, style: appliedStyle },
          ['div', { class: `flex flex-col animate-[slideUpGroup_10s_linear_infinite]` }, ...items]
        ]
      ]
    }

    if (animationType === 'morphing') {
      const items = parsedTexts.map((text: string, i: number) => {
        return ['span', { class: 'absolute inset-0 flex items-center justify-center animate-[fadeLoop_10s_linear_infinite]', style: `animation-delay: ${(i / parsedTexts.length) * 10}s; opacity: 0;` }, text]
      });
      return ['div', mergeAttributes(baseAttrs, { class: `my-4 block ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'}` }),
        ['span', { class: `${appliedClass} relative inline-block h-[1.5em] min-w-[200px] px-4 py-1 rounded shadow-sm overflow-hidden`, style: appliedStyle }, ...items]
      ]
    }

    return ['div', mergeAttributes(baseAttrs, { class: `${appliedClass} inline-block px-1`, style: appliedStyle }), parsedTexts[0] || ''];
  },

  addCommands() {
    return {
      insertAnimatedTextGroup: (options: AnimatedTextAttributes) => ({ commands }) => {
        return commands.insertContent({
          type: this.name,
          attrs: options,
        })
      },
    }
  },
})

// --- Custom FAQ Block Extension ---
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    faqBlock: {
      insertFaqBlock: (options: { question: string, answer: string }) => ReturnType
    }
  }
}

const FaqBlockNodeView = (props: NodeViewProps) => {
  const { node, updateAttributes, selected, deleteNode } = props
  const {
    question,
    answer,
    qFont,
    qSize,
    qColor,
    qBold,
    qItalic,
    aFont,
    aSize,
    aColor,
    aBold,
    aItalic,
    borderStyle,
    hoverBg
  } = node.attrs

  const cleanQuestion = (question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');

  const [isEditing, setIsEditing] = useState(false)
  const mounted = useHydrated()

  const [localQuestion, setLocalQuestion] = useState(cleanQuestion || '')
  const [localAnswer, setLocalAnswer] = useState(answer || '')

  // 스타일 수정을 위한 로컬 상태들
  const [localQFont, setLocalQFont] = useState(qFont || 'inherit')
  const [localQSize, setLocalQSize] = useState(qSize || '15px')
  const [localQColor, setLocalQColor] = useState(qColor || '')
  const [localQBold, setLocalQBold] = useState(qBold ?? true)
  const [localQItalic, setLocalQItalic] = useState(qItalic ?? false)

  const [localAFont, setLocalAFont] = useState(aFont || 'inherit')
  const [localASize, setLocalASize] = useState(aSize || '14px')
  const [localAColor, setLocalAColor] = useState(aColor || '')
  const [localABold, setLocalABold] = useState(aBold ?? false)
  const [localAItalic, setLocalAItalic] = useState(aItalic ?? false)

  const [localBorderStyle, setLocalBorderStyle] = useState(borderStyle || 'minimal')
  const [localHoverBg, setLocalHoverBg] = useState(hoverBg || 'tint')

  const [isOpen, setIsOpen] = useState(false) // 에디터 내부 미리보기용 아코디언 오픈 상태

  // node.attrs 가 업데이트되면 로컬 폼 상태도 100% 실시간 자동 동기화 (유실/초기화 원천 봉쇄)
  const [previousAttrs, setPreviousAttrs] = useState(node.attrs)
  if (previousAttrs !== node.attrs) {
    setPreviousAttrs(node.attrs)
    const currentClean = (node.attrs.question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');
    setLocalQuestion(currentClean || '')
    setLocalAnswer(node.attrs.answer || '')
    setLocalQFont(node.attrs.qFont || 'inherit')
    setLocalQSize(node.attrs.qSize || '15px')
    setLocalQColor(node.attrs.qColor || '')
    setLocalQBold(node.attrs.qBold ?? true)
    setLocalQItalic(node.attrs.qItalic ?? false)
    setLocalAFont(node.attrs.aFont || 'inherit')
    setLocalASize(node.attrs.aSize || '14px')
    setLocalAColor(node.attrs.aColor || '')
    setLocalABold(node.attrs.aBold ?? false)
    setLocalAItalic(node.attrs.aItalic ?? false)
    setLocalBorderStyle(node.attrs.borderStyle || 'minimal')
    setLocalHoverBg(node.attrs.hoverBg || 'tint')
  }

  const handleEdit = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation()
    const currentClean = (node.attrs.question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');
    setLocalQuestion(currentClean || '')
    setLocalAnswer(node.attrs.answer || '')
    setLocalQFont(node.attrs.qFont || 'inherit')
    setLocalQSize(node.attrs.qSize || '15px')
    setLocalQColor(node.attrs.qColor || '')
    setLocalQBold(node.attrs.qBold ?? true)
    setLocalQItalic(node.attrs.qItalic ?? false)
    setLocalAFont(node.attrs.aFont || 'inherit')
    setLocalASize(node.attrs.aSize || '14px')
    setLocalAColor(node.attrs.aColor || '')
    setLocalABold(node.attrs.aBold ?? false)
    setLocalAItalic(node.attrs.aItalic ?? false)
    setLocalBorderStyle(node.attrs.borderStyle || 'minimal')
    setLocalHoverBg(node.attrs.hoverBg || 'tint')
    setIsEditing(true)
  }

  const handleSave = () => {
    const finalizedQuestion = localQuestion.replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');
    updateAttributes({
      question: finalizedQuestion,
      answer: localAnswer,
      qFont: localQFont,
      qSize: localQSize,
      qColor: localQColor,
      qBold: localQBold,
      qItalic: localQItalic,
      aFont: localAFont,
      aSize: localASize,
      aColor: localAColor,
      aBold: localABold,
      aItalic: localAItalic,
      borderStyle: localBorderStyle,
      hoverBg: localHoverBg
    })
    setIsEditing(false)
  }

  // 테마별/보더 스타일별 래퍼 클래스 및 장식적 요소 빌드
  // ⚠ 래퍼에 overflow-hidden 금지 — 플로팅 툴바(수정/삭제)가 -top-10(래퍼 위쪽)에 뜨므로
  // overflow-hidden 이면 잘려서 영영 안 보인다(버튼링크/애니텍스트 래퍼와 동일 규칙). 내부 아코디언
  // 박스와 펼침 애니메이션 컨테이너가 각자 overflow-hidden 을 갖고 있어 클리핑은 거기서 해결된다.
  let wrapperClass = "mt-10 mb-3 transition-all duration-300 relative group/faqwrapper select-none "
  if (selected) {
    wrapperClass += "border border-blue-500/60 bg-blue-50/5 dark:bg-blue-950/5 rounded-2xl "
  }

  let accordionBoxClass = "transition-all duration-300 relative overflow-hidden "
  let decorationLeftBar = null
  let listDotIndicator = null

  if (localBorderStyle === 'glass') {
    // 1. 피그마 글래스모피즘: 화이트 바탕에서도 완벽히 입체적으로 구별되는 영롱한 Glass Card
    accordionBoxClass += "bg-gradient-to-br from-white/95 to-white/40 dark:from-neutral-900/95 dark:to-neutral-900/40 backdrop-blur-md border border-white/80 dark:border-neutral-800/80 shadow-[0_8px_32px_rgba(0,0,0,0.03),inset_0_1px_1px_rgba(255,255,255,0.7)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.2)] rounded-2xl px-6 py-5 "
  } else if (localBorderStyle === 'solid') {
    // 2. 모던 솔리드 블록: 좌측 시그니처 굵은 블루 바가 박혀 확실한 존재감을 드러내는 위젯 형태
    accordionBoxClass += "border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/40 rounded-xl pl-6 pr-5 py-[18px] "
    decorationLeftBar = (
      <div className="absolute left-0 top-0 bottom-0 w-[5px] bg-blue-600 dark:bg-blue-500" />
    )
  } else {
    // 3. Stripe Minimal: 극도로 얇고 깔끔한 하단선에 깜찍한 블루 도트 리스트 지시자가 달린 명품형
    accordionBoxClass += "border-b border-neutral-200/80 dark:border-neutral-800/60 py-5 "
    listDotIndicator = (
      <span className="w-1.5 h-1.5 rounded-full bg-blue-600 dark:bg-blue-400 mr-2.5 shrink-0 transition-transform duration-300 group-hover/faqwrapper:scale-125" />
    )
  }

  if (localHoverBg === 'tint' && localBorderStyle !== 'glass') {
    accordionBoxClass += "hover:bg-blue-50/20 dark:hover:bg-blue-950/5 rounded-lg px-2.5 -mx-2.5 "
  }

  const questionStyle: React.CSSProperties = {
    fontFamily: localQFont !== 'inherit' ? localQFont : undefined,
    fontSize: localQSize,
    color: localQColor || undefined,
    fontWeight: localQBold ? 'bold' : 'normal',
    fontStyle: localQItalic ? 'italic' : 'normal',
  }

  const answerStyle: React.CSSProperties = {
    fontFamily: localAFont !== 'inherit' ? localAFont : undefined,
    fontSize: localASize,
    color: localAColor || undefined,
    fontWeight: localABold ? 'bold' : 'normal',
    fontStyle: localAItalic ? 'italic' : 'normal',
  }

  const selectNode = () => selectEditorNode(props)

  return (
    <NodeViewWrapper 
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          selectNode()
        }
      }}
      className={wrapperClass}
    >
      <div className={accordionBoxClass}>
        {decorationLeftBar}
        {/* 아코디언 미리보기 헤더 */}
        <div
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center justify-between cursor-pointer text-neutral-900 dark:text-neutral-100 pr-16 gap-6 hover:opacity-85 transition-opacity"
        >
          <div className="flex items-center">
            {listDotIndicator}
            <span style={questionStyle} className="tracking-tight leading-relaxed font-semibold">
              {cleanQuestion || '질문을 입력하세요'}
            </span>
          </div>
          <ChevronDown
            size={16}
            strokeWidth={2.5}
            className={`text-neutral-400 dark:text-neutral-500 transition-all duration-300 shrink-0 ${isOpen ? 'rotate-180 text-blue-600 dark:text-blue-400 scale-105' : ''
              }`}
          />
        </div>

        {/* 아코디언 미리보기 본문 */}
        <AnimatePresence initial={false}>
          {isOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{
                height: 'auto',
                opacity: 1,
              }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              style={{
                overflow: 'hidden',
              }}
            >
              <div style={answerStyle} className="mt-3 whitespace-pre-wrap leading-relaxed pr-16">
                {node.attrs.answer || '답변을 입력하세요'}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Premium Floating Block Toolbar */}
      <div
        className="absolute -top-10 left-2 flex items-center gap-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg p-1.5 shadow-xl opacity-0 group-hover/faqwrapper:opacity-100 transition-all z-40 select-none scale-95 group-hover/faqwrapper:scale-100 w-max whitespace-nowrap"
        contentEditable={false}
      >
        <div
          className="w-5 h-5 flex items-center justify-center cursor-grab active:cursor-grabbing text-neutral-400 hover:text-white relative"
          data-drag-handle
          title="드래그해서 블록 이동"
        >
          <GripVertical size={14} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        </div>
        <span className="text-[10px] text-neutral-300 font-bold px-1 select-none">아코디언 블록 (FAQ)</span>
        <button
          onClick={handleEdit}
          type="button"
          className="text-[10px] text-blue-400 hover:text-blue-300 bg-blue-950/40 hover:bg-blue-900/60 border border-blue-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          수정
        </button>
        <button
          onClick={deleteNode}
          type="button"
          className="text-[10px] text-red-400 hover:text-red-300 bg-red-950/40 hover:bg-red-900/60 border border-red-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          삭제
        </button>
      </div>

      {/* FAQ 스타일 & 텍스트 수정 폼 모달 (Figma 슬레이트 다크 미니멀리스트 팝업) */}
      {isEditing && mounted && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[9999] flex items-center justify-center p-4"
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
          onKeyPress={e => e.stopPropagation()}
          data-lenis-prevent="true"
          contentEditable={false}
        >
          <div className="w-full max-w-md bg-[#181818] border border-neutral-800 rounded-xl shadow-2xl p-5 flex flex-col gap-4 text-left animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] overflow-y-auto no-scrollbar font-sans text-neutral-200">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-neutral-400" />
                <h3 className="text-sm font-bold text-neutral-200 tracking-tight">
                  아코디언 설정
                </h3>
              </div>
              <button
                type="button"
                title="닫기"
                onClick={() => setIsEditing(false)}
                className="text-neutral-500 hover:text-neutral-300 transition-colors"
              >
                <X size={15} />
              </button>
            </div>

            {/* 1. 아코디언 기본 구조 텍스트 입력 */}
            <div className="flex flex-col gap-4 bg-[#181818]">
              <div className="flex flex-col gap-1">
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  질문 (제목)
                </label>
                <input
                  value={localQuestion}
                  onChange={e => setLocalQuestion(e.target.value)}
                  placeholder="질문을 입력하세요…"
                  className="w-full px-3 py-2.5 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 transition-colors text-neutral-200 placeholder-neutral-600 font-sans font-medium"
                />
              </div>

              {/* 질문 스타일 툴바 */}
              <div className="bg-[#181818] border border-neutral-800 p-2.5 rounded-lg flex flex-wrap gap-2 items-center">
                <span className="text-[10px] text-neutral-300 font-bold mr-1">질문 스타일</span>

                {/* 폰트 셀렉트 */}
                <select
                  value={localQFont}
                  onChange={e => setLocalQFont(e.target.value)}
                  title="질문 폰트"
                  className="px-2 py-1 text-[10px] font-bold border border-neutral-800 bg-[#222] text-neutral-300 rounded-md outline-none cursor-pointer focus:border-neutral-600"
                >
                  <option value="inherit">기본 폰트</option>
                  <option value='"Noto Sans KR", sans-serif' style={{ fontFamily: '"Noto Sans KR", sans-serif' }}>고딕</option>
                  <option value='"Nanum Myeongjo", serif' style={{ fontFamily: '"Nanum Myeongjo", serif' }}>명조</option>
                  <option value='"Nanum Pen Script", cursive' style={{ fontFamily: '"Nanum Pen Script", cursive' }}>손글씨</option>
                  <option value='"Jua", sans-serif' style={{ fontFamily: '"Jua", sans-serif' }}>주아</option>
                  {EXTRA_FONTS.map(f => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
                </select>

                {/* 사이즈 셀렉트 & 자유형 기입 인풋 */}
                <div className="flex items-center gap-1 bg-[#222] border border-neutral-800 rounded-md px-1.5 py-0.5 h-7">
                  <select
                    value={['10px', '12px', '13px', '14px', '15px', '16px', '18px', '20px', '24px', '28px', '32px', '36px', '40px', '48px', '56px', '64px', '72px'].includes(localQSize) ? localQSize : ''}
                    onChange={e => setLocalQSize(e.target.value || localQSize)}
                    className="text-[10px] font-bold bg-transparent text-neutral-300 outline-none cursor-pointer"
                  >
                    <option value="">수동</option>
                    <option value="10px">10px</option>
                    <option value="12px">12px</option>
                    <option value="13px">13px</option>
                    <option value="14px">14px</option>
                    <option value="15px">15px</option>
                    <option value="16px">16px</option>
                    <option value="18px">18px</option>
                    <option value="20px">20px</option>
                    <option value="24px">24px</option>
                    <option value="28px">28px</option>
                    <option value="32px">32px</option>
                    <option value="36px">36px</option>
                    <option value="40px">40px</option>
                    <option value="48px">48px</option>
                    <option value="56px">56px</option>
                    <option value="64px">64px</option>
                    <option value="72px">72px</option>
                  </select>
                  <input
                    type="text"
                    value={localQSize}
                    onChange={e => setLocalQSize(e.target.value)}
                    placeholder="Size"
                    className="w-10 text-[10px] text-center font-bold bg-[#181818] text-neutral-200 border border-neutral-800 rounded outline-none py-px focus:border-neutral-600"
                  />
                </div>

                {/* 볼드/이탤릭 토글 */}
                <button
                  type="button"
                  title="굵게"
                  onClick={() => setLocalQBold(!localQBold)}
                  className={`w-7 h-7 rounded-md flex items-center justify-center font-bold text-[10px] transition-colors cursor-pointer border ${localQBold ? 'bg-blue-600 text-white border-blue-600 font-extrabold' : 'bg-[#222] text-neutral-400 border-neutral-800 hover:text-neutral-200'
                    }`}
                >
                  B
                </button>
                <button
                  type="button"
                  title="기울임"
                  onClick={() => setLocalQItalic(!localQItalic)}
                  className={`w-7 h-7 rounded-md flex items-center justify-center italic text-[10px] transition-colors cursor-pointer border ${localQItalic ? 'bg-blue-600 text-white border-blue-600 font-extrabold' : 'bg-[#222] text-neutral-400 border-neutral-800 hover:text-neutral-200'
                    }`}
                >
                  I
                </button>

                {/* 색상 피커 */}
                <div className="flex items-center gap-1.5 border border-neutral-800 bg-[#222] rounded-md px-1.5 shrink-0 h-7">
                  <span className="text-[8px] text-neutral-400 font-black uppercase">Color</span>
                  <input
                    type="color"
                    value={localQColor || '#ffffff'}
                    onChange={e => setLocalQColor(e.target.value)}
                    className="w-4 h-4 rounded cursor-pointer bg-transparent border-0 p-0"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1 mt-1">
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  답변 (내용)
                </label>
                <textarea
                  value={localAnswer}
                  onChange={e => setLocalAnswer(e.target.value)}
                  placeholder="답변을 입력하세요…"
                  className="w-full h-24 px-3 py-2.5 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 transition-colors text-neutral-200 placeholder-neutral-600 font-sans resize-none leading-relaxed font-medium"
                />
              </div>

              {/* 답변 스타일 툴바 */}
              <div className="bg-[#181818] border border-neutral-800 p-2.5 rounded-lg flex flex-wrap gap-2 items-center">
                <span className="text-[10px] text-neutral-300 font-bold mr-1">답변 스타일</span>

                {/* 폰트 셀렉트 */}
                <select
                  value={localAFont}
                  onChange={e => setLocalAFont(e.target.value)}
                  title="답변 폰트"
                  className="px-2 py-1 text-[10px] font-bold border border-neutral-800 bg-[#222] text-neutral-300 rounded-md outline-none cursor-pointer focus:border-neutral-600"
                >
                  <option value="inherit">기본 폰트</option>
                  <option value='"Noto Sans KR", sans-serif' style={{ fontFamily: '"Noto Sans KR", sans-serif' }}>고딕</option>
                  <option value='"Nanum Myeongjo", serif' style={{ fontFamily: '"Nanum Myeongjo", serif' }}>명조</option>
                  <option value='"Nanum Pen Script", cursive' style={{ fontFamily: '"Nanum Pen Script", cursive' }}>손글씨</option>
                  <option value='"Jua", sans-serif' style={{ fontFamily: '"Jua", sans-serif' }}>주아</option>
                  {EXTRA_FONTS.map(f => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
                </select>

                {/* 사이즈 셀렉트 & 자유형 기입 인풋 */}
                <div className="flex items-center gap-1 bg-[#222] border border-neutral-800 rounded-md px-1.5 py-0.5 h-7">
                  <select
                    value={['10px', '12px', '13px', '14px', '15px', '16px', '18px', '20px', '24px', '28px', '32px', '36px', '40px', '48px', '56px', '64px', '72px'].includes(localASize) ? localASize : ''}
                    onChange={e => setLocalASize(e.target.value || localASize)}
                    className="text-[10px] font-bold bg-transparent text-neutral-300 outline-none cursor-pointer"
                  >
                    <option value="">수동</option>
                    <option value="10px">10px</option>
                    <option value="12px">12px</option>
                    <option value="13px">13px</option>
                    <option value="14px">14px</option>
                    <option value="15px">15px</option>
                    <option value="16px">16px</option>
                    <option value="18px">18px</option>
                    <option value="20px">20px</option>
                    <option value="24px">24px</option>
                    <option value="28px">28px</option>
                    <option value="32px">32px</option>
                    <option value="36px">36px</option>
                    <option value="40px">40px</option>
                    <option value="48px">48px</option>
                    <option value="56px">56px</option>
                    <option value="64px">64px</option>
                    <option value="72px">72px</option>
                  </select>
                  <input
                    type="text"
                    value={localASize}
                    onChange={e => setLocalASize(e.target.value)}
                    placeholder="Size"
                    className="w-10 text-[10px] text-center font-bold bg-[#181818] text-neutral-200 border border-neutral-800 rounded outline-none py-px focus:border-neutral-600"
                  />
                </div>

                {/* 볼드/이탤릭 토글 */}
                <button
                  type="button"
                  title="굵게"
                  onClick={() => setLocalABold(!localABold)}
                  className={`w-7 h-7 rounded-md flex items-center justify-center font-bold text-[10px] transition-colors cursor-pointer border ${localABold ? 'bg-blue-600 text-white border-blue-600 font-extrabold' : 'bg-[#222] text-neutral-400 border-neutral-800 hover:text-neutral-200'
                    }`}
                >
                  B
                </button>
                <button
                  type="button"
                  title="기울임"
                  onClick={() => setLocalAItalic(!localAItalic)}
                  className={`w-7 h-7 rounded-md flex items-center justify-center italic text-[10px] transition-colors cursor-pointer border ${localAItalic ? 'bg-blue-600 text-white border-blue-600 font-extrabold' : 'bg-[#222] text-neutral-400 border-neutral-800 hover:text-neutral-200'
                    }`}
                >
                  I
                </button>

                {/* 색상 피커 */}
                <div className="flex items-center gap-1.5 border border-neutral-800 bg-[#222] rounded-md px-1.5 shrink-0 h-7">
                  <span className="text-[8px] text-neutral-400 font-black uppercase">Color</span>
                  <input
                    type="color"
                    value={localAColor || '#a3a3a3'}
                    onChange={e => setLocalAColor(e.target.value)}
                    className="w-4 h-4 rounded cursor-pointer bg-transparent border-0 p-0"
                  />
                </div>
              </div>

              {/* 3. 아코디언 테두리 및 효과 레이아웃 테마 */}
              <div className="grid grid-cols-2 gap-3.5 pt-3.5 border-t border-neutral-800 bg-[#181818]">
                <div className="flex flex-col gap-1">
                  <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                    테두리 테마
                  </label>
                  <select
                    value={localBorderStyle}
                    onChange={e => setLocalBorderStyle(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-neutral-800 bg-[#222] text-neutral-200 rounded-lg outline-none cursor-pointer focus:border-neutral-600 font-sans font-bold"
                  >
                    <option value="minimal">Stripe 하단선형 (Minimal)</option>
                    <option value="glass">갤러리 글래스모피즘 (Glass Card)</option>
                    <option value="solid">모던 다크 보더 블록형 (Solid Block)</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                    마우스 오버 효과
                  </label>
                  <select
                    value={localHoverBg}
                    onChange={e => setLocalHoverBg(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-neutral-800 bg-[#222] text-neutral-200 rounded-lg outline-none cursor-pointer focus:border-neutral-600 font-sans font-bold"
                  >
                    <option value="tint">마그네틱 틴트 (Glow Highlight)</option>
                    <option value="none">사용 안 함 (No Background)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* 하단 제어 버튼 */}
            <div className="flex justify-end gap-2 pt-4 border-t border-neutral-800 shrink-0">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-4 py-2 text-[12px] font-bold text-neutral-400 hover:text-neutral-200 transition-colors"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="px-5 py-2.5 text-[12px] font-bold bg-neutral-200 hover:bg-white text-neutral-900 rounded-lg transition-colors"
              >
                적용
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </NodeViewWrapper>
  )
}

export const FaqBlock = Node.create({
  name: 'faqBlock',
  group: 'block',
  inline: false,
  selectable: true,
  atom: true,
  // 툴바의 ⠿ 드래그 핸들(data-drag-handle)은 spec.draggable이 true여야만 동작한다 (없으면 죽은 UI)
  draggable: true,

  addNodeView() {
    return ReactNodeViewRenderer(FaqBlockNodeView)
  },

  addAttributes() {
    return {
      question: { default: '질문이 들어갑니다.' },
      answer: { default: '여기에 상세 답변 텍스트를 입력해주세요.' },
      qFont: { default: 'inherit' },
      qSize: { default: '15px' },
      qColor: { default: '' },
      qBold: { default: true },
      qItalic: { default: false },
      aFont: { default: 'inherit' },
      aSize: { default: '14px' },
      aColor: { default: '' },
      aBold: { default: false },
      aItalic: { default: false },
      borderStyle: { default: 'minimal' },
      hoverBg: { default: 'tint' }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="faq-block"]',
        getAttrs: dom => {
          if (!(dom instanceof HTMLElement)) return {}
          return {
            question: dom.getAttribute('data-question') || '질문이 들어갑니다.',
            answer: dom.getAttribute('data-answer') || '여기에 상세 답변 텍스트를 입력해주세요.',
            qFont: dom.getAttribute('data-q-font') || 'inherit',
            qSize: dom.getAttribute('data-q-size') || '15px',
            qColor: dom.getAttribute('data-q-color') || '',
            qBold: dom.getAttribute('data-q-bold') === 'false' ? false : true,
            qItalic: dom.getAttribute('data-q-italic') === 'true',
            aFont: dom.getAttribute('data-a-font') || 'inherit',
            aSize: dom.getAttribute('data-a-size') || '14px',
            aColor: dom.getAttribute('data-a-color') || '',
            aBold: dom.getAttribute('data-a-bold') === 'true',
            aItalic: dom.getAttribute('data-a-italic') === 'true',
            borderStyle: dom.getAttribute('data-border-style') || 'minimal',
            hoverBg: dom.getAttribute('data-hover-bg') || 'tint'
          }
        }
      }
    ]
  },

  renderHTML({ node }) {
    const {
      question,
      answer,
      qFont,
      qSize,
      qColor,
      qBold,
      qItalic,
      aFont,
      aSize,
      aColor,
      aBold,
      aItalic,
      borderStyle,
      hoverBg
    } = node.attrs
    const cleanQuestion = (question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');

    // 검은 점(●) 방지 대격변: nested div를 제거하고 오직 attributes 형태로 완벽하게 단일 self-closing style 태그로 보존!
    return ['div', {
      'data-type': 'faq-block',
      'data-question': cleanQuestion,
      'data-answer': answer,
      'data-q-font': qFont || 'inherit',
      'data-q-size': qSize || '15px',
      'data-q-color': qColor || '',
      'data-q-bold': qBold ? 'true' : 'false',
      'data-q-italic': qItalic ? 'true' : 'false',
      'data-a-font': aFont || 'inherit',
      'data-a-size': aSize || '14px',
      'data-a-color': aColor || '',
      'data-a-bold': aBold ? 'true' : 'false',
      'data-a-italic': aItalic ? 'true' : 'false',
      'data-border-style': borderStyle || 'minimal',
      'data-hover-bg': hoverBg || 'tint',
      class: 'faq-block-container'
    }]
  },

  addCommands() {
    return {
      insertFaqBlock: (options) => ({ commands }) => {
        return commands.insertContent({
          type: this.name,
          attrs: options
        })
      }
    }
  }
})

// --- Custom Marquee (흐르는 텍스트) Extension (#6) ---
const MARQUEE_SIZE_OPTIONS = [
  { v: '0.875rem', l: '14' },
  { v: '1rem', l: '16' },
  { v: '1.25rem', l: '20' },
  { v: '1.5rem', l: '24' },
  { v: '1.875rem', l: '30' },
  { v: '2.25rem', l: '36' },
  { v: '3rem', l: '48' },
]

const parseMarqueeItems = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map((s) => String(s ?? ''))
  try {
    const p: unknown = JSON.parse(typeof raw === 'string' ? raw : '[]')
    return Array.isArray(p) ? p.map((s: unknown) => String(s ?? '')) : []
  } catch {
    return []
  }
}

const MarqueeNodeView = (props: NodeViewProps) => {
  const { node, updateAttributes, selected, deleteNode } = props
  const selectNode = () => selectEditorNode(props)

  const mounted = useHydrated()

  const [isEditing, setIsEditing] = useState(false)
  const [editItems, setEditItems] = useState<string[]>(parseMarqueeItems(node.attrs.items))
  const [editSpeed, setEditSpeed] = useState<number>(Number(node.attrs.speed) || 25)
  const [editReverse, setEditReverse] = useState<boolean>(!!node.attrs.reverse)
  const [editSize, setEditSize] = useState<string>(node.attrs.textSize || '1.25rem')
  const [editBold, setEditBold] = useState<boolean>(node.attrs.isBold !== false)
  const [editFont, setEditFont] = useState<string>(node.attrs.fontFamily || 'inherit')
  const [editColor, setEditColor] = useState<string>(node.attrs.textColor || '')
  const [editVariant, setEditVariant] = useState<string>(node.attrs.variant || 'plain')

  // node.attrs 변경 시 로컬 폼 상태 동기화
  const [previousAttrs, setPreviousAttrs] = useState(node.attrs)
  if (previousAttrs !== node.attrs) {
    setPreviousAttrs(node.attrs)
    setEditItems(parseMarqueeItems(node.attrs.items))
    setEditSpeed(Number(node.attrs.speed) || 25)
    setEditReverse(!!node.attrs.reverse)
    setEditSize(node.attrs.textSize || '1.25rem')
    setEditBold(node.attrs.isBold !== false)
    setEditFont(node.attrs.fontFamily || 'inherit')
    setEditColor(node.attrs.textColor || '')
    setEditVariant(node.attrs.variant || 'plain')
  }

  const handleSave = () => {
    const cleaned = editItems.map((s) => s.trim()).filter(Boolean)
    updateAttributes({
      items: JSON.stringify(cleaned.length ? cleaned : ['']),
      speed: editSpeed,
      reverse: editReverse,
      textSize: editSize,
      isBold: editBold,
      fontFamily: editFont,
      textColor: editColor,
      variant: editVariant,
    })
    setIsEditing(false)
  }

  const previewItems = parseMarqueeItems(node.attrs.items).filter((s) => s.trim())

  return (
    <NodeViewWrapper
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        if (e.target === e.currentTarget && typeof selectNode === 'function') {
          e.preventDefault()
          selectNode()
        }
      }}
      className={`my-6 rounded-xl border block relative group/mqwrapper transition-colors ${
        isEditing
          ? 'border-blue-500 bg-blue-50/20 z-30 shadow-md'
          : selected
            ? 'border-blue-400 bg-blue-50/10 z-20'
            : 'border-neutral-200 bg-neutral-50/60'
      }`}
    >
      {/* Premium Floating Block Toolbar — 이름 있는 그룹(mqwrapper)으로 스코프 (무명 group-hover 전파 버그 방지) */}
      <div
        className="absolute -top-10 left-2 flex items-center gap-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg p-1.5 shadow-xl opacity-0 group-hover/mqwrapper:opacity-100 transition-all z-40 select-none w-max whitespace-nowrap"
        contentEditable={false}
      >
        <div className="w-5 h-5 flex items-center justify-center cursor-grab active:cursor-grabbing text-neutral-400 hover:text-white relative" data-drag-handle title="드래그해서 블록 이동">
          <GripVertical size={14} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
        </div>
        <span className="text-[10px] text-neutral-200 font-bold px-1 select-none">흐르는 텍스트 (Marquee)</span>
        <button
          onClick={() => setIsEditing(true)}
          type="button"
          className="text-[10px] text-blue-400 hover:text-blue-300 bg-blue-950/40 hover:bg-blue-900/60 border border-blue-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          수정
        </button>
        <button
          onClick={deleteNode}
          type="button"
          className="text-[10px] text-red-400 hover:text-red-300 bg-red-950/40 hover:bg-red-900/60 border border-red-900/30 px-2.5 py-1 rounded cursor-pointer transition-colors"
        >
          삭제
        </button>
      </div>

      {/* Live preview (발행 결과와 동일) */}
      <div contentEditable={false} className="py-1">
        {previewItems.length > 0 ? (
          <MarqueeBlock
            items={previewItems}
            speed={Number(node.attrs.speed) || 25}
            reverse={!!node.attrs.reverse}
            textSize={node.attrs.textSize || '1.25rem'}
            isBold={node.attrs.isBold !== false}
            fontFamily={node.attrs.fontFamily || 'inherit'}
            textColor={node.attrs.textColor || ''}
            variant={node.attrs.variant === 'pill' ? 'pill' : 'plain'}
          />
        ) : (
          <div className="text-center text-xs text-neutral-400 py-8 select-none">
            표시할 문구가 없습니다. 우측 상단 ‘수정’을 눌러 입력하세요.
          </div>
        )}
      </div>

      {/* Configure modal */}
      {isEditing && mounted && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[9999] flex items-center justify-center p-4"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
          data-lenis-prevent="true"
          contentEditable={false}
        >
          <div
            className="w-full max-w-md bg-[#181818] border border-neutral-800 rounded-xl shadow-2xl p-5 flex flex-col gap-4 text-left animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] overflow-y-auto font-sans text-neutral-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <h3 className="text-xs font-bold text-neutral-300 uppercase tracking-widest font-mono">흐르는 텍스트 설정</h3>
              <button type="button" title="닫기" onClick={() => setIsEditing(false)} className="text-neutral-500 hover:text-neutral-300 transition-colors">
                <X size={15} />
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-bold text-neutral-400">표시할 문구 (한 줄에 하나씩)</label>
              <textarea
                value={editItems.join('\n')}
                onChange={(e) => setEditItems(e.target.value.split('\n'))}
                className="w-full h-28 p-2.5 text-xs bg-[#1e1e1e] border border-neutral-700/60 rounded text-neutral-200 focus:outline-none focus:border-neutral-500 resize-none"
                placeholder={'공지사항\n환영합니다\nWelcome'}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold text-neutral-400">흐름 속도</label>
                <span className="text-[10px] text-neutral-500 font-mono">{editSpeed}s{editSpeed <= 12 ? ' (빠름)' : editSpeed >= 45 ? ' (느림)' : ''}</span>
              </div>
              <input
                type="range" min={5} max={60} step={1}
                value={editSpeed}
                onChange={(e) => setEditSpeed(parseInt(e.target.value, 10))}
                className="w-full accent-blue-500 cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEditReverse((v) => !v)}
                className="px-2.5 py-1.5 text-[11px] font-bold rounded border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 hover:text-white transition-colors"
                title="흐름 방향 전환"
              >
                방향: {editReverse ? '오른쪽 →' : '← 왼쪽'}
              </button>
              <select
                value={editSize}
                onChange={(e) => setEditSize(e.target.value)}
                className="px-1.5 py-1.5 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer"
                title="글자 크기"
              >
                {MARQUEE_SIZE_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.l}px</option>)}
              </select>
              <select
                value={editFont}
                onChange={(e) => setEditFont(e.target.value)}
                className="px-1.5 py-1.5 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer max-w-[100px] truncate"
                title="폰트"
              >
                <option value="inherit">기본 폰트</option>
                <option value='"Noto Sans KR", sans-serif' style={{ fontFamily: '"Noto Sans KR", sans-serif' }}>고딕</option>
                <option value='"Nanum Myeongjo", serif' style={{ fontFamily: '"Nanum Myeongjo", serif' }}>명조</option>
                <option value='"Nanum Pen Script", cursive' style={{ fontFamily: '"Nanum Pen Script", cursive' }}>손글씨</option>
                <option value='"Jua", sans-serif' style={{ fontFamily: '"Jua", sans-serif' }}>주아</option>
                {EXTRA_FONTS.map(f => <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>)}
              </select>
              <button
                type="button"
                onClick={() => setEditBold((v) => !v)}
                className={`p-1.5 rounded flex items-center justify-center border transition-colors ${editBold ? 'bg-blue-600 text-white border-blue-600' : 'bg-[#1e1e1e] text-neutral-400 hover:text-white border-neutral-700/60'}`}
                title="굵게"
              >
                <Bold size={12} />
              </button>
              <select
                value={editVariant}
                onChange={(e) => setEditVariant(e.target.value)}
                className="px-1.5 py-1.5 text-[11px] font-bold border border-neutral-700/60 bg-[#1e1e1e] text-neutral-300 rounded outline-none cursor-pointer"
                title="표시 스타일"
              >
                <option value="plain">기본 (점 구분)</option>
                <option value="pill">알약 (Pill)</option>
              </select>
              <div className="flex items-center gap-1">
                <input
                  type="color"
                  value={editColor || '#888888'}
                  onChange={(e) => setEditColor(e.target.value)}
                  className="w-7 h-7 rounded cursor-pointer bg-transparent border border-neutral-700/60 p-0"
                  title="글자 색상"
                />
                {editColor && (
                  <button type="button" onClick={() => setEditColor('')} className="text-[10px] text-neutral-500 hover:text-neutral-300" title="기본 색상으로">기본</button>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-neutral-800 pt-3">
              <button type="button" onClick={deleteNode} className="px-3 py-1.5 text-[11px] font-bold text-red-400 hover:text-red-300 hover:bg-red-400/10 rounded transition-colors">삭제</button>
              <button type="button" onClick={() => setIsEditing(false)} className="px-3 py-1.5 text-[11px] font-bold text-neutral-400 hover:text-white transition-colors">취소</button>
              <button type="button" onClick={handleSave} className="px-4 py-1.5 text-[11px] font-bold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors shadow-sm">적용</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </NodeViewWrapper>
  )
}

export const Marquee = Node.create({
  name: 'marquee',
  group: 'block',
  atom: true,
  draggable: true,

  addNodeView() {
    return ReactNodeViewRenderer(MarqueeNodeView)
  },

  addAttributes() {
    return {
      items: {
        default: '["공지사항을 입력하세요","환영합니다","Welcome"]',
        parseHTML: (element) => element.getAttribute('data-items') || '[]',
      },
      speed: {
        default: 25,
        parseHTML: (element) => {
          const v = parseInt(element.getAttribute('data-speed') || '25', 10)
          return isNaN(v) ? 25 : v
        },
      },
      reverse: {
        default: false,
        parseHTML: (element) => element.getAttribute('data-reverse') === 'true',
      },
      textSize: {
        default: '1.25rem',
        parseHTML: (element) => element.getAttribute('data-text-size') || '1.25rem',
      },
      isBold: {
        default: true,
        parseHTML: (element) => element.getAttribute('data-is-bold') !== 'false',
      },
      fontFamily: {
        default: 'inherit',
        parseHTML: (element) => element.getAttribute('data-font-family') || 'inherit',
      },
      textColor: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-text-color') || '',
      },
      variant: {
        default: 'plain',
        parseHTML: (element) => element.getAttribute('data-variant') || 'plain',
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="marquee"]' }]
  },

  renderHTML({ node }) {
    const { items, speed, reverse, textSize, isBold, fontFamily, textColor, variant } = node.attrs
    let parsed: string[] = []
    if (Array.isArray(items)) parsed = items
    else {
      try { parsed = JSON.parse(items || '[]') } catch { parsed = [] }
    }
    parsed = parsed.map((s: unknown) => String(s ?? '')).filter((s: string) => s.trim())

    const attrs = {
      'data-type': 'marquee',
      'data-items': JSON.stringify(parsed),
      'data-speed': String(speed ?? 25),
      'data-reverse': reverse ? 'true' : 'false',
      'data-text-size': textSize || '1.25rem',
      'data-is-bold': isBold !== false ? 'true' : 'false',
      'data-font-family': fontFamily || 'inherit',
      'data-text-color': textColor || '',
      'data-variant': variant || 'plain',
      class: 'bc-marquee my-4',
    }

    // 스크립트 미동작/SEO용 정적 텍스트 폴백 (HTMLRenderer가 실제로는 React 컴포넌트로 교체)
    const children = parsed.map((t: string) => ['span', { class: 'inline-block mr-6' }, t])
    return ['div', mergeAttributes(attrs), ...children]
  },

  addCommands() {
    return {
      insertMarquee: (options?: MarqueeAttributes) => ({ commands }) => {
        return commands.insertContent({
          type: this.name,
          attrs: options || {},
        })
      },
    }
  },
})

const FocusOutlineExtension = Extension.create({
  name: 'focusOutline',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('focus-outline'),
        state: {
          init() {
            return DecorationSet.empty
          },
          apply(tr, set, oldState, newState) {
            const { selection } = newState
            const { $from } = selection

            let depth = $from.depth
            while (depth > 0) {
              const node = $from.node(depth)
              if (node && node.type.isTextblock) {
                const activeNodePos = $from.before(depth)
                const deco = Decoration.node(activeNodePos, activeNodePos + node.nodeSize, {
                  class: 'active-paragraph-focus'
                })
                return DecorationSet.create(newState.doc, [deco])
              }
              depth--
            }
            return DecorationSet.empty
          }
        },
        props: {
          decorations(state) {
            return this.getState(state)
          }
        }
      })
    ]
  }
})

const CtrlAOverride = Extension.create({
  name: 'ctrlAOverride',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Mod-a': ({ editor }) => {
        const { state, dispatch } = editor.view
        const { selection } = state
        const { $from } = selection

        let depth = $from.depth
        let textBlockNode = null
        let startPos = 0
        let endPos = 0
        while (depth > 0) {
          const node = $from.node(depth)
          if (node && node.type.isTextblock) {
            textBlockNode = node
            startPos = $from.start(depth)
            endPos = $from.end(depth)
            break
          }
          depth--
        }

        if (textBlockNode) {
          const isFullySelected = (selection.from === startPos && selection.to === endPos)
          if (!isFullySelected) {
            const tr = state.tr.setSelection(TextSelection.create(state.doc, startPos, endPos))
            dispatch(tr)
            return true // prevents default SelectAll
          }
        }
        return false // let default SelectAll handle it
      }
    }
  }
})

// --- Component ---

function getSelectionCoords(editor: Editor) {
  if (!editor || editor.isDestroyed) return null
  const { view, state } = editor
  const { selection } = state
  if (!selection) return null

  try {
    const { from, to } = selection
    const startCoords = view.coordsAtPos(from)
    const endCoords = view.coordsAtPos(to)

    if (!startCoords || !endCoords) return null

    return {
      top: startCoords.top,
      left: startCoords.left,
      width: Math.max(0, endCoords.left - startCoords.left),
      height: startCoords.bottom - startCoords.top
    }
  } catch {
    return null
  }
}

interface RichTextEditorProps {
  content: string | { html?: string };
  onChange: (content: string) => void;
  blueprintMode?: boolean;
  onInsertBlock?: (type: 'text' | 'image_grid' | 'video' | 'embed') => void;
}

// 무료 상업용 폰트 확장(구글 4종=OFL, 셀프호스트 4종=OFL/Fontfabric free).
// value 문자열은 콘텐츠에 리터럴로 저장되므로 절대 변경 금지.
// '(영문)' 표기 = 한글 글리프가 없어 한글은 기본 폰트로 폴백되는 서체.
// 모든 폰트 드롭다운(메인 툴바 + 위젯 NodeView 5곳)이 이 상수를 공유한다.
export const EXTRA_FONTS = [
  { label: '검은고딕', value: '"Black Han Sans", sans-serif' },
  { label: '도현', value: '"Do Hyeon", sans-serif' },
  { label: '구기', value: '"Gugi", sans-serif' },
  { label: '고운바탕', value: '"Gowun Batang", serif' },
  { label: '둥근모 픽셀', value: '"NeoDunggeunmo", sans-serif' },
  { label: '갈무리 픽셀', value: '"Galmuri11", sans-serif' },
  { label: '유니 산스 (영문)', value: '"Uni Sans Heavy", sans-serif' },
  { label: '마인크래프트 (영문/숫자)', value: '"BC Pixel", monospace' },
]

const FONTS = [
  { label: '기본 폰트', value: 'inherit' },
  { label: '고딕 (Noto Sans)', value: '"Noto Sans KR", sans-serif' },
  { label: '명조 (Myeongjo)', value: '"Nanum Myeongjo", serif' },
  { label: '손글씨 (Pen Script)', value: '"Nanum Pen Script", cursive' },
  { label: '주아 (Jua)', value: '"Jua", sans-serif' },
  ...EXTRA_FONTS,
]

const SIZES = [
  { label: '12px', value: '12px' },
  { label: '14px', value: '14px' },
  { label: '16px (기본)', value: '16px' },
  { label: '18px', value: '18px' },
  { label: '20px', value: '20px' },
  { label: '24px', value: '24px' },
  { label: '32px', value: '32px' },
  { label: '48px', value: '48px' },
]

// 자간 — em 단위라 글자 크기를 바꿔도 비율이 유지된다
const LETTER_SPACINGS = [
  { label: '자간 기본', value: '' },
  { label: '아주 좁게 -0.08em', value: '-0.08em' },
  { label: '좁게 -0.04em', value: '-0.04em' },
  { label: '약간 좁게 -0.02em', value: '-0.02em' },
  { label: '약간 넓게 0.02em', value: '0.02em' },
  { label: '넓게 0.05em', value: '0.05em' },
  { label: '아주 넓게 0.1em', value: '0.1em' },
  { label: '제목용 0.2em', value: '0.2em' },
]

// 장평 — 가로 폭 배율(scaleX). 1 이 기본, 1 미만이면 홀쭉, 넘으면 넓적해진다
const TEXT_SCALES = [
  { label: '장평 기본', value: '' },
  { label: '80% 홀쭉', value: '0.8' },
  { label: '90%', value: '0.9' },
  { label: '95%', value: '0.95' },
  { label: '105%', value: '1.05' },
  { label: '110%', value: '1.1' },
  { label: '120% 넓적', value: '1.2' },
]

export default function RichTextEditor({ content, onChange, blueprintMode = true }: RichTextEditorProps) {
  const mounted = useHydrated()
  const [promptState, setPromptState] = useState<{ type: 'link' | 'imageLink', url: string, text: string } | null>(null)
  // 글자색 HSB 팝업 — 버블 메뉴 밖(루트)에서 렌더해야 팝업 조작 중 메뉴가 숨어도 살아있다
  // 글자색 팝업 좌표 + 팝업 열 때의 선택 범위(from/to). 슬라이더 조작 중 포커스가 빠져 선택이
  // 붕괴돼도 이 범위에 명시적으로 색을 적용하기 위해 함께 캡처한다.
  const [colorPickerCoords, setColorPickerCoords] = useState<{ top: number; bottom: number; left: number; from: number; to: number } | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  
  const isComposingRef = useRef(false)
  const isTypingRef = useRef(false)
  const [showEffectDropdown, setShowEffectDropdown] = useState(false)

  // content가 string이 아니거나 { html: ... }과 같은 객체 형태로 올 수 있으므로 안전하게 정규화
  let safeContent = ''
  if (content) {
    if (typeof content === 'string') {
      safeContent = content
    } else if (typeof content === 'object' && content !== null) {
      safeContent = content.html || ''
    }
  }

  // 빈 문서로 처음 들어온 유저에게만 1회 노출되는 "빈 줄 = 블록 메뉴" 발견성 힌트 배너
  const [initiallyEmpty] = useState(() => {
    const hasBlockContent = /<(img|iframe|video|audio)\b|data-type=/.test(safeContent)
    return !hasBlockContent && safeContent.replace(/<[^>]*>/g, '').trim().length === 0
  })
  const guideSeen = useSyncExternalStore(subscribeFloatingGuide, getFloatingGuideSeen, getServerGuideSeen)
  const showFloatingHint = initiallyEmpty && !guideSeen
  const dismissFloatingHint = () => {
    safeStorage.setItem('guide-seen:floating-menu', '1')
    window.dispatchEvent(new Event('bc:guide-floating-menu-seen'))
  }

  // 타이핑 감지 및 복구 타이머 — 게이팅은 isTypingRef만 사용.
  // (과거의 isTyping state는 소비처가 사라진 뒤에도 keydown마다 3천줄 컴포넌트를 2회씩
  //  리렌더시키는 낭비였고, 매 렌더 shouldShow 클로저 재디스패치로 평가 타이밍까지 흔들었음 — 제거)
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const isInternalUpdate = useRef(false)

  useEffect(() => () => {
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
  }, [])

  const [lasso, setLasso] = useState<{ active: boolean; startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);

  // 번들에 @tiptap/pm/state 가 중복 적재되면 instanceof TextSelection 이 실제 텍스트 선택에도 false 가 되어
  // (클래스 식별자 불일치) 버블 메뉴의 굵게/기울임/밑줄이 동작하지 않는다. 파일 내 다른 곳(shouldShow 등)과 동일하게
  // "노드 단독 선택이 아님" 덕타이핑으로 판별한다. 버블 메뉴는 비어있지 않은 텍스트 선택에서만 노출되므로 충분하다.
  const isTextSelectionActive = () => {
    if (!editor || editor.isDestroyed) return false
    const sel = editor.state.selection
    const isNodeSel = getSelectedNode(sel)
    return !isNodeSel
  }

  const toggleBoldSafe = () => {
    if (editor && isTextSelectionActive()) {
      editor.chain().focus().toggleBold().run()
    }
  }

  const toggleItalicSafe = () => {
    if (editor && isTextSelectionActive()) {
      editor.chain().focus().toggleItalic().run()
    }
  }

  const toggleUnderlineSafe = () => {
    if (editor && isTextSelectionActive()) {
      editor.chain().focus().toggleUnderline().run()
    }
  }

  const editor = useEditor({
    extensions: [
      StarterKit,
      Placeholder.configure({
        placeholder: '내용을 입력하세요. 빈 줄에 커서를 두면 이미지·FAQ·버튼·효과 블록 메뉴가 나타나요 ✨',
      }),
      Underline,
      TextStyle,
      FontFamily,
      FontSize,
      TextMetrics,
      TextColor,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Link.configure({
        openOnClick: false,
        autolink: true,
      }),
      CustomImage,
      ImageSlider,
      ButtonLink,
      AnimatedTextGroup,
      ColumnBlock,
      Column,
      FaqBlock,
      Marquee,
      FocusOutlineExtension,
      CtrlAOverride,
    ],
    content: safeContent,
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      // Use setTimeout to decouple the state update from Tiptap's synchronous transaction loop,
      // preventing React from throwing flushSync errors when NodeViews are dragged and dropped.
      setTimeout(() => {
        isInternalUpdate.current = true;
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)

        // ⚠ isTypingRef 해제 타이머(100ms)는 BubbleMenu updateDelay(150ms)보다 반드시 짧아야 한다 —
        // 같거나 길면 Ctrl+B 같은 '선택 유지+문서 변경' 단축키에서 플러그인 평가가 ref 해제보다
        // 먼저 돌아 메뉴가 숨고, 재평가 트랜잭션이 없어 복귀하지 못하는 경합이 생긴다.
        // (이 타이머는 keydown 핸들러가 걸어둔 타이머를 취소·대체하므로 ref를 여기서도 풀어야
        //  글자 입력 후 isTypingRef가 영구 true로 남는 간헐 버그가 없다)
        typingTimeoutRef.current = setTimeout(() => {
          isTypingRef.current = false
        }, 100)

        // 타이핑 동작이 감지되었으므로 7초 타이머 리셋

        onChange(editor.getHTML())

        // Reset flag after React state has had time to propagate back
        setTimeout(() => {
          isInternalUpdate.current = false;
        }, 100);
      }, 0)
    },
    onSelectionUpdate: ({ editor }) => {
      // 마우스나 키보드 이동으로 선택 영역이나 커서가 변경되면 7초 타이머 리셋
      // 타이핑 직후 마우스 드래그로 텍스트를 선택하는 경우: isTypingRef가 아직 true인 채로
      // 버블 메뉴 shouldShow 판정이 끝나면 (타이머가 풀려도 재평가 트랜잭션이 없어) 메뉴가 영영 안 뜬다.
      // 비어있지 않은 새 선택이 생기는 순간 타이핑 상태를 즉시 해제해 결정적으로 메뉴가 뜨게 한다.
      // (IME 조합 중에는 선택이 흔들릴 수 있으므로 조합 중엔 건드리지 않음)
      if (!editor.state.selection.empty && !editor.view.composing && !isComposingRef.current) {
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
        isTypingRef.current = false
      }
    },
    onFocus: () => {
      // 에디터가 다시 포커스를 얻으면 7초 타이머 시동
    },
    editorProps: {
      attributes: {
        class: 'prose prose-sm sm:prose-base focus:outline-none min-h-[60px] max-w-none text-neutral-900',
      },
      // 붙여넣기 1차 방어(가장 확실): 붙여넣기 이벤트를 직접 가로채, '한 덩어리 텍스트'(단일 문단/단일 줄)면
      // 커서 위치에 인라인으로 삽입한다. 표·리스트·이미지·커스텀 블록·여러 문단이면 false 반환→기본 동작(구조 보존).
      // 인라인 서식(굵게/기울임/링크)은 DOMParser 로 보존. 어떤 이유로든 문제가 생기면 catch→false 폴백.
      handlePaste: (view, event) => {
        try {
          const cd = event.clipboardData
          if (!cd) return false
          const text = cd.getData('text/plain') ?? ''
          if (/\n[ \t\r]*\n/.test(text)) return false // 빈 줄로 나뉜 여러 문단 → 기본 동작
          const html = cd.getData('text/html') ?? ''
          // 표/리스트/이미지/커스텀 블록이 섞이면 기본 동작(구조 보존)
          if (html && (/<(table|thead|tbody|tr|t[dh]|ul|ol|li|img|hr|blockquote|pre|figure)[\s>]/i.test(html) || /data-(type|button-link)=/i.test(html))) return false

          const { state } = view
          const { schema } = state
          let inline: Fragment | null = null

          if (html && html.replace(/<[^>]*>/g, '').trim()) {
            const dom = document.createElement('div')
            dom.innerHTML = html
            const parsed = ProseMirrorDOMParser.fromSchema(schema).parseSlice(dom)
            // 빈 문단 제외 블록이 2개 이상이면(진짜 여러 문단) 기본 동작
            let blockCount = 0
            parsed.content.forEach((n) => { if (n.isBlock && !(n.isTextblock && n.content.size === 0)) blockCount++ })
            if (blockCount > 1) return false
            let frag = Fragment.empty
            parsed.content.forEach((n) => {
              if (n.isTextblock) frag = frag.append(n.content)
              else if (n.isText || n.isInline) frag = frag.append(Fragment.from(n))
            })
            inline = frag
          } else if (text) {
            const nodes: import('@tiptap/pm/model').Node[] = []
            text.split(/\r?\n/).forEach((line, i) => {
              if (i > 0 && schema.nodes.hardBreak) nodes.push(schema.nodes.hardBreak.create())
              if (line) nodes.push(schema.text(line))
            })
            inline = Fragment.fromArray(nodes)
          }

          if (!inline || inline.size === 0) return false
          view.dispatch(state.tr.replaceSelection(new Slice(inline, 0, 0)).scrollIntoView())
          return true
        } catch {
          return false // 무슨 일이 생기든 기본 붙여넣기(+transformPasted)로 폴백 — 절대 붙여넣기를 막지 않음
        }
      },
      // 붙여넣기 2차 방어(handlePaste 가 넘긴 경우): ProseMirror 기본은 복사된 한 문단을 '닫힌 블록'
      // 슬라이스로 넣어 커서 위치에서 문단을 쪼개 새 줄로 떨어뜨린다(에디터 내부 복사 포함 — 실제 버그).
      // 최상위가 단일 텍스트블록(문단/제목)이면 그 인라인 내용만 잘라 '열린 슬라이스'로 돌려 커서에 병합.
      // 여러 문단·리스트·표·코드·커스텀 블록(이미지/버튼)은 그대로 둬 의도된 구조/줄바꿈은 보존.
      transformPasted(slice) {
        try {
          const c = slice.content
          // 비어있지 않은 블록만 추린다 — 복사 시 붙는 빈 문단 꼬리/머리(childCount>1로 만들어 병합을 막던 원인)는 무시.
          const blocks: import('@tiptap/pm/model').Node[] = []
          c.forEach((n) => { if (!(n.isBlock && n.content.size === 0)) blocks.push(n) })
          if (blocks.length === 1 && blocks[0].isTextblock && blocks[0].type.name !== 'codeBlock') {
            // 단일 텍스트블록(문단/제목) → 인라인 내용만 잘라 '열린 슬라이스'로 돌려 커서에 병합
            return new Slice(blocks[0].content, 0, 0)
          }
        } catch {
          /* 실패 시 원본 슬라이스 유지 */
        }
        return slice
      },
      handleDOMEvents: {
        click: (view, event) => {
          const target = event.target as HTMLElement;
          const handleTab = target.closest('.columns-drag-handle-tab');
          if (handleTab) {
            event.preventDefault();
            event.stopPropagation();
            
            // Find absolute ProseMirror position inside the editor DOM
            const pos = view.posAtDOM(handleTab, 0);
            if (typeof pos === 'number') {
              const { state, dispatch } = view;
              const $pos = state.doc.resolve(pos);
              
              let depth = $pos.depth;
              let foundPos = -1;
              while (depth >= 0) {
                const node = $pos.node(depth);
                if (node && node.type.name === 'columnBlock') {
                  foundPos = $pos.before(depth);
                  break;
                }
                depth--;
              }
              
              if (foundPos >= 0) {
                // Force state transformation to select the columnBlock node programmatically
                const tr = state.tr.setSelection(NodeSelection.create(state.doc, foundPos));
                dispatch(tr);
                view.focus();
                
                // Force an immediate Tippy menu position refresh transaction
                setTimeout(() => {
                  if (editor && !editor.isDestroyed) {
                    editor.view.dispatch(editor.state.tr);
                  }
                }, 20);
                return true;
              }
            }
          }
          return false;
        },
        // ⚠ tiptap v3는 tippy를 쓰지 않으므로(플로팅 UI 기반) 과거의 [data-tippy-root] DOM 조작은
        // 전부 무의미한 데드코드였다 — 제거. 타이핑 중 메뉴 숨김은 shouldShow의 isTypingRef 체크가 담당.
        compositionstart: () => {
          isComposingRef.current = true
          isTypingRef.current = true
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
          return false
        },
        compositionupdate: () => {
          isComposingRef.current = true
          isTypingRef.current = true
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
          return false
        },
        compositionend: () => {
          isComposingRef.current = false
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
          // 해제 100ms < updateDelay 150ms — '해제 → 평가' 순서 보장(위 onUpdate 주석 참조)
          typingTimeoutRef.current = setTimeout(() => {
            isTypingRef.current = false
          }, 100)
          return false
        },
        keydown: () => {
          isTypingRef.current = true
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
          typingTimeoutRef.current = setTimeout(() => {
            isTypingRef.current = false
          }, 100)
          return false
        }
      },
      handleKeyDown: (view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
          const { state, dispatch } = view
          const { selection } = state
          const { $from } = selection
          
          let depth = $from.depth
          let textBlockNode = null
          let startPos = 0
          let endPos = 0
          while (depth > 0) {
            const node = $from.node(depth)
            if (node && node.type.isTextblock) {
              textBlockNode = node
              startPos = $from.start(depth)
              endPos = $from.end(depth)
              break
            }
            depth--
          }

          if (textBlockNode) {
            const isFullySelected = (selection.from === startPos && selection.to === endPos)
            if (!isFullySelected) {
              event.preventDefault()
              const tr = state.tr.setSelection(TextSelection.create(state.doc, startPos, endPos))
              dispatch(tr)
              return true
            }
          }
        }
        return false
      }
    },
  })

  useEffect(() => {
    if (editor && !editor.isDestroyed && !isInternalUpdate.current && safeContent !== editor.getHTML()) {
      // setTimeout을 사용하여 React lifecycle 내부에서의 동기적인 렌더링 충돌(flushSync) 방지
      setTimeout(() => {
        if (!editor.isDestroyed && !isInternalUpdate.current && safeContent !== editor.getHTML()) {
          editor.commands.setContent(safeContent)
        }
      }, 0)
    }
  }, [safeContent, editor])

  useEffect(() => {
    if (!editor) return
    const handleUpdate = () => {
      setShowEffectDropdown(false)
    }
    editor.on('selectionUpdate', handleUpdate)
    editor.on('focus', handleUpdate)
    return () => {
      editor.off('selectionUpdate', handleUpdate)
      editor.off('focus', handleUpdate)
    }
  }, [editor])

  const lassoActive = lasso?.active
  const lassoStartX = lasso?.startX
  const lassoStartY = lasso?.startY
  useEffect(() => {
    if (!lassoActive || lassoStartX === undefined || lassoStartY === undefined) return;

    const handleMouseMove = (e: MouseEvent) => {
      setLasso(prev => {
        if (!prev) return null;

        if (editor) {
          const lassoRect = {
            left: Math.min(prev.startX, e.clientX),
            right: Math.max(prev.startX, e.clientX),
            top: Math.min(prev.startY, e.clientY),
            bottom: Math.max(prev.startY, e.clientY)
          };
          const domNodes = Array.from(editor.view.dom.children) as Element[];
          for (const node of domNodes) {
            const rect = node.getBoundingClientRect();
            if (
              rect.left < lassoRect.right &&
              rect.right > lassoRect.left &&
              rect.top < lassoRect.bottom &&
              rect.bottom > lassoRect.top
            ) {
              node.classList.add('bg-blue-500/20', 'rounded', 'transition-colors', 'duration-75');
            } else {
              node.classList.remove('bg-blue-500/20', 'rounded', 'transition-colors', 'duration-75');
            }
          }
        }

        return { ...prev, currentX: e.clientX, currentY: e.clientY };
      });
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (editor) {
        const lassoRect = {
          left: Math.min(lassoStartX, e.clientX),
          right: Math.max(lassoStartX, e.clientX),
          top: Math.min(lassoStartY, e.clientY),
          bottom: Math.max(lassoStartY, e.clientY)
        };

        const domNodes = Array.from(editor.view.dom.children) as Element[];
        let firstIntersected: Element | null = null;
        let lastIntersected: Element | null = null;

        for (const node of domNodes) {
          const rect = node.getBoundingClientRect();
          if (
            rect.left < lassoRect.right &&
            rect.right > lassoRect.left &&
            rect.top < lassoRect.bottom &&
            rect.bottom > lassoRect.top
          ) {
            if (!firstIntersected) firstIntersected = node;
            lastIntersected = node;
          }
          // Clean up live highlight classes on mouse up
          node.classList.remove('bg-blue-500/20', 'rounded', 'transition-colors', 'duration-75');
        }

        if (firstIntersected && lastIntersected) {
          try {
            // Notion 방식: 드래그된 박스 "영역 안의 텍스트만" 선택한다.
            // 박스 좌상단/우하단 좌표를 실제 텍스트 위치로 변환해 그 범위만 선택.
            const startCoords = editor.view.posAtCoords({ left: lassoRect.left, top: lassoRect.top });
            const endCoords = editor.view.posAtCoords({ left: lassoRect.right, top: lassoRect.bottom });
            if (startCoords && endCoords) {
              const from = Math.min(startCoords.pos, endCoords.pos);
              const to = Math.max(startCoords.pos, endCoords.pos);
              editor.commands.setTextSelection({ from, to });
            } else {
              // 좌표 변환 실패 시에만 기존 블록 단위 선택으로 폴백
              const fromPos = editor.view.posAtDOM(firstIntersected, 0);
              const toPos = editor.view.posAtDOM(lastIntersected, lastIntersected.childNodes.length);
              editor.commands.setTextSelection({ from: fromPos, to: toPos });
            }
            editor.view.focus();
          } catch (err) {
            console.error('Lasso selection error:', err);
          }
        }
      }
      setLasso(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [lassoActive, lassoStartX, lassoStartY, editor]);

  const handleLassoMouseDown = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;

    // Ignore if clicking on a drag handle
    if (target.closest('[data-drag-handle]')) return;

    // 버블/플로팅 메뉴는 에디터 부모에 부착되어 이 컨테이너 안에 있다. 메뉴가 좌우 60px 마진존에
    // 걸친 상태에서 메뉴 버튼을 누르면 lasso가 시작돼 mouseup 때 선택이 붕괴(메뉴 소멸)하므로 차단.
    if (target.closest('[data-bc-menu]')) return;

    const editorRect = editorContainerRef.current?.getBoundingClientRect();

    // Lasso if clicking on left/right margins (60px) or main container background
    const isMargin = editorRect && (e.clientX < editorRect.left + 60 || e.clientX > editorRect.right - 60);

    // 좌측 정렬 짧은 줄의 "오른쪽 빈 공간"에서 시작하는 드래그도 (방향과 무관하게) lasso로 인식한다.
    // 클릭 지점이 해당 줄의 실제 글자 끝보다 오른쪽이면 빈 영역으로 간주. (글자 위 클릭은 영향 없음)
    let isEmptyAreaClick = false;
    if (editor && (target.classList.contains('ProseMirror') || target.closest('.ProseMirror'))) {
      const pos = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      if (pos) {
        try {
          const c = editor.view.coordsAtPos(pos.pos);
          if (e.clientX > c.right + 4) isEmptyAreaClick = true;
        } catch {}
      }
    }

    if (isMargin || target === editorContainerRef.current || isEmptyAreaClick) {
      setLasso({
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY
      });
    }
  };

  const setLink = useCallback(() => {
    if (!editor) return
    if (editor.state.selection.empty) {
      alert('링크를 적용할 텍스트를 먼저 드래그(선택)해주세요!')
      return
    }
    const previousUrl = editor.getAttributes('link').href || ''
    setPromptState({ type: 'link', url: previousUrl, text: '' })
  }, [editor])

  const addImage = useCallback(() => {
    if (!editor) return
    fileInputRef.current?.click()
  }, [editor])

  const addButtonLink = useCallback(() => {
    if (!editor) return
    editor.chain().focus().insertButtonLink({ href: 'https://', text: '버튼', bgColor: '#171717', buttonStyle: 'default', align: 'center' }).run()
  }, [editor])

  const handlePromptSubmit = () => {
    if (!editor || !promptState) return
    const { type, url } = promptState

    if (type === 'link') {
      if (!url) {
        editor.chain().focus().extendMarkRange('link').unsetLink().run()
      } else {
        const validUrl = url.match(/^https?:\/\//) ? url : `https://${url}`
        editor.chain().focus().extendMarkRange('link').setLink({ href: validUrl }).run()
      }
    } else if (type === 'imageLink') {
      if (!url) {
        editor.chain().focus().updateImageAttrs({ href: undefined }).run()
      } else {
        const validUrl = url.match(/^https?:\/\//) ? url : `https://${url}`
        editor.chain().focus().updateImageAttrs({ href: validUrl }).run()
      }
    }
    setPromptState(null)
  }

  const handlePromptCancel = () => {
    setPromptState(null)
    editor?.chain().focus().run()
  }

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0 || !editor) return
    const file = e.target.files[0]

    try {
      setIsUploading(true)
      const formData = new FormData()
      formData.append('file', file)

      const response = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      })
      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || '이미지 업로드에 실패했습니다.')
      }
      const data = await response.json()
      const url = data.url
      trackSessionUpload(url)

      editor.chain().focus().setImage({ src: url }).run()
    } catch (error) {
      console.error('Image upload failed:', error)
      alert(error instanceof Error ? error.message : '이미지 업로드에 실패했습니다.')
    } finally {
      setIsUploading(false)
      // Reset input value to allow uploading the same file again
      e.target.value = ''
    }
  }

  if (!editor) return null


  return (
    <div
      className="w-full flex flex-col group relative"
      ref={editorContainerRef}
      onMouseDown={handleLassoMouseDown}
    >

      {/* Lasso Selection Box */}
      {lasso && lasso.active && (
        <div
          className="fixed bg-blue-500/20 border border-blue-500/50 pointer-events-none z-50 rounded-[2px]"
          style={{
            left: Math.min(lasso.startX, lasso.currentX),
            top: Math.min(lasso.startY, lasso.currentY),
            width: Math.abs(lasso.currentX - lasso.startX),
            height: Math.abs(lasso.currentY - lasso.startY),
          }}
        />
      )}

      {/* 1회성 발견성 힌트: 특수 블록의 유일한 삽입 경로(빈 줄 → 플로팅 메뉴)를 알려주는 배너 */}
      {showFloatingHint && (
        <div
          className="mb-3 bg-[#252525] border border-neutral-700/60 rounded-xl p-3 flex items-center gap-3"
          // 배너 우측 X가 래퍼의 lasso 마진존(우측 60px)과 겹치므로 mousedown 전파 차단
          onMouseDown={e => e.stopPropagation()}
          contentEditable={false}
        >
          <div className="w-24 h-10 bg-neutral-950 rounded-lg shrink-0 flex items-center justify-center gap-2 overflow-hidden select-none" aria-hidden="true">
            <span className="text-neutral-300 text-sm font-light animate-[rte-hint-caret_1.1s_steps(2,start)_infinite]">|</span>
            <div className="flex items-center gap-1 bg-[#2d2d2d] border border-neutral-700/60 rounded-md px-1.5 py-1 animate-[rte-hint-pill_4s_cubic-bezier(0.65,0,0.35,1)_infinite]">
              <span className="w-2 h-2 rounded-[2px] bg-blue-400/80" />
              <span className="w-2 h-2 rounded-[2px] bg-neutral-500" />
              <span className="w-2 h-2 rounded-[2px] bg-neutral-500" />
            </div>
          </div>
          <p className="flex-1 text-[11.5px] text-neutral-300 font-medium leading-relaxed">
            빈 줄에 커서를 두면 블록 삽입 메뉴가 자동으로 나타납니다
          </p>
          <button
            type="button"
            onClick={dismissFloatingHint}
            title="다시 보지 않기"
            className="p-1 rounded text-neutral-500 hover:text-white hover:bg-neutral-800 transition-colors shrink-0"
          >
            <X size={14} />
          </button>
          <style>{`
            @keyframes rte-hint-caret { 0%, 49% { opacity: 1 } 50%, 100% { opacity: 0 } }
            @keyframes rte-hint-pill {
              0%, 12% { opacity: 0; transform: translateX(-4px) scale(0.95) }
              25%, 80% { opacity: 1; transform: translateX(0) scale(1) }
              93%, 100% { opacity: 0; transform: translateX(-4px) scale(0.95) }
            }
          `}</style>
        </div>
      )}

      {/* Floating Menu */}
      {/* tiptap v3: tippyOptions는 더 이상 존재하지 않는 옵션(무시됨)이라 제거. 메뉴 요소는 기본값대로
          에디터 부모에 부착되며(blur 시 자동 숨김 로직이 이 구조에 의존), data-bc-menu는 lasso 가드용. */}
      <FloatingMenu
        {...({
          editor,
          updateDelay: 250,
          'data-bc-menu': '',
          shouldShow: ({ state, editor }: { state: EditorState; editor: Editor }) => {
            if (!editor || !editor.isFocused || editor.view.dragging) return false
            const { $from, empty } = state.selection
            if (!empty) return false

            // React rendering 루프 충돌 방지를 위해 일반 paragraph이면서 완전 비어있는 줄일 때만 띄우도록 필터링
            const isParagraph = $from.parent.type.name === 'paragraph'
            const isLineEmpty = $from.parent.textContent.length === 0
            return isParagraph && isLineEmpty
          }
        })}
      >
        <div
          className="flex bg-[#252525] border border-neutral-700/60 rounded-lg shadow-xl p-1 transition-all duration-200 transform ease-out -translate-y-6 translate-x-[115px] animate-in fade-in zoom-in-95 z-[99999]"
        >
          <ToolbarButton onClick={addImage} title="이미지 삽입">
            {isUploading ? <div className="w-4 h-4 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" /> : <ImageIcon size={18} />}
          </ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertImageSlider({ images: [] }).run()} title="이미지 슬라이드 추가 (여러 장 넘겨보기)">
            <span className="flex items-center gap-1 text-[11px] font-bold text-neutral-300 hover:text-white px-1">
              슬라이드
            </span>
          </ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} isActive={editor.isActive('heading', { level: 1 })} title="H1 제목"><Heading1 size={18} /></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} isActive={editor.isActive('heading', { level: 2 })} title="H2 제목"><Heading2 size={18} /></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().toggleBulletList().run()} isActive={editor.isActive('bulletList')} title="글머리 기호 목록"><ListIcon size={18} /></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().toggleOrderedList().run()} isActive={editor.isActive('orderedList')} title="번호 목록"><ListOrdered size={18} /></ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().insertFaqBlock({ question: '여기에 질문을 작성하세요', answer: '여기에 상세한 답변을 기재해 주세요.' }).run()}
            title="아코디언 (FAQ) 상자 추가"
          >
            <span className="flex items-center gap-1 text-[11px] font-bold text-neutral-300 hover:text-white px-1">
              아코디언
            </span>
          </ToolbarButton>

          <ToolbarButton
            onClick={addButtonLink}
            title="버튼 스타일 링크 추가"
          >
            <span className="flex items-center gap-1 text-[11px] font-bold text-neutral-300 hover:text-white px-1">
              버튼
            </span>
          </ToolbarButton>

          <ToolbarButton
            onClick={() => editor.chain().focus().insertMarquee({}).run()}
            title="흐르는 텍스트 (Marquee) 추가"
          >
            <span className="flex items-center gap-1 text-[11px] font-bold text-neutral-300 hover:text-white px-1">
              마퀴
            </span>
          </ToolbarButton>

          <div className="relative flex items-center">
            <button
              onMouseDown={e => e.preventDefault()}
              onClick={() => setShowEffectDropdown(!showEffectDropdown)}
              type="button"
              className={`p-1.5 rounded hover:bg-neutral-800 transition-all flex items-center gap-1 text-[11px] font-bold ${showEffectDropdown ? 'text-blue-400 bg-neutral-800' : 'text-neutral-300 hover:text-white'}`}
              title="텍스트 효과 (애니메이션) 추가"
            >
              <span>✨ 효과</span>
              <ChevronDown size={12} className={`transition-transform duration-200 ${showEffectDropdown ? 'rotate-180' : ''}`} />
            </button>
            {showEffectDropdown && (
              <div 
                className="absolute top-full left-0 mt-1.5 bg-[#252525] border border-neutral-700/60 rounded-lg shadow-2xl py-1 z-[99999] min-w-[190px] flex flex-col gap-0.5 animate-in fade-in slide-in-from-top-2 duration-150"
                onMouseDown={e => e.preventDefault()}
              >
                {/* desc는 animate-ui.tsx 실제 애니메이션 동작 기준 — 안 하는 일 쓰지 않기 */}
                {[
                  { label: 'Typing Text', value: 'typing', desc: '한 글자씩 타이핑했다 지우는 루프' },
                  { label: 'Splitting Text', value: 'splitting', desc: '글자가 하나씩 선명해지며 등장' },
                  { label: 'Sliding Text', value: 'sliding', desc: '단어가 아래에서 밀려 올라옴' },
                  { label: 'Shimmering Text', value: 'shimmering', desc: '빛줄기가 스쳐가는 반짝임' },
                  { label: 'Rolling Text', value: 'rolling', desc: '글자가 한 자씩 튀어 오르며 등장' },
                  { label: 'Rotating Text', value: 'rotating', desc: '여러 문구가 번갈아 교체' },
                  { label: 'Highlight Text', value: 'highlight', desc: '형광펜이 좌→우로 그어짐' },
                  { label: 'Morphing Text', value: 'morphing', desc: '문구가 흐려졌다 다른 문구로 변신' },
                  { label: 'Gradient Text', value: 'gradient', desc: '흐르는 그라데이션 색상' },
                  { label: 'Scramble Text', value: 'scramble', desc: '기호로 뒤섞였다 차례로 완성' },
                  { label: 'Wave Text', value: 'wave', desc: '글자가 물결처럼 출렁임' },
                  { label: 'Neon Text', value: 'neon', desc: '네온사인 글로우가 은은히 점멸' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => {
                      editor.chain().focus().insertAnimatedTextGroup({ animationType: opt.value, texts: JSON.stringify(['여기에 움직이는 텍스트를 입력하세요']) }).run()
                      setShowEffectDropdown(false)
                    }}
                    type="button"
                    className="group/effopt w-full text-left px-3 py-1.5 flex flex-col gap-0.5 hover:bg-neutral-800/80 transition-colors cursor-pointer"
                  >
                    <span className="text-[11px] font-bold text-neutral-300 group-hover/effopt:text-white transition-colors">{opt.label}</span>
                    <span className="text-[9px] text-neutral-500 leading-tight">{opt.desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="w-[1px] h-4 bg-neutral-600 mx-1 self-center" />
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('50-50').run()} title="50:50 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />5:5</div></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('30-70').run()} title="30:70 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />3:7</div></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('40-60').run()} title="40:60 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />4:6</div></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('60-40').run()} title="60:40 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />6:4</div></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('70-30').run()} title="70:30 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />7:3</div></ToolbarButton>
          <ToolbarButton onClick={() => editor.chain().focus().insertColumns('33-33-33').run()} title="3단 분할 상자"><div className="flex items-center gap-1 text-[10px] font-bold"><Columns2 size={14} />3:3:3</div></ToolbarButton>
        </div>
      </FloatingMenu>

      {/* Text Bubble Menu */}
      <BubbleMenu
        {...({
          pluginKey: "textBubbleMenu",
          editor,
          // 드래그 선택 후 메뉴가 뜨기까지의 체감 지연을 줄이기 위해 250 → 150ms
          updateDelay: 150,
          'data-bc-menu': '',
          shouldShow: ({ state, editor }: { state: EditorState; editor: Editor }) => {
            if (editor.view.dragging) return false;
            if (editor.view.composing || isComposingRef.current || isTypingRef.current) return false;

            let hasImage = false;
            if (editor.isActive('image') || editor.isActive('customImage')) hasImage = true;
            else if ('node' in state.selection && getSelectedNode(state.selection)) {
              hasImage = getSelectedNode(state.selection)?.type.name === 'image' || getSelectedNode(state.selection)?.type.name === 'customImage';
            } else if (!state.selection.empty) {
              state.selection.content().content.descendants((node: ProseMirrorNode) => {
                if (node.type.name === 'image' || node.type.name === 'customImage') hasImage = true;
              });
            }
            if (hasImage) return false;

            // 타이핑 중 숨김은 위의 isTypingRef 체크가 담당한다. (예전의 isTyping "state" 체크는
            // 렌더 시점 클로저에 갇힌 낡은 값을 볼 수 있고, onUpdate가 doc 변경마다 state를 올려
            // 드래그/실행취소 직후에도 메뉴를 불필요하게 차단했으므로 제거)

            // Selection이 비어있지 않고 에디터가 포커싱된 상태에서만 버블탭 노출 (타이핑 시야 분산 차단)
            // 노드 단독 선택(NodeSelection) 상태가 아닐 때만 텍스트 버블 메뉴 노출 보장 (모듈 번들러 프로토타입 격리 이슈 타개)
            const isNodeSel = 'node' in state.selection && getSelectedNode(state.selection);
            return editor.isFocused && !isNodeSel && !state.selection.empty;
          }
        })}
        className="z-50"
      >
        <div
          style={{
            // 텍스트 선택 시 BubbleMenu의 shouldShow가 이미 노출 여부를 판단하므로,
            // 7초 idle 타이머(showToolbar)와 무관하게 렌더되는 동안엔 항상 보이도록 안정화.
            // (타이핑 중 숨김은 shouldShow의 isTypingRef 체크가 담당)
            opacity: 1,
            visibility: 'visible',
            pointerEvents: 'auto',
            transition: 'opacity 0.28s ease, visibility 0.28s ease, transform 0.28s ease'
          }}
          className="flex flex-col bg-[#252525] border border-neutral-700/60 rounded-xl shadow-2xl min-w-[280px] transition-all duration-200 transform ease-out animate-in fade-in zoom-in-95"
        >
          <div className="flex items-center gap-0.5 p-1 border-b border-neutral-700/60">
            <ToolbarButton onClick={toggleBoldSafe} isActive={editor.isActive('bold')} title="굵게"><Bold size={15} /></ToolbarButton>
            <ToolbarButton onClick={toggleItalicSafe} isActive={editor.isActive('italic')} title="기울임"><Italic size={15} /></ToolbarButton>
            <ToolbarButton onClick={toggleUnderlineSafe} isActive={editor.isActive('underline')} title="밑줄"><UnderlineIcon size={15} /></ToolbarButton>
            <Tooltip text="글자 색상" position="top">
              <button
                onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  if (colorPickerCoords) {
                    setColorPickerCoords(null)
                    return
                  }
                  const c = getSelectionCoords(editor)
                  if (!c) return
                  // 지금(버튼 클릭 시점)은 선택이 온전하다 — from/to 를 캡처해 두고 이후 매 적용에 재사용
                  const { from, to } = editor.state.selection
                  setColorPickerCoords({ top: c.top, bottom: c.top + c.height, left: c.left, from, to })
                }}
                type="button"
                data-action="open-text-color"
                className={`p-1.5 sm:p-2 rounded hover:bg-neutral-800 transition-colors flex flex-col items-center justify-center gap-[3px] ${colorPickerCoords ? 'bg-neutral-800 text-blue-400' : 'text-neutral-400 hover:text-white'}`}
              >
                <Palette size={13} />
                <span className="w-3.5 h-[3px] rounded-full" style={{ backgroundColor: normalizeToHex(editor.getAttributes('textStyle').color || '') || '#a3a3a3' }} />
              </button>
            </Tooltip>
            <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
            {/* 문단 정렬 (TextAlign 익스텐션은 이미 configure되어 있었으나 UI가 유실됐던 것을 복원) */}
            <ToolbarButton onClick={() => editor.chain().focus().setTextAlign('left').run()} isActive={editor.isActive({ textAlign: 'left' })} title="왼쪽 정렬"><AlignLeft size={15} /></ToolbarButton>
            <ToolbarButton onClick={() => editor.chain().focus().setTextAlign('center').run()} isActive={editor.isActive({ textAlign: 'center' })} title="가운데 정렬"><AlignCenter size={15} /></ToolbarButton>
            <ToolbarButton onClick={() => editor.chain().focus().setTextAlign('right').run()} isActive={editor.isActive({ textAlign: 'right' })} title="오른쪽 정렬"><AlignRight size={15} /></ToolbarButton>
            <ToolbarButton onClick={() => editor.chain().focus().setTextAlign('justify').run()} isActive={editor.isActive({ textAlign: 'justify' })} title="양쪽 정렬"><AlignJustify size={15} /></ToolbarButton>
            <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
            {/* 순서 없는/있는 목록 (마크다운 "- ", "1. " 자동 변환은 StarterKit 입력 규칙이 담당) */}
            <ToolbarButton onClick={() => editor.chain().focus().toggleBulletList().run()} isActive={editor.isActive('bulletList')} title="글머리 기호 목록 (- 입력 후 스페이스로도 가능)"><ListIcon size={15} /></ToolbarButton>
            <ToolbarButton onClick={() => editor.chain().focus().toggleOrderedList().run()} isActive={editor.isActive('orderedList')} title="번호 목록 (1. 입력 후 스페이스로도 가능)"><ListOrdered size={15} /></ToolbarButton>
            <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
            <ToolbarButton onClick={setLink} isActive={editor.isActive('link')} title="일반 링크 삽입"><LinkIcon size={15} /></ToolbarButton>
            <ToolbarButton onClick={addButtonLink} isActive={false} title="버튼 스타일 링크"><MousePointerSquareDashed size={15} /></ToolbarButton>
          </div>

              <div className="flex flex-col py-1">
                <div className="flex items-center justify-between px-3 py-1.5 hover:bg-[#333] transition-colors w-full cursor-pointer">
                  <div className="flex items-center gap-3 text-sm text-neutral-200">
                    <span className="text-neutral-400 text-[15px]">✨</span>
                    <span>텍스트 효과</span>
                  </div>
                  <select
                    onChange={e => {
                      if (e.target.value === '') return
                      const val = e.target.value;

                      const { from, to } = editor.state.selection;
                      const selectedText = editor.state.doc.textBetween(from, to, ' ') || '기본 텍스트';

                      if (val === 'rotating' || val === 'morphing') {
                        const defaultTexts = [selectedText, "반갑습니다", "환영합니다"];
                        editor.chain().focus().insertAnimatedTextGroup({ animationType: val, texts: JSON.stringify(defaultTexts) }).run()
                      } else {
                        editor.chain().focus().insertAnimatedTextGroup({ animationType: val, texts: JSON.stringify([selectedText]) }).run()
                      }
                      e.target.value = ''
                    }}
                    title="선택한 텍스트에 애니메이션 효과 적용"
                    className="bg-transparent text-xs text-neutral-400 outline-none cursor-pointer text-right max-w-[100px]"
                  >
                    <option value="">적용하기...</option>
                    <option value="typing">Typing Text</option>
                    <option value="splitting">Splitting Text</option>
                    <option value="sliding">Sliding Text</option>
                    <option value="shimmering">Shimmering Text</option>
                    <option value="rolling">Rolling Text</option>
                    <option value="rotating">Rotating Text</option>
                    <option value="highlight">Highlight Text</option>
                    <option value="morphing">Morphing Text</option>
                    <option value="gradient">Gradient Text</option>
                    <option value="scramble">Scramble Text</option>
                    <option value="wave">Wave Text</option>
                    <option value="neon">Neon Text</option>
                  </select>
                </div>

                <div className="flex items-center justify-between px-3 py-1.5 hover:bg-[#333] transition-colors w-full cursor-pointer">
                  <div className="flex items-center gap-3 text-sm text-neutral-200">
                    <span className="text-neutral-400 font-serif font-bold text-[15px]">A</span>
                    <span>서체 및 크기</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <select
                      onChange={e => {
                        if (e.target.value === 'inherit') editor.chain().focus().unsetFontFamily().run()
                        else editor.chain().focus().setFontFamily(e.target.value).run()
                      }}
                      title="서체"
                      className="bg-transparent text-xs text-neutral-400 outline-none cursor-pointer max-w-[80px]"
                      value={editor.getAttributes('textStyle').fontFamily || 'inherit'}
                    >
                      {/* 옵션 자체를 해당 서체로 렌더 — 고르기 전에 눈으로 미리보기 (Safari는 무시해도 무해) */}
                      {FONTS.map(f => <option key={f.value} value={f.value} className="bg-neutral-800" style={f.value !== 'inherit' ? { fontFamily: f.value } : undefined}>{f.label}</option>)}
                    </select>
                    <select
                      onChange={e => editor.chain().focus().setFontSize(e.target.value).run()}
                      title="글자 크기"
                      className="bg-transparent text-xs text-neutral-400 outline-none cursor-pointer max-w-[60px]"
                      value={editor.getAttributes('textStyle').fontSize || '16px'}
                    >
                      {SIZES.map(s => <option key={s.value} value={s.value} className="bg-neutral-800">{s.label}</option>)}
                    </select>
                  </div>
                </div>

                {/* 자간 · 장평 — 선택한 글자에만 적용 (textStyle 마크) */}
                <div className="flex items-center justify-between px-3 py-2 border-t border-neutral-700/40">
                  <div className="flex items-center gap-3 text-sm text-neutral-200">
                    <span className="text-neutral-400 font-bold text-[13px] tracking-[0.25em]">A A</span>
                    <span>자간 및 장평</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <select
                      onChange={e => {
                        if (e.target.value === '') editor.chain().focus().unsetLetterSpacing().run()
                        else editor.chain().focus().setLetterSpacing(e.target.value).run()
                      }}
                      title="자간 (글자 사이 간격)"
                      className="bg-transparent text-xs text-neutral-400 outline-none cursor-pointer max-w-[86px]"
                      value={editor.getAttributes('textStyle').letterSpacing || ''}
                    >
                      {LETTER_SPACINGS.map(s => <option key={s.label} value={s.value} className="bg-neutral-800">{s.label}</option>)}
                    </select>
                    <span className="text-neutral-600 text-[10px]">|</span>
                    <select
                      onChange={e => {
                        if (e.target.value === '') editor.chain().focus().unsetTextScaleX().run()
                        else editor.chain().focus().setTextScaleX(e.target.value).run()
                      }}
                      title="장평 (글자 가로 폭)"
                      className="bg-transparent text-xs text-neutral-400 outline-none cursor-pointer max-w-[86px]"
                      value={editor.getAttributes('textStyle').textScaleX || ''}
                    >
                      {TEXT_SCALES.map(s => <option key={s.label} value={s.value} className="bg-neutral-800">{s.label}</option>)}
                    </select>
                  </div>
                </div>

                <div
                  // ⚠ 다른 버블 메뉴 버튼들처럼 mousedown 기본동작(에디터 blur→선택 해제)을 막아야
                  // 아래 onClick 에서 '선택한 텍스트'가 살아있다. 이게 없으면 선택이 풀려 placeholder 질문으로 생성됨.
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => {
                    const { from, to } = editor.state.selection;
                    let selectedText = editor.state.doc.textBetween(from, to, ' ').trim() || '여기에 질문을 입력하세요';
                    // Q. 혹은 Q 접두사 완전히 제거
                    selectedText = selectedText.replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');
                    editor.chain().focus().insertFaqBlock({ question: selectedText, answer: '여기에 상세 답변을 작성해주세요.' }).run();
                  }}
                  className="flex items-center justify-between px-3 py-2 hover:bg-[#333] transition-colors w-full cursor-pointer border-t border-neutral-700/40"
                >
                  <div className="flex items-center gap-3 text-sm text-neutral-200">
                    <span className="font-semibold text-neutral-300">아코디언 (FAQ) 추가</span>
                  </div>
                  <span className="text-[10px] text-blue-400 font-extrabold uppercase bg-blue-500/10 px-1.5 py-0.5 rounded">생성</span>
                </div>
              </div>
            </div>
          </BubbleMenu>

          {/* Image Bubble Menu */}
          <BubbleMenu
            {...({
              pluginKey: "imageBubbleMenu",
              editor,
              updateDelay: 100,
              // tiptap v3에는 tippyOptions가 없다(무시되는 죽은 옵션) — 제거하고 lasso 가드 태그만 부여
              'data-bc-menu': '',
              shouldShow: ({ state, editor }: { state: EditorState; editor: Editor }) => {
                if (editor.view.dragging) return false;
                let hasImage = false;
                if (editor.isActive('image') || editor.isActive('customImage')) hasImage = true;
                else if ('node' in state.selection && getSelectedNode(state.selection)) {
                  hasImage = getSelectedNode(state.selection)?.type.name === 'image' || getSelectedNode(state.selection)?.type.name === 'customImage';
                }
                return hasImage;
              }
            })}
            className="z-50"
          >
            <div
              className="flex flex-col gap-1 p-1.5 px-2 bg-[#2d2d2d] rounded-xl shadow-xl overflow-hidden text-white border border-neutral-700/60 w-max transition-all duration-200 transform ease-out animate-in fade-in zoom-in-95"
            >
              <div className="flex items-center gap-1 w-full justify-between">
                <ToolbarButton onClick={() => editor.chain().focus().setImageAlign('left').run()} isActive={editor.getAttributes('customImage').align === 'left'} title="이미지 좌측 배치">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">좌측배치</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setImageAlign('center').run()} isActive={editor.getAttributes('customImage').align === 'center' || !editor.getAttributes('customImage').align} title="가운데">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">가운데</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setImageAlign('right').run()} isActive={editor.getAttributes('customImage').align === 'right'} title="이미지 우측 배치">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">우측배치</span>
                </ToolbarButton>
                <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
                <ImageSizeInputs editor={editor} />
                <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
                <ToolbarButton
                  onClick={() => {
                    // 선택된 이미지를 첫 장으로 하는 슬라이드 블록으로 교체 (NodeSelection 상태라 insertContent가 그대로 대체)
                    const attrs = editor.getAttributes('customImage')
                    if (!attrs?.src) return
                    editor.chain().focus().insertImageSlider({ images: [attrs.src], height: attrs.height || '560' }).run()
                  }}
                  isActive={false}
                  title="이 이미지를 여러 장 넘겨보는 슬라이드 블록으로 전환"
                >
                  <span className="text-[11px] font-bold text-emerald-400 px-1">슬라이드 전환</span>
                </ToolbarButton>
                <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
                <ToolbarButton onClick={() => editor.chain().focus().deleteSelection().run()} isActive={false} title="이미지 삭제">
                  <span className="text-[11px] font-bold text-red-400 px-1">삭제</span>
                </ToolbarButton>
              </div>
              {/* renderHTML이 height||560 + object-fit cover를 항상 적용 — '원본 비율' 안내는 실동작과 달라 교정 */}
              <div className="text-[9px] text-neutral-500 px-1 select-none">세로 값으로 잘리는 영역을 조절합니다 (지우면 기본 560px)</div>
              <ImageLinkInput editor={editor} />
            </div>
          </BubbleMenu>

          {/* Columns Bubble Menu */}
          <BubbleMenu
            {...({
              pluginKey: "columnsBubbleMenu",
              editor,
              updateDelay: 100,
              // tiptap v3에는 tippyOptions가 없다(무시되는 죽은 옵션) — 제거하고 lasso 가드 태그만 부여
              'data-bc-menu': '',
              shouldShow: ({ state, editor }: { state: EditorState; editor: Editor }) => {
                if (editor.view.dragging) return false;
                const { selection } = state;
                const isNodeSelected = 'node' in selection && getSelectedNode(selection);
                if (isNodeSelected) {
                  return getSelectedNode(selection)?.type.name === 'columnBlock';
                }
                return false;
              }
            })}
            className="z-50"
          >
            <div
              className="flex flex-col gap-1 p-1.5 px-2 bg-[#2d2d2d] rounded-xl shadow-xl overflow-hidden text-white border border-neutral-700/60 w-max transition-all duration-200 transform ease-out animate-in fade-in zoom-in-95"
            >
              <div className="flex items-center gap-1 w-full justify-between">
                <span className="text-[10px] text-neutral-400 font-extrabold px-1.5 select-none uppercase tracking-wider">단락 레이아웃 프리셋:</span>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('50-50').run()} isActive={editor.getAttributes('columnBlock').layout === '50-50'} title="5:5 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">5:5</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('33-33-33').run()} isActive={editor.getAttributes('columnBlock').layout === '33-33-33'} title="3:3:3 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">3:3:3</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('40-60').run()} isActive={editor.getAttributes('columnBlock').layout === '40-60'} title="4:6 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">4:6</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('60-40').run()} isActive={editor.getAttributes('columnBlock').layout === '60-40'} title="6:4 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">6:4</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('30-70').run()} isActive={editor.getAttributes('columnBlock').layout === '30-70'} title="3:7 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">3:7</span>
                </ToolbarButton>
                <ToolbarButton onClick={() => editor.chain().focus().setColumnsLayout('70-30').run()} isActive={editor.getAttributes('columnBlock').layout === '70-30'} title="7:3 분할">
                  <span className="text-[11px] font-bold text-neutral-300 px-1">7:3</span>
                </ToolbarButton>
                <div className="w-[1px] h-4 bg-neutral-600 mx-1" />
                <ToolbarButton onClick={() => editor.chain().focus().deleteSelection().run()} isActive={false} title="컬럼 블록 삭제">
                  <span className="text-[11px] font-bold text-red-400 px-1">블록 삭제</span>
                </ToolbarButton>
              </div>
            </div>
          </BubbleMenu>



      {/* Tiptap content area */}
      <div className="p-4 sm:p-6 bg-white min-h-[150px] cursor-text border border-neutral-200/80 rounded-2xl shadow-[0_4px_20px_rgba(0,0,0,0.03),_0_1px_3px_rgba(0,0,0,0.01)] hover:shadow-[0_8px_30px_rgba(0,0,0,0.05)] transition-all duration-300" onClick={() => { if (!promptState) editor.commands.focus() }}>
        <input type="file" accept="image/*" onChange={handleImageUpload} disabled={isUploading} className="hidden" ref={fileInputRef} />
        <EditorContent editor={editor} />
      </div>

      {/* Blueprint Dynamic Style */}
      {blueprintMode && (
        <style>{`
          .tiptap [data-button-link],
          .tiptap [data-animated-group],
          .tiptap .faq-block-container,
          .tiptap [data-image-slider],
          .tiptap [data-type="column-block"] {
            outline: 2px dashed rgba(59, 130, 246, 0.6) !important;
            /* 가이드 외곽선은 레이아웃을 차지하진 않지만, 6px 이면 블록마다 12px 씩 떠 보인다 */
            outline-offset: 2px !important;
            position: relative !important;
            border-radius: 8px !important;
            background-color: rgba(59, 130, 246, 0.015) !important;
            transition: all 0.25s ease-in-out !important;
          }
          .tiptap [data-button-link]:hover,
          .tiptap [data-animated-group]:hover,
          .tiptap .faq-block-container:hover,
          .tiptap [data-image-slider]:hover,
          .tiptap [data-type="column-block"]:hover {
            outline-color: rgba(59, 130, 246, 0.95) !important;
            background-color: rgba(59, 130, 246, 0.035) !important;
          }
          .tiptap [data-image-slider]::after {
            content: '✦ IMAGE SLIDER';
            position: absolute;
            top: -14px;
            left: -4px;
            font-family: sans-serif;
            font-size: 9px;
            font-weight: 800;
            background-color: #8b5cf6;
            color: white;
            padding: 3px 8px;
            border-radius: 6px;
            pointer-events: none;
            z-index: 40;
            letter-spacing: 0.05em;
            box-shadow: 0 2px 6px rgba(139, 92, 246, 0.3);
          }
          .tiptap [data-button-link]::after {
            content: '✦ BUTTON LINK';
            position: absolute;
            top: -14px;
            left: -4px;
            font-family: sans-serif;
            font-size: 9px;
            font-weight: 800;
            background-color: #3b82f6;
            color: white;
            padding: 3px 8px;
            border-radius: 6px;
            pointer-events: none;
            z-index: 40;
            letter-spacing: 0.05em;
            box-shadow: 0 2px 6px rgba(59, 130, 246, 0.3);
          }
          .tiptap [data-animated-group]::after {
            content: '✦ ANIMATE TEXT';
            position: absolute;
            top: -14px;
            left: -4px;
            font-family: sans-serif;
            font-size: 9px;
            font-weight: 800;
            background-color: #10b981;
            color: white;
            padding: 3px 8px;
            border-radius: 6px;
            pointer-events: none;
            z-index: 40;
            letter-spacing: 0.05em;
            box-shadow: 0 2px 6px rgba(16, 185, 129, 0.3);
          }
          .tiptap .faq-block-container::after {
            content: '✦ FAQ ACCORDION';
            position: absolute;
            top: -14px;
            left: -4px;
            font-family: sans-serif;
            font-size: 9px;
            font-weight: 800;
            background-color: #f59e0b;
            color: white;
            padding: 3px 8px;
            border-radius: 6px;
            pointer-events: none;
            z-index: 40;
            letter-spacing: 0.05em;
            box-shadow: 0 2px 6px rgba(245, 158, 11, 0.3);
          }
          
          /* Blueprint ON 상태일 때 컬럼 가이드라인 보더 및 핸들 탭 노출 강제.
             ⚠ 위쪽 패딩은 드래그 핸들 탭이 앉을 자리라 없앨 수 없다(그 아래는 최소화). */
          .tiptap [data-type="column-block"] {
            border: 2px dashed rgba(59, 130, 246, 0.35) !important;
            padding: 14px 8px 8px 8px !important;
          }
          .tiptap .columns-drag-handle-tab {
            display: flex !important;
          }
          .tiptap [data-type="column-block"]:hover {
            border-color: rgba(59, 130, 246, 0.75) !important;
          }
          .tiptap [data-type="column-block"].ProseMirror-selectednode {
            outline: 2.8px solid rgba(59, 130, 246, 0.95) !important;
            outline-offset: 4px !important;
            box-shadow: 0 0 22px rgba(59, 130, 246, 0.28) !important;
            border-color: rgba(59, 130, 246, 0.9) !important;
            background-color: rgba(59, 130, 246, 0.035) !important;
          }
        `}</style>
      )}

      {/* Columns Grid Layout & Separator Overrides */}
      <style>{`
        /* 1. 부모 Columns Block: CSS Grid System 장착 및 아웃라인 가이드라인 사수 */
        [data-type="column-block"] {
          display: block !important;
          width: 100% !important;
          /* 여백 축소 — 발행 CSS(globals.css)와 같은 값을 유지해야 편집화면과 결과가 어긋나지 않는다 */
          margin-top: 1rem !important;
          margin-bottom: 1rem !important;
          border: 2.2px solid transparent !important; /* 기본 상태에서는 보이지 않음 */
          border-radius: 14px !important;
          padding: 0 !important; /* 가이드라인 OFF 시 발행 뷰와 정확히 동일 */
          cursor: default !important; /* 내부 텍스트 선택권 보장을 위해 본체는 기본 커서 */
          transition: all 0.25s ease-in-out !important;
        }
        
        /* ⠿ Columns Block 물리 드래그 핸들 탭 초정밀 튜닝 */
        .columns-drag-handle-tab {
          display: none !important; /* 기본 에디터 모드에서는 숨김 처리 */
          align-items: center !important;
          gap: 4px !important;
          background-color: #3b82f6 !important;
          color: white !important;
          font-family: monospace !important;
          font-size: 8px !important;
          font-weight: 900 !important;
          padding: 4px 10px !important; /* 드래그 및 클릭 인지 범위를 극대화 */
          border-radius: 6px 6px 0 0 !important;
          cursor: grab !important;
          user-select: none !important;
          z-index: 35 !important;
          letter-spacing: 0.05em !important;
          box-shadow: 0 -2px 8px rgba(59, 130, 246, 0.15) !important;
          transition: background-color 0.2s, transform 0.2s !important;
        }
        .columns-drag-handle-tab:hover {
          background-color: #2563eb !important;
          transform: translateY(-1.5px) !important;
        }
        .columns-drag-handle-tab:active {
          cursor: grabbing !important;
        }
        .dark [data-type="column-block"] {
          border-color: transparent !important;
        }

        /* 2. 실제 그리드 컨테이너 래퍼 (Content Hole) 스타일 */
        [data-type="column-block"] .column-block-content-hole {
          display: grid !important;
          gap: 0.75rem !important; /* 열 사이 간격 (발행 CSS와 동일 값) */
          width: 100% !important;
        }

        /* 6대 비율 프리셋 오차 없는 실시간 Grid 분할 매핑 (10-Column Grid) */
        [data-type="column-block"][data-layout="50-50"] .column-block-content-hole {
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important; /* 5:5 */
        }
        [data-type="column-block"][data-layout="33-33-33"] .column-block-content-hole {
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important; /* 3:3:3 (남은 1은 gap과 패딩 여백 분산) */
        }
        [data-type="column-block"][data-layout="40-60"] .column-block-content-hole {
          grid-template-columns: 4fr 6fr !important; /* 4:6 */
        }
        [data-type="column-block"][data-layout="60-40"] .column-block-content-hole {
          grid-template-columns: 6fr 4fr !important; /* 6:4 */
        }
        [data-type="column-block"][data-layout="30-70"] .column-block-content-hole {
          grid-template-columns: 3fr 7fr !important; /* 3:7 */
        }
        [data-type="column-block"][data-layout="70-30"] .column-block-content-hole {
          grid-template-columns: 7fr 3fr !important; /* 7:3 */
        }

        /* 좁은 화면에서는 세로로 쌓는다 (발행 CSS와 동일 규칙 — globals.css 참고) */
        @media (max-width: 640px) {
          [data-type="column-block"][data-layout] .column-block-content-hole {
            grid-template-columns: 1fr !important;
          }
        }

        /* 3. 자식 Column: 독립된 placeholder dashed card이자 수직 블록 스택 존 */
        [data-type="column"] {
          width: 100% !important;
          /* 빈 열을 알아볼 최소한만 남긴다(기존 100px 은 내용이 있어도 그만큼 떠 있었음) */
          min-height: 44px !important;

          /* 은은한 회색 점선 테두리 placeholder dashed card */
          border: 1.5px dashed rgba(180, 180, 180, 0.45) !important;
          border-radius: 12px !important;
          background-color: rgba(250, 250, 250, 0.3) !important;
          padding: 0.5rem !important;

          /* 자식 블록들이 세로 방향으로 차곡차곡 스택 정렬되도록 column 속성 강제 */
          display: flex !important;
          flex-direction: column !important;
          gap: 0.25rem !important;
          transition: all 0.22s ease-in-out !important;
        }
        /* 열 안의 문단은 위아래 기본 마진을 죽인다 — 이게 '빈 줄처럼 보이는' 여백의 주범 */
        [data-type="column"] > p,
        [data-type="column"] > .tiptap-paragraph {
          margin-top: 0 !important;
          margin-bottom: 0 !important;
        }
        [data-type="column"]:hover {
          border-color: rgba(59, 130, 246, 0.5) !important;
          background-color: rgba(250, 250, 250, 0.6) !important;
        }
        
        .dark [data-type="column"] {
          border-color: rgba(255, 255, 255, 0.08) !important;
          background-color: rgba(255, 255, 255, 0.02) !important;
        }
        .dark [data-type="column"]:hover {
          border-color: rgba(59, 130, 246, 0.35) !important;
          background-color: rgba(255, 255, 255, 0.04) !important;
        }

        /* Force Tiptap BubbleMenu and FloatingMenu Tippy containers to sit on top of everything */
        [data-tippy-root],
        .tippy-box,
        .tippy-content {
          z-index: 99999999 !important;
        }

        /* Elevate the stacking context of empty paragraphs where FloatingMenu renders to prevent container trapping */
        .tiptap p.is-empty,
        .tiptap .active-paragraph-focus {
          position: relative !important;
          z-index: auto !important;
        }
      `}</style>

      {/* 글자색 HSB 피커 팝업 (선택 좌표 기준, 루트 레벨 포탈) */}
      {colorPickerCoords && mounted && (
        <TextColorPopup
          editor={editor}
          coords={colorPickerCoords}
          onClose={() => setColorPickerCoords(null)}
        />
      )}

      {/* Portal Selection Coordinate Link Popup */}
      {promptState && promptState.type === 'link' && mounted && typeof document !== 'undefined' && (() => {
        const coords = getSelectionCoords(editor)
        if (!coords) return null
        return createPortal(
          <div
            className="fixed bg-[#252525] border border-neutral-700/60 rounded-xl shadow-2xl p-2.5 w-[320px] flex items-center gap-2 z-[99999] cursor-default text-left origin-top animate-in fade-in zoom-in-95 duration-150 font-sans text-neutral-200"
            style={{
              top: `${coords.top + coords.height + 8}px`,
              left: `${coords.left + coords.width / 2}px`,
              transform: 'translateX(-50%)',
            }}
            onClick={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
            onKeyDown={e => e.stopPropagation()}
            onKeyUp={e => e.stopPropagation()}
            onKeyPress={e => e.stopPropagation()}
          >
            <input
              type="text"
              placeholder="연결할 하이퍼링크 URL 입력 (https://...)"
              value={promptState.url}
              onChange={e => setPromptState({ ...promptState, url: e.target.value })}
              className="px-2.5 py-1.5 text-xs bg-neutral-800 text-white border border-neutral-700 rounded-lg outline-none focus:border-blue-500 flex-1 w-full"
              autoFocus
              onKeyDown={e => {
                if (e.key === 'Enter') handlePromptSubmit()
                if (e.key === 'Escape') handlePromptCancel()
              }}
            />
            <div className="flex gap-1 shrink-0">
              <button onClick={handlePromptCancel} className="px-2.5 py-1.5 text-[10px] font-bold text-neutral-400 hover:text-white bg-neutral-800 rounded-lg">취소</button>
              <button onClick={handlePromptSubmit} className="px-3 py-1.5 text-[10px] font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700">적용</button>
            </div>
          </div>,
          document.body
        )
      })()}
    </div>
  )
}
