"use client";

import { useEffect, useRef } from "react";

/**
 * 탭 포커스/가시성 복귀 시 조용한 재검증 — 마크 창 ↔ 웹 탭 알트탭 루프에서
 * 인게임 변경(초대·양도·구매·잔액)이 열린 탭에 자동 반영되게 한다.
 * revalidate 는 스켈레톤 없이 도착분만 교체하는 로더여야 한다(최초 로드 이후 loading 을 다시 켜지 않는 기존 load()들이 그 조건을 만족).
 * 과호출 방지: 마지막 실행 후 intervalMs(기본 30초) 안에는 다시 부르지 않는다.
 */
export function useRevalidateOnFocus(revalidate: () => void | Promise<unknown>, intervalMs = 30_000) {
  const lastRef = useRef(0);
  useEffect(() => {
    lastRef.current = Date.now(); // 마운트 직후는 방금 로드됨 — 첫 스로틀 기준점
    const maybe = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastRef.current < intervalMs) return;
      lastRef.current = now;
      void revalidate();
    };
    window.addEventListener("focus", maybe);
    document.addEventListener("visibilitychange", maybe);
    return () => {
      window.removeEventListener("focus", maybe);
      document.removeEventListener("visibilitychange", maybe);
    };
  }, [revalidate, intervalMs]);
}
