import test from "node:test";
import assert from "node:assert/strict";
import { matchInvite } from "../../src/lib/worldInviteMatch.ts";

test("닉변한 표시 닉으로 저장된 초대에 UUID를 자동 백필한다", () => {
  const uuid = "11111111-2222-3333-4444-555555555555";
  const trusted = JSON.stringify([
    {
      uuid: "",
      name: "A5ora",
      perms: { edit: true, gamerule: false, backup: false, download: false, invite: false, kick: false },
    },
  ]);

  const result = matchInvite(trusted, uuid, ["AwakeningSora", "A5ora"]);

  assert.equal(result.matched, true);
  assert.ok(result.backfilled);
  const repaired = JSON.parse(result.backfilled);
  assert.equal(repaired[0].uuid, uuid);
  assert.equal(repaired[0].name, "A5ora");
  assert.equal(repaired[0].perms.edit, true);
});

test("UUID가 이미 있으면 닉변 여부와 무관하게 매칭하고 다시 쓰지 않는다", () => {
  const uuid = "11111111-2222-3333-4444-555555555555";
  const trusted = JSON.stringify([{ uuid, name: "AwakeningSora" }]);

  assert.deepEqual(matchInvite(trusted, uuid, ["A5ora"]), {
    matched: true,
    backfilled: null,
  });
});

test("UUID 대시 유무가 달라도 같은 초대로 인식한다", () => {
  const trusted = JSON.stringify([{ uuid: "11111111222233334444555555555555", name: "A5ora" }]);

  assert.deepEqual(matchInvite(trusted, "11111111-2222-3333-4444-555555555555", []), {
    matched: true,
    backfilled: null,
  });
});

test("다른 사람의 이름 전용 초대는 매칭하지 않는다", () => {
  const trusted = JSON.stringify([{ uuid: "", name: "OtherPlayer" }]);

  assert.deepEqual(
    matchInvite(trusted, "11111111-2222-3333-4444-555555555555", ["AwakeningSora", "A5ora"]),
    { matched: false, backfilled: null }
  );
});
