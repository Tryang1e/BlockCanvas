import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import {
  canonicalMinecraftUuid,
  minecraftUuidVariants,
  normalizeMinecraftUuid,
  sameMinecraftUuid,
} from "../../src/lib/minecraftUuid.ts";

const { addMinecraftIdentityColumns } = await import("../../scripts/add-minecraft-identity-columns.mjs");

describe("Minecraft UUID canonical identity", () => {
  const dashed = "11111111-2222-3333-4444-555555555555";
  const compact = "11111111222233334444555555555555";

  test("대시와 대소문자 차이를 같은 UUID로 처리한다", () => {
    assert.equal(normalizeMinecraftUuid(dashed.toUpperCase()), compact);
    assert.equal(canonicalMinecraftUuid(compact.toUpperCase()), dashed);
    assert.equal(sameMinecraftUuid(dashed, compact.toUpperCase()), true);
    assert.ok(minecraftUuidVariants(dashed).includes(compact));
  });

  test("잘못된 UUID를 canonical UUID로 만들지 않는다", () => {
    assert.equal(canonicalMinecraftUuid("A5ora"), null);
    assert.equal(sameMinecraftUuid("", ""), false);
    assert.deepEqual(minecraftUuidVariants("not-a-uuid"), ["not-a-uuid"]);
  });
});

describe("Minecraft identity schema upgrade", { concurrency: 1 }, () => {
  test("필요한 nullable 열과 인덱스만 추가하고 기존 데이터를 보존한다", async () => {
    const client = createClient({ url: "file::memory:?cache=shared" });
    try {
      await client.execute('CREATE TABLE "Profile" ("id" TEXT PRIMARY KEY, "minecraft_uuid" TEXT, "minecraft_username" TEXT)');
      await client.execute('CREATE TABLE "PendingTransfer" ("id" TEXT PRIMARY KEY, "target_name" TEXT, "status" TEXT)');
      await client.execute('CREATE TABLE "MinecraftWorld" ("id" TEXT PRIMARY KEY, "pending_transfer_to" TEXT)');
      await client.execute("INSERT INTO Profile VALUES ('p1', '11111111-2222-3333-4444-555555555555', 'AwakeningSora')");
      await client.execute("INSERT INTO PendingTransfer VALUES ('t1', 'A5ora', 'pending')");
      await client.execute("INSERT INTO MinecraftWorld VALUES ('w1', 'p1')");

      assert.deepEqual(await addMinecraftIdentityColumns(client), {
        added: ["Profile.minecraft_nick", "PendingTransfer.target_uuid", "MinecraftWorld.pending_transfer_uuid"],
      });
      assert.deepEqual(await addMinecraftIdentityColumns(client), { added: [] });

      const profile = await client.execute('SELECT * FROM "Profile" WHERE id = \'p1\'');
      const transfer = await client.execute('SELECT * FROM "PendingTransfer" WHERE id = \'t1\'');
      const world = await client.execute('SELECT * FROM "MinecraftWorld" WHERE id = \'w1\'');
      assert.equal(profile.rows[0].minecraft_username, "AwakeningSora");
      assert.equal(profile.rows[0].minecraft_nick, null);
      assert.equal(transfer.rows[0].target_name, "A5ora");
      assert.equal(transfer.rows[0].target_uuid, null);
      assert.equal(world.rows[0].pending_transfer_uuid, "11111111-2222-3333-4444-555555555555");

      const indexes = await client.execute('PRAGMA index_list("PendingTransfer")');
      assert.ok(indexes.rows.some((row) => row.name === "PendingTransfer_target_uuid_status_idx"));
      const worldIndexes = await client.execute('PRAGMA index_list("MinecraftWorld")');
      assert.ok(worldIndexes.rows.some((row) => row.name === "MinecraftWorld_pending_transfer_uuid_idx"));
    } finally {
      await client.execute('DROP TABLE IF EXISTS "MinecraftWorld"');
      await client.execute('DROP TABLE IF EXISTS "PendingTransfer"');
      await client.execute('DROP TABLE IF EXISTS "Profile"');
      client.close();
    }
  });
});
