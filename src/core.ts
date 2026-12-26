import { Decimal } from "decimal.js";

export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export const disclosure =
  "Hyperliquid SDK attempts referral code SIEBLY and may request persistent 0.1% builder-fee approval with a main wallet.";
export interface Options {
  exchange: Exchange;
  symbol: string;
  market?: "spot" | "perp";
  side?: "buy" | "sell";
  quantity?: string;
  offsetTicks?: number;
  maxSlipBps?: string;
  repriceTicks?: number;
  pollMs?: number;
  maxReprices?: number;
  timeoutMs?: number;
  fallback?: "abort" | "ioc" | "rest";
  maxNotionalUsd?: string;
  makerBps?: string;
  takerBps?: string;
  allowSymbols?: string[];
  allowExchanges?: Exchange[];
  dryRun?: boolean;
  journalDir?: string;
  idempotencyKey?: string;
}
export class SafeError extends Error {}
export function check(
  value: unknown,
  message = "Invalid exchange response",
): asserts value {
  if (!value) throw new SafeError(message);
}
export const D = Decimal.clone({ precision: 100 });
export function decimal(value: unknown) {
  check(
    typeof value === "string" || typeof value === "number",
    "Expected a decimal",
  );
  if (typeof value === "string")
    check(
      value.length <= 100 &&
        /^(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:e[+-]?[0-9]+)?$/i.test(value),
      "Invalid decimal",
    );
  const d = new D(value);
  check(
    d.isFinite() && d.gte(0) && d.e < 32 && d.dp() <= 30,
    "Invalid decimal",
  );
  return d;
}
export function positive(value: unknown) {
  const d = decimal(value);
  check(d.gt(0), "Expected a positive decimal");
  return d;
}
export function step(places: unknown) {
  check(
    typeof places === "number" ||
      (typeof places === "string" && /^-?\d+$/.test(places)),
  );
  const n = Number(places);
  check(Number.isInteger(n) && n >= -20 && n <= 24);
  return new D(10).pow(-n).toFixed();
}
// Only convert at SDK boundaries that require a number.
export function numeric(value: string) {
  const n = Number(value);
  check(
    new D(value).eq(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER,
    "SDK number out of range",
  );
  return n;
}
export function numericId(id: string) {
  check(/^[1-9][0-9]*$/.test(id), "Invalid numeric order ID");
  return numeric(id);
}
function pair(s: string) {
  const m = /^([A-Z0-9]{1,16})[-/_]?(USDT|USDC|USD)$/.exec(s.toUpperCase());
  check(m, "Expected a USD, USDT or USDC pair");
  return m[1] + "-" + m[2];
}
export function normalize(o: Options) {
  const symbol = pair(o.symbol),
    market = o.market ?? "spot",
    side = o.side ?? "buy",
    fallback = o.fallback ?? "abort";
  check(
    exchanges.includes(o.exchange) &&
      ["spot", "perp"].includes(market) &&
      ["buy", "sell"].includes(side) &&
      ["abort", "rest", "ioc"].includes(fallback),
    "Invalid exchange, market, side or fallback",
  );
  check(
    o.allowExchanges === undefined ||
      (Array.isArray(o.allowExchanges) &&
        o.allowExchanges.includes(o.exchange)),
    "Exchange denied",
  );
  check(
    o.allowSymbols === undefined ||
      (Array.isArray(o.allowSymbols) &&
        o.allowSymbols.map(pair).includes(symbol)),
    "Symbol denied",
  );
  const maxSlipBps = decimal(o.maxSlipBps ?? "10");
  check(maxSlipBps.lt(10000), "Invalid slippage cap");
  function count(n: number, min = 0) {
    check(
      Number.isSafeInteger(n) && n >= min && n <= 2147483647,
      "Invalid count or interval",
    );
    return n;
  }
  return {
    exchange: o.exchange,
    symbol,
    market,
    side,
    quantity:
      o.quantity === undefined ? undefined : positive(o.quantity).toFixed(),
    fallback,
    offsetTicks: count(o.offsetTicks ?? 0),
    repriceTicks: count(o.repriceTicks ?? 1, 1),
    pollMs: count(o.pollMs ?? 1000, 1),
    timeoutMs: count(o.timeoutMs ?? 10000, 1),
    maxReprices: count(o.maxReprices ?? 5),
    maxSlipBps: maxSlipBps.toFixed(),
    maxNotionalUsd: positive(o.maxNotionalUsd ?? "100").toFixed(),
    makerBps: decimal(o.makerBps ?? "2").toFixed(),
    takerBps: decimal(o.takerBps ?? "5").toFixed(),
    dryRun: o.dryRun !== false,
  };
}
export type Config = ReturnType<typeof normalize>;
export function spec(
  instrument: string,
  tick: unknown,
  lot: unknown,
  minQty: unknown = lot,
  minNotional: unknown = 0,
  contract: unknown = 1,
  significant = false,
) {
  const unit = positive(contract);
  return {
    instrument,
    tick: positive(tick).toFixed(),
    lot: positive(lot).mul(unit).toFixed(),
    minQty: decimal(minQty).mul(unit).toFixed(),
    minNotional: decimal(minNotional).toFixed(),
    contractSize: unit.toFixed(),
    significant,
  };
}
export type Spec = ReturnType<typeof spec>;
export interface Book {
  bids: unknown[];
  asks: unknown[];
}
export interface Venue {
  specs: Spec;
  book(): Promise<Book>;
  place(price: string, size: string, ioc: boolean): Promise<unknown>;
  cancel(id: string): Promise<unknown>;
  status(id: string): Promise<{ closed: boolean; filled: unknown }>;
}
export function state(
  id: string,
  received: unknown,
  status: unknown,
  filled: unknown,
  terminal: string[],
) {
  check(String(received) === id && typeof status === "string" && status.length);
  return { closed: terminal.includes(status), filled };
}
function levels(rows: unknown[], unit: string) {
  check(rows.length);
  return rows.slice(0, 5).map((row) => {
    check(Array.isArray(row));
    return [
      positive(row[0]).toFixed(),
      positive(row[1]).mul(unit).toFixed(),
    ] as const;
  });
}
function tickAt(s: Spec, price: Decimal) {
  // Hyperliquid allows integer prices and otherwise up to five significant digits.
  return s.significant
    ? D.max(s.tick, D.min(1, new D(10).pow(price.e - 4)))
    : new D(s.tick);
}
export function snapshot(c: Config, s: Spec, b: Book) {
  const bids = levels(b.bids, s.contractSize),
    asks = levels(b.asks, s.contractSize);
  const bid = new D(bids[0][0]),
    ask = new D(asks[0][0]);
  check(bid.lt(ask), "Crossed book");
  const buy = c.side === "buy",
    ref = buy ? bid : ask;
  const tick = tickAt(s, ref);
  function rounded(p: Decimal) {
    const step = tickAt(s, p);
    const result = p
      .div(step)
      .toDecimalPlaces(0, buy ? D.ROUND_FLOOR : D.ROUND_CEIL)
      .mul(step);
    check(result.gt(0), "Price outside trading range");
    return result;
  }
  const initial = rounded(ref.add(tick.mul(c.offsetTicks).mul(buy ? -1 : 1)));
  const ceiling = rounded(
    initial.mul(
      new D(c.maxSlipBps)
        .div(10000)
        .mul(buy ? 1 : -1)
        .add(1),
    ),
  );
  return {
    exchange: c.exchange,
    symbol: c.symbol,
    market: c.market,
    side: c.side,
    ...s,
    tick: tick.toFixed(),
    bids,
    asks,
    bid: bid.toFixed(),
    ask: ask.toFixed(),
    spreadBps: ask.minus(bid).mul(20000).div(ask.add(bid)).toFixed(8),
    initialPrice: initial.toFixed(),
    ceilingPrice: ceiling.toFixed(),
  };
}
export type Quote = ReturnType<typeof snapshot>;
export function makePlan(c: Config, q: Quote) {
  const qty = positive(c.quantity);
  check(
    qty.mod(q.lot).isZero() && qty.gte(q.minQty),
    "Quantity violates lot or minimum",
  );
  const cost = qty.mul(q.initialPrice);
  const worst = qty.mul(D.max(q.initialPrice, q.ceilingPrice));
  check(worst.lte(c.maxNotionalUsd), "Notional cap exceeded");
  check(cost.gte(q.minNotional), "Below minimum notional");
  return {
    ...c,
    ...q,
    quantity: qty.toFixed(),
    postOnly: true,
    notionalUsd: cost.toFixed(),
    maxPlannedUsd: worst.toFixed(),
    estimatedMakerFeeUsd: cost.mul(c.makerBps).div(10000).toFixed(),
    estimatedTakerFeeUsd: cost.mul(c.takerBps).div(10000).toFixed(),
    checks: { allowlists: true, lot: true, minimum: true, notional: true },
  };
}
