import { randomUUID } from "node:crypto";
import {
  openSync,
  closeSync,
  fsyncSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  linkSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { check, SafeError, type Options, type Config } from "./core.js";
export type JournalOptions = Pick<Options, "journalDir" | "idempotencyKey">;
export type EventName =
  | "start"
  | "place"
  | "resting"
  | "cancel"
  | "partial"
  | "closed"
  | "reprice"
  | "fallback"
  | "ioc"
  | "accepted"
  | "finish"
  | "error";
type Fields = {
  price?: string;
  quantity?: string;
  orderId?: string;
  filled?: string;
  reason?: string;
  config?: Config;
};
export type Entry = Fields & {
  idempotencyKey: string;
  event: EventName;
  sequence: number;
  time: string;
};
function path(dir: string, key: string) {
  check(/^[A-Za-z0-9_-]{1,96}$/.test(key), "Invalid idempotency key");
  return join(dir, key + ".jsonl");
}
// A single writer claims a key with link(2). Readers see the previous or the next
// fsynced snapshot, even if the process dies halfway through a write.
export function begin(
  {
    journalDir: dir = ".chase-limit",
    idempotencyKey: key = randomUUID(),
  }: JournalOptions,
  config: Config,
) {
  const file = path(dir, key);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let content = "",
    sequence = 0;
  function record(event: EventName, fields: Fields = {}) {
    const row: Entry = {
      idempotencyKey: key,
      event,
      sequence,
      time: new Date().toISOString(),
      ...fields,
    };
    const next = content + JSON.stringify(row) + "\n";
    const temp = join(dir, "." + randomUUID() + ".tmp");
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, next);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (sequence === 0) {
        try {
          linkSync(temp, file);
          unlinkSync(temp);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST")
            throw new SafeError(
              "Idempotency key already used. Inspect journal before reconciling.",
            );
          throw e;
        }
      } else renameSync(temp, file);
      const parent = openSync(dir, "r");
      try {
        fsyncSync(parent);
      } finally {
        closeSync(parent);
      }
      content = next;
      sequence++;
    } finally {
      if (content !== next)
        try {
          unlinkSync(temp);
        } catch {}
    }
  }
  record("start", { config });
  return { record, key };
}
export function readJournal({
  journalDir: dir = ".chase-limit",
  idempotencyKey: key,
}: JournalOptions) {
  check(key, "Idempotency key required");
  const raw = readFileSync(path(dir, key), "utf8");
  const lines = raw.split("\n");
  const truncated = lines.pop() !== "";
  const entries = lines.map((line, i) => {
    const row: Entry = JSON.parse(line);
    check(row.sequence === i && row.idempotencyKey === key, "Invalid journal");
    return row;
  });
  const last = entries.at(-1);
  const latestAction = entries
    .slice()
    .reverse()
    .find((row) =>
      ["place", "ioc", "accepted", "resting", "closed"].includes(row.event),
    );
  const pendingSubmission =
    latestAction?.event === "place" || latestAction?.event === "ioc";
  const outstandingOrderId =
    latestAction?.event === "closed" ? undefined : latestAction?.orderId;
  return {
    entries,
    truncated,
    pendingSubmission,
    outstandingOrderId,
    needsReconciliation:
      truncated || last?.event !== "finish" || !!last.orderId,
  };
}
