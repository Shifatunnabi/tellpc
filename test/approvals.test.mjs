import assert from "node:assert/strict";
import test from "node:test";
import { createApprovals } from "../bridge/approvals.mjs";

const card = { t: "approval", aid: "a", items: [{ text: "Click" }] };

test("a missed approval is restored only to its requester and closes once", async () => {
  const sent = [];
  const pending = createApprovals(async (phone, message) => sent.push([phone, message]), 2000);
  const result = pending.wait("owner", card);
  pending.restore("other");
  pending.answer("other", "a", true);
  assert.deepEqual(sent, [["owner", card]]);
  pending.restore("owner");
  pending.reconnect();
  assert.deepEqual(sent.slice(1), [["owner", card], ["owner", card]]);
  pending.answer("owner", "a", true);
  await result;
  pending.restore("owner");
  pending.reconnect();
  pending.answer("owner", "a", true);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent.at(-1), ["owner", { t: "approval-closed", aid: "a" }]);
});

test("reconnect cannot extend the deadline or reopen a stopped request", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const sent = [];
  const pending = createApprovals(async (_, message) => sent.push(message.t), 120000);
  const result = pending.wait("phone", card);
  t.mock.timers.tick(119999);
  pending.reconnect();
  t.mock.timers.tick(1);
  await assert.rejects(result, /No answer/);
  pending.restore("phone");
  const next = pending.wait("phone", card);
  pending.cancel("Stopped");
  await assert.rejects(next, /Stopped/);
  pending.reconnect();
  assert.deepEqual(sent, ["approval", "approval", "approval-closed", "approval", "approval-closed"]);
});

test("an already cancelled request never sends a card", async () => {
  const sent = [];
  const pending = createApprovals(async (_, message) => sent.push(message), 120000);
  await assert.rejects(pending.wait("phone", card, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual(sent, []);
});
