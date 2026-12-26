import {
  check,
  D,
  numeric,
  numericId,
  spec,
  state,
  step,
  type Config,
  type Venue,
} from "./core.js";
export async function dollarVenues(
  c: Config,
  base: string,
  quote: string,
  auth: { baseUrl?: string; apiKey?: string; apiSecret?: string },
  net: { timeout: number; maxRedirects: number },
  env: (name: string) => string | undefined,
): Promise<Venue> {
  const { side, exchange } = c;
  const perp = c.market === "perp";
  if (exchange === "hyperliquid" || (exchange === "coinbase" && perp))
    check(quote !== "USDT", "Unsupported quote currency");
  if (exchange === "kraken" && perp)
    check(quote === "USD", "Unsupported quote currency");
  if (exchange === "coinbase") {
    const { CBAdvancedTradeClient } = await import("coinbase-api");
    const client = new CBAdvancedTradeClient(auth, net);
    let product_id = perp ? base + "-PERP-INTX" : base + "-" + quote;
    let p;
    try {
      p = await client.getPublicProduct({ product_id });
    } catch (err) {
      if (!perp) throw err;
      const list = await client.getPublicProducts({ product_type: "FUTURE" });
      const match = (list.products ?? []).find(
        (x) =>
          !x.trading_disabled &&
          !x.is_disabled &&
          !x.cancel_only &&
          (x.display_name?.toUpperCase() === base + " PERP" ||
            (x.future_product_details?.contract_root_unit?.toUpperCase() ===
              base &&
              x.display_name?.toUpperCase().includes("PERP"))),
      );
      check(match?.product_id);
      product_id = match.product_id;
      p = await client.getPublicProduct({ product_id });
    }
    check(
      p.product_id === product_id &&
        !p.trading_disabled &&
        !p.is_disabled &&
        !p.cancel_only,
    );
    return {
      specs: spec(
        product_id,
        p.price_increment || p.quote_increment,
        p.base_increment,
        p.base_min_size,
        p.quote_min_size,
      ),
      async book() {
        const b = (await client.getPublicProductBook({ product_id, limit: 5 }))
          .pricebook;
        const convert = ({ price, size }: { price: string; size: string }) => [
          price,
          size,
        ];
        return { bids: b.bids.map(convert), asks: b.asks.map(convert) };
      },
      async place(limit_price, base_size, ioc) {
        const order = { base_size, limit_price };
        const o = await client.submitOrder({
          product_id,
          side: side === "buy" ? "BUY" : "SELL",
          order_configuration: ioc
            ? { sor_limit_ioc: order }
            : { limit_limit_gtc: { ...order, post_only: true } },
        });
        check(o.success);
        return o.success_response?.order_id;
      },
      cancel: (id) => client.cancelOrders({ order_ids: [id] }),
      async status(order_id) {
        const { order: o } = await client.getOrder({ order_id });
        return state(order_id, o.order_id, o.status, o.filled_size, [
          "FILLED",
          "CANCELLED",
          "CANCELED",
          "EXPIRED",
          "FAILED",
        ]);
      },
    };
  }
  if (exchange === "kraken") {
    const { SpotClient, DerivativesClient } =
      await import("@siebly/kraken-api");
    const name = base === "BTC" ? "XBT" : base;
    if (perp) {
      const client = new DerivativesClient(auth, net);
      const symbol = "PF_" + name + "USD";
      const p = (await client.getInstruments()).instruments.find(
        (x) => x.symbol === symbol,
      );
      check(p && p.tradeable);
      return {
        specs: spec(symbol, p.tickSize, step(p.contractValueTradePrecision)),
        async book() {
          return (await client.getOrderbook({ symbol })).orderBook;
        },
        async place(price, size, ioc) {
          const { sendStatus: o } = await client.submitOrder({
            symbol,
            side,
            size: numeric(size),
            limitPrice: numeric(price),
            orderType: ioc ? "ioc" : "post",
          });
          check(
            ["placed", "filled", "partiallyFilled", "cancelled"].includes(
              o.status,
            ),
          );
          return o.order_id;
        },
        cancel: (order_id) => client.cancelOrder({ order_id }),
        async status(id) {
          const [o] = (await client.getOrderStatus({ orderIds: [id] })).orders;
          return state(id, o.order.orderId, o.status, o.order.filled, [
            "FULLY_EXECUTED",
            "CANCELLED",
            "REJECTED",
          ]);
        },
      };
    }
    const client = new SpotClient(auth, net);
    const pair = name + quote;
    const [p] = Object.values((await client.getAssetPairs({ pair })).result);
    check(p.altname === pair && p.status === "online");
    return {
      specs: spec(
        pair,
        p.tick_size ?? step(p.pair_decimals),
        step(p.lot_decimals),
        p.ordermin,
        p.costmin,
      ),
      async book() {
        return Object.values(
          (await client.getOrderBook({ pair, count: 5 })).result,
        )[0];
      },
      async place(price, volume, ioc) {
        return (
          await client.submitOrder({
            pair,
            price,
            volume,
            type: side,
            ordertype: "limit",
            ...(ioc ? { timeinforce: "IOC" } : { oflags: "post" }),
          })
        ).result.txid?.[0];
      },
      cancel: (txid) => client.cancelOrder({ txid }),
      async status(txid) {
        const o = (await client.getOrders({ txid })).result[txid];
        return state(txid, txid, o.status, o.vol_exec, [
          "closed",
          "canceled",
          "expired",
        ]);
      },
    };
  }
  const { RestClient } = await import("@siebly/hyperliquid-api");
  const client = new RestClient(
    {
      baseUrl: auth.baseUrl,
      privateKey: env("PRIVATE_KEY"),
      accountAddress: env("ACCOUNT_ADDRESS"),
    },
    net,
  );
  const asset = await client.resolveAsset(
    perp
      ? base
      : (["BTC", "ETH", "SOL"].includes(base) ? "U" + base : base) + "/USDC",
  );
  check(asset.kind === c.market && asset.szDecimals !== undefined);
  const coin = asset.canonicalName;
  return {
    specs: spec(
      coin,
      step((perp ? 6 : 8) - asset.szDecimals),
      step(asset.szDecimals),
      undefined,
      10,
      1,
      true,
    ),
    async book() {
      const { levels } = await client.getOrderBook({ coin });
      const convert = ({ px, sz }: { px: string; sz: string }) => [px, sz];
      return { bids: levels[0].map(convert), asks: levels[1].map(convert) };
    },
    async place(price, size, ioc) {
      const r = await client.submitLimitOrder({
        symbol: coin,
        side,
        size,
        price,
        ...(ioc ? { timeInForce: "IOC" } : { postOnly: true }),
      });
      check(r.status === "ok");
      const o = r.response.data.statuses[0];
      check(!("error" in o));
      return "resting" in o ? o.resting.oid : o.filled.oid;
    },
    cancel: (id) =>
      client.cancelOrders({ cancels: [{ a: coin, o: numericId(id) }] }),
    async status(id) {
      const r = await client.getOrderStatus({ oid: id });
      check(r.status === "order");
      const { order: o, status } = r.order;
      return state(
        id,
        o.oid,
        status,
        status === "filled" ? o.origSz : new D(o.origSz).minus(o.sz).toFixed(),
        [
          "filled",
          "canceled",
          "marginCanceled",
          "rejected",
          "iocCancel",
          "selfTradeCanceled",
          "scheduledCancel",
        ],
      );
    },
  };
}
