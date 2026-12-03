// 마크 서버 레지스트리 — 멀티서버(Velocity 프록시 뒤 main/project 백엔드)의 단일 정의처.
//  - main: 기존 BLOCKCANVAS 본서버(BlockCanvasLink, 기본 localhost:25580)
//  - project: 프로젝트 서버(BlockCanvasLink project 모드, 기본 미설정 = 비활성)
// 의존성 없는 순수 모듈로 유지한다(presence ↔ minecraft 순환 import 방지).

export type McServerId = "main" | "project";

export const MC_SERVER_IDS: readonly McServerId[] = ["main", "project"] as const;

/** 채팅 릴레이/안내 문구에 쓰는 서버 한글 라벨. 플러그인은 웹이 보낸 라벨을 그대로 렌더한다. */
export const MC_SERVER_LABELS: Record<McServerId, string> = {
  main: "메인",
  project: "프로젝트",
};

/**
 * 서버별 플러그인 HTTP API 주소. project 는 MINECRAFT_PROJECT_API_URL 미설정 시 null —
 * 모든 팬아웃/라우팅이 자동으로 main 단일 서버 동작으로 degrade 된다(프로젝트 서버 도입 전과 동일).
 */
export function mcServerUrl(id: McServerId): string | null {
  if (id === "main") return process.env.MINECRAFT_API_URL || "http://localhost:25580";
  return process.env.MINECRAFT_PROJECT_API_URL || null;
}

/** 현재 활성(주소가 설정된) 서버 id 목록 — 팬아웃 대상. */
export function activeMcServerIds(): McServerId[] {
  return MC_SERVER_IDS.filter((id) => mcServerUrl(id) !== null);
}

export function isKnownMcServerId(v: unknown): v is McServerId {
  return v === "main" || v === "project";
}
