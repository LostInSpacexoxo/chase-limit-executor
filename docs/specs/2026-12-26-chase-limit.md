# Chase limit executor v0.1.0

## Goal

Provide keyless BBO quotes, execution plans, and dry or explicitly live maker chasing via the ten requested Siebly SDKs, in a Node 20+ ESM library and CLI.

## Decisions

Use decimal strings and decimal.js, native instrument metadata and SDK order methods with default attribution. Resolve canonical pairs to spot and linear perpetual instruments. Fail closed on unsupported instruments, incomplete order state or uncertain cancellation. Bound price against the initial maker reference, enforce size and time budgets, and reconcile fills before replacing. Default to simulation and abort. Persist intent before private actions and terminal state afterwards in a local JSONL journal. Never replay an ambiguous submission. Expose sanitized errors only.

## Acceptance

Quote includes depth and trading increments. Plan includes rounded prices, fees and safety limits. Run honors allowlists, live opt-in, partial fills, caps, ownership and abort, IOC or rest fallback. Journal survives interrupted writes and prevents duplicate execution. Document SDK attribution and Hyperliquid costs. Publish only built ESM, declarations and CLI with standard package metadata.

## Test plan

Exercise real SDK traffic on local loopback with synthetic credentials, including attribution, order lifecycle, safety, and crash recovery. Run typecheck, build, Prettier, offline tests and packed installation smoke checks. Verify the live-data gate exits 2 without opting in. Do not contact production services.
