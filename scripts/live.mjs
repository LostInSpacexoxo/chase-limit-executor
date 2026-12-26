if (process.env.CHASE_LIMIT_LIVE_DATA !== "1") {
  console.error("Public network tests require CHASE_LIMIT_LIVE_DATA=1");
  process.exit(2);
}
const { tsImport } = await import("tsx/esm/api");
const { quoteAll } = await tsImport("../src/index.ts", import.meta.url);
for (const market of ["spot", "perp"]) {
  const rows = await quoteAll({ symbol: "BTC-USD", market });
  if (rows.length !== 10) process.exitCode = 1;
  for (const row of rows) {
    const ok =
      !row.error &&
      row.bid &&
      row.ask &&
      row.tick &&
      row.lot &&
      row.bids?.length &&
      row.asks?.length;
    console.log(row.exchange, market, ok ? "ok" : "failed");
    if (!ok) process.exitCode = 1;
  }
}
