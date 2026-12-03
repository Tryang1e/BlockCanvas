import sharp from "sharp";
import { ensureCardFonts, FONT_MC } from "./cardFonts";
import { fetchPlayerFace } from "./discordInfoCard";
import { kstDayKey } from "./questCatalog";

/**
 * Discord `/일퀘` 카드 — 오늘 퀘스트 3종·진행도·연속·주간을 담은 단일 PNG.
 *
 * 파이프라인·시각 언어는 `/자랑` 카드(discordBragCard)와 같다 — SVG 문자열을 sharp(librsvg)로 굽고,
 * 잉크 밴드 + 각진 기하 + 잉크/시그니처 레드 팔레트를 쓴다. 다른 점은 목적뿐:
 *   · /자랑 = 공개 자랑(성과 총량). · /일퀘 = 본인만 보는 오늘 할 일(진행도 + 자동 수령 상태).
 *
 * ⚠ 이모지 금지(글리프 없어 ▯), 접미사는 tspan, 픽셀 폰트는 8의 배수 — 자랑 카드와 같은 함정을 공유한다.
 */

export interface QuestCardRow {
  title: string;
  hint: string;
  progress: number;
  target: number;
  unit: string;
  coin: number;
  completed: boolean;
  claimed: boolean;
  claimable: boolean;
}

export interface QuestCardData {
  name: string;
  streak: number;
  rows: QuestCardRow[];
  weekDays: boolean[];
  weekDone: number;
  weekTarget: number;
  claimableCoin: number;
  bonusLabels: string[]; // 수령 대기 중인 상자 설명(일일/주간)
  resetHint: string; // "9시간 12분 뒤 갱신"
}

const W = 820; // ⚠ 디스코드는 카드를 ~550px 로 줄여 보여준다 — 넓을수록 글자가 작아진다.
const M = 6;
const R = 26;
const CL = 48;
const CR = 772;
const CW = CR - CL;
const BAND_H = 96;

const ROW_H = 92;
const ROWS_Y = 192; // 첫 퀘스트 행 상단

const C = {
  band: "#171717",
  cardBg: "#faf9f5",
  cardBorder: "#e4e2d8",
  grid: "#e4e2d8",
  ink: "#171717",
  muted: "#6b7280",
  faint: "#8a8a8a", // ⚠ 더 옅게 두면 축소 표시에서 사라진다
  rule: "#e4e2d8",
  track: "#e7e5db",
  done: "#171717",
  seg: "#e4e2d8",
  accent: "#FF424D",
  tileBg: "#ffffff",
};

const FONT_DISPLAY = "'Uni Sans','Segoe UI','Malgun Gothic',sans-serif";
const FONT_BODY = "'Segoe UI','Malgun Gothic','Arial',sans-serif";
const FONT_MONO = "'Consolas','Courier New',monospace";
const NAME_TRACK = 1 / 16;

function esc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function comma(n: number): string {
  return Math.trunc(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
function txt(
  x: number,
  y: number,
  size: number,
  fill: string,
  text: string,
  o: { font?: string; weight?: number; anchor?: string; spacing?: number; opacity?: number } = {},
): string {
  const { font = FONT_BODY, weight = 400, anchor = "start", spacing, opacity } = o;
  return `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${spacing ? ` letter-spacing="${spacing}"` : ""}${opacity != null ? ` opacity="${opacity}"` : ""}>${text}</text>`;
}
function mono(x: number, y: number, text: string, fill: string, anchor = "start", size = 12, opacity?: number): string {
  return txt(x, y, size, fill, esc(text), { font: FONT_MONO, weight: 700, spacing: 2.2, anchor, opacity });
}
/** 픽셀 폰트 볼드 — 같은 글자를 오른쪽으로 밀어 덧그린다(weight 는 효과가 없다). discordBragCard 와 동일. */
function pixelBold(x: number, y: number, size: number, fill: string, text: string): string {
  const off = Math.max(1, Math.round(size / 16));
  const one = (dx: number) =>
    `<text x="${x + dx}" y="${y}" font-family="${FONT_MC}" font-size="${size}" font-weight="400" fill="${fill}" letter-spacing="${size * NAME_TRACK}">${text}</text>`;
  return one(0) + one(off);
}

/** 퀘스트 한 행 — 제목/힌트 + 진행 막대 + 우측 상태(수령 대기·수령완료·보상액). */
function questRow(i: number, r: QuestCardRow): string {
  const y = ROWS_Y + i * ROW_H;
  const pct = r.target > 0 ? Math.min(1, r.progress / r.target) : 0;
  const barY = y + 58; // ⚠ 힌트(y+40) 아래로 충분히 내린다 — 붙이면 막대가 글자를 관통한다.
  const barW = CW - 176; // 우측 상태 칸을 비워 둔다
  const titleInk = r.claimed ? C.faint : C.ink;

  // 상태 칸(우측 정렬)
  let status: string;
  if (r.claimed) status = txt(CR, y + 36, 15.5, C.muted, "수령 완료", { anchor: "end", weight: 700 });
  else if (r.claimable) status = `${txt(CR, y + 30, 16, C.accent, "수령 대기", { anchor: "end", weight: 800 })}
  <text x="${CR}" y="${y + 52}" font-family="${FONT_DISPLAY}" font-size="24" font-weight="900" fill="${C.ink}" text-anchor="end">+${comma(r.coin)}</text>`;
  else status = `<text x="${CR}" y="${y + 44}" font-family="${FONT_DISPLAY}" font-size="22" font-weight="900" fill="${C.faint}" text-anchor="end">+${comma(r.coin)}</text>`;

  return `${txt(CL, y + 21, 18.5, titleInk, esc(r.title), { weight: 700 })}
  ${txt(CL, y + 42, 14, C.muted, esc(r.hint), { weight: 500 })}
  <rect x="${CL}" y="${barY}" width="${barW}" height="7" fill="${C.track}"/>
  <rect x="${CL}" y="${barY}" width="${Math.round(barW * pct)}" height="7" fill="${r.completed ? C.done : C.accent}"/>
  ${txt(CL + barW + 12, barY + 7, 14.5, C.muted, `${comma(r.progress)} / ${comma(r.target)}${r.unit}`, { weight: 700 })}
  ${status}`;
}

export function buildQuestCardSvg(d: QuestCardData): string {
  const rows = d.rows.slice(0, 3);
  const weekY = ROWS_Y + rows.length * ROW_H + 14;
  const barY = weekY + 26;
  const bonusY = barY + 44;
  const hasBonus = d.bonusLabels.length > 0;
  const autoHintY = bonusY + (hasBonus ? 48 : 4); // ⚠ 상자 줄(15px)과 안내가 붙어 보여서 벌린다
  const footY = autoHintY + 28;
  const H = footY + 30;

  // 상단 잉크 밴드 — 워드마크는 로고와 동일하게 "BLOCK CANVAS"(띄어쓰기·타이트한 자간).
  const band = `<g clip-path="url(#cardClip)">
    <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${BAND_H}" fill="${C.band}"/>
    <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${BAND_H}" fill="url(#bandGrid)" opacity="0.055"/>
  </g>
  ${txt(CL, 56, 24, "#ffffff", "BLOCK CANVAS", { font: FONT_DISPLAY, weight: 900, spacing: 0.5 })}
  <rect x="${CL}" y="68" width="34" height="3" fill="${C.accent}"/>
  ${mono(CR, 56, "DAILY QUEST", "#ffffff", "end", 11, 0.42)}`;

  // 이름 + 연속 + 오늘의 블록 + 갱신까지
  const head = `${pixelBold(CL, 142, 24, C.ink, esc(d.name || "플레이어"))}
  ${txt(CR, 130, 14, C.muted, esc(d.resetHint), { anchor: "end", weight: 600 })}
  <text x="${CR}" y="${152}" font-family="${FONT_DISPLAY}" font-size="26" font-weight="900" fill="${C.ink}" text-anchor="end">${comma(d.streak)}<tspan dx="4" font-family="${FONT_BODY}" font-size="14" font-weight="700" fill="${C.muted}">일 연속</tspan></text>`;

  // 이번 주 — 자랑 카드와 같은 7등분 눈금자(요일 표기로 '달력'임을 못 오해하게)
  const WD = ["월", "화", "수", "목", "금", "토", "일"];
  const segGap = 6;
  const segW = (CW - segGap * 6) / 7;
  const segs = d.weekDays
    .slice(0, 7)
    .map((done, i) => {
      const x = CL + i * (segW + segGap);
      return `<rect x="${x}" y="${barY}" width="${segW}" height="7" fill="${done ? C.ink : C.seg}"/>
  ${txt(x + segW / 2, barY + 25, 12.5, done ? C.muted : C.faint, WD[i], { anchor: "middle", weight: done ? 700 : 500 })}`;
    })
    .join("\n  ");

  const bonus = hasBonus
    ? `${txt(CL, bonusY + 18, 15, C.accent, esc("수령 대기 · " + d.bonusLabels.join(" · ")), { weight: 800 })}`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <pattern id="cad" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0 H0 V40" fill="none" stroke="${C.grid}" stroke-width="1"/></pattern>
    <pattern id="bandGrid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0 H0 V40" fill="none" stroke="#ffffff" stroke-width="1"/></pattern>
    <clipPath id="cardClip"><rect x="${M}" y="${M}" width="${W - 2 * M}" height="${H - 2 * M}" rx="${R}"/></clipPath>
  </defs>
  <rect x="${M}" y="${M}" width="${W - 2 * M}" height="${H - 2 * M}" rx="${R}" fill="${C.cardBg}"/>
  <g clip-path="url(#cardClip)"><rect x="${M}" y="${BAND_H}" width="${W - 2 * M}" height="${H - BAND_H - M}" fill="url(#cad)" opacity="0.45"/></g>
  ${band}
  ${head}
  <line x1="${CL}" y1="${ROWS_Y - 14}" x2="${CR}" y2="${ROWS_Y - 14}" stroke="${C.rule}" stroke-width="1.5"/>
  ${rows.map((r, i) => questRow(i, r)).join("\n  ")}
  <line x1="${CL}" y1="${weekY}" x2="${CR}" y2="${weekY}" stroke="${C.rule}" stroke-width="1.5"/>
  ${mono(CL, weekY + 20, "THIS WEEK", C.faint)}
  <text x="${CR}" y="${weekY + 20}" font-family="${FONT_BODY}" font-size="14" font-weight="600" fill="${C.muted}" text-anchor="end">주간 목표 <tspan font-size="17" font-weight="800" fill="${C.ink}">${comma(d.weekDone)} / ${comma(d.weekTarget)}일</tspan></text>
  ${segs}
  ${bonus}
  ${txt(CL, autoHintY, 14, C.muted, "완료 보상과 일일·주간 보너스는 자동으로 수령됩니다.", { weight: 600 })}
  ${mono(CL, footY, "CRAFTOPIA.WORK", C.faint)}
  ${mono(CR, footY, kstDayKey().replace(/-/g, "."), C.faint, "end")}
</svg>`;
}

/** QuestCardData → PNG. 얼굴은 쓰지 않는다(행이 주인공이라 아바타가 들어가면 좁아진다). */
export async function renderQuestCardPng(d: QuestCardData): Promise<Buffer> {
  ensureCardFonts();
  return sharp(Buffer.from(buildQuestCardSvg(d))).png().toBuffer();
}

export { fetchPlayerFace };
