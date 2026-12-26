import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../src/executor.js";
import {
  exchanges,
  journal,
  type Exchange,
  type Options,
} from "../src/index.js";

function fixtures(exchange: Exchange, perp: boolean) {
  const symbol = "BTCUSDT",
    pair = "BTC-USDT",
    id = "123",
    product_id = perp ? "BTC-PERP-INTX" : "BTC-USD";
  const data = (data: unknown) => ({
    data,
    code: exchange === "kucoin" ? "200000" : "00000",
    status: "ok",
  });
  const result = (result: unknown) => ({ result, error: [], retCode: 0 });
  const okx = (item: unknown) => ({ code: "0", msg: "", data: [item] });
  const gate = "BTC_USDT";
  const instrument = perp ? "BTC-USDT-SWAP" : pair;
  const meta = {
    binance: {
      symbols: [
        {
          symbol,
          status: "TRADING",
          contractType: "PERPETUAL",
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
            { filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01" },
            { filterType: "NOTIONAL", minNotional: "5" },
          ],
        },
      ],
    },
    bybit: result({
      list: [
        {
          symbol,
          status: "Trading",
          priceFilter: { tickSize: "0.1" },
          lotSizeFilter: {
            minOrderQty: "0.01",
            qtyStep: "0.01",
            basePrecision: "0.01",
            minOrderAmt: "5",
          },
        },
      ],
    }),
    okx: okx({
      instId: instrument,
      state: "live",
      tickSz: "0.1",
      lotSz: perp ? "1" : "0.01",
      minSz: "0.01",
      ctValCcy: "BTC",
      ctVal: "0.01",
      ctType: "linear",
    }),
    gateio: perp
      ? {
          name: gate,
          order_price_round: "0.1",
          order_size_min: 1,
          quanto_multiplier: "0.01",
        }
      : {
          id: gate,
          trade_status: "tradable",
          precision: 1,
          amount_precision: 2,
          min_quote_amount: "5",
        },
    bitget: data([
      {
        symbol,
        status: "online",
        symbolStatus: "normal",
        pricePrecision: "1",
        quantityPrecision: "2",
        priceEndStep: "1",
        pricePlace: "1",
        sizeMultiplier: "0.01",
        minTradeUSDT: "5",
      },
    ]),
    kucoin: data(
      perp
        ? {
            symbol: "XBTUSDTM",
            tickSize: 0.1,
            lotSize: 1,
            multiplier: 0.01,
            status: "Open",
          }
        : {
            symbol: pair,
            priceIncrement: "0.1",
            baseIncrement: "0.01",
            enableTrading: true,
            minFunds: "5",
          },
    ),
    coinbase: {
      product_id,
      price_increment: "0.1",
      base_increment: "0.01",
      quote_min_size: "5",
    },
    kraken: perp
      ? {
          result: "success",
          instruments: [
            {
              symbol: "PF_XBTUSD",
              tradeable: true,
              tickSize: 0.1,
              contractValueTradePrecision: 2,
            },
          ],
        }
      : result({
          XXBTZUSD: {
            altname: "XBTUSD",
            status: "online",
            tick_size: "0.1",
            lot_decimals: 2,
          },
        }),
    htx: data([
      perp
        ? {
            contract_code: pair,
            contract_status: 1,
            price_tick: 0.1,
            contract_size: 0.01,
          }
        : { symbol: "btcusdt", state: "online", pp: 1, ap: 2, minov: "5" },
    ]),
    hyperliquid: null,
  }[exchange];
  function book(price: string) {
    const row = (p: string) =>
      exchange === "gateio" && perp
        ? { p, s: 10 }
        : exchange === "coinbase"
          ? { price: p, size: "1" }
          : exchange === "hyperliquid"
            ? { px: p, sz: "1" }
            : [p, "1"];
    const bids = [row(price)],
      asks = [row("105")],
      b = { bids, asks };
    return {
      binance: b,
      bybit: result({ a: asks, b: bids }),
      okx: okx(b),
      gateio: b,
      bitget: data(b),
      kucoin: data(b),
      coinbase: { pricebook: b },
      kraken: perp
        ? { result: "success", orderBook: b }
        : result({ XXBTZUSD: b }),
      htx: { status: "ok", tick: b },
      hyperliquid: { levels: [bids, asks] },
    }[exchange];
  }
  const place = {
    binance: { orderId: 123 },
    bybit: result({ orderId: id }),
    okx: okx({ ordId: id, sCode: "0" }),
    gateio: { id },
    bitget: data({ orderId: id }),
    kucoin: data({ orderId: id }),
    coinbase: { success: true, success_response: { order_id: id } },
    kraken: perp
      ? { result: "success", sendStatus: { order_id: id, status: "placed" } }
      : result({ txid: [id] }),
    htx: data(perp ? { order_id_str: id } : id),
    hyperliquid: {
      status: "ok",
      response: {
        type: "order",
        data: { statuses: [{ resting: { oid: 123 } }] },
      },
    },
  }[exchange];
  function status(closed: boolean, filled = "0") {
    const order = {
      orderId: id,
      id,
      baseVolume: filled,
      status: closed ? "filled" : "live",
      state: closed ? "filled" : "live",
    };
    return {
      binance: {
        orderId: 123,
        status: closed ? "CANCELED" : "NEW",
        executedQty: filled,
      },
      bybit: result({
        list: [
          {
            orderId: id,
            orderStatus: closed ? "Cancelled" : "New",
            cumExecQty: filled,
          },
        ],
      }),
      okx: okx({ ordId: id, state: order.state, accFillSz: filled }),
      gateio: {
        id,
        status: closed ? (perp ? "finished" : "closed") : "open",
        filled_amount: filled,
        size: 20,
        left: 20,
      },
      bitget: data(perp ? order : [order]),
      kucoin: data({
        id,
        status: closed ? "done" : "open",
        active: !closed,
        dealSize: filled,
      }),
      coinbase: {
        order: {
          order_id: id,
          status: closed ? "CANCELLED" : "OPEN",
          filled_size: filled,
        },
      },
      kraken: perp
        ? {
            result: "success",
            orders: [
              {
                order: { orderId: id, filled: 0 },
                status: closed ? "CANCELLED" : "ENTERED_BOOK",
              },
            ],
          }
        : result({
            [id]: { vol_exec: filled, status: closed ? "canceled" : "open" },
          }),
      htx: data(
        perp
          ? [{ order_id_str: id, status: closed ? 7 : 3, trade_volume: 0 }]
          : {
              id,
              state: closed ? "canceled" : "submitted",
              "field-amount": filled,
            },
      ),
      hyperliquid: {
        status: "order",
        order: {
          order: { oid: 123, origSz: "0.2", sz: "0.2" },
          status: closed ? "canceled" : "open",
        },
      },
    }[exchange];
  }
  const cancel =
    exchange === "coinbase"
      ? { results: [{ success: true, order_id: id }] }
      : exchange === "kraken"
        ? perp
          ? { result: "success", cancelStatus: { status: "cancelled" } }
          : result({ count: 1 })
        : {
            ...data({}),
            ...result({ count: 1 }),
            ...(exchange === "okx" ? okx({ ordId: id, sCode: "0" }) : {}),
            ...(exchange === "hyperliquid"
              ? {
                  status: "ok",
                  response: { type: "cancel", data: { statuses: ["success"] } },
                }
              : {}),
          };
  return { meta, book, place, cancel, status };
}
async function harness(
  t: import("node:test").TestContext,
  exchange: Exchange,
  perp: boolean,
) {
  const dir = mkdtempSync(join(tmpdir(), "chase-"));
  const prefix = exchange.toUpperCase() + "_";
  const fake = () => randomBytes(32).toString("base64");
  const vars = {
    API_KEY: fake(),
    API_SECRET:
      exchange === "coinbase"
        ? generateKeyPairSync("ec", { namedCurve: "P-256" })
            .privateKey.export({ format: "pem", type: "pkcs8" })
            .toString()
        : fake(),
    PASSPHRASE: fake(),
    ACCOUNT_ID: "123",
    PRIVATE_KEY: "0x" + randomBytes(32).toString("hex"),
    ACCOUNT_ADDRESS: "0x" + randomBytes(20).toString("hex"),
  };
  for (const [key, value] of Object.entries(vars))
    process.env[prefix + key] = value;
  const calls: {
    path: string;
    method: string;
    params: any;
    headers: import("node:http").IncomingHttpHeaders;
  }[] = [];
  const queue: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    const url = new URL(req.url!, "http://localhost");
    const params = {
      ...Object.fromEntries(url.searchParams),
      ...(body.startsWith("{")
        ? JSON.parse(body)
        : Object.fromEntries(new URLSearchParams(body))),
    };
    const path = url.pathname;
    calls.push({ path, params, headers: req.headers, method: req.method! });
    const info: Record<string, unknown> = {
      allPerpMetas: [{ universe: [{ name: "BTC", szDecimals: 5 }] }],
      spotMeta: {
        tokens: [
          { index: 0, name: "USDC", szDecimals: 2 },
          { index: 1, name: "UBTC", szDecimals: 6 },
        ],
        universe: [{ name: "@1", index: 1, tokens: [1, 0] }],
      },
      perpDexs: [null],
      maxBuilderFee: 100,
      setReferrer: { status: "ok", response: { type: "default" } },
    };
    const response = info[params.action?.type ?? params.type] ?? queue.shift();
    res.setHeader("content-type", "application/json");
    if (!response) res.statusCode = 500;
    res.end(JSON.stringify(response ?? { message: vars.API_KEY }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
    for (const key of Object.keys(vars)) delete process.env[prefix + key];
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const options: Options = {
    exchange,
    symbol: "BTC-USD",
    market: perp ? "perp" : "spot",
    quantity: "0.2",
    pollMs: 1,
    maxSlipBps: "100",
    dryRun: false,
    journalDir: dir,
    idempotencyKey: "test",
    fallback: "ioc",
  };
  const run = (o: Partial<Options> = {}) =>
    execute({ ...options, ...o }, "http://127.0.0.1:" + address.port);
  return { run, calls, queue, options, vars, ...fixtures(exchange, perp) };
}
for (const exchange of exchanges)
  for (const perp of [false, true])
    test(exchange + (perp ? " perp" : " spot"), async (t) => {
      const { queue, run, calls, meta, book, place, cancel, status, options } =
        await harness(t, exchange, perp);
      if (meta) queue.push(meta);
      queue.push(
        book("100"),
        place,
        status(false),
        book("100.5"),
        cancel,
        status(true),
        place,
        status(false),
        book("102"),
        cancel,
        status(true),
        place,
        status(true),
      );
      const r = await run().catch((e) => {
        t.diagnostic(
          calls
            .map(
              (x) =>
                x.method + " " + x.path + " " + Object.keys(x.params).join(","),
            )
            .join("\n"),
        );
        throw e;
      });
      assert.equal(r.reprices, 1);
      assert.equal(r.reason, "ceiling");
      assert.equal(queue.length, 0);
      const log = await journal(options);
      assert.equal(log.needsReconciliation, false);
      assert.deepEqual(
        log.entries
          .filter((x) => ["place", "ioc"].includes(x.event))
          .map((x) => x.price),
        ["100", "100.5", "101"],
      );
      const flow = calls
        .filter(
          ({ params: p }) =>
            exchange !== "hyperliquid" ||
            ["l2Book", "orderStatus", "order", "cancel"].includes(
              p.action?.type ?? p.type,
            ),
        )
        .slice(meta ? 1 : 0);
      const orders = [flow[1], flow[6], flow[11]];
      for (const i of [4, 9]) {
        const { path, params: p, headers: h } = flow[i];
        const target =
          p.orderId ??
          p.order_id ??
          p.order_ids?.[0] ??
          p.ordId ??
          p.txid ??
          p.action?.cancels?.[0]?.o;
        assert(
          path.split("/").includes("123") || String(target) === "123",
          exchange,
        );
        if (exchange === "gateio")
          assert.equal(h["x-gate-channel-id"], "gateapinode");
        if (exchange === "bitget")
          assert.equal(h["x-channel-api-code"], "hbnni");
        if (exchange === "bybit") assert.equal(h["x-referer"], "bybitapinode");
        if (exchange === "kraken")
          assert.equal(p.broker, "AA56 N84G TOOP ELJQ");
        if (exchange === "kucoin")
          assert.equal(
            h["kc-api-partner"],
            perp ? "NODESDKFUTURES" : "NODESDK",
          );
      }
      for (const [i, { headers: h, params: p }] of orders.entries()) {
        const ioc = i === 2;
        const config = p.order_configuration;
        const cb = config?.limit_limit_gtc ?? config?.sor_limit_ioc;
        const wire = p.action?.orders?.[0];
        const price =
          p.price ?? p.px ?? p.limitPrice ?? wire?.p ?? cb?.limit_price;
        const size =
          p.size ??
          p.quantity ??
          p.amount ??
          p.qty ??
          p.sz ??
          p.volume ??
          wire?.s ??
          cb?.base_size;
        assert.equal(String(price), ["100", "100.5", "101"][i]);
        assert.equal(
          String(size),
          perp && ["okx", "gateio", "kucoin", "htx"].includes(exchange)
            ? "20"
            : "0.2",
        );
        switch (exchange) {
          case "binance":
            assert.match(
              p.newClientOrderId,
              perp ? /^x-AmC1cKnh/ : /^x-C5MUFJUJ/,
            );
            assert.equal(
              p.timeInForce ?? p.type,
              ioc ? "IOC" : perp ? "GTX" : "LIMIT_MAKER",
            );
            break;
          case "gateio":
            assert.equal(h["x-gate-channel-id"], "gateapinode");
            assert.equal(p.tif ?? p.time_in_force, ioc ? "ioc" : "poc");
            break;
          case "bitget":
            assert.equal(h["x-channel-api-code"], "hbnni");
            assert.equal(p.force, ioc ? "ioc" : "post_only");
            break;
          case "kucoin":
            assert.equal(
              h["kc-api-partner"],
              perp ? "NODESDKFUTURES" : "NODESDK",
            );
            assert(h["kc-api-partner-sign"]);
            assert.equal(p.postOnly, !ioc);
            assert.equal(p.timeInForce, ioc ? "IOC" : "GTC");
            break;
          case "okx":
            assert.equal(p.tag, "159881cb7207BCDE");
            assert.equal(p.ordType, ioc ? "ioc" : "post_only");
            break;
          case "bybit":
            assert.equal(h["x-referer"], "bybitapinode");
            assert.equal(p.timeInForce, ioc ? "IOC" : "PostOnly");
            break;
          case "coinbase":
            assert.match(p.client_order_id, /^cbnode/);
            assert(
              ioc
                ? p.order_configuration.sor_limit_ioc
                : p.order_configuration.limit_limit_gtc.post_only,
            );
            break;
          case "kraken":
            assert.equal(p.broker, "AA56 N84G TOOP ELJQ");
            assert.equal(
              perp ? p.orderType : (p.oflags ?? p.timeinforce),
              ioc ? (perp ? "ioc" : "IOC") : "post",
            );
            break;
          case "htx":
            assert.equal(p.channel_code, "AA8568bd0c");
            assert.equal(
              p.order_price_type ?? p.type,
              ioc
                ? perp
                  ? "ioc"
                  : "buy-ioc"
                : perp
                  ? "post_only"
                  : "buy-limit-maker",
            );
            break;
          case "hyperliquid":
            assert(calls.some((x) => x.params.action?.code === "SIEBLY"));
            assert.deepEqual(p.action.builder, {
              b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
              f: 100,
            });
            assert.equal(p.action.orders[0].t.limit.tif, ioc ? "Ioc" : "Alo");
            break;
        }
      }
    });
test("default dry run polls only public data and rejects duplicate keys even after a torn tail", async (t) => {
  const { queue, run, meta, book, calls, options } = await harness(
    t,
    "binance",
    false,
  );
  queue.push(meta, book("100"), book("100.1"), book("100.5"), book("102"));
  const result = await run({ dryRun: undefined, repriceTicks: 3 });
  assert.equal(result.plan.dryRun, true);
  assert.equal(result.reprices, 1);
  assert.equal(calls.length, 5);
  assert(calls.every((r) => r.method === "GET" && !r.headers["x-mbx-apikey"]));
  appendFileSync(join(options.journalDir!, "test.jsonl"), '{"event"');
  const j = await journal(options);
  assert(j.truncated && j.needsReconciliation);
  assert.equal(j.entries.at(-1)?.event, "finish");
  await assert.rejects(run(), /already used/);
  assert.equal(calls.length, 5);
});
test("risk and allowlist checks fail before private traffic", async (t) => {
  const { queue, run, meta, book, calls } = await harness(t, "binance", false);
  await assert.rejects(run({ allowExchanges: ["okx"] }));
  await assert.rejects(run({ allowSymbols: ["ETH-USD"] }));
  assert.equal(calls.length, 0);
  queue.push(meta, book("100"));
  await assert.rejects(run({ maxNotionalUsd: "20" }), /cap/);
  assert.equal(calls.length, 2);
  assert(calls.every((r) => r.method === "GET"));
});
test("partial fill during cancellation reduces the next order and stops on full fill", async (t) => {
  const { queue, run, meta, book, place, cancel, status, calls } =
    await harness(t, "binance", false);
  queue.push(
    meta,
    book("100"),
    place,
    status(false, "0.04"),
    book("100.5"),
    cancel,
    status(true, "0.08"),
    place,
    status(true, "0.12"),
  );
  const r = await run();
  assert.equal(r.reason, "filled");
  assert.equal(calls[7].params.quantity, "0.12");
  assert.equal(calls.filter((x) => x.method === "DELETE").length, 1);
});
test("unrelated order in response never becomes a cancel target", async (t) => {
  const { queue, run, meta, book, place, cancel, calls, options } =
    await harness(t, "binance", false);
  queue.push(
    meta,
    book("100"),
    place,
    { orderId: 999, status: "NEW", executedQty: "0" },
    cancel,
  );
  await assert.rejects(run());
  assert.deepEqual(
    calls.filter((x) => x.method === "DELETE").map((x) => x.params.orderId),
    ["123"],
  );
  assert.equal((await journal(options)).outstandingOrderId, "123");
});
test("ambiguous submission is redacted and never replayed", async (t) => {
  const { queue, run, meta, book, options, vars, calls } = await harness(
    t,
    "binance",
    false,
  );
  queue.push(meta, book("100"));
  await assert.rejects(run(), (e) => !String(e).includes(vars.API_KEY));
  const j = await journal(options);
  assert(j.pendingSubmission && j.needsReconciliation);
  const text = readFileSync(join(options.journalDir!, "test.jsonl"), "utf8");
  for (const field of ["API_KEY", "API_SECRET"] as const)
    assert(!text.includes(vars[field]));
  await assert.rejects(run(), /already used/);
  assert.equal(calls.length, 3);
});
test("max reprices and rest retain ownership for manual reconciliation", async (t) => {
  const { queue, run, meta, book, place, status, options, calls } =
    await harness(t, "binance", false);
  queue.push(meta, book("100"), place, status(false), book("100.5"));
  const r = await run({ maxReprices: 0, fallback: "rest" });
  assert.equal(r.reason, "max-reprices");
  assert.equal(r.orderId, "123");
  assert((await journal(options)).needsReconciliation);
  assert(!calls.some((x) => x.method === "DELETE"));
});
test("timeout abort cancels the submitted order only", async (t) => {
  const { queue, run, meta, book, place, cancel, status, calls } =
    await harness(t, "binance", false);
  queue.push(meta, book("100"), place, cancel, status(true));
  const r = await run({ pollMs: 500, timeoutMs: 10, fallback: "abort" });
  assert.equal(r.reason, "timeout");
  assert.equal(calls[3].method, "DELETE");
  assert.equal(calls[3].params.orderId, "123");
  assert.equal(calls.length, 5);
});
for (const exchange of exchanges)
  for (const perp of [false, true])
    test(
      "keyless simulation " + exchange + (perp ? " perp" : " spot"),
      async (t) => {
        const { queue, run, meta, book, calls, vars } = await harness(
          t,
          exchange,
          perp,
        );
        if (meta) queue.push(meta);
        queue.push(book("100"), book("102"));
        const r = await run({ dryRun: undefined });
        assert(r.plan.dryRun);
        assert.equal(r.reason, "ceiling");
        assert.equal(queue.length, 0);
        for (const x of calls) {
          assert(
            exchange === "hyperliquid"
              ? x.path === "/info"
              : x.method === "GET",
          );
          assert(!JSON.stringify(x).includes(vars.API_KEY));
        }
      },
    );
test("unconfirmed cancellation never releases the next order", async (t) => {
  const { queue, run, meta, book, place, cancel, status, calls, options } =
    await harness(t, "binance", false);
  queue.push(
    meta,
    book("100"),
    place,
    status(false),
    book("100.5"),
    cancel,
    ...Array(4).fill(status(false)),
  );
  await assert.rejects(run(), /unknown/);
  assert.equal(calls.filter((x) => x.method === "POST").length, 1);
  assert.equal((await journal(options)).outstandingOrderId, "123");
});
test("sell IOC at the lower collar after a timeout", async (t) => {
  const { queue, run, meta, book, place, cancel, status, calls } =
    await harness(t, "binance", false);
  queue.push(
    meta,
    book("100"),
    place,
    cancel,
    status(true),
    place,
    status(true),
  );
  const r = await run({ side: "sell", pollMs: 500, timeoutMs: 10 });
  assert.equal(r.reason, "timeout");
  const ioc = calls[5].params;
  assert.equal(ioc.timeInForce, "IOC");
  assert.equal(ioc.side, "SELL");
  assert.equal(ioc.price, "104");
});
test("a regression in cumulative fills blocks re-entry", async (t) => {
  const { queue, run, meta, book, place, cancel, status, calls, options } =
    await harness(t, "binance", false);
  queue.push(
    meta,
    book("100"),
    place,
    status(false, "0.08"),
    book("100.5"),
    cancel,
    status(true, "0.04"),
  );
  await assert.rejects(run(), /fill amount/);
  assert.equal(calls.filter((x) => x.method === "POST").length, 1);
  const j = await journal(options);
  assert.equal(j.entries.find((x) => x.event === "partial")?.quantity, "0.12");
  assert(j.needsReconciliation);
});
