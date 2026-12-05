import test from "node:test";
import assert from "node:assert/strict";
import { awaitMapTask, throwIfMapAborted } from "../../src/lib/native-map/request-abort.ts";

test("cancelling one waiter does not cancel another waiter or leave an abort listener", async t => {
  const controller = new AbortController();
  const add = t.mock.method(controller.signal, "addEventListener"), remove = t.mock.method(controller.signal, "removeEventListener");
  let complete!: (value: number) => void;
  const shared = new Promise<number>(resolve => { complete = resolve; });
  const cancelled = awaitMapTask(shared, controller.signal), survivor = awaitMapTask(shared);
  const rejected = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort(); await rejected;
  assert.equal(add.mock.callCount(), 1); assert.equal(remove.mock.callCount(), 1);
  complete(42); assert.equal(await survivor, 42);
  await Promise.resolve(); assert.equal(remove.mock.callCount(), 1);
});

test("already-cancelled waits and late shared failures remain observed", async () => {
  for (const preAborted of [false, true]) {
    const controller = new AbortController(); if (preAborted) controller.abort();
    let fail!: (error: Error) => void;
    const shared = new Promise<number>((_resolve, reject) => { fail = reject; });
    const pending = awaitMapTask(shared, controller.signal), rejected = assert.rejects(pending, { name: "AbortError" });
    controller.abort(); await rejected;
    fail(new Error("Late shared I/O failure"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.throws(() => throwIfMapAborted(controller.signal), { name: "AbortError" });
  }
});

test("normal success and failure remove their abort listeners", async t => {
  for (const fails of [false, true]) {
    const controller = new AbortController(), remove = t.mock.method(controller.signal, "removeEventListener");
    const task = awaitMapTask(fails ? Promise.reject(new Error("source error")) : Promise.resolve(7), controller.signal);
    if (fails) await assert.rejects(task, /source error/); else assert.equal(await task, 7);
    assert.equal(remove.mock.callCount(), 1); controller.abort(); assert.equal(remove.mock.callCount(), 1);
  }
});
