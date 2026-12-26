import { setTimeout as delay } from "node:timers/promises";
import {
  check,
  D,
  decimal,
  makePlan,
  normalize,
  SafeError,
  snapshot,
  type Options,
  type Venue,
} from "./core.js";
import { begin } from "./journal.js";
import { connect } from "./venues.js";

export async function execute(options: Options, baseUrl?: string) {
  const c = normalize(options);
  check(c.quantity, "Quantity required");
  const log = begin(options, c);
  let orderId: string | undefined;
  let venue: Venue | undefined;
  let cancelling = false;
  try {
    const v = (venue = await connect(c, baseUrl));
    const plan = makePlan(c, snapshot(c, v.specs, await v.book()));
    const deadline = performance.now() + c.timeoutMs;
    const remainingTime = () => Math.max(0, deadline - performance.now());
    let reprices = 0,
      serial = 0;
    let remaining = new D(plan.quantity),
      spent = new D(0),
      working = new D(plan.initialPrice);
    const ceiling = new D(plan.ceilingPrice);
    const beyond = (price: InstanceType<typeof D>) =>
      c.side === "buy" ? price.gt(ceiling) : price.lt(ceiling);
    function eligible(price: InstanceType<typeof D>) {
      const value = remaining.mul(price);
      return (
        remaining.gt(0) &&
        remaining.gte(plan.minQty) &&
        remaining.mod(plan.lot).isZero() &&
        value.gte(plan.minNotional) &&
        spent.add(value).lte(c.maxNotionalUsd) &&
        !beyond(price)
      );
    }
    async function place(price: InstanceType<typeof D>, ioc = false) {
      check(!orderId && eligible(price), "Order outside limits");
      const px = price.toFixed(),
        quantity = remaining.toFixed();
      log.record(ioc ? "ioc" : "place", { price: px, quantity });
      const id = c.dryRun
        ? "sim-" + ++serial
        : await v.place(px, remaining.div(plan.contractSize).toFixed(), ioc);
      check(
        (typeof id === "string" || Number.isSafeInteger(id)) &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(String(id)) &&
          String(id) !== "0",
        "Missing or invalid order ID",
      );
      orderId = String(id);
      working = price;
      cancelling = false;
      log.record(ioc ? "accepted" : "resting", {
        orderId,
        price: px,
        quantity,
      });
    }
    // A successful cancel request can still race a fill. Only a terminal status
    // with a cumulative filled amount releases the remaining size for reuse.
    async function reconcile(mustClose: boolean) {
      if (!orderId) return true;
      const id = orderId;
      for (let attempt = 0; attempt < (mustClose ? 4 : 1); attempt++) {
        if (attempt) await delay(100);
        const status = c.dryRun
          ? { closed: mustClose, filled: "0" }
          : await v.status(id);
        if (!status.closed) continue;
        const filled = decimal(status.filled).mul(plan.contractSize);
        check(filled.lte(remaining), "Unexpected fill amount");
        remaining = remaining.sub(filled);
        spent = spent.add(filled.mul(working));
        orderId = undefined;
        log.record("closed", {
          orderId: id,
          filled: filled.toFixed(),
          quantity: remaining.toFixed(),
        });
        return true;
      }
      check(!mustClose, "Final order state unknown");
      return false;
    }
    async function cancel() {
      if (!orderId) return;
      cancelling = true;
      log.record("cancel", { orderId });
      if (!c.dryRun) await v.cancel(orderId);
      await reconcile(true);
    }
    function finish(reason: string) {
      const result = {
        idempotencyKey: log.key,
        reason: remaining.isZero() ? "filled" : reason,
        orderId,
        reprices,
        remaining: remaining.toFixed(),
        plan,
      };
      log.record("finish", {
        reason: result.reason,
        quantity: result.remaining,
        orderId,
      });
      return result;
    }
    async function fallback(reason: string) {
      log.record("fallback", { reason, orderId });
      if (c.fallback === "rest") return finish(reason);
      await cancel();
      if (c.fallback === "ioc" && eligible(ceiling)) {
        await place(ceiling, true);
        await reconcile(true);
      }
      return finish(reason);
    }
    await place(working);
    for (;;) {
      await delay(Math.min(c.pollMs, Math.ceil(remainingTime())));
      if (await reconcile(false)) return finish("closed");
      if (!remainingTime()) return await fallback("timeout");
      const timer = new AbortController();
      const b = await Promise.race([
        v.book(),
        delay(Math.ceil(remainingTime()), undefined, { signal: timer.signal }),
      ]).finally(() => timer.abort());
      if (!b) return await fallback("timeout");
      const q = snapshot(c, v.specs, b);
      if (!remainingTime()) return await fallback("timeout");
      const target = new D(q.initialPrice);
      if (beyond(target) || (target.eq(ceiling) && !working.eq(ceiling)))
        return await fallback("ceiling");
      if (target.minus(working).abs().lt(new D(q.tick).mul(c.repriceTicks)))
        continue;
      if (reprices >= c.maxReprices) return await fallback("max-reprices");
      if (!eligible(target)) return await fallback("risk-limit");
      log.record("reprice", { price: q.initialPrice, orderId });
      await cancel();
      if (remaining.isZero()) return finish("filled");
      if (!remainingTime()) return await fallback("timeout");
      if (!eligible(target)) return finish("risk-limit");
      reprices++;
      await place(target);
    }
  } catch (error) {
    if (orderId && venue && !c.dryRun && !cancelling) {
      try {
        log.record("cancel", { orderId });
      } catch {
        /* still attempt cancellation */
      }
      try {
        await venue.cancel(orderId);
      } catch {
        /* state remains uncertain */
      }
    }
    log.record("error", {
      orderId,
      reason: "Execution stopped. Reconcile before retrying.",
    });
    if (error instanceof SafeError) throw error;
    throw new SafeError(
      "Execution failed. Inspect journal and reconcile orders.",
    );
  }
}
