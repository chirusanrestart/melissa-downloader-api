import test from "node:test";
import assert from "node:assert/strict";
import { createDownloadQueue } from "../download-queue.js";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("runs queued jobs in FIFO order with only one active task", async () => {
  const queue = createDownloadQueue({ maxPending: 10 });
  const gate = deferred();
  const order = [];
  let active = 0;
  let maximumActive = 0;

  const first = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:first");
    await gate.promise;
    order.push("finish:first");
    active--;
    return "first";
  });
  const second = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:second");
    active--;
    return "second";
  });
  const third = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:third");
    active--;
    return "third";
  });

  assert.deepEqual(queue.getStatus(), { pending: 2, running: 1 });
  gate.resolve();

  assert.deepEqual(await Promise.all([first, second, third]), ["first", "second", "third"]);
  assert.deepEqual(order, [
    "start:first",
    "finish:first",
    "start:second",
    "start:third"
  ]);
  assert.equal(maximumActive, 1);
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("a rejected task does not prevent the next FIFO task from running", async () => {
  const queue = createDownloadQueue({ maxPending: 10 });
  const failed = queue.enqueue(async () => {
    throw new Error("expected failure");
  });
  const next = queue.enqueue(async () => "next completed");

  await assert.rejects(failed, /expected failure/);
  assert.equal(await next, "next completed");
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("rejects new work only when the waiting queue reaches its configured capacity", async () => {
  const queue = createDownloadQueue({ maxPending: 1 });
  const gate = deferred();
  const active = queue.enqueue(() => gate.promise);
  const waiting = queue.enqueue(async () => "waiting");

  assert.deepEqual(queue.getStatus(), { pending: 1, running: 1 });
  await assert.rejects(
    queue.enqueue(async () => "must not run"),
    error => error.code === "DOWNLOAD_QUEUE_FULL"
  );

  gate.resolve("active");
  assert.equal(await active, "active");
  assert.equal(await waiting, "waiting");
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("rejects invalid tasks and invalid queue capacities", () => {
  assert.throws(() => createDownloadQueue({ maxPending: 0 }), /maxPending/);
  const queue = createDownloadQueue({ maxPending: 1 });
  assert.throws(() => queue.enqueue(null), /function/);
});
