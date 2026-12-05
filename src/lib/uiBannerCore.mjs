// 인게임 '건축 대시보드' 창의 헤더 배경 그림 — 그리는 방법과 팩으로 싸는 방법(공용 코어).
//
// 두 곳이 같은 코드를 쓴다(그래서 순수 ESM JS 다. Next 에도 Node 스크립트에도 그대로 들어간다):
//   · 팩 빌더(scripts/build-ui-poc-pack.mjs) — 모든 플레이어가 받는 UI 팩에 "기본 배경"을 굽는다.
//   · 웹(src/lib/uiBanner.ts) — creator 이상 유저의 포트폴리오 배너(Portfolio.banner_url)로 "개인 배경 팩"을 만든다.
//
// 원리: 서버가 보내는 화면에는 글자 코드만 실린다. 배경 그림은 UI 팩 안의 조각 그림(hub_banner_0_0 … 0_6)이고,
// 개인 배경 팩은 **같은 경로의 PNG 일곱 장만** 담은 아주 작은 팩이다. 클라이언트가 그 팩을 UI 팩 위에 얹으면
// 같은 글자 코드가 그 사람의 그림으로 그려진다 — 서버가 사람마다 다른 화면을 만들 필요가 없고, UI 팩(2MB 안팎)을
// 다시 받을 일도 없다. 개인 배경 팩은 내용의 SHA-1 로 이름을 붙이므로(결정적 zip) 그림이 그대로면 다시 받지 않고,
// 그림을 바꾸면 그 작은 팩만 한 번 받는다.
//
// ⚠ 조각의 크기·개수·경로는 UI 팩의 폰트 정의(조각마다 전진폭이 정해져 있다)와 맞물린다. 아래 값을 바꾸면
//    UI 팩과 개인 배경 팩이 함께 바뀌어야 한다 → SPEC.version 을 올릴 것(옛 배경 팩이 새 UI 팩에 얹히지 않게 이름이 갈린다).

import zlib from "node:zlib";
import crypto from "node:crypto";

/** 헤더 배경의 규격. 좌표는 논리 px(GUI 1px), 텍스처는 scale 배. */
export const SPEC = Object.freeze({
  version: 1,
  /** 창 폭(= 헤더 폭). 오른쪽 끝 edge px 은 본문 그림이 닿지 못해 단색으로 남는다 — 그림은 그 앞에서 어둡게 사그라든다. */
  width: 586,
  height: 85,
  edge: 6,
  /** 텍스처 배율: GUI 배율 3 에서 1:1. */
  scale: 3,
  /** 조각 하나의 폭(논리 px) — 텍스처로는 255px(글리프 한 장의 한계 256 이하). */
  tile: 85,
  /** 그림이 깔리는 바탕색이자, 좌우 끝·아래쪽을 덮는 색. */
  base: "#10120c",
  /** 좌우 끝에서 바탕색으로 사그라드는 폭(논리 px). */
  fade: 28,
  namespace: "bcui",
  glyph: "hub_banner",
});

/** 본문이 그리는 폭(오른쪽 끝 띠를 뺀 것). */
export const BODY_WIDTH = SPEC.width - SPEC.edge;

/** 조각 목록: 팩 안의 경로와 텍스처 안의 자리(px). 팩 빌더의 조각 이름 규칙(<glyph>_<행>_<열>)과 같다. */
export function bannerTiles() {
  const out = [];
  const tex = SPEC.tile * SPEC.scale;
  const total = BODY_WIDTH * SPEC.scale;
  for (let left = 0, c = 0; left < total; left += tex, c++) {
    out.push({
      name: `${SPEC.glyph}_0_${c}`,
      path: `assets/${SPEC.namespace}/textures/font/${SPEC.glyph}_0_${c}.png`,
      left,
      width: Math.min(tex, total - left),
      height: SPEC.height * SPEC.scale,
    });
  }
  return out;
}

/** 그림 위에 얹는 덮개: 아래쪽을 어둡게(글자가 놓이는 자리) + 좌우 끝을 바탕색으로. */
function scrimSvg() {
  const w = SPEC.width * SPEC.scale;
  const h = SPEC.height * SPEC.scale;
  const fade = (SPEC.fade / SPEC.width).toFixed(4);
  const solid = (SPEC.edge / SPEC.width).toFixed(4);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs>` +
    `<linearGradient id="v" x1="0" x2="0" y1="0" y2="1">` +
    `<stop offset="0" stop-color="${SPEC.base}" stop-opacity=".1"/><stop offset=".36" stop-color="${SPEC.base}" stop-opacity=".2"/>` +
    `<stop offset=".62" stop-color="${SPEC.base}" stop-opacity=".62"/><stop offset="1" stop-color="${SPEC.base}" stop-opacity=".82"/>` +
    `</linearGradient>` +
    `<linearGradient id="l" x1="0" x2="1" y1="0" y2="0">` +
    `<stop offset="0" stop-color="${SPEC.base}" stop-opacity="1"/><stop offset="${fade}" stop-color="${SPEC.base}" stop-opacity="0"/>` +
    `</linearGradient>` +
    `<linearGradient id="r" x1="1" x2="0" y1="0" y2="0">` +
    `<stop offset="0" stop-color="${SPEC.base}" stop-opacity="1"/><stop offset="${solid}" stop-color="${SPEC.base}" stop-opacity="1"/>` +
    `<stop offset="${(Number(solid) + Number(fade)).toFixed(4)}" stop-color="${SPEC.base}" stop-opacity="0"/>` +
    `</linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#v)"/><rect width="100%" height="100%" fill="url(#l)"/><rect width="100%" height="100%" fill="url(#r)"/></svg>`,
  );
}

/**
 * 원본 그림을 헤더 배경으로 만든다: 헤더 비율로 가운데를 잘라(cover) 맞추고, 덮개를 얹고, 256색으로 줄인다.
 *
 * @param sharp  sharp 모듈(호출하는 쪽이 넘긴다 — 팩 빌더는 fontconfig 를 정한 뒤에 sharp 를 불러와야 한다)
 * @param input  파일 경로 또는 Buffer
 * @param crop   원본에서 쓸 부분을 직접 정할 때 { left, top, width, height }(원본 px). 없으면 가운데를 자른다
 * @returns { data, width, height } — RGBA 버퍼(불투명), 크기는 SPEC.width × SPEC.height 의 scale 배
 */
export async function renderBanner(sharp, input, crop = null) {
  const w = SPEC.width * SPEC.scale;
  const h = SPEC.height * SPEC.scale;
  let img = sharp(input, { failOn: "none" }).rotate(); // EXIF 방향 반영
  if (crop) img = img.extract(crop);
  const base = await img
    .flatten({ background: SPEC.base })
    .resize(w, h, { fit: crop ? "fill" : "cover", position: "centre", kernel: "lanczos3" })
    .png()
    .toBuffer();
  const flat = await sharp(base).composite([{ input: scrimSvg() }]).removeAlpha().png().toBuffer();
  // 256색으로 줄인다(사진을 PNG 로 실으면 크다 — 어둡게 덮은 건축 스크린샷은 256색이면 눈에 띄는 차이가 없다).
  // 조각으로 자르기 전에 그림 전체를 한 번에 줄여야 조각마다 색이 어긋나지 않는다.
  const quantized = await sharp(flat).png({ palette: true, colours: 256, dither: 1, effort: 10 }).toBuffer();
  const { data, info } = await sharp(quantized).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== w || info.height !== h) throw new Error(`배경 그림 크기가 규격과 다르다: ${info.width}x${info.height}`);
  return { data, width: w, height: h };
}

/** 그림(renderBanner 의 결과)을 조각 PNG 들로 자른다 → [{ name, path, data(PNG), width, height }]. */
export async function bannerTilePngs(sharp, banner) {
  const out = [];
  for (const t of bannerTiles()) {
    const png = await sharp(banner.data, { raw: { width: banner.width, height: banner.height, channels: 4 } })
      .extract({ left: t.left, top: 0, width: t.width, height: t.height })
      .png({ palette: true, colours: 256, dither: 0, compressionLevel: 9, effort: 10 })
      .toBuffer();
    out.push({ ...t, data: png });
  }
  return out;
}

/** 결정적 zip(이름순·고정 시각) — 내용이 같으면 SHA-1 도 같아야 클라이언트 캐시가 유지된다. */
export function buildZip(entries) {
  entries = entries.map((e) => ({ name: e.name, data: Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, "utf8") }));
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const local = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const deflated = zlib.deflateRawSync(e.data, { level: 9 });
    const method = deflated.length < e.data.length ? 8 : 0;
    const body = method === 8 ? deflated : e.data;
    const crc = zlib.crc32(e.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(0, 10); // 시각 00:00:00
    head.writeUInt16LE(0x21, 12); // 날짜 1980-01-01
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    local.push(head, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

/** 개인 배경 팩의 pack.mcmeta. UI 팩과 같은 범위의 포맷을 선언한다. */
function packMeta() {
  return JSON.stringify({ pack: { description: `BlockCanvas 헤더 배경 v${SPEC.version}`, min_format: 65, max_format: 999 } }, null, 2) + "\n";
}

/**
 * 개인 배경 팩을 만든다 — 조각 PNG 일곱 장과 pack.mcmeta 뿐이다.
 *
 * @returns { zip, sha1 } zip = 팩 파일(Buffer), sha1 = 그 내용의 SHA-1(소문자 16진수 40자 — 파일 이름이자 캐시 키)
 */
export async function buildBannerPack(sharp, input, crop = null) {
  const banner = await renderBanner(sharp, input, crop);
  const tiles = await bannerTilePngs(sharp, banner);
  const zip = buildZip([{ name: "pack.mcmeta", data: packMeta() }, ...tiles.map((t) => ({ name: t.path, data: t.data }))]);
  return { zip, sha1: crypto.createHash("sha1").update(zip).digest("hex") };
}
