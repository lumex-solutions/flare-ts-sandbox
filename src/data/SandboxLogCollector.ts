// The loopback log sink that replaces the reference implementation's Tail Worker.
// The loaded worker's Flare transport calls `env.__SANDBOX_LOG.collect(record)`,
// which lands here in the parent isolate. SandboxLogCollector is a plain Cloudflare
// entrypoint, not a Flare service: the dynamic worker reaches it through a binding,
// outside the Flare pipeline.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { LogRecord } from "@flare-ts/core";
import type { Env } from "../core/models/env";
import { MAX_FIELD_CHARS, MAX_LOGS } from "../core/constants";

// Module-scope because it is shared across the request boundary between the
// collector (writer, a Cloudflare entrypoint) and SandboxService (reader): a
// per-request scoped service could not hold it.
const LOG_BUFFER = new Map<string, LogRecord[]>();
const LOG_LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal"]);

/** Reads and clears the buffered records for a worker. */
export function drainLogs(workerId: string): LogRecord[] {
  const logs = LOG_BUFFER.get(workerId) ?? [];
  LOG_BUFFER.delete(workerId);
  return logs;
}

/** Drops any buffered records for a worker before a fresh run. */
export function clearLogs(workerId: string): void {
  LOG_BUFFER.delete(workerId);
}

/** Loopback entrypoint the dynamic worker calls to deliver Flare log records. */
export class SandboxLogCollector extends WorkerEntrypoint<Env, { workerId: string }> {
  /** Buffers one record under the caller's workerId, validating it first. */
  collect(record: unknown): void {
    const id = this.ctx.props.workerId;
    const arr = LOG_BUFFER.get(id) ?? [];
    arr.push(sanitizeLogRecord(record));
    if (arr.length > MAX_LOGS) arr.shift();
    LOG_BUFFER.set(id, arr);
  }
}

function clampString(value: unknown, fallback = ""): string {
  const s = typeof value === "string" ? value : value == null ? fallback : String(value);
  return s.length > MAX_FIELD_CHARS ? s.slice(0, MAX_FIELD_CHARS) + "… (truncated)" : s;
}

/**
 * Normalizes an untrusted record into the minimal shape the UI renders.
 *
 * The loaded worker can call `collect()` with anything (RPC accepts arbitrary
 * structured-clone values regardless of the static type). Unknown levels collapse
 * to `"info"`, strings are size-capped, `meta` is re-derived from a size-capped
 * JSON round-trip, and unknown fields are dropped.
 */
function sanitizeLogRecord(input: unknown): LogRecord {
  const rec = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const level = typeof rec.level === "string" && LOG_LEVELS.has(rec.level) ? rec.level : "info";

  const out: Record<string, unknown> = {
    level,
    message: clampString(rec.message),
  };

  if (rec.meta && typeof rec.meta === "object") {
    try {
      const json = JSON.stringify(rec.meta);
      if (json && json.length <= MAX_FIELD_CHARS) out.meta = JSON.parse(json);
      else out.meta = { truncated: true };
    } catch {
      // unserializable meta (cycle / BigInt / etc.) is dropped
    }
  }

  if (rec.error && typeof rec.error === "object") {
    const e = rec.error as Record<string, unknown>;
    out.error = { message: clampString(e.message) };
  }

  return out as unknown as LogRecord;
}
