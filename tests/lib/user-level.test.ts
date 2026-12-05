import test from "node:test";
import assert from "node:assert/strict";
import { USER_LEVEL_DEFAULTS as cfg, userLevelRule, nextUserLevelStatus, missingRequirementsText, gbLabel, userLevelBuyBlocker } from "../../src/lib/userLevel.ts";

test("기본값은 사장님 표 그대로", () => {
  assert.deepEqual(userLevelRule(cfg, 2), { level: 2, price: 30000, playtimeMinutes: 1200, blocks: 10000 });
  assert.deepEqual(userLevelRule(cfg, 3), { level: 3, price: 50000, playtimeMinutes: 3000, blocks: 30000 });
  assert.deepEqual(userLevelRule(cfg, 4), { level: 4, price: 200000, playtimeMinutes: 12000, blocks: 100000 });
  for (const bad of [1, 5, 0, NaN, 2.5]) assert.equal(userLevelRule(cfg, bad), null);
});
test("자격 경계: 시간·블록 모두 '이상'이면 충족", () => {
  const at = (playtimeMinutes: number, blocks: number) => nextUserLevelStatus(cfg, { level: 1, playtimeMinutes, blocks })!;
  assert.equal(at(1199, 10000).eligible, false);
  assert.equal(at(1200, 9999).eligible, false);
  assert.deepEqual(at(1200, 10000), { level: 2, price: 30000, playtime: { haveMinutes: 1200, needMinutes: 1200, met: true }, blocks: { have: 10000, need: 10000, met: true }, eligible: true });
});
test("한 칸씩: Lv.2 는 Lv.3 조건을 보고, Lv.4 는 다음이 없다", () => {
  assert.equal(nextUserLevelStatus(cfg, { level: 2, playtimeMinutes: 99999, blocks: 999999 })!.level, 3);
  assert.equal(nextUserLevelStatus(cfg, { level: 4, playtimeMinutes: 99999, blocks: 999999 }), null);
});
test("조건 0 은 충족, 가격 0 은 무료 해금", () => {
  const free = { ...cfg, userLevel2Price: 0, userLevel2PlaytimeHours: 0, userLevel2Blocks: 0 };
  const s = nextUserLevelStatus(free, { level: 1, playtimeMinutes: 0, blocks: 0 })!;
  assert.equal(s.price, 0);
  assert.equal(s.eligible, true);
  assert.equal(userLevelBuyBlocker({ linked: true, balance: null, next: s }), null);
});
test("모자란 조건만 알려 준다", () => {
  const s = (m: number, b: number) => nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: m, blocks: b })!;
  assert.equal(missingRequirementsText(s(1199, 9999)), "접속시간 19/20시간 · 블록 설치 9,999/10,000개");
  assert.equal(missingRequirementsText(s(1200, 9999)), "블록 설치 9,999/10,000개");
  assert.equal(missingRequirementsText(s(1200, 10000)), "");
});
test("GB 표기", () => {
  assert.equal(gbLabel(5 * 1024 ** 3), "5GB");
  assert.equal(gbLabel(Infinity), "무제한");
});
test("구매 버튼을 막는 이유는 순서대로 하나", () => {
  const ok = nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: 1200, blocks: 10000 })!;
  const short = nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: 0, blocks: 0 })!;
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 0, next: null }), "최고 레벨이에요");
  assert.equal(userLevelBuyBlocker({ linked: false, balance: 99999, next: ok }), "마인크래프트 연동이 필요해요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 99999, next: short }), "조건을 채우면 살 수 있어요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: null, next: ok }), "코인 잔액을 확인할 수 없어요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 29999, next: ok }), "코인이 부족해요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 30000, next: ok }), null);
});
