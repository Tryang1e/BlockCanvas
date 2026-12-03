"use client";

import { useEffect } from "react";
import { recoverFromDeploySkew } from "@/lib/deploySkew";

/**
 * 배포 스큐 전역 그물망 — 루트 레이아웃에 상주하며 **아무도 잡지 않은** 서버 액션 실패를 받아
 * 새로고침으로 자가복구한다(자세한 배경은 src/lib/deploySkew.ts).
 *
 * ⚠ try/catch 로 삼켜지는 호출부(대시보드의 조용한 재검증 등)는 여기까지 오지 않는다 —
 *   그런 곳은 catch 안에서 recoverFromDeploySkew(err) 를 직접 불러야 한다.
 */
export default function DeploySkewGuard() {
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      if (recoverFromDeploySkew(e.reason)) e.preventDefault();
    };
    const onError = (e: ErrorEvent) => {
      recoverFromDeploySkew(e.error);
    };
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
    };
  }, []);
  return null;
}
