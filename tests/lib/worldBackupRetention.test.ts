import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyBackupRetention,
  normalizeBackupKind,
  type BackupEntry,
} from "../../src/lib/worldBackupRetention.ts";

const backup = (
  path: string,
  ts: number,
  kind: BackupEntry["kind"],
  targetVersion?: string,
): BackupEntry => ({ path, ts, bytes: 100, kind, ...(targetVersion ? { targetVersion } : {}) });

describe("월드 백업 보존 정책", () => {
  it("일반 복구본은 최신 5개만 유지한다", () => {
    const entries = Array.from({ length: 7 }, (_, index) => backup(`current-${index}`, index, "current"));
    const result = applyBackupRetention(entries);
    assert.deepEqual(result.keep.filter((entry) => entry.kind === "current").map((entry) => entry.ts), [6, 5, 4, 3, 2]);
    assert.deepEqual(result.removed.map((entry) => entry.ts), [1, 0]);
  });

  it("같은 대상 버전의 변환본은 최신 1개만 유지한다", () => {
    const entries = [
      backup("old-12111", 1, "converted", "1.21.11"),
      backup("new-12111", 3, "converted", "1.21.11"),
      backup("latest-120", 2, "converted", "1.20.6"),
    ];
    const result = applyBackupRetention(entries);
    assert.deepEqual(result.keep.map((entry) => entry.path), ["new-12111", "latest-120"]);
    assert.deepEqual(result.removed.map((entry) => entry.path), ["old-12111"]);
  });

  it("네 가지 다운로드 버전의 최신 변환본을 보존할 수 있다", () => {
    const entries = [
      backup("v1", 1, "converted", "1"),
      backup("v2", 2, "converted", "2"),
      backup("v3", 3, "converted", "3"),
      backup("v4", 4, "converted", "4"),
    ];
    const result = applyBackupRetention(entries);
    assert.deepEqual(result.keep.map((entry) => entry.path), ["v4", "v3", "v2", "v1"]);
    assert.deepEqual(result.removed, []);
  });

  it("실패 복구본과 삽입 원본은 각각 최신 1개를 별도 보호한다", () => {
    const entries = [
      backup("recovery-old", 1, "conversion-recovery"),
      backup("legacy-old", 2, "legacy-original"),
      backup("recovery-new", 3, "conversion-recovery"),
      backup("legacy-new", 4, "legacy-original"),
    ];
    const result = applyBackupRetention(entries);
    assert.deepEqual(result.keep.map((entry) => entry.path), ["legacy-new", "recovery-new"]);
    assert.deepEqual(result.removed.map((entry) => entry.path), ["legacy-old", "recovery-old"]);
  });

  it("과거 current 로 저장된 변환 입력 스냅샷을 실패 복구본으로 재분류한다", () => {
    assert.equal(
      normalizeBackupKind("current", "C:\\backups\\world_123456_26.2-source.zip"),
      "conversion-recovery",
    );
    assert.equal(normalizeBackupKind("current", "C:\\backups\\world_123456.zip"), "current");
  });

  it("모든 종류를 합쳐 5개를 넘지 않고 마지막 복구본과 삽입 원본을 보호한다", () => {
    const entries = [backup("original", 1, "legacy-original"), backup("recovery", 2, "conversion-recovery"),
      ...Array.from({length: 5}, (_, i) => backup(`current-${i}`, 10 + i, "current")),
      ...["1.21.11", "26.1", "26.2", "26.3"].map((v, i) => backup(`converted-${v}`, 20 + i, "converted", v))];
    const result = applyBackupRetention(entries);
    assert.equal(result.keep.length, 5);
    assert.deepEqual(new Set(result.keep.map(b => b.path)),
      new Set(["original", "recovery", "current-4", "converted-26.2", "converted-26.3"]));
    assert.equal(result.removed.length, entries.length - 5);
  });

  it("동일 경로가 여러 번 기록되어도 슬롯은 하나만 사용한다", () => {
    const result = applyBackupRetention([backup("same", 2, "current"), backup("same", 1, "current")]);
    assert.equal(result.keep.length, 1);
    assert.equal(result.removed.length, 0);
  });
});
