#!/usr/bin/env node
// 다이얼로그 UI PoC 용 리소스팩 + 플러그인 매니페스트 생성기.
//
//   node scripts/build-ui-poc-pack.mjs
//
// 산출물
//   MC_SER/ui-pack/poc/pack/                        풀어 놓은 팩(검수용)
//   MC_SER/ui-pack/poc/BlockCanvas-UI-PoC.zip       클라이언트 resourcepacks 폴더에 넣는 팩
//   MC_SER/ui-pack/poc/preview/*.png                눈으로 확인하는 미리보기(인게임과 무관)
//   MC_SER/src/main/resources/ui/poc-manifest.json  플러그인이 읽는 글리프·폭 표
//   MC_SER/src/main/resources/ui/pack.zip           같은 팩(플러그인 jar 에 실려, 실서버에서 웹이 서빙할 파일이 된다)
//
// 원리: 다이얼로그에는 배경 이미지·좌표 배치가 없다. 그래서 이미지는 전부 "비트맵 폰트의 글자"로 등록하고,
//  서버는 본문 텍스트 안에 그 글자 코드와 간격(음수 포함) 글자를 이어 붙여 그린다. 패킷에는 코드포인트만
//  실리므로 플레이어별 리소스팩 재다운로드가 없다.
//
// ⚠ 글리프의 세로 위치는 여기서 굽는다(provider 의 ascent). 서버가 정하는 것은 가로 위치와 "몇 번째 줄에 얹는가"뿐이다.
// ⚠ 비트맵 글리프의 전진폭 = (불투명 픽셀이 있는 가장 오른쪽 열 + 1) × 배율 + 1. 이 값을 매니페스트에 그대로 적어
//    서버가 다음 글리프 위치를 계산한다(기존 상태카드에서 offset_-1 로 손보던 이음새가 바로 이 +1 이다).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
// 헤더 배경 사진의 규격·그리는 방법·결정적 zip — 웹(개인 배경 팩)과 함께 쓰는 코어.
import { SPEC as BANNER, BODY_WIDTH as BANNER_BODY_WIDTH, renderBanner, bannerTilePngs, buildBannerPack, buildZip } from "../src/lib/uiBannerCore.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FONT_SRC = path.join(ROOT, "fonts");

// 창 제목처럼 그림에 구워 넣는 글자를 sharp(librsvg)가 fonts/ 의 폰트로 그리게 한다.
// fontconfig 는 sharp 가 로드될 때 환경을 읽으므로, sharp 를 불러오기 전에 정해야 한다(그래서 동적 import 다).
const fcConf = path.join(os.tmpdir(), "bcui-pack-fontconfig.conf");
fs.writeFileSync(fcConf, `<?xml version="1.0"?>\n<fontconfig><dir>${FONT_SRC.replace(/\\/g, "/")}</dir><cachedir>${os.tmpdir().replace(/\\/g, "/")}/bcui-pack-fc-cache</cachedir></fontconfig>\n`);
process.env.FONTCONFIG_FILE = fcConf;
const sharp = (await import("sharp")).default;
const OUT = path.join(ROOT, "MC_SER", "ui-pack", "poc");
const PACK = path.join(OUT, "pack");
const PREVIEW = path.join(OUT, "preview");
const MANIFEST = path.join(ROOT, "MC_SER", "src", "main", "resources", "ui", "poc-manifest.json");
const PACK_RESOURCE = path.join(ROOT, "MC_SER", "src", "main", "resources", "ui", "pack.zip");
const NS = "bcui";

// 한 줄의 높이(바닐라 Font.lineHeight)와, 줄 맨 위에 글리프 윗변을 맞추는 ascent 기준값.
const LINE = 9;
const ASCENT_AT_LINE_TOP = 7;

// 웹 건축 대시보드 토큰(BuildWorkspace.module.css · WorldDetail.module.css)에서 가져온 색.
const C = {
  card: "#fffefa", border: "#dedbd2", ink: "#272823", muted: "#63645b", tile: "#f4f2eb", line: "#e7e4db",
  track: "#e9e6dc", trackEdge: "#cfcbbd", plot: "#755025", plotSoft: "#f5ecdc", world: "#42634c",
  schem: "#356085", danger: "#a94239", accent: "#ff424d", dark: "#1e2022", red: "#d94a3d", blue: "#3d6fd9",
  green: "#3fa35a",
  // 창(새 디자인): 웹 건축 대시보드의 월드 작업 공간 색(WorldDetail.module.css) + 창 틀용 중간색.
  worldHover: "#334f3d", worldSoft: "#edf3ed", worldLine: "#a7bca9",
  winEdge: "#c4c0b2", winTitle: "#f4f2eb", winSide: "#f7f6f1", winBar: "#e9e6dc",
  btnEdge: "#bdb8a8", btnShade: "#dedbd2", btnPrimaryEdge: "#2b4534",
  // 넓은 창(v3): 창 바탕 = 웹의 페이지 바탕, 버튼 줄 = 웹의 어두운 강조색(용량 막대·고른 메뉴).
  wfBg: "#f7f7f5", wfFoot: "#1e2022",
  // 단색 헤더(creator 미만·월드 창)의 바탕 = 웹의 글자색(짙은 먹색). 스위치의 꺼짐 바탕.
  headSolid: "#272823", switchOff: "#c9c6ba", btnDark: "#34352f", btnDarkHi: "#474840", btnDarkLo: "#282924", btnGreenHi: "#557d61",
};

const rgba = (hex, a = 255) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), a];

/** RGBA 픽셀 버퍼 — 1배 픽셀 아트를 좌표로 직접 찍는다. */
class Img {
  constructor(w, h, data) {
    this.w = w;
    this.h = h;
    this.d = data ?? Buffer.alloc(w * h * 4);
  }
  px(x, y, hex, a = 255) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return this;
    const [r, g, b] = rgba(hex);
    const o = (y * this.w + x) * 4;
    this.d[o] = r; this.d[o + 1] = g; this.d[o + 2] = b; this.d[o + 3] = a;
    return this;
  }
  clear(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return this;
    this.d.fill(0, (y * this.w + x) * 4, (y * this.w + x) * 4 + 4);
    return this;
  }
  fill(x, y, w, h, hex, a = 255) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.px(xx, yy, hex, a);
    return this;
  }
  box(x, y, w, h, hex) {
    this.fill(x, y, w, 1, hex).fill(x, y + h - 1, w, 1, hex);
    this.fill(x, y, 1, h, hex).fill(x + w - 1, y, 1, h, hex);
    return this;
  }
  /**
   * 테두리 있는 패널. round=2 면 모서리 3픽셀을 깎아 픽셀 둥근 모서리를 만든다.
   * 깎은 자리는 cornerHex 로 칠한다. 생략하면 투명 — 맨 바깥 패널에만 쓴다(안쪽 패널을 투명으로 깎으면
   * 카드에 구멍이 뚫려 뒤 배경이 비친다).
   */
  panel(x, y, w, h, fillHex, borderHex, round = 0, cornerHex = null) {
    this.fill(x, y, w, h, fillHex).box(x, y, w, h, borderHex);
    if (round >= 2) {
      const cut = (px, py) => (cornerHex ? this.px(px, py, cornerHex) : this.clear(px, py));
      for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w - 1, y, -1, 1], [x, y + h - 1, 1, -1], [x + w - 1, y + h - 1, -1, -1]]) {
        cut(cx, cy);
        cut(cx + sx, cy);
        cut(cx, cy + sy);
        this.px(cx + sx, cy + sy, borderHex);
      }
    }
    return this;
  }
  crop(x, y, w, h) {
    const out = new Img(w, h);
    for (let yy = 0; yy < h; yy++) this.d.copy(out.d, yy * w * 4, ((y + yy) * this.w + x) * 4, ((y + yy) * this.w + x + w) * 4);
    return out;
  }
  /** 불투명 픽셀(alpha>0)이 있는 가장 오른쪽 열 + 1. 전부 투명이면 0. */
  inkWidth() {
    for (let x = this.w - 1; x >= 0; x--) for (let y = 0; y < this.h; y++) if (this.d[(y * this.w + x) * 4 + 3] > 0) return x + 1;
    return 0;
  }
  padBottom(newH) {
    const out = new Img(this.w, newH);
    this.d.copy(out.d, 0);
    return out;
  }
  png() {
    return sharp(this.d, { raw: { width: this.w, height: this.h, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  }
  static async fromSvg(svg) {
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return new Img(info.width, info.height, data);
  }
}

// ── 팩 조립 상태 ────────────────────────────────────────────────────────────────────────
const files = new Map(); // 팩 내부 경로 → Buffer
const bitmapProviders = [];
const glyphs = {}; // 이름 → { cp, w, h, adv }
const composites = {}; // 이름 → { w, h, parts:[{ g, x }] }
let nextCp = 0xe000;

/**
 * 이미지 한 장을 글리프 하나로 등록한다.
 * @param yTop  얹는 줄의 맨 위에서 글리프 윗변까지의 거리(px, 아래가 +). 세로 위치는 여기서 고정된다.
 * @param scale 텍스처 배율. 1=1배 픽셀(모든 GUI 배율에서 선명), 4=고해상도(GUI 배율 4에서만 1:1).
 */
async function addGlyph(name, img, { yTop = 0, scale = 1, png = null } = {}) {
  if (img.w > 256 || img.h > 256) throw new Error(`${name}: 글리프는 256×256 을 넘을 수 없다 (${img.w}×${img.h})`);
  if (img.w % scale || img.h % scale) throw new Error(`${name}: 크기가 배율 ${scale} 로 나눠떨어지지 않는다`);
  let height = img.h / scale;
  const ascent = ASCENT_AT_LINE_TOP - yTop;
  // 바닐라 제약: ascent 는 height 보다 클 수 없다. 줄 위로 올라가는 글리프는 아래에 투명 여백을 붙여 높이를 늘린다.
  if (ascent > height) {
    img = img.padBottom(ascent * scale);
    height = ascent;
  }
  const ink = img.inkWidth();
  if (ink === 0) throw new Error(`${name}: 완전히 투명한 글리프`);
  // png: 이미 인코딩된 파일을 그대로 싣는다(헤더 배경 조각 — 웹이 만드는 개인 배경 팩과 바이트까지 같은 방법이어야 한다).
  if (png && ascent > img.h / scale) throw new Error(`${name}: 미리 인코딩한 그림은 아래에 여백을 붙일 수 없다`);
  files.set(`assets/${NS}/textures/font/${name}.png`, png ?? (await img.png()));
  const cp = nextCp++;
  bitmapProviders.push({ type: "bitmap", file: `${NS}:font/${name}.png`, height, ascent, chars: [String.fromCodePoint(cp)] });
  // 바닐라 BitmapProvider: advance = (int)(0.5 + inkWidth * (height / texHeight)) + 1
  const adv = Math.floor(0.5 + ink * (height / img.h)) + 1;
  glyphs[name] = { cp, w: img.w / scale, h: img.h / scale, adv };
  return glyphs[name];
}

/** 256 을 넘는 그림을 타일로 잘라 여러 글리프로 등록한다. 전부 같은 줄에 얹고 세로는 ascent 로 내린다. */
async function addComposite(name, img, { scale = 1, tile = 256, yTop = 0 } = {}) {
  const tex = tile * scale;
  const parts = [];
  for (let ty = 0, r = 0; ty < img.h; ty += tex, r++) {
    for (let tx = 0, c = 0; tx < img.w; tx += tex, c++) {
      const sub = img.crop(tx, ty, Math.min(tex, img.w - tx), Math.min(tex, img.h - ty));
      if (sub.inkWidth() === 0) continue; // 빈 타일은 건너뛴다
      const g = `${name}_${r}_${c}`;
      await addGlyph(g, sub, { yTop: yTop + ty / scale, scale });
      parts.push({ g, x: tx / scale });
    }
  }
  composites[name] = { w: img.w / scale, h: img.h / scale, parts };
}

// ── 간격 글자: ±1, ±2, ±4 … ±512 를 조합해 임의의 가로 이동을 만든다 ─────────────────────────
const SPACE_BITS = 10;
const spaceAdvances = {};
const spacePos = [];
const spaceNeg = [];
for (let i = 0; i < SPACE_BITS; i++) {
  const p = String.fromCodePoint(0xf000 + i);
  const n = String.fromCodePoint(0xf020 + i);
  spaceAdvances[p] = 1 << i;
  spaceAdvances[n] = -(1 << i);
  spacePos.push(p);
  spaceNeg.push(n);
}

// ── TTF 최소 파서: 인게임 size 와 서버 폭 표를 폰트 파일에서 직접 뽑는다 ─────────────────────
function parseTtf(buf) {
  const u16 = (o) => buf.readUInt16BE(o);
  const i16 = (o) => buf.readInt16BE(o);
  const u32 = (o) => buf.readUInt32BE(o);
  const tables = {};
  for (let i = 0; i < u16(4); i++) {
    const o = 12 + i * 16;
    tables[buf.toString("latin1", o, o + 4)] = u32(o + 8);
  }
  const unitsPerEm = u16(tables.head + 18);
  const numHM = u16(tables.hhea + 34);
  const advanceOfGid = (gid) => u16(tables.hmtx + 4 * Math.min(gid, numHM - 1));
  let fmt12 = null;
  let fmt4 = null;
  for (let i = 0; i < u16(tables.cmap + 2); i++) {
    const sub = tables.cmap + u32(tables.cmap + 4 + i * 8 + 4);
    if (u16(sub) === 12) fmt12 = sub;
    if (u16(sub) === 4) fmt4 = sub;
  }
  let gidOf;
  if (fmt12 !== null) {
    const n = u32(fmt12 + 12);
    gidOf = (cp) => {
      let lo = 0;
      let hi = n - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = fmt12 + 16 + mid * 12;
        if (cp < u32(g)) hi = mid - 1;
        else if (cp > u32(g + 4)) lo = mid + 1;
        else return u32(g + 8) + (cp - u32(g));
      }
      return 0;
    };
  } else if (fmt4 !== null) {
    const segX2 = u16(fmt4 + 6);
    const end = fmt4 + 14;
    const start = end + segX2 + 2;
    const delta = start + segX2;
    const range = delta + segX2;
    gidOf = (cp) => {
      for (let s = 0; s < segX2; s += 2) {
        if (cp > u16(end + s)) continue;
        if (cp < u16(start + s)) return 0;
        const ro = u16(range + s);
        if (ro === 0) return (cp + i16(delta + s)) & 0xffff;
        const g = u16(range + s + ro + 2 * (cp - u16(start + s)));
        return g === 0 ? 0 : (g + i16(delta + s)) & 0xffff;
      }
      return 0;
    };
  } else {
    throw new Error("지원하는 cmap(4/12)이 없다");
  }
  return { unitsPerEm, advance: (cp) => { const g = gidOf(cp); return g ? advanceOfGid(g) : null; } };
}

const EXTRA_CHARS = "·…—×÷°→←↑↓★☆♥✓※○●□■△▲▽▼「」『』ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎㅏㅑㅓㅕㅗㅛㅜㅠㅡㅣ";

const fontJson = {}; // 팩 폰트 id(확장자 없는 이름) → providers
const fontMetrics = {}; // 매니페스트로 나가는 폭 표
const widthTables = {}; // TTF 파일 → 그 밖의 글자 폭 표(같은 TTF 를 쓰는 폰트끼리 함께 쓴다)

/**
 * ASCII·한글 음절 밖의 글자 폭 표 — 폰트에 실제로 들어 있는 글자만 "시작[-끝]:폭"(코드는 16진수)을 쉼표로 이어 싣는다.
 *
 * 월드 이름처럼 유저가 지은 글자는 무엇이든 올 수 있다. 서버가 폭을 모르는 글자를 그대로 내보내면 그 줄의 뒤쪽이
 * 전부 밀리고(폰트에 없는 글자는 6px 짜리 □ 로 그려진다), 서버는 이 표에 없는 글자를 '?' 로 바꿔 내보낸다
 * (UiManifest.FontMetrics.safe). 그래서 여기에 싣는 글자는 "그대로 보여 줘도 되는 글자"이기도 하다 — 아래는 뺀다.
 */
function widthTable(px) {
  const blocked = (cp) =>
    cp === 0xa7 || cp === 0xad || // § 는 클라이언트가 서식 코드로 먹는다(뒤 글자까지 사라진다)
    (cp >= 0x0300 && cp <= 0x036f) || // 결합 문자(앞 글자에 붙지 않고 다음 글자 위에 겹쳐 그려진다)
    (cp >= 0x0590 && cp <= 0x08ff) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff) || // 오른쪽→왼쪽 글자(줄 안의 순서가 뒤바뀐다)
    (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x206f) || // 폭 없는 글자·방향 제어·줄 나눔
    (cp >= 0xac00 && cp <= 0xd7a3) || // 한글 음절은 따로 싣는다(hangul)
    (cp >= 0xd800 && cp <= 0xf8ff) || // 서러게이트·사용자 영역
    cp >= 0xfff0;
  const out = [];
  let from = -1;
  let to = -1;
  let width = 0;
  const flush = () => {
    if (from >= 0) out.push(`${from.toString(16)}${to > from ? "-" + to.toString(16) : ""}:${width}`);
    from = -1;
  };
  for (let cp = 0xa0; cp <= 0xffff; cp++) {
    const v = blocked(cp) ? null : px(cp);
    if (v === null || !Number.isInteger(v) || v <= 0) {
      flush();
      continue;
    }
    if (from >= 0 && cp === to + 1 && v === width) {
      to = cp;
      continue;
    }
    flush();
    from = cp;
    to = cp;
    width = v;
  }
  flush();
  return out.join(",");
}

/**
 * 픽셀 TTF 한 벌을 등록한다. nativePx = 폰트가 설계된 em 픽셀 수(=인게임 size).
 * 이 크기로 띄우면 폰트의 1픽셀이 GUI 1px 이 되어 어떤 GUI 배율에서도 정수배로만 커진다.
 */
function addTtf(srcName, packFile, nativePx, variants) {
  const buf = fs.readFileSync(path.join(FONT_SRC, srcName));
  files.set(`assets/${NS}/font/${packFile}`, buf);
  const ttf = parseTtf(buf);
  const px = (cp) => {
    const a = ttf.advance(cp);
    return a === null ? null : (a * nativePx) / ttf.unitsPerEm;
  };
  const mustInt = (v, what) => {
    if (!Number.isInteger(v)) throw new Error(`${srcName}: ${what} 폭이 정수가 아니다(${v}) — nativePx 가 틀렸을 수 있다`);
    return v;
  };
  const hangul = mustInt(px(0xac00), "한글");
  for (let cp = 0xac00; cp <= 0xd7a3; cp++) if (px(cp) !== hangul) throw new Error(`${srcName}: 한글 폭이 균일하지 않다(U+${cp.toString(16)})`);
  const ascii = [];
  for (let cp = 0x20; cp <= 0x7e; cp++) ascii.push(mustInt(px(cp) ?? hangul, `U+${cp.toString(16)}`));
  const extra = {};
  for (const ch of EXTRA_CHARS) {
    const v = px(ch.codePointAt(0));
    if (v !== null) extra[ch] = mustInt(v, ch);
  }
  widthTables[packFile] = widthTable(px);
  for (const v of variants) {
    fontJson[v.id] = [
      // 공백은 space provider 로 고정한다(TTF 쪽은 skip) — 폭 표와 인게임이 어긋날 여지를 없앤다.
      { type: "space", advances: { " ": ascii[0] } },
      { type: "ttf", file: `${NS}:${packFile}`, size: nativePx, oversample: v.oversample ?? 1, shift: v.shift ?? [0, 0], skip: " " },
    ];
    fontMetrics[v.id] = { id: `${NS}:${v.id}`, px: nativePx, hangul, ascii, extra, table: packFile };
  }
}

// ── 그림 ──────────────────────────────────────────────────────────────────────────────
const solid = (w, h, hex, borderHex) => {
  const im = new Img(w, h).fill(0, 0, w, h, hex);
  return borderHex ? im.box(0, 0, w, h, borderHex) : im;
};

// ── 내정보 카드 ─────────────────────────────────────────────────────────────────────────
// 글자의 세로 위치는 서버가 못 정한다(줄 = 9px 격자). 그래서 그림을 글자에 맞춘다.
// 인게임 실측(2026-12-01, GUI 배율 3): 어떤 폰트든 글자 밑선 = 줄 맨 위 + 7.
//   기본 폰트 숫자(7px)       → 줄 맨 위 +0 ~ +7
//   Galmuri9  (9px)           → 줄 맨 위 -2 ~ +7
//   Galmuri11 (11px)          → 줄 맨 위 -4 ~ +7  (줄 위로 4px 올라간다 → 연속한 두 줄에 놓으면 겹친다)
//   둥근모16 숫자(11px, 굵음) → 줄 맨 위 -4 ~ +7  (한글은 밑선 아래로 3px 더 내려간다)
// 아래 좌표는 이 규칙으로 잡았고 PocPages.card 의 줄 번호와 맞물린다.
//   1번 줄(y=9)   이름(Galmuri11) y 5~16 · 칩 라벨(Galmuri9) y 7~16 → 칩 y 5~18
//   3번 줄(y=27)  부제(Galmuri9)  y 25~34
//   6번 줄(y=54)  칸 라벨(Galmuri9) y 52~61 ┐ 칸 y 48~83
//   8번 줄(y=72)  칸 숫자(둥근모)   y 68~79 ┘
//   10번 줄(y=90) 용량 라벨(Galmuri9) y 88~97 · 수치(기본 폰트) y 90~97 → 바 y 90~97
const CARD_W = 240;
const CARD_H = 103;
const CARD_TILES = [8, 65, 122, 179];

/** 내정보 카드 배경(1배 픽셀). */
function card1x() {
  const im = new Img(CARD_W, CARD_H);
  im.panel(0, 0, CARD_W, CARD_H, C.card, C.border, 2);
  im.panel(7, 7, 34, 34, C.tile, C.border); // 얼굴 자리(32×32 는 (8,8) 에 픽셀 글리프로 얹는다)
  im.fill(8, 45, 224, 1, C.line);
  for (const x of CARD_TILES) im.panel(x, 48, 53, 35, C.tile, C.border, 2, C.card);
  im.panel(78, 90, 90, 7, C.track, C.trackEdge);
  return im;
}

/** 같은 카드를 4배 해상도·부드러운 모서리로 그린 것 — "픽셀 번안 vs 웹풍" 비교용. */
function card4xSvg() {
  const S = 4;
  const rect = (x, y, w, h, r, fill, stroke) =>
    `<rect x="${(x + 0.5) * S}" y="${(y + 0.5) * S}" width="${(w - 1) * S}" height="${(h - 1) * S}" rx="${r * S}" fill="${fill}" stroke="${stroke}" stroke-width="${S}"/>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W * S}" height="${CARD_H * S}">`,
    rect(0, 0, CARD_W, CARD_H, 8, C.card, C.border),
    rect(7, 7, 34, 34, 6, C.tile, C.border),
    `<rect x="${8 * S}" y="${45 * S}" width="${224 * S}" height="${S}" fill="${C.line}"/>`,
    ...CARD_TILES.map((x) => rect(x, 48, 53, 35, 5, C.tile, C.border)),
    rect(78, 90, 90, 7, 3.5, C.track, C.trackEdge),
    `</svg>`,
  ].join("");
}

function chip(hex) {
  return new Img(44, 13).panel(0, 0, 44, 13, hex, hex, 2);
}

// ── 내정보 화면(실제 화면, 고해상도) ───────────────────────────────────────────────────
// 사장님 결정(2026-12-01): 그림은 고해상도(4배) — 웹 건축 대시보드처럼 모서리가 부드럽다. 글자는 픽셀 폰트 그대로.
// 좌표의 정본은 이 객체다. 그림(SVG)과 서버가 읽는 레이아웃(매니페스트 layouts.profile)이 둘 다 여기서 나오므로,
// 값을 고치고 팩만 다시 구우면 그림과 글자 위치가 함께 움직인다(화면 코드 ProfileView 는 숫자를 갖고 있지 않다).
// 글자 줄은 "밑선 = 줄 맨 위 + 7" 규칙으로 잡았다(위 "내정보 카드" 주석 참고).
const PROFILE = {
  w: 300,
  h: 103,
  lines: 12,
  avatar: { x: 10, y: 8 }, // 얼굴 32×32. y 는 px_k 글리프(8+4k)와 같아야 한다
  name: { x: 50, line: 1 }, // 이름과 역할 칩은 같은 줄
  sub: { x: 50, line: 3 }, // 웹 계정과 대시보드 링크는 같은 줄
  chipRight: 290,
  linkRight: 290,
  dividerY: 45,
  guide: { line1: 7, line2: 9 }, // 미연동 화면의 안내 두 줄(머리 아래 빈 자리의 가운데)
  // 칸 y 48~82. 클릭 영역은 줄 단위(9px)라 5~8번 줄(y 45~80)로 덮는다 — 칸보다 위로 3px 넘치고 아래로 2px 모자란다.
  tile: { xs: [10, 81, 152, 223], w: 67, y: 48, h: 35, labelLine: 6, valueLine: 8, hitFrom: 5, hitTo: 8 },
  // 바 x 84~203. 그 오른쪽 82px 가 수치 자리("12.4 GB / 50 GB" = 78px 가 그대로 들어간다).
  gauge: { labelX: 10, line: 10, x: 84, y: 90, w: 120, h: 7, textRight: 290 },
};

/** withBody=false 는 미연동 화면용(칸·용량 바 없이 머리 부분과 구분선만). */
function profileCardSvg(withBody) {
  const S = 4;
  const P = PROFILE;
  const rect = (x, y, w, h, r, fill, stroke) =>
    `<rect x="${(x + 0.5) * S}" y="${(y + 0.5) * S}" width="${(w - 1) * S}" height="${(h - 1) * S}" rx="${r * S}" fill="${fill}" stroke="${stroke}" stroke-width="${S}"/>`;
  const body = withBody
    ? [
        ...P.tile.xs.map((x) => rect(x, P.tile.y, P.tile.w, P.tile.h, 6, C.tile, C.line)),
        rect(P.gauge.x, P.gauge.y, P.gauge.w, P.gauge.h, 3.5, C.track, C.trackEdge),
      ]
    : [];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${P.w * S}" height="${P.h * S}">`,
    rect(0, 0, P.w, P.h, 8, C.card, C.border),
    rect(P.avatar.x - 1, P.avatar.y - 1, 34, 34, 6, C.tile, C.border),
    `<rect x="${10 * S}" y="${P.dividerY * S}" width="${(P.w - 20) * S}" height="${S}" fill="${C.line}"/>`,
    ...body,
    `</svg>`,
  ].join("");
}

/** 서버가 읽는 평평한 좌표 표(정수만). 키 이름은 ProfileView 와의 계약이다. */
function profileLayout() {
  const P = PROFILE;
  const out = {
    w: P.w, h: P.h, lines: P.lines,
    "avatar.x": P.avatar.x,
    "name.x": P.name.x, "name.line": P.name.line,
    "sub.x": P.sub.x, "sub.line": P.sub.line,
    "chip.right": P.chipRight, "link.right": P.linkRight,
    "tile.count": P.tile.xs.length, "tile.w": P.tile.w,
    "tile.labelLine": P.tile.labelLine, "tile.valueLine": P.tile.valueLine,
    "tile.hitFrom": P.tile.hitFrom, "tile.hitTo": P.tile.hitTo,
    "guide.line1": P.guide.line1, "guide.line2": P.guide.line2,
    "gauge.labelX": P.gauge.labelX, "gauge.line": P.gauge.line,
    // 채움은 바 테두리(1px) 안쪽에 놓인다.
    "gauge.fillX": P.gauge.x + 1, "gauge.fillW": P.gauge.w - 2, "gauge.textRight": P.gauge.textRight,
  };
  P.tile.xs.forEach((x, i) => { out[`tile.${i}.x`] = x; });
  return out;
}

// ── 목록 카드(내 월드·내 플롯 등 목록 화면이 함께 쓴다) ─────────────────────────────────
// 항목 수가 사람마다 다른 목록이라 카드를 통짜로 굽지 않고 조각으로 굽는다. 서버가 항목 수만큼 이어 붙인다.
//   머리(list_top)    카드 y 0~19        위 모서리 + 제목 줄
//   줄  (list_row)    항목 i = y 20+18i ~ 37+18i, 맨 윗줄이 구분선
//   빈 줄(list_gap)   구분선 없는 줄(안내 문구·모자란 쪽 채움)
//   꼬리(list_bottom) 카드 바닥 8px(아래 모서리) — 맨 마지막 줄에 얹어, 마지막 줄 조각 아래를 닫는다
//   높은 줄(list_row3) 진행도 막대가 붙는 항목 = 글자 세 줄(27px): 구분선 · 제목 줄 · 막대 줄.
//                      구분선→제목 글자 4px, 제목 글자→막대 2px, 막대→다음 구분선 4px 로 한 덩어리로 보인다.
//   막대 틀(gauge_track) 높은 줄의 셋째 줄에 얹는 둥근 틀(120×7). 채움은 내정보의 fill_* 을 같이 쓴다(틀 안쪽 5px).
// 글자 줄(밑선 = 줄 맨 위 + 7): 제목 = 1번 줄(y 7~16), 항목 i = (3+2i)번 줄(글자 y 25+18i ~ 34+18i).
// 구분선은 위아래 항목 글자의 한가운데(y 20+18i)에 온다. 버튼 알약(높이 13)은 글자를 위아래 2px 로 감싼다(y 23+18i ~ 36+18i).
// 카드 높이 = top + pitch × 줄 수 + tail = 글자 줄 수 × 9 — 카드가 본문 위젯을 빈 줄 없이 꽉 채운다.
// (case7 실측: 카드가 위젯보다 5px 짧으면 그 아래가 빈 띠로 남아, 키보드 초점 테두리가 카드 아래로만 치우쳐 보였다.)
// 좌표의 정본은 이 객체다(그림과 layouts.list 가 함께 나온다).
const LIST = {
  w: 300,
  top: 20,
  pitch: 18,
  tail: 7,
  bottom: 8,
  tall: 27, // 진행도 막대가 붙는 항목의 높이(글자 세 줄)
  gauge: { x: 26, w: 120, gap: 6 }, // 막대 틀: 이름과 같은 x 에서 시작, 그 오른쪽 gap 뒤에 수치 글자
  header: { x: 12, line: 1, right: 288 },
  firstLine: 3,
  dot: { x: 14 }, // 역할색 점(7×7)
  name: { x: 26 },
  tag: { right: 212 }, // 꼬리표(역할·크기 등 짧은 글자)의 오른쪽 끝
  action: { right: 288, gap: 4, pad: 12 }, // 버튼 알약: 오른쪽 끝에서부터 놓는다. 폭 = 글자 폭 + pad
  hit: { x: 10, right: 216 }, // 이름 쪽 클릭 영역(= 그 항목의 주 동작)
  pageSize: 6, // 한 쪽에 보이는 항목 수 — GUI 배율 4(480×270)에서도 버튼 두 줄과 함께 한 화면에 들어간다
};

/** 줄 수 rows 짜리 카드 전체(4배). 조각은 여기서 잘라 낸다 — 이어 붙였을 때 테두리가 어긋날 수 없다. */
function listCardSvg(rows, dividers, pitch = LIST.pitch) {
  const S = 4;
  const P = LIST;
  const h = P.top + pitch * rows + P.tail;
  const lines = [];
  for (let i = 0; dividers && i < rows; i++) {
    lines.push(`<rect x="${10 * S}" y="${(P.top + pitch * i) * S}" width="${(P.w - 20) * S}" height="${S}" fill="${C.line}"/>`);
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${P.w * S}" height="${h * S}">`,
    `<rect x="${0.5 * S}" y="${0.5 * S}" width="${(P.w - 1) * S}" height="${(h - 1) * S}" rx="${8 * S}" fill="${C.card}" stroke="${C.border}" stroke-width="${S}"/>`,
    ...lines,
    `</svg>`,
  ].join("");
}

/** 서버가 읽는 좌표 표. 키 이름은 ListCard 와의 계약이다. */
function listLayout() {
  const P = LIST;
  return {
    w: P.w, top: P.top, pitch: P.pitch, tail: P.tail,
    "header.x": P.header.x, "header.line": P.header.line, "header.right": P.header.right,
    "row.firstLine": P.firstLine,
    "dot.x": P.dot.x, "name.x": P.name.x, "tag.right": P.tag.right,
    "action.right": P.action.right, "action.gap": P.action.gap, "action.pad": P.action.pad,
    "hit.x": P.hit.x, "hit.right": P.hit.right,
    pageSize: P.pageSize,
    tall: P.tall, "gauge.x": P.gauge.x, "gauge.w": P.gauge.w, "gauge.gap": P.gauge.gap,
  };
}

// ── 넓은 창(새 디자인 v6, 2026-12-02) ───────────────────────────────────────────────────
// 사장님 요청의 흐름: 더 넓게 · 우리 사이트(웹 건축 대시보드)처럼 · 프로필 상태는 사이드바가 아니라 상단 헤더 ·
// "더 깔끔하게" · 헤더에 배경 + 높이 키우기 · **배경 사진은 creator 이상(포트폴리오 배너), 그 이하는 단색** ·
// 허브 버튼을 [월드·플롯·스키매틱] [탐방·설정·상점] [웹사이트·디스코드] 로 묶기 · 월드 창에도 프로필 헤더와
// 웹과 같은 플롯·스키매틱·월드 탭 · /월드 의 기능(멤버·환경 설정·백업 등)을 월드 창 안으로.
//
// 지킬 원칙(v4 "너저분함" 지적): 상자 안에 상자를 넣지 않는다 · 테두리는 누를 수 있는 것에만 · 글자는 두 단계
// (이름 = ko11, 나머지 = ko9) · 강조색은 꼭 필요한 곳에만 · 아이콘은 한 가지 색 · 버튼에는 글자만 · 설명은 툴팁.
//
// 창 하나의 틀(wf_*)을 여러 화면이 함께 쓴다. 폭 586, 높이는 화면마다 다르다.
// 586 인 이유: 버튼 1열(586) · 3열(194 × 3 + 사이 2 × 2) · 4열(145 × 4 + 사이 2 × 3)이 전부 같은 열 폭으로 창 폭에 딱 맞는다.
//
// ⭐창이 차지하는 자리 = "본문 위젯의 사각형 + 그 아래 버튼 격자"와 정확히 같다(인게임 실측, case11·case12):
//   · 다이얼로그는 그 사각형 밖을 그리지 않는다 → 창은 마지막 버튼 줄의 바닥에서 끝난다.
//   · 본문 위젯은 눌리면 둘레에 흰 1px 테두리가 생긴다(본문 그림보다 먼저 그려진다) → 그림이 위젯 사각형을 끝까지 덮어 가린다.
//     오른쪽 끝 6px 은 본문 그림이 닿지 못해(줄의 커서가 줄 폭을 넘으면 줄이 꺾인다) 첫 버튼의 라벨이 그린다(wf_edge_*, case12 확인).
//   · 그래서 창의 바깥 모서리는 깎지 않는다(안쪽 카드는 둥글다).
//   · ⚠ 끝 띠는 글리프 한 장(1배)이고 글리프는 256px 을 넘을 수 없다 → 띠의 높이 = 글자 줄 수 × 9 + 18 ≤ 256,
//     즉 **창의 본문은 글자 줄 26개(234px)까지**다. 버튼 줄이 둘 이상이면 줄 사이의 2px 만 그 줄의 첫 버튼이 따로 그린다(wf_edge_gap).
//
// 버튼 줄 = 창 바닥에 붙은 어두운 띠. 버튼 격자의 폭을 창 폭과 같게 잡아 버튼이 창의 좌우 끝까지 닿는다. 바닐라 버튼의
// 맨 바깥 1px(평소 검정, 마우스를 올리면 흰색)은 그대로 둔다 — 어두운 띠 위에서는 평소에 안 보이고 올렸을 때만 흰
// 테두리로 또렷하다(바닐라 그림은 건드리지 않는다).
// 띠(wf_bar)는 버튼 두 줄까지 덮는 높이로 한 장만 굽는다 — 버튼이 한 줄이면 남는 부분은 창 밖이라 잘린다(case11 실측).
//
// 좌표계는 캔버스(본문의 글자 줄)다. 창은 x -5 ~ 580, y -4 ~ 에 놓인다(캔버스 폭 575 → 줄 폭 576 → 위젯 폭 586).
// 글자 줄은 9px, 글자 밑선 = 줄 맨 위 + 7(ko9 는 -2~+7, ko11 은 -4~+7, ko9_low 는 0~+9, ko11_shift 는 0~+11, ko9_u3 은 -5~+4).
// 좌표의 정본은 아래 객체들이다(그림과 layouts.* 가 함께 나온다).
const WF = {
  left: -5, // 창의 왼쪽 끝 = 본문 위젯의 왼쪽 끝(줄은 위젯 안에서 5px 들어가 시작한다)
  top: -4, // 창의 위쪽 끝 = 본문 위젯의 위쪽 끝(위젯의 안쪽 여백 4px)
  canvas: 575, // 캔버스 폭 — 오른쪽 끝에 닿는 그림 때문에 줄 폭은 +1(576), 위젯 폭은 +10(586)
  edge: 6, // 창의 오른쪽 끝 6px: 본문 그림이 닿지 못해 첫 버튼의 라벨이 그린다
  gap: 14, // 본문 끝 → 첫 버튼 줄(바닐라: 위젯 안쪽 여백 4 + 요소 간격 10)
  button: 20,
  rowGap: 2,
  rows: 2, // 띠가 덮는 버튼 줄 수(그보다 많이 놓을 수 없다)
  maxLines: 26, // 끝 띠가 글리프 한 장에 들어가는 한계
  // 버튼 열 폭: 합 + 사이 2px = 창 폭. 열 폭을 전부 같게 둔다(열마다 폭이 다를 때 바닐라가 어떻게 놓는지는 재 보지 않았다).
  columns: { 1: [586], 3: [194, 194, 194], 4: [145, 145, 145, 145] },
  closeLines: 3, // 닫기 단추가 걸친 줄 수
  close: { x: 555, y: 3, s: 17, hitX: 550, hitW: 26 }, // 클릭 영역은 줄 폭(576)을 넘으면 안 된다 — 550 + 26 = 576
  content: { left: 4, right: 572 }, // 안쪽 요소가 놓이는 범위(창 테두리에서 9px)
};
const WF_W = WF.canvas + 1 + 10;
if (WF.left !== -(WF_W - (WF.canvas + 1)) / 2) throw new Error("창의 왼쪽 끝이 본문 위젯의 왼쪽 끝과 다르다");
if (WF.close.hitX + WF.close.hitW !== WF.canvas + 1) throw new Error("닫기 클릭 영역이 줄 폭에서 끝나지 않는다");
if (WF_W !== BANNER.width || WF.edge !== BANNER.edge) throw new Error("헤더 배경의 규격(src/lib/uiBannerCore.mjs)이 창 폭과 다르다");
for (const [n, widths] of Object.entries(WF.columns)) {
  const total = widths.reduce((a, b) => a + b, 0) + WF.rowGap * (widths.length - 1);
  if (widths.length !== Number(n) || total !== WF_W) throw new Error(`버튼 ${n}열의 폭 합(${total})이 창 폭(${WF_W})과 다르다`);
}

// 프로필 헤더(허브와 월드 창이 함께 쓴다) — 어두운 바탕 위에 흰 글자 두 줄, 상자는 없다.
//   얼굴 32px(흰 테두리) · 닉네임(ko11 을 4px 내린 글자) · 역할(밝힌 역할색, 2px 내린 글자)
//   코인 · 용량 = "라벨 값" 한 줄, 용량 막대 = 그 아랫줄. 전부 헤더의 아랫변에서부터 잰 자리에 놓인다.
// 두 가지 높이:
//   높은 것(9줄, 85px) — 배경 사진이 깔린다. 위쪽 절반은 그림만 보이고 통계는 닫기 단추 아래(오른쪽 끝까지).
//   낮은 것(5줄, 49px) — 단색. 통계는 닫기 단추 왼쪽에서 끝난다.
const HEAD = {
  face: { x: 4, px: 4, fromBottom: 41 },
  name: { x: 44 },
  quotaW: 125,
  coinW: 100,
  statGap: 18,
  tall: { lines: BANNER.height / LINE + WF.top / LINE, right: WF.content.right },
  compact: { lines: 5, right: WF.close.x - 12 },
};
HEAD.tall.lines = (BANNER.height + WF.top) / LINE; // 85 - 4 = 81px = 9줄
if (!Number.isInteger(HEAD.tall.lines)) throw new Error("헤더 배경의 높이가 글자 줄에 맞지 않는다");

// 허브(건축 대시보드): 헤더 아래에 버튼 묶음 세 줄 — [월드·플롯·스키매틱] [탐방·설정·상점] [웹사이트·디스코드].
// 묶음 하나 = 둥근 카드 한 장을 가는 세로선으로 나눈 것(칸마다 아이콘 16px + 이름 + 오른쪽에 개수).
//   묶음 i = 헤더 아래 둘째 줄부터 글자 다섯 줄(45px)마다. 카드 높이 36, 이름은 카드의 셋째 줄.
const HUB = {
  // 기본 배경 사진: 사이트 메인 배너에서 헤더 비율의 가로 띠를 자른다(top = 원본의 세로 위치).
  // creator 이상인데 포트폴리오 배너가 없는 유저와, 개인 배경 팩을 아직 받지 못한 유저가 이것을 본다.
  banner: { file: "Main_Banner.png", top: 250 },
  group: { x: 4, w: 568, h: 36, pitch: 45, gapLines: 2, sizes: [3, 3, 2] },
  cell: { iconX: 10, iconY: 10, icon: 16, textX: 36, textLine: 2, countPad: 10 },
};

// 월드 창: 낮은 프로필 헤더 · 작업 공간 탭(플롯·스키매틱·월드 — 웹 건축 대시보드와 같다) · 왼쪽 월드 목록 · 오른쪽 상세.
//   작업 공간 탭 y 45~71(글자 줄 5~7): 흰 띠, 고른 탭 = 옅은 초록 바탕 + 3px 밑줄(웹과 같다). 오른쪽 끝에 '+ 새 월드'.
//   목록 카드   y 78~227: 탭 i = y 81+18i 부터 두 줄(7칸), 쪽 넘김 = 23~24번 줄
//   상세        이름 9번 줄 · 하위 탭(정보·멤버·환경 설정) 11번 줄 · 가는 선 y 111 부터 18px 마다 여섯 줄(두 열)
//               줄 k 의 글자 = 13+2k 번 줄. 맨 아래 25번 줄 = 쪽 넘김·안내.
const WIN = {
  lines: 26,
  ws: { y: 45, h: 27, x: 4, w: 120, gap: 4, iconX: 10, iconY: 6, icon: 14, textX: 30, textLine: 6, countPad: 10 },
  list: { x: 4, y: 78, w: 158, h: 150 },
  tab: { x: 8, w: 150, h: 16, y: 81, pitch: 18, count: 7, iconX: 13, iconY: 3, icon: 12, textX: 31, textRight: 152 },
  pager: { x: 8, w: 150, centerX: 83, line: 23, lines: 2, textLine: 24 },
  head: { x: 170, right: 572, nameLine: 9 },
  sub: { x: 170, line: 11, gap: 18 },
  rows: { y: 111, pitch: 18, count: 6, cols: [170, 377], colW: 195, textLine: 13 },
  footLine: 25,
};
if (HUB.group.pitch % LINE !== 0 || WIN.tab.pitch % LINE !== 0 || WIN.rows.pitch % LINE !== 0) throw new Error("묶음·탭·줄의 간격은 글자 줄(9px)의 배수여야 한다");
if (WIN.tab.y % LINE !== 0 || WIN.ws.y % LINE !== 0) throw new Error("탭은 글자 줄의 맨 위에서 시작해야 한다");
if (HUB.group.x + HUB.group.w !== WF.content.right) throw new Error("허브의 오른쪽 끝이 창의 안쪽 여백과 다르다");
if (WIN.rows.cols[1] + WIN.rows.colW !== WF.content.right || WIN.head.right !== WF.content.right) throw new Error("월드 창의 오른쪽 끝이 창의 안쪽 여백과 다르다");

/** 허브의 글자 줄 수: 헤더 + 여백 + 묶음들. */
const hubLines = (headLines) => headLines + HUB.group.gapLines + HUB.group.sizes.length * (HUB.group.pitch / LINE);

/**
 * 화면마다의 창: 글자 줄 수, 머리(헤더)의 높이(창 맨 위에서 머리 끝까지), 머리의 바탕.
 *   hub  = 허브(배경 사진 헤더 — creator 이상)   hubs = 허브(단색 헤더)   win = 월드 창(단색 헤더 + 작업 공간 탭 띠)
 */
const FRAMES = {
  hub: { lines: hubLines(HEAD.tall.lines), headH: HEAD.tall.lines * LINE - WF.top, headColor: BANNER.base },
  hubs: { lines: hubLines(HEAD.compact.lines), headH: HEAD.compact.lines * LINE - WF.top, headColor: C.headSolid },
  win: { lines: WIN.lines, headH: HEAD.compact.lines * LINE - WF.top, headColor: C.headSolid, band: { y: WIN.ws.y, h: WIN.ws.h } },
};
for (const [key, f] of Object.entries(FRAMES)) {
  if (f.lines > WF.maxLines) throw new Error(`창 '${key}' 의 글자 줄이 ${f.lines}개다 — 끝 띠가 글리프 한 장(256px)에 들어가려면 ${WF.maxLines}개까지`);
}
if (FRAMES.hub.headH !== BANNER.height) throw new Error("허브의 높은 헤더가 배경 사진의 높이와 다르다");

const svgFill = (S) => (x, y, w, h, color) => `<rect x="${x * S}" y="${y * S}" width="${w * S}" height="${h * S}" fill="${color}"/>`;
const svgBox = (S) => (x, y, w, h, r, fill, stroke) =>
  `<rect x="${(x + 0.5) * S}" y="${(y + 0.5) * S}" width="${(w - 1) * S}" height="${(h - 1) * S}" rx="${r * S}" fill="${fill}" stroke="${stroke}" stroke-width="${S}"/>`;
const svgWrap = (S) => (w, h, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w * S}" height="${h * S}">${inner}</svg>`;

/** 창의 한 열(폭 w, 그림 좌표)을 위에서 아래로 칠한다 — 창 틀과 오른쪽 끝 띠가 같은 규칙으로 그려지게. */
function paintFrameColumns(im, w, { lines, headH, headColor, band }, rightEdge) {
  const bodyH = lines * LINE - WF.top;
  im.fill(0, 0, w, bodyH, C.wfBg);
  // 바깥 선: 왼쪽(틀) 또는 오른쪽(끝 띠) 1px. 머리(어두운 바탕)에는 긋지 않는다.
  im.fill(rightEdge ? w - 1 : 0, headH, 1, bodyH - headH, C.winEdge);
  im.fill(0, 0, w, headH, headColor);
  if (band) {
    // 작업 공간 탭이 놓이는 흰 띠와 그 아래 선.
    const y = band.y - WF.top;
    im.fill(0, y, w, band.h - 1, C.card).fill(0, y + band.h - 1, w, 1, C.border);
    im.fill(rightEdge ? w - 1 : 0, y, 1, band.h, C.winEdge);
  }
}

/** 창 틀(1배): 바탕 · 머리 · 바깥 선. 평평한 색과 1px 선뿐이라 4배가 필요 없다(글리프 3장으로 끝난다). */
function wfFrameImg(frame) {
  const w = WF_W - WF.edge;
  const im = new Img(w, frame.lines * LINE - WF.top);
  paintFrameColumns(im, w, frame, false);
  return im;
}

/** 버튼 줄 바탕(1배): 본문 아래로 내려 그린다. 밝은 바탕(버튼 위 여백) + 어두운 띠(그 위에 바닐라 버튼이 놓인다). */
function wfBarImg() {
  const w = WF_W - WF.edge;
  const h = WF.gap + WF.rows * WF.button + (WF.rows - 1) * WF.rowGap;
  const im = new Img(w, h).fill(0, 0, w, h, C.wfFoot);
  im.fill(0, 0, w, WF.gap - 1, C.wfBg).fill(0, 0, 1, WF.gap - 1, C.winEdge);
  return im;
}

/**
 * 창의 오른쪽 끝 띠(1배): 창 맨 위부터 첫 버튼 줄의 위까지 한 장. 첫 버튼의 라벨에 얹는다. 창 틀과 같은 화면의 것이어야 한다.
 * 버튼 줄 자체는 그리지 않는다 — 그 자리는 그 줄의 맨 오른쪽 버튼이 차지하고, 띠가 덮으면 그 버튼의 테두리(마우스를
 * 올렸을 때의 흰 선)가 가려진다(버튼이 한 열이면 첫 버튼이 곧 맨 오른쪽 버튼이다).
 */
function wfEdgeImg(frame) {
  const w = WF.edge;
  const footTop = frame.lines * LINE - WF.top + WF.gap - 1; // 어두운 띠가 시작하는 줄(그림 좌표)
  const im = new Img(w, footTop + 1);
  paintFrameColumns(im, w, frame, true);
  im.fill(0, frame.lines * LINE - WF.top, w, WF.gap - 1, C.wfBg).fill(w - 1, frame.lines * LINE - WF.top, 1, WF.gap - 1, C.winEdge);
  im.fill(0, footTop, w, 1, C.wfFoot);
  return im;
}

/** 닫기 단추(4배): 둥근 칸 + X. */
function wfCloseSvg() {
  const S = 4;
  const s = WF.close.s;
  const a = 5.5;
  return svgWrap(S)(s, s, [
    svgBox(S)(0, 0, s, s, 5, C.card, C.border),
    `<path d="M${a * S} ${a * S}L${(s - a) * S} ${(s - a) * S}M${(s - a) * S} ${a * S}L${a * S} ${(s - a) * S}" stroke="${C.ink}" stroke-width="${1.6 * S}" stroke-linecap="round" fill="none"/>`,
  ].join(""));
}

/**
 * 버튼 면(1배) — 바닐라 버튼(높이 20)의 맨 바깥 1px 만 남기고 안쪽을 덮는다. 위 1px 은 밝은 선, 아래 2px 은 그늘.
 * 모서리는 깎지 않는다 — 깎으면 그 자리로 바닐라 버튼의 회색 면이 비친다(case11).
 */
function buttonFaceImg(w, primary) {
  const h = WF.button - 2;
  const im = new Img(w, h).fill(0, 0, w, h, primary ? C.world : C.btnDark);
  im.fill(0, 0, w, 1, primary ? C.btnGreenHi : C.btnDarkHi);
  im.fill(0, h - 2, w, 2, primary ? C.worldHover : C.btnDarkLo);
  return im;
}

/**
 * lucide 선 아이콘(웹이 쓰는 것과 같은 그림)의 도형들 — 24×24 좌표계의 SVG 조각.
 * 긴 도형은 파일 안에서 여러 줄로 적혀 있다(`[` 다음에 줄바꿈) — 정규식이 그 공백을 받아야 도형이 빠지지 않는다.
 */
function lucideNodes(name) {
  const src = fs.readFileSync(path.join(ROOT, "node_modules", "lucide-react", "dist", "esm", "icons", `${name}.mjs`), "utf8");
  const block = src.match(/const __iconNode = \[([\s\S]*?)\];/);
  if (!block) throw new Error(`lucide 아이콘을 읽지 못했다: ${name}`);
  const nodes = [...block[1].matchAll(/\[\s*"(\w+)",\s*\{([^}]*)\}\s*\]/g)].map(([, tag, attrs]) => {
    const pairs = [...attrs.matchAll(/(\w+):\s*"([^"]*)"/g)].filter(([, k]) => k !== "key").map(([, k, v]) => `${k}="${v}"`);
    return `<${tag} ${pairs.join(" ")}/>`;
  });
  if (nodes.length === 0) throw new Error(`lucide 아이콘이 비어 있다: ${name}`);
  return nodes.join("");
}

/** lucide 아이콘 한 장(흰색 — 서버가 글자색으로 물들인다). */
function lucideSvg(name, px, strokeWidth = 2) {
  const S = 4;
  return svgWrap(S)(px, px, `<g transform="scale(${(px / 24) * S})" fill="none" stroke="#ffffff" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${lucideNodes(name)}</g>`);
}

/** 월드 아이콘 목록(키 → 파일) — 웹과 같은 목록을 쓴다(src/lib/worldIcons.ts). */
function worldIconFiles() {
  const src = fs.readFileSync(path.join(ROOT, "src", "lib", "worldIcons.ts"), "utf8");
  const out = [...src.matchAll(/\{\s*key:\s*"([a-z_]+)",\s*label:\s*"[^"]*",\s*src:\s*"\/world-icons\/([A-Za-z_]+\.png)"\s*\}/g)].map(([, key, file]) => ({ key, file }));
  if (out.length === 0) throw new Error("월드 아이콘 목록을 읽지 못했다(src/lib/worldIcons.ts)");
  return out;
}

async function worldIcon(file, px) {
  const S = 4;
  const { data, info } = await sharp(path.join(ROOT, "public", "world-icons", file))
    .resize(px * S, px * S, { kernel: "lanczos3", fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Img(info.width, info.height, data);
}

/** 선 아이콘: 이름(= 서버가 쓰는 글리프 이름의 뒷부분) → lucide 아이콘. 전부 흰색으로 굽고 서버가 물들인다. */
const HUB_ICONS = {
  worlds: "earth", plots: "land-plot", schematics: "layers", explore: "compass", settings: "settings", shop: "shopping-bag",
  site: "globe", discord: "message-circle",
};
const WS_ICONS = { plots: "land-plot", schematics: "layers", worlds: "earth" };

/** 묶음 카드 안의 칸들(카드 왼쪽에서의 x 와 폭). 칸 사이에는 1px 세로선이 있다. */
function groupCells(n) {
  const inner = HUB.group.w - (n - 1);
  const base = Math.floor(inner / n);
  const out = [];
  let x = 0;
  for (let i = 0; i < n; i++) {
    const w = base + (i < inner - base * n ? 1 : 0);
    out.push({ x, w });
    x += w + 1;
  }
  return out;
}

/** 묶음 카드(4배): 둥근 카드 한 장을 가는 세로선으로 n 칸으로 나눈 것. */
function groupCardSvg(n) {
  const S = 4;
  const G = HUB.group;
  const lines = groupCells(n).slice(1).map((c) => svgFill(S)(c.x - 1, 6, 1, G.h - 12, C.line));
  return svgWrap(S)(G.w, G.h, svgBox(S)(0, 0, G.w, G.h, 6, C.card, C.border) + lines.join(""));
}

/** 켜고 끄는 스위치(4배, 16×9): 켜짐 = 초록 바탕에 흰 손잡이가 오른쪽, 꺼짐 = 회색 바탕에 왼쪽. */
function switchSvg(on) {
  const S = 4;
  const w = 16;
  const h = 9;
  return svgWrap(S)(w, h,
    `<rect width="${w * S}" height="${h * S}" rx="${(h / 2) * S}" fill="${on ? C.world : C.switchOff}"/>` +
    `<circle cx="${(on ? w - h / 2 : h / 2) * S}" cy="${(h / 2) * S}" r="${(h / 2 - 1.5) * S}" fill="#ffffff"/>`);
}

/** 서버가 읽는 좌표 표(캔버스 좌표) — 창 틀. 키 이름은 WindowFrame 과의 계약이다. */
function wfLayout() {
  const out = {
    w: WF.canvas, closeLines: WF.closeLines,
    // 창 그림(wf_frame_*·wf_bar)을 놓는 x 와, 첫 버튼의 라벨이 그리는 오른쪽 끝 띠(wf_edge_*)의 x.
    "frame.x": WF.left, "edge.x": WF.left + WF_W - WF.edge, "button.rows": WF.rows,
    "close.x": WF.close.x, "close.hitX": WF.close.hitX, "close.hitW": WF.close.hitW,
    "content.left": WF.content.left, "content.right": WF.content.right,
    // 버튼 격자의 왼쪽 끝 = 창의 왼쪽 끝(격자 폭 = 창 폭).
    "button.left": WF.left,
  };
  for (const [n, widths] of Object.entries(WF.columns)) widths.forEach((w, i) => { out[`button.${n}.${i}`] = w; });
  return out;
}

const lineAt = (y) => Math.floor(y / LINE);

/** 프로필 헤더의 좌표 표(높은 것 · 낮은 것). 키 이름은 ProfileHeader 와의 계약이다. */
function headLayout({ lines, right }) {
  const H = HEAD;
  const faceY = lines * LINE - H.face.fromBottom;
  const quotaX = right - H.quotaW;
  const coinRight = quotaX - H.statGap;
  const coinX = coinRight - H.coinW;
  return {
    lines,
    "face.x": H.face.x, "face.line": lineAt(faceY), "face.px": H.face.px,
    "name.x": H.name.x, "name.line": lines - 4, "name.right": coinX - 12, "role.line": lines - 2,
    "stat.line": lines - 3, "gauge.line": lines - 2,
    "coin.x": coinX, "coin.right": coinRight, "quota.x": quotaX, "quota.right": right, "gauge.w": H.quotaW,
  };
}

/** 허브의 좌표 표(헤더의 줄 수만 다르고 나머지는 같다). 키 이름은 HubWindow 와의 계약이다. */
function hubLayout(headLines) {
  const G = HUB.group;
  const out = {
    lines: hubLines(headLines), headLines,
    groups: G.sizes.length, "group.x": G.x, "group.w": G.w, "group.lines": G.pitch / LINE,
    "cell.iconX": HUB.cell.iconX, "cell.textX": HUB.cell.textX, "cell.textLine": HUB.cell.textLine, "cell.countPad": HUB.cell.countPad,
  };
  G.sizes.forEach((n, i) => {
    out[`group.${i}.line`] = headLines + G.gapLines + i * (G.pitch / LINE);
    out[`group.${i}.cells`] = n;
  });
  for (const n of new Set(G.sizes)) {
    groupCells(n).forEach((c, j) => {
      out[`cell.${n}.${j}.x`] = G.x + c.x;
      out[`cell.${n}.${j}.w`] = c.w;
    });
  }
  return out;
}

/** 월드 창의 좌표 표. 키 이름은 WorldWindow 와의 계약이다. */
function winLayout() {
  const W = WIN;
  const out = {
    lines: W.lines, headLines: HEAD.compact.lines,
    "ws.line": lineAt(W.ws.y), "ws.lines": W.ws.h / LINE, "ws.w": W.ws.w, "ws.count": Object.keys(WS_ICONS).length,
    "ws.iconX": W.ws.iconX, "ws.textX": W.ws.textX, "ws.textLine": W.ws.textLine, "ws.countPad": W.ws.countPad,
    "list.x": W.list.x, "list.line": lineAt(W.list.y), "list.right": W.list.x + W.list.w,
    "tab.count": W.tab.count, "tab.x": W.tab.x, "tab.w": W.tab.w, "tab.firstLine": lineAt(W.tab.y), "tab.lines": W.tab.pitch / LINE,
    "tab.iconX": W.tab.iconX, "tab.textX": W.tab.textX, "tab.textRight": W.tab.textRight,
    "pager.line": W.pager.line, "pager.lines": W.pager.lines, "pager.textLine": W.pager.textLine,
    "pager.x": W.pager.x, "pager.w": W.pager.w, "pager.centerX": W.pager.centerX,
    "head.x": W.head.x, "head.right": W.head.right, "head.nameLine": W.head.nameLine,
    "sub.x": W.sub.x, "sub.line": W.sub.line, "sub.gap": W.sub.gap,
    "rows.count": W.rows.count, "rows.cols": W.rows.cols.length, "rows.colW": W.rows.colW,
    "rows.ruleLine": lineAt(W.rows.y), "rows.lines": W.rows.pitch / LINE, "rows.textLine": W.rows.textLine,
    "foot.line": W.footLine,
    "content.center": (W.rows.cols[0] + W.head.right) / 2,
  };
  for (let i = 0; i < out["ws.count"]; i++) out[`ws.${i}.x`] = W.ws.x + i * (W.ws.w + W.ws.gap);
  W.rows.cols.forEach((x, i) => { out[`rows.col.${i}`] = x; });
  return out;
}

/**
 * 흰 캡슐의 좌우 끝(고해상도). 가운데는 흰 조각으로 채우고 전체를 글자색으로 물들여 임의 폭·임의 색 캡슐을 만든다
 * (역할 칩 = 높이 13, 게이지 채움 = 높이 5).
 */
async function capsuleCaps(h) {
  const S = 4;
  const cap = Math.ceil(h / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * cap * S}" height="${h * S}"><rect width="${2 * cap * S}" height="${h * S}" rx="${(h / 2) * S}" fill="#ffffff"/></svg>`;
  const full = await Img.fromSvg(svg);
  return { left: full.crop(0, 0, cap * S, h * S), right: full.crop(cap * S, 0, cap * S, h * S) };
}

function hitBands(h) {
  const im = new Img(198, h);
  im.fill(0, 0, 66, h, C.red).fill(66, 0, 66, h, C.green).fill(132, 0, 66, h, C.blue);
  im.fill(65, 0, 1, h, C.dark).fill(131, 0, 1, h, C.dark);
  return im;
}

function ruler() {
  const im = new Img(512, 9);
  for (let x = 0; x < 512; x++) {
    const band = Math.floor(x / 10) % 2 === 0 ? C.card : C.line;
    im.fill(x, 0, 1, 9, band);
    if (x % 50 === 0) im.fill(x, 0, 1, 9, C.accent);
    else if (x % 10 === 0) im.fill(x, 5, 1, 4, C.ink);
  }
  return im;
}

function probe(w, h) {
  const im = new Img(w, h).panel(0, 0, w, h, C.card, C.ink);
  for (let y = 10; y < h; y += 10) for (let x = 10; x < w; x += 10) im.px(x, y, C.border);
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  im.fill(cx - 6, cy, 13, 1, C.accent).fill(cx, cy - 6, 1, 13, C.accent);
  for (const [x, y, sx, sy] of [[2, 2, 1, 1], [w - 3, 2, -1, 1], [2, h - 3, 1, -1], [w - 3, h - 3, -1, -1]]) {
    for (let i = 0; i < 8; i++) im.px(x + sx * i, y, C.world).px(x, y + sy * i, C.world);
  }
  return im;
}

async function build() {
  fs.rmSync(OUT, { recursive: true, force: true });

  // 1) 겹침 순서·그림자
  await addGlyph("sq_red", solid(40, 18, C.red, "#8f2f27"));
  await addGlyph("sq_blue", solid(40, 18, C.blue, "#27478f"));
  await addGlyph("panel_dark", solid(120, 18, C.dark));
  await addGlyph("panel_light", solid(120, 18, C.card, C.border));

  // 2) 줄 격자·정렬
  await addGlyph("strip_a", solid(200, LINE, C.world));
  await addGlyph("strip_b", solid(200, LINE, C.plotSoft));
  await addGlyph("strip_a8", solid(200, LINE, C.world), { yTop: -1 });
  await addGlyph("strip_b8", solid(200, LINE, C.plotSoft), { yTop: -1 });
  const tall = new Img(10, 54);
  for (let i = 0; i < 6; i++) tall.fill(0, i * LINE, 10, LINE, i % 2 === 0 ? C.accent : C.dark);
  await addGlyph("tall_ref", tall);
  await addGlyph("pyr_100", solid(100, LINE, C.plot));
  await addGlyph("pyr_100b", solid(100, LINE, C.plotSoft));
  await addGlyph("pyr_150", solid(150, LINE, C.schem));
  await addGlyph("pyr_200", solid(200, LINE, C.world));

  // 3) 클릭·호버 히트 판정
  await addGlyph("hit3", hitBands(LINE));
  // 세 줄 높이 그림을 "맨 아랫줄에 얹고 위로 두 줄 올려" 그린다 — 윗줄의 클릭 영역보다 나중에 그려지게 하려는 것.
  await addGlyph("hit_tall_up", hitBands(LINE * 3), { yTop: -LINE * 2 });

  // 5) 한글 폰트 폭 검증용 자(양끝 눈금 + 밑줄 조각)
  await addGlyph("tick", solid(1, 13, C.accent), { yTop: -2 });
  for (let i = 0; i < 8; i++) await addGlyph(`ul_${1 << i}`, solid(1 << i, 1, C.accent), { yTop: 11 });

  // 6) 화면 크기 측정
  await addComposite("ruler", ruler());
  await addComposite("probe_s", probe(240, 90));
  await addComposite("probe_m", probe(300, 108));
  await addComposite("probe_l", probe(360, 135));

  // 9) 내정보 카드 데모
  const c1 = card1x();
  await addGlyph("card1x", c1);
  await addComposite("card4x", await Img.fromSvg(card4xSvg()), { scale: 4, tile: 64 });
  // 역할 칩: 1번 줄(y=9)에 얹고 4px 위로 올려 y=5 에서 시작한다(라벨 글자 y 7~16 을 위아래 2px 로 감싼다).
  const chips = { admin: "#9b4dff", official: "#2fae46", creator: "#3b82f6", lite: "#0284c7", user: "#7d7d7d" };
  for (const [role, hex] of Object.entries(chips)) await addGlyph(`chip_${role}`, chip(hex), { yTop: -4 });
  // 용량 바 채움: 10번 줄(y=90)에 얹어 y=91 에서 시작(바 안쪽 5px). 1·2·4…64 조각을 이어 붙여 임의 폭을 만든다.
  for (let i = 0; i < 7; i++) await addGlyph(`g_${1 << i}`, solid(1 << i, 5, C.world), { yTop: 1 });
  // 얼굴 8×8: 스킨 픽셀 하나를 4×4 흰 블록으로 찍고 글자색으로 물들인다. 첫 줄에 얹고 y=8+4k 로 내린다.
  for (let k = 0; k < 8; k++) await addGlyph(`px_${k}`, solid(4, 4, "#ffffff"), { yTop: 8 + 4 * k });

  // ── 실제 화면용 부품(새 글리프는 항상 맨 뒤에 붙인다 — 앞쪽 글자 코드가 밀리지 않게) ──
  // 내정보 카드 배경 두 장(연동됨 / 미연동).
  await addComposite("profile_card", await Img.fromSvg(profileCardSvg(true)), { scale: 4, tile: 64 });
  await addComposite("profile_card_blank", await Img.fromSvg(profileCardSvg(false)), { scale: 4, tile: 64 });
  // 알약 칩: 흰 양 끝(고해상도) + 흰 가운데 조각. 글자 줄에 얹고 4px 위로 올려, 9px 글자를 위아래 2px 로 감싼다.
  const pill = await capsuleCaps(13);
  await addGlyph("pill_l", pill.left, { yTop: -4, scale: 4 });
  await addGlyph("pill_r", pill.right, { yTop: -4, scale: 4 });
  for (let i = 0; i < 7; i++) await addGlyph(`pill_${1 << i}`, solid(1 << i, 13, "#ffffff"), { yTop: -4 });
  // 게이지 채움: 흰 조각을 상태색으로 물들인다. 글자 줄에 얹어 1px 아래(=바 테두리 안쪽)에서 시작한다.
  // 바가 둥글어서 채움도 양 끝을 둥글게 둔다(네모난 조각만 쓰면 바의 둥근 테두리를 덮어 버린다).
  for (let i = 0; i < 8; i++) await addGlyph(`fill_${1 << i}`, solid(1 << i, 5, "#ffffff"), { yTop: 1 });
  const fill = await capsuleCaps(5);
  await addGlyph("fill_l", fill.left, { yTop: 1, scale: 4 });
  await addGlyph("fill_r", fill.right, { yTop: 1, scale: 4 });

  // 목록 카드 조각. 두 줄짜리 카드를 한 장 그려 머리·줄·꼬리를 잘라 낸다.
  {
    const S = 4;
    const P = LIST;
    if (P.pitch !== 2 * LINE) throw new Error("목록 줄 간격은 글자 두 줄(18px)이어야 한다");
    const cardH = P.top + P.pitch * 2 + P.tail;
    const withLines = await Img.fromSvg(listCardSvg(2, true));
    const noLines = await Img.fromSvg(listCardSvg(2, false));
    // 줄 조각은 항목 글자 줄의 바로 윗줄에 얹는다(먼저 그려져야 글자가 그 위에 온다) → 그 줄 맨 위에서 이만큼 내린다.
    const rowY = P.top - LINE * (P.firstLine - 1);
    // 꼬리는 맨 마지막 줄(마지막 항목의 글자 줄 다음 줄)에 얹는다. 버튼 알약은 그 줄 맨 위에서 끝나므로 겹치지 않는다.
    const bottomY = P.top + P.tail - P.bottom - LINE * (P.firstLine - 1);
    if (rowY < 0 || bottomY < 0) throw new Error("목록 카드 조각이 얹는 줄보다 위에서 시작한다(먼저 그려진 글자를 덮는다)");
    if (bottomY < 1) throw new Error("꼬리가 마지막 버튼 알약(그 줄 맨 위까지 내려온다)을 덮는다");
    if (P.bottom < P.tail) throw new Error("꼬리가 마지막 줄 조각 아래를 다 덮지 못한다");
    if ((P.top + P.tail) % LINE !== 0) throw new Error("목록 카드 높이가 글자 줄(9px)의 배수가 아니다 — 카드 아래에 빈 띠가 남는다");
    await addComposite("list_top", withLines.crop(0, 0, P.w * S, P.top * S), { scale: 4, tile: 64 });
    await addComposite("list_row", withLines.crop(0, P.top * S, P.w * S, P.pitch * S), { scale: 4, tile: 64, yTop: rowY });
    await addComposite("list_gap", noLines.crop(0, P.top * S, P.w * S, P.pitch * S), { scale: 4, tile: 64, yTop: rowY });
    await addComposite("list_bottom", withLines.crop(0, (cardH - P.bottom) * S, P.w * S, P.bottom * S), { scale: 4, tile: 64, yTop: bottomY });
  }
  // 역할색 점: 흰 원(7×7)을 물들인다. 글자 줄에 얹고 1px 위로 올리면 9px 글자(-2 ~ +7)의 한가운데에 온다.
  await addGlyph("dot7", await Img.fromSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><circle cx="14" cy="14" r="14" fill="#ffffff"/></svg>`), { yTop: -1, scale: 4 });

  // 목록 카드의 높은 줄과 막대 틀(일일 퀘스트 화면). 새 글리프라 맨 뒤에 붙인다 — 앞쪽 글자 코드가 밀리지 않게.
  {
    const S = 4;
    const P = LIST;
    if (P.tall !== 3 * LINE) throw new Error("목록의 높은 줄은 글자 세 줄(27px)이어야 한다");
    const tall = await Img.fromSvg(listCardSvg(2, true, P.tall));
    // 보통 줄 조각과 같은 자리에 얹는다(그 항목의 첫 줄, 구분선이 카드 y=top 에 오게).
    await addComposite("list_row3", tall.crop(0, P.top * S, P.w * S, P.tall * S), { scale: 4, tile: 64, yTop: P.top - LINE * (P.firstLine - 1) });
    // 막대 틀: 글자 줄 맨 위에서 시작(내정보 카드의 용량 바와 같은 모양·같은 세로 위치).
    const track = `<svg xmlns="http://www.w3.org/2000/svg" width="${P.gauge.w * S}" height="${7 * S}"><rect x="${0.5 * S}" y="${0.5 * S}" width="${(P.gauge.w - 1) * S}" height="${6 * S}" rx="${3.5 * S}" fill="${C.track}" stroke="${C.trackEdge}" stroke-width="${S}"/></svg>`;
    await addComposite("gauge_track", await Img.fromSvg(track), { scale: 4, tile: 64 });
  }

  // ── 보이지 않는 클릭 조각(1·2·4…256px × 한 줄). 새 글리프라 맨 뒤에 붙인다 — 앞쪽 글자 코드가 밀리지 않게. ──
  // 간격 글자만으로 만든 클릭 영역은 "그 줄에 그림이 있는 범위" 안에서만 눌린다(인게임 실측, case12: 탭의 아이콘·글자
  // 근처만 눌렸다 — 클라이언트가 줄마다 '보이는 글리프를 감싼 사각형' 밖의 클릭은 검사하지 않는다).
  // 그래서 클릭 영역 자체를 진짜 글리프로 만든다: 완전히 투명하되 맨 오른쪽 위 한 픽셀만 알파 1(보이지 않는다)이라
  // 폭이 그대로 잡힌다. 서버는 이 조각들을 이어 붙여 임의 폭을 채운다(UiLine.hit).
  for (let i = 0; i <= 8; i++) {
    const w = 1 << i;
    await addGlyph(`ghost_${w}`, new Img(w, LINE).px(w - 1, 0, "#ffffff", 1));
  }

  // ── 넓은 창(새 디자인 v6) 부품 ──
  {
    const S = 4;
    const box = svgBox(S);
    const wrap = svgWrap(S);

    // 창 틀: 첫 줄에 얹고 위젯의 안쪽 여백만큼 올린다 — 가장 먼저 그려져 그 위에 모든 것이 올라온다.
    // 오른쪽 끝 띠: 첫 버튼의 라벨에 얹는다. 라벨의 글자 줄은 버튼 위 +6 = 본문 끝 + gap + 6 이므로, 창 맨 위까지 그만큼 올린다.
    for (const [key, frame] of Object.entries(FRAMES)) {
      await addComposite(`wf_frame_${key}`, wfFrameImg(frame), { tile: 256, yTop: WF.top });
      await addGlyph(`wf_edge_${key}`, wfEdgeImg(frame), { yTop: WF.top - (frame.lines * LINE + WF.gap + 6) });
    }
    // 버튼 줄이 둘 이상일 때, 줄 사이 2px 의 오른쪽 끝 조각: 그 줄의 첫 버튼 라벨에 얹는다(버튼 위 -2 = 글자 줄 위 -8).
    await addGlyph("wf_edge_gap", solid(WF.edge, WF.rowGap, C.wfFoot), { yTop: -(6 + WF.rowGap) });
    // 버튼 줄 바탕: 마지막 글자 줄에 얹고 그 아래로 내려 그린다(줄 맨 위에서 9px) — 본문 위젯 밖이라, 뒤에 그려지는 바닐라 버튼이 그 위에 올라온다.
    await addComposite("wf_bar", wfBarImg(), { tile: 256, yTop: LINE });
    await addGlyph("wf_close", await Img.fromSvg(wfCloseSvg()), { scale: 4, yTop: WF.close.y });

    // 버튼 면(바닐라 버튼 폭 − 2, 열 폭마다 한 벌). 라벨은 "버튼 위 +6 에서 시작하는 글자 줄"이므로, 버튼 위 +1 에 오게 5px 올린다.
    // 한 열짜리 버튼은 256px 를 넘어 조각으로 나뉜다.
    for (const w of [...new Set(Object.values(WF.columns).flat())].sort((a, b) => a - b)) {
      await addComposite(`btn_p_${w}`, buttonFaceImg(w - 2, true), { tile: 256, yTop: -5 });
      await addComposite(`btn_d_${w}`, buttonFaceImg(w - 2, false), { tile: 256, yTop: -5 });
    }

    // ── 헤더 배경 사진(기본) ──
    // 조각의 크기·이름·인코딩은 공용 코어(src/lib/uiBannerCore.mjs)가 정한다 — 웹이 만드는 개인 배경 팩이 같은 경로의
    // PNG 만 갈아 끼우므로, 여기서 등록하는 조각(전진폭)과 한 치도 달라서는 안 된다.
    {
      const src = path.join(ROOT, "public", HUB.banner.file);
      const meta = await sharp(src).metadata();
      const cropH = Math.round((meta.width * BANNER.height) / BANNER.width);
      if (HUB.banner.top + cropH > meta.height) throw new Error("기본 배경 사진을 자를 자리가 원본 밖이다");
      const banner = await renderBanner(sharp, src, { left: 0, top: HUB.banner.top, width: meta.width, height: cropH });
      const whole = new Img(banner.width, banner.height, banner.data);
      const parts = [];
      for (const t of await bannerTilePngs(sharp, banner)) {
        await addGlyph(t.name, whole.crop(t.left, 0, t.width, t.height), { yTop: WF.top, scale: BANNER.scale, png: t.data });
        parts.push({ g: t.name, x: t.left / BANNER.scale });
      }
      composites[BANNER.glyph] = { w: BANNER_BODY_WIDTH, h: BANNER.height, parts };
    }

    // ── 프로필 헤더(허브·월드 창 공용) ──
    const HD = HEAD;
    // 얼굴은 두 높이의 헤더에서 "얹는 줄의 맨 위에서 같은 만큼" 내려와야 글리프 한 벌로 된다.
    const faceTops = [HD.tall, HD.compact].map((v) => (v.lines * LINE - HD.face.fromBottom) % LINE);
    if (new Set(faceTops).size !== 1) throw new Error("두 헤더에서 얼굴의 세로 위치(줄 안에서의)가 다르다");
    const faceTop = faceTops[0];
    // 얼굴 8×8: 스킨 픽셀 하나를 흰 블록으로 찍고 글자색으로 물들인다. 얼굴이 시작하는 줄에 얹고 행마다 내린다.
    for (let k = 0; k < 8; k++) {
      await addGlyph(`fp_${k}`, solid(HD.face.px, HD.face.px, "#ffffff"), { yTop: faceTop + HD.face.px * k });
    }
    // 얼굴 둘레의 흰 테두리(어두운 바탕·사진 위에서 얼굴이 묻히지 않게). 얼굴보다 사방 1px 크다 — 얼굴과 같은 줄에 얹는다.
    const faceBox = 8 * HD.face.px + 2;
    if (faceTop < 1) throw new Error("얼굴 테두리가 얼굴과 다른 줄에서 시작한다");
    await addGlyph("hub_face", await Img.fromSvg(wrap(faceBox, faceBox, `<rect x="${0.5 * S}" y="${0.5 * S}" width="${(faceBox - 1) * S}" height="${(faceBox - 1) * S}" rx="${2 * S}" fill="none" stroke="#ffffff" stroke-width="${S}"/>`)), { scale: 4, yTop: faceTop - 1 });
    // 용량 막대의 틀(둥근 띠, 반투명한 흰색). 채움(fill_*: 줄 맨 위 +1, 높이 5)과 같은 줄·같은 높이에 놓인다.
    await addComposite("hub_track", await Img.fromSvg(wrap(HD.quotaW, 5, `<rect width="${HD.quotaW * S}" height="${5 * S}" rx="${2.5 * S}" fill="#ffffff" fill-opacity=".3"/>`)), { scale: 4, tile: 64, yTop: 1 });

    // ── 허브: 버튼 묶음 ──
    const H = HUB;
    for (const n of [...new Set(H.group.sizes)].sort()) {
      await addComposite(`hub_group${n}`, await Img.fromSvg(groupCardSvg(n)), { scale: 4, tile: 64 });
    }
    // 칸 아이콘(16px 선 아이콘, 흰색 — 서버가 한 가지 색으로 물들인다): 카드의 세로 가운데.
    for (const [key, icon] of Object.entries(HUB_ICONS)) {
      await addGlyph(`hub_ic_${key}`, await Img.fromSvg(lucideSvg(icon, H.cell.icon, 1.9)), { scale: 4, yTop: H.cell.iconY });
    }

    // ── 월드 창 ──
    const W = WIN;
    // 작업 공간 탭: 고른 탭의 바탕(옅은 초록 + 3px 밑줄 — 웹의 탭과 같다)과 아이콘.
    await addComposite("ws_on", await Img.fromSvg(wrap(W.ws.w, W.ws.h,
      `<rect width="${W.ws.w * S}" height="${W.ws.h * S}" fill="${C.worldSoft}"/><rect y="${(W.ws.h - 3) * S}" width="${W.ws.w * S}" height="${3 * S}" fill="${C.world}"/>`)), { scale: 4, tile: 64 });
    for (const [key, icon] of Object.entries(WS_ICONS)) {
      await addGlyph(`ws_ic_${key}`, await Img.fromSvg(lucideSvg(icon, W.ws.icon, 1.9)), { scale: 4, yTop: W.ws.iconY });
    }
    await addComposite("win_list", await Img.fromSvg(wrap(W.list.w, W.list.h, box(0, 0, W.list.w, W.list.h, 8, C.card, C.border))), { scale: 4, tile: 64, yTop: W.list.y % LINE });
    // 고른 탭(초록 카드): 탭의 첫 줄에 얹고 1px 내린다(탭 18px 안에 위아래 1px 씩 띄운 16px 카드).
    await addComposite("tab_on", await Img.fromSvg(wrap(W.tab.w, W.tab.h, `<rect width="${W.tab.w * S}" height="${W.tab.h * S}" rx="${4 * S}" fill="${C.world}"/>`)), { scale: 4, tile: 64, yTop: (W.tab.pitch - W.tab.h) / 2 });
    // 상세의 줄 사이 가는 선(1배, 한 열 폭): 줄이 시작하는 글자 줄에 얹는다(줄마다 같은 만큼 내려온다).
    await addGlyph("win_rule", solid(W.rows.colW, 1, C.line), { yTop: W.rows.y % LINE });
    // 하위 탭의 밑줄 조각(2px, 흰색 — 물들인다): 글자 밑선 아래 3px 에서 시작한다. 1·2·4…128 조각으로 임의 폭을 채운다.
    for (let i = 0; i < 8; i++) await addGlyph(`ub_${1 << i}`, solid(1 << i, 2, "#ffffff"), { yTop: 10 });
    // 스위치(켜짐·꺼짐): 9px 글자(줄 맨 위 -2 ~ +7)와 같은 자리.
    await addGlyph("sw_on", await Img.fromSvg(switchSvg(true)), { scale: 4, yTop: -2 });
    await addGlyph("sw_off", await Img.fromSvg(switchSvg(false)), { scale: 4, yTop: -2 });
    // 월드 아이콘(웹과 같은 블록 그림): 목록의 탭용 12px(탭 첫 줄에 얹어 iconY 만큼 내린다).
    for (const { key, file } of worldIconFiles()) {
      await addGlyph(`wi12_${key}`, await worldIcon(file, W.tab.icon), { scale: 4, yTop: W.tab.iconY });
    }
  }

  // ── 검증용 개인 배경 팩(테스트 서버) ──
  // 웹이 유저의 포트폴리오 배너로 만드는 것과 같은 방법(같은 코어)으로, 저장소에 있는 그림 몇 장을 개인 배경 팩으로 싸 둔다.
  // 테스트 서버가 이것을 내려보내 "배경을 바꾸면 작은 팩만 한 번 받는다"를 인게임에서 확인한다.
  const sampleBanners = {};
  for (const [name, file] of Object.entries({ beige: "default_banner.png", city: path.join("mockups", "voxel_mockup_1.png"), wood: path.join("mockups", "voxel_mockup_2.png") })) {
    const pack = await buildBannerPack(sharp, path.join(ROOT, "public", file));
    sampleBanners[name] = pack;
  }

  // 폰트
  addTtf("Galmuri11.ttf", "galmuri11.ttf", 12, [
    { id: "ko11" },
    { id: "ko11_os2", oversample: 2 },
    { id: "ko11_os4", oversample: 4 },
    { id: "ko11_shift", shift: [0, 4] },
  ]);
  // ko9_low: 같은 글자를 2px 내린 것 — 바닐라 위젯(체크 상자 등) 옆에 쓰는 글자용.
  // 팩 글자는 줄 맨 위보다 2px 위에서 시작해서(-2 ~ +7), 그대로 쓰면 17px 체크 상자의 중심보다 2px 위에 놓인다
  // (인게임 실측, case5: 여섯 줄 모두 정확히 -2px). 캔버스 안의 글자는 그림을 글자에 맞추므로 ko9 를 그대로 쓴다.
  // ko9_u3 · ko9_u1: 3px · 1px 올린 것 — 창의 탭에서 이름과 덧붙임 글자를 2px 띄워 두 줄로 쌓는 데 쓴다
  // (글자 줄은 9px 간격이고 글자도 9px 라, 그냥 연속한 두 줄에 놓으면 위아래 글자가 닿는다).
  addTtf("Galmuri9.ttf", "galmuri9.ttf", 10, [
    { id: "ko9" }, { id: "ko9_os2", oversample: 2 }, { id: "ko9_low", shift: [0, 2] },
    { id: "ko9_u3", shift: [0, -3] }, { id: "ko9_u1", shift: [0, -1] },
  ]);
  addTtf("NeoDunggeunmo.ttf", "neodgm.ttf", 16, [{ id: "neo16" }]);

  files.set(`assets/${NS}/font/ui.json`, json({ providers: [{ type: "space", advances: spaceAdvances }, ...bitmapProviders] }));
  for (const [id, providers] of Object.entries(fontJson)) files.set(`assets/${NS}/font/${id}.json`, json({ providers }));
  // min_format 65(1.21.9) 이상만 선언하면 구형 pack_format·supported_formats 가 필요 없다. 상한은 넉넉히 열어 둔다.
  files.set("pack.mcmeta", json({ pack: { description: "BlockCanvas 다이얼로그 UI PoC", min_format: 65, max_format: 999 } }));

  // 풀어 놓은 팩 + zip
  for (const [name, data] of files) {
    const p = path.join(PACK, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
  const zip = buildZip([...files].map(([name, data]) => ({ name, data })));
  const zipPath = path.join(OUT, "BlockCanvas-UI-PoC.zip");
  fs.writeFileSync(zipPath, zip);
  const sha1 = crypto.createHash("sha1").update(zip).digest("hex");

  const manifest = {
    version: 1,
    packSha1: sha1,
    line: LINE,
    uiFont: `${NS}:ui`,
    spacePos,
    spaceNeg,
    glyphs: Object.fromEntries(Object.entries(glyphs).map(([k, g]) => [k, { c: String.fromCodePoint(g.cp), w: g.w, h: g.h, adv: g.adv }])),
    composites,
    fonts: fontMetrics,
    widthTables,
    layouts: {
      profile: profileLayout(), list: listLayout(), wf: wfLayout(),
      head: headLayout(HEAD.tall), heads: headLayout(HEAD.compact),
      hub: hubLayout(HEAD.tall.lines), hubs: hubLayout(HEAD.compact.lines), win: winLayout(),
    },
  };
  fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
  fs.writeFileSync(MANIFEST, json(manifest));
  // 팩 자체도 플러그인 jar 에 넣는다. 플러그인이 켜질 때 서버 폴더에 <sha1>.zip 으로 내놓고 웹(/api/ui-pack)이 그것을
  // 서빙한다 — 매니페스트(글자 코드·폭 표)와 팩(그림)이 같은 jar 로 함께 움직이므로 서로 어긋날 수 없다.
  fs.writeFileSync(PACK_RESOURCE, zip);

  // 검증용 개인 배경 팩: <sha1>.zip + 이름표(index.json). 테스트 서버가 이 폴더를 그대로 내려보낸다.
  const bannerDir = path.join(OUT, "banners");
  fs.mkdirSync(bannerDir, { recursive: true });
  const bannerIndex = {};
  for (const [name, pack] of Object.entries(sampleBanners)) {
    fs.writeFileSync(path.join(bannerDir, `${pack.sha1}.zip`), pack.zip);
    bannerIndex[name] = pack.sha1;
  }
  fs.writeFileSync(path.join(bannerDir, "index.json"), json(bannerIndex));

  // 미리보기(4배 확대, 최근접) — 그림이 의도대로 나왔는지만 본다. 글자·겹침은 인게임에서 확인한다.
  fs.mkdirSync(PREVIEW, { recursive: true });
  const up = (im, k) => sharp(im.d, { raw: { width: im.w, height: im.h, channels: 4 } }).resize(im.w * k, im.h * k, { kernel: "nearest" }).png().toBuffer();
  fs.writeFileSync(path.join(PREVIEW, "card1x@4x.png"), await up(c1, 4));
  fs.writeFileSync(path.join(PREVIEW, "card4x.png"), await sharp(Buffer.from(card4xSvg())).png().toBuffer());
  fs.writeFileSync(path.join(PREVIEW, "profile_card.png"), await sharp(Buffer.from(profileCardSvg(true))).png().toBuffer());
  fs.writeFileSync(path.join(PREVIEW, "profile_card_blank.png"), await sharp(Buffer.from(profileCardSvg(false))).png().toBuffer());
  fs.writeFileSync(path.join(PREVIEW, "list_card.png"), await sharp(Buffer.from(listCardSvg(3, true))).png().toBuffer());
  fs.writeFileSync(path.join(PREVIEW, "probe_m@2x.png"), await up(probe(300, 108), 2));
  fs.writeFileSync(path.join(PREVIEW, "ruler@2x.png"), await up(ruler(), 2));

  console.log(`glyphs: ${Object.keys(glyphs).length} (composites: ${Object.keys(composites).join(", ")})`);
  console.log(`fonts : ${Object.keys(fontMetrics).join(", ")}`);
  console.log(`zip   : ${path.relative(ROOT, zipPath)}  ${(zip.length / 1024 / 1024).toFixed(2)} MB  sha1=${sha1}`);
  console.log(`manifest: ${path.relative(ROOT, MANIFEST)}`);
}

// PUA 글자가 인코딩 사고 없이 실리도록 비 ASCII 는 \uXXXX 로 내보낸다.
function json(v) {
  return JSON.stringify(v, null, 2).replace(/[\u0080-￿]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")) + "\n";
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
