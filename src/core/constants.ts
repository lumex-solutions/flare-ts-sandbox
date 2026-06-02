// Tunable budgets, caps, and timeouts for the sandbox. Centralized so the knobs
// live in one place. Runtime settings that come from Worker bindings (Turnstile
// keys, allowed origins) are read from `env`, not here.

/** Wall-clock budget for a compile before we stop waiting on the isolate. */
export const BUILD_TIMEOUT_MS = 20_000;

/** Wall-clock budget for a single proxied request to a loaded worker. */
export const RUN_TIMEOUT_MS = 10_000;

/** CPU cap on each loaded worker; kills a runaway handler in roughly 0.5s. */
export const WORKER_CPU_MS = 500;

/** Compatibility date applied to a loaded worker when the bundler suggests none. */
export const COMPAT_DATE_FALLBACK = "2026-05-01";

/** Max log records buffered per worker; the oldest is dropped past this. */
export const MAX_LOGS = 500;

/** Per-field character cap on an untrusted log record. */
export const MAX_FIELD_CHARS = 8 * 1024;

/** Compiled bundles cached per isolate by exact source (LRU). */
export const BUNDLE_CACHE_MAX = 16;

/** Global compile budget per minute across all clients (fixed window). */
export const GLOBAL_BUILDS_PER_MIN = 90;

/** Lifetime of a signed Turnstile pass. */
export const PASS_TTL_MS = 30 * 60 * 1000;
