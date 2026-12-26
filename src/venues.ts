import {
  check,
  D,
  decimal,
  numeric,
  spec,
  state,
  step,
  type Config,
  type Venue,
} from "./core.js";
import { dollarVenues } from "./dollarVenues.js";

// The internal loopback override is for integration tests only. Never accept a URL from CLI options.
export async function connect(c: Config, baseUrl?: string): Promise<Venue> {
  check(!baseUrl || /^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl));
  check(
    ![
      "BYBIT",
      "CB",
      "HTX",
      "KRAKEN",
      "GATE",
      "KUCOIN",
      "BITGET",
      "BINANCE",
      "OKX",
    ].some((k) => process.env[k + "TRACE"]) && !process.env.NODE_DEBUG,
    "Disable request tracing",
  );
  const { exchange, market, side } = c;
  const perp = market === "perp";
  const [base, quote] = c.symbol.split("-");
  const env = (name: string) =>
    c.dryRun ? undefined : process.env[exchange.toUpperCase() + "_" + name];
  const apiKey = env("API_KEY"),
    apiSecret = env("API_SECRET"),
    apiPass = env("PASSPHRASE");
  check(
    c.dryRun ||
      (exchange === "hyperliquid"
        ? env("PRIVATE_KEY")
        : apiKey &&
          apiSecret &&
          (!["okx", "bitget", "kucoin"].includes(exchange) || apiPass)),
    "Missing exchange credentials",
  );
  const auth = { baseUrl, apiKey, apiSecret };
  const net = { timeout: Math.min(10000, c.timeoutMs), maxRedirects: 0 };
  if (
    exchange === "kraken" ||
    exchange === "coinbase" ||
    exchange === "hyperliquid"
  )
    return dollarVenues(c, base, quote, auth, net, env);
  const currency = quote === "USD" ? "USDT" : quote;
  const symbol = base + currency;
  const pair = base + "-" + currency;
  switch (exchange) {
    case "binance": {
      const { MainClient, USDMClient } = await import("binance");
      const opts = {
        api_key: apiKey,
        api_secret: apiSecret,
        baseUrl,
        disableTimeSync: true,
      };
      const client = perp
        ? new USDMClient(opts, net)
        : new MainClient(opts, net);
      const product = (
        await (perp
          ? client.getExchangeInfo()
          : client.getExchangeInfo({ symbol }))
      ).symbols.find((x) => x.symbol === symbol);
      check(
        product &&
          product.status === "TRADING" &&
          (!perp ||
            ("contractType" in product &&
              product.contractType === "PERPETUAL")),
      );
      const filters = product.filters;
      const price = filters.find((x) => x.filterType === "PRICE_FILTER");
      const lot = filters.find((x) => x.filterType === "LOT_SIZE");
      const min = filters.find(
        (x) => x.filterType === "MIN_NOTIONAL" || x.filterType === "NOTIONAL",
      );
      check(price && "tickSize" in price && lot && "stepSize" in lot);
      const minValue =
        min &&
        ("minNotional" in min
          ? min.minNotional
          : "notional" in min
            ? min.notional
            : 0);
      return {
        specs: spec(symbol, price.tickSize, lot.stepSize, lot.minQty, minValue),
        book: () => client.getOrderBook({ symbol, limit: 5 }),
        async place(price, quantity, ioc) {
          const order = {
            symbol,
            quantity,
            price,
            side: side === "buy" ? ("BUY" as const) : ("SELL" as const),
          };
          const result =
            client instanceof USDMClient
              ? await client.submitNewOrder({
                  ...order,
                  quantity: numeric(quantity),
                  price: numeric(price),
                  type: "LIMIT",
                  timeInForce: ioc ? "IOC" : "GTX",
                })
              : await client.submitNewOrder(
                  ioc
                    ? { ...order, type: "LIMIT", timeInForce: "IOC" }
                    : { ...order, type: "LIMIT_MAKER" },
                );
          return result.orderId;
        },
        cancel: (id) => client.cancelOrder({ symbol, orderId: numeric(id) }),
        async status(id) {
          const o = await client.getOrder({ symbol, orderId: numeric(id) });
          return state(id, o.orderId, o.status, o.executedQty, [
            "FILLED",
            "CANCELED",
            "EXPIRED",
            "REJECTED",
            "EXPIRED_IN_MATCH",
          ]);
        },
      };
    }
    case "bybit": {
      const { RestClientV5 } = await import("bybit-api");
      const client = new RestClientV5(
        { key: apiKey, secret: apiSecret, baseUrl, enable_time_sync: false },
        net,
      );
      const params = {
        symbol,
        category: perp ? ("linear" as const) : ("spot" as const),
      };
      const item = (await client.getInstrumentsInfo(params)).result.list.find(
        (x) => x.symbol === symbol,
      );
      check(item && item.status === "Trading");
      const lot = item.lotSizeFilter;
      return {
        specs: spec(
          symbol,
          item.priceFilter.tickSize,
          "qtyStep" in lot ? lot.qtyStep : lot.basePrecision,
          lot.minOrderQty,
          "minOrderAmt" in lot ? lot.minOrderAmt : lot.minNotionalValue,
        ),
        async book() {
          const { a, b } = (await client.getOrderbook({ ...params, limit: 5 }))
            .result;
          return { asks: a, bids: b };
        },
        async place(price, qty, ioc) {
          const r = await client.submitOrder({
            ...params,
            side: side === "buy" ? "Buy" : "Sell",
            orderType: "Limit",
            price,
            qty,
            timeInForce: ioc ? "IOC" : "PostOnly",
          });
          check(r.retCode === 0);
          return r.result.orderId;
        },
        cancel: (orderId) => client.cancelOrder({ ...params, orderId }),
        async status(orderId) {
          const request = { ...params, orderId };
          const o =
            (await client.getActiveOrders(request)).result.list[0] ??
            (await client.getHistoricOrders(request)).result.list[0];
          return state(orderId, o.orderId, o.orderStatus, o.cumExecQty, [
            "Filled",
            "Cancelled",
            "PartiallyFilledCanceled",
            "Rejected",
            "Deactivated",
          ]);
        },
      };
    }
    case "okx": {
      const { RestClient } = await import("okx-api");
      const client = new RestClient({ ...auth, apiPass }, net);
      const instId = pair + (perp ? "-SWAP" : "");
      const [p] = await client.getInstruments({
        instId,
        instType: perp ? "SWAP" : "SPOT",
      });
      check(
        p.instId === instId &&
          p.state === "live" &&
          (!perp || (p.ctValCcy === base && p.ctType === "linear")),
      );
      return {
        specs: spec(instId, p.tickSz, p.lotSz, p.minSz, 0, perp ? p.ctVal : 1),
        async book() {
          return (await client.getOrderBook({ instId, sz: "5" }))[0];
        },
        async place(px, sz, ioc) {
          const [o] = await client.submitOrder({
            instId,
            side,
            tdMode: perp ? "cross" : "cash",
            px,
            sz,
            ordType: ioc ? "ioc" : "post_only",
          });
          check(o.sCode === "0");
          return o.ordId;
        },
        cancel: (ordId) => client.cancelOrder({ instId, ordId }),
        async status(ordId) {
          const [o] = await client.getOrderDetails({ instId, ordId });
          return state(ordId, o.ordId, o.state, o.accFillSz, [
            "filled",
            "canceled",
            "mmp_canceled",
          ]);
        },
      };
    }
    case "bitget": {
      const { RestClientV2 } = await import("bitget-api");
      const client = new RestClientV2({ ...auth, apiPass }, net);
      const params = {
        symbol,
        productType:
          currency === "USDT"
            ? ("USDT-FUTURES" as const)
            : ("USDC-FUTURES" as const),
      };
      const settings = async () => {
        if (perp) {
          const [p] = (await client.getFuturesContractConfig(params)).data;
          check(p.symbol === symbol && p.symbolStatus === "normal");
          return spec(
            symbol,
            decimal(p.priceEndStep).mul(step(p.pricePlace)).toFixed(),
            p.sizeMultiplier,
            p.minTradeNum,
            p.minTradeUSDT,
          );
        }
        const [p] = (await client.getSpotSymbolInfo({ symbol })).data;
        check(p.symbol === symbol && p.status === "online");
        return spec(
          symbol,
          step(p.pricePrecision),
          step(p.quantityPrecision),
          p.minTradeAmount,
          p.minTradeUSDT,
        );
      };
      return {
        specs: await settings(),
        async book() {
          return perp
            ? (
                await client.getFuturesMergeDepth({
                  ...params,
                  precision: "scale0",
                  limit: "5",
                })
              ).data
            : (
                await client.getSpotOrderBookDepth({
                  symbol,
                  limit: "5",
                  type: "step0",
                })
              ).data;
        },
        async place(price, size, ioc) {
          const order = {
            symbol,
            side,
            orderType: "limit",
            price,
            size,
            force: ioc ? "ioc" : "post_only",
          } as const;
          const r = perp
            ? await client.futuresSubmitOrder({
                ...order,
                ...params,
                marginMode: "crossed",
                marginCoin: currency,
              })
            : await client.spotSubmitOrder(order);
          return r.data.orderId;
        },
        cancel: (orderId) =>
          perp
            ? client.futuresCancelOrder({ ...params, orderId })
            : client.spotCancelOrder({ symbol, orderId }),
        async status(orderId) {
          const o = perp
            ? (await client.getFuturesOrder({ ...params, orderId })).data
            : (await client.getSpotOrder({ orderId })).data[0];
          return state(
            orderId,
            o.orderId,
            "status" in o ? o.status : o.state,
            o.baseVolume,
            ["filled", "cancelled", "canceled"],
          );
        },
      };
    }
    case "gateio": {
      const { RestClient } = await import("gateio-api");
      const client = new RestClient(auth, net);
      const currency_pair = base + "_" + currency;
      if (perp) {
        check(currency === "USDT");
        const params = { contract: currency_pair, settle: "usdt" } as const;
        const p = await client.getFuturesContract(params);
        check(p.name === currency_pair && !p.in_delisting);
        return {
          specs: spec(
            currency_pair,
            p.order_price_round,
            1,
            p.order_size_min,
            0,
            p.quanto_multiplier,
          ),
          async book() {
            const b = await client.getFuturesOrderBook({ ...params, limit: 5 });
            const convert = ({ p, s }: { p: string; s: number }) => [
              p,
              new D(s).abs().toFixed(),
            ];
            return { asks: b.asks.map(convert), bids: b.bids.map(convert) };
          },
          async place(price, size, ioc) {
            return (
              await client.submitFuturesOrder({
                ...params,
                price,
                size: numeric(
                  new D(size).mul(side === "buy" ? 1 : -1).toFixed(),
                ),
                tif: ioc ? "ioc" : "poc",
              })
            ).id;
          },
          cancel: (order_id) =>
            client.cancelFuturesOrder({ settle: "usdt", order_id }),
          async status(id) {
            const o = await client.getFuturesOrder({
              settle: "usdt",
              order_id: id,
            });
            return state(
              id,
              o.id,
              o.status,
              new D(o.size).abs().minus(new D(o.left!).abs()).toFixed(),
              ["finished"],
            );
          },
        };
      }
      const p = await client.getSpotCurrencyPair({ currency_pair });
      check(p.id === currency_pair && p.trade_status === "tradable");
      return {
        specs: spec(
          currency_pair,
          step(p.precision),
          step(p.amount_precision),
          p.min_base_amount,
          p.min_quote_amount,
        ),
        book: () => client.getSpotOrderBook({ currency_pair, limit: 5 }),
        async place(price, amount, ioc) {
          return (
            await client.submitSpotOrder({
              currency_pair,
              side,
              type: "limit",
              price,
              amount,
              time_in_force: ioc ? "ioc" : "poc",
            })
          ).id;
        },
        cancel: (order_id) =>
          client.cancelSpotOrder({ currency_pair, order_id }),
        async status(id) {
          const o = await client.getSpotOrder({ currency_pair, order_id: id });
          return state(id, o.id, o.status, o.filled_amount, [
            "closed",
            "cancelled",
          ]);
        },
      };
    }
    case "kucoin": {
      const { SpotClient, FuturesClient } = await import("kucoin-api");
      const options = { ...auth, apiPassphrase: apiPass };
      if (perp) {
        const client = new FuturesClient(options, net);
        const symbol = (base === "BTC" ? "XBT" : base) + currency + "M";
        const p = (await client.getSymbol({ symbol })).data;
        check(p.symbol === symbol && p.status === "Open");
        return {
          specs: spec(
            symbol,
            p.tickSize,
            p.lotSize,
            p.lotSize,
            0,
            p.multiplier,
          ),
          async book() {
            return (await client.getPartOrderBookLevel2Depth20({ symbol }))
              .data;
          },
          async place(price, size, ioc) {
            return (
              await client.submitOrder({
                symbol,
                clientOid: client.generateNewOrderID(),
                side,
                type: "limit",
                price,
                size: numeric(size),
                postOnly: !ioc,
                timeInForce: ioc ? "IOC" : "GTC",
                leverage: 1,
              })
            ).data.orderId;
          },
          cancel: (orderId) => client.cancelOrderById({ orderId }),
          async status(orderId) {
            const o = (await client.getOrderByOrderId({ orderId })).data;
            return state(orderId, o.id, o.status, o.dealSize, ["done"]);
          },
        };
      }
      const client = new SpotClient(options, net);
      const p = (await client.getSymbol({ symbol: pair })).data;
      check(p.symbol === pair && p.enableTrading);
      return {
        specs: spec(
          pair,
          p.priceIncrement,
          p.baseIncrement,
          p.baseMinSize,
          p.minFunds,
        ),
        async book() {
          return (await client.getOrderBookLevel20({ symbol: pair })).data;
        },
        async place(price, size, ioc) {
          return (
            await client.submitHFOrder({
              symbol: pair,
              clientOid: client.generateNewOrderID(),
              side,
              type: "limit",
              price,
              size,
              postOnly: !ioc,
              timeInForce: ioc ? "IOC" : "GTC",
            })
          ).data.orderId;
        },
        cancel: (orderId) => client.cancelHFOrder({ symbol: pair, orderId }),
        async status(orderId) {
          const o = (
            await client.getHFOrderDetailsByOrderId({ symbol: pair, orderId })
          ).data;
          check(typeof o.active === "boolean");
          return state(orderId, o.id, String(o.active), o.dealSize, ["false"]);
        },
      };
    }
    case "htx": {
      const { SpotClient, FuturesClient } = await import("@siebly/htx-api");
      if (perp) {
        const client = new FuturesClient(auth, net);
        const contract_code = pair;
        const [p] = (await client.getLinearSwapContractInfo({ contract_code }))
          .data;
        check(p.contract_code === pair && p.contract_status === 1);
        return {
          specs: spec(pair, p.price_tick, 1, 1, 0, p.contract_size),
          async book() {
            return (
              await client.getLinearSwapMarketDepth({
                contract_code,
                type: "step0",
              })
            ).tick;
          },
          async place(price, size, ioc) {
            return (
              await client.submitLinearSwapIsolatedOrder({
                contract_code,
                price,
                volume: numeric(size),
                direction: side,
                lever_rate: 1,
                offset: "open",
                order_price_type: ioc ? "ioc" : "post_only",
              })
            ).data.order_id_str;
          },
          cancel: (order_id) =>
            client.cancelLinearSwapIsolatedOrder({ contract_code, order_id }),
          async status(order_id) {
            const [o] = (
              await client.getLinearSwapIsolatedOrderInfo({
                contract_code,
                order_id,
              })
            ).data;
            return state(
              order_id,
              o.order_id_str,
              String(o.status),
              o.trade_volume,
              ["5", "6", "7"],
            );
          },
        };
      }
      const client = new SpotClient(auth, net);
      const name = symbol.toLowerCase();
      const account = env("ACCOUNT_ID");
      check(c.dryRun || account, "Missing HTX account ID");
      const p = (
        await client.getMarketSymbolsSettings({ symbols: name })
      ).data.find((x) => x.symbol === name);
      check(p && p.state === "online");
      return {
        specs: spec(name, step(p.pp), step(p.ap), p.lominoa, p.minov),
        async book() {
          return (
            await client.getMarketDepth({
              symbol: name,
              type: "step0",
              depth: 5,
            })
          ).tick;
        },
        async place(price, amount, ioc) {
          return (
            await client.submitOrder({
              symbol: name,
              "account-id": account!,
              type: ioc ? `${side}-ioc` : `${side}-limit-maker`,
              price,
              amount,
            })
          ).data;
        },
        cancel: (orderId) => client.cancelOrderById({ orderId }),
        async status(orderId) {
          const o = (await client.getOrder({ orderId })).data;
          return state(orderId, o.id, o.state, o["field-amount"], [
            "partial-canceled",
            "canceled",
            "filled",
          ]);
        },
      };
    }
  }
}
