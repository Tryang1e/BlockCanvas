// Discord 가입·로그인 공용 순수 헬퍼 — import 없음(노드 테스트 러너가 직접 불러 쓴다).
// 가입 대기 신원은 DB 에 두지 않고, 이 모듈이 만든 문자열을 signSession 으로 서명해 짧은 쿠키에 담는다.

/** 가입 마무리 전까지 Discord 신원을 담는 쿠키(auth 호스트 전용, httpOnly). */
export const DISCORD_SIGNUP_COOKIE = "dc_signup";
export const DISCORD_SIGNUP_TTL_MS = 15 * 60 * 1000;
/** Discord OAuth 가 끝난 뒤 돌아갈 곳(hub/dashboard). */
export const DISCORD_RETURN_COOKIE = "dc_oauth_return";
/** Discord 로그인 후 2단계 인증 코드를 기다리는 임시 토큰 쿠키(.craftopia.work 공유 — /login 에서 읽는다). */
export const PENDING_2FA_COOKIE = "pending_2fa";
export const PENDING_2FA_TTL_MS = 5 * 60 * 1000;

export interface PendingDiscordSignup {
  id: string;
  username: string;
  globalName: string | null;
  inGuild: boolean;
}

// signSession 은 이름을 소문자로 바꾼다 → 접두사·hex 모두 소문자라 서명 전후 값이 같다.
const PREFIX = "dcsignup:";
const MAX_HEX = 2000;
const MAX_NAME = 64;
const DISCORD_ID_RE = /^\d{15,22}$/;

/** 앞에서부터 UTF-16 길이 max 까지 — 이모지(서로게이트 쌍)를 반으로 자르지 않는다. */
function clampName(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/**
 * 가입 대기 신원 → 쿠키에 담을 문자열. decode 가 받아들이는 값만 만든다: 이름은 64자로 줄이고(빈 표시 이름은 null),
 * 되살릴 수 없는 신원(이상한 id·빈 아이디)은 오류를 낸다 — 조용히 못 읽는 쿠키를 주면 허브에 아무 일도 안 일어난다.
 */
export function encodePendingDiscordSignup(p: PendingDiscordSignup): string {
  const username = clampName(p.username, MAX_NAME);
  const globalName = p.globalName ? clampName(p.globalName, MAX_NAME) : null;
  if (!DISCORD_ID_RE.test(p.id) || !username) throw new Error("invalid Discord identity for signup");
  const json = JSON.stringify({ id: p.id, username, globalName: globalName || null, inGuild: p.inGuild });
  return PREFIX + Buffer.from(json, "utf8").toString("hex");
}

export function decodePendingDiscordSignup(name: string | null | undefined): PendingDiscordSignup | null {
  if (!name || !name.startsWith(PREFIX)) return null;
  const hex = name.slice(PREFIX.length);
  if (!hex || hex.length > MAX_HEX || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(hex, "hex").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.id !== "string" || !DISCORD_ID_RE.test(v.id)) return null;
  if (typeof v.username !== "string" || v.username.length < 1 || v.username.length > MAX_NAME) return null;
  if (v.globalName !== null && (typeof v.globalName !== "string" || v.globalName.length > MAX_NAME)) return null;
  if (typeof v.inGuild !== "boolean") return null;
  return { id: v.id, username: v.username, globalName: v.globalName as string | null, inGuild: v.inGuild };
}

/** 가입 마무리 화면의 닉네임 기본값 — Discord 표시 이름(2자 이상) 우선, 없으면 Discord 아이디. 최대 20자. */
export function suggestDiscordNickname(p: { username: string; globalName: string | null }): string {
  const display = (p.globalName || "").trim();
  const base = display.length >= 2 ? display : p.username.trim();
  return Array.from(base).slice(0, 20).join("");
}

export type DiscordLoginDecision = "ok" | "needs_2fa" | "staff_needs_2fa";

/**
 * Discord 로그인 판정. 2단계 인증을 켠 계정은 항상 코드 확인을 거치고,
 * 관리자·매니저는 2단계 인증이 켜져 있을 때만 Discord 로그인을 허용한다(관리자 페이지 보호).
 */
export function discordLoginDecision(p: { isStaff: boolean; twoFactorEnabled: boolean }): DiscordLoginDecision {
  if (p.twoFactorEnabled) return "needs_2fa";
  if (p.isStaff) return "staff_needs_2fa";
  return "ok";
}

/**
 * 비밀번호가 없는(Discord 로 가입한) 계정의 탈퇴 확인 — 비밀번호 대신 아이디(@핸들)를 직접 입력하게 한다.
 * 앞의 @·대소문자·앞뒤 공백은 무시. 빈 입력·빈 아이디는 항상 거절.
 */
export function confirmsHandle(input: string, creatorName: string): boolean {
  const typed = input.trim().replace(/^@/, "").trim().toLowerCase();
  const handle = creatorName.trim().toLowerCase();
  return typed.length > 0 && handle.length > 0 && typed === handle;
}

export type AuthReturn = "hub" | "dashboard";

export function parseAuthReturn(v: string | null | undefined): AuthReturn {
  return v === "dashboard" ? "dashboard" : "hub";
}

/**
 * "Discord로 로그인/가입" 버튼이 보낼 주소. Discord 에 등록된 콜백은 auth 호스트 하나뿐이라
 * 메인·크리에이터 도메인에서도 항상 auth.<base> 에서 시작한다. localhost 는 같은 호스트(/auth 경로 체계).
 */
export function discordStartUrl(loc: { protocol: string; host: string }, ret: AuthReturn): string {
  const path = `/api/auth/discord/start?return=${ret}`;
  const hostname = loc.host.split(":")[0].toLowerCase();
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost")) return path;
  const base = hostname.split(".").slice(-2).join(".");
  return `${loc.protocol}//auth.${base}${path}`;
}
