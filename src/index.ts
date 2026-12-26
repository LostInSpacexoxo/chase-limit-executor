import {
  makePlan,
  normalize,
  snapshot,
  SafeError,
  type Options,
} from "./core.js";
import { connect } from "./venues.js";
import { execute } from "./executor.js";
import { readJournal, type JournalOptions } from "./journal.js";
export {
  exchanges,
  disclosure,
  type Options,
  type Exchange,
  type Quote,
} from "./core.js";
export type { JournalOptions, Entry } from "./journal.js";

async function safe<T>(operation: () => Promise<T> | T) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw new SafeError(
      "Request failed. Check input, journal and exchange availability.",
    );
  }
}
export function quote(options: Options) {
  return safe(async () => {
    const c = normalize({ ...options, dryRun: true });
    const venue = await connect(c);
    return snapshot(c, venue.specs, await venue.book());
  });
}
export function plan(options: Options) {
  return safe(async () => {
    const c = normalize({ ...options, dryRun: true });
    return makePlan(c, await quote(options));
  });
}
export function run(options: Options) {
  return safe(() => execute(options));
}
export function journal(options: JournalOptions) {
  return safe(() => readJournal(options));
}

import { exchanges } from "./core.js";
export function quoteAll(options: Omit<Options, "exchange">) {
  return Promise.all(
    exchanges.map(async (exchange) => {
      try {
        return await quote({ ...options, exchange });
      } catch {
        return { exchange, error: "Quote unavailable" };
      }
    }),
  );
}
