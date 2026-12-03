import React from 'react'

export default function MovingGrid() {
  return (
    <div className="fixed inset-0 overflow-hidden pointer-events-none z-[-1] ">
      <style>{`
        @keyframes scrollGrid {
          0% {
            transform: translate(0, 0);
          }
          100% {
            transform: translate(-40px, -40px);
          }
        }
        .grid-bg {
          position: absolute;
          width: calc(100% + 80px);
          height: calc(100% + 80px);
          top: 0;
          left: 0;
          background-size: 40px 40px;
          background-image: linear-gradient(to right, rgba(120, 120, 120, 0.12) 1px, transparent 1px),
                            linear-gradient(to bottom, rgba(120, 120, 120, 0.12) 1px, transparent 1px);
          animation: scrollGrid 3s linear infinite;
        }
      `}</style>
      
      <div className="grid-bg" />
      {/* 테마 무관 엣지 페이드 — 예전 #111111 다크 얼룩 제거(라이트 배경에서 검은 뭉침 방지) */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_60%,rgba(120,120,120,0.06)_100%)]" />
    </div>
  )
}
