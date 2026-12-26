#!/usr/bin/env node
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { check, SafeError } from "./core.js";
import {
  disclosure,
  exchanges,
  quote,
  quoteAll,
  plan,
  run,
  journal,
  type Options,
  type Exchange,
} from "./index.js";

const help = `chase-limit-executor 0.1.0

  quote   --symbol BTC-USD [--exchange all]
  plan    --exchange NAME --symbol BTC-USD --quantity BASE
  run     --exchange NAME --symbol BTC-USD --quantity BASE
  journal --idempotency-key ID [--journal-dir DIR]

Exchanges: ${exchanges.join(", ")}
Defaults:
  --market spot|perp (spot)  --side buy|sell (buy)
  --offset-ticks 0   --max-slip-bps 10  --reprice-ticks 1
  --poll-ms 1000     --max-reprices 5   --timeout-ms 10000
  --fallback abort|ioc|rest (abort)     --max-notional-usd 100
  --maker-bps 2      --taker-bps 5
  --allow-exchanges CSV   --allow-symbols CSV (unrestricted when omitted)
  --journal-dir .chase-limit   --idempotency-key ID (generated)

Runs simulate by default. Only run --live --confirm-live submits orders.
Use environment variables for credentials. Never pass secrets as arguments.
${disclosure}`;
const string = { type: "string" } as const;
const boolean = { type: "boolean" } as const;
const args = process.argv.slice(2);
if (
  args.includes("--live") &&
  args.some((x) => x === "hyperliquid" || x === "--exchange=hyperliquid")
)
  console.error(disclosure);
async function main() {
  const {
    values: v,
    positionals,
    tokens,
  } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      help: { ...boolean, short: "h" },
      live: boolean,
      "confirm-live": boolean,
      exchange: string,
      symbol: string,
      quantity: string,
      market: string,
      side: string,
      fallback: string,
      "offset-ticks": string,
      "max-slip-bps": string,
      "reprice-ticks": string,
      "poll-ms": string,
      "max-reprices": string,
      "timeout-ms": string,
      "max-notional-usd": string,
      "maker-bps": string,
      "taker-bps": string,
      "allow-exchanges": string,
      "allow-symbols": string,
      "idempotency-key": string,
      "journal-dir": string,
    },
  });
  if (v.help || !args.length) {
    console.log(help);
    return;
  }
  const names = tokens.filter((t) => t.kind === "option").map((t) => t.name);
  check(new Set(names).size === names.length, "Duplicate option");
  const [command] = positionals;
  check(
    positionals.length === 1 &&
      ["quote", "plan", "run", "journal"].includes(command),
    "Expected quote, plan, run or journal",
  );
  check(
    !(v.live || v["confirm-live"]) ||
      (command === "run" && v.live && v["confirm-live"]),
    "Live orders require run --live --confirm-live",
  );
  const files = {
    journalDir: v["journal-dir"],
    idempotencyKey: v["idempotency-key"],
  };
  if (command === "journal") return journal(files);
  check(v.symbol, "Symbol required");
  const integer = (s?: string) => {
    if (s === undefined) return;
    check(/^\d+$/.test(s), "Expected an unsigned integer");
    return Number(s);
  };
  const options: Options = {
    ...files,
    exchange: v.exchange as Exchange,
    symbol: v.symbol,
    quantity: v.quantity,
    market: v.market as Options["market"],
    side: v.side as Options["side"],
    fallback: v.fallback as Options["fallback"],
    maxSlipBps: v["max-slip-bps"],
    maxNotionalUsd: v["max-notional-usd"],
    makerBps: v["maker-bps"],
    takerBps: v["taker-bps"],
    pollMs: integer(v["poll-ms"]),
    maxReprices: integer(v["max-reprices"]),
    timeoutMs: integer(v["timeout-ms"]),
    offsetTicks: integer(v["offset-ticks"]),
    repriceTicks: integer(v["reprice-ticks"]),
    allowExchanges: v["allow-exchanges"]?.split(",") as Exchange[] | undefined,
    allowSymbols: v["allow-symbols"]?.split(","),
    dryRun: !(v.live && v["confirm-live"]),
  };
  if (command === "quote") {
    if (v.exchange !== undefined && v.exchange !== "all") return quote(options);
    const results = await quoteAll(options);
    if (results.some((r) => "error" in r)) process.exitCode = 1;
    return results;
  }
  check(
    v.exchange && exchanges.includes(options.exchange),
    "Choose one exchange",
  );
  check(options.quantity, "Quantity required");
  if (command === "plan") return plan(options);
  if (!options.idempotencyKey) {
    options.idempotencyKey = randomUUID();
    console.error("Journal key " + options.idempotencyKey);
  }
  return run(options);
}
try {
  const result = await main();
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(
    e instanceof SafeError
      ? e.message
      : "Invalid arguments or request failed. See --help.",
  );
  process.exitCode = 1;
}
