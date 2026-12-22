// The relay doesn't queue messages for disconnected phones. Keep each card
// until its original deadline and send it again only to the requesting phone.
export function createApprovals(send, timeout) {
  const pending = new Map();

  function restore(phone) {
    for (const entry of pending.values()) {
      if (entry.phone === phone) entry.deliver();
    }
  }

  function wait(phone, card, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const { aid } = card;
      const expired = () => finish(Error("No answer from the phone in 2 minutes. Nothing was sent."));
      const deadline = Date.now() + timeout;
      const timer = setTimeout(expired, timeout);
      const abort = () => finish(Error("Cancelled"));
      function deliver() {
        if (Date.now() >= deadline) return expired();
        send(phone, card).catch(() => finish(Error("Couldn't reach the phone.")));
      }
      function finish(error) {
        if (!pending.delete(aid)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        send(phone, { t: "approval-closed", aid }).catch(() => {});
        if (error) reject(error);
        else resolve();
      }
      function answer(allow) {
        if (Date.now() >= deadline) return expired();
        finish(allow === true ? null : Error("Refused on the phone. Nothing was sent."));
      }
      pending.set(aid, { phone, deliver, finish, answer });
      signal?.addEventListener("abort", abort, { once: true });
      deliver();
    });
  }

  return {
    wait,
    restore,
    reconnect() {
      for (const entry of pending.values()) entry.deliver();
    },
    answer(phone, aid, allow) {
      const entry = pending.get(aid);
      if (entry?.phone === phone) entry.answer(allow);
    },
    cancel(reason) {
      for (const entry of pending.values()) entry.finish(Error(reason));
    },
  };
}
