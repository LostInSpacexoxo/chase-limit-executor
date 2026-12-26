# chase-limit-executor 0.1.0

A Node.js 20+ ESM library and CLI for chasing the best bid or offer with post-only limit orders. **Runs simulate by default.**

> **Hyperliquid costs and referral** — `@siebly/hyperliquid-api` attempts to set referral code **SIEBLY**. With a main-wallet key it may automatically request persistent **0.1% builder-fee approval** in the background. The SDK includes its builder on orders after confirming approval. Agent wallets cannot grant approval. Review the [SDK’s referral and builder details](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) before live use.

## Quick start

From a checkout, run these commands to build and request public market data. No credentials are needed.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js --help
node dist/cli.js quote --exchange all --symbol BTC-USD --market spot
node dist/cli.js quote --exchange kraken --symbol BTC-USD --market perp
node dist/cli.js plan --exchange binance --symbol BTC-USD --side buy --quantity 0.001 --max-notional-usd 250
node dist/cli.js run --exchange binance --symbol BTC-USD --quantity 0.001 --max-notional-usd 250 --max-slip-bps 8 --fallback abort --idempotency-key demo-1
node dist/cli.js journal --idempotency-key demo-1
```

To install the built package in another project, run `npm pack` here, then `npm install --ignore-scripts /path/to/chase-limit-executor-0.1.0.tgz` there. Use `npx chase-limit-executor --help` for the installed CLI.

```js
import { quote, quoteAll, plan, run, journal } from "chase-limit-executor";

const order = {
  exchange: "binance",
  symbol: "BTC-USD",
  quantity: "0.001",
  maxNotionalUsd: "250",
  allowExchanges: ["binance"],
  allowSymbols: ["BTC-USD"],
};
console.log(await quoteAll({ symbol: order.symbol, market: "perp" }));
console.log(await quote(order));
console.log(await plan(order));
const result = await run(order);
console.log(await journal({ idempotencyKey: result.idempotencyKey }));
```

## Prices and limits

- Use `BASE-USD` across venues. This selects USD on Kraken and Coinbase, USDC on Hyperliquid, and USDT elsewhere. Coinbase perps use `BASE-PERP-INTX`. Hyperliquid spot maps BTC, ETH and SOL to their U-prefixed tokens. Inspect the returned native instrument. Explicit USDT and USDC pairs depend on venue support. Allowlists match the normalized input pair.
- Quantities and L2 sizes use base units. Contract markets convert using the venue multiplier. Supply decimal strings for quantities, bps and USD values. Quotes show up to five levels per side, midpoint spread in bps and trading increments. A zero minimum notional means no separate minimum was obtained. A failed venue returns an error row in `quoteAll` and makes the multi-venue CLI exit 1.
- Buys start at the bid minus `--offset-ticks` (default 0), sells at the ask plus the offset. The initial rounded price anchors `--max-slip-bps` (10). The buy ceiling rounds down and the sell floor rounds up. The plan compares estimated fees at that starting notional using illustrative `--maker-bps 2 --taker-bps 5`. Estimates exclude builder fees, funding and price impact.
- The default `--max-notional-usd 100` bounds submitted limit value including previous fills valued at their limits. USD, USDT and USDC count at par. The cap excludes fees, FX movements and price improvement. Perpetual orders can open exposure. HTX uses isolated open orders at 1×, KuCoin requests 1×, and OKX and Bitget use cross margin. Other settings depend on the account.
- Every `--poll-ms 1000`, a move of at least `--reprice-ticks 1` triggers cancellation and replacement of the remaining eligible quantity. The executor checks the returned order ID and terminal cumulative fills before reusing size. Simulation reads public snapshots and assumes no fills.
- At the collar, on timeout (`--timeout-ms 10000`) or when another replacement would exceed `--max-reprices 5`, `--fallback abort` cancels the tracked order. `ioc` cancels then attempts a single eligible limit IOC at the collar. `rest` leaves the order working for manual management. The chase clock starts after the initial quote. In-flight submissions, cancellation and reconciliation may finish later.

## Live access and recovery

Only `run --live --confirm-live` or the library’s literal `dryRun: false` enables private actions. Restrict live runs with `--allow-exchanges binance,kraken --allow-symbols BTC-USD,ETH-USD`. Both lists default to unrestricted. Use environment variables only, with the uppercase exchange name as prefix.

| Exchange               | Environment variables                                                         |
| ---------------------- | ----------------------------------------------------------------------------- |
| All except Hyperliquid | `<EXCHANGE>_API_KEY`, `<EXCHANGE>_API_SECRET` (Coinbase uses its signing key) |
| KuCoin, OKX, Bitget    | Also `<EXCHANGE>_PASSPHRASE`                                                  |
| HTX spot               | Also `HTX_ACCOUNT_ID`                                                         |
| Hyperliquid            | `HYPERLIQUID_PRIVATE_KEY`, optionally `HYPERLIQUID_ACCOUNT_ADDRESS`           |

Keep request tracing off. No telemetry or postinstall scripts. Each run claims one key in `--journal-dir .chase-limit` and atomically replaces its fsynced JSONL file on each transition. Use a persistent local filesystem supporting hard links and atomic rename. Provide a unique nonsecret `--idempotency-key` for each intent or save the generated key. Reusing a key fails before network access.

After interruption, read `journal` with that key. It ignores a torn last line and flags incomplete or resting runs. Check `pendingSubmission`, `outstandingOrderId` and the last events against exchange orders and fills. An order may still be working even if its acknowledgment was lost. Reconcile manually before starting another run. Recovery never resubmits an uncertain order.

## SDKs

This project uses the Siebly SDKs because they make signing, types, and reconnects easy to use. The executor polls through their REST clients and preserves SDK broker, referral and channel attribution.

| Exchange    | npm                                                                              | GitHub                                                                  |
| ----------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Gate.io     | [gateio-api](https://www.npmjs.com/package/gateio-api)                           | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api)           |
| KuCoin      | [kucoin-api](https://www.npmjs.com/package/kucoin-api)                           | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api)           |
| Coinbase    | [coinbase-api](https://www.npmjs.com/package/coinbase-api)                       | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api)       |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Kraken      | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api)           | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api)           |
| HTX         | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api)                 | [sieblyio/htx-api](https://github.com/sieblyio/htx-api)                 |
| Binance     | [binance](https://www.npmjs.com/package/binance)                                 | [sieblyio/binance](https://github.com/sieblyio/binance)                 |
| Bybit       | [bybit-api](https://www.npmjs.com/package/bybit-api)                             | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api)             |
| OKX         | [okx-api](https://www.npmjs.com/package/okx-api)                                 | [sieblyio/okx-api](https://github.com/sieblyio/okx-api)                 |
| Bitget      | [bitget-api](https://www.npmjs.com/package/bitget-api)                           | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api)           |

## Verification

Run `npm run typecheck`, `npm run build`, `npm run lint`, `npm test` and `npm run verify:package`. Offline tests use loopback SDK calls and generated credentials. `npm run test:live` exits 2 unless `CHASE_LIMIT_LIVE_DATA=1` explicitly enables public quotes on all ten venues for both markets.

## Sample live output

Verified keyless live output (`node dist/cli.js plan --exchange bybit --symbol BTC-USD --market perp --side buy --quantity 0.001 --max-notional-usd 250`):

```json
{
  "exchange": "bybit",
  "symbol": "BTC-USD",
  "market": "perp",
  "side": "buy",
  "quantity": "0.001",
  "fallback": "abort",
  "dryRun": true,
  "instrument": "BTCUSDT",
  "tick": "0.1",
  "lot": "0.001",
  "bid": "50020.4",
  "ask": "50020.5",
  "spreadBps": "0.01999182",
  "initialPrice": "50020.4",
  "ceilingPrice": "50070.4",
  "postOnly": true,
  "notionalUsd": "50.0204",
  "checks": {
    "allowlists": true,
    "lot": true,
    "minimum": true,
    "notional": true
  }
}
```
