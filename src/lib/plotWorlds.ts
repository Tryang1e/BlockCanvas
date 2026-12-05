// 플롯월드 표기/정렬 공용 헬퍼 — 대시보드(PlotsView/사이드바)와 Dynmap 컨텍스트 메뉴가 공유.
// 서버 월드 구성: plotworld(기본) + plot_300/plot_500/plot_1000(크기별 분양).

/** 플롯월드 폴더명 → 표시 이름 (Dynmap 사이드탭·그룹 헤더와 동일 문법). */
export function plotWorldTitle(world: string): string {
  if (world === "plotworld") return "기본 플롯";
  const m = /^plot_(\d+)$/.exec(world);
  if (m) return `${m[1]}×${m[1]} 플롯`;
  return world;
}

/** 플롯월드 정렬 순서 — 기본(plotworld) 먼저, 그 뒤 크기 오름차순(plot_300 → plot_1000), 그 외 마지막. */
export function plotWorldOrder(world: string): number {
  if (world === "plotworld") return 0;
  const m = /^plot_(\d+)$/.exec(world);
  return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
}
