import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    encoding: "utf8",
  });
test("help and independent live gates, including the Hyperliquid disclosure", () => {
  assert.equal(cli("--help").status, 0);
  for (const flag of ["--live", "--confirm-live"]) {
    const r = cli("run", "--exchange", "hyperliquid", flag);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--live --confirm-live/);
    if (flag === "--live") assert.match(r.stderr, /SIEBLY.*0\.1%/);
  }
});
test("unknown secret arguments fail without echo", () => {
  const fake = randomUUID();
  const r = cli("quote", "--api-key=" + fake);
  assert.equal(r.status, 1);
  assert(!(r.stdout + r.stderr).includes(fake));
});
test("CLI passes allowlists and cap validation to the engine", () => {
  for (const [flag, value] of [
    ["--allow-symbols", "ETH-USD"],
    ["--allow-exchanges", "kraken"],
    ["--max-notional-usd", "0"],
    ["--max-slip-bps", "10000"],
  ]) {
    const result = cli(
      "run",
      "--exchange",
      "binance",
      "--symbol",
      "BTC-USD",
      "--quantity",
      "1",
      flag,
      value,
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /denied|positive|slippage/);
  }
});
