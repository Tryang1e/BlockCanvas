// 인게임 다이얼로그 UI 팩(화면용 그림·폰트)의 파일 이름 규칙.
//
// 팩은 내용의 SHA-1 로 이름을 붙인다(`<sha1 40자>.zip`). 플러그인(BlockCanvasLink)이 자기 jar 에 든 팩을 켜질 때
// `plugins/BlockCanvasLink/ui-pack/` 에 그 이름으로 내놓고, 클라이언트에는 같은 해시가 들어간 주소를 보낸다.
// 이름이 곧 내용이라 주소 하나가 가리키는 바이트는 영원히 같다 → 응답을 무기한 캐시해도 되고,
// 플러그인을 새 팩으로 바꾸는 동안에도 옛 주소·새 주소가 각자 맞는 파일을 가리킨다(배포 순서에 민감하지 않다).

const UI_PACK_FILE = /^[0-9a-f]{40}\.zip$/;

/**
 * 요청 경로의 마지막 조각이 UI 팩 파일 이름이면 그대로, 아니면 null.
 * 이 값은 디스크 경로에 그대로 붙는다 — 소문자 16진수 40자 + ".zip" 말고는 어떤 것도 통과시키지 않는다.
 */
export function uiPackFileName(segment: unknown): string | null {
  return typeof segment === "string" && UI_PACK_FILE.test(segment) ? segment : null;
}
