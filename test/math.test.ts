import test from "node:test";
import assert from "node:assert/strict";
import { normalize, snapshot, makePlan, spec } from "../src/core.js";
const options = {
  exchange: "binance",
  symbol: "BTC-USD",
  quantity: "0.3",
  offsetTicks: 1,
  maxSlipBps: "11",
} as const;
const market = spec("BTCUSDT", "0.05", "0.1", "0.1", "5");
const book = { bids: [["100", "1"]], asks: [["100.05", "2"]] };
test("passive side and collar both round inward on non-power-of-ten ticks", () => {
  for (const [side, initial, ceiling] of [
    ["buy", "99.95", "100.05"],
    ["sell", "100.1", "100"],
  ] as const) {
    const config = normalize({ ...options, side });
    const plan = makePlan(config, snapshot(config, market, book));
    assert.equal(plan.initialPrice, initial);
    assert.equal(plan.ceilingPrice, ceiling);
    assert.equal(plan.dryRun, true);
  }
});
test("reject invalid risk limits and malformed data before submission", () => {
  for (const changes of [
    { maxSlipBps: "-1" },
    { maxSlipBps: "10000" },
    { maxNotionalUsd: "29" },
    { quantity: "0.31" },
    { quantity: "0.01" },
    { allowSymbols: ["ETH-USD"] },
    { allowExchanges: ["okx"] },
    { pollMs: 0 },
    { maxReprices: -1 },
    { maxNotionalUsd: "Infinity" },
  ]) {
    assert.throws(() => {
      const c = normalize({ ...options, ...changes } as typeof options);
      makePlan(c, snapshot(c, market, book));
    });
  }
  const c = normalize(options);
  assert.throws(() => snapshot(c, market, { ...book, asks: book.bids }));
});
