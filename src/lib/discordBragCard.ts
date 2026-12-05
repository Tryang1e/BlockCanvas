import sharp from "sharp";
import { roleLabel } from "@/lib/roles";
import { ensureCardFonts, FONT_MC } from "./cardFonts";
import { fetchPlayerFace } from "./discordInfoCard";
import { kstDayKey } from "./questCatalog";

/**
 * Discord `/자랑` 과시 카드 — 사이트 룩으로 렌더한 단일 PNG.
 *
 * `/내정보`(discordInfoCard.ts)와 목적이 다르다:
 *   · /내정보 = 내 계정 현황 점검(플롯·월드·클라우드·코인). 본인만 보는 ephemeral.
 *   · /자랑   = 채널에 공개로 올리는 <b>성과</b>(연속 출석·누적 블록·접속 시간·받은 추천).
 *     보유 자산(코인·플롯·월드·블루프린트)은 일부러 싣지 않는다 — 자랑거리는 '얼마나 쌓았나'지 '얼마나 가졌나'가 아니고,
 *     공개 채널에 자산을 노출할 이유도 없다(사장님 확정 2026-09-02).
 *
 * 파이프라인은 /내정보 와 같다 — <b>SVG 문자열을 만들어 sharp(librsvg)로 굽는다</b>.
 * Discord 는 SVG 첨부를 인라인으로 렌더하지 않으므로(파일로만 보인다) PNG 래스터화가 필수다.
 *
 * ── 디자인: 건축 스튜디오의 '명판(nameplate)' ────────────────────────────────
 * 처음엔 흔한 대시보드 꼴이었다(주황 알약 배지·초록 체크박스·둥근 타일 4등분). 브랜드가 안 보이고
 * 어느 SaaS 템플릿에나 있는 화면이라, 사장님 지적을 받아 다시 짰다. 지금 규칙:
 *   ① <b>잉크 밴드</b> — 사이트 히어로(neutral-900 + CAD 그리드)를 상단 띠로. 첫인상을 브랜드가 가져간다.
 *   ② <b>숫자 하나만 압도적으로</b> — 연속 출석을 96px 로 세우고 나머지는 전부 낮춘다. 균등 분할은 위계가 없다.
 *   ③ <b>색은 잉크 + 시그니처 레드 딱 하나</b>. 주황 그라디언트·초록 체크는 버렸다.
 *   ④ <b>각진 기하</b> — 알약 대신 얇은 괘선과 눈금(제도판 어휘). 둥근 모서리는 카드 외곽에만.
 *
 * ⚠ 이모지를 쓰지 않는다. fontconfig 체인에 컬러 이모지 글리프가 없어 ▯ 로 깨진다(인게임 액션바에서 겪은 것과 같은 함정).
 */

export interface BragCardData {
  name: string; // 마인크래프트 IGN
  role: string;
  subTier?: "full" | "lite" | null;
  subDaysLeft?: number;
  streak: number; // 현재 연속 출석(일일 퀘스트 완주 연속)
  streakBest: number; // 역대 최고 연속
  weekDone: number; // 이번 주 완주 일수
  weekTarget: number; // 이번 주 목표(점검일 반영 후)
  weekDays: boolean[]; // 월~일 7칸 완주 여부
  blockTotal: number; // 누적 순설치 블록
  playtimeMinutes: number; // 누적 접속(분)
  reactionsReceived: number; // 내가 올린 글·작품이 받은 👍 총합(블루프린트 + 디코 포럼)
  daysSinceJoin: number; // 가입 후 경과일
}

// ── 캔버스/레이아웃 ──
const W = 820; // ⚠ 디스코드는 카드를 ~550px 로 줄여 보여준다 — 넓을수록 글자가 작아진다.
const H = 496; // 눈금 아래 요일 한 줄이 들어가면서 +22
const M = 6;
const R = 26; // 외곽만 둥글게(안쪽은 전부 각지게)
const CL = 48;
const CR = 772;
const CW = CR - CL; // 724

const BAND_H = 104; // 잉크 밴드

const AV_X = 48;
const AV_Y = 136;
const AV = 88;
// ⚠ 아바타는 거의 각지게 둔다 — 이 카드의 규칙이 "둥근 모서리는 외곽에만"이고,
//   마크 머리 자체가 블록이라 둥글릴수록 인게임 물성이 사라진다(rx=8 은 재디자인 이전 잔재였다).
const AV_R = 3;

const NAME_X = AV_X + AV + 20; // 156
const NAME_Y = 178;
const META_Y = 206;

const RULE1_Y = 262;
const STAT_NUM_Y = 322;
const STAT_LABEL_Y = 346;
const WEEK_LABEL_Y = 396;
const WEEK_BAR_Y = 408;
const WEEK_BAR_H = 7;
const FOOT_Y = 470;

// ── 팔레트: 잉크 + 크림 + 시그니처 레드 하나 ──
const C = {
  band: "#171717", // 사이트 히어로 잉크
  bandGrid: "#ffffff",
  cardBg: "#faf9f5", // 시그니처 크림 캔버스
  cardBorder: "#e4e2d8",
  grid: "#e4e2d8",
  ink: "#171717",
  muted: "#6b7280",
  faint: "#8a8a8a", // ⚠ 더 옅게 두면 축소 표시에서 사라진다
  rule: "#e4e2d8",
  seg: "#e4e2d8", // 미완주 눈금
  tileBg: "#ffffff",
  tileBorder: "#e4e2d8",
  accent: "#FF424D", // 딱 한 곳에만
};

const FONT_DISPLAY = "'Uni Sans','Segoe UI','Malgun Gothic',sans-serif"; // ⚠ CAPS 전용 — 숫자/영문 대문자에만
const FONT_BODY = "'Segoe UI','Malgun Gothic','Arial',sans-serif";
// 닉네임 자간(글자 크기 대비). 픽셀 폰트를 '널널하게' 하는 건 자간이지 장평이 아니다 —
// scaleX 로 폭을 늘리면 픽셀이 비정수배로 늘어나 획 두께가 들쭉날쭉해진다(대조 렌더로 확인).
const NAME_TRACK = 1 / 16;

const FONT_MONO = "'Consolas','Courier New',monospace";

function esc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 천단위 콤마(로케일/ICU 의존 없이 안전). */
function comma(n: number): string {
  return Math.trunc(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * 누적 접속(분) → 시간(숫자만). 단위는 라벨이 들고 있으므로 여기선 수치만 돌려준다.
 * ⚠ '일'로 환산하지 않는다 — 같은 카드의 '연속 N일'과 헷갈리고, 시간이 더 크게 읽힌다.
 */
export function playtimeHours(minutes: number): number {
  return Math.floor(Math.max(0, Math.trunc(minutes)) / 60);
}

/**
 * 폭에 맞게 글자 크기를 줄인다(넘치면 말줄임).
 * librsvg 에 텍스트 측정 API 가 없어 문자폭을 추정한다 — 한글·CJK 는 1em, 그 외는 약 0.56em.
 * 정확할 필요는 없고 '옆 요소를 침범하지 않을 만큼'이면 된다.
 * extraEmPerChar = 자간처럼 글자마다 더 붙는 폭(em 비율).
 */
function fitText(text: string, maxW: number, base: number, min: number, extraEmPerChar = 0): { text: string; size: number } {
  const wide = (ch: string) => /[ᄀ-ᇿ　-〿㄰-㆏가-힯一-鿿＀-￯]/.test(ch);
  const em = (s: string) => [...s].reduce((w, ch) => w + (wide(ch) ? 1 : 0.56) + extraEmPerChar, 0);
  const units = em(text);
  if (units <= 0) return { text, size: base };
  const size = Math.min(base, Math.floor(maxW / units));
  if (size >= base) return { text, size: base };
  if (size >= min) return { text, size };
  let out = text;
  while (out.length > 1 && em(out + "…") * min > maxW) out = out.slice(0, -1);
  return { text: out.length < text.length ? out + "…" : out, size: min };
}

function txt(
  x: number,
  y: number,
  size: number,
  fill: string,
  text: string,
  opts: { font?: string; weight?: number; anchor?: string; spacing?: number; opacity?: number } = {},
): string {
  const { font = FONT_BODY, weight = 400, anchor = "start", spacing, opacity } = opts;
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  const op = opacity != null ? ` opacity="${opacity}"` : "";
  return `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}${op}>${text}</text>`;
}

/**
 * 픽셀 폰트용 볼드 — 같은 글자를 오른쪽으로 몇 px 밀어 <b>한 번 더</b> 그린다.
 *
 * ⚠ `font-weight:700` 은 이 폰트들에 <b>아무 효과가 없다</b>(Minecraft/둥근모 모두 두께가 하나뿐이고,
 *   librsvg 가 합성 볼드를 만들지 않는다 — 400 과 픽셀 단위로 동일하게 렌더되는 것을 대조로 확인했다).
 * stroke 로 굵히면 사방으로 번져 모서리가 둥글어진다 → 가로로만 겹치는 이 방식이 픽셀 격자를 지킨다.
 * (마인크래프트가 실제로 볼드를 그리는 방식과 같다: 글리프를 1게임픽셀 밀어 덧그리기.)
 */
function pixelBold(x: number, y: number, size: number, fill: string, text: string): string {
  const off = Math.max(1, Math.round(size / 16));
  const one = (dx: number) =>
    `<text x="${x + dx}" y="${y}" font-family="${FONT_MC}" font-size="${size}" font-weight="400" fill="${fill}" letter-spacing="${size * NAME_TRACK}">${text}</text>`;
  return one(0) + one(off);
}

/** 제도판 어휘의 소형 라벨 — 모노스페이스 대문자 + 넓은 자간. 대괄호는 쓰지 않는다(조용하게). */
function mono(x: number, y: number, text: string, fill: string, anchor = "start", size = 12, opacity?: number): string {
  return txt(x, y, size, fill, esc(text), { font: FONT_MONO, weight: 700, spacing: 2.2, anchor, opacity });
}

/** 역할 라벨(영문 대문자). 알약 배지를 버리고 텍스트 + 세로 괘선으로만 구분한다. */
function roleTag(role: string): string {
  switch ((role || "").toLowerCase()) {
    case "official":
      return "OFFICIAL";
    case "admin":
    case "manager":
      return "ADMIN";
    case "creator":
      return "CREATOR";
    case "lite":
      return "LITE";
    default:
      return "MEMBER";
  }
}

/**
 * 스탯 한 칸 — 숫자를 먼저 크게, 한글 라벨을 아래에 작게. 상자도 아이콘도 없다.
 * suffix 는 tspan 으로 같은 text 안에 붙인다(폭을 추정해 따로 놓으면 겹치거나 벌어진다).
 */
function stat(x: number, value: string, suffix: string | undefined, label: string): string {
  const len = value.length;
  const size = len <= 4 ? 38 : len <= 6 ? 34 : len <= 8 ? 29 : 25;
  const suf = suffix
    ? `<tspan dx="4" font-family="${FONT_BODY}" font-size="${Math.round(size * 0.42)}" font-weight="700" fill="${C.faint}">${esc(suffix)}</tspan>`
    : "";
  return `<text x="${x}" y="${STAT_NUM_Y}" font-family="${FONT_DISPLAY}" font-size="${size}" font-weight="900" fill="${C.ink}">${esc(value)}${suf}</text>
  ${txt(x, STAT_LABEL_Y, 15.5, C.muted, esc(label), { weight: 600 })}`;
}

export function buildBragCardSvg(d: BragCardData): string {
  // ── 상단 잉크 밴드 ──
  // ⚠ 워드마크는 로고와 똑같이 <b>"BLOCK CANVAS"(띄어쓰기) + 타이트한 자간</b>이다.
  //   붙여 쓰거나(BLOCKCANVAS) 자간을 벌리면 로고가 아니라 그냥 굵은 제목으로 보인다(1차가 그랬다).
  //   서체는 Uni Sans — 패밀리명이 "Uni Sans"라 'Uni Sans Heavy' 로 지정하면 조용히 Arial Black 으로 폴백된다(실측 확인).
  const band = `<g clip-path="url(#cardClip)">
    <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${BAND_H}" fill="${C.band}"/>
    <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${BAND_H}" fill="url(#bandGrid)" opacity="0.055"/>
  </g>
  ${txt(CL, 64, 27, "#ffffff", "BLOCK CANVAS", { font: FONT_DISPLAY, weight: 900, spacing: 0.5 })}
  <rect x="${CL}" y="78" width="38" height="3" fill="${C.accent}"/>
  ${mono(CR, 62, "BUILDER RECORD", "#ffffff", "end", 11, 0.42)}`;

  // ── 이름 · 역할 ──
  // 이름은 우측 연속 숫자를 침범하면 안 된다 → 카드 절반까지로 폭 제한.
  // 이름만 <b>인게임 폰트</b>로 — 마크 닉이니까 마크 서체로 보여야 한다.
  //   FONT_MC = Minecraft(영문/숫자) → NeoDunggeunmo(한글 둥근모 픽셀) → 맑은 고딕. 글리프 단위로 자동 폴백된다
  //   (Minecraft.ttf 엔 한글이 없어서 한글 닉은 통째로 둥근모로 떨어진다).
  // ⚠ 굵게는 weight 로 못 한다(효과 없음) → pixelBold 로 덧그린다. 아래 헬퍼 주석 참고.
  const nameFit = fitText(d.name || "플레이어", CR - 195 - NAME_X, 32, 16, NAME_TRACK);
  // ⚠ 픽셀 폰트는 격자에 안 맞는 크기에서 획이 뭉갠다(36px 에서 실측 확인) → 8의 배수로 내림 스냅.
  //   내림이라 fitText 가 잡아둔 폭을 넘지 않는다.
  const nameSize = Math.max(16, Math.floor(nameFit.size / 8) * 8);
  const days = Math.max(0, Math.round(d.subDaysLeft ?? 0));
  const subText = d.subTier && days > 0 ? ` · ${d.subTier === "full" ? "구독" : "라이트"} D-${days}` : "";
  const joinText = d.daysSinceJoin > 0 ? ` · ${comma(d.daysSinceJoin)}일째 함께` : "";
  // 역할 태그 폭 = 글자수 × (모노 문자폭 + 자간). 구분 괘선·설명 위치가 여기서 나온다.
  const tag = roleTag(d.role);
  const TAG_SZ = 12;
  const tagW = tag.length * (TAG_SZ * 0.6 + 2.2);
  const identity = `${pixelBold(NAME_X, NAME_Y, nameSize, C.ink, esc(nameFit.text))}
  ${mono(NAME_X, META_Y, tag, C.ink, "start", TAG_SZ)}
  <line x1="${NAME_X + tagW + 12}" y1="${META_Y - 11}" x2="${NAME_X + tagW + 12}" y2="${META_Y + 3}" stroke="${C.rule}" stroke-width="1.5"/>
  ${txt(NAME_X + tagW + 24, META_Y, 15, C.muted, esc(roleLabel(d.role) + subText + joinText), { weight: 600 })}`;

  // ── 연속 출석 히어로 — 이 카드에서 유일하게 큰 것 ──
  const streakNum = comma(d.streak);
  const sSize = streakNum.length <= 2 ? 96 : streakNum.length <= 3 ? 80 : 62;
  // ⚠ 셋을 구분해야 한다 — 기록이 아예 없는 사람에게 "최고 기록 갱신 중"은 말이 안 된다(신규 유저에서 실제로 그랬다).
  const bestCap =
    d.streakBest > d.streak
      ? `최고 ${comma(d.streakBest)}일`
      : d.streak > 0
        ? "최고 기록 갱신 중"
        : "오늘부터 시작";
  const heroSub = `연속 출석 · ${bestCap}`;
  const hero = `${mono(CR, 148, "CONSECUTIVE DAYS", C.faint, "end")}
  <text x="${CR}" y="${222}" font-family="${FONT_DISPLAY}" font-size="${sSize}" font-weight="900" fill="${C.ink}" text-anchor="end">${streakNum}<tspan dx="5" font-family="${FONT_BODY}" font-size="22" font-weight="600" fill="${C.faint}">일</tspan></text>
  ${txt(CR, 246, 15, C.muted, esc(heroSub), { anchor: "end", weight: 600 })}`;

  // ── 스탯 3칸(연속은 히어로로 빠졌다) + 칸 사이 세로 괘선 ──
  // 한 시간도 못 채운 신규 유저에게 "0시간"은 아무것도 안 한 것처럼 보인다 → 그때만 분으로.
  const ptH = playtimeHours(d.playtimeMinutes);
  const playValue = ptH >= 1 ? comma(ptH) : comma(Math.max(0, Math.trunc(d.playtimeMinutes)));
  const playSuffix = ptH >= 1 ? "시간" : "분";
  const colW = CW / 3;
  const stats = `${stat(CL, comma(d.blockTotal), undefined, "누적 블록")}
  ${stat(CL + colW, playValue, playSuffix, "누적 접속")}
  ${stat(CL + 2 * colW, comma(d.reactionsReceived), undefined, "받은 반응")}`;
  const colRules = [1, 2]
    .map((i) => `<line x1="${CL + i * colW - 26}" y1="${STAT_NUM_Y - 30}" x2="${CL + i * colW - 26}" y2="${STAT_LABEL_Y + 6}" stroke="${C.rule}" stroke-width="1.5"/>`)
    .join("\n  ");

  // ── 이번 주 — 알약/체크가 아니라 7등분 눈금자 ──
  // ⚠ 눈금은 7칸(월~일)인데 오른쪽 수치는 "4 / 5일"이라 처음 보면 어긋나 보인다 — 둘이 다른 걸 세기 때문이다:
  //   눈금 = 요일 · 수치 = <b>주간 상자 목표</b>(7일 전부가 아니라 questWeeklyTargetDays 만 채우면 되고,
  //   점검일이 있으면 목표가 더 줄기까지 한다). 그래서 ① 라벨을 '주간 목표'로 바꿔 분모가 목표임을 밝히고
  //   ② 눈금 아래 요일을 달아 눈금이 달력이라는 걸 오해하지 않게 했다.
  const WD = ["월", "화", "수", "목", "금", "토", "일"];
  const segGap = 6;
  const segW = (CW - segGap * 6) / 7;
  const segs = d.weekDays
    .slice(0, 7)
    .map((done, i) => {
      const x = CL + i * (segW + segGap);
      return `<rect x="${x}" y="${WEEK_BAR_Y}" width="${segW}" height="${WEEK_BAR_H}" fill="${done ? C.ink : C.seg}"/>
  ${txt(x + segW / 2, WEEK_BAR_Y + WEEK_BAR_H + 18, 12.5, done ? C.muted : C.faint, WD[i], { anchor: "middle", weight: done ? 700 : 500 })}`;
    })
    .join("\n  ");
  const week = `${mono(CL, WEEK_LABEL_Y, "THIS WEEK", C.faint)}
  <text x="${CR}" y="${WEEK_LABEL_Y}" font-family="${FONT_BODY}" font-size="14" font-weight="600" fill="${C.muted}" text-anchor="end">주간 목표 <tspan font-size="19" font-weight="800" fill="${C.ink}">${comma(d.weekDone)} / ${comma(d.weekTarget)}일</tspan></text>
  ${segs}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <pattern id="cad" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0 H0 V40" fill="none" stroke="${C.grid}" stroke-width="1"/>
    </pattern>
    <pattern id="bandGrid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0 H0 V40" fill="none" stroke="${C.bandGrid}" stroke-width="1"/>
    </pattern>
    <clipPath id="cardClip">
      <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${H - 2 * M}" rx="${R}"/>
    </clipPath>
  </defs>

  <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${H - 2 * M}" rx="${R}" fill="${C.cardBg}"/>
  <g clip-path="url(#cardClip)"><rect x="${M}" y="${BAND_H}" width="${W - 2 * M}" height="${H - BAND_H - M}" fill="url(#cad)" opacity="0.45"/></g>
  ${band}

  <rect x="${AV_X - 4}" y="${AV_Y - 4}" width="${AV + 8}" height="${AV + 8}" rx="${AV_R + 3}" fill="${C.tileBg}" stroke="${C.tileBorder}" stroke-width="1.5"/>
  <g stroke="#d4d4d4" stroke-width="5.5" fill="none" stroke-linecap="round"><circle cx="${AV_X + AV / 2}" cy="${AV_Y + 32}" r="14"/><path d="M ${AV_X + AV / 2 - 20} ${AV_Y + 74} a 20 17 0 0 1 40 0"/></g>
  ${identity}
  ${hero}

  <line x1="${CL}" y1="${RULE1_Y}" x2="${CR}" y2="${RULE1_Y}" stroke="${C.rule}" stroke-width="1.5"/>
  ${colRules}
  ${stats}
  ${week}

  ${mono(CL, FOOT_Y, "CRAFTOPIA.WORK", C.faint)}
  ${mono(CR, FOOT_Y, kstDayKey().replace(/-/g, "."), C.faint, "end")}
</svg>`;
}

/** 사각(라운드) 래스터 — 플레이어 head(픽셀아트)를 nearest 로 리사이즈 후 라운드 마스크. */
async function roundedRaster(buf: Buffer, size: number, radius: number): Promise<Buffer> {
  const img = await sharp(buf).resize(size, size, { kernel: "nearest" }).png().toBuffer();
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
  return sharp(img).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
}

/** BragCardData → 단일 PNG(960×450). 플레이어 head 를 SVG 위에 합성한다. */
export async function renderBragCardPng(d: BragCardData, faceBuf?: Buffer | null): Promise<Buffer> {
  ensureCardFonts();
  const svg = buildBragCardSvg(d);
  const base = await sharp(Buffer.from(svg)).png().toBuffer();
  if (!faceBuf) return base;
  try {
    const face = await roundedRaster(faceBuf, AV, AV_R);
    return sharp(base).composite([{ input: face, left: AV_X, top: AV_Y }]).png().toBuffer();
  } catch {
    return base; // 얼굴 합성 실패 시 프레임만
  }
}

export { fetchPlayerFace, AV as BRAG_FACE_SIZE };
