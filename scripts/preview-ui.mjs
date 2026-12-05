#!/usr/bin/env node
// 다이얼로그 UI 오프라인 미리보기 — 서버가 실제로 보내는 본문(조각 목록)을 게임 없이 PNG 로 그린다.
//
//   1) node scripts/build-ui-poc-pack.mjs                 팩 + 매니페스트
//   2) (MC_SER) gradle test                               화면 테스트가 build/ui-preview/*.json 을 내보낸다
//   3) node scripts/preview-ui.mjs [--scale=3] [--hits]   MC_SER/build/ui-preview/png/*.png
//
// 그림을 손으로 다시 배치하지 않는다. 화면 코드(자바)가 만든 조각을 그대로 읽어, 클라이언트가 하는 대로 그린다:
//   · 한 줄 = 9px. 조각을 왼쪽에서 오른쪽으로 읽고, 나중에 나온 것이 위에 그려진다.
//   · 비트맵 글리프: 윗변 = 줄 맨 위 + (7 - ascent), 크기 = provider 의 height 에 맞춰 축소, 글자색을 곱한다(최근접 샘플링).
//   · TTF 글자: 밑선 = 줄 맨 위 + 7, 글자마다 폭 표의 전진폭만큼 이동한다.
// 이 규칙들은 인게임 실측(2026-12-01)으로 확인한 것이다. 바닐라 기본 폰트 글자는 그리지 않는다(폰트 파일이 없다).
// --hits 를 주면 클릭 영역(경로=분홍, 주소=하늘색)을 반투명으로 덧칠한다.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK = path.join(ROOT, "MC_SER", "ui-pack", "poc", "pack", "assets");
const DATA = path.join(ROOT, "MC_SER", "build", "ui-preview");
const OUT = path.join(DATA, "png"); // 팩 빌더가 ui-pack/poc 를 매번 비우므로, 그림은 데이터 옆에 둔다
const MANIFEST = path.join(ROOT, "MC_SER", "src", "main", "resources", "ui", "poc-manifest.json");

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : true;
};
const S = Number(arg("scale", 3)); // GUI 배율
const SHOW_HITS = Boolean(arg("hits", false));
const LINE = 9;
const BASELINE = 7;
const BACKDROP = [0x1b, 0x1d, 0x1f];

// 팩 폰트를 sharp(librsvg) 가 쓰게 한다. sharp 를 불러오기 전에 정해야 한다.
const fcConf = path.join(os.tmpdir(), "bcui-preview-fontconfig.conf");
fs.writeFileSync(fcConf, `<?xml version="1.0"?>\n<fontconfig><dir>${path.join(PACK, "bcui", "font").replace(/\\/g, "/")}</dir><cachedir>${os.tmpdir().replace(/\\/g, "/")}/bcui-preview-fc-cache</cachedir></fontconfig>\n`);
process.env.FONTCONFIG_FILE = fcConf;
const sharp = (await import("sharp")).default;

const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
const spaces = new Map();
manifest.spacePos.forEach((ch, i) => spaces.set(ch, 1 << i));
manifest.spaceNeg.forEach((ch, i) => spaces.set(ch, -(1 << i)));

const resource = (id, dir) => {
  const [ns, rest] = id.split(":");
  return path.join(PACK, ns, dir, rest);
};

/** TTF 의 패밀리 이름(name 표, nameID 1) — fontconfig 가 이 이름으로 찾는다. */
function familyName(file) {
  const b = fs.readFileSync(file);
  for (let i = 0; i < b.readUInt16BE(4); i++) {
    const o = 12 + i * 16;
    if (b.toString("latin1", o, o + 4) !== "name") continue;
    const t = b.readUInt32BE(o + 8);
    const strings = t + b.readUInt16BE(t + 4);
    let fallback = null;
    for (let r = 0; r < b.readUInt16BE(t + 2); r++) {
      const rec = t + 6 + r * 12;
      if (b.readUInt16BE(rec + 6) !== 1) continue;
      const raw = b.subarray(strings + b.readUInt16BE(rec + 10), strings + b.readUInt16BE(rec + 10) + b.readUInt16BE(rec + 8));
      if (b.readUInt16BE(rec) === 3) {
        const name = Buffer.from(raw).swap16().toString("utf16le");
        if (b.readUInt16BE(rec + 4) === 0x409) return name; // 영문 이름 우선
        fallback ??= name;
      } else if (b.readUInt16BE(rec) === 1) {
        fallback ??= raw.toString("latin1");
      }
    }
    if (fallback) return fallback;
  }
  throw new Error(`패밀리 이름을 읽지 못했다: ${file}`);
}

// ── 폰트 정의 읽기 ──────────────────────────────────────────────────────────────────────
const textures = new Map(); // 파일 → { data, w, h }
async function texture(file) {
  if (!textures.has(file)) {
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    textures.set(file, { data, w: info.width, h: info.height });
  }
  return textures.get(file);
}

const bitmapGlyphs = new Map(); // 글자 → { file, height, ascent }
const uiDef = JSON.parse(fs.readFileSync(resource(manifest.uiFont, "font") + ".json", "utf8"));
for (const p of uiDef.providers) {
  if (p.type !== "bitmap") continue;
  if (p.chars.length !== 1 || [...p.chars[0]].length !== 1) throw new Error("글리프 하나짜리 provider 만 지원한다");
  bitmapGlyphs.set(p.chars[0], { file: resource(p.file, "textures"), height: p.height, ascent: p.ascent });
}
const advanceOf = new Map(Object.values(manifest.glyphs).map((g) => [g.c, g.adv]));

const ttfFonts = new Map(); // 폰트 id → { family, size, shiftY, metrics }
for (const metrics of Object.values(manifest.fonts)) {
  const def = JSON.parse(fs.readFileSync(resource(metrics.id, "font") + ".json", "utf8"));
  const ttf = def.providers.find((p) => p.type === "ttf");
  ttfFonts.set(metrics.id, { family: familyName(resource(ttf.file, "font")), size: ttf.size, shiftY: (ttf.shift ?? [0, 0])[1], metrics });
}
// 그 밖의 글자 폭 표("시작[-끝]:폭", 코드는 16진수) — 서버(UiManifest.FontMetrics.widthOf)와 같은 순서로 찾는다.
const widthTables = new Map(
  Object.entries(manifest.widthTables ?? {}).map(([name, spec]) => [
    name,
    spec.split(",").filter(Boolean).map((part) => {
      const [range, width] = part.split(":");
      const [from, to] = range.split("-");
      return [parseInt(from, 16), parseInt(to ?? from, 16), Number(width)];
    }),
  ]),
);
const charWidth = (metrics, ch) => {
  const cp = ch.codePointAt(0);
  if (cp >= 0x20 && cp <= 0x7e) return metrics.ascii[cp - 0x20];
  if (cp >= 0xac00 && cp <= 0xd7a3) return metrics.hangul;
  if (metrics.extra?.[ch] !== undefined) return metrics.extra[ch];
  const ranges = widthTables.get(metrics.table) ?? [];
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < ranges[mid][0]) hi = mid - 1;
    else if (cp > ranges[mid][1]) lo = mid + 1;
    else return ranges[mid][2];
  }
  return metrics.hangul;
};

// ── 그리기 ──────────────────────────────────────────────────────────────────────────────
const xml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (rgb) => "#" + rgb.toString(16).padStart(6, "0");

// 바닐라 다이얼로그의 버튼 배치(인게임 실측, 2026-12-02 case10 · GUI 배율 3):
//   본문 글자 끝 → 첫 버튼 줄 14px(= 위젯 안쪽 여백 4 + 요소 간격 10), 버튼 높이 20, 줄 간격 22, 버튼 사이 2.
//   본문 위젯과 버튼 격자는 같은 세로 기둥 안에서 각자 가운데 정렬된다(기둥 폭 = 둘 중 넓은 쪽).
//   버튼 라벨: 가로는 버튼 가운데 기준(시작 x = 가운데 − 전진폭 ÷ 2), 글자 줄은 버튼 위 +6.
const BUTTON = { gapAbove: 14, height: 20, pitch: 22, spacing: 2, labelTop: 6 };
const HOVER = arg("hover", null) === null ? -1 : Number(arg("hover", 0)); // --hover=k: k번째 버튼(0부터)에 마우스를 올린 모습
// --focus: 본문 위젯이 초점을 받았을 때의 흰 테두리를 그린다(위젯 사각형 둘레 1px, 본문 그림보다 먼저 — case11 실측).
const SHOW_FOCUS = Boolean(arg("focus", false));
/** 본문 위젯의 위·아래 안쪽 여백(case11 실측: 초점 테두리가 글자 줄 맨 위보다 4px 위에서 시작한다). */
const WIDGET_PAD_Y = 4;

async function render(doc) {
  // 다이얼로그의 세로 기둥: 본문 위젯과 버튼 격자가 각자 가운데 정렬된다(기둥 폭 = 둘 중 넓은 쪽).
  const lineW = doc.lineWidth ?? doc.width;
  const widgetW = doc.messageWidth ?? lineW;
  const buttonCount = doc.buttons?.length ?? 0;
  const cols = doc.columns ?? 1;
  // 열마다 폭이 다를 수 있다(바닐라의 버튼 격자는 열 폭을 그 열의 가장 넓은 버튼에 맞춘다).
  const colW = doc.buttonWidths ?? Array.from({ length: cols }, () => doc.buttonWidth);
  const colX = colW.map((_, i) => colW.slice(0, i).reduce((a, b) => a + b, 0) + i * BUTTON.spacing);
  const grid = buttonCount ? colW.reduce((a, b) => a + b, 0) + (cols - 1) * BUTTON.spacing : 0;
  const column = Math.max(widgetW, grid);
  const widgetX = Math.floor((column - widgetW) / 2);
  const lineStart = widgetX + Math.floor((widgetW - lineW) / 2);
  const blockH = doc.rows.length * LINE;
  const buttonRows = Math.ceil(buttonCount / cols);
  // clip: 다이얼로그가 실제로 그리는 범위만 그린다 = 기둥 폭 × (본문 위젯 맨 위 ~ 마지막 버튼 줄의 바닥).
  // 그 밖으로 넘친 그림은 인게임에서 잘린다(case11 실측). clip 이 아니면 예전처럼 캔버스만 그린다.
  const clip = Boolean(doc.clip);
  const ox = clip ? lineStart : 0;
  const oy = clip ? WIDGET_PAD_Y : 0;
  const W = clip ? column : doc.width;
  const H = clip
    ? oy + blockH + (buttonCount ? BUTTON.gapAbove + buttonRows * BUTTON.pitch - BUTTON.spacing : WIDGET_PAD_Y)
    : blockH + (doc.overhang ?? 0);
  const pw = W * S;
  const ph = H * S;
  const out = Buffer.alloc(pw * ph * 4);
  for (let i = 0; i < pw * ph; i++) out.set([...BACKDROP, 255], i * 4);

  const blend = (o, r, g, b, a) => {
    if (a <= 0) return;
    const k = a / 255;
    out[o] = Math.round(r * k + out[o] * (1 - k));
    out[o + 1] = Math.round(g * k + out[o + 1] * (1 - k));
    out[o + 2] = Math.round(b * k + out[o + 2] * (1 - k));
  };

  let pendingText = [];
  const flushText = async () => {
    if (pendingText.length === 0) return;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${pendingText.join("")}</svg>`;
    pendingText = [];
    let layer = sharp(Buffer.from(svg), { density: 72 * S }).ensureAlpha();
    const meta = await layer.metadata();
    if (meta.width !== pw || meta.height !== ph) layer = layer.resize(pw, ph, { kernel: "nearest" });
    const data = await layer.raw().toBuffer();
    for (let i = 0; i < pw * ph; i++) blend(i * 4, data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]);
  };

  const drawGlyph = async (ch, x, lineTop, rgb) => {
    const g = bitmapGlyphs.get(ch);
    if (!g) throw new Error(`UI 폰트에 없는 글자 U+${ch.codePointAt(0).toString(16)}`);
    const tex = await texture(g.file);
    const k = g.height / tex.h; // 텍스처 1픽셀이 차지하는 논리 px
    const dw = Math.round(tex.w * k * S);
    const dh = g.height * S;
    const x0 = (x + ox) * S;
    const y0 = (lineTop + BASELINE - g.ascent + oy) * S;
    const [tr, tg, tb] = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
    for (let dy = 0; dy < dh; dy++) {
      const py = y0 + dy;
      if (py < 0 || py >= ph) continue;
      const sy = Math.min(tex.h - 1, Math.floor(((dy + 0.5) / dh) * tex.h));
      for (let dx = 0; dx < dw; dx++) {
        const px = x0 + dx;
        if (px < 0 || px >= pw) continue;
        const sx = Math.min(tex.w - 1, Math.floor(((dx + 0.5) / dw) * tex.w));
        const o = (sy * tex.w + sx) * 4;
        blend((py * pw + px) * 4, (tex.data[o] * tr) / 255, (tex.data[o + 1] * tg) / 255, (tex.data[o + 2] * tb) / 255, tex.data[o + 3]);
      }
    }
  };

  const hits = [];
  const glyphHits = []; // 클릭이 걸린 진짜 글리프의 사각형(그림 좌표)
  /** 조각들을 x0 에서부터 한 줄로 그린다(클라이언트가 한 줄을 그리는 방식 그대로). 끝난 x 를 돌려준다. */
  const drawSegs = async (segs, x0, lineTop, where) => {
    let x = x0;
    for (const seg of segs) {
      const startX = x;
      if (seg.font === manifest.uiFont) {
        for (const ch of seg.text) {
          if (spaces.has(ch)) { x += spaces.get(ch); continue; }
          await flushText(); // 글자 위에 그림이 올 수 있다 — 순서를 지킨다
          await drawGlyph(ch, x, lineTop, seg.color);
          if (seg.route || seg.url) {
            const g = bitmapGlyphs.get(ch);
            const tex = await texture(g.file);
            glyphHits.push({ x: x + ox, y: lineTop + BASELINE - g.ascent + oy, w: Math.round((tex.w * g.height) / tex.h), h: g.height, url: Boolean(seg.url) });
          }
          x += advanceOf.get(ch);
        }
      } else if (ttfFonts.has(seg.font)) {
        const f = ttfFonts.get(seg.font);
        // 글자를 하나씩 따로 놓는다 — 폰트의 커닝·합자와 무관하게 폭 표대로 전진한다(게임과 같은 방식).
        // (한 <text> 에 x 목록을 주는 방법은 librsvg 가 첫 값만 써서 공백이 사라진다.)
        for (const ch of seg.text) {
          if (ch !== " ") {
            pendingText.push(`<text x="${x + ox}" y="${lineTop + BASELINE + f.shiftY + oy}" font-family="${xml(f.family)}" font-size="${f.size}" fill="${hex(seg.color)}">${xml(ch)}</text>`);
          }
          x += charWidth(f.metrics, ch);
        }
      } else {
        x += seg.advance; // 바닐라 기본 폰트 — 그리지 않고 자리만 지난다
      }
      if (x !== startX + seg.advance) throw new Error(`${where}: 전진폭 불일치(조각 ${seg.advance}, 실제 ${x - startX})`);
      // 간격 글자·글자에 건 클릭은 줄 높이로 표시한다(글리프에 건 것은 위에서 사각형으로 모았다).
      if ((seg.route || seg.url) && seg.font !== manifest.uiFont) hits.push({ x: startX + ox, y: lineTop + oy, w: seg.advance, url: Boolean(seg.url) });
    }
    return x;
  };
  const rect = (x, y, w, h, [r, g, b]) => {
    for (let py = Math.max(0, (y + oy) * S); py < Math.min(ph, (y + oy + h) * S); py++) {
      for (let px = Math.max(0, (x + ox) * S); px < Math.min(pw, (x + ox + w) * S); px++) blend((py * pw + px) * 4, r, g, b, 255);
    }
  };
  if (SHOW_FOCUS) {
    // 본문 위젯의 사각형 둘레(캔버스 좌표로: 왼쪽 = -(줄이 위젯 안에서 들어간 폭), 위 = -안쪽 여백).
    const fx = widgetX - lineStart;
    const fy = -WIDGET_PAD_Y;
    const fh = blockH + 2 * WIDGET_PAD_Y;
    rect(fx, fy, widgetW, 1, [255, 255, 255]);
    rect(fx, fy + fh - 1, widgetW, 1, [255, 255, 255]);
    rect(fx, fy, 1, fh, [255, 255, 255]);
    rect(fx + widgetW - 1, fy, 1, fh, [255, 255, 255]);
  }
  for (let row = 0; row < doc.rows.length; row++) {
    const end = await drawSegs(doc.rows[row], 0, row * LINE, `${doc.name} ${row}번 줄`);
    if (end !== lineW) throw new Error(`${doc.name} ${row}번 줄이 줄 폭(${lineW})에서 끝나지 않는다(${end})`);
  }
  await flushText();

  // 바닐라 버튼 줄 — 본문 다음에 그려지므로, 본문 아래로 넘친 그림(창 바탕) 위에 올라온다.
  if (buttonCount) {
    // 버튼 격자가 놓이는 자리(캔버스 좌표. 정수 나눗셈 — 클라이언트와 같게).
    const gridX = Math.floor((column - grid) / 2) - lineStart;
    const gridTop = blockH + BUTTON.gapAbove;
    const fullRows = Math.floor(doc.buttons.length / cols);
    for (let k = 0; k < doc.buttons.length; k++) {
      const r = Math.floor(k / cols);
      const bw = colW[k % cols];
      let bx = gridX + colX[k % cols];
      if (r >= fullRows) {
        // 덜 찬 마지막 줄은 가운데로 모인다.
        const count = doc.buttons.length - fullRows * cols;
        const rowW = colW.slice(0, count).reduce((a, b) => a + b, 0) + (count - 1) * BUTTON.spacing;
        bx = gridX + Math.floor((grid - rowW) / 2) + colX[k - fullRows * cols];
      }
      const by = gridTop + r * BUTTON.pitch;
      // 바닐라 버튼(대략): 맨 바깥 1px 테두리(평소 검정, 마우스를 올리면 흰색) + 회색 면 + 밝은 위·왼쪽 모서리 + 아래 그늘.
      rect(bx, by, bw, BUTTON.height, k === HOVER ? [255, 255, 255] : [0, 0, 0]);
      rect(bx + 1, by + 1, bw - 2, BUTTON.height - 2, [111, 111, 111]);
      rect(bx + 1, by + 1, bw - 2, 1, [170, 170, 170]);
      rect(bx + 1, by + 1, 1, BUTTON.height - 2, [170, 170, 170]);
      rect(bx + 1, by + BUTTON.height - 3, bw - 2, 2, [85, 85, 85]);
      const origin = bx + Math.floor(bw / 2);
      const end = await drawSegs(doc.buttons[k].label, origin, by + BUTTON.labelTop, `${doc.name} 버튼 ${k}`);
      await flushText();
      if (end !== origin) throw new Error(`${doc.name} 버튼 ${k}: 라벨의 전진폭 합이 0 이 아니다(${end - origin}) — 라벨이 버튼 가운데에서 벗어난다`);
    }
  }

  if (SHOW_HITS) {
    // (hits 의 좌표는 이미 그림 좌표다.)
    for (const h of [...hits.map((x) => ({ ...x, h: LINE })), ...glyphHits]) {
      const [r, g, b] = h.url ? [0, 200, 255] : [255, 0, 200];
      for (let py = Math.max(0, h.y * S); py < Math.min(ph, (h.y + h.h) * S); py++) {
        for (let px = Math.max(0, h.x * S); px < Math.min(pw, (h.x + h.w) * S); px++) {
          const edge = py === h.y * S || py === (h.y + h.h) * S - 1 || px === h.x * S || px === (h.x + h.w) * S - 1;
          blend((py * pw + px) * 4, r, g, b, edge ? 200 : 60);
        }
      }
    }
  }
  return { data: out, width: pw, height: ph };
}

if (!fs.existsSync(DATA)) {
  console.error(`미리보기 데이터가 없습니다: ${path.relative(ROOT, DATA)} — MC_SER 에서 gradle test 를 먼저 실행하세요.`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
const suffix = `${SHOW_HITS ? "-hits" : ""}@${S}x.png`;
const sheets = [];
for (const file of fs.readdirSync(DATA).filter((f) => f.endsWith(".json")).sort()) {
  const doc = JSON.parse(fs.readFileSync(path.join(DATA, file), "utf8"));
  const img = await render(doc);
  await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(path.join(OUT, doc.name + suffix));
  sheets.push({ name: doc.name, ...img });
}
if (sheets.length === 0) {
  console.error("그릴 것이 없습니다.");
  process.exit(1);
}
// 한 장으로 모아 보기.
const GAP = 6 * S;
const sheetW = Math.max(...sheets.map((s) => s.width)) + 2 * GAP;
const sheetH = sheets.reduce((sum, s) => sum + s.height + GAP, GAP);
let top = GAP;
const layers = sheets.map((s) => {
  const layer = { input: s.data, raw: { width: s.width, height: s.height, channels: 4 }, left: GAP, top };
  top += s.height + GAP;
  return layer;
});
await sharp({ create: { width: sheetW, height: sheetH, channels: 4, background: { r: BACKDROP[0], g: BACKDROP[1], b: BACKDROP[2], alpha: 1 } } })
  .composite(layers).png().toFile(path.join(OUT, `all${suffix}`));
console.log(`${sheets.length}장 → ${path.relative(ROOT, OUT)}${path.sep}*${suffix}  (${sheets.map((s) => s.name).join(", ")})`);
