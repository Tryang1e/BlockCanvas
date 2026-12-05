'use client'

import React, { useRef, useEffect, useState } from 'react'
import type { PortfolioProject, PortfolioWipLog, PublicPortfolioSection } from '@/types/portfolio'
import { useSortable } from '@dnd-kit/sortable'
import { useDroppable } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable'
import ProjectCard from './ProjectCard'
import Link from 'next/link'
import { updateSectionTitleVisibilityAction, updateSectionAnimationAction, updateSectionVisibilityAction } from '@/app/actions/section'
import { handleSessionExpired } from '@/components/ui/session-expired'
import { Eye, EyeOff, Sparkles, Type, Trash2, GripHorizontal, Globe, Lock, ChevronDown } from 'lucide-react'
import HTMLRenderer from '@/components/ui/HTMLRenderer'
import WipTimelineSection from './WipTimelineSection'
import ShowcaseGalleryThread from '@/app/sites/[site]/_templates/showcase/ShowcaseGalleryThread'
import { showcaseEditorHref } from '@/app/sites/[site]/_templates/showcase/ShowcasePostTools'
import { usePathname } from 'next/navigation'
import Tooltip from '@/components/ui/Tooltip'

import { useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'

// --- Premium Section Visual Tooltip Guides ---
const TitleVisibilityGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      방문자에게 섹션 대제목을 숨깁니다. 내 화면에서는 흐린 취소선으로 계속 표시되니 안심하세요.
    </p>
    {/* 2패널 동기 데모 — 방문자는 완전 소멸, 소유자는 흐린 취소선 잔존 (실제 렌더 :606 미러링) */}
    <div className="w-full grid grid-cols-2 gap-1.5 mt-1">
      <div className="h-12 flex flex-col items-center justify-center gap-1 bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden">
        <span className="text-[7px] font-mono text-neutral-500 tracking-widest uppercase">방문자</span>
        <span className="text-[8px] font-mono text-neutral-300 font-black tracking-widest uppercase animate-[guideTitleVisitor_4s_infinite_ease-in-out]">✦ TITLE</span>
      </div>
      <div className="h-12 flex flex-col items-center justify-center gap-1 bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden">
        <span className="text-[7px] font-mono text-neutral-500 tracking-widest uppercase">내 화면</span>
        <span className="relative text-[8px] font-mono text-neutral-300 font-black tracking-widest uppercase animate-[guideTitleOwner_4s_infinite_ease-in-out]">
          ✦ TITLE
          {/* text-decoration은 keyframe 전환 불가 → 가상 취소선 바의 width 0→100%로 표현 */}
          <span className="absolute left-0 top-1/2 h-px w-0 bg-neutral-400 animate-[guideTitleStrike_4s_infinite_ease-in-out]" />
        </span>
      </div>
      <style>{`
        @keyframes guideTitleVisitor {
          0%, 20% { opacity: 1; }
          35%, 75% { opacity: 0; }
          90%, 100% { opacity: 1; }
        }
        @keyframes guideTitleOwner {
          0%, 20% { opacity: 1; }
          35%, 75% { opacity: 0.3; }
          90%, 100% { opacity: 1; }
        }
        @keyframes guideTitleStrike {
          0%, 20% { width: 0; }
          35%, 75% { width: 100%; }
          90%, 100% { width: 0; }
        }
      `}</style>
    </div>
  </div>
)

const SectionVisibilityGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      비공개로 잠그면 방문자에게 섹션이 통째로 숨겨집니다. 내 화면에는 점선 테두리의 반투명 상태로 남습니다.
    </p>
    <div className="w-full h-12 flex items-center justify-center bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      {/* PUBLIC↔PRIVATE 실제 라벨 교체 데모 — PRIVATE 페이즈의 점선 아웃라인+반투명은 소유자 화면(:586) 미러링 */}
      <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-neutral-950 border animate-[guideVisFrame_5s_infinite_ease-in-out] text-[8px] font-bold font-mono">
        <svg className="animate-[guideVisEye_5s_infinite_ease-in-out] shrink-0" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#34d399" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" />
        </svg>
        <span className="grid">
          <span className="col-start-1 row-start-1 text-emerald-400 animate-[guideVisPublic_5s_infinite_ease-in-out]">PUBLIC</span>
          {/* 기본 opacity-0 — 모션 최소화(애니메이션 무력화) 시 두 라벨이 겹쳐 보이는 것을 방지 */}
          <span className="col-start-1 row-start-1 text-amber-400 opacity-0 animate-[guideVisPrivate_5s_infinite_ease-in-out]">PRIVATE</span>
        </span>
      </div>
      <style>{`
        @keyframes guideVisFrame {
          0%, 40% { border-color: rgba(16,185,129,0.4); box-shadow: 0 0 10px rgba(16,185,129,0.2); outline: 1px dashed transparent; outline-offset: 2px; opacity: 1; }
          50%, 90% { border-color: rgba(245,158,11,0.4); box-shadow: none; outline: 1px dashed rgba(245,158,11,0.6); outline-offset: 2px; opacity: 0.5; }
          100% { border-color: rgba(16,185,129,0.4); box-shadow: 0 0 10px rgba(16,185,129,0.2); outline: 1px dashed transparent; outline-offset: 2px; opacity: 1; }
        }
        @keyframes guideVisPublic {
          0%, 40% { opacity: 1; }
          50%, 90% { opacity: 0; }
          100% { opacity: 1; }
        }
        @keyframes guideVisPrivate {
          0%, 40% { opacity: 0; }
          50%, 90% { opacity: 1; }
          100% { opacity: 0; }
        }
        @keyframes guideVisEye {
          0%, 40% { opacity: 1; }
          50%, 90% { opacity: 0.15; }
          100% { opacity: 1; }
        }
      `}</style>
    </div>
  </div>
)

const SectionAnimationGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      방문자가 스크롤을 내릴 때 섹션이 등장하는 방식을 10종 중 선택합니다. 아래 목록에 마우스를 올리면 옵션별 미리보기가 재생됩니다.
    </p>
    <div className="w-full h-12 flex items-center justify-center bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      <div className="w-16 h-7 border border-neutral-700 bg-neutral-950 flex flex-col gap-1 p-1 rounded animate-[slideUpFade_2.2s_infinite_cubic-bezier(0.16,1,0.3,1)]">
        <div className="w-full h-2 bg-blue-500/20 rounded-sm" />
        <div className="flex gap-1">
          <div className="w-3 h-2 bg-white/10 rounded-sm" />
          <div className="w-3 h-2 bg-white/10 rounded-sm" />
          <div className="w-3 h-2 bg-white/10 rounded-sm" />
        </div>
      </div>
      <style>{`
        @keyframes slideUpFade {
          0% { transform: translateY(12px) scale(0.9); opacity: 0; filter: blur(1px); }
          30%, 80% { transform: translateY(0px) scale(1); opacity: 1; filter: blur(0px); }
          100% { transform: translateY(-8px) scale(0.95); opacity: 0; filter: blur(1px); }
        }
      `}</style>
    </div>
  </div>
)

const SectionRenameGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      섹션의 명칭을 실시간 변경합니다. 메뉴 바 및 앵커 네비게이션에도 자동으로 동기화됩니다.
    </p>
    <div className="w-full h-11 flex items-center justify-center bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      <div className="flex items-center gap-1 bg-neutral-950 px-3 py-1 rounded border border-white/5 text-[8px] font-mono text-blue-400 relative">
        <span className="typing-simulated-text"></span>
      </div>
      <style>{`
        .typing-simulated-text::before {
          content: 'Gallery';
          animation: typingText 6s infinite ease-in-out;
        }
        .typing-simulated-text::after {
          content: '|';
          color: #60a5fa;
          animation: typingCursor 0.8s infinite;
        }
        @keyframes typingCursor {
          0%, 100% { opacity: 0; }
          50% { opacity: 1; }
        }
        @keyframes typingText {
          0%, 100% { content: 'G'; }
          10% { content: 'Ga'; }
          20% { content: 'Gal'; }
          30% { content: 'Gall'; }
          40%, 70% { content: 'Gallery Section'; }
          80% { content: 'Gall'; }
          90% { content: 'G'; }
        }
      `}</style>
    </div>
  </div>
)

const SectionDeleteGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-red-400 font-bold leading-relaxed">
      ⚠️ 섹션이 영구 삭제됩니다. 안의 게시글은 삭제되지 않고 기본(첫 번째) 섹션으로 이동합니다. 텍스트 섹션의 본문은 복구할 수 없습니다.
    </p>
    {/* 섹션은 죽고 게시글은 구조된다 — 칩 2개가 기본 섹션 바로 낙하 후 프레임만 소멸 */}
    <div className="w-full h-16 bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      {/* -translate-x-1/2 기본 중심 정렬 — 모션 최소화 시 keyframe transform이 사라져도 프레임이 중앙에 남도록 */}
      <div className="absolute left-1/2 top-1.5 -translate-x-1/2 w-16 h-7 border border-red-500/30 bg-red-950/20 rounded flex items-center justify-center animate-[guideDeleteFrame_5s_infinite_ease-in-out]">
        <span className="text-[7px] font-mono text-red-400 font-black tracking-widest">DELETE</span>
      </div>
      <div className="absolute left-1/2 top-3 ml-[-14px] w-2.5 h-2 rounded-[2px] bg-blue-400/70 animate-[guideDeleteChip_5s_infinite_ease-in-out]" />
      <div className="absolute left-1/2 top-3 ml-[5px] w-2.5 h-2 rounded-[2px] bg-blue-400/70 animate-[guideDeleteChip_5s_infinite_ease-in-out]" />
      <div className="absolute left-1/2 -translate-x-1/2 bottom-1.5 w-20 h-4 border border-white/10 bg-neutral-950 rounded flex items-center justify-center animate-[guideDeleteHome_5s_infinite_ease-in-out]">
        <span className="text-[6px] font-mono text-neutral-500 tracking-widest">기본 섹션</span>
      </div>
      <style>{`
        @keyframes guideDeleteFrame {
          0%, 8% { transform: translate(-50%, 0) scale(1); opacity: 1; filter: none; }
          12% { transform: translate(calc(-50% - 1px), 1px) rotate(-1deg); }
          16% { transform: translate(calc(-50% + 1.5px), -1px) rotate(1.5deg); }
          20% { transform: translate(calc(-50% - 1px), 0px) rotate(-1deg); }
          24%, 42% { transform: translate(-50%, 0) scale(1); opacity: 1; filter: none; }
          58%, 88% { transform: translate(-50%, 0) scale(0.8); opacity: 0; filter: blur(2px); }
          100% { transform: translate(-50%, 0) scale(1); opacity: 1; filter: none; }
        }
        @keyframes guideDeleteChip {
          0%, 25% { transform: translateY(0); opacity: 1; }
          45%, 86% { transform: translateY(33px) scale(0.9); opacity: 1; }
          92% { transform: translateY(33px) scale(0.9); opacity: 0; }
          93% { transform: translateY(0); opacity: 0; }
          100% { transform: translateY(0); opacity: 1; }
        }
        @keyframes guideDeleteHome {
          0%, 30% { border-color: rgba(255,255,255,0.1); box-shadow: none; }
          48%, 80% { border-color: rgba(59,130,246,0.5); box-shadow: 0 0 8px rgba(59,130,246,0.25); }
          100% { border-color: rgba(255,255,255,0.1); box-shadow: none; }
        }
      `}</style>
    </div>
  </div>
)

const SectionDragGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      ⠿을 잡고 위아래로 드래그하면 섹션 순서가 바뀌어 자동 저장됩니다. 섹션이 많다면 우측 상단 &lsquo;섹션 순서 관리&rsquo;가 편해요.
    </p>
    {/* 섹션 바 2개 스왑 데모 — 위 바가 들려서(scale+shadow) 아래로, 아래 바가 위로 */}
    <div className="w-full h-12 flex flex-col items-center justify-center gap-1 bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      <div className="w-24 h-3.5 rounded-sm bg-blue-500/20 border border-blue-400/40 flex items-center gap-1 px-1 relative z-10 animate-[guideGripTop_5s_infinite_ease-in-out]">
        <span className="text-[7px] text-blue-300 leading-none">⠿</span>
        <span className="w-10 h-1 bg-blue-400/40 rounded-full" />
      </div>
      <div className="w-24 h-3.5 rounded-sm bg-neutral-800 border border-white/10 flex items-center gap-1 px-1 animate-[guideGripBottom_5s_infinite_ease-in-out]">
        <span className="text-[7px] text-neutral-500 leading-none">⠿</span>
        <span className="w-8 h-1 bg-white/10 rounded-full" />
      </div>
      <style>{`
        @keyframes guideGripTop {
          0%, 12% { transform: translateY(0) scale(1); box-shadow: none; }
          22% { transform: translateY(-2px) scale(1.06); box-shadow: 0 4px 10px rgba(59,130,246,0.35); }
          48%, 88% { transform: translateY(18px) scale(1); box-shadow: none; }
          100% { transform: translateY(0) scale(1); box-shadow: none; }
        }
        @keyframes guideGripBottom {
          0%, 22% { transform: translateY(0); }
          48%, 88% { transform: translateY(-18px); }
          100% { transform: translateY(0); }
        }
      `}</style>
    </div>
  </div>
)

const CardSizeGuide = () => (
  <div className="w-full flex flex-col gap-1 select-none pointer-events-none text-neutral-300">
    <p className="text-[11.5px] text-neutral-300 font-medium leading-relaxed">
      프로젝트 제목에 [SIZE:2x2]처럼 입력하면 그리드에서 카드가 가로x세로 배수로 커집니다 (1~3). 예: [SIZE:2x1] 가로 2칸.
    </p>
    {/* 3×2 목업 그리드 — 히어로 타일이 1x1→2x1→2x2로 성장하며 이웃을 밀어냄, 코드 칩이 타이핑풍으로 선행 */}
    <div className="w-full h-16 bg-neutral-900/60 border border-white/5 rounded-lg overflow-hidden relative mt-1">
      <span className="guide-size-chip absolute top-1 left-1/2 -translate-x-1/2 font-mono text-blue-400 text-[7px] font-bold tracking-wider" />
      <div className="absolute left-1/2 top-[22px] ml-[-26px] w-[52px] h-[26px]">
        <div className="absolute left-0 top-0 w-4 h-3 rounded-[1px] bg-blue-500/60 border border-blue-400/60 z-10 animate-[guideSizeHero_6s_infinite_ease-in-out]" />
        <div className="absolute left-[18px] top-0 w-4 h-3 rounded-[1px] bg-white/10 animate-[guideSizePushRight_6s_infinite_ease-in-out]" />
        <div className="absolute left-[36px] top-0 w-4 h-3 rounded-[1px] bg-white/10 animate-[guideSizePushOff_6s_infinite_ease-in-out]" />
        <div className="absolute left-0 top-[14px] w-4 h-3 rounded-[1px] bg-white/10 animate-[guideSizePushDown_6s_infinite_ease-in-out]" />
        <div className="absolute left-[18px] top-[14px] w-4 h-3 rounded-[1px] bg-white/10 animate-[guideSizePushDown_6s_infinite_ease-in-out]" />
        <div className="absolute left-[36px] top-[14px] w-4 h-3 rounded-[1px] bg-white/10" />
      </div>
      <style>{`
        /* 기본 content는 완성형 — content keyframe 미지원 브라우저(Firefox)·모션 최소화에서도 문법 예시가 보이도록 */
        .guide-size-chip::before {
          content: '[SIZE:2x2]';
          animation: guideSizeChipText 6s infinite ease-in-out;
        }
        @keyframes guideSizeChipText {
          0%, 8% { content: '[_'; opacity: 0.6; }
          12% { content: '[SIZE'; opacity: 1; }
          16% { content: '[SIZE:2'; opacity: 1; }
          20%, 45% { content: '[SIZE:2x1]'; opacity: 1; }
          50% { content: '[SIZE:2x'; opacity: 1; }
          56%, 90% { content: '[SIZE:2x2]'; opacity: 1; }
          100% { content: '[_'; opacity: 0.6; }
        }
        @keyframes guideSizeHero {
          0%, 12% { width: 16px; height: 12px; }
          25%, 45% { width: 34px; height: 12px; }
          58%, 86% { width: 34px; height: 26px; }
          100% { width: 16px; height: 12px; }
        }
        @keyframes guideSizePushRight {
          0%, 12% { transform: translateX(0); }
          25%, 86% { transform: translateX(18px); }
          100% { transform: translateX(0); }
        }
        @keyframes guideSizePushOff {
          0%, 12% { transform: translateX(0); opacity: 1; }
          25%, 86% { transform: translateX(18px); opacity: 0.35; }
          100% { transform: translateX(0); opacity: 1; }
        }
        @keyframes guideSizePushDown {
          0%, 45% { transform: translateY(0); opacity: 1; }
          58%, 86% { transform: translateY(14px); opacity: 0.35; }
          100% { transform: translateY(0); opacity: 1; }
        }
      `}</style>
    </div>
  </div>
)

// 섹션 등장 애니메이션 타입 → hidden/visible 클래스 페어.
// 본 렌더와 드롭다운 프리뷰가 이 단일 소스를 공유해 미리보기 정확도 100%를 보장한다.
function getSectionAnimClasses(type: string): { hiddenClass: string; visibleClass: string } {
  switch (type) {
    case 'fade-in': return { hiddenClass: 'opacity-0', visibleClass: 'opacity-100' }
    case 'zoom-in': return { hiddenClass: 'opacity-0 scale-75', visibleClass: 'opacity-100 scale-100' }
    case 'slide-right': return { hiddenClass: 'opacity-0 -translate-x-24', visibleClass: 'opacity-100 translate-x-0' }
    case 'slide-left': return { hiddenClass: 'opacity-0 translate-x-24', visibleClass: 'opacity-100 translate-x-0' }
    case 'slide-up': return { hiddenClass: 'opacity-0 translate-y-24', visibleClass: 'opacity-100 translate-y-0' }
    case 'slide-down': return { hiddenClass: 'opacity-0 -translate-y-24', visibleClass: 'opacity-100 translate-y-0' }
    case 'blur-in': return { hiddenClass: 'opacity-0 blur-md', visibleClass: 'opacity-100 blur-none' }
    case 'pop': return { hiddenClass: 'opacity-0 scale-50', visibleClass: 'opacity-100 scale-100' }
    case 'rotate-in': return { hiddenClass: 'opacity-0 rotate-6 scale-95', visibleClass: 'opacity-100 rotate-0 scale-100' }
    default: return { hiddenClass: 'opacity-0 scale-95 translate-y-12', visibleClass: 'opacity-100 scale-100 translate-y-0' } // fade-up
  }
}

// 드롭다운 상단 고정 프리뷰 — 실제 등장 클래스(getSectionAnimClasses)를 미니 카드에 그대로 재생.
// key 리마운트로 hidden 상태에서 시작 → 30ms 후 visible 전환 (새 keyframe 없이 transition만 사용)
function AnimPreviewStage({ animType }: { animType: string }) {
  const { hiddenClass, visibleClass } = getSectionAnimClasses(animType)
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setEntered(true), 30)
    return () => clearTimeout(t)
  }, [])
  return (
    <div className="w-full h-16 bg-neutral-50 border border-neutral-200/80 rounded-lg overflow-hidden flex items-center justify-center pointer-events-none select-none">
      <div className={`w-20 h-9 border border-neutral-200 bg-white shadow-sm flex flex-col gap-1 p-1.5 rounded transition-all duration-700 transform-gpu ${entered ? visibleClass : hiddenClass}`}>
        <div className="w-full h-2.5 bg-blue-500/20 rounded-sm" />
        <div className="flex gap-1">
          <div className="w-4 h-2.5 bg-neutral-200 rounded-sm" />
          <div className="w-4 h-2.5 bg-neutral-200 rounded-sm" />
          <div className="w-4 h-2.5 bg-neutral-200 rounded-sm" />
        </div>
      </div>
    </div>
  )
}

// 1. 텍스트 섹션 내부용 고품격 커스터마이징 FAQ 아코디언 토글 컴포넌트
function FaqAccordion({ 
  question, 
  answer, 
  styles = {} 
}: { 
  question: string, 
  answer: string, 
  styles?: Record<string, string> 
}) {
  const [isOpen, setIsOpen] = useState(false)
  const cleanQuestion = (question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');

  const qFont = styles['q-font'] || 'inherit'
  const qSize = styles['q-size'] || '15px'
  const qColor = styles['q-color'] || ''
  const qBold = styles['q-bold'] === 'true'
  const qItalic = styles['q-italic'] === 'true'

  const aFont = styles['a-font'] || 'inherit'
  const aSize = styles['a-size'] || '14px'
  const aColor = styles['a-color'] || ''
  const aBold = styles['a-bold'] === 'true'
  const aItalic = styles['a-italic'] === 'true'

  const borderStyle = styles['border-style'] || 'minimal'
  const hoverBg = styles['hover-bg'] || 'tint'

  // 테마별/보더 스타일별 래퍼 클래스 및 장식적 요소 빌드
  let wrapperClass = "transition-all duration-300 select-none group/faq relative overflow-hidden "
  let decorationLeftBar = null
  let listDotIndicator = null

  if (borderStyle === 'glass') {
    // 1. 피그마 글래스모피즘: 화이트 바탕에서도 완벽히 입체적으로 구별되는 영롱한 Glass Card
    wrapperClass += "bg-gradient-to-br from-white/95 to-white/40 dark:from-neutral-900/95 dark:to-neutral-900/40 backdrop-blur-md border border-white/80 dark:border-neutral-800/80 shadow-[0_8px_32px_rgba(0,0,0,0.03),inset_0_1px_1px_rgba(255,255,255,0.7)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.2)] rounded-2xl px-6 py-5 my-4 hover:border-blue-500/30 dark:hover:border-blue-400/30 transform hover:-translate-y-0.5 "
  } else if (borderStyle === 'solid') {
    // 2. 모던 솔리드 블록: 좌측 시그니처 굵은 블루 바가 박혀 확실한 존재감을 드러내는 위젯 형태
    wrapperClass += "border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/40 rounded-xl pl-6 pr-5 py-[18px] my-3 "
    decorationLeftBar = (
      // 크리에이터 테마 액센트 바 (다크에선 밝은 soft 틴트로 반전해 대비 확보)
      <div className="absolute left-0 top-0 bottom-0 w-[5px] bg-[color:var(--bc-theme-strong,#2563eb)] dark:bg-[color:var(--bc-theme-soft,#3b82f6)]" />
    )
  } else {
    // 3. Stripe Minimal: 극도로 얇고 깔끔한 하단선에 깜찍한 블루 도트 리스트 지시자가 달린 명품형
    wrapperClass += "border-b border-neutral-200/80 dark:border-neutral-800/60 py-5 "
    listDotIndicator = (
      // 크리에이터 테마 리스트 도트 (다크에선 밝은 soft 틴트)
      <span className="w-1.5 h-1.5 rounded-full bg-[color:var(--bc-theme-strong,#2563eb)] dark:bg-[color:var(--bc-theme-soft,#60a5fa)] mr-2.5 shrink-0 transition-transform duration-300 group-hover/faq:scale-125" />
    )
  }

  if (hoverBg === 'tint' && borderStyle !== 'glass') {
    wrapperClass += "hover:bg-blue-50/20 dark:hover:bg-blue-950/5 rounded-lg px-2.5 -mx-2.5 "
  }

  const questionStyle: React.CSSProperties = {
    fontFamily: qFont !== 'inherit' ? qFont : undefined,
    fontSize: qSize,
    color: qColor || undefined,
    fontWeight: qBold ? 'bold' : 'normal',
    fontStyle: qItalic ? 'italic' : 'normal',
  }

  const answerStyle: React.CSSProperties = {
    fontFamily: aFont !== 'inherit' ? aFont : undefined,
    fontSize: aSize,
    color: aColor || undefined,
    fontWeight: aBold ? 'bold' : 'normal',
    fontStyle: aItalic ? 'italic' : 'normal',
  }

  return (
    <div className={wrapperClass}>
      {decorationLeftBar}
      <div 
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between cursor-pointer text-neutral-900 dark:text-neutral-100 pr-1 gap-6 hover:opacity-85 transition-opacity"
      >
        <div className="flex items-center select-text">
          {listDotIndicator}
          <span 
            style={questionStyle}
            className="tracking-tight leading-relaxed font-semibold"
          >
            {cleanQuestion || '질문이 비어있습니다.'}
          </span>
        </div>
        <ChevronDown 
          size={16} 
          strokeWidth={2.5}
          className={`text-neutral-400 dark:text-neutral-500 transition-all duration-300 shrink-0 ${
            isOpen ? 'rotate-180 text-[color:var(--bc-theme-strong,#2563eb)] dark:text-[color:var(--bc-theme-soft,#60a5fa)] scale-105' : 'group-hover/faq:text-neutral-700 dark:group-hover/faq:text-neutral-300'
          }`}
        />
      </div>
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
            <p 
              style={answerStyle}
              className="leading-relaxed whitespace-pre-wrap mt-3.5 pr-2 text-left select-text"
            >
              {answer}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// 2. 텍스트 본문에서 [FAQ: 질문] 답변 형태 및 HTML faq-block 형태를 자동 감지 파싱해주는 컴포넌트
function ParsedTextContent({ content }: { content: string }) {
  const parts = useMemo(() => {
    if (!content) return []

    // 1단계: HTML faq-block 파싱 정규식 (중첩 태그 닫기 꼬임을 원천 차단하기 위해 자식 없는 단일 닫는 태그 형태로 파싱)
    const htmlFaqRegex = /<div\s+data-type="faq-block"\s+data-question="([^"]*)"\s+data-answer="([^"]*)"([^>]*?)>\s*([\s\S]*?)<\/div>/g
    type Part = { type: 'faq'; question: string; answer: string; styles: Record<string, string> } | { type: 'html_raw' | 'text'; value: string }
    const results: Part[] = []
    let lastIndex = 0
    let match

    while ((match = htmlFaqRegex.exec(content)) !== null) {
      const beforeContent = content.substring(lastIndex, match.index)
      if (beforeContent.trim()) {
        results.push({ type: 'html_raw', value: beforeContent })
      }

      // 나머지 data- 스타일 어트리뷰트 파싱
      const attrString = match[3] || ''
      const styles: Record<string, string> = {}
      const attrRegex = /data-([a-zA-Z0-9\-]+)="([^"]*)"/g
      let attrMatch
      while ((attrMatch = attrRegex.exec(attrString)) !== null) {
        styles[attrMatch[1]] = attrMatch[2]
      }

      results.push({ 
        type: 'faq', 
        question: match[1], 
        answer: match[2],
        styles 
      })
      lastIndex = htmlFaqRegex.lastIndex
    }

    const afterContent = content.substring(lastIndex)
    if (afterContent.trim() || results.length === 0) {
      results.push({ type: 'html_raw', value: afterContent || content })
    }

    // 2단계: 각각의 html_raw 파트 내부에서 텍스트 형식의 [FAQ: 질문] 답변 매칭 수행
    const finalResults: Part[] = []
    const legacyFaqRegex = /\[FAQ:\s*(.*?)\s*\]\s*([\s\S]*?)(?=(?:\[FAQ:|$))/g

    for (const part of results) {
      if (part.type === 'faq') {
        finalResults.push(part)
      } else {
        const textContent = part.value || ''
        let legacyLastIndex = 0
        let legacyMatch
        let matchedLegacy = false

        while ((legacyMatch = legacyFaqRegex.exec(textContent)) !== null) {
          matchedLegacy = true
          const textBefore = textContent.substring(legacyLastIndex, legacyMatch.index)
          if (textBefore.trim()) {
            finalResults.push({ type: 'text', value: textBefore })
          }
          finalResults.push({ type: 'faq', question: legacyMatch[1], answer: legacyMatch[2], styles: {} })
          legacyLastIndex = legacyFaqRegex.lastIndex
        }

        const textAfter = textContent.substring(legacyLastIndex)
        if (textAfter.trim() || !matchedLegacy) {
          finalResults.push({ type: 'text', value: textAfter || textContent })
        }
      }
    }

    return finalResults
  }, [content])

  // Keep the hook order stable when editing switches between text and Tiptap blocks.
  if (content && (content.includes('data-type="faq-block"') || content.includes('data-type="column-block"'))) {
    return <HTMLRenderer html={content} />
  }

  return (
    <div className="w-full">
      {parts.map((part, index) => {
        if (part.type === 'faq') {
          return <FaqAccordion key={index} question={part.question!} answer={part.answer!} styles={part.styles} />
        }
        return <HTMLRenderer key={index} html={part.value!} />
      })}
    </div>
  )
}

// 3. 프로젝트 제목에서 [SIZE:WxH] 또는 [SIZE:W] 메타 태그를 읽어 col-span 및 row-span 클래스로 매핑해주는 파서
export function parseProjectTitleAndSize(title: string) {
  if (!title) return { displayTitle: '', colSpanClass: 'lg:col-span-1', rowSpanClass: 'row-span-1', w: 1, h: 1 }
  const match = title.match(/\[\s*SIZE\s*:\s*([1-3])\s*(?:[xX]\s*([1-3]))?\s*\]/i)
  if (match) {
    const wStr = match[1]
    const hStr = match[2] || '1'
    const w = parseInt(wStr, 10)
    const h = parseInt(hStr, 10)
    const displayTitle = title.replace(/\[\s*SIZE\s*:\s*[1-3]\s*(?:[xX]\s*[1-3])?\s*\]/gi, '').trim()
    
    let colSpanClass = 'lg:col-span-1'
    if (wStr === '2') colSpanClass = 'lg:col-span-2 sm:col-span-2'
    if (wStr === '3') colSpanClass = 'lg:col-span-3 sm:col-span-2 lg:col-span-3'
    
    // 사용자가 입력한 세로 스팬 h를 그대로 살려 gap을 완벽히 흡수하는 기하학적 격자 박스를 구현!
    let rowSpanClass = 'row-span-1'
    if (hStr === '2') rowSpanClass = 'row-span-2'
    if (hStr === '3') rowSpanClass = 'row-span-3'
    
    return { displayTitle, colSpanClass, rowSpanClass, w, h }
  }
  return { displayTitle: title, colSpanClass: 'lg:col-span-1', rowSpanClass: 'row-span-1', w: 1, h: 1 }
}

interface SectionContainerProps {
  section: Pick<PublicPortfolioSection, 'id' | 'name' | 'sort_order'> & Partial<PublicPortfolioSection>
  projects: (Pick<PortfolioProject, 'id' | 'title' | 'thumbnail_url'> & Partial<PortfolioProject>)[]
  allProjects?: (Pick<PortfolioProject, 'id' | 'title' | 'thumbnail_url'> & Partial<PortfolioProject>)[]
  wipLogs?: PortfolioWipLog[]
  creatorName: string
  isOwner?: boolean
  atlasMotion?: boolean
  showcase?: boolean
  onRename: () => void
  onDelete: () => void
  onAddVideoProject?: (sectionId: string) => void
  onEditText?: () => void
  onManage?: () => void
  onOpenProject?: (projectId: string) => void
  isOverlay?: boolean
  globalIsDragging?: boolean
}

function SectionContainer({
  section,
  projects,
  allProjects = [],
  wipLogs = [],
  creatorName,
  isOwner = false,
  atlasMotion = false,
  showcase = false,
  onRename,
  onDelete,
  onAddVideoProject,
  onEditText,
  onManage,
  onOpenProject,
  isOverlay = false,
  globalIsDragging = false
}: SectionContainerProps) {
  const pathname = usePathname()
  const sliderRef = useRef<HTMLDivElement>(null)
  const sectionRef = useRef<HTMLDivElement>(null)
  const [isVisible, setIsVisible] = useState(false)
  const [localShowTitle, setShowTitle] = useState(section.show_title !== false) // defaults to true
  const [localIsPublic, setIsPublic] = useState(section.is_visible !== false) // defaults to true
  // Atlas settings are owned by the structure editor; reflect its saved section immediately.
  const showTitle = atlasMotion || onManage ? section.show_title !== false : localShowTitle
  const isPublic = atlasMotion || onManage ? section.is_visible !== false : localIsPublic

  // 터치에서 스크롤 제스처가 pointerdown만으로 상태를 뒤집지 않도록 실행은 click, pointerdown은 dnd 차폐만
  const handleToggleTitle = async (e: React.SyntheticEvent) => {
    e.stopPropagation()
    const newShowTitle = !showTitle
    setShowTitle(newShowTitle)
    const res = await updateSectionTitleVisibilityAction(section.id, newShowTitle, creatorName)
    if (!res.success) {
      setShowTitle(!newShowTitle)
      handleSessionExpired(res)
    }
  }

  const handleToggleVisibility = async (e: React.SyntheticEvent) => {
    e.stopPropagation()
    const newVisibility = !isPublic
    setIsPublic(newVisibility)
    const res = await updateSectionVisibilityAction(section.id, newVisibility, creatorName)
    if (!res.success) {
      setIsPublic(!newVisibility)
      handleSessionExpired(res)
    }
  }

  const [isAnimDropdownOpen, setIsAnimDropdownOpen] = useState(false)
  const [localAnimType, setAnimType] = useState(section.animation_type || 'fade-up')
  const animType = onManage ? section.animation_type || 'fade-up' : localAnimType
  // 드롭다운 프리뷰 — hover 중인 옵션(없으면 현재 선택값)을 1.6s 간격으로 반복 재생
  const [hoveredAnim, setHoveredAnim] = useState<string | null>(null)
  const [previewReplayKey, setPreviewReplayKey] = useState(0)
  const changeAnimDropdown = (open: boolean) => {
    setIsAnimDropdownOpen(open)
    if (!open) setHoveredAnim(null)
  }
  useEffect(() => {
    if (!isAnimDropdownOpen) return
    const iv = setInterval(() => setPreviewReplayKey(k => k + 1), 1600)
    return () => clearInterval(iv)
  }, [isAnimDropdownOpen])
  const handleAnimationChange = async (newType: string) => {
    const prevType = animType
    setAnimType(newType)
    const res = await updateSectionAnimationAction(section.id, newType, creatorName)
    if (!res.success) {
      setAnimType(prevType)
      handleSessionExpired(res)
    }
  }

  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id: section.id,
    data: {
      type: 'Section',
      section,
    },
  })

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: section.id,
    disabled: !isOwner,
    data: {
      type: 'Section',
      section,
    },
  })

  useEffect(() => {
    if (isDragging || !sectionRef.current) return

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) {
          setIsVisible(entry.isIntersecting)
        }
      },
      {
        threshold: 0,
        rootMargin: '-15% 0px -15% 0px' // Trigger slightly inside the viewport
      }
    )

    observer.observe(sectionRef.current)

    return () => observer.disconnect()
  }, [isDragging])

  const scrollLeft = () => {
    if (sliderRef.current) {
      const scrollAmount = sliderRef.current.clientWidth * 0.8
      sliderRef.current.scrollBy({ left: -scrollAmount, behavior: 'smooth' })
    }
  }

  const scrollRight = () => {
    if (sliderRef.current) {
      const scrollAmount = sliderRef.current.clientWidth * 0.8
      sliderRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' })
    }
  }

  const style = {
    transform: CSS.Transform.toString(transform) || 'translate3d(0,0,0)',
    transition,
    opacity: isDragging && !isOverlay ? 0.35 : 1,
    border: isDragging && !isOverlay ? '3px dashed rgba(59,130,246,0.6)' : undefined,
    backgroundColor: isDragging && !isOverlay ? 'rgba(59,130,246,0.03)' : undefined,
    padding: isDragging && !isOverlay ? '1.5rem' : undefined,
    willChange: 'transform' as const,
  }

  const sectionType = section.section_type || 'image_grid'
  const hasContent = ['image_grid', 'video_slider'].includes(sectionType) ? projects.length > 0
    : sectionType === 'text' ? !!section.content?.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, '').trim() || /<(?:img|video|iframe)\b/i.test(section.content || '')
    : sectionType === 'wip_timeline' ? !!wipLogs?.length : true

  // 드롭다운 프리뷰와 동일 소스(getSectionAnimClasses) — 매핑을 두 벌 유지하지 않는다
  const { hiddenClass, visibleClass } = getSectionAnimClasses(animType)

  const projectIds = useMemo(() => projects.map(p => p.id), [projects])

  // 섹션 타입 → 컨트롤 바 모노 라벨 (props로 이미 내려오는 section.section_type만 사용)
  const getSectionTypeLabel = (type: string) => {
    switch (type) {
      case 'image_grid': return '이미지 그리드'
      case 'video_slider': return '영상 슬라이더'
      case 'text': return '텍스트'
      case 'wip_timeline': return '타임라인'
      default: return type
    }
  }

  const getAnimLabel = (type: string) => {
    switch(type) {
      case 'fade-up': return '위로 등장'
      case 'fade-in': return '제자리 등장'
      case 'zoom-in': return '팝업 확대'
      case 'slide-right': return '왼쪽에서 밀기'
      case 'slide-left': return '오른쪽에서 밀기'
      case 'slide-up': return '아래에서 밀기'
      case 'slide-down': return '위에서 내려오기'
      case 'blur-in': return '흐림에서 선명'
      case 'pop': return '팡 터지기'
      case 'rotate-in': return '회전하며 등장'
      default: return '위로 등장'
    }
  }

  // 섹션 간 세로 리듬은 아래 mb 하나가 정본이다(부모의 space-y 는 0).
  // 예전엔 mb-24(96px) + 부모 space-y-16(64px) 이 겹쳐 마진 상쇄로 96px 이 나왔고,
  // space-y 쪽은 조용히 죽은 값이었다 — 간격을 줄이려면 여기만 만지면 된다.
  return (
    <div id={`section-${section.id}`} ref={isOverlay ? undefined : setNodeRef} data-at-section-id={atlasMotion ? section.id : undefined} data-at-section-name={atlasMotion ? section.name : undefined} data-at-section-type={atlasMotion ? sectionType : undefined} data-at-section-public={atlasMotion ? String(isPublic) : undefined} data-at-content-present={atlasMotion ? String(hasContent) : undefined} style={{ ...style, borderRadius: 'var(--section-corner-radius, 0px)' }} className={`w-full mb-12 md:mb-16 scroll-mt-32 overflow-hidden ${!isPublic && isOwner && !isOverlay ? 'opacity-50 ring-2 ring-dashed ring-neutral-300 p-4 bg-neutral-50' : ''}`}>
      {/* 비공개 상시 배지 — 호버 없이도 상태가 보이도록 (등장 애니메이션 래퍼 밖이라 항상 표시) */}
      {!isPublic && isOwner && !isOverlay && (
        <div className="w-full px-2 mb-4">
          <span className="bg-amber-100 text-amber-800 text-[10px] font-bold px-2.5 py-1 rounded-full inline-flex items-center gap-1">
            <Lock size={10} />
            비공개 — 방문자에게 보이지 않음
          </span>
        </div>
      )}
      <div ref={sectionRef} className="w-full">
        <div
          data-at-surface={atlasMotion ? '' : undefined}
          data-sc-section-type={showcase ? sectionType : undefined}
          className={`w-full transform-gpu ${atlasMotion || showcase ? '' : `transition-all duration-1000 ease-out will-change-[transform,opacity] ${globalIsDragging || isVisible ? visibleClass : hiddenClass} ${globalIsDragging ? '!duration-0' : ''}`}`}
        >
          {/* Section Header */}
          {/* 제목이 큰 글씨(최대 5xl)라 mb-8 로는 콘텐츠에 붙어 보였다 — 화면이 커질수록 더 띄운다 */}
          <div data-at-wip-header={atlasMotion && sectionType === 'wip_timeline' ? (isOwner ? 'owner' : 'visitor') : undefined} className={`flex items-center justify-between mb-10 lg:mb-12 2xl:mb-14 group/header w-full px-2 ${onManage ? 'at-section-header flex-wrap gap-3' : ''}`}>
            <div className="flex items-center gap-3 relative">
              {isOwner && !isOverlay && (
                /* Tooltip은 display:contents 래퍼 + hover 이벤트만이라 dnd listeners와 충돌하지 않는다.
                   드래그 중에는 disabled — 다른 섹션 그립 위를 지날 때 245px 가이드가 드롭 영역을 가리는 것 방지 */
                <Tooltip text="드래그해서 섹션 순서 변경" visualContent={<SectionDragGuide />} position="bottom" disabled={globalIsDragging}>
                  <div
                    {...attributes}
                    {...listeners}
                    className="cursor-grab active:cursor-grabbing p-2 -ml-2 text-neutral-300 hover:text-neutral-900 transition-colors bg-transparent hover:bg-neutral-100 rounded-md touch-none select-none"
                  >
                    <GripHorizontal size={20} />
                  </div>
                </Tooltip>
              )}

              {((!showTitle && !isOwner) || ((atlasMotion || showcase) && sectionType === 'wip_timeline')) ? null : (
                <h2 className={`text-3xl lg:text-4xl 2xl:text-5xl font-black text-neutral-900 tracking-tight transition-opacity ${!showTitle ? 'opacity-30 line-through' : ''}`}>
                  {/* 크리에이터 테마 블록 틱 — 픽셀 그래머의 사각 블록을 테마 진한색으로 */}
                  <span
                    aria-hidden
                    className="inline-block w-2.5 h-2.5 lg:w-3 lg:h-3 mr-3 lg:mr-4"
                    style={{ backgroundColor: 'var(--bc-theme-strong, #1E2022)' }}
                  />
                  {section.name}
                </h2>
              )}

              {/* Management Bar (Animate UI Style) — 터치 기기엔 호버가 없으므로 상시 노출 (ProjectCard 패턴) */}
              {isOwner && !onManage && (
                <div className="flex gap-1 opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100 [@media(hover:none)]:opacity-100 transition-all duration-300 ease-out translate-y-1 group-hover/header:translate-y-0 group-focus-within/header:translate-y-0 [@media(hover:none)]:translate-y-0 ml-4 z-20 relative bg-white/80 border border-neutral-200/60 shadow-sm backdrop-blur-xl rounded-full p-1 items-center">

                  {/* 섹션 타입 모노 라벨 — 컨트롤 바에서 섹션 종류를 즉시 식별, 이미지 그리드는 [SIZE:WxH] 가이드 동봉 */}
                  {sectionType === 'image_grid' ? (
                    <Tooltip text="[SIZE:WxH] 카드 크기" visualContent={<CardSizeGuide />} position="bottom">
                      <span className="hidden md:inline px-2 text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 select-none whitespace-nowrap">
                        {getSectionTypeLabel(sectionType)}
                      </span>
                    </Tooltip>
                  ) : (
                    <span className="hidden md:inline px-2 text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 select-none whitespace-nowrap">
                      {getSectionTypeLabel(sectionType)}
                    </span>
                  )}
                  <div className="hidden md:block w-px h-4 bg-neutral-200 mx-1" />

                  <Tooltip text="제목 표시 여부 토글" visualContent={<TitleVisibilityGuide />} position="bottom">
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleToggleTitle}
                      className={`p-2 rounded-full transition-all flex items-center justify-center ${showTitle ? 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900' : 'bg-neutral-800 text-white shadow-md'}`}
                    >
                      {showTitle ? <Eye size={16} /> : <EyeOff size={16} />}
                    </button>
                  </Tooltip>

                  <Tooltip text="섹션 공개/비공개 토글" visualContent={<SectionVisibilityGuide />} position="bottom">
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleToggleVisibility}
                      className={`p-2 rounded-full transition-all flex items-center justify-center ${isPublic ? 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900' : 'bg-amber-100 text-amber-700 shadow-sm'}`}
                    >
                      {isPublic ? <Globe size={16} /> : <Lock size={16} />}
                    </button>
                  </Tooltip>

                  <div className="w-px h-4 bg-neutral-200 mx-1" />

                  {/* pointerleave 자동 닫힘은 마우스 전용 — 터치는 탭 해제 시 pointerleave가 강제 발화되어 열자마자 닫힌다 */}
                  <div className="relative" onPointerLeave={(e) => { if (e.pointerType === 'mouse') changeAnimDropdown(false) }}>
                    <Tooltip text="등장 애니메이션 설정" visualContent={<SectionAnimationGuide />} position="bottom">
                      <button
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => changeAnimDropdown(!isAnimDropdownOpen)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-full transition-all hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900"
                      >
                        <Sparkles size={14} className="text-blue-500" />
                        <span>{getAnimLabel(animType)}</span>
                      </button>
                    </Tooltip>

                    {isAnimDropdownOpen && (
                      <div className="absolute top-full left-1/2 -translate-x-1/2 pt-2 z-50">
                        {/* 섹션 루트 overflow-hidden 클리핑 대비 — 프리뷰 패널로 커진 높이를 스크롤로 흡수 */}
                        <div data-lenis-prevent="true" className="w-44 max-h-[300px] overflow-y-auto overscroll-contain custom-scrollbar bg-white/95 backdrop-blur-xl border border-neutral-200/60 shadow-[0_8px_30px_rgb(0,0,0,0.08)] rounded-xl p-1.5 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-200">
                          {/* hover 옵션(없으면 현재 선택값)의 실제 등장 클래스를 재생 — key 리마운트로 반복 */}
                          <AnimPreviewStage
                            key={`${hoveredAnim ?? animType}-${previewReplayKey}`}
                            animType={hoveredAnim ?? animType}
                          />
                          {[
                            { value: 'fade-up', label: '🚀 위로 등장' },
                            { value: 'fade-in', label: '💨 제자리 등장' },
                            { value: 'zoom-in', label: '🔍 팝업 확대' },
                            { value: 'slide-right', label: '➡️ 왼쪽에서 밀기' },
                            { value: 'slide-left', label: '⬅️ 오른쪽에서 밀기' },
                            { value: 'slide-up', label: '⬆️ 아래에서 밀기' },
                            { value: 'slide-down', label: '⬇️ 위에서 내려오기' },
                            { value: 'blur-in', label: '🌫️ 흐림에서 선명' },
                            { value: 'pop', label: '✨ 팡 터지기' },
                            { value: 'rotate-in', label: '🔄 회전하며 등장' }
                          ].map((option) => (
                            <button
                              key={option.value}
                              onPointerEnter={() => setHoveredAnim(option.value)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={() => {
                                handleAnimationChange(option.value)
                                changeAnimDropdown(false)
                              }}
                              className={`px-3 py-2 text-xs font-medium text-left rounded-lg transition-all flex items-center justify-between ${animType === option.value ? 'bg-blue-50 text-blue-600 font-bold' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'}`}
                            >
                              {option.label}
                              {animType === option.value && <div className="w-1.5 h-1.5 rounded-full bg-blue-500" />}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="w-px h-4 bg-neutral-200 mx-1" />

                  <Tooltip text="이름 변경" visualContent={<SectionRenameGuide />} position="bottom">
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onRename()}
                      className="p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 rounded-full transition-all"
                    >
                      <Type size={16} />
                    </button>
                  </Tooltip>

                  <Tooltip text="섹션 삭제" visualContent={<SectionDeleteGuide />} position="bottom">
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onDelete()}
                      className="p-2 text-neutral-500 hover:bg-red-50 hover:text-red-500 rounded-full transition-all"
                    >
                      <Trash2 size={16} />
                    </button>
                  </Tooltip>
                </div>
              )}
            </div>
            {isOwner && onManage && !isOverlay && (
              <button
                type="button"
                data-at-edit-action
                aria-label={`${section.name} 섹션 설정`}
                onPointerDown={event => event.stopPropagation()}
                onClick={onManage}
                className="at-section-manage"
              >
                섹션 설정
              </button>
            )}
          </div>

          {showcase && isOwner && !isOverlay && sectionType === 'image_grid' && (
            <div className="sc-section-add">
              <span>{projects.length ? `${projects.length}개의 게시글` : '아직 게시글이 없습니다. 첫 작품을 소개해보세요.'}</span>
              <Link href={showcaseEditorHref(pathname, creatorName, section.id)} aria-label={`${section.name}에 게시글 추가`}>
                이곳에 게시글 추가 <span aria-hidden="true">＋</span>
              </Link>
            </div>
          )}

          <div ref={setDroppableRef}>
            {/* Render Text Section (FAQ 아코디언 파서 전격 탑재) */}
            {sectionType === 'text' && (
              <div className={`relative group/textsection w-full ${showcase ? 'sc-text-essay' : 'px-4 lg:px-8'}`}>
                {showcase && <div className="sc-essay-margin" aria-hidden="true"><span>WORDS & PERSPECTIVE</span><span>IDEAS INTO FORM</span><i data-sc-rule /></div>}
                <div
                  className={`w-full py-8 lg:py-12 prose prose-lg md:prose-xl prose-neutral prose-img:rounded-none prose-img:shadow-sm prose-a:text-blue-600 prose-a:font-bold hover:prose-a:text-blue-800 mx-auto text-neutral-800 break-words [word-break:break-word] [&_p]:break-words ${section.content_width ? '' : 'max-w-7xl'} ${showcase ? 'sc-text-body' : ''}`}
                  style={section.content_width ? { maxWidth: `${section.content_width}px` } : undefined}
                >
                  <ParsedTextContent content={section.content || '<p>내용이 없습니다.</p>'} />
                </div>
                {isOwner && onEditText && (
                  <button
                    onPointerDown={(e) => { e.stopPropagation(); if (!onManage) onEditText(); }}
                    onClick={onManage ? onEditText : undefined}
                    data-at-edit-action={onManage ? true : undefined}
                    className="absolute top-4 right-4 lg:right-12 bg-white border border-neutral-200 text-neutral-600 px-4 py-2 text-sm font-bold rounded-md shadow-sm opacity-0 group-hover/textsection:opacity-100 focus-visible:opacity-100 transition-all duration-200 hover:bg-neutral-50 hover:border-black hover:text-neutral-900 z-10"
                  >
                    본문 수정
                  </button>
                )}
              </div>
            )}

            {/* Render Video Slider (Carousel) */}
            {sectionType === 'video_slider' && (
              <div className="w-full relative group/slider">
                <div
                  ref={sliderRef}
                  className="flex overflow-x-auto gap-6 pb-6 snap-x snap-mandatory scrollbar-none relative w-full"
                  style={{
                    scrollBehavior: 'smooth',
                    scrollbarWidth: 'none',
                    msOverflowStyle: 'none',
                    paddingLeft: 'max(2rem, calc(50% - 600px))',
                    paddingRight: 'max(2rem, calc(50% - 600px))'
                  }}
                >
                  <SortableContext items={projectIds} strategy={rectSortingStrategy}>
                    {projects.map((project, projectIndex) => (
                      <div key={project.id} className="snap-center shrink-0 w-[85vw] md:w-[75vw] xl:w-[65vw] max-w-[1200px]">
                        <ProjectCard project={project} creatorName={creatorName} isOwner={isOwner} onOpenProject={onOpenProject} globalIsDragging={globalIsDragging} index={projectIndex} />
                      </div>
                    ))}
                  </SortableContext>

                  {/* Add Video Button Card */}
                  {isOwner && (
                    <div className="snap-center shrink-0 w-[85vw] md:w-[75vw] xl:w-[65vw] max-w-[1200px]">
                      <button
                        onPointerDown={(e) => { e.stopPropagation(); if (onAddVideoProject) onAddVideoProject(section.id); }}
                        className="block group w-full h-full min-h-[300px] border-2 border-dashed border-neutral-300 rounded-sm flex flex-col items-center justify-center bg-neutral-50 hover:bg-neutral-100 transition-colors cursor-pointer text-center p-6"
                      >
                        <div className="w-14 h-14 bg-red-100 text-red-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform shadow-sm">
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="5 3 19 12 5 21 5 3"></polygon>
                          </svg>
                        </div>
                        <h3 className="text-neutral-800 font-bold text-lg mb-1">비디오 링크 업로드</h3>
                        <p className="text-neutral-400 text-xs font-medium">유튜브 영상을 슬라이더에 추가하세요</p>
                      </button>
                    </div>
                  )}
                </div>

                {/* Slider Navigation Buttons */}
                <button
                  onClick={scrollLeft}
                  title="이전 영상"
                  aria-label="이전 영상으로 스크롤"
                  className="absolute left-4 sm:left-12 top-1/2 -translate-y-1/2 z-10 bg-white/90 hover:bg-white text-black p-3 rounded-full shadow-lg opacity-60 hover:opacity-100 transition-opacity"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6"></polyline>
                  </svg>
                </button>
                <button
                  onClick={scrollRight}
                  title="다음 영상"
                  aria-label="다음 영상으로 스크롤"
                  className="absolute right-4 sm:right-12 top-1/2 -translate-y-1/2 z-10 bg-white/90 hover:bg-white text-black p-3 rounded-full shadow-lg opacity-60 hover:opacity-100 transition-opacity"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                </button>
              </div>
            )}

            {/* Render Default Image Grid (16:9 aspect-video 정비율 카드 가변화) */}
            {sectionType === 'image_grid' && (
              <div id={`grid-wrapper-${section.id}`} className={`w-full${showcase ? ' sc-thread-host' : ''}`} style={{ containerType: 'inline-size' }}>
                {showcase && <ShowcaseGalleryThread />}
                {/* 뷰포트 오차와 100% 높이 붕괴를 완전 소멸시키는 기적의 CSS Container Queries 기반 16:9 픽셀 수식 */}
                <style>{`
                  #grid-${section.id} {
                    --col-width: 100cqw;
                    grid-auto-rows: calc(var(--col-width) * 9 / 16);
                  }
                  @media (min-width: 640px) {
                    #grid-${section.id} {
                      --col-width: calc((100cqw - var(--grid-gap, 24px)) / 2);
                      grid-auto-rows: calc(var(--col-width) * 9 / 16);
                    }
                  }
                  @media (min-width: 1024px) {
                    #grid-${section.id} {
                      --col-width: calc((100cqw - 2 * var(--grid-gap, 24px)) / 3);
                      grid-auto-rows: calc(var(--col-width) * 9 / 16);
                    }
                  }
                `}</style>

                <div id={`grid-${section.id}`} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3" style={{ gridAutoFlow: 'dense', gap: 'var(--grid-gap, 24px)' }}>
                  <SortableContext items={projectIds} strategy={rectSortingStrategy}>
                    {projects.map((project, projectIndex) => {
                      const { colSpanClass, rowSpanClass } = parseProjectTitleAndSize(project.title)
                      return (
                        <div
                          key={project.id}
                          className={`${colSpanClass} ${rowSpanClass} w-full h-full transition-all duration-500`}
                          style={{ borderRadius: 'var(--card-corner-radius, 0px)' }}
                        >
                          <ProjectCard project={project} creatorName={creatorName} isOwner={isOwner} onOpenProject={onOpenProject} globalIsDragging={globalIsDragging} isGridItem={true} index={projectIndex} />
                        </div>
                      )
                    })}
                  </SortableContext>

                  {/* Create Project Button Card for Image Grid (100% 16:9 높이 보장) */}
                  {isOwner && (
                    <Link 
                      href={showcase ? showcaseEditorHref(pathname, creatorName, section.id) : `/editor?section_id=${section.id}`} 
                      className="block group break-inside-avoid w-full"
                      style={{ height: 'calc(var(--col-width, 100cqw) * 9 / 16)' }}
                    >
                      <div 
                        className="w-full h-full border border-dashed border-neutral-300 dark:border-neutral-800 flex flex-col items-center justify-center bg-neutral-50 hover:bg-neutral-100 transition-colors cursor-pointer text-center p-6"
                        style={{ borderRadius: 'var(--card-corner-radius, 0px)' }}
                      >
                        <div className="w-14 h-14 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform shadow-sm">
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>
                          </svg>
                        </div>
                        <h3 className="text-neutral-800 font-bold text-lg mb-1">{showcase ? '게시글 추가' : '새 프로젝트 생성'}</h3>
                        <p className="text-neutral-400 text-xs font-medium">새로운 캔버스를 열고 작품을 업로드하세요</p>
                      </div>
                    </Link>
                  )}
                </div>
              </div>
            )}

            {/* Render WIP Timeline Section */}
            {sectionType === 'wip_timeline' && (
              <div className="w-full">
                <WipTimelineSection
                  variant={atlasMotion ? 'atlas' : 'default'}
                  showcase={showcase}
                  section={section}
                  wipLogs={wipLogs}
                  projects={allProjects}
                  isOwner={isOwner}
                  creatorName={creatorName}
                  onOpenProject={onOpenProject}
                />
              </div>
            )}

            {/* Drop Zone overlay logic for Image Grid / Video Slider is handled by container automatically if they are valid drop targets */}
            {isOver && sectionType !== 'text' && (
              <div className="absolute inset-0 z-0 bg-blue-50/50 rounded-2xl border-2 border-dashed border-blue-400 pointer-events-none transition-all" />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default React.memo(SectionContainer)
