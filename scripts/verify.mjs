import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const cwd = mkdtempSync(join(tmpdir(), "chase-package-"));
try {
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "package-smoke-test",
      private: true,
      type: "module",
    }),
  );
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", cwd],
      { encoding: "utf8" },
    ),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(cwd, filename),
    ],
    { cwd, stdio: "inherit" },
  );
  const help = execFileSync(
    join(cwd, "node_modules", ".bin", "chase-limit-executor"),
    ["--help"],
    { cwd, encoding: "utf8" },
  );
  assert.match(help, /--confirm-live/);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {quote,quoteAll,plan,run,journal,exchanges} from 'chase-limit-executor'
 if(![quote,quoteAll,plan,run,journal].every(x=>typeof x==='function')||exchanges.length!==10)process.exit(1)`,
    ],
    { cwd },
  );
  console.log("Packed CLI and ESM import passed");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
